import Joi from "joi";
import validate from "../../../middlewares/validate.middleware.js";

const debitRetailerSchema = Joi.object({
  retailerId: Joi.string().trim().required().messages({
    "any.required": "Retailer ID is required",
    "string.empty": "Retailer ID is required",
  }),
  userId: Joi.string().trim().optional(),
  amount: Joi.number().positive().required().messages({
    "any.required": "Amount is required",
    "number.base": "Amount must be a number",
    "number.positive": "Amount must be greater than zero",
  }),
  reason: Joi.string().trim().min(5).max(500).required().messages({
    "any.required": "Reason is required",
    "string.empty": "Reason is required",
    "string.min": "Reason must be at least 5 characters",
    "string.max": "Reason must not exceed 500 characters",
  }),
  remarks: Joi.string().trim().max(500).optional().allow("", null),
});

export const validateDebitRetailerWallet = validate(debitRetailerSchema);
