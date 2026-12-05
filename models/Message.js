const mongoose = require("mongoose");

const userRef = { type: mongoose.Schema.Types.ObjectId, ref: "User" };
const receiptSchema = new mongoose.Schema({ user: userRef, at: { type: Date, default: Date.now } }, { _id: false });

const messageSchema = new mongoose.Schema({
    conversation: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Conversation",
        required: true,
    },
    sender: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    // 1:1 chats only. Group messages have no single receiver.
    receiver: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    content: { type: String },
    // URL of the uploaded file for image / video / audio / document messages
    imageOrVideoUrl: { type: String },
    contentType: { type: String, enum: ['image', 'video', 'audio', 'document', 'text', 'system'] },

    // file details
    fileName: { type: String },
    fileSize: { type: Number },
    mimeType: { type: String },
    duration: { type: Number }, // voice notes, seconds

    reactions: [
        {
            user: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
            emoji: String
        }
    ],

    // 'delivered' / 'read' mean EVERY other participant has received / read it (matters for groups)
    messageStatus: { type: String, enum: ['send', 'delivered', 'read'], default: 'send' },
    deliveredTo: { type: [receiptSchema], default: [] },
    readBy: { type: [receiptSchema], default: [] },

    replyTo: { type: mongoose.Schema.Types.ObjectId, ref: "Message", default: null },
    forwarded: { type: Boolean, default: false },
    editedAt: { type: Date, default: null },

    // "delete for me": hidden from these users only
    deletedFor: { type: [userRef], default: [] },
    // "delete for everyone": the document stays as a tombstone; its content is wiped
    deletedForEveryone: { type: Boolean, default: false },
    starredBy: { type: [userRef], default: [] },

    linkPreview: {
        type: new mongoose.Schema({
            url: String, title: String, description: String, image: String,
        }, { _id: false }),
        default: null,
    },

    // system messages ("Alice added Bob"): structured details for the client
    systemData: { type: mongoose.Schema.Types.Mixed },
}, { timestamps: true });

// Conversation history is always read by conversation + time
messageSchema.index({ conversation: 1, createdAt: 1 });
messageSchema.index({ starredBy: 1, createdAt: -1 });

const Message = mongoose.model('Message', messageSchema);

module.exports = Message;
