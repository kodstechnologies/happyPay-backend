# Password Collection Move — Send OTP Step

**Change:** The retailer login password is no longer collected in the **About Retailer** step. It is now collected in the **first registration step** (mobile + OTP) and stored when the OTP is sent.

---

## Why

- Password belongs to the account/identity, not the personal-details step.
- Collecting it upfront avoids re-asking later and simplifies the About step.

---

## Backend Changes

### `POST /api/v1/otp/send` (registration)

Accepts two **optional** new fields alongside `mobile` and `role`:

```json
{
  "mobile": "9876543210",
  "role": "retailer",
  "password": "Happy@123",
  "confirmPassword": "Happy@123"
}
```

| Field | Required | Rules |
|---|---|---|
| `password` | Optional* | Min 8 chars, must contain ≥1 letter and ≥1 number |
| `confirmPassword` | Optional* | Must match `password` |

\* Optional in the schema because the same endpoint is also used for **login OTP** and **mobile-update OTP**, where no password is sent. During registration the frontend always sends both.

**What happens:**
1. Joi validation (`otp.validators.js`) checks match + strength when `password` is present.
2. Controller bcrypt-hashes the password (`bcrypt.hash(password, 10)`).
3. Hash is stored on the **OTP record** (`otp.passwordHash`) — the user doc doesn't exist yet at this point.
4. When `POST /api/v1/otp/verify` succeeds, the service applies `otpRecord.passwordHash` to the newly created/found user (`user.password`) before saving.

`POST /api/v1/otp/resend` accepts the same fields — resend re-hashes and replaces `passwordHash` on the new OTP record (previous OTPs are deleted on resend, so the password must be re-sent).

### Removed from About step

- `PATCH /api/v1/auth/registration/about` — `password` / `confirmPassword` fields **removed** from `aboutDetails.validation.js` and `updateAboutDetails` no longer hashes/saves a password.
- `user.password` field, `hasPassword` flag in `current-step`, password login, and forgot-password flows are **unchanged**.

---

## Frontend Changes

- **`AccountSteps.tsx`** (first registration step): added Password + Confirm Password inputs (shown until OTP is verified), client-side validation, and both values are sent with `sendRetailerRegisterOtp` / `resendRetailerRegisterOtp`.
- **`retailerAuthApi.ts`**: `sendRetailerRegisterOtp` / `resendRetailerRegisterOtp` accept `password` + `confirmPassword`; removed both from `UpdateAboutPayload` and the about-details FormData.
- **`AboutRetailerStep.tsx`**: password state, validation, payload fields, and inputs removed.

---

## Files Touched

**Backend**
- `src/modules/auth/model/otp.model.js` — added `passwordHash`
- `src/modules/auth/repository/otp.repository.js` — `createOtp` accepts `passwordHash`
- `src/modules/auth/validations/otp.validators.js` — `password`/`confirmPassword` + custom match/strength check
- `src/modules/auth/controllers/otp.controllers.js` — hash password, pass to service (send + resend)
- `src/modules/auth/services/otp.services.js` — store hash on OTP; apply to user on verify
- `src/modules/auth/validations/aboutDetails.validation.js` — removed password fields
- `src/modules/auth/services/registration.service.js` — removed password hashing

**Frontend**
- `src/pages/retailer/auth/registerSteps/AccountSteps.tsx`
- `src/pages/retailer/auth/registerSteps/AboutRetailerStep.tsx`
- `src/services/api/retailer/retailerAuthApi.ts`

---

## Flow

```
Step 1 (Account): mobile + role + password + confirmPassword
   └─► POST /otp/send  → OTP SMS + passwordHash stored on OTP record
   └─► POST /otp/verify → user created → user.password = passwordHash
   └─► registration steps continue (shop → about → aadhaar → bank)
   └─► login via POST /auth/retailer/login-with-password
```

## Notes

- Existing users who registered **before** this change and completed About **without** a password still have `hasPassword: false` — they use forgot-password OTP reset or OTP login.
- Users mid-registration (OTP sent before this deploy) will have no `passwordHash` on their OTP record — they should resend OTP with the new payload or use forgot-password after registering.
