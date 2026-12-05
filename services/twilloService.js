const twillo = require('twilio');


//Twillo creaditials form env
const accountSid = process.env.TWILLO_ACCOUNT_SID;
const authToken = process.env.TWILLO_AUTH_TOKEN;
const serviceSid = process.env.TWILLO_SERVICE_SID;

// Create the client lazily: `twillo(undefined, undefined)` throws at require-time,
// which used to stop the whole server from booting when Twilio isn't configured.
let client = null;
const getClient = () => {
    if (!client) {
        if (!accountSid || !authToken || !serviceSid) {
            throw new Error('Twilio is not configured (TWILLO_ACCOUNT_SID / TWILLO_AUTH_TOKEN / TWILLO_SERVICE_SID)');
        }
        client = twillo(accountSid, authToken);
    }
    return client;
};


//send otp to phone number
const sendOtpToPhoneNumber = async (phoneNumber) => {
    try {
        if (!phoneNumber) {
            throw new Error('phone number is required');
        }
        const response = await getClient().verify.v2.services(serviceSid).verifications.create({
            to: phoneNumber,
            channel: 'sms'
        });
        return response;
    } catch (error) {
        // Intentionally not rethrown (unchanged behaviour): phone login currently works without SMS
        // because verifyOtp is bypassed. See the SECURITY note in authController.verifyOtp.
        console.error("Otp error", error.message)
    }
};

const verifyOtp = async (phoneNumber, otp) => {
    try {
        const response = await getClient().verify.v2
            .services(serviceSid)
            .verificationChecks.create({
                to: phoneNumber,
                code: otp,
            });
        return response;
    } catch (error) {
        console.error(error);
        throw new Error("otp verification failed");
    }
};



module.exports = {
    sendOtpToPhoneNumber,
    verifyOtp
}
