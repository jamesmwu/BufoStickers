#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE = path.join(ROOT, "references", "ios-sticker-pack", "template", "App");
const ZIP = "/Users/jameswu/Desktop/bufos.zip";
const PROJECT = "BufoStickers";
const DISPLAY_NAME = "Bufo Stickers";
const IDENTIFIER_PREFIX = "com.jameswu";
const BUNDLE_ID = `${IDENTIFIER_PREFIX}.${PROJECT}`;
const DEVELOPMENT_TEAM = process.env.DEVELOPMENT_TEAM ?? "8DN686K877";
const LIMIT = Number(process.argv.find((arg) => arg.startsWith("--limit="))?.split("=")[1] ?? 120);
const STICKER_PIXELS = 408;

const rawDir = path.join(ROOT, "assets", "raw", "bufo");
const reportsDir = path.join(ROOT, "reports");
const hostDir = path.join(ROOT, PROJECT);
const projectFile = path.join(ROOT, `${PROJECT}.xcodeproj`);
const extensionDir = path.join(ROOT, "StickerPackExtension");
const catalogDir = path.join(extensionDir, "Stickers.xcstickers");
const stickerPackDir = path.join(catalogDir, "Sticker Pack.stickerpack");
const iconSetDir = path.join(catalogDir, "iMessage App Icon.stickersiconset");

main();

function main() {
  for (const tool of ["ditto", "ffmpeg", "ffprobe"]) assertTool(tool);
  if (!existsSync(TEMPLATE)) fail(`Missing template: ${TEMPLATE}`);
  if (!existsSync(ZIP)) fail(`Missing ZIP: ${ZIP}`);

  rmSync(hostDir, { recursive: true, force: true });
  rmSync(projectFile, { recursive: true, force: true });
  rmSync(extensionDir, { recursive: true, force: true });
  mkdirp(reportsDir);
  mkdirp(rawDir);

  cpSync(TEMPLATE, ROOT, { recursive: true });
  rename(path.join(ROOT, "__APP_NAME__"), hostDir);
  rename(path.join(ROOT, "__APP_NAME__.xcodeproj"), projectFile);

  renderTemplateFiles();
  patchTemplateForCurrentXcode();

  if (readdirSync(rawDir).length === 0) {
    run("ditto", ["-x", "-k", ZIP, rawDir]);
  }

  const sourceFiles = listFiles(rawDir)
    .filter((file) => [".png", ".jpg", ".jpeg"].includes(path.extname(file).toLowerCase()))
    .filter((file) => isImage(file))
    .sort((a, b) => scoreName(path.basename(a)) - scoreName(path.basename(b)) || a.localeCompare(b))
    .slice(0, LIMIT);

  if (sourceFiles.length === 0) fail("No source images found.");

  rmSync(stickerPackDir, { recursive: true, force: true });
  mkdirp(stickerPackDir);

  const seen = new Set();
  const stickers = [];

  for (const source of sourceFiles) {
    const base = path.basename(source, path.extname(source));
    const slug = uniqueSlug(base, seen);
    const stickerDir = path.join(stickerPackDir, `${slug}.sticker`);
    const file = `${slug}.png`;
    mkdirp(stickerDir);
    convertStatic(source, path.join(stickerDir, file));
    writeJson(path.join(stickerDir, "Contents.json"), {
      info: assetInfo(),
      properties: {
        "accessibility-label": labelFromName(base),
        filename: file
      }
    });
    stickers.push({ filename: `${slug}.sticker` });
  }

  writeJson(path.join(stickerPackDir, "Contents.json"), {
    stickers,
    info: assetInfo(),
    properties: { "grid-size": "regular" }
  });

  writeJson(path.join(catalogDir, "Contents.json"), { info: assetInfo() });
  generateIcons(sourceFiles[0]);
  writeSummary(stickers.length);

  console.log(`Copied remixz template and injected ${stickers.length} Bufo stickers.`);
}

function renderTemplateFiles() {
  const replacements = new Map([
    ["{{ bundleName }}", PROJECT],
    ["{{ displayName }}", DISPLAY_NAME],
    ["{{ identifier }}", IDENTIFIER_PREFIX],
    ["__TEAM__", DEVELOPMENT_TEAM]
  ]);

  for (const file of [
    path.join(hostDir, "Info.plist"),
    path.join(extensionDir, "Info.plist"),
    path.join(projectFile, "project.pbxproj"),
    path.join(projectFile, "project.xcworkspace", "contents.xcworkspacedata")
  ]) {
    let text = readFileSync(file, "utf8");
    for (const [from, to] of replacements) {
      text = text.split(from).join(to);
    }
    writeFileSync(file, text);
  }
}

