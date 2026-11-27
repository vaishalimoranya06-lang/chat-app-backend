// const { response } = require("express");
const User = require("../models/User");
const otpGenerate = require("../utils/otpGenerater");
const response = require("../utils/responseHandler");
const tiwilloSerice = require('../services/twilloService');
const sendOtpToEmail = require("../services/emailService");
const geneateToken = require("../utils/generateToken");
const { uploadFileToCloudinary } = require("../config/cloudinaryConfig");
const Conversation = require('../models/Conversation');
const { Participant } = require("twilio/lib/rest/intelligence/v3/conversation");


//Step-1 send Otp
const sendOtp = async (req, res) => {
    const { phoneNumber, phoneSuffix, email } = req.body;
    const otp = otpGenerate();
    const expiry = new Date(Date.now() + 5 * 60 * 1000);
    let user;
    try {
        console.log("otp run")
        if (email) {
            user = await User.findOne({ email });

            if (!user) {
                user = new User({ email })
            }
            user.emailOtp = otp;
            user.emailOtpExpiry = expiry;
            await user.save();
            console.log("OTP===", otp)
            await sendOtpToEmail(email, otp);
            return response(res, 200, 'Otp send to your to email', { email }, "OTP", otp);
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

        return response(res, 200, 'Otp send successfully', user);
    } catch (error) {
        console.error(error);
        return response(res, 500, 'Internal server error')
    }
};

//Step -2 Verify Otp

const verifyOtp = async (req, res) => {
    const { phoneNumber, phoneSuffix, email, otp } = req.body;

    try {
        let user;

        if (email) {
            user = await User.findOne({ email });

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

            const fullPhoneNumber = `${phoneSuffix}${phoneNumber}`;

            user = await User.findOne({ phoneNumber: phoneNumber });

            if (!user) {
                return response(res, 404, "User not found");
            }
            // const result = await tiwilloSerice.verifyOtp(fullPhoneNumber, otp);
            // if (result.status !== 'approved') {
            //     return response(res, 400, 'Invalid Otp');
            // }
            user.isVerified = true;
            await user.save();
        }
        const token = geneateToken(user?._id);
        res.cookie("auth_token", token, {
            httpOnly: true,
            maxAge: 1000 * 60 * 24 * 365
        });
        return response(res, 200, 'Otp verified successfully', { token, user })
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};

const updateProfile = async (req, res) => {
    const { username, agreed, about } = req.body;
    const userId = req.user.userId;

    console.log("user name ", username)

    try {
        const user = await User.findById(userId);
        const file = req.file;
        if (file) {
            const uploadResult = await uploadFileToCloudinary(file);

            user.profilePicture = uploadResult?.secure_url;
        } else if (req.body.profilePicture) {
            user.profilePicture = req.body.profilePicture;
        }

        if (username) user.username = username;
        if (agreed) user.agreed = agreed;
        if (about) user.about = about;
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
        res.cookie("auth_token", "", { expires: new Date(0) });
        return response(res, 200, 'user logout successfully')
    } catch (error) {
        return response(res, 500, "Internal server error");
    }
}


const getAllUsers = async (req, res) => {
  try {
    const loggedInUser = req.user.userId;

    console.log("Fetching users...");

    const users = await User.find({
      _id: { $ne: loggedInUser },
    })
      .select(
        "username profilePicture lastseen isOnline about phoneNumber phoneSuffix"
      )
      .lean();

    const usersWithConversation = await Promise.all(
      users.map(async (user) => {
        const conversation = await Conversation.findOne({
          participants: {
            $all: [loggedInUser, user._id],
          },
        })
          .populate({
            path: "lastMessage",
            select: "content createdAt sender receiver",
          })
          .lean();

        return {
          ...user,
          conversation: conversation || 0,
        };
      })
    );

    console.log("Users returned:", usersWithConversation);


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
