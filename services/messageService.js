// Shared message logic: creating + delivering messages, delivery/read receipts, per-user unread counts,
// and shaping messages / conversations for ONE viewer (so personal data such as starredBy, deletedFor and
// other people's preferences never leaves the server).
//
// `ctx` = { io, online } where `online` is the userId -> socketId map. Every emit goes to the target
// user's personal room (all of their tabs), but only if they are online.

const mongoose = require('mongoose');
const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const User = require('../models/User');
const { extractFirstUrl, fetchLinkPreview } = require('./linkPreviewService');

const USER_PUBLIC = 'username profilePicture';
const USER_PRESENCE = 'username profilePicture isOnline lastSeen about';

const idOf = (value) => String(value?._id ?? value);
const makeCtx = (req) => ({ io: req.io, online: req.socketUserMap });

// ---- emitting ---------------------------------------------------------------------------------
const isOnline = (ctx, userId) => Boolean(ctx?.online?.has(String(userId)));

const emitToUser = (ctx, userId, event, payload) => {
    if (!ctx?.io || !isOnline(ctx, userId)) return false;
    ctx.io.to(String(userId)).emit(event, payload);
    return true;
};

const emitToUsers = (ctx, userIds, event, payload) =>
    [...new Set(userIds.map(String))].forEach((id) => emitToUser(ctx, id, event, payload));

// ---- tiny conversation cache (typing events must not hit the DB every keystroke) ----------------
const META_TTL_MS = 30 * 1000;
const metaCache = new Map();

const getConversationMeta = async (conversationId) => {
    if (!mongoose.isValidObjectId(conversationId)) return null;
    const key = String(conversationId);
    const hit = metaCache.get(key);
    if (hit && hit.expires > Date.now()) return hit.meta;

    const conversation = await Conversation.findById(key).select('participants isGroup');
    if (!conversation) return null;
    const meta = { participants: conversation.participants.map(idOf), isGroup: Boolean(conversation.isGroup) };
    metaCache.set(key, { meta, expires: Date.now() + META_TTL_MS });
    return meta;
};
const invalidateConversation = (conversationId) => metaCache.delete(String(conversationId));

// ---- shaping ----------------------------------------------------------------------------------
const toPlain = (doc) => (doc && typeof doc.toObject === 'function' ? doc.toObject() : { ...doc });

// A message as ONE viewer sees it
const shapeMessage = (message, viewerId) => {
    if (!message) return message;
    const out = toPlain(message);
    out.starred = (out.starredBy || []).some((id) => idOf(id) === String(viewerId));
    delete out.starredBy;
    delete out.deletedFor;
    delete out.deliveredTo; // per-recipient receipts are served by GET /messages/:id/info
    delete out.readBy;
    delete out.__v;
    return out;
};

const populateMessage = (query) =>
    query
        .populate('sender', USER_PUBLIC)
        .populate('receiver', USER_PUBLIC)
        .populate({
            path: 'replyTo',
            select: 'sender content contentType imageOrVideoUrl fileName duration deletedForEveryone',
            populate: { path: 'sender', select: 'username' },
        });

const loadMessage = (id) => populateMessage(Message.findById(id));

const loadConversation = (id) =>
    Conversation.findById(id)
        .populate('participants', USER_PRESENCE)
        .populate({ path: 'lastMessage', populate: { path: 'sender receiver', select: USER_PUBLIC } });

const mutedUntilOf = (pref) => {
    const until = pref?.mutedUntil ? new Date(pref.mutedUntil) : null;
    return until && until > new Date() ? until : null;
};

const getPreference = (conversation, userId) =>
    (conversation.preferences || []).find((p) => idOf(p.user) === String(userId));

