import User from "../model/user.model.js";
import AepsEkyc from "../../AEPS/model/aepsEkyc.model.js";
import { generateDistributorId } from "../../../utils/generateTxnId.js";

const findByMobile = async (mobile) => {
  return await User.findOne({ mobile }).populate("roles", "name slug isActive");
};

const createUser = async (mobile, distributorId = null, role = "retailer") => {
  const userData = {
    mobile,
    isMobileVerified: true,
    registrationStatus: "IN_PROGRESS",
    currentRegistrationStep: "ACCOUNT",
    ...(distributorId ? { ditributor: distributorId, distributor: distributorId } : {}),
  };

  const user = new User(userData);
  await user.assignRole(role, role.charAt(0).toUpperCase() + role.slice(1));
  const savedUser = await user.save();

  // Generate a distributor ID when the registrant selects the distributor role
  if (String(role).toLowerCase() === "distributor" && !savedUser.distributorId) {
    savedUser.distributorId = generateDistributorId(savedUser._id);
    await savedUser.save();
  }

  return savedUser;
};

const verifyMobile = async (userId) => {
  const user = await User.findById(userId);
  if (!user) return null;

  user.isMobileVerified = true;
  user.registrationStatus = "IN_PROGRESS";
  user.currentRegistrationStep = "ACCOUNT";
  // Don't re-assign role here since it was already set during account creation
  return await user.save();
};

const findByEmail = async (email) => {
  return await User.findOne({ email });
};

const findByPan = async (panNumber) => {
  if (!panNumber) return null;
  const trimmed = String(panNumber).trim();
  return await User.findOne({
    panNumber: { $regex: new RegExp(`^${trimmed}$`, "i") },
  });
};

const findByAadhaar = async (aadhaarNumber) => {
  if (!aadhaarNumber) return null;
  const trimmed = String(aadhaarNumber).trim();
  return await User.findOne({ aadhaarNumber: trimmed });
};

const setEmailVerified = async (userId, email) => {
  return await User.findByIdAndUpdate(
    userId,
    { email, isEmailVerified: true },
    { returnDocument: 'after' }
  );
};

const markEmailVerifiedByEmail = async (email) => {
  return await User.updateMany({ email }, { isEmailVerified: true });
};

/* ==============================
   Registration Gate Filter
   Uses AepsEkyc reference existence instead of the removed outletId field.
============================== */
const registeredOutletFilter = {
  AepsEkyc: { $exists: true, $ne: null },
};

const findPendingRegisteredRetailers = async ({ page = 1, limit = 10 } = {}) => {
  const skip = (page - 1) * limit;

  const filter = {
    adminApproved: "pending",
    ...registeredOutletFilter,
  };

  const [retailers, total] = await Promise.all([
    User.find(filter)
      .select("-refreshTokens -devices")
      .populate("AepsEkyc")
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit),
    User.countDocuments(filter),
  ]);

  return {
    retailers,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
};

const findRetailerById = async (retailerId) => {
  return await User.findById(retailerId)
    .select("-refreshTokens -devices")
    .populate("AepsEkyc");
};

const updateRetailerReview = async (retailerId, payload) => {
  return await User.findOneAndUpdate(
    {
      _id: retailerId,
      adminApproved: "pending",
      ...registeredOutletFilter,
    },
    payload,
    { returnDocument: 'after', runValidators: true }
  )
    .select("-refreshTokens -devices")
    .populate("AepsEkyc");
};

const saveRetailerRegistration = async (userId, payload) => {
  return await User.findByIdAndUpdate(userId, payload, {
    returnDocument: 'after',
    runValidators: true,
  }).select("-refreshTokens -devices");
};

const findById = async (userId) => {
  return await User.findById(userId).select("aadhaarNumber mobile");
};

const updateUser = async (userId, updateData) => {
  return await User.findByIdAndUpdate(
    userId,
    { $set: updateData },
    { returnDocument: "after", runValidators: true }
  );
};

/* ==============================
   Update eKYC Status — writes to AepsEkyc document, not User.
   Accepts optional extraEkycFields to allow atomic multi-field updates.
============================== */
const updateEKYCStatus = async (userId, status, rejectionReason = null, extraEkycFields = {}) => {
  return AepsEkyc.findOneAndUpdate(
    { userId },
    {
      eKYCStatus: status,
      eKYCRejectionReason: rejectionReason,
      ...extraEkycFields,
    },
    { returnDocument: 'after', upsert: false }
  );
};

export {
  findByMobile,
  createUser,
  verifyMobile,
  findById,
  updateUser,
  findByEmail,
  findByPan,
  findByAadhaar,
  setEmailVerified,
  markEmailVerifiedByEmail,
  saveRetailerRegistration,
  findPendingRegisteredRetailers,
  findRetailerById,
  updateRetailerReview,
  updateEKYCStatus,
};

