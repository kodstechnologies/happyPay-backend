import { firebaseMessaging } from "../../../config/firebase.js";

import User from "../../auth/model/user.model.js";
import Role from "../../auth/model/role.model.js";
import Admin from "../../auth/model/Admin.model.js";

import {
  createNotification,
  updateFcmStatus,
} from "../repository/notifications.repository.js";

// FCM errors that mean the token can never succeed again — prune the device
// so we stop retrying it on every notification.
const DEAD_TOKEN_CODES = [
  "messaging/registration-token-not-registered",
  "messaging/invalid-argument",
  "messaging/sender-id-mismatch",
  "messaging/third-party-auth-error",
];

const isDeadFcmToken = (error) => {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return (
    DEAD_TOKEN_CODES.some((c) => code.includes(c)) ||
    /SenderId mismatch|Device unregistered|third party webpush/i.test(message)
  );
};

const deactivateDeviceToken = async (userId, fcmToken) => {
  try {
    await User.updateOne(
      { _id: userId, "devices.fcmToken": fcmToken },
      { $set: { "devices.$.isActive": false } }
    );
  } catch (err) {
    console.error("Failed to deactivate dead FCM device:", err.message);
  }
};

const sendKycApprovedNotification = async ({
  retailerId,
}) => {
  // 1. Find retailer
  const retailer = await User.findById(retailerId)
    .select("devices");

  if (!retailer) {
    return {
      success: false,
      statusCode: 404,
      message: "Retailer not found",
    };
  }

  // 2. Create notification in DB
  const notification = await createNotification({
    recipientId: retailerId,

    recipientType: "retailer",

    type: "KYC_APPROVED",

    title: "KYC Verified",

    body: "Your KYC has been verified successfully.",

    data: {
      type: "KYC_APPROVED",
      screen: "KYC",
    },
  });

  // 3. Get active FCM devices with valid tokens
  const devices =
    retailer.devices?.filter(
      (device) =>
        device.isActive &&
        device.fcmToken &&
        device.fcmToken !== "dummy"
    ) || [];

  if (devices.length === 0 || !firebaseMessaging) {
    return {
      success: true,
      statusCode: 200,
      message: !firebaseMessaging
        ? "KYC approved and notification saved, but Firebase messaging is not configured."
        : "KYC approved and notification saved, but no active FCM device found.",
      data: notification,
    };
  }

  let fcmSent = false;
  let failureReason = null;

  // 4. Send notification to all active devices
  for (const device of devices) {
    try {
      const message = {
        token: device.fcmToken,

        notification: {
          title: "KYC Verified",
          body:
            "Your KYC has been verified successfully.",
        },

        data: {
          type: "KYC_APPROVED",
          screen: "KYC",
        },
      };

      await firebaseMessaging.send(message);

      fcmSent = true;
    } catch (error) {
      console.error(
        "KYC FCM notification error:",
        error.message
      );

      failureReason = error.message;
    }
  }

  // 5. Update notification delivery status
  await updateFcmStatus({
    notificationId: notification._id,
    fcmSent,
    fcmFailureReason: failureReason,
  });

  return {
    success: true,
    statusCode: 200,
    message: fcmSent
      ? "KYC approved notification sent successfully."
      : "KYC approved but notification delivery failed.",
    data: notification,
  };
};
const sendKycRejectedNotification = async ({
  retailerId,
  rejectionReason,
}) => {
  // 1. Find retailer
  const retailer = await User.findById(retailerId)
    .select("devices");

  if (!retailer) {
    return {
      success: false,
      statusCode: 404,
      message: "Retailer not found",
    };
  }

  // 2. Create notification in DB
  const notification = await createNotification({
    recipientId: retailerId,

    recipientType: "retailer",

    type: "KYC_REJECTED",

    title: "KYC Rejected",

    body: rejectionReason
      ? `Your KYC has been rejected. Reason: ${rejectionReason}`
      : "Your KYC has been rejected. Please check the reason and resubmit.",

    data: {
      type: "KYC_REJECTED",
      screen: "KYC",
      rejectionReason: rejectionReason || "",
    },
  });

  // 3. Get active devices with valid tokens
  const devices =
    retailer.devices?.filter(
      (device) =>
        device.isActive &&
        device.fcmToken &&
        device.fcmToken !== "dummy"
    ) || [];

  if (devices.length === 0 || !firebaseMessaging) {
    return {
      success: true,
      statusCode: 200,
      message: !firebaseMessaging
        ? "KYC rejection saved, but Firebase messaging is not configured."
        : "KYC rejection saved but no active FCM device found.",
      data: notification,
    };
  }

  let fcmSent = false;
  let failureReason = null;

  // 4. Send push notification
  for (const device of devices) {
    try {
      await firebaseMessaging.send({
        token: device.fcmToken,

        notification: {
          title: "KYC Rejected",

          body: rejectionReason
            ? `Your KYC has been rejected. Reason: ${rejectionReason}`
            : "Your KYC has been rejected. Please check the reason and resubmit.",
        },

        data: {
          type: "KYC_REJECTED",
          screen: "KYC",
          rejectionReason:
            rejectionReason || "",
        },
      });

      fcmSent = true;
    } catch (error) {
      console.error(
        "KYC rejection FCM error:",
        error.message
      );

      failureReason = error.message;
    }
  }

  // 5. Update delivery status
  await updateFcmStatus({
    notificationId: notification._id,
    fcmSent,
    fcmFailureReason: failureReason,
  });

  return {
    success: true,
    statusCode: 200,
    message: fcmSent
      ? "KYC rejection notification sent successfully."
      : "KYC rejected but notification delivery failed.",
    data: notification,
  };
};

