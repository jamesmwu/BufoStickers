#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ZIP = "/Users/jameswu/Desktop/bufos.zip";
const PROJECT = "BufoStickers";
const DISPLAY_NAME = "Bufo Stickers";
const BUNDLE_ID = "com.jameswu.BufoStickersDirect";
const EXTENSION_BUNDLE_ID = `${BUNDLE_ID}.MessagesExtension`;
const DEVELOPMENT_TEAM = process.env.DEVELOPMENT_TEAM ?? "8DN686K877";
const LIMIT = Number(process.argv.find((arg) => arg.startsWith("--limit="))?.split("=")[1] ?? 80);
const STICKER_PIXELS = 300;

const rawDir = path.join(ROOT, "assets", "raw", "bufo");
const processedDir = path.join(ROOT, "assets", "coded-processed");
const projectDir = path.join(ROOT, PROJECT);
const xcodeprojDir = path.join(ROOT, `${PROJECT}.xcodeproj`);
const hostDir = path.join(projectDir, PROJECT);
const extensionDir = path.join(projectDir, "StickerPackExtension");
const stickerAssetsDir = path.join(extensionDir, "StickerAssets");
const reportsDir = path.join(ROOT, "reports");

main();

function main() {
  for (const tool of ["ditto", "ffmpeg", "ffprobe"]) assertTool(tool);
  if (!existsSync(ZIP)) fail(`Missing ZIP: ${ZIP}`);

  rmSync(projectDir, { recursive: true, force: true });
  rmSync(xcodeprojDir, { recursive: true, force: true });
  rmSync(processedDir, { recursive: true, force: true });
  mkdirp(rawDir);
  mkdirp(processedDir);
  mkdirp(stickerAssetsDir);
  mkdirp(reportsDir);

  if (readdirSync(rawDir).length === 0) {
    run("ditto", ["-x", "-k", ZIP, rawDir]);
  }

  const sourceFiles = listFiles(rawDir)
    .filter((file) => [".png", ".jpg", ".jpeg"].includes(path.extname(file).toLowerCase()))
    .filter((file) => isImage(file))
    .sort((a, b) => scoreName(path.basename(a)) - scoreName(path.basename(b)) || a.localeCompare(b))
    .slice(0, LIMIT);

  const manifest = [];
  const seen = new Set();

  for (const source of sourceFiles) {
    const base = path.basename(source, path.extname(source));
    const slug = uniqueSlug(base, seen);
    const outputFile = `${slug}.png`;
    const outputPath = path.join(stickerAssetsDir, outputFile);
    convertStatic(source, outputPath);
    manifest.push({ file: outputFile, label: labelFromName(base) });
  }

  writeJson(path.join(extensionDir, "stickers.json"), manifest);
  writeHostAppSource();
  writeSwiftController();
  writeStoryboard();
  writeInfoPlists();
  generateAssetCatalogs(sourceFiles[0]);
  writeXcodeProject();
  writeSummary(manifest);

  console.log(`Generated coded iMessage extension with ${manifest.length} stickers.`);
}

function scoreName(name) {
  const lower = name.toLowerCase();
  let score = 1000;
  if (lower === "bufo-bufo.png") score -= 500;
  if (/^(bufo-(happy|smile|thumbsup|yay|yes|no|ok|thanks|wave|clap|party|cry|sad|angry|think|hmm|wat)|add-bufo|awesomebufo|feelsgoodbufo)/.test(lower)) score -= 250;
  if (lower.includes("bufo")) score -= 100;
  if (lower.length > 45) score += 80;
  return score;
}

