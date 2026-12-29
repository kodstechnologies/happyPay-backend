import crypto from "crypto";
import ApiResponse from "../../../utils/ApiResponse.js";
import { asyncHandler } from "../../../utils/asyncHandler.js";
import { generate15CharTxnId } from "../../../utils/generateTxnId.js";
import UpiEkyc from "../models/upiEkyc.model.js";
import UpiTransaction from "../models/upiTransaction.model.js";
import { addAmountToWallet } from "../../wallet/services/wallet.service.js";
import {
  initiateUpiCashpointService,
  merchantRegistrationService,
  merchantRegistrationSendOtpService,
  merchantRegistrationVerifyService,
  sellerOnboardingService,
  merchantEkycService,
  getUpiStateListService,
  getUpiDistrictService,
} from "../services/upiCashpoint.service.js";

/**
 * Controller to initiate UPI Cashpoint payment
 */
const initiateUpiCashpointController = asyncHandler(async (req, res) => {
  const userId =
    req.user?.userId ||
    req.user?._id ||
    req.user?.id ||
    req.body?.userId;

  const merchantLoginId =
    req.body.merchantLoginId ||
    req.user?.outletid ||
    req.user?.outletId ||
    req.user?.mobile ||
    req.user?.userId ||
    "HAPPY_PAY_MERCHANT";

  let upiEkyc = null;
  if (userId || merchantLoginId) {
    upiEkyc = await UpiEkyc.findOne({
      $or: [
        ...(userId ? [{ userId }] : []),
        ...(merchantLoginId ? [{ merchantId: String(merchantLoginId).trim() }] : []),
      ],
    });

    if (!upiEkyc || upiEkyc.eKYCStatus !== "COMPLETED") {
      return res.status(403).json(
        ApiResponse.error(
          "Merchant eKYC verification is required before initiating payments.",
          null,
          null,
          403
        )
      );
    }
  }

  const txnid = req.body.txnid || generate15CharTxnId("TXN");
  const clientIp =
    req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
    req.socket?.remoteAddress ||
    req.ip ||
    "127.0.0.1";
  const payload = {
    ...req.body,
    txnid,
    userId: upiEkyc?.userId || userId,
    // Prefer the merchantId issued by the provider during registration
    merchantLoginId: String(upiEkyc?.merchantId || merchantLoginId).trim(),
    // Provider requires merchantId and ipaddress for initiatePayment
    merchantId: String(req.body.merchantId || upiEkyc?.merchantId || merchantLoginId).trim(),
    ipaddress: String(req.body.ipaddress || clientIp).trim(),
    // Device/app fields required by the provider (same set as seller-onboarding)
    deviceFingerprint:
      String(req.body.deviceFingerprint || "").trim() ||
      crypto.randomBytes(16).toString("hex"),
    appVersion: String(req.body.appVersion || "1.0.0").trim(),
    osType: String(req.body.osType || "WEB").trim().toUpperCase(),
    osVersion: String(req.body.osVersion || "1.0").trim(),
  };

  const result = await initiateUpiCashpointService(payload);

  console.log("========== [UPI Cashpoint Provider Response] ==========");
  console.log("Result type:", typeof result);
  console.log("Result:", result);
  console.log("Result keys:", typeof result === 'object' && result !== null ? Object.keys(result) : 'N/A');
  console.log("========================================================");

  return res.status(200).json(
    ApiResponse.success(
      result,
      "UPI Cashpoint transaction initiated successfully"
    )
  );
});

/**
 * Controller to send OTP for Merchant Registration
 * Strictly uses only merchantId
 */
const merchantRegistrationSendOtpController = asyncHandler(async (req, res) => {
  const { merchantId } = req.body;

  const result = await merchantRegistrationSendOtpService({ merchantId });

  return res.status(200).json(
    ApiResponse.success(
      result,
      result?.msg || result?.message || "Merchant registration OTP sent successfully"
    )
  );
});

/**
 * Controller to verify OTP for Merchant Registration
 * Strictly uses only merchantId and otp
 */
