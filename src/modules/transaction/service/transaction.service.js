import mongoose from "mongoose";
import Transaction from "../model/transaction.model.js";
import Wallet from "../../wallet/model/wallet.model.js";
import {
  escapeRegex,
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

  // Standalone commission credits live in the commission history.
  if (String(options.excludeCommission) === "true") {
    filter.$and = [...(filter.$and || []), { service: { $ne: "COMMISSION" } }];
  }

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

const roundMoney = (value) => Math.round(Number(value || 0) * 100) / 100;

const EMPTY_COMMISSION_SUMMARY = Object.freeze({ gross: 0, tds: 0, gst: 0, net: 0 });

const positive = (expr) => ({ $max: [{ $ifNull: [expr, 0] }, 0] });
const firstPositive = (primary, fallback) => ({
  $cond: [{ $gt: [positive(primary), 0] }, positive(primary), fallback],
});

/**
 * Fetches the commission history for a retailer or distributor wallet.
 * Includes commission earned on the user's own transactions and standalone
 * COMMISSION credits (distributor commission from downline retailers).
 * Summary totals cover successful commissions only.
 */
export const getRetailerCommissions = async (userId, options = {}) => {
  const { page, limit, skip } = parsePagination(options);

  const wallet = userId ? await Wallet.findOne({ user: userId }).select("_id").lean() : null;
  if (!wallet) {
    return {
      commissions: [],
      summary: { ...EMPTY_COMMISSION_SUMMARY },
      pagination: buildPaginationMetadata(0, page, limit),
    };
  }

  const filter = buildQueryFilter(wallet._id, {
    status: options.status,
    startDate: options.startDate,
    endDate: options.endDate,
    search: options.search,
  });

  const conditions = [
    ...(filter.$and || []),
    {
      $or: [
        { service: "COMMISSION", type: "credit", amount: { $gt: 0 } },
        { service: { $ne: "COMMISSION" }, commissionEarned: { $gt: 0 } },
      ],
    },
  ];

  const service = String(options.service || "ALL").trim().toUpperCase();
  if (service !== "ALL") {
    const services = service === "SETTLEMENT" ? ["SETTLEMENT", "PAYOUT"] : [service];
    const pattern = services.map(escapeRegex).join("|");
    conditions.push({
      $or: [
        { service: { $in: services } },
        {
          service: "COMMISSION",
          description: new RegExp(`^Distributor Commission for (?:${pattern}) \\(`),
        },
      ],
    });
  }
  filter.$and = conditions;

  const userObjectId = new mongoose.Types.ObjectId(String(userId));
  const isStandalone = { $eq: ["$service", "COMMISSION"] };

  const [result] = await Transaction.aggregate([
    { $match: filter },
    {
      $project: {
        transactionId: 1,
        service: 1,
        type: 1,
        amount: 1,
        status: 1,
        description: 1,
        payee: 1,
        commissionEarned: 1,
        commissionBreakdown: 1,
        createdAt: 1,
        parsed: {
          $cond: [
            isStandalone,
            {
              $regexFind: {
                input: { $ifNull: ["$description", ""] },
                regex: "^Distributor Commission for (\\S+) \\(Retailer Ref: ([^)]+)\\)",
              },
            },
            null,
          ],
        },
      },
    },
    {
      $addFields: {
        sourceService: { $ifNull: [{ $arrayElemAt: ["$parsed.captures", 0] }, "$service"] },
        sourceTransactionId: { $ifNull: [{ $arrayElemAt: ["$parsed.captures", 1] }, "$transactionId"] },
        lookupId: { $ifNull: [{ $arrayElemAt: ["$parsed.captures", 1] }, ""] },
      },
    },
    {
      $lookup: {
        from: Transaction.collection.name,
        localField: "lookupId",
        foreignField: "transactionId",
        pipeline: [
          {
            $match: {
              $or: [
                { "commissionBreakdown.distributorId": userObjectId },
                { distributorId: userObjectId },
              ],
            },
          },
          { $project: { _id: 0, amount: 1, commissionBreakdown: 1 } },
        ],
        as: "source",
      },
    },
    { $addFields: { source: { $arrayElemAt: ["$source", 0] } } },
    {
      $addFields: {
        net: { $cond: [isStandalone, firstPositive("$commissionEarned", positive("$amount")), positive("$commissionEarned")] },
        rawGross: {
          $cond: [
            isStandalone,
            positive("$source.commissionBreakdown.distributorCommission"),
            positive("$commissionBreakdown.retailerCommission"),
          ],
        },
        tds: {
          $cond: [
            isStandalone,
            positive("$source.commissionBreakdown.distributorTds"),
            positive("$commissionBreakdown.retailerTds"),
          ],
        },
        gst: {
          $cond: [
            isStandalone,
            positive("$source.commissionBreakdown.distributorGst"),
            positive("$commissionBreakdown.retailerGst"),
          ],
        },
      },
    },
    {
      $project: {
        transactionId: 1,
        sourceTransactionId: 1,
        service: "$sourceService",
        commissionType: { $cond: [isStandalone, "distributor", "retailer"] },
        transactionAmount: {
          $cond: [isStandalone, { $ifNull: ["$source.amount", null] }, "$amount"],
        },
        description: 1,
        payee: 1,
        status: 1,
        createdAt: 1,
        gross: { $max: ["$rawGross", "$net"] },
        tds: 1,
        gst: 1,
        net: 1,
      },
    },
    {
      $facet: {
        items: [{ $sort: { createdAt: -1, _id: -1 } }, { $skip: skip }, { $limit: limit }],
        count: [{ $count: "total" }],
        summary: [
          { $match: { status: "success" } },
          {
            $group: {
              _id: null,
              gross: { $sum: "$gross" },
              tds: { $sum: "$tds" },
              gst: { $sum: "$gst" },
              net: { $sum: "$net" },
            },
          },
        ],
      },
    },
  ]);

  const total = result?.count?.[0]?.total || 0;
  const totals = result?.summary?.[0] || EMPTY_COMMISSION_SUMMARY;

  return {
    commissions: (result?.items || []).map((item) => ({
      ...item,
      gross: roundMoney(item.gross),
      tds: roundMoney(item.tds),
      gst: roundMoney(item.gst),
      net: roundMoney(item.net),
    })),
    summary: {
      gross: roundMoney(totals.gross),
      tds: roundMoney(totals.tds),
      gst: roundMoney(totals.gst),
      net: roundMoney(totals.net),
    },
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

export default { getRetailerTransactions, getRetailerCommissions, getDistributorCommissionsForRetailer };
