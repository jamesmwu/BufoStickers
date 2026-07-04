#!/usr/bin/env bash
set -euo pipefail

DEVICE="${1:-9F47E2AB-C5A0-5D5E-AE11-5FBBC7A6BFDF}"
APP_PATH="build/DerivedData/Build/Products/Debug-iphoneos/BufoStickers.app"

cd "$(dirname "$0")/.."

if [[ ! -d "$APP_PATH" ]]; then
  echo "Missing built app at $APP_PATH"
  echo "Run: xcodebuild -allowProvisioningUpdates -project BufoStickers.xcodeproj -scheme BufoStickers -configuration Debug -destination 'generic/platform=iOS' -derivedDataPath build/DerivedData clean build"
  exit 1
fi

xcrun devicectl device uninstall app --device "$DEVICE" com.jameswu.BufoStickers >/dev/null 2>&1 || true
xcrun devicectl device uninstall app --device "$DEVICE" com.jameswu.BufoStickersDirect >/dev/null 2>&1 || true
xcrun devicectl device install app --device "$DEVICE" "$APP_PATH"
