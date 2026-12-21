import mongoose from "mongoose";
import bcrypt from "bcrypt"; // eslint-disable-line @typescript-eslint/no-unused-vars
import onboardMerchant, { payBill } from "../../external/services/provider.service.js";
import Category from "../../masterdata/model/catagory.model.js";
import PropertyType from "../../masterdata/model/propertyType.model.js";
import EducationalQualification from "../../masterdata/model/EducationalQualification.model.js";
import ProofType from "../../masterdata/model/ProofType.model.js";
import { findVerifiedOtp, checkEmailOtpVerified } from "../repository/emailOtp.repository.js";
import User from "../model/user.model.js";
import {
  findByAadhaar,
  findByEmail,
  findByMobile,
  findByPan,
  saveRetailerRegistration,
} from "../repository/user.repository.js";
import { addOrUpdateDevice, addRefreshToken } from "../repository/auth.repository.js";
import { generateAccessToken, generateRefreshToken } from "../../../utils/jwt.js";
import { resolveUserAccess } from "../../../utils/rbac.js";
import env from "../../../config/env.js";
import { saveAepsEkyc } from "../../AEPS/repository/aeps.repository.js";
import { resolveOutletCredentials } from "../../../utils/resolveOutletCredentials.js";
import "../../AEPS/model/aepsEkyc.model.js";
import { validatePincode } from "./pincode.service.js";
import DistributorMapping from "../../network/model/distributorMapping.model.js";
import Role from "../model/role.model.js";
import { subscribeToDefaultPlan } from "../../pricing/services/pricing.services.js";
import { generateRetailerId } from "../../../utils/generateTxnId.js";

const fail = (statusCode, message, meta = null) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.meta = meta;
  error.data = meta;
  return error;
};

const getRefreshTokenExpiryDate = () => {
  const expiresIn = env.JWT_REFRESH_EXPIRES_IN || "30d";
  const match = String(expiresIn).match(/^(\d+)([smhd])$/);
  if (!match) {
    return new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  }
  const multipliers = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  return new Date(Date.now() + Number(match[1]) * multipliers[match[2]]);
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

const buildRetailerResponse = (user, ekycDoc = null) => {
  const ekyc = ekycDoc || (user.AepsEkyc && typeof user.AepsEkyc === "object" ? user.AepsEkyc : null);
  return {
    id: user._id,
    retailerId: user.retailerId || null,
    distributorId: user.distributorId || null,
    mobile: user.mobile,
    firstName: user.firstName || null,
    lastName: user.lastName || null,
    fullName: user.fullName,
    email: user.email,
    isEmailVerified: user.isEmailVerified,
    isMobileVerified: user.isMobileVerified,
    panNumber: user.panNumber,
    aadhaarNumber: user.aadhaarNumber,
    aadhaarConsent: user.aadhaarConsent,
    dateOfBirth: user.dateOfBirth
      ? new Date(user.dateOfBirth).toISOString().slice(0, 10)
      : null,
    gender: user.gender,
    shopName: user.shop?.name || null,
    shopCategory: user.shop?.category || null,
    propertyType: user.shop?.propertyType || null,
    addressLine: user.shop?.address?.addressLine || null,
    city: user.shop?.address?.city || null,
    state: user.shop?.address?.state || null,
    pincode: user.shop?.address?.pincode || null,
    shopAddress: user.shop?.completeAddress || null,
    latitude: user.shop?.location?.latitude ?? null,
    longitude: user.shop?.location?.longitude ?? null,
    selfie: user.selfie || null,
    maritalStatus: user.maritalStatus || null,
    educationalQualification: user.educationalQualification || null,
    panDocument: user.panDocument || null,
    fatherName: user.fatherName || null,
    motherName: user.motherName || null,
    aadhaarDocument: user.aadhaarDocument || null,
    shopInsidePhoto: user.shopInsidePhoto || null,
    shopOutsidePhoto: user.shopOutsidePhoto || null,
    shopLocationPhoto: user.shopLocationPhoto || null,
    businessProof: user.businessProofType || null,
    businessProofDocument: user.businessProofDocument || null,
    banks: user.banks || [],
    primaryBank: user.banks?.find((b) => b.isPrimary) || user.banks?.[0] || null,
    outletId: ekyc?.outletId || null,
    adminApproved: user.adminApproved,
    reasonOfRejection: user.reasonOfRejection || null,
    documentReviews: user.documentReviews || null,
    registrationStatus: user.registrationStatus || "NOT_STARTED",
    currentRegistrationStep: user.currentRegistrationStep || "ACCOUNT",
    eKYCStatus: ekyc?.eKYCStatus || null,
    referenceKey: ekyc?.referenceKey || null,
  };
};

const assertActiveMaster = async (Model, id, label) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw fail(400, `Invalid ${label}`);
  }

  const record = await Model.findOne({
    _id: id,
    isActive: true,
  });

  if (!record) {
    throw fail(400, `${label} not found`);
  }

  return record._id;
};

