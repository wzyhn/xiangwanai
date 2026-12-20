// 构建npm后的第二步:全量恢复被 DevTools 打包器拍扁的注册表依赖。
//
// DevTools「构建 npm」对多文件 npm 包(如 dayjs)只产出按 main 入口打包的
// 单文件 bundle,丢弃子路径文件(dayjs/locale/*)——而 tdesign 的语言包以
// `import "dayjs/locale/zh-cn"` 引用它们,静态分析不可达,永不进 bundle。
// tslib 虽当前幸存,同样按全量拷贝处理以防未来版本被拍扁。
//
// 标准构建顺序(缺一不可,详见 apps/miniprogram-xiangwan/README.md):
//   1. DevTools「构建 npm」
//   2. node scripts/sync-miniprogram-workspace-packages.mjs   (workspace 包)
//   3. node scripts/sync-miniprogram-registry-packages.mjs     (本脚本)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { enforceOfflineIcons } from "./enforce-miniprogram-offline-icons.mjs";
import { rebuildAppTdesignSource } from "./miniprogram-tdesign-package.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "..");

// 需要全量树的注册表依赖:tdesign 1.15.3 的运行时传递依赖,其自身
// package.json 不声明(dependencies 为空),必须由本应用直接依赖并全量拷贝。
const REGISTRY_PACKAGES = ["tslib", "dayjs"];

function copyPackageTree(appDir, packageName) {
  const source = path.join(appDir, "node_modules", packageName);
  const target = path.join(appDir, "miniprogram_npm", packageName);
  if (!fs.existsSync(source)) {
    console.warn(
      `[sync:registry] ${packageName} 不在 ${path.relative(workspaceRoot, appDir)}/node_modules,跳过`,
    );
    return false;
  }
  const realApp = fs.realpathSync(appDir);
  const npmRoot = path.join(realApp, "miniprogram_npm");
  fs.mkdirSync(npmRoot, { recursive: true });
  const realNpmRoot = fs.realpathSync(npmRoot);
  const relative = path.relative(realApp, realNpmRoot);
  if (
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    !REGISTRY_PACKAGES.includes(packageName)
  )
    throw new Error("registry package output escapes the selected app");
  if (fs.existsSync(target)) {
    const relativeTarget = path.relative(realNpmRoot, fs.realpathSync(target));
    if (
      fs.lstatSync(target).isSymbolicLink() ||
      relativeTarget.startsWith("..") ||
      path.isAbsolute(relativeTarget)
    )
      throw new Error("registry package target must be a directory within the selected app");
  }
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, {
    recursive: true,
    dereference: true,
    filter: (entry) => !entry.includes(`${packageName}${path.sep}node_modules`),
  });
  // DevTools resolves bare npm imports through index.js. Keep the full tree
  // for dayjs/locale while restoring the entry removed with its npm bundle.
  const manifest = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8"));
  if (!fs.existsSync(path.join(target, "index.js"))) {
    const main = manifest.main;
    if (!main || !fs.existsSync(path.join(target, main))) {
      throw new Error(`[sync:registry] ${packageName} has no runtime entry`);
    }
    fs.writeFileSync(
      path.join(target, "index.js"),
      `module.exports = require(${JSON.stringify(`./${main}`)});\n`,
    );
  }
  return true;
}

const SUPPORTED_APPS = ["xiangwan"];

export function syncRegistryPackages({
  apps = SUPPORTED_APPS,
  buildTdesignSource = false,
} = {}) {
  if (buildTdesignSource && apps.length !== 1)
    throw new Error("TDesign source preparation requires exactly one selected app");
  let touched = 0;
  for (const app of apps) {
    if (!SUPPORTED_APPS.includes(app))
      throw new Error("unsupported registry package app");
    const appDir = path.join(workspaceRoot, "apps", "miniprogram-" + app);
    if (buildTdesignSource) rebuildAppTdesignSource({ appRoot: appDir });
    for (const packageName of REGISTRY_PACKAGES) {
      if (copyPackageTree(appDir, packageName)) {
        touched += 1;
        console.log(
          `[sync:registry] ${path.relative(workspaceRoot, appDir)} <- ${packageName} (full tree)`,
        );
      }
    }
  }
  console.log(`[sync:registry] restored ${touched} package(s)`);
  if (apps.length) enforceOfflineIcons({ apps });
  return touched;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 0) syncRegistryPackages();
  else if (
    args[0] === "--app" &&
    (args.length === 2 || (args.length === 3 && args[2] === "--build-tdesign-source"))
  )
    syncRegistryPackages({ apps: [args[1]], buildTdesignSource: args.length === 3 });
  else
    throw new Error(
      "usage: node scripts/sync-miniprogram-registry-packages.mjs [--app xiangwan [--build-tdesign-source]]",
    );
}
