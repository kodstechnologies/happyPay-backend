import { Router } from "express";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import { checkServiceAccess } from "../../../middlewares/serviceAccess.middleware.js";
import { checkWalletLock } from "../../../middlewares/walletLock.middleware.js";
import validate from "../../../middlewares/validate.middleware.js";
import {
  getBillerCategoriesController,
  getAllBillersController,
  getBillersByCategoryIdController,
  getBillersByCategoryNameController,
  fetchBillController,
  payBillController,
  syncBbpsDataController,
} from "../controller/bbps.controller.js";
import {
  getBillersByCategoryIdSchema,
  getBillersByCategoryNameSchema,
  fetchBillSchema,
  payBillSchema,
} from "../validations/bbps.validation.js";

const router = Router();
const requireBbps = checkServiceAccess("bbps");

// Fetch all biller categories
router.get("/categories", authMiddleware, requireBbps, getBillerCategoriesController);

// Fetch all billers
router.get("/billers", authMiddleware, requireBbps, getAllBillersController);

// Fetch billers by category ID (Supports both POST body and GET with param/query)
router.post(
  "/billers/by-category-id",
  authMiddleware,
  requireBbps,
  validate(getBillersByCategoryIdSchema, "body"),
  getBillersByCategoryIdController
);

// Fetch billers by category name
router.post(
  "/billers/by-category",
  authMiddleware,
  requireBbps,
  validate(getBillersByCategoryNameSchema, "body"),
  getBillersByCategoryNameController
);

// Fetch / view bill details
router.post(
  "/view-bill",
  authMiddleware,
  requireBbps,
  validate(fetchBillSchema, "body"),
  fetchBillController
);

// Pay bill
router.post(
  "/pay-bill",
  authMiddleware,
  requireBbps,
  checkWalletLock,
  validate(payBillSchema, "body"),
  payBillController
);

// Sync BBPS categories and billers to database
router.post("/sync", authMiddleware, syncBbpsDataController);

export default router;
