# Retailer Registration APIs

Base URL: `/api/v1/auth`

Covers the retailer registration flow endpoints — including the **password** fields added to the About step and the **current-step** progress API.

---

## Registration Steps Overview

```
Account (mobile verify) → Shop Details → About Details → Aadhaar Details → Bank Details → Submit/eKYC
```

---

## 1. About Details — `PATCH /registration/about`

Saves personal details and sets the retailer's **login password**.

**Auth**: Registration token (in-progress registration session)

**Content-Type**: `multipart/form-data`

### Fields

| Field | Required | Notes |
|---|---|---|
| `firstName` | Yes | |
| `lastName` | Yes | |
| `fullName` | Yes | |
| `fatherName` | Yes | |
| `motherName` | Yes | |
| `gender` | Yes | `male` / `female` / `other` |
| `maritalStatus` | Yes | `single` / `married` / `divorced` / `widowed` |
| `dateOfBirth` | Yes | `YYYY-MM-DD` |
| `educationalQualification` | Yes | Free text / dropdown value |
| `password` | **Yes (new)** | Min 8 chars, must contain ≥1 letter and ≥1 number |
| `confirmPassword` | **Yes (new)** | Must match `password` |
| `selfie` | Yes | Image file upload |

### Password rules

- Minimum 8 characters
- Must contain at least one letter (a-z, A-Z) and one number (0-9)
- `confirmPassword` must equal `password`
- Stored bcrypt-hashed (`bcrypt.hash(password, 10)`) in `user.password`
- `user.password` has `select: false` — never returned in API responses

### Validation errors (`400`)

| Message |
|---|
| `Password must be at least 8 characters and contain a letter and a number` |
| `Passwords do not match` |

---

## 2. Current Step — `POST /registration/current-step`

Returns the retailer's registration progress and all filled data. Used by the frontend to route the user to the correct step.

**Auth**: None required (public — used during registration)

### Request body

```json
{ "mobile": "9876543210" }
```

or

```json
{ "userId": "<mongoId>" }
```

One of `mobile` or `userId` is required.

### Success — `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Current registration step fetched successfully",
  "data": {
    "userId": "...",
    "mobile": "...",
    "email": "...",
    "registrationStatus": "IN_PROGRESS",
    "currentRegistrationStep": "...",
    "isMobileVerified": true,
    "isEmailVerified": false,
    "outletId": null,
    "adminApproved": false,
    "eKYCStatus": null,
    "hasPassword": true,
    "filledData": {
      "panNumber": null,
      "panDocument": null,
      "shop": { "name": "...", "category": "...", "...": "..." },
      "shopInsidePhoto": "...",
      "shopOutsidePhoto": "...",
      "shopLocationPhoto": "...",
      "businessProofType": "...",
      "businessProofDocument": "...",
      "firstName": "...",
      "lastName": "...",
      "fullName": "...",
      "fatherName": "...",
      "motherName": "...",
      "gender": "...",
      "maritalStatus": "...",
      "educationalQualification": "...",
      "dateOfBirth": "YYYY-MM-DD",
      "selfie": "...",
      "aadhaarNumber": null,
      "aadhaarDocument": null,
      "aadhaarConsent": false,
      "aadhaarMobileLinked": false,
      "aadhaarVerified": false,
      "banks": [],
      "primaryBank": null
    },
    "completedSteps": {
      "account": true,
      "shopDetails": true,
      "about": true,
      "aadhaarDetails": false,
      "bankDetails": false,
      "submitted": false
    }
  }
}
```

### `hasPassword` (new field)

| Value | Meaning |
|---|---|
| `true` | User completed the About step after password support was added |
| `false` | Legacy user registered before password support — no password set |

> `hasPassword` is **informational only** — it does not affect `completedSteps.about` or `registrationStatus`. Step completion is still based on the original fields.

### Step completion logic

| Step | Condition |
|---|---|
| `account` | `isMobileVerified` |
| `shopDetails` | `shop.name` && `email` present |
| `about` | `firstName` && `lastName` && `dateOfBirth` && `gender` && `maritalStatus` && `educationalQualification` && `selfie` |
| `aadhaarDetails` | `aadhaarNumber` present |
| `bankDetails` | `banks` array non-empty |
| `submitted` | `AepsEkyc` record exists |

### Errors

| Status | Message |
|---|---|
| 400 | `Either User ID (userId) or Mobile number (mobile) is required` |
| 404 | `User not found` |

---

## Password & Login Relationship

- Password is set **only** during the About registration step (or via forgot-password for existing users).
- Login uses `POST /api/v1/auth/retailer/login-with-password` — see `retailer-password-auth.md`.
- Legacy users (`hasPassword: false`) cannot use password login until they reset via forgot-password OTP flow.
