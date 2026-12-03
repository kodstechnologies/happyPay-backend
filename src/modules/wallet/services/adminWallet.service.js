import mongoose from "mongoose";
import Wallet from "../model/wallet.model.js";
import Transaction from "../../transaction/model/transaction.model.js";
import User from "../../auth/model/user.model.js";
import Admin from "../../auth/model/Admin.model.js";
import { ApiError } from "../../../utils/ApiError.js";
import { generate15CharTxnId } from "../../../utils/generateTxnId.js";
import { sendWalletTransferNotification } from "../../notifications/services/notification.services.js";

let walletIndexesSynced = false;

const ensureWalletOwnerIndexes = async () => {
  if (walletIndexesSynced) return;
  try {
    // Rebuild indexes so user/admin can be sparse-unique (admin wallets omit user).
    await Wallet.syncIndexes();
  } catch (err) {
    console.warn("[AdminWallet] Wallet.syncIndexes failed:", err?.message || err);
  } finally {
    walletIndexesSynced = true;
  }
};

/**
 * Get or create the wallet for an admin account.
 */
export const getOrCreateAdminWallet = async (adminId, session = null) => {
  if (!adminId) {
    throw ApiError.unauthorized("Admin authentication required");
  }

  await ensureWalletOwnerIndexes();

  const query = Wallet.findOne({ admin: adminId });
  if (session) query.session(session);

  let wallet = await query;
  if (wallet) return wallet;

  const created = new Wallet({
    admin: adminId,
    balance: 0,
    holdBalance: 0,
    currency: "INR",
    status: "active",
  });

  try {
    await created.save(session ? { session } : undefined);
    return created;
  } catch (err) {
    // Race: another request created it first
    if (err?.code === 11000) {
      const existing = await Wallet.findOne({ admin: adminId }).session(session || null);
      if (existing) return existing;
    }
    throw err;
  }
};

/**
 * Return balance snapshot for the authenticated admin wallet.
 */
export const getAdminWalletBalanceService = async (adminId) => {
  const wallet = await getOrCreateAdminWallet(adminId);
  const balance = Number(wallet.balance || 0);
  const holdBalance = Number(wallet.holdBalance || 0);
  const availableBalance = Math.max(0, balance - holdBalance);

  return {
    walletId: wallet._id,
    adminId,
    balance: Number(balance.toFixed(2)),
    holdBalance: Number(holdBalance.toFixed(2)),
    availableBalance: Number(availableBalance.toFixed(2)),
    currency: wallet.currency || "INR",
    status: wallet.status || "active",
  };
};

/**
 * Debit a retailer's wallet and credit the admin's wallet (double-entry).
 */
