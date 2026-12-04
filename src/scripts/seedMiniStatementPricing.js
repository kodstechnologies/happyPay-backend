import dotenv from "dotenv";
dotenv.config();

import mongoose from "mongoose";
import Plan from "../modules/pricing/models/plan.model.js";

/**
 * Seeds the "mini statement" category under the AEPS service of the
 * default plan with a flat ₹1 commission pricing slab.
 *
 *   chargeAmount (Commission) = 1
 *   retailerAmount            = 1
 *   distributorAmount         = 0
 *   adminAmount               = 0
 *
 * Mini statement is a flat-fee category — no min/max amount range.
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

const seedMiniStatementPricing = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI);
    console.log("MongoDB connected");

    const plan =
      (await Plan.findOne({ isDefault: true, status: "ACTIVE" })) ||
      (await Plan.findOne({ isDefault: true })) ||
      (await Plan.findOne({ name: /default/i }));

    if (!plan) {
      console.error("No default plan found. Create/activate a default plan first.");
      process.exit(1);
    }

    console.log(`Using plan: ${plan.name} (${plan._id})`);

    // Ensure AEPS service entry exists
    let aepsService = plan.services.find(
      (s) => String(s.serviceId).toUpperCase() === "AEPS"
    );
    if (!aepsService) {
      plan.services.push({ serviceId: "AEPS", categories: [], pricing: [] });
      aepsService = plan.services[plan.services.length - 1];
      console.log("AEPS service entry created on plan");
    }

    // Ensure mini statement category exists
    let category = (aepsService.categories || []).find(
      (c) => String(c.categoryName).trim().toLowerCase() === "mini statement"
    );
    if (!category) {
      aepsService.categories.push({
        categoryName: "mini statement",
        pricing: MINI_STATEMENT_PRICING,
      });
      console.log("mini statement category added to AEPS");
    } else {
      category.pricing = MINI_STATEMENT_PRICING;
      console.log("mini statement pricing updated on existing category");
    }

    plan.markModified("services");
    await plan.save();

    console.log("Done — mini statement flat ₹1 commission seeded.");
    process.exit(0);
  } catch (error) {
    console.error("Seed failed:", error);
    process.exit(1);
  }
};

seedMiniStatementPricing();