const merchantRegistrationVerifyController = asyncHandler(async (req, res) => {
  const { merchantId, otp } = req.body;

  const result = await merchantRegistrationVerifyService({ merchantId, otp });

  const msg = String(result?.msg || result?.message || "").trim();
  const statusUpper = String(result?.status || "").toUpperCase();

  // Validate that OTP verification actually succeeded ("OTP VERIFIED.")
  const isVerified =
    statusUpper === "SUCCESS" ||
    result?.status === true ||
    /otp\s*verified/i.test(msg) ||
    msg === "OTP VERIFIED.";

  if (!isVerified || statusUpper === "ERROR" || statusUpper === "FAILED" || result?.status === false) {
    return res.status(400).json(
      ApiResponse.error(
        msg || "OTP verification failed. Please enter a valid OTP.",
        result,
        null,
        400
      )
    );
  }

  return res.status(200).json(
    ApiResponse.success(
      result,
      result?.msg || result?.message || "OTP VERIFIED."
    )
  );
});

/**
 * Controller for Merchant Registration
 * Extracts userId from req.body and registers merchant with external provider
 */
const merchantRegistrationController = asyncHandler(async (req, res) => {
  const userId =
    req.body?.userId ||
    req.body?.userid ||
    req.user?.userId ||
    req.user?.id ||
    req.user?._id;

  if (!userId) {
    return res.status(400).json(
      ApiResponse.error("User ID is required in request body", null, null, 400)
    );
  }

  const clientIp =
    req.body?.ipaddress ||
    req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
    req.socket?.remoteAddress ||
    req.ip ||
    "127.0.0.1";

  const result = await merchantRegistrationService({
    userId,
    overrides: req.body,
    clientIp,
  });

  // Upsert UpiEkyc document — create if not exists, update merchantId if already there
  const returnedMerchantId =
    result?.merchantId ||
    result?.merchant_id ||
    result?.data?.merchantId ||
    result?.data?.merchant_id ||
    null;

  if (returnedMerchantId) {
    const upiEkyc = await UpiEkyc.findOneAndUpdate(
      { userId },
      { merchantId: String(returnedMerchantId), eKYCStatus: "PENDING" },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );

    // Link UpiEkyc doc back onto the User if not already linked
    const User = (await import("../../auth/model/user.model.js")).default;
    await User.findByIdAndUpdate(userId, { UpiEkyc: upiEkyc._id });
  }

  return res.status(200).json(
    ApiResponse.success(
      { ...result, merchantId: returnedMerchantId },
      result?.msg || result?.message || "Merchant registered successfully"
    )
  );
});

/**
 * Controller for Seller Onboarding
 * Strictly passes only (osVersion, osType, appVersion, deviceFingerprint, ipaddress, longitude, latitude, merchantId)
 */
const sellerOnboardingController = asyncHandler(async (req, res) => {
  const {
    osVersion,
    osType,
    appVersion,
    deviceFingerprint,
    ipaddress,
    longitude,
    latitude,
    merchantId,
  } = req.body;

  const clientIp =
    req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
    req.socket?.remoteAddress ||
    req.ip ||
    "127.0.0.1";

  const result = await sellerOnboardingService(
    {
      osVersion,
      osType,
      appVersion,
      deviceFingerprint,
      ipaddress,
      longitude,
      latitude,
      merchantId,
    },
    clientIp
  );

  return res.status(200).json(
    ApiResponse.success(
      result,
      result?.msg || result?.message || "Seller onboarded successfully"
    )
  );
});

//test


/**
 * Controller for Merchant eKYC
 * Strictly uses only merchantId and pidData
 */
const merchantEkycController = asyncHandler(async (req, res) => {
  const { merchantId, pidData } = req.body;
console.log("Merchant ID:", merchantId);
  console.log("PID Data type:", typeof pidData);
  console.log("PID Data length:", pidData?.length);
  console.log(
    "PID XML starts correctly:",
    pidData?.trim().startsWith("<?xml")
  );

  if (!merchantId || !pidData) {
    return res.status(400).json(
      ApiResponse.error("Merchant ID or PID data is missing", null, null, 400)
    );
  }
  const result = await merchantEkycService({ merchantId, pidData });

  const msg = String(result?.msg || result?.message || "").trim();
  const statusUpper = String(result?.status || "").toUpperCase();

  if (statusUpper === "ERROR" || statusUpper === "FAILED" || result?.status === false) {
    return res.status(400).json(
      ApiResponse.error(
        msg || "Merchant eKYC failed. Please verify biometric data and try again.",
        result,
        null,
        400
      )
    );
  }

  // Update eKYCStatus to COMPLETED upon successful eKYC verification
  if (merchantId) {
    await UpiEkyc.findOneAndUpdate(
      { merchantId: String(merchantId).trim() },
      { eKYCStatus: "COMPLETED", eKYCRejectionReason: null },
      { returnDocument: 'after' }
    );
  }

  return res.status(200).json(
    ApiResponse.success(
      result,
      result?.msg || result?.message || "Merchant eKYC completed successfully"
    )
  );
});

