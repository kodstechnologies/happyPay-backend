import ApiResponse from "../../../utils/ApiResponse.js";
import {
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
} from "../services/aeps.service.js";
import {
  logAepsApiError,
  logAepsApiRequest,
  logAepsApiSuccess,
} from "../utils/aepsApiLog.js";
import {
  lookupAepsCustomerMobile,
  rememberAepsCustomerFromRequest,
} from "../services/aepsCustomer.service.js";
import { resolveBankForAeps } from "../../bankMaster/services/bankMaster.service.js";
import {
  doEkyc,
  doBioEkyc,
  verifyTfa,
  balanceEnquiry,
  miniStatement,
  cashWithdraw,
  cashDeposite,
  sendOtp,
  outletRegister,
  outletRegisterVerify,
} from "../../external/services/provider.service.js";
import { updateEKYCStatus } from "../../auth/repository/user.repository.js";
import User from "../../auth/model/user.model.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import generate15CharTxnId from "../../../utils/generateTxnId.js";
import sanitizePayload from "../../../utils/sanitizePayload.js";
import {
  verifyWalletBalance,
  processServiceWalletTransaction,
  recordFailedServiceTransaction,
  getUserWalletBalance,
} from "../../wallet/services/wallet.service.js";
import { calculateTransactionPricing } from "../../pricing/services/pricingEngine.service.js";
import { sendWalletTransferNotification } from "../../notifications/services/notification.services.js";
import Transaction from "../../transaction/model/transaction.model.js";
import TfaLog from "../model/tfaLog.model.js";
import Wallet from "../../wallet/model/wallet.model.js";
import { AEPS_BANKS } from "../../external/constants/aepsBanks.js";

const readAepsProviderMessage = (error) => {
  const providerData = error?.providerData || error?.response?.data || error?.data;
  let actualMessage =
    error?.message ||
    providerData?.msg ||
    providerData?.message ||
    providerData?.details?.msg ||
    providerData?.details?.message;

  if (typeof actualMessage === "object" && actualMessage !== null) {
    try {
      actualMessage = Object.values(actualMessage).flat().filter(Boolean).join(", ");
    } catch {
      actualMessage = JSON.stringify(actualMessage);
    }
  }

  return {
    providerData,
    actualMessage,
    lowerMessage: typeof actualMessage === "string" ? actualMessage.toLowerCase() : "",
  };
};

const isStaleReferenceKeyMessage = (lowerMessage) => {
  const msg = String(lowerMessage || "");
  return (
    msg.includes("reference key expired") ||
    msg.includes("referencekey expired") ||
    msg.includes("reference key is expired") ||
    msg.includes("ref key expired") ||
    msg.includes("expired reference") ||
    msg.includes("invalid reference") ||
    msg.includes("invalid ref key") ||
    msg.includes("reference key is invalid") ||
    msg.includes("referencekey is invalid") ||
    msg.includes("invalid referencekey")
  );
};

const extractProviderReferenceKey = (payload) => {
  const fields = extractProviderEkycFields(payload);
  if (fields.referenceKey) return fields.referenceKey;
  return (
    payload?.referenceKey ||
    payload?.reference_key ||
    payload?.refKey ||
    payload?.data?.referenceKey ||
    payload?.data?.reference_key ||
    payload?.data?.refKey ||
    null
  );
};

/* ==============================
   Get Retailer KYC Details Controller
============================== */

const getRetailerKycDetailsController = async (req, res) => {
  try {
    const { retailerId } = req.params;

    console.log("Fetching KYC details for retailer:", retailerId);

    const kycDetails = await getRetailerKycDetails(retailerId);

    return res.status(200).json(
      ApiResponse.success(
        kycDetails,
        "Retailer KYC details fetched successfully"
      )
    );
  } catch (error) {
    console.log("Error fetching KYC details:", error.message);

    return res
      .status(error.statusCode || 500)
      .json(
        ApiResponse.error(
          error.message || "Failed to fetch KYC details"
        )
      );
  }
};

const doEkycController = async (req, res) => {
  const { outlet_id, userId: bodyUserId } = req.body;
  const userId = bodyUserId || req.user?.userId || req.user?._id || req.user?.id;

  try {
    if (!outlet_id) {
      return res.status(400).json(
        ApiResponse.error("outlet_id is required", null, null, 400)
      );
    }

    const payload = {
      outlet_id,
    };

    const result = await doEkyc(payload);
    console.log("-------------result", result);

    // Determine eKYC status, action, referenceKey, and pidOptionWadh from provider response
    const fields = extractProviderEkycFields(result);
    const providerStatus = String(
      result?.status || result?.data?.status || fields.status || ""
    ).trim().toUpperCase();
    const providerAction = normalizeAction(fields.action);
    const kycRequired = isKycRequired(result);
    const referenceKey = fields.referenceKey;
    const pidOptionWadh = fields.pidOptionWadh;

    const isNoActionRequired =
      providerAction === "NO-ACTION-REQUIRED" ||
      fields.innerStatus.toUpperCase() === "APPROVED";

    const isActionRequired =
      !isNoActionRequired &&
      (providerAction === "ACTION-REQUIRED" || kycRequired);

    if (isNoActionRequired) {
      const saved = await persistAepsEkycState({
        userId,
        outletId: outlet_id,
        referenceKey,
        pidOptionWadh,
        eKYCStatus: "COMPLETED",
        eKYCRejectionReason: null,
      });

      return res.status(200).json(
        ApiResponse.success(
          {
            provider: result,
            status: "NO-ACTION-REQUIRED",
            statusCode: 200,
            message: "NO-ACTION-REQUIRED",
            referenceKey: referenceKey || saved?.referenceKey || null,
            pidOptionWadh: pidOptionWadh || saved?.pidOptionWadh || null,
            ekyc: saved,
            eKYCStatus: "COMPLETED",
          },
          "NO-ACTION-REQUIRED",
          null,
          200
        )
      );
    }

    if (isActionRequired) {
      if (!referenceKey) {
        const gatewayMsg =
          result?.msg ||
          result?.message ||
          result?.data?.msg ||
          result?.data?.message ||
          "referenceKey not found in provider response";
        return res.status(400).json(
          ApiResponse.error(gatewayMsg, result || null, null, 400)
        );
      }

      const saved = await persistAepsEkycState({
        userId,
        outletId: outlet_id,
        referenceKey,
        pidOptionWadh,
        eKYCStatus: "ACTION_REQUIRED",
        eKYCRejectionReason: null,
      });

      return res.status(200).json(
        ApiResponse.success(
          {
            provider: result,
            status: "ACTION-REQUIRED",
            statusCode: 200,
            message: "ACTION-REQUIRED",
            referenceKey,
            pidOptionWadh,
            ekyc: saved,
            kycRequired: true,
            eKYCStatus: "ACTION_REQUIRED",
          },
          "ACTION-REQUIRED",
          null,
          200
        )
      );
    }

    if (providerStatus === "FAILED" || providerStatus === "REJECTED" || providerStatus === "ERROR") {
      const rejectionReason =
        result?.msg ||
        result?.message ||
        result?.data?.msg ||
        result?.data?.message ||
        "eKYC verification failed";

      await persistAepsEkycState({
        userId,
        outletId: outlet_id,
        referenceKey,
        pidOptionWadh,
        eKYCStatus: "FAILED",
        eKYCRejectionReason: rejectionReason,
      });

      return res.status(400).json(
        ApiResponse.error(
          rejectionReason,
          {
            provider: result,
            status: "FAILED",
            statusCode: 400,
            message: rejectionReason,
            referenceKey: referenceKey || null,
            pidOptionWadh: pidOptionWadh || null,
            kycRequired: false,
            eKYCStatus: "FAILED",
          },
          null,
          400
        )
      );
    }

    if (providerStatus === "COMPLETED" || providerStatus === "SUCCESS") {
      const saved = await persistAepsEkycState({
        userId,
        outletId: outlet_id,
        referenceKey,
        pidOptionWadh,
        eKYCStatus: "COMPLETED",
        eKYCRejectionReason: null,
      });

      return res.status(200).json(
        ApiResponse.success(
          {
            provider: result,
            status: "COMPLETED",
            statusCode: 200,
            message: result?.msg || result?.message || "eKYC completed successfully",
            referenceKey: referenceKey || saved?.referenceKey || null,
            pidOptionWadh: pidOptionWadh || saved?.pidOptionWadh || null,
            ekyc: saved,
            kycRequired: false,
            eKYCStatus: "COMPLETED",
          },
          result?.msg || result?.message || "eKYC completed successfully",
          null,
          200
        )
      );
    }

    // Default fallback
    const saved = await persistAepsEkycState({
      userId,
      outletId: outlet_id,
      referenceKey,
      pidOptionWadh,
    });

    return res.status(200).json(
      ApiResponse.success(
        {
          provider: result,
          status: "SUCCESS",
          statusCode: 200,
          message: "eKYC status checked successfully",
          referenceKey: referenceKey || saved?.referenceKey || null,
          pidOptionWadh: pidOptionWadh || saved?.pidOptionWadh || null,
          ekyc: saved,
          kycRequired: false,
          eKYCStatus: saved?.eKYCStatus || "PENDING",
        },
        "eKYC status checked successfully",
        null,
        200
      )
    );
  } catch (error) {
    console.log("Error checking eKYC status:", error?.message);

    const providerData = error?.providerData || error?.response?.data;
    let actualMessage =
      error?.message ||
      providerData?.msg ||
      providerData?.message ||
      providerData?.details?.msg ||
      providerData?.details?.message;

    if (typeof actualMessage === "object" && actualMessage !== null) {
      try {
        actualMessage = Object.values(actualMessage).flat().filter(Boolean).join(", ");
      } catch {
        actualMessage = JSON.stringify(actualMessage);
      }
    }

    if (!actualMessage || String(actualMessage).toLowerCase().startsWith("request failed with status code")) {
      actualMessage =
        providerData?.msg ||
        providerData?.message ||
        providerData?.error ||
        "Failed to check eKYC status at bank gateway";
    }

    const fields = extractProviderEkycFields(providerData || error);
    const providerAction = normalizeAction(fields.action);
    const providerTxnStatus = String(fields.innerStatus || fields.status || "")
      .trim()
      .toUpperCase();

    // Provider sometimes returns "already completed" as an error payload
    // (status FAILED wrapper with action NO-ACTION-REQUIRED / status APPROVED
    // nested inside). Treat it as a successful completion and persist referenceKey if present.
    if (
      providerAction === "NO-ACTION-REQUIRED" ||
      providerTxnStatus === "APPROVED"
    ) {
      const saved = await persistAepsEkycState({
        userId,
        outletId: outlet_id,
        referenceKey: fields.referenceKey,
        pidOptionWadh: fields.pidOptionWadh,
        eKYCStatus: "COMPLETED",
        eKYCRejectionReason: null,
      });

      return res.status(200).json(
        ApiResponse.success(
          {
            provider: providerData,
            status: "NO-ACTION-REQUIRED",
            statusCode: 200,
            message: String(actualMessage),
            referenceKey: fields.referenceKey || saved?.referenceKey || null,
            pidOptionWadh: fields.pidOptionWadh || saved?.pidOptionWadh || null,
            ekyc: saved,
            kycRequired: false,
            eKYCStatus: "COMPLETED",
          },
          String(actualMessage),
          null,
          200
        )
      );
    }

    // Even when check-ekyc fails (e.g. "Outlet not yet registered with bank" or
    // ACTION-REQUIRED wrapped as error), persist any returned referenceKey/pidOptionWadh.
    if (fields.referenceKey || fields.pidOptionWadh) {
      await persistAepsEkycState({
        userId,
        outletId: outlet_id,
        referenceKey: fields.referenceKey,
        pidOptionWadh: fields.pidOptionWadh,
      });
    }

    const rawStatus = Number(error?.statusCode || error?.response?.status || providerData?.statusCode || providerData?.code);
    const resolvedStatus = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 400;

    return res.status(resolvedStatus).json(
      ApiResponse.error(
        String(actualMessage),
        providerData || null,
        null,
        resolvedStatus
      )
    );
  }
};

