import mongoose from "mongoose";
import User from "../../auth/model/user.model.js";
import DistributorMapping from "../model/distributorMapping.model.js";

const userSelect = "_id fullName mobile retailerId distributorId";

const isDistributorUser = (u) => Boolean(u?.distributorId);

/**
 * GET mapping overview:
 * - distributors: users that have a distributorId (converted distributors)
 * - each distributor includes its actively mapped retailers
 * - unassigned: retailers with no mapping to an existing distributor
 */
export const getDistributorMappingOverview = async () => {
  const [distributors, mappings] = await Promise.all([
    User.find({ distributorId: { $exists: true, $nin: [null, ""] } })
      .select(userSelect)
      .lean(),
    DistributorMapping.find({ isActive: true }).lean(),
  ]);

  const mappingByRetailer = new Map(
    mappings.map((m) => [String(m.retailerId), String(m.distributorId)])
  );

  // Distributors referenced by active mappings must appear even if the
  // user doc lacks a distributorId field — otherwise their mapped
  // retailers become invisible (excluded from unassigned AND nested lists).
  const mappedDistributorIds = [...new Set(mappings.map((m) => String(m.distributorId)))];
  const knownDistributorIds = new Set(distributors.map((d) => String(d._id)));
  const missingDistributorIds = mappedDistributorIds.filter(
    (id) => !knownDistributorIds.has(id) && mongoose.Types.ObjectId.isValid(id)
  );
  if (missingDistributorIds.length) {
    const extra = await User.find({ _id: { $in: missingDistributorIds } })
      .select(userSelect)
      .lean();
    distributors.push(...extra);
  }

  const retailerIds = [...mappingByRetailer.keys()];
  const mappedRetailers = retailerIds.length
    ? await User.find({ _id: { $in: retailerIds } }).select(userSelect).lean()
    : [];
  const retailerById = new Map(mappedRetailers.map((r) => [String(r._id), r]));

  const toRetailerChip = (r) => ({
    id: String(r._id),
    name: r.fullName || "Retailer",
    mobile: r.mobile || "",
    retailerId: r.retailerId || null,
  });

  const retailersForDistributor = (distributorId) =>
    mappings
      .filter((m) => String(m.distributorId) === String(distributorId))
      .map((m) => retailerById.get(String(m.retailerId)))
      .filter(Boolean)
      .map(toRetailerChip);

  const distributorsOut = distributors.map((d) => ({
    id: String(d._id),
    name: d.fullName || "Distributor",
    mobile: d.mobile || "",
    distributorId: d.distributorId || null,
    retailers: retailersForDistributor(d._id),
  }));

  // A retailer is mapped only when the assigned distributor still exists.
  // If the distributor user was deleted, show the retailer in Unassigned.
  const shownDistributorIds = new Set(distributorsOut.map((d) => d.id));
  const isMappedToShownDistributor = (retailerId) => {
    const distributorId = mappingByRetailer.get(String(retailerId));
    return Boolean(distributorId && shownDistributorIds.has(distributorId));
  };

  const allRetailers = await User.find({
    retailerId: { $exists: true, $nin: [null, ""] },
    $or: [{ distributorId: null }, { distributorId: { $exists: false } }],
  })
    .select(userSelect)
    .lean();

  const unassignedById = new Map();
  for (const retailer of allRetailers) {
    if (isMappedToShownDistributor(retailer._id)) continue;
    unassignedById.set(String(retailer._id), {
      ...toRetailerChip(retailer),
      currentDistributorId: null,
    });
  }

  for (const retailer of mappedRetailers) {
    if (isMappedToShownDistributor(retailer._id)) continue;
    unassignedById.set(String(retailer._id), {
      ...toRetailerChip(retailer),
      currentDistributorId: null,
    });
  }

  return { distributors: distributorsOut, unassigned: [...unassignedById.values()] };
};

/**
 * Assign / reassign a retailer to a distributor (or unassign with null).
 * Keeps DistributorMapping and the legacy user.ditributor/distributor
 * fields in sync (registration flow reads those fields).
 */
export const assignRetailerToDistributor = async (retailerId, distributorId) => {
  if (!mongoose.Types.ObjectId.isValid(String(retailerId))) {
    const err = new Error("Invalid retailer id");
    err.statusCode = 400;
    throw err;
  }

  const retailer = await User.findById(retailerId);
  if (!retailer) {
    const err = new Error("Retailer not found");
    err.statusCode = 404;
    throw err;
  }

  const clearFields = { ditributor: null, distributor: null };

  if (!distributorId) {
    await DistributorMapping.updateOne(
      { retailerId: retailer._id },
      { $set: { isActive: false } }
    );
    retailer.set(clearFields);
    await retailer.save();
    return { retailerId: String(retailer._id), distributorId: null };
  }

  if (!mongoose.Types.ObjectId.isValid(String(distributorId))) {
    const err = new Error("Invalid distributor id");
    err.statusCode = 400;
    throw err;
  }

  const distributor = await User.findById(distributorId);
  if (!distributor) {
    const err = new Error("Distributor not found");
    err.statusCode = 404;
    throw err;
  }

  await DistributorMapping.findOneAndUpdate(
    { retailerId: retailer._id },
    {
      $set: {
        retailerId: retailer._id,
        distributorId: distributor._id,
        isActive: true,
        mappedAt: new Date(),
      },
    },
    { upsert: true, returnDocument: "after" }
  );

  retailer.ditributor = distributor._id;
  retailer.distributor = distributor._id;
  await retailer.save();

  return {
    retailerId: String(retailer._id),
    distributorId: String(distributor._id),
    distributorName: distributor.fullName || null,
  };
};