// A conversation as ONE viewer sees it: their own unread count + their own archive/pin/mute settings
const viewConversation = (conversation, viewerId, { unreadCount = 0, blockedIds = null } = {}) => {
    const out = toPlain(conversation);
    const viewer = String(viewerId);
    const pref = getPreference(out, viewer);
    const mutedUntil = mutedUntilOf(pref);

    out.myPreferences = {
        archived: Boolean(pref?.archived),
        pinned: Boolean(pref?.pinned),
        pinnedAt: pref?.pinnedAt || null,
        muted: Boolean(mutedUntil),
        mutedUntil,
    };
    delete out.preferences;
    out.unreadCount = unreadCount;

    if (out.lastMessage && typeof out.lastMessage === 'object' && out.lastMessage.sender !== undefined) {
        const hidden = (out.lastMessage.deletedFor || []).some((id) => idOf(id) === viewer);
        out.lastMessage = hidden ? null : shapeMessage(out.lastMessage, viewer);
    }
    if (!out.isGroup && blockedIds) {
        const other = (out.participants || []).find((p) => idOf(p) !== viewer);
        out.blockedByMe = Boolean(other) && blockedIds.has(idOf(other));
    }
    return out;
};

// ---- unread counts (per user, from the messages themselves) --------------------------------------
// A message is unread for U when: someone else sent it, it's not a system message, U hasn't read it,
// U hasn't deleted it for themselves, and it wasn't deleted for everyone.
const getUnreadCounts = async (userId, conversationIds) => {
    const counts = new Map();
    if (!conversationIds.length) return counts;
    // NOTE: aggregate() does not cast strings to ObjectIds like find() does.
    const uid = new mongoose.Types.ObjectId(String(userId));
    const rows = await Message.aggregate([
        {
            $match: {
                conversation: { $in: conversationIds.map((id) => new mongoose.Types.ObjectId(String(id))) },
                sender: { $ne: uid },
                contentType: { $ne: 'system' },
                deletedForEveryone: { $ne: true },
                deletedFor: { $ne: uid },
                'readBy.user': { $ne: uid },
                // messages stored before per-user receipts existed carry only messageStatus
                $or: [{ receiver: { $ne: uid } }, { messageStatus: { $ne: 'read' } }],
            },
        },
        { $group: { _id: '$conversation', count: { $sum: 1 } } },
    ]);
    rows.forEach((row) => counts.set(String(row._id), row.count));
    return counts;
};

const getBlockedIds = async (userId) => {
    const user = await User.findById(userId).select('blocked');
    return new Set((user?.blocked || []).map(idOf));
};

// Send each online member THEIR view of a conversation (own unread count + preferences)
const emitConversationUpdated = async (ctx, conversationId, onlyUserIds = null) => {
    const conversation = await loadConversation(conversationId);
    if (!conversation) return;
    const members = (onlyUserIds || conversation.participants).map(idOf);
    for (const memberId of [...new Set(members)]) {
        if (!isOnline(ctx, memberId)) continue;
        const [counts, blockedIds] = await Promise.all([
            getUnreadCounts(memberId, [conversation._id]),
            conversation.isGroup ? null : getBlockedIds(memberId),
        ]);
        emitToUser(ctx, memberId, 'conversation_updated', viewConversation(conversation, memberId, {
            unreadCount: counts.get(String(conversation._id)) || 0,
            blockedIds,
        }));
    }
};

// ---- delivery / read status -----------------------------------------------------------------------
// 'delivered' / 'read' only once EVERY other participant has received / read it.
const computeStatus = (message, participantIds) => {
    const sender = idOf(message.sender);
    const others = participantIds.filter((id) => id !== sender);
    if (!others.length) return 'send';
    const read = new Set((message.readBy || []).map((r) => idOf(r.user)));
    const delivered = new Set([...(message.deliveredTo || []).map((r) => idOf(r.user)), ...read]);
    if (others.every((id) => read.has(id))) return 'read';
    if (others.every((id) => delivered.has(id))) return 'delivered';
    return 'send';
};

