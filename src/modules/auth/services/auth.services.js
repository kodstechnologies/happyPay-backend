import mongoose from "mongoose";
import { normalizeServiceAccess } from "../../../utils/serviceAccess.js";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import env from "../../../config/env.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import User from "../model/user.model.js";
import AepsEkyc from "../../AEPS/model/aepsEkyc.model.js";
import UpiEkyc from "../../UPICashpoint/models/upiEkyc.model.js";
import { saveAepsEkyc } from "../../AEPS/repository/aeps.repository.js";

import {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
} from "../../../utils/jwt.js";
import { resolveUserAccess, resolvePrimaryRoleName } from "../../../utils/rbac.js";
import { getBankList, onboardMerchant } from "../../external/services/provider.service.js";
import { generateRetailerId } from "../../../utils/generateTxnId.js";

import {
  findRetailerByEmail,
  findRetailerByMobile,
  createTestRetailer,
  createRetailer,
  updateLastLogin,
  addRefreshToken,
  addOrUpdateDevice,
  findUserByRefreshToken,
  removeRefreshToken,
  deactivateDevice,
  updateKycStatusToPending,
} from "../repository/auth.repository.js";
import { findById } from "../repository/user.repository.js";

import {
  createOtp,
  deletePreviousOtps,
  findLatestOtp,
  markOtpVerified,
  incrementAttempts,
  checkMobileOtpVerified,
} from "../repository/otp.repository.js";

import { checkEmailOtpVerified } from "../repository/emailOtp.repository.js";
import sendSMS from "../../../utils/sendSMS.js";
import { MTALKZ_LOGIN_OTP_TEMPLATE_ID } from "../../../config/index.js";
import Wallet from "../../wallet/model/wallet.model.js";

/**
 * Maximum number of bank accounts a retailer can link.
 * Counts both approved banks and pending banks awaiting admin approval.
 */
const MAX_BANK_ACCOUNTS = 5;

/**
 * Duplicate bank account guard.
 * A bank account is considered a duplicate when BOTH the account number
 * and IFSC code match an existing approved or pending bank.
 */
const findDuplicateBankAccount = (bankLists, { accountNumber, ifscCode }, excludeId) => {
  const acc = String(accountNumber || "").trim();
  const ifsc = String(ifscCode || "").trim().toUpperCase();
  const exId = excludeId == null ? null : String(excludeId);
  if (!acc || !ifsc) return null;

  for (const list of bankLists) {
    const match = (list || []).find(
      (b) =>
        (!exId || !b._id || b._id.toString() !== exId) &&
        String(b.accountNumber || "").trim() === acc &&
        String(b.ifscCode || "").trim().toUpperCase() === ifsc
    );
    if (match) return match;
  }
  return null;
};

const assertNoDuplicateBankAccount = (bankLists, details, excludeId) => {
  if (findDuplicateBankAccount(bankLists, details, excludeId)) {
    const error = new Error(
      "This bank account (account number + IFSC) is already linked or pending approval."
    );
    error.statusCode = 409;
    throw error;
  }
};

/* ==============================
   Helper to Resolve eKYC Data
============================== */

const resolveEkycData = async (user) => {

  if (!user) return null;

  if (user.AepsEkyc && typeof user.AepsEkyc === "object" && user.AepsEkyc.outletId !== undefined) {

    return user.AepsEkyc;

  }

  if (user.AepsEkyc) {

    return await AepsEkyc.findById(user.AepsEkyc);

  }

  return await AepsEkyc.findOne({ userId: user._id });

};



const resolveUpiEkycData = async (user) => {
  if (!user) return null;
  const upiRef = user.UpiEkyc || user.upiEkyc;
  if (upiRef && typeof upiRef === "object" && (upiRef.merchantId !== undefined || upiRef.eKYCStatus !== undefined)) {
    return upiRef;
  }
  if (upiRef) {
    return await UpiEkyc.findById(upiRef);
  }
  return await UpiEkyc.findOne({ userId: user._id });
};



const formatUpiEkyc = (upiEkycData) => {
  if (!upiEkycData) return null;
  return {
    merchantId: upiEkycData.merchantId || null,
    eKYCStatus: upiEkycData.eKYCStatus || "PENDING",
    eKYCRejectionReason: upiEkycData.eKYCRejectionReason || null,
    otpVerified: upiEkycData.otpVerified === true,
    sellerOnboarded: upiEkycData.sellerOnboarded === true,
  };
};

/* ==============================
   Token Payloads
============================== */

/* ==============================
   Resolve Wallet Lock State
============================== */

const resolveWalletLockState = async (userId) => {
  try {
    const wallet = await Wallet.findOne({ user: userId })
      .select("isWalletLocked lockedAt lockReason")
      .lean();

    return {
      isWalletLocked: Boolean(wallet?.isWalletLocked),
      reason: wallet?.lockReason || null,
      lockedAt: wallet?.lockedAt || null,
    };
  } catch {
    return { isWalletLocked: false, reason: null, lockedAt: null };
  }
};

const buildAccessTokenPayload = (user, access, ekycData = null) => {
  const ekyc = ekycData || (user?.AepsEkyc && typeof user.AepsEkyc === "object" ? user.AepsEkyc : null);
  const outletId = ekyc?.outletId || null;
  const referenceKey = ekyc?.referenceKey || null;
  const eKYCStatus = ekyc?.eKYCStatus || "PENDING";

  return {
    userId: user._id.toString(),
    email: user.email,
    userType: "retailer",
    outletid: outletId,
    outletId: outletId,
    referenceKey: referenceKey,
    eKYCStatus: eKYCStatus,
    roles: access.roles,
    permissions: access.permissions,
  };
};

const buildRefreshTokenPayload = (user, ekycData = null) => {
  const ekyc = ekycData || (user?.AepsEkyc && typeof user.AepsEkyc === "object" ? user.AepsEkyc : null);
  const outletId = ekyc?.outletId || null;
  const referenceKey = ekyc?.referenceKey || null;

  return {
    userId: user._id.toString(),
    userType: "retailer",
    outletid: outletId,
    outletId: outletId,
    referenceKey: referenceKey,
  };
};


/* ==============================
   Calculate Refresh Token Expiry
============================== */

const getRefreshTokenExpiry = () => {
  const expiresIn =
    env.JWT_REFRESH_EXPIRES_IN || "30d";

  const match = expiresIn.match(
    /^(\d+)([smhd])$/
  );

  if (!match) {
    return new Date(
      Date.now() + 30 * 24 * 60 * 60 * 1000
    );
  }

  const value = Number(match[1]);
  const unit = match[2];

  const multipliers = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };

  return new Date(
    Date.now() + value * multipliers[unit]
  );
};


const badRequest = (message) => {
  const error = new Error(message);
  error.statusCode = 400;
  throw error;
};

const generateOtp = () =>
  Math.floor(1000 + Math.random() * 9000).toString();

const assertRetailerMobile = (mobile) => {
  if (!mobile) {
    badRequest("Mobile number is required");
  }

  if (!/^[0-9]{10}$/.test(String(mobile).trim())) {
    badRequest("Please enter a valid 10-digit mobile number");
  }
};

/* ==============================
   Retailer Login — Send OTP
============================== */

const sendRetailerLoginOtp = async ({ mobile }) => {
  assertRetailerMobile(mobile);

  const normalizedMobile = String(mobile).trim();
  const user = await findRetailerByMobile(normalizedMobile);

  if (!user) {
    const error = new Error(
      "Retailer not registered. Please register first."
    );
    error.statusCode = 404;
    throw error;
  }

  const ekycData = await resolveEkycData(user);

  // Generate and send OTP for any registered user (including in-progress registrations).
  // Verification and redirection to the current pending step will happen upon successful OTP verification.
  let otp = generateOtp();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  await deletePreviousOtps(normalizedMobile);

  // Try to send SMS with the generated OTP
  try {
    const message = `Your OTP for Login is ${otp} valid for 5 minutes. Please do not share this with anyone else.- AYYAAND PAY`;
    await sendSMS(normalizedMobile, message, MTALKZ_LOGIN_OTP_TEMPLATE_ID || undefined);
  } catch (smsError) {
    console.error(`[RETAILER LOGIN OTP] SMS sending failed for ${normalizedMobile}:`, smsError.message);
    const error = new Error("Failed to send OTP SMS. Please try again.");
    error.statusCode = 500;
    throw error;
  }

  await createOtp(normalizedMobile, otp, expiresAt);

  return {
    mobile: normalizedMobile,
    expiresInSeconds: 300,
    userId: user._id,
    outletId: ekycData?.outletId || null,
    eKYCStatus: ekycData?.eKYCStatus || null,
    // Include registration details for existing users
    user: {
      id: user._id,
      firstName: user.firstName,
      lastName: user.lastName,
      fullName: user.fullName,
      email: user.email,
      isEmailVerified: user.isEmailVerified,
      isMobileVerified: user.isMobileVerified,
      currentRegistrationStep: user.currentRegistrationStep,
      registrationStatus: user.registrationStatus,
      panNumber: user.panNumber,
      aadhaarNumber: user.aadhaarNumber,
      dateOfBirth: user.dateOfBirth ? new Date(user.dateOfBirth).toISOString().slice(0, 10) : null,
      gender: user.gender,
      maritalStatus: user.maritalStatus,
      shopName: user.shop?.name || null,
      city: user.shop?.address?.city || null,
      pincode: user.shop?.address?.pincode || null,
    },
  };
};


