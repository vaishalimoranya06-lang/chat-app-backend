// Signaling for audio/video calls.
//  * 1:1 calls: relayed by *user id* (onlineUsers: userId -> socketId). Every call is written to CallLog.
//  * group calls: a mesh of peer connections between the participants (max 8). The server only keeps
//    the participant list (in memory) and relays offers/answers/candidates between two participants.
// The sender is always taken from socket.userId (set from the JWT cookie), never trusted from the client.

const crypto = require('crypto');
const mongoose = require('mongoose');
const CallLog = require('../models/CallLog');
const Conversation = require('../models/Conversation');
const User = require('../models/User');

const MAX_GROUP_CALL_PARTICIPANTS = 8;
const CALL_TYPES = new Set(['audio', 'video']);
const SIGNAL_TYPES = new Set(['offer', 'answer', 'candidate']);

const idOf = (value) => String(value?._id ?? value);
const asCallType = (value) => (CALL_TYPES.has(value) ? value : 'video');
const asCallId = (value) => (typeof value === 'string' && value.length > 0 && value.length <= 100 ? value : null);
const logError = (what) => (error) => console.error(`call log: ${what}`, error?.message || error);

// ---------------------------------------------------------------------------------------- call log
const secondsBetween = (from, to) => Math.max(0, Math.round((new Date(to) - new Date(from)) / 1000));

// Close the log of a 1:1 call that `userId` is leaving (hang up / cancel / decline / disconnect).
// Returns the other participant's id (or null if there was nothing active).
const closeDirectCall = async ({ callId, userId, otherId }) => {
    const filter = { callId, isGroup: { $ne: true }, endedAt: null };
    if (otherId) filter.$or = [{ caller: userId, receiver: otherId }, { caller: otherId, receiver: userId }];
    else filter.$or = [{ caller: userId }, { receiver: userId }];

    const log = await CallLog.findOne(filter);
    if (!log) return null;

    const now = new Date();
    const iAmCaller = idOf(log.caller) === String(userId);
    if (log.status === 'ringing') {
        // caller hung up before it was answered -> missed for the receiver; receiver hung up -> rejected
        log.status = iAmCaller ? 'missed' : 'rejected';
        log.duration = 0;
    } else if (log.status === 'answered') {
        log.duration = secondsBetween(log.answeredAt || log.startedAt, now);
    }
    log.endedAt = now;
    await log.save();
    return iAmCaller ? idOf(log.receiver) : idOf(log.caller);
};

// The user's last socket went away: any call they were in is over
const finalizeUserCalls = async (io, onlineUsers, userId) => {
    try {
        const active = await CallLog.find({ isGroup: { $ne: true }, endedAt: null, $or: [{ caller: userId }, { receiver: userId }] });
        for (const log of active) {
            const otherId = idOf(log.caller) === String(userId) ? idOf(log.receiver) : idOf(log.caller);
            const other = await closeDirectCall({ callId: log.callId, userId, otherId });
            if (other && onlineUsers.has(other)) io.to(other).emit('call_ended', { senderId: String(userId), callId: log.callId });
        }
    } catch (error) {
        console.error('Error finalizing calls', error?.message || error);
    }
};

// ------------------------------------------------------------------------------------ group calls
// callId -> { callId, conversationId, callType, starter, members:Set, participants:Set, ringed:Set, logId, answeredAt }
const groupCalls = new Map();
const roomOf = (callId) => `gcall:${callId}`;

const inGroupCall = (userId) => [...groupCalls.values()].some((call) => call.participants.has(userId));

const endGroupCall = (io, onlineUsers, call) => {
    groupCalls.delete(call.callId);
    io.to(roomOf(call.callId)).emit('group_call_ended', { callId: call.callId });
    // people whose phone is still ringing need to be told too
    for (const userId of call.ringed) {
        if (onlineUsers.has(userId)) io.to(userId).emit('group_call_ended', { callId: call.callId });
    }

    const now = new Date();
    CallLog.findById(call.logId).then(async (log) => {
        if (!log) return;
        log.endedAt = now;
        if (call.answeredAt) {
            log.status = 'answered';
            log.duration = secondsBetween(call.answeredAt, now);
        } else {
            log.status = 'missed';
            log.duration = 0;
        }
        await log.save();
    }).catch(logError('group end'));
};

const leaveGroupCall = (socket, io, onlineUsers, callId) => {
    const call = groupCalls.get(callId);
    if (!call) return;
    const room = roomOf(callId);
    const userId = socket.userId;

    socket.leave(room);
    socket.data.groupCalls?.delete(callId);

    // the same user may still be in the call from another tab
    const stillThere = [...(io.sockets.adapter.rooms.get(room) || [])]
        .some((socketId) => io.sockets.sockets.get(socketId)?.userId === userId);
    if (stillThere) return;

    call.participants.delete(userId);
    io.to(room).emit('group_call_peer_left', { callId, userId });
    if (call.participants.size === 0) endGroupCall(io, onlineUsers, call);
};