/**
 * Controller to fetch UPI State List with pagination
 * Supports: page, limit, search parameters
 */
const getUpiStateListController = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const { page = 1, limit = 20, search = "" } = body;

  const result = await getUpiStateListService({
    page: Number(page),
    limit: Number(limit),
    search: String(search).trim(),
  });

  return res.status(200).json(
    ApiResponse.success(result, "UPI state list fetched successfully")
  );
});

/**
 * Controller to fetch UPI Districts by State Code with pagination
 * Requires: stateCode in body (e.g. "RJ")
 * Supports: page, limit, search parameters
 */
const getUpiDistrictController = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const { stateCode, page = 1, limit = 20, search = "" } = body;

  if (!stateCode) {
    return res.status(400).json(
      ApiResponse.error("stateCode is required", null, null, 400)
    );
  }

  const result = await getUpiDistrictService({
    stateCode: String(stateCode).trim(),
    page: Number(page),
    limit: Number(limit),
    search: String(search).trim(),
  });

  return res.status(200).json(
    ApiResponse.success(result, "UPI district list fetched successfully")
  );
});

/**
 * Controller to confirm a payment has been received (mark PAID)
 * POST /api/v1/upi-cashpoint/confirm-payment
 */
const confirmPaymentController = asyncHandler(async (req, res) => {
  const { txnid } = req.body;

  if (!txnid) {
    return res.status(400).json(ApiResponse.error("txnid is required", null, null, 400));
  }

  // Mark the UPI transaction as PAID
  const txn = await UpiTransaction.findOneAndUpdate(
    { txnid: String(txnid).trim(), status: "INITIATED" },
    { status: "PAID" },
    { returnDocument: "after" }
  );

  if (!txn) {
    return res.status(404).json(ApiResponse.error("Transaction not found or already processed", null, null, 404));
  }

  // Credit the retailer's wallet and record a Transaction entry
  let balanceAfter = null;
  try {
    const wallet = await addAmountToWallet(
      String(txn.userId),
      Number(txn.amount),
      null,        // no razorpay_order_id
      null,        // no razorpay_payment_id
      txn.txnid,   // referenceKey
      `UPI Cashpoint Payment Received — Txn: ${txn.txnid}`,
      "UPI"        // service
    );
    balanceAfter = Number(wallet?.balance ?? 0);
  } catch (walletErr) {
    // Wallet credit failed — still report the UPI txn as PAID but surface the error
    return res.status(500).json(
      ApiResponse.error(
        walletErr?.message || "Payment marked as PAID but wallet credit failed",
        { txnid: txn.txnid, status: txn.status, amount: txn.amount },
        null,
        500
      )
    );
  }

  return res.status(200).json(
    ApiResponse.success(
      { txnid: txn.txnid, status: txn.status, amount: txn.amount, balanceAfter },
      "Payment confirmed and wallet credited successfully"
    )
  );
});

/**
 * Controller to get the logged-in retailer's UPI Cashpoint transactions
 * GET /api/v1/upi-cashpoint/my-transactions
 */
const getMyTransactionsController = asyncHandler(async (req, res) => {
  const userId = req.user?.userId || req.user?.id || req.user?._id;

  if (!userId) {
    return res.status(401).json(ApiResponse.error("Unauthorized", null, null, 401));
  }

  const transactions = await UpiTransaction.find({ userId })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();

  return res.status(200).json(
    ApiResponse.success(transactions, "Transactions fetched successfully")
  );
});

export {
  initiateUpiCashpointController,
  merchantRegistrationController,
  merchantRegistrationSendOtpController,
  merchantRegistrationVerifyController,
  sellerOnboardingController,
  merchantEkycController,
  getUpiStateListController,
  getUpiDistrictController,
  confirmPaymentController,
  getMyTransactionsController,
};
