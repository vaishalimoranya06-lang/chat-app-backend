const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const dotenv = require('dotenv');
dotenv.config();
const connectDb = require('./config/dbConnect');
const authRoute = require('./routes/authRoute');
const chatRoute = require('./routes/chatRoute');
const statusRoute = require('./routes/statusRoute');
const http = require('http')
const initializeSocket = require('./services/socketService')

const dns = require("dns");
const bodyParser = require('body-parser');
// const { CreateShortCodeApplicationRequestSetup } = require('twilio/lib/rest/numbers/v2/application');
const Chat = require('twilio/lib/rest/Chat');
dns.setServers(["8.8.8.8", "1.1.1.1"]);



const PORT = process.env.PORT;
const app = express();

const corsOption = {
    origin: process.env.FORNTEND_URL,
    credentials: true
};

app.use(cors(corsOption));


//Middleware
app.use(express.json()) //parse body data 
app.use(cookieParser()) //parse token on every request
app.use(bodyParser.urlencoded({extended:true}));

//create server
const server = http.createServer(app)

const io = initializeSocket(server)

//apply coket middleware before routes
app.use((req,res,next) => {
    req.io = io;
    req.socketUserMap = io.socketUserMap; // userId -> socketId (online users)
    next();
})


// database connection
connectDb();

//Routes
app.use('/api/auth',authRoute)
app.use('/api/chats',chatRoute)
app.use('/api/status', statusRoute)


// app.listen(PORT,() => {
//     console.log(`server running on this port ${PORT}`)
// })


server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});