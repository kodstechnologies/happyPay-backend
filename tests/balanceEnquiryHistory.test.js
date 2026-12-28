/**
 * Balance Enquiry transaction history – Unit Tests
 *
 * Run with: node --experimental-test-module-mocks --test tests/balanceEnquiryHistory.test.js
 */

import { describe, it, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

const USER_ID = "507f1f77bcf86cd799439011";
const WALLET_ID = "507f1f77bcf86cd799439022";

let providerImpl = async () => ({ status: "SUCCESS", msg: "Transaction Successful" });
let createImpl = async (doc) => doc;
const created = [];

const createMock = mock.fn(async (doc) => {
  created.push(doc);
  return createImpl(doc);
});

await mock.module("../src/modules/auth/model/user.model.js", {
  exports: { default: {} },
});
await mock.module("../src/modules/pricing/services/pricingEngine.service.js", {
  exports: { calculateTransactionPricing: mock.fn() },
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
  exports: {
    resolveBankForAeps: mock.fn(async () => ({ iin: "607094", bankName: "State Bank of India" })),
  },
});
await mock.module("../src/modules/external/services/provider.service.js", {
  exports: {
    doEkyc: mock.fn(),
    doBioEkyc: mock.fn(),
    verifyTfa: mock.fn(),
    balanceEnquiry: mock.fn((payload) => providerImpl(payload)),
    miniStatement: mock.fn(),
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
const processWalletTxnMock = mock.fn();
await mock.module("../src/modules/wallet/services/wallet.service.js", {
  exports: {
    verifyWalletBalance: mock.fn(),
    processServiceWalletTransaction: processWalletTxnMock,
    recordFailedServiceTransaction: mock.fn(),
    getUserWalletBalance: mock.fn(),
  },
});
await mock.module("../src/modules/notifications/services/notification.services.js", {
  exports: { sendWalletTransferNotification: mock.fn() },
});
await mock.module("../src/modules/transaction/model/transaction.model.js", {
  exports: { default: { create: createMock } },
});
await mock.module("../src/modules/wallet/model/wallet.model.js", {
  exports: {
    default: {
      findOne: () => ({
        select: () => ({ lean: async () => ({ _id: WALLET_ID, balance: 250 }) }),
      }),
    },
  },
});

const { balanceEnquiryController } = await import(
  "../src/modules/AEPS/controller/aeps.controller.js"
);

const run = async () => {
  const req = {
    user: { userId: USER_ID },
    body: {
      outlet_id: "747932",
      mobile: "9876543210",
      aadhaar: "123456789012",
      bankMasterId: "bank-1",
    },
  };
  const out = {};
  const res = {
    status(code) {
      out.status = code;
      return this;
    },
    json(body) {
      out.body = body;
      return this;
    },
  };
  await balanceEnquiryController(req, res);
  return out;
};

beforeEach(() => {
  created.length = 0;
  createImpl = async (doc) => doc;
  providerImpl = async () => ({ status: "SUCCESS", msg: "Transaction Successful", txnid: "P1", rrn: "R1" });
});

describe("balance enquiry transaction history", () => {
  it("records a successful enquiry without moving wallet balance", async () => {
    const out = await run();
    assert.equal(out.status, 200);
    assert.equal(created.length, 1);
    const txn = created[0];
    assert.equal(txn.wallet, WALLET_ID);
    assert.equal(txn.service, "AEPS");
    assert.equal(txn.status, "success");
    assert.equal(txn.amount, 0);
    assert.equal(txn.balanceBefore, 250);
    assert.equal(txn.balanceAfter, 250);
    assert.equal(txn.providerTxnId, "P1");
    assert.equal(txn.payee.bankName, "State Bank of India");
    assert.match(txn.description, /AEPS Balance Enquiry from State Bank of India/);
    assert.ok(!txn.description.includes("123456789012"));
    assert.equal(processWalletTxnMock.mock.callCount(), 0);
  });

  it("records a failed enquiry when the provider throws", async () => {
    providerImpl = async () => {
      const err = new Error("Biometric mismatch");
      err.statusCode = 400;
      err.providerData = { status: "FAILED", details: { status: "FAILED", msg: "Biometric mismatch" } };
      throw err;
    };
    const out = await run();
    assert.equal(out.status, 400);
    assert.equal(created.length, 1);
    assert.equal(created[0].status, "failed");
    assert.equal(created[0].failureReason, "Biometric mismatch");
    assert.equal(created[0].providerStatus, "FAILED");
    assert.match(created[0].description, /Failed: Biometric mismatch/);
  });

  it("records a failed enquiry returned in the response body", async () => {
    providerImpl = async () => ({ success: false, msg: "Bank unavailable" });
    await run();
    assert.equal(created.length, 1);
    assert.equal(created[0].status, "failed");
    assert.equal(created[0].failureReason, "Bank unavailable");
  });

  it("still returns the enquiry result if history logging fails", async () => {
    createImpl = async () => {
      throw new Error("db down");
    };
    const out = await run();
    assert.equal(out.status, 200);
  });
});
