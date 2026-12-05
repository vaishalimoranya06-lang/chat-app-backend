const express = require('express');
const chatController = require('../controllers/chatController');
const groupController = require('../controllers/groupController');
const authMiddleware = require('../middlewares/authMiddleware');
const { multerMiddleware } = require("../config/cloudinaryConfig");


const router = express.Router();

// ---- sending / reading
router.post('/send-message', authMiddleware, multerMiddleware, chatController.sendMessage);
router.get('/conversations', authMiddleware, chatController.getConversation);
router.get('/conversations/:conversationId/messages', authMiddleware, chatController.getMessages);
router.get('/conversations/:conversationId/search', authMiddleware, chatController.searchMessages);
router.put('/conversations/:conversationId/preferences', authMiddleware, chatController.updatePreferences);

// ---- message actions (fixed paths first so ":messageId" doesn't swallow them)
router.put('/messages/read', authMiddleware, chatController.markAsRead);
router.post('/messages/forward', authMiddleware, chatController.forwardMessages);
router.get('/messages/starred', authMiddleware, chatController.getStarred);

router.get('/messages/:messageId/info', authMiddleware, chatController.getMessageInfo);
router.put('/messages/:messageId/star', authMiddleware, chatController.starMessage);
router.post('/messages/:messageId/star', authMiddleware, chatController.starMessageOn);
router.delete('/messages/:messageId/star', authMiddleware, chatController.starMessageOff);
router.put('/messages/:messageId', authMiddleware, chatController.editMessage);
router.delete('/messages/:messageId', authMiddleware, chatController.deleteMessage);

// ---- groups
router.post('/groups', authMiddleware, multerMiddleware, groupController.createGroup);
router.put('/groups/:conversationId', authMiddleware, multerMiddleware, groupController.updateGroup);
router.post('/groups/:conversationId/members', authMiddleware, groupController.addMembers);
router.delete('/groups/:conversationId/members/:userId', authMiddleware, groupController.removeMember);
router.post('/groups/:conversationId/leave', authMiddleware, groupController.leaveGroup);
router.put('/groups/:conversationId/admins', authMiddleware, groupController.setAdmin);

// ---- call history
router.get('/calls', authMiddleware, chatController.getCalls);


module.exports = router;
