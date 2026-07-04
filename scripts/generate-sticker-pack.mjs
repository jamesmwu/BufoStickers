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
const DEFAULT_ZIP = "/Users/jameswu/Desktop/bufos.zip";
const DEFAULT_PROJECT_NAME = "BufoStickers";
const DEFAULT_DISPLAY_NAME = "Bufo Stickers";
const DEFAULT_BUNDLE_ID = "com.jameswu.BufoStickers";
const DEFAULT_DEVELOPMENT_TEAM = "8DN686K877";
const DEFAULT_GRID_SIZE = "small";
const DEFAULT_TARGET_PIXELS = 300;
const DEFAULT_LIMIT = 120;
const MAX_STICKER_BYTES = 500 * 1024;

const GRID_PIXELS = {
  small: 300,
  regular: 408,
  large: 618
};

const IMAGE_EXTENSIONS = new Set([".jpeg", ".jpg", ".png"]);

const args = parseArgs(process.argv.slice(2));
const projectName = args.projectName ?? DEFAULT_PROJECT_NAME;
const displayName = args.displayName ?? DEFAULT_DISPLAY_NAME;
const bundleId = args.bundleId ?? DEFAULT_BUNDLE_ID;
const extensionBundleId = `${bundleId}.StickerPackExtension`;
const developmentTeam = args.developmentTeam ?? process.env.DEVELOPMENT_TEAM ?? DEFAULT_DEVELOPMENT_TEAM;
const gridSize = args.gridSize ?? DEFAULT_GRID_SIZE;
const targetPixels = Number(args.targetPixels ?? GRID_PIXELS[gridSize] ?? DEFAULT_TARGET_PIXELS);
const maxStickerBytes = Number(args.maxBytes ?? MAX_STICKER_BYTES);
const limit = Number(args.limit ?? DEFAULT_LIMIT);
const zipPath = path.resolve(expandHome(args.zip ?? DEFAULT_ZIP));

if (!GRID_PIXELS[gridSize] && !args.targetPixels) {
  fail(`Unknown grid size "${gridSize}". Use small, regular, large, or pass --target-pixels.`);
}

const rawDir = path.join(ROOT, "assets", "raw", "bufo");
const processedDir = path.join(ROOT, "assets", "processed");
const reportsDir = path.join(ROOT, "reports");
const projectDir = path.join(ROOT, projectName);
const xcodeprojDir = path.join(ROOT, `${projectName}.xcodeproj`);
const appDir = path.join(projectDir, projectName);
const extensionDir = path.join(projectDir, "StickerPackExtension");
const stickersCatalogDir = path.join(extensionDir, "Stickers.xcstickers");
const stickerPackDir = path.join(stickersCatalogDir, "Sticker Pack.stickerpack");
const iconSetDir = path.join(stickersCatalogDir, "iMessage App Icon.stickersiconset");

main();

function main() {
  if (args.cleanOnly) {
    cleanGenerated();
    return;
  }

  assertTool("ffmpeg");

  if (!existsSync(zipPath)) {
    fail(`ZIP not found: ${zipPath}`);
  }

  cleanGenerated();
  mkdirp(rawDir);
  mkdirp(processedDir);
  mkdirp(reportsDir);
  mkdirp(stickerPackDir);
  mkdirp(iconSetDir);
  mkdirp(appDir);
  mkdirp(extensionDir);

  extractZip(zipPath, rawDir);

  let sourceFiles = listFiles(rawDir)
    .filter((file) => IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase()))
    .sort((a, b) => a.localeCompare(b));

  if (limit) {
    sourceFiles = sourceFiles.slice(0, limit);
  }

  if (sourceFiles.length === 0) {
    fail(`No supported images found in ${zipPath}`);
  }

  const iconSource = chooseIconSource(sourceFiles);
  const stickers = [];
  const seenSlugs = new Set();
  const warnings = [];
  const skipped = [];
  const oversized = [];
  let staticCount = 0;
  let animatedCount = 0;

  console.log(`Importing ${sourceFiles.length} image files from ${zipPath}`);

  for (const [index, source] of sourceFiles.entries()) {
    const ext = path.extname(source).toLowerCase();
    const originalBase = path.basename(source, ext);
    const slug = uniqueSlug(originalBase, seenSlugs);
    const label = labelFromName(originalBase);
    const isAnimated = ext === ".gif";
    const outputExt = isAnimated ? ".gif" : ".png";
    const outputFile = `${slug}${outputExt}`;
    const stickerDir = path.join(stickerPackDir, `${slug}.sticker`);
    const processedPath = path.join(processedDir, outputFile);

    mkdirp(stickerDir);

    try {
      const result = isAnimated
        ? buildAnimatedSticker(source, processedPath)
        : buildStaticSticker(source, processedPath);

      const stickerPath = path.join(stickerDir, outputFile);
      copyFileSync(result.path, stickerPath);

      const stickerContents = {
        info: assetInfo(),
        properties: {
          "accessibility-label": label,
          filename: outputFile
        }
      };

      writeJson(path.join(stickerDir, "Contents.json"), stickerContents);
      stickers.push({ filename: `${slug}.sticker` });

      if (isAnimated) {
        animatedCount += 1;
      } else {
        staticCount += 1;
      }

      if (result.bytes > maxStickerBytes) {
        oversized.push({
          source: relative(source),
          output: relative(stickerPath),
          bytes: result.bytes
        });
      }
    } catch (error) {
      skipped.push({
        source: relative(source),
        reason: error.message
      });
      rmSync(stickerDir, { recursive: true, force: true });
    }

    if ((index + 1) % 50 === 0 || index + 1 === sourceFiles.length) {
      console.log(`Processed ${index + 1}/${sourceFiles.length}`);
    }
  }

  if (stickers.length === 0) {
    fail("No stickers were generated.");
  }

  writeJson(path.join(stickerPackDir, "Contents.json"), {
    stickers,
    info: assetInfo(),
    properties: {
      "grid-size": gridSize
    }
  });

  writeJson(path.join(stickersCatalogDir, "Contents.json"), {
    info: assetInfo()
  });

  generateIcons(iconSource);
  writeInfoPlists();
  writeXcodeProject();
  writeSummary({
    sourceZip: zipPath,
    sourceCount: sourceFiles.length,
    stickerCount: stickers.length,
    staticCount,
    animatedCount,
    skipped,
    oversized,
    warnings
  });

  console.log(`Generated ${projectName}.xcodeproj with ${stickers.length} stickers.`);
  console.log(`Summary: ${path.join(reportsDir, "build-summary.md")}`);
}

