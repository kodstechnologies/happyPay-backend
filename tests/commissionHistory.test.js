/**
 * Commission history – Unit Tests
 *
 * Run with: node --test tests/commissionHistory.test.js
 */

import { describe, it, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import Wallet from "../src/modules/wallet/model/wallet.model.js";
import Transaction from "../src/modules/transaction/model/transaction.model.js";
import {
  getRetailerCommissions,
  getRetailerTransactions,
} from "../src/modules/transaction/service/transaction.service.js";

const USER_ID = "507f1f77bcf86cd799439011";
const WALLET_ID = new mongoose.Types.ObjectId("507f1f77bcf86cd799439022");

const stubWallet = (wallet = { _id: WALLET_ID }) =>
  mock.method(Wallet, "findOne", () => ({ select: () => ({ lean: async () => wallet }) }));

const captureTransactionFilter = async (options) => {
  let captured;
  const chain = { select: () => chain, sort: () => chain, skip: () => chain, limit: () => chain, lean: async () => [] };
  mock.method(Transaction, "find", (filter) => {
    captured = filter;
    return chain;
  });
  mock.method(Transaction, "countDocuments", async () => 0);
  await getRetailerTransactions(USER_ID, options);
  return captured;
};

afterEach(() => mock.restoreAll());

describe("commission history", () => {
  it("excludes standalone commission entries only when requested", async () => {
    stubWallet();
    const filtered = await captureTransactionFilter({ excludeCommission: "true", search: "abc" });
    assert.equal(filtered.$and.length, 2);
    assert.deepEqual(filtered.$and[1], { service: { $ne: "COMMISSION" } });

    mock.restoreAll();
    stubWallet();
    const unfiltered = await captureTransactionFilter({});
    assert.equal(unfiltered.$and, undefined);
  });

  it("returns an empty history when the user has no wallet", async () => {
    stubWallet(null);
    const result = await getRetailerCommissions(USER_ID);
    assert.deepEqual(result.commissions, []);
    assert.equal(result.summary.net, 0);
    assert.equal(result.pagination.total, 0);
  });

  it("filters by source service and rounds totals", async () => {
    stubWallet();
    let pipeline;
    mock.method(Transaction, "aggregate", async (stages) => {
      pipeline = stages;
      return [{
        items: [{ _id: "1", gross: 1.004, tds: 0.01, gst: 0, net: 0.99 }],
        count: [{ total: 1 }],
        summary: [{ gross: 1.004, tds: 0.01, gst: 0, net: 0.99 }],
      }];
    });

    const result = await getRetailerCommissions(USER_ID, { service: "SETTLEMENT" });
    const serviceCondition = pipeline[0].$match.$and[1].$or;
    assert.deepEqual(serviceCondition[0].service.$in, ["SETTLEMENT", "PAYOUT"]);
    assert.ok(serviceCondition[1].description.test("Distributor Commission for PAYOUT (Retailer Ref: X)"));
    assert.equal(result.commissions[0].gross, 1);
    assert.equal(result.summary.net, 0.99);
    assert.equal(result.pagination.total, 1);
  });
});
