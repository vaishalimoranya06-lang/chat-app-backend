const mongoose = require("mongoose");

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const userSchema = new mongoose.Schema({
    phoneNumber: { type: String, unique: true, sparse: true },
    phoneSuffix: { type: String },
    username: { type: String },
    email: {
        type: String,
        lowercase: true,
        trim: true,
        unique: true,
        sparse: true,
        validate: {
            // The previous validator returned undefined, so every user with an email failed validation.
            validator: (value) => !value || EMAIL_REGEX.test(value),
            message: "Invalid email address",
        },
    },
    // OTP fields are never returned by default (see `select('+emailOtp ...')` in verifyOtp)
    emailOtp: { type: String, select: false },
    emailOtpExpiry: { type: Date, select: false },
    profilePicture: { type: String },
    about: { type: String },
    lastSeen: { type: Date },
    isOnline: { type: Boolean, default: false },
    isVerified: { type: Boolean, default: false },
    agreed: { type: Boolean, default: false },
    // users this user has blocked
    blocked: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
}, { timestamps: true });


const User = mongoose.model('User', userSchema);
module.exports = User;
