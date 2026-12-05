// Note: the `Message` key is kept as-is because the frontend reads `response.data.Message`.
const response = (res, statusCode, Message, data = null) => {
    if (!res) {
        console.error('Response object is null');
        return;
    }
    const responseObject = {
        status: statusCode < 400 ? 'success' : 'error',
        Message,
        data
    }

    return res.status(statusCode).json(responseObject);
}


module.exports = response;
