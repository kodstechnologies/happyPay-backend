import { Router } from "express";

import {
  sendRetailerLoginOtp,
  resendRetailerLoginOtp,
  verifyRetailerLoginOtp,
  loginRetailerWithPassword,
  sendForgotPasswordOtp,
  verifyForgotPasswordOtp,
  resetPasswordWithToken,
  logoutRetailer,
  registerRetailer,
  refreshAccessTokenController,
  getRetailerAadhaarAndMobileController,
  getBankListController,
  getRetailerDetails,
  getAuthenticatedRetailer,
  getRetailerProfileController,
  updateRetailerProfileController,
  updateShopDetailsController,
  updateAboutDetailsController,
  updateAadhaarDetailsController,
  updateBankDetailsController,
  getCurrentRegistrationStepController,
  validatePincodeController,
  getDownlineRetailersController,
  getDownlineRetailerTransactionsController,
  getDownlineRetailerCommissionsController,
  getDownlineRetailerDetailsController,
  getRetailerKycDetailsController,
  reuploadRetailerKycDocumentsController,
  resubmitBankController,
} from "../controllers/auth.controllers.js";
import { uploadRetailerDocuments, uploadRetailerProfileDocuments, uploadShopDetailsDocuments, validateShopFiles, uploadAboutDetailsDocuments, validateAboutFiles, uploadAdharDetailsDocuments } from "../../../utils/multer.js";
import { uploadRegistrationFilesToS3 } from "../../../utils/s3/uploadRegistrationFiles.js";
import { validateRegisterRetailer } from "../validations/retailer.validation.js";
import { validateShopDetails } from "../validations/shopDetails.validation.js";
import { validateAboutDetails } from "../validations/aboutDetails.validation.js";
import { validateAadhaarDetails } from "../validations/aadhaarDetails.validation.js";
import { validateBankDetails } from "../validations/bankDetails.validation.js";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import { doBioEkycController, doEkycController } from "../../AEPS/controller/aeps.controller.js";
import validate from "../../../middlewares/validate.middleware.js";
import { doEkycSchema, doBioEkycSchema } from "../../AEPS/validations/aeps.validation.js";
import {
  sendMpinOtpController,
  setupMpinController,
  changeMpinController,
  verifyMpinController,
} from "../controllers/mpin.controller.js";
import {
  validateSetupMpin,
  validateChangeMpin,
  validateVerifyMpin,
} from "../validations/mpin.validation.js";

const router = Router();


router.post(
  "/retailer/register",
  uploadRetailerDocuments,
  validateRegisterRetailer,
  registerRetailer
);

// Get current registration step with all filled data
router.post("/registration/current-step", getCurrentRegistrationStepController);

// Step-by-step registration endpoints with validations
router.patch("/registration/shop-details", uploadShopDetailsDocuments, validateShopFiles, validateShopDetails, uploadRegistrationFilesToS3("happypay/retailers/shop-details"), updateShopDetailsController);
router.patch("/registration/about", uploadAboutDetailsDocuments, validateAboutFiles, validateAboutDetails, uploadRegistrationFilesToS3("happypay/retailers/about"), updateAboutDetailsController);
router.patch("/registration/adhaar-details", uploadAdharDetailsDocuments, validateAadhaarDetails, uploadRegistrationFilesToS3("happypay/retailers/aadhaar"), updateAadhaarDetailsController);
router.patch("/registration/bank-details", validateBankDetails, updateBankDetailsController);

// Pincode validation endpoint
router.get("/pincode/validate/:pincode", validatePincodeController);

//patch the details if rejeceted by admin
// router.patch("/correct-details/")


router.get("/retailer/details/:retailerId", getRetailerDetails);
router.get("/retailer/auth/me", authMiddleware, getAuthenticatedRetailer);
router.get("/retailer/profile", authMiddleware, getRetailerProfileController);

router.patch("/retailer/profile", authMiddleware, uploadRetailerProfileDocuments, uploadRegistrationFilesToS3("happypay/retailers/profile"), updateRetailerProfileController);


// router.patch("/retailer/profile", authMiddleware, (_req, res) => {
//   return res.status(403).json({
//     success: false,
//     statusCode: 403,
//     message: "This API is disabled",
//   });
// });
router.get("/retailer/kyc-details", authMiddleware, getRetailerKycDetailsController);
router.post("/retailer/kyc/reupload", authMiddleware, uploadRetailerProfileDocuments, uploadRegistrationFilesToS3("happypay/retailers/kyc"), reuploadRetailerKycDocumentsController);

// MPIN routes for retailer profile security
router.post("/retailer/mpin/send-otp", authMiddleware, sendMpinOtpController);
router.post("/retailer/mpin/setup", authMiddleware, validateSetupMpin, setupMpinController);
router.post("/retailer/mpin/change", authMiddleware, validateChangeMpin, changeMpinController);
router.post("/retailer/mpin/verify", authMiddleware, validateVerifyMpin, verifyMpinController);

// Downline retailers routes for distributors
router.get("/retailer/downline-retailers", authMiddleware, getDownlineRetailersController);
router.get("/retailer/downline-retailers/:id", authMiddleware, getDownlineRetailerDetailsController);
router.get("/retailer/downline-retailers/:id/transactions", authMiddleware, getDownlineRetailerTransactionsController);
router.get("/retailer/downline-retailers/:id/commissions", authMiddleware, getDownlineRetailerCommissionsController);

// Bank resubmission route for retailers
router.patch("/retailer/banks/:pendingBankId/resubmit", authMiddleware, resubmitBankController);

router.post(
  "/retailer/login/send-otp",
  sendRetailerLoginOtp
);

router.post(
  "/retailer/login/resend-otp",
  resendRetailerLoginOtp
);

router.post(
  "/retailer/login/verify-otp",
  verifyRetailerLoginOtp
);

router.post(
  "/retailer/login-with-password",
  loginRetailerWithPassword
);

router.post(
  "/retailer/forgot-password/send-otp",
  sendForgotPasswordOtp
);

router.post(
  "/retailer/forgot-password/verify-otp",
  verifyForgotPasswordOtp
);  

router.post(
  "/retailer/forgot-password/reset",
  resetPasswordWithToken
);

router.post(
  "/retailer/logout",
  logoutRetailer
);

router.post(
  "/retailer/refresh-token",
  refreshAccessTokenController
);

router.post(
  "/retailer/aadhaar-mobile",
  getRetailerAadhaarAndMobileController
);


// router.patch(
//   "retailer/update/:retailerId"
// )

router.get(
  "/banks",
  getBankListController
);

router.get(
  "/bank",
  getBankListController
);



  router.post("/check-ekyc", validate(doEkycSchema, "body"), doEkycController);
router.post("/do-bio-ekyc", validate(doBioEkycSchema, "body"), doBioEkycController);

export default router;  
