import Transaction from "../model/transaction.model.js";
import Wallet from "../../wallet/model/wallet.model.js";
import {
  parsePagination,
  buildPaginationMetadata,
  buildTransactionFilter as buildQueryFilter, // alias preserves all internal call-sites unchanged
} from "../../../utils/queryHelpers.js";

// ---------------------------------------------------------------------------
// Public service method
// ---------------------------------------------------------------------------

/**
 * Fetches paginated, filtered transactions for a given user (by their wallet).
 * Supports: service, status, type, startDate, endDate, search, page, limit.
 *
 * Returns an empty list (never throws) when the user has no wallet yet.
 *
 * @param {string} userId   - MongoDB ObjectId string of the retailer / user
 * @param {Object} options  - Query-string parameters forwarded from the controller
 * @returns {{ transactions: Object[], pagination: Object }}
 */
export const getRetailerTransactions = async (userId, options = {}) => {
  const { page, limit, skip } = parsePagination(options);

  const wallet = await Wallet.findOne({ user: userId }).select("_id").lean();
  if (!wallet) {
    return {
      transactions: [],
      pagination: buildPaginationMetadata(0, page, limit),
    };
  }

  const filter = buildQueryFilter(wallet._id, options);

  const [transactions, total] = await Promise.all([
    Transaction.find(filter)
      .select("-__v")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Transaction.countDocuments(filter),
  ]);

  return {
    transactions,
    pagination: buildPaginationMetadata(total, page, limit),
  };
};

/**
 * Fetches transactions of a downline retailer on which a specific distributor
 * earned commission (commissionBreakdown.distributorId matches).
 * Returns the retailer-side transaction docs so the distributor can see gross
 * commission, TDS, GST and net credited per transaction.
 *
 * @param {string} retailerId    - MongoDB ObjectId string of the retailer
 * @param {string} distributorId - MongoDB ObjectId string of the distributor
 * @param {Object} options       - Query-string parameters (page, limit, ...)
 */
export const getDistributorCommissionsForRetailer = async (retailerId, distributorId, options = {}) => {
  const { page, limit, skip } = parsePagination(options);

  const wallet = await Wallet.findOne({ user: retailerId }).select("_id").lean();
  if (!wallet) {
    return {
      transactions: [],
      totalCommission: 0,
      pagination: buildPaginationMetadata(0, page, limit),
    };
  }

  const filter = {
    wallet: wallet._id,
    "commissionBreakdown.distributorId": distributorId,
    $or: [
      { "commissionBreakdown.distributorNetCommission": { $gt: 0 } },
      { "commissionBreakdown.distributorCommission": { $gt: 0 } },
    ],
  };

  const [transactions, total, agg] = await Promise.all([
    Transaction.find(filter)
      .select("transactionId providerTxnId service amount status type createdAt commissionBreakdown")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Transaction.countDocuments(filter),
    Transaction.aggregate([
      { $match: filter },
      {
        $group: {
          _id: null,
          gross: { $sum: "$commissionBreakdown.distributorCommission" },
          tds: { $sum: "$commissionBreakdown.distributorTds" },
          gst: { $sum: "$commissionBreakdown.distributorGst" },
          net: { $sum: "$commissionBreakdown.distributorNetCommission" },
        },
      },
    ]),
  ]);

  const totals = agg[0] || { gross: 0, tds: 0, gst: 0, net: 0 };

  return {
    transactions,
    totalCommission: {
      gross: Math.round((totals.gross || 0) * 100) / 100,
      tds: Math.round((totals.tds || 0) * 100) / 100,
      gst: Math.round((totals.gst || 0) * 100) / 100,
      net: Math.round((totals.net || 0) * 100) / 100,
    },
    pagination: buildPaginationMetadata(total, page, limit),
  };
};

export default { getRetailerTransactions, getDistributorCommissionsForRetailer };
