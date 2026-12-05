const mongoose = require('mongoose');
const fs = require('fs');
const Conversation = require('../models/Conversation');
const User = require('../models/User');
const { uploadFileToCloudinary } = require('../config/cloudinaryConfig');
const response = require('../utils/responseHandler');
const { classifyMime } = require('../utils/mediaTypes');
const svc = require('../services/messageService');

const { idOf, makeCtx, emitToUser } = svc;

const MAX_MEMBERS = 256;
const MAX_NAME = 100;
const MAX_DESCRIPTION = 500;

const discardUpload = (file) => {
    if (file?.path) fs.unlink(file.path, () => { });
};

// Accepts a JSON-encoded string ('["a","b"]'), a repeated field / array, or a comma separated list
const parseIdList = (value) => {
    if (value === undefined || value === null || value === '') return [];
    if (Array.isArray(value)) return value.flatMap(parseIdList);
    if (typeof value === 'string') {
        const text = value.trim();
        if (text.startsWith('[')) {
            try { return parseIdList(JSON.parse(text)); } catch { return []; }
        }
        return text.split(',').map((s) => s.trim()).filter(Boolean);
    }
    return [String(value)];
};
const uniqueIds = (list) => [...new Set(list.map(String))];

const isAdmin = (conversation, userId) => (conversation.admins || []).some((a) => idOf(a) === String(userId));

const usernameOf = async (userId) => (await User.findById(userId).select('username'))?.username || 'Someone';
const namesOf = async (ids) => (await User.find({ _id: { $in: ids } }).select('username')).map((u) => u.username || 'Someone');

// Post a "Alice added Bob" line into the group (reaches every current member)
const announce = (ctx, conversation, actorId, content, systemData) =>
    svc.createMessage(ctx, {
        conversation,
        senderId: actorId,
        system: true,
        fields: { contentType: 'system', content, systemData: { ...systemData, actor: String(actorId) } },
    });

// The conversation as the requester sees it, for REST responses
const respondWithGroup = async (res, status, message, conversationId, viewerId) => {
    const [full, counts] = await Promise.all([
        svc.loadConversation(conversationId),
        svc.getUnreadCounts(viewerId, [conversationId]),
    ]);
    return response(res, status, message, svc.viewConversation(full, viewerId, { unreadCount: counts.get(idOf(conversationId)) || 0 }));
};

// Loads a group the user belongs to. Returns { conversation } or { error: [status, message] }
const loadGroup = async (conversationId, userId, { adminOnly = false } = {}) => {
    if (!mongoose.isValidObjectId(conversationId)) return { error: [400, 'Invalid conversation id'] };
    const conversation = await Conversation.findById(conversationId);
    if (!conversation || !conversation.isGroup) return { error: [404, 'Group not found'] };
    if (!svc.isParticipant(conversation, userId)) return { error: [403, 'You are not a member of this group'] };
    if (adminOnly && !isAdmin(conversation, userId)) return { error: [403, 'Only group admins can do that'] };
    return { conversation };
};

const checkUsersExist = async (ids) => {
    if (!ids.every(mongoose.isValidObjectId)) return false;
    const found = await User.find({ _id: { $in: ids } }).select('_id');
    return found.length === ids.length;
};

const imageOnly = (file) => !file || classifyMime(file.mimetype) === 'image';

// POST /groups (multipart: name, memberIds, description?, media = picture)
exports.createGroup = async (req, res) => {
    const file = req.file;
    try {
        const creator = String(req.user.userId);
        const name = String(req.body?.name ?? '').trim();
        const description = String(req.body?.description ?? '').trim();
        const memberIds = uniqueIds([
            ...parseIdList(req.body?.memberIds),
            ...parseIdList(req.body?.['memberIds[]']),
        ]).filter((id) => id !== creator);

        const fail = (status, message) => { discardUpload(file); return response(res, status, message); };

        if (!name) return fail(400, 'Group name is required');
        if (name.length > MAX_NAME) return fail(400, `Group name is too long (max ${MAX_NAME} characters)`);
        if (description.length > MAX_DESCRIPTION) return fail(400, 'Group description is too long');
        if (memberIds.length < 1) return fail(400, 'Add at least one member');
        if (memberIds.length + 1 > MAX_MEMBERS) return fail(400, `A group can have up to ${MAX_MEMBERS} members`);
        if (!imageOnly(file)) return fail(400, 'The group picture must be an image');
        if (!(await checkUsersExist(memberIds))) return fail(404, 'One or more members were not found');

        let groupPicture;
        if (file) {
            const uploaded = await uploadFileToCloudinary(file);
            if (!uploaded?.secure_url) return response(res, 400, 'Failed to upload group picture');
            groupPicture = uploaded.secure_url;
        }

        const conversation = new Conversation({
            participants: [creator, ...memberIds],
            isGroup: true,
            groupName: name,
            groupPicture,
            groupDescription: description || undefined,
            admins: [creator],
            createdBy: creator,
        });
        await conversation.save();

        const ctx = makeCtx(req);
        await svc.emitConversationUpdated(ctx, conversation._id); // every member gets the new chat
        await announce(ctx, conversation, creator, `${await usernameOf(creator)} created group "${name}"`, { type: 'group_created' });

        return respondWithGroup(res, 201, 'Group created', conversation._id, creator);
    } catch (error) {
        discardUpload(file);
        console.error(error);
        return response(res, 500, 'Internal server error');
    }
};

