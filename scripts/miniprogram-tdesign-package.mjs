import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

function comparablePath(value) {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isPathInside(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

function assertPathInside(root, candidate, label) {
  if (!isPathInside(root, candidate)) {
    throw new Error(`${label} escapes app node_modules: ${candidate}`);
  }
}

function resolveTdesignSourceIconPath(packageDir) {
  const manifestPath = path.join(packageDir, "package.json");
  let miniprogramDir = "miniprogram_dist";
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (typeof manifest.miniprogram === "string" && manifest.miniprogram.trim()) {
      miniprogramDir = manifest.miniprogram.trim();
    }
  }
  if (path.isAbsolute(miniprogramDir)) {
    throw new Error(`TDesign package miniprogram path must be relative: ${miniprogramDir}`);
  }
  const sourceRoot = path.resolve(packageDir, miniprogramDir);
  assertPathInside(packageDir, sourceRoot, "TDesign miniprogram source");
  const iconPath = path.resolve(sourceRoot, "icon", "icon.wxss");
  assertPathInside(packageDir, iconPath, "TDesign source icon");
  return iconPath;
}

function removeDirectoryLink(linkPath) {
  const current = fs.lstatSync(linkPath);
  if (!current.isSymbolicLink()) {
    throw new Error(`refused to remove non-link dependency path: ${linkPath}`);
  }
  try {
    fs.unlinkSync(linkPath);
  } catch (error) {
    // Windows directory junctions can require rmdir even though lstat reports
    // them as symbolic links. Re-check immediately before the narrow fallback.
    if (!fs.existsSync(linkPath) || !fs.lstatSync(linkPath).isSymbolicLink()) {
      throw error;
    }
    fs.rmdirSync(linkPath);
  }
}

function ensureAppPrivateTdesignPackage({ appRoot } = {}) {
  if (!appRoot) throw new Error("appRoot is required for TDesign isolation");
  const resolvedAppRoot = path.resolve(appRoot);
  const nodeModulesRoot = path.resolve(resolvedAppRoot, "node_modules");
  const packageDir = path.resolve(nodeModulesRoot, "tdesign-miniprogram");
  assertPathInside(resolvedAppRoot, nodeModulesRoot, "node_modules root");
  assertPathInside(nodeModulesRoot, packageDir, "TDesign package");

  if (!fs.existsSync(packageDir)) {
    return { status: "missing", packageDir };
  }

  const packageStat = fs.lstatSync(packageDir);
  const realPackageDir = fs.realpathSync(packageDir);
  if (isPathInside(nodeModulesRoot, realPackageDir)) {
    return {
      status: packageStat.isSymbolicLink() ? "private-link" : "private",
      packageDir,
      realPackageDir,
    };
  }
  if (!packageStat.isSymbolicLink()) {
    throw new Error(`refused to patch external non-link TDesign package: ${realPackageDir}`);
  }

  const realIconPath = resolveTdesignSourceIconPath(realPackageDir);
  if (!fs.existsSync(realIconPath) || !fs.statSync(realIconPath).isFile()) {
    return { status: "missing-icon", packageDir, realPackageDir };
  }

  const privateTempDir = path.resolve(
    nodeModulesRoot,
    `tdesign-miniprogram.__weconq_private_${process.pid}_${randomUUID()}`,
  );
  assertPathInside(nodeModulesRoot, privateTempDir, "private TDesign staging directory");
  if (fs.existsSync(privateTempDir)) {
    throw new Error(`private TDesign staging directory already exists: ${privateTempDir}`);
  }

  let linkRemoved = false;
  try {
    fs.cpSync(realPackageDir, privateTempDir, {
      recursive: true,
      dereference: true,
      errorOnExist: true,
      force: false,
    });
    const privateIconPath = resolveTdesignSourceIconPath(privateTempDir);
    if (!fs.existsSync(privateIconPath) || !fs.statSync(privateIconPath).isFile()) {
      throw new Error("private TDesign copy is missing icon/icon.wxss");
    }

    // Revalidate the link and its destination after the copy to avoid replacing
    // a path that changed underneath this process.
    if (
      !fs.lstatSync(packageDir).isSymbolicLink() ||
      comparablePath(fs.realpathSync(packageDir)) !== comparablePath(realPackageDir)
    ) {
      throw new Error("TDesign dependency link changed during private copy");
    }
    removeDirectoryLink(packageDir);
    linkRemoved = true;
    try {
      // Same parent/volume, so rename is atomic on supported local filesystems.
      fs.renameSync(privateTempDir, packageDir);
      linkRemoved = false;
    } catch (error) {
      try {
        fs.symlinkSync(
          realPackageDir,
          packageDir,
          process.platform === "win32" ? "junction" : "dir",
        );
        linkRemoved = false;
      } catch (restoreError) {
        throw new AggregateError(
          [error, restoreError],
          "failed to install private TDesign copy and restore the original link",
        );
      }
      throw error;
    }
  } finally {
    if (fs.existsSync(privateTempDir)) {
      assertPathInside(nodeModulesRoot, privateTempDir, "private TDesign cleanup directory");
      fs.rmSync(privateTempDir, { recursive: true, force: true });
    }
  }

  if (linkRemoved || fs.lstatSync(packageDir).isSymbolicLink()) {
    throw new Error("failed to establish a private app TDesign package");
  }
  const finalRealPath = fs.realpathSync(packageDir);
  if (!isPathInside(nodeModulesRoot, finalRealPath)) {
    throw new Error(`private TDesign package resolved outside app: ${finalRealPath}`);
  }
  return {
    status: "isolated",
    packageDir,
    previousRealPackageDir: realPackageDir,
    realPackageDir: finalRealPath,
  };
}

// Headless test preparation uses the official source layout, including embedded
// npm modules. This only rebuilds disposable output; DevTools still owns release
// compilation, and the installed dependency is read-only here.
function rebuildAppTdesignSource({ appRoot } = {}) {
  if (!appRoot) throw new Error("appRoot is required for TDesign source preparation");
  const app = fs.realpathSync(path.resolve(appRoot));
  const declared = JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8"));
  const pinned = declared.dependencies?.["tdesign-miniprogram"];
  const packageDir = fs.realpathSync(path.join(app, "node_modules", "tdesign-miniprogram"));
  const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8"));
  if (
    !/^\d+\.\d+\.\d+$/.test(pinned || "") ||
    manifest.name !== "tdesign-miniprogram" ||
    manifest.version !== pinned
  )
    throw new Error("TDesign source preparation requires the app's exact pinned version");
  const source = path.dirname(path.dirname(resolveTdesignSourceIconPath(packageDir)));
  assertPathInside(packageDir, fs.realpathSync(source), "TDesign miniprogram source");
  for (let cursor = source; cursor !== packageDir; cursor = path.dirname(cursor)) {
    if (fs.lstatSync(cursor).isSymbolicLink())
      throw new Error(`TDesign source/output contains a link: ${cursor}`);
  }
  const assertUnlinkedTree = (directory) => {
    if (fs.lstatSync(directory).isSymbolicLink())
      throw new Error(`TDesign source/output contains a link: ${directory}`);
    if (!fs.statSync(directory).isDirectory())
      throw new Error(`TDesign source/output must be a directory: ${directory}`);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`TDesign source/output contains a link: ${file}`);
      if (entry.isDirectory()) assertUnlinkedTree(file);
    }
  };
  assertUnlinkedTree(source);
  const license = path.join(packageDir, "LICENSE");
  if (!fs.lstatSync(license).isFile() || fs.lstatSync(license).isSymbolicLink())
    throw new Error("TDesign source license is missing or linked");
  const npmRoot = path.join(app, "miniprogram_npm");
  if (fs.existsSync(npmRoot)) {
    if (fs.lstatSync(npmRoot).isSymbolicLink())
      throw new Error("generated npm root contains a link");
    assertPathInside(app, fs.realpathSync(npmRoot), "generated npm root");
  }
  const target = path.join(npmRoot, "tdesign-miniprogram");
  assertPathInside(app, target, "generated TDesign output");
  if (fs.existsSync(target)) {
    assertUnlinkedTree(target);
    assertPathInside(app, fs.realpathSync(target), "generated TDesign output");
  }
  fs.mkdirSync(npmRoot, { recursive: true });
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, { recursive: true, dereference: false });
  fs.copyFileSync(license, path.join(target, "LICENSE"));
  return target;
}

export {
  ensureAppPrivateTdesignPackage,
  resolveTdesignSourceIconPath,
  assertPathInside,
  rebuildAppTdesignSource,
};