const biometricFields = [
  "outlet_id",
  "referenceKey",
  "latitude",
  "longitude",
  "dc",
  "ci",
  "hmac",
  "mc",
  "dpId",
  "PidDatatype",
  "Piddata",
  "rdsId",
  "rdsVer",
  "sessionKey",
  "mi",
  "errInfo",
  "errCode",
  "fCount",
  "fType",
  "iCount",
  "iType",
  "pCount",
  "pType",
  "srno",
  "qScore",
  "nmPoints",
  "sysid",
  "ts"
];

const pickFields = (body, fields) =>
  Object.fromEntries(fields.map((field) => [field, body?.[field]]));

const biometricDefaults = {
  fCount: "1",
  fType: "2",
  iCount: "0",
  iType: "0",
  pCount: "0",
  pType: "0",
};

const withBiometricDefaults = (payload) => {
  const next = { ...payload };

  for (const [key, fallback] of Object.entries(biometricDefaults)) {
    if (next[key] == null || String(next[key]).trim() === "") {
      next[key] = fallback;
    }
  }

  return {
    ...next,
    i_count: next.iCount,
    i_type: next.iType,
    f_count: next.fCount,
    f_type: next.fType,
    p_count: next.pCount,
    p_type: next.pType,
  };
};

const doBioEkycController = asyncHandler(async (req, res) => {
  const userId = req.body.userId || req.user?.userId || req.user?._id || req.user?.id;

  if (!userId) {
    return res.status(401).json(
      ApiResponse.error("User ID is required to perform biometric eKYC")
    );
  }

  const rawInputRefKey =
    req.body.referenceKey ||
    req.body.referencekey ||
    req.body.ReferenceKey ||
    req.body.reference_key ||
    req.body.refKey;

  const inputRefKey = await resolveAepsReferenceKey({
    userId,
    outletId: req.body.outlet_id,
    providedReferenceKey: rawInputRefKey,
  });

  const rawBiometric = pickFields(req.body, biometricFields);
  if (inputRefKey && !rawBiometric.referenceKey) {
    rawBiometric.referenceKey = inputRefKey;
  }

  const payload = withBiometricDefaults(rawBiometric);
  if (inputRefKey) {
    payload.referenceKey = inputRefKey;
    payload.referencekey = inputRefKey;
  }

  console.log("========== DO BIO EKYC PAYLOAD ==========");
  console.log("payload:", payload);
  console.log("=======================================");

  const readProviderMessage = (error) => {
    const providerData = error?.providerData || error?.response?.data;
    let actualMessage =
      error?.message ||
      providerData?.msg ||
      providerData?.message ||
      providerData?.details?.msg ||
      providerData?.details?.message;

    if (typeof actualMessage === "object" && actualMessage !== null) {
      try {
        actualMessage = Object.values(actualMessage).flat().filter(Boolean).join(", ");
      } catch {
        actualMessage = JSON.stringify(actualMessage);
      }
    }

    return {
      providerData,
      actualMessage,
      lowerMessage: typeof actualMessage === "string" ? actualMessage.toLowerCase() : "",
    };
  };

  const isInvalidReferenceKeyMessage = (lowerMessage) =>
    lowerMessage.includes("invalid reference") ||
    lowerMessage.includes("invalid ref key") ||
    lowerMessage.includes("reference key is invalid") ||
    lowerMessage.includes("referencekey is invalid") ||
    lowerMessage.includes("invalid referencekey");

  let result;
  let workingRefKey = inputRefKey;
  try {
    result = await doBioEkyc(payload);
  } catch (firstError) {
    console.log("doBioEkyc error:", firstError);

    const firstParsed = readProviderMessage(firstError);
    let error = firstError;
    let providerData = firstParsed.providerData;
    let actualMessage = firstParsed.actualMessage;
    let lowerMessage = firstParsed.lowerMessage;

    // Stale session keys are common after "activation pending". Refresh once and retry.
    if (isInvalidReferenceKeyMessage(lowerMessage)) {
      console.log("[doBioEkyc] Invalid reference key — forcing fresh key from doEkyc and retrying once");
      const freshKey = await resolveAepsReferenceKey({
        userId,
        outletId: req.body.outlet_id,
        providedReferenceKey: null,
        forceRefresh: true,
      });

      if (freshKey && freshKey !== workingRefKey) {
        workingRefKey = freshKey;
        payload.referenceKey = freshKey;
        payload.referencekey = freshKey;
        console.log("[doBioEkyc] Retrying with refreshed referenceKey:", freshKey);
        try {
          result = await doBioEkyc(payload);
          error = null;
        } catch (retryError) {
          console.log("doBioEkyc retry error:", retryError);
          error = retryError;
          const retryParsed = readProviderMessage(retryError);
          providerData = retryParsed.providerData;
          actualMessage = retryParsed.actualMessage;
          lowerMessage = retryParsed.lowerMessage;
        }
      }
    }

    if (error) {
      const errFields = extractProviderEkycFields(providerData || error);
      const effectiveRefKey = errFields.referenceKey || workingRefKey;
      const effectiveWadh = errFields.pidOptionWadh || payload.pidOptionWadh;
      const errAction = normalizeAction(errFields.action);
      const errInnerStatus = String(errFields.innerStatus || errFields.status || "").trim().toUpperCase();

      if (
        errAction === "NO-ACTION-REQUIRED" ||
        errInnerStatus === "APPROVED" ||
        lowerMessage.includes("already completed") ||
        lowerMessage.includes("no action required")
      ) {
        const saved = await persistAepsEkycState({
          userId,
          outletId: payload.outlet_id,
          referenceKey: effectiveRefKey,
          pidOptionWadh: effectiveWadh,
          eKYCStatus: "COMPLETED",
          eKYCRejectionReason: null,
        });

        return res.status(200).json(
          ApiResponse.success(
            {
              provider: providerData,
              ekyc: saved,
              referenceKey: effectiveRefKey || saved?.referenceKey || null,
            },
            "Biometric eKYC completed successfully"
          )
        );
      }

      // Check if error is about AEPS activation pending
      if (
        lowerMessage.includes("aeps activation pending") ||
        lowerMessage.includes("activation is pending") ||
        lowerMessage.includes("pending at the bank") ||
        lowerMessage.includes("pending from the bank")
      ) {
        await persistAepsEkycState({
          userId,
          outletId: payload.outlet_id,
          referenceKey: effectiveRefKey,
          pidOptionWadh: effectiveWadh,
          eKYCStatus: "PENDING",
          eKYCRejectionReason: actualMessage,
        });

        return res.status(400).json(
          ApiResponse.error(
            "AEPS activation is pending from the bank",
            {
              provider: providerData,
              status: "PENDING",
              eKYCStatus: "PENDING",
              referenceKey: effectiveRefKey || null,
            },
            null,
            400
          )
        );
      }

      if (effectiveRefKey || effectiveWadh) {
        await persistAepsEkycState({
          userId,
          outletId: payload.outlet_id,
          referenceKey: effectiveRefKey,
          pidOptionWadh: effectiveWadh,
        });
      }

      throw error;
    }
  }

  console.log("====================================result", result);

  // Extract referenceKey and pidOptionWadh from the provider response
  const fields = extractProviderEkycFields(result);
  const referenceKey =
    fields.referenceKey ||
    payload.referenceKey ||
    workingRefKey ||
    inputRefKey;
  const pidOptionWadh =
    fields.pidOptionWadh ||
    payload.pidOptionWadh;

  if (!referenceKey) {
    return res.status(400).json(
      ApiResponse.error("referenceKey not found in provider response or request")
    );
  }

  const saved = await persistAepsEkycState({
    userId,
    outletId: payload.outlet_id,
    referenceKey,
    pidOptionWadh,
    eKYCStatus: "COMPLETED",
    eKYCRejectionReason: null,
  });

  return res.status(200).json(
    ApiResponse.success(
      {
        provider: result,
        ekyc: saved,
      },
      "Biometric eKYC completed successfully"
    )
  );
});

