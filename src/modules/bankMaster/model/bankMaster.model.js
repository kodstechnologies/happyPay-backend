import mongoose from "mongoose";

/**
 * Normalize a bank name for deduplication/matching.
 * Lowercases, replaces non-alphanumeric chars with spaces, collapses whitespace.
 */
export const normalizeName = (name) =>
  String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const bankMasterSchema = new mongoose.Schema(
  {
    bankName: { type: String, required: true, trim: true },
    logoUrl: { type: String, trim: true, default: null },
    normalizedName: { type: String, required: true, trim: true, lowercase: true, unique: true },
    aeps: {
      bankId: { type: String, trim: true, default: null },
      iin: { type: String, trim: true, default: null },
      enabled: { type: Boolean, default: false },
    },
    payout: {
      bankCode: { type: String, trim: true, default: null },
      enabled: { type: Boolean, default: false },
    },
    isActive: { type: Boolean, default: true },
    lastSyncedAt: { type: Date, default: null },
    syncSource: { type: String, enum: ["aeps", "payout", "both"], default: null },
  },
  { timestamps: true }
);

bankMasterSchema.index({ isActive: 1 });
bankMasterSchema.index({ "aeps.enabled": 1 });
bankMasterSchema.index({ "payout.enabled": 1 });

const BankMaster = mongoose.model("BankMaster", bankMasterSchema);
export default BankMaster;