function convertStatic(source, outputPath) {
  const vf = [
    `scale=${STICKER_PIXELS}:${STICKER_PIXELS}:force_original_aspect_ratio=decrease:flags=lanczos`,
    `pad=${STICKER_PIXELS}:${STICKER_PIXELS}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
    "format=rgba"
  ].join(",");

  run("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-i",
    source,
    "-frames:v",
    "1",
    "-vf",
    vf,
    "-compression_level",
    "9",
    outputPath
  ]);
}

function writeSwiftController() {
  writeFile(path.join(extensionDir, "MessagesViewController.swift"), `import UIKit
import Messages

private struct StickerManifestItem: Decodable {
    let file: String
    let label: String
}

final class MessagesViewController: MSMessagesAppViewController, MSStickerBrowserViewDataSource {
    private let browser = MSStickerBrowserViewController(stickerSize: .small)
    private let emptyLabel = UILabel()
    private var stickers: [MSSticker] = []

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        loadStickers()
        installBrowser()
        installEmptyLabel()
        updateEmptyState()
    }

    private func installBrowser() {
        browser.stickerBrowserView.dataSource = self
        addChild(browser)
        browser.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(browser.view)
        NSLayoutConstraint.activate([
            browser.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            browser.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            browser.view.topAnchor.constraint(equalTo: view.topAnchor),
            browser.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        browser.stickerBrowserView.reloadData()
        browser.didMove(toParent: self)
    }

    private func installEmptyLabel() {
        emptyLabel.text = "No Bufo stickers loaded"
        emptyLabel.textColor = .secondaryLabel
        emptyLabel.textAlignment = .center
        emptyLabel.font = .preferredFont(forTextStyle: .body)
        emptyLabel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(emptyLabel)
        NSLayoutConstraint.activate([
            emptyLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 20),
            emptyLabel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -20),
            emptyLabel.centerYAnchor.constraint(equalTo: view.centerYAnchor)
        ])
    }

    private func loadStickers() {
        if let manifestURL = Bundle.main.url(forResource: "stickers", withExtension: "json"),
           let data = try? Data(contentsOf: manifestURL),
           let items = try? JSONDecoder().decode([StickerManifestItem].self, from: data) {
            stickers = items.compactMap { item in
                guard let url = stickerURL(for: item.file) else {
                    return nil
                }

                return try? MSSticker(contentsOfFileURL: url, localizedDescription: item.label)
            }
        }

        if stickers.isEmpty,
           let urls = Bundle.main.urls(forResourcesWithExtension: "png", subdirectory: "StickerAssets") {
            stickers = urls.sorted { $0.lastPathComponent < $1.lastPathComponent }.compactMap { url in
                let label = url.deletingPathExtension().lastPathComponent.replacingOccurrences(of: "-", with: " ")
                return try? MSSticker(contentsOfFileURL: url, localizedDescription: label)
            }
        }
    }

    private func stickerURL(for file: String) -> URL? {
        Bundle.main.url(forResource: file, withExtension: nil, subdirectory: "StickerAssets")
            ?? Bundle.main.url(forResource: file, withExtension: nil)
    }

    private func updateEmptyState() {
        emptyLabel.isHidden = !stickers.isEmpty
        browser.view.isHidden = stickers.isEmpty
    }

    func numberOfStickers(in stickerBrowserView: MSStickerBrowserView) -> Int {
        stickers.count
    }

    func stickerBrowserView(_ stickerBrowserView: MSStickerBrowserView, stickerAt index: Int) -> MSSticker {
        stickers[index]
    }
}
`);
}

function writeHostAppSource() {
  writeFile(path.join(hostDir, "BufoStickersApp.swift"), `import SwiftUI

@main
struct BufoStickersApp: App {
    var body: some Scene {
        WindowGroup {
            VStack(spacing: 12) {
                Image(systemName: "message.fill")
                    .font(.system(size: 42))
                    .foregroundStyle(.green)
                Text("Bufo Stickers")
                    .font(.headline)
                Text("Open Messages to use the sticker extension.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .padding()
        }
    }
}
`);
}

function writeInfoPlists() {
  writeFile(path.join(hostDir, "Info.plist"), plist({
    CFBundleDevelopmentRegion: "en",
    CFBundleDisplayName: DISPLAY_NAME,
    CFBundleExecutable: "$(EXECUTABLE_NAME)",
    CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: "$(PRODUCT_NAME)",
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: "1.0",
    CFBundleVersion: "1",
    LSRequiresIPhoneOS: true,
    UIRequiresFullScreen: true
  }));

  writeFile(path.join(extensionDir, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleDevelopmentRegion</key>
\t<string>en</string>
\t<key>CFBundleDisplayName</key>
\t<string>${DISPLAY_NAME}</string>
\t<key>CFBundleExecutable</key>
\t<string>$(EXECUTABLE_NAME)</string>
\t<key>CFBundleIdentifier</key>
\t<string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
\t<key>CFBundleInfoDictionaryVersion</key>
\t<string>6.0</string>
\t<key>CFBundleName</key>
\t<string>$(PRODUCT_NAME)</string>
\t<key>CFBundlePackageType</key>
\t<string>XPC!</string>
\t<key>CFBundleShortVersionString</key>
\t<string>1.0</string>
\t<key>CFBundleVersion</key>
\t<string>1</string>
\t<key>NSExtension</key>
\t<dict>
\t\t<key>NSExtensionMainStoryboard</key>
\t\t<string>MainInterface</string>
\t\t<key>NSExtensionPointIdentifier</key>
\t\t<string>com.apple.message-payload-provider</string>
\t</dict>
</dict>
</plist>
`);
}

function writeStoryboard() {
  writeFile(path.join(extensionDir, "Base.lproj", "MainInterface.storyboard"), `<?xml version="1.0" encoding="UTF-8"?>
<document type="com.apple.InterfaceBuilder3.CocoaTouch.Storyboard.XIB" version="3.0" toolsVersion="26600" targetRuntime="iOS.CocoaTouch" propertyAccessControl="none" useAutolayout="YES" useTraitCollections="YES" useSafeAreas="YES" initialViewController="bufo-messages-vc">
    <device id="retina6_12" orientation="portrait" appearance="light"/>
    <dependencies>
        <deployment identifier="iOS"/>
        <plugIn identifier="com.apple.InterfaceBuilder.IBCocoaTouchPlugin" version="26600"/>
        <capability name="Safe area layout guides" minToolsVersion="9.0"/>
        <capability name="documents saved in the Xcode 8 format" minToolsVersion="8.0"/>
    </dependencies>
    <scenes>
        <scene sceneID="bufo-scene">
            <objects>
                <viewController id="bufo-messages-vc" customClass="MessagesViewController" customModule="StickerPackExtension" customModuleProvider="target" sceneMemberID="viewController">
                    <view key="view" contentMode="scaleToFill" id="bufo-root-view">
                        <rect key="frame" x="0.0" y="0.0" width="393" height="852"/>
                        <autoresizingMask key="autoresizingMask" widthSizable="YES" heightSizable="YES"/>
                        <viewLayoutGuide key="safeArea" id="bufo-safe-area"/>
                        <color key="backgroundColor" systemColor="systemBackgroundColor"/>
                    </view>
                </viewController>
                <placeholder placeholderIdentifier="IBFirstResponder" id="bufo-first-responder" userLabel="First Responder" sceneMemberID="firstResponder"/>
            </objects>
        </scene>
    </scenes>
    <resources>
        <systemColor name="systemBackgroundColor">
            <color white="1" alpha="1" colorSpace="custom" customColorSpace="genericGamma22GrayColorSpace"/>
        </systemColor>
    </resources>
</document>
`);
}

function generateAssetCatalogs(iconSource) {
  const hostIconDir = path.join(hostDir, "Images.xcassets", "AppIcon.appiconset");
  const extensionIconDir = path.join(extensionDir, "Assets.xcassets", "iMessage App Icon.stickersiconset");
  mkdirp(hostIconDir);
  mkdirp(extensionIconDir);
  writeJson(path.join(hostDir, "Images.xcassets", "Contents.json"), { info: assetInfo() });
  writeJson(path.join(extensionDir, "Assets.xcassets", "Contents.json"), { info: assetInfo() });

  const appIcons = appIconSpecs().map((spec) => makeIcon(iconSource, hostIconDir, spec));
  const stickerIcons = stickerIconSpecs().map((spec) => makeIcon(iconSource, extensionIconDir, spec));
  writeJson(path.join(hostIconDir, "Contents.json"), { images: appIcons, info: assetInfo() });
  writeJson(path.join(extensionIconDir, "Contents.json"), { images: stickerIcons, info: assetInfo() });
}

function makeIcon(source, dir, spec) {
  const width = pixelsFor(spec.size, spec.scale, 0);
  const height = pixelsFor(spec.size, spec.scale, 1);
  const platform = spec.platform ? `-${spec.platform}` : "";
  const filename = `icon-${spec.idiom}${platform}-${spec.size}-${spec.scale}.png`;
  const output = path.join(dir, filename);
  const fitWidth = Math.round(width * 0.72);
  const fitHeight = Math.round(height * 0.72);
  const filter = [
    `color=c=0xEAF4E5:s=${width}x${height}[bg]`,
    `[0:v]scale=${fitWidth}:${fitHeight}:force_original_aspect_ratio=decrease:flags=lanczos[fg]`,
    "[bg][fg]overlay=(W-w)/2:(H-h)/2:format=auto,format=rgb24"
  ].join(";");

  run("ffmpeg", ["-y", "-v", "error", "-i", source, "-filter_complex", filter, "-frames:v", "1", output]);
  return { ...spec, filename };
}

function appIconSpecs() {
  return [
    { idiom: "iphone", size: "20x20", scale: "2x" },
    { idiom: "iphone", size: "20x20", scale: "3x" },
    { idiom: "iphone", size: "29x29", scale: "2x" },
    { idiom: "iphone", size: "29x29", scale: "3x" },
    { idiom: "iphone", size: "40x40", scale: "2x" },
    { idiom: "iphone", size: "40x40", scale: "3x" },
    { idiom: "iphone", size: "60x60", scale: "2x" },
    { idiom: "iphone", size: "60x60", scale: "3x" },
    { idiom: "ipad", size: "20x20", scale: "1x" },
    { idiom: "ipad", size: "20x20", scale: "2x" },
    { idiom: "ipad", size: "29x29", scale: "1x" },
    { idiom: "ipad", size: "29x29", scale: "2x" },
    { idiom: "ipad", size: "40x40", scale: "1x" },
    { idiom: "ipad", size: "40x40", scale: "2x" },
    { idiom: "ipad", size: "76x76", scale: "1x" },
    { idiom: "ipad", size: "76x76", scale: "2x" },
    { idiom: "ipad", size: "83.5x83.5", scale: "2x" },
    { idiom: "ios-marketing", size: "1024x1024", scale: "1x" }
  ];
}

function stickerIconSpecs() {
  return [
    { idiom: "iphone", size: "29x29", scale: "2x" },
    { idiom: "iphone", size: "29x29", scale: "3x" },
    { idiom: "iphone", size: "60x45", scale: "2x" },
    { idiom: "iphone", size: "60x45", scale: "3x" },
    { idiom: "ipad", size: "29x29", scale: "2x" },
    { idiom: "ipad", size: "67x50", scale: "2x" },
    { idiom: "ipad", size: "74x55", scale: "2x" },
    { idiom: "universal", size: "27x20", scale: "2x", platform: "ios" },
    { idiom: "universal", size: "27x20", scale: "3x", platform: "ios" },
    { idiom: "universal", size: "32x24", scale: "2x", platform: "ios" },
    { idiom: "universal", size: "32x24", scale: "3x", platform: "ios" },
    { idiom: "ios-marketing", size: "1024x768", scale: "1x", platform: "ios" }
  ];
}

function writeXcodeProject() {
  const ids = idsForProject();
  mkdirp(path.join(xcodeprojDir, "project.xcworkspace"));
  mkdirp(path.join(xcodeprojDir, "xcshareddata", "xcschemes"));
  writeFile(path.join(xcodeprojDir, "project.xcworkspace", "contents.xcworkspacedata"), `<?xml version="1.0" encoding="UTF-8"?>
<Workspace version = "1.0"><FileRef location = "self:"></FileRef></Workspace>
`);
  writeFile(path.join(xcodeprojDir, "project.pbxproj"), pbx(ids));
  writeFile(path.join(xcodeprojDir, "xcshareddata", "xcschemes", `${PROJECT}.xcscheme`), scheme(ids));
}

function pbx(ids) {
  return `// !$*UTF8*$!
{
\tarchiveVersion = 1;
\tclasses = {};
\tobjectVersion = 56;
\tobjects = {
/* Begin PBXBuildFile section */
\t\t${ids.embedBuild} /* StickerPackExtension.appex in Embed App Extensions */ = {isa = PBXBuildFile; fileRef = ${ids.extProduct} /* StickerPackExtension.appex */; settings = {ATTRIBUTES = (RemoveHeadersOnCopy, ); }; };
\t\t${ids.appSwiftBuild} /* BufoStickersApp.swift in Sources */ = {isa = PBXBuildFile; fileRef = ${ids.appSwift} /* BufoStickersApp.swift */; };
\t\t${ids.hostAssetsBuild} /* Images.xcassets in Resources */ = {isa = PBXBuildFile; fileRef = ${ids.hostAssets} /* Images.xcassets */; };
\t\t${ids.extAssetsBuild} /* Assets.xcassets in Resources */ = {isa = PBXBuildFile; fileRef = ${ids.extAssets} /* Assets.xcassets */; };
\t\t${ids.stickerAssetsBuild} /* StickerAssets in Resources */ = {isa = PBXBuildFile; fileRef = ${ids.stickerAssets} /* StickerAssets */; };
\t\t${ids.manifestBuild} /* stickers.json in Resources */ = {isa = PBXBuildFile; fileRef = ${ids.manifest} /* stickers.json */; };
\t\t${ids.storyboardBuild} /* MainInterface.storyboard in Resources */ = {isa = PBXBuildFile; fileRef = ${ids.storyboard} /* MainInterface.storyboard */; };
\t\t${ids.swiftBuild} /* MessagesViewController.swift in Sources */ = {isa = PBXBuildFile; fileRef = ${ids.swift} /* MessagesViewController.swift */; };
\t\t${ids.messagesBuild} /* Messages.framework in Frameworks */ = {isa = PBXBuildFile; fileRef = ${ids.messages} /* Messages.framework */; };
/* End PBXBuildFile section */
/* Begin PBXContainerItemProxy section */
\t\t${ids.proxy} = {isa = PBXContainerItemProxy; containerPortal = ${ids.project}; proxyType = 1; remoteGlobalIDString = ${ids.extTarget}; remoteInfo = StickerPackExtension; };
/* End PBXContainerItemProxy section */
/* Begin PBXCopyFilesBuildPhase section */
\t\t${ids.embedPhase} = {isa = PBXCopyFilesBuildPhase; buildActionMask = 2147483647; dstPath = ""; dstSubfolderSpec = 13; files = (${ids.embedBuild} /* StickerPackExtension.appex in Embed App Extensions */,); name = "Embed App Extensions"; runOnlyForDeploymentPostprocessing = 0; };
/* End PBXCopyFilesBuildPhase section */
/* Begin PBXFileReference section */
\t\t${ids.appProduct} /* ${PROJECT}.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = ${PROJECT}.app; sourceTree = BUILT_PRODUCTS_DIR; };
\t\t${ids.extProduct} /* StickerPackExtension.appex */ = {isa = PBXFileReference; explicitFileType = "wrapper.app-extension"; includeInIndex = 0; path = StickerPackExtension.appex; sourceTree = BUILT_PRODUCTS_DIR; };
\t\t${ids.hostAssets} /* Images.xcassets */ = {isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; path = ${PROJECT}/Images.xcassets; sourceTree = "<group>"; };
\t\t${ids.appSwift} /* BufoStickersApp.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ${PROJECT}/BufoStickersApp.swift; sourceTree = "<group>"; };
\t\t${ids.extAssets} /* Assets.xcassets */ = {isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; path = StickerPackExtension/Assets.xcassets; sourceTree = "<group>"; };
\t\t${ids.stickerAssets} /* StickerAssets */ = {isa = PBXFileReference; lastKnownFileType = folder; path = StickerPackExtension/StickerAssets; sourceTree = "<group>"; };
\t\t${ids.manifest} /* stickers.json */ = {isa = PBXFileReference; lastKnownFileType = text.json; path = StickerPackExtension/stickers.json; sourceTree = "<group>"; };
\t\t${ids.storyboard} /* MainInterface.storyboard */ = {isa = PBXFileReference; lastKnownFileType = file.storyboard; path = StickerPackExtension/Base.lproj/MainInterface.storyboard; sourceTree = "<group>"; };
\t\t${ids.swift} /* MessagesViewController.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = StickerPackExtension/MessagesViewController.swift; sourceTree = "<group>"; };
\t\t${ids.hostInfo} /* Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = ${PROJECT}/Info.plist; sourceTree = "<group>"; };
\t\t${ids.extInfo} /* Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = StickerPackExtension/Info.plist; sourceTree = "<group>"; };
\t\t${ids.messages} /* Messages.framework */ = {isa = PBXFileReference; lastKnownFileType = wrapper.framework; name = Messages.framework; path = System/Library/Frameworks/Messages.framework; sourceTree = SDKROOT; };
/* End PBXFileReference section */
/* Begin PBXFrameworksBuildPhase section */
\t\t${ids.frameworksPhase} = {isa = PBXFrameworksBuildPhase; buildActionMask = 2147483647; files = (${ids.messagesBuild} /* Messages.framework in Frameworks */,); runOnlyForDeploymentPostprocessing = 0; };
/* End PBXFrameworksBuildPhase section */
/* Begin PBXGroup section */
\t\t${ids.mainGroup} = {isa = PBXGroup; children = (${ids.hostGroup}, ${ids.extGroup}, ${ids.frameworksGroup}, ${ids.productsGroup}); sourceTree = "<group>"; };
\t\t${ids.hostGroup} /* ${PROJECT} */ = {isa = PBXGroup; children = (${ids.appSwift}, ${ids.hostAssets}, ${ids.hostInfo}); path = ${PROJECT}; sourceTree = "<group>"; };
\t\t${ids.extGroup} /* StickerPackExtension */ = {isa = PBXGroup; children = (${ids.swift}, ${ids.storyboard}, ${ids.extAssets}, ${ids.stickerAssets}, ${ids.manifest}, ${ids.extInfo}); path = ${PROJECT}; sourceTree = "<group>"; };
\t\t${ids.frameworksGroup} /* Frameworks */ = {isa = PBXGroup; children = (${ids.messages}); name = Frameworks; sourceTree = "<group>"; };
\t\t${ids.productsGroup} /* Products */ = {isa = PBXGroup; children = (${ids.appProduct}, ${ids.extProduct}); name = Products; sourceTree = "<group>"; };
/* End PBXGroup section */
/* Begin PBXNativeTarget section */
\t\t${ids.appTarget} /* ${PROJECT} */ = {isa = PBXNativeTarget; buildConfigurationList = ${ids.appConfigList}; buildPhases = (${ids.appSourcesPhase}, ${ids.appResources}, ${ids.embedPhase}); buildRules = (); dependencies = (${ids.dependency}); name = ${PROJECT}; productName = ${PROJECT}; productReference = ${ids.appProduct}; productType = "com.apple.product-type.application.messages"; };
\t\t${ids.extTarget} /* StickerPackExtension */ = {isa = PBXNativeTarget; buildConfigurationList = ${ids.extConfigList}; buildPhases = (${ids.sourcesPhase}, ${ids.frameworksPhase}, ${ids.extResources}); buildRules = (); dependencies = (); name = StickerPackExtension; productName = StickerPackExtension; productReference = ${ids.extProduct}; productType = "com.apple.product-type.app-extension.messages"; };
/* End PBXNativeTarget section */
/* Begin PBXProject section */
\t\t${ids.project} /* Project object */ = {isa = PBXProject; attributes = {LastSwiftUpdateCheck = 2660; LastUpgradeCheck = 2660; ORGANIZATIONNAME = "James Wu"; TargetAttributes = {${ids.appTarget} = {CreatedOnToolsVersion = 26.6; DevelopmentTeam = ${DEVELOPMENT_TEAM}; ProvisioningStyle = Automatic;}; ${ids.extTarget} = {CreatedOnToolsVersion = 26.6; DevelopmentTeam = ${DEVELOPMENT_TEAM}; ProvisioningStyle = Automatic;};};}; buildConfigurationList = ${ids.projectConfigList}; compatibilityVersion = "Xcode 14.0"; developmentRegion = en; hasScannedForEncodings = 0; knownRegions = (en, Base); mainGroup = ${ids.mainGroup}; productRefGroup = ${ids.productsGroup}; projectDirPath = ""; projectRoot = ""; targets = (${ids.appTarget}, ${ids.extTarget}); };
/* End PBXProject section */
/* Begin PBXResourcesBuildPhase section */
\t\t${ids.appResources} = {isa = PBXResourcesBuildPhase; buildActionMask = 2147483647; files = (${ids.hostAssetsBuild}); runOnlyForDeploymentPostprocessing = 0; };
\t\t${ids.extResources} = {isa = PBXResourcesBuildPhase; buildActionMask = 2147483647; files = (${ids.extAssetsBuild}, ${ids.storyboardBuild}, ${ids.stickerAssetsBuild}, ${ids.manifestBuild}); runOnlyForDeploymentPostprocessing = 0; };
/* End PBXResourcesBuildPhase section */
/* Begin PBXSourcesBuildPhase section */
\t\t${ids.appSourcesPhase} = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (); runOnlyForDeploymentPostprocessing = 0; };
\t\t${ids.sourcesPhase} = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (${ids.swiftBuild}); runOnlyForDeploymentPostprocessing = 0; };
/* End PBXSourcesBuildPhase section */
/* Begin PBXTargetDependency section */
\t\t${ids.dependency} = {isa = PBXTargetDependency; target = ${ids.extTarget}; targetProxy = ${ids.proxy}; };
/* End PBXTargetDependency section */
/* Begin XCBuildConfiguration section */
${buildConfigs(ids)}
/* End XCBuildConfiguration section */
/* Begin XCConfigurationList section */
\t\t${ids.projectConfigList} = {isa = XCConfigurationList; buildConfigurations = (${ids.projectDebug}, ${ids.projectRelease}); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };
\t\t${ids.appConfigList} = {isa = XCConfigurationList; buildConfigurations = (${ids.appDebug}, ${ids.appRelease}); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };
\t\t${ids.extConfigList} = {isa = XCConfigurationList; buildConfigurations = (${ids.extDebug}, ${ids.extRelease}); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };
/* End XCConfigurationList section */
\t};
\trootObject = ${ids.project};
}
`;
}

function buildConfigs(ids) {
  const projectSettings = `ALWAYS_SEARCH_USER_PATHS = NO; CLANG_ENABLE_MODULES = YES; CLANG_ENABLE_OBJC_ARC = YES; IPHONEOS_DEPLOYMENT_TARGET = 15.0; SDKROOT = iphoneos; SWIFT_VERSION = 5.0;`;
  return `
\t\t${ids.projectDebug} = {isa = XCBuildConfiguration; buildSettings = {${projectSettings} DEBUG_INFORMATION_FORMAT = dwarf; ONLY_ACTIVE_ARCH = YES;}; name = Debug; };
\t\t${ids.projectRelease} = {isa = XCBuildConfiguration; buildSettings = {${projectSettings} DEBUG_INFORMATION_FORMAT = "dwarf-with-dsym"; VALIDATE_PRODUCT = YES;}; name = Release; };
\t\t${ids.appDebug} = {isa = XCBuildConfiguration; buildSettings = {ALWAYS_EMBED_SWIFT_STANDARD_LIBRARIES = YES; ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon; CODE_SIGN_STYLE = Automatic; DEVELOPMENT_TEAM = ${DEVELOPMENT_TEAM}; INFOPLIST_FILE = ${PROJECT}/${PROJECT}/Info.plist; PRODUCT_BUNDLE_IDENTIFIER = ${BUNDLE_ID}; PRODUCT_NAME = "$(TARGET_NAME)"; SDKROOT = iphoneos; SWIFT_VERSION = 5.0; TARGETED_DEVICE_FAMILY = "1,2";}; name = Debug; };
\t\t${ids.appRelease} = {isa = XCBuildConfiguration; buildSettings = {ALWAYS_EMBED_SWIFT_STANDARD_LIBRARIES = YES; ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon; CODE_SIGN_STYLE = Automatic; DEVELOPMENT_TEAM = ${DEVELOPMENT_TEAM}; INFOPLIST_FILE = ${PROJECT}/${PROJECT}/Info.plist; PRODUCT_BUNDLE_IDENTIFIER = ${BUNDLE_ID}; PRODUCT_NAME = "$(TARGET_NAME)"; SDKROOT = iphoneos; SWIFT_VERSION = 5.0; TARGETED_DEVICE_FAMILY = "1,2";}; name = Release; };
\t\t${ids.extDebug} = {isa = XCBuildConfiguration; buildSettings = {APPLICATION_EXTENSION_API_ONLY = YES; ASSETCATALOG_COMPILER_APPICON_NAME = "iMessage App Icon"; CODE_SIGN_STYLE = Automatic; DEVELOPMENT_TEAM = ${DEVELOPMENT_TEAM}; INFOPLIST_FILE = ${PROJECT}/StickerPackExtension/Info.plist; LD_RUNPATH_SEARCH_PATHS = ("$(inherited)", "@executable_path/Frameworks", "@executable_path/../../Frameworks"); PRODUCT_BUNDLE_IDENTIFIER = ${EXTENSION_BUNDLE_ID}; PRODUCT_MODULE_NAME = StickerPackExtension; PRODUCT_NAME = "$(TARGET_NAME)"; SDKROOT = iphoneos; SKIP_INSTALL = YES; SWIFT_VERSION = 5.0; TARGETED_DEVICE_FAMILY = "1,2";}; name = Debug; };
\t\t${ids.extRelease} = {isa = XCBuildConfiguration; buildSettings = {APPLICATION_EXTENSION_API_ONLY = YES; ASSETCATALOG_COMPILER_APPICON_NAME = "iMessage App Icon"; CODE_SIGN_STYLE = Automatic; DEVELOPMENT_TEAM = ${DEVELOPMENT_TEAM}; INFOPLIST_FILE = ${PROJECT}/StickerPackExtension/Info.plist; LD_RUNPATH_SEARCH_PATHS = ("$(inherited)", "@executable_path/Frameworks", "@executable_path/../../Frameworks"); PRODUCT_BUNDLE_IDENTIFIER = ${EXTENSION_BUNDLE_ID}; PRODUCT_MODULE_NAME = StickerPackExtension; PRODUCT_NAME = "$(TARGET_NAME)"; SDKROOT = iphoneos; SKIP_INSTALL = YES; SWIFT_VERSION = 5.0; TARGETED_DEVICE_FAMILY = "1,2";}; name = Release; };
`;
}

function scheme(ids) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion = "2660" version = "1.7">
   <BuildAction parallelizeBuildables = "YES" buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry buildForTesting = "YES" buildForRunning = "YES" buildForProfiling = "YES" buildForArchiving = "YES" buildForAnalyzing = "YES">
            <BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "${ids.appTarget}" BuildableName = "${PROJECT}.app" BlueprintName = "${PROJECT}" ReferencedContainer = "container:${PROJECT}.xcodeproj"></BuildableReference>
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <LaunchAction buildConfiguration = "Debug" selectedDebuggerIdentifier = "" selectedLauncherIdentifier = "Xcode.IDEFoundation.Launcher.PosixSpawn" launchStyle = "0" useCustomWorkingDirectory = "NO" ignoresPersistentStateOnLaunch = "NO" debugDocumentVersioning = "YES" allowLocationSimulation = "NO">
      <BuildableProductRunnable runnableDebuggingMode = "0">
         <BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "${ids.appTarget}" BuildableName = "${PROJECT}.app" BlueprintName = "${PROJECT}" ReferencedContainer = "container:${PROJECT}.xcodeproj"></BuildableReference>
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction buildConfiguration = "Release" shouldUseLaunchSchemeArgsEnv = "YES" savedToolIdentifier = "" useCustomWorkingDirectory = "NO" debugDocumentVersioning = "YES">
      <BuildableProductRunnable runnableDebuggingMode = "0">
         <BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "${ids.appTarget}" BuildableName = "${PROJECT}.app" BlueprintName = "${PROJECT}" ReferencedContainer = "container:${PROJECT}.xcodeproj"></BuildableReference>
      </BuildableProductRunnable>
   </ProfileAction>
   <AnalyzeAction buildConfiguration = "Debug"></AnalyzeAction>
   <ArchiveAction buildConfiguration = "Release" revealArchiveInOrganizer = "YES"></ArchiveAction>
</Scheme>
`;
}

function idsForProject() {
  const names = [
    "appConfigList", "appDebug", "appProduct", "appRelease", "appResources", "appSourcesPhase",
    "appSwift", "appSwiftBuild", "appTarget",
    "dependency", "embedBuild", "embedPhase", "extConfigList", "extDebug", "extProduct",
    "extRelease", "extResources", "extTarget", "extAssets", "extAssetsBuild", "extGroup",
    "extInfo", "frameworksGroup", "frameworksPhase", "hostAssets", "hostAssetsBuild",
    "hostGroup", "hostInfo", "mainGroup", "manifest", "manifestBuild", "messages",
    "messagesBuild", "productsGroup", "project", "projectConfigList", "projectDebug",
    "projectRelease", "proxy", "sourcesPhase", "stickerAssets", "stickerAssetsBuild",
    "storyboard", "storyboardBuild",
    "swift", "swiftBuild"
  ];
  return Object.fromEntries(names.map((name) => [name, xcodeId(name)]));
}

function writeSummary(manifest) {
  writeFile(path.join(reportsDir, "coded-build-summary.md"), [
    "# Coded iMessage Build",
    "",
    `Generated stickers: ${manifest.length}`,
    `Sticker pixels: ${STICKER_PIXELS}`,
    `Bundle ID: ${BUNDLE_ID}`,
    `Extension bundle ID: ${EXTENSION_BUNDLE_ID}`,
    "Animated stickers: 0",
    "",
    "This build uses a real Messages app host plus a Swift MSMessagesAppViewController with MSStickerBrowserViewController, not a no-code sticker catalog."
  ].join("\n") + "\n");
}

function plist(values) {
  const body = Object.entries(values).map(([key, value]) => {
    if (value === true) return `\t<key>${key}</key>\n\t<true/>`;
    return `\t<key>${key}</key>\n\t<string>${escapeXml(value)}</string>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
</dict>
</plist>
`;
}

function isImage(file) {
  const result = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width", "-of", "csv=p=0", file], { encoding: "utf8" });
  return result.status === 0 && result.stdout.trim().length > 0 && statSync(file).size <= 500 * 1024;
}

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full) : [full];
  });
}

function uniqueSlug(name, seen) {
  const base = slugify(name);
  const hash = createHash("sha1").update(name).digest("hex").slice(0, 8);
  let slug = `${base}-${hash}`;
  while (seen.has(slug)) slug = `${base}-${hash}-${seen.size}`;
  seen.add(slug);
  return slug;
}

function slugify(value) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "sticker";
}

function labelFromName(value) {
  return value.replace(/[_+-]+/g, " ").replace(/\s+/g, " ").trim();
}

function assetInfo() {
  return { author: "xcode", version: 1 };
}

function pixelsFor(size, scale, index) {
  return Math.round(Number(size.split("x")[index]) * Number(scale.replace("x", "")));
}

function xcodeId(name) {
  return createHash("sha1").update(`coded:${PROJECT}:${name}`).digest("hex").slice(0, 24).toUpperCase();
}

function writeJson(file, value) {
  writeFile(file, JSON.stringify(value, null, 2) + "\n");
}

function writeFile(file, content) {
  mkdirp(path.dirname(file));
  writeFileSync(file, content);
}

function mkdirp(dir) {
  mkdirSync(dir, { recursive: true });
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || `${command} failed`);
  return result.stdout;
}

function assertTool(tool) {
  const result = spawnSync("/usr/bin/env", ["which", tool], { encoding: "utf8" });
  if (result.status !== 0) fail(`Missing tool: ${tool}`);
}

function escapeXml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
