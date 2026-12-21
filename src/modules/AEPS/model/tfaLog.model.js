import mongoose from "mongoose";

const tfaLogSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    mobile: { type: String, default: "", index: true },
    fullName: { type: String, default: "" },
    outletId: { type: String, default: "" },
    actcode: { type: String, default: "" },
    aadhaar: { type: String, default: "" }, // masked client-side; stored for audit
    status: {
      type: String,
      enum: ["success", "failed"],
      default: "failed",
      index: true,
    },
    message: { type: String, default: "" },
    // Raw payload sent to the provider (includes PID biometric fields)
    requestPayload: { type: mongoose.Schema.Types.Mixed, default: null },
    // Raw response returned by the provider
    providerResponse: { type: mongoose.Schema.Types.Mixed, default: null },
    // Device identifiers captured from the PID XML
    deviceName: { type: String, default: "" },
    deviceMaker: { type: String, default: "" }, // mi
    rdsId: { type: String, default: "" },
    dpId: { type: String, default: "" },
    srno: { type: String, default: "" },
    ci: { type: String, default: "" },
  },
  { timestamps: true }
);

tfaLogSchema.index({ createdAt: -1 });

const TfaLog = mongoose.model("TfaLog", tfaLogSchema);

export default TfaLog;
