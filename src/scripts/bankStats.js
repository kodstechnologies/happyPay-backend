import dotenv from "dotenv";
dotenv.config();
import mongoose from "mongoose";
import { writeFileSync } from "fs";
import BankMaster from "../modules/bankMaster/model/bankMaster.model.js";
import { BANK_LOGOS } from "../modules/bankMaster/constants/bankLogos.js";

const stats = async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const banks = await BankMaster.find({}).lean();

  const total = banks.length;
  const aepsEnabled = banks.filter((b) => b.aeps?.enabled).length;
  const payoutEnabled = banks.filter((b) => b.payout?.enabled).length;
  const isActive = banks.filter((b) => b.isActive).length;
  const withLogo = banks.filter((b) => b.logoUrl).length;
  const mapped = banks.filter((b) => BANK_LOGOS[b.normalizedName]).length;
  const unmapped = banks.filter((b) => !BANK_LOGOS[b.normalizedName]);
  const syncSource = banks.reduce((acc, b) => {
    acc[b.syncSource || "none"] = (acc[b.syncSource || "none"] || 0) + 1;
    return acc;
  }, {});

  console.log(JSON.stringify({ total, aepsEnabled, payoutEnabled, isActive, withLogo, mappedInFile: mapped, unmappedCount: unmapped.length, syncSource }, null, 2));

  // Dump unmapped names for analysis
  writeFileSync("unmapped-banks.json", JSON.stringify(unmapped.map((b) => ({ name: b.bankName, normalized: b.normalizedName, aeps: !!b.aeps?.enabled, payout: !!b.payout?.enabled })), null, 2));
  console.log("Unmapped list written to unmapped-banks.json");
  await mongoose.disconnect();
};
stats();
