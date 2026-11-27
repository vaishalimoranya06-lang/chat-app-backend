const express = require('express');
const statusController = require('../controllers/statusController');
const authMiddleware = require('../middlewares/authMiddleware');
const { multerMiddleware } = require("../config/cloudinaryConfig");

const router = express.Router();

router.post('/', authMiddleware,multerMiddleware, statusController.createStatus);
router.get('/' ,authMiddleware, statusController.getStatuses);




router.put('/status/view', authMiddleware,statusController.viewStatus)

router.delete('/:statusId', authMiddleware, statusController.deleteStatus);


module.exports = router;