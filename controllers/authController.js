const User = require("../models/User");
const otpGenerate = require("../utils/otpGenerater");
const response = require("../utils/responseHandler");
const tiwilloSerice = require('../services/twilloService');
const sendOtpToEmail = require("../services/emailService");
const geneateToken = require("../utils/generateToken");
const { uploadFileToCloudinary } = require("../config/cloudinaryConfig");
const Conversation = require('../models/Conversation');
const { getUnreadCounts } = require('../services/messageService');

const ONE_YEAR_MS = 1000 * 60 * 60 * 24 * 365; // matches the JWT's 1y expiry
// In production the web app (e.g. localhost or another *.vercel.app domain) and this API are on DIFFERENT sites,
// so the login cookie must be `SameSite=None; Secure` or browsers silently drop it on every XHR/WebSocket
// request ("authorization token missing" right after a successful login). Locally (plain http, same site)
// `lax` keeps working. `None` requires `Secure`, which is only possible over https, hence the production switch.
const isProduction = process.env.NODE_ENV === 'production';
const cookieOptions = {
    httpOnly: true,
    sameSite: isProduction ? 'none' : 'lax',
    secure: isProduction,
};

const normalizeEmail = (email) => String(email).trim().toLowerCase();


//Step-1 send Otp
const sendOtp = async (req, res) => {
    const { phoneNumber, phoneSuffix } = req.body;
    const email = req.body.email ? normalizeEmail(req.body.email) : null;
    const otp = otpGenerate();
    const expiry = new Date(Date.now() + 5 * 60 * 1000);
    let user;
    try {
        if (email) {
            user = await User.findOne({ email });

            if (!user) {
                user = new User({ email })
            }
            user.emailOtp = otp;
            user.emailOtpExpiry = expiry;
            await user.save();
            await sendOtpToEmail(email, otp);
            return response(res, 200, 'Otp send to your to email', { email });
        }
        if (!phoneNumber || !phoneSuffix) {
            return response(res, 400, 'Phone number and phone suffix are required');
        }
        const fullPhoneNumber = `${phoneSuffix}${phoneNumber}`;
        user = await User.findOne({ phoneNumber });
        if (!user) {
            user = new User({ phoneNumber, phoneSuffix })
        }

        await tiwilloSerice.sendOtpToPhoneNumber(fullPhoneNumber)
        await user.save();

        // Don't return the user document to an unauthenticated caller
        return response(res, 200, 'Otp send successfully', { phoneNumber, phoneSuffix });
    } catch (error) {
        console.error(error);
        return response(res, 500, 'Internal server error')
    }
};

//Step -2 Verify Otp

const verifyOtp = async (req, res) => {
    const { phoneNumber, phoneSuffix, otp } = req.body;
    const email = req.body.email ? normalizeEmail(req.body.email) : null;

    try {
        let user;

        if (email) {
            // OTP fields are `select: false` in the schema, so request them explicitly
            user = await User.findOne({ email }).select('+emailOtp +emailOtpExpiry');

            if (!user) {
                return response(res, 404, "User not found");
            }

            const now = new Date();

            if (
                !user.emailOtp ||
                String(user.emailOtp) !== String(otp) ||
                now > new Date(user.emailOtpExpiry)
            ) {
                return response(res, 400, "Invalid or expired otp");
            }

            user.isVerified = true;
            user.emailOtp = null;
            user.emailOtpExpiry = null;

            await user.save();
        } else {
            if (!phoneNumber || !phoneSuffix) {
                return response(res, 400, "Phone number and phone suffix are required");
            }

            user = await User.findOne({ phoneNumber: phoneNumber });

            if (!user) {
                return response(res, 404, "User not found");
            }

            // SECURITY: Twilio verification is currently disabled, so ANYONE who knows a phone number
            // can log in as that user. Re-enable before deploying:
            // const fullPhoneNumber = `${phoneSuffix}${phoneNumber}`;
            // const result = await tiwilloSerice.verifyOtp(fullPhoneNumber, otp);
            // if (result.status !== 'approved') {
            //     return response(res, 400, 'Invalid Otp');
            // }
            user.isVerified = true;
            await user.save();
        }
        const token = geneateToken(user?._id);
        res.cookie("auth_token", token, { ...cookieOptions, maxAge: ONE_YEAR_MS });
        return response(res, 200, 'Otp verified successfully', { token, user })
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};

const updateProfile = async (req, res) => {
    const { username, agreed, about } = req.body;
    const userId = req.user.userId;

    try {
        const user = await User.findById(userId);
        if (!user) {
            return response(res, 404, 'User not found');
        }

        const file = req.file;
        if (file) {
            if (!file.mimetype.startsWith('image')) {
                return response(res, 400, 'Profile picture must be an image');
            }
            const uploadResult = await uploadFileToCloudinary(file);

            user.profilePicture = uploadResult?.secure_url;
        } else if (req.body.profilePicture) {
            user.profilePicture = req.body.profilePicture;
        }

        if (username) user.username = username;
        if (agreed !== undefined) user.agreed = agreed === true || agreed === 'true';
        // `about` may legitimately be cleared to an empty string
        if (about !== undefined) user.about = about;
        await user.save();

        return response(res, 200, 'user profile updated successfully', user)
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
}


const checkAuthenticated = async (req, res) => {
    try {
        const userId = req.user.userId;
        if (!userId) {
            return response(res, 404, 'unauthorization ! please login before access our app')
        }
        const user = await User.findById(userId);
        if (!user) {
            return response(res, 404, 'User not found');
        }

        return response(res, 200, 'user retrived and allow to use whatsapp', user);
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
}



const logout = (req, res) => {
    try {
        // must use the same options the cookie was set with, otherwise some browsers keep it
        res.clearCookie("auth_token", cookieOptions);
        return response(res, 200, 'user logout successfully')
    } catch (error) {
        return response(res, 500, "Internal server error");
    }
}


const getAllUsers = async (req, res) => {
    try {
        const loggedInUser = req.user.userId;

        const [users, conversations] = await Promise.all([
            User.find({ _id: { $ne: loggedInUser } })
                .select("username profilePicture lastSeen isOnline about phoneNumber phoneSuffix")
                .lean(),
            // one query for all of my conversations instead of one query per user
            // groups are not "the conversation with that contact"
            Conversation.find({ participants: loggedInUser, isGroup: { $ne: true } })
                .populate({
                    path: "lastMessage",
                    select: "content contentType createdAt sender receiver",
                })
                .lean(),
        ]);

        // the stored unreadCount is a legacy shared counter; use this user's own count
        const unread = await getUnreadCounts(loggedInUser, conversations.map((c) => c._id));
        conversations.forEach((c) => { c.unreadCount = unread.get(String(c._id)) || 0; });

        const conversationByUser = new Map();
        for (const conversation of conversations) {
            const other = conversation.participants.find(
                (participantId) => String(participantId) !== String(loggedInUser)
            );
            if (other) conversationByUser.set(String(other), conversation);
        }

        const usersWithConversation = users.map((user) => ({
            ...user,
            conversation: conversationByUser.get(String(user._id)) || null,
        }));

        return response(
            res,
            200,
            "Users retrieved successfully",
            usersWithConversation
        );
    } catch (error) {
        console.error("Error in getAllUsers API:", error);
        return response(res, 500, "Failed to retrieve users");
    }
};


module.exports = {
    sendOtp,
    verifyOtp,
    updateProfile,
    logout,
    checkAuthenticated,
    getAllUsers
};
