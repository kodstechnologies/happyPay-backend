/**
 * Mini Statement Cashback – Unit Tests
 *
 * Run with: node --experimental-test-module-mocks --test tests/miniStatementCashback.test.js
 */

import test, { describe, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

const VALID_USER_ID = "507f1f77bcf86cd799439011";
const VALID_WALLET_ID = "507f1f77bcf86cd799439022";

const makePlan = ({
  id = "plan-1",
  name = "Default Plan",
  retailerAmount = 0,
  distributorAmount = 0,
} = {}) => ({
  _id: id,
  name,
  status: "ACTIVE",
  services: [
    {
      serviceId: "AEPS",
      pricing: [],
      categories: [
        {
          categoryName: "mini statement",
          pricing: [
            {
              type: "COMMISSION",
              calculationType: "FIXED",
              slabs: [
                {
                  minAmount: 0,
                  maxAmount: null,
                  chargeAmount: retailerAmount + distributorAmount,
                  adminAmount: 0,
                  distributorAmount,
                  retailerAmount,
                },
              ],
            },
          ],
        },
      ],
    },
  ],
});

// ── Shared mutable mock implementations ─────────────────────────────────────
let subFindOneImpl = async () => null;
let planFindOneImpl = async () => null;
let pricingEngineOverride = null;
let processWalletTxnImpl = async (args) => ({
  success: true,
  transaction: { transactionId: args.transactionId, amount: args.amount },
});
let getWalletBalanceImpl = async () => ({ balance: 100 });
let sendNotifImpl = async () => {};
let txnFindOneImpl = async () => null;
let walletFindOneImpl = async () => ({ _id: VALID_WALLET_ID, user: VALID_USER_ID });

const subFindOneMock = mock.fn((query) => ({
  sort: () => ({
    populate: () => ({
      lean: () => subFindOneImpl(query),
    }),
  }),
}));

const planFindOneMock = mock.fn((query) => ({
  lean: () => planFindOneImpl(query),
}));

const processWalletTxnMock = mock.fn((args) => processWalletTxnImpl(args));
const getWalletBalanceMock = mock.fn((userId) => getWalletBalanceImpl(userId));
const sendNotifMock = mock.fn((args) => sendNotifImpl(args));
const txnFindOneMock = mock.fn((query) => txnFindOneImpl(query));
const walletFindOneMock = mock.fn((query) => walletFindOneImpl(query));

// Register module mocks once
await mock.module("../src/modules/pricing/models/subscription.model.js", {
  exports: { Subscription: { findOne: subFindOneMock } },
});
await mock.module("../src/modules/pricing/models/plan.model.js", {
  exports: { default: { findOne: planFindOneMock, findById: mock.fn() } },
});
await mock.module("../src/modules/auth/model/user.model.js", {
  exports: {
    default: { findById: () => ({ select: () => ({ lean: async () => null }) }) },
  },
});
await mock.module("../src/modules/network/model/distributorMapping.model.js", {
  exports: {
    default: { findOne: () => ({ lean: async () => null }) },
  },
});

const realPricingEngine = await import("../src/modules/pricing/services/pricingEngine.service.js");

const calculateTransactionPricingMock = mock.fn(async (args) => {
  if (pricingEngineOverride) {
    return pricingEngineOverride(args);
  }
  return realPricingEngine.calculateTransactionPricing(args);
});

await mock.module("../src/modules/pricing/services/pricingEngine.service.js", {
  exports: {
    ...realPricingEngine,
    calculateTransactionPricing: calculateTransactionPricingMock,
  },
});
await mock.module("../src/modules/AEPS/services/aeps.service.js", {
  exports: {
    getRetailerKycDetails: mock.fn(),
    recordEkycOutlet: mock.fn(),
    checkLoginStatus: mock.fn(),
    isKycRequired: mock.fn(),
    onboardMerchantService: mock.fn(),
    extractProviderEkycFields: mock.fn(),
    normalizeAction: mock.fn(),
    persistAepsEkycState: mock.fn(),
    resolveAepsReferenceKey: mock.fn(async () => "ref-123"),
  },
});
await mock.module("../src/modules/bankMaster/services/bankMaster.service.js", {
  exports: { resolveBankForAeps: mock.fn() },
});
await mock.module("../src/modules/external/services/provider.service.js", {
  exports: {
    doEkyc: mock.fn(),
    doBioEkyc: mock.fn(),
    verifyTfa: mock.fn(),
    balanceEnquiry: mock.fn(),
    miniStatement: mock.fn(async () => ({ status: "SUCCESS", ministatement: [] })),
    cashWithdraw: mock.fn(),
    cashDeposite: mock.fn(),
    sendOtp: mock.fn(),
    outletRegister: mock.fn(),
    outletRegisterVerify: mock.fn(),
  },
});
await mock.module("../src/modules/auth/repository/user.repository.js", {
  exports: { updateEKYCStatus: mock.fn() },
});
await mock.module("../src/modules/wallet/services/wallet.service.js", {
  exports: {
    verifyWalletBalance: mock.fn(),
    processServiceWalletTransaction: processWalletTxnMock,
    recordFailedServiceTransaction: mock.fn(),
    getUserWalletBalance: getWalletBalanceMock,
  },
});
await mock.module("../src/modules/notifications/services/notification.services.js", {
  exports: { sendWalletTransferNotification: sendNotifMock },
});
await mock.module("../src/modules/transaction/model/transaction.model.js", {
  exports: { default: { findOne: txnFindOneMock } },
});
await mock.module("../src/modules/wallet/model/wallet.model.js", {
  exports: { default: { findOne: walletFindOneMock } },
});

const { miniStatementController } = await import(
  "../src/modules/AEPS/controller/aeps.controller.js"
);

const makeReqRes = () => {
  const req = {
    user: { userId: VALID_USER_ID },
    body: {
      outlet_id: "747932",
      mobile: "9876543210",
      aadhaar: "123456789012",
      bankiin: "607094",
    },
  };
  let statusCode = null;
  let body = null;
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
  };
  return { req, res, getStatus: () => statusCode, getBody: () => body };
};

