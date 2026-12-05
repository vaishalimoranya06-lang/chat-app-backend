const mongoose = require('mongoose');

// Per-user settings for a conversation (archive / pin / mute are personal, never shared)
const preferenceSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    archived: { type: Boolean, default: false },
    pinned: { type: Boolean, default: false },
    pinnedAt: { type: Date, default: null },
    // muted while mutedUntil is in the future ("forever" is stored as a far-future date)
    mutedUntil: { type: Date, default: null },
}, { _id: false });

const conversationsSchema = new mongoose.Schema({
    participants: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    lastMessage: { type: mongoose.Schema.Types.ObjectId, ref: 'Message' },
    // Legacy shared counter. The API now computes a per-user unreadCount from the messages themselves.
    unreadCount: { type: Number, default: 0 },

    // ---- groups
    isGroup: { type: Boolean, default: false },
    groupName: { type: String, trim: true, maxlength: 100 },
    groupPicture: { type: String },
    groupDescription: { type: String, maxlength: 500 },
    admins: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },

    preferences: { type: [preferenceSchema], default: [] },
}, { timestamps: true });

conversationsSchema.index({ participants: 1, updatedAt: -1 });

const Conversation = mongoose.model('Conversation', conversationsSchema);
module.exports = Conversation;