function cleanGenerated() {
  rmSync(rawDir, { recursive: true, force: true });
  rmSync(processedDir, { recursive: true, force: true });
  rmSync(reportsDir, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
  rmSync(xcodeprojDir, { recursive: true, force: true });
}

function extractZip(sourceZip, destinationDir) {
  if (commandExists("ditto")) {
    run("ditto", ["-x", "-k", sourceZip, destinationDir], { label: "extract ZIP with ditto" });
    return;
  }

  if (commandExists("bsdtar")) {
    run("bsdtar", ["-xf", sourceZip, "-C", destinationDir], { label: "extract ZIP with bsdtar" });
    return;
  }

  assertTool("unzip");
  run("unzip", ["-oq", sourceZip, "-d", destinationDir], { label: "extract ZIP with unzip" });
}

function buildStaticSticker(source, outputPath) {
  return buildWithCandidates(source, outputPath, ".png", candidateSizes(), (candidateOutput, size) => {
    const vf = [
      `scale=${size}:${size}:force_original_aspect_ratio=decrease:flags=lanczos`,
      `pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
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
      candidateOutput
    ], { label: `convert ${path.basename(source)}` });
  });
}

function buildAnimatedSticker(source, outputPath) {
  try {
    const result = buildWithCandidates(source, outputPath, ".gif", candidateSizes(), (candidateOutput, size) => {
      const filter = [
        `fps=15`,
        `scale=${size}:${size}:force_original_aspect_ratio=decrease:flags=lanczos`,
        `pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
        "split[s0][s1];[s0]palettegen=reserve_transparent=1:transparency_color=ffffff[p];[s1][p]paletteuse=alpha_threshold=128"
      ].join(",");

      run("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-i",
        source,
        "-filter_complex",
        filter,
        "-loop",
        "0",
        candidateOutput
      ], { label: `convert ${path.basename(source)}` });
    });

    if (result.bytes > maxStickerBytes) {
      return copyOriginalGifIfSmall(source, outputPath) ?? result;
    }

    return result;
  } catch (error) {
    return copyOriginalGifIfSmall(source, outputPath) ?? raise(error);
  }
}

function copyOriginalGifIfSmall(source, outputPath) {
  const bytes = statSync(source).size;

  if (bytes > maxStickerBytes) {
    return null;
  }

  copyFileSync(source, outputPath);
  return { path: outputPath, bytes, size: "original" };
}

function buildWithCandidates(source, outputPath, extension, sizes, producer) {
  const attempts = [];
  const base = path.join(os.tmpdir(), `${path.basename(outputPath, extension)}-${process.pid}`);

  for (const size of sizes) {
    const candidateOutput = `${base}-${size}${extension}`;
    rmSync(candidateOutput, { force: true });
    producer(candidateOutput, size);

    if (!existsSync(candidateOutput)) {
      throw new Error(`No output produced for ${path.basename(source)}`);
    }

    const bytes = statSync(candidateOutput).size;
    attempts.push({ path: candidateOutput, bytes, size });

    if (bytes <= maxStickerBytes) {
      copyFileSync(candidateOutput, outputPath);
      cleanupAttempts(attempts, outputPath);
      return { path: outputPath, bytes, size };
    }
  }

  const smallest = attempts.reduce((best, attempt) => {
    return !best || attempt.bytes < best.bytes ? attempt : best;
  }, null);

  copyFileSync(smallest.path, outputPath);
  cleanupAttempts(attempts, outputPath);
  return { path: outputPath, bytes: smallest.bytes, size: smallest.size };
}

function cleanupAttempts(attempts, keepPath) {
  for (const attempt of attempts) {
    if (path.resolve(attempt.path) !== path.resolve(keepPath)) {
      rmSync(attempt.path, { force: true });
    }
  }
}

function candidateSizes() {
  return uniqueNumbers([
    targetPixels,
    Math.round(targetPixels * 0.8),
    Math.round(targetPixels * 0.6),
    128
  ]).filter((size) => size > 0);
}

