import mongoose from "mongoose";
import bcrypt from "bcrypt";
import Wallet from "../model/wallet.model.js";
import Transaction from "../../transaction/model/transaction.model.js";
import User from "../../auth/model/user.model.js";
import AepsEkyc from "../../AEPS/model/aepsEkyc.model.js";

import { ApiError } from "../../../utils/ApiError.js";
import { generate15CharTxnId } from "../../../utils/generateTxnId.js";
import { payoutSettlement, addSettlementAccount, getBankList, payoutSettlementBankList as fetchPayoutSettlementBankListProvider } from "../../external/services/provider.service.js";
import { sendWalletTransferNotification } from "../../notifications/services/notification.services.js";
import DistributorMapping from "../../network/model/distributorMapping.model.js";
import { calculateTransactionPricing } from "../../pricing/services/pricingEngine.service.js";
import { resolveBankForPayout } from "../../bankMaster/services/bankMaster.service.js";
import { resolveBankLogoUrl } from "../../bankMaster/constants/bankLogos.js";



export const verifyUserTransactionMpin = async (user, rawMpin) => {
  const mpin = String(rawMpin || "").trim();
  if (!mpin || !/^\d{4}$/.test(mpin)) {
    throw ApiError.badRequest("Please enter a valid 4-digit MPIN");
  }

  if (!user || !user.MPIN) {
    throw ApiError.badRequest(
      "Transaction MPIN is not configured. Please set up your MPIN in Security Settings first."
    );
  }

  const isBcrypt =
    user.MPIN.startsWith("$2a$") ||
    user.MPIN.startsWith("$2b$") ||
    user.MPIN.startsWith("$2y$");

  const isMatch = isBcrypt
    ? await bcrypt.compare(mpin, user.MPIN)
    : String(user.MPIN).trim() === mpin;

  if (!isMatch) {
    throw ApiError.badRequest("Incorrect security MPIN. Please try again.");
  }

  // Transparent upgrade: if legacy unhashed MPIN was matched, re-hash it to bcrypt now
  if (!isBcrypt) {
    user.MPIN = await bcrypt.hash(mpin, 10);
    await user.save();
  }

  return true;
};


export const payoutSettlementBankList = async ({ page = 1, limit = 50, search = "" } = {}) => {
  // Use the same AEPS bank list service as AEPS page
  const aepsResult = await getBankList({ page, limit, search });
  const rawList = Array.isArray(aepsResult?.data) ? aepsResult.data : [];

  const data = rawList.map((b) => ({
    name: b.name || b.description || "",
    description: b.name || b.description || "",
    code: String(b.bank_id || b.iin || b.id || b.code || "").trim(),
    bank_id: b.bank_id || b.id || "",
    iin: b.iin || "",
    activeFlag: b.activeFlag ?? 1,
    aeps_enabled: b.aeps_enabled ?? 1,
    aadhaarpay_enabled: b.aadhaarpay_enabled ?? 1,
    logoUrl: resolveBankLogoUrl(b.logoUrl),
  })).sort((a, b) => a.name.localeCompare(b.name));

  return {
    data,
    meta: aepsResult.meta || {
      total: data.length,
      page: Math.max(Number(page) || 1, 1),
      limit: Math.max(Number(limit) || 50, 1),
      totalPages: 1,
    },
  };
};

export const addAmountToWallet = async (
  userId,
  amount,
  razorpay_order_id = null,
  razorpay_payment_id = null,
  referenceKey = null,
  description = "Wallet Topup",
  service = "RAZORPAY"
) => {
  const session = await mongoose.startSession();
  let updatedWallet = null;

  try {
    await session.withTransaction(async () => {
      const wallet = await Wallet.findOne({ user: userId }).session(session);
      if (!wallet) {
        throw ApiError.notFound("Wallet not found for user");
      }

      const balanceBefore = wallet.balance;
      const balanceAfter = balanceBefore + amount;

      wallet.balance = balanceAfter;
      await wallet.save({ session });

      const uniqueTxnId = generate15CharTxnId("TXN");

      const transaction = new Transaction({
        wallet: wallet._id,
        type: "credit",
        amount,
        balanceBefore,
        balanceAfter,
        payee: {
          bankName: "Self Wallet",
        },
        service,
        transactionId: uniqueTxnId,
        referenceKey: referenceKey || null,
        ...(razorpay_order_id ? { razorpay_order_id } : {}),
        ...(razorpay_payment_id ? { razorpay_payment_id } : {}),
        status: "success",
        description,
      });
      await transaction.save({ session });


      updatedWallet = wallet;
    });

    return updatedWallet;
  } finally {
    session.endSession();
  }
};


export const getUserWalletBalance = async (userId) => {

  let wallet = await Wallet.findOne({ user: userId })
    .select("_id user balance holdBalance currency status isWalletLocked lockedAt lockedBy lockReason")
    .lean();

  if (!wallet) {
    wallet = await Wallet.findOneAndUpdate(
      { user: userId },
      {
        $setOnInsert: {
          user: userId,
          balance: 0,
          holdBalance: 0,
          currency: "INR",
          status: "active",
        },
      },
      {
        upsert: true,
        returnDocument: 'after',
        setDefaultsOnInsert: true,
        lean: true,
      }
    ).select("_id user balance holdBalance currency status isWalletLocked lockedAt lockedBy lockReason");
  }

  const balance = Number(wallet.balance || 0);
  const holdBalance = Number(wallet.holdBalance || 0);
  const availableBalance = Math.max(0, balance - holdBalance);

  return {
    walletId: wallet._id,
    userId: wallet.user,
    balance: Number(balance.toFixed(2)),
    holdBalance: Number(holdBalance.toFixed(2)),
    availableBalance: Number(availableBalance.toFixed(2)),
    currency: wallet.currency || "INR",
    status: wallet.status || "active",
    isWalletLocked: Boolean(wallet.isWalletLocked),
    lockedAt: wallet.lockedAt || null,
    lockedBy: wallet.lockedBy || null,
    reason: wallet.lockReason || null,
  };
};

export const createWallet = async (userId) => {
  const existingWallet = await Wallet.findOne({ user: userId });
  if (existingWallet) {
    return existingWallet;
  }

  const wallet = new Wallet({
    user: userId,
    balance: 0,
    holdBalance: 0,
    currency: "INR",
    status: "active",
  });

  return await wallet.save();
};

export const recordFailedWalletPayment = async (
  userId,
  amount,
  razorpay_order_id = null,
  razorpay_payment_id = null,
  referenceKey = null,
  description = "Failed Wallet Topup"
) => {
  const wallet = await Wallet.findOne({ user: userId });
  if (!wallet) {
    return null;
  }

  const currentBalance = Number(wallet.balance || 0);
  const uniqueTxnId = generate15CharTxnId("TXN");

  const transaction = new Transaction({
    wallet: wallet._id,
    type: "credit",
    amount: Number(amount || 0),
    balanceBefore: currentBalance,
    balanceAfter: currentBalance,
    payee: {
      bankName: "Self Wallet",
    },
    service: "RAZORPAY",
    transactionId: uniqueTxnId,
    referenceKey: referenceKey || null,
    razorpay_order_id: razorpay_order_id || null,
    razorpay_payment_id: razorpay_payment_id || null,
    status: "failed",
    description,
  });

  return await transaction.save();
};


/**
 * Records a failed service transaction WITHOUT moving any balance.
 * Used so failed AEPS/DMT/etc attempts show up in transaction history
 * for both admin and retailer views.
 */
export const recordFailedServiceTransaction = async ({
  userId,
  type = "debit",
  amount,
  service,
  transactionId = null,
  payee = {},
  description = "",
  failureReason = null,
  providerStatus = null,
  providerResponse = null,
  charges = 0,
}) => {
  if (!userId) return null;

  const wallet = await Wallet.findOne({ user: userId });
  if (!wallet) return null;

  const balance = Number(wallet.balance || 0);
  const numAmount = Math.round(Number(amount || 0) * 100) / 100;
  if (!numAmount || numAmount <= 0) return null;

  const transaction = new Transaction({
    wallet: wallet._id,
    type,
    amount: numAmount,
    balanceBefore: balance,
    balanceAfter: balance,
    payee: {
      name: payee.name || payee.accountHolderName || undefined,
      mobile: payee.mobile || undefined,
      shopName: payee.shopName || undefined,
      bankName: payee.bankName || undefined,
      aadharNumber: payee.aadharNumber || undefined,
      accountNumber: payee.accountNumber || undefined,
      ifscCode: payee.ifscCode || undefined,
      accountHolderName: payee.accountHolderName || payee.name || undefined,
    },
    service,
    transactionId: transactionId || generate15CharTxnId("TXN"),
    status: "failed",
    failureReason: failureReason || null,
    providerStatus: providerStatus || null,
    providerInitResponse: providerResponse || null,
    charges: Math.max(0, Math.round(Number(charges || 0) * 100) / 100),
    description:
      description ||
      `${service} ${type === "credit" ? "Credit" : "Debit"} of ₹${numAmount} - Failed`,
  });

  return await transaction.save();
};