const verifyTfaController = async (req, res) => {
  try {
    const { actcode, aadhaar } = req.body;

    // Step 1: Check whether actcode is provided
    if (!actcode) {
      return res.status(400).json(
        ApiResponse.error("actcode is required")
      );
    }

    // Step 2: Check whether Aadhaar is provided
    if (!aadhaar) {
      return res.status(400).json(
        ApiResponse.error("aadhaar is required")
      );
    }

    // Step 3: Check whether TFA login is required
    if (actcode !== "LOGINREQUIRED") {
      return res.status(200).json(
        ApiResponse.success(
          {
            actcode,
            tfaRequired: false,
            verified: false,
          },
          "TFA verification is not required"
        )
      );
    }

    // Step 4: Prepare the existing biometric payload
    const payload = pickFields(req.body, [
      ...biometricFields,
      "aadhaar",
      "ts",
    ]);

    const tfaUserId = req.user?.userId || req.user?._id || req.user?.id;
    if (!payload.referenceKey) {
      const resolvedRefKey = await resolveAepsReferenceKey({
        userId: tfaUserId,
        outletId: payload.outlet_id,
        providedReferenceKey: payload.referenceKey,
      });
      if (resolvedRefKey) {
        payload.referenceKey = resolvedRefKey;
      }
    }

    // Step 5: Verify TFA only when actcode is LOGINREQUIRED
    // Log every provider attempt (payload + response) for the admin TFA logs page.
    const tfaUserIdForLog = req.user?.userId || req.user?._id || req.user?.id || null;
    let tfaResult;
    try {
      tfaResult = await verifyTfa(payload);
    } catch (tfaErr) {
      await TfaLog.create({
        user: tfaUserIdForLog,
        mobile: req.user?.mobile || "",
        fullName: req.user?.fullName || req.user?.name || "",
        outletId: payload.outlet_id || "",
        actcode,
        aadhaar: aadhaar ? `•••• •••• ${String(aadhaar).slice(-4)}` : "",
        status: "failed",
        message: tfaErr?.response?.data?.message || tfaErr?.message || "Provider error",
        requestPayload: payload,
        providerResponse: tfaErr?.response?.data || tfaErr?.data || null,
        deviceName: req.body?.deviceName || "",
        deviceMaker: payload.mi || "",
        rdsId: payload.rdsId || "",
        dpId: payload.dpId || "",
        srno: payload.srno || "",
        ci: payload.ci || "",
      }).catch((logErr) => console.error("[TFA] Failed to save TFA error log:", logErr?.message));
      throw tfaErr;
    }

    const tfaResultData = tfaResult?.data || tfaResult || {};
    const tfaFailed =
      tfaResult?.success === false ||
      String(tfaResultData?.status || "").toUpperCase() === "FAILED" ||
      String(tfaResultData?.status || "").toUpperCase() === "ERROR";

    await TfaLog.create({
      user: tfaUserIdForLog,
      mobile: req.user?.mobile || "",
      fullName: req.user?.fullName || req.user?.name || "",
      outletId: payload.outlet_id || "",
      actcode,
      aadhaar: aadhaar ? `•••• •••• ${String(aadhaar).slice(-4)}` : "",
      status: tfaFailed ? "failed" : "success",
      message:
        (typeof tfaResultData?.msg === "string" && tfaResultData.msg) ||
        (typeof tfaResultData?.message === "string" && tfaResultData.message) ||
        (tfaFailed ? "TFA verification failed" : "TFA verified successfully"),
      requestPayload: payload,
      providerResponse: tfaResult || null,
      deviceName: req.body?.deviceName || "",
      deviceMaker: payload.mi || "",
      rdsId: payload.rdsId || "",
      dpId: payload.dpId || "",
      srno: payload.srno || "",
      ci: payload.ci || "",
    }).catch((logErr) => console.error("[TFA] Failed to save TFA log:", logErr?.message));

    const result = tfaResult;

    // Step 6: Deduct ₹1 from retailer wallet after successful TFA verification
    const userId = req.user?.userId || req.user?._id || req.user?.id;
    console.log("===== TFA VERIFICATION WALLET DEDUCTION START =====");
    console.log("User ID:", userId);
    console.log("Auth User:", req.user);

    if (userId) {
      try {
        console.log("Step 1: Checking wallet balance...");
        // Verify wallet has sufficient balance (at least ₹1)
        const walletCheck = await verifyWalletBalance(userId, 1);
        console.log("Wallet check passed:", walletCheck);

        console.log("Step 2: Processing wallet transaction...");
        // Process wallet transaction - debit ₹1 for TFA verification
        const walletTxn = await processServiceWalletTransaction({
          userId,
          type: "debit",
          amount: 1,
          service: "AEPS",
          transactionId: generate15CharTxnId("TFA"),
          description: "Daily 2FA Authentication Fee",
          status: "success",
        });
        console.log("Wallet transaction successful:", walletTxn);

        console.log("Step 3: Getting updated wallet balance...");
        // Get updated wallet balance
        const walletData = await getUserWalletBalance(userId);
        console.log("Updated wallet data:", walletData);

        console.log("===== TFA VERIFICATION WALLET DEDUCTION SUCCESS =====");

        return res.status(200).json(
          ApiResponse.success(
            {
              ...result,
              wallet: walletData,
              transaction: walletTxn.transaction,
            },
            "TFA verified successfully"
          )
        );
      } catch (walletError) {
        console.error("===== TFA VERIFICATION WALLET DEDUCTION FAILED =====");
        console.error("Error details:", walletError);
        console.error("Error message:", walletError.message);
        console.error("Error statusCode:", walletError.statusCode);
        console.error("Error stack:", walletError.stack);
        console.error("=====================================================");

        // Return TFA success even if wallet deduction fails (non-critical)
        return res.status(200).json(
          ApiResponse.success(
            result,
            "TFA verified successfully (wallet deduction skipped)"
          )
        );
      }
    }

    return res.status(200).json(
      ApiResponse.success(
        result,
        "TFA verified successfully"
      )
    );
  } catch (error) {
    return res
      .status(error.statusCode || error.response?.status || 500)
      .json(
        ApiResponse.error(
          error.response?.data?.message ||
          error.message ||
          "Failed to verify TFA"
        )
      );
  }
};

const loginStatusController = async (req, res) => {
  try {
    const result = await checkLoginStatus({
      userId: req.user?.userId,
      outletId: req.user?.outlet_id || req.user?.outletId || req.user?.outletid || req.body?.outlet_id,
    });

    return res.status(200).json(
      ApiResponse.success(result, "Login status fetched successfully")
    );
  } catch (error) {
    return res
      .status(error.statusCode || error.response?.status || 500)
      .json(
        ApiResponse.error(
          error.response?.data?.message ||
          error.message ||
          "Failed to fetch login status"
        )
      );
  }
};

const toMessageText = (value) => {
  if (!value) return "";
  if (typeof value === "object") {
    try {
      return Object.values(value).flat().filter(Boolean).join(", ");
    } catch {
      return JSON.stringify(value);
    }
  }
  return String(value).trim();
};

const isBalanceEnquiryFailed = (result) => {
  if (!result || typeof result !== "object") return false;
  const message = toMessageText(result.msg || result.message || result.data?.msg || result.data?.message).toLowerCase();
  if (message.includes("transaction successful") || message === "success" || message === "successful") {
    return false;
  }
  const status = String(result.status || result.data?.status || "").toUpperCase();
  return (
    result.success === false ||
    result.data?.success === false ||
    ["FAILED", "FAILURE", "ERROR", "FAIL"].includes(status)
  );
};

