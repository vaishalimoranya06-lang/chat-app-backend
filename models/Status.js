const mongoose = require('mongoose')


const statusSchema = new mongoose.Schema({
    // `require` is not a Mongoose option (it's `required`), so these were never enforced
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    content: { type: String, required: true },
    contentType: { type: String, enum: ['image', 'video', 'text'], default: 'text' },
    viewers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    expiresAt: { type: Date, required: true },
}, { timestamps: true })

// Let MongoDB delete expired statuses automatically
statusSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });


const Status = mongoose.model('Status', statusSchema)
module.exports = Status;
