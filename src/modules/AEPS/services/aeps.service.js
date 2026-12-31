import {
  findRetailerById,
  saveAepsEkyc,
  findAepsEkycByUserId,
  findAepsEkycByOutletId,
  findStoredReferenceKeyByOutletId,
  saveAepsOtpSession,
  clearAepsOtpSession,
} from "../repository/aeps.repository.js";
import { doEkyc, getLoginStatus, onboardMerchant } from "../../external/services/provider.service.js";
import User from "../../auth/model/user.model.js";

const fail = (statusCode, message, meta = null) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.meta = meta;
  error.data = meta;
  return error;
};

const isBlank = (value) =>
  value === undefined ||
  value === null ||
  String(value).trim() === "";

const toDateOnly = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString().slice(0, 10);
};

/* ==============================
   Get Retailer KYC Details
============================== */

const getRetailerKycDetails = async (retailerId) => {
  // Validate retailer ID
  if (!retailerId) {
    const error = new Error("Retailer ID is required");
    error.statusCode = 400;
    throw error;
  }

  // Find retailer
  const retailer = await findRetailerById(retailerId);

  if (!retailer) {
    const error = new Error("Retailer not found");
    error.statusCode = 404;
    throw error;
  }

  // Return KYC details
  return {
    retailerId: retailer._id,
    aadhaarNumber: retailer.aadhaarNumber || null,
    panNumber: retailer.panNumber || null,
    outletId: retailer.AepsEkyc?.outletId || null,
    fullName: retailer.fullName || null,
    mobile: retailer.mobile || null,
    email: retailer.email || null,
  };
};

const extractProviderEkycFields = (payload) => {
  const extracted = {
    referenceKey: null,
    pidOptionWadh: null,
    outletId: null,
    action: "",
    status: "",
    innerStatus: "",
  };

  const seen = new Set();
  const walk = (current, depth = 0) => {
    if (!current || typeof current !== "object" || seen.has(current)) return;
    seen.add(current);

    if (Array.isArray(current)) {
      for (const item of current) walk(item, depth + 1);
      return;
    }

    const refCandidate =
      current.referenceKey ??
      current.referencekey ??
      current.ReferenceKey ??
      current.reference_key ??
      current.refKey ??
      current.ref_key;
    if (!extracted.referenceKey && !isBlank(refCandidate)) {
      extracted.referenceKey = String(refCandidate).trim();
    }

    const wadhCandidate =
      current.pidOptionWadh ??
      current.pidoptionwadh ??
      current.PidOptionWadh ??
      current.wadh ??
      current.Wadh;
    if (!extracted.pidOptionWadh && !isBlank(wadhCandidate)) {
      extracted.pidOptionWadh = String(wadhCandidate).trim();
    }

    const outletCandidate = current.outletId ?? current.outlet_id ?? current.outletid;
    if (!extracted.outletId && !isBlank(outletCandidate)) {
      extracted.outletId = String(outletCandidate).trim();
    }

    const actionCandidate = current.action ?? current.Action;
    if (!extracted.action && !isBlank(actionCandidate)) {
      extracted.action = String(actionCandidate).trim();
    }

    const statusCandidate = current.status ?? current.Status;
    if (!isBlank(statusCandidate)) {
      const normalized = String(statusCandidate).trim();
      if (depth === 0 && !extracted.status) {
        extracted.status = normalized;
      } else if (depth > 0 && !extracted.innerStatus) {
        extracted.innerStatus = normalized;
      }
    }

    for (const value of Object.values(current)) {
      if (value && typeof value === "object") {
        walk(value, depth + 1);
      }
    }
  };

  walk(payload, 0);
  return extracted;
};

const normalizeAction = (action) =>
  String(action || "")
    .trim()
    .toUpperCase()
    .replace(/[\s_]+/g, "-");

const persistAepsEkycState = async ({
  userId,
  outletId,
  referenceKey,
  pidOptionWadh,
  eKYCStatus,
  eKYCRejectionReason,
}) => {
  let existing = userId ? await findAepsEkycByUserId(userId) : null;
  if (!existing && !isBlank(outletId)) {
    existing = await findAepsEkycByOutletId(outletId);
  }

  const resolvedUserId = userId || existing?.userId;
  if (!resolvedUserId) {
    return null;
  }

  const resolvedOutletId = !isBlank(outletId)
    ? String(outletId).trim()
    : existing?.outletId;

  if (isBlank(resolvedOutletId)) {
    return null;
  }

  return saveAepsEkyc({
    userId: resolvedUserId,
    outletId: resolvedOutletId,
    referenceKey: !isBlank(referenceKey) ? String(referenceKey).trim() : undefined,
    pidOptionWadh: !isBlank(pidOptionWadh) ? String(pidOptionWadh).trim() : undefined,
    eKYCStatus,
    eKYCRejectionReason,
  });
};

