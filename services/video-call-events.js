// Signaling for 1:1 video/audio calls.
// All events are routed by *user id* (onlineUsers: userId -> socketId).
// The sender is always taken from socket.userId (set on "user_connected"), never trusted from the client.

const handleVideoCallEvents = (socket, io, onlineUsers) => {
    // Emit `event` to a user by id. Returns false if that user is offline.
    const emitToUser = (userId, event, payload) => {
        const targetSocketId = userId && onlineUsers.get(String(userId));
        if (!targetSocketId) return false;
        io.to(targetSocketId).emit(event, payload);
        return true;
    };

    const callFailed = (callId, reason) => socket.emit("call_failed", { callId, reason });

    // Caller -> receiver: start ringing
    socket.on("initiate_call", ({ callerId, receiverId, callType, callId, callerInfo }) => {
        const delivered = emitToUser(receiverId, "incoming_call", {
            callerId: socket.userId || callerId,
            callerName: callerInfo?.username,
            callerAvatar: callerInfo?.profilePicture,
            callId,
            callType,
        });

        if (!delivered) {
            console.log(`server: receiver ${receiverId} is offline`);
            callFailed(callId, "User is offline");
        }
    });

    // Receiver -> caller: call answered (caller then creates the WebRTC offer)
    socket.on("accept_call", ({ callerId, callId, receiverInfo }) => {
        const delivered = emitToUser(callerId, "call_accepted", {
            receiverId: socket.userId,
            receiverName: receiverInfo?.username,
            receiverAvatar: receiverInfo?.profilePicture,
            callId,
        });
        if (!delivered) callFailed(callId, "Caller is offline");
    });

    // Receiver -> caller: call declined
    socket.on("reject_call", ({ callerId, callId }) => {
        emitToUser(callerId, "call_rejected", { receiverId: socket.userId, callId });
    });

    // Either side -> other side: hang up / cancel
    socket.on("end_call", ({ participantId, callId }) => {
        emitToUser(participantId, "call_ended", { senderId: socket.userId, callId });
    });

    // WebRTC signaling relay
    socket.on("webrtc_offer", ({ offer, receiverId, callId }) => {
        const delivered = emitToUser(receiverId, "webrtc_offer", {
            offer,
            senderId: socket.userId,
            callId,
        });
        if (!delivered) callFailed(callId, "User is offline");
    });

    socket.on("webrtc_answer", ({ answer, receiverId, callId }) => {
        emitToUser(receiverId, "webrtc_answer", {
            answer,
            senderId: socket.userId,
            callId,
        });
    });

    socket.on("webrtc_ice_candidate", ({ candidate, receiverId, callId }) => {
        emitToUser(receiverId, "webrtc_ice_candidate", {
            candidate,
            senderId: socket.userId,
            callId,
        });
    });
};

module.exports = { handleVideoCallEvents };
