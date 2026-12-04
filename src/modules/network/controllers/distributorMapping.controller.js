import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import {
  getDistributorMappingOverview,
  assignRetailerToDistributor,
} from "../services/distributorMapping.service.js";

export const getDistributorMappingController = asyncHandler(async (req, res) => {
  const data = await getDistributorMappingOverview();
  return res
    .status(200)
    .json(ApiResponse.success(data, "Distributor mapping fetched successfully"));
});

export const assignRetailerMappingController = asyncHandler(async (req, res) => {
  const { retailerId } = req.params;
  const { distributorId } = req.body || {};
  const data = await assignRetailerToDistributor(retailerId, distributorId || null);
  return res
    .status(200)
    .json(ApiResponse.success(data, "Retailer mapping updated successfully"));
});
