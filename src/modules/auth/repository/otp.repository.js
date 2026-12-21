import Otp from "../model/otp.model.js";

const createOtp = async (mobile, otp, expiresAt, role = "retailer", passwordHash = null) => {
  console.log("Creating OTP", mobile, otp, expiresAt, role);

  return await Otp.create({
    mobile,
    otp: String(otp),
    expiresAt,
    role,
    passwordHash,
  });
};

const findLatestOtp = async (mobile) => {
  return await Otp.findOne({
    mobile,
    isVerified: false,
  }).sort({ createdAt: -1 });
};

const markOtpVerified = async (otpId) => {
  return await Otp.findByIdAndUpdate(
    otpId,
    {
      isVerified: true,
    },
    {
      returnDocument: "after",
    }
  );
};

const incrementAttempts = async (otpId) => {
  return await Otp.findByIdAndUpdate(
    otpId,
    {
      $inc: { attempts: 1 },
    },
    {
      returnDocument: "after",
    }
  );
};

const deletePreviousOtps = async (mobile) => {
  return await Otp.deleteMany({
    mobile,
    isVerified: false,
  });
};

const checkMobileOtpVerified = async (mobile) => {
  
  const verifiedOtp = await Otp.findOne({
    mobile,
    isVerified: true,
  }).sort({ updatedAt: -1 });
  return !!verifiedOtp;
};

export {
  createOtp,
  findLatestOtp,
  markOtpVerified,
  incrementAttempts,
  deletePreviousOtps,
  checkMobileOtpVerified,
};