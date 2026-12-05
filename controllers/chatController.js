const mongoose = require('mongoose');
const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const User = require('../models/User');
const CallLog = require('../models/CallLog');
const { uploadFileToCloudinary } = require("../config/cloudinaryConfig");
const response = require('../utils/responseHandler');
const { classifyMime, baseMime, sanitizeFileName } = require('../utils/mediaTypes');
const svc = require('../services/messageService');
const fs = require('fs');

const { idOf, makeCtx, emitToUser, shapeMessage, loadMessage, populateMessage } = svc;

const MAX_TEXT_LENGTH = 10000;
const EDIT_WINDOW_MS = 15 * 60 * 1000; // WhatsApp lets you edit for 15 minutes
const MAX_PINNED = 3;
const MAX_FORWARD_TARGETS = 5;
const MAX_FORWARD_MESSAGES = 20;
const FOREVER = new Date('9999-12-31T00:00:00.000Z');
const STALE_RINGING_MS = 2 * 60 * 1000;

// multer writes uploads to disk before we validate them; make sure rejected files don't pile up
const discardUpload = (file) => {
    if (file?.path) fs.unlink(file.path, () => { });
};

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ======================================================================= send

exports.sendMessage = async (req, res) => {
    const file = req.file;
    try {
        // The sender is always the authenticated user; never trust a senderId from the body.
        const senderId = String(req.user.userId);
        const { receiverId, conversationId, content, replyTo } = req.body;
        const ctx = makeCtx(req);

        // ---- who is this message for?
        let conversation = null;  // existing conversation (null until the first message of a new 1:1 chat)
        let otherUserId = null;   // the other person in a 1:1 chat

        if (conversationId) {
            if (!mongoose.isValidObjectId(conversationId)) {
                discardUpload(file);
                return response(res, 400, "Invalid conversation id");
            }
            conversation = await Conversation.findById(conversationId);
            if (!conversation) {
                discardUpload(file);
                return response(res, 404, "Conversation not found");
            }
            if (!svc.isParticipant(conversation, senderId)) {
                discardUpload(file);
                return response(res, 403, "You are not a member of this conversation");
            }
            if (!conversation.isGroup) {
                otherUserId = conversation.participants.map(idOf).find((id) => id !== senderId);
            }
        } else {
            if (!receiverId || !mongoose.isValidObjectId(receiverId)) {
                discardUpload(file);
                return response(res, 400, "A valid receiverId is required");
            }
            if (String(receiverId) === senderId) {
                discardUpload(file);
                return response(res, 400, "You cannot message yourself");
            }
            if (!(await User.exists({ _id: receiverId }))) {
                discardUpload(file);
                return response(res, 404, "Receiver not found");
            }
            otherUserId = String(receiverId);
            conversation = await svc.findDirectConversation(senderId, otherUserId);
        }

        // ---- validate the message BEFORE doing anything expensive (upload / creating a conversation)
        const fields = {};
        if (file) {
            const kind = classifyMime(file.mimetype);
            if (!kind) {
                discardUpload(file);
                return response(res, 400, 'Unsupported file type');
            }
            fields.contentType = kind;
            fields.mimeType = baseMime(file.mimetype);
            if (kind === 'document') {
                fields.fileName = sanitizeFileName(file.originalname);
                if (Number.isFinite(file.size)) fields.fileSize = file.size;
            }
            if (kind === 'audio') {
                const seconds = Number(req.body.duration);
                if (Number.isFinite(seconds) && seconds >= 0) fields.duration = Math.min(Math.round(seconds), 3600);
            }
        } else if (typeof content === 'string' && content.trim()) {
            fields.contentType = "text";
        } else {
            return response(res, 400, "Message content is requierd");
        }
        if (typeof content === 'string' && content.length > MAX_TEXT_LENGTH) {
            discardUpload(file);
            return response(res, 400, `Message is too long (max ${MAX_TEXT_LENGTH} characters)`);
        }
        if (typeof content === 'string' && content.trim()) fields.content = content;

        // you can't message someone you blocked
        if (otherUserId && (await svc.getBlockedIds(senderId)).has(otherUserId)) {
            discardUpload(file);
            return response(res, 403, "Unblock this contact to send messages");
        }

        // replying: the quoted message must belong to this conversation and be visible to the sender
        if (replyTo) {
            const quoted = mongoose.isValidObjectId(replyTo) && conversation
                ? await Message.findOne({ _id: replyTo, conversation: conversation._id, deletedFor: { $ne: senderId } })
                : null;
            if (!quoted) {
                discardUpload(file);
                return response(res, 400, "The message you are replying to was not found");
            }
            fields.replyTo = quoted._id;
        }

        if (file) {
            const uploadFile = await uploadFileToCloudinary(file);
            if (!uploadFile?.secure_url) {
                return response(res, 400, "Failed to upload media")
            }
            fields.imageOrVideoUrl = uploadFile.secure_url;
        }

        if (!conversation) conversation = await svc.getOrCreateDirectConversation(senderId, otherUserId);

        const message = await svc.createMessage(ctx, { conversation, senderId, fields });
        return response(res, 201, "Message send successfully", shapeMessage(message, senderId));
    } catch (error) {
        discardUpload(file);
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};

// ======================================================================= conversations

exports.getConversation = async (req, res) => {
    const userId = String(req.user.userId);
    try {
        const conversations = await Conversation.find({ participants: userId })
            .populate("participants", svc.USER_PRESENCE)
            .populate({
                path: "lastMessage",
                populate: { path: "sender receiver", select: svc.USER_PUBLIC },
            }).sort({ updatedAt: -1 });

        const [counts, blockedIds] = await Promise.all([
            svc.getUnreadCounts(userId, conversations.map((c) => c._id)),
            svc.getBlockedIds(userId),
        ]);

        const data = conversations.map((conversation) =>
            svc.viewConversation(conversation, userId, {
                unreadCount: counts.get(String(conversation._id)) || 0,
                blockedIds,
            })
        );

        return response(res, 200, 'conversation get successfully', data)
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal sever error");
    }
};

//get messages of specfic conversation
exports.getMessages = async (req, res) => {
    const { conversationId } = req.params;
    const userId = String(req.user.userId);
    try {
        if (!mongoose.isValidObjectId(conversationId)) {
            return response(res, 400, "Invalid conversation id");
        }

        const conversation = await Conversation.findById(conversationId);
        if (!conversation) {
            return response(res, 404, "Conversation not found")
        };

        if (!svc.isParticipant(conversation, userId)) {
            return response(res, 403, "Not authorized to view this conversation")
        }

        const messages = await populateMessage(
            Message.find({ conversation: conversationId, deletedFor: { $ne: userId } })
        ).sort("createdAt");

        // Opening a chat reads it: mark unread messages read AND tell their senders (live ticks)
        await svc.markRead(makeCtx(req), userId, { conversationId });

        return response(res, 200, "Message retriived", messages.map((m) => shapeMessage(m, userId)))
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};

exports.markAsRead = async (req, res) => {
    const { messageIds } = req.body || {};
    const userId = String(req.user.userId);

    try {
        if (!Array.isArray(messageIds) || messageIds.length === 0 || !messageIds.every(mongoose.isValidObjectId)) {
            return response(res, 400, "messageIds must be a non-empty array of valid ids");
        }

        const updated = await svc.markRead(makeCtx(req), userId, { messageIds });
        return response(res, 200, "Messageds marked as read", updated.map((m) => ({
            _id: m._id, conversation: m.conversation, messageStatus: m.messageStatus,
        })))
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
}

// ======================================================================= per-user chat settings

const parseMuteUntil = (body) => {
    if (body.mutedUntil) {
        const until = new Date(body.mutedUntil);
        if (!Number.isNaN(until.getTime()) && until > new Date()) return until;
        return null; // invalid / in the past
    }
    const hours = Number(body.muteHours);
    if (Number.isFinite(hours) && hours > 0) return new Date(Date.now() + hours * 3600 * 1000);
    return FOREVER; // "always"
};

// PUT /conversations/:conversationId/preferences  { archived?, pinned?, muted?, muteHours? | mutedUntil? }
exports.updatePreferences = async (req, res) => {
    const userId = String(req.user.userId);
    const { conversationId } = req.params;
    try {
        if (!mongoose.isValidObjectId(conversationId)) return response(res, 400, "Invalid conversation id");
        const conversation = await Conversation.findById(conversationId);
        if (!conversation) return response(res, 404, "Conversation not found");
        if (!svc.isParticipant(conversation, userId)) return response(res, 403, "Not authorized");

        const body = req.body || {};
        let pref = svc.getPreference(conversation, userId);
        if (!pref) {
            conversation.preferences.push({ user: userId });
            pref = svc.getPreference(conversation, userId);
        }

        if (typeof body.pinned === 'boolean' && body.pinned !== Boolean(pref.pinned)) {
            if (body.pinned) {
                const mine = await Conversation.find({ participants: userId }).select('preferences');
                const pinnedCount = mine.filter((c) =>
                    idOf(c._id) !== idOf(conversation._id) && Boolean(svc.getPreference(c, userId)?.pinned)
                ).length;
                if (pinnedCount >= MAX_PINNED) {
                    return response(res, 400, `You can pin up to ${MAX_PINNED} chats`);
                }
                pref.pinned = true;
                pref.pinnedAt = new Date();
            } else {
                pref.pinned = false;
                pref.pinnedAt = null;
            }
        }
        if (typeof body.archived === 'boolean') {
            pref.archived = body.archived;
            if (body.archived) { pref.pinned = false; pref.pinnedAt = null; } // archiving unpins
        }
        if (typeof body.muted === 'boolean') {
            if (!body.muted) pref.mutedUntil = null;
            else {
                const until = parseMuteUntil(body);
                if (!until) return response(res, 400, "mutedUntil must be a future date");
                pref.mutedUntil = until;
            }
        }

        await conversation.save();

        const [full, counts, blockedIds] = await Promise.all([
            svc.loadConversation(conversation._id),
            svc.getUnreadCounts(userId, [conversation._id]),
            svc.getBlockedIds(userId),
        ]);
        const view = svc.viewConversation(full, userId, { unreadCount: counts.get(idOf(conversation._id)) || 0, blockedIds });

        // the user's other tabs / devices
        emitToUser(makeCtx(req), userId, 'conversation_updated', view);
        return response(res, 200, "Preferences updated", view);
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};

// ======================================================================= message actions

// shared guard: the message exists and the user is in its conversation and hasn't deleted it
const loadVisibleMessage = async (messageId, userId) => {
    if (!mongoose.isValidObjectId(messageId)) return { error: [400, "Invalid message id"] };
    const message = await Message.findById(messageId);
    if (!message) return { error: [404, "Message not found"] };
    const conversation = await Conversation.findById(message.conversation);
    if (!conversation || !svc.isParticipant(conversation, userId)) return { error: [403, "Not authorized"] };
    if ((message.deletedFor || []).some((id) => idOf(id) === String(userId))) return { error: [404, "Message not found"] };
    return { message, conversation };
};

// Everyone in the conversation gets their own view of the updated message
const broadcastMessageUpdated = async (ctx, conversation, messageId, event = 'message_updated') => {
    const fresh = await loadMessage(messageId);
    for (const participant of conversation.participants.map(idOf)) {
        if (fresh.deletedFor?.some((id) => idOf(id) === participant)) continue; // hidden from them (e.g. they blocked the sender)
        emitToUser(ctx, participant, event, shapeMessage(fresh, participant));
    }
    return fresh;
};

// PUT /messages/:messageId   { content }
exports.editMessage = async (req, res) => {
    const userId = String(req.user.userId);
    try {
        const { message, conversation, error } = await loadVisibleMessage(req.params.messageId, userId);
        if (error) return response(res, error[0], error[1]);

        if (idOf(message.sender) !== userId) return response(res, 403, "You can only edit your own messages");
        if (message.deletedForEveryone) return response(res, 400, "This message was deleted");
        if (message.contentType !== 'text') return response(res, 400, "Only text messages can be edited");
        if (Date.now() - new Date(message.createdAt).getTime() > EDIT_WINDOW_MS) {
            return response(res, 400, "Messages can only be edited for 15 minutes");
        }
        const content = req.body?.content;
        if (typeof content !== 'string' || !content.trim()) return response(res, 400, "Message content is requierd");
        if (content.length > MAX_TEXT_LENGTH) return response(res, 400, `Message is too long (max ${MAX_TEXT_LENGTH} characters)`);

        message.content = content;
        message.editedAt = new Date();
        message.linkPreview = null;
        await message.save();

        const ctx = makeCtx(req);
        const fresh = await broadcastMessageUpdated(ctx, conversation, message._id);
        if (idOf(conversation.lastMessage) === idOf(message._id)) {
            await svc.emitConversationUpdated(ctx, conversation._id);
        }
        svc.attachLinkPreview(ctx, fresh, conversation.participants.map(idOf), (fresh.deletedFor || []).map(idOf));

        return response(res, 200, "Message edited", shapeMessage(fresh, userId));
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};

// DELETE /messages/:messageId?scope=everyone|me   (default: everyone, as before)
exports.deleteMessage = async (req, res) => {
    const userId = String(req.user.userId);
    try {
        const scope = String(req.query?.scope ?? req.body?.scope ?? 'everyone').toLowerCase();
        if (scope !== 'everyone' && scope !== 'me') return response(res, 400, "scope must be 'everyone' or 'me'");

        const { message, conversation, error } = await loadVisibleMessage(req.params.messageId, userId);
        if (error) return response(res, error[0], error[1]);
        const ctx = makeCtx(req);

        if (scope === 'me') {
            await Message.updateOne({ _id: message._id }, { $addToSet: { deletedFor: userId } });
            // only the requester's own tabs need to hear about it
            emitToUser(ctx, userId, 'message_deleted', { deletedMessageId: idOf(message._id) });
            return response(res, 200, "Message deleted for you", { messageId: idOf(message._id) });
        }

        if (idOf(message.sender) !== userId) return response(res, 403, "Not authorized to delete this message for everyone");

        if (!message.deletedForEveryone) {
            message.deletedForEveryone = true;
            message.content = '';
            message.imageOrVideoUrl = undefined;
            message.fileName = undefined;
            message.fileSize = undefined;
            message.mimeType = undefined;
            message.duration = undefined;
            message.linkPreview = null;
            message.replyTo = null;
            message.reactions = [];
            message.starredBy = [];
            await message.save();
        }

        const fresh = await broadcastMessageUpdated(ctx, conversation, message._id);
        if (idOf(conversation.lastMessage) === idOf(message._id)) {
            await svc.emitConversationUpdated(ctx, conversation._id);
        }
        return response(res, 200, "Message deleted for everyone", shapeMessage(fresh, userId));
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};

// POST /messages/forward   { messageIds: [id], conversationIds?: [id], userIds?: [id] }  (messageId also accepted)
exports.forwardMessages = async (req, res) => {
    const userId = String(req.user.userId);
    try {
        const body = req.body || {};
        const messageIds = [...new Set([].concat(body.messageIds ?? body.messageId ?? []).map(String))];
        const conversationIds = [...new Set([].concat(body.conversationIds ?? body.conversationId ?? []).map(String))];
        const userIds = [...new Set([].concat(body.userIds ?? body.receiverIds ?? []).map(String))].filter((id) => id !== userId);

        if (!messageIds.length || !messageIds.every(mongoose.isValidObjectId)) return response(res, 400, "messageIds must be valid ids");
        if (messageIds.length > MAX_FORWARD_MESSAGES) return response(res, 400, `You can forward up to ${MAX_FORWARD_MESSAGES} messages at once`);
        if (!conversationIds.every(mongoose.isValidObjectId) || !userIds.every(mongoose.isValidObjectId)) {
            return response(res, 400, "Invalid forward target");
        }
        if (conversationIds.length + userIds.length === 0) return response(res, 400, "Choose at least one chat to forward to");
        if (conversationIds.length + userIds.length > MAX_FORWARD_TARGETS) {
            return response(res, 400, `You can forward to up to ${MAX_FORWARD_TARGETS} chats at once`);
        }

        // sources: must be visible to me and still have content
        const sources = [];
        for (const messageId of messageIds) {
            const { message, error } = await loadVisibleMessage(messageId, userId);
            if (error) return response(res, error[0], error[1]);
            if (message.deletedForEveryone || message.contentType === 'system') {
                return response(res, 400, "This message can't be forwarded");
            }
            sources.push(message);
        }
        sources.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

        // targets
        const blockedIds = await svc.getBlockedIds(userId);
        const targets = [];
        for (const conversationId of conversationIds) {
            const conversation = await Conversation.findById(conversationId);
            if (!conversation || !svc.isParticipant(conversation, userId)) return response(res, 403, "You can't forward to that chat");
            if (!conversation.isGroup) {
                const other = conversation.participants.map(idOf).find((id) => id !== userId);
                if (blockedIds.has(other)) return response(res, 403, "Unblock this contact to send messages");
            }
            targets.push(conversation);
        }
        for (const targetUserId of userIds) {
            if (blockedIds.has(targetUserId)) return response(res, 403, "Unblock this contact to send messages");
            if (!(await User.exists({ _id: targetUserId }))) return response(res, 404, "User not found");
            targets.push(await svc.getOrCreateDirectConversation(userId, targetUserId));
        }

        const ctx = makeCtx(req);
        const created = [];
        for (const conversation of targets) {
            for (const source of sources) {
                const fields = {
                    contentType: source.contentType,
                    content: source.content,
                    imageOrVideoUrl: source.imageOrVideoUrl,
                    fileName: source.fileName,
                    fileSize: source.fileSize,
                    mimeType: source.mimeType,
                    duration: source.duration,
                    linkPreview: source.linkPreview || null,
                    forwarded: true,
                };
                const message = await svc.createMessage(ctx, { conversation, senderId: userId, fields });
                created.push(shapeMessage(message, userId));
            }
        }
        return response(res, 201, "Message forwarded", created);
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};

// PUT /messages/:id/star {starred?: boolean}  (toggles when omitted) -- POST stars, DELETE un-stars
const setStar = (forced) => async (req, res) => {
    const userId = String(req.user.userId);
    try {
        const { message, error } = await loadVisibleMessage(req.params.messageId, userId);
        if (error) return response(res, error[0], error[1]);
        if (message.deletedForEveryone || message.contentType === 'system') return response(res, 400, "This message can't be starred");

        const isStarred = (message.starredBy || []).some((id) => idOf(id) === userId);
        const want = forced ?? (typeof req.body?.starred === 'boolean' ? req.body.starred : !isStarred);

        await Message.updateOne(
            { _id: message._id },
            want ? { $addToSet: { starredBy: userId } } : { $pull: { starredBy: userId } },
        );
        const fresh = await loadMessage(message._id);
        const shaped = shapeMessage(fresh, userId);
        emitToUser(makeCtx(req), userId, 'message_updated', shaped); // keep my other tabs in sync
        return response(res, 200, want ? "Message starred" : "Message unstarred", shaped);
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};
exports.starMessage = setStar(undefined);
exports.starMessageOn = setStar(true);
exports.starMessageOff = setStar(false);

// GET /messages/starred
exports.getStarred = async (req, res) => {
    const userId = String(req.user.userId);
    try {
        // only chats I'm still in
        const mine = await Conversation.find({ participants: userId }).select('_id');
        const messages = await Message.find({
            conversation: { $in: mine.map((c) => c._id) },
            starredBy: userId,
            deletedFor: { $ne: userId },
            deletedForEveryone: { $ne: true },
        })
            .populate('sender', svc.USER_PUBLIC)
            .sort({ createdAt: -1 })
            .limit(500);
        return response(res, 200, "Starred messages", messages.map((m) => shapeMessage(m, userId)));
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};

// GET /messages/:messageId/info  (sender only)
//  -> { messageId, conversationId, messageStatus, sentAt, delivered:[{user,at}], read:[{user,at}], pending:[user] }
exports.getMessageInfo = async (req, res) => {
    const userId = String(req.user.userId);
    try {
        const { message, conversation, error } = await loadVisibleMessage(req.params.messageId, userId);
        if (error) return response(res, error[0], error[1]);
        if (idOf(message.sender) !== userId) return response(res, 403, "Only the sender can see message info");

        const everyone = await User.find({ _id: { $in: conversation.participants.map(idOf).filter((id) => id !== userId) } })
            .select(svc.USER_PUBLIC);
        const byId = new Map(everyone.map((u) => [idOf(u), { _id: idOf(u), username: u.username, profilePicture: u.profilePicture }]));
        const person = (id) => byId.get(idOf(id)) || { _id: idOf(id) };

        const read = (message.readBy || []).map((r) => ({ user: person(r.user), at: r.at }));
        const readIds = new Set(read.map((r) => r.user._id));
        // anyone who read it has also received it
        const delivered = (message.deliveredTo || [])
            .filter((r) => !readIds.has(idOf(r.user)))
            .map((r) => ({ user: person(r.user), at: r.at }))
            .concat(read);
        const deliveredIds = new Set(delivered.map((r) => r.user._id));
        const pending = [...byId.values()].filter((u) => !deliveredIds.has(u._id));

        return response(res, 200, "Message info", {
            messageId: idOf(message._id),
            conversationId: idOf(message.conversation),
            messageStatus: message.messageStatus,
            sentAt: message.createdAt,
            delivered,
            read,
            pending,
        });
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};

// GET /conversations/:conversationId/search?q=text  -> shaped messages, newest first (max 100)
exports.searchMessages = async (req, res) => {
    const userId = String(req.user.userId);
    const { conversationId } = req.params;
    try {
        if (!mongoose.isValidObjectId(conversationId)) return response(res, 400, "Invalid conversation id");
        const q = String(req.query?.q ?? '').trim();
        if (q.length < 1) return response(res, 400, "Search text is required");
        if (q.length > 100) return response(res, 400, "Search text is too long");

        const conversation = await Conversation.findById(conversationId);
        if (!conversation) return response(res, 404, "Conversation not found");
        if (!svc.isParticipant(conversation, userId)) return response(res, 403, "Not authorized to view this conversation");

        // user text is escaped: it is searched for literally, never run as a pattern
        const pattern = new RegExp(escapeRegex(q), 'i');
        const messages = await populateMessage(Message.find({
            conversation: conversationId,
            deletedFor: { $ne: userId },
            deletedForEveryone: { $ne: true },
            contentType: { $ne: 'system' },
            $or: [{ content: pattern }, { fileName: pattern }],
        })).sort({ createdAt: -1 }).limit(100);

        return response(res, 200, "Search results", messages.map((m) => shapeMessage(m, userId)));
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};

// ======================================================================= call history

// GET /calls -> calls I was part of, newest first (max 100)
exports.getCalls = async (req, res) => {
    const userId = String(req.user.userId);
    try {
        const logs = await CallLog.find({ $or: [{ caller: userId }, { receiver: userId }, { members: userId }] })
            .populate('caller', svc.USER_PUBLIC)
            .populate('receiver', svc.USER_PUBLIC)
            .sort({ createdAt: -1 })
            .limit(100);

        const groupIds = [...new Set(logs.filter((l) => l.isGroup && l.conversation).map((l) => idOf(l.conversation)))];
        const groups = groupIds.length ? await Conversation.find({ _id: { $in: groupIds } }).select('groupName') : [];
        const nameById = new Map(groups.map((g) => [idOf(g), g.groupName]));

        // A call still "ringing" long after it started never got a hang-up (e.g. the server restarted): it was missed
        const staleBefore = Date.now() - STALE_RINGING_MS;
        const statusOf = (log) =>
            log.status === 'ringing' && !log.endedAt && new Date(log.startedAt || log.createdAt).getTime() < staleBefore
                ? 'missed'
                : log.status;

        const data = logs.map((log) => {
            const item = {
                _id: log._id,
                callType: log.callType,
                isGroup: Boolean(log.isGroup),
                conversation: log.conversation ? idOf(log.conversation) : null,
                status: statusOf(log),
                caller: log.caller,
                receiver: log.receiver || null,
                startedAt: log.startedAt,
                endedAt: log.endedAt || undefined,
                duration: log.duration || 0,
                createdAt: log.createdAt,
            };
            if (log.isGroup) item.groupName = nameById.get(idOf(log.conversation));
            return item;
        });
        return response(res, 200, "Call history", data);
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};
