const express = require("express");
const router = express.Router();

const {
  loginController,
  seedUsersController,
  getCredentialsController
} = require("../controllers/authController");

const { requireAuth, requireRole } = require("../middlewares/auth");

router.post("/login", loginController);
router.post("/seed-users", requireAuth, requireRole("admin"), seedUsersController);
router.get("/credentials", requireAuth, requireRole("admin"), getCredentialsController);

module.exports = router;
