const mongoose = require("mongoose");
const { validate } = require("../../../../vaishali/backend/model/user");

const userSchema= new mongoose.Schema({
    phoneNumber: { type: String, unique: true, sparse: true },
    phoneSuffix: { type: String, unique: false },
    username: { type: String },
    email: {
        type: String,
        lowercase: true,
        validate: {
            validator: function (value) {
                
            },

        },
    },                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        
    emailOtp:{type:String},
    emailOtpExpiry:{type:Date},
    profilePicture:{type:String},
    about:{type:String},
 lastSeen:{type:Date},                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      
    isOline:{type:Boolean,default:false},
    isVerified:{type:Boolean,default:false},
    agreed:{type:Boolean,default:false},
},{timestamps:true});


const User = mongoose.model('User', userSchema);
module.exports = User;