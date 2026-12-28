/**
 * Service access – Unit Tests
 *
 * Run with: node --test tests/serviceAccess.test.js
 */

import { describe, it, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import User from "../src/modules/auth/model/user.model.js";
import { checkServiceAccess } from "../src/middlewares/serviceAccess.middleware.js";
import { isServiceEnabled, normalizeServiceAccess } from "../src/utils/serviceAccess.js";

const run = async (key, user = { userId: "507f1f77bcf86cd799439011" }) => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
  let nextCalled = false;
  await checkServiceAccess(key)({ user }, res, () => {
    nextCalled = true;
  });
  return { res, nextCalled };
};

const stubUser = (doc) =>
  mock.method(User, "findById", () => ({ select: () => ({ lean: async () => doc }) }));

afterEach(() => mock.restoreAll());

describe("service access", () => {
  it("defaults every service to enabled on the User model", () => {
    const access = new User({}).toObject().serviceAccess;
    assert.deepEqual(access, normalizeServiceAccess(undefined));
    assert.equal(access.aeps.cashWithdrawal, true);
    assert.equal(access.settlement.bank, true);
    assert.equal(access.dmt, true);
  });

  it("treats missing values as enabled", () => {
    assert.equal(isServiceEnabled(undefined, "bbps"), true);
    assert.equal(isServiceEnabled({ aeps: {} }, "aeps.miniStatement"), true);
    assert.equal(isServiceEnabled({ aeps: { miniStatement: false } }, "aeps.miniStatement"), false);
  });

  it("lets enabled services through", async () => {
    stubUser({ serviceAccess: { dmt: true } });
    const { nextCalled } = await run("dmt");
    assert.equal(nextCalled, true);
  });

  it("rejects disabled services with SERVICE_DISABLED", async () => {
    stubUser({ serviceAccess: { settlement: { bank: false } } });
    const { res, nextCalled } = await run("settlement.bank");
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, "SERVICE_DISABLED");
  });

  it("requires an authenticated user", async () => {
    const { res, nextCalled } = await run("cms", null);
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  });

  it("fails fast on unknown keys", () => {
    assert.throws(() => checkServiceAccess("unknown"));
  });
});
