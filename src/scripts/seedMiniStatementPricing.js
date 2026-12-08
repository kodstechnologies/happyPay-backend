import dotenv from "dotenv";
dotenv.config();

import mongoose from "mongoose";
import Plan from "../modules/pricing/models/plan.model.js";

/**
 * Seeds / updates the "mini statement" category under the AEPS service
 * for ALL existing plans, with a flat ₹1 commission pricing slab.
 *
 *   chargeAmount (Commission) = 1
 *   retailerAmount            = 1
 *   distributorAmount         = 0
 *   adminAmount               = 0
 *
 * - Plans that already have AEPS get mini statement added/updated.
 * - Plans without AEPS are skipped (unless FORCE_ADD_AEPS=1).
 *
 * Run:  node src/scripts/seedMiniStatementPricing.js
 */

const MINI_STATEMENT_PRICING = [
  {
    type: "COMMISSION",
    calculationType: "FIXED",
    slabs: [
      {
        minAmount: 0,
        maxAmount: null,
        chargeAmount: 1,
        adminAmount: 0,
        distributorAmount: 0,
        retailerAmount: 1,
      },
    ],
  },
];

const FORCE_ADD_AEPS = String(process.env.FORCE_ADD_AEPS || "").trim() === "1";

const ensureMiniStatementOnPlan = (plan) => {
  let aepsService = (plan.services || []).find(
    (s) => String(s.serviceId).trim().toUpperCase() === "AEPS"
  );

  if (!aepsService) {
    if (!FORCE_ADD_AEPS) {
      return { skipped: true, reason: "no AEPS service" };
    }
    plan.services.push({ serviceId: "AEPS", categories: [], pricing: [] });
    aepsService = plan.services[plan.services.length - 1];
  }

  if (!Array.isArray(aepsService.categories)) {
    aepsService.categories = [];
  }

  let category = aepsService.categories.find(
    (c) => String(c.categoryName).trim().toLowerCase() === "mini statement"
  );

  if (!category) {
    aepsService.categories.push({
      categoryName: "mini statement",
      pricing: MINI_STATEMENT_PRICING,
    });
    return { skipped: false, action: "added" };
  }

  category.pricing = MINI_STATEMENT_PRICING;
  return { skipped: false, action: "updated" };
};

const seedMiniStatementPricing = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI);
    console.log("MongoDB connected");

    const plans = await Plan.find({});
    console.log(`Found ${plans.length} plan(s)`);

    let added = 0;
    let updated = 0;
    let skipped = 0;

    for (const plan of plans) {
      const result = ensureMiniStatementOnPlan(plan);
      if (result.skipped) {
        skipped += 1;
        console.log(`SKIP  ${plan.name} (${plan._id}) — ${result.reason}`);
        continue;
      }

      plan.markModified("services");
      await plan.save();

      if (result.action === "added") {
        added += 1;
        console.log(`ADD   ${plan.name} (${plan._id}) — mini statement ₹1`);
      } else {
        updated += 1;
        console.log(`UPDATE ${plan.name} (${plan._id}) — mini statement ₹1`);
      }
    }

    console.log(
      `Done — added=${added}, updated=${updated}, skipped=${skipped}`
    );
    process.exit(0);
  } catch (error) {
    console.error("Seed failed:", error);
    process.exit(1);
  }
};

seedMiniStatementPricing();
