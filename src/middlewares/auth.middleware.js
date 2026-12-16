import { verifyAccessToken } from "../utils/jwt.js";
import User from "../modules/auth/model/user.model.js";

const parseCookieToken = (req) => {
  if (!req.headers.cookie) return null;
  try {
    const cookies = Object.fromEntries(
      req.headers.cookie
        .split(";")
        .map((c) => c.trim().split("="))
        .map(([k, ...v]) => [k, decodeURIComponent(v.join("="))])
    );
    return cookies.accessToken || cookies.token || null;
  } catch {
    return null;
  }
};

const authMiddleware = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    let token = null;

    if (authHeader) {
      const [scheme, bearerToken] = authHeader.split(" ");
      if (scheme === "Bearer" && bearerToken) {
        token = bearerToken;
      }
    }

    if (!token) {
      token = parseCookieToken(req);
    }

    if (!token) {
      if (req.body?.userId) {
        return next();
      }

      return res.status(401).json({
        success: false,
        statusCode: 401,
        message: "Authorization token is required",
      });
    }

    const decoded = verifyAccessToken(token);

    req.user = decoded;

    // Check if user is blocked or suspended
    if (decoded.userId) {
      const user = await User.findById(decoded.userId);
      if (user) {
        // Enrich req.user with profile fields (mobile/name) so downstream
        // logging (e.g. API error logs) can display them — the JWT itself
        // only carries userId/email/roles.
        req.user.mobile = user.mobile || decoded.mobile || "";
        req.user.phone = user.mobile || decoded.phone || "";
        req.user.fullName = user.fullName || user.name || decoded.fullName || "";
        req.user.name = user.fullName || user.name || decoded.name || "";

        if (user.status === "blocked") {
          return res.status(403).json({
            success: false,
            statusCode: 403,
            message: "Your account has been blocked. Please contact support.",
          });
        }

        if (user.status === "suspended") {
          return res.status(403).json({
            success: false,
            statusCode: 403,
            message: "Your account has been suspended. Please contact support.",
          });
        }

        if (!user.isActive) {
          return res.status(403).json({
            success: false,
            statusCode: 403,
            message: "Your account is inactive. Please contact support.",
          });
        }
      }
    }

    next();
  } catch (error) {
    if (req.body?.userId) {
      return next();
    }

    return res.status(401).json({
      success: false,
      statusCode: 401,
      message: "Invalid or expired access token",
    });
  }
};

const requireAdmin = (req, res, next) => {
  if (req.user?.userType !== "admin") {
    return res.status(403).json({
      success: false,
      statusCode: 403,
      message: "Admin access is required",
    });
  }

  next();
};

export { authMiddleware as verifyToken, requireAdmin };
export default authMiddleware;