// Balance enquiry moves no money, so it is logged with amount 0 and an
// unchanged wallet balance purely for transaction history.
const recordBalanceEnquiryTransaction = async ({
  userId,
  status,
  aadhaar,
  mobile,
  bankiin,
  bankName,
  failureReason = null,
  providerResponse = null,
}) => {
  if (!userId) return;
  try {
    const wallet = await Wallet.findOne({ user: userId }).select("_id balance").lean();
    if (!wallet) return;

    const provider = providerResponse?.details || providerResponse || {};
    const providerBank = String(provider.name || provider.bankName || provider.data?.name || "").trim();
    const iin = String(bankiin || "").trim();
    const resolvedBank =
      String(bankName || "").trim() ||
      (providerBank && !/^\d{4,}$/.test(providerBank) ? providerBank : "") ||
      AEPS_BANKS.find((bank) => String(bank.iin) === iin)?.name ||
      iin;
    const aadharMasked = aadhaar ? `•••• •••• ${String(aadhaar).slice(-4)}` : "";
    const balance = Number(wallet.balance || 0);
    const providerTxnId = provider.txnid || provider.data?.txnid || provider.transactionId || null;
    const utr = provider.rrn || provider.bankrrn || provider.data?.rrn || null;
    const reason = status === "failed" ? toMessageText(failureReason) || "Provider error" : null;

    const description =
      `AEPS Balance Enquiry${resolvedBank ? ` from ${resolvedBank}` : ""}` +
      `${aadharMasked ? ` (${aadharMasked})` : ""}` +
      (reason ? ` - Failed: ${reason}` : "");

    await Transaction.create({
      wallet: wallet._id,
      type: "credit",
      amount: 0,
      balanceBefore: balance,
      balanceAfter: balance,
      service: "AEPS",
      transactionId: generate15CharTxnId("BEQ"),
      providerTxnId: providerTxnId ? String(providerTxnId) : null,
      providerStatus: provider.status ? String(provider.status).toUpperCase() : null,
      providerInitResponse: providerResponse || null,
      utr: utr ? String(utr) : null,
      status,
      failureReason: reason,
      description,
      payee: {
        mobile: mobile ? String(mobile) : undefined,
        bankName: resolvedBank || undefined,
        aadharNumber: aadharMasked || undefined,
      },
    });
  } catch (recErr) {
    console.error("[AEPS] Balance enquiry history record error:", recErr?.message || recErr);
  }
};

const lookupCustomerMobileController = asyncHandler(async (req, res) => {
  const retailerId = req.user?.userId || req.user?._id || req.user?.id;
  const result = await lookupAepsCustomerMobile({
    retailerId,
    aadhaar: req.body?.aadhaar,
  });

  return res.status(200).json(
    ApiResponse.success(
      result,
      result.found
        ? "Customer mobile fetched successfully"
        : "No saved mobile found for this Aadhaar"
    )
  );
});

const balanceEnquiryController = async (req, res) => {
  let resolvedBankName = "";
  let resolvedBankiin = req.body?.bankiin;
  try {
    const {
      outlet_id,
      referenceKey,
      latitude,
      longitude,
      aadhaar,
      mobile,
      bankiin: rawBankiin,
      bankMasterId,
      ts,
      // Biometric fields
      dc,
      ci,
      hmac,
      mc,
      dpId,
      PidDatatype,
      Piddata,
      rdsId,
      rdsVer,
      sessionKey,
      mi,
      errInfo,
      errCode,
      fCount,
      fType,
      iCount,
      iType,
      pCount,
      pType,
      qScore,
      nmPoints,
      srno,
      sysid,

    } = req.body;

    // ── Bank Master resolution ──────────────────────────────────────────────
    // Prefer bankMasterId resolution (validates isActive + aeps.enabled).
    // Fall back to raw bankiin for older clients or manual overrides.
    let bankiin = rawBankiin;
    if (bankMasterId) {
      const bmBank = await resolveBankForAeps(String(bankMasterId));
      bankiin = bmBank.iin;
      resolvedBankiin = bankiin;
      resolvedBankName = bmBank.bankName || "";
      console.log(`[AEPS BalanceEnquiry] Resolved bankiin=${bankiin} from BankMaster ${bankMasterId}`);
    }
    // ───────────────────────────────────────────────────────────────────────

    const userId = req.user?.userId || req.user?._id || req.user?.id || req.body?.userId;
    rememberAepsCustomerFromRequest(req);
    const resolvedReferenceKey = await resolveAepsReferenceKey({
      userId,
      outletId: outlet_id,
      providedReferenceKey: referenceKey,
    });

    // Prepare payload for provider API
    const payload = {
      outlet_id,
      ...(resolvedReferenceKey ? { referenceKey: resolvedReferenceKey } : {}),
      latitude,
      longitude,
      aadhaar,
      mobile,
      bankiin,
      ts,
      // Include biometric fields if provided
      ...(dc && { dc }),
      ...(ci && { ci }),
      ...(hmac && { hmac }),
      ...(mc && { mc }),
      ...(dpId && { dpId }),
      ...(PidDatatype && { PidDatatype }),
      ...(Piddata && { Piddata }),
      ...(rdsId && { rdsId }),
      ...(rdsVer && { rdsVer }),
      ...(sessionKey && { sessionKey }),
      ...(mi && { mi }),
      ...(errInfo && { errInfo }),
      ...(errCode && { errCode }),
      ...(fCount && { fCount }),
      ...(fType && { fType }),
      ...(iCount && { iCount }),
      ...(iType && { iType }),
      ...(pCount && { pCount }),
      ...(pType && { pType }),
      ...(qScore && { qScore }),
      ...(nmPoints && { nmPoints }),
      ...(srno && { srno }),
      ...(sysid && { sysid }),
    };

    console.log("Balance Enquiry Payload:", payload);

    // Call provider API
    const result = await balanceEnquiry(payload);

    console.log("Balance Enquiry Response:", result);

    const failed = isBalanceEnquiryFailed(result);
    await recordBalanceEnquiryTransaction({
      userId,
      status: failed ? "failed" : "success",
      aadhaar,
      mobile,
      bankiin,
      bankName: resolvedBankName,
      failureReason: failed
        ? result?.msg || result?.message || result?.data?.msg || result?.data?.message
        : null,
      providerResponse: result || null,
    });

    return res.status(200).json(
      ApiResponse.success(
        result,
        "Balance enquiry completed successfully"
      )
    );
  } catch (error) {
    console.error("Balance Enquiry Error:", error);

    const parsedError = readAepsProviderMessage(error);
    await recordBalanceEnquiryTransaction({
      userId: req.user?.userId || req.user?._id || req.user?.id || req.body?.userId,
      status: "failed",
      aadhaar: req.body?.aadhaar,
      mobile: req.body?.mobile,
      bankiin: resolvedBankiin,
      bankName: resolvedBankName,
      failureReason: parsedError.actualMessage || "Failed to complete balance enquiry",
      providerResponse: parsedError.providerData || null,
    });

    return res
      .status(error.statusCode || error.response?.status || 500)
      .json(
        ApiResponse.error(
          error.response?.data?.message ||
          error.message ||
          "Failed to complete balance enquiry",
          error.response?.data || error.providerData || null,
          null,
          error.statusCode || error.response?.status || 500
        )
      );
  }
};