beforeEach(() => {
  subFindOneImpl = async () => null;
  planFindOneImpl = async () => null;
  pricingEngineOverride = null;
  processWalletTxnImpl = async (args) => ({
    success: true,
    transaction: { transactionId: args.transactionId, amount: args.amount },
  });
  getWalletBalanceImpl = async () => ({ balance: 100 });
  sendNotifImpl = async () => {};
  txnFindOneImpl = async () => null;
  walletFindOneImpl = async () => ({ _id: VALID_WALLET_ID, user: VALID_USER_ID });

  subFindOneMock.mock.resetCalls();
  planFindOneMock.mock.resetCalls();
  processWalletTxnMock.mock.resetCalls();
  getWalletBalanceMock.mock.resetCalls();
  sendNotifMock.mock.resetCalls();
  txnFindOneMock.mock.resetCalls();
  walletFindOneMock.mock.resetCalls();
  calculateTransactionPricingMock.mock.resetCalls();
});

describe("Pricing Engine – Mini Statement (amount: 0)", () => {
  test("uses subscribed plan cashback when user has an active subscription", async () => {
    const subscribedPlan = makePlan({ id: "sub-plan", name: "Gold Plan", retailerAmount: 2.5 });
    subFindOneImpl = async (query) => {
      assert.deepEqual(query.$or, [{ expiresAt: null }, { expiresAt: { $gt: query.$or[1].expiresAt.$gt } }]);
      return { planId: subscribedPlan };
    };

    const pricing = await realPricingEngine.calculateTransactionPricing({
      userId: VALID_USER_ID,
      service: "AEPS",
      category: "Mini Statement",
      amount: 0,
    });

    assert.equal(pricing.planName, "Gold Plan");
    assert.equal(pricing.retailerCommission, 2.5);
  });

  test("falls back to Default Plan cashback when user has no active subscription", async () => {
    const defaultPlan = makePlan({ id: "def-plan", name: "Default Plan", retailerAmount: 1.25 });
    subFindOneImpl = async () => null;
    planFindOneImpl = async (query) => (query.isDefault ? defaultPlan : null);

    const pricing = await realPricingEngine.calculateTransactionPricing({
      userId: VALID_USER_ID,
      service: "AEPS",
      category: "Mini Statement",
      amount: 0,
    });

    assert.equal(pricing.planName, "Default Plan");
    assert.equal(pricing.retailerCommission, 1.25);
  });

  test("returns 0 when Default Plan has 0 configured for Mini Statement", async () => {
    const defaultPlan = makePlan({ id: "def-zero", name: "Default Plan", retailerAmount: 0 });
    subFindOneImpl = async () => null;
    planFindOneImpl = async () => defaultPlan;

    const pricing = await realPricingEngine.calculateTransactionPricing({
      userId: VALID_USER_ID,
      service: "AEPS",
      category: "Mini Statement",
      amount: 0,
    });

    assert.equal(pricing.retailerCommission, 0);
  });
});