const registerRetailer = async (body = {}) => {
  const mobile = isBlank(body.mobile) ? "" : String(body.mobile).trim();
  const name = isBlank(body.name) ? "" : String(body.name).trim();
  const gender = isBlank(body.gender) ? "" : String(body.gender).trim();
  const pan = isBlank(body.pan) ? "" : String(body.pan).trim().toUpperCase();
  const email = isBlank(body.email) ? "" : String(body.email).trim().toLowerCase();
  const aadhaar = isBlank(body.aadhaar) ? "" : String(body.aadhaar).trim();
  const fulladdress = isBlank(body.fulladdress)
    ? ""
    : String(body.fulladdress).trim();
  const pincode = isBlank(body.pincode) ? "" : String(body.pincode).trim();
  const city = isBlank(body.city) ? "" : String(body.city).trim();
  const dob = isBlank(body.dob) ? "" : String(body.dob).trim();
  const latitude = body.latitude;
  const longitude = body.longitude;
  const shopName = isBlank(body.shopName) ? "" : String(body.shopName).trim();
  const shopCategory = isBlank(body.shopCategory)
    ? ""
    : String(body.shopCategory).trim();
  const propertyType = isBlank(body.propertyType)
    ? ""
    : String(body.propertyType).trim();
  const shopAddress = isBlank(body.shopAddress)
    ? ""
    : String(body.shopAddress).trim();
  const selfie = isBlank(body.selfie) ? "" : String(body.selfie).trim();
  const maritalStatus = isBlank(body.maritalStatus)
    ? ""
    : String(body.maritalStatus).trim();
  const educationalQualification = isBlank(body.educationalQualification)
    ? ""
    : String(body.educationalQualification).trim();
  const panDocument = isBlank(body.panDocument)
    ? ""
    : String(body.panDocument).trim();
  const fatherName = isBlank(body.fatherName)
    ? ""
    : String(body.fatherName).trim();
  const motherName = isBlank(body.motherName)
    ? ""
    : String(body.motherName).trim();
  const aadhaarDocument = isBlank(body.aadhaarDocument)
    ? ""
    : String(body.aadhaarDocument).trim();
  const shopInsidePhoto = isBlank(body.shopInsidePhoto)
    ? ""
    : String(body.shopInsidePhoto).trim();
  const shopOutsidePhoto = isBlank(body.shopOutsidePhoto)
    ? ""
    : String(body.shopOutsidePhoto).trim();
  const shopLocationPhoto = isBlank(body.shopLocationPhoto)
    ? ""
    : String(body.shopLocationPhoto).trim();
  const businessProof = isBlank(body.businessProof)
    ? ""
    : String(body.businessProof).trim();
  const businessProofDocument = isBlank(body.businessProofDocument)
    ? ""
    : String(body.businessProofDocument).trim();
  const bankName = isBlank(body.bankName) ? "" : String(body.bankName).trim();
  const ifscCode = isBlank(body.ifscCode)
    ? ""
    : String(body.ifscCode).trim().toUpperCase();

  const required = {
    mobile,
    name,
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
    shopName,
    shopCategory,
    propertyType,
    shopAddress,
    selfie,
    maritalStatus,
    educationalQualification,
    panDocument,
    fatherName,
    motherName,
    aadhaarDocument,
    shopInsidePhoto,
    shopOutsidePhoto,
    shopLocationPhoto,
    businessProof,
    businessProofDocument,
    bankName,
    ifscCode,
  };

  const missing = Object.entries(required)
    .filter(([, value]) => isBlank(value))
    .map(([key]) => key);

  if (missing.length) {
    throw fail(400, `Missing required fields: ${missing.join(", ")}`);
  }

  if (!/^[6-9]\d{9}$/.test(mobile)) {
    throw fail(400, "Please enter a valid 10-digit mobile number");
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw fail(400, "Please enter a valid email address");
  }

  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) {
    throw fail(400, "Please enter a valid PAN number");
  }

  if (!/^\d{12}$/.test(aadhaar)) {
    throw fail(400, "Please enter a valid 12-digit Aadhaar number");
  }

  if (!/^\d{6}$/.test(pincode)) {
    throw fail(400, "Please enter a valid 6-digit pincode");
  }

  const parsedDob = toDateOnly(dob);
  if (!parsedDob) {
    throw fail(400, "Please enter a valid date of birth");
  }

  const parsedLatitude = Number(latitude);
  const parsedLongitude = Number(longitude);

  if (
    Number.isNaN(parsedLatitude) ||
    parsedLatitude < -90 ||
    parsedLatitude > 90
  ) {
    throw fail(400, "Please enter a valid latitude");
  }

  if (
    Number.isNaN(parsedLongitude) ||
    parsedLongitude < -180 ||
    parsedLongitude > 180
  ) {
    throw fail(400, "Please enter a valid longitude");
  }

  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscCode)) {
    throw fail(400, "Please enter a valid IFSC code");
  }

  const [
    shopCategoryId,
    propertyTypeId,
    businessProofId,
  ] = await Promise.all([
    assertActiveMaster(Category, shopCategory, "shop category"),
    assertActiveMaster(PropertyType, propertyType, "property type"),
    assertActiveMaster(ProofType, businessProof, "business proof"),
  ]);

  const user = await findByMobile(mobile);

  if (!user || !user.isMobileVerified) {
    throw fail(
      400,
      "Mobile number is not verified. Verify the mobile OTP before registration"
    );
  }

  const emailMatchesUser =
    user.isEmailVerified && user.email === email;
  const verifiedEmailOtp = emailMatchesUser
    ? null
    : await findVerifiedOtp(email);

  if (!emailMatchesUser && !verifiedEmailOtp) {
    throw fail(
      400,
      "Email is not verified. Verify the email OTP before registration"
    );
  }

  if (user.AepsEkyc) {
    throw fail(409, "Retailer is already registered");
  }

  const [emailOwner, panOwner, aadhaarOwner] = await Promise.all([
    findByEmail(email),
    findByPan(pan),
    findByAadhaar(aadhaar),
  ]);

  if (
    emailOwner &&
    emailOwner._id.toString() !== user._id.toString()
  ) {
    throw fail(409, "Email is already registered");
  }

  if (
    panOwner &&
    panOwner._id.toString() !== user._id.toString()
  ) {
    throw fail(409, "PAN is already registered");
  }

  if (
    aadhaarOwner &&
    aadhaarOwner._id.toString() !== user._id.toString()
  ) {
    throw fail(409, "Aadhaar is already registered");
  }

  let providerResult;

  try {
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
  } catch (error) {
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

  const savedUser = await saveRetailerRegistration(user._id, {
    fullName: providerData.name || name,
    gender: providerData.gender || gender,
    panNumber: pan,
    email,
    isEmailVerified: true,
    aadhaarNumber: aadhaar,
    dateOfBirth: new Date(providerData.dateOfBirth || parsedDob),
    "shop.address.addressLine": providerData.address || fulladdress,
    "shop.address.city": providerData.city || city,
    "shop.address.state": providerData.state || null,
    "shop.address.pincode": providerData.pincode
      ? String(providerData.pincode)
      : pincode,
    "shop.name": shopName,
    "shop.category": shopCategoryId,
    "shop.propertyType": propertyTypeId,
    "shop.completeAddress": shopAddress,
    "shop.location.latitude": parsedLatitude,
    "shop.location.longitude": parsedLongitude,
    selfie,
    maritalStatus,
    educationalQualification: educationalQualification, // Store as plain text
    panDocument,
    fatherName,
    motherName,
    aadhaarDocument,
    shopInsidePhoto,
    shopOutsidePhoto,
    shopLocationPhoto,
    businessProofType: businessProofId,
    businessProofDocument,
    banks: [
      {
        name: bankName,
        bank_code: body.bank_code ? String(body.bank_code).trim() : (body.bank_id ? String(body.bank_id).trim() : undefined),

        ifscCode: ifscCode,
        isPrimary: true,
        isActive: true,
        bankMasterId: body.bankMasterId || null,
      },
    ],
    registrationStatus: "COMPLETED",
    adminApproved: "pending",
    reasonOfRejection: null,
    documentReviews: {
      panDocument: {
        status: panDocument ? "PENDING" : "NOT_SUBMITTED",
      },
      aadhaarDocument: {
        status: aadhaarDocument ? "PENDING" : "NOT_SUBMITTED",
      },
      selfie: {
        status: selfie ? "PENDING" : "NOT_SUBMITTED",
      },
      shopInsidePhoto: {
        status: shopInsidePhoto ? "PENDING" : "NOT_SUBMITTED",
      },
      shopOutsidePhoto: {
        status: shopOutsidePhoto ? "PENDING" : "NOT_SUBMITTED",
      },
      shopLocationPhoto: {
        status: shopLocationPhoto ? "PENDING" : "NOT_SUBMITTED",
      },
      businessProofDocument: {
        status: businessProofDocument ? "PENDING" : "NOT_SUBMITTED",
      },
    },
  });

  const onboardRefKey =
    providerResult?.data?.referenceKey ||
    providerResult?.data?.referencekey ||
    providerResult?.data?.ReferenceKey ||
    providerResult?.referenceKey ||
    providerResult?.referencekey ||
    undefined;

  const ekycDoc = await saveAepsEkyc({
    userId: user._id,
    outletId: String(outletId),
    ...(onboardRefKey ? { referenceKey: String(onboardRefKey).trim() } : {}),
    eKYCStatus: "PENDING",
  });
  await savedUser.assignRole("retailer", "Retailer");
  savedUser.AepsEkyc = ekycDoc._id;
  await savedUser.save();

  return buildRetailerResponse(savedUser, ekycDoc);
};

