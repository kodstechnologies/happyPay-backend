# Retailer Password Auth APIs

Base URL: `/api/v1/auth`

These endpoints power the retailer **mobile + password login** and the **forgot password** flow. All routes are public (no auth token required).

---

## 1. Login with Password

Authenticates a retailer using mobile number + password. Returns the same token/user payload as OTP login, and sets `accessToken`, `refreshToken`, and `token` cookies.

### `POST /retailer/login-with-password`

**Request body**

```json
{
  "mobile": "9876543210",
  "password": "Happy@123",
  "fcmToken": "optional-fcm-token",
  "deviceId": "optional-device-id",
  "platform": "web",
  "deviceName": "Chrome on Windows"
}
```

| Field | Required | Notes |
|---|---|---|
| `mobile` | Yes | 10-digit mobile number |
| `password` | Yes | Set during the "About Retailer" registration step |
| `fcmToken`, `deviceId`, `platform`, `deviceName` | No | Device info saved for push notifications |

**Success — `200`**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Login successful",
  "data": {
    "user": { "id": "...", "mobile": "...", "roles": [], "...": "..." },
    "accessToken": "<jwt>",
    "refreshToken": "<jwt>",
    "token": "<jwt>",
    "role": { "name": "retailer" }
  }
}
```

Also sets cookies: `accessToken` (15 min), `refreshToken` (30 days), `token` (15 min) — `HttpOnly`.

**Errors**

| Status | Message | Cause |
|---|---|---|
| 400 | `Mobile number is required` / `Please enter a valid 10-digit mobile number` / `Password is required` | Missing/invalid input |
| 404 | `Retailer not registered. Please register first.` | Mobile not found |
| 401 | `Invalid mobile number or password` | Wrong password |
| 403 | `Password not set for this account. Please log in with OTP once and set your password, or contact support.` | Legacy user without password |
| 403 | `Retailer account is inactive` / `blocked` / `suspended` | Account status |

---

## 2. Forgot Password — Step 1: Send OTP

Sends a 4-digit OTP to the retailer's registered mobile number via SMS. OTP is valid for 5 minutes. (If SMS credentials are missing, OTP `1234` is used as a dev fallback.)

### `POST /retailer/forgot-password/send-otp`

**Request body**

```json
{ "mobile": "9876543210" }
```

**Success — `200`**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "OTP sent successfully",
  "data": { "mobile": "9876543210", "expiresInSeconds": 300 }
}
```

**Errors**

| Status | Message |
|---|---|
| 400 | `Request body is required` / `Mobile number is required` |
| 404 | `Retailer not registered. Please register first.` |

---

## 3. Forgot Password — Step 2: Verify OTP

Verifies the OTP and returns a short-lived **reset token** required for the reset call.

### `POST /retailer/forgot-password/verify-otp`

**Request body**

```json
{ "mobile": "9876543210", "otp": "1234" }
```

**Success — `200`**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "OTP verified successfully",
  "data": {
    "mobile": "9876543210",
    "resetToken": "<jwt — 10 min expiry, purpose: password-reset>"
  }
}
```

**Errors**

| Status | Message |
|---|---|
| 400 | `Request body is required` / `Mobile number is required` / `OTP is required` |
| 401 | `OTP not found or already verified` / `OTP has expired. Please request a new one.` / `Invalid OTP` |
| 429 | `Maximum OTP attempts exceeded. Please request a new OTP.` |

---

## 4. Forgot Password — Step 3: Reset Password

Sets the new password using the `resetToken` from step 2. Password must be ≥ 8 characters and contain at least one letter and one number.

### `POST /retailer/forgot-password/reset`

**Request body**

```json
{
  "mobile": "9876543210",
  "resetToken": "<jwt from verify-otp>",
  "newPassword": "NewPass@123"
}
```

**Success — `200`**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Password reset successfully",
  "data": { "mobile": "9876543210", "message": "Password reset successfully" }
}
```

**Errors**

| Status | Message |
|---|---|
| 400 | `Request body is required` / `Mobile number is required` / `Reset token is required. Please verify the OTP first.` / `New password is required` / `Password must be at least 8 characters and contain a letter and a number` |
| 401 | `Reset token is invalid or has expired. Please verify the OTP again.` / `Reset token does not match this mobile number.` |
| 404 | `Retailer not registered. Please register first.` |

---

## Flow Diagram

```
Login Page
   │
   ├── Enter mobile + password ──► POST /retailer/login-with-password ──► tokens + user
   │
   └── "Forgot password?"
         │
         ├── POST /forgot-password/send-otp        { mobile }
         ├── POST /forgot-password/verify-otp      { mobile, otp }  → resetToken (10 min)
         └── POST /forgot-password/reset           { mobile, resetToken, newPassword }
                     │
                     └── back to login with new password
```

## Notes

- Password is collected during registration in the **About Retailer** step — see `retailer-registration.md` for `PATCH /registration/about` (`password` + `confirmPassword`, bcrypt-hashed before save).
- The OTP-based login endpoints (`/retailer/login/send-otp`, `/retailer/login/verify-otp`) still exist unchanged.
- `resetToken` is a JWT signed with `JWT_ACCESS_SECRET`, payload `{ mobile, purpose: "password-reset" }`, expiry `10m`.
- Legacy users without a password (`hasPassword: false` in current-step — see `retailer-registration.md`): `login-with-password` returns 403 "Password not set for this account" — they can use forgot-password (OTP → reset) or OTP login to regain access.