export const getSettlementBankInfoService = async (userId) => {
  if (!userId) {
    throw ApiError.badRequest("User ID is required");
  }

  const [user, walletData] = await Promise.all([
    User.findById(userId)
      .select("fullName mobile email status adminApproved kycStatus banks shop.name")
      .lean(),
    getUserWalletBalance(userId),
  ]);

  if (!user) {
    throw ApiError.notFound("Retailer not found");
  }

  const rawBanks = Array.isArray(user.banks) ? user.banks : [];

  const mappedBanks = rawBanks
    .filter((b) => b && b.isActive !== false)
    .map((b) => {
      const acc = String(b.accountNumber || "").trim();
      const masked = acc.length > 4 ? `•••• •••• ${acc.slice(-4)}` : acc;
      const bankName = String(b.name || b.bank_name || b.bankName || "Bank Account").trim();
      return {
        _id: b._id ? b._id.toString() : "",
        name: bankName,
        bank_code: b.bank_code || "",
        bankMasterId: b.bankMasterId ? b.bankMasterId.toString() : null,
        accountNumber: acc,
        maskedAccountNumber: masked,
        ifscCode: String(b.ifscCode || "").trim().toUpperCase(),
        branchName: b.branchName || "",
        accountType: b.accountType || "Savings Account",
        isPrimary: Boolean(b.isPrimary),
        isActive: b.isActive !== false,
        isVerified: true,
      };
    });

  // Resolve payout.bankCode from BankMaster for any bank that has a
  // bankMasterId but is missing a stored bank_code.
  const masterCodeMap = {};
  const idsToResolve = mappedBanks
    .filter((b) => b.bankMasterId && !b.bank_code)
    .map((b) => b.bankMasterId);

  if (idsToResolve.length > 0) {
    const results = await Promise.allSettled(
      idsToResolve.map((id) => resolveBankForPayout(id))
    );
    results.forEach((result, idx) => {
      if (result.status === "fulfilled" && result.value?.bankCode) {
        masterCodeMap[idsToResolve[idx]] = result.value.bankCode;
      }
    });
  }

  const activeBanks = mappedBanks.map((b) => ({
    ...b,
    bank_code: b.bank_code || (b.bankMasterId && masterCodeMap[b.bankMasterId]) || "",
  }));

  const primaryBank =
    activeBanks.find((b) => b.isPrimary) || activeBanks[0] || null;

  return {
    retailer: {
      id: user._id ? user._id.toString() : "",
      fullName: user.fullName || "",
      mobile: user.mobile || "",
      email: user.email || "",
      shopName: user.shop?.name || "",
      status: user.status || "active",
      adminApproved: user.adminApproved || "pending",
      isKycApproved: user.adminApproved === "approved",
    },
    wallet: {
      walletId: walletData.walletId,
      totalBalance: walletData.balance,
      holdBalance: walletData.holdBalance,
      availableBalance: walletData.availableBalance,
      currency: walletData.currency || "INR",
      status: walletData.status || "active",
    },
    banks: activeBanks,
    primaryBank,
    limits: {
      minSettlementAmount: 100,
      maxSettlementPerTxn: 50000,
      dailySettlementLimit: 200000,
      supportedModes: ["IMPS", "NEFT"],
    },
  };
};


const isUnlinkedSettlementAccount = (error) => {
  const msg = String(error?.message || "").toLowerCase();
  return (
    msg.includes("invalid settlement account") ||
    msg.includes("linked bank account") ||
    msg.includes("link a new account")
  );
};

const isAlreadyLinkedAccount = (error) =>
  String(error?.message || "").toLowerCase().includes("already");

const buildSettlementLinkPayload = (providerPayload) => ({
  outlet_id: providerPayload.outlet_id,
  account_number: providerPayload.account_number,
  account: providerPayload.account_number,
  ifsc: providerPayload.ifsc,
  bank_name: providerPayload.bank_name,
  bankid: providerPayload.bank_name,
  beneficiary_name: providerPayload.beneficiary_name,
  name: providerPayload.beneficiary_name,
  benMobile: providerPayload.benMobile,
  mobile: providerPayload.benMobile,
  accountType: providerPayload.accountType,
  branchName: providerPayload.branchName,
  lat: providerPayload.lat,
  long: providerPayload.long,
});

