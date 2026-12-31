import { Router } from "express";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import { checkServiceAccess } from "../../../middlewares/serviceAccess.middleware.js";
import { checkWalletLock } from "../../../middlewares/walletLock.middleware.js";
import validate from "../../../middlewares/validate.middleware.js";
import {
  getRemitterDetailsController,
  lookupCustomerMobileController,
  registerRemitterController,
  verifyRemitterOtpController,
  performRemitterEkycController,
  fetchBeneficiariesController,
  verifyBeneficiaryAccountController,
  verifyBeneficiaryController,
  addBeneficiaryController,
  deleteBeneficiaryController,
  verifyDeleteBeneficiaryOtpController,
  generateTransactionOtpController,
  executeTransactionController,
  checkTransactionStatusController,
} from "../controller/dmt.controller.js";
import {
  remitterQuerySchema,
  customerMobileLookupSchema,
  remitterRegisterSchema,
  remitterVerifyOtpSchema,
  remitterEkycSchema,
  beneficiaryFetchSchema,
  accountVerifySchema,
  beneficiaryVerifySchema,
  beneficiaryAddSchema,
  beneficiaryDeleteSchema,
  beneficiaryDeleteVerifySchema,
  transactionOtpSchema,
  transactionExecuteSchema,
  transactionStatusSchema,
} from "../validations/dmt.validation.js";

const router = Router();
const requireDmt = checkServiceAccess("dmt");

router.post(
  "/customer-mobile",
  authMiddleware,
  requireDmt,
  validate(customerMobileLookupSchema, "body"),
  lookupCustomerMobileController
);

router.post(
  "/login-remitter",
  authMiddleware,
  requireDmt,
  validate(remitterQuerySchema, "body"),
  getRemitterDetailsController
);

router.post(
  "/register-remitter",
  authMiddleware,
  requireDmt,
  validate(remitterRegisterSchema, "body"),
  registerRemitterController
);

router.post(
  "/register-remitter-verify",
  authMiddleware,
  requireDmt,
  validate(remitterVerifyOtpSchema, "body"),
  verifyRemitterOtpController
);

router.post(
  "/remitter-ekyc",
  authMiddleware,
  requireDmt,
  validate(remitterEkycSchema, "body"),
  performRemitterEkycController
);

// =============================================================
// Beneficiary Management Routes
// =============================================================

router.post(
  "/fetch-beneficiaries",
  authMiddleware,
  requireDmt,
  validate(beneficiaryFetchSchema, "body"),
  fetchBeneficiariesController
);

router.post(
  "/verify-account",
  authMiddleware,
  requireDmt,
  validate(accountVerifySchema, "body"),
  verifyBeneficiaryAccountController
);

router.post(
  "/verify-beneficiary",
  authMiddleware,
  requireDmt,
  validate(beneficiaryVerifySchema, "body"),
  verifyBeneficiaryController
);


router.post(
  "/add-beneficiary",
  authMiddleware,
  requireDmt,
  validate(beneficiaryAddSchema, "body"),
  addBeneficiaryController
);

// Initiate Delete Beneficiary (Triggers OTP)
router.post(
  "/delete-beneficiary",
  authMiddleware,
  requireDmt,
  validate(beneficiaryDeleteSchema, "body"),
  deleteBeneficiaryController
);

// Verify Delete Beneficiary OTP
router.post(
  "/delete-beneficiary-verify",
  authMiddleware,
  requireDmt,
  validate(beneficiaryDeleteVerifySchema, "body"),
  verifyDeleteBeneficiaryOtpController
);

// =============================================================
// Money Transfer & Status Routes
// =============================================================

// Pre-Transaction OTP Generation
router.post(
  "/generate-transaction-otp",
  authMiddleware,
  requireDmt,
  checkWalletLock,
  validate(transactionOtpSchema, "body"),
  generateTransactionOtpController
);

// Execute DMT Money Transfer
router.post(
  "/do-transaction",
  authMiddleware,
  requireDmt,
  checkWalletLock,
  validate(transactionExecuteSchema, "body"),
  executeTransactionController
);

// Transaction Status Inquiry
router.post(
  "/transaction-status",
  authMiddleware,
  validate(transactionStatusSchema, "body"),
  checkTransactionStatusController
);


export default router;
