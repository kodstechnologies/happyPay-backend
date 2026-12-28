import { Router } from "express";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import requireAdmin from "../../../middlewares/admin.middleware.js";
import {
  register,
  login,
  logout,
  getProfile,
  forgotPassword,
  resetPassword,
  list,
  detail,
  updateKyc,
  updateRetailerProfile,
  getAuditLogs,
  getRetailerTransactionsAdmin,
  getDistributorSubRetailersAdmin,
  updateAccountStatus,
  updateServiceAccess,
  getAllTransactionsAdmin,
  getAepsCashWithdrawals,
  getAepsTfaLogs,
  updateDeviceToken,
  getAdminDashboard,
  deleteRetailer,
} from "../controllers/admin.controller.js";
import {
  getDistributorMappingController,
  assignRetailerMappingController,
} from "../../network/controllers/distributorMapping.controller.js";

const router = Router();

// Auth routes (unprotected or self-protected)
router.post("/auth/register", register);
router.post("/auth/login", login);
router.post("/auth/logout", authMiddleware, requireAdmin, logout);
router.post("/auth/forgot-password", forgotPassword);
router.post("/auth/reset-password", resetPassword);

// Device token update for FCM push notifications (protected)
router.patch("/device-token", authMiddleware, requireAdmin, updateDeviceToken);

// Profile / Auth verification routes (protected)
router.get("/profile", authMiddleware, requireAdmin, getProfile);
router.get("/auth/me", authMiddleware, requireAdmin, getProfile);


// Retailer routes (protected)
router.get("/retailers", authMiddleware, requireAdmin, list);
router.get("/retailers/:id", authMiddleware, requireAdmin, detail);
router.put("/retailers/:id/kyc", authMiddleware, requireAdmin, updateKyc);
// PUT /api/admin/retailers/:id — edit retailer profile fields
router.put("/retailers/:id", authMiddleware, requireAdmin, updateRetailerProfile);
router.patch("/retailers/:id/status", authMiddleware, requireAdmin, updateAccountStatus);
router.patch("/retailers/:id/service-access", authMiddleware, requireAdmin, updateServiceAccess);
// DELETE /api/admin/retailers/:id — permanently delete retailer + wallet/mappings/eKYC
router.delete("/retailers/:id", authMiddleware, requireAdmin, deleteRetailer);

// Audit logs routes (protected)
router.get("/audit-logs", authMiddleware, requireAdmin, getAuditLogs);

// Retailer transaction history (protected)
// GET /api/admin/retailers/:id/transactions
// Query: service, status, type, startDate, endDate, search, page, limit
router.get("/retailers/:id/transactions", authMiddleware, requireAdmin, getRetailerTransactionsAdmin);

// Distributor sub-retailer list (protected)
// GET /api/admin/retailers/:id/sub-retailers
// Query: search, status, adminApproved, page, limit
router.get("/retailers/:id/sub-retailers", authMiddleware, requireAdmin, getDistributorSubRetailersAdmin);

// All transactions across platform (protected)
// GET /api/admin/transactions
// Query: service, status, type, startDate, endDate, search, page, limit
router.get("/transactions", authMiddleware, requireAdmin, getAllTransactionsAdmin);

// AEPS cash withdrawal responses across all retailers (protected)
// GET /api/admin/aeps/cash-withdrawals
// Query: status, startDate, endDate, search, page, limit
router.get("/aeps/cash-withdrawals", authMiddleware, requireAdmin, getAepsCashWithdrawals);

// AEPS TFA (2FA) verification logs across all retailers (protected)
// GET /api/admin/aeps/tfa-logs
// Query: status, startDate, endDate, search, page, limit
router.get("/aeps/tfa-logs", authMiddleware, requireAdmin, getAepsTfaLogs);

// Distributor-retailer mapping (protected)
// GET  /api/admin/distributor-mapping
// PUT  /api/admin/distributor-mapping/:retailerId  body: { distributorId | null }
router.get("/distributor-mapping", authMiddleware, requireAdmin, getDistributorMappingController);
router.put("/distributor-mapping/:retailerId", authMiddleware, requireAdmin, assignRetailerMappingController);

// Admin dashboard live unified metrics (protected)
// GET /api/admin/dashboard
router.get("/dashboard", authMiddleware, requireAdmin, getAdminDashboard);

export default router;
