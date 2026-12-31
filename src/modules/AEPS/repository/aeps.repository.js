import User from "../../auth/model/user.model.js";
import AepsEkyc from "../model/aepsEkyc.model.js";

/* ==============================
   Find Retailer By ID
============================== */

const findRetailerById = async (retailerId) => {
  return await User.findById(retailerId)
    .select("aadhaarNumber panNumber fullName mobile email AepsEkyc")
    .populate("AepsEkyc");
};

const saveAepsEkyc = async ({
  userId,
  outletId,
  referenceKey,
  pidOptionWadh,
  eKYCStatus,
  eKYCRejectionReason,
}) => {
  const updateData = {
    userId,
    ...(outletId !== undefined && outletId !== null && String(outletId).trim() !== ""
      ? { outletId: String(outletId).trim() }
      : {}),
    ...(referenceKey !== undefined && referenceKey !== null && String(referenceKey).trim() !== ""
      ? { referenceKey: String(referenceKey).trim() }
      : {}),
    ...(pidOptionWadh !== undefined
      ? { pidOptionWadh: pidOptionWadh ? String(pidOptionWadh).trim() : null }
      : {}),
    ...(eKYCStatus ? { eKYCStatus } : {}),
    ...(eKYCRejectionReason !== undefined ? { eKYCRejectionReason } : {}),
  };

  const saved = await AepsEkyc.findOneAndUpdate(
    { userId },
    { $set: updateData },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );

  // Keep the User.AepsEkyc reference in sync
  await User.findByIdAndUpdate(userId, { AepsEkyc: saved._id });

  return saved;
};

const findAepsEkycByUserId = async (userId) => {
  if (!userId) return null;
  return AepsEkyc.findOne({ userId });
};

const findAepsEkycByOutletId = async (outletId) => {
  if (!outletId || String(outletId).trim() === "") return null;
  return AepsEkyc.findOne({ outletId: String(outletId).trim() });
};

const saveAepsOtpSession = async ({
  userId,
  outletId,
  otpReferenceKey,
  otpReferenceAmount,
  otpReferenceExpiresAt,
}) => {
  if (!otpReferenceKey || String(otpReferenceKey).trim() === "") {
    return null;
  }

  let existing = userId ? await AepsEkyc.findOne({ userId }) : null;
  if (!existing && outletId && String(outletId).trim() !== "") {
    existing = await AepsEkyc.findOne({ outletId: String(outletId).trim() });
  }
  if (!existing) {
    return null;
  }

  existing.otpReferenceKey = String(otpReferenceKey).trim();
  existing.otpReferenceAmount =
    otpReferenceAmount === undefined || otpReferenceAmount === null || otpReferenceAmount === ""
      ? null
      : Number(otpReferenceAmount);
  existing.otpReferenceExpiresAt = otpReferenceExpiresAt || null;
  await existing.save();
  return existing;
};

const clearAepsOtpSession = async ({ userId, outletId }) => {
  const filter = userId
    ? { userId }
    : outletId && String(outletId).trim() !== ""
      ? { outletId: String(outletId).trim() }
      : null;
  if (!filter) return null;

  return AepsEkyc.findOneAndUpdate(
    filter,
    {
      $set: {
        otpReferenceKey: null,
        otpReferenceAmount: null,
        otpReferenceExpiresAt: null,
      },
    },
    { returnDocument: "after" },
  );
};

const findStoredReferenceKeyByOutletId = async (outletId) => {
  if (!outletId || String(outletId).trim() === "") return null;

  const docs = await AepsEkyc.find({
    outletId: String(outletId).trim(),
    referenceKey: { $exists: true, $nin: [null, ""] },
  })
    .sort({ updatedAt: -1 })
    .select("userId outletId referenceKey pidOptionWadh updatedAt")
    .lean();

  if (!docs.length) return null;

  const keys = [
    ...new Set(
      docs
        .map((doc) => String(doc.referenceKey || "").trim())
        .filter(Boolean)
    ),
  ];
  const latestKey = String(docs[0].referenceKey || "").trim();
  if (!latestKey) return null;

  return {
    referenceKey: latestKey,
    pidOptionWadh: docs[0].pidOptionWadh || null,
    unique: keys.length === 1,
  };
};

export {
  findRetailerById,
  saveAepsEkyc,
  findAepsEkycByUserId,
  findAepsEkycByOutletId,
  findStoredReferenceKeyByOutletId,
  saveAepsOtpSession,
  clearAepsOtpSession,
};

