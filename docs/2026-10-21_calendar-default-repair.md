# TRAQ native calendar default repair — October 21, 2026

The current Android debug build defaults new assessments to the device's local calendar day. The earlier native build used UTC for the date and local time for the time field, producing October 22 at 8 p.m. on October 21 in Los Angeles. `src/hooks/useAssessment.ts` now uses the existing date-fns local formatter. Saved assessments and their UTC creation/update instants are not migrated or rewritten.

## Current local artifact

- `artifacts/2026-10-21-native-acceptance/2026-10-21_traq-android-debug_v2.apk`
- **11,235,379 bytes**, SHA-256 `99ee2066e05d5c0672c0e848f0ef87a8e52da5ad783b811fc113d1e05b5951da`.
- Package `com.traq.app`, standard debug signing, Android API 23 minimum / 36 target.
- Signature verification passed; the tool retains the previously observed META-INF/v1 coverage warnings. This is not release signing or a Play submission.
- All **134 current web files** match the APK and copied iOS assets by bytes. Two generated native bridge files are separate from web source. APK-extracted evidence is preserved under `test-results/2026-10-21_calendar-apk-assets_v2`.
- The earlier tested APK is preserved as `_v1.apk` in the artifact directory. No app was uninstalled and no existing app storage was cleared.

## Executed checks

- The four new calendar unit cases first reproduced three UTC-day failures. After the fix, all **217 unit tests in 11 files** passed, including evening Los Angeles, Kiritimati, daylight-saving transition and year-end boundaries. Local date/time remain consistent while created/updated instants retain their original UTC value.
- Lint, normal web build, native web build, Android synchronization, iOS asset copy and Android debug compilation passed. The project-status validator passed and the roadmap was regenerated from its source YAML. iOS compilation did not run.
- The full existing offline Playwright journey passed against the **new APK's extracted assets**: create, edit, reload, both PDFs, photo preservation, backup, restore and duplicate handling. All external traffic was blocked. This is browser evidence of packaged assets, separate from native bridge evidence.
- Actual rebuilt Android APK on offline **emulator-5556**, Capacitor platform `android`: a new assessment defaults to the Los Angeles day; entering a synthetic client and using Save preserves that date; forced process restart and reopening through the app's actual assessment link retain it. Three native checks are recorded in `2026-10-21_native-calendar-check.json`.
- Earlier native save/autosave/restart, both PDF share sheets and selected actual PDF contents, backup export, duplicate/additive restore, malformed-file rejection and exact preservation of existing synthetic records remain in `2026-10-21_traq-native-acceptance.md` and `2026-10-21_traq-native-extended-acceptance.md`. Their UTC-default blocker is superseded by this repair; their other observations remain scoped to the earlier APK.

## Retained failures and corrections

The first lint rerun reported `72 errors, 7618 warnings` while scanning generated/minified APK snapshots as source. `eslint.config.mjs` now excludes only generated `test-results`, `playwright-report` and `artifacts` directories. App, tests and normal source remain covered; the corrected lint run passed.

An initial artifact verifier incorrectly required generated `cordova.js` to exist in web source (`FileNotFoundError: out/cordova.js`). The corrected verifier checks every current source web asset against APK/iOS copies, then extracts all packaged files separately. Partial evidence was preserved.

The native harness first reopened a guessed dynamic URL rather than the app's real `/assessment/edit?id=…` link. Initial default and save checks passed; the wrong route caused its reload probe to fail. Repeating the forced restart through the actual saved-assessment link passed without changing or resetting records. The failure log and corrected receipt are retained.

## Remaining gates

Android is ready for controlled local testing. Physical camera, location, permission, device and field acceptance remain separate. Current iOS source/assets still need Mac/Xcode/CocoaPods compilation, authorized signing/provisioning and testing on the owner's iPhone. Historical committed-source Mac CI success does not verify this working source. No source upload, CI dispatch, account/credential change, publication, employer system or paid service was used.

Evidence: `2026-10-21_calendar-default-*` logs/asset receipt, `2026-10-21_native-calendar-check.json`, and `2026-10-21_calendar-project-*` logs in this directory. The repository's broader historical phase/progress classifications were retained with a pointer to this current report.