export { registerRetailer };

const resolveMasterDataId = async (Model, value, label) => {
  if (mongoose.Types.ObjectId.isValid(value)) {
    const record = await Model.findOne({ _id: value, isActive: true });
    if (!record) throw fail(400, `${label} not found or inactive`);
    return record._id;
  }
  throw fail(400, `Invalid ${label}`);
};

const updateShopDetails = async (body = {}, files = {}) => {
  // Get user (userId already validated by route middleware)
  const user = await User.findById(body.userId);
  if (!user) {
    throw fail(404, "User not found");
  }

  // Check if mobile is verified (business logic validation)
  if (!user.isMobileVerified) {
    throw fail(400, "Mobile number must be verified before proceeding with registration");
  }

  // Check if email is verified (business logic validation)
  if (!user.isEmailVerified) {
    throw fail(400, "Email must be verified before proceeding with registration");
  }

  // Process form data (all already validated by Joi)
  const shopName = body.shopName || user.shop?.name;
  const pincode = body.pincode || user.shop?.address?.pincode;
  const city = body.city || user.shop?.address?.city;
  const address = body.address || body.fulladdress || user.shop?.completeAddress;
  const panNumber = body.panNumber ? String(body.panNumber).trim().toUpperCase() : user.panNumber;

  // Check if PAN number already exists for a different user
  if (panNumber) {
    const currentPan = String(user.panNumber || "").trim().toUpperCase();
    if (panNumber !== currentPan) {
      const existingPanUser = await findByPan(panNumber);
      if (existingPanUser && existingPanUser._id.toString() !== user._id.toString()) {
        throw fail(409, "PAN number is already registered with another account");
      }
    }
  }

  // Validate pincode via pincode validator service
  let detectedState = null;
  if (pincode) {
    const pincodeCheck = await validatePincode(pincode);
    if (!pincodeCheck.isValid) {
      throw fail(400, pincodeCheck.message || "Invalid postal pincode. Please enter a valid 6-digit Indian pincode.");
    }
    if (pincodeCheck.state) {
      detectedState = pincodeCheck.state;
    }
  }

  // Resolve master data IDs
  let shopCategoryId = user.shop?.category;
  if (body.shopCategory || body.category) {
    const categoryVal = body.shopCategory || body.category;
    shopCategoryId = await resolveMasterDataId(Category, categoryVal, "Shop category");
  }

  let propertyTypeId = user.shop?.propertyType;
  if (body.propertyType) {
    propertyTypeId = await resolveMasterDataId(PropertyType, body.propertyType, "Property type");
  }

  let businessProofId = user.businessProofType;
  if (body.businessProofType || body.businessProof) {
    const proofVal = body.businessProofType || body.businessProof;
    businessProofId = await resolveMasterDataId(ProofType, proofVal, "Business proof type");
  }

  // Process file uploads
  const shopInsidePhoto = files.shopInsidePhoto?.[0]?.path || body.shopInsidePhoto || user.shopInsidePhoto;
  const shopOutsidePhoto = files.shopOutsidePhoto?.[0]?.path || body.shopOutsidePhoto || user.shopOutsidePhoto;
  const shopLocationPhoto = files.shopLocationPhoto?.[0]?.path || body.shopLocationPhoto || user.shopLocationPhoto;
  const businessProofDocument = files.businessProofDocument?.[0]?.path || files.businessProofDoc?.[0]?.path || body.businessProofDocument || user.businessProofDocument;
  const panDocument = files.panDocument?.[0]?.path || body.panDocument || user.panDocument;

  // Update user data (no email processing in shop details)

  // Update PAN details
  if (panNumber) user.panNumber = panNumber;
  if (panDocument) user.panDocument = panDocument;

  // Update shop details
  if (!user.shop) user.shop = {};
  if (shopName) user.shop.name = shopName.trim();
  if (shopCategoryId) user.shop.category = shopCategoryId;
  if (propertyTypeId) user.shop.propertyType = propertyTypeId;

  const finalState = (body.state && String(body.state).trim()) || detectedState || user.shop?.address?.state;
  const finalStateCode = (body.stateCode && String(body.stateCode).trim()) || user.shop?.address?.stateCode;
  
  if (!finalState) {
    throw fail(400, "State is required");
  }

  if (!user.shop.address) user.shop.address = {};
  if (city) user.shop.address.city = city.trim();
  if (pincode) user.shop.address.pincode = pincode.trim();
  if (finalState) user.shop.address.state = finalState.trim();
  if (finalStateCode) user.shop.address.stateCode = finalStateCode.trim();
  if (address) user.shop.completeAddress = address.trim();

  // Store district name and district code if provided
  const districtName = body.districtName || body.district_name || body.district;
  const districtCode = body.districtCode || body.district_code;
  if (districtName) user.shop.address.districtName = String(districtName).trim();
  if (districtCode) user.shop.address.districtCode = String(districtCode).trim();

  // Store state code if provided
  const stateCode = body.stateCode || body.state_code;
  if (stateCode) user.shop.address.stateCode = String(stateCode).trim();

  // Update location
  if (body.latitude !== undefined && body.latitude !== null && body.latitude !== "") {
    if (!user.shop.location) user.shop.location = {};
    user.shop.location.latitude = Number(body.latitude);
  }
  if (body.longitude !== undefined && body.longitude !== null && body.longitude !== "") {
    if (!user.shop.location) user.shop.location = {};
    user.shop.location.longitude = Number(body.longitude);
  }

  // Update photos and documents
  if (shopInsidePhoto) user.shopInsidePhoto = shopInsidePhoto;
  if (shopOutsidePhoto) user.shopOutsidePhoto = shopOutsidePhoto;
  if (shopLocationPhoto) user.shopLocationPhoto = shopLocationPhoto;
  if (businessProofId) user.businessProofType = businessProofId;
  if (businessProofDocument) user.businessProofDocument = businessProofDocument;

  if (body.distributorId) {
    if (!user.ditributor) user.ditributor = body.distributorId;
    if (!user.distributor) user.distributor = body.distributorId;
  }

  // Update registration progress
  user.registrationStatus = "IN_PROGRESS";
  user.currentRegistrationStep = "SHOP_DETAILS";

  await user.save();
  return buildRetailerResponse(user);
};