const sendRegistrationSuccessNotification = async ({
  retailerId,
  retailerName,
}) => {
  // 1. Find retailer
  const retailer = await User.findById(retailerId)
    .select("devices name");

  if (!retailer) {
    return {
      success: false,
      statusCode: 404,
      message: "Retailer not found",
    };
  }

  // 2. Create notification in DB
  const notification = await createNotification({
    recipientId: retailerId,
    recipientType: "retailer",
    type: "REGISTRATION_SUCCESS",
    title: "Registration Successful",
    body: `Congratulations ${retailerName || retailer.name}! Your registration with Happy Pay is complete.`,
    data: {
      type: "REGISTRATION_SUCCESS",
      screen: "DASHBOARD",
    },
  });

  // 3. Get active devices with valid tokens
  const devices =
    retailer.devices?.filter(
      (device) =>
        device.isActive &&
        device.fcmToken &&
        device.fcmToken !== "dummy"
    ) || [];

  if (devices.length === 0 || !firebaseMessaging) {
    return {
      success: true,
      statusCode: 200,
      message: !firebaseMessaging
        ? "Registration saved, but Firebase messaging is not configured."
        : "Registration saved but no active FCM device found.",
      data: notification,
    };
  }

  let fcmSent = false;
  let failureReason = null;

  // 4. Send push notification
  for (const device of devices) {
    try {
      await firebaseMessaging.send({
        token: device.fcmToken,
        notification: {
          title: "Registration Successful",
          body: `Congratulations ${retailerName || retailer.name}! Your registration with Happy Pay is complete.`,
        },
        data: {
          type: "REGISTRATION_SUCCESS",
          screen: "DASHBOARD",
        },
      });

      fcmSent = true;
    } catch (error) {
      console.error(
        "Registration success FCM error:",
        error.message
      );
      failureReason = error.message;
    }
  }

  // 5. Update delivery status
  await updateFcmStatus({
    notificationId: notification._id,
    fcmSent,
    fcmFailureReason: failureReason,
  });

  return {
    success: true,
    statusCode: 200,
    message: fcmSent
      ? "Registration success notification sent successfully."
      : "Registration saved but notification delivery failed.",
    data: notification,
  };
};

const sendNewRetailerRegistrationNotification = async ({
  retailerId,
  retailerName,
  retailerMobile,
}) => {
  // 1. Find all active admins from the Admin collection
  const admins = await Admin.find({ status: "active" }).select("devices email firstName lastName");
  console.log(`[FCM-DEBUG] Admins found: ${admins.length}`);
  admins.forEach(a => console.log(`[FCM-DEBUG]   Admin: ${a.email}, devices: ${a.devices?.length || 0}`));

  if (admins.length === 0) {
    console.warn("[FCM-DEBUG] No active admins found in Admin collection.");
    return {
      success: false,
      statusCode: 404,
      message: "No active admin users found",
    };
  }

  // 2. Create notification in DB for each admin
  const notifications = [];
  for (const admin of admins) {
    const notification = await createNotification({
      recipientId: admin._id,
      recipientType: "admin",
      type: "NEW_RETAILER_REGISTRATION",
      title: "New Retailer Registration",
      body: `${retailerName} (${retailerMobile}) has completed registration. KYC review pending.`,
      data: {
        type: "NEW_RETAILER_REGISTRATION",
        screen: "ADMIN_RETAILERS",
        retailerId: String(retailerId || ""),
        retailerName: String(retailerName || ""),
        retailerMobile: String(retailerMobile || ""),
      },
    });
    notifications.push(notification);
  }

  // 3. Collect all active FCM devices from all admins
  const allDevices = [];
  for (const admin of admins) {
    const devices =
      admin.devices?.filter(
        (device) =>
          device.isActive &&
          device.fcmToken &&
          device.fcmToken !== "dummy"
      ) || [];
    allDevices.push(...devices);
  }

  console.log(`[FCM-DEBUG] Total active FCM devices across all admins: ${allDevices.length}`);
  console.log(`[FCM-DEBUG] firebaseMessaging initialized: ${!!firebaseMessaging}`);

  if (allDevices.length === 0 || !firebaseMessaging) {
    console.warn(`[FCM-DEBUG] Skipping FCM send — devices: ${allDevices.length}, firebaseMessaging: ${!!firebaseMessaging}`);
    return {
      success: true,
      statusCode: 200,
      message: !firebaseMessaging
        ? "Registration saved, but Firebase messaging is not configured."
        : "Registration saved but no active admin FCM device found.",
      data: notifications,
    };
  }

  let fcmSent = false;
  let failureReason = null;

  // 4. Send push notification to all admin devices
  for (const device of allDevices) {
    try {
      console.log(`[FCM-DEBUG] Sending to device token: ${device.fcmToken?.slice(0, 20)}...`);
      await firebaseMessaging.send({
        token: device.fcmToken,
        notification: {
          title: "New Retailer Registration",
          body: `${retailerName} (${retailerMobile}) has completed registration. KYC review pending.`,
        },
        data: {
          type: "NEW_RETAILER_REGISTRATION",
          screen: "ADMIN_RETAILERS",
          retailerId: String(retailerId || ""),
          retailerName: String(retailerName || ""),
          retailerMobile: String(retailerMobile || ""),
        },
      });
      console.log("[FCM-DEBUG] ✅ FCM send SUCCESS");
      fcmSent = true;
    } catch (error) {
      console.error(
        "[FCM-DEBUG] ❌ Admin notification FCM error:",
        error.message
      );
      failureReason = error.message;
    }
  }

  // 5. Update delivery status for all notifications
  for (const notification of notifications) {
    await updateFcmStatus({
      notificationId: notification._id,
      fcmSent,
      fcmFailureReason: failureReason,
    });
  }

  return {
    success: true,
    statusCode: 200,
    message: fcmSent
      ? "Admin notification sent successfully."
      : "Registration saved but notification delivery failed.",
    data: notifications,
  };
};

