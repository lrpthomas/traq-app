# TRAQ iOS preparation — October 27, 2026

Current source is prepared for a local, unsigned Mac build. It is not a verified iPhone release. The intended first acceptance scope is one device using local assessments, PDF export and explicit backup/restore. Complete cloud recovery, cloud photo transfer and multi-account isolation are still open.

## What changed

- Added the geolocation plugin's missing `NSLocationAlwaysAndWhenInUseUsageDescription` using the existing foreground-location explanation. There is no background-location entitlement or mode. Both strings are required by the installed plugin; the second string does not enable background tracking. [Capacitor 7 geolocation documentation](https://capacitorjs.com/docs/v7/apis/geolocation).
- Added a shared `App` Xcode scheme and a portable, unsigned simulator/device-archive recipe. The CocoaPods paths already point to local npm dependencies using relative POSIX paths.
- Added `npm run test:ios` and `npm run test:ios:assets`. They check pinned/installed Capacitor versions, all plugin Pod paths, bundle ID, scheme references, usage strings, privacy resource inclusion, native auth forwarding and copied web-asset hashes. These are source/bundle checks, not Xcode or iPhone verification.
- Replaced the cloud-pull placeholder's false recovered-record counts with an explicit unavailable result. The pull operation performs no server reads or local writes; legitimate assessment uploads, authentication, realtime and existing queues/records are retained. Full sync reports unavailable recovery as a nonfatal capability notice, separately from operational upload errors. Upload errors survive state refresh, and pending upload counts remain visible in idle, offline, active and failed states.
- Repaired scheduling of assessment uploads: stable callbacks read the current account/team/connectivity scope, the interval reads the live stored queue, one synchronous in-flight guard covers manual/debounce/reconnect/interval requests, rapid edits debounce once, and cleanup cancels pending timers. Startup/reconnect continues to upload only, not attempt unsupported recovery.
- Reconciled the obsolete no-auth/static-export blockers in `.project/PROJECT_STATUS.yaml`, retained the actual live/device/release blockers, and regenerated `ROADMAP.md`. Unmeasured feature percentages and coverage are shown as not measured.

## Run on the Mac

Use the reviewed source including all changes listed above. The earlier private GitHub backup is a baseline, not this new patch until it is explicitly synchronized.

