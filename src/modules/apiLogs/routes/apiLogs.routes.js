import { Router } from "express";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import requireAdmin from "../../../middlewares/admin.middleware.js";
import { getApiErrorLogsController, getApiErrorLogByIdController } from "../controllers/apiLogs.controller.js";

const router = Router();

router.get("/", authMiddleware, requireAdmin, getApiErrorLogsController);
router.get("/:id", authMiddleware, requireAdmin, getApiErrorLogByIdController);

export default router;