const sendWalletTransferNotification = async ({
  recipientId,
  type = "WALLET_CREDIT",
  title,
  body,
  data = {},
}) => {
  try {
    // 1. Find recipient retailer to fetch active devices
    const retailer = await User.findById(recipientId).select("devices name fullName mobile");
    if (!retailer) {
      return {
        success: false,
        statusCode: 404,
        message: "Retailer not found",
      };
    }

    // 2. Persist in-app notification in DB
    const notification = await createNotification({
      recipientId,
      recipientType: "retailer",
      type: type || "WALLET_CREDIT",
      title: title || "Wallet Update",
      body: body || "Your wallet balance has been updated.",
      data: {
        screen: "WALLET",
        ...data,
      },
    });

    // 3. Filter active devices with valid FCM tokens
    const devices =
      retailer.devices?.filter(
        (device) =>
          device.isActive &&
          device.fcmToken &&
          device.fcmToken !== "dummy"
      ) || [];

    if (devices.length === 0 || !firebaseMessaging) {
      return {
        success: true,
        statusCode: 200,
        message: !firebaseMessaging
          ? "Notification saved, but Firebase messaging is not configured."
          : "Notification saved, but no active FCM device found.",
        data: notification,
      };
    }

    let fcmSent = false;
    let failureReason = null;

    // Convert all payload values to string (Firebase Messaging requirement)
    const sanitizedData = Object.fromEntries(
      Object.entries({
        screen: "WALLET",
        type: type || "WALLET_CREDIT",
        ...data,
      }).map(([k, v]) => [k, String(v ?? "")])
    );

    // 4. Send push notification to all active devices
    for (const device of devices) {
      try {
        await firebaseMessaging.send({
          token: device.fcmToken,
          notification: {
            title: title || "Wallet Update",
            body: body || "Your wallet balance has been updated.",
          },
          data: sanitizedData,
        });
        fcmSent = true;
      } catch (error) {
        console.error("Wallet FCM notification error:", error.message);
        failureReason = error.message;
        if (isDeadFcmToken(error)) {
          await deactivateDeviceToken(recipientId, device.fcmToken);
        }
      }
    }

    // 5. Update delivery status in DB
    await updateFcmStatus({
      notificationId: notification._id,
      fcmSent,
      fcmFailureReason: failureReason,
    });

    return {
      success: true,
      statusCode: 200,
      message: fcmSent
        ? "Push notification sent successfully."
        : "Notification saved but delivery failed.",
      data: notification,
    };
  } catch (err) {
    console.error("Error in sendWalletTransferNotification:", err.message);
    return {
      success: false,
      statusCode: 500,
      message: err.message,
    };
  }
};

const sendCustomNotificationToRetailer = async ({
  retailerId,
  title,
  body,
  imageUrl,
}) => {
  // 1. Find retailer
  const retailer = await User.findById(retailerId)
    .select("devices name fullName mobile");

  if (!retailer) {
    return {
      success: false,
      statusCode: 404,
      message: "Retailer not found",
    };
  }

  // 2. Create notification in DB
  const notification = await createNotification({
    recipientId: retailerId,
    recipientType: "retailer",
    type: "CUSTOM_NOTIFICATION",
    title: title || "New Notification",
    body: body || "You have a new notification.",
    imageUrl: imageUrl || null,
    data: {
      type: "CUSTOM_NOTIFICATION",
      screen: "NOTIFICATIONS",
    },
  });

  // 3. Get active devices with valid tokens
  const devices =
    retailer.devices?.filter(
      (device) =>
        device.isActive &&
        device.fcmToken &&
        device.fcmToken !== "dummy"
    ) || [];

  if (devices.length === 0 || !firebaseMessaging) {
    return {
      success: true,
      statusCode: 200,
      message: !firebaseMessaging
        ? "Notification saved, but Firebase messaging is not configured."
        : "Notification saved, but no active FCM device found.",
      data: notification,
    };
  }

  let fcmSent = false;
  let failureReason = null;

  // 4. Send push notification to all active devices
  for (const device of devices) {
    try {
      const message = {
        token: device.fcmToken,
        notification: {
          title: title || "New Notification",
          body: body || "You have a new notification.",
          ...(imageUrl && { image: imageUrl }),
        },
        data: {
          type: "CUSTOM_NOTIFICATION",
          screen: "NOTIFICATIONS",
          ...(imageUrl && { imageUrl }),
        },
      };

      await firebaseMessaging.send(message);
      fcmSent = true;
    } catch (error) {
      console.error(
        "Custom notification FCM error:",
        error.message
      );
      failureReason = error.message;
    }
  }

  // 5. Update notification delivery status
  await updateFcmStatus({
    notificationId: notification._id,
    fcmSent,
    fcmFailureReason: failureReason,
  });

  return {
    success: true,
    statusCode: 200,
    message: fcmSent
      ? "Custom notification sent successfully."
      : "Notification saved but delivery failed.",
    data: notification,
  };
};

