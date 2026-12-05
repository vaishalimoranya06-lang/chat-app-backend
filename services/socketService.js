const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const User = require("../models/User");
const Message = require("../models/Message");
const { handleVideoCallEvents, finalizeUserCalls } = require("./video-call-events");
const svc = require("./messageService");
const { corsOrigin } = require("../config/corsConfig");


//Map to store online users -> userId , socketId
const onlineUsers = new Map();

//Map to track typing status -> [conversation]: boolean
const typingUsers = new Map();

// Minimal Cookie header parser (we only need the auth cookie)
const parseCookies = (header = "") => {
    const cookies = {};
    for (const part of header.split(";")) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        const key = part.slice(0, index).trim();
        try {
            cookies[key] = decodeURIComponent(part.slice(index + 1).trim());
        } catch {
            // malformed cookie value: ignore
        }
    }
    return cookies;
};

const initializeSocket = (server) => {
    const io = new Server(server, {
        cors: {
            origin: corsOrigin,
            credentials: true,
            methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
        },
        pingTimeout: 60000, //DISCONNECT intactive users or sockets after 60s
    })

    // Authenticate every connection from the same httpOnly JWT cookie the REST API uses.
    // Previously the client simply *claimed* a userId via "user_connected", so anyone could
    // impersonate any user and receive their messages and calls.
    io.use((socket, next) => {
        try {
            const { auth_token: token } = parseCookies(socket.handshake.headers.cookie);
            if (!token) return next(new Error("unauthorized"));

            const decoded = jwt.verify(token, process.env.JWT_SECRET);
            socket.userId = String(decoded.userId);
            next();
        } catch (error) {
            next(new Error("unauthorized"));
        }
    });

    // emit helpers + message service all work off { io, online }
    const ctx = { io, online: onlineUsers };

    //when a new socket connection is established
    // NOTE: this callback must stay synchronous. If it awaited the DB before registering the
    // handlers below, any event the client emits in that window would be silently dropped.
    io.on("connection", (socket) => {
        const userId = socket.userId;
        console.log(`User connected: ${userId} (${socket.id})`)

        // mark the user online
        onlineUsers.set(userId, socket.id);
        socket.join(userId) // join a personal room for direct emits (messages, typing, calls...)

        //notify all users that this user is now online (DB writes happen in the background)
        const connectedAt = new Date();
        io.emit("user_status", { userId, isOnline: true, lastSeen: connectedAt });

        // Messages sent while this user was offline become "delivered" now. The previous lastSeen bounds the
        // search, so it must be read BEFORE it is overwritten.
        User.findById(userId).select("lastSeen")
            .then(async (user) => {
                const since = user?.lastSeen || new Date(Date.now() - 7 * 24 * 3600 * 1000);
                await User.findByIdAndUpdate(userId, { isOnline: true, lastSeen: connectedAt });
                await svc.markPendingDelivered(ctx, userId, since);
            })
            .catch((error) => console.error('Error marking user online / delivering pending messages', error));

        //Return online status of requested user
        socket.on("get_user_status", (requestedUserId, callback) => {
            if (typeof callback !== "function") return;
            const isOnline = onlineUsers.has(String(requestedUserId))
            callback({
                userId: requestedUserId,
                isOnline,
                lastSeen: isOnline ? new Date() : null,
            })
        })

        //update messages as read and notify their senders (a group message turns "read" only when everyone read it)
        socket.on("message_read", async ({ messageIds } = {}) => {
            try {
                if (!Array.isArray(messageIds) || messageIds.length === 0 || messageIds.length > 500) return;
                if (!messageIds.every((id) => mongoose.isValidObjectId(id))) return;
                // markRead only touches messages in conversations this user belongs to, never their own
                await svc.markRead(ctx, userId, { messageIds });
            } catch (error) {
                console.error('Error updating message read status', error)
            }
        })

        // Who should hear about my typing? The other participants of the conversation. This is verified
        // server-side: a client can't make us relay typing to people outside the conversation.
        const typingTargets = async ({ conversationId, receiverId, receiverIds } = {}) => {
            const meta = await svc.getConversationMeta(conversationId);
            if (!meta || !meta.participants.includes(userId)) return [];
            const others = meta.participants.filter((id) => id !== userId);
            const requested = [...(Array.isArray(receiverIds) ? receiverIds : []), receiverId].filter(Boolean).map(String);
            if (requested.length === 0) return others;
            return [...new Set(requested)].filter((id) => others.includes(id));
        };

        const relayTyping = (targets, conversationId, isTyping) => {
            if (targets.length) io.to(targets).emit("user_typing", { userId, conversationId, isTyping });
        };

        //handle typing start event and auto_stop after 3s
        socket.on("typing_start", async (payload = {}) => {
            try {
                const { conversationId } = payload;
                if (!conversationId) return;
                const targets = await typingTargets(payload);
                if (!targets.length) return;

                if (!typingUsers.has(userId)) typingUsers.set(userId, {});
                const userTyping = typingUsers.get(userId)
                userTyping[conversationId] = true;

                //clear any exiting timeout
                if (userTyping[`${conversationId}_timeout`]) {
                    clearTimeout(userTyping[`${conversationId}_timeout`])
                }

                //auto_stop after 3s
                userTyping[`${conversationId}_timeout`] = setTimeout(() => {
                    userTyping[conversationId] = false;
                    relayTyping(targets, conversationId, false);
                }, 3000)

                relayTyping(targets, conversationId, true);
            } catch (error) {
                console.error('Error handling typing_start', error)
            }
        })


        socket.on("typing_stop", async (payload = {}) => {
            try {
                const { conversationId } = payload;
                if (!conversationId) return;

                if (typingUsers.has(userId)) {
                    const userTyping = typingUsers.get(userId);
                    userTyping[conversationId] = false

                    if (userTyping[`${conversationId}_timeout`]) {
                        clearTimeout(userTyping[`${conversationId}_timeout`])
                        delete userTyping[`${conversationId}_timeout`]
                    }
                };

                relayTyping(await typingTargets(payload), conversationId, false);
            } catch (error) {
                console.error('Error handling typing_stop', error)
            }
        })

        //Add or update reaction on message
        socket.on("add_reaction", async ({ messageId, emoji } = {}) => {
            try {
                if (!messageId || !emoji || typeof emoji !== "string" || emoji.length > 16) return;
                if (!mongoose.isValidObjectId(messageId)) return;

                // The reacting user is the authenticated socket user, not whatever the client claims
                const reactionUserId = userId;

                const message = await Message.findById(messageId);
                if (!message || message.deletedForEveryone) return;
                if ((message.deletedFor || []).some((id) => String(id) === reactionUserId)) return;

                // Only members of the conversation (the 2 people, or the whole group) may react
                const meta = await svc.getConversationMeta(message.conversation);
                if (!meta || !meta.participants.includes(reactionUserId)) return;

                const exitingIndex = message.reactions.findIndex(
                    (r) => r.user.toString() === reactionUserId
                )

                if (exitingIndex > -1) {
                    const exiting = message.reactions[exitingIndex];
                    if (exiting.emoji === emoji) {
                        //remove same reaction
                        message.reactions.splice(exitingIndex, 1)
                    } else {
                        //change emoji
                        message.reactions[exitingIndex].emoji = emoji;
                    }
                } else {

                    //add new reaction
                    message.reactions.push({ user: reactionUserId, emoji });
                }

                await message.save();

                const populatedMessage = await Message.findById(message._id)
                    .populate("reactions.user", "username")

                svc.emitToUsers(ctx, meta.participants, "reaction_update", {
                    messageId,
                    conversationId: String(message.conversation),
                    reactions: populatedMessage.reactions,
                })
            } catch (error) {
                console.log("Error hnadling reaction", error)
            }
        }
        );

        //handle video / audio / group call events
        handleVideoCallEvents(socket, io, onlineUsers);

        //handle disconnection and mark user offline

        const handleDisconnected = async () => {
            try {
                // The user may still be connected from another tab / a newer socket (refresh, reconnect).
                // socket.io has already removed this socket from the room, so anything left is another socket.
                const remaining = io.sockets.adapter.rooms.get(userId);
                if (remaining && remaining.size > 0) {
                    onlineUsers.set(userId, [...remaining][0]);
                    return;
                }

                onlineUsers.delete(userId);

                //clear all typing timesouts
                if (typingUsers.has(userId)) {
                    const userTyping = typingUsers.get(userId);
                    Object.keys(userTyping).forEach((key) => {
                        if (key.endsWith('_timeout')) clearTimeout(userTyping[key])
                    })

                    typingUsers.delete(userId)
                }

                const lastSeen = new Date();

                // Broadcast first: a DB hiccup must not leave everyone thinking this user is still online
                io.emit("user_status", { userId, isOnline: false, lastSeen })
                console.log(`user ${userId} disconnection`)

                await finalizeUserCalls(io, onlineUsers, userId); // hang up their 1:1 calls and log them
                await User.findByIdAndUpdate(userId, {
                    isOnline: false,
                    lastSeen,
                })
            } catch (error) {
                console.error("Error handling disconnection", error)
            }
        }

        //didconnect event
        socket.on("disconnect", handleDisconnected)
    });

    //attach the online user map to the coket server for external user
    io.socketUserMap = onlineUsers;
    return io;
};

module.exports = initializeSocket;