export const initiateSettlementPayoutService = async (userId, payload = {}) => {
  if (!userId) {
    throw ApiError.unauthorized("User not authenticated");
  }

  const numAmount = Number(payload.amount);
  if (!numAmount || isNaN(numAmount) || numAmount <= 0) {
    throw ApiError.badRequest("Please enter a valid settlement amount");
  }

  if (numAmount < 100) {
    throw ApiError.badRequest("Minimum settlement amount is ₹100");
  }

  // 1. Fetch user to check KYC & identity details
  const user = await User.findById(userId)
    .select("fullName mobile status adminApproved banks MPIN AepsEkyc")
    .populate("AepsEkyc", "outletId");

  if (!user) {
    throw ApiError.notFound("Retailer not found");
  }

  if (user.status == "blocked" || user.status == "blocked") {
    throw ApiError.forbidden("Retailer account is currently inactive or suspended");
  }

  if (user.adminApproved !== "approved") {
    throw ApiError.forbidden("Retailer KYC is not approved for settlement payouts");
  }

  // Step 1: Atomic MPIN Verification Guard before external provider or wallet lock
  await verifyUserTransactionMpin(user, payload.mpin);

  // 2. Pre-verify wallet balance before calling provider
  const wallet = await Wallet.findOne({ user: userId });
  if (!wallet) {
    throw ApiError.notFound("Wallet not found for retailer");
  }

  if (wallet.isWalletLocked) {
    throw ApiError.forbidden("Your wallet is locked. Please contact support for assistance.");
  }

  const currentBalance = Number(wallet.balance || 0);
  const holdBalance = Number(wallet.holdBalance || 0);
  const availableBalance = Math.max(0, currentBalance - holdBalance);

  let txnid = generate15CharTxnId("TXN");
  const recordedBankName = String(
    payload.bank_name || payload.bankName || payload.name || "Bank Account"
  ).trim();

  // Validate required fields
  if (!payload.benMobile || !/^\d{10}$/.test(String(payload.benMobile).trim())) {
    throw ApiError.badRequest("Beneficiary mobile number must be a valid 10-digit number");
  }

  if (!payload.beneficiary_name || String(payload.beneficiary_name).trim().length < 3) {
    throw ApiError.badRequest("Beneficiary name is required and must be at least 3 characters");
  }

  if (!payload.account_number || String(payload.account_number).trim().length < 5) {
    throw ApiError.badRequest("Account number is required and must be at least 5 digits");
  }

  if (!payload.ifsc || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(payload.ifsc).trim().toUpperCase())) {
    throw ApiError.badRequest("IFSC code must be in valid format (e.g., SBIN0001234)");
  }

  // ── Bank Master resolution ────────────────────────────────────────────────
  // If the frontend sent a bankMasterId, resolve the authoritative payout bank
  // code from BankMaster. This handles new registrations that store _id in
  // bankMasterId. For older records (no bankMasterId), payload.bank_name
  // already holds the legacy payout code — fall through unchanged.
  let resolvedBankCode = String(payload.bank_name || "").trim();

  console.log("========== [Settlement Payout] Bank resolution ==========");
  console.log("payload.bankMasterId:", payload.bankMasterId);
  console.log("payload.bank_name:", payload.bank_name);
  console.log("payload.bank / payload.bankCode:", payload.bank, payload.bankCode);
  console.log("resolvedBankCode (before BankMaster lookup):", resolvedBankCode);
  if (payload.bankMasterId) {
    try {
      const bmResolved = await resolveBankForPayout(String(payload.bankMasterId));
      if (bmResolved?.bankCode) {
        resolvedBankCode = String(bmResolved.bankCode).trim();
        console.log(`[Payout] Resolved bank code from BankMaster ${payload.bankMasterId}: ${resolvedBankCode}`);
      } else {
        console.log(`[Payout] BankMaster ${payload.bankMasterId} returned no bankCode:`, bmResolved);
      }
    } catch (bmErr) {
      // Bank Master resolution failed — either not found or payout disabled.
      // Surface a clear error rather than silently falling back.
      console.log(`[Payout] BankMaster resolution failed for ${payload.bankMasterId}:`, bmErr?.message);
      throw ApiError.badRequest(bmErr?.message || "Bank is not enabled for payout transactions");
    }
  }
  console.log("Final resolvedBankCode sent to provider:", resolvedBankCode);
  console.log("==========================================================");

  // Validate that we have a usable bank code after resolution
  if (!resolvedBankCode) {
    throw ApiError.badRequest("Bank payout code could not be resolved. Please re-link your bank account.");
  }
  // ─────────────────────────────────────────────────────────────────────────

  let outletId = String(user.AepsEkyc?.outletId || "").trim();
  if (!outletId) {
    const ekyc = await AepsEkyc.findOne({ userId }).select("outletId");
    outletId = String(ekyc?.outletId || "").trim();
  }
  if (!outletId) {
    throw ApiError.badRequest(
      "Retailer outlet ID is missing. Complete merchant onboarding before settlement payout."
    );
  }

  const providerPayload = {
    accountType: payload.accountType || "Savings Account",
    branchName: payload.branchName || "",
    benMobile: String(payload.benMobile).trim(),
    bank_name: resolvedBankCode,
    beneficiary_name: String(payload.beneficiary_name).trim(),
    ifsc: String(payload.ifsc || "").trim().toUpperCase(),
    account_number: String(payload.account_number).trim(),
    amount: numAmount,
    mode: payload.mode || "IMPS",
    lat: payload.lat || "",
    long: payload.long || "",
    txnid: txnid,
    outlet_id: outletId,
  };

  console.log("[Payout] providerPayload.bank_name:", providerPayload.bank_name);
  console.log("[Payout] providerPayload.beneficiary_name:", providerPayload.beneficiary_name);
  console.log("[Payout] providerPayload.benMobile:", providerPayload.benMobile);
  console.log("[Payout] providerPayload.ifsc:", providerPayload.ifsc);
  console.log("[Payout] providerPayload.account_number:", providerPayload.account_number);
  console.log("[Payout] providerPayload.amount:", providerPayload.amount);

  // 4. Calculate pricing/commission using pricing engine
  console.log("===== PAYOUT PRICING CALCULATION START =====");
  const pricingResult = await calculateTransactionPricing({
    userId,
    service: "PAYOUT",
    category: "Transfer To Bank",
    amount: numAmount,
  });
  console.log("Pricing calculation result:", pricingResult);
  console.log("===== PAYOUT PRICING CALCULATION END =====");

  const {
    charges,
    retailerCommission = 0,
    retailerNetCommission = 0,
    distributorCommission = 0,
    distributorNetCommission = 0,
    distributorId,
    commissionBreakdown,
  } = pricingResult;

  // PAYOUT debits principal + retailer commission only (provider/admin
  // charges are not passed on to the retailer). The retailer commission is
  // the net amount after TDS (0.5%) and GST (18%) deductions.
  const netDebitAmount = Math.round((numAmount + retailerNetCommission) * 100) / 100;

  // Check if sufficient balance is available after calculating net debit amount
  if (netDebitAmount > availableBalance) {
    throw ApiError.badRequest("Insufficient wallet balance for settlement");
  }

  // 5. Call external payoutSettlement from external service.
  // The provider only pays a bank account that is already linked to the outlet.
  // If it rejects the account, link it with addaccount and retry once.
  console.log("===== PAYOUT PROVIDER PAYLOAD =====");
  console.log(JSON.stringify(providerPayload, null, 2));
  console.log("====================================");

  // Records a failed payout attempt so it shows up in transaction records.
  // Best-effort: never masks the original provider error.
  const recordFailedPayout = async ({ providerResponse, failureMessage }) => {
    try {
      const providerTxnIdFailed =
        providerResponse?.data?.txn_id ||
        providerResponse?.txn_id ||
        providerResponse?.data?.transaction_id ||
        providerResponse?.transaction_id ||
        null;

      const failedTxn = new Transaction({
        wallet: wallet._id,
        type: "debit",
        amount: numAmount,
        netDebitAmount,
        balanceBefore: currentBalance,
        balanceAfter: currentBalance, // No balance change since it failed
        payee: {
          name: providerPayload.beneficiary_name || user.fullName,
          mobile: user.mobile,
          bankName: recordedBankName,
          accountNumber: providerPayload.account_number,
          ifscCode: providerPayload.ifsc,
          accountHolderName: providerPayload.beneficiary_name || user.fullName,
        },
        service: "PAYOUT",
        transactionId: txnid,
        providerTxnId: providerTxnIdFailed,
        providerStatus: String(providerResponse?.status || providerResponse?.data?.status || "FAILED").toUpperCase(),
        providerInitResponse: providerResponse || null,
        paymentMode: providerPayload.mode || "IMPS",
        status: "failed",
        failureReason: failureMessage,
        description: `Settlement via ${providerPayload.mode} to **** (${providerPayload.account_number.slice(-4)}) - Failed: ${failureMessage}`,
        commissionEarned: 0,
        charges,
        distributorCommission: distributorNetCommission,
        distributorId: distributorId || null,
        commissionBreakdown,
      });
      await failedTxn.save();
      console.log(`[PAYOUT] Failed transaction recorded. transactionId=${txnid}`);
    } catch (recordErr) {
      console.error("[PAYOUT] Failed to record failed transaction:", recordErr?.message || recordErr);
    }
  };

  const providerErrorData = (error) =>
    error?.data || error?.providerData || error?.meta || null;

  // Surface upstream provider failures distinctly so the client can show
  // "Provider error: <reason>" instead of a generic internal message.
  const asProviderError = (error, fallbackMessage) => {
    const rawMessage = error?.message || fallbackMessage;
    const err = new Error(`Provider error: ${rawMessage}`);
    err.statusCode =
      error?.statusCode && error.statusCode >= 400 && error.statusCode < 600
        ? error.statusCode
        : 502;
    err.isProviderError = true;
    err.providerData = providerErrorData(error);
    err.providerResponse = providerErrorData(error);
    return err;
  };

  let providerResponse;
  try {
    providerResponse = await payoutSettlement(providerPayload);
  } catch (payoutError) {
    if (!isUnlinkedSettlementAccount(payoutError)) {
      await recordFailedPayout({
        providerResponse: providerErrorData(payoutError),
        failureMessage: payoutError?.message || "Settlement payout failed. Please try again.",
      });
      throw asProviderError(payoutError, "Settlement payout failed. Please try again.");
    }

    console.log("[PAYOUT] Settlement account is not linked at the provider. Linking it now.");
    let accountLinkInProgress = false;
    try {
      const linkResult = await addSettlementAccount(buildSettlementLinkPayload(providerPayload));
      console.log(
        "[PAYOUT] Settlement account link response:",
        linkResult?.status,
        linkResult?.msg || linkResult?.message || ""
      );
      // Provider activates linked accounts asynchronously ("updated in an hour").
      // A retry right now would fail again, so surface a clear message instead.
      accountLinkInProgress = true;
    } catch (linkError) {
      if (!isAlreadyLinkedAccount(linkError)) {
        await recordFailedPayout({
          providerResponse: providerErrorData(linkError),
          failureMessage: `Settlement account linking failed: ${linkError?.message || "please try again"}`,
        });
        throw asProviderError(linkError, "Settlement account linking failed. Please try again.");
      }
      console.log("[PAYOUT] Settlement account is already linked:", linkError.message);
    }

    if (accountLinkInProgress) {
      const failureMessage =
        "Settlement account linking is in progress at the provider. Please try the settlement again once the bank account is activated (this can take up to an hour).";
      await recordFailedPayout({
        providerResponse: providerErrorData(payoutError),
        failureMessage,
      });
      const linkInProgressError = ApiError.badRequest(failureMessage);
      linkInProgressError.isProviderError = true;
      linkInProgressError.providerData = providerErrorData(payoutError);
      linkInProgressError.providerResponse = providerErrorData(payoutError);
      throw linkInProgressError;
    }

    txnid = generate15CharTxnId("TXN");
    providerPayload.txnid = txnid;
    console.log(`[PAYOUT] Retrying payout after account link. txnid=${txnid}`);
    try {
      providerResponse = await payoutSettlement(providerPayload);
    } catch (retryError) {
      const failureMessage = retryError?.message || "Settlement payout failed. Please try again.";
      await recordFailedPayout({
        providerResponse: providerErrorData(retryError),
        failureMessage,
      });
      throw asProviderError(retryError, "Settlement payout failed. Please try again.");
    }
  }

  // 6. Check provider response status before debiting wallet
  const providerStatus = String(providerResponse?.status || providerResponse?.data?.status || "").toUpperCase();
  const isProviderSuccess = providerStatus === "SUCCESS" || providerStatus === "SUCCESSFUL" || providerStatus === "COMPLETED";
  const isProviderQueued = providerStatus === "QUEUED" || providerStatus === "PENDING" || providerStatus === "PROCESSING";

  if (isProviderQueued) {
    // ── PENDING: reserve wallet hold balance & save transaction ──────────────
    const providerTxnId =
      providerResponse?.data?.txn_id ||
      providerResponse?.txn_id ||
      providerResponse?.data?.transaction_id ||
      providerResponse?.transaction_id ||
      null;

    console.log(`[PAYOUT] Provider returned ${providerStatus} – reserving holdBalance. txnid=${txnid} providerTxnId=${providerTxnId}`);

    // 1. Reserve the amount on holdBalance only (do NOT deduct balance yet).
    //    availableBalance = balance - holdBalance, so increasing holdBalance
    //    alone makes the amount unavailable without double-counting.
    //    On SUCCESS (webhook): deduct balance + release hold.
    //    On FAILED (webhook): release hold only (balance was never touched).
    const updatedWallet = await Wallet.findOneAndUpdate(
      { user: userId },
      { $inc: { holdBalance: netDebitAmount } }
    );
    const newBalance = Number(updatedWallet?.balance || 0); // balance unchanged
    const newHoldBalance = Number(updatedWallet?.holdBalance || 0) + netDebitAmount;
    console.log(`[PAYOUT] holdBalance increased by ₹${netDebitAmount} for userId=${userId}. balance=${newBalance} holdBalance=${newHoldBalance}`);

    // 2. Record pending transaction with provider reference
    const pendingTxn = new Transaction({
      wallet: wallet._id,
      type: "debit",
      amount: numAmount,
      netDebitAmount,
      balanceBefore: availableBalance,
      balanceAfter: Math.round((availableBalance - netDebitAmount) * 100) / 100, // available balance after hold; finalized on webhook SUCCESS
      payee: {
        name: providerPayload.beneficiary_name || user.fullName,
        mobile: user.mobile,
        bankName: recordedBankName,
        accountNumber: providerPayload.account_number,
        ifscCode: providerPayload.ifsc,
        accountHolderName: providerPayload.beneficiary_name || user.fullName,
      },
      service: "PAYOUT",
      transactionId: txnid,
      providerTxnId,
      providerStatus,
      providerInitResponse: providerResponse,
      paymentMode: providerPayload.mode || "IMPS",
      status: "pending",
      description: `Settlement via ${providerPayload.mode} to **** (${providerPayload.account_number.slice(-4)}) - Queued for processing`,
      commissionEarned: 0,
      charges,
      distributorCommission: distributorNetCommission,
      distributorId: distributorId || null,
      commissionBreakdown,
    });
    await pendingTxn.save();

    console.log(`[PAYOUT] Pending transaction saved. transactionId=${txnid}`);

    // 3. Return a 200 success response — do NOT throw
    //    balanceBefore/balanceAfter reflect the *available* balance
    //    (total balance − holdBalance) so the frontend shows the
    //    correct "available for settlement" amount.
    return {
      txnid,
      providerTxnId,
      amount: numAmount,
      netDebitAmount,
      balanceBefore: availableBalance,
      balanceAfter: Math.round((availableBalance - netDebitAmount) * 100) / 100,
      holdBalance: newHoldBalance,
      bankName: recordedBankName,
      accountNumber: providerPayload.account_number,
      mode: providerPayload.mode,
      status: "pending",
      providerStatus,
      providerResponse,
      commission: retailerNetCommission,
      charges,
      distributorCommission: distributorNetCommission,
      commissionBreakdown,
      message: providerResponse?.msg || providerResponse?.message || "Transaction is queued for processing. You will be notified on completion.",
    };
  }

  if (!isProviderSuccess) {
    // Provider failed - do not debit wallet, record failed transaction
    const failureMessage =
      providerResponse?.msg || providerResponse?.message || "Provider error";
    await recordFailedPayout({ providerResponse, failureMessage });

    throw ApiError.badRequest(
      providerResponse?.msg || providerResponse?.message || "Settlement payout failed. Please try again."
    );
  }

  // ── SUCCESS path: immediate success from provider ─────────────────────────
  const providerTxnIdSuccess =
    providerResponse?.data?.txn_id ||
    providerResponse?.txn_id ||
    providerResponse?.data?.transaction_id ||
    providerResponse?.transaction_id ||
    null;

  // 7. Debit wallet balance and record Transaction using processServiceWalletTransaction (similar to AEPS)
  let balanceAfter = currentBalance;
  try {
    const walletTxn = await processServiceWalletTransaction({
      userId,
      type: "debit",
      amount: numAmount,
      service: "PAYOUT",
      transactionId: txnid,
      commissionEarned: 0, // commission is debited as part of netDebitAmount, not earned
      charges: charges,
      netDebitOverride: netDebitAmount,
      distributorCommission: distributorNetCommission,
      distributorId: distributorId,
      commissionBreakdown: commissionBreakdown,
      payee: {
        name: providerPayload.beneficiary_name || user.fullName,
        mobile: user.mobile,
        bankName: recordedBankName,
        accountNumber: providerPayload.account_number,
        ifscCode: providerPayload.ifsc,
        accountHolderName: providerPayload.beneficiary_name || user.fullName,
      },
      description: `Settlement via ${providerPayload.mode} to **** (${providerPayload.account_number.slice(-4)})`,
      status: "success",
    });

    // Stamp provider fields on the newly created transaction
    if (walletTxn?.transaction?._id) {
      const finalUtrImmediate =
        providerResponse?.utr || providerResponse?.rrn ||
        providerResponse?.data?.utr || providerResponse?.data?.rrn ||
        providerResponse?.bank_ref_num || null;

      await Transaction.findByIdAndUpdate(walletTxn.transaction._id, {
        $set: {
          providerTxnId: providerTxnIdSuccess,
          providerStatus,
          providerInitResponse: providerResponse,
          paymentMode: providerPayload.mode || "IMPS",
          netDebitAmount,
          commissionEarned: 0,
          distributorCommission: distributorNetCommission,
          distributorId: distributorId || null,
          utr: finalUtrImmediate,
          operatorId: providerResponse?.data?.operator_id || providerResponse?.operator_id || null,
        },
      });
    }

    // Get updated wallet balance
    const updatedWallet = await Wallet.findOne({ user: userId });
    balanceAfter = Number(updatedWallet?.balance || 0);
  } catch (walletErr) {
    console.error("[PAYOUT] Wallet ledger debit error:", walletErr?.message || walletErr);
    if (!walletErr?.message?.includes("duplicate")) {
      throw walletErr;
    }
  }

  const finalUtr =
    providerResponse?.utr ||
    providerResponse?.rrn ||
    providerResponse?.data?.utr ||
    providerResponse?.data?.rrn ||
    providerResponse?.bank_ref_num ||
    txnid;

  // Get final wallet balance after transaction
  const finalWallet = await Wallet.findOne({ user: userId });
  const finalBalanceAfter = Number(finalWallet?.balance || 0);

  return {
    txnid,
    providerTxnId: providerTxnIdSuccess,
    utr: finalUtr,
    amount: numAmount,
    netDebitAmount,
    balanceBefore: currentBalance,
    balanceAfter: finalBalanceAfter,
    holdBalance: Number(finalWallet?.holdBalance || 0),
    bankName: recordedBankName,
    accountNumber: providerPayload.account_number,
    mode: providerPayload.mode,
    status: "success",
    providerResponse,
    commission: retailerCommission,
    charges,
    distributorCommission: distributorNetCommission,
    adminCommission: commissionBreakdown?.adminCommission || 0,
    distributorId,
    commissionBreakdown,
  };
};