// Persist a recomputed status for the given (already fresh) messages and tell their senders
const applyStatuses = async (ctx, messages, metas, actorId) => {
    const byStatus = new Map();
    for (const message of messages) {
        const meta = metas.get(idOf(message.conversation));
        if (!meta) continue;
        const next = computeStatus(message, meta.participants);
        if (next === message.messageStatus) continue;
        if (!byStatus.has(next)) byStatus.set(next, []);
        byStatus.get(next).push(message);
    }
    for (const [status, group] of byStatus) {
        await Message.updateMany({ _id: { $in: group.map((m) => m._id) } }, { $set: { messageStatus: status } });
        for (const message of group) {
            message.messageStatus = status;
            emitToUser(ctx, idOf(message.sender), 'message_status_update', {
                messageId: message._id,
                messageStatus: status,
                conversationId: idOf(message.conversation),
                userId: String(actorId),
            });
        }
    }
};

const loadMetas = async (messages) => {
    const metas = new Map();
    for (const conversationId of new Set(messages.map((m) => idOf(m.conversation)))) {
        metas.set(conversationId, await getConversationMeta(conversationId));
    }
    return metas;
};

// Record that `userId` has READ these messages (by id list, or everything unread in a conversation)
const markRead = async (ctx, userId, { messageIds, conversationId }) => {
    const uid = String(userId);
    const filter = {
        sender: { $ne: uid },
        contentType: { $ne: 'system' },
        deletedForEveryone: { $ne: true },
        deletedFor: { $ne: uid },
        'readBy.user': { $ne: uid },
    };
    if (messageIds) filter._id = { $in: messageIds };
    else filter.conversation = conversationId;

    const found = await Message.find(filter).select('conversation sender messageStatus');
    const metas = await loadMetas(found);
    // only a participant may read a conversation's messages
    const readable = found.filter((m) => metas.get(idOf(m.conversation))?.participants.includes(uid));
    if (!readable.length) return [];

    const ids = readable.map((m) => m._id);
    const at = new Date();
    await Message.updateMany({ _id: { $in: ids }, 'deliveredTo.user': { $ne: uid } }, { $push: { deliveredTo: { user: uid, at } } });
    await Message.updateMany({ _id: { $in: ids }, 'readBy.user': { $ne: uid } }, { $push: { readBy: { user: uid, at } } });

    const fresh = await Message.find({ _id: { $in: ids } }).select('conversation sender messageStatus deliveredTo readBy');
    await applyStatuses(ctx, fresh, metas, uid);
    return fresh;
};

// Record that `userId` has RECEIVED these messages (their socket just connected)
const markPendingDelivered = async (ctx, userId, since) => {
    const uid = String(userId);
    const conversations = await Conversation.find({ participants: uid }).select('_id participants isGroup');
    if (!conversations.length) return [];

    const pending = await Message.find({
        conversation: { $in: conversations.map((c) => c._id) },
        sender: { $ne: uid },
        contentType: { $ne: 'system' },
        createdAt: { $gt: since },
        'deliveredTo.user': { $ne: uid },
        'readBy.user': { $ne: uid },
        deletedFor: { $ne: uid },
    }).select('conversation sender messageStatus');
    if (!pending.length) return [];

    const ids = pending.map((m) => m._id);
    await Message.updateMany({ _id: { $in: ids }, 'deliveredTo.user': { $ne: uid } }, { $push: { deliveredTo: { user: uid, at: new Date() } } });
    const fresh = await Message.find({ _id: { $in: ids } }).select('conversation sender messageStatus deliveredTo readBy');

    const metas = new Map(conversations.map((c) => [idOf(c._id), { participants: c.participants.map(idOf), isGroup: Boolean(c.isGroup) }]));
    await applyStatuses(ctx, fresh, metas, uid);
    return fresh;
};