const miniStatementController = async (req, res) => {
  try {
    const {
      outlet_id,
      referenceKey,
      latitude,
      longitude,
      aadhaar,
      mobile,
      bankiin: rawBankiin,
      bankMasterId,
      ts,
      // Biometric fields
      dc,
      ci,
      hmac,
      mc,
      dpId,
      PidDatatype,
      Piddata,
      rdsId,
      rdsVer,
      sessionKey,
      mi,
      errInfo,
      errCode,
      fCount,
      fType,
      iCount,
      iType,
      pCount,
      pType,
      qScore,
      nmPoints,
      srno,
      sysid,

    } = req.body;

    // ── Bank Master resolution ──────────────────────────────────────────────
    let bankiin = rawBankiin;
    if (bankMasterId) {
      const bmBank = await resolveBankForAeps(String(bankMasterId));
      bankiin = bmBank.iin;
      console.log(`[AEPS MiniStatement] Resolved bankiin=${bankiin} from BankMaster ${bankMasterId}`);
    }
    // ───────────────────────────────────────────────────────────────────────

    const userId = req.user?.userId || req.user?._id || req.user?.id || req.body?.userId;
    rememberAepsCustomerFromRequest(req);
    const resolvedReferenceKey = await resolveAepsReferenceKey({
      userId,
      outletId: outlet_id,
      providedReferenceKey: referenceKey,
    });

    // Prepare payload for provider API
    const payload = {
      outlet_id,
      ...(resolvedReferenceKey ? { referenceKey: resolvedReferenceKey } : {}),
      latitude,
      longitude,
      aadhaar,
      mobile,
      bankiin,
      ts,
      // Include biometric fields if provided
      ...(dc && { dc }),
      ...(ci && { ci }),
      ...(hmac && { hmac }),
      ...(mc && { mc }),
      ...(dpId && { dpId }),
      ...(PidDatatype && { PidDatatype }),
      ...(Piddata && { Piddata }),
      ...(rdsId && { rdsId }),
      ...(rdsVer && { rdsVer }),
      ...(sessionKey && { sessionKey }),
      ...(mi && { mi }),
      ...(errInfo && { errInfo }),
      ...(errCode && { errCode }),
      ...(fCount && { fCount }),
      ...(fType && { fType }),
      ...(iCount && { iCount }),
      ...(iType && { iType }),
      ...(pCount && { pCount }),
      ...(pType && { pType }),
      ...(qScore && { qScore }),
      ...(nmPoints && { nmPoints }),
      ...(srno && { srno }),
      ...(sysid && { sysid }),
    };

    console.log("===== MINI STATEMENT START =====");
    console.log("Mini Statement Payload:", payload);

    // Call provider API
    const result = await miniStatement(payload);

    console.log("Mini Statement Response:", result);
    console.log("Mini Statement Successful");

    // Step: Credit plan-configured cashback from the user's active subscription
    // (or default plan fallback) after a successful mini statement.
    console.log("===== MINI STATEMENT WALLET CREDIT START =====");
    console.log("User ID:", userId);

    let walletData = null;
    let walletTxn = null;
    let cashbackInfo = {
      credited: false,
      amount: 0,
      planId: null,
      planName: null,
      reason: userId ? "pending" : "user_missing",
      transactionId: null,
      walletBalance: null,
    };

    if (userId) {
      try {
        console.log("Step 1: Resolving Mini Statement cashback from active/default plan...");
        const pricing = await calculateTransactionPricing({
          userId,
          service: "AEPS",
          category: "Mini Statement",
          amount: 0,
        });

        cashbackInfo.planId = pricing?.planId || null;
        cashbackInfo.planName = pricing?.planName || null;

        const cashbackAmount = Math.max(
          0,
          Math.round(Number(pricing?.retailerNetCommission ?? pricing?.retailerCommission ?? 0) * 100) / 100
        );
        cashbackInfo.amount = cashbackAmount;

        if (cashbackAmount <= 0) {
          cashbackInfo.reason = "not_configured";
          console.log(
            `No Mini Statement cashback configured for plan '${pricing?.planName || "None"}', skipping wallet credit`
          );
        } else {
          // Get retailer's / distributor's wallet (same Wallet model keyed by user)
          const wallet = await Wallet.findOne({ user: userId });
          if (!wallet) {
            cashbackInfo.reason = "wallet_missing";
            console.log("Wallet not found for user, skipping cashback");
          } else {
            // Check if cashback already given today for this customer
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            const tomorrow = new Date(today);
            tomorrow.setDate(tomorrow.getDate() + 1);

            const customerFilter = mobile
              ? { "payee.mobile": mobile }
              : aadhaar
              ? { "payee.aadharNumber": aadhaar }
              : null;

            const existingCashback = customerFilter
              ? await Transaction.findOne({
                  wallet: wallet._id,
                  type: "credit",
                  service: "AEPS",
                  status: "success",
                  description: "Mini Statement Service Credit",
                  ...customerFilter,
                  createdAt: {
                    $gte: today,
                    $lt: tomorrow,
                  },
                })
              : null;

            if (existingCashback) {
              cashbackInfo.reason = "already_credited_today";
              cashbackInfo.transactionId = existingCashback.transactionId || null;
              console.log("Cashback already given today for this customer. Skipping cashback.");
              console.log("Existing cashback transaction:", existingCashback.transactionId);
            } else {
              console.log(
                `Step 2: Processing wallet credit of ₹${cashbackAmount.toFixed(2)} from plan '${pricing.planName}'...`
              );
              walletTxn = await processServiceWalletTransaction({
                userId,
                type: "credit",
                amount: cashbackAmount,
                service: "AEPS",
                transactionId: generate15CharTxnId("MST"),
                description: "Mini Statement Service Credit",
                status: "success",
                commissionEarned: cashbackAmount,
                charges: 0,
                netCreditOverride: cashbackAmount,
                distributorCommission: pricing.distributorNetCommission ?? pricing.distributorCommission,
                distributorId: pricing.distributorId,
                commissionBreakdown: pricing.commissionBreakdown,
                payee: {
                  mobile: mobile,
                  aadharNumber: aadhaar,
                },
              });
              console.log("Wallet credit transaction successful:", walletTxn);

              console.log("Step 3: Getting updated wallet balance...");
              walletData = await getUserWalletBalance(userId);
              console.log("Updated wallet data:", walletData);

              cashbackInfo = {
                credited: true,
                amount: cashbackAmount,
                planId: pricing?.planId || null,
                planName: pricing?.planName || null,
                reason: null,
                transactionId: walletTxn?.transaction?.transactionId || null,
                walletBalance:
                  walletData?.availableBalance ??
                  walletData?.balance ??
                  null,
              };

              console.log("Step 4: Sending cashback notification to retailer...");
              sendWalletTransferNotification({
                recipientId: userId,
                type: "WALLET_CREDIT",
                title: "Cashback Received",
                body: `You received ₹${cashbackAmount.toFixed(2)} cashback for Mini Statement service.`,
                data: {
                  service: "AEPS",
                  serviceName: "Mini Statement",
                  amount: String(cashbackAmount),
                  planName: pricing.planName || "",
                  transactionId: walletTxn?.transaction?.transactionId || "",
                },
              }).catch((err) => console.error("Failed to send cashback notification:", err));
              console.log("Cashback notification sent successfully");

              console.log("===== MINI STATEMENT WALLET CREDIT SUCCESS =====");
            }
          }
        }
      } catch (walletError) {
        cashbackInfo.reason = "credit_failed";
        console.error("===== MINI STATEMENT WALLET CREDIT FAILED =====");
        console.error("Error details:", walletError);
        console.error("Error message:", walletError.message);
        console.error("Error statusCode:", walletError.statusCode);
        console.error("Error stack:", walletError.stack);
        console.error("======================================================");
        // Continue with response even if wallet credit fails (non-critical)
      }
    }

    return res.status(200).json(
      ApiResponse.success(
        {
          ...result,
          wallet: walletData,
          transaction: walletTxn?.transaction,
          cashback: cashbackInfo,
        },
        "Mini statement fetched successfully"
      )
    );
  } catch (error) {
    console.error("===== MINI STATEMENT ERROR =====");
    console.error("Mini Statement Error:", error);
    console.error("===============================");

    return res
      .status(error.statusCode || error.response?.status || 500)
      .json(
        ApiResponse.error(
          error.response?.data?.message ||
          error.message ||
          "Failed to fetch mini statement",
          error.response?.data || error.providerData || null,
          null,
          error.statusCode || error.response?.status || 500
        )
      );
  }
};