export const verifyWalletBalance = async (userId, requiredAmount) => {
  if (!userId) {
    throw ApiError.unauthorized("User identity is required to check wallet balance");
  }

  const numAmount = Number(requiredAmount);
  if (isNaN(numAmount) || numAmount <= 0) {
    throw ApiError.badRequest("Invalid transaction amount for wallet verification");
  }

  const walletData = await getUserWalletBalance(userId);
  if (!walletData || walletData.status !== "active") {
    throw ApiError.forbidden("Retailer wallet is inactive or suspended");
  }

  if (walletData.availableBalance < numAmount) {
    throw ApiError.badRequest(
      `Insufficient wallet balance. Required: ₹${numAmount.toFixed(2)}, Available: ₹${walletData.availableBalance.toFixed(2)}`
    );
  }

  return walletData;
};


export const processServiceWalletTransaction = async ({
  userId,
  type,
  amount,
  service,
  transactionId,
  payee = {},
  description = "",
  commissionEarned = 0,
  charges = 0,
  commissionBreakdown = null,
  distributorCommission = 0,
  distributorId = null,
  status = "success",
  netDebitOverride = null,
  netCreditOverride = null,
  providerResponse = null,
}) => {
  if (!userId) {
    throw ApiError.unauthorized("User ID is required for wallet transaction");
  }

  const validTypes = ["credit", "debit"];
  if (!validTypes.includes(type)) {
    throw ApiError.badRequest(`Invalid transaction type '${type}'. Must be 'credit' or 'debit'`);
  }

  const numAmount = Math.round(Number(amount || 0) * 100) / 100;
  if (isNaN(numAmount) || numAmount <= 0) {
    throw ApiError.badRequest("Transaction amount must be a positive number");
  }

  const numCommission = Math.max(0, Math.round(Number(commissionEarned || 0) * 100) / 100);
  const numCharges = Math.max(0, Math.round(Number(charges || 0) * 100) / 100);
  const numDistributorComm = Math.max(0, Math.round(Number(distributorCommission || 0) * 100) / 100);

  // Net amounts:
  // For credit: principal + commissionEarned - charges
  // For debit: principal + charges - commissionEarned
  // netDebitOverride / netCreditOverride let callers credit or debit an exact
  // amount when the standard formula doesn't apply.
  const computedNetCredit = Math.max(0, Math.round((numAmount + numCommission - numCharges) * 100) / 100);
  const netCreditAmount =
    type === "credit" && netCreditOverride != null && !Number.isNaN(Number(netCreditOverride))
      ? Math.max(0, Math.round(Number(netCreditOverride) * 100) / 100)
      : computedNetCredit;
  const computedNetDebit = Math.max(0, Math.round((numAmount + numCharges - numCommission) * 100) / 100);
  const netDebitAmount =
    type === "debit" && netDebitOverride != null && !Number.isNaN(Number(netDebitOverride))
      ? Math.max(0, Math.round(Number(netDebitOverride) * 100) / 100)
      : computedNetDebit;

  const resolvedTxnId = String(transactionId || generate15CharTxnId("TXN")).trim();

  // Optional provider response metadata (AEPS/DMT/etc.) stored for admin audit views
  const providerTxnId =
    providerResponse?.txnid ||
    providerResponse?.data?.txnid ||
    providerResponse?.txn_id ||
    providerResponse?.data?.txn_id ||
    providerResponse?.transaction_id ||
    providerResponse?.data?.transaction_id ||
    null;
  const providerStatus = providerResponse
    ? String(providerResponse?.status || providerResponse?.data?.status || "").toUpperCase() || null
    : null;

  // 1. Idempotency Guard: prevent duplicate debit/credit on network retries
  const existingTxn = await Transaction.findOne({ transactionId: resolvedTxnId });
  if (existingTxn) {
    const existingWallet = await Wallet.findById(existingTxn.wallet);
    return {
      success: true,
      isDuplicate: true,
      transaction: existingTxn,
      balanceBefore: existingTxn.balanceBefore,
      balanceAfter: existingTxn.balanceAfter,
      wallet: existingWallet,
    };
  }

  // 2. Fetch or initialize wallet
  let wallet = await Wallet.findOne({ user: userId });
  if (!wallet) {
    wallet = await createWallet(userId);
  }

  if (wallet.status !== "active") {
    throw ApiError.forbidden("Retailer wallet is inactive or suspended");
  }

  // 3. Concurrency-safe atomic mutation:
  let balanceBefore = Number(wallet.balance || 0);
  let balanceAfter = balanceBefore;
  let savedTransaction = null;
  let updatedWallet = null;

  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      const activeWallet = await Wallet.findOne({ user: userId }).session(session);
      if (!activeWallet) {
        throw ApiError.notFound("Wallet record not found during balance update");
      }

      balanceBefore = Number(activeWallet.balance || 0);

      if (type === "debit") {
        const holdBal = Number(activeWallet.holdBalance || 0);
        const availBal = balanceBefore - holdBal;
        if (availBal < netDebitAmount) {
          throw ApiError.badRequest(
            `Insufficient available balance for debit. Available: ₹${availBal.toFixed(2)}, Required: ₹${netDebitAmount.toFixed(2)}`
          );
        }
        balanceAfter = Math.round((balanceBefore - netDebitAmount) * 100) / 100;
      } else {
        // credit: principal + commission - charges
        balanceAfter = Math.round((balanceBefore + netCreditAmount) * 100) / 100;
      }

      activeWallet.balance = balanceAfter;
      await activeWallet.save({ session });

      const transaction = new Transaction({
        wallet: activeWallet._id,
        type,
        amount: numAmount,
        balanceBefore,
        balanceAfter,
        payee: {
          name: payee.name || payee.accountHolderName || undefined,
          mobile: payee.mobile || undefined,
          shopName: payee.shopName || undefined,
          bankName: payee.bankName || undefined,
          aadharNumber: payee.aadharNumber || undefined,
          accountNumber: payee.accountNumber || undefined,
          ifscCode: payee.ifscCode || undefined,
          accountHolderName: payee.accountHolderName || payee.name || undefined,
        },
        service,
        transactionId: resolvedTxnId,
        providerTxnId,
        providerStatus,
        providerInitResponse: providerResponse || null,
        status: status || "success",
        description: description || `${service} ${type === "credit" ? "Credit" : "Debit"} of ₹${numAmount}`,
        commissionEarned: numCommission,
        charges: numCharges,
        ...(type === "debit" ? { netDebitAmount } : {}),
        ...(commissionBreakdown ? { commissionBreakdown } : {}),
      });

      savedTransaction = await transaction.save({ session });
      updatedWallet = activeWallet;

      // 4. Auto-credit Distributor Wallet if distributor exists and has commission
      if (distributorId && numDistributorComm > 0 && mongoose.Types.ObjectId.isValid(distributorId)) {
        try {
          let distWallet = await Wallet.findOne({ user: distributorId }).session(session);
          if (!distWallet) {
            distWallet = new Wallet({ user: distributorId, balance: 0, status: "active" });
          }
          const distBalBefore = Number(distWallet.balance || 0);
          const distBalAfter = Math.round((distBalBefore + numDistributorComm) * 100) / 100;
          distWallet.balance = distBalAfter;
          await distWallet.save({ session });

          const distTxn = new Transaction({
            wallet: distWallet._id,
            type: "credit",
            amount: numDistributorComm,
            balanceBefore: distBalBefore,
            balanceAfter: distBalAfter,
            service: "COMMISSION",
            transactionId: generate15CharTxnId("DST"),
            status: "success",
            description: `Distributor Commission for ${service} (Retailer Ref: ${resolvedTxnId})`,
            payee: {
              name: payee.name || payee.shopName || "Retailer Sub-Commission",
              mobile: payee.mobile || undefined,
            },
            commissionEarned: numDistributorComm,
          });
          await distTxn.save({ session });
        } catch (distErr) {
          console.error("[Distributor Commission Credit Error]:", distErr.message || distErr);
        }
      }
    });
  } catch (sessionErr) {
    // Check if session error is because standalone MongoDB does not support transactions
    const isReplicaSetError =
      sessionErr.message?.includes("replica set") ||
      sessionErr.message?.includes("Transaction numbers are only allowed") ||
      sessionErr.code === 20;

    if (!isReplicaSetError) {
      throw sessionErr;
    }

    // Fallback: Standalone MongoDB atomic conditional update
    if (type === "debit") {
      const result = await Wallet.findOneAndUpdate(
        { user: userId, balance: { $gte: netDebitAmount } },
        { $inc: { balance: -netDebitAmount } },
        { returnDocument: 'after' }
      );
      if (!result) {
        throw ApiError.badRequest("Insufficient wallet balance for debit transaction");
      }
      balanceBefore = result.balance + netDebitAmount;
      balanceAfter = result.balance;
      updatedWallet = result;
    } else {
      const result = await Wallet.findOneAndUpdate(
        { user: userId },
        { $inc: { balance: netCreditAmount } },
        { returnDocument: 'after', upsert: true }
      );
      balanceBefore = result.balance - netCreditAmount;
      balanceAfter = result.balance;
      updatedWallet = result;
    }

    const transaction = new Transaction({
      wallet: updatedWallet._id,
      type,
      amount: numAmount,
      balanceBefore,
      balanceAfter,
      payee: {
        name: payee.name || payee.accountHolderName || undefined,
        mobile: payee.mobile || undefined,
        shopName: payee.shopName || undefined,
        bankName: payee.bankName || undefined,
        aadharNumber: payee.aadharNumber || undefined,
        accountNumber: payee.accountNumber || undefined,
        ifscCode: payee.ifscCode || undefined,
        accountHolderName: payee.accountHolderName || payee.name || undefined,
      },
      service,
      transactionId: resolvedTxnId,
      providerTxnId,
      providerStatus,
      providerInitResponse: providerResponse || null,
      status: status || "success",
      description: description || `${service} ${type === "credit" ? "Credit" : "Debit"} of ₹${numAmount}`,
      commissionEarned: numCommission,
      charges: numCharges,
      ...(type === "debit" ? { netDebitAmount } : {}),
      ...(commissionBreakdown ? { commissionBreakdown } : {}),
    });

    savedTransaction = await transaction.save();

    if (distributorId && numDistributorComm > 0 && mongoose.Types.ObjectId.isValid(distributorId)) {
      try {
        const distWallet = await Wallet.findOneAndUpdate(
          { user: distributorId },
          { $inc: { balance: numDistributorComm } },
          { returnDocument: 'after', upsert: true }
        );
        const distBalAfter = distWallet.balance;
        const distBalBefore = Math.round((distBalAfter - numDistributorComm) * 100) / 100;
        const distTxn = new Transaction({
          wallet: distWallet._id,
          type: "credit",
          amount: numDistributorComm,
          balanceBefore: distBalBefore,
          balanceAfter: distBalAfter,
          service: "COMMISSION",
          transactionId: generate15CharTxnId("DST"),
          status: "success",
          description: `Distributor Commission for ${service} (Retailer Ref: ${resolvedTxnId})`,
          payee: {
            name: payee.name || payee.shopName || "Retailer Sub-Commission",
          },
          commissionEarned: numDistributorComm,
        });
        await distTxn.save();
      } catch (distErr) {
        console.error("[Distributor Commission Credit Fallback Error]:", distErr.message || distErr);
      }
    }
  } finally {
    session.endSession();
  }

  return {
    success: true,
    transaction: savedTransaction,
    balanceBefore,
    balanceAfter,
    wallet: updatedWallet,
  };
};

