import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { enforceOfflineIcons } from "./enforce-miniprogram-offline-icons.mjs";
import { rebuildAppTdesignSource } from "./miniprogram-tdesign-package.mjs";
import {
  ASSET_ROOT,
  POLICY,
  collectRequiredNames,
  collectDependencyNames,
  WORKSPACE_ROOT,
  readOfflineAsset,
  readUpstream,
  sha256,
} from "./tdesign-offline-icons-model.mjs";

const upstream = fs.readFileSync(path.join(ASSET_ROOT, "upstream.wxss"), "utf8");
const { stylesheet, manifest } = readOfflineAsset();
const logger = { log() {} };
function put(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
  return file;
}
function fixture(t, { source = true, generated = true, app = "community" } = {}) {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "weconq-offline-icons-"));
  t.after(() => fs.rmSync(workspaceRoot, { recursive: true, force: true }));
  const appRoot = path.join(workspaceRoot, "apps", `miniprogram-${app}`);
  const packageDir = path.join(appRoot, "node_modules/tdesign-miniprogram");
  const sourceIcon = path.join(packageDir, "miniprogram_dist/icon/icon.wxss");
  const generatedIcon = path.join(appRoot, "miniprogram_npm/tdesign-miniprogram/icon/icon.wxss");
  if (source) {
    put(
      path.join(appRoot, "package.json"),
      JSON.stringify({ dependencies: { "tdesign-miniprogram": POLICY.tdesignVersion } }),
    );
    put(
      path.join(packageDir, "package.json"),
      JSON.stringify({
        name: "tdesign-miniprogram",
        version: POLICY.tdesignVersion,
        miniprogram: "miniprogram_dist",
      }),
    );
    put(sourceIcon, upstream);
    put(path.join(packageDir, "LICENSE"), "fixture license");
  }
  if (generated) put(generatedIcon, upstream);
  return {
    workspaceRoot,
    appRoot,
    packageDir,
    sourceIcon,
    generatedIcon,
    run: (options = {}) => enforceOfflineIcons({ workspaceRoot, apps: [app], logger, ...options }),
  };
}