const AEPS_OTP_SESSION_TTL_MS = 10 * 60 * 1000;

const persistAepsOtpSession = async ({
  userId,
  outletId,
  otpReferenceKey,
  amount,
}) => {
  if (isBlank(otpReferenceKey)) return null;

  return saveAepsOtpSession({
    userId,
    outletId,
    otpReferenceKey,
    otpReferenceAmount: amount,
    otpReferenceExpiresAt: new Date(Date.now() + AEPS_OTP_SESSION_TTL_MS),
  });
};

const getAepsOtpSession = async ({ userId, outletId, amount }) => {
  let existing = userId ? await findAepsEkycByUserId(userId) : null;
  if (!existing && !isBlank(outletId)) {
    existing = await findAepsEkycByOutletId(outletId);
  }
  if (!existing || isBlank(existing.otpReferenceKey)) {
    return null;
  }

  if (
    existing.otpReferenceExpiresAt &&
    new Date(existing.otpReferenceExpiresAt).getTime() < Date.now()
  ) {
    await clearAepsOtpSession({
      userId: userId || existing.userId,
      outletId: outletId || existing.outletId,
    }).catch(() => null);
    return null;
  }

  if (
    amount !== undefined &&
    amount !== null &&
    amount !== "" &&
    existing.otpReferenceAmount !== undefined &&
    existing.otpReferenceAmount !== null &&
    Number(existing.otpReferenceAmount) !== Number(amount)
  ) {
    return {
      mismatch: true,
      otpReferenceKey: null,
      otpReferenceAmount: existing.otpReferenceAmount,
    };
  }

  return {
    mismatch: false,
    otpReferenceKey: String(existing.otpReferenceKey).trim(),
    otpReferenceAmount: existing.otpReferenceAmount ?? null,
    otpReferenceExpiresAt: existing.otpReferenceExpiresAt || null,
  };
};

const clearAepsOtpSessionState = async ({ userId, outletId }) => {
  return clearAepsOtpSession({ userId, outletId });
};

const resolveAepsReferenceKey = async ({
  userId,
  outletId,
  providedReferenceKey,
  fetchIfMissing = true,
  forceRefresh = false,
}) => {
  // Prefer client-provided key unless caller explicitly asks for a fresh one
  // (e.g. after provider returns "invalid reference key").
  if (!forceRefresh && !isBlank(providedReferenceKey)) {
    return String(providedReferenceKey).trim();
  }

  let existing = userId ? await findAepsEkycByUserId(userId) : null;
  if (!existing && !isBlank(outletId)) {
    existing = await findAepsEkycByOutletId(outletId);
  }

  if (!forceRefresh && !isBlank(existing?.referenceKey)) {
    return String(existing.referenceKey).trim();
  }

  const resolvedOutletId = !isBlank(outletId)
    ? String(outletId).trim()
    : existing?.outletId;

  const applyStoredOutletKey = async () => {
    if (forceRefresh || isBlank(resolvedOutletId)) return null;
    const stored = await findStoredReferenceKeyByOutletId(resolvedOutletId);
    if (isBlank(stored?.referenceKey)) return null;

    // Persist only when every stored copy of this outlet key agrees.
    // Conflicting historical keys are used for the current request only.
    if (stored.unique) {
      await persistAepsEkycState({
        userId: userId || existing?.userId,
        outletId: resolvedOutletId,
        referenceKey: stored.referenceKey,
        pidOptionWadh: existing?.pidOptionWadh || stored.pidOptionWadh,
        eKYCStatus: existing?.eKYCStatus,
      });
    }

    return String(stored.referenceKey).trim();
  };

  if (!fetchIfMissing || isBlank(resolvedOutletId)) {
    if (!forceRefresh && !isBlank(existing?.referenceKey)) {
      return String(existing.referenceKey).trim();
    }
    return (await applyStoredOutletKey()) || null;
  }

  // Attempt to fetch/generate referenceKey via provider doEkyc and backfill AepsEkyc
  try {
    const result = await doEkyc({ outlet_id: resolvedOutletId });
    const fields = extractProviderEkycFields(result);
    const normalizedAction = normalizeAction(fields.action);
    const statusToSave =
      normalizedAction === "NO-ACTION-REQUIRED" ||
      fields.innerStatus.toUpperCase() === "APPROVED"
        ? "COMPLETED"
        : normalizedAction === "ACTION-REQUIRED"
          ? "ACTION_REQUIRED"
          : undefined;

    if (fields.referenceKey || statusToSave) {
      await persistAepsEkycState({
        userId: userId || existing?.userId,
        outletId: resolvedOutletId,
        referenceKey: fields.referenceKey,
        pidOptionWadh: fields.pidOptionWadh,
        eKYCStatus: statusToSave,
      });
    }

    if (!isBlank(fields.referenceKey)) {
      return String(fields.referenceKey).trim();
    }
  } catch (error) {
    const providerData = error?.providerData || error?.response?.data || error?.data;
    const fields = extractProviderEkycFields(providerData);
    const normalizedAction = normalizeAction(fields.action);
    const statusToSave =
      normalizedAction === "NO-ACTION-REQUIRED" ||
      fields.innerStatus.toUpperCase() === "APPROVED"
        ? "COMPLETED"
        : normalizedAction === "ACTION-REQUIRED"
          ? "ACTION_REQUIRED"
          : undefined;

    if (fields.referenceKey || statusToSave) {
      await persistAepsEkycState({
        userId: userId || existing?.userId,
        outletId: resolvedOutletId,
        referenceKey: fields.referenceKey,
        pidOptionWadh: fields.pidOptionWadh,
        eKYCStatus: statusToSave,
      });
    }

    if (!isBlank(fields.referenceKey)) {
      return String(fields.referenceKey).trim();
    }
  }

  return (await applyStoredOutletKey()) || null;
};

