import Joi from "joi";
import mongoose from "mongoose";
import validate from "../../../middlewares/validate.middleware.js";

const objectId = (label) =>
  Joi.string()
    .trim()
    .required()
    .custom((value, helpers) => {
      if (!mongoose.Types.ObjectId.isValid(value)) {
        return helpers.error("objectId.invalid", { label });
      }
      return value;
    })
    .messages({
      "any.required": `${label} is required`,
      "string.empty": `${label} is required`,
      "objectId.invalid": `Invalid ${label}`,
    });

const aboutDetailsSchema = Joi.object({
  userId: objectId("User ID"),

  firstName: Joi.string()
    .trim()
    .min(2)
    .max(100)
    .required()
    .messages({
      "any.required": "First name is required",
      "string.empty": "First name is required",
      "string.min": "First name must be at least 2 characters",
      "string.max": "First name must not exceed 100 characters",
    }),

  middleName: Joi.string()
    .trim()
    .min(1)
    .max(100)
    .allow("")
    .optional()
    .messages({
      "string.min": "Middle name must be at least 1 character",
      "string.max": "Middle name must not exceed 100 characters",
    }),

  lastName: Joi.string()
    .trim()
    .min(1)
    .max(100)
    .required()
    .messages({
      "any.required": "Last name is required",
      "string.empty": "Last name is required",
      "string.min": "Last name must be at least 2 characters",
      "string.max": "Last name must not exceed 100 characters",
    }),

  fullName: Joi.string()
    .trim()
    .min(2)
    .max(200)
    .optional()
    .messages({
      "string.min": "Full name must be at least 2 characters",
      "string.max": "Full name must not exceed 200 characters",
    }),

  dateOfBirth: Joi.string()
    .trim()
    .required()
    .custom((value, helpers) => {
      if (value) {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) {
          return helpers.error("date.invalid");
        }
      }
      return value;
    })
    .messages({
      "any.required": "Date of birth is required",
      "string.empty": "Date of birth is required",
      "date.invalid": "Please enter a valid date of birth",
    }),

  gender: Joi.string()
    .trim()
    .valid("M", "F", "T")
    .required()
    .messages({
      "any.required": "Gender is required",
      "string.empty": "Gender is required",
      "any.only": "Gender must be M, F, or T",
    }),

  maritalStatus: Joi.string()
    .trim()
    .valid("Single", "Married", "Divorced", "Widowed")
    .required()
    .messages({
      "any.required": "Marital status is required",
      "string.empty": "Marital status is required",
      "any.only": "Marital status must be Single, Married, Divorced, or Widowed",
    }),

  educationalQualification: Joi.string()
    .trim()
    .min(2)
    .max(100)
    .required()
    .messages({
      "any.required": "Educational qualification is required",
      "string.empty": "Educational qualification is required",
      "string.min": "Educational qualification must be at least 2 characters",
      "string.max": "Educational qualification must not exceed 100 characters",
    }),

  fatherName: Joi.string()
    .trim()
    .min(2)
    .max(100)
    .allow("")
    .optional()
    .messages({
      "string.min": "Father's name must be at least 2 characters",
      "string.max": "Father's name must not exceed 100 characters",
    }),

  motherName: Joi.string()
    .trim()
    .min(2)
    .max(100)
    .allow("")
    .optional()
    .messages({
      "string.min": "Mother's name must be at least 2 characters",
      "string.max": "Mother's name must not exceed 100 characters",
    }),


  // Note: File field (selfie) is handled by multer middleware and available in req.files, not req.body
});

export const validateAboutDetails = validate(aboutDetailsSchema);