const updateAboutDetails = async (body = {}, files = {}) => {
  // Get user (userId already validated by route middleware)
  const user = await User.findById(body.userId);
  if (!user) {
    throw fail(404, "User not found");
  }

  // Process form data (all already validated by Joi)
  const firstName = body.firstName;
  const middleName = body.middleName || "";
  const lastName = body.lastName;
  const fullName =
    body.fullName ||
    `${firstName} ${middleName} ${lastName}`.replace(/\s+/g, " ").trim();
  const dob = body.dob || body.dateOfBirth;
  const parsedDob = toDateOnly(dob);

  // Process file upload
  const selfie = files.selfie?.[0]?.path || body.selfie;

  // Update user data
  user.firstName = firstName.trim();
  if (body.middleName !== undefined) user.middleName = middleName.trim();
  user.lastName = lastName.trim();
  user.fullName = fullName.trim();
  user.dateOfBirth = new Date(parsedDob);
  user.gender = body.gender.trim();
  user.maritalStatus = body.maritalStatus.trim();
  user.educationalQualification = body.educationalQualification.trim();
  if (selfie) user.selfie = selfie;
  if (body.fatherName !== undefined) user.fatherName = body.fatherName ? body.fatherName.trim() : "";
  if (body.motherName !== undefined) user.motherName = body.motherName ? body.motherName.trim() : "";

  // Password is collected at the send-otp step (stored hashed on the OTP
  // record) and applied to the user when the OTP is verified — not here.

  // Update registration progress
  user.registrationStatus = "IN_PROGRESS";
  user.currentRegistrationStep = "ABOUT";

  await user.save();
  return buildRetailerResponse(user);
};