const recordEkycOutlet = async ({ userId, outletId, referenceKey, pidOptionWadh, eKYCStatus }) => {
  if (!userId) {
    const error = new Error("User id is required");
    error.statusCode = 401;
    throw error;
  }

  if (!outletId) {
    const error = new Error("Outlet id is required");
    error.statusCode = 400;
    throw error;
  }

  if (!referenceKey) {
    const error = new Error("Reference key is required");
    error.statusCode = 400;
    throw error;
  }

  return saveAepsEkyc({
    userId,
    outletId: String(outletId).trim(),
    referenceKey: String(referenceKey).trim(),
    pidOptionWadh: pidOptionWadh ? String(pidOptionWadh).trim() : undefined,
    eKYCStatus,
  });
};

const responseText = (value) => {
  if (typeof value === "string") return value.toLowerCase();
  if (!value || typeof value !== "object") return "";
  return Object.values(value).map(responseText).join(" ");
};

const isKycRequired = (providerResponse) => {
  const text = responseText(providerResponse);
  if (
    text.includes("no-action-required") ||
    text.includes("no action required") ||
    text.includes("no_action_required")
  ) {
    return false;
  }
  return (
    text.includes("action required") ||
    text.includes("action-required") ||
    text.includes("biometric authentication required") ||
    text.includes("kyc required") ||
    text.includes("biometric required") ||
    text.includes("ekyc required")
  );
};

const checkLoginStatus = async ({ userId, outletId }) => {
  if (!userId) {
    const error = new Error("User id is required");
    error.statusCode = 401;
    throw error;
  }

  const [saved, retailer] = await Promise.all([
    findAepsEkycByUserId(userId),
    findRetailerById(userId),
  ]);

  const resolvedOutletId = String(
    outletId || saved?.outletId || retailer?.AepsEkyc?.outletId || "",
  ).trim();

  if (!resolvedOutletId) {
    const error = new Error("Outlet id is required");
    error.statusCode = 400;
    throw error;
  }

  const provider = await getLoginStatus({ outlet_id: resolvedOutletId });

  return {
    outletId: resolvedOutletId,
    kycRequired: isKycRequired(provider),
    provider,
  };
};

