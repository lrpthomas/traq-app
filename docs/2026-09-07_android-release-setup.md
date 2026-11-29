# Android build and release (traq-app)

Unlike iOS, Android needs nothing you do not already have on this Windows box.
Full local build, full local device install, no cloud runner required.

## Toolchain

```powershell
winget install EclipseAdoptium.Temurin.21.JDK
winget install Google.AndroidStudio
```

Open Android Studio once so it downloads the SDK, then confirm:

```powershell
$env:JAVA_HOME    # should point at the Temurin 21 install
$env:ANDROID_HOME # usually $HOME\AppData\Local\Android\Sdk
```

If either is empty after install, set them and reopen the shell. Gradle is
already vendored via `android/gradlew` (8.11.1), so nothing to install there.

## Local loop

```powershell
Set-Location ~\projects\traq-app
npm run native:android      # build:native + cap sync android + open Android Studio
```

Or straight to a connected phone, no IDE:

```powershell
npm run build:native
npx cap sync android
cd android
.\gradlew installDebug      # sideloads onto the USB-attached device
```

Enable Developer Options and USB debugging on the phone first. `adb devices`
should list it before `installDebug` will work.

## Signing (one-time)

```powershell
.\scripts\2026-09-07_android-keystore.ps1 -StorePassword '<pick a strong one>'
```

Writes `~\.android-signing\traq-release.jks` plus the base64 blob for CI.

**Back up that .jks immediately.** It is the app's permanent identity on Google
Play. Without Play App Signing enrollment, losing it means you can never update
the listing again — you would have to publish a new app under a new package
name. Enroll in Play App Signing at first upload; it lets Google hold the real
app-signing key and treats yours as a replaceable upload key.

`android/app/build.gradle:19` now carries a `signingConfigs.release` block that
reads `KEYSTORE_FILE` / `KEYSTORE_PASSWORD` / `KEY_ALIAS` / `KEY_PASSWORD` from
the environment, falling back to gradle properties. When none are set, release
builds still succeed — just unsigned — so debug work is unaffected.

## Wire up CI

```powershell
gh secret set ANDROID_KEYSTORE < "$HOME\.android-signing\traq-release.jks.base64.txt"
gh secret set ANDROID_KEYSTORE_PASSWORD
gh secret set ANDROID_KEY_ALIAS          # traq-upload
gh secret set ANDROID_KEY_PASSWORD
gh variable set ANDROID_SIGNING_ENABLED --body true
```

`release-android` then builds a signed AAB and APK on every push to `master`,
verifies the signature with `apksigner`, and keeps both as artifacts for 30
days. `versionCode` comes from `github.run_number`, so it increments on its own
— Play rejects a repeat `versionCode`.

## Google Play

1. Play Console developer account: **$25 once**, not annual. Individual accounts
   now require identity verification and, for new accounts, a testing period
   before production access — check the current requirement, it has moved
   around.
2. Create the app, package name `com.traq.app`, and enroll in Play App Signing.
3. Upload the first AAB by hand through the console. After that:
   ```powershell
   gh secret set PLAY_SERVICE_ACCOUNT_JSON   # from Google Cloud, granted Play access
   gh variable set PLAY_UPLOAD_ENABLED --body true
   ```
   and the workflow pushes straight to the internal testing track.

## Known gaps

- `targetSdkVersion` is 35 (`android/variables.gradle:4`). Play raises its
  minimum target API every August — verify 35 still clears the bar before a
  production submission.
- No ProGuard/R8 shrinking (`minifyEnabled false`). Fine for now; revisit if
  APK size becomes a field-download problem.