const updateAadhaarDetails = async (body = {}, files = {}) => {
  const user = await User.findById(body.userId);
  if (!user) {
    throw fail(404, "User not found");
  }

  const aadhaarNumber = body.aadhaarNumber ? String(body.aadhaarNumber).trim() : user.aadhaarNumber;

  // Check if Aadhaar number already exists for a different user
  if (aadhaarNumber) {
    const currentAadhaar = String(user.aadhaarNumber || "").trim();
    if (aadhaarNumber !== currentAadhaar) {
      const existingAadhaarUser = await findByAadhaar(aadhaarNumber);
      if (existingAadhaarUser && existingAadhaarUser._id.toString() !== user._id.toString()) {
        throw fail(409, "Aadhaar number is already registered with another account");
      }
    }
  }

  // Process file upload
  const aadhaarDocument = files.aadhaarDocument?.[0]?.path;

  // Ensure aadhaar consent is true
  if (body.aadhaarConsent !== true) {
    throw fail(400, "Aadhaar consent must be provided");
  }

  // Update user data (all already validated by Joi and multer middleware)
  user.aadhaarNumber = aadhaarNumber;
  user.aadhaarConsent = body.aadhaarConsent;
  user.aadhaarMobileLinked = body.aadhaarMobileLinked;
  if (aadhaarDocument) user.aadhaarDocument = aadhaarDocument;

  // Update registration progress
  user.registrationStatus = "IN_PROGRESS";
  user.currentRegistrationStep = "AADHAAR_DETAILS";

  await user.save();
  return buildRetailerResponse(user);
};