const sendCustomNotificationToAllRetailers = async ({
  title,
  body,
  imageUrl,
}) => {
  try {
    // 1. Find all retailers — users without the distributor role
    //    (User stores roles as Role refs in `roles`, not a `role` string).
    const distributorRole = await Role.findOne({ slug: "distributor" }).select("_id").lean();
    const retailerQuery = { role: { $ne: "distributor" } };
    if (distributorRole?._id) {
      retailerQuery.roles = { $ne: distributorRole._id };
    }
    const retailers = await User.find(retailerQuery)
      .select("devices name fullName mobile");

    if (!retailers || retailers.length === 0) {
      return {
        success: false,
        statusCode: 404,
        message: "No retailers found",
      };
    }

    // 2. Create notification in DB for each retailer
    const notifications = [];
    for (const retailer of retailers) {
      const notification = await createNotification({
        recipientId: retailer._id,
        recipientType: "retailer",
        type: "CUSTOM_NOTIFICATION",
        title: title || "New Notification",
        body: body || "You have a new notification.",
        imageUrl: imageUrl || null,
        data: {
          type: "CUSTOM_NOTIFICATION",
          screen: "NOTIFICATIONS",
        },
      });
      notifications.push(notification);
    }

    // 3. Collect all active devices with valid tokens from all retailers
    const allDevices = [];
    for (const retailer of retailers) {
      const devices =
        retailer.devices?.filter(
          (device) =>
            device.isActive &&
            device.fcmToken &&
            device.fcmToken !== "dummy"
        ) || [];
      allDevices.push(...devices);
    }

    if (allDevices.length === 0 || !firebaseMessaging) {
      return {
        success: true,
        statusCode: 200,
        message: !firebaseMessaging
          ? "Notifications saved, but Firebase messaging is not configured."
          : "Notifications saved, but no active FCM device found.",
        data: notifications,
      };
    }

    let fcmSent = false;
    let failureReason = null;

    // 4. Send push notification to all active devices
    for (const device of allDevices) {
      try {
        const message = {
          token: device.fcmToken,
          notification: {
            title: title || "New Notification",
            body: body || "You have a new notification.",
            ...(imageUrl && { image: imageUrl }),
          },
          data: {
            type: "CUSTOM_NOTIFICATION",
            screen: "NOTIFICATIONS",
            ...(imageUrl && { imageUrl }),
          },
        };

        await firebaseMessaging.send(message);
        fcmSent = true;
      } catch (error) {
        console.error(
          "Custom notification FCM error:",
          error.message
        );
        failureReason = error.message;
      }
    }

    // 5. Update notification delivery status for all notifications
    for (const notification of notifications) {
      await updateFcmStatus({
        notificationId: notification._id,
        fcmSent,
        fcmFailureReason: failureReason,
      });
    }

    return {
      success: true,
      statusCode: 200,
      message: fcmSent
        ? `Custom notification sent to ${retailers.length} retailers successfully.`
        : `Notifications saved for ${retailers.length} retailers but delivery failed.`,
      data: notifications,
    };
  } catch (error) {
    console.error("Error in sendCustomNotificationToAllRetailers:", error.message);
    return {
      success: false,
      statusCode: 500,
      message: error.message,
    };
  }
};

const sendCustomNotificationToDistributor = async ({
  distributorId,
  title,
  body,
  imageUrl,
}) => {
  // 1. Find distributor
  const distributor = await User.findById(distributorId)
    .select("devices name fullName mobile");

  if (!distributor) {
    return {
      success: false,
      statusCode: 404,
      message: "Distributor not found",
    };
  }

  // 2. Create notification in DB
  const notification = await createNotification({
    recipientId: distributorId,
    recipientType: "distributor",
    type: "CUSTOM_NOTIFICATION",
    title: title || "New Notification",
    body: body || "You have a new notification.",
    imageUrl: imageUrl || null,
    data: {
      type: "CUSTOM_NOTIFICATION",
      screen: "NOTIFICATIONS",
    },
  });

  // 3. Get active devices with valid tokens
  const devices =
    distributor.devices?.filter(
      (device) =>
        device.isActive &&
        device.fcmToken &&
        device.fcmToken !== "dummy"
    ) || [];

  if (devices.length === 0 || !firebaseMessaging) {
    return {
      success: true,
      statusCode: 200,
      message: !firebaseMessaging
        ? "Notification saved, but Firebase messaging is not configured."
        : "Notification saved, but no active FCM device found.",
      data: notification,
    };
  }

  let fcmSent = false;
  let failureReason = null;

  // 4. Send push notification to all active devices
  for (const device of devices) {
    try {
      const message = {
        token: device.fcmToken,
        notification: {
          title: title || "New Notification",
          body: body || "You have a new notification.",
          ...(imageUrl && { image: imageUrl }),
        },
        data: {
          type: "CUSTOM_NOTIFICATION",
          screen: "NOTIFICATIONS",
          ...(imageUrl && { imageUrl }),
        },
      };

      await firebaseMessaging.send(message);
      fcmSent = true;
    } catch (error) {
      console.error(
        "Custom notification FCM error:",
        error.message
      );
      failureReason = error.message;
    }
  }

  // 5. Update notification delivery status
  await updateFcmStatus({
    notificationId: notification._id,
    fcmSent,
    fcmFailureReason: failureReason,
  });

  return {
    success: true,
    statusCode: 200,
    message: fcmSent
      ? "Custom notification sent successfully."
      : "Notification saved but delivery failed.",
    data: notification,
  };
};