const cashWithdrawController = async (req, res) => {
  try {
    const {
      outlet_id,
      referenceKey,
      latitude,
      longitude,
      aadhaar,
      mobile,
      bankiin: rawBankiin,
      bankMasterId,
      amount,
      ts,
      // Biometric fields
      dc,
      ci,
      hmac,
      mc,
      dpId,
      PidDatatype,
      Piddata,
      rdsId,
      rdsVer,
      sessionKey,
      mi,
      errInfo,
      errCode,
      fCount,
      fType,
      iCount,
      iType,
      pCount,
      pType,
      qScore,
      nmPoints,
      srno,
      sysid,

    } = req.body;

    // ── Bank Master resolution ──────────────────────────────────────────────
    let bankiin = rawBankiin;
    if (bankMasterId) {
      const bmBank = await resolveBankForAeps(String(bankMasterId));
      bankiin = bmBank.iin;
      console.log(`[AEPS CashWithdraw] Resolved bankiin=${bankiin} from BankMaster ${bankMasterId}`);
    }
    // ───────────────────────────────────────────────────────────────────────

    const userId = req.user?.userId || req.user?._id || req.user?.id || req.body?.userId;
    rememberAepsCustomerFromRequest(req);
    const isHighAmount = Number(amount) > 4000;
    const clientReferenceKey = referenceKey && String(referenceKey).trim()
      ? String(referenceKey).trim()
      : null;

    // Amounts above ₹4,000 must use the OTP session key from txnOtp.
    // Never substitute the merchant eKYC key — that key is a different session.
    let resolvedReferenceKey = clientReferenceKey;
    if (isHighAmount) {
      const otpSession = await getAepsOtpSession({
        userId,
        outletId: outlet_id,
        amount,
      });

      // Prefer the OTP session saved by send-otp. A client-sent eKYC key
      // must not replace it, otherwise the provider rejects the withdrawal.
      if (otpSession?.otpReferenceKey) {
        resolvedReferenceKey = otpSession.otpReferenceKey;
      }

      if (!resolvedReferenceKey) {
        const message = otpSession?.mismatch
          ? "OTP was sent for a different amount. Please request a new OTP and retry the withdrawal."
          : "OTP session reference key is missing. Please request OTP again and retry the withdrawal.";
        logAepsApiError({
          api: "cash-withdraw",
          source: "our",
          req,
          statusCode: 400,
          message,
          extra: {
            outletId: outlet_id,
            amount,
            hasReferenceKey: false,
            highAmount: true,
          },
        });
        return res.status(400).json(
          ApiResponse.error(message, null, null, 400)
        );
      }
    }

    logAepsApiRequest({
      api: "cash-withdraw",
      req,
      extra: {
        outletId: outlet_id,
        amount,
        bankiin,
        hasReferenceKey: Boolean(resolvedReferenceKey),
        highAmount: isHighAmount,
      },
    });

    const txnid = generate15CharTxnId("TXN")
    // Prepare payload for provider API
    const payload = {
      outlet_id,
      ...(resolvedReferenceKey ? { referenceKey: resolvedReferenceKey } : {}),
      txnid,
      latitude,
      longitude,
      aadhaar,
      mobile,
      bankiin,
      amount,
      ts,
      // Include biometric fields if provided
      ...(dc && { dc }),
      ...(ci && { ci }),
      ...(hmac && { hmac }),
      ...(mc && { mc }),
      ...(dpId && { dpId }),
      ...(PidDatatype && { PidDatatype }),
      ...(Piddata && { Piddata }),
      ...(rdsId && { rdsId }),
      ...(rdsVer && { rdsVer }),
      ...(sessionKey && { sessionKey }),
      ...(mi && { mi }),
      ...(errInfo && { errInfo }),
      ...(errCode && { errCode }),
      ...(fCount && { fCount }),
      ...(fType && { fType }),
      ...(iCount && { iCount }),
      ...(iType && { iType }),
      ...(pCount && { pCount }),
      ...(pType && { pType }),
      ...(qScore && { qScore }),
      ...(nmPoints && { nmPoints }),
      ...(srno && { srno }),
      ...(sysid && { sysid }),
    };

    // Call provider API
    const result = await cashWithdraw(payload);

    // Determine provider success based on live gateway response structure
    // Live response: { status: "SUCCESS", msg: "Transaction Successful", txnid: "...", rrn: "...", ... }
    const isSuccess =
      result?.status === "SUCCESS" ||
      result?.msg === "Transaction Successful" ||
      Boolean(result?.txnid);

    const withdrawAmount = Math.round(Number(amount || result?.amount || 0) * 100) / 100;

    // Provider returned a non-success result - record a failed transaction
    // (no balance movement) so it appears in transaction history.
    if (!isSuccess) {
      logAepsApiError({
        api: "cash-withdraw",
        source: "provider",
        req,
        statusCode: 400,
        message: result?.msg || result?.message || result?.status || "Provider error",
        extra: {
          outletId: outlet_id,
          amount: withdrawAmount,
          hasReferenceKey: Boolean(resolvedReferenceKey),
          providerResponse: result || null,
          txnid: result?.txnid || txnid,
        },
      });
    }

    if (!isSuccess && userId && withdrawAmount > 0) {
      try {
        await recordFailedServiceTransaction({
          userId,
          type: "credit",
          amount: withdrawAmount,
          service: "AEPS",
          transactionId: String(result?.txnid || txnid || generate15CharTxnId("TXN")),
          payee: {
            bankName: String(result?.name || bankiin || "Bank").trim(),
            aadharNumber: aadhaar ? `•••• •••• ${String(aadhaar).slice(-4)}` : undefined,
            accountHolderName: result?.name || undefined,
          },
          description: `AEPS Cash Withdrawal of ₹${withdrawAmount.toFixed(2)} - Failed: ${result?.msg || result?.message || result?.status || "Provider error"}`,
          failureReason: result?.msg || result?.message || result?.status || "Provider error",
          providerStatus: result?.status || null,
          providerResponse: result || null,
        });
      } catch (recErr) {
        console.error("[AEPS] Failed-withdrawal record error:", recErr?.message || recErr);
      }
    }

    // Atomically credit retailer wallet & log AEPS transaction history
    if (isSuccess && userId && withdrawAmount > 0) {
      const aepsTxnId = String(result?.txnid || txnid || generate15CharTxnId("TXN"));
      const bankName = String(result?.name || bankiin || "Bank").trim();
      const aadharMasked = aadhaar ? `•••• •••• ${String(aadhaar).slice(-4)}` : "";

      const pricing = await calculateTransactionPricing({
        userId,
        service: "AEPS",
        category: "Cash Withdrawal",
        amount: withdrawAmount,
      });

      try {
        const walletTxn = await processServiceWalletTransaction({
          userId,
          type: "credit",
          amount: withdrawAmount,
          service: "AEPS",
          transactionId: aepsTxnId,
          commissionEarned: pricing.retailerNetCommission ?? pricing.retailerCommission,
          charges: 0,
          distributorCommission: pricing.distributorNetCommission ?? pricing.distributorCommission,
          distributorId: pricing.distributorId,
          commissionBreakdown: pricing.commissionBreakdown,
          payee: {
            bankName,
            aadharNumber: aadharMasked || undefined,
            accountHolderName: result?.name || undefined,
          },
          description: `AEPS Cash Withdrawal of ₹${withdrawAmount.toFixed(2)} from ${bankName}${aadharMasked ? ` (${aadharMasked})` : ""}`,
          status: "success",
          providerResponse: result || null,
        });

        // Send notification about commission earned
        if ((pricing.retailerNetCommission ?? pricing.retailerCommission) > 0) {
          sendWalletTransferNotification({
            recipientId: userId,
            type: "WALLET_CREDIT",
            title: "Commission Earned",
            body: `You earned ₹${(pricing.retailerNetCommission ?? pricing.retailerCommission).toFixed(2)} commission for Cash Withdrawal service.`,
            data: {
              service: "AEPS",
              serviceName: "Cash Withdrawal",
              amount: String(pricing.retailerNetCommission ?? pricing.retailerCommission),
              transactionId: aepsTxnId,
            },
          }).catch((err) => console.error("Failed to send commission notification:", err));
        }
      } catch (walletErr) {
        logAepsApiError({
          api: "cash-withdraw",
          source: "our",
          req,
          statusCode: 500,
          message: walletErr?.message || "Wallet ledger credit error",
          error: walletErr,
          extra: {
            outletId: outlet_id,
            amount: withdrawAmount,
            hasReferenceKey: Boolean(resolvedReferenceKey),
            txnid: aepsTxnId,
          },
        });
        if (!walletErr?.message?.includes("duplicate")) {
          throw walletErr;
        }
      }
    }

    if (isSuccess) {
      if (isHighAmount) {
        await clearAepsOtpSessionState({ userId, outletId: outlet_id }).catch((clearErr) =>
          console.error("[AEPS cash-withdraw] Failed to clear OTP session:", clearErr?.message || clearErr)
        );
      }
      logAepsApiSuccess({
        api: "cash-withdraw",
        req,
        extra: {
          outletId: outlet_id,
          amount,
          hasReferenceKey: Boolean(resolvedReferenceKey),
          providerStatus: result?.status || null,
          txnid: result?.txnid || txnid,
        },
      });
    }

    return res.status(200).json(
      ApiResponse.success(
        {
          ...result,
          amount,
        },
        "Cash withdrawal completed successfully"
      )
    );
  } catch (error) {
    const parsedError = readAepsProviderMessage(error);
    const isHighAmountFail = Number(req.body?.amount || 0) > 4000;
    const staleRefKey = isStaleReferenceKeyMessage(parsedError.lowerMessage);
    const clientMessage =
      isHighAmountFail && staleRefKey
        ? "OTP session expired. Please request a new OTP and retry the withdrawal."
        : parsedError.actualMessage ||
          error.response?.data?.message ||
          error.message ||
          "Failed to complete cash withdrawal";
    const errorSource = error?.providerError || error?.providerData || error?.response?.data
      ? "provider"
      : "our";

    logAepsApiError({
      api: "cash-withdraw",
      source: errorSource,
      req,
      statusCode: error.statusCode || error.response?.status || 500,
      message: clientMessage,
      error,
      extra: {
        outletId: req.body?.outlet_id,
        amount: req.body?.amount,
        hasReferenceKey: Boolean(req.body?.referenceKey),
      },
    });

    if (isHighAmountFail && staleRefKey) {
      const failUserId =
        req.user?.userId || req.user?._id || req.user?.id || req.body?.userId;
      await clearAepsOtpSessionState({
        userId: failUserId,
        outletId: req.body?.outlet_id,
      }).catch((clearErr) =>
        console.error("[AEPS cash-withdraw] Failed to clear OTP session:", clearErr?.message || clearErr)
      );
    }

    // Best-effort: record a failed transaction when the provider call throws
    // (provider FAILED responses are thrown as errors upstream).
    try {
      const failUserId =
        req.user?.userId || req.user?._id || req.user?.id || req.body?.userId;
      const failAmount = Math.round(Number(req.body?.amount || 0) * 100) / 100;
      if (failUserId && failAmount > 0) {
        await recordFailedServiceTransaction({
          userId: failUserId,
          type: "credit",
          amount: failAmount,
          service: "AEPS",
          transactionId: req.body?.txnid || generate15CharTxnId("TXN"),
          payee: {
            bankName: String(req.body?.bankiin || "Bank").trim(),
            aadharNumber: req.body?.aadhaar
              ? `•••• •••• ${String(req.body.aadhaar).slice(-4)}`
              : undefined,
          },
          description: `AEPS Cash Withdrawal of ₹${failAmount.toFixed(2)} - Failed: ${clientMessage}`,
          failureReason: clientMessage,
          providerStatus: error?.response?.data?.status || error?.providerData?.status || null,
        });
      }
    } catch (recErr) {
      console.error("[AEPS] Failed-withdrawal record error:", recErr?.message || recErr);
    }

    return res
      .status(error.statusCode || error.response?.status || 500)
      .json(
        ApiResponse.error(
          clientMessage,
          error.response?.data || error.providerData || null,
          null,
          error.statusCode || error.response?.status || 500
        )
      );
  }
};