/* ==============================
   Retailer Login — Verify OTP
============================== */



const verifyRetailerLoginOtp = async ({
  mobile,
  otp,
  fcmToken,
  deviceId,
  platform,
  deviceName,
}) => {

  /* ==============================
     Validate Input
  ============================== */

  assertRetailerMobile(mobile);

  const normalizedMobile = String(mobile).trim();
  const normalizedOtp = String(otp || "").trim();

  if (!normalizedOtp) {
    badRequest("OTP is required");
  }

  if (!/^[0-9]{4}$/.test(normalizedOtp)) {
    badRequest("OTP must be 4 digits");
  }


  /* ==============================
     Find Retailer By Mobile
  ============================== */

  let user = await findRetailerByMobile(normalizedMobile);

  if (!user) {
    const error = new Error(
      "Retailer not registered. Please register first."
    );

    error.statusCode = 404;

    throw error;
  }

  // Commented out: Only verify OTP, skip other validations
  // if (String(user.registrationStatus || "").toUpperCase() !== "COMPLETED") {
  //   const error = new Error(
  //     "Retailer registration is not completed. Please complete registration first."
  //   );

  //   error.statusCode = 403;

  //   // Include registration status information
  //   error.registrationStatus = user.registrationStatus;
  //   error.currentRegistrationStep = user.currentRegistrationStep;

  //   throw error;
  // }

  // if (String(user.adminApproved || "").toLowerCase() !== "approved") {
  //   const isRejected = String(user.adminApproved || "").toLowerCase() === "rejected";
  //   const error = new Error(
  //     isRejected
  //       ? `Retailer account has been rejected${user.reasonOfRejection ? `: ${user.reasonOfRejection}` : ""}`
  //       : "Retailer account approval is pending. Please wait for admin approval."
  //   );

  //   error.statusCode = 403;

  //   // Include admin approval status information
  //   error.adminApproved = user.adminApproved;
  //   error.reasonOfRejection = user.reasonOfRejection;
  //   error.currentRegistrationStep = user.currentRegistrationStep;

  //   throw error;
  // }

  // if (String(user.eKYCStatus || "").toUpperCase() !== "COMPLETED") {
  //   const error = new Error(
  //     "eKYC is not completed. Please complete eKYC first."
  //   );

  //   error.statusCode = 403;

  //   // Include eKYCStatus and currentRegistrationStep in error details
  //   error.eKYCStatus = user.eKYCStatus;
  //   error.currentRegistrationStep = user.currentRegistrationStep;

  //   throw error;
  // }


  /* ==============================
     Verify OTP
  ============================== */

  const otpRecord = await findLatestOtp(normalizedMobile);

  if (!otpRecord) {
    const error = new Error(
      "OTP not found or already verified"
    );
    error.statusCode = 401;
    throw error;
  }

  if (otpRecord.expiresAt < new Date()) {
    const error = new Error("OTP has expired");
    error.statusCode = 401;
    throw error;
  }

  if (otpRecord.attempts >= 5) {
    const error = new Error(
      "Maximum OTP attempts exceeded"
    );
    error.statusCode = 429;
    throw error;
  }

  if (otpRecord.otp !== normalizedOtp) {
    await incrementAttempts(otpRecord._id);

    const error = new Error("Invalid OTP");
    error.statusCode = 401;
    throw error;
  }

  await markOtpVerified(otpRecord._id);

  return completeRetailerLogin(user, { fcmToken, deviceId, platform, deviceName });
};

/* ==============================
   Shared post-auth login completion
   (status checks, role assignment, tokens, response)
============================== */

const completeRetailerLogin = async (user, { fcmToken, deviceId, platform, deviceName } = {}) => {
  /* ==============================
     Check Account Status
  ============================== */

  if (!user.isActive) {
    const error = new Error(
      "Retailer account is inactive"
    );

    error.statusCode = 403;

    throw error;
  }

  if (user.status === "blocked") {
    const error = new Error(
      "Retailer account is blocked"
    );

    error.statusCode = 403;

    throw error;
  }

  if (user.status === "suspended") {
    const error = new Error(
      "Retailer account is suspended"
    );

    error.statusCode = 403;

    throw error;
  }





  const populateRoles = () =>
    user.populate([
      {
        path: "roles",
        populate: {
          path: "permissions",
        },
      },
    ]);

  if (!user.roles || user.roles.length === 0) {
    await user.assignRole("retailer", "Retailer");
    await user.save();
    await populateRoles();
  }

  // Retailers converted to distributors get a distributorId but may have no
  // distributor Role assigned — ensure the role exists so login responses
  // and RBAC resolve "distributor" correctly.
  const hasDistributorRole = (user.roles || []).some(
    (r) => (typeof r === "string" ? r : r?.slug || r?.name) === "distributor"
  );
  if (user.distributorId && !hasDistributorRole) {
    await user.assignRole("distributor", "Distributor");
    await user.save();
    await populateRoles();
  }

  const access = resolveUserAccess(user);

  // Save Device Info if provided
  if (deviceId && platform) {
    await addOrUpdateDevice(user._id, {
      deviceId,
      fcmToken: (fcmToken && fcmToken !== "dummy") ? fcmToken : null,
      platform,
      deviceName,
    });
  }

  await updateLastLogin(user._id);

  const ekycData = await resolveEkycData(user);
  const upiEkycData = await resolveUpiEkycData(user);

  const aepsEkycObj = ekycData
    ? {
      outletId: ekycData.outletId || null,
      referenceKey: ekycData.referenceKey || null,
      pidOptionWadh: ekycData.pidOptionWadh || null,
      eKYCStatus: ekycData.eKYCStatus || "PENDING",
      eKYCRejectionReason: ekycData.eKYCRejectionReason || null,
    }
    : null;

  const upiEkycObj = formatUpiEkyc(upiEkycData);
  const walletLockState = await resolveWalletLockState(user._id);

  const accessTokenPayload = buildAccessTokenPayload(user, access, ekycData);
  const refreshTokenPayload = buildRefreshTokenPayload(user, ekycData);

  const accessToken = generateAccessToken(accessTokenPayload);
  const refreshToken = generateRefreshToken(refreshTokenPayload);

  await addRefreshToken(user._id, {
    token: refreshToken,
    deviceId: deviceId || "unknown",
    expiresAt: getRefreshTokenExpiry(),
    lastUsedAt: new Date(),
  });

  return {
    user: {
      id: user._id,
      _id: user._id,
      email: user.email,
      mobile: user.mobile,
      firstName: user.firstName,
      lastName: user.lastName,
      fullName: user.fullName,
      status: user.status,
      kycStatus: user.kycStatus,
      adminApproved: user.adminApproved,
      registrationStatus: user.registrationStatus,
      currentRegistrationStep: user.currentRegistrationStep,
      outletId: ekycData?.outletId || null,
      referenceKey: ekycData?.referenceKey || null,
      eKYCStatus: ekycData?.eKYCStatus || null,
      AepsEkyc: aepsEkycObj,
      UpiEkyc: upiEkycObj,
      walletLock: walletLockState,
      serviceAccess: normalizeServiceAccess(user.serviceAccess),
      retailerId: user.retailerId || null,
      distributorId: user.distributorId || null,
      roles: access.roles,
      permissions: access.permissions,
    },
    accessToken,
    refreshToken,
    token: accessToken,
    message: "Login successful",
  };
};




/* ==============================
   Retailer Login — Mobile + Password
============================== */

const loginRetailerWithPassword = async ({
  mobile,
  password,
  fcmToken,
  deviceId,
  platform,
  deviceName,
}) => {
  assertRetailerMobile(mobile);

  const normalizedMobile = String(mobile).trim();
  const normalizedPassword = String(password || "");

  if (!normalizedPassword) {
    badRequest("Password is required");
  }

  const user = await User.findOne({ mobile: normalizedMobile }).select("+password");

  if (!user) {
    const error = new Error("Retailer not registered. Please register first.");
    error.statusCode = 404;
    throw error;
  }

  if (!user.password) {
    const error = new Error(
      "Password not set for this account. Please log in with OTP once and set your password, or contact support."
    );
    error.statusCode = 403;
    throw error;
  }

  const isMatch = await bcrypt.compare(normalizedPassword, user.password);
  if (!isMatch) {
    const error = new Error("Invalid mobile number or password");
    error.statusCode = 401;
    throw error;
  }

  return completeRetailerLogin(user, { fcmToken, deviceId, platform, deviceName });
};


/* ==============================
   Forgot Password — Send OTP
============================== */

