const mongoose = require('mongoose');

const userRef = { type: mongoose.Schema.Types.ObjectId, ref: 'User' };

const callLogSchema = new mongoose.Schema({
    callId: { type: String, required: true, index: true },
    callType: { type: String, enum: ['audio', 'video'], default: 'video' },
    isGroup: { type: Boolean, default: false },
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', default: null },
    caller: { ...userRef, required: true },
    receiver: { ...userRef, default: null }, // 1:1 calls
    // everyone who could have taken part (group calls). Used for "calls I was part of".
    members: [userRef],
    status: { type: String, enum: ['ringing', 'answered', 'missed', 'rejected'], default: 'ringing' },
    startedAt: { type: Date, default: Date.now },
    answeredAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    duration: { type: Number, default: 0 }, // seconds; 0 if never answered
}, { timestamps: true });

callLogSchema.index({ caller: 1, createdAt: -1 });
callLogSchema.index({ receiver: 1, createdAt: -1 });
callLogSchema.index({ members: 1, createdAt: -1 });

module.exports = mongoose.model('CallLog', callLogSchema);
