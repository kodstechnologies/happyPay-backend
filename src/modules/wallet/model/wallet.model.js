import mongoose from "mongoose";

const walletSchema = new mongoose.Schema(
  {
    // Retailer / distributor wallet owner. Sparse so admin wallets can omit it.
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: false,
      unique: true,
      sparse: true,
    },
    // Admin wallet owner. Sparse so retailer wallets can omit it.
    admin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      required: false,
      unique: true,
      sparse: true,
    },
    balance: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    holdBalance: {
      type: Number,
      default: 0,
      min: 0,
    },
    currency: {
      type: String,
      default: "INR",
    },
    status: {
      type: String,
      enum: ["active", "frozen", "suspended"],
      default: "active",
    },
    isWalletLocked: {
      type: Boolean,
      default: false,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
    lockedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null,
    },
    lockReason: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

walletSchema.pre("validate", function (next) {
  const hasUser = Boolean(this.user);
  const hasAdmin = Boolean(this.admin);
  if (hasUser === hasAdmin) {
    next(new Error("Wallet must belong to either a user or an admin, not both or neither"));
    return;
  }
  next();
});

const Wallet = mongoose.model("Wallet", walletSchema);

export default Wallet;
