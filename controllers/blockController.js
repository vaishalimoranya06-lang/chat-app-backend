const mongoose = require('mongoose');
const User = require('../models/User');
const Report = require('../models/Report');
const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const response = require('../utils/responseHandler');

// Validates :userId (valid id, not yourself, exists). Returns an error tuple or null.
const checkTarget = async (me, target) => {
    if (!mongoose.isValidObjectId(target)) return [400, 'Invalid user id'];
    if (String(target) === String(me)) return [400, 'You cannot do that to yourself'];
    if (!(await User.exists({ _id: target }))) return [404, 'User not found'];
    return null;
};

const blockUser = (me, target) =>
    User.findByIdAndUpdate(me, { $addToSet: { blocked: target } }, { returnDocument: 'after' })
        .select('-emailOtp -emailOtpExpiry');

// POST /api/auth/block/:userId  -> data: updated user (`blocked` = array of ids)
exports.block = async (req, res) => {
    try {
        const me = String(req.user.userId);
        const problem = await checkTarget(me, req.params.userId);
        if (problem) return response(res, problem[0], problem[1]);

        const updated = await blockUser(me, String(req.params.userId));
        return response(res, 200, 'User blocked', updated);
    } catch (error) {
        console.error(error);
        return response(res, 500, 'Internal server error');
    }
};

// DELETE /api/auth/block/:userId
exports.unblock = async (req, res) => {
    try {
        const me = String(req.user.userId);
        if (!mongoose.isValidObjectId(req.params.userId)) return response(res, 400, 'Invalid user id');

        const updated = await User.findByIdAndUpdate(me, { $pull: { blocked: String(req.params.userId) } }, { returnDocument: 'after' })
            .select('-emailOtp -emailOtpExpiry');
        return response(res, 200, 'User unblocked', updated);
    } catch (error) {
        console.error(error);
        return response(res, 500, 'Internal server error');
    }
};

// POST /api/auth/report/:userId  { reason, details?, conversationId?, messageId?, block? }
exports.report = async (req, res) => {
    try {
        const me = String(req.user.userId);
        const target = String(req.params.userId);
        const problem = await checkTarget(me, target);
        if (problem) return response(res, problem[0], problem[1]);

        const reason = String(req.body?.reason ?? '').trim();
        const details = String(req.body?.details ?? '').trim();
        if (!reason) return response(res, 400, 'A reason is required');
        if (reason.length > 100) return response(res, 400, 'Reason is too long');
        if (details.length > 1000) return response(res, 400, 'Details are too long');

        // optional evidence must really involve both people
        const { conversationId, messageId } = req.body || {};
        let conversation = null;
        let message = null;
        if (conversationId) {
            if (!mongoose.isValidObjectId(conversationId)) return response(res, 400, 'Invalid conversation id');
            conversation = await Conversation.findById(conversationId);
            const inIt = (id) => conversation?.participants.some((p) => String(p?._id ?? p) === String(id));
            if (!conversation || !inIt(me) || !inIt(target)) return response(res, 400, 'That conversation does not involve this user');
        }
        if (messageId) {
            if (!mongoose.isValidObjectId(messageId)) return response(res, 400, 'Invalid message id');
            message = await Message.findOne({ _id: messageId, sender: target });
            if (!message) return response(res, 400, 'That message was not sent by this user');
            if (conversation && String(message.conversation) !== String(conversation._id)) return response(res, 400, 'Message is not in that conversation');
        }

        const report = new Report({
            reporter: me,
            reportedUser: target,
            conversation: conversation?._id || message?.conversation || null,
            message: message?._id || null,
            reason,
            details: details || undefined,
        });
        await report.save();

        if (req.body?.block === true || req.body?.block === 'true') await blockUser(me, target);

        return response(res, 201, 'Report submitted', { reportId: report._id });
    } catch (error) {
        console.error(error);
        return response(res, 500, 'Internal server error');
    }
};
