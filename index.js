const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
dotenv.config();
const connectDb = require('./config/dbConnect');
const authRoute = require('./routes/authRoute');
const chatRoute = require('./routes/chatRoute');
const statusRoute = require('./routes/statusRoute');
const healthRoute = require('./routes/healthRoute');
const http = require('http')
const initializeSocket = require('./services/socketService')

const dns = require("dns");
dns.setServers(["8.8.8.8", "1.1.1.1"]);


const PORT = process.env.PORT || 5000;
const app = express();

// The env var has always been spelled FORNTEND_URL; accept the correct spelling too.
const FRONTEND_URL = process.env.FRONTEND_URL || process.env.FORNTEND_URL;
process.env.FRONTEND_URL = FRONTEND_URL; // single source of truth for the socket service

const corsOption = {
    origin: FRONTEND_URL,
    credentials: true
};

app.use(cors(corsOption));


//Middleware
app.use(express.json()) //parse body data
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser()) //parse token on every request

//create server
const server = http.createServer(app)

const io = initializeSocket(server)

//apply socket middleware before routes
app.use((req, res, next) => {
    req.io = io;
    req.socketUserMap = io.socketUserMap; // userId -> socketId (online users)
    next();
})


// database connection
connectDb();

// Serverless (Vercel): an instance can stay alive after its first connection attempt failed. Retry before
// handling a request while the database is down, so it recovers by itself (connectDb is a no-op when connected).
if (process.env.VERCEL) {
    app.use(async (req, res, next) => {
        if (mongoose.connection.readyState !== 1) await connectDb();
        next();
    });
}

//Routes
app.use('/api/health', healthRoute) // public: no login needed
app.use('/health', healthRoute)
app.use('/api/auth', authRoute)
app.use('/api/chats', chatRoute)
app.use('/api/status', statusRoute)

// Anything that throws outside a controller's try/catch (e.g. multer errors) ends up here
// instead of leaking a stack trace.
app.use((err, req, res, next) => {
    console.error(err);
    if (res.headersSent) return next(err);
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : (err.status || 500);
    res.status(status).json({
        status: 'error',
        Message: err.code === 'LIMIT_FILE_SIZE' ? 'File is too large' : 'Internal server error',
        data: null,
    });
});


server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