// PUT /groups/:id (multipart: name?, description?, media? = new picture)   -- admins only
exports.updateGroup = async (req, res) => {
    const file = req.file;
    try {
        const userId = String(req.user.userId);
        const { conversation, error } = await loadGroup(req.params.conversationId, userId, { adminOnly: true });
        const fail = (status, message) => { discardUpload(file); return response(res, status, message); };
        if (error) return fail(error[0], error[1]);

        const changes = [];
        const body = req.body || {};

        if (body.name !== undefined) {
            const name = String(body.name).trim();
            if (!name) return fail(400, 'Group name is required');
            if (name.length > MAX_NAME) return fail(400, `Group name is too long (max ${MAX_NAME} characters)`);
            if (name !== conversation.groupName) changes.push({ type: 'group_name', text: `changed the group name to "${name}"`, apply: () => { conversation.groupName = name; } });
        }
        if (body.description !== undefined) {
            const description = String(body.description).trim();
            if (description.length > MAX_DESCRIPTION) return fail(400, 'Group description is too long');
            if (description !== (conversation.groupDescription || '')) changes.push({ type: 'group_description', text: 'changed the group description', apply: () => { conversation.groupDescription = description; } });
        }
        if (file) {
            if (!imageOnly(file)) return fail(400, 'The group picture must be an image');
            const uploaded = await uploadFileToCloudinary(file);
            if (!uploaded?.secure_url) return response(res, 400, 'Failed to upload group picture');
            changes.push({ type: 'group_picture', text: 'changed the group icon', apply: () => { conversation.groupPicture = uploaded.secure_url; } });
        }

        if (changes.length) {
            changes.forEach((c) => c.apply());
            await conversation.save();
            svc.invalidateConversation(conversation._id);

            const ctx = makeCtx(req);
            const actor = await usernameOf(userId);
            await svc.emitConversationUpdated(ctx, conversation._id);
            for (const change of changes) {
                await announce(ctx, conversation, userId, `${actor} ${change.text}`, { type: change.type });
            }
        }
        return respondWithGroup(res, 200, 'Group updated', conversation._id, userId);
    } catch (error) {
        discardUpload(file);
        console.error(error);
        return response(res, 500, 'Internal server error');
    }
};

// POST /groups/:id/members  { userIds: [id] }   -- admins only
exports.addMembers = async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const { conversation, error } = await loadGroup(req.params.conversationId, userId, { adminOnly: true });
        if (error) return response(res, error[0], error[1]);

        const requested = uniqueIds(parseIdList(req.body?.userIds));
        if (!requested.length) return response(res, 400, 'userIds is required');
        if (!(await checkUsersExist(requested))) return response(res, 404, 'One or more users were not found');

        const current = new Set(conversation.participants.map(idOf));
        const toAdd = requested.filter((id) => !current.has(id));
        if (!toAdd.length) return response(res, 400, 'Those users are already in the group');
        if (current.size + toAdd.length > MAX_MEMBERS) return response(res, 400, `A group can have up to ${MAX_MEMBERS} members`);

        toAdd.forEach((id) => conversation.participants.push(id));
        await conversation.save();
        svc.invalidateConversation(conversation._id);

        const ctx = makeCtx(req);
        await svc.emitConversationUpdated(ctx, conversation._id); // new members receive the chat, old ones the new member list
        const names = await namesOf(toAdd);
        await announce(ctx, conversation, userId, `${await usernameOf(userId)} added ${names.join(', ')}`, { type: 'members_added', targets: toAdd });

        return respondWithGroup(res, 200, 'Members added', conversation._id, userId);
    } catch (error) {
        console.error(error);
        return response(res, 500, 'Internal server error');
    }
};

