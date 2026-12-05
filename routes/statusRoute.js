const express = require('express');
const statusController = require('../controllers/statusController');
const authMiddleware = require('../middlewares/authMiddleware');
const { multerMiddleware } = require("../config/cloudinaryConfig");

const router = express.Router();

router.post('/', authMiddleware, multerMiddleware, statusController.createStatus);
router.get('/', authMiddleware, statusController.getStatuses);

// The client calls PUT /api/status/:statusId/view (the old route had no :statusId param at all)
router.put('/:statusId/view', authMiddleware, statusController.viewStatus);
router.get('/:statusId/viewers', authMiddleware, statusController.getStatusViewers);

router.delete('/:statusId', authMiddleware, statusController.deleteStatus);


module.exports = router;