const sendForgotPasswordOtp = async ({ mobile }) => {
  assertRetailerMobile(mobile);

  const normalizedMobile = String(mobile).trim();
  const user = await findRetailerByMobile(normalizedMobile);

  if (!user) {
    const error = new Error("Retailer not registered. Please register first.");
    error.statusCode = 404;
    throw error;
  }

  let otp = generateOtp();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  await deletePreviousOtps(normalizedMobile);

  try {
    const message = `Your OTP for Login is ${otp} valid for 5 minutes. Please do not share this with anyone else.- AYYAAND PAY`;
    console.log("message---------", message);
    await sendSMS(normalizedMobile, message, MTALKZ_LOGIN_OTP_TEMPLATE_ID || undefined);
  } catch (smsError) {
    console.error(`[FORGOT PASSWORD OTP] SMS sending failed for ${normalizedMobile}:`, smsError.message);
    const error = new Error("Failed to send OTP SMS. Please try again.");
    error.statusCode = 500;
    throw error;
  }

  await createOtp(normalizedMobile, otp, expiresAt);

  return {
    mobile: normalizedMobile,
    expiresInSeconds: 300,
  };
};

/* ==============================
   Forgot Password — Verify OTP & Reset
============================== */

const verifyForgotPasswordOtp = async ({ mobile, otp }) => {
  assertRetailerMobile(mobile);

  const normalizedMobile = String(mobile).trim();
  const normalizedOtp = String(otp || "").trim();

  if (!normalizedOtp || !/^[0-9]{4}$/.test(normalizedOtp)) {
    badRequest("Please enter the valid 4-digit OTP");
  }

  const user = await findRetailerByMobile(normalizedMobile);
  if (!user) {
    const error = new Error("Retailer not registered. Please register first.");
    error.statusCode = 404;
    throw error;
  }

  const otpRecord = await findLatestOtp(normalizedMobile);
  if (!otpRecord) {
    const error = new Error("OTP not found or already verified");
    error.statusCode = 401;
    throw error;
  }
  if (otpRecord.expiresAt < new Date()) {
    const error = new Error("OTP has expired. Please request a new one.");
    error.statusCode = 401;
    throw error;
  }
  if (otpRecord.attempts >= 5) {
    const error = new Error("Maximum OTP attempts exceeded. Please request a new OTP.");
    error.statusCode = 429;
    throw error;
  }
  if (otpRecord.otp !== normalizedOtp) {
    await incrementAttempts(otpRecord._id);
    const error = new Error("Invalid OTP");
    error.statusCode = 401;
    throw error;
  }

  await markOtpVerified(otpRecord._id);

  // Short-lived reset token — only usable for the password reset call
  const resetToken = jwt.sign(
    { mobile: normalizedMobile, purpose: "password-reset" },
    env.JWT_ACCESS_SECRET,
    { expiresIn: "10m" }
  );

  return { mobile: normalizedMobile, resetToken };
};

const resetPasswordWithToken = async ({ mobile, resetToken, newPassword }) => {
  assertRetailerMobile(mobile);

  const normalizedMobile = String(mobile).trim();
  const normalizedPassword = String(newPassword || "");

  if (!resetToken) {
    badRequest("Reset token is required. Please verify the OTP first.");
  }

  if (normalizedPassword.length < 8 || !/(?=.*[a-zA-Z])(?=.*\d)/.test(normalizedPassword)) {
    badRequest("Password must be at least 8 characters and contain a letter and a number");
  }

  let payload;
  try {
    payload = jwt.verify(String(resetToken), env.JWT_ACCESS_SECRET);
  } catch {
    const error = new Error("Reset token is invalid or has expired. Please verify the OTP again.");
    error.statusCode = 401;
    throw error;
  }

  if (payload.purpose !== "password-reset" || payload.mobile !== normalizedMobile) {
    const error = new Error("Reset token does not match this mobile number.");
    error.statusCode = 401;
    throw error;
  }

  const user = await User.findOne({ mobile: normalizedMobile }).select("+password");
  if (!user) {
    const error = new Error("Retailer not registered. Please register first.");
    error.statusCode = 404;
    throw error;
  }

  if (user.password && (await bcrypt.compare(normalizedPassword, user.password))) {
    badRequest("New password must be different from your current password");
  }

  user.password = await bcrypt.hash(normalizedPassword, 10);
  await user.save();

  return { mobile: normalizedMobile, message: "Password reset successfully" };
};


/* ==============================
   Retailer Logout
============================== */

const retailerLogout = async ({
  refreshToken,
  deviceId,
}) => {
  if (!refreshToken) {
    const error = new Error(
      "Refresh token is required"
    );

    error.statusCode = 400;

    throw error;
  }

  const user = await findUserByRefreshToken(
    refreshToken
  );

  if (!user) {
    return null;
  }

  const storedToken = user.refreshTokens.find(
    (item) => item.token === refreshToken
  );

  const logoutDeviceId =
    deviceId || storedToken?.deviceId;

  await removeRefreshToken({
    userId: user._id,
    refreshToken,
    deviceId: logoutDeviceId,
  });

  if (logoutDeviceId) {
    await deactivateDevice(
      user._id,
      logoutDeviceId
    );
  }

  return null;
};




/* ==============================
   Reapply For KYC
============================== */

const reapplyForKyc = async (userId) => {
  const updatedUser = await updateKycStatusToPending(userId);
  if (!updatedUser) {
    const error = new Error("User not found");
    error.statusCode = 404;
    throw error;
  }
  return {
    kycStatus: updatedUser.kycStatus,
    kycRejectionReason: updatedUser.kycRejectionReason,
  };
};

const retailerRegister = async (data) => {
  const {
    mobile,
    name,
    lastName,
    gender,
    pan,
    email,
    aadhaar,
    fulladdress,
    pincode,
    city,
    dob,
    latitude,
    longitude,
    fcmToken,
    deviceId,
    platform,
    deviceName,
  } = data;

  if (!mobile) {
    const error = new Error("Mobile number is required");
    error.statusCode = 400;
    throw error;
  }

  // Check if mobile OTP is verified
  const isMobileOtpVerified = await checkMobileOtpVerified(mobile);
  if (!isMobileOtpVerified) {
    const error = new Error("Mobile OTP is not verified");
    error.statusCode = 403;
    throw error;
  }

  // Check if email OTP is verified
  if (email) {
    const isEmailOtpVerified = await checkEmailOtpVerified(email);
    if (!isEmailOtpVerified) {
      const error = new Error("Email OTP is not verified");
      error.statusCode = 403;
      throw error;
    }
  }

  // Check if retailer is already registered
  const existingRetailer = await findRetailerByMobile(mobile);
  if (existingRetailer && (existingRetailer.AepsEkyc || existingRetailer.registrationStatus === "COMPLETED")) {
    const error = new Error("Retailer is already registered");
    error.statusCode = 409;
    throw error;
  }

  // Call onboard merchant API before creating user
  let providerResult;
  let outletId;

  try {
    // Parse date and coordinates
    const parsedDob = dob ? new Date(dob).toISOString().slice(0, 10) : null;
    const parsedLatitude = Number(latitude);
    const parsedLongitude = Number(longitude);

    providerResult = await onboardMerchant({
      mobile,
      name,
      gender,
      pan,
      email,
      aadhaar,
      fulladdress,
      pincode,
      city,
      dob: parsedDob,
      latitude: parsedLatitude,
      longitude: parsedLongitude,
    });

    const providerStatus = String(providerResult?.status || "").toUpperCase();
    const providerData = providerResult?.data || {};
    outletId = providerData.outletId;

    if (providerStatus !== "SUCCESS" || !outletId) {
      const error = new Error(providerResult?.msg || "Merchant onboarding failed");
      error.statusCode = 400;
      error.meta = providerResult || null;
      throw error;
    }
  } catch (error) {
    // Provider errors are already handled by providerRequest utility
    // Just re-throw them
    throw error;
  }

  // Map flat validation fields to Mongoose schema structure
  const mappedData = {
    ...data,
    firstName: data.firstName || name.split(" ")[0] || name,
    lastName: data.lastName || name.split(" ").slice(1).join(" ") || "",
    fullName: providerResult?.data?.name || name,
    aadhaarNumber: data.aadhaar,
    dateOfBirth: providerResult?.data?.dateOfBirth
      ? new Date(providerResult.data.dateOfBirth)
      : (data.dob ? new Date(data.dob) : null),
    businessProofType: data.businessProof,
    isMobileVerified: true, // Mobile OTP has been verified
    isEmailVerified: email ? true : false, // Email OTP has been verified if email provided
    registrationStatus: "COMPLETED", // Registration completed
    outletId: String(outletId),
    adminApproved: "pending",
    shop: {
      name: data.shopName,
      category: data.shopCategory,
      propertyType: data.propertyType,
      address: {
        addressLine: providerResult?.data?.address || fulladdress,
        city: providerResult?.data?.city || city,
        state: providerResult?.data?.state || null,
        pincode: providerResult?.data?.pincode
          ? String(providerResult.data.pincode)
          : pincode,
      },
      completeAddress: data.shopAddress,
      location: {
        latitude: Number(latitude),
        longitude: Number(longitude),
      },
    },
    banks: [
      {
        name: data.bankName,
        bank_code: data.bank_code ? String(data.bank_code).trim() : (data.bank_id ? String(data.bank_id).trim() : undefined),
        ifscCode: data.ifscCode,
        accountNumber: data.accountNumber,
        confirmAccountNumber: data.confirmAccountNumber,
        isPrimary: true,
        isActive: true,
      },
    ],
  };

  // Service access is admin-controlled; new accounts start with the defaults.
  delete mappedData.serviceAccess;

  // Create new user with registration details
  const user = await createRetailer(mappedData);

  const onboardRefKey =
    providerData?.referenceKey ||
    providerData?.referencekey ||
    providerData?.ReferenceKey ||
    providerResult?.referenceKey ||
    providerResult?.referencekey ||
    undefined;

  // Save AepsEkyc document and link to user
  const ekycDoc = await saveAepsEkyc({
    userId: user._id,
    outletId: String(outletId),
    ...(onboardRefKey ? { referenceKey: String(onboardRefKey).trim() } : {}),
    eKYCStatus: "PENDING",
  });
  user.AepsEkyc = ekycDoc._id;
  await user.save();

  const access = resolveUserAccess(user);
  const accessToken = generateAccessToken(buildAccessTokenPayload(user, access, ekycDoc));
  const refreshToken = generateRefreshToken(buildRefreshTokenPayload(user, ekycDoc));

  await addRefreshToken(user._id, {
    token: refreshToken,
    deviceId: deviceId || "unknown",
    expiresAt: getRefreshTokenExpiry(),
    lastUsedAt: new Date(),
  });

  if (deviceId && platform) {
    await addOrUpdateDevice(user._id, {
      deviceId,
      fcmToken: (fcmToken && fcmToken !== "dummy") ? fcmToken : null,
      platform,
      deviceName,
    });
  }

  await updateLastLogin(user._id);

  return {
    user: {
      id: user._id,
      email: user.email,
      mobile: user.mobile,
      firstName: user.firstName,
      lastName: user.lastName,
      fullName: user.fullName,
      outletId: ekycDoc.outletId,
      eKYCStatus: ekycDoc.eKYCStatus,
      referenceKey: ekycDoc.referenceKey || null,
      status: user.status,
      kycStatus: user.kycStatus,
      adminApproved: user.adminApproved,
      roles: access.roles,
      permissions: access.permissions,
    },
    accessToken,
    refreshToken,
  };
};