// ------------------------------------------------------------------------------------------ wiring
const handleVideoCallEvents = (socket, io, onlineUsers) => {
    const me = socket.userId;

    // Emit `event` to a user by id. Returns false if that user is offline.
    const emitToUser = (userId, event, payload) => {
        if (!userId || !onlineUsers.has(String(userId))) return false;
        io.to(String(userId)).emit(event, payload);
        return true;
    };

    const callFailed = (callId, reason) => socket.emit("call_failed", { callId, reason });

    // ------------------------------------------------------------------ 1:1 calls
    // Caller -> receiver: start ringing
    socket.on("initiate_call", async (payload = {}) => {
        const { receiverId, callerInfo } = payload;
        const callId = asCallId(payload.callId);
        const callType = asCallType(payload.callType);
        try {
            if (!callId) return callFailed(payload.callId, "Invalid call");
            if (!receiverId || !mongoose.isValidObjectId(receiverId) || String(receiverId) === me) {
                return callFailed(callId, "Invalid receiver");
            }

            // blocking works both ways for calls
            const users = await User.find({ _id: { $in: [me, String(receiverId)] } }).select('blocked');
            const blockedOf = (id) => new Set((users.find((u) => idOf(u) === id)?.blocked || []).map(idOf));
            if (blockedOf(me).has(String(receiverId))) return callFailed(callId, "You blocked this contact. Unblock to call.");
            if (blockedOf(String(receiverId)).has(me)) return callFailed(callId, "User is unavailable");

            const online = onlineUsers.has(String(receiverId));
            // the log exists BEFORE the receiver is told, so an instant accept always finds it
            await new CallLog({
                callId, callType, caller: me, receiver: receiverId,
                status: online ? 'ringing' : 'missed',
                endedAt: online ? null : new Date(),
            }).save();

            if (!online) {
                console.log(`server: receiver ${receiverId} is offline`);
                return callFailed(callId, "User is offline");
            }
            emitToUser(receiverId, "incoming_call", {
                callerId: me,
                callerName: callerInfo?.username,
                callerAvatar: callerInfo?.profilePicture,
                callId,
                callType,
            });
        } catch (error) {
            console.error('initiate_call failed', error?.message || error);
            callFailed(callId, "Could not start the call");
        }
    });

    // Receiver -> caller: call answered (caller then creates the WebRTC offer)
    socket.on("accept_call", ({ callerId, callId, receiverInfo } = {}) => {
        const delivered = emitToUser(callerId, "call_accepted", {
            receiverId: socket.userId,
            receiverName: receiverInfo?.username,
            receiverAvatar: receiverInfo?.profilePicture,
            callId,
        });
        if (!delivered) callFailed(callId, "Caller is offline");

        CallLog.findOneAndUpdate(
            { callId, caller: callerId, receiver: socket.userId, status: 'ringing', endedAt: null },
            { $set: { status: 'answered', answeredAt: new Date() } },
        ).catch(logError('accept'));
    });

    // Receiver -> caller: call declined
    socket.on("reject_call", ({ callerId, callId } = {}) => {
        emitToUser(callerId, "call_rejected", { receiverId: socket.userId, callId });
        closeDirectCall({ callId, userId: socket.userId, otherId: callerId }).catch(logError('reject'));
    });

    // Either side -> other side: hang up / cancel
    socket.on("end_call", ({ participantId, callId } = {}) => {
        emitToUser(participantId, "call_ended", { senderId: socket.userId, callId });
        closeDirectCall({ callId, userId: socket.userId, otherId: participantId }).catch(logError('end'));
    });

    // WebRTC signaling relay
    socket.on("webrtc_offer", ({ offer, receiverId, callId } = {}) => {
        const delivered = emitToUser(receiverId, "webrtc_offer", {
            offer,
            senderId: socket.userId,
            callId,
        });
        if (!delivered) callFailed(callId, "User is offline");
    });

    socket.on("webrtc_answer", ({ answer, receiverId, callId } = {}) => {
        emitToUser(receiverId, "webrtc_answer", {
            answer,
            senderId: socket.userId,
            callId,
        });
    });

    socket.on("webrtc_ice_candidate", ({ candidate, receiverId, callId } = {}) => {
        emitToUser(receiverId, "webrtc_ice_candidate", {
            candidate,
            senderId: socket.userId,
            callId,
        });
    });

    // ------------------------------------------------------------------ group calls
    socket.data.groupCalls = new Set(); // call ids THIS socket is in (cleaned up on disconnect)

    // { conversationId, callType } -> ack { ok:true, callId } | { ok:false, error }. The starter is auto-joined.
    socket.on("group_call_start", async (payload, ack) => {
        const reply = typeof ack === 'function' ? ack : () => { };
        try {
            const { conversationId } = payload || {};
            const callType = asCallType(payload?.callType);
            if (!conversationId || !mongoose.isValidObjectId(conversationId)) return reply({ ok: false, error: "Invalid group" });
            if (inGroupCall(me)) return reply({ ok: false, error: "You are already in a call" });

            const conversation = await Conversation.findById(conversationId).select('participants isGroup groupName');
            if (!conversation || !conversation.isGroup) return reply({ ok: false, error: "Group not found" });
            const members = conversation.participants.map(idOf);
            if (!members.includes(me)) return reply({ ok: false, error: "You are not a member of this group" });
            if (inGroupCall(me)) return reply({ ok: false, error: "You are already in a call" }); // re-check after the await
            if ([...groupCalls.values()].some((c) => c.conversationId === String(conversationId))) {
                return reply({ ok: false, error: "There is already a call in this group" });
            }

            // don't ring people who blocked the starter / whom the starter blocked
            const users = await User.find({ _id: { $in: members } }).select('blocked');
            const blockedOf = new Map(users.map((u) => [idOf(u), new Set((u.blocked || []).map(idOf))]));
            const ringTargets = members.filter((id) =>
                id !== me && onlineUsers.has(id) && !blockedOf.get(me)?.has(id) && !blockedOf.get(id)?.has(me)
            );

            const callId = crypto.randomUUID();
            const log = new CallLog({
                callId, callType, isGroup: true, conversation: conversation._id,
                caller: me, members, status: 'ringing',
            });
            await log.save();

            const call = {
                callId, conversationId: String(conversationId), callType, starter: me,
                members: new Set(members), participants: new Set([me]), ringed: new Set(ringTargets),
                logId: log._id, answeredAt: null,
            };
            groupCalls.set(callId, call);
            socket.join(roomOf(callId));
            socket.data.groupCalls.add(callId);

            const starter = await User.findById(me).select('username profilePicture');
            for (const target of ringTargets) {
                emitToUser(target, "group_call_incoming", {
                    callId,
                    conversationId: String(conversationId),
                    groupName: conversation.groupName,
                    callerId: me,
                    callerName: starter?.username,
                    callerAvatar: starter?.profilePicture,
                    callType,
                });
            }
            reply({ ok: true, callId });
        } catch (error) {
            console.error('group_call_start failed', error?.message || error);
            reply({ ok: false, error: "Could not start the call" });
        }
    });

    // { callId } -> ack { ok:true, participants:[userId already in the call, excluding me] } | { ok:false, error }
    socket.on("group_call_join", (payload, ack) => {
        const reply = typeof ack === 'function' ? ack : () => { };
        const call = groupCalls.get(payload?.callId);
        if (!call) return reply({ ok: false, error: "This call has ended" });
        if (!call.members.has(me)) return reply({ ok: false, error: "You are not part of this call" });
        const alreadyIn = call.participants.has(me);
        if (!alreadyIn && call.participants.size >= MAX_GROUP_CALL_PARTICIPANTS) {
            return reply({ ok: false, error: `Calls are limited to ${MAX_GROUP_CALL_PARTICIPANTS} people` });
        }

        const others = [...call.participants].filter((id) => id !== me);
        call.participants.add(me);
        socket.join(roomOf(call.callId));
        socket.data.groupCalls.add(call.callId);

        if (!alreadyIn) {
            socket.to(roomOf(call.callId)).emit("group_call_peer_joined", { callId: call.callId, userId: me });
            if (!call.answeredAt) {
                call.answeredAt = new Date();
                CallLog.findByIdAndUpdate(call.logId, { $set: { status: 'answered', answeredAt: call.answeredAt } }).catch(logError('group join'));
            }
        }
        reply({ ok: true, participants: others });
    });

    socket.on("group_call_leave", (payload) => {
        if (payload?.callId) leaveGroupCall(socket, io, onlineUsers, payload.callId);
    });

    // { callId, to, type:'offer'|'answer'|'candidate', data } -> relayed to `to` only, stamped with `from`
    socket.on("group_call_signal", (payload) => {
        const { callId, to, type, data } = payload || {};
        const call = groupCalls.get(callId);
        if (!call || !SIGNAL_TYPES.has(type)) return;
        // both ends must be in the call: a stranger can't inject signals, and nobody can signal outside
        if (!call.participants.has(me) || !call.participants.has(String(to)) || String(to) === me) return;
        emitToUser(to, "group_call_signal", { callId, from: me, type, data });
    });

    // closing the tab / losing the connection = leaving every group call this socket was in
    socket.on("disconnect", () => {
        for (const callId of [...socket.data.groupCalls]) leaveGroupCall(socket, io, onlineUsers, callId);
    });
};

module.exports = { handleVideoCallEvents, finalizeUserCalls, MAX_GROUP_CALL_PARTICIPANTS };