const sendCustomNotificationToAllDistributors = async ({
  title,
  body,
  imageUrl,
}) => {
  try {
    // 1. Find all distributors — users whose `roles` include the
    //    distributor Role ref (falls back to legacy `role` string).
    const distributorRole = await Role.findOne({ slug: "distributor" }).select("_id").lean();
    const distributorQuery = distributorRole?._id
      ? { roles: distributorRole._id }
      : { role: "distributor" };
    const distributors = await User.find(distributorQuery)
      .select("devices name fullName mobile");

    if (!distributors || distributors.length === 0) {
      return {
        success: false,
        statusCode: 404,
        message: "No distributors found",
      };
    }

    // 2. Create notification in DB for each distributor
    const notifications = [];
    for (const distributor of distributors) {
      const notification = await createNotification({
        recipientId: distributor._id,
        recipientType: "distributor",
        type: "CUSTOM_NOTIFICATION",
        title: title || "New Notification",
        body: body || "You have a new notification.",
        imageUrl: imageUrl || null,
        data: {
          type: "CUSTOM_NOTIFICATION",
          screen: "NOTIFICATIONS",
        },
      });
      notifications.push(notification);
    }

    // 3. Collect all active devices with valid tokens from all distributors
    const allDevices = [];
    for (const distributor of distributors) {
      const devices =
        distributor.devices?.filter(
          (device) =>
            device.isActive &&
            device.fcmToken &&
            device.fcmToken !== "dummy"
        ) || [];
      allDevices.push(...devices);
    }

    if (allDevices.length === 0 || !firebaseMessaging) {
      return {
        success: true,
        statusCode: 200,
        message: !firebaseMessaging
          ? "Notifications saved, but Firebase messaging is not configured."
          : "Notifications saved, but no active FCM device found.",
        data: notifications,
      };
    }

    let fcmSent = false;
    let failureReason = null;

    // 4. Send push notification to all active devices
    for (const device of allDevices) {
      try {
        const message = {
          token: device.fcmToken,
          notification: {
            title: title || "New Notification",
            body: body || "You have a new notification.",
            ...(imageUrl && { image: imageUrl }),
          },
          data: {
            type: "CUSTOM_NOTIFICATION",
            screen: "NOTIFICATIONS",
            ...(imageUrl && { imageUrl }),
          },
        };

        await firebaseMessaging.send(message);
        fcmSent = true;
      } catch (error) {
        console.error(
          "Custom notification FCM error:",
          error.message
        );
        failureReason = error.message;
      }
    }

    // 5. Update notification delivery status for all notifications
    for (const notification of notifications) {
      await updateFcmStatus({
        notificationId: notification._id,
        fcmSent,
        fcmFailureReason: failureReason,
      });
    }

    return {
      success: true,
      statusCode: 200,
      message: fcmSent
        ? `Custom notification sent to ${distributors.length} distributors successfully.`
        : `Notifications saved for ${distributors.length} distributors but delivery failed.`,
      data: notifications,
    };
  } catch (error) {
    console.error("Error in sendCustomNotificationToAllDistributors:", error.message);
    return {
      success: false,
      statusCode: 500,
      message: error.message,
    };
  }
};

/**
 * Notify all active admins when a retailer submits a bank account for approval.
 * Non-blocking — always fire-and-forget in callers.
 */
const sendBankPendingApprovalNotification = async ({
  retailerId,
  retailerName,
  retailerMobile,
  bankName,
}) => {
  const admins = await Admin.find({ status: "active" }).select("devices email");

  if (admins.length === 0) return { success: false, message: "No active admins found" };

  const notifications = [];
  for (const admin of admins) {
    const notification = await createNotification({
      recipientId: admin._id,
      recipientType: "admin",
      type: "BANK_PENDING_APPROVAL",
      title: "Bank Account Pending Approval",
      body: `${retailerName || "A retailer"} (${retailerMobile || ""}) has submitted a bank account${bankName ? ` (${bankName})` : ""} for approval.`,
      data: {
        type: "BANK_PENDING_APPROVAL",
        screen: "ADMIN_RETAILER_DETAILS",
        retailerId: String(retailerId || ""),
        retailerName: String(retailerName || ""),
        retailerMobile: String(retailerMobile || ""),
        bankName: String(bankName || ""),
      },
    });
    notifications.push(notification);
  }

  // Best-effort FCM push
  const allDevices = admins.flatMap(
    (a) => (a.devices || []).filter((d) => d.isActive && d.fcmToken && d.fcmToken !== "dummy")
  );

  if (allDevices.length === 0 || !firebaseMessaging) {
    return { success: true, message: "Notification saved", data: notifications };
  }

  let fcmSent = false;
  let failureReason = null;

  for (const device of allDevices) {
    try {
      await firebaseMessaging.send({
        token: device.fcmToken,
        notification: {
          title: "Bank Account Pending Approval",
          body: `${retailerName || "A retailer"} submitted a bank account for approval.`,
        },
        data: {
          type: "BANK_PENDING_APPROVAL",
          screen: "ADMIN_RETAILER_DETAILS",
          retailerId: String(retailerId || ""),
        },
      });
      fcmSent = true;
    } catch (err) {
      failureReason = err.message;
    }
  }

  for (const n of notifications) {
    await updateFcmStatus({ notificationId: n._id, fcmSent, fcmFailureReason: failureReason });
  }

  return { success: true, message: fcmSent ? "Notification sent" : "Notification saved", data: notifications };
};

/**
 * Notify all active admins when a retailer submits a fund request.
 * Non-blocking — always fire-and-forget in callers.
 */