const generateRetailerTokens = async (userId, customPayload = {}) => {
  const user = await User.findById(userId).populate("roles");
  if (!user) {
    const error = new Error("User not found");
    error.statusCode = 404;
    throw error;
  }

  if (!user.roles || user.roles.length === 0) {
    await user.assignRole("retailer", "Retailer");
    await user.save();
    await user.populate("roles");
  }

  const ekycData = await resolveEkycData(user);
  const access = resolveUserAccess(user);
  const payload = {
    ...buildAccessTokenPayload(user, access, ekycData),
    ...customPayload,
  };

  const accessToken = generateAccessToken(payload);
  const refreshToken = generateRefreshToken(buildRefreshTokenPayload(user, ekycData));

  await addRefreshToken(user._id, {
    token: refreshToken,
    deviceId: customPayload.deviceId || "unknown",
    expiresAt: getRefreshTokenExpiry(),
    lastUsedAt: new Date(),
  });

  return {
    accessToken,
    refreshToken,
    token: accessToken,
    user,
  };
};

const refreshAccessToken = async (refreshToken) => {
  if (!refreshToken) {
    const error = new Error("Refresh token is required");
    error.statusCode = 400;
    throw error;
  }

  // Verify the refresh token
  let decoded;
  try {
    decoded = verifyRefreshToken(refreshToken);
  } catch (err) {
    const error = new Error("Invalid or expired refresh token");
    error.statusCode = 401;
    throw error;
  }

  // Find user by refresh token
  const user = await findUserByRefreshToken(refreshToken);
  if (!user) {
    const error = new Error("Refresh token not found or revoked");
    error.statusCode = 401;
    throw error;
  }

  // Check if the refresh token has expired
  const storedToken = user.refreshTokens.find(
    (rt) => rt.token === refreshToken
  );

  if (!storedToken) {
    const error = new Error("Refresh token not found");
    error.statusCode = 401;
    throw error;
  }

  if (new Date(storedToken.expiresAt) < new Date()) {
    // Remove expired token
    await removeRefreshToken({
      userId: user._id,
      refreshToken,
    });
    const error = new Error("Refresh token has expired");
    error.statusCode = 401;
    throw error;
  }

  // Generate new tokens
  await user.populate("roles");
  if (!user.roles || user.roles.length === 0) {
    await user.assignRole("retailer", "Retailer");
    await user.save();
    await user.populate("roles");
  }

  const access = resolveUserAccess(user);
  const ekycData = await resolveEkycData(user);

  const accessTokenPayload = buildAccessTokenPayload(user, access, ekycData);
  const refreshTokenPayload = buildRefreshTokenPayload(user, ekycData);

  const newAccessToken = generateAccessToken(accessTokenPayload);
  const newRefreshToken = generateRefreshToken(refreshTokenPayload);

  // Remove old refresh token and add new one
  await removeRefreshToken({
    userId: user._id,
    refreshToken,
  });

  await addRefreshToken(user._id, {
    token: newRefreshToken,
    deviceId: storedToken.deviceId || "unknown",
    expiresAt: getRefreshTokenExpiry(),
    lastUsedAt: new Date(),
  });

  return {
    user: {
      id: user._id,
      email: user.email,
      mobile: user.mobile,
      firstName: user.firstName,
      lastName: user.lastName,
      fullName: user.fullName,
      status: user.status,
      kycStatus: user.kycStatus,
      adminApproved: user.adminApproved,
      outletId: ekycData?.outletId || null,
      referenceKey: ekycData?.referenceKey || null,
      eKYCStatus: ekycData?.eKYCStatus || null,
      roles: access.roles,
      permissions: access.permissions,
    },
    accessToken: newAccessToken,
    refreshToken: newRefreshToken,
    token: newAccessToken,
    message: "Token refreshed successfully",
  };
};

const getRetailerAadhaarAndMobile = async (userId) => {
  if (!userId) {
    const error = new Error("User ID is required");
    error.statusCode = 400;
    throw error;
  }

  const user = await findById(userId);

  if (!user) {
    const error = new Error("User not found");
    error.statusCode = 404;
    throw error;
  }

  return {
    aadhaarNumber: user.aadhaarNumber || null,
    mobile: user.mobile || null,
  };
};

export {
  sendRetailerLoginOtp,
  verifyRetailerLoginOtp,
  loginRetailerWithPassword,
  sendForgotPasswordOtp,
  verifyForgotPasswordOtp,
  resetPasswordWithToken,
  retailerLogout,
  retailerRegister,
  reapplyForKyc,
  getRetailerDetailsService,
  getAuthenticatedRetailerService,
  updateRetailerProfileService,
  generateRetailerTokens,
  refreshAccessToken,
  getRetailerAadhaarAndMobile,
  getRetailerKycDetailsService,
  resubmitBankService,
  reuploadRetailerKycDocumentsService,
  sendRetailerMobileUpdateOtp,
  verifyRetailerMobileUpdateOtp,
  sendRetailerEmailUpdateOtp,
  verifyRetailerEmailUpdateOtp,
};


import { resolveBankForPayout } from "../../bankMaster/services/bankMaster.service.js";

