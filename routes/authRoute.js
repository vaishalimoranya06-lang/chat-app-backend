const express = require("express");
const authController = require("../controllers/authController"); // Fixed: plural & lowercase 'controllers'
const blockController = require("../controllers/blockController");
const authMiddleware = require("../middlewares/authMiddleware");
const { multerMiddleware } = require("../config/cloudinaryConfig");

const router = express.Router();

// Route definitions
router.post("/send-otp", authController.sendOtp);
router.post("/verify-otp", authController.verifyOtp);
router.get("/logout", authController.logout);

router.put("/update-profile", 
    authMiddleware,
     multerMiddleware, authController.updateProfile);
router.get("/check-auth", authMiddleware, authController.checkAuthenticated);
router.get("/users", authMiddleware, authController.getAllUsers);

// block / report
router.post("/block/:userId", authMiddleware, blockController.block);
router.delete("/block/:userId", authMiddleware, blockController.unblock);
router.post("/report/:userId", authMiddleware, blockController.report);

module.exports = router;