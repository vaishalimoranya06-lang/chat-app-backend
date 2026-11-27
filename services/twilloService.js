const twillo = require('twilio');


//Twillo creaditials form env
const accountSid = process.env.TWILLO_ACCOUNT_SID;
const authToken = process.env.TWILLO_AUTH_TOKEN;
const serviceSid = process.env.TWILLO_SERVICE_SID;


const client = twillo(accountSid,authToken);



//send otp to phone number
const sendOtpToPhoneNumber = async(phoneNumber) => {
    try {
        console.log("Account SID:", accountSid);
        console.log("Service SID:", serviceSid);
        console.log('sending otp to this number',phoneNumber);
        if(!phoneNumber) {
            throw new Error('phone number is required');
        }
        const response = await client.verify.v2.services(serviceSid).verifications.create({
            to:phoneNumber,
            channel:'sms'
        });
        console.log('this is myotp response',response);
        return response;
    } catch (error) {
        console.error("Otp error",error)
    }
};

const verifyOtp = async(phoneNumber, otp) => {
    try {
        console.log("thsi is my otp", otp);
        console.log("this number", phoneNumber);
        const response = await client.verify.v2
        .services(serviceSid)
        .verificationChecks.create({
            to: phoneNumber,
            code: otp,
        });
        console.log('thisis my otp response',response);
        return response;
    } catch (error) {
      console.error(error);
      throw new Error("otp verification failed");
    }
};



module.exports= {
    sendOtpToPhoneNumber,
    verifyOtp
}