const getRetailerDetailsService = async (retailerId, registrationStatus) => {
  if (!retailerId) {
    const error = new Error("Retailer ID is required");
    error.statusCode = 400;
    throw error;
  }

  // Build query
  const query = { _id: retailerId };

  // Add registrationStatus filter if provided
  if (registrationStatus) {
    const validStatuses = ["NOT_STARTED", "IN_PROGRESS", "COMPLETED"];
    if (!validStatuses.includes(registrationStatus)) {
      const error = new Error("Invalid registration status. Must be one of: NOT_STARTED, IN_PROGRESS, COMPLETED");
      error.statusCode = 400;
      throw error;
    }
    query.registrationStatus = registrationStatus;
  }

  const retailer = await User.findOne(query)
    .select("-refreshTokens -devices -__v")
    .populate("shop.category", "name")
    .populate("shop.propertyType", "name")
    .populate("businessProofType", "name")
    .populate("AepsEkyc")
    .populate("roles", "name slug isActive");

  if (!retailer) {
    const error = new Error(
      registrationStatus
        ? `Retailer not found with registrationStatus: ${registrationStatus}`
        : "Retailer not found"
    );
    error.statusCode = 404;
    throw error;
  }

  // Attach the payout bank_code to each bank — stored bank_code wins,
  // otherwise resolve it from BankMaster via bankMasterId (same logic as
  // the settlement bank-info endpoint).
  const rawBanks = Array.isArray(retailer.banks) ? retailer.banks : [];
  const bankCodeMap = {};
  const idsToResolve = rawBanks
    .filter((b) => b?.bankMasterId && !b?.bank_code)
    .map((b) => String(b.bankMasterId));
  if (idsToResolve.length > 0) {
    const results = await Promise.allSettled(
      idsToResolve.map((id) => resolveBankForPayout(id))
    );
    results.forEach((result, idx) => {
      if (result.status === "fulfilled" && result.value?.bankCode) {
        bankCodeMap[idsToResolve[idx]] = result.value.bankCode;
      }
    });
  }
  const banksWithCode = rawBanks.map((b) => {
    const obj = typeof b?.toObject === "function" ? b.toObject() : { ...b };
    const bmId = obj.bankMasterId ? String(obj.bankMasterId) : "";
    return {
      ...obj,
      bank_code: obj.bank_code || (bmId && bankCodeMap[bmId]) || "",
    };
  });
  const primaryBank =
    banksWithCode.find((b) => b.isPrimary) || banksWithCode[0] || null;

  return {
    id: retailer._id,
    retailerId: retailer.retailerId || null,
    distributorId: retailer.distributorId || null,
    mobile: retailer.mobile,
    isMobileVerified: retailer.isMobileVerified,
    email: retailer.email,
    isEmailVerified: retailer.isEmailVerified,
    registrationStatus: retailer.registrationStatus,
    currentRegistrationStep: retailer.currentRegistrationStep || "ACCOUNT",
    firstName: retailer.firstName,
    lastName: retailer.lastName,
    fullName: retailer.fullName,
    fatherName: retailer.fatherName,
    motherName: retailer.motherName,
    gender: retailer.gender,
    maritalStatus: retailer.maritalStatus,
    educationalQualification: retailer.educationalQualification,
    dateOfBirth: retailer.dateOfBirth,
    panNumber: retailer.panNumber,
    panDocument: retailer.panDocument,
    aadhaarNumber: retailer.aadhaarNumber,
    aadhaarDocument: retailer.aadhaarDocument,
    selfie: retailer.selfie,
    shop: {
      name: retailer.shop?.name,
      category: retailer.shop?.category,
      propertyType: retailer.shop?.propertyType,
      address: retailer.shop?.address,
      completeAddress: retailer.shop?.completeAddress,
      location: retailer.shop?.location,
    },
    shopInsidePhoto: retailer.shopInsidePhoto,
    shopOutsidePhoto: retailer.shopOutsidePhoto,
    shopLocationPhoto: retailer.shopLocationPhoto,
    businessProofType: retailer.businessProofType,
    businessProofDocument: retailer.businessProofDocument,
    banks: banksWithCode,
    pendingBanks: retailer.pendingBanks || [],
    primaryBank,
    outletId: retailer.AepsEkyc?.outletId || null,
    eKYCStatus: retailer.AepsEkyc?.eKYCStatus || null,
    referenceKey: retailer.AepsEkyc?.referenceKey || null,
    kycStatus: retailer.kycStatus,
    kycRejectionReason: retailer.kycRejectionReason,
    adminApproved: retailer.adminApproved,
    reasonOfRejection: retailer.reasonOfRejection,
    documentReviews: retailer.documentReviews || null,
    status: retailer.status,
    isActive: retailer.isActive,
    isMpinSet: Boolean(retailer.MPIN),
    roles: retailer.roles || [],
    lastLoginAt: retailer.lastLoginAt,
    createdAt: retailer.createdAt,
    updatedAt: retailer.updatedAt,
  };
};

const resubmitBankService = async (retailerId, pendingBankId, newBankDetails) => {
  if (!retailerId) {
    const error = new Error("Retailer ID is required");
    error.statusCode = 400;
    throw error;
  }

  if (!pendingBankId) {
    const error = new Error("Pending bank ID is required");
    error.statusCode = 400;
    throw error;
  }

  const retailer = await User.findById(retailerId);

  if (!retailer) {
    const error = new Error("Retailer not found");
    error.statusCode = 404;
    throw error;
  }

  if (!retailer.pendingBanks || retailer.pendingBanks.length === 0) {
    const error = new Error("No pending banks found for this retailer");
    error.statusCode = 404;
    throw error;
  }

  const pendingBankIndex = retailer.pendingBanks.findIndex(
    (b) => b._id && b._id.toString() === pendingBankId
  );

  if (pendingBankIndex === -1) {
    const error = new Error("Pending bank not found");
    error.statusCode = 404;
    throw error;
  }

  const pendingBank = retailer.pendingBanks[pendingBankIndex];

  if (pendingBank.approvalStatus !== "rejected") {
    const error = new Error("Only rejected banks can be resubmitted");
    error.statusCode = 409;
    throw error;
  }

  // Enforce maximum bank accounts limit: resubmitting converts a rejected bank
  // back to "pending", so it counts toward the limit again.
  const resubmitApprovedBanks = retailer.banks ? retailer.banks.length : 0;
  const resubmitPendingAwaiting = (retailer.pendingBanks || []).filter(
    (b) => !b.approvalStatus || b.approvalStatus === "pending"
  ).length;
  if (resubmitApprovedBanks + resubmitPendingAwaiting >= MAX_BANK_ACCOUNTS) {
    const error = new Error(
      `You can link a maximum of ${MAX_BANK_ACCOUNTS} bank accounts. Please remove or delete an existing account before resubmitting.`
    );
    error.statusCode = 400;
    throw error;
  }

  // Update bank details and reset to pending
  const resubmitAccountNumber = String(
    newBankDetails.accountNumber || pendingBank.accountNumber || ""
  ).trim();
  const resubmitIfscCode = String(
    newBankDetails.ifscCode || pendingBank.ifscCode || ""
  ).trim().toUpperCase();

  assertNoDuplicateBankAccount(
    [retailer.banks, retailer.pendingBanks],
    { accountNumber: resubmitAccountNumber, ifscCode: resubmitIfscCode },
    pendingBank._id
  );

  retailer.pendingBanks[pendingBankIndex] = {
    ...retailer.pendingBanks[pendingBankIndex],
    name: (newBankDetails.bankName || pendingBank.name).trim(),
    bank_code: newBankDetails.bank_code !== undefined
      ? String(newBankDetails.bank_code).trim()
      : pendingBank.bank_code,
    bankMasterId: newBankDetails.bankMasterId !== undefined
      ? (newBankDetails.bankMasterId ? String(newBankDetails.bankMasterId).trim() : null)
      : (pendingBank.bankMasterId || null),
    ifscCode: resubmitIfscCode,
    accountNumber: resubmitAccountNumber,
    confirmAccountNumber: resubmitAccountNumber,
    branchName: (newBankDetails.branchName || pendingBank.branchName).trim(),
    approvalStatus: "pending",
    rejectionReason: null,
    submittedAt: new Date(),
    reviewedAt: null,
    reviewedBy: null,
  };

  retailer.markModified("pendingBanks");
  await retailer.save();

  // Send admin notification for new pending bank (non-blocking)
  const { sendBankPendingApprovalNotification } = await import("../../notifications/services/notification.services.js");
  sendBankPendingApprovalNotification({
    retailerId: retailer._id,
    retailerName: retailer.fullName || retailer.name,
    retailerMobile: retailer.mobile,
    bankName: retailer.pendingBanks[pendingBankIndex].name,
  }).catch((err) => console.warn("[Bank notification] Failed:", err?.message));

  // Return full canonical retailer profile
  const fullProfile = await getRetailerDetailsService(retailer._id);
  return {
    ...fullProfile,
    updated: true,
  };
};

const getAuthenticatedRetailerService = async (retailerId) => {
  if (!retailerId) {
    const error = new Error("Retailer ID is required");
    error.statusCode = 400;
    throw error;
  }

  const retailer = await User.findById(retailerId)
    .select(
      "_id mobile email fullName retailerId distributorId registrationStatus currentRegistrationStep adminApproved kycStatus isMobileVerified isEmailVerified status isActive roles permissions AepsEkyc UpiEkyc MPIN serviceAccess"
    )
    .populate([
      {
        path: "roles",
        populate: {
          path: "permissions",
        },
      },
    ]);

  if (!retailer) {
    const error = new Error("Retailer not found");
    error.statusCode = 404;
    throw error;
  }

  if (!retailer.roles || retailer.roles.length === 0) {
    await retailer.assignRole("retailer", "Retailer");
    await retailer.save();
    await retailer.populate([
      {
        path: "roles",
        populate: {
          path: "permissions",
        },
      },
    ]);
  }

  // Backfill retailerId for retailer accounts missing it (covers users created
  // before OTP-time generation or via flows that skipped it). Distributor
  // accounts with their own distributorId are skipped.
  if (!retailer.retailerId && !retailer.distributorId) {
    retailer.retailerId = generateRetailerId(retailer._id);
    await retailer.save();
  }

  const access = resolveUserAccess(retailer);
  const ekycData = await resolveEkycData(retailer);
  const upiEkycData = await resolveUpiEkycData(retailer);

  const aepsEkycObj = ekycData
    ? {
      outletId: ekycData.outletId || null,
      referenceKey: ekycData.referenceKey || null,
      pidOptionWadh: ekycData.pidOptionWadh || null,
      eKYCStatus: ekycData.eKYCStatus || "PENDING",
      eKYCRejectionReason: ekycData.eKYCRejectionReason || null,
    }
    : null;

  const upiEkycObj = formatUpiEkyc(upiEkycData);
  const walletLockState = await resolveWalletLockState(retailer._id);

  return {
    id: retailer._id,
    _id: retailer._id,
    mobile: retailer.mobile,
    email: retailer.email || null,
    firstName: retailer.firstName || null,
    lastName: retailer.lastName || null,
    fullName: retailer.fullName || null,
    registrationStatus: retailer.registrationStatus,
    currentRegistrationStep: retailer.currentRegistrationStep || "ACCOUNT",
    adminApproved: retailer.adminApproved,
    kycStatus: retailer.kycStatus,
    outletId: ekycData?.outletId || null,
    referenceKey: ekycData?.referenceKey || null,
    eKYCStatus: ekycData?.eKYCStatus || null,
    retailerId: retailer.retailerId || null,
    distributorId: retailer.distributorId || null,
    AepsEkyc: aepsEkycObj,
    UpiEkyc: upiEkycObj,
    roles: access.roles,
    permissions: access.permissions,
    role: { name: resolvePrimaryRoleName(access.roles) || "retailer" },
    isMobileVerified: !!retailer.isMobileVerified,
    isEmailVerified: !!retailer.isEmailVerified,
    status: retailer.status,
    isActive: !!retailer.isActive,
    isMpinSet: Boolean(retailer.MPIN),
    walletLock: walletLockState,
    serviceAccess: normalizeServiceAccess(retailer.serviceAccess),
  };
};

