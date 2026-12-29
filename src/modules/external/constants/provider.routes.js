const PROVIDER_API_PREFIX = "/api/public";

const PROVIDER_ROUTES = {
  onboarding: {
    onboard: `${PROVIDER_API_PREFIX}/aeps5/bank5/onboard`,
    doEkyc: `${PROVIDER_API_PREFIX}/aeps5/bank5/doekyc`,
    outletRegister: `${PROVIDER_API_PREFIX}/aeps5/bank5/outletRegister`,
    outletRegisterVerify: `${PROVIDER_API_PREFIX}/aeps5/bank5/outletRegisterVerify`,
    loginStatus: `${PROVIDER_API_PREFIX}/aeps5/bank5/LoginStatus`,
    verifyTfa: `${PROVIDER_API_PREFIX}/aeps5/bank5/verify_tfa`,
  },
  demographic: {
    verifyAadhar: `${PROVIDER_API_PREFIX}/demographic/verifyAadhar`,
    verifyPan: `${PROVIDER_API_PREFIX}/demographic/verifyPan`,
    verifyAccount: `${PROVIDER_API_PREFIX}/demographic/AccVerify`,
  },
  aeps: {
    bankList: `${PROVIDER_API_PREFIX}/aeps5/bank5/banks`,
    doEkyc: `${PROVIDER_API_PREFIX}/aeps5/bank5/doekyc`,
    doBioEkyc: `${PROVIDER_API_PREFIX}/aeps5/bank5/dobioekyc`,
    verifyTfa: `${PROVIDER_API_PREFIX}/aeps5/bank5/verify_tfa`,
    loginStatus: `${PROVIDER_API_PREFIX}/aeps5/bank5/LoginStatus`,
    onboard: `${PROVIDER_API_PREFIX}/aeps5/bank5/onboard`,
    outletRegister: `${PROVIDER_API_PREFIX}/aeps5/bank5/outletRegister`,
    outletRegisterVerify: `${PROVIDER_API_PREFIX}/aeps5/bank5/outletRegisterVerify`,

    balanceEnquiry: `${PROVIDER_API_PREFIX}/aeps5/bank5/be`,
    miniStatement: `${PROVIDER_API_PREFIX}/aeps5/bank5/ms`,
    cashWithdraw: `${PROVIDER_API_PREFIX}/aeps5/bank5/cw`,
    deposite: `${PROVIDER_API_PREFIX}/csd/v3/cashdeposit`,


    sendOtp: `${PROVIDER_API_PREFIX}/aeps5/bank5/txnOtp`,
  },
  bbps: {
    billerCat: `${PROVIDER_API_PREFIX}/_bbps/billers-cat`,
    billers: `${PROVIDER_API_PREFIX}/_bbps/billers`,
    viewBill: `${PROVIDER_API_PREFIX}/_bbps/viewbill`,
    payBill: `${PROVIDER_API_PREFIX}/_bbps/paybill`,
    fetchByCatId: `${PROVIDER_API_PREFIX}/_bbps/billers_by_catid`,
    fetchByCat: `${PROVIDER_API_PREFIX}/_bbps/billers_by_cat`,
  },
  dmt: {
    // remitter is the person who is sending the money and beneficiary is the person who is receiving the money
    registerRemitter: `${PROVIDER_API_PREFIX}/rdmt/register-remitter`,
    registerRemitterVerify: `${PROVIDER_API_PREFIX}/rdmt/register-remitter-verify`,
    loginRemitter: `${PROVIDER_API_PREFIX}/rdmt/login-remitter`,
    remitterEkyc: `${PROVIDER_API_PREFIX}/rdmt/remitter-ekyc`,

    // Benificiary 
    addBen: `${PROVIDER_API_PREFIX}/rdmt/add-bene`,
    verifyBen: `${PROVIDER_API_PREFIX}/rdmt/verify-bene`,
    getBenificiaries: `${PROVIDER_API_PREFIX}/rdmt/fetch-bene`,
    deleteBen: `${PROVIDER_API_PREFIX}/rdmt/delete-bene`,
    deleteBenVerifyotp: `${PROVIDER_API_PREFIX}/rdmt/delete-bene-verify`,

    // Transaction
    generateTransactionOtp: `${PROVIDER_API_PREFIX}/rdmt/pre-transaction`,
    doTransaction: `${PROVIDER_API_PREFIX}/rdmt/do-transaction`,
    transactionStatus: `${PROVIDER_API_PREFIX}/rdmt/status-check`,

   bankList: `${PROVIDER_API_PREFIX}/nsdl/account/new-account-open`,
  },

  upiCashpoint: {
    merchantRegistration:`${PROVIDER_API_PREFIX}/upi/merchantregistration`,
    sendOtp:`${PROVIDER_API_PREFIX}/upi/sendotp`,
    verifyOtp:`${PROVIDER_API_PREFIX}/upi/validateotp`,
    Ekyc:`${PROVIDER_API_PREFIX}/upi/ekyc`,
    sellerOnboarding:`${PROVIDER_API_PREFIX}/upi/sellerOnboarding`,
    intiatepayment: `${PROVIDER_API_PREFIX}/upi/initiatePayment`,
    stateList: `${PROVIDER_API_PREFIX}/upi/statelist`,
    district: `${PROVIDER_API_PREFIX}/upi/district`,
  },

  cmsPayment: {
    initiatePayment: `${PROVIDER_API_PREFIX}/cms/docms`,
  },
  payoutSettlement:{
       settlement:`${PROVIDER_API_PREFIX}/payout-bank5/dopayout`,
       addAccount:`${PROVIDER_API_PREFIX}/payout-bank5/addaccount`,
       checkSettlement_status:`${PROVIDER_API_PREFIX}/payout-bank5/status-check`,
       bankList:`${PROVIDER_API_PREFIX}/settlement-payout/banklist`
  }


};

export default PROVIDER_ROUTES;
