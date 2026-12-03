import { Router } from "express";
import authMiddleware, { requireAdmin } from "../../../middlewares/auth.middleware.js";
import { validateDebitRetailerWallet } from "../validators/adminWallet.validators.js";
import {
  getAdminWalletBalanceController,
  debitRetailerWalletController,
  getAdminWalletTransactionsController,
} from "../controllers/adminWallet.controller.js";

const router = Router();

router.use(authMiddleware);
router.use(requireAdmin);

/**
 * @route   GET /api/v1/admin/wallet/balance
 * @desc    Get authenticated admin wallet balance
 */
router.get("/balance", getAdminWalletBalanceController);

/**
 * @route   GET /api/v1/admin/wallet/transactions
 * @desc    List recent admin wallet (MANUAL) transactions
 */
router.get("/transactions", getAdminWalletTransactionsController);

/**
 * @route   POST /api/v1/admin/wallet/debit-retailer
 * @desc    Debit retailer wallet and credit admin wallet
 */
router.post("/debit-retailer", validateDebitRetailerWallet, debitRetailerWalletController);

export default router;