/* ==============================
   Onboard Merchant to AEPS Gateway
============================== */
const onboardMerchantService = async (userId) => {
  if (!userId) {
    throw fail(400, "User ID is required for merchant onboarding");
  }

  const user = await User.findById(userId).populate("AepsEkyc");
  if (!user) {
    throw fail(404, "Retailer not found");
  }

  // Idempotency: if retailer already has an outletId, return existing data
  if (user.AepsEkyc?.outletId) {
    return {
      userId: user._id,
      outletId: user.AepsEkyc.outletId,
      eKYCStatus: user.AepsEkyc.eKYCStatus || "PENDING",
      referenceKey: user.AepsEkyc.referenceKey || null,
      alreadyOnboarded: true,
      message: "Retailer is already onboarded",
    };
  }

  const parsedDob = user.dateOfBirth ? toDateOnly(user.dateOfBirth) : "";
  console.log("parsedDob", parsedDob);
  // Normalize gender to the single-letter codes the AEPS provider requires (M / F / T).
  // The DB may store full words like "Male", "Female", "Transgender" from the provider
  // response during registration, so we map them here before forwarding.
  const normalizeGender = (raw) => {
    if (!raw) return "";
    const g = String(raw).trim().toUpperCase();
    if (g === "M" || g === "MALE") return "M";
    if (g === "F" || g === "FEMALE") return "F";
    if (g === "T" || g === "TRANSGENDER" || g === "OTHER") return "T";
    // Already a valid code passed through as-is; anything else falls to ""
    return ["M", "F", "T"].includes(g) ? g : "";
  };

  const normalizedGender = normalizeGender(user.gender);

  if (!normalizedGender) {
    throw fail(
      400,
      "Retailer gender is missing or invalid in your profile. Please update your About Details (expected: Male, Female, or Transgender)."
    );
  }

  const onboardPayload = {
    mobile: user.mobile || "",
    name: user.fullName || "",
    gender: normalizedGender,
    pan: user.panNumber || "",
    email: user.email || "",
    aadhaar: user.aadhaarNumber || "",
    fulladdress: user.shop?.completeAddress || user.shop?.address?.addressLine || "",
    pincode: user.shop?.address?.pincode || "",
    city: user.shop?.address?.city || "",
    dob: parsedDob,
    latitude: user.shop?.location?.latitude || 0,
    longitude: user.shop?.location?.longitude || 0,
  };

  if (!onboardPayload.mobile) throw fail(400, "Retailer mobile number is missing in database");
  if (!onboardPayload.pan) throw fail(400, "Retailer PAN number is missing in database");
  if (!onboardPayload.aadhaar) throw fail(400, "Retailer Aadhaar number is missing in database");

  let providerResult;
  const onboardStart = Date.now();
  console.log(`[ONBOARD] Calling provider merchant onboarding for user ${userId} at ${new Date().toISOString()}`);
  try {
    providerResult = await onboardMerchant(onboardPayload);
    console.log(`[ONBOARD] Provider call completed in ${Date.now() - onboardStart}ms — status: ${providerResult?.status || providerResult?.msg || "unknown"}`);
  } catch (error) {
    console.error(`[ONBOARD] Provider call failed after ${Date.now() - onboardStart}ms:`, error?.message);
    const rawStatus =
      error.statusCode ||
      error.response?.status ||
      error.providerData?.code;
    const numericStatus = Number(rawStatus);
    const providerStatus =
      numericStatus >= 400 && numericStatus < 600 ? numericStatus : null;

    const providerData =
      error.providerData?.details ||
      error.providerData ||
      error.response?.data ||
      null;

    const providerMessage =
      providerData?.msg ||
      providerData?.message ||
      error.providerData?.message ||
      error.message ||
      "Merchant onboarding failed at external gateway";

    throw fail(
      providerStatus || 502,
      providerMessage,
      providerData || null
    );
  }

  const providerStatus = String(providerResult?.status || "").toUpperCase();
  const providerData = providerResult?.data || {};
  const outletId = providerData.outletId || providerResult?.outletId;

  if (providerStatus !== "SUCCESS" || isBlank(outletId)) {
    const rawCode =
      providerResult?.statusCode ||
      providerResult?.status_code ||
      providerResult?.code ||
      providerResult?.response_code ||
      providerData?.statusCode ||
      providerData?.code;
    const parsedCode = Number(rawCode);
    const resolvedStatusCode =
      parsedCode >= 400 && parsedCode < 600 ? parsedCode : 400;

    let errorMessage;
    if (providerStatus === "SUCCESS" && isBlank(outletId)) {
      errorMessage =
        providerData?.msg ||
        providerData?.message ||
        "Merchant onboarding completed at gateway but outletId was not returned";
    } else {
      errorMessage =
        providerResult?.msg ||
        providerResult?.message ||
        providerData?.msg ||
        providerData?.message ||
        providerResult?.error ||
        "Merchant onboarding failed at external gateway";
    }

    throw fail(
      resolvedStatusCode,
      errorMessage,
      providerResult || null
    );
  }

  const {
    referenceKey: onboardRefKey,
    pidOptionWadh: onboardWadh,
  } = extractProviderEkycFields(providerResult);

  const ekycDoc = await saveAepsEkyc({
    userId: user._id,
    outletId: String(outletId),
    referenceKey: onboardRefKey || undefined,
    pidOptionWadh: onboardWadh || undefined,
    eKYCStatus: "PENDING",
  });

  user.AepsEkyc = ekycDoc._id;
  await user.save();

  return {
    userId: user._id,
    outletId: ekycDoc.outletId,
    referenceKey: ekycDoc.referenceKey || null,
    eKYCStatus: ekycDoc.eKYCStatus,
    onboarding: providerResult,
  };
};

export {
  getRetailerKycDetails,
  recordEkycOutlet,
  checkLoginStatus,
  isKycRequired,
  onboardMerchantService,
  extractProviderEkycFields,
  normalizeAction,
  persistAepsEkycState,
  persistAepsOtpSession,
  getAepsOtpSession,
  clearAepsOtpSessionState,
  resolveAepsReferenceKey,
};