const sendOtpController = async (req, res) => {
  try {
    const {
      outlet_id,
      referenceKey,
      latitude,
      longitude,
      aadhaar,
      MobileNumber,
      bankiin: rawBankiin,
      bankMasterId,
      amount,
    } = req.body;

    // ── Bank Master resolution ──────────────────────────────────────────────
    let bankiin = rawBankiin;
    if (bankMasterId) {
      const bmBank = await resolveBankForAeps(String(bankMasterId));
      bankiin = bmBank.iin;
      console.log(`[AEPS SendOtp] Resolved bankiin=${bankiin} from BankMaster ${bankMasterId}`);
    }
    // ───────────────────────────────────────────────────────────────────────

    const userId = req.user?.userId || req.user?._id || req.user?.id || req.body?.userId;

    if (!bankiin) {
      const message = "Bank IIN could not be resolved. Please re-select the customer bank.";
      logAepsApiError({
        api: "send-otp",
        source: "our",
        req,
        statusCode: 400,
        message,
        extra: { outletId: outlet_id, amount, hasReferenceKey: Boolean(referenceKey) },
      });
      return res.status(400).json(
        ApiResponse.error(message, null, null, 400)
      );
    }

    let resolvedReferenceKey = await resolveAepsReferenceKey({
      userId,
      outletId: outlet_id,
      providedReferenceKey: referenceKey,
    });

    logAepsApiRequest({
      api: "send-otp",
      req,
      extra: {
        outletId: outlet_id,
        amount,
        bankiin,
        hasReferenceKey: Boolean(resolvedReferenceKey),
        highAmount: Number(amount) > 4000,
      },
    });

    // Prepare payload for provider API. referenceKey is preferred but not
    // mandatory for txnOtp — some outlets can send OTP without a stored key.
    const payload = {
      outlet_id,
      ...(resolvedReferenceKey ? { referenceKey: resolvedReferenceKey } : {}),
      latitude,
      longitude,
      aadhaar,
      MobileNumber,
      bankiin,
      amount,
    };

    let result;
    try {
      result = await sendOtp(payload);
    } catch (otpError) {
      const parsed = readAepsProviderMessage(otpError);
      if (!isStaleReferenceKeyMessage(parsed.lowerMessage)) {
        throw otpError;
      }

      console.log("[AEPS send-otp] Stored eKYC referenceKey expired/invalid — refreshing via doEkyc and retrying");
      const freshKey = await resolveAepsReferenceKey({
        userId,
        outletId: outlet_id,
        providedReferenceKey: null,
        forceRefresh: true,
      });

      if (!freshKey || freshKey === resolvedReferenceKey) {
        throw otpError;
      }

      resolvedReferenceKey = freshKey;
      payload.referenceKey = freshKey;
      result = await sendOtp(payload);
    }

    // Keep the OTP session key separate from the merchant eKYC key.
    // Overwriting AepsEkyc.referenceKey here caused later withdrawals to use
    // the wrong session and fail with "reference key expired".
    const providerRefKey = extractProviderReferenceKey(result);
    const sessionReferenceKey = providerRefKey || resolvedReferenceKey || null;

    if (!sessionReferenceKey) {
      const message = "OTP sent, but no session reference key was returned. Please try again.";
      logAepsApiError({
        api: "send-otp",
        source: "provider",
        req,
        statusCode: 502,
        message,
        extra: {
          outletId: outlet_id,
          amount,
          hasReferenceKey: false,
          providerResponse: result || null,
        },
      });
      return res.status(502).json(
        ApiResponse.error(message, result || null, null, 502)
      );
    }

    if (userId) {
      try {
        const savedOtpSession = await persistAepsOtpSession({
          userId,
          outletId: outlet_id,
          otpReferenceKey: sessionReferenceKey,
          amount,
        });
        if (!savedOtpSession) {
          logAepsApiError({
            api: "send-otp",
            source: "our",
            req,
            statusCode: 500,
            message: "OTP session key could not be saved because AEPS eKYC is missing for this retailer.",
            extra: { outletId: outlet_id, amount, hasReferenceKey: true },
          });
        }
      } catch (persistErr) {
        logAepsApiError({
          api: "send-otp",
          source: "our",
          req,
          statusCode: 500,
          message: persistErr?.message || "Failed to persist OTP session referenceKey",
          error: persistErr,
          extra: { outletId: outlet_id, amount, hasReferenceKey: true },
        });
      }
    }

    logAepsApiSuccess({
      api: "send-otp",
      req,
      extra: {
        outletId: outlet_id,
        amount,
        hasReferenceKey: true,
        providerStatus: result?.status || null,
        txnid: result?.txnid || null,
      },
    });

    // Always surface the session referenceKey so the client can reuse it for
    // the subsequent cash-withdraw call (> ₹4000).
    const responseData =
      result && typeof result === "object" && !Array.isArray(result)
        ? { ...result, referenceKey: sessionReferenceKey, outlet_id }
        : { provider: result, referenceKey: sessionReferenceKey, outlet_id };

    return res.status(200).json(
      ApiResponse.success(
        responseData,
        "OTP sent successfully"
      )
    );
  } catch (error) {
    const parsedError = readAepsProviderMessage(error);
    const clientMessage =
      parsedError.actualMessage ||
      error.response?.data?.message ||
      error.message ||
      "Failed to send OTP";
    const errorSource = error?.providerError || error?.providerData || error?.response?.data
      ? "provider"
      : "our";

    logAepsApiError({
      api: "send-otp",
      source: errorSource,
      req,
      statusCode: error.statusCode || error.response?.status || 500,
      message: clientMessage,
      error,
      extra: {
        outletId: req.body?.outlet_id,
        amount: req.body?.amount,
        hasReferenceKey: Boolean(req.body?.referenceKey),
      },
    });

    return res
      .status(error.statusCode || error.response?.status || 500)
      .json(
        ApiResponse.error(
          clientMessage,
          error.response?.data || error.providerData || null,
          null,
          error.statusCode || error.response?.status || 500
        )
      );
  }
};

/* ==============================
   Cash Deposit Controller
============================== */