/**
 * Verify recipient retailer by mobile number before P2P transfer
 * Guarded against self-transfers, invalid formats, and inactive retailers
 */
export const verifyRecipientRetailerService = async (senderUserId, mobile) => {
  if (!senderUserId) {
    throw ApiError.unauthorized("Authentication required");
  }

  const cleanMobile = String(mobile || "").trim();
  if (!cleanMobile || !/^\d{10}$/.test(cleanMobile)) {
    throw ApiError.badRequest("Please enter a valid 10-digit mobile number");
  }

  // 1. Fetch sender to enforce anti-self-transfer guard
  const sender = await User.findById(senderUserId).select("mobile fullName status").lean();
  if (!sender) {
    throw ApiError.notFound("Sender retailer profile not found");
  }

  if (sender.mobile === cleanMobile) {
    throw ApiError.badRequest("You cannot transfer funds to your own mobile number");
  }

  // 2. Fetch recipient retailer
  const recipient = await User.findOne({ mobile: cleanMobile })
    .select("_id fullName mobile status adminApproved shop.name")
    .lean();

  if (!recipient) {
    throw ApiError.notFound("No registered retailer found with this mobile number");
  }

  if (recipient.status !== "active") {
    throw ApiError.forbidden("The recipient retailer account is currently inactive or suspended");
  }

  return {
    id: recipient._id.toString(),
    _id: recipient._id.toString(),
    name: recipient.fullName,
    fullName: recipient.fullName,
    shopName: recipient.shop?.name,
    mobile: recipient.mobile,
    status: recipient.status,
  };
};

