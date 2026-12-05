const mongoose = require('mongoose');
const fs = require('fs');
const { uploadFileToCloudinary } = require("../config/cloudinaryConfig")
const response = require('../utils/responseHandler');
const Status = require('../models/Status');

const discardUpload = (file) => {
    if (file?.path) fs.unlink(file.path, () => { });
};

exports.createStatus = async (req, res) => {
    const file = req.file;
    try {
        const { content } = req.body;
        const userId = req.user.userId;

        let mediaUrl = null;
        let finalContentType = "text";

        // Validate before uploading anything
        if (file) {
            // (was `startswith`, which is not a function -> every media status returned 500)
            if (file.mimetype.startsWith('image')) {
                finalContentType = "image"
            } else if (file.mimetype.startsWith('video')) {
                finalContentType = "video"
            } else {
                discardUpload(file);
                return response(res, 400, 'Unsupported file type')
            }

            const uploadFile = await uploadFileToCloudinary(file);

            if (!uploadFile?.secure_url) {
                return response(res, 400, "Failed to upload media")
            }
            mediaUrl = uploadFile.secure_url;
        } else if (content?.trim()) {
            finalContentType = "text";
        } else {
            return response(res, 400, "Status content is required");
        }

        const expiresAt = new Date();
        expiresAt.setHours(expiresAt.getHours() + 24)

        const status = new Status({
            user: userId,
            content: mediaUrl || content,
            contentType: finalContentType,
            expiresAt
        });

        await status.save();

        const populatedStatus = await Status.findById(status._id)
            .populate("user", "username profilePicture")
            .populate("viewers", "username profilePicture")

        // Tell everyone else who is online so their Status page updates live
        if (req.io && req.socketUserMap) {
            for (const [connectedUserId, socketId] of req.socketUserMap) {
                if (connectedUserId !== String(userId)) {
                    req.io.to(socketId).emit("new_status", populatedStatus);
                }
            }
        }

        return response(res, 201, "Status created successfully", populatedStatus);
    } catch (error) {
        discardUpload(file);
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};


exports.getStatuses = async (req, res) => {
    try {
        const statuses = await Status.find({
            expiresAt: { $gt: new Date() },
        })
            .populate("user", "username profilePicture")
            .populate("viewers", "username profilePicture")
            .sort({ createdAt: -1 });

        return response(res, 200, "statuses retrived successfully", statuses)
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};


exports.viewStatus = async (req, res) => {
    const { statusId } = req.params;
    const userId = req.user.userId;
    try {
        if (!mongoose.isValidObjectId(statusId)) {
            return response(res, 400, 'Invalid status id');
        }

        const status = await Status.findById(statusId);
        if (!status) {
            return response(res, 404, 'Status not found')
        }

        const isOwner = String(status.user) === String(userId);
        const alreadyViewed = status.viewers.some((v) => String(v) === String(userId));

        // Owners don't count as viewers of their own status; each viewer counts once
        if (!isOwner && !alreadyViewed) {
            status.viewers.push(userId);
            await status.save();
        }

        const updated = await Status.findById(statusId)
            .populate("viewers", "username profilePicture");

        // Tell the status owner (only on a *new* view)
        if (!isOwner && !alreadyViewed && req.io && req.socketUserMap) {
            const statusOwnerSocketId = req.socketUserMap.get(String(status.user));
            if (statusOwnerSocketId) {
                req.io.to(statusOwnerSocketId).emit("status_viewed", {
                    statusId,
                    viewerId: userId,
                    totalViews: updated.viewers.length,
                    viewers: updated.viewers,
                });
            }
        }

        return response(res, 200, 'status viewed successfully', { statusId, viewers: updated.viewers })
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};

// Only the owner can see who viewed a status
exports.getStatusViewers = async (req, res) => {
    const { statusId } = req.params;
    const userId = req.user.userId;
    try {
        if (!mongoose.isValidObjectId(statusId)) {
            return response(res, 400, 'Invalid status id');
        }

        const status = await Status.findById(statusId)
            .populate("viewers", "username profilePicture");
        if (!status) {
            return response(res, 404, 'Status not found');
        }
        if (String(status.user) !== String(userId)) {
            return response(res, 403, 'Not authorized to see viewers of this status');
        }

        return response(res, 200, 'viewers retrived successfully', status.viewers);
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};

exports.deleteStatus = async (req, res) => {
    const { statusId } = req.params;
    const userId = req.user.userId;
    try {
        if (!mongoose.isValidObjectId(statusId)) {
            return response(res, 400, 'Invalid status id');
        }

        const status = await Status.findById(statusId);
        if (!status) {
            return response(res, 404, "Status not found");
        }
        if (status.user.toString() !== userId) {
            return response(res, 403, "Not authorized to delete this status")
        }

        await status.deleteOne();

        // Emit socket event (was `res.io` and a misspelled map name, so it always threw / never ran)
        if (req.io && req.socketUserMap) {
            for (const [connectedUserId, socketId] of req.socketUserMap) {
                if (connectedUserId !== String(userId)) {
                    req.io.to(socketId).emit("status_deleted", statusId);
                }
            }
        }
        return response(res, 200, "Status deleted successsfully")
    } catch (error) {
        console.error(error);
        return response(res, 500, "Internal server error");
    }
};
