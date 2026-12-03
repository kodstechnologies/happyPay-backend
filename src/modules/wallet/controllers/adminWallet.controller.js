import ApiResponse from "../../../utils/ApiResponse.js";
import { asyncHandler } from "../../../utils/asyncHandler.js";
import {
  getAdminWalletBalanceService,
  debitRetailerToAdminService,
  getAdminWalletTransactionsService,
} from "../services/adminWallet.service.js";

const getAdminId = (req) => req.user?.userId || req.user?.adminId || req.user?.id;

/**
 * GET /api/v1/admin/wallet/balance
 */
export const getAdminWalletBalanceController = asyncHandler(async (req, res) => {
  const adminId = getAdminId(req);
  const result = await getAdminWalletBalanceService(adminId);

  return res.status(200).json(
    ApiResponse.success(result, "Admin wallet balance fetched successfully")
  );
});

/**
 * POST /api/v1/admin/wallet/debit-retailer
 */
export const debitRetailerWalletController = asyncHandler(async (req, res) => {
  const adminId = getAdminId(req);
  const result = await debitRetailerToAdminService(adminId, req.body);

  return res.status(200).json(
    ApiResponse.success(result, "Amount debited from retailer and credited to admin wallet")
  );
});

/**
 * GET /api/v1/admin/wallet/transactions
 */
export const getAdminWalletTransactionsController = asyncHandler(async (req, res) => {
  const adminId = getAdminId(req);
  const result = await getAdminWalletTransactionsService(adminId, {
    page: req.query.page,
    limit: req.query.limit,
  });

  return res.status(200).json(
    ApiResponse.success(
      result.data,
      "Admin wallet transactions fetched successfully",
      result.meta
    )
  );
});