const cashDepositController = async (req, res) => {
  try {
    const {
      txnid,
      outlet_id,
      referenceKey,
      latitude,
      longitude,
      aadhaar,
      mobile,
      bankiin: rawBankiin,
      bankMasterId,
      amount,
      ts,
      // Biometric fields
      dc,
      ci,
      hmac,
      mc,
      dpId,
      PidDatatype,
      Piddata,
      rdsId,
      rdsVer,
      sessionKey,
      mi,
      errInfo,
      errCode,
      fCount,
      fType,
      iCount,
      iType,
      pCount,
      pType,
      qScore,
      nmPoints,
      srno,
      sysid,
    } = req.body;

    // ── Bank Master resolution ──────────────────────────────────────────────
    let bankiin = rawBankiin;
    if (bankMasterId) {
      const bmBank = await resolveBankForAeps(String(bankMasterId));
      bankiin = bmBank.iin;
      console.log(`[AEPS CashDeposit] Resolved bankiin=${bankiin} from BankMaster ${bankMasterId}`);
    }
    // ───────────────────────────────────────────────────────────────────────

    const userId = req.user?.userId || req.user?._id || req.user?.id || req.body?.userId;
    rememberAepsCustomerFromRequest(req);
    const resolvedReferenceKey = await resolveAepsReferenceKey({
      userId,
      outletId: outlet_id,
      providedReferenceKey: referenceKey,
    });

    const payload = {
      txnid,
      outlet_id,
      ...(resolvedReferenceKey ? { referenceKey: resolvedReferenceKey } : {}),
      latitude,
      longitude,
      aadhaar,
      mobile,
      bankiin,
      amount,
      ts,
      dc,
      ci,
      hmac,
      mc,
      dpId,
      PidDatatype: PidDatatype || "X",
      Piddata,
      rdsId,
      rdsVer,
      sessionKey,
      mi,
      errInfo,
      errCode,
      fCount,
      fType,
      iCount,
      iType,
      pCount,
      pType,
      qScore,
      nmPoints,
      srno,
      sysid,
    };

    console.log("Cash Deposit Payload:", payload);

    const depositAmount = Math.round(Number(amount || 0) * 100) / 100;

    // 1. Pre-flight guard: Ensure retailer has sufficient wallet balance before hitting provider
    if (userId && depositAmount > 0) {
      await verifyWalletBalance(userId, depositAmount);
    }

    // Call external provider API
    const result = await cashDeposite(payload);

    console.log("Cash Deposit Response:", result);

    // 2. Determine provider success based on live gateway response structure
    // Live response: {"status":"SUCCESS","msg":"Transaction Successful","txnid":"AEPS1793101821315268","rrn":"1261027172023TVUJQ","name":"BANK OF MAHARASHTRA","mobile":"9981298922","amount":100}
    const isSuccess =
      result?.status === "SUCCESS" ||
      result?.msg === "Transaction Successful" ||
      Boolean(result?.txnid);

    // Provider returned a non-success result - record a failed transaction
    // (no balance movement) so it appears in transaction history.
    if (!isSuccess && userId && depositAmount > 0) {
      try {
        await recordFailedServiceTransaction({
          userId,
          type: "debit",
          amount: depositAmount,
          service: "AEPS",
          transactionId: String(result?.txnid || txnid || generate15CharTxnId("TXN")),
          payee: {
            bankName: String(result?.name || bankiin || "Bank").trim(),
            aadharNumber: aadhaar ? `•••• •••• ${String(aadhaar).slice(-4)}` : undefined,
            accountHolderName: result?.name || undefined,
          },
          description: `AEPS Cash Deposit of ₹${depositAmount.toFixed(2)} - Failed: ${result?.msg || result?.message || result?.status || "Provider error"}`,
          failureReason: result?.msg || result?.message || result?.status || "Provider error",
          providerStatus: result?.status || null,
        });
      } catch (recErr) {
        console.error("[AEPS] Failed-deposit record error:", recErr?.message || recErr);
      }
    }

    // 3. Atomically debit retailer wallet & log AEPS transaction history
    if (isSuccess && userId && depositAmount > 0) {
      const aepsTxnId = String(result?.txnid || txnid || generate15CharTxnId("TXN"));
      const bankName = String(result?.name || bankiin || "Bank").trim();
      const aadharMasked = aadhaar ? `•••• •••• ${String(aadhaar).slice(-4)}` : "";

      // Calculate commission & charges from the retailer's active plan
      const pricing = await calculateTransactionPricing({
        userId,
        service: "AEPS",
        category: "Cash Deposit",
        amount: depositAmount,
      });

      try {
        const walletTxn = await processServiceWalletTransaction({
          userId,
          type: "debit",
          amount: Number(result?.amount || depositAmount),
          service: "AEPS",
          transactionId: aepsTxnId,
          commissionEarned: pricing.retailerNetCommission ?? pricing.retailerCommission,
          charges: pricing.charges,
          distributorCommission: pricing.distributorNetCommission ?? pricing.distributorCommission,
          distributorId: pricing.distributorId,
          commissionBreakdown: pricing.commissionBreakdown,
          payee: {
            bankName,
            aadharNumber: aadharMasked || undefined,
            accountHolderName: result?.name || undefined,
          },
          description: `AEPS Cash Deposit of ₹${depositAmount.toFixed(2)} to ${bankName}${aadharMasked ? ` (${aadharMasked})` : ""}`,
          status: "success",
        });

        // Send notification about commission earned (if any)
        if ((pricing.retailerNetCommission ?? pricing.retailerCommission) > 0) {
          sendWalletTransferNotification({
            recipientId: userId,
            type: "WALLET_CREDIT",
            title: "Commission Earned",
            body: `You earned ₹${(pricing.retailerNetCommission ?? pricing.retailerCommission).toFixed(2)} commission for Cash Deposit service.`,
            data: {
              service: "AEPS",
              serviceName: "Cash Deposit",
              amount: String(pricing.retailerNetCommission ?? pricing.retailerCommission),
              transactionId: aepsTxnId,
            },
          }).catch((err) => console.error("Failed to send commission notification:", err));
        }
      } catch (walletErr) {
        console.error("[AEPS] Wallet ledger debit error:", walletErr?.message || walletErr);
        if (!walletErr?.message?.includes("duplicate")) {
          throw walletErr;
        }
      }
    }

    return res.status(200).json(
      ApiResponse.success(
        {
          ...result,
          amount,
        },
        "Cash deposit completed successfully"
      )
    );
  } catch (error) {
    console.error("Cash Deposit Error:", error);

    // Best-effort: record a failed transaction so provider failures appear
    // in the transactions tab (balance is NOT moved).
    try {
      const failUserId =
        req.user?.userId || req.user?._id || req.user?.id || req.body?.userId;
      const failAmount = Math.round(Number(req.body?.amount || 0) * 100) / 100;
      if (failUserId && failAmount > 0) {
        await recordFailedServiceTransaction({
          userId: failUserId,
          type: "debit",
          amount: failAmount,
          service: "AEPS",
          transactionId: req.body?.txnid || generate15CharTxnId("TXN"),
          payee: {
            bankName: String(req.body?.bankiin || "Bank").trim(),
            aadharNumber: req.body?.aadhaar
              ? `•••• •••• ${String(req.body.aadhaar).slice(-4)}`
              : undefined,
          },
          description: `AEPS Cash Deposit of ₹${failAmount.toFixed(2)} - Failed: ${error?.response?.data?.message || error?.message || "Provider error"}`,
          failureReason:
            error?.response?.data?.message || error?.message || "Provider error",
          providerStatus:
            error?.response?.data?.status ||
            error?.providerData?.status ||
            null,
        });
      }
    } catch (recErr) {
      console.error(
        "[AEPS] Failed-deposit record error:",
        recErr?.message || recErr
      );
    }

    return res
      .status(error.statusCode || error.response?.status || 500)
      .json(
        ApiResponse.error(
          error.response?.data?.message ||
          error.message ||
          "Failed to complete cash deposit",
          error.statusCode || error.response?.status || 500,
          error.response?.data?.errors || null
        )
      );
  }
};

/* ==============================
   Onboard Merchant Controller
============================== */
const onboardController = asyncHandler(async (req, res) => {
  const userId =
    req.user?.userId ||
    req.user?.id ||
    req.user?._id ||
    req.body?.userId;

  if (!userId) {
    return res.status(401).json(
      ApiResponse.error("User ID is required for merchant onboarding", null, null, 401)
    );
  }

  const result = await onboardMerchantService(userId);

  return res.status(200).json(
    ApiResponse.success(
      result,
      result?.alreadyOnboarded
        ? "Retailer is already onboarded"
        : "Merchant onboarded successfully",
      null,
      200
    )
  );
});

const outletRegisterController = asyncHandler(async (req, res) => {
  const { outlet_id, referenceKey } = req.body;
  const userId = req.user?.userId || req.user?._id || req.user?.id || req.body?.userId;

  if (!outlet_id) {
    return res.status(400).json(
      ApiResponse.error("outlet_id is required", null, null, 400)
    );
  }

  const effectiveRefKey = await resolveAepsReferenceKey({
    userId,
    outletId: outlet_id,
    providedReferenceKey: referenceKey,
  });

  if (!effectiveRefKey) {
    return res.status(400).json(
      ApiResponse.error("referenceKey is required", null, null, 400)
    );
  }

  const payload = {
    outlet_id: String(outlet_id),
    referenceKey: String(effectiveRefKey),
  };

  console.log("========== [outletRegister Payload] ==========", payload);
  const result = await outletRegister(payload);
  console.log("========== [outletRegister Result] ==========", result);

  const fields = extractProviderEkycFields(result);
  await persistAepsEkycState({
    userId,
    outletId: outlet_id,
    referenceKey: fields.referenceKey || effectiveRefKey,
    pidOptionWadh: fields.pidOptionWadh,
  });

  return res.status(200).json(
    ApiResponse.success(
      result,
      result?.msg || result?.message || "OTP Successfully sent",
      null,
      200
    )
  );
});

const outletRegisterVerifyController = asyncHandler(async (req, res) => {
  const { outlet_id, referenceKey, otp } = req.body;
  const userId = req.user?.userId || req.user?._id || req.user?.id || req.body?.userId;

  if (!outlet_id) {
    return res.status(400).json(
      ApiResponse.error("outlet_id is required", null, null, 400)
    );
  }

  const effectiveRefKey = await resolveAepsReferenceKey({
    userId,
    outletId: outlet_id,
    providedReferenceKey: referenceKey,
  });

  if (!effectiveRefKey) {
    return res.status(400).json(
      ApiResponse.error("referenceKey is required", null, null, 400)
    );
  }

  if (!otp) {
    return res.status(400).json(
      ApiResponse.error("otp is required", null, null, 400)
    );
  }

  const payload = {
    outlet_id: String(outlet_id),
    referenceKey: String(effectiveRefKey),
    otp: String(otp),
  };

  console.log("========== [outletRegisterVerify Payload] ==========", payload);
  const result = await outletRegisterVerify(payload);
  console.log("========== [outletRegisterVerify Result] ==========", result);

  const fields = extractProviderEkycFields(result);
  await persistAepsEkycState({
    userId,
    outletId: outlet_id,
    referenceKey: fields.referenceKey || effectiveRefKey,
    pidOptionWadh: fields.pidOptionWadh,
  });

  return res.status(200).json(
    ApiResponse.success(
      result,
      result?.msg || result?.message || "Outlet registration verified successfully",
      null,
      200
    )
  );
});

export {
  getRetailerKycDetailsController,
  lookupCustomerMobileController,
  doEkycController,
  doBioEkycController,
  verifyTfaController,
  loginStatusController,
  balanceEnquiryController,
  miniStatementController,
  cashWithdrawController,
  cashDepositController,
  sendOtpController,
  onboardController,
  outletRegisterController,
  outletRegisterVerifyController,
};

