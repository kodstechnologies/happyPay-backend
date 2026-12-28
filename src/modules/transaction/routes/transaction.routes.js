import { Router } from "express";
import {
  getRetailerTransactionsController,
  getRetailerCommissionsController,
} from "../controller/transaction.controller.js";
import authMiddleware from "../../../middlewares/auth.middleware.js";

const router = Router();

// Protect all transaction routes
router.use(authMiddleware);

// GET /api/v1/transactions
router.get("/", getRetailerTransactionsController);

// GET /api/v1/transactions/commissions
router.get("/commissions", getRetailerCommissionsController);

export default router;