const sendFundRequestNotification = async ({
  retailerId,
  retailerName,
  retailerMobile,
  amount,
  paymentMode,
}) => {
  const admins = await Admin.find({ status: "active" }).select("devices email");

  if (admins.length === 0) return { success: false, message: "No active admins found" };

  const notifications = [];
  for (const admin of admins) {
    const notification = await createNotification({
      recipientId: admin._id,
      recipientType: "admin",
      type: "NEW_FUND_REQUEST",
      title: "New Fund Request",
      body: `${retailerName || "A retailer"} (${retailerMobile || ""}) has submitted a fund request of ₹${amount} via ${paymentMode}.`,
      data: {
        type: "NEW_FUND_REQUEST",
        screen: "ADMIN_FUND_REQUESTS",
        retailerId: String(retailerId || ""),
        retailerName: String(retailerName || ""),
        retailerMobile: String(retailerMobile || ""),
        amount: String(amount || ""),
        paymentMode: String(paymentMode || ""),
      },
    });
    notifications.push(notification);
  }

  // Best-effort FCM push
  const allDevices = admins.flatMap(
    (a) => (a.devices || []).filter((d) => d.isActive && d.fcmToken && d.fcmToken !== "dummy")
  );

  if (allDevices.length === 0 || !firebaseMessaging) {
    return { success: true, message: "Notification saved", data: notifications };
  }

  let fcmSent = false;
  let failureReason = null;

  for (const device of allDevices) {
    try {
      await firebaseMessaging.send({
        token: device.fcmToken,
        notification: {
          title: "New Fund Request",
          body: `${retailerName || "A retailer"} submitted a fund request of ₹${amount} via ${paymentMode}.`,
        },
        data: {
          type: "NEW_FUND_REQUEST",
          screen: "ADMIN_FUND_REQUESTS",
          retailerId: String(retailerId || ""),
        },
      });
      fcmSent = true;
    } catch (err) {
      failureReason = err.message;
    }
  }

  for (const n of notifications) {
    await updateFcmStatus({ notificationId: n._id, fcmSent, fcmFailureReason: failureReason });
  }

  return { success: true, message: fcmSent ? "Notification sent" : "Notification saved", data: notifications };
};

/**
 * Notify retailer when their fund request is approved
 */
const sendFundRequestApprovedNotification = async ({
  retailerId,
  amount,
}) => {
  const retailer = await User.findById(retailerId).select("devices name fullName mobile");

  if (!retailer) {
    return { success: false, message: "Retailer not found" };
  }

  const notification = await createNotification({
    recipientId: retailerId,
    recipientType: "retailer",
    type: "FUND_REQUEST_APPROVED",
    title: "Fund Request Approved",
    body: `Your fund request of ₹${amount} has been approved.`,
    data: {
      type: "FUND_REQUEST_APPROVED",
      screen: "FUND_REQUEST",
      amount: String(amount || ""),
    },
  });

  const devices = retailer.devices?.filter((d) => d.isActive && d.fcmToken && d.fcmToken !== "dummy") || [];

  if (devices.length === 0 || !firebaseMessaging) {
    console.log(`[FundRequestApproved] Notification saved. Devices: ${devices.length}, Firebase: ${!!firebaseMessaging}`);
    return { success: true, message: "Notification saved", data: notification };
  }

  let fcmSent = false;
  let failureReason = null;

  for (const device of devices) {
    try {
      await firebaseMessaging.send({
        token: device.fcmToken,
        notification: {
          title: "Fund Request Approved",
          body: `Your fund request of ₹${amount} has been approved.`,
        },
        data: {
          type: "FUND_REQUEST_APPROVED",
          screen: "FUND_REQUEST",
          amount: String(amount || ""),
        },
      });
      fcmSent = true;
    } catch (err) {
      console.error(`[FundRequestApproved] FCM error for device ${device.fcmToken?.slice(0, 20)}...:`, err.message);
      failureReason = err.message;
    }
  }

  await updateFcmStatus({ notificationId: notification._id, fcmSent, fcmFailureReason: failureReason });

  console.log(`[FundRequestApproved] Notification completed. FCM sent: ${fcmSent}, Failure: ${failureReason}`);
  return { success: true, message: fcmSent ? "Notification sent" : "Notification saved", data: notification };
};

/**
 * Notify retailer when their fund request is rejected
 */
const sendFundRequestRejectedNotification = async ({
  retailerId,
  amount,
  rejectionReason,
}) => {
  const retailer = await User.findById(retailerId).select("devices name fullName mobile");

  if (!retailer) {
    console.error(`[FundRequestRejected] Retailer not found: ${retailerId}`);
    return { success: false, message: "Retailer not found" };
  }

  const notification = await createNotification({
    recipientId: retailerId,
    recipientType: "retailer",
    type: "FUND_REQUEST_REJECTED",
    title: "Fund Request Rejected",
    body: rejectionReason
      ? `Your fund request of ₹${amount} has been rejected. Reason: ${rejectionReason}`
      : `Your fund request of ₹${amount} has been rejected. Please check the reason and resubmit.`,
    data: {
      type: "FUND_REQUEST_REJECTED",
      screen: "FUND_REQUEST",
      amount: String(amount || ""),
      rejectionReason: rejectionReason || "",
    },
  });

  const devices = retailer.devices?.filter((d) => d.isActive && d.fcmToken && d.fcmToken !== "dummy") || [];

  if (devices.length === 0 || !firebaseMessaging) {
    console.log(`[FundRequestRejected] Notification saved. Devices: ${devices.length}, Firebase: ${!!firebaseMessaging}`);
    return { success: true, message: "Notification saved", data: notification };
  }

  let fcmSent = false;
  let failureReason = null;

  for (const device of devices) {
    try {
      await firebaseMessaging.send({
        token: device.fcmToken,
        notification: {
          title: "Fund Request Rejected",
          body: rejectionReason
            ? `Your fund request of ₹${amount} has been rejected. Reason: ${rejectionReason}`
            : `Your fund request of ₹${amount} has been rejected.`,
        },
        data: {
          type: "FUND_REQUEST_REJECTED",
          screen: "FUND_REQUEST",
          amount: String(amount || ""),
          rejectionReason: rejectionReason || "",
        },
      });
      fcmSent = true;
    } catch (err) {
      console.error(`[FundRequestRejected] FCM error for device ${device.fcmToken?.slice(0, 20)}...:`, err.message);
      failureReason = err.message;
    }
  }

  await updateFcmStatus({ notificationId: notification._id, fcmSent, fcmFailureReason: failureReason });

  console.log(`[FundRequestRejected] Notification completed. FCM sent: ${fcmSent}, Failure: ${failureReason}`);
  return { success: true, message: fcmSent ? "Notification sent" : "Notification saved", data: notification };
};

