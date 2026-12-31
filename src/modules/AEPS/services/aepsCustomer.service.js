import crypto from "crypto";
import env from "../../../config/env.js";
import AepsCustomer from "../model/aepsCustomer.model.js";

const digitsOnly = (value) => String(value || "").replace(/\D/g, "");

const getLookupSecret = () => env.JWT_ACCESS_SECRET || env.JWT_REFRESH_SECRET || "";

export const normalizeAadhaar = (value) => {
  const aadhaar = digitsOnly(value);
  return aadhaar.length === 12 ? aadhaar : "";
};

export const normalizeMobile = (value) => {
  const mobile = digitsOnly(value);
  return /^[6-9]\d{9}$/.test(mobile) ? mobile : "";
};

const hashAadhaar = (aadhaar) => {
  const secret = getLookupSecret();
  if (!secret) {
    const error = new Error("Aadhaar lookup is not configured");
    error.statusCode = 500;
    throw error;
  }
  return crypto.createHmac("sha256", secret).update(aadhaar).digest("hex");
};

export const lookupAepsCustomerMobile = async ({ retailerId, aadhaar }) => {
  const normalizedAadhaar = normalizeAadhaar(aadhaar);
  if (!retailerId) {
    const error = new Error("User authentication required");
    error.statusCode = 401;
    throw error;
  }
  if (!normalizedAadhaar) {
    const error = new Error("Please enter a valid 12-digit Aadhaar number");
    error.statusCode = 400;
    throw error;
  }

  const record = await AepsCustomer.findOne({
    retailer: retailerId,
    aadhaarHash: hashAadhaar(normalizedAadhaar),
  })
    .select("mobile aadhaarLast4")
    .lean();

  if (!record?.mobile) {
    return {
      found: false,
      mobile: null,
      aadhaarLast4: normalizedAadhaar.slice(-4),
    };
  }

  return {
    found: true,
    mobile: record.mobile,
    aadhaarLast4: record.aadhaarLast4 || normalizedAadhaar.slice(-4),
  };
};

export const rememberAepsCustomer = async ({ retailerId, aadhaar, mobile }) => {
  const normalizedAadhaar = normalizeAadhaar(aadhaar);
  const normalizedMobile = normalizeMobile(mobile);
  if (!retailerId || !normalizedAadhaar || !normalizedMobile) {
    return null;
  }

  return AepsCustomer.findOneAndUpdate(
    {
      retailer: retailerId,
      aadhaarHash: hashAadhaar(normalizedAadhaar),
    },
    {
      $set: {
        mobile: normalizedMobile,
        aadhaarLast4: normalizedAadhaar.slice(-4),
        lastUsedAt: new Date(),
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
  );
};

export const rememberAepsCustomerFromRequest = (req) => {
  const retailerId = req.user?.userId || req.user?._id || req.user?.id || req.body?.userId;
  void rememberAepsCustomer({
    retailerId,
    aadhaar: req.body?.aadhaar,
    mobile: req.body?.mobile,
  }).catch((error) => {
    console.error("[AEPS] Failed to remember customer mobile:", error?.message || error);
  });
};
