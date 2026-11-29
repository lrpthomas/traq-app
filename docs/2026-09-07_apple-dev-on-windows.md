# Apple dev environment from Windows (traq-app)

Xcode does not run on Windows, and macOS on non-Apple hardware violates Apple's
license. So the environment is split: **author on Windows, compile and sign on a
macOS GitHub Actions runner.** No Mac purchase required to ship to TestFlight.

## What already works

- `.github/workflows/ios-build.yml` job `build-ios` builds an unsigned simulator
  app on `macos-latest`. Last green run: 2026-08-07, 2m06s.
- `ios/App/` Capacitor project is committed; `com.traq.app` is the bundle id.

## Windows-side loop

```powershell
Set-Location ~\projects\traq-app
npm run cap:copy:ios     # build:native + cap copy ios  (Windows-safe)
```

Use `cap copy`, not `cap sync`, on Windows: `sync` runs `pod install`, and
CocoaPods is macOS-only. The runner does the `sync` + `pod install`.

Everything except `xcodebuild` is editable here: web app, Capacitor plugins,
`Info.plist`, entitlements, icons (`node scripts/generate-icons.js`).

## Getting signed (one-time)

1. **Enroll.** developer.apple.com > Apple Developer Program, $99/yr. Browser
   only; works from Windows. Note your 10-char **Team ID**.
2. **Certificate — no Mac needed.**
   ```powershell
   .\scripts\2026-09-07_ios-signing-assets.ps1 -Stage csr
   ```
   Upload the resulting `.csr` at Certificates > + > **Apple Distribution**,
   download `distribution.cer`, then:
   ```powershell
   .\scripts\2026-09-07_ios-signing-assets.ps1 -Stage p12 -CerPath ~\Downloads\distribution.cer -P12Password '<pick one>'
   ```
   Keys land in `~\.apple-signing\`. Never commit them.
3. **App ID + profile.** Identifiers > + > App ID > `com.traq.app` (enable
   Camera / Location as the app needs). Profiles > + > **App Store Connect**,
   pick that App ID and the distribution cert. Download the
   `.mobileprovision`; base64 it:
   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\Downloads\TRAQ.mobileprovision")) | Set-Clipboard
   ```
4. **App Store Connect API key.** App Store Connect > Users and Access > Keys >
   + , role **App Manager**. Download the `.p8` once. Base64 it the same way.
   Record the **Key ID** and **Issuer ID**.
5. **Create the app record** in App Store Connect with bundle id `com.traq.app`.

## Wire up CI

```powershell
gh secret set IOS_CERTIFICATE_P12 < "$HOME\.apple-signing\ios_distribution.p12.base64.txt"
gh secret set IOS_CERTIFICATE_PASSWORD
gh secret set IOS_PROVISIONING_PROFILE
gh secret set IOS_PROVISIONING_PROFILE_NAME     # exact profile name from the portal
gh secret set IOS_TEAM_ID
gh secret set APPSTORE_API_KEY_ID
gh secret set APPSTORE_API_ISSUER_ID
gh secret set APPSTORE_API_PRIVATE_KEY          # base64 of the .p8
gh variable set IOS_SIGNING_ENABLED --body true
```

The `release-ios` job stays dormant until `IOS_SIGNING_ENABLED=true`, then
archives, exports, and uploads to TestFlight on every push to `master`.

## Device testing

You cannot install an `.ipa` from Windows. Options, cheapest first:

- **TestFlight** on your own iPhone once the release job runs. Free, ~10 min
  review for the first build, instant after.
- **Cloud Mac by the hour** when you need real Xcode (Instruments, view
  debugger, Simulator): MacinCloud or Scaleway Mac mini, roughly $0.10-0.15/hr.
- **Used Mac mini M1/M2**, ~$400-500, if iOS becomes a regular surface.

## Optional: Swift on Windows

`winget install Swift.Toolchain` gives a real Swift 6 compiler, SwiftPM, and
LLDB for server-side or library Swift. It has **no** UIKit, SwiftUI, or Xcode,
so it does not help build the app; it is only useful for shared Swift packages.
