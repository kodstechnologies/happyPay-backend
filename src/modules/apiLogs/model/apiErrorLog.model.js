import mongoose from "mongoose";

const apiErrorLogSchema = new mongoose.Schema(
  {
    // Who triggered the request
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    adminId: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null },
    userName: { type: String, default: "" },
    userMobile: { type: String, default: "" },
    userEmail: { type: String, default: "" },
    role: { type: String, default: "unknown" }, // retailer | distributor | admin | guest

    // What was called
    method: { type: String, required: true },
    url: { type: String, required: true },
    ip: { type: String, default: "" },
    userAgent: { type: String, default: "" },

    // Our API response sent back to the client
    statusCode: { type: Number, required: true },
    errorMessage: { type: String, default: "" },
    requestBody: { type: mongoose.Schema.Types.Mixed, default: null }, // sanitized
    apiResponse: { type: mongoose.Schema.Types.Mixed, default: null }, // response we returned

    // Upstream provider response (if the failure came from an external API)
    providerResponse: { type: mongoose.Schema.Types.Mixed, default: null },
    providerRoute: { type: String, default: "" }, // e.g. /api/public/upi/ekyc
    providerUrl: { type: String, default: "" },   // full URL incl. base

    stack: { type: String, default: "" },
  },
  { timestamps: true }
);

apiErrorLogSchema.index({ createdAt: -1 });
apiErrorLogSchema.index({ statusCode: 1 });
apiErrorLogSchema.index({ userId: 1 });

const ApiErrorLog = mongoose.model("ApiErrorLog", apiErrorLogSchema);
export default ApiErrorLog;
