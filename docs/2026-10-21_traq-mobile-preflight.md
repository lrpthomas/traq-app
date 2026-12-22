# TRAQ fourth-app preparation — 2026-10-21

**Android debug APK built and verified; iOS source/assets prepared, awaiting a Mac build and iPhone testing. This is not a store release or a native-device test signoff.**

Scope: `C:/Users/CodyThomas/projects/traq-app` only. Existing branch: `codex/2026-10-20-traq-mobile-readiness`; HEAD: `e431d0f142a7300964656887bada3106353b85d6`. No application-source fixes were needed for the executed checks. Existing dirty/untracked work was retained; nothing was staged, committed, pushed, published, or signed for release. Required build scripts regenerated species data/types and Capacitor generated assets. No user records, databases, live auth/backend settings, release credentials, or other projects were changed. No AI API calls, paid services, new release keys, certificates, or CI runs were used. `emulator-5554` was not accessed.

## Executed checks

| Check | Actual result |
|---|---|
| `npm run test:run` | **213 passed, 0 failed**, 10 files; 50.20 seconds |
| `npm run test:static-alias` | **4 passed, 0 failed** |
| `npm run lint` | Exit 0; no lint warnings/errors |
| `npm run build` | Exit 0; TypeScript and web production build passed |
| `npm run build:native` | Exit 0; static export and nine Windows route aliases generated |
| `npx --no-install cap sync android` | Exit 0; nine native plugins registered |
| `npx --no-install cap copy ios` | Exit 0; assets copied; CocoaPods/native compilation not performed |
| Java 21 / Android SDK via `ANDROID_HOME`; `gradlew.bat assembleDebug --offline --no-daemon --max-workers=2 --console=plain` | **BUILD SUCCESSFUL**, 38 seconds; 356 tasks: 28 executed, 328 up-to-date |
| APK integrity | All **133** web export files match the APK and iOS copied assets byte for byte; APK contains 135 public files including generated bridge files |
| APK package/signature inspection | `com.traq.app`, version 1.0/code 1, minimum API 23, target API 36; debuggable; v1/v2 signatures verify |
| Chromium offline journey using files extracted from this APK | **1 passed, 0 failed**, 10 scenario steps; 48.0 seconds total |
| iOS source checks | Both plists parsed; permission strings, URL scheme, privacy resource reference, nine Pod/plugin declarations and copied assets checked |
| `git diff --check` | Exit 0; existing LF/CRLF conversion warnings |

The browser journey used fresh contexts, synthetic assessment/photo data, and blocked external HTTP/WebSocket requests. It verified create/save, edit/reload, the real filled TRAQ PDF and report PDF, attachment bytes/thumbnail after reload, photo embedding in the report, backup contents, restore into a fresh context, and duplicate protection. It also checked missing Next route segments, error dialogs, bundled map styles, and absence of attempted Supabase traffic. It did **not** execute the Android native bridge or use an emulator.

Both generated native configs use `webDir: out` and have **no `server.url`**. Android mixed content is disabled. The native APK bundles the application; map tiles/address lookup still depend on external services. Live authentication/cloud synchronization were not exercised.

## Android artifact

Path: `C:/Users/CodyThomas/projects/traq-app/android/app/build/outputs/apk/debug/2026-10-21_traq-android-debug.apk`

Size: **11,235,283 bytes**. This is a debug-signed APK, suitable for the parent's next local install/runtime checks. The usual `app-debug.apk` contains the same build.

SHA-256:

```text
232135193af89204139e41ea0cc5e3d645ea81e0eac0fb409a5ca83ca6e9d090
```

Machine-readable receipt: `C:/Users/CodyThomas/projects/traq-app/docs/2026-10-21_traq-artifact-receipt.json`.

## iOS handoff

**Mac CI already exists on GitHub's current `master` source.** Read-only retrieval verified the [iOS workflow](https://github.com/lrpthomas/traq-app/blob/master/.github/workflows/ios-build.yml), blob `d2e320c3df7cf19b31a70db2c309730f44e1d106`, declares `macos-latest` and an unsigned simulator build. It was **not triggered**. The existing local workflow also contains a gated signing/release job; local changes are not evidence that those changes are on GitHub or have run.

The iOS project declares `com.traq.app`, deployment target iOS 14, camera/photo/location descriptions, its callback URL scheme, and the privacy manifest in Resources. Capacitor assets were copied locally. The CocoaPods-generated top-level workspace is not present in this checkout; `pod install` on a Mac must generate/resolve it. No CocoaPods dependency resolution, Xcode build, IPA export, signing, simulator run, or iPhone installation was performed on Windows. An existing Apple Developer membership does not supply that missing build/test evidence.

Remaining handoff gates:

1. Parent: install this APK and verify native launch, airplane-mode save/restart, camera/file selection, permission denial/recovery, GPS, PDF/backup sharing, and restore. Physical Android checks remain separate from browser/emulator checks.
2. Mac/Xcode: install/sync CocoaPods dependencies, compile the current working source, then validate the same journeys on the owner's iPhone using existing authorized signing access.
3. Owner: review release signing, privacy/store information and publication separately. No release/publication actions were taken here.

Non-blocking build warnings were retained: Next middleware deprecation; middleware/API routes disabled for static export; Gradle `flatDir`/deprecated features. APK verification also reports v1 META-INF coverage warnings while the overall v1/v2 signature verification succeeds. Logs contain the actual output.

The existing `.project/PROJECT_STATUS.yaml` still has historical feature/test entries that differ from today's executed evidence. It was left intact; this dated report records this pass without rewriting prior project decisions or inventing store readiness.

## Evidence

All logs are under `C:/Users/CodyThomas/projects/traq-app/docs/`:

- `2026-10-21_traq-unit-tests.log`
- `2026-10-21_traq-static-alias-tests.log`
- `2026-10-21_traq-lint.log`
- `2026-10-21_traq-web-build.log`
- `2026-10-21_traq-native-web-build.log`
- `2026-10-21_traq-capacitor-android-sync.log`
- `2026-10-21_traq-capacitor-ios-copy.log`
- `2026-10-21_traq-android-assemble-debug.log`
- `2026-10-21_traq-artifact-integrity.log` (its initial `next_aliases_packaged: 30` label counts all Next segment text files; the final JSON receipt uses the precise label and records nine newly generated Windows aliases)
- `2026-10-21_traq-apk-signature.log`
- `2026-10-21_traq-apk-package.log`
- `2026-10-21_traq-apk-offline-browser.log`
- `2026-10-21_traq-diff-check.log`
- `2026-10-21_traq-github-ios-ci.json`

APK-extracted browser assets and synthetic test outputs are isolated under `test-results/2026-10-21_apk-assets` and `test-results/2026-10-21_apk-offline-flow`; prior test-result folders were retained.