const updateBankDetailsAndOnboard = async (body = {}) => {
  // Get user (userId already validated by route middleware)
  const user = await User.findById(body.userId).populate("AepsEkyc");
  if (!user) {
    throw fail(404, "User not found");
  }

  // Process form data (all already validated by Joi)
  let bankName = body.bankName;
  if (Array.isArray(bankName)) {
    bankName = bankName[0];
  }

  // Update bank details
  user.banks = [
    {
      name: bankName.trim(),
      bank_code: body.bank_code ? String(body.bank_code).trim() : (body.bank_id ? String(body.bank_id).trim() : undefined),

      ifscCode: body.ifscCode.trim().toUpperCase(),
      accountNumber: body.accountNumber.trim(),
      isPrimary: true,
      isActive: true,
      bankMasterId: body.bankMasterId || null,
    }
  ];

  // Complete retailer registration at Happy Pay
  user.registrationStatus = "COMPLETED";
  user.currentRegistrationStep = "SUBMITTED";

  // Set each document review status to PENDING
  if (!user.documentReviews) user.documentReviews = {};
  const docFields = [
    "panDocument",
    "aadhaarDocument",
    "selfie",
    "shopInsidePhoto",
    "shopOutsidePhoto",
    "shopLocationPhoto",
    "businessProofDocument",
  ];
  for (const field of docFields) {
    if (!user.documentReviews[field]) user.documentReviews[field] = {};
    user.documentReviews[field].status = "PENDING";
  }

  if (body.distributorId) {
    if (!user.ditributor || String(user.ditributor) !== String(body.distributorId)) {
      user.ditributor = body.distributorId;
    }
    if (!user.distributor || String(user.distributor) !== String(body.distributorId)) {
      user.distributor = body.distributorId;
    }
  }

  // Role is already assigned during account creation based on user selection
  // No need to re-assign role here

  await user.save();

  // Safety net: ensure retailer accounts have a retailerId.
  // Normally generated during mobile OTP verification, but accounts created
  // before that logic or via alternate flows may be missing it.
  // Distributor accounts (which have their own distributorId) are skipped.
  if (!user.retailerId && !user.distributorId) {
    user.retailerId = generateRetailerId(user._id);
    await user.save();
  }

  // Auto-subscribe retailer to default plan after registration completion
  try {
    await subscribeToDefaultPlan(user._id);
    // Refresh user to get the planId after subscription
    await user.populate("planId");
  } catch (planError) {
    console.warn("Default plan subscription failed (non-fatal):", planError?.message);
  }

  // Handle distributor mapping (for sub-retailers under a distributor)
  // Note: Automatic distributor role upgrade removed - distributors are now explicitly created
  const parentDistId = user.ditributor || user.distributor;
  if (parentDistId) {
    try {
      await DistributorMapping.findOneAndUpdate(
        { retailerId: user._id },
        { retailerId: user._id, distributorId: parentDistId, isActive: true },
        { upsert: true, returnDocument: 'after' }
      );
    } catch (mappingErr) {
      console.warn("Distributor mapping error:", mappingErr?.message);
    }
  }

  // Safely save device info if provided during registration
  if (body.deviceId && body.platform) {
    try {
      await addOrUpdateDevice(user._id, {
        deviceId: body.deviceId,
        fcmToken: body.fcmToken,
        platform: body.platform,
        deviceName: body.deviceName,
      });
    } catch (deviceError) {
      console.warn("Device info save skipped during registration:", deviceError?.message);
    }
  }

  // Send notification to admin about new registration (non-blocking)
  if (user._id) {
    const { sendNewRetailerRegistrationNotification } = await import("../../notifications/services/notification.services.js");
    sendNewRetailerRegistrationNotification({
      retailerId: user._id,
      retailerName: user.name || user.fullName,
      retailerMobile: user.mobile,
    }).catch((notifError) => {
      console.warn("Admin notification send failed:", notifError?.message);
    });
  }

  // Auto-subscribe the new retailer to the Default Plan (non-blocking)
  await subscribeToDefaultPlan(user._id);

  // Issue auth tokens so the retailer can access authenticated pages
  // (e.g. /retailer/kyc-pending) immediately after registration.
  let accessToken = null;
  let refreshToken = null;
  let outletId = null;
  try {
    await user.populate({
      path: "roles",
      populate: { path: "permissions" },
    });

    const access = resolveUserAccess(user);
    const outletCreds = await resolveOutletCredentials({
      userId: user._id,
      userDoc: user,
    });
    outletId = outletCreds.outletId || null;
    const referenceKey = outletCreds.referenceKey || null;
    const ekycStatus =
      (user.AepsEkyc && typeof user.AepsEkyc === "object" && user.AepsEkyc.eKYCStatus) ||
      "PENDING";

    accessToken = generateAccessToken({
      userId: user._id.toString(),
      email: user.email,
      userType: "retailer",
      outletid: outletId,
      outletId,
      referenceKey,
      eKYCStatus: ekycStatus,
      roles: access.roles,
      permissions: access.permissions,
    });
    refreshToken = generateRefreshToken({
      userId: user._id.toString(),
      userType: "retailer",
      outletid: outletId,
      outletId,
      referenceKey,
    });

    await addRefreshToken(user._id, {
      token: refreshToken,
      deviceId: body.deviceId || "unknown",
      expiresAt: getRefreshTokenExpiryDate(),
      lastUsedAt: new Date(),
    });
  } catch (tokenErr) {
    console.warn(
      "Token issuance during registration failed (non-fatal):",
      tokenErr?.message
    );
  }

  return {
    userId: user._id,
    outletId: outletId || user.AepsEkyc?.outletId || null,
    user: buildRetailerResponse(user),
    registrationStatus: user.registrationStatus,
    currentRegistrationStep: user.currentRegistrationStep,
    accessToken,
    refreshToken,
    token: accessToken,
    // isUpgradedToDistributor,
  };
};





