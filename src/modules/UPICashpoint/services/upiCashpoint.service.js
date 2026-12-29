/**
 * UPI Cashpoint Service
 *
 * All operations call the external payment provider via provider.service.js.
 * Local DB bookkeeping:
 *   - UpiTransaction rows are stored when a payment QR is initiated (needed by
 *     confirm-payment, which marks the txn PAID and credits the wallet).
 *   - UpiEkyc flags (otpVerified / sellerOnboarded) are updated on success.
 * Flow order is enforced: register → OTP verify → eKYC → seller onboarding → payment.
 */

import crypto from "crypto";
import {
  initiateUpiCashpointPayment,
  merchantRegistration,
  merchantRegistrationSendOtp,
  merchantRegistrationVerify,
  merchantRegistrationOnboarding,
  merchantEKYC,
  getUpiStateList,
  getUpiDistrict,
} from "../../external/services/provider.service.js";
import User from "../../auth/model/user.model.js";
import UpiTransaction from "../models/upiTransaction.model.js";
import UpiEkyc from "../models/upiEkyc.model.js";
import { resolveBankForPayout } from "../../bankMaster/services/bankMaster.service.js";
import { generate15CharTxnId } from "../../../utils/generateTxnId.js";
import logger from "../../../utils/logger.js";

const fail = (statusCode, message, meta = null) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.meta = meta;
  error.data = meta;
  return error;
};

/** True when the provider response indicates success (not ERROR/FAILED). */
const isSuccessResult = (result) => {
  if (!result || typeof result !== "object") return false;
  if (result.status === false) return false;
  const s = String(result.status ?? result.statuscode ?? "").toUpperCase();
  if (s === "ERROR" || s === "FAILED" || s === "FAILURE") return false;
  if (s === "SUCCESS" || s === "TRUE" || s === "COMPLETED" || result.status === true) return true;
  const msg = String(result.msg || result.message || "");
  return /success|verified|completed|onboarded/i.test(msg);
};

const STATE_CODE_MAP = {
  "ANDAMAN AND NICOBAR ISLANDS": "AN",
  "ANDHRA PRADESH": "AP",
  "ARUNACHAL PRADESH": "AR",
  "ASSAM": "AS",
  "BIHAR": "BR",
  "CHANDIGARH": "CH",
  "CHHATTISGARH": "CG",
  "DADRA AND NAGAR HAVELI AND DAMAN AND DIU": "DH",
  "DELHI": "DL",
  "GOA": "GA",
  "GUJARAT": "GJ",
  "HARYANA": "HR",
  "HIMACHAL PRADESH": "HP",
  "JAMMU AND KASHMIR": "JK",
  "JHARKHAND": "JH",
  "KARNATAKA": "KA",
  "KERALA": "KL",
  "LADAKH": "LA",
  "LAKSHADWEEP": "LD",
  "MADHYA PRADESH": "MP",
  "MAHARASHTRA": "MH",
  "MANIPUR": "MN",
  "MEGHALAYA": "ML",
  "MIZORAM": "MZ",
  "NAGALAND": "NL",
  "ODISHA": "OR",
  "PUDUCHERRY": "PY",
  "PUNJAB": "PB",
  "RAJASTHAN": "RJ",
  "SIKKIM": "SK",
  "TAMIL NADU": "TN",
  "TELANGANA": "TG",
  "TRIPURA": "TR",
  "UTTAR PRADESH": "UP",
  "UTTARAKHAND": "UK",
  "WEST BENGAL": "WB",
};

const mapStateToCode = (stateName = "") => {
  if (!stateName || typeof stateName !== "string") return "";
  const cleaned = stateName.trim().toUpperCase();
  if (cleaned.length === 2) return cleaned;
  return STATE_CODE_MAP[cleaned] || "";
};

const lettersOnly = (str = "") => {
  if (!str || typeof str !== "string") return "";
  return str.replace(/[^a-zA-Z]/g, "");
};

