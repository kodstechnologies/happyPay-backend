import env from "../config/env.js";
import logger from "../utils/logger.js";
import ApiErrorLog from "../modules/apiLogs/model/apiErrorLog.model.js";

const SENSITIVE_KEY = /mpin|otp|password|pin|secret|token|authorization/i;

const sanitizeBody = (body) => {
  if (!body || typeof body !== "object") return body ?? null;
  const clean = Array.isArray(body) ? [] : {};
  for (const [key, value] of Object.entries(body)) {
    if (SENSITIVE_KEY.test(key)) {
      clean[key] = "***";
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      clean[key] = sanitizeBody(value);
    } else {
      clean[key] = value;
    }
  }
  return clean;
};

const persistErrorLog = async (req, statusCode, message, response, error) => {
  try {
    const u = req.user || {};
    const role =
      u.roleName ||
      (u.adminId ? "admin" : u.distributorId ? "distributor" : u.retailerId || u.userId ? "retailer" : "guest");

    // JWTs don't always carry mobile/name (admin tokens never do, retailer
    // tokens only after the auth-middleware enrichment). Fall back to a DB
    // lookup so the admin UI can always show who triggered the error.
    let userName = u.fullName || u.name || "";
    let userMobile = u.mobile || u.phone || "";
    let userEmail = u.email || "";
    const lookupId = u.userId || u.adminId || u.retailerId || u.id || null;
    if (lookupId && (!userMobile || !userName)) {
      try {
        const [{ default: User }, { default: Admin }] = await Promise.all([
          import("../modules/auth/model/user.model.js"),
          import("../modules/admin/model/Admin.model.js"),
        ]);
        const doc =
          (await User.findById(lookupId).select("fullName name mobile email").lean()) ||
          (await Admin.findById(lookupId).select("name mobile email").lean());
        if (doc) {
          userName = userName || doc.fullName || doc.name || "";
          userMobile = userMobile || doc.mobile || "";
          userEmail = userEmail || doc.email || "";
        }
      } catch { /* lookup is best-effort */ }
    }
    const providerResponse =
      error?.providerData ||
      error?.providerInitResponse ||
      error?.providerResponse ||
      error?.response?.data ||
      null;
    ApiErrorLog.create({
      userId: u.userId || u.retailerId || u.id || null,
      adminId: u.adminId || null,
      userName,
      userMobile,
      userEmail,
      role,
      method: req.method,
      url: req.originalUrl || req.url,
      ip: req.ip || req.headers?.["x-forwarded-for"] || "",
      userAgent: String(req.headers?.["user-agent"] || "").slice(0, 300),
      statusCode,
      errorMessage: message,
      requestBody: sanitizeBody(req.body),
      apiResponse: response,
      providerResponse,
      providerRoute: String(error?.providerRoute || "").slice(0, 300),
      providerUrl: String(error?.providerUrl || "").slice(0, 500),
      stack: String(error?.stack || "").slice(0, 4000),
    }).catch(() => {});
  } catch {
    // never let logging break the error response
  }
};

const errorMiddleware = (error, req, res, next) => {
  let statusCode = error.statusCode || 500;
  let message = error.message || "Internal server error";
  let errors = error.errors || [];

  // Mongoose Bad ObjectId / CastError
  if (error.name === "CastError") {
    statusCode = 400;
    message = `Invalid ${error.path}: ${error.value}`;
  }

  // Mongoose Validation Error
  else if (error.name === "ValidationError") {
    const err= Object.values(error.errors || {})
    // map((err) => err.message);
    console.log("Validation errors:", err); // Log the validation errors for debugging
    statusCode = 400;
    message = [0]?.message || "Validation failed";
    errors = err.map((err) => err.message)
  }

  // Mongoose Duplicate Key Error
  else if (error.code === 11000) {
    statusCode = 409;
    const fields = error.keyPattern ? Object.keys(error.keyPattern).join(", ") : "field";
    message = `Duplicate value entered for ${fields}`;
  }

  // JWT Errors
  else if (error.name === "JsonWebTokenError") {
    statusCode = 401;
    message = "Invalid token. Please authenticate again.";
  } else if (error.name === "TokenExpiredError") {
    statusCode = 401;
    message = "Token has expired. Please log in again.";
  }

  // Multer Errors
  else if (error.name === "MulterError") {
    statusCode = 400;
    if (error.code === "LIMIT_FILE_SIZE") {
      message = "File size exceeds the allowed limit";
    } else if (error.code === "LIMIT_UNEXPECTED_FILE") {
      message = `Unexpected file field: ${error.field}`;
    } else {
      message = error.message || "File upload error";
    }
  }

  // SyntaxError in request body parsing (JSON)
  else if (error instanceof SyntaxError && error.status === 400 && "body" in error) {
    statusCode = 400;
    message = "Malformed JSON in request body";
  }

  // Log based on severity
  if (statusCode >= 500) {
    logger.error(`[${req.method}] ${req.originalUrl} (${statusCode}) - ${message}`, error.stack || error);
  } else {
    logger.warn(`[${req.method}] ${req.originalUrl} (${statusCode}) - ${message}`);
  }

  const response = {
    success: false,
    statusCode,
    message,
    ...(error.data !== undefined && error.data !== null && { data: error.data }),
    ...(error.meta !== undefined && error.meta !== null && { meta: error.meta }),
    ...(error.providerData && !error.data && { data: error.providerData }),
    ...(errors.length > 0 && { errors }),
    ...(env.NODE_ENV === "development" && statusCode >= 500 && { stack: error.stack }),
  };

  void persistErrorLog(req, statusCode, message, response, error);

  return res.status(statusCode).json(response);
};

export default errorMiddleware;