function generateIcons(iconSource) {
  const images = [];

  for (const spec of iconSpecs()) {
    const width = pixelsFor(spec.size, spec.scale, 0);
    const height = pixelsFor(spec.size, spec.scale, 1);
    const filename = iconFilename(spec);
    const outputPath = path.join(iconSetDir, filename);
    const fitWidth = Math.max(1, Math.round(width * 0.72));
    const fitHeight = Math.max(1, Math.round(height * 0.72));
    const filter = [
      `color=c=0xEAF4E5:s=${width}x${height}[bg]`,
      `[0:v]scale=${fitWidth}:${fitHeight}:force_original_aspect_ratio=decrease:flags=lanczos[fg]`,
      `[bg][fg]overlay=(W-w)/2:(H-h)/2:format=auto,format=rgb24`
    ].join(";");

    run("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-i",
      iconSource,
      "-filter_complex",
      filter,
      "-frames:v",
      "1",
      outputPath
    ], { label: `icon ${filename}` });

    images.push({ ...spec, filename });
  }

  writeJson(path.join(iconSetDir, "Contents.json"), {
    images,
    info: assetInfo()
  });
}

function iconSpecs() {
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

function writeInfoPlists() {
  writeFile(path.join(appDir, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleDevelopmentRegion</key>
\t<string>en</string>
\t<key>CFBundleDisplayName</key>
\t<string>${escapeXml(displayName)}</string>
\t<key>CFBundleExecutable</key>
\t<string>$(EXECUTABLE_NAME)</string>
\t<key>CFBundleIdentifier</key>
\t<string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
\t<key>CFBundleInfoDictionaryVersion</key>
\t<string>6.0</string>
\t<key>CFBundleName</key>
\t<string>$(PRODUCT_NAME)</string>
\t<key>CFBundlePackageType</key>
\t<string>APPL</string>
\t<key>CFBundleShortVersionString</key>
\t<string>1.0</string>
\t<key>CFBundleVersion</key>
\t<string>1</string>
\t<key>LSRequiresIPhoneOS</key>
\t<true/>
\t<key>NSStickerSharingLevel</key>
\t<string>OS</string>
\t<key>UILaunchStoryboardName</key>
\t<string>LaunchScreen</string>
\t<key>UISupportedInterfaceOrientations</key>
\t<array>
\t\t<string>UIInterfaceOrientationPortrait</string>
\t\t<string>UIInterfaceOrientationLandscapeLeft</string>
\t\t<string>UIInterfaceOrientationLandscapeRight</string>
\t</array>
\t<key>UISupportedInterfaceOrientations~ipad</key>
\t<array>
\t\t<string>UIInterfaceOrientationPortrait</string>
\t\t<string>UIInterfaceOrientationPortraitUpsideDown</string>
\t\t<string>UIInterfaceOrientationLandscapeLeft</string>
\t\t<string>UIInterfaceOrientationLandscapeRight</string>
\t</array>
</dict>
</plist>
`);

  writeFile(path.join(extensionDir, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleDevelopmentRegion</key>
\t<string>en</string>
\t<key>CFBundleDisplayName</key>
\t<string>${escapeXml(displayName)}</string>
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
\t<key>NSStickerSharingLevel</key>
\t<string>OS</string>
\t<key>NSExtension</key>
\t<dict>
\t\t<key>NSExtensionPointIdentifier</key>
\t\t<string>com.apple.message-payload-provider</string>
\t\t<key>NSExtensionPrincipalClass</key>
\t\t<string>StickerBrowserViewController</string>
\t</dict>
</dict>
</plist>
`);
}

function writeXcodeProject() {
  mkdirp(path.join(xcodeprojDir, "project.xcworkspace"));
  mkdirp(path.join(xcodeprojDir, "xcshareddata", "xcschemes"));

  writeFile(path.join(xcodeprojDir, "project.xcworkspace", "contents.xcworkspacedata"), `<?xml version="1.0" encoding="UTF-8"?>
<Workspace
   version = "1.0">
   <FileRef
      location = "self:">
   </FileRef>
</Workspace>
`);

  const ids = makeProjectIds();
  writeFile(path.join(xcodeprojDir, "project.pbxproj"), projectPbxproj(ids));
  writeFile(path.join(xcodeprojDir, "xcshareddata", "xcschemes", `${projectName}.xcscheme`), sharedScheme(ids));
}

function projectPbxproj(ids) {
  return `// !$*UTF8*$!
{
\tarchiveVersion = 1;
\tclasses = {
\t};
\tobjectVersion = 46;
\tobjects = {

/* Begin PBXBuildFile section */
\t\t${ids.embedBuildFile} /* StickerPackExtension.appex in Embed App Extensions */ = {isa = PBXBuildFile; fileRef = ${ids.extensionProductFileRef} /* StickerPackExtension.appex */; settings = {ATTRIBUTES = (RemoveHeadersOnCopy, ); }; };
\t\t${ids.stickersBuildFileExtension} /* Stickers.xcstickers in Resources */ = {isa = PBXBuildFile; fileRef = ${ids.stickersFileRef} /* Stickers.xcstickers */; };
\t\t${ids.stickersBuildFileApp} /* Stickers.xcstickers in Resources */ = {isa = PBXBuildFile; fileRef = ${ids.stickersFileRef} /* Stickers.xcstickers */; };
/* End PBXBuildFile section */

/* Begin PBXContainerItemProxy section */
\t\t${ids.containerProxy} /* PBXContainerItemProxy */ = {
\t\t\tisa = PBXContainerItemProxy;
\t\t\tcontainerPortal = ${ids.projectObject} /* Project object */;
\t\t\tproxyType = 1;
\t\t\tremoteGlobalIDString = ${ids.extensionTarget};
\t\t\tremoteInfo = StickerPackExtension;
\t\t};
/* End PBXContainerItemProxy section */

/* Begin PBXCopyFilesBuildPhase section */
\t\t${ids.embedPhase} /* Embed App Extensions */ = {
\t\t\tisa = PBXCopyFilesBuildPhase;
\t\t\tbuildActionMask = 2147483647;
\t\t\tdstPath = "";
\t\t\tdstSubfolderSpec = 13;
\t\t\tfiles = (
\t\t\t\t${ids.embedBuildFile} /* StickerPackExtension.appex in Embed App Extensions */,
\t\t\t);
\t\t\tname = "Embed App Extensions";
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t};
/* End PBXCopyFilesBuildPhase section */

/* Begin PBXFileReference section */
\t\t${ids.appProductFileRef} /* ${projectName}.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = ${projectName}.app; sourceTree = BUILT_PRODUCTS_DIR; };
\t\t${ids.extensionProductFileRef} /* StickerPackExtension.appex */ = {isa = PBXFileReference; explicitFileType = "wrapper.app-extension"; includeInIndex = 0; path = StickerPackExtension.appex; sourceTree = BUILT_PRODUCTS_DIR; };
\t\t${ids.stickersFileRef} /* Stickers.xcstickers */ = {isa = PBXFileReference; lastKnownFileType = folder.stickers; name = Stickers.xcstickers; path = ${projectName}/StickerPackExtension/Stickers.xcstickers; sourceTree = "<group>"; };
/* End PBXFileReference section */

/* Begin PBXGroup section */
\t\t${ids.mainGroup} = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\t${ids.stickersFileRef} /* Stickers.xcstickers */,
\t\t\t\t${ids.productsGroup} /* Products */,
\t\t\t);
\t\t\tsourceTree = "<group>";
\t\t};
\t\t${ids.productsGroup} /* Products */ = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\t${ids.appProductFileRef} /* ${projectName}.app */,
\t\t\t\t${ids.extensionProductFileRef} /* StickerPackExtension.appex */,
\t\t\t);
\t\t\tname = Products;
\t\t\tsourceTree = "<group>";
\t\t};
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
\t\t${ids.appTarget} /* ${projectName} */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildConfigurationList = ${ids.appConfigList} /* Build configuration list for PBXNativeTarget "${projectName}" */;
\t\t\tbuildPhases = (
\t\t\t\t${ids.appResourcesPhase} /* Resources */,
\t\t\t\t${ids.embedPhase} /* Embed App Extensions */,
\t\t\t);
\t\t\tbuildRules = (
\t\t\t);
\t\t\tdependencies = (
\t\t\t\t${ids.targetDependency} /* PBXTargetDependency */,
\t\t\t);
\t\t\tname = ${projectName};
\t\t\tproductName = ${projectName};
\t\t\tproductReference = ${ids.appProductFileRef} /* ${projectName}.app */;
\t\t\tproductType = "com.apple.product-type.application.messages";
\t\t};
\t\t${ids.extensionTarget} /* StickerPackExtension */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildConfigurationList = ${ids.extensionConfigList} /* Build configuration list for PBXNativeTarget "StickerPackExtension" */;
\t\t\tbuildPhases = (
\t\t\t\t${ids.extensionResourcesPhase} /* Resources */,
\t\t\t);
\t\t\tbuildRules = (
\t\t\t);
\t\t\tdependencies = (
\t\t\t);
\t\t\tname = StickerPackExtension;
\t\t\tproductName = StickerPackExtension;
\t\t\tproductReference = ${ids.extensionProductFileRef} /* StickerPackExtension.appex */;
\t\t\tproductType = "com.apple.product-type.app-extension.messages-sticker-pack";
\t\t};
/* End PBXNativeTarget section */

/* Begin PBXProject section */
\t\t${ids.projectObject} /* Project object */ = {
\t\t\tisa = PBXProject;
\t\t\tattributes = {
\t\t\t\tLastUpgradeCheck = 1600;
\t\t\t\tORGANIZATIONNAME = "James Wu";
\t\t\t\tTargetAttributes = {
\t\t\t\t\t${ids.appTarget} = {
\t\t\t\t\t\tCreatedOnToolsVersion = 16.0;
\t\t\t\t\t\tDevelopmentTeam = ${developmentTeam};
\t\t\t\t\t\tProvisioningStyle = Automatic;
\t\t\t\t\t};
\t\t\t\t\t${ids.extensionTarget} = {
\t\t\t\t\t\tCreatedOnToolsVersion = 16.0;
\t\t\t\t\t\tDevelopmentTeam = ${developmentTeam};
\t\t\t\t\t\tProvisioningStyle = Automatic;
\t\t\t\t\t};
\t\t\t\t};
\t\t\t};
\t\t\tbuildConfigurationList = ${ids.projectConfigList} /* Build configuration list for PBXProject "${projectName}" */;
\t\t\tcompatibilityVersion = "Xcode 3.2";
\t\t\tdevelopmentRegion = en;
\t\t\thasScannedForEncodings = 0;
\t\t\tknownRegions = (
\t\t\t\ten,
\t\t\t);
\t\t\tmainGroup = ${ids.mainGroup};
\t\t\tproductRefGroup = ${ids.productsGroup} /* Products */;
\t\t\tprojectDirPath = "";
\t\t\tprojectRoot = "";
\t\t\ttargets = (
\t\t\t\t${ids.appTarget} /* ${projectName} */,
\t\t\t\t${ids.extensionTarget} /* StickerPackExtension */,
\t\t\t);
\t\t};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
\t\t${ids.appResourcesPhase} /* Resources */ = {
\t\t\tisa = PBXResourcesBuildPhase;
\t\t\tbuildActionMask = 2147483647;
\t\t\tfiles = (
\t\t\t\t${ids.stickersBuildFileApp} /* Stickers.xcstickers in Resources */,
\t\t\t);
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t};
\t\t${ids.extensionResourcesPhase} /* Resources */ = {
\t\t\tisa = PBXResourcesBuildPhase;
\t\t\tbuildActionMask = 2147483647;
\t\t\tfiles = (
\t\t\t\t${ids.stickersBuildFileExtension} /* Stickers.xcstickers in Resources */,
\t\t\t);
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t};
/* End PBXResourcesBuildPhase section */

/* Begin PBXTargetDependency section */
\t\t${ids.targetDependency} /* PBXTargetDependency */ = {
\t\t\tisa = PBXTargetDependency;
\t\t\ttarget = ${ids.extensionTarget} /* StickerPackExtension */;
\t\t\ttargetProxy = ${ids.containerProxy} /* PBXContainerItemProxy */;
\t\t};
/* End PBXTargetDependency section */

/* Begin XCBuildConfiguration section */
\t\t${ids.projectDebugConfig} /* Debug */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tALWAYS_SEARCH_USER_PATHS = NO;
\t\t\t\tCLANG_ANALYZER_NONNULL = YES;
\t\t\t\tCLANG_CXX_LANGUAGE_STANDARD = "gnu++20";
\t\t\t\tCLANG_CXX_LIBRARY = "libc++";
\t\t\t\tCLANG_ENABLE_MODULES = YES;
\t\t\t\tCLANG_ENABLE_OBJC_ARC = YES;
\t\t\t\tCLANG_WARN_BOOL_CONVERSION = YES;
\t\t\t\tCLANG_WARN_CONSTANT_CONVERSION = YES;
\t\t\t\tCLANG_WARN_DIRECT_OBJC_ISA_USAGE = YES_ERROR;
\t\t\t\tCLANG_WARN_DOCUMENTATION_COMMENTS = YES;
\t\t\t\tCLANG_WARN_EMPTY_BODY = YES;
\t\t\t\tCLANG_WARN_ENUM_CONVERSION = YES;
\t\t\t\tCLANG_WARN_INFINITE_RECURSION = YES;
\t\t\t\tCLANG_WARN_INT_CONVERSION = YES;
\t\t\t\tCLANG_WARN_OBJC_ROOT_CLASS = YES_ERROR;
\t\t\t\tCLANG_WARN_QUOTED_INCLUDE_IN_FRAMEWORK_HEADER = YES;
\t\t\t\tCLANG_WARN_SUSPICIOUS_MOVE = YES;
\t\t\t\tCLANG_WARN_UNREACHABLE_CODE = YES;
\t\t\t\tCLANG_WARN__DUPLICATE_METHOD_MATCH = YES;
\t\t\t\tCOPY_PHASE_STRIP = NO;
\t\t\t\tDEBUG_INFORMATION_FORMAT = dwarf;
\t\t\t\tENABLE_STRICT_OBJC_MSGSEND = YES;
\t\t\t\tENABLE_TESTABILITY = YES;
\t\t\t\tGCC_C_LANGUAGE_STANDARD = gnu17;
\t\t\t\tGCC_DYNAMIC_NO_PIC = NO;
\t\t\t\tGCC_NO_COMMON_BLOCKS = YES;
\t\t\t\tGCC_OPTIMIZATION_LEVEL = 0;
\t\t\t\tGCC_PREPROCESSOR_DEFINITIONS = (
\t\t\t\t\t"DEBUG=1",
\t\t\t\t\t"$(inherited)",
\t\t\t\t);
\t\t\t\tGCC_WARN_64_TO_32_BIT_CONVERSION = YES;
\t\t\t\tGCC_WARN_ABOUT_RETURN_TYPE = YES_ERROR;
\t\t\t\tGCC_WARN_UNDECLARED_SELECTOR = YES;
\t\t\t\tGCC_WARN_UNINITIALIZED_AUTOS = YES_AGGRESSIVE;
\t\t\t\tGCC_WARN_UNUSED_FUNCTION = YES;
\t\t\t\tGCC_WARN_UNUSED_VARIABLE = YES;
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = 15.0;
\t\t\t\tMTL_ENABLE_DEBUG_INFO = INCLUDE_SOURCE;
\t\t\t\tONLY_ACTIVE_ARCH = YES;
\t\t\t\tSDKROOT = iphoneos;
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\t${ids.projectReleaseConfig} /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tALWAYS_SEARCH_USER_PATHS = NO;
\t\t\t\tCLANG_ANALYZER_NONNULL = YES;
\t\t\t\tCLANG_CXX_LANGUAGE_STANDARD = "gnu++20";
\t\t\t\tCLANG_CXX_LIBRARY = "libc++";
\t\t\t\tCLANG_ENABLE_MODULES = YES;
\t\t\t\tCLANG_ENABLE_OBJC_ARC = YES;
\t\t\t\tCLANG_WARN_BOOL_CONVERSION = YES;
\t\t\t\tCLANG_WARN_CONSTANT_CONVERSION = YES;
\t\t\t\tCLANG_WARN_DIRECT_OBJC_ISA_USAGE = YES_ERROR;
\t\t\t\tCLANG_WARN_DOCUMENTATION_COMMENTS = YES;
\t\t\t\tCLANG_WARN_EMPTY_BODY = YES;
\t\t\t\tCLANG_WARN_ENUM_CONVERSION = YES;
\t\t\t\tCLANG_WARN_INFINITE_RECURSION = YES;
\t\t\t\tCLANG_WARN_INT_CONVERSION = YES;
\t\t\t\tCLANG_WARN_OBJC_ROOT_CLASS = YES_ERROR;
\t\t\t\tCLANG_WARN_QUOTED_INCLUDE_IN_FRAMEWORK_HEADER = YES;
\t\t\t\tCLANG_WARN_SUSPICIOUS_MOVE = YES;
\t\t\t\tCLANG_WARN_UNREACHABLE_CODE = YES;
\t\t\t\tCLANG_WARN__DUPLICATE_METHOD_MATCH = YES;
\t\t\t\tCOPY_PHASE_STRIP = NO;
\t\t\t\tDEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";
\t\t\t\tENABLE_NS_ASSERTIONS = NO;
\t\t\t\tENABLE_STRICT_OBJC_MSGSEND = YES;
\t\t\t\tGCC_C_LANGUAGE_STANDARD = gnu17;
\t\t\t\tGCC_NO_COMMON_BLOCKS = YES;
\t\t\t\tGCC_WARN_64_TO_32_BIT_CONVERSION = YES;
\t\t\t\tGCC_WARN_ABOUT_RETURN_TYPE = YES_ERROR;
\t\t\t\tGCC_WARN_UNDECLARED_SELECTOR = YES;
\t\t\t\tGCC_WARN_UNINITIALIZED_AUTOS = YES_AGGRESSIVE;
\t\t\t\tGCC_WARN_UNUSED_FUNCTION = YES;
\t\t\t\tGCC_WARN_UNUSED_VARIABLE = YES;
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = 15.0;
\t\t\t\tMTL_ENABLE_DEBUG_INFO = NO;
\t\t\t\tSDKROOT = iphoneos;
\t\t\t\tVALIDATE_PRODUCT = YES;
\t\t\t};
\t\t\tname = Release;
\t\t};
\t\t${ids.extensionDebugConfig} /* Debug */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = "iMessage App Icon";
\t\t\t\tCODE_SIGN_STYLE = Automatic;
\t\t\t\tDEVELOPMENT_TEAM = ${developmentTeam};
\t\t\t\tINFOPLIST_FILE = ${projectName}/StickerPackExtension/Info.plist;
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = ${extensionBundleId};
\t\t\t\tINFOPLIST_KEY_NSStickerSharingLevel = OS;
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t\tSDKROOT = iphoneos;
\t\t\t\tSKIP_INSTALL = YES;
\t\t\t\tTARGETED_DEVICE_FAMILY = "1,2";
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\t${ids.extensionReleaseConfig} /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = "iMessage App Icon";
\t\t\t\tCODE_SIGN_STYLE = Automatic;
\t\t\t\tDEVELOPMENT_TEAM = ${developmentTeam};
\t\t\t\tINFOPLIST_FILE = ${projectName}/StickerPackExtension/Info.plist;
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = ${extensionBundleId};
\t\t\t\tINFOPLIST_KEY_NSStickerSharingLevel = OS;
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t\tSDKROOT = iphoneos;
\t\t\t\tSKIP_INSTALL = YES;
\t\t\t\tTARGETED_DEVICE_FAMILY = "1,2";
\t\t\t};
\t\t\tname = Release;
\t\t};
\t\t${ids.appDebugConfig} /* Debug */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = "iMessage App Icon";
\t\t\t\tCODE_SIGN_STYLE = Automatic;
\t\t\t\tDEVELOPMENT_TEAM = ${developmentTeam};
\t\t\t\tINFOPLIST_FILE = ${projectName}/${projectName}/Info.plist;
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = ${bundleId};
\t\t\t\tINFOPLIST_KEY_NSStickerSharingLevel = OS;
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t\tSDKROOT = iphoneos;
\t\t\t\tTARGETED_DEVICE_FAMILY = "1,2";
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\t${ids.appReleaseConfig} /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = "iMessage App Icon";
\t\t\t\tCODE_SIGN_STYLE = Automatic;
\t\t\t\tDEVELOPMENT_TEAM = ${developmentTeam};
\t\t\t\tINFOPLIST_FILE = ${projectName}/${projectName}/Info.plist;
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = ${bundleId};
\t\t\t\tINFOPLIST_KEY_NSStickerSharingLevel = OS;
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t\tSDKROOT = iphoneos;
\t\t\t\tTARGETED_DEVICE_FAMILY = "1,2";
\t\t\t};
\t\t\tname = Release;
\t\t};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
\t\t${ids.projectConfigList} /* Build configuration list for PBXProject "${projectName}" */ = {
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\t${ids.projectDebugConfig} /* Debug */,
\t\t\t\t${ids.projectReleaseConfig} /* Release */,
\t\t\t);
\t\t\tdefaultConfigurationIsVisible = 0;
\t\t\tdefaultConfigurationName = Release;
\t\t};
\t\t${ids.extensionConfigList} /* Build configuration list for PBXNativeTarget "StickerPackExtension" */ = {
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\t${ids.extensionDebugConfig} /* Debug */,
\t\t\t\t${ids.extensionReleaseConfig} /* Release */,
\t\t\t);
\t\t\tdefaultConfigurationIsVisible = 0;
\t\t\tdefaultConfigurationName = Release;
\t\t};
\t\t${ids.appConfigList} /* Build configuration list for PBXNativeTarget "${projectName}" */ = {
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\t${ids.appDebugConfig} /* Debug */,
\t\t\t\t${ids.appReleaseConfig} /* Release */,
\t\t\t);
\t\t\tdefaultConfigurationIsVisible = 0;
\t\t\tdefaultConfigurationName = Release;
\t\t};
/* End XCConfigurationList section */
\t};
\trootObject = ${ids.projectObject} /* Project object */;
}
`;
}

function sharedScheme(ids) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Scheme
   LastUpgradeVersion = "1600"
   wasCreatedForAppExtension = "YES"
   version = "2.0">
   <BuildAction
      parallelizeBuildables = "YES"
      buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "YES"
            buildForProfiling = "YES"
            buildForArchiving = "YES"
            buildForAnalyzing = "YES">
            <BuildableReference
               BuildableIdentifier = "primary"
               BlueprintIdentifier = "${ids.extensionTarget}"
               BuildableName = "StickerPackExtension.appex"
               BlueprintName = "StickerPackExtension"
               ReferencedContainer = "container:${projectName}.xcodeproj">
            </BuildableReference>
         </BuildActionEntry>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "YES"
            buildForProfiling = "YES"
            buildForArchiving = "YES"
            buildForAnalyzing = "YES">
            <BuildableReference
               BuildableIdentifier = "primary"
               BlueprintIdentifier = "${ids.appTarget}"
               BuildableName = "${projectName}.app"
               BlueprintName = "${projectName}"
               ReferencedContainer = "container:${projectName}.xcodeproj">
            </BuildableReference>
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      shouldUseLaunchSchemeArgsEnv = "YES">
      <Testables>
      </Testables>
      <MacroExpansion>
         <BuildableReference
            BuildableIdentifier = "primary"
            BlueprintIdentifier = "${ids.extensionTarget}"
            BuildableName = "StickerPackExtension.appex"
            BlueprintName = "StickerPackExtension"
            ReferencedContainer = "container:${projectName}.xcodeproj">
         </BuildableReference>
      </MacroExpansion>
   </TestAction>
   <LaunchAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = ""
      selectedLauncherIdentifier = "Xcode.IDEFoundation.Launcher.PosixSpawn"
      launchStyle = "0"
      useCustomWorkingDirectory = "NO"
      ignoresPersistentStateOnLaunch = "NO"
      debugDocumentVersioning = "YES"
      debugServiceExtension = "internal"
      allowLocationSimulation = "YES"
      launchAutomaticallySubstyle = "2">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
         <BuildableReference
            BuildableIdentifier = "primary"
            BlueprintIdentifier = "${ids.appTarget}"
            BuildableName = "${projectName}.app"
            BlueprintName = "${projectName}"
            ReferencedContainer = "container:${projectName}.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction
      buildConfiguration = "Release"
      shouldUseLaunchSchemeArgsEnv = "YES"
      savedToolIdentifier = ""
      useCustomWorkingDirectory = "NO"
      debugDocumentVersioning = "YES"
      launchAutomaticallySubstyle = "2">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
         <BuildableReference
            BuildableIdentifier = "primary"
            BlueprintIdentifier = "${ids.appTarget}"
            BuildableName = "${projectName}.app"
            BlueprintName = "${projectName}"
            ReferencedContainer = "container:${projectName}.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </ProfileAction>
   <AnalyzeAction
      buildConfiguration = "Debug">
   </AnalyzeAction>
   <ArchiveAction
      buildConfiguration = "Release"
      revealArchiveInOrganizer = "YES">
   </ArchiveAction>
</Scheme>
`;
}

function makeProjectIds() {
  const labels = [
    "appConfigList",
    "appDebugConfig",
    "appProductFileRef",
    "appReleaseConfig",
    "appResourcesPhase",
    "appTarget",
    "containerProxy",
    "embedBuildFile",
    "embedPhase",
    "extensionConfigList",
    "extensionDebugConfig",
    "extensionProductFileRef",
    "extensionReleaseConfig",
    "extensionResourcesPhase",
    "extensionTarget",
    "mainGroup",
    "productsGroup",
    "projectConfigList",
    "projectDebugConfig",
    "projectObject",
    "projectReleaseConfig",
    "stickersBuildFileApp",
    "stickersBuildFileExtension",
    "stickersFileRef",
    "targetDependency"
  ];

  return Object.fromEntries(labels.map((label) => [label, xcodeId(label)]));
}

function xcodeId(label) {
  return createHash("sha1")
    .update(`${projectName}:${label}`)
    .digest("hex")
    .slice(0, 24)
    .toUpperCase();
}

function writeSummary(summary) {
  const jsonPath = path.join(reportsDir, "build-summary.json");
  const mdPath = path.join(reportsDir, "build-summary.md");
  writeJson(jsonPath, {
    generatedAt: new Date().toISOString(),
    projectName,
    displayName,
    bundleId,
    extensionBundleId,
    gridSize,
    targetPixels,
    maxStickerBytes,
    ...summary
  });

  const lines = [
    "# Build Summary",
    "",
    `Generated at: ${new Date().toISOString()}`,
    "",
    `Source ZIP: ${summary.sourceZip}`,
    `Project: ${projectName}.xcodeproj`,
    `Bundle ID: ${bundleId}`,
    `Grid size: ${gridSize}`,
    `Target pixels: ${targetPixels}`,
    "",
    "## Counts",
    "",
    `- Source images: ${summary.sourceCount}`,
    `- Generated stickers: ${summary.stickerCount}`,
    `- Static stickers: ${summary.staticCount}`,
    `- Animated stickers: ${summary.animatedCount}`,
    `- Skipped: ${summary.skipped.length}`,
    `- Oversized after fallback compression: ${summary.oversized.length}`,
    ""
  ];

  if (summary.skipped.length > 0) {
    lines.push("## Skipped", "");
    for (const item of summary.skipped) {
      lines.push(`- ${item.source}: ${item.reason}`);
    }
    lines.push("");
  }

  if (summary.oversized.length > 0) {
    lines.push("## Oversized", "");
    lines.push("These exceeded the 500 KB target after fallback resizing. Xcode may reject them.");
    lines.push("");
    for (const item of summary.oversized) {
      lines.push(`- ${item.output}: ${formatBytes(item.bytes)} from ${item.source}`);
    }
    lines.push("");
  }

  writeFile(mdPath, `${lines.join("\n")}\n`);
}

function chooseIconSource(sourceFiles) {
  const preferred = sourceFiles.find((file) => path.basename(file).toLowerCase() === "bufo-bufo.png");
  if (preferred) {
    return preferred;
  }

  return sourceFiles.find((file) => path.extname(file).toLowerCase() === ".png") ?? sourceFiles[0];
}

function iconFilename(spec) {
  const platform = spec.platform ? `-${spec.platform}` : "";
  return `icon-${spec.idiom}${platform}-${spec.size.replace("x", "x")}-${spec.scale}.png`;
}

function pixelsFor(size, scale, index) {
  const multiplier = Number(scale.replace("x", ""));
  return Number(size.split("x")[index]) * multiplier;
}

function assetInfo() {
  return {
    version: 1,
    author: "xcode"
  };
}

function listFiles(dir) {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFiles(fullPath));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }

  return files;
}

function uniqueSlug(name, seen) {
  const base = slugify(name);
  const hash = createHash("sha1").update(name).digest("hex").slice(0, 8);
  let candidate = `${base}-${hash}`.slice(0, 100).replace(/-+$/, "");
  let counter = 2;

  while (seen.has(candidate)) {
    candidate = `${base.slice(0, 90)}-${hash}-${counter}`;
    counter += 1;
  }

  seen.add(candidate);
  return candidate;
}

function slugify(value) {
  const slug = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-+/g, "-");

  return slug || "sticker";
}

function labelFromName(name) {
  return name
    .replace(/\.[^.]+$/, "")
    .replace(/[_+-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseArgs(argv) {
  const parsed = {};

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      continue;
    }

    const [rawKey, inlineValue] = arg.slice(2).split("=", 2);
    const key = rawKey.replace(/-([a-z])/g, (_, char) => char.toUpperCase());

    if (inlineValue !== undefined) {
      parsed[key] = inlineValue;
      continue;
    }

    const next = argv[index + 1];
    if (!next || next.startsWith("--")) {
      parsed[key] = true;
    } else {
      parsed[key] = next;
      index += 1;
    }
  }

  return parsed;
}

function expandHome(value) {
  if (value === "~") {
    return os.homedir();
  }

  if (value.startsWith("~/")) {
    return path.join(os.homedir(), value.slice(2));
  }

  return value;
}

function assertTool(tool) {
  if (!commandExists(tool)) {
    fail(`Required tool not found on PATH: ${tool}`);
  }
}

function commandExists(tool) {
  const result = spawnSync("/usr/bin/env", ["which", tool], {
    encoding: "utf8"
  });

  return result.status === 0;
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: ROOT,
    encoding: "utf8"
  });

  if (result.status !== 0) {
    const label = options.label ? `${options.label}: ` : "";
    const stderr = result.stderr.trim();
    const stdout = result.stdout.trim();
    throw new Error(`${label}${stderr || stdout || `${command} failed`}`);
  }

  return result.stdout;
}

function writeJson(filePath, value) {
  writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function writeFile(filePath, content) {
  mkdirp(path.dirname(filePath));
  writeFileSync(filePath, content);
}

function mkdirp(dir) {
  mkdirSync(dir, { recursive: true });
}

function relative(filePath) {
  return path.relative(ROOT, filePath);
}

function uniqueNumbers(values) {
  return [...new Set(values.map((value) => Number(value)))];
}

function formatBytes(bytes) {
  return `${Math.round(bytes / 1024)} KB`;
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function raise(error) {
  throw error;
}
