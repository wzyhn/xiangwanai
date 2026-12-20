import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

export const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ASSET_ROOT = path.join(WORKSPACE_ROOT, "scripts/assets/tdesign-icons-0.4.2");
export const POLICY = JSON.parse(fs.readFileSync(path.join(ASSET_ROOT, "policy.json"), "utf8"));
const aliases = new Map(Object.entries(POLICY.aliases));
export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

export function readUpstream() {
  const source = fs.readFileSync(path.join(ASSET_ROOT, "upstream.wxss"));
  if (sha256(source) !== POLICY.stylesheetSHA256)
    throw new Error("upstream icon stylesheet digest mismatch");
  const names = new Map(
    [
      ...source
        .toString("utf8")
        .matchAll(/\.t-icon-([a-z0-9-]+):before\{content:'\\([A-Fa-f0-9]+)';\}/g),
    ].map((match) => [match[1], Number.parseInt(match[2], 16)]),
  );
  if (names.size !== 2350) throw new Error("unexpected upstream icon map");
  for (const [alias, target] of Object.entries(POLICY.aliases)) {
    if (names.has(alias) || !names.has(target)) throw new Error(`invalid icon alias: ${alias}`);
  }
  return { source: source.toString("utf8"), names };
}

const EXCLUDE = new Set([
  "node_modules",
  "miniprogram_npm",
  "docs",
  "dist",
  "web-preview",
  "scripts",
  "cmd",
  "__tests__",
]);
function sourceFiles(root, found = []) {
  if (!fs.existsSync(root)) return found;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (EXCLUDE.has(entry.name) || entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) sourceFiles(target, found);
    else if (/\.(?:js|json|wxml|wxs)$/.test(entry.name) && !/\.test\./.test(entry.name))
      found.push(target);
  }
  return found;
}

// Used to review the frozen literal inventory when upgrading TDesign. Ordinary
// generation uses the committed inventory, regardless of dependency installation.
export function collectDependencyNames(packageDir) {
  const metadata = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8"));
  if (metadata.name !== "tdesign-miniprogram" || metadata.version !== POLICY.tdesignVersion) {
    throw new Error(`dependency inventory requires TDesign ${POLICY.tdesignVersion}`);
  }
  const root = path.join(packageDir, "miniprogram_dist");
  if (!fs.existsSync(path.join(root, "icon/icon.wxss")))
    throw new Error("dependency inventory source is incomplete");
  const { names } = readUpstream();
  const result = new Set();
  for (const file of sourceFiles(root)) {
    for (const match of fs.readFileSync(file, "utf8").matchAll(/["'`]([a-z][a-z0-9-]+)["'`]/g)) {
      if (names.has(match[1])) result.add(match[1]);
    }
  }
  return [...result].sort();
}

// Conservative literal inventory, supplemented by reviewed computed names.
// It is deliberately broader than a component reachability analysis. Unknown
// static t-icon names are checked before filtering by the upstream dictionary.
export function collectRequiredNames(workspaceRoot = WORKSPACE_ROOT) {
  const { names } = readUpstream();
  const required = new Set([
    ...POLICY.baselineNames,
    ...POLICY.dependencyNames,
    ...POLICY.dynamicNames,
    ...Object.values(POLICY.aliases),
  ]);
  const roots = POLICY.apps.map((app) => path.join(workspaceRoot, "apps", `miniprogram-${app}`));
  roots.push(path.join(workspaceRoot, "packages"));
  for (const root of roots) {
    for (const file of sourceFiles(root)) {
      const source = fs.readFileSync(file, "utf8");
      for (const match of source.matchAll(/["'`]([a-z][a-z0-9-]+)["'`]/g)) {
        if (names.has(match[1])) required.add(match[1]);
        if (aliases.has(match[1])) required.add(aliases.get(match[1]));
      }
      for (const tag of source.matchAll(/<t-icon\b[^>]*>/g)) {
        const name = /\bname\s*=\s*(["'])(.*?)\1/.exec(tag[0])?.[2];
        const prefix = /\bprefix\s*=\s*(["'])(.*?)\1/.exec(tag[0])?.[2];
        if (prefix && prefix !== "t-icon") continue;
        if (!name || name.includes("{{") || name.includes("/") || /^data:/.test(name)) continue;
        if (!names.has(name) && !aliases.has(name)) {
          throw new Error(`unknown static t-icon ${name}: ${path.relative(workspaceRoot, file)}`);
        }
        required.add(aliases.get(name) || name);
      }
    }
  }
  return [...required].sort().map((name) => {
    if (!names.has(name)) throw new Error(`unknown computed icon: ${name}`);
    return { name, codepoint: names.get(name) };
  });
}

export function readOfflineAsset({ workspaceRoot = WORKSPACE_ROOT, verifyUsage = true } = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ASSET_ROOT, "manifest.json"), "utf8"));
  const stylesheet = fs.readFileSync(path.join(ASSET_ROOT, "offline.wxss"), "utf8");
  if (
    sha256(stylesheet) !== manifest.stylesheetSHA256 ||
    manifest.sourceFontSHA256 !== POLICY.fontSHA256 ||
    manifest.sourceStylesheetSHA256 !== POLICY.stylesheetSHA256 ||
    manifest.tdesignVersion !== POLICY.tdesignVersion ||
    manifest.iconVersion !== POLICY.iconVersion ||
    JSON.stringify(manifest.aliases) !== JSON.stringify(POLICY.aliases) ||
    manifest.policySHA256 !== sha256(fs.readFileSync(path.join(ASSET_ROOT, "policy.json")))
  ) {
    throw new Error("offline icon asset digest/version mismatch");
  }
  const font = /url\('data:font\/woff;base64,([A-Za-z0-9+/=]+)'\)/.exec(stylesheet);
  if (!font || sha256(Buffer.from(font[1], "base64")) !== manifest.subsetFontSHA256)
    throw new Error("offline font payload mismatch");
  const withoutFont = stylesheet.replace(font[0], "");
  if (
    /\burl\s*\(/i.test(withoutFont) ||
    /https?:\/\//i.test(withoutFont.replace(/\/\*[\s\S]*?\*\//g, ""))
  ) {
    throw new Error("offline icon asset has another URL dependency");
  }
  if (verifyUsage) {
    const available = new Map(manifest.icons.map((icon) => [icon.name, icon.codepoint]));
    for (const icon of collectRequiredNames(workspaceRoot)) {
      if (available.get(icon.name) !== icon.codepoint)
        throw new Error(
          `offline subset missing ${icon.name}; regenerate with scripts/build-tdesign-offline-font.py --write`,
        );
    }
  }
  return { manifest, stylesheet };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3 || process.argv[2] !== "--inventory")
    throw new Error("usage: node scripts/tdesign-offline-icons-model.mjs --inventory");
  process.stdout.write(JSON.stringify(collectRequiredNames()) + "\n");
}
