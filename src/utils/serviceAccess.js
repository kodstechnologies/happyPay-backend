export const SERVICE_ACCESS_LABELS = {
  "aeps.balanceEnquiry": "AEPS Balance Enquiry",
  "aeps.cashWithdrawal": "AEPS Cash Withdrawal",
  "aeps.cashDeposit": "AEPS Cash Deposit",
  "aeps.miniStatement": "AEPS Mini Statement",
  bbps: "BBPS",
  dmt: "DMT",
  cms: "CMS",
  upiCashpoint: "UPI Cash Point",
  "settlement.bank": "Settlement to Bank",
  "settlement.retailer": "Settlement to Retailer",
  "settlement.distributor": "Settlement to Distributor",
};

export const SERVICE_ACCESS_KEYS = Object.keys(SERVICE_ACCESS_LABELS);

const readPath = (source, key) =>
  key.split(".").reduce((value, part) => (value == null ? undefined : value[part]), source);

// Missing values (users created before this feature) count as enabled.
export const isServiceEnabled = (serviceAccess, key) => readPath(serviceAccess, key) !== false;

export const normalizeServiceAccess = (serviceAccess) => {
  const result = {};
  for (const key of SERVICE_ACCESS_KEYS) {
    const [group, child] = key.split(".");
    const enabled = isServiceEnabled(serviceAccess, key);
    if (child) {
      result[group] = { ...(result[group] || {}), [child]: enabled };
    } else {
      result[group] = enabled;
    }
  }
  return result;
};

export const buildServiceAccessSchema = () => {
  const schema = {};
  for (const key of SERVICE_ACCESS_KEYS) {
    const [group, child] = key.split(".");
    const field = { type: Boolean, default: true };
    if (child) {
      schema[group] = { ...(schema[group] || {}), [child]: field };
    } else {
      schema[group] = field;
    }
  }
  return schema;
};
