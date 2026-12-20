import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  ensureAppPrivateTdesignPackage,
  resolveTdesignSourceIconPath,
  assertPathInside,
} from "./miniprogram-tdesign-package.mjs";
import {
  POLICY,
  WORKSPACE_ROOT,
  readOfflineAsset,
  sha256,
} from "./tdesign-offline-icons-model.mjs";

function assertUnlinkedPath(root, target) {
  assertPathInside(root, target, "offline icon target");
  let cursor = path.resolve(root);
  for (const part of path.relative(cursor, path.resolve(target)).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) {
      throw new Error(`offline icon target contains a link: ${cursor}`);
    }
  }
}

function generatedIconPath(workspaceRoot, appRoot, npmRoot) {
  const normal = path.join(appRoot, "miniprogram_npm");
  const selected = path.resolve(npmRoot || normal);
  const samePath = (left, right) =>
    process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
  if (!samePath(selected, normal)) {
    const dist = path.join(workspaceRoot, "dist");
    assertPathInside(dist, selected, "NpmRoot");
    if (samePath(selected, dist)) throw new Error("NpmRoot must be a child of dist");
  }
  const target = path.join(selected, "tdesign-miniprogram/icon/icon.wxss");
  assertUnlinkedPath(workspaceRoot, target);
  if (npmRoot && !fs.existsSync(target))
    throw new Error(`explicit NpmRoot is missing its TDesign icon: ${target}`);
  return target;
}

function inspectTarget(target, stylesheet) {
  if (!fs.existsSync(target)) return "missing";
  if (!fs.lstatSync(target).isFile())
    throw new Error(`icon target is not a regular file: ${target}`);
  const previous = fs.readFileSync(target);
  if (previous.equals(Buffer.from(stylesheet))) return "unchanged";
  const accepted = [POLICY.stylesheetSHA256, ...(POLICY.acceptedPreviousStylesheetSHA256 || [])];
  if (!accepted.includes(sha256(previous)))
    throw new Error(`unrecognized TDesign icon stylesheet; refusing to overwrite: ${target}`);
  return "updated";
}

function writeTarget(target, stylesheet) {
  // Replacing a private file also avoids changing pnpm's hard-linked store inode.
  const temp = path.join(path.dirname(target), `.weconq-icon-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, stylesheet, { encoding: "utf8", flag: "wx" });
    fs.renameSync(temp, target);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

export function enforceOfflineIcons({
  workspaceRoot = WORKSPACE_ROOT,
  apps = POLICY.apps,
  npmRoot,
  check = false,
  logger = console,
} = {}) {
  workspaceRoot = path.resolve(workspaceRoot);
  if (
    !Array.isArray(apps) ||
    !apps.length ||
    apps.some((app) => !POLICY.apps.includes(app)) ||
    new Set(apps).size !== apps.length
  ) {
    throw new Error("select a unique supported offline icon app");
  }
  if (npmRoot && apps.length !== 1) throw new Error("--npm-root requires exactly one --app");
  const { stylesheet } = readOfflineAsset({ workspaceRoot });
  const results = [];
  for (const app of apps) {
    const appRoot = path.join(workspaceRoot, "apps", `miniprogram-${app}`);
    const packageDir = path.join(appRoot, "node_modules/tdesign-miniprogram");
    assertUnlinkedPath(workspaceRoot, path.dirname(packageDir));
    const generatedTarget = generatedIconPath(workspaceRoot, appRoot, npmRoot);
    let sourceTarget;
    let source = "missing";
    if (fs.existsSync(packageDir)) {
      const realPackage = fs.realpathSync(packageDir);
      assertUnlinkedPath(realPackage, path.join(realPackage, "package.json"));
      const metadata = JSON.parse(fs.readFileSync(path.join(realPackage, "package.json"), "utf8"));
      if (metadata.name !== "tdesign-miniprogram" || metadata.version !== POLICY.tdesignVersion) {
        throw new Error(
          `unsupported TDesign dependency for ${app}; expected ${POLICY.tdesignVersion}`,
        );
      }
      sourceTarget = resolveTdesignSourceIconPath(realPackage);
      assertUnlinkedPath(realPackage, sourceTarget);
      source = inspectTarget(sourceTarget, stylesheet);
      if (source === "missing") throw new Error(`installed TDesign source icon is missing: ${app}`);
    }
    const generated = inspectTarget(generatedTarget, stylesheet);
    if (check) {
      if (source !== "unchanged" || (generated !== "missing" && generated !== "unchanged")) {
        throw new Error(`offline icon drift: ${app} source=${source} generated=${generated}`);
      }
    } else {
      if (sourceTarget) {
        ensureAppPrivateTdesignPackage({ appRoot });
        sourceTarget = resolveTdesignSourceIconPath(packageDir);
        assertUnlinkedPath(appRoot, sourceTarget);
        // Revalidate after isolating the installed package before any write.
        if (inspectTarget(sourceTarget, stylesheet) === "updated")
          writeTarget(sourceTarget, stylesheet);
      }
      if (generated === "updated") writeTarget(generatedTarget, stylesheet);
    }
    const result = { app, source, generated };
    results.push(result);
    logger.log(
      `[offline-icons] ${app} source=${source} generated=${generated}${check ? " checked" : ""}`,
    );
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = {};
  for (let index = 2; index < process.argv.length; index++) {
    const option = process.argv[index];
    if (option === "--check" && !options.check) options.check = true;
    else if (
      (option === "--app" || option === "--npm-root") &&
      process.argv[index + 1] &&
      !process.argv[index + 1].startsWith("--")
    ) {
      const key = option === "--app" ? "apps" : "npmRoot";
      if (options[key]) throw new Error(`duplicate ${option}`);
      const value = process.argv[++index];
      options[key] = key === "apps" ? [value] : value;
    } else
      throw new Error(
        "usage: node scripts/enforce-miniprogram-offline-icons.mjs [--check] [--app community|chaiquan|study|schedule|classops|xiangwan] [--npm-root path]",
      );
  }
  enforceOfflineIcons(options);
}
