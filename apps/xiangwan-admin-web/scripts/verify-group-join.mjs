import { newIsolatedOperatorContext, isolatedOperatorID } from "./isolated-operator-session.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import net from "node:net";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.XIANGWAN_PLAYWRIGHT_MODULE || "playwright");
const cwd = fileURLToPath(new URL("../", import.meta.url));
const artifacts = fileURLToPath(
  new URL("../../../.plan/xiangwan-admin-crud/group-join/", import.meta.url),
);
const id = "33333333-3333-4333-8333-333333333333",
  seriesID = "11111111-1111-4111-8111-111111111111";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=",
  "base64",
);
const instance = {
  id,
  series_id: seriesID,
  title: "扫码进群验收活动",
  status: "published",
  activity_type: "course",
  version: 2,
  presentation_revision: 1,
  publication_version: 1,
  issue_no: 1,
  detail_blocks: [],
  group_join_image_url: "",
};
const series = {
  id: seriesID,
  title: "验收系列",
  activity_type: "course",
  status: "active",
  home_visible: true,
  version: 1,
};
const receipts = new Map(),
  writes = [],
  errors = [];
let browser,
  server,
  uploads = 0,
  failPoster = false,
  lose = false,
  conflict = false,
  operator = isolatedOperatorID;
const port = await new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const origin = `http://127.0.0.1:${port}`;
try {
  await mkdir(artifacts, { recursive: true });
  server = spawn(
    process.execPath,
    [require.resolve("next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)],
    { cwd, windowsHide: true, env: { ...process.env, XIANGWAN_ADMIN_API_ORIGIN: "http://127.0.0.1:1" }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let log = "";
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (v) => {
      log = (log + v).slice(-4000);
    });
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error(log);
    try {
      if ((await fetch(origin)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(ready, log);
  browser = await chromium.launch({
    headless: true,
    ...(process.env.XIANGWAN_BROWSER_EXECUTABLE
      ? { executablePath: process.env.XIANGWAN_BROWSER_EXECUTABLE }
      : {}),
  });
  const context = await newIsolatedOperatorContext(browser, origin, {
    viewport: { width: 1280, height: 900 },
    serviceWorkers: "block",
  });
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname.replace("/api/v1/xiangwan", "");
    const reply = (data) => route.fulfill({ json: { code: 0, message: "ok", data } });
    if (path.startsWith("/covers/")) {
      if (failPoster) return route.fulfill({ status: 503, body: "" });
      const height = path.endsWith("0001.png") ? 1200 : 600;
      return route.fulfill({
        contentType: "image/svg+xml",
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="${height}"><rect width="600" height="${height}" fill="white"/><text x="300" y="100" text-anchor="middle" font-size="36">活动群</text><rect x="150" y="180" width="300" height="300" fill="#102c42"/><text x="300" y="${height - 40}" text-anchor="middle" font-size="24">完整海报预览 · 验收夹具</text></svg>`,
      });
    }
    if (request.method() === "GET") {
      if (path === "/admin/auth/status")
        return reply({
          enabled: true,
          authenticated: true,
          principal_id: operator,
          grants: [{ capability: "super_admin", scope_type: "tenant" }],
        });
      if (path === `/admin/instances/${id}`)
        return reply({
          instance,
          series,
          sessions: [],
          questionnaire: { configured: false, fields: [] },
        });
      if (path.endsWith("/activity-types"))
        return reply({ items: [{ code: "course", name: "课程", version: 1 }] });
      if (path.endsWith("/questionnaire-settings"))
        return reply({
          version: 0,
          series_version: 0,
          enabled: false,
          scope: "instance",
          questionnaire: { configured: false, fields: [] },
        });
      if (path.endsWith("/previous-review"))
        return reply({ version: 0, selected_instance_id: null, selected: null });
      if (path.endsWith("/review-status"))
        return reply({
          public_review_eligible: false,
          public_review_available: false,
          sessions: [],
        });
      if (path.endsWith("/leaders")) return reply({ version: 0, items: [] });
      return reply({ items: [], total: 0, page: 1, page_size: 100 });
    }
    if (path === "/admin/cover-images") {
      uploads++;
      return reply({ url: `/api/v1/xiangwan/covers/${String(uploads).padStart(32, "0")}.png` });
    }
    assert.equal(path, `/admin/instances/${id}`);
    assert.equal(request.method(), "PATCH");
    const body = request.postDataJSON(),
      operation = request.headers()["idempotency-key"];
    assert.ok(operation);
    assert.ok(request.headers()["x-xiangwan-csrf-token"]);
    assert.deepEqual(Object.keys(body).sort(), [
      "expected_presentation_revision",
      "group_join_image_url",
      "registration_settings",
    ]);
    writes.push({ body, operation });
    if (receipts.has(operation)) {
      const receipt = receipts.get(operation);
      assert.deepEqual(body, receipt.body);
      return reply(receipt.value);
    }
    if (conflict) {
      conflict = false;
      instance.presentation_revision++;
      return route.fulfill({ status: 409, json: { code: 409, message: "内容已更新" } });
    }
    assert.equal(body.expected_presentation_revision, instance.presentation_revision);
    instance.group_join_image_url = body.group_join_image_url;
    instance.registration_settings = { ...body.registration_settings, notice_version: 1 };
    instance.presentation_revision++;
    receipts.set(operation, { body, value: structuredClone(instance) });
    if (lose) {
      lose = false;
      return route.abort("failed");
    }
    return reply(instance);
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept());
  const editor = () => page.locator("#activity-group-join");
  const open = async () => {
    await page.goto(`${origin}/activities/${id}`);
    await editor()
      .getByRole("button", { name: /编辑报名设置/ })
      .click();
  };
  const enableGroup = async () => {
    const checkbox = editor().getByRole("checkbox", { name: "显示扫码进群", exact: true });
    if (!await checkbox.isChecked()) {
      await editor().getByText("显示扫码进群", { exact: true }).click();
    }
    assert.equal(await checkbox.isChecked(), true);
  };
  const upload = async () => {
    await enableGroup();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      editor().getByRole("button", { name: /^(添加|更换)进群图片$/ }).click(),
    ]);
    assert.equal(chooser.isMultiple(), false);
    await chooser.setFiles({ name: "group.png", mimeType: "image/png", buffer: png });
  };
  const save = () => editor().getByRole("button", { name: "保存报名设置", exact: true }).click();
  const savedPoster = () => editor().getByRole("img", { name: "已保存的进群图片", exact: true });
  async function verifyPosterSize(width, expectedRatio, screenshot) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForFunction(() => document.querySelector(".sidebar").getBoundingClientRect().right <= 0);
    await page.waitForFunction(() => {
      const image = document.querySelector('img[alt="已保存的进群图片"]');
      return image?.complete && image.naturalWidth > 0;
    });
    const poster = savedPoster();
    await poster.evaluate((image) => {
      const header = document.querySelector(".admin-top");
      const navigation = document.querySelector(".activity-editor-nav");
      const clearance = (header?.getBoundingClientRect().height || 0) + (navigation?.getBoundingClientRect().height || 0) + 12;
      window.scrollTo({ top: scrollY + image.getBoundingClientRect().top - clearance, behavior: "instant" });
    });
    const ratio = await poster.evaluate((image) => image.clientHeight / image.clientWidth);
    assert.ok(Math.abs(ratio - expectedRatio) < 0.03, `poster retains its natural aspect at ${width}px`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.equal(await poster.evaluate((image) => {
      const navigation = document.querySelector(".activity-editor-nav")?.getBoundingClientRect();
      const bounds = image.getBoundingClientRect();
      return bounds.top >= (navigation?.bottom || 0) && bounds.bottom <= innerHeight;
    }), true, `poster stays clear of sticky navigation at ${width}px`);
    await page.screenshot({ path: `${artifacts}/${screenshot}` });
  }
  await open();
  await upload();
  await editor().getByText("图片已上传，请保存后生效。", { exact: true }).waitFor();
  await save();
  await editor().getByText("报名设置已保存，须知与正文分别维护。", { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(instance.version, 2);
  failPoster = true;
  await page.reload();
  const retryPoster = editor().getByRole("button", { name: "重新加载图片", exact: true });
  await retryPoster.waitFor();
  assert.ok((await retryPoster.boundingBox()).height > 0);
  failPoster = false;
  await retryPoster.press("Space");
  await verifyPosterSize(320, 2, "tall-poster-320.png");
  assert.equal(await savedPoster().getAttribute("src"), instance.group_join_image_url);
  assert.equal(await retryPoster.count(), 0);
  assert.equal(writes.length, 1, "poster retry only reads the saved image");
  await editor().getByRole("button", { name: "编辑报名设置" }).click();
  await upload();
  await editor().getByText("图片已上传，请保存后生效。", { exact: true }).waitFor();
  lose = true;
  await save();
  await editor().getByRole("button", { name: "核对原操作并重试" }).waitFor();
  const original = structuredClone(writes.at(-1));
  await page.reload();
  await editor().getByRole("button", { name: "核对原操作并重试" }).click();
  await editor().getByText("报名设置已保存，须知与正文分别维护。", { exact: true }).waitFor();
  assert.deepEqual(writes.at(-1), original);
  await verifyPosterSize(390, 1, "square-poster-390.png");
  await editor().scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${artifacts}/mobile.png`, fullPage: true });
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    "mobile horizontal overflow",
  );
  await editor().getByRole("button", { name: "编辑报名设置" }).click();
  await editor().getByRole("button", { name: "移除进群图片" }).click();
  await save();
  await editor().getByText("报名设置已保存，须知与正文分别维护。", { exact: true }).waitFor();
  assert.equal(instance.group_join_image_url, "");
  await open();
  await enableGroup();
  await editor()
    .locator('input[type="file"]')
    .setInputFiles({ name: "bad.gif", mimeType: "image/gif", buffer: png });
  await editor().getByText("图片仅支持 JPG、PNG 或 WebP；请将 HEIC 等格式转换后再选择。", { exact: true }).waitFor();
  assert.equal(uploads, 2);
  await upload();
  await editor().getByText("图片已上传，请保存后生效。", { exact: true }).waitFor();
  conflict = true;
  await save();
  await editor()
    .getByText(/当前输入已保留/)
    .waitFor();
  assert.equal(await editor().getByRole("img", { name: "进群图片预览", exact: true }).count(), 1);
  assert.equal(instance.group_join_image_url, "");
  await editor().getByRole("button", { name: "取消编辑" }).click();
  await page.getByRole("dialog", { name: "放弃未保存的修改", exact: true })
    .getByRole("button", { name: "放弃修改", exact: true }).click();
  await open();
  await upload();
  await editor().getByText("图片已上传，请保存后生效。", { exact: true }).waitFor();
  const prior = writes.length;
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw Error("session storage unavailable");
    };
  });
  await save();
  await editor()
    .getByText(/无法保存重试记录，本次尚未提交/)
    .waitFor();
  assert.equal(writes.length, prior);
  await page.reload();
  await editor().getByRole("button", { name: "编辑报名设置" }).click();
  await upload();
  await editor().getByText("图片已上传，请保存后生效。", { exact: true }).waitFor();
  operator = "88888888-8888-4888-8888-888888888888";
  await save();
  await editor().getByRole("button", { name: "核对原操作并重试" }).waitFor();
  assert.equal(writes.length, prior, "changed owner wrote a poster");
  await page.reload();
  await editor()
    .getByText(/恢复记录不属于当前账号/)
    .waitFor();
  assert.equal(writes.length, prior);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      status: "PASS",
      upload_replace_remove: true,
      receipt_recovery: true,
      conflict_keeps_draft: true,
      storage_fail_closed: true,
      owner_fence: true,
      mobile_no_overflow: true,
      poster_not_cropped: true,
      same_url_poster_retry: true,
      poster_widths: [320, 390],
      writes: writes.length,
    }),
  );
} finally {
  if (browser) await browser.close();
  if (server && server.exitCode === null) server.kill();
}