export const debitRetailerToAdminService = async (adminId, payload = {}) => {
  if (!adminId) {
    throw ApiError.unauthorized("Admin authentication required");
  }

  const retailerId = String(payload.retailerId || payload.userId || "").trim();
  if (!retailerId || !mongoose.Types.ObjectId.isValid(retailerId)) {
    throw ApiError.badRequest("A valid retailer ID is required");
  }

  const rawAmount = Number(payload.amount);
  if (isNaN(rawAmount) || rawAmount <= 0) {
    throw ApiError.badRequest("Please enter a valid debit amount");
  }

  const numAmount = Number((Math.round(rawAmount * 100) / 100).toFixed(2));
  if (numAmount < 1) {
    throw ApiError.badRequest("Minimum debit amount is ₹1");
  }

  const reason = String(payload.reason || payload.remarks || "").trim();
  if (!reason || reason.length < 5) {
    throw ApiError.badRequest("Please provide a reason (at least 5 characters)");
  }

  const [admin, retailer] = await Promise.all([
    Admin.findById(adminId).select("firstName lastName email mobile"),
    User.findById(retailerId).select("fullName mobile status shop.name"),
  ]);

  if (!admin) {
    throw ApiError.unauthorized("Admin account not found");
  }

  if (!retailer) {
    throw ApiError.notFound("Retailer not found");
  }

  const retailerWallet = await Wallet.findOne({ user: retailer._id });
  if (!retailerWallet) {
    throw ApiError.notFound("Retailer wallet not found");
  }

  if (retailerWallet.isWalletLocked) {
    throw ApiError.forbidden("Retailer wallet is locked. Unlock it before debiting.");
  }

  const availableBalance = Math.max(
    0,
    Number(retailerWallet.balance || 0) - Number(retailerWallet.holdBalance || 0)
  );
  if (numAmount > availableBalance) {
    throw ApiError.badRequest(
      `Insufficient retailer wallet balance. Available: ₹${availableBalance.toFixed(2)}`
    );
  }

  const adminName =
    [admin.firstName, admin.lastName].filter(Boolean).join(" ").trim() ||
    admin.email ||
    "Admin";

  const session = await mongoose.startSession();
  let transferResult = null;

  try {
    await session.withTransaction(async () => {
      const rWallet = await Wallet.findOne({ user: retailer._id }).session(session);
      if (!rWallet) {
        throw ApiError.notFound("Retailer wallet record missing during transaction");
      }

      if (rWallet.isWalletLocked) {
        throw ApiError.forbidden("Retailer wallet is locked. Unlock it before debiting.");
      }

      const rAvailable = Math.max(
        0,
        Number(rWallet.balance || 0) - Number(rWallet.holdBalance || 0)
      );
      if (numAmount > rAvailable) {
        throw ApiError.badRequest("Insufficient retailer wallet balance during transaction");
      }

      const aWallet = await getOrCreateAdminWallet(adminId, session);

      const retailerBalanceBefore = Number(rWallet.balance || 0);
      const retailerBalanceAfter = Number((retailerBalanceBefore - numAmount).toFixed(2));
      rWallet.balance = retailerBalanceAfter;
      await rWallet.save({ session });

      const adminBalanceBefore = Number(aWallet.balance || 0);
      const adminBalanceAfter = Number((adminBalanceBefore + numAmount).toFixed(2));
      aWallet.balance = adminBalanceAfter;
      await aWallet.save({ session });

      const retailerTxnId = generate15CharTxnId("TXN");
      const adminTxnId = generate15CharTxnId("TXN");
      const transferRef = `ADM-${Date.now().toString().slice(-8)}`;

      const retailerTxn = new Transaction({
        wallet: rWallet._id,
        type: "debit",
        amount: numAmount,
        balanceBefore: retailerBalanceBefore,
        balanceAfter: retailerBalanceAfter,
        service: "MANUAL",
        transactionId: retailerTxnId,
        payee: {
          name: adminName,
          mobile: admin.mobile || "",
          shopName: "HappyPay Admin",
          bankName: "Admin Wallet",
          accountHolderName: adminName,
          accountNumber: admin.email || String(adminId),
        },
        status: "success",
        description: reason || `Admin debit by ${adminName}`,
      });
      await retailerTxn.save({ session });

      const adminTxn = new Transaction({
        wallet: aWallet._id,
        type: "credit",
        amount: numAmount,
        balanceBefore: adminBalanceBefore,
        balanceAfter: adminBalanceAfter,
        service: "MANUAL",
        transactionId: adminTxnId,
        payee: {
          name: retailer.fullName || "Retailer",
          mobile: retailer.mobile || "",
          shopName: retailer.shop?.name || "",
          bankName: retailer.shop?.name || "Retailer Wallet",
          accountHolderName: retailer.fullName || "Retailer",
          accountNumber: retailer.mobile || String(retailer._id),
        },
        status: "success",
        description: reason || `Debited from retailer ${retailer.fullName || retailer.mobile}`,
      });
      await adminTxn.save({ session });

      transferResult = {
        id: transferRef,
        retailerTransactionId: retailerTxnId,
        adminTransactionId: adminTxnId,
        amount: numAmount,
        reason,
        retailer: {
          id: retailer._id.toString(),
          fullName: retailer.fullName || "",
          mobile: retailer.mobile || "",
          shopName: retailer.shop?.name || "",
          balanceBefore: retailerBalanceBefore,
          balanceAfter: retailerBalanceAfter,
        },
        admin: {
          id: String(adminId),
          name: adminName,
          balanceBefore: adminBalanceBefore,
          balanceAfter: adminBalanceAfter,
        },
        date: new Date(),
      };
    });
  } catch (sessionErr) {
    const isReplicaSetError =
      sessionErr.message?.includes("replica set") ||
      sessionErr.message?.includes("Transaction numbers are only allowed") ||
      sessionErr.code === 20;

    if (!isReplicaSetError) {
      throw sessionErr;
    }

    // Fallback for standalone MongoDB
    const rWallet = await Wallet.findOneAndUpdate(
      {
        user: retailer._id,
        isWalletLocked: { $ne: true },
        $expr: {
          $gte: [{ $subtract: ["$balance", { $ifNull: ["$holdBalance", 0] }] }, numAmount],
        },
      },
      { $inc: { balance: -numAmount } },
      { returnDocument: "after" }
    );

    if (!rWallet) {
      throw ApiError.badRequest("Insufficient retailer wallet balance or wallet is locked");
    }

    const aWallet = await getOrCreateAdminWallet(adminId);
    const updatedAdminWallet = await Wallet.findOneAndUpdate(
      { _id: aWallet._id },
      { $inc: { balance: numAmount } },
      { returnDocument: "after" }
    );

    const retailerBalanceAfter = Number(rWallet.balance || 0);
    const retailerBalanceBefore = Number((retailerBalanceAfter + numAmount).toFixed(2));
    const adminBalanceAfter = Number(updatedAdminWallet.balance || 0);
    const adminBalanceBefore = Number((adminBalanceAfter - numAmount).toFixed(2));

    const retailerTxnId = generate15CharTxnId("TXN");
    const adminTxnId = generate15CharTxnId("TXN");
    const transferRef = `ADM-${Date.now().toString().slice(-8)}`;

    await new Transaction({
      wallet: rWallet._id,
      type: "debit",
      amount: numAmount,
      balanceBefore: retailerBalanceBefore,
      balanceAfter: retailerBalanceAfter,
      service: "MANUAL",
      transactionId: retailerTxnId,
      payee: {
        name: adminName,
        mobile: admin.mobile || "",
        shopName: "HappyPay Admin",
        bankName: "Admin Wallet",
        accountHolderName: adminName,
        accountNumber: admin.email || String(adminId),
      },
      status: "success",
      description: reason || `Admin debit by ${adminName}`,
    }).save();

    await new Transaction({
      wallet: aWallet._id,
      type: "credit",
      amount: numAmount,
      balanceBefore: adminBalanceBefore,
      balanceAfter: adminBalanceAfter,
      service: "MANUAL",
      transactionId: adminTxnId,
      payee: {
        name: retailer.fullName || "Retailer",
        mobile: retailer.mobile || "",
        shopName: retailer.shop?.name || "",
        bankName: retailer.shop?.name || "Retailer Wallet",
        accountHolderName: retailer.fullName || "Retailer",
        accountNumber: retailer.mobile || String(retailer._id),
      },
      status: "success",
      description: reason || `Debited from retailer ${retailer.fullName || retailer.mobile}`,
    }).save();

    transferResult = {
      id: transferRef,
      retailerTransactionId: retailerTxnId,
      adminTransactionId: adminTxnId,
      amount: numAmount,
      reason,
      retailer: {
        id: retailer._id.toString(),
        fullName: retailer.fullName || "",
        mobile: retailer.mobile || "",
        shopName: retailer.shop?.name || "",
        balanceBefore: retailerBalanceBefore,
        balanceAfter: retailerBalanceAfter,
      },
      admin: {
        id: String(adminId),
        name: adminName,
        balanceBefore: adminBalanceBefore,
        balanceAfter: adminBalanceAfter,
      },
      date: new Date(),
    };
  } finally {
    session.endSession();
  }

  if (transferResult) {
    sendWalletTransferNotification({
      recipientId: retailer._id,
      type: "WALLET_DEBIT",
      title: `💸 Wallet Debited: ₹${numAmount.toLocaleString("en-IN")}`,
      body: `₹${numAmount.toLocaleString("en-IN")} was debited by admin (${adminName}). Reason: ${reason}. Remaining Balance: ₹${transferResult.retailer.balanceAfter.toFixed(2)}`,
      data: {
        type: "WALLET_DEBIT",
        screen: "WALLET",
        txnId: transferResult.retailerTransactionId,
        amount: String(numAmount),
      },
    }).catch((err) => console.warn("Admin debit retailer notification error:", err?.message));
  }

  return transferResult;
};

/**
 * Recent credits into the admin wallet (manual debits from retailers).
 */
export const getAdminWalletTransactionsService = async (adminId, { page = 1, limit = 20 } = {}) => {
  const wallet = await getOrCreateAdminWallet(adminId);
  const safePage = Math.max(Number(page) || 1, 1);
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const skip = (safePage - 1) * safeLimit;

  const filter = {
    wallet: wallet._id,
    service: "MANUAL",
  };

  const [transactions, total] = await Promise.all([
    Transaction.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(safeLimit)
      .lean(),
    Transaction.countDocuments(filter),
  ]);

  return {
    data: transactions.map((t) => ({
      id: t.transactionId || String(t._id),
      type: t.type,
      amount: t.amount,
      balanceBefore: t.balanceBefore,
      balanceAfter: t.balanceAfter,
      status: t.status,
      description: t.description,
      payee: t.payee || null,
      createdAt: t.createdAt,
    })),
    meta: {
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
    },
  };
};