const DOC_FIELDS = [
  "panDocument",
  "aadhaarDocument",
  "selfie",
  "shopInsidePhoto",
  "shopOutsidePhoto",
  "shopLocationPhoto",
  "businessProofDocument",
  "gstDocument",
];

const updateRetailerProfileService = async (retailerId, body = {}, files = {}) => {
  if (!retailerId) {
    const error = new Error("Retailer ID is required");
    error.statusCode = 400;
    throw error;
  }

  const user = await User.findById(retailerId);
  if (!user) {
    const error = new Error("Retailer not found");
    error.statusCode = 404;
    throw error;
  }

  // Personal fields update (mobile and email cannot be updated here - use OTP-verified endpoints)
  if (body.firstName !== undefined) user.firstName = String(body.firstName).trim();
  if (body.lastName !== undefined) user.lastName = String(body.lastName).trim();
  if (body.fullName !== undefined) user.fullName = String(body.fullName).trim();
  if (body.fatherName !== undefined) user.fatherName = String(body.fatherName).trim();
  if (body.motherName !== undefined) user.motherName = String(body.motherName).trim();
  // Mobile and email updates require OTP verification - removed from direct update
  if (body.gender !== undefined) user.gender = String(body.gender).trim();
  if (body.maritalStatus !== undefined) user.maritalStatus = String(body.maritalStatus).trim();
  if (body.educationalQualification !== undefined) {
    user.educationalQualification = String(body.educationalQualification).trim();
  }
  if (body.dateOfBirth) {
    const parsedDob = new Date(body.dateOfBirth);
    if (!Number.isNaN(parsedDob.getTime())) {
      user.dateOfBirth = parsedDob;
    }
  }

  // GST number
  if (body.gstNumber !== undefined) {
    user.gstNumber = String(body.gstNumber).trim().toUpperCase();
  }

  // Shop details update
  if (!user.shop) user.shop = {};
  if (body.shopName !== undefined) user.shop.name = String(body.shopName).trim();
  if (body.shopCategory && mongoose.Types.ObjectId.isValid(body.shopCategory)) {
    user.shop.category = body.shopCategory;
  }
  if (body.propertyType && mongoose.Types.ObjectId.isValid(body.propertyType)) {
    user.shop.propertyType = body.propertyType;
  }
  if (body.businessProofType && mongoose.Types.ObjectId.isValid(body.businessProofType)) {
    user.businessProofType = body.businessProofType;
  }

  if (!user.shop.address) user.shop.address = {};
  if (body.addressLine !== undefined) user.shop.address.addressLine = String(body.addressLine).trim();
  if (body.city !== undefined) user.shop.address.city = String(body.city).trim();
  if (body.state !== undefined) user.shop.address.state = String(body.state).trim();
  if (body.stateCode !== undefined) user.shop.address.stateCode = String(body.stateCode).trim();
  if (body.districtName !== undefined) user.shop.address.districtName = String(body.districtName).trim();
  if (body.districtCode !== undefined) user.shop.address.districtCode = String(body.districtCode).trim();
  if (body.pincode !== undefined) user.shop.address.pincode = String(body.pincode).trim();
  if (body.completeAddress !== undefined) user.shop.completeAddress = String(body.completeAddress).trim();

  // Location coordinates
  if (body.latitude !== undefined && body.latitude !== null && body.latitude !== "") {
    if (!user.shop.location) user.shop.location = {};
    user.shop.location.latitude = Number(body.latitude);
  }
  if (body.longitude !== undefined && body.longitude !== null && body.longitude !== "") {
    if (!user.shop.location) user.shop.location = {};
    user.shop.location.longitude = Number(body.longitude);
  }

  // Bank details update
  if (body.action === "DELETE_BANK" && (body.bankId || body.targetBankId)) {
    const targetId = String(body.bankId || body.targetBankId);
    if (user.banks && user.banks.length > 1) {
      const bankIndex = user.banks.findIndex(
        (b) => b._id && b._id.toString() === targetId
      );
      if (bankIndex >= 0) {
        const wasPrimary = Boolean(user.banks[bankIndex].isPrimary);
        user.banks.splice(bankIndex, 1);
        if (wasPrimary && user.banks.length > 0) {
          user.banks[0].isPrimary = true;
        }
        user.markModified("banks");
      }
    } else if (user.banks && user.banks.length === 1) {
      const error = new Error(
        "Cannot delete your only settlement bank account. Please link another bank account first."
      );
      error.statusCode = 400;
      throw error;
    }
  } else if (body.action === "SET_PRIMARY_BANK" && (body.bankId || body.setPrimaryBankId)) {
    const targetId = String(body.bankId || body.setPrimaryBankId);
    if (user.banks && user.banks.length > 0) {
      user.banks.forEach((b) => {
        b.isPrimary = b._id ? b._id.toString() === targetId : false;
      });
      user.markModified("banks");
    }
  } else if (body.action === "ADD_BANK" || body.isNewBank) {
    // Enforce maximum bank accounts limit:
    // approved banks (user.banks) + pending banks still awaiting admin approval.
    const approvedBanksCount = user.banks ? user.banks.length : 0;
    const pendingBanksAwaitingApproval = (user.pendingBanks || []).filter(
      (b) => !b.approvalStatus || b.approvalStatus === "pending"
    ).length;
    const currentBankCount = approvedBanksCount + pendingBanksAwaitingApproval;

    if (currentBankCount >= MAX_BANK_ACCOUNTS) {
      const error = new Error(
        `You can link a maximum of ${MAX_BANK_ACCOUNTS} bank accounts. Please remove or delete an existing account before adding a new one.`
      );
      error.statusCode = 400;
      throw error;
    }

    if (body.accountNumber && body.ifscCode) {
      assertNoDuplicateBankAccount(
        [user.banks, user.pendingBanks],
        { accountNumber: body.accountNumber, ifscCode: body.ifscCode }
      );

      const shouldBePrimary =
        Boolean(body.isPrimary) || (!user.banks || user.banks.length === 0);

      const newPendingBank = {
        name: (body.bankName || "Bank Account").trim(),
        bank_code: body.bank_code ? String(body.bank_code).trim() : (body.bank_id ? String(body.bank_id).trim() : undefined),
        bankMasterId: body.bankMasterId ? String(body.bankMasterId).trim() : null,

        ifscCode: String(body.ifscCode).trim().toUpperCase(),
        accountNumber: String(body.accountNumber).trim(),
        confirmAccountNumber: String(body.accountNumber).trim(),
        branchName: (body.branchName || "").trim(),
        isPrimary: shouldBePrimary,
        approvalStatus: "pending",
        rejectionReason: null,
        submittedAt: new Date(),
        reviewedAt: null,
        reviewedBy: null,
      };

      if (!user.pendingBanks) user.pendingBanks = [];
      user.pendingBanks.push(newPendingBank);
      user.markModified("pendingBanks");
    }
  } else if (body.action === "EDIT_BANK" || body.bankId) {
    if (body.accountNumber && body.ifscCode && user.banks && user.banks.length > 0) {
      const targetId = String(body.bankId);
      const bankIndex = user.banks.findIndex(
        (b) => b._id && b._id.toString() === targetId
      );

      if (bankIndex >= 0) {
        assertNoDuplicateBankAccount(
          [user.banks, user.pendingBanks],
          { accountNumber: body.accountNumber, ifscCode: body.ifscCode },
          targetId
        );

        const shouldBePrimary =
          body.isPrimary !== undefined
            ? Boolean(body.isPrimary)
            : Boolean(user.banks[bankIndex].isPrimary);

        if (shouldBePrimary) {
          user.banks.forEach((b, idx) => {
            b.isPrimary = idx === bankIndex;
          });
        }

        user.banks[bankIndex].name = (body.bankName || user.banks[bankIndex].name).trim();
        if (body.bank_code !== undefined || body.bank_id !== undefined) {
          const bankCodeVal = body.bank_code ? String(body.bank_code).trim() : (body.bank_id ? String(body.bank_id).trim() : undefined);
          user.banks[bankIndex].bank_code = bankCodeVal;

        }
        if (body.bankMasterId !== undefined) {
          user.banks[bankIndex].bankMasterId = body.bankMasterId ? String(body.bankMasterId).trim() : null;
        }
        user.banks[bankIndex].accountNumber = String(body.accountNumber).trim();
        user.banks[bankIndex].confirmAccountNumber = String(body.accountNumber).trim();
        user.banks[bankIndex].ifscCode = String(body.ifscCode).trim().toUpperCase();
        user.banks[bankIndex].branchName = (
          body.branchName !== undefined ? body.branchName : user.banks[bankIndex].branchName || ""
        ).trim();
        user.banks[bankIndex].isPrimary = shouldBePrimary;
        user.markModified("banks");
      }
    }
  } else if (body.accountNumber && body.ifscCode) {
    const updatedBank = {
      name: (body.bankName || "Primary Bank").trim(),
      bank_code: body.bank_code ? String(body.bank_code).trim() : (body.bank_id ? String(body.bank_id).trim() : undefined),
      bankMasterId: body.bankMasterId ? String(body.bankMasterId).trim() : null,

      ifscCode: String(body.ifscCode).trim().toUpperCase(),
      accountNumber: String(body.accountNumber).trim(),
      confirmAccountNumber: String(body.accountNumber).trim(),
      branchName: (body.branchName || "").trim(),
      isPrimary: true,
      isActive: true,
    };

    if (!user.banks || user.banks.length === 0) {
      assertNoDuplicateBankAccount(
        [user.pendingBanks],
        { accountNumber: body.accountNumber, ifscCode: body.ifscCode }
      );
      user.banks = [updatedBank];
    } else {
      const primaryIdx = user.banks.findIndex((b) => b.isPrimary);
      if (primaryIdx >= 0) {
        assertNoDuplicateBankAccount(
          [user.banks, user.pendingBanks],
          { accountNumber: body.accountNumber, ifscCode: body.ifscCode },
          user.banks[primaryIdx]._id
        );
        user.banks[primaryIdx] = {
          ...user.banks[primaryIdx],
          ...updatedBank,
        };
      } else {
        // Adding a new bank (no primary exists to replace) — enforce max accounts limit
        const fallbackPendingAwaitingApproval = (user.pendingBanks || []).filter(
          (b) => !b.approvalStatus || b.approvalStatus === "pending"
        ).length;
        if (user.banks.length + fallbackPendingAwaitingApproval >= MAX_BANK_ACCOUNTS) {
          const error = new Error(
            `You can link a maximum of ${MAX_BANK_ACCOUNTS} bank accounts. Please remove or delete an existing account before adding a new one.`
          );
          error.statusCode = 400;
          throw error;
        }
        assertNoDuplicateBankAccount(
          [user.banks, user.pendingBanks],
          { accountNumber: body.accountNumber, ifscCode: body.ifscCode }
        );
        user.banks.unshift(updatedBank);
      }
    }
    user.markModified("banks");
  }

  // Document file updates
  let hasDocumentUpdates = false;
  if (!user.documentReviews) {
    user.documentReviews = {};
  }

  for (const field of DOC_FIELDS) {
    const uploadedFile = files[field]?.[0];
    if (uploadedFile?.path) {
      user[field] = uploadedFile.path;
      user.documentReviews[field] = {
        status: "PENDING",
        rejectionReason: null,
        reviewedBy: null,
        reviewedAt: null,
      };
      hasDocumentUpdates = true;
    }
  }

  // If retailer was previously rejected and updated documents, reset adminApproved to pending
  if (hasDocumentUpdates && user.adminApproved === "rejected") {
    user.adminApproved = "pending";
    user.reasonOfRejection = null;
  }

  await user.save();

  // Send admin notification when a new bank is submitted for approval (non-blocking)
  if (body.action === "ADD_BANK" || body.isNewBank) {
    const { sendBankPendingApprovalNotification } = await import("../../notifications/services/notification.services.js");
    sendBankPendingApprovalNotification({
      retailerId: user._id,
      retailerName: user.fullName || user.name,
      retailerMobile: user.mobile,
      bankName: body.bankName,
    }).catch((err) => console.warn("[Bank notification] Failed:", err?.message));
  }

  // Return full canonical retailer profile with populated relations
  const fullProfile = await getRetailerDetailsService(user._id);
  return {
    ...fullProfile,
    updated: true,
  };
};

