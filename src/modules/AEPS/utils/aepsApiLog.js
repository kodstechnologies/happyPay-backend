import logger from "../../../utils/logger.js";

const maskLast4 = (value) => {
  const digits = String(value || "").replace(/\D/g, "");
  return digits ? digits.slice(-4) : null;
};

const readProviderSummary = (providerData) => {
  if (!providerData || typeof providerData !== "object") {
    return {
      providerStatus: null,
      providerCode: null,
      providerMessage: null,
      txnid: null,
    };
  }

  const nested = providerData.details && typeof providerData.details === "object"
    ? providerData.details
    : providerData;

  let providerMessage = nested.msg || nested.message || providerData.message || providerData.msg || null;
  if (typeof providerMessage === "object" && providerMessage !== null) {
    try {
      providerMessage = Object.values(providerMessage).flat().filter(Boolean).join(", ");
    } catch {
      providerMessage = JSON.stringify(providerMessage);
    }
  }

  return {
    providerStatus: nested.status || providerData.status || null,
    providerCode: nested.code || nested.errorCode || providerData.code || providerData.errorCode || null,
    providerMessage: providerMessage || null,
    txnid: nested.txnid || providerData.txnid || null,
  };
};

const buildAepsLogContext = ({ api, source, req, statusCode, message, error, extra = {} }) => {
  const providerData =
    extra.providerResponse ||
    error?.providerData ||
    error?.response?.data ||
    error?.data ||
    null;
  const provider = readProviderSummary(providerData);

  return {
    aepsApi: api,
    source,
    userId: String(req?.user?.userId || req?.user?._id || req?.user?.id || req?.body?.userId || "") || null,
    outletId: req?.body?.outlet_id || extra.outletId || null,
    amount: req?.body?.amount ?? extra.amount ?? null,
    statusCode: statusCode || error?.statusCode || error?.response?.status || 500,
    message: message || error?.message || null,
    hasReferenceKey: Boolean(extra.hasReferenceKey ?? req?.body?.referenceKey),
    aadhaarLast4: maskLast4(req?.body?.aadhaar),
    providerRoute: error?.providerRoute || extra.providerRoute || null,
    ...provider,
    txnid: extra.txnid || provider.txnid || null,
  };
};

export const logAepsApiRequest = ({ api, req, extra = {} }) => {
  const payload = {
    aepsApi: api,
    userId: String(req?.user?.userId || req?.user?._id || req?.user?.id || req?.body?.userId || "") || null,
    outletId: req?.body?.outlet_id || extra.outletId || null,
    amount: req?.body?.amount ?? extra.amount ?? null,
    hasReferenceKey: Boolean(extra.hasReferenceKey ?? req?.body?.referenceKey),
    aadhaarLast4: maskLast4(req?.body?.aadhaar),
    bankiin: extra.bankiin || req?.body?.bankiin || null,
    highAmount: extra.highAmount ?? null,
  };

  console.log(`[AEPS ${api}] request`, payload);
  logger.info(payload, `[AEPS ${api}] request`);
};

export const logAepsApiError = ({ api, source, req, statusCode, message, error, extra = {} }) => {
  const payload = buildAepsLogContext({ api, source, req, statusCode, message, error, extra });
  if (req) {
    req.aepsApiErrorLogged = true;
  }
  console.error(`[AEPS ${api}] ${source} error`, payload);
  logger.error(payload, `[AEPS ${api}] ${source} error`);
};

export const aepsApiErrorLogMiddleware = (api) => (req, res, next) => {
  const originalJson = res.json.bind(res);

  res.json = (body) => {
    const statusCode = Number(res.statusCode || body?.statusCode || 200);
    const failed = statusCode >= 400 || body?.success === false;
    if (failed && !req.aepsApiErrorLogged) {
      const providerData = body?.data && typeof body.data === "object" ? body.data : null;
      const source =
        providerData?.status || providerData?.msg || providerData?.message || providerData?.details
          ? "provider"
          : "our";

      logAepsApiError({
        api,
        source,
        req,
        statusCode,
        message: body?.message || body?.msg || "Request failed",
        extra: { providerResponse: providerData },
      });
    }

    return originalJson(body);
  };

  next();
};

export const logAepsApiSuccess = ({ api, req, extra = {} }) => {
  const payload = {
    aepsApi: api,
    userId: String(req?.user?.userId || req?.user?._id || req?.user?.id || req?.body?.userId || "") || null,
    outletId: req?.body?.outlet_id || extra.outletId || null,
    amount: req?.body?.amount ?? extra.amount ?? null,
    hasReferenceKey: Boolean(extra.hasReferenceKey ?? req?.body?.referenceKey),
    aadhaarLast4: maskLast4(req?.body?.aadhaar),
    providerStatus: extra.providerStatus || null,
    txnid: extra.txnid || null,
  };

  console.log(`[AEPS ${api}] success`, payload);
  logger.info(payload, `[AEPS ${api}] success`);
};
