import User from "../modules/auth/model/user.model.js";
import { SERVICE_ACCESS_LABELS, isServiceEnabled } from "../utils/serviceAccess.js";

/**
 * Blocks a service route when an admin has disabled that service for the user.
 * Keep the message free of "blocked"/"suspended"/"inactive": the frontend
 * treats those words in a 403 as a forced logout.
 */
export const checkServiceAccess = (key) => {
  const label = SERVICE_ACCESS_LABELS[key];
  if (!label) throw new Error(`Unknown service access key: ${key}`);

  return async (req, res, next) => {
    try {
      const userId = req.user?.userId;
      if (!userId) {
        return res.status(401).json({
          success: false,
          statusCode: 401,
          message: "User not authenticated",
        });
      }

      const user = await User.findById(userId).select("serviceAccess").lean();
      if (!isServiceEnabled(user?.serviceAccess, key)) {
        return res.status(403).json({
          success: false,
          statusCode: 403,
          code: "SERVICE_DISABLED",
          message: `${label} is disabled for your account. Please contact support.`,
        });
      }

      next();
    } catch (error) {
      console.error("Error checking service access:", error);
      return res.status(500).json({
        success: false,
        statusCode: 500,
        message: "Failed to check service access",
      });
    }
  };
};

export default checkServiceAccess;