test("committed font covers current consumers, computed states and explicit aliases without external fonts", () => {
  assert.equal(manifest.outlineAndMetricsUnchanged, true);
  assert.equal(manifest.glyphsVerified, manifest.icons.length);
  const available = new Map(manifest.icons.map(({ name, codepoint }) => [name, codepoint]));
  for (const name of [
    "check-circle-filled",
    "check-rectangle-filled",
    "minus-circle-filled",
    "minus-rectangle-filled",
    "heart-filled",
    "chevron-left-double",
    "user-checked",
    "map-route-planning",
    "coupon",
    "send",
  ]) {
    assert.ok(available.has(name), `computed icon ${name}`);
  }
  const source = readUpstream().names;
  for (const [alias, target] of Object.entries(POLICY.aliases)) {
    assert.ok(
      stylesheet.includes(
        `.t-icon-${alias}:before{content:'\\${source.get(target).toString(16).toUpperCase()}';}`,
      ),
    );
  }
  assert.match(stylesheet, /Copyright \(c\) 2021-present TDesign/);
  assert.equal(sha256(upstream), POLICY.stylesheetSHA256);
  assert.doesNotMatch(stylesheet.replace(/\/\*[\s\S]*?\*\//g, ""), /https?:\/\//);
  assert.equal([...stylesheet.matchAll(/url\(/g)].length, 1);
  assert.ok(Buffer.byteLength(stylesheet) < 60 * 1024, "keep conservative main-package headroom");
});

for (const app of POLICY.apps) {
  test(`${app}: installed source and generated output are repaired and remain idempotent`, (t) => {
    const f = fixture(t, { app });
    assert.deepEqual(f.run(), [{ app, source: "updated", generated: "updated" }]);
    assert.equal(fs.readFileSync(f.sourceIcon, "utf8"), stylesheet);
    assert.equal(fs.readFileSync(f.generatedIcon, "utf8"), stylesheet);
    assert.deepEqual(f.run(), [{ app, source: "unchanged", generated: "unchanged" }]);
    f.run({ check: true });
    put(f.generatedIcon, upstream); // DevTools rebuild after install.
    assert.throws(() => f.run({ check: true }), /offline icon drift/);
    assert.equal(fs.readFileSync(f.generatedIcon, "utf8"), upstream, "check never repairs");
    f.run();
    f.run({ check: true });
  });
}

test("fresh clone supports source-only install before DevTools generates npm", (t) => {
  const f = fixture(t, { generated: false });
  f.run();
  f.run({ check: true });
  assert.equal(fs.existsSync(f.generatedIcon), false);
});

test("headless preparation restores all official embedded modules and remains reproducible", (t) => {
  const f = fixture(t, { generated: false });
  const relative = "miniprogram_npm/tslib/index.js";
  const official = "export const fixture = 'official-bundled-runtime';\n";
  put(path.join(f.packageDir, "miniprogram_dist", relative), official);
  const output = rebuildAppTdesignSource({ appRoot: f.appRoot });
  assert.equal(fs.readFileSync(path.join(output, relative), "utf8"), official);
  assert.equal(fs.readFileSync(path.join(output, "LICENSE"), "utf8"), "fixture license");
  f.run();
  f.run({ check: true });
  put(path.join(output, "stale-generated.js"), "stale");
  rebuildAppTdesignSource({ appRoot: f.appRoot });
  assert.equal(fs.existsSync(path.join(output, "stale-generated.js")), false);
  assert.equal(fs.readFileSync(path.join(output, relative), "utf8"), official);
});

test("headless preparation rejects unpinned versions before replacing generated files", (t) => {
  const f = fixture(t);
  put(
    path.join(f.appRoot, "package.json"),
    JSON.stringify({ dependencies: { "tdesign-miniprogram": "^1.15.3" } }),
  );
  assert.throws(() => rebuildAppTdesignSource({ appRoot: f.appRoot }), /exact pinned version/);
  assert.equal(fs.readFileSync(f.generatedIcon, "utf8"), upstream);
});

test("headless preparation rejects source escapes and output links before writing", (t) => {
  const f = fixture(t);
  const source = path.dirname(path.dirname(f.sourceIcon));
  const external = path.join(f.workspaceRoot, "external-source");
  fs.renameSync(source, external);
  fs.symlinkSync(external, source, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => rebuildAppTdesignSource({ appRoot: f.appRoot }), /contains a link|escapes/);
  assert.equal(fs.readFileSync(f.generatedIcon, "utf8"), upstream);
  fs.unlinkSync(source);
  fs.renameSync(external, source);
  const output = path.join(f.appRoot, "miniprogram_npm");
  fs.renameSync(output, external);
  fs.symlinkSync(external, output, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => rebuildAppTdesignSource({ appRoot: f.appRoot }), /contains a link/);
  assert.equal(
    fs.readFileSync(path.join(external, "tdesign-miniprogram/icon/icon.wxss"), "utf8"),
    upstream,
  );
});

test("headless preparation rejects a mismatched installed version and miniprogram path escape", (t) => {
  const f = fixture(t);
  const metadata = path.join(f.packageDir, "package.json");
  const original = JSON.parse(fs.readFileSync(metadata, "utf8"));
  put(metadata, JSON.stringify({ ...original, version: "1.15.4" }));
  assert.throws(() => rebuildAppTdesignSource({ appRoot: f.appRoot }), /exact pinned version/);
  put(metadata, JSON.stringify({ ...original, miniprogram: "../../outside" }));
  assert.throws(() => rebuildAppTdesignSource({ appRoot: f.appRoot }), /escapes/);
  assert.equal(fs.readFileSync(f.generatedIcon, "utf8"), upstream);
});
test("filtered installs tolerate absent packages, but verification rejects missing source", (t) => {
  const f = fixture(t, { source: false, generated: false });
  assert.equal(f.run()[0].source, "missing");
  assert.throws(() => f.run({ check: true }), /offline icon drift/);
});
test("generated-only pinned stylesheet can be repaired without installing a package", (t) => {
  const f = fixture(t, { source: false });
  f.run();
  assert.equal(fs.readFileSync(f.generatedIcon, "utf8"), stylesheet);
});
test("standalone Community release NpmRoot is verified and cannot escape dist", (t) => {
  const f = fixture(t);
  const npmRoot = path.join(f.workspaceRoot, "dist/community-release/miniprogram_npm");
  const output = put(path.join(npmRoot, "tdesign-miniprogram/icon/icon.wxss"), upstream);
  f.run({ npmRoot });
  f.run({ npmRoot, check: true });
  assert.equal(fs.readFileSync(output, "utf8"), stylesheet);
  assert.equal(
    fs.readFileSync(f.generatedIcon, "utf8"),
    upstream,
    "selected release is the output being checked",
  );
  assert.throws(() => f.run({ npmRoot: path.join(f.workspaceRoot, "outside") }), /escapes/);
  assert.throws(() => f.run({ npmRoot: path.join(f.workspaceRoot, "dist") }), /child of dist/);
  assert.throws(
    () => f.run({ npmRoot: path.join(f.workspaceRoot, "dist/missing") }),
    /missing its TDesign/,
  );
});
test("pnpm junction is privately copied and the shared package remains byte-identical", (t) => {
  const f = fixture(t);
  const shared = path.join(f.workspaceRoot, "pnpm-store/tdesign");
  fs.mkdirSync(path.dirname(shared), { recursive: true });
  fs.renameSync(f.packageDir, shared);
  fs.symlinkSync(shared, f.packageDir, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => f.run({ check: true }), /offline icon drift/);
  assert.ok(fs.lstatSync(f.packageDir).isSymbolicLink(), "check leaves the link alone");
  f.run();
  assert.equal(fs.lstatSync(f.packageDir).isSymbolicLink(), false);
  assert.equal(
    fs.readFileSync(path.join(shared, "miniprogram_dist/icon/icon.wxss"), "utf8"),
    upstream,
  );
  assert.equal(fs.readFileSync(f.sourceIcon, "utf8"), stylesheet);
});
test("private dependency with a hard-linked file does not mutate its store inode", (t) => {
  const f = fixture(t);
  const store = path.join(f.workspaceRoot, "shared-icon.wxss");
  fs.linkSync(f.sourceIcon, store);
  f.run();
  assert.equal(fs.readFileSync(store, "utf8"), upstream);
  assert.equal(fs.readFileSync(f.sourceIcon, "utf8"), stylesheet);
});
test("an unexpected generated edit fails before touching the source", (t) => {
  const f = fixture(t);
  put(f.generatedIcon, upstream + "/* external edit */");
  assert.throws(() => f.run(), /refusing to overwrite/);
  assert.equal(fs.readFileSync(f.sourceIcon, "utf8"), upstream);
});
test("package version and source fingerprint must both be pinned", (t) => {
  const f = fixture(t);
  const metadata = path.join(f.packageDir, "package.json");
  const original = fs.readFileSync(metadata, "utf8");
  put(metadata, original.replace(POLICY.tdesignVersion, "1.15.4"));
  assert.throws(() => f.run(), /unsupported TDesign/);
  put(metadata, original);
  put(f.sourceIcon, upstream + "/* drift */");
  assert.throws(() => f.run(), /refusing to overwrite/);
  assert.equal(fs.readFileSync(f.generatedIcon, "utf8"), upstream);
});
test("package miniprogram escape is rejected", (t) => {
  const f = fixture(t);
  put(
    path.join(f.packageDir, "package.json"),
    JSON.stringify({
      name: "tdesign-miniprogram",
      version: POLICY.tdesignVersion,
      miniprogram: "../../outside",
    }),
  );
  assert.throws(() => f.run(), /escapes/);
});
test("links in a generated target cannot redirect writes", (t) => {
  const f = fixture(t);
  const iconDir = path.dirname(f.generatedIcon);
  const external = path.join(f.workspaceRoot, "outside-icon");
  fs.renameSync(iconDir, external);
  fs.symlinkSync(external, iconDir, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => f.run(), /contains a link/);
  assert.equal(fs.readFileSync(f.sourceIcon, "utf8"), upstream);
  assert.equal(fs.readFileSync(path.join(external, "icon.wxss"), "utf8"), upstream);
});
test("nested source links are rejected before isolation or writes", (t) => {
  const f = fixture(t);
  const iconDir = path.dirname(f.sourceIcon);
  const external = path.join(f.workspaceRoot, "outside-source");
  fs.renameSync(iconDir, external);
  fs.symlinkSync(external, iconDir, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => f.run(), /contains a link/);
  assert.equal(fs.readFileSync(f.generatedIcon, "utf8"), upstream);
});
test("inventory rejects static typos and new glyphs omitted from the subset", (t) => {
  const f = fixture(t);
  const view = path.join(f.appRoot, "pages/example/index.wxml");
  put(view, '<t-icon name="not-a-real-icon" />');
  assert.throws(() => f.run(), /unknown static t-icon/);
  put(view, '<t-icon name="constructor" />');
  assert.throws(() => f.run(), /unknown static t-icon/);
  put(view, '<t-icon name="ability-open" />');
  assert.throws(() => f.run(), /offline subset missing ability-open/);
  assert.equal(fs.readFileSync(f.sourceIcon, "utf8"), upstream);
});
test("inventory covers WXS and aliases while allowing custom prefixes and image icons", (t) => {
  const f = fixture(t);
  put(
    path.join(f.appRoot, "pages/example/index.wxml"),
    '<t-icon prefix="custom" name="brand"/><t-icon name="images/custom.png"/><t-icon name="inbox"/>',
  );
  put(
    path.join(f.appRoot, "pages/example/index.wxs"),
    "var icon = 'ability-open'; var unrelated = 'constructor';",
  );
  const names = collectRequiredNames(f.workspaceRoot).map(({ name }) => name);
  assert.ok(names.includes("ability-open"));
  assert.ok(names.includes("folder-open"));
  assert.ok(!names.includes("constructor"));
});
test("app selection is bounded and custom output cannot silently apply to multiple apps", (t) => {
  const f = fixture(t);
  assert.throws(() => f.run({ apps: ["../escape"] }), /supported/);
  assert.throws(() => f.run({ apps: ["community", "community"] }), /unique/);
  assert.throws(() => f.run({ apps: POLICY.apps, npmRoot: "dist/custom" }), /exactly one/);
});

test("native icon inventory excludes the nested Web build while still scanning native views", (t) => {
  const f = fixture(t);
  const clean = collectRequiredNames(f.workspaceRoot);
  put(
    path.join(f.appRoot, "web-preview/package-lock.json"),
    '{"packages":{"example":{"cpu":["x64"]}}}',
  );
  put(path.join(f.appRoot, "web-preview/src/index.js"), "const webIcon = 'ability-open';");
  assert.deepEqual(collectRequiredNames(f.workspaceRoot), clean);
  f.run();
  f.run({ check: true });

  put(path.join(f.appRoot, "pages/example/index.wxml"), '<t-icon name="cpu" />');
  assert.ok(collectRequiredNames(f.workspaceRoot).some(({ name }) => name === "cpu"));
});

test("font inventory is independent of installed TDesign files", (t) => {
  const f = fixture(t, { source: false, generated: false });
  const clean = collectRequiredNames(f.workspaceRoot);
  put(path.join(f.packageDir, "miniprogram_dist/example.js"), "var changed = 'ability-open';");
  assert.deepEqual(collectRequiredNames(f.workspaceRoot), clean);
  for (const app of POLICY.apps) {
    const installed = path.join(
      WORKSPACE_ROOT,
      "apps",
      `miniprogram-${app}`,
      "node_modules/tdesign-miniprogram",
    );
    if (fs.existsSync(installed))
      assert.deepEqual(
        collectDependencyNames(installed),
        POLICY.dependencyNames,
        `${app} dependency inventory drift`,
      );
  }
});

test(
  "Windows accepts case variants of default NpmRoot and rejects case variants of the dist root",
  { skip: process.platform !== "win32" },
  (t) => {
    const f = fixture(t);
    const npmRoot = path.join(f.appRoot, "miniprogram_npm").toLowerCase();
    f.run({ npmRoot });
    f.run({ npmRoot, check: true });
    assert.equal(fs.readFileSync(f.generatedIcon, "utf8"), stylesheet);
    assert.throws(
      () => f.run({ npmRoot: path.join(f.workspaceRoot, "dist").toUpperCase() }),
      /child of dist/,
    );
  },
);