/**
 * Execute atomic P2P settlement transfer between two retailers
 * Protected by ACID transaction, MPIN check, balance validation, and double-entry ledger
 */
export const transferRetailerToRetailerService = async (senderUserId, payload = {}) => {
  if (!senderUserId) {
    throw ApiError.unauthorized("Authentication required");
  }

  const recipientMobile = String(payload.recipientMobile || "").trim();
  if (!recipientMobile || !/^\d{10}$/.test(recipientMobile)) {
    throw ApiError.badRequest("Please provide a valid 10-digit recipient mobile number");
  }

  const rawAmount = Number(payload.amount);
  if (isNaN(rawAmount) || rawAmount <= 0) {
    throw ApiError.badRequest("Please enter a valid transfer amount");
  }

  const numAmount = Number((Math.round(rawAmount * 100) / 100).toFixed(2));
  if (numAmount < 10) {
    throw ApiError.badRequest("Minimum transfer amount is ₹10");
  }

  if (numAmount > 50000) {
    throw ApiError.badRequest("Maximum transfer amount per transaction is ₹50,000");
  }

  const mpin = String(payload.mpin || "").trim();
  if (!mpin || !/^\d{4}$/.test(mpin)) {
    throw ApiError.badRequest("Please enter a valid 4-digit MPIN");
  }

  // 1. Fetch sender with security guards
  const sender = await User.findById(senderUserId)
    .select("fullName mobile status adminApproved MPIN shop.name");

  if (!sender) {
    throw ApiError.notFound("Sender retailer not found");
  }

  if (sender.status !== "active") {
    throw ApiError.forbidden("Your account is currently inactive or suspended");
  }

  if (sender.adminApproved !== "approved") {
    throw ApiError.forbidden("Your account KYC must be approved to perform settlement transfers");
  }

  // Anti-self-transfer guard
  if (sender.mobile === recipientMobile) {
    throw ApiError.badRequest("You cannot transfer funds to your own wallet");
  }

  // MPIN Verification Guard: verified via bcrypt before running transaction
  await verifyUserTransactionMpin(sender, mpin);

  // 2. Fetch recipient
  const recipient = await User.findOne({ mobile: recipientMobile })
    .select("fullName mobile status adminApproved shop.name");

  if (!recipient) {
    throw ApiError.notFound("Recipient retailer not found with this mobile number");
  }

  if (recipient._id.equals(sender._id)) {
    throw ApiError.badRequest("You cannot transfer funds to your own wallet");
  }

  if (recipient.status !== "active") {
    throw ApiError.forbidden("Recipient retailer account is inactive or suspended");
  }

  // 3. Pre-check sender wallet balance
  const senderWallet = await Wallet.findOne({ user: sender._id });
  if (!senderWallet) {
    throw ApiError.notFound("Sender wallet not found");
  }

  const senderBalance = Number(senderWallet.balance || 0);
  const senderHoldBalance = Number(senderWallet.holdBalance || 0);
  const availableBalance = Math.max(0, senderBalance - senderHoldBalance);

  if (numAmount > availableBalance) {
    throw ApiError.badRequest("Insufficient wallet balance for transfer");
  }

  // 4. Atomic Execution with MongoDB Session
  const session = await mongoose.startSession();
  let transferResult = null;

  try {
    await session.withTransaction(async () => {
      // Re-fetch and lock sender wallet in session
      const sWallet = await Wallet.findOne({ user: sender._id }).session(session);
      if (!sWallet) {
        throw ApiError.notFound("Sender wallet record missing during transaction");
      }

      const sAvailable = Math.max(0, Number(sWallet.balance || 0) - Number(sWallet.holdBalance || 0));
      if (numAmount > sAvailable) {
        throw ApiError.badRequest("Insufficient wallet balance during transaction execution");
      }

      // Re-fetch or upsert recipient wallet in session
      let rWallet = await Wallet.findOne({ user: recipient._id }).session(session);
      if (!rWallet) {
        rWallet = new Wallet({
          user: recipient._id,
          balance: 0,
          holdBalance: 0,
          currency: "INR",
          status: "active",
        });
        await rWallet.save({ session });
      }

      // Debit sender
      const senderBalanceBefore = Number(sWallet.balance || 0);
      const senderBalanceAfter = Number((senderBalanceBefore - numAmount).toFixed(2));
      sWallet.balance = senderBalanceAfter;
      await sWallet.save({ session });

      // Credit recipient
      const recipientBalanceBefore = Number(rWallet.balance || 0);
      const recipientBalanceAfter = Number((recipientBalanceBefore + numAmount).toFixed(2));
      rWallet.balance = recipientBalanceAfter;
      await rWallet.save({ session });

      const txnid = generate15CharTxnId("TXN");
      const recipientTxnId = generate15CharTxnId("TXN");
      const p2pRef = `P2P-${Date.now().toString().slice(-8)}`;
      const remarks = String(payload.remarks || "").trim();

      // Double-entry record 1: Sender Debit Transaction
      const senderTxn = new Transaction({
        wallet: sWallet._id,
        type: "debit",
        amount: numAmount,
        balanceBefore: senderBalanceBefore,
        balanceAfter: senderBalanceAfter,
        service: "SETTLEMENT",
        transactionId: txnid,
        payee: {
          name: recipient.fullName,
          mobile: recipient.mobile,
          shopName: recipient.shop?.name || "",
          bankName: recipient.shop?.name,
          accountHolderName: recipient.fullName,
          accountNumber: recipient.mobile,
        },
        status: "success",
        description: remarks || `P2P Settlement to ${recipient.fullName || "Retailer"} (${recipient.mobile})`,
      });
      await senderTxn.save({ session });

      // Double-entry record 2: Recipient Credit Transaction
      const recipientTxn = new Transaction({
        wallet: rWallet._id,
        type: "credit",
        amount: numAmount,
        balanceBefore: recipientBalanceBefore,
        balanceAfter: recipientBalanceAfter,
        service: "SETTLEMENT",
        transactionId: recipientTxnId,
        payee: {
          name: sender.fullName,
          mobile: sender.mobile,
          shopName: sender.shop?.name,
          bankName: sender.shop?.name,
          accountHolderName: sender.fullName,
          accountNumber: sender.mobile,
        },
        status: "success",
        description: remarks || `P2P Settlement from ${sender.fullName || "Retailer"} (${sender.mobile})`,
      });
      await recipientTxn.save({ session });

      transferResult = {
        id: p2pRef,
        transactionId: txnid,
        recipientTxnId,
        amount: numAmount,
        senderBalanceBefore,
        senderBalanceAfter,
        recipientBalanceAfter,
        recipientName: recipient.fullName,
        recipientShopName: recipient.shop?.name,
        recipientMobile: recipient.mobile,
        remarks,
        date: new Date(),
      };
    });
  } finally {
    session.endSession();
  }

  // 5. Asynchronous Push Notification Pipeline (Non-blocking post-commit)
  if (transferResult) {
    // Notify Recipient
    sendWalletTransferNotification({
      recipientId: recipient._id,
      type: "WALLET_CREDIT",
      title: `💰 Wallet Credited: ₹${numAmount.toLocaleString("en-IN")}`,
      body: `₹${numAmount.toLocaleString("en-IN")} received from ${sender.fullName || "Retailer"} (${sender.shop?.name || sender.mobile}). New Balance: ₹${transferResult.recipientBalanceAfter.toFixed(2)}`,
      data: {
        type: "WALLET_CREDIT",
        screen: "WALLET",
        txnId: transferResult.recipientTxnId,
        amount: String(numAmount),
        senderMobile: sender.mobile,
      },
    }).catch((err) => console.warn("Recipient FCM push notification error:", err?.message));

    // Notify Sender
    sendWalletTransferNotification({
      recipientId: sender._id,
      type: "WALLET_DEBIT",
      title: `💸 Wallet Debited: ₹${numAmount.toLocaleString("en-IN")}`,
      body: `₹${numAmount.toLocaleString("en-IN")} transferred to ${recipient.fullName || "Retailer"} (${recipient.mobile}). Remaining Balance: ₹${transferResult.senderBalanceAfter.toFixed(2)}`,
      data: {
        type: "WALLET_DEBIT",
        screen: "WALLET",
        txnId: transferResult.transactionId,
        amount: String(numAmount),
        recipientMobile: recipient.mobile,
      },
    }).catch((err) => console.warn("Sender FCM push notification error:", err?.message));
  }

  return transferResult;
};

/**
 * Fetch the latest 5 P2P settlements for the authenticated retailer
 */
