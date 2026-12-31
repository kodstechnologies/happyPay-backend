import mongoose from "mongoose";

const aepsCustomerSchema = new mongoose.Schema(
  {
    retailer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    aadhaarHash: {
      type: String,
      required: true,
    },
    aadhaarLast4: {
      type: String,
      required: true,
    },
    mobile: {
      type: String,
      required: true,
    },
    lastUsedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

aepsCustomerSchema.index({ retailer: 1, aadhaarHash: 1 }, { unique: true });

const AepsCustomer = mongoose.model("AepsCustomer", aepsCustomerSchema);

export default AepsCustomer;
