import Joi from "joi";
import validate from "../../../middlewares/validate.middleware.js";

const sendOtpSchema = Joi.object({
  mobile: Joi.string()
    .trim()
    .pattern(/^[6-9]\d{9}$/)
    .required()
    .messages({
      "any.required": "Mobile number is required",
      "string.empty": "Mobile number is required",
      "string.pattern.base": "Please enter a valid 10-digit mobile number",
    }),
  role: Joi.string()
    .trim()
    .valid("retailer", "distributor")
    .default("retailer")
    .optional()
    .messages({
      "any.only": "Role must be either 'retailer' or 'distributor'",
    }),
  distributorId: Joi.string().trim().allow("", null).optional(),
  userId: Joi.string().trim().allow("", null).optional(),
  isUpdate: Joi.boolean().optional(),
  currentMobile: Joi.string().trim().pattern(/^[6-9]\d{9}$/).optional(),
  // Optional — only sent during registration's first step; stored hashed on
  // the OTP record and applied to the user when the OTP is verified.
  password: Joi.string().min(8).optional().allow("", null),
  confirmPassword: Joi.string().optional().allow("", null),
}).custom((value, helpers) => {
  if (value.password && value.password !== value.confirmPassword) {
    return helpers.error("any.custom", { message: "Passwords do not match" });
  }
  if (value.password && (!/[a-zA-Z]/.test(value.password) || !/\d/.test(value.password))) {
    return helpers.error("any.custom", { message: "Password must contain a letter and a number" });
  }
  return value;
});

const verifyOtpSchema = Joi.object({
  mobile: Joi.string()
    .trim()
    .pattern(/^[6-9]\d{9}$/)
    .optional()
    .messages({
      "string.pattern.base": "Please enter a valid 10-digit mobile number",
    }),
  otp: Joi.string()
    .trim()
    .pattern(/^\d{4}$/)
    .required()
    .messages({
      "any.required": "OTP is required",
      "string.empty": "OTP is required",
      "string.pattern.base": "OTP must be 4 digits",
    }),
  role: Joi.string()
    .trim()
    .valid("retailer", "distributor")
    .default("retailer")
    .optional()
    .messages({
      "any.only": "Role must be either 'retailer' or 'distributor'",
    }),
  distributorId: Joi.string().trim().allow("", null).optional(),
  userId: Joi.string().trim().allow("", null).optional(),
  isUpdate: Joi.boolean().optional(),
});

export const validateSendOtp = validate(sendOtpSchema);
export const validateVerifyOtp = validate(verifyOtpSchema);
