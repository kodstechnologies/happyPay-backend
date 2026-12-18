import ApiErrorLog from "../model/apiErrorLog.model.js";

export const listApiErrorLogs = async ({ page = 1, limit = 20, search = "", statusCode = "", role = "", from = "", to = "" }) => {
  const p = Math.max(1, parseInt(page) || 1);
  const l = Math.min(100, Math.max(1, parseInt(limit) || 20));

  const query = {};
  if (statusCode) query.statusCode = Number(statusCode);
  if (role) query.role = role;
  if (from || to) {
    query.createdAt = {};
    if (from) query.createdAt.$gte = new Date(from);
    if (to) query.createdAt.$lte = new Date(to);
  }
  if (search) {
    const rx = new RegExp(String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    query.$or = [
      { url: rx },
      { errorMessage: rx },
      { userName: rx },
      { userMobile: rx },
      { userEmail: rx },
      { providerRoute: rx },
      { providerUrl: rx },
    ];
  }

  const [items, total] = await Promise.all([
    ApiErrorLog.find(query)
      .sort({ createdAt: -1 })
      .skip((p - 1) * l)
      .limit(l)
      .lean(),
    ApiErrorLog.countDocuments(query),
  ]);

  return {
    items,
    pagination: { page: p, limit: l, total, totalPages: Math.ceil(total / l) },
  };
};

export const getApiErrorLogById = async (id) => ApiErrorLog.findById(id).lean();
