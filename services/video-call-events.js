

const handleVideoCallEvents = (socket, io, onlineUsers) => {


    // Initiate a video call
    socket.on("initiate_call", ({ callerId, receiverId, callType, CallerNameInfo }) => {

        const receiverSocketId = onlineUsers.get[receiverId];

        if (receiverSocketId) {
            const callData = {
                callerId,
                callerName: callerId, 
                callerAvatar: CallerNameInfo.profilePicture,
                callId: socket.id,
                callType,
            };
            io.to(receiverSocketId).emit("receive_call", callData);
        }else {
            console.log(`server: Receiver ${receiverId} is offline`)
            socket.emit("call_failed", {reason:"user is offline"})
            }
        });


        //Accept a video call
        socket.on("accept_call", ({ callId, receiverId, CallerNameInfo }) => {
            const callerSocketId = onlineUsers.get[callId];
            if (callerSocketId) {
                io.to(callerSocketId).emit("call_accepted", { receiverId, receiverName: receiverId, receiverAvatar: CallerNameInfo.profilePicture })
            } else {
                console.log(`server: Caller ${callId} is offline`)
                socket.emit("call_failed", {reason:"user is offline"})
            }
        });


        //Reject a video call
        socket.on("reject_call", ({ callId, receiverId, CallerNameInfo }) => {
            const callerSocketId = onlineUsers.get[callId];
            if (callerSocketId) {
                io.to(callerSocketId).emit("call_rejected", { receiverId, receiverName: receiverId, receiverAvatar: CallerNameInfo.profilePicture });
            } else {
                console.log(`server: Caller ${callId} is offline`)
                socket.emit("call_failed", {reason:"user is offline"})
            }
        });

        
        // End a video call
        socket.on("end_call", ({ callId, receiverId, CallerNameInfo }) => {
            const callerSocketId = onlineUsers.get[callId];
            if (callerSocketId) {
                io.to(callerSocketId).emit("call_ended", { receiverId, receiverName: receiverId, receiverAvatar: CallerNameInfo.profilePicture });
            } else {
                console.log(`server: Caller ${callId} is offline`)
                socket.emit("call_failed", {reason:"user is offline"})
            }
        });


        // webRTC signaling event with proper userId
        socket.on("webrtc_answerr", ({ answer, receiverid, callId}) => {
            const receiverSocketId = onlineUsers.get[receiverid];

            if (receiverSocketId) {
                io.to(receiverSocketId).emit("webrtc_answer", {
                    answer,
                    senderId: socket.userId,
                    callId,
                });
            } else {console.log(`server offer frowerded to ${receiverid}`)
                }
        })



        //webRTC signaling event with proper userId
        socket.on("webrtc_ice_candidate", ({ candidate, receiverid, callId }) => {
            const receiverSocketId = onlineUsers.get[receiverid];

            if (receiverSocketId) {
                io.to(receiverSocketId).emit("webrtc_ice_candidate", {
                    candidate,
                    senderId: socket.userId,
                    callId,
                });
            } else {console.log(`server ice candidate frowerded to ${receiverid}`);
            }
        });
};


module.exports = { handleVideoCallEvents};