/**
 * Notify all active admins when a retailer resubmits a fund request
 */
const sendFundRequestResubmittedNotification = async ({
  retailerId,
  retailerName,
  retailerMobile,
  amount,
  paymentMode,
}) => {
  const admins = await Admin.find({ status: "active" }).select("devices email");

  if (admins.length === 0) return { success: false, message: "No active admins found" };

  const notifications = [];
  for (const admin of admins) {
    const notification = await createNotification({
      recipientId: admin._id,
      recipientType: "admin",
      type: "FUND_REQUEST_RESUBMITTED",
      title: "Fund Request Resubmitted",
      body: `${retailerName || "A retailer"} (${retailerMobile || ""}) has resubmitted a fund request of ₹${amount} via ${paymentMode}.`,
      data: {
        type: "FUND_REQUEST_RESUBMITTED",
        screen: "ADMIN_FUND_REQUESTS",
        retailerId: String(retailerId || ""),
        retailerName: String(retailerName || ""),
        retailerMobile: String(retailerMobile || ""),
        amount: String(amount || ""),
        paymentMode: String(paymentMode || ""),
      },
    });
    notifications.push(notification);
  }

  const allDevices = admins.flatMap(
    (a) => (a.devices || []).filter((d) => d.isActive && d.fcmToken && d.fcmToken !== "dummy")
  );

  if (allDevices.length === 0 || !firebaseMessaging) {
    return { success: true, message: "Notification saved", data: notifications };
  }

  let fcmSent = false;
  let failureReason = null;

  for (const device of allDevices) {
    try {
      await firebaseMessaging.send({
        token: device.fcmToken,
        notification: {
          title: "Fund Request Resubmitted",
          body: `${retailerName || "A retailer"} has resubmitted a fund request of ₹${amount} via ${paymentMode}.`,
        },
        data: {
          type: "FUND_REQUEST_RESUBMITTED",
          screen: "ADMIN_FUND_REQUESTS",
          retailerId: String(retailerId || ""),
        },
      });
      fcmSent = true;
    } catch (err) {
      failureReason = err.message;
    }
  }

  for (const n of notifications) {
    await updateFcmStatus({ notificationId: n._id, fcmSent, fcmFailureReason: failureReason });
  }

  return { success: true, message: fcmSent ? "Notification sent" : "Notification saved", data: notifications };
};

/**
 * Notify retailer when their bank account is approved
 */
const sendBankApprovedNotification = async ({
  retailerId,
  bankName,
}) => {
  // 1. Find retailer
  const retailer = await User.findById(retailerId)
    .select("devices name fullName");

  if (!retailer) {
    return {
      success: false,
      statusCode: 404,
      message: "Retailer not found",
    };
  }

  // 2. Create notification in DB
  const notification = await createNotification({
    recipientId: retailerId,
    recipientType: "retailer",
    type: "BANK_APPROVED",
    title: "Bank Account Approved",
    body: bankName
      ? `Your bank account with ${bankName} has been approved successfully.`
      : "Your bank account has been approved successfully.",
    data: {
      type: "BANK_APPROVED",
      screen: "BANK_DETAILS",
      bankName: bankName || "",
    },
  });

  // 3. Get active devices with valid tokens
  const devices =
    retailer.devices?.filter(
      (device) =>
        device.isActive &&
        device.fcmToken &&
        device.fcmToken !== "dummy"
    ) || [];

  if (devices.length === 0 || !firebaseMessaging) {
    return {
      success: true,
      statusCode: 200,
      message: !firebaseMessaging
        ? "Bank approved and notification saved, but Firebase messaging is not configured."
        : "Bank approved and notification saved, but no active FCM device found.",
      data: notification,
    };
  }

  let fcmSent = false;
  let failureReason = null;

  // 4. Send notification to all active devices
  for (const device of devices) {
    try {
      const message = {
        token: device.fcmToken,
        notification: {
          title: "Bank Account Approved",
          body: bankName
            ? `Your bank account with ${bankName} has been approved successfully.`
            : "Your bank account has been approved successfully.",
        },
        data: {
          type: "BANK_APPROVED",
          screen: "BANK_DETAILS",
          bankName: bankName || "",
        },
      };

      await firebaseMessaging.send(message);

      fcmSent = true;
    } catch (error) {
      console.error(
        "Bank approval FCM notification error:",
        error.message
      );

      failureReason = error.message;
    }
  }

  // 5. Update notification delivery status
  await updateFcmStatus({
    notificationId: notification._id,
    fcmSent,
    fcmFailureReason: failureReason,
  });

  return {
    success: true,
    statusCode: 200,
    message: fcmSent
      ? "Bank approval notification sent successfully."
      : "Bank approved but notification delivery failed.",
    data: notification,
  };
};

/**
 * Notify retailer when their bank account is rejected
 */
