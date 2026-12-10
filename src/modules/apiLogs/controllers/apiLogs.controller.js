import { asyncHandler } from "../../../utils/asyncHandler.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import ApiError from "../../../utils/ApiError.js";
import { listApiErrorLogs, getApiErrorLogById } from "../services/apiLogs.service.js";

export const getApiErrorLogsController = asyncHandler(async (req, res) => {
  const { page, limit, search, statusCode, role, from, to } = req.query;
  const result = await listApiErrorLogs({ page, limit, search, statusCode, role, from, to });
  return res.status(200).json(ApiResponse.success(result.items, "API error logs fetched", { pagination: result.pagination }));
});

export const getApiErrorLogByIdController = asyncHandler(async (req, res) => {
  const log = await getApiErrorLogById(req.params.id);
  if (!log) throw ApiError.notFound("Log entry not found");
  return res.status(200).json(ApiResponse.success(log, "API error log fetched"));
});
