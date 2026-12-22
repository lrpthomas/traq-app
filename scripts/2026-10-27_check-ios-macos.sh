#!/usr/bin/env bash
# Local unsigned build only. No signing, Apple login, CI dispatch or upload.
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo 'This check requires macOS and full Xcode; Windows source checks are not an iOS build.' >&2
  exit 2
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
for tool in node npm npx xcodebuild xcrun plutil pod; do
  command -v "$tool" >/dev/null || { echo "Missing prerequisite: $tool" >&2; exit 2; }
done
node -e 'if (Number(process.versions.node.split(".")[0]) < 22) { console.error("Use Node.js 22 or newer."); process.exit(2); }'
XCODE_MAJOR="$(xcodebuild -version | awk '/^Xcode / { split($2, version, "."); print version[1] }')"
if [[ -z "$XCODE_MAJOR" || "$XCODE_MAJOR" -lt 16 ]]; then
  echo 'Capacitor 7 requires full Xcode 16 or newer, selected with xcode-select.' >&2
  exit 2
fi
xcrun --sdk iphonesimulator --show-sdk-path >/dev/null
xcrun --sdk iphoneos --show-sdk-path >/dev/null

RUN_DIR="$ROOT/artifacts/2026-10-27-ios-readiness/$(date -u +%Y-%m-%d_%H-%M-%S)"
mkdir -p "$RUN_DIR"
export NEXT_TELEMETRY_DISABLED=1
export CI=true
echo "Local evidence: $RUN_DIR"
run_step() { local step="$1"; shift; "$@" 2>&1 | tee "$RUN_DIR/2026-10-27_${step}.log"; }
run_step install npm ci --no-audit --no-fund
run_step ios-source npm run test:ios
run_step unit-tests npm run test:run
run_step lint npm run lint
run_step native-web npm run build:native
# Capacitor performs pod install; no second, duplicate install is needed.
run_step ios-sync npx --no-install cap sync ios
run_step ios-assets npm run test:ios:assets
run_step plist plutil -lint ios/App/App/Info.plist ios/App/App/PrivacyInfo.xcprivacy ios/App/App.xcodeproj/project.pbxproj
run_step simulator xcodebuild -workspace ios/App/App.xcworkspace -scheme App \
  -configuration Debug -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$RUN_DIR/DerivedData" build \
  CODE_SIGN_IDENTITY='' CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=NO
run_step unsigned-device xcodebuild -workspace ios/App/App.xcworkspace -scheme App \
  -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath "$RUN_DIR/DerivedData" -archivePath "$RUN_DIR/TRAQ-unsigned.xcarchive" archive \
  CODE_SIGN_IDENTITY='' CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=NO
{
  echo 'Unsigned simulator build and unsigned device archive succeeded.'
  echo 'No signed install, simulator launch, physical-device acceptance or store upload was performed.'
  date -u '+Completed: %Y-%m-%dT%H:%M:%SZ'
  git rev-parse HEAD
  git status --short
  node --version
  xcodebuild -version
} > "$RUN_DIR/2026-10-27_receipt.txt"
cat "$RUN_DIR/2026-10-27_receipt.txt"