function patchTemplateForCurrentXcode() {
  const appInfo = path.join(hostDir, "Info.plist");
  let appPlist = readFileSync(appInfo, "utf8");
  appPlist = appPlist
    .replace("<string>armv7</string>", "<string>arm64</string>")
    .replace("</dict>\n</plist>", "\t<key>NSStickerSharingLevel</key>\n\t<string>OS</string>\n</dict>\n</plist>");
  writeFileSync(appInfo, appPlist);

  const extInfo = path.join(extensionDir, "Info.plist");
  let extPlist = readFileSync(extInfo, "utf8");
  extPlist = extPlist.replace("</dict>\n</plist>", "\t<key>NSStickerSharingLevel</key>\n\t<string>OS</string>\n</dict>\n</plist>");
  writeFileSync(extInfo, extPlist);

  const pbxPath = path.join(projectFile, "project.pbxproj");
  let pbx = readFileSync(pbxPath, "utf8");
  pbx = pbx
    .replaceAll("IPHONEOS_DEPLOYMENT_TARGET = 10.0;", "IPHONEOS_DEPLOYMENT_TARGET = 15.0;")
    .replaceAll("DEVELOPMENT_TEAM = 8DN686K877;", "CODE_SIGN_STYLE = Automatic;\n\t\t\t\tDEVELOPMENT_TEAM = 8DN686K877;")
    .replaceAll("PRODUCT_NAME = \"$(TARGET_NAME)\";", "PRODUCT_NAME = \"$(TARGET_NAME)\";\n\t\t\t\tSDKROOT = iphoneos;")
    .replaceAll("TARGETED_DEVICE_FAMILY = \"1,2\";", "TARGETED_DEVICE_FAMILY = \"1,2\";\n\t\t\t\tINFOPLIST_KEY_NSStickerSharingLevel = OS;")
    .replaceAll("SKIP_INSTALL = YES;", "SKIP_INSTALL = YES;\n\t\t\t\tINFOPLIST_KEY_NSStickerSharingLevel = OS;");
  writeFileSync(pbxPath, pbx);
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

function generateIcons(iconSource) {
  const images = iconSpecs().map((spec) => {
    const width = pixelsFor(spec.size, spec.scale, 0);
    const height = pixelsFor(spec.size, spec.scale, 1);
    const platform = spec.platform ? `-${spec.platform}` : "";
    const filename = `icon-${spec.idiom}${platform}-${spec.size}-${spec.scale}.png`;
    const output = path.join(iconSetDir, filename);
    const filter = [
      `color=c=0xEAF4E5:s=${width}x${height}[bg]`,
      `[0:v]scale=${Math.round(width * 0.72)}:${Math.round(height * 0.72)}:force_original_aspect_ratio=decrease:flags=lanczos[fg]`,
      "[bg][fg]overlay=(W-w)/2:(H-h)/2:format=auto,format=rgb24"
    ].join(";");
    run("ffmpeg", ["-y", "-v", "error", "-i", iconSource, "-filter_complex", filter, "-frames:v", "1", output]);
    return { ...spec, filename };
  });

  writeJson(path.join(iconSetDir, "Contents.json"), { images, info: assetInfo() });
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

function writeSummary(count) {
  writeFileSync(path.join(reportsDir, "remixz-template-summary.md"), [
    "# Remixz Template Build",
    "",
    `Template: ${TEMPLATE}`,
    `Bundle ID: ${BUNDLE_ID}`,
    `Sticker count: ${count}`,
    `Sticker pixels: ${STICKER_PIXELS}`,
    "Layout: StickerPackExtension/Stickers.xcstickers copied from remixz/ios-sticker-pack"
  ].join("\n") + "\n");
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

function rename(from, to) {
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  rmSync(from, { recursive: true, force: true });
}

function writeJson(file, value) {
  mkdirp(path.dirname(file));
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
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

function fail(message) {
  console.error(message);
  process.exit(1);
}
