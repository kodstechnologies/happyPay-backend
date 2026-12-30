import dotenv from "dotenv";
dotenv.config();

import mongoose from "mongoose";
import BankMaster, { normalizeName } from "../modules/bankMaster/model/bankMaster.model.js";
import { BANK_LOGOS } from "../modules/bankMaster/constants/bankLogos.js";

/**
 * Backfills logoUrl on all BankMaster documents using BANK_LOGOS map.
 * Only sets logoUrl when the bank doesn't already have one (admin overrides
 * are preserved). Banks without a mapping are skipped and reported.
 *
 * Run: node src/scripts/seedBankLogos.js
 */
const seedBankLogos = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI);
    console.log("MongoDB connected");

    const banks = await BankMaster.find({}).lean();
    console.log(`Found ${banks.length} banks in BankMaster`);

    let updated = 0;
    let skipped = 0;
    const unmapped = [];

    for (const bank of banks) {
      const normalized = bank.normalizedName || normalizeName(bank.bankName);
      const logoUrl = BANK_LOGOS[normalized];

      if (!logoUrl) {
        unmapped.push(bank.bankName);
        continue;
      }
      // Preserve admin-set logos; only fill empty or legacy CDN (clearbit) URLs
      const isAuto = !bank.logoUrl || bank.logoUrl.includes("logo.clearbit.com");
      if (!isAuto) {
        skipped++;
        continue;
      }

      await BankMaster.updateOne({ _id: bank._id }, { $set: { logoUrl } });
      updated++;
    }

    console.log(`\nDone. updated=${updated}, alreadyHadLogo=${skipped}, unmapped=${unmapped.length}`);
    if (unmapped.length) {
      console.log("Unmapped banks (no logo found):");
      unmapped.forEach((n) => console.log(`  - ${n}`));
    }
  } catch (err) {
    console.error("Seed failed:", err);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
};

seedBankLogos();
