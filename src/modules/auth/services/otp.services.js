import {
    createOtp,
    findLatestOtp,
    markOtpVerified,
    incrementAttempts,
    deletePreviousOtps,
  } from "../repository/otp.repository.js";

  import {
    findByMobile,
    createUser,
    verifyMobile,
  } from "../repository/user.repository.js";

  import sendSMS from "../../../utils/sendSMS.js";
  import { MTALKZ_LOGIN_OTP_TEMPLATE_ID } from "../../../config/index.js";

  const generateOtp = () => {
    return Math.floor(1000 + Math.random() * 9000).toString();
  };
  
  const sendOtp = async (mobile, role = "retailer", passwordHash = null) => {
    // Generate OTP
    let otp = generateOtp();

    // OTP valid for 5 minutes
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

    // Remove previous active OTPs
    await deletePreviousOtps(mobile);

    // Try to send SMS with the generated OTP
    try {
      const message = `Your OTP for Login is ${otp} valid for 5 minutes. Please do not share this with anyone else.- AYYAAND PAY`;
      await sendSMS(mobile, message, MTALKZ_LOGIN_OTP_TEMPLATE_ID || undefined);
    } catch (smsError) {
      console.error(`[OTP] SMS sending failed for ${mobile}:`, smsError.message);
      const error = new Error("Failed to send OTP SMS. Please try again.");
      error.statusCode = 500;
      throw error;
    }

    // Save the dynamically generated OTP
    await createOtp(mobile, otp, expiresAt, role, passwordHash);

    return {
      message: "OTP sent successfully",
    };
  };
  
  const verifyOtp = async (mobile, otp, distributorId = null) => {
    const otpRecord = await findLatestOtp(mobile);
    if (!otpRecord) {
      throw new Error("OTP not found or expired");
    }

    if (otpRecord.expiresAt < new Date()) {
      throw new Error("OTP has expired");
    }

    // Maximum 5 attempts
    if (otpRecord.attempts >= 5) {
      throw new Error("Maximum OTP attempts exceeded");
    }

    // Wrong OTP - check if entered OTP matches the stored OTP
    if (otpRecord.otp !== otp) {
      await incrementAttempts(otpRecord._id);
      throw new Error("Invalid OTP");
    }

    // Mark OTP verified
    await markOtpVerified(otpRecord._id);

    // Get role from OTP record (defaults to "retailer" if not set)
    const role = otpRecord.role || "retailer";

    // Find retailer
    let user = await findByMobile(mobile);

    // If retailer doesn't exist, create one with selected role
    if (!user) {
      user = await createUser(mobile, distributorId, role);
    } else {
      // Existing retailer - update mobile verification status
      if (distributorId && (!user.ditributor || !user.distributor)) {
        user.ditributor = distributorId;
        user.distributor = distributorId;
        await user.save();
      }
      user = await verifyMobile(user._id);
    }

    // Apply the password collected at send-otp time (registration first step)
    if (otpRecord.passwordHash && user && !user.password) {
      user.password = otpRecord.passwordHash;
      await user.save();
    }

    // Ensure distributor role users always have a distributor ID
    // (covers users created before this field existed or role upgraded later)
    if (role === "distributor" && user && !user.distributorId) {
      const { generateDistributorId } = await import("../../../utils/generateTxnId.js");
      user.distributorId = generateDistributorId(user._id);
      await user.save();
    }

    return {
      user,
    };
  };
  
  export {
    sendOtp,
    verifyOtp,
  };