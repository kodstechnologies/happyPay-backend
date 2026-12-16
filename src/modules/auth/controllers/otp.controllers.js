import * as otpService from "../services/otp.services.js";
import { findByMobile } from "../repository/user.repository.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import bcrypt from "bcrypt";

const hashRegistrationPassword = async (password) => {
  if (!password) return null;
  return bcrypt.hash(String(password), 10);
};

const sendOtp = async (req, res, next) => {
  try {
    // Check if request body is provided
    if (!req.body || Object.keys(req.body).length === 0) {
      const response = ApiResponse.error(
        "Request body is required",
        null,
        null,
        400
      );
      return res.status(response.statusCode).json(response);
    }

    const { mobile, role, userId, isUpdate, password } = req.body;

    // Check if mobile is present
    if (!mobile) {
      const response = ApiResponse.error(
        "Mobile number is required",
        null,
        null,
        400
      );
      return res.status(response.statusCode).json(response);
    }

    // If this is an update request (for existing user changing mobile)
    if (isUpdate && userId) {
      // For profile update flow - send OTP to update mobile
      const { sendRetailerMobileUpdateOtp } = await import("../services/auth.services.js");
      const result = await sendRetailerMobileUpdateOtp({ userId, newMobile: mobile, currentMobile: req.body.currentMobile });
      
      const response = ApiResponse.success(
        result,
        "OTP sent successfully",
        null,
        200
      );
      return res.status(response.statusCode).json(response);
    }

    // For registration flow - check if mobile is already registered
    const existingUser = await findByMobile(mobile);
    if (existingUser) {
      const response = ApiResponse.error(
        "Account already exists. Please login.",
        {
          userId: existingUser._id,
          registrationStatus: existingUser.registrationStatus,
          currentRegistrationStep: existingUser.currentRegistrationStep,
          adminApproved: existingUser.adminApproved,
        },
        null,
        409
      );
      return res.status(response.statusCode).json(response);
    }

    const passwordHash = await hashRegistrationPassword(password);
    const result = await otpService.sendOtp(mobile, role, passwordHash);

    const response = ApiResponse.success(
      result,
      "OTP sent successfully",
      null,
      200
    );
    return res.status(response.statusCode).json(response);
  } catch (error) {
    next(error);
  }
};

const resendOtp = async (req, res, next) => {
  try {
    if (!req.body || Object.keys(req.body).length === 0) {
      const response = ApiResponse.error(
        "Request body is required",
        null,
        null,
        400
      );
      return res.status(response.statusCode).json(response);
    }

    const { mobile, role, password } = req.body;

    if (!mobile) {
      const response = ApiResponse.error(
        "Mobile number is required",
        null,
        null,
        400
      );
      return res.status(response.statusCode).json(response);
    }

    // Check if mobile number is already registered
    const existingUser = await findByMobile(mobile);
    if (existingUser) {
      const response = ApiResponse.error(
        "Account already exists. Please login.",
        {
          userId: existingUser._id,
          registrationStatus: existingUser.registrationStatus,
          currentRegistrationStep: existingUser.currentRegistrationStep,
          adminApproved: existingUser.adminApproved,
        },
        null,
        409
      );
      return res.status(response.statusCode).json(response);
    }

    const passwordHash = await hashRegistrationPassword(password);
    const result = await otpService.sendOtp(mobile, role, passwordHash);

    const response = ApiResponse.success(
      result,
      "OTP resent successfully",
      null,
      200
    );
    return res.status(response.statusCode).json(response);
  } catch (error) {
    next(error);
  }
};

const verifyOtp = async (req, res, next) => {
  try {
    // Check if request body is provided
    if (!req.body || Object.keys(req.body).length === 0) {
      const response = ApiResponse.error(
        "Request body is required",
        null,
        null,
        400
      );
      return res.status(response.statusCode).json(response);
    }

    const { mobile, otp, distributorId, userId, isUpdate } = req.body;

    // If this is an update request (for existing user changing mobile)
    if (isUpdate && userId) {
      // For profile update flow - verify OTP to update mobile
      if (!otp) {
        const response = ApiResponse.error(
          "OTP is required",
          null,
          null,
          400
        );
        return res.status(response.statusCode).json(response);
      }
      
      const { verifyRetailerMobileUpdateOtp } = await import("../services/auth.services.js");
      const result = await verifyRetailerMobileUpdateOtp({ userId, otp });
      
      const response = ApiResponse.success(
        result,
        "Mobile number updated successfully",
        null,
        200
      );
      return res.status(response.statusCode).json(response);
    }

    // For registration flow - check if required fields are present
    if (!mobile) {
      const response = ApiResponse.error(
        "Mobile number is required",
        null,
        null,
        400
      );
      return res.status(response.statusCode).json(response);
    }

    if (!otp) {
      const response = ApiResponse.error(
        "OTP is required",
        null,
        null,
        400
      );
      return res.status(response.statusCode).json(response);
    }

    const result = await otpService.verifyOtp(mobile, otp, distributorId);

    // Generate retailer ID if user exists and doesn't have one
    let retailerId = result.user?.retailerId || null;
    if (result.user && !result.user.retailerId) {
      try {
        const { generateRetailerId } = await import("../../utils/generateTxnId.js");
        retailerId = generateRetailerId(result.user._id);

        // Save retailerId to user document
        result.user.retailerId = retailerId;
        await result.user.save();

        console.log("Generated and saved retailer ID:", retailerId);
      } catch (retailerIdError) {
        console.error("Failed to generate retailer ID:", retailerIdError);
        // Continue without retailerId if generation fails
      }
    }

    // Structure the response to include user data with roles
    const responseData = {
      user: result.user ? {
        id: result.user._id,
        _id: result.user._id,
        mobile: result.user.mobile,
        isMobileVerified: result.user.isMobileVerified,
        email: result.user.email,
        isEmailVerified: result.user.isEmailVerified,
        registrationStatus: result.user.registrationStatus,
        currentRegistrationStep: result.user.currentRegistrationStep,
        firstName: result.user.firstName,
        lastName: result.user.lastName,
        fullName: result.user.fullName,
        roles: result.user.roles || [],
        retailerId: result.user.retailerId || retailerId,
        distributorId: result.user.distributorId || null,
      } : null,
      role: result.user?.roles?.[0]?.name || result.user?.roles?.[0]?.slug || null,
    };

    const response = ApiResponse.success(
      responseData,
      "OTP verified successfully",
      null,
      200
    );
    return res.status(response.statusCode).json(response);
  } catch (error) {
    // Handle specific OTP-related errors with appropriate status codes
    if (error.message === "OTP not found or expired") {
      const response = ApiResponse.error(
        "OTP not found or has expired. Please request a new OTP",
        null,
        null,
        404
      );
      return res.status(response.statusCode).json(response);
    }

    if (error.message === "OTP has expired") {
      const response = ApiResponse.error(
        "OTP has expired. Please request a new OTP",
        null,
        null,
        410
      );
      return res.status(response.statusCode).json(response);
    }

    if (error.message === "Maximum OTP attempts exceeded") {
      const response = ApiResponse.error(
        "Maximum OTP verification attempts exceeded. Please request a new OTP",
        null,
        null,
        429
      );
      return res.status(response.statusCode).json(response);
    }

    if (error.message === "Invalid OTP") {
      const response = ApiResponse.error(
        "Invalid OTP. Please enter the correct OTP",
        null,
        null,
        400
      );
      return res.status(response.statusCode).json(response);
    }

    // For any other errors, pass to global error handler
    next(error);
  }
};

export {
  sendOtp,
  resendOtp,
  verifyOtp,
};