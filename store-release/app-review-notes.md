# TRAQ — App Review Notes (v1.0.0)

## App Overview
TRAQ is a professional offline-first Tree Risk Assessment Qualification (TRAQ) field inspection app for arborists. All core features (creating/editing assessments, risk calculations, field measurement tools, PDF export, and local JSON Backup & Restore) work immediately on-device without requiring an account or internet connection.

## Reviewer Access & Demo Account Guide
- **Offline / Unauthenticated Testing:** Reviewers can launch the app directly into local assessment mode or verify offline functionality without signing in.
- **Signed-In Cloud Sync & Delete Account Testing:**
  - Reviewers may sign up directly in the app (`Sign Up` on the login screen) or use the dedicated App Review demo credentials entered into App Store Connect / Play Console at submission time (do not commit credentials in source).
  - *Note for Reviewers testing Account Deletion:* Signing in and opening **Settings → Cloud Account → Delete Account** permanently deletes the test account from the backend after typing `DELETE` (requires an active internet connection; offline attempts are explicitly refused with a clear message).
  - *Note on CanopyGIS Connection (Settings → CanopyGIS connection):* This is an optional enterprise/field-map integration for users who also hold a CanopyGIS account. Leave it disconnected during standard TRAQ review unless specifically testing cross-app exchange.

## Official ISA Form (not bundled)
- The ISA Basic Tree Risk Assessment Form is copyrighted by the International Society of Arboriculture, and the app does not include it. **Export → Generate Report** creates the app's own PDF and works immediately.
- **Export → Fill TRAQ Form** fills a copy that the user downloads from ISA (**Settings → Official TRAQ Form → Get the form from ISA**) and imports from device storage. Until a form is imported, the app explains this and offers to open Settings. The imported file stays on the device only. It is not uploaded, synced or included in backups.

## Hardware & Permission Notes
- **Camera & Photo Library:** Used to attach photographs of trees/defects to assessments and for optional AR measurement capture.
- **Location (When In Use):** Used only when the user taps GPS location capture or Elevation reading to record the assessed tree's coordinates and altitude.
- **Motion / Sensors:** Used only when the user opens the Level or Compass field tool inside an assessment.
- **ARCore (Android) / ARKit (iOS):** Optional distance/height measurement capture. Devices or simulators without AR support cleanly fall back to manual numeric entry without crashing.

## Compliance Links
- **Privacy Policy:** `https://lrpdm.com/privacy/traq`
- **Account Deletion Instructions:** `https://lrpdm.com/account-deletion`
