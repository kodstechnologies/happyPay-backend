import mongoose from "mongoose";
import User from "../modules/auth/model/user.model.js";
import AepsEkyc from "../modules/AEPS/model/aepsEkyc.model.js";

const clean = (value) => {
  const text = String(value ?? "").trim();
  return text || "";
};

const toObjectId = (value) => {
  if (!value) return null;
  if (value instanceof mongoose.Types.ObjectId) return value;
  const text = String(value).trim();
  return mongoose.Types.ObjectId.isValid(text) ? new mongoose.Types.ObjectId(text) : null;
};

/**
 * Resolve the retailer's provider outletId / referenceKey.
 * Outlet credentials live on AepsEkyc (and sometimes on legacy user fields),
 * not on the JWT alone.
 */
export const resolveOutletCredentials = async ({
  userId,
  userDoc = null,
  jwtOutletId = null,
  jwtReferenceKey = null,
} = {}) => {
  const lookupId = toObjectId(userDoc?._id || userId);
  let user = userDoc;
  let ekyc = null;

  if (!user && lookupId) {
    user = await User.findById(lookupId).select("AepsEkyc").populate("AepsEkyc", "outletId referenceKey");
  }

  if (user?.AepsEkyc && typeof user.AepsEkyc === "object" && clean(user.AepsEkyc.outletId)) {
    ekyc = user.AepsEkyc;
  } else if (user?.AepsEkyc) {
    const ekycId = user.AepsEkyc._id || user.AepsEkyc;
    ekyc = await AepsEkyc.findById(ekycId).select("outletId referenceKey").lean();
  }

  if (!clean(ekyc?.outletId) && lookupId) {
    ekyc = await AepsEkyc.findOne({ userId: lookupId }).select("outletId referenceKey").lean();
  }

  let outletId = clean(ekyc?.outletId) || clean(jwtOutletId);
  let referenceKey = clean(ekyc?.referenceKey) || clean(jwtReferenceKey);

  if ((!outletId || !referenceKey) && lookupId) {
    const rawUser = await User.collection.findOne(
      { _id: lookupId },
      { projection: { outletId: 1, outletid: 1, referenceKey: 1, AepsEkyc: 1 } }
    );
    outletId = outletId || clean(rawUser?.outletId) || clean(rawUser?.outletid);
    referenceKey = referenceKey || clean(rawUser?.referenceKey);

    if (!clean(ekyc?.outletId) && rawUser?.AepsEkyc) {
      ekyc = await AepsEkyc.findById(rawUser.AepsEkyc).select("outletId referenceKey").lean();
      outletId = outletId || clean(ekyc?.outletId);
      referenceKey = referenceKey || clean(ekyc?.referenceKey);
    }
  }

  if (ekyc?._id && lookupId) {
    const linkedId = user?.AepsEkyc?._id || user?.AepsEkyc || null;
    if (String(linkedId || "") !== String(ekyc._id)) {
      await User.updateOne({ _id: lookupId }, { $set: { AepsEkyc: ekyc._id } });
    }
  } else if (outletId && lookupId) {
    const saved = await AepsEkyc.findOneAndUpdate(
      { userId: lookupId },
      {
        $set: {
          userId: lookupId,
          outletId,
          ...(referenceKey ? { referenceKey } : {}),
        },
      },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    );
    await User.updateOne({ _id: lookupId }, { $set: { AepsEkyc: saved._id } });
    referenceKey = referenceKey || clean(saved.referenceKey);
  }

  return {
    outletId,
    outletid: outletId,
    referenceKey,
  };
};

export default resolveOutletCredentials;
