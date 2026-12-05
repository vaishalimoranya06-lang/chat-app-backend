const jwt = require('jsonwebtoken');
const response = require('../utils/responseHandler');

const authMiddleware = (req, res, next) => {
    const authToken = req.cookies?.auth_token;

    if (!authToken) {
        return response(res, 401, 'authorization token missing. please provide token')
    }
    try {
        req.user = jwt.verify(authToken, process.env.JWT_SECRET);
        next();
    } catch (error) {
        console.error(error.message)
        return response(res, 401, 'Invalid or expired token')
    }
}

module.exports = authMiddleware;
