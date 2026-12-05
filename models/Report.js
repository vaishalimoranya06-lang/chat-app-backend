const mongoose = require('mongoose');

const reportSchema = new mongoose.Schema({
    reporter: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    reportedUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', default: null },
    message: { type: mongoose.Schema.Types.ObjectId, ref: 'Message', default: null },
    reason: { type: String, required: true, maxlength: 100 },
    details: { type: String, maxlength: 1000 },
    status: { type: String, enum: ['open', 'reviewed'], default: 'open' },
}, { timestamps: true });

module.exports = mongoose.model('Report', reportSchema);