export const getRecentRetailerSettlementsService = async (userId) => {
  if (!userId) {
    throw ApiError.unauthorized("Authentication required");
  }

  const wallet = await Wallet.findOne({ user: userId }).select("_id").lean();
  if (!wallet) {
    return [];
  }

  const transactions = await Transaction.find({
    wallet: wallet._id,
    service: "SETTLEMENT",
  })
    .sort({ createdAt: -1 })
    .limit(5)
    .lean();

  return transactions.map((t) => ({
    id: t.transactionId || String(t._id),
    name: t.payee?.name || t.payee?.accountHolderName,
    shopName: t.payee?.shopName || t.payee?.bankName || "",
    mobile: t.payee?.mobile || t.payee?.accountNumber || "",
    amount: t.amount,
    type: t.type,
    date: t.createdAt,
    status: t.status === "success" ? "Success" : t.status,
    description: t.description || "",
  }));
};

/**
 * Fetch assigned distributor details and wallet info for the authenticated retailer
 * If no distributor is assigned or distributor is inactive, provides clear flag and message
 */
export const getDistributorSettlementInfoService = async (userId) => {
  if (!userId) {
    throw ApiError.unauthorized("Authentication required");
  }

  const [retailer, walletData] = await Promise.all([
    User.findById(userId)
      .select("fullName mobile email status adminApproved MPIN shop distributor ditributor")
      .lean(),
    getUserWalletBalance(userId),
  ]);

  if (!retailer) {
    throw ApiError.notFound("Retailer profile not found");
  }

  // Find assigned distributor via DistributorMapping first
  let distributorUser = null;
  const mapping = await DistributorMapping.findOne({ retailerId: retailer._id, isActive: true })
    .populate("distributorId", "fullName mobile email status shop adminApproved panNumber aadhaarNumber")
    .lean();

  if (mapping && mapping.distributorId) {
    distributorUser = mapping.distributorId;
  } else {
    // Fallback: check distributor/ditributor field on User model
    const fallbackDistId = retailer.distributor || retailer.ditributor;
    if (fallbackDistId && mongoose.Types.ObjectId.isValid(fallbackDistId)) {
      distributorUser = await User.findById(fallbackDistId)
        .select("fullName mobile email status shop adminApproved panNumber aadhaarNumber")
        .lean();
    }
  }

  // Format distributor details if found
  if (distributorUser) {
    const isDistributorActive = distributorUser.status === "active";
    const shopAddr = distributorUser.shop?.address;
    const formattedAddress = distributorUser.shop?.completeAddress ||
      (shopAddr
        ? [shopAddr.addressLine, shopAddr.city, shopAddr.state, shopAddr.pincode].filter(Boolean).join(", ")
        : "Authorized Distributor Location");

    const zone = shopAddr?.state || shopAddr?.city || "Regional Hub";
    const customDistId = `HP-DST-${distributorUser.mobile ? distributorUser.mobile.slice(-4) : distributorUser._id.toString().slice(-4).toUpperCase()}`;

    return {
      hasDistributor: true,
      canTransfer: retailer.status === "active" && retailer.adminApproved === "approved" && isDistributorActive,
      distributor: {
        id: distributorUser._id.toString(),
        customId: customDistId,
        name: distributorUser.fullName || distributorUser.shop?.name,
        contactName: distributorUser.fullName,
        shopName: distributorUser.shop?.name,
        phone: distributorUser.mobile || "",
        email: distributorUser.email || "",
        address: formattedAddress,
        zone: zone,
        status: distributorUser.status,
        isPrimary: true,
      },
      retailer: {
        id: retailer._id.toString(),
        fullName: retailer.fullName,
        mobile: retailer.mobile,
        hasMpin: Boolean(retailer.MPIN),
        isKycApproved: retailer.adminApproved === "approved",
        status: retailer.status,
      },
      wallet: walletData,
      limits: {
        minAmount: 100,
        maxAmount: 100000,
        charges: 0,
      },
    };
  }

  // No distributor assigned
  return {
    hasDistributor: false,
    canTransfer: false,
    distributor: null,
    message: "No distributor is currently assigned to your account. Transfer to distributor is disabled.",
    retailer: {
      id: retailer._id.toString(),
      fullName: retailer.fullName,
      mobile: retailer.mobile,
      hasMpin: Boolean(retailer.MPIN),
      isKycApproved: retailer.adminApproved === "approved",
      status: retailer.status,
    },
    wallet: walletData,
    limits: {
      minAmount: 100,
      maxAmount: 100000,
      charges: 0,
    },
  };
};

/**
 * Execute atomic settlement transfer from a retailer to their assigned distributor
 * Protected by ACID transactions, MPIN check, active distributor verification, balance validation, and double-entry ledger
 */