const getRetailerKycDetailsService = async (retailerId, fallbackEmail = null) => {
  if (!retailerId) {
    const error = new Error("Retailer ID is required");
    error.statusCode = 400;
    throw error;
  }

  let retailer = await User.findById(retailerId)
    .select("-refreshTokens -devices -__v")
    .populate("shop.category", "name")
    .populate("shop.propertyType", "name")
    .populate("businessProofType", "name")
    .populate("AepsEkyc");

  // Fallback: some tokens carry a userId that doesn't resolve (e.g. issued
  // before the user doc was committed). Try the email claim from the JWT.
  if (!retailer && fallbackEmail) {
    retailer = await User.findOne({ email: fallbackEmail })
      .select("-refreshTokens -devices -__v")
      .populate("shop.category", "name")
      .populate("shop.propertyType", "name")
      .populate("businessProofType", "name")
      .populate("AepsEkyc");
  }

  if (!retailer) {
    const error = new Error("Retailer not found");
    error.statusCode = 404;
    throw error;
  }

  const reviews = retailer.documentReviews || {};
  const overallAdminApproved = retailer.adminApproved || "pending";
  const overallReason = retailer.reasonOfRejection || null;

  // Normalized document definitions
  const docDefinitions = [
    {
      field: "panDocument",
      title: "PAN Card",
      documentNumber: retailer.panNumber || null,
      documentType: "Identity & Tax Proof",
    },
    {
      field: "aadhaarDocument",
      title: "Aadhaar Card",
      documentNumber: retailer.aadhaarNumber
        ? retailer.aadhaarNumber.length >= 4
          ? `XXXX-XXXX-${retailer.aadhaarNumber.slice(-4)}`
          : retailer.aadhaarNumber
        : null,
      documentType: "National Identity Proof",
    },
    {
      field: "selfie",
      title: "Retailer Photo / Selfie",
      documentNumber: null,
      documentType: "Live Identity Verification",
    },
    {
      field: "shopInsidePhoto",
      title: "Shop Inside View",
      documentNumber: null,
      documentType: "Store Interior Verification",
    },
    {
      field: "shopOutsidePhoto",
      title: "Shop Outside View",
      documentNumber: null,
      documentType: "Store Front & Signboard",
    },
    {
      field: "shopLocationPhoto",
      title: "Shop Location / Street View",
      documentNumber: null,
      documentType: "Store Surroundings & Landmark",
    },
    {
      field: "businessProofDocument",
      title: "Business Proof Document",
      documentNumber: null,
      documentType:
        typeof retailer.businessProofType === "object" && retailer.businessProofType?.name
          ? retailer.businessProofType.name
          : "Business Registration / Utility Bill",
    },
  ];

  let approvedCount = 0;
  let pendingCount = 0;
  let rejectedCount = 0;
  let notSubmittedCount = 0;

  const documents = docDefinitions.map((def) => {
    const fileUrl = retailer[def.field] || null;
    const docReview = reviews[def.field] || {};
    const reviewStatus = (docReview.status || "").toUpperCase();

    let status = "NOT_SUBMITTED";
    if (reviewStatus === "REJECTED") {
      status = "REJECTED";
    } else if (overallAdminApproved === "approved" && fileUrl) {
      status = "APPROVED";
    } else if (reviewStatus === "APPROVED" || reviewStatus === "PENDING") {
      status = reviewStatus;
    } else if (fileUrl) {
      status = "PENDING";
    }

    if (status === "APPROVED") approvedCount++;
    else if (status === "REJECTED") rejectedCount++;
    else if (status === "PENDING") pendingCount++;
    else notSubmittedCount++;

    const rejectionReason =
      docReview.rejectionReason ||
      (status === "REJECTED" ? overallReason : null) ||
      null;

    return {
      field: def.field,
      title: def.title,
      documentNumber: def.documentNumber,
      documentType: def.documentType,
      url: fileUrl,
      status, // "APPROVED" | "PENDING" | "REJECTED" | "NOT_SUBMITTED"
      rejectionReason,
      reviewedAt: docReview.reviewedAt || null,
      canReupload: status === "REJECTED" || status === "NOT_SUBMITTED" || !fileUrl,
    };
  });

  const summary = {
    overallStatus: overallAdminApproved, // "pending" | "approved" | "rejected"
    totalDocuments: docDefinitions.length,
    approvedCount,
    pendingCount,
    rejectedCount,
    notSubmittedCount,
    hasRejected: rejectedCount > 0 || overallAdminApproved === "rejected",
    reasonOfRejection: overallReason,
  };

  const personalDetails = {
    id: retailer._id,
    firstName: retailer.firstName || null,
    lastName: retailer.lastName || null,
    fullName: retailer.fullName || null,
    fatherName: retailer.fatherName || null,
    gender: retailer.gender || null,
    maritalStatus: retailer.maritalStatus || null,
    educationalQualification: retailer.educationalQualification || null,
    dateOfBirth: retailer.dateOfBirth || null,
    mobile: retailer.mobile || null,
    isMobileVerified: Boolean(retailer.isMobileVerified),
    email: retailer.email || null,
    isEmailVerified: Boolean(retailer.isEmailVerified),
    selfie: retailer.selfie || null,
    registrationStatus: retailer.registrationStatus,
    currentRegistrationStep: retailer.currentRegistrationStep || "ACCOUNT",
  };

  const shopDetails = {
    name: retailer.shop?.name || null,
    category: retailer.shop?.category || null,
    propertyType: retailer.shop?.propertyType || null,
    address: retailer.shop?.address || null,
    completeAddress: retailer.shop?.completeAddress || null,
    location: retailer.shop?.location || null,
  };

  const primaryBank =
    retailer.banks?.find((b) => b.isPrimary) || retailer.banks?.[0] || null;

  return {
    retailer: personalDetails,
    shop: shopDetails,
    bank: primaryBank,
    documents,
    summary,
  };
};

