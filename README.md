# Bufo iMessage Stickers

This project now builds a coded Messages extension that loads bundled Bufo PNGs directly through `MSStickerBrowserViewController`. It does not use the no-code `.stickerpack` catalog path that produced an empty drawer.

## Current Build

- Installed bundle: `com.jameswu.BufoStickersDirect`
- Extension bundle: `com.jameswu.BufoStickersDirect.MessagesExtension`
- Signing team: `8DN686K877`
- Sticker count: 80
- Sticker size: 300x300 PNG
- Built app path: `build/DerivedData/Build/Products/Debug-iphoneos/BufoStickers.app`
- Extension launch path: `NSExtensionMainStoryboard = MainInterface`

## Build

```bash
npm run build
xcodebuild -allowProvisioningUpdates -project BufoStickers.xcodeproj -scheme BufoStickers -configuration Debug -destination 'generic/platform=iOS' -derivedDataPath build/DerivedData clean build
```

## Install

With James's iPhone connected:

```bash
scripts/install-to-phone.sh
```

That script removes both the old `com.jameswu.BufoStickers` install and the current `com.jameswu.BufoStickersDirect` install, then installs the latest local build.

## Phone Checks

If iOS blocks the app, trust the developer profile:

1. Open `Settings`.
2. Go to `General` -> `VPN & Device Management`.
3. Under `Developer App`, open the profile for `James Wu` / `jamesw0462@gmail.com`.
4. Tap `Trust`.

Then refresh Messages:

1. Force-quit Messages.
2. Reopen Messages and enter a conversation.
3. Tap `+` -> `Stickers`.
4. If `Bufo Stickers` is hidden, tap `Edit` / `More` in the sticker drawer and enable it.

The host app is intentionally launch-prohibited because this is a Messages app.

## Useful Commands

Check that the phone is connected:

```bash
xcrun devicectl list devices
```

Check the installed app record:

```bash
xcrun devicectl device info apps --device 9F47E2AB-C5A0-5D5E-AE11-5FBBC7A6BFDF --bundle-id com.jameswu.BufoStickersDirect --include-all-apps --columns '*'
```

## References Used

- `references/MediumStickerDemo` - Messages app / Messages extension target structure.
- `references/ios-sticker-pack` - failed no-code sticker catalog reference, kept for comparison.
- https://stackoverflow.com/questions/77672433/how-to-make-stickers-appear-in-imessage-extension-using-xcode-15-1 - reports the same blank sticker-pack panel symptom.

## Attribution

The Bufo collection comes from:

- https://bufo.fun/
- https://github.com/tfritzy/bufo.fun
