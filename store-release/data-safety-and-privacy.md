# TRAQ — Google Play Data Safety & Apple App Privacy Nutrition Label (v1.0.0)

- **Privacy Policy URL:** `https://lrpdm.com/privacy/traq`
- **Account Deletion URL:** `https://lrpdm.com/account-deletion`
- **In-App Account Deletion:** Available in **Settings → Cloud Account → Delete Account** (requires online confirmation `DELETE` via `POST /functions/v1/delete-account`).

---

## Data Collection Summary (Applies to Optional Cloud Sign-In Users)
TRAQ operates **offline-first without requiring an account**. Local-only users store assessments, photos, and settings strictly on-device. When a user voluntarily signs in to a TRAQ cloud account (or connects an optional CanopyGIS project), the following data is transmitted over HTTPS/TLS:

| Data Category | Collected? | Linked to User? | Tracking / Ads? | Purpose |
|---|---|---|---|---|
| **Email address / User ID** | Yes (when signed in) | Yes | No | Account authentication, optional team access, cloud assessment ownership |
| **Approximate / Precise Location (GPS)** | Yes (user-initiated tree pin & elevation capture) | Yes (when synced to cloud) | No | App functionality (recording assessed tree coordinates) |
| **Photos / Videos / Documents** | On-device in v1 (`NEXT_PUBLIC_CLOUD_MEDIA_SYNC_ENABLED=false`); optional encrypted cloud bucket when enabled | Yes (if cloud media enabled) | No | App functionality (tree defect attachments & PDF/backup export) |
| **User-Generated Assessment Forms & Notes** | Yes (when signed in & syncing) | Yes | No | App functionality (storing and syncing tree risk assessments) |

---

## Google Play Data Safety Answers
- **Does your app collect or share any of the required user data types?** Yes (if user signs in to optional cloud sync: Email address, User ID, Location, User-generated assessment content).
- **Is all of the user data collected by your app encrypted in transit?** Yes (HTTPS / TLS 1.2+ to Supabase).
- **Do you provide a way for users to request that their data is deleted?** Yes:
  - In-app: **Settings → Cloud Account → Delete Account**
  - Web URL: `https://lrpdm.com/account-deletion`
- **Data shared with third parties:** None. No advertising SDKs, no analytics brokers, no data sales.
- **Data types:**
  - *Personal info → Email address* (Collected, Optional if using offline-only, App functionality, Account management)
  - *Personal info → User IDs* (Collected, App functionality, Account management)
  - *Location → Precise location* (Collected only on user action, App functionality)
  - *App activity / User content* (Assessment records synced when signed in, App functionality)

---

## Apple App Privacy Nutrition Label Answers
- **Data Used to Track You:** None.
- **Data Linked to You:**
  - **Contact Info → Email Address** (App Functionality)
  - **Identifiers → User ID** (App Functionality)
  - **Location → Precise Location** (App Functionality — only captured when user requests tree location or elevation reading)
  - **User Content → Other User Content** (App Functionality — tree risk assessment records when cloud sync is used)
- **Data Not Linked to You:** None (no third-party analytics or crash telemetry SDKs).
- **Required Reason APIs (`PrivacyInfo.xcprivacy`):**
  - `NSPrivacyAccessedAPICategoryFileTimestamp` (`C617.1`)
  - `NSPrivacyAccessedAPICategoryUserDefaults` (`CA92.1`)
  - `NSPrivacyAccessedAPICategorySystemBootTime` (`35F9.1` — `LRPFieldToolsPlugin`)