// ---- creating + delivering a message ------------------------------------------------------------
// Used by send-message, forward and group system messages.
// `fields`: contentType, content, imageOrVideoUrl, fileName, fileSize, mimeType, duration, replyTo, forwarded, linkPreview, systemData
const createMessage = async (ctx, { conversation, senderId, fields, system = false }) => {
    const sender = String(senderId);
    const participantIds = conversation.participants.map(idOf);
    const recipients = participantIds.filter((id) => id !== sender);

    // A recipient who blocked the sender never receives (or sees) the message; the sender isn't told.
    const blockers = system || conversation.isGroup
        ? []
        : (await User.find({ _id: { $in: recipients }, blocked: sender }).select('_id')).map((u) => idOf(u));
    const reachable = recipients.filter((id) => !blockers.includes(id));
    const onlineNow = system ? [] : reachable.filter((id) => isOnline(ctx, id));
    const now = new Date();

    const message = new Message({
        conversation: conversation._id,
        sender,
        receiver: conversation.isGroup || system ? undefined : recipients[0],
        ...fields,
        deliveredTo: onlineNow.map((user) => ({ user, at: now })),
        deletedFor: blockers,
    });
    message.messageStatus = system ? 'read' : computeStatus(message, participantIds);
    await message.save();

    conversation.lastMessage = message._id;

    // A new message un-archives the chat for people who didn't mute it (WhatsApp behaviour)
    const unarchived = [];
    if (!system) {
        for (const pref of conversation.preferences || []) {
            const who = idOf(pref.user);
            if (who !== sender && pref.archived && !mutedUntilOf(pref) && reachable.includes(who)) {
                pref.archived = false;
                unarchived.push(who);
            }
        }
    }
    await conversation.save();

    const populated = await loadMessage(message._id);

    const targets = system ? participantIds : onlineNow; // system messages reach everyone online
    for (const target of targets) {
        emitToUser(ctx, target, 'receive_message', shapeMessage(populated, target));
    }
    if (unarchived.length) await emitConversationUpdated(ctx, conversation._id, unarchived);

    if (!system && fields.contentType === 'text' && !fields.linkPreview) attachLinkPreview(ctx, populated, participantIds, blockers);

    return populated;
};

// Fire-and-forget: never delays the HTTP response, never throws
const attachLinkPreview = (ctx, message, participantIds, hiddenFrom = [], fetcher) => {
    const url = extractFirstUrl(message.content);
    if (!url) return;
    Promise.resolve()
        .then(() => (fetcher ? fetchLinkPreview(url, fetcher) : fetchLinkPreview(url)))
        .then(async (preview) => {
            if (!preview) return;
            const updated = await Message.findOneAndUpdate(
                { _id: message._id, deletedForEveryone: { $ne: true } },
                { $set: { linkPreview: preview } },
                { returnDocument: 'after' },
            );
            if (!updated) return;
            const fresh = await loadMessage(message._id);
            for (const target of participantIds.filter((id) => !hiddenFrom.includes(id))) {
                emitToUser(ctx, target, 'message_updated', shapeMessage(fresh, target));
            }
        })
        .catch((error) => console.error('link preview failed', error?.message));
};

// Find (or create) the 1:1 conversation between two users
const findDirectConversation = (a, b) =>
    Conversation.findOne({
        participants: { $all: [String(a), String(b)].sort(), $size: 2 },
        isGroup: { $ne: true },
    });

const getOrCreateDirectConversation = async (a, b) => {
    let conversation = await findDirectConversation(a, b);
    if (!conversation) {
        conversation = new Conversation({ participants: [String(a), String(b)].sort() });
        await conversation.save();
    }
    return conversation;
};

const isParticipant = (conversation, userId) => conversation.participants.some((p) => idOf(p) === String(userId));

module.exports = {
    USER_PUBLIC,
    USER_PRESENCE,
    idOf,
    makeCtx,
    isOnline,
    emitToUser,
    emitToUsers,
    getConversationMeta,
    invalidateConversation,
    shapeMessage,
    viewConversation,
    populateMessage,
    loadMessage,
    loadConversation,
    getUnreadCounts,
    getBlockedIds,
    emitConversationUpdated,
    computeStatus,
    markRead,
    markPendingDelivered,
    createMessage,
    attachLinkPreview,
    findDirectConversation,
    getOrCreateDirectConversation,
    isParticipant,
    getPreference,
    mutedUntilOf,
};