describe("miniStatementController – Plan-driven wallet credit", () => {
  test("credits subscribed plan cashback amount (e.g. ₹2.50) instead of hardcoded ₹1", async () => {
    const subscribedPlan = makePlan({ id: "sub-plan", name: "Gold Plan", retailerAmount: 2.5 });
    subFindOneImpl = async () => ({ planId: subscribedPlan });
    getWalletBalanceImpl = async () => ({ balance: 102.5 });

    const { req, res, getStatus, getBody } = makeReqRes();
    await miniStatementController(req, res);

    assert.equal(getStatus(), 200);
    assert.equal(processWalletTxnMock.mock.callCount(), 1);
    const txnArgs = processWalletTxnMock.mock.calls[0].arguments[0];
    assert.equal(txnArgs.amount, 2.5);
    assert.equal(txnArgs.commissionEarned, 2.5);
    assert.equal(txnArgs.netCreditOverride, 2.5);
    assert.equal(txnArgs.charges, 0);

    assert.equal(sendNotifMock.mock.callCount(), 1);
    const notifArgs = sendNotifMock.mock.calls[0].arguments[0];
    assert.equal(notifArgs.body, "You received ₹2.50 cashback for Mini Statement service.");
    assert.equal(notifArgs.data.amount, "2.5");
    assert.equal(notifArgs.data.planName, "Gold Plan");
    assert.equal(getBody().data.wallet.balance, 102.5);
  });

  test("credits Default Plan cashback amount when user has no subscribed plan", async () => {
    const defaultPlan = makePlan({ id: "def-plan", name: "Default Plan", retailerAmount: 1.5 });
    subFindOneImpl = async () => null;
    planFindOneImpl = async (query) => (query.isDefault ? defaultPlan : null);
    getWalletBalanceImpl = async () => ({ balance: 101.5 });

    const { req, res, getStatus, getBody } = makeReqRes();
    await miniStatementController(req, res);

    assert.equal(getStatus(), 200);
    assert.equal(processWalletTxnMock.mock.callCount(), 1);
    const txnArgs = processWalletTxnMock.mock.calls[0].arguments[0];
    assert.equal(txnArgs.amount, 1.5);
    assert.equal(txnArgs.netCreditOverride, 1.5);
    assert.equal(sendNotifMock.mock.calls[0].arguments[0].data.planName, "Default Plan");
    assert.equal(getBody().data.wallet.balance, 101.5);
  });

  test("skips wallet credit when active/default plan gives 0 cashback (no hardcoded ₹1 credit)", async () => {
    const defaultPlan = makePlan({ id: "def-zero", name: "Default Plan", retailerAmount: 0 });
    subFindOneImpl = async () => null;
    planFindOneImpl = async () => defaultPlan;

    const { req, res, getStatus, getBody } = makeReqRes();
    await miniStatementController(req, res);

    assert.equal(getStatus(), 200);
    assert.equal(processWalletTxnMock.mock.callCount(), 0);
    assert.equal(sendNotifMock.mock.callCount(), 0);
    assert.equal(getBody().data.wallet, null);
  });

  test("skips wallet credit when no plan exists at all", async () => {
    subFindOneImpl = async () => null;
    planFindOneImpl = async () => null;

    const { req, res, getStatus, getBody } = makeReqRes();
    await miniStatementController(req, res);

    assert.equal(getStatus(), 200);
    assert.equal(processWalletTxnMock.mock.callCount(), 0);
    assert.equal(sendNotifMock.mock.callCount(), 0);
    assert.equal(getBody().data.wallet, null);
  });

  test("skips wallet credit if cashback already credited today for same customer", async () => {
    const subscribedPlan = makePlan({ id: "sub-plan", name: "Gold Plan", retailerAmount: 2 });
    subFindOneImpl = async () => ({ planId: subscribedPlan });
    txnFindOneImpl = async () => ({ transactionId: "MST12345" });

    const { req, res, getStatus, getBody } = makeReqRes();
    await miniStatementController(req, res);

    assert.equal(getStatus(), 200);
    assert.equal(processWalletTxnMock.mock.callCount(), 0);
    assert.equal(sendNotifMock.mock.callCount(), 0);
    assert.equal(getBody().data.wallet, null);
  });
});