const sendBankRejectedNotification = async ({
  retailerId,
  bankName,
  rejectionReason,
}) => {
  // 1. Find retailer
  const retailer = await User.findById(retailerId)
    .select("devices name fullName");

  if (!retailer) {
    return {
      success: false,
      statusCode: 404,
      message: "Retailer not found",
    };
  }

  // 2. Create notification in DB
  const notification = await createNotification({
    recipientId: retailerId,
    recipientType: "retailer",
    type: "BANK_REJECTED",
    title: "Bank Account Rejected",
    body: rejectionReason
      ? `Your bank account${bankName ? ` with ${bankName}` : ""} has been rejected. Reason: ${rejectionReason}`
      : `Your bank account${bankName ? ` with ${bankName}` : ""} has been rejected. Please check the reason and resubmit.`,
    data: {
      type: "BANK_REJECTED",
      screen: "BANK_DETAILS",
      bankName: bankName || "",
      rejectionReason: rejectionReason || "",
    },
  });

  // 3. Get active devices with valid tokens
  const devices =
    retailer.devices?.filter(
      (device) =>
        device.isActive &&
        device.fcmToken &&
        device.fcmToken !== "dummy"
    ) || [];

  if (devices.length === 0 || !firebaseMessaging) {
    return {
      success: true,
      statusCode: 200,
      message: !firebaseMessaging
        ? "Bank rejection saved, but Firebase messaging is not configured."
        : "Bank rejection saved but no active FCM device found.",
      data: notification,
    };
  }

  let fcmSent = false;
  let failureReason = null;

  // 4. Send push notification
  for (const device of devices) {
    try {
      await firebaseMessaging.send({
        token: device.fcmToken,
        notification: {
          title: "Bank Account Rejected",
          body: rejectionReason
            ? `Your bank account${bankName ? ` with ${bankName}` : ""} has been rejected. Reason: ${rejectionReason}`
            : `Your bank account${bankName ? ` with ${bankName}` : ""} has been rejected. Please check the reason and resubmit.`,
        },
        data: {
          type: "BANK_REJECTED",
          screen: "BANK_DETAILS",
          bankName: bankName || "",
          rejectionReason: rejectionReason || "",
        },
      });

      fcmSent = true;
    } catch (error) {
      console.error(
        "Bank rejection FCM error:",
        error.message
      );

      failureReason = error.message;
    }
  }

  // 5. Update delivery status
  await updateFcmStatus({
    notificationId: notification._id,
    fcmSent,
    fcmFailureReason: failureReason,
  });

  return {
    success: true,
    statusCode: 200,
    message: fcmSent
      ? "Bank rejection notification sent successfully."
      : "Bank rejected but notification delivery failed.",
    data: notification,
  };
};

/**
 * Notify retailer when they are converted to a distributor
 */
const sendConvertedToDistributorNotification = async ({
  retailerId,
}) => {
  // 1. Find retailer
  const retailer = await User.findById(retailerId)
    .select("devices name fullName");

  if (!retailer) {
    return {
      success: false,
      statusCode: 404,
      message: "Retailer not found",
    };
  }

  // 2. Create notification in DB
  const notification = await createNotification({
    recipientId: retailerId,
    recipientType: "retailer",
    type: "CONVERTED_TO_DISTRIBUTOR",
    title: "Congratulations! You are now a Distributor",
    body: `Congratulations ${retailer.fullName || retailer.name}! You have been upgraded to a Distributor. You can now add retailers under you.`,
    data: {
      type: "CONVERTED_TO_DISTRIBUTOR",
      screen: "DASHBOARD",
    },
  });

  // 3. Get active devices with valid tokens
  const devices =
    retailer.devices?.filter(
      (device) =>
        device.isActive &&
        device.fcmToken &&
        device.fcmToken !== "dummy"
    ) || [];

  if (devices.length === 0 || !firebaseMessaging) {
    return {
      success: true,
      statusCode: 200,
      message: !firebaseMessaging
        ? "Conversion notification saved, but Firebase messaging is not configured."
        : "Conversion notification saved, but no active FCM device found.",
      data: notification,
    };
  }

  let fcmSent = false;
  let failureReason = null;

  // 4. Send push notification
  for (const device of devices) {
    try {
      await firebaseMessaging.send({
        token: device.fcmToken,
        notification: {
          title: "Congratulations! You are now a Distributor",
          body: `Congratulations ${retailer.fullName || retailer.name}! You have been upgraded to a Distributor. You can now add retailers under you.`,
        },
        data: {
          type: "CONVERTED_TO_DISTRIBUTOR",
          screen: "DASHBOARD",
        },
      });

      fcmSent = true;
    } catch (error) {
      console.error(
        "Converted to distributor FCM error:",
        error.message
      );

      failureReason = error.message;
    }
  }

  // 5. Update delivery status
  await updateFcmStatus({
    notificationId: notification._id,
    fcmSent,
    fcmFailureReason: failureReason,
  });

  return {
    success: true,
    statusCode: 200,
    message: fcmSent
      ? "Converted to distributor notification sent successfully."
      : "Conversion notification saved but delivery failed.",
    data: notification,
  };
};

export {
  sendKycApprovedNotification,
  sendKycRejectedNotification,
  sendRegistrationSuccessNotification,
  sendNewRetailerRegistrationNotification,
  sendWalletTransferNotification,
  sendCustomNotificationToRetailer,
  sendCustomNotificationToAllRetailers,
  sendCustomNotificationToDistributor,
  sendCustomNotificationToAllDistributors,
  sendBankPendingApprovalNotification,
  sendBankApprovedNotification,
  sendBankRejectedNotification,
  sendConvertedToDistributorNotification,
  sendFundRequestNotification,
  sendFundRequestApprovedNotification,
  sendFundRequestRejectedNotification,
  sendFundRequestResubmittedNotification,
};