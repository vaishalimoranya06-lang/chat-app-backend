const { uploadFileToCloudinary } = require("../config/cloudinaryConfig")
const response = require('../utils/responseHandler');
const Status = require('../models/Status');

exports.createStatus = async(req,res) => {
    try {
        const {content, contentType } = req.body;
        const userId = req.user.userId; 
        const file = req.file;

        let mediaUrl = null;
        let finalContentType = contentType || "text";

        //hanlde file upload
        if(file) {
            const uploadFile = await uploadFileToCloudinary(file);

            if(!uploadFile?.secure_url) {
                return response(res,400,"Failed to upload media")
            }
            mediaUrl = uploadFile?.secure_url;

            if(file.mimetype.startswith('image')) {
                finalContentType = "image"
            }else if(file.mimetype.startswith('video')) {
                finalContentType = "video"
            }else{
                return response(res,400,'Unsupported file type')
            }
          
        } else if (content?.trim()) {
            finalContentType = "text";
        } else {
            return response(res, 400, "Message content is requierd");
        }

        const expiresAt = new Date();
        expiresAt.setHours(expiresAt.getHours() + 24)

        const status = new Status({
            user:userId,
            content:mediaUrl || content,
            contentType:finalContentType,
            expiresAt
        });

        await status.save();


        const populatedStatus = await Status.findOne(status?._id)
        .populate("user", "username profilePicture")
        .populate("viewers", "username profilepicture")

        return response(res, 201, "Status created successfully", populatedStatus);
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
}; 


exports.getStatuses = async(req,res) => {
    try {
         const statuses = await Status.find({
            expiresAt: { $gt: new Date() },
         })
         .populate("user", "usename profilePicture")
        //  .populate("viewes", "username profilePicture")
         .sort({ createdAt: -1}) ;

         return response(res,200,"statuses retrived successfully", statuses)
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};


exports.viewStatus = async(req, res) => {
    const {statusId} = req.params;
    const userId = req.user.userId;
    try {
        const status = await Status.findById(statusId);
        if(!status){
            return response(res,404, 'Status not found')
        } 
        if(!status.viewers.includes(userId)){
            status.viewers.push(userId);
            await status.save();

            const updateStatus = await Status.findById(statusId)
            .populate("user", "username profilePicture")
            .populate("viewers", "username profilePicture");
        } else{
            console.log('user already viewed the status')
        }

        //Emit socket event 
        if(req.io && req.socketUsersMap) {
            //Broadcast the event to all        connecting users except the creator
        const statusOwnerSocketId = req.socketUsersMap.get(status.user.toString());if(statusOwnerSocketId) {
            const viewData = {
            statusId,
            viewerId: userId,
            totalViews: status.viewers.length ,
            viewers: updateStatus.viewers
        }
        
        req.io.to(statusOwnerSocketId).emit("status_viewed", viewData);
    }else {
        console.log('status owner is not connected')
        
    }
}else {
    console.log('user already viewed the status')
        }
        
        return response(res, 200, 'status viewed successfully')
    } catch (error) {
                console.error(error);
        return response(res, 500, "Internal server error");

    }
};

exports.deleteStatus = async(req,res) => {
    const { statusId } = req.params;
    const userId = req.user.userId;
    try {
        const status = await Status.findById(statusId);
        if (!status) {
            return response(res, 404, "Status not found");
        }
        if(status.user.toString() !== userId) {
            return response(res, 403, "Not authorized to delete this status")
        }

        await status.deleteOne();

        // Emit socket event 
        if(req.io && req.socketUsersMap) {
            for(const [connectedUserId, socketId] of req.socketUsersMap) {
                if(connectedUserId !== userId) {
                    res.io.to(socketId).emit("status_deleted",  statusId );
                }
            }
        }
        return response(res, 200, "Status deleted successsfully")
    } catch (error) {
                console.error(error);
        return response(res, 500, "Internal server error");

    }
};