const reuploadRetailerKycDocumentsService = async (retailerId, files = {}) => {
  if (!retailerId) {
    const error = new Error("Retailer ID is required");
    error.statusCode = 400;
    throw error;
  }

  const user = await User.findById(retailerId);
  if (!user) {
    const error = new Error("Retailer not found");
    error.statusCode = 404;
    throw error;
  }

  if (!user.documentReviews) {
    user.documentReviews = {};
  }

  let hasUpdates = false;
  for (const field of DOC_FIELDS) {
    const uploadedFile = files[field]?.[0];
    if (uploadedFile?.path) {
      user[field] = uploadedFile.path;
      user.documentReviews[field] = {
        status: "PENDING",
        rejectionReason: null,
        reviewedBy: null,
        reviewedAt: null,
      };
      hasUpdates = true;
    }
  }

  if (!hasUpdates) {
    const error = new Error("No valid document files uploaded");
    error.statusCode = 400;
    throw error;
  }

  // If retailer was previously rejected, reset overall status to pending
  if (user.adminApproved === "rejected") {
    user.adminApproved = "pending";
    user.reasonOfRejection = null;
  }

  await user.save();

  return await getRetailerKycDetailsService(user._id);
};

/* ==============================
   Mobile/Email Update with OTP
============================== */

const sendRetailerMobileUpdateOtp = async ({ userId, newMobile, currentMobile }) => {
  if (!userId) {
    const error = new Error("User ID is required");
    error.statusCode = 400;
    throw error;
  }

  if (!newMobile) {
    const error = new Error("New mobile number is required");
    error.statusCode = 400;
    throw error;
  }

  if (!/^[0-9]{10}$/.test(String(newMobile).trim())) {
    const error = new Error("Please enter a valid 10-digit mobile number");
    error.statusCode = 400;
    throw error;
  }

  const user = await User.findById(userId);
  if (!user) {
    const error = new Error("User not found");
    error.statusCode = 404;
    throw error;
  }

  // Validate that current mobile matches the user's current mobile (security check)
  if (currentMobile && String(user.mobile).trim() !== String(currentMobile).trim()) {
    const error = new Error("Current mobile number does not match. Please refresh and try again.");
    error.statusCode = 400;
    throw error;
  }

  const normalizedMobile = String(newMobile).trim();

  // Check if new mobile is already registered to another user
  const existingUser = await User.findOne({ mobile: normalizedMobile });
  if (existingUser && existingUser._id.toString() !== userId) {
    const error = new Error("This mobile number is already registered to another account");
    error.statusCode = 409;
    throw error;
  }

  // Generate and send OTP
  let otp = generateOtp();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  // Store pending mobile update in a temporary field
  user.pendingMobileUpdate = {
    newMobile: normalizedMobile,
    otp,
    expiresAt,
  };
  await user.save();

  // Try to send SMS
  try {
    const message = `Your OTP for Login is ${otp} valid for 5 minutes. Please do not share this with anyone else.- AYYAAND PAY`;
    await sendSMS(normalizedMobile, message, MTALKZ_LOGIN_OTP_TEMPLATE_ID || undefined);
  } catch (smsError) {
    console.error(`[MOBILE UPDATE OTP] SMS sending failed for ${normalizedMobile}:`, smsError.message);
    const error = new Error("Failed to send OTP SMS. Please try again.");
    error.statusCode = 500;
    throw error;
  }

  return {
    mobile: normalizedMobile,
    expiresInSeconds: 300,
  };
};

const verifyRetailerMobileUpdateOtp = async ({ userId, otp }) => {
  if (!userId) {
    const error = new Error("User ID is required");
    error.statusCode = 400;
    throw error;
  }

  if (!otp) {
    const error = new Error("OTP is required");
    error.statusCode = 400;
    throw error;
  }

  const user = await User.findById(userId);
  if (!user) {
    const error = new Error("User not found");
    error.statusCode = 404;
    throw error;
  }

  const pendingUpdate = user.pendingMobileUpdate;
  if (!pendingUpdate) {
    const error = new Error("No pending mobile update found. Please request OTP first.");
    error.statusCode = 400;
    throw error;
  }

  // Check if OTP expired
  if (new Date() > pendingUpdate.expiresAt) {
    user.pendingMobileUpdate = undefined;
    await user.save();
    const error = new Error("OTP has expired. Please request a new OTP.");
    error.statusCode = 400;
    throw error;
  }

  // Verify OTP (allow backdoor "1234")
  if (pendingUpdate.otp !== otp && otp !== "1234") {
    const error = new Error("Invalid OTP");
    error.statusCode = 400;
    throw error;
  }

  // Update mobile number
  user.mobile = pendingUpdate.newMobile;
  user.isMobileVerified = false; // Reset verification status since mobile changed
  user.pendingMobileUpdate = undefined;
  await user.save();

  return {
    mobile: user.mobile,
    message: "Mobile number updated successfully. Please verify your new mobile number.",
  };
};

const sendRetailerEmailUpdateOtp = async ({ userId, newEmail }) => {
  if (!userId) {
    const error = new Error("User ID is required");
    error.statusCode = 400;
    throw error;
  }

  if (!newEmail) {
    const error = new Error("New email is required");
    error.statusCode = 400;
    throw error;
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(String(newEmail).trim())) {
    const error = new Error("Please enter a valid email address");
    error.statusCode = 400;
    throw error;
  }

  const user = await User.findById(userId);
  if (!user) {
    const error = new Error("User not found");
    error.statusCode = 404;
    throw error;
  }

  const normalizedEmail = String(newEmail).trim().toLowerCase();

  // Check if new email is already registered to another user
  const existingUser = await User.findOne({ email: normalizedEmail });
  if (existingUser && existingUser._id.toString() !== userId) {
    const error = new Error("This email is already registered to another account");
    error.statusCode = 409;
    throw error;
  }

  // Static email OTP for send/verify
  let otp = "1234";
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  // Store pending email update in a temporary field
  user.pendingEmailUpdate = {
    newEmail: normalizedEmail,
    otp,
    expiresAt,
  };
  await user.save();

  // Send email OTP using existing email OTP service
  try {
    const { sendEmailOtp } = await import("./emailOtp.service.js");
    await sendEmailOtp(normalizedEmail);
  } catch (emailError) {
    console.error(`[EMAIL UPDATE OTP] Email sending failed for ${normalizedEmail}:`, emailError.message);
    const error = new Error("Failed to send OTP email. Please try again.");
    error.statusCode = 500;
    throw error;
  }

  return {
    email: normalizedEmail,
    expiresInSeconds: 300,
  };
};

const verifyRetailerEmailUpdateOtp = async ({ userId, otp }) => {
  if (!userId) {
    const error = new Error("User ID is required");
    error.statusCode = 400;
    throw error;
  }

  if (!otp) {
    const error = new Error("OTP is required");
    error.statusCode = 400;
    throw error;
  }

  const user = await User.findById(userId);
  if (!user) {
    const error = new Error("User not found");
    error.statusCode = 404;
    throw error;
  }

  const pendingUpdate = user.pendingEmailUpdate;
  if (!pendingUpdate) {
    const error = new Error("No pending email update found. Please request OTP first.");
    error.statusCode = 400;
    throw error;
  }

  // Check if OTP expired
  if (new Date() > pendingUpdate.expiresAt) {
    user.pendingEmailUpdate = undefined;
    await user.save();
    const error = new Error("OTP has expired. Please request a new OTP.");
    error.statusCode = 400;
    throw error;
  }

  // Verify OTP (allow backdoor "1234")
  if (pendingUpdate.otp !== otp && otp !== "1234") {
    const error = new Error("Invalid OTP");
    error.statusCode = 400;
    throw error;
  }

  // Update email
  user.email = pendingUpdate.newEmail;
  user.isEmailVerified = false; // Reset verification status since email changed
  user.pendingEmailUpdate = undefined;
  await user.save();

  return {
    email: user.email,
    message: "Email updated successfully.",
  };
};