const removeFromGroup = async (req, res, targetId, leaving) => {
    const userId = String(req.user.userId);
    const { conversation, error } = await loadGroup(req.params.conversationId, userId, { adminOnly: !leaving });
    if (error) return response(res, error[0], error[1]);

    if (!svc.isParticipant(conversation, targetId)) return response(res, 404, 'That user is not in the group');

    const actorName = await usernameOf(userId);
    const targetName = leaving ? actorName : await usernameOf(targetId);

    conversation.participants = conversation.participants.filter((p) => idOf(p) !== targetId);
    conversation.admins = (conversation.admins || []).filter((a) => idOf(a) !== targetId);
    conversation.preferences = (conversation.preferences || []).filter((p) => idOf(p.user) !== targetId);

    // never leave a group without an admin
    let promoted = null;
    if (conversation.participants.length > 0 && conversation.admins.length === 0) {
        promoted = idOf(conversation.participants[0]);
        conversation.admins.push(promoted);
    }
    await conversation.save();
    svc.invalidateConversation(conversation._id);

    const ctx = makeCtx(req);
    emitToUser(ctx, targetId, 'conversation_removed', { conversationId: idOf(conversation._id) });

    if (conversation.participants.length > 0) {
        await svc.emitConversationUpdated(ctx, conversation._id);
        await announce(
            ctx, conversation, userId,
            leaving ? `${actorName} left` : `${actorName} removed ${targetName}`,
            { type: leaving ? 'member_left' : 'member_removed', targets: [targetId] },
        );
        if (promoted) {
            await announce(ctx, conversation, promoted, `${await usernameOf(promoted)} is now an admin`, { type: 'admin_added', targets: [promoted] });
        }
    }
    return leaving
        ? response(res, 200, 'You left the group', { conversationId: idOf(conversation._id) })
        : respondWithGroup(res, 200, 'Member removed', conversation._id, userId);
};

// DELETE /groups/:id/members/:userId  (admins; `me` or your own id = leave)
exports.removeMember = async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const raw = req.params.userId;
        const targetId = raw === 'me' ? userId : String(raw);
        if (!mongoose.isValidObjectId(targetId)) return response(res, 400, 'Invalid user id');
        return await removeFromGroup(req, res, targetId, targetId === userId);
    } catch (error) {
        console.error(error);
        return response(res, 500, 'Internal server error');
    }
};

// POST /groups/:id/leave
exports.leaveGroup = async (req, res) => {
    try {
        return await removeFromGroup(req, res, String(req.user.userId), true);
    } catch (error) {
        console.error(error);
        return response(res, 500, 'Internal server error');
    }
};

// PUT /groups/:id/admins  { userId, isAdmin }   -- admins only
exports.setAdmin = async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const { conversation, error } = await loadGroup(req.params.conversationId, userId, { adminOnly: true });
        if (error) return response(res, error[0], error[1]);

        const targetId = String(req.body?.userId ?? '');
        const makeAdmin = req.body?.isAdmin !== false && req.body?.isAdmin !== 'false';
        if (!mongoose.isValidObjectId(targetId)) return response(res, 400, 'A valid userId is required');
        if (!svc.isParticipant(conversation, targetId)) return response(res, 404, 'That user is not in the group');

        const already = isAdmin(conversation, targetId);
        if (makeAdmin === already) return respondWithGroup(res, 200, 'No change', conversation._id, userId);

        if (makeAdmin) conversation.admins.push(targetId);
        else {
            if (conversation.admins.length <= 1) return response(res, 400, 'A group needs at least one admin');
            conversation.admins = conversation.admins.filter((a) => idOf(a) !== targetId);
        }
        await conversation.save();
        svc.invalidateConversation(conversation._id);

        const ctx = makeCtx(req);
        await svc.emitConversationUpdated(ctx, conversation._id);
        const [actor, target] = await Promise.all([usernameOf(userId), usernameOf(targetId)]);
        await announce(
            ctx, conversation, userId,
            makeAdmin ? `${actor} made ${target} an admin` : `${actor} removed ${target} as admin`,
            { type: makeAdmin ? 'admin_added' : 'admin_removed', targets: [targetId] },
        );
        return respondWithGroup(res, 200, makeAdmin ? 'Admin added' : 'Admin removed', conversation._id, userId);
    } catch (error) {
        console.error(error);
        return response(res, 500, 'Internal server error');
    }
};