const getCurrentRegistrationStep = async (params = {}) => {
  const { userId, mobile } = params;

  if (!userId && !mobile) {
    throw fail(400, "Either User ID (userId) or Mobile number (mobile) is required");
  }

  let user;

  // If mobile is provided, find user by mobile
  if (mobile) {
    user = await User.findOne({ mobile })
      .select("+password")
      .populate('shop.category', 'name')
      .populate('shop.propertyType', 'name')
      .populate('businessProofType', 'name')
      .populate('AepsEkyc');
  } else {
    // Otherwise, find by userId
    user = await User.findById(userId)
      .select("+password")
      .populate('shop.category', 'name')
      .populate('shop.propertyType', 'name')
      .populate('businessProofType', 'name')
      .populate('AepsEkyc');
  }

  if (!user) {
    throw fail(404, "User not found");
  }

  const outletId = user.AepsEkyc?.outletId || null;
  const eKYCStatus = user.AepsEkyc?.eKYCStatus || null;

  return {
    userId: user._id,
    mobile: user.mobile,
    email: user.email,
    registrationStatus: user.registrationStatus,
    currentRegistrationStep: user.currentRegistrationStep,
    isMobileVerified: user.isMobileVerified,
    isEmailVerified: user.isEmailVerified,
    outletId,
    adminApproved: user.adminApproved,
    eKYCStatus,
    hasPassword: !!user.password,

    // All filled information
    filledData: {
      // Account info
      panNumber: user.panNumber || null,
      panDocument: user.panDocument || null,

      // Shop details
      shop: user.shop ? {
        name: user.shop.name || null,
        category: user.shop.category || null,
        propertyType: user.shop.propertyType || null,
        address: {
          addressLine: user.shop.address?.addressLine || null,
          city: user.shop.address?.city || null,
          state: user.shop.address?.state || null,
          pincode: user.shop.address?.pincode || null,
        },
        completeAddress: user.shop.completeAddress || null,
        location: {
          latitude: user.shop.location?.latitude || null,
          longitude: user.shop.location?.longitude || null,
        },
      } : null,
      shopInsidePhoto: user.shopInsidePhoto || null,
      shopOutsidePhoto: user.shopOutsidePhoto || null,
      shopLocationPhoto: user.shopLocationPhoto || null,
      businessProofType: user.businessProofType || null,
      businessProofDocument: user.businessProofDocument || null,

      // Personal/About details
      firstName: user.firstName || null,
      middleName: user.middleName || null,
      lastName: user.lastName || null,
      fullName: user.fullName || null,
      fatherName: user.fatherName || null,
      motherName: user.motherName || null,
      gender: user.gender || null,
      maritalStatus: user.maritalStatus || null,
      educationalQualification: user.educationalQualification || null,
      dateOfBirth: user.dateOfBirth ? new Date(user.dateOfBirth).toISOString().slice(0, 10) : null,
      selfie: user.selfie || null,

      // Aadhaar details
      aadhaarNumber: user.aadhaarNumber || null,
      aadhaarDocument: user.aadhaarDocument || null,
      aadhaarConsent: user.aadhaarConsent || false,
      aadhaarMobileLinked: user.aadhaarMobileLinked || false,
      aadhaarVerified: user.aadhaarVerified || false,

      // Bank details
      banks: user.banks || [],
      primaryBank: user.banks?.find((b) => b.isPrimary) || user.banks?.[0] || null,
    },

    // Step completion status
    completedSteps: {
      account: user.isMobileVerified,
      shopDetails: !!(user.shop?.name && user.email),
      about: !!(user.firstName && user.lastName && user.dateOfBirth && user.gender && user.maritalStatus && user.educationalQualification && user.selfie),
      aadhaarDetails: !!user.aadhaarNumber,
      bankDetails: !!(user.banks && user.banks.length > 0),
      submitted: !!user.AepsEkyc,
    },
  };
};

export {
  // registerRetailer,
  updateShopDetails,
  updateAboutDetails,
  updateAadhaarDetails,
  updateBankDetailsAndOnboard,
  getCurrentRegistrationStep,
};
