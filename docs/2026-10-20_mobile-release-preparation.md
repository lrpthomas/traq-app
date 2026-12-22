# TRAQ local mobile preparation — 2026-10-20

Status: local release preparation verified; **not store-ready or published**. Human decision: ship an offline-first v1 and defer cloud photo synchronization. Existing local photo storage, backup and PDF exports remain in scope.

## Team handoff

Current branch: `codex/2026-10-20-traq-mobile-readiness`, based on `e431d0f142a7300964656887bada3106353b85d6`. Pre-existing dirty and untracked work was preserved. Nothing was staged, committed, pushed, signed for release or uploaded. Review the existing-work receipt before preparing an allowlisted commit; do not use `git add .`.

Claude Code agents supplied code, tests and independent reviews. Their Write/Edit/Bash permissions were unavailable; Codex applied changes and ran the checks below. A saved agent report is not evidence of execution.

## Changes

- Windows-compatible species copying and repeatable native build steps.
- Native cache-file export and share handoff for both PDFs and JSON backup, with unique export directories and honest cancellation messages.
- Touch-accessible export menu; bundled Leaflet styles and marker assets; offline location editor remains usable.
- Windows Next static-route text aliases, limited to the generated `out` directory, preserving original bytes and refusing collisions.
- PKCE auth return handling on web and Android/iOS, safe return URLs, recovery expiration and profile-fetch race/deadlock protections. No production account or password was changed.
- API 36 Android build, splash handling and mixed-content restrictions.
- iOS permissions, return URL scheme, privacy manifest and plugin declarations; no Mac build was performed.
- Local ignored public Supabase configuration now matches the active project already identified in DEPLOY.md. Repository metadata was corrected. Existing generated schema compatibility is **unverified**; no database was modified.

## Executed verification

| Check | Result |
|---|---|
| `npm run test:run` after auth/media corrections | 213 tests passed across 10 files |
| `npm run test:static-alias` | 4 tests passed |
| `npm run lint` | Passed |
| `npm run build` | Passed |
| `npm run build:native` including prebuild and alias generation | Passed; 9 aliases generated |
| Phone-size Chromium, external requests blocked | Passed create/edit/save/reload, both real PDFs, local PNG attachment/reload, PDF image embedding, byte-identical photo backup/restore and duplicate skip |
| Fresh Android emulator, Wi-Fi/mobile data disabled | Passed both real native PDF exports and JSON backup; every chooser cancelled without choosing a recipient |
| `npx cap sync android` / `npx cap copy ios` | Passed |
| Android `assembleDebug bundleRelease` | Passed; final bundle includes route aliases |
| iOS Info.plist and PrivacyInfo.xcprivacy XML parsing | Passed; does not prove Xcode compilation |
| Production npm audit | 0 advisories |
| Full npm audit | 5 high findings in the ESLint glob/braces development dependency chain; no safe forced downgrade applied |
| `git diff --check` | Passed; existing LF/CRLF conversion warnings remain |

Android artifacts: `android/app/build/outputs/apk/debug/app-debug.apk` and `android/app/build/outputs/bundle/release/app-release.aab`. The AAB has no signature blocks. Debug signing is not release signing.

Evidence under `C:/Users/CodyThomas/projects/agent-command-center/artifacts/`:
- `2026-10-20_traq-build-artifact-receipt.json` — final hashes and unsigned status.
- `2026-10-20_traq-native-export-receipt.json` — 2-page TRAQ form, 4-page report, one synthetic assessment in backup; no external sharing.
- `2026-10-20_traq-native-share-lifecycle-tests.log` — all three native export checks passed.
- `2026-10-20_traq-auth-review-tests.log`, `2026-10-20_traq-static-alias-tests.log`, `2026-10-20_traq-release-prep-lint.log`.
- `2026-10-20_traq-reviewed-web-build.log`, `2026-10-20_traq-reproducible-native-build.log`, `2026-10-20_traq-offline-export-final-browser.log`.
- `2026-10-20_traq-final-native-packages.log`, `2026-10-20_traq-existing-work-receipt.json`.

Negative runs were retained. The final native export harness was corrected for Android share-sheet focus, complete cache-file writes and debugger reattachment; it passed after those harness corrections.

## Required before store submission

1. Owner connects the existing Play Console app/account and supplies existing release-signing access through the approved local flow. The known default signing file was absent. No credentials or new keys were created.
2. Validate actual live email sign-in/recovery and allowlisted return URLs. Public auth settings showed email enabled, Google/Apple disabled. The agent did not change provider configuration. GitHub secret names exist but their values were not verified.
3. On a physical Android device, verify camera/photos, permission denial/recovery, local photo persistence and backup restore, location accuracy, app background/restart and accessibility. Emulator exports and browser tests do not prove these.
4. On a Mac with Xcode, install CocoaPods dependencies, build/run iOS, test native auth/camera/location/export/backup and privacy behavior. Then use the owner's Apple team/signing and complete App Store privacy/review information. iOS sources and XML validation alone are insufficient.
5. Review store privacy/Data Safety declarations, offline backup limits and release account requirements against actual enabled behavior, then request explicit approval for publication. No publication approval was inferred from an agent message.

Command Center owner tasks: signing/Play `de6552b8-31af-4657-a3cf-0f008986dab7`; Mac access `9b96d5db-4e2f-4c02-a06d-4d3b151ab8a5`; auth return/provider verification `8d02f4c8-89a2-4699-9f28-600c861e02bf`.

Current official upload requirements: Android new apps/updates target API 36 or above ([Android](https://developer.android.com/google/play/requirements/target-sdk)); App Store uploads require Xcode 26 or later with the iOS 26 SDK ([Apple](https://developer.apple.com/news/upcoming-requirements/)). Deployment target is a separate setting.

## Offline media decision verification

Human choice is enforced by CLOUD_MEDIA_SYNC_ENABLED=false in syncService.ts. New media sync requests return false, pre-existing media queue values are retained, and media items are excluded from processing and active pending counts. Assessment synchronization remains enabled. No media upload or cloud deletion runs in v1. The Media screen states that files stay on this device and labels the local picker Add file. Nine behavioral tests cover this boundary. A real phone-size Chromium test adds an inline synthetic PNG through the file picker, reloads it, verifies it adds image objects to the actual report PDF, exports it in backup, and checks identical Blob bytes and a visible thumbnail after clean-context restore. No Supabase traffic occurred in that signed-out test. Native camera/physical-device checks remain open.

Latest source checks: 213 unit tests pass; lint, web build, native web build, cap Android/iOS copying, final Android debug/unsigned-release bundle build and git diff check pass. Updated evidence: 2026-10-20_traq-media-boundary-unit-tests_v2.log, 2026-10-20_traq-media-boundary-lint_v2.log, 2026-10-20_traq-media-boundary-web-build.log, 2026-10-20_traq-media-boundary-native-build.log, 2026-10-20_traq-local-photo-browser-tests.log and 2026-10-20_traq-media-boundary-packages.log. The earlier 212-pass/1-failure run exposed plain Supabase message objects being reported as Unknown error; the source now preserves that message and the entire suite passes. Earlier native export implementation hashes are unchanged; no claim of physical-device camera testing.