const formatDateToDDMMYYYY = (value) => {
  if (!value) return "";
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d{2}-\d{2}-\d{4}$/.test(trimmed)) return trimmed;
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return `${day}-${month}-${year}`;
};

// ─────────────────────────────────────────────────────────────────────────────
// 1. Initiate UPI Cashpoint Payment
// ─────────────────────────────────────────────────────────────────────────────

const roundCoord = (v, digits = 5) => {
  const n = Number(v);
  return Number.isFinite(n) ? Number(n.toFixed(digits)) : v;
};

const initiateUpiCashpointService = async (payload = {}) => {
  // Round coordinates to 5 decimal places before sending to the provider
  const providerPayload = {
    ...payload,
    latitude: roundCoord(payload.latitude, 5),
    longitude: roundCoord(payload.longitude, 5),
  };

  const result = await initiateUpiCashpointPayment(providerPayload);

  // Provider payloads may nest the transaction fields at varying depths
  // (e.g. result.data.data.upi_intent). Deep-search for the keys we need.
  const deepFind = (obj, keys, depth = 0) => {
    if (!obj || typeof obj !== "object" || depth > 5) return undefined;
    for (const key of keys) {
      if (obj[key] !== undefined && obj[key] !== null && obj[key] !== "") {
        return obj[key];
      }
    }
    for (const value of Object.values(obj)) {
      if (value && typeof value === "object") {
        const found = deepFind(value, keys, depth + 1);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };

  const providerTxnid =
    deepFind(result, ["txnid", "orderid", "txnId", "txn_id"]) || payload.txnid || generate15CharTxnId("TXN");
  const txnid = String(providerTxnid);
  const numAmount = Number(payload.amount) || Number(deepFind(result, ["amount"])) || 0;

  // Provider returns the UPI deep-link in `upi_intent` and a base64 PNG QR
  // image in `qr`.
  const upiIntent = deepFind(result, ["upi_intent", "upiIntent", "intentUrl"]);
  const qrImageRaw = deepFind(result, ["qr", "qrImage", "qrCode", "qr_string"]);
  const expiryDate = deepFind(result, ["expiryDate", "expiry_date", "expiresAt"]);
  const rrnValue = deepFind(result, ["rrn", "bankRefNum", "bank_ref_num", "referenceNo"]);

  const qrContent =
    typeof upiIntent === "string" && upiIntent.trim()
      ? upiIntent.trim()
      : typeof result?.data === "string"
      ? result.data
      : deepFind(result, ["qrString", "upiUri"]) || "";

  const normalized = {
    ...(typeof result === "object" && result !== null ? result : {}),
    // Raw provider response preserved under providerResponse for debugging
    providerResponse: result,
    txnid,
    // Scannable content for the QR (UPI deep link)
    qrString: String(qrContent || ""),
    upi_intent: String(upiIntent || ""),
    // Base64 PNG QR image returned by the provider
    qrImage: String(qrImageRaw || ""),
    expiryDate: String(expiryDate || ""),
    amount: numAmount,
    rrn: String(rrnValue || ""),
    status: result?.status || deepFind(result, ["status"]) || "INITIATED",
    msg: result?.msg || result?.message || deepFind(result, ["msg", "message"]) || "",
  };

  let userId = payload.userId || null;
  const merchantLoginId = payload.merchantLoginId ? String(payload.merchantLoginId).trim() : "";
  if (!userId && merchantLoginId) {
    const upiEkyc = await UpiEkyc.findOne({ merchantId: merchantLoginId });
    if (upiEkyc) userId = upiEkyc.userId;
  }

  if (userId) {
    try {
      await UpiTransaction.create({
        userId,
        merchantId: merchantLoginId || "UNKNOWN",
        txnid: String(txnid),
        amount: numAmount,
        qrString: normalized.qrString,
        rrn: String(normalized.rrn || ""),
        latitude: String(payload.latitude ?? ""),
        longitude: String(payload.longitude ?? ""),
        status: "INITIATED",
      });
      logger.info(`[UPI Cashpoint] Transaction stored. txnid=${txnid} amount=₹${numAmount}`);
    } catch (txnErr) {
      // Duplicate txnid or DB issue — log but don't fail the payment initiation
      logger.warn(`[UPI Cashpoint] Failed to store transaction ${txnid}: ${txnErr?.message || txnErr}`);
    }
  }

  return normalized;
};

// ─────────────────────────────────────────────────────────────────────────────
// 2. Merchant Registration
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Extracts retailer data by userId and maps strictly to the 24 required
 * external provider fields.
 */
const merchantRegistrationService = async ({ userId, overrides = {}, clientIp = "127.0.0.1" } = {}) => {
  if (!userId) {
    throw fail(400, "User ID is required for merchant registration");
  }

  const retailer = await User.findById(userId);
  if (!retailer) {
    throw fail(404, "Retailer not found with provided User ID");
  }

  // Identify primary or first active bank
  const primaryBank =
    (Array.isArray(retailer.banks) && retailer.banks.find((b) => b?.isPrimary && b?.isActive !== false)) ||
    (Array.isArray(retailer.banks) && retailer.banks.find((b) => b?.isActive !== false)) ||
    retailer.banks?.[0] ||
    {};

  // Shop details
  const shop = retailer.shop || {};
  const shopAddress = shop.address || {};
  const fullAddress =
    shop.completeAddress ||
    [shopAddress.addressLine, shopAddress.city, shopAddress.state, shopAddress.pincode]
      .filter(Boolean)
      .join(", ") ||
    "";

  // Name extraction - use firstName and lastName from DB directly
  const derivedFirstname = retailer.firstName || "";
  const derivedLastname = retailer.lastName || "";

  // State and stateCode derivation - use stateCode from DB directly
  const resolvedState = overrides.state || shopAddress.state || "";
  const resolvedStateCode =
    overrides.stateCode ||
    shopAddress.stateCode ||
    retailer.stateCode ||
    mapStateToCode(resolvedState) ||
    "";

  // Date of birth formatted as DD-MM-YYYY (e.g. 15-08-1995)
  const resolvedDob =
    overrides.dob ||
    formatDateToDDMMYYYY(retailer.dateOfBirth) ||
    "";

  // Gender (single char uppercase: M/F/T)
  const resolvedGender =
    overrides.gender ||
    (retailer.gender ? String(retailer.gender).trim().toUpperCase().charAt(0) : "M");

  // Marital status (uppercase, e.g. MARRIED)
  const resolvedMaritalStatus =
    overrides.maritalstatus ||
    (retailer.maritalStatus ? String(retailer.maritalStatus).trim().toUpperCase() : "");

  // Transaction ID
  const resolvedTxnId =
    overrides.txnid ||
    generate15CharTxnId("TXN");

  // Pre-resolve fields that the external provider marks as required
  const resolvedMothername = String(overrides.mothername || retailer.motherName || "").trim();
  const resolvedShopname   = String(overrides.shopname   || shop.name            || "").trim();
  const resolvedStateFinal = String(resolvedState).trim();
  // Provider expects a bank CODE (e.g. "SBI"), not the full name.
  // Newer bank records store bankMasterId instead of bank_code — resolve the
  // authoritative payout code from BankMaster (same as settlement payout).
  let resolvedBankCode = String(primaryBank.bank_code || "").trim();
  if (!resolvedBankCode && primaryBank.bankMasterId) {
    try {
      const bmResolved = await resolveBankForPayout(String(primaryBank.bankMasterId));
      resolvedBankCode = String(bmResolved?.bankCode || "").trim();
    } catch (bmErr) {
      logger.warn(`[UPI Cashpoint] BankMaster resolution failed for ${primaryBank.bankMasterId}: ${bmErr?.message}`);
    }
  }
  const resolvedBankname = String(overrides.bankname || resolvedBankCode || "").trim();

  // Pre-flight validation: surface missing required fields before hitting external API
  const missingFields = [];
  if (!resolvedMothername) missingFields.push("mothername — set retailer.motherName in profile");
  if (!resolvedShopname)   missingFields.push("shopname — set shop.name in profile");
  if (!resolvedStateFinal) missingFields.push("state — set shop.address.state in profile");
  if (!resolvedBankname)   missingFields.push("bankname/bank_code — add bank details with bank_code in profile");

  if (missingFields.length > 0) {
    throw fail(
      422,
      "Merchant registration cannot proceed: required fields are missing from the retailer profile. " +
        "Please update the profile and try again.",
      { missingFields }
    );
  }

  // Build payload using strictly and exclusively the 24 required external fields
  const payload = {
    stateCode:       String(resolvedStateCode).trim(),
    fathername:      lettersOnly(overrides.fathername || retailer.fatherName || ""),
    mothername:      lettersOnly(resolvedMothername),
    firstname:       lettersOnly(overrides.firstname || derivedFirstname || ""),
    middlename:      lettersOnly(overrides.middlename || retailer.middleName || ""),
    lastname:        lettersOnly(overrides.lastname  || derivedLastname  || ""),
    dob:             String(resolvedDob).trim(),
    email:           String(overrides.email  || retailer.email  || "").trim(),
    phone:           String(overrides.phone  || overrides.mobile || retailer.mobile || "").trim(),
    latitude:
      overrides.latitude !== undefined && overrides.latitude !== null && overrides.latitude !== ""
        ? String(overrides.latitude).trim()
        : shop.location?.latitude !== undefined && shop.location?.latitude !== null
          ? String(shop.location.latitude).trim()
          : "",
    longitude:
      overrides.longitude !== undefined && overrides.longitude !== null && overrides.longitude !== ""
        ? String(overrides.longitude).trim()
        : shop.location?.longitude !== undefined && shop.location?.longitude !== null
          ? String(shop.location.longitude).trim()
          : "",
    txnid:           String(resolvedTxnId).trim(),
    merchantpincode: String(overrides.merchantpincode || overrides.pincode || shopAddress.pincode || "").trim(),
    panno:           String(overrides.panno || overrides.pan || retailer.panNumber || "").trim(),
    accountnumber:   String(overrides.accountnumber || primaryBank.accountNumber || "").trim(),
    ifsc:            String(overrides.ifsc || primaryBank.ifscCode || "").trim(),
    // Provider requires a bank CODE (e.g. "SBI"), not the full bank name
    bankname:        resolvedBankname,
    aadharno:        String(overrides.aadharno || overrides.aadhaar || retailer.aadhaarNumber || "").trim(),
    state:           String(resolvedStateCode).trim(),
    shopname:        resolvedShopname,
    address:         String(overrides.address || fullAddress).trim(),
    gender:          String(resolvedGender).trim(),
    maritalstatus:   String(resolvedMaritalStatus).trim(),
    ipaddress:       String(overrides.ipaddress || clientIp || "127.0.0.1").trim(),
    district:        String(overrides.district || shopAddress.districtName || shopAddress.city || "").trim(),
  };

  // Debug: log the exact outbound payload + flag empty fields (provider
  // returns "Decryption failed" when it receives empty/unexpected values)
  const emptyFields = Object.entries(payload)
    .filter(([, v]) => v === "" || v === null || v === undefined)
    .map(([k]) => k);
  console.log("========== [merchantRegistration Outbound Payload] ==========");
  console.log(JSON.stringify(payload, null, 2));
  if (emptyFields.length) {
    console.warn(`[merchantRegistration] EMPTY FIELDS sent to provider: ${emptyFields.join(", ")}`);
  }

  return await merchantRegistration(payload);
};

// ─────────────────────────────────────────────────────────────────────────────
// 3. Merchant Registration — Send OTP
// ─────────────────────────────────────────────────────────────────────────────

const merchantRegistrationSendOtpService = async ({ merchantId }) => {
  return await merchantRegistrationSendOtp({ merchantId });
};

// ─────────────────────────────────────────────────────────────────────────────
// 4. Merchant Registration — Verify OTP
// ─────────────────────────────────────────────────────────────────────────────

const merchantRegistrationVerifyService = async ({ merchantId, otp }) => {
  const result = await merchantRegistrationVerify({ merchantId, otp });

  if (isSuccessResult(result)) {
    await UpiEkyc.findOneAndUpdate(
      { merchantId: String(merchantId).trim() },
      { otpVerified: true },
      { returnDocument: "after" }
    );
  }

  return result;
};

// ─────────────────────────────────────────────────────────────────────────────
// 5. Seller Onboarding (requires completed eKYC)
// ─────────────────────────────────────────────────────────────────────────────

const sellerOnboardingService = async (payload = {}, clientIp = "") => {
  const {
    osVersion,
    osType,
    appVersion,
    deviceFingerprint,
    ipaddress,
    longitude,
    latitude,
    merchantId,
  } = payload;

  if (!merchantId) {
    throw fail(400, "merchantId is required for seller onboarding");
  }

  // Enforce flow order: eKYC must be completed before seller onboarding
  const upiEkyc = await UpiEkyc.findOne({ merchantId: String(merchantId).trim() });
  if (!upiEkyc || upiEkyc.eKYCStatus !== "COMPLETED") {
    throw fail(400, "Merchant eKYC must be completed before seller onboarding");
  }

  // Provider requires a unique "merchant ref id" per seller-onboarding call.
  // Generate a fresh ID each attempt when the client doesn't supply one.
  // Both casings sent since the provider's exact field name is undocumented.
  const resolvedRefId = String(payload.merchantRefId || payload.merchantrefid || generate15CharTxnId("MREF")).trim();

  // Some clients mistakenly send the raw User-Agent string for
  // osVersion/deviceFingerprint. Detect and replace those with sane values.
  const looksLikeUserAgent = (v) =>
    /\s/.test(v) || /mozilla|applewebkit|chrome\/|safari\//i.test(v);

  const cleanOsVersion = (() => {
    const v = String(osVersion || "").trim();
    return v && !looksLikeUserAgent(v) ? v : "1.0";
  })();

  // Device fingerprint: use the client-supplied value when it looks like a
  // real fingerprint, otherwise generate a random 32-char hex fingerprint.
  const clientFingerprint = String(deviceFingerprint || "").trim();
  const resolvedDeviceFingerprint =
    clientFingerprint && !looksLikeUserAgent(clientFingerprint)
      ? clientFingerprint
      : crypto.randomBytes(16).toString("hex");

  const externalPayload = {
    osVersion: cleanOsVersion,
    // Provider only accepts ANDROID | IOS | IPADOS | WEB (uppercase)
    osType: String(osType).trim().toUpperCase(),
    appVersion: String(appVersion).trim(),
    deviceFingerprint: resolvedDeviceFingerprint,
    ipaddress: String(ipaddress || clientIp || "127.0.0.1").trim(),
    longitude: String(longitude).trim(),
    latitude: String(latitude).trim(),
    merchantId: String(merchantId).trim(),
    // Provider requires a unique "merchant ref id" per seller-onboarding call.
    // Accept an explicit one, otherwise generate a fresh ID each attempt.
    // Both casings sent since the provider's exact field name is undocumented.
    merchantRefId: resolvedRefId,
    merchantrefid: resolvedRefId,
  };

  console.log("========== [sellerOnboarding provider payload] ==========");
  console.log(JSON.stringify(externalPayload, null, 2));

  const result = await merchantRegistrationOnboarding(externalPayload);

  if (isSuccessResult(result)) {
    await UpiEkyc.findOneAndUpdate(
      { merchantId: String(merchantId).trim() },
      { sellerOnboarded: true },
      { returnDocument: "after" }
    );
  }

  return result;
};

// ─────────────────────────────────────────────────────────────────────────────
// 6. Merchant eKYC (requires verified OTP)
// ─────────────────────────────────────────────────────────────────────────────

const merchantEkycService = async ({ merchantId, pidData } = {}) => {
  if (!merchantId || !pidData) {
    throw fail(400, "merchantId and pidData are required for eKYC");
  }

  // Enforce flow order: registration OTP must be verified before eKYC
  const upiEkyc = await UpiEkyc.findOne({ merchantId: String(merchantId).trim() });
  if (!upiEkyc || upiEkyc.otpVerified !== true) {
    throw fail(400, "Registration OTP must be verified before completing eKYC");
  }

  // Debug: log pidData shape (never log the full XML — it's huge and contains
  // encrypted biometric data). Helps diagnose "Invalid Wadh"/"token already used".
  const pidStr = typeof pidData === "string" ? pidData : "";
  const pidDocCount = (pidStr.match(/<PidData/g) || []).length;
  console.log("========== [merchantEkyc pidData Debug] ==========");
  console.log({
    merchantId: String(merchantId).trim(),
    eKYCStatus: upiEkyc.eKYCStatus || null,
    otpVerified: upiEkyc.otpVerified === true,
    pidType: typeof pidData,
    pidLength: pidStr.length,
    pidDocCount,
    startsWithXml: pidStr.trimStart().startsWith("<?xml"),
    startsWithPidData: pidStr.trimStart().startsWith("<PidData"),
    head: pidStr.slice(0, 120),
    tail: pidStr.slice(-120),
  });

  const externalPayload = {
    merchantId: String(merchantId).trim(),
    pidData: typeof pidData === "string" ? pidData.trim() : pidData,
  };

  return await merchantEKYC(externalPayload);
};

// ─────────────────────────────────────────────────────────────────────────────
// 7. Get UPI State List
// ─────────────────────────────────────────────────────────────────────────────

/** Normalize provider lookup items into { description, code } regardless of shape. */
const normalizeLookupItems = (result) => {
  const list = Array.isArray(result)
    ? result
    : Array.isArray(result?.data)
      ? result.data
      : Array.isArray(result?.states)
        ? result.states
        : Array.isArray(result?.districts)
          ? result.districts
          : Array.isArray(result?.results)
            ? result.results
            : [];

  return list
    .map((item) => ({
      description:
        item?.description ?? item?.name ?? item?.stateName ?? item?.districtName ?? "",
      code:
        item?.code ?? item?.stateCode ?? item?.districtCode ?? "",
    }))
    .filter((item) => item.description || item.code);
};

const paginateLookup = (items, { page = 1, limit = 20, search = "" } = {}) => {
  let filtered = items;

  if (search && search.trim()) {
    const searchLower = search.toLowerCase();
    filtered = filtered.filter(
      (s) =>
        s.description.toLowerCase().includes(searchLower) ||
        s.code.toLowerCase().includes(searchLower)
    );
  }

  const total = filtered.length;
  const startIndex = (page - 1) * limit;
  const endIndex = startIndex + limit;

  return {
    data: filtered.slice(startIndex, endIndex),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      hasNextPage: endIndex < total,
      hasPrevPage: page > 1,
    },
  };
};

const getUpiStateListService = async ({ page = 1, limit = 20, search = "" } = {}) => {
  const result = await getUpiStateList();
  return paginateLookup(normalizeLookupItems(result), { page, limit, search });
};

// ─────────────────────────────────────────────────────────────────────────────
// 8. Get UPI District List
// ─────────────────────────────────────────────────────────────────────────────

const getUpiDistrictService = async ({ stateCode, page = 1, limit = 20, search = "" } = {}) => {
  const result = await getUpiDistrict({ stateCode: String(stateCode).trim() });
  return paginateLookup(normalizeLookupItems(result), { page, limit, search });
};

// ─────────────────────────────────────────────────────────────────────────────
// Exports
// ─────────────────────────────────────────────────────────────────────────────

export {
  initiateUpiCashpointService,
  merchantRegistrationService,
  merchantRegistrationSendOtpService,
  merchantRegistrationVerifyService,
  sellerOnboardingService,
  merchantEkycService,
  getUpiStateListService,
  getUpiDistrictService,
};
