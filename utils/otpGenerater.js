const crypto = require('crypto');

// Cryptographically secure 6-digit OTP (Math.random is predictable)
const otpGenerate = () => {
    return crypto.randomInt(100000, 1000000).toString();
}

module.exports = otpGenerate;