Prerequisites: Node 22+, full Xcode 16+ selected by `xcode-select`, its iPhoneOS/simulator SDKs, CocoaPods and Git. Capacitor 7 supports iOS 14+. [Capacitor 7 iOS prerequisites](https://capacitorjs.com/docs/v7/ios). Account fees, signing/provisioning and App Store submission are separate from these local builds.

From the repository root:

```bash
bash scripts/2026-10-27_check-ios-macos.sh
```

The script rejects non-macOS before building. It installs the lockfile, runs source/unit/lint checks, creates the native static export, syncs Capacitor (including CocoaPods), verifies plist/project syntax and asset parity, then creates an unsigned simulator build and unsigned device archive. `CODE_SIGNING_ALLOWED=NO` and `CODE_SIGNING_REQUIRED=NO` are explicit. No signing helper, account provisioning, paid CI dispatch, store export or upload runs.

Every invocation writes a separate timestamped evidence directory under ignored `artifacts/2026-10-27-ios-readiness/`. It stops on the first failure and writes a success receipt only after both Xcode commands complete. The receipt names the source commit, dirty paths and tool versions. Preserve failure logs rather than relabeling a partial run as complete. An unsigned archive is not an installable iPhone or TestFlight build.

On Windows or a prepared checkout, source/bundle checks can be run independently:

```text
npm run test:ios
npm run cap:copy:ios
npm run test:ios:assets
```

## iPhone acceptance — synthetic records first

1. Install a correctly signed test build without uninstalling an existing data-bearing app. Preserve/export existing records before any upgrade or signing change.
2. Create an assessment offline; test manual save and autosave, background/foreground, locked phone, force termination and reopening through the actual assessment list. Verify every saved field, date, photo and sketch. Unsaved edits are not guaranteed at termination.
3. Deny, grant and cancel camera/photo/location permission flows. Test approximate location, gallery selection, native camera and a cancelled picker. Verify no background location request or lost saved draft.
4. Export both PDF formats and a complete backup; inspect the delivered files in Files/share destinations. Cancel share sheets and verify local records remain intact. Exported PDF/JSON files are plaintext and require an appropriate destination.
5. Restore the backup into a controlled test install; verify attachments, duplicates, additive records, malformed-file rejection and restart persistence. A cloud upload badge is not recovery evidence. Cloud recovery/photo uploads are unavailable in this version.
6. Validate native sign-in, app return and password recovery using the owner's intended Supabase project and approved callback/provider settings. Do not call local account-switching or multi-device sync accepted without separate isolation tests.
7. Validate iOS-managed backups, passcode/lock-state access, file/data protection, app-switcher visibility and exported-cache cleanup. The existing WKWebView/IndexedDB storage is not custom encrypted and this patch does not claim an enforced OS-backup exclusion policy. Close this gate before sensitive records.

## Remaining release gates

- Actual Xcode compile, simulator launch and physical iPhone acceptance.
- Owner-controlled Apple team, bundle registration, signing/provisioning, current build number and approved distribution.
- Live auth redirect/provider configuration and recovery acceptance.
- Privacy metadata for real data handling; the required-reason API manifest does not replace App Store privacy declarations or native storage validation.
- Full cloud hydration, complete field mapping, account-owned queues/records, media sync and multi-device conflict handling before advertising cloud backup/recovery.

Windows source checks, lint and web tests cannot close these gates. No store upload, production deployment or account change is included in this preparation.

## Verification performed on Windows

| Check | Observed result |
|---|---|
| Cloud recovery/provider regression tests before the fix | 3 failures reproduced |
| Recovery/provider regressions plus deferred-media tests after the fix | 12 passed |
| Final full `npm run test:run` | 230 passed, 13 files |
| Final `npx --no-install eslint . --max-warnings 0` | Passed, no warnings |
| Final `npx --no-install tsc --noEmit` | Passed |
| `npm run build` | Passed; existing Next middleware-convention deprecation remains |
| `npm run cap:copy:ios` | Native static build and iOS copy passed |
| `npm run test:ios:assets` | All 134 source web files match copied iOS files by SHA-256 |
| `npm run test:ios` | Passed after detecting and repairing the missing geolocation usage key |
| Python plist parsing and shared-scheme XML parsing | Passed |
| Git Bash `-n` on the Mac script | Passed shell syntax only |
| Running the Mac script on Windows | Correctly refuses with exit 2 before builds |
| Project-status validation and roadmap generation | Passed |
| Scoped `git diff --check` | Passed; Git reports existing LF/CRLF conversion notices |

The final full suite includes 13 recovery/provider cases covering zero false recovered counts, the nonfatal capability notice, realtime-refresh error retention, visible pending counts, startup/reconnect upload-only behavior, current team selection, late-populated queue retry, single-flight admission, failed-request unlock, debounce and cleanup. The first full lint run reported two unused-parameter warnings; the final strict run above passed after that cleanup. Failure and corrected logs are retained in `C:/Users/CodyThomas/Documents/Codex/2026-10-27/we/work/2026-10-27_traq-*`; the last full QA pass is `2026-10-27_traq-ios-qa-{unit,lint,web,native,assets}.log`. No simulator, physical device, Swift compiler, live Supabase recovery, signing or distribution test was run here.

Follow-up review corrected the initial generic-error treatment of unavailable recovery and the pre-existing stale callback/pending-count captures. Automatic triggers call the upload-only queue processor. A later successful upload clears operational errors; the permanent capability notice still discloses unavailable recovery. Synthetic tests cover current-team reconnect, a queue populated after mount, competing same-tick requests, failed-request unlock, rapid-edit debounce, sign-out before a deferred upload and unmount cleanup. This is not full cloud/account-safety acceptance: account ownership and edits/deletes racing an already-in-flight queue acknowledgement still need separate work.