export const transferRetailerToDistributorService = async (senderUserId, payload = {}) => {
  if (!senderUserId) {
    throw ApiError.unauthorized("Authentication required");
  }

  const rawAmount = Number(payload.amount);
  if (isNaN(rawAmount) || rawAmount <= 0) {
    throw ApiError.badRequest("Please enter a valid transfer amount");
  }

  const numAmount = Number((Math.round(rawAmount * 100) / 100).toFixed(2));
  if (numAmount < 100) {
    throw ApiError.badRequest("Minimum transfer amount to distributor is ₹100");
  }

  if (numAmount > 100000) {
    throw ApiError.badRequest("Maximum settlement transfer limit per transaction is ₹1,00,000");
  }

  const mpin = String(payload.mpin || "").trim();
  if (!mpin || !/^\d{4}$/.test(mpin)) {
    throw ApiError.badRequest("Please enter a valid 4-digit MPIN");
  }

  // 1. Fetch sender retailer
  const sender = await User.findById(senderUserId)
    .select("fullName mobile status adminApproved MPIN shop distributor ditributor");

  if (!sender) {
    throw ApiError.notFound("Retailer profile not found");
  }

  if (sender.status !== "active") {
    throw ApiError.forbidden("Your retailer account is currently inactive or suspended");
  }

  if (sender.adminApproved !== "approved") {
    throw ApiError.forbidden("Your account KYC must be approved to perform settlement transfers");
  }

  // MPIN Verification Guard: verified via bcrypt before running transaction
  await verifyUserTransactionMpin(sender, mpin);

  // 2. Resolve assigned distributor for this retailer
  let assignedDistributorId = null;
  const mapping = await DistributorMapping.findOne({ retailerId: sender._id, isActive: true }).lean();
  if (mapping && mapping.distributorId) {
    assignedDistributorId = mapping.distributorId;
  } else if (sender.distributor || sender.ditributor) {
    assignedDistributorId = sender.distributor || sender.ditributor;
  }

  if (!assignedDistributorId) {
    throw ApiError.forbidden("No distributor is assigned to your account. Transfer to distributor is disabled.");
  }

  // If client provided a destination distributorId, strictly verify it matches the assigned distributor
  if (payload.distributorId && String(payload.distributorId) !== String(assignedDistributorId)) {
    throw ApiError.forbidden("Unauthorized destination: You can only transfer funds to your assigned distributor.");
  }

  // 3. Fetch distributor user and validate
  const distributor = await User.findById(assignedDistributorId)
    .select("fullName mobile status adminApproved shop");

  if (!distributor) {
    throw ApiError.notFound("Assigned distributor account could not be found");
  }

  // Anti-self-transfer guard
  if (distributor._id.equals(sender._id)) {
    throw ApiError.badRequest("You cannot transfer funds to your own wallet");
  }

  if (distributor.status !== "active") {
    throw ApiError.forbidden("Assigned distributor account is currently inactive or suspended");
  }

  // 4. Pre-check sender wallet balance
  const senderWallet = await Wallet.findOne({ user: sender._id });
  if (!senderWallet) {
    throw ApiError.notFound("Retailer wallet record not found");
  }

  const senderBalance = Number(senderWallet.balance || 0);
  const senderHoldBalance = Number(senderWallet.holdBalance || 0);
  const availableBalance = Math.max(0, senderBalance - senderHoldBalance);

  if (numAmount > availableBalance) {
    throw ApiError.badRequest(`Insufficient wallet balance. Available: ₹${availableBalance.toFixed(2)}, Required: ₹${numAmount.toFixed(2)}`);
  }

  // 5. Atomic execution with MongoDB Session
  const session = await mongoose.startSession();
  let transferResult = null;

  try {
    await session.withTransaction(async () => {
      // Re-fetch and lock sender wallet in session
      const sWallet = await Wallet.findOne({ user: sender._id }).session(session);
      if (!sWallet) {
        throw ApiError.notFound("Retailer wallet record missing during transaction");
      }

      const sAvailable = Math.max(0, Number(sWallet.balance || 0) - Number(sWallet.holdBalance || 0));
      if (numAmount > sAvailable) {
        throw ApiError.badRequest("Insufficient wallet balance during transaction execution");
      }

      // Re-fetch or upsert distributor wallet in session
      let dWallet = await Wallet.findOne({ user: distributor._id }).session(session);
      if (!dWallet) {
        dWallet = new Wallet({
          user: distributor._id,
          balance: 0,
          holdBalance: 0,
          currency: "INR",
          status: "active",
        });
        await dWallet.save({ session });
      }

      // Debit sender (retailer)
      const senderBalanceBefore = Number(sWallet.balance || 0);
      const senderBalanceAfter = Number((senderBalanceBefore - numAmount).toFixed(2));
      sWallet.balance = senderBalanceAfter;
      await sWallet.save({ session });

      // Credit recipient (distributor)
      const distBalanceBefore = Number(dWallet.balance || 0);
      const distBalanceAfter = Number((distBalanceBefore + numAmount).toFixed(2));
      dWallet.balance = distBalanceAfter;
      await dWallet.save({ session });

      const txnid = generate15CharTxnId("TXN");
      const distTxnId = generate15CharTxnId("TXN");
      const settlementRef = `HP-DST-${Date.now().toString().slice(-8)}`;
      const reason = String(payload.reason || "Wallet Top-up / Stock Reorder").trim();

      // Double-entry record 1: Retailer Debit Transaction
      const senderTxn = new Transaction({
        wallet: sWallet._id,
        type: "debit",
        amount: numAmount,
        balanceBefore: senderBalanceBefore,
        balanceAfter: senderBalanceAfter,
        service: "SETTLEMENT",
        transactionId: txnid,
        payee: {
          name: distributor.fullName,
          mobile: distributor.mobile,
          shopName: distributor.shop?.name,
          bankName: distributor.shop?.name,
          accountHolderName: distributor.fullName,
          accountNumber: distributor.mobile,
        },
        status: "success",
        description: reason || `Settlement to Distributor: ${distributor.fullName || "Distributor"} (${distributor.mobile})`,
      });
      await senderTxn.save({ session });

      // Double-entry record 2: Distributor Credit Transaction
      const distTxn = new Transaction({
        wallet: dWallet._id,
        type: "credit",
        amount: numAmount,
        balanceBefore: distBalanceBefore,
        balanceAfter: distBalanceAfter,
        service: "SETTLEMENT",
        transactionId: distTxnId,
        payee: {
          name: sender.fullName || "Retailer",
          mobile: sender.mobile,
          shopName: sender.shop?.name || "",
          bankName: sender.shop?.name || "Retailer Wallet",
          accountHolderName: sender.fullName || "Retailer",
          accountNumber: sender.mobile,
        },
        status: "success",
        description: reason || `Settlement from Retailer: ${sender.fullName || "Retailer"} (${sender.mobile})`,
      });
      await distTxn.save({ session });

      transferResult = {
        id: settlementRef,
        transactionId: txnid,
        distributorTxnId: distTxnId,
        amount: numAmount,
        senderBalanceBefore,
        senderBalanceAfter,
        distributorBalanceAfter: distBalanceAfter,
        distributorName: distributor.fullName,
        distributorShopName: distributor.shop?.name,
        distributorId: distributor._id.toString(),
        distributorMobile: distributor.mobile,
        reason,
        date: new Date(),
      };
    });
  } catch (sessionErr) {
    // Fallback: Check if session error is because standalone MongoDB does not support transactions
    const isReplicaSetError =
      sessionErr.message?.includes("replica set") ||
      sessionErr.message?.includes("Transaction numbers are only allowed") ||
      sessionErr.code === 20;

    if (!isReplicaSetError) {
      throw sessionErr;
    }

    // Fallback: Standalone MongoDB atomic conditional update
    const sWallet = await Wallet.findOneAndUpdate(
      { user: sender._id, balance: { $gte: numAmount } },
      { $inc: { balance: -numAmount } },
      { returnDocument: 'after' }
    );
    if (!sWallet) {
      throw ApiError.badRequest("Insufficient wallet balance for distributor settlement");
    }

    const dWallet = await Wallet.findOneAndUpdate(
      { user: distributor._id },
      { $inc: { balance: numAmount } },
      { returnDocument: 'after', upsert: true }
    );

    const senderBalanceBefore = sWallet.balance + numAmount;
    const senderBalanceAfter = sWallet.balance;
    const distBalanceBefore = dWallet.balance - numAmount;
    const distBalanceAfter = dWallet.balance;

    const txnid = generate15CharTxnId("TXN");
    const distTxnId = generate15CharTxnId("TXN");
    const settlementRef = `HP-DST-${Date.now().toString().slice(-8)}`;
    const reason = String(payload.reason || "Wallet Top-up / Stock Reorder").trim();

    const senderTxn = new Transaction({
      wallet: sWallet._id,
      type: "debit",
      amount: numAmount,
      balanceBefore: senderBalanceBefore,
      balanceAfter: senderBalanceAfter,
      service: "SETTLEMENT",
      transactionId: txnid,
      payee: {
        name: distributor.fullName,
        mobile: distributor.mobile,
        shopName: distributor.shop?.name,
        bankName: distributor.shop?.name,
        accountHolderName: distributor.fullName,
        accountNumber: distributor.mobile,
      },
      status: "success",
      description: reason || `Settlement to Distributor: ${distributor.fullName || "Distributor"} (${distributor.mobile})`,
    });
    await senderTxn.save();

    const distTxn = new Transaction({
      wallet: dWallet._id,
      type: "credit",
      amount: numAmount,
      balanceBefore: distBalanceBefore,
      balanceAfter: distBalanceAfter,
      service: "SETTLEMENT",
      transactionId: distTxnId,
      payee: {
        name: sender.fullName,
        mobile: sender.mobile,
        shopName: sender.shop?.name,
        bankName: sender.shop?.name,
        accountHolderName: sender.fullName,
        accountNumber: sender.mobile,
      },
      status: "success",
      description: reason || `Settlement from Retailer: ${sender.fullName || "Retailer"} (${sender.mobile})`,
    });
    await distTxn.save();

    transferResult = {
      id: settlementRef,
      transactionId: txnid,
      distributorTxnId: distTxnId,
      amount: numAmount,
      senderBalanceBefore,
      senderBalanceAfter,
      distributorBalanceAfter: distBalanceAfter,
      distributorName: distributor.fullName,
      distributorShopName: distributor.shop?.name,
      distributorId: distributor._id.toString(),
      distributorMobile: distributor.mobile,
      reason,
      date: new Date(),
    };
  } finally {
    session.endSession();
  }

  // 6. Asynchronous Push Notification Pipeline (Non-blocking post-commit)
  if (transferResult) {
    // Notify Distributor
    sendWalletTransferNotification({
      recipientId: distributor._id,
      type: "WALLET_CREDIT",
      title: `💰 Wallet Credited: ₹${numAmount.toLocaleString("en-IN")}`,
      body: `₹${numAmount.toLocaleString("en-IN")} received from retailer ${sender.fullName || "Retailer"} (${sender.shop?.name || sender.mobile}). New Balance: ₹${transferResult.distributorBalanceAfter.toFixed(2)}`,
      data: {
        type: "WALLET_CREDIT",
        screen: "WALLET",
        txnId: transferResult.distributorTxnId,
        amount: String(numAmount),
        senderMobile: sender.mobile,
      },
    }).catch((err) => console.warn("Distributor push notification error:", err?.message));

    // Notify Retailer
    sendWalletTransferNotification({
      recipientId: sender._id,
      type: "WALLET_DEBIT",
      title: `💸 Wallet Debited: ₹${numAmount.toLocaleString("en-IN")}`,
      body: `₹${numAmount.toLocaleString("en-IN")} settled to distributor ${distributor.fullName || "Distributor"} (${distributor.mobile}). Remaining Balance: ₹${transferResult.senderBalanceAfter.toFixed(2)}`,
      data: {
        type: "WALLET_DEBIT",
        screen: "WALLET",
        txnId: transferResult.transactionId,
        amount: String(numAmount),
        distributorMobile: distributor.mobile,
      },
    }).catch((err) => console.warn("Retailer push notification error:", err?.message));
  }

  return transferResult;
};

/**
 * Fetch the latest 5 settlement transfers to distributor for the authenticated retailer
 */
export const getRecentDistributorSettlementsService = async (userId) => {
  if (!userId) {
    throw ApiError.unauthorized("Authentication required");
  }

  const wallet = await Wallet.findOne({ user: userId }).select("_id").lean();
  if (!wallet) {
    return [];
  }

  const transactions = await Transaction.find({
    wallet: wallet._id,
    service: "SETTLEMENT",
    description: /Distributor/i,
  })
    .sort({ createdAt: -1 })
    .limit(5)
    .lean();

  return transactions.map((t) => ({
    id: t.transactionId || String(t._id),
    name: t.payee?.accountHolderName || "Distributor",
    shopName: t.payee?.bankName || "",
    mobile: t.payee?.accountNumber || "",
    amount: t.amount,
    type: t.type,
    date: t.createdAt,
    status: t.status === "success" ? "Success" : t.status,
    description: t.description,
  }));
};

export default {
  addAmountToWallet,
  recordFailedWalletPayment,
  getUserWalletBalance,
  createWallet,
  getSettlementBankInfoService,
  initiateSettlementPayoutService,
  verifyWalletBalance,
  processServiceWalletTransaction,
  verifyRecipientRetailerService,
  transferRetailerToRetailerService,
  getRecentRetailerSettlementsService,
  getDistributorSettlementInfoService,
  transferRetailerToDistributorService,
  getRecentDistributorSettlementsService,
};




