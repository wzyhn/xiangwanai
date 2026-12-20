// Real browser UI with isolated auth, HTTP and media adapters. No live attendance writes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { chooseActivityOption, newIsolatedOperatorContext } from "./isolated-operator-session.mjs";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.XIANGWAN_PLAYWRIGHT_MODULE || "playwright");
const qr = require("../../miniprogram-xiangwan/node_modules/qrcode-generator");
const cwd = fileURLToPath(new URL("../", import.meta.url));
const out =
  process.env.XIANGWAN_VERIFY_ARTIFACTS ||
  fileURLToPath(new URL("../../../.plan/xiangwan-checkin-actions/", import.meta.url));
await fs.mkdir(out, { recursive: true });
const id = (n) => "eeeeeeee-eeee-4eee-8eee-" + String(n).padStart(12, "0");
const target = {
  series_id: id(1),
  instance_id: id(2),
  session_id: id(3),
  series_title: "隔离签到系列",
  instance_title: "隔离签到活动",
  session_title: "测试场次",
  session_start_at: new Date().toISOString(),
  venue_name: "合成场地",
  confirmed_registration_count: 2,
  checked_in_registration_count: 0,
  capacity: 10,
};
const pendingKey = "xiangwan.admin.checkin.verification.pending.v1";
const targetLabel = `${target.instance_title} · ${target.session_title}`;
const token = "synthetic-qr-not-a-real-credential";
const manualToken = "synthetic-manual-credential";
const port = await new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const origin = "http://127.0.0.1:" + port;
const server = spawn(
  process.execPath,
  [require.resolve("next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)],
  {
    cwd,
    windowsHide: true,
    env: { ...process.env, XIANGWAN_ADMIN_API_ORIGIN: "http://127.0.0.1:1" },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let tail = "",
  browser;
for (const s of [server.stdout, server.stderr])
  s.on("data", (b) => (tail = (tail + b).slice(-3000)));
const rows = [],
  errors = [];
async function check(name, fn) {
  if (process.env.XIANGWAN_VERIFY_CASE && !name.includes(process.env.XIANGWAN_VERIFY_CASE)) return;
  const row = { name, status: "RUNNING", started_at: new Date().toISOString() };
  rows.push(row);
  console.log("START " + name);
  try {
    row.evidence = await fn();
    row.status = "PASSED";
  } catch (e) {
    row.status = "FAILED";
    row.error = e.message;
    throw e;
  } finally {
    await fs.writeFile(
      out + "/checkin-ui.json",
      JSON.stringify(
        { scope: "real browser; synthetic auth/HTTP/media only", rows, errors },
        null,
        2,
      ),
    );
  }
}
async function actor(options = {}) {
  const context = await newIsolatedOperatorContext(browser, origin, {
    viewport: { width: 390, height: 844 },
    serviceWorkers: "block",
  });
  const state = {
    verifications: [],
    records: [],
    receipts: new Map(),
    effect: 0,
    loseVerify: false,
    loseRecord: false,
    recordRevoked: false,
    targetReads: 0,
  };
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    try {
      const req = route.request(),
        path = new URL(req.url()).pathname.replace("/api/v1/xiangwan/admin", "");
      const reply = (data) => route.fulfill({ json: { code: 0, message: "ok", data } });
      if (path === "/auth/status")
        return reply({
          enabled: true,
          authenticated: true,
          principal_id: id(9),
          grants: [{ capability: "super_admin", scope_type: "tenant" }],
        });
      if (path === "/checkin-targets") {
        state.targetReads++;
        if (options.malformedTargets) return reply({ items: [target] });
        const current = { ...target, checked_in_registration_count: state.recordRevoked ? 0 : state.effect };
        const items = options.multipleTargets
          ? [{ ...target, session_id: id(11), session_title: "备选场次" }, current]
          : [current];
        return reply({
          items,
          page: 1,
          page_size: 100,
          total: items.length,
        });
      }
      if (path === "/checkin-verifications") {
        const body = req.postDataJSON(),
          key = req.headers()["x-operation-key"] || req.headers()["idempotency-key"];
        assert.equal(req.headers()["x-xiangwan-csrf-token"], "isolated-admin-csrf");
        assert.ok(key);
        assert.equal(body.session_id, target.session_id);
        state.verifications.push({ key, body });
        let receipt = state.receipts.get(key);
        if (receipt) assert.deepEqual(receipt.body, body);
        else {
          receipt = {
            body,
            result: {
              ...target,
              verification_attempt_id: id(4),
              registration_id: id(5),
              credential_id: id(6),
              decision: state.effect ? "already_checked_in" : "valid",
              can_record: !state.effect,
              occurred_at: new Date().toISOString(),
              replayed: false,
            },
          };
          state.receipts.set(key, receipt);
        }
        if (state.loseVerify) {
          state.loseVerify = false;
          return route.abort("failed");
        }
        return reply({ ...receipt.result, replayed: state.verifications.length > 1 });
      }
      if (path === `/registrations/${id(5)}/checkins`) {
        const body = req.postDataJSON();
        state.records.push(body);
        assert.equal(req.headers()["x-xiangwan-csrf-token"], "isolated-admin-csrf");
        assert.equal(body.verification_attempt_id, id(4));
        assert.equal(body.credential_id, id(6));
        const duplicate = state.effect > 0;
        state.effect = 1;
        if (state.loseRecord) {
          state.loseRecord = false;
          return route.abort("failed");
        }
        return reply({
          checkin_id: id(7),
          registration_id: id(5),
          ...target,
          status: state.recordRevoked ? "revoked" : "checked_in",
          checked_in_at: new Date().toISOString(),
          duplicate,
        });
      }
      return route.fulfill({
        status: 404,
        json: { code: 404, message: "undefined isolated route" },
      });
    } catch (e) {
      errors.push(e.message);
      return route.fulfill({
        status: 500,
        json: { code: 500, message: "isolated assertion failed" },
      });
    }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on("pageerror", (e) => errors.push(e.message));
  return { context, page, state };
}
function sessionPicker(page) {
  return page.getByRole("combobox", { name: "签到场次", exact: true });
}
function manualInput(page, label = "输入用户备份码") {
  return page.getByLabel(label).and(page.locator("#checkin-credential"));
}
function manualModeLabel(page, label) {
  return page.getByRole("radiogroup", { name: "凭证类型" }).locator("label").filter({ hasText: label });
}
async function open(a, path = "/checkin") {
  await a.page.goto(origin + path);
  await sessionPicker(a.page).waitFor();
  await a.page.waitForFunction((sessionId) =>
    document.querySelector('[data-activity-field="checkin-session"]')?.dataset.selectedValue === sessionId,
  target.session_id);
}
async function verify(a, value = token) {
  await manualInput(a.page).fill(value);
  await a.page.getByRole("button", { name: "核验签到凭证", exact: true }).click();
}
async function png(svg) {
  const p = await browser.newPage();
  try {
    await p.setContent(
      '<img alt="synthetic" src="data:image/svg+xml;base64,' +
        Buffer.from(svg).toString("base64") +
        '">',
    );
    const image = p.getByAltText("synthetic");
    await image.waitFor();
    return await image.screenshot();
  } finally {
    await p.close();
  }
}
try {
  for (let n = 0; n < 100; n++) {
    if (server.exitCode !== null) throw Error(tail);
    try {
      if ((await fetch(origin)).ok) break;
    } catch {}
    if (n === 99) throw Error(tail);
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await chromium.launch({
    headless: true,
    timeout: 30000,
    ...(process.env.XIANGWAN_BROWSER_EXECUTABLE
      ? { executablePath: process.env.XIANGWAN_BROWSER_EXECUTABLE }
      : {}),
  });
  await check("malformed target pagination fails after one request", async () => {
    const a = await actor({ malformedTargets: true });
    try {
      await a.page.goto(origin + "/checkin");
      await a.page.getByText("签到场次列表格式异常，请重新读取。", { exact: true }).waitFor();
      assert.equal(a.state.targetReads, 1);
      assert.equal(a.state.verifications.length, 0);
      return { targetReads: 1, noInfinitePagination: true };
    } finally {
      await a.context.close();
    }
  });
  await check("mobile TDesign controls support keyboard selection and native Enter submission at 390px", async () => {
    const a = await actor({ multipleTargets: true });
    try {
      await a.page.goto(origin + "/checkin-live");
      const picker = sessionPicker(a.page);
      await picker.waitFor();
      assert.equal(await picker.getAttribute("aria-required"), "true");
      assert.equal(await picker.getAttribute("data-selected-value"), "");
      await picker.press("ArrowDown");
      const option = a.page.getByRole("option", { name: targetLabel, exact: true });
      await option.waitFor();
      const optionId = await option.getAttribute("id");
      assert.ok(optionId);
      for (let step = 0; step < 4 && await picker.getAttribute("aria-activedescendant") !== optionId; step++) {
        await picker.press("ArrowDown");
      }
      assert.equal(await picker.getAttribute("aria-activedescendant"), optionId);
      await picker.press("Enter");
      assert.equal(await picker.getAttribute("data-selected-value"), target.session_id);
      assert.equal(a.state.verifications.length, 0);

      await manualModeLabel(a.page, "扫码结果").press("Space");
      assert.equal(await a.page.getByRole("radio", { name: "扫码结果", exact: true }).isChecked(), true);
      await manualModeLabel(a.page, "备份码").press("Space");
      assert.equal(await a.page.getByRole("radio", { name: "备份码", exact: true }).isChecked(), true);
      const input = manualInput(a.page);
      assert.deepEqual(await input.evaluate((element) => ({
        native: element instanceof HTMLInputElement,
        id: element.id,
        labelTargetsInput: element.labels[0]?.htmlFor === element.id,
        type: element.type,
        required: element.required,
        valueMissing: element.validity.valueMissing,
        maxlength: element.maxLength,
        autocomplete: element.autocomplete,
      })), {
        native: true,
        id: "checkin-credential",
        labelTargetsInput: true,
        type: "password",
        required: true,
        valueMissing: true,
        maxlength: 512,
        autocomplete: "off",
      });
      assert.equal(await input.locator("..").locator(".t-icon-browse, .t-icon-browse-off").count(), 0);
      const submit = a.page.getByRole("button", { name: "核验签到凭证", exact: true });
      assert.equal(await submit.getAttribute("type"), "submit");
      assert.equal(await submit.isDisabled(), true);
      await input.press("Enter");
      assert.equal(a.state.verifications.length, 0);
      await input.pressSequentially(manualToken);
      assert.equal(await submit.isEnabled(), true);
      await input.press("Enter");
      const confirmation = a.page.getByRole("button", { name: "确认签到", exact: true });
      await confirmation.waitFor();
      assert.equal(a.state.verifications.length, 1);
      assert.equal(a.state.verifications[0].body.session_id, target.session_id);
      assert.equal(a.state.verifications[0].body.presented_kind, "backup_code");
      assert.equal(a.state.verifications[0].body.presented_value, manualToken);
      assert.equal(a.state.records.length, 0);

      const width = await a.page.evaluate(() => ({
        viewport: window.innerWidth,
        document: document.documentElement.scrollWidth,
      }));
      assert.deepEqual(width, { viewport: 390, document: 390 });
      const controls = [
        picker, input, submit, confirmation,
        a.page.getByRole("button", { name: "开始扫码", exact: true }),
        a.page.getByRole("button", { name: "识别二维码图片", exact: true }),
      ];
      for (const control of controls) {
        const bounds = await control.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width.viewport);
      }
      assert.equal(await input.inputValue(), "", "capture only after the credential was cleared");
      assert.equal(await a.page.getByRole("img", { name: "已捕获二维码画面" }).count(), 0);
      assert.ok(!(await a.page.locator("body").innerText()).includes(manualToken));
      await a.page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await a.page.waitForFunction(() => window.scrollY === 0);
      await a.page.screenshot({ path: out + "/checkin-mobile.png", fullPage: true, animations: "disabled" });
      return {
        viewportWidth: 390,
        keyboardSelectionAndSubmit: true,
        nativeMaskedInput: true,
        confirmationRequired: true,
        screenshot: "checkin-mobile.png",
      };
    } finally {
      await a.context.close();
    }
  });
  for (const failure of ["throw", "silent"])
    await check(
      "checkpoint " + failure + " failure blocks dispatch and offers recovery",
      async () => {
        const a = await actor();
        try {
          await open(a);
          await a.page.evaluate(
            ({ key, failure }) => {
              const set = Storage.prototype.setItem;
              Storage.prototype.setItem = function (k, v) {
                if (k === key) {
                  if (failure === "throw") throw new Error("synthetic storage failure");
                  return;
                }
                return set.call(this, k, v);
              };
            },
            { key: pendingKey, failure },
          );
          await verify(a);
          await a.page
            .getByRole("alert")
            .filter({ hasText: /恢复记录|会话存储/ })
            .waitFor();
          assert.equal(a.state.verifications.length, 0);
          assert.equal(await a.page.getByText("正在核验…", { exact: true }).count(), 0);
          assert.equal(
            await a.page.getByRole("button", { name: "重新载入", exact: true }).count(),
            1,
          );
          return { posts: 0, noPermanentBusy: true };
        } finally {
          await a.context.close();
        }
      },
    );
  await check(
    "unknown verification replays original request after reload, unknown confirmation records once",
    async () => {
      const a = await actor();
      try {
        await open(a);
        a.state.loseVerify = true;
        await verify(a);
        await a.page.getByText("核验结果仍未知", { exact: false }).waitFor();
        const saved = await a.page.evaluate((k) => sessionStorage.getItem(k), pendingKey);
        assert.ok(saved);
        assert.ok(!saved.includes(token));
        await verify(a, `${token}2`);
        const replacement = a.page.getByRole("dialog", { name: "改用新的签到凭证", exact: true });
        await replacement.getByRole("button", { name: "暂不操作", exact: true }).click();
        assert.equal(a.state.verifications.length, 1);
        assert.equal(await a.page.evaluate((k) => sessionStorage.getItem(k), pendingKey), saved);
        await manualModeLabel(a.page, "扫码结果").click();
        await manualModeLabel(a.page, "备份码").click();
        assert.equal(await a.page.evaluate((k) => sessionStorage.getItem(k), pendingKey), saved);
        await a.page.reload();
        await a.page.getByText("上次核验结果尚未确认", { exact: false }).waitFor();
        await verify(a);
        await a.page.getByRole("button", { name: "确认签到", exact: true }).waitFor();
        assert.deepEqual(a.state.verifications[1], a.state.verifications[0]);
        a.state.loseRecord = true;
        await a.page.getByRole("button", { name: "确认签到", exact: true }).click();
        await a.page.locator(".inline-message.error").waitFor();
        assert.equal(a.state.records.length, 1);
        await a.page.getByRole("button", { name: "核对签到结果", exact: true }).click();
        await a.page.getByRole("heading", { name: "签到成功", exact: true }).waitFor();
        assert.deepEqual(a.state.records[1], a.state.records[0]);
        assert.equal(a.state.effect, 1);
        assert.equal(await a.page.evaluate((k) => sessionStorage.getItem(k), pendingKey), null);
        return {
          originalVerificationStable: true,
          confirmationStable: true,
          syntheticEffects: 1,
          noCredentialInStorage: true,
        };
      } finally {
        await a.context.close();
      }
    },
  );
  await check("unknown recording replays a revoked receipt and settles without a new write", async () => {
    const a = await actor();
    try {
      await open(a, "/checkin-live");
      await verify(a);
      a.state.loseRecord = true;
      await a.page.getByRole("button", { name: "确认签到", exact: true }).click();
      await a.page.locator(".inline-message.error").waitFor();
      assert.equal(a.state.records.length, 1);
      const reset = a.page.getByRole("button", { name: "清空结果", exact: true });
      const targetSelect = sessionPicker(a.page);
      const backupMode = a.page.getByRole("radio", { name: "备份码", exact: true });
      const backupInput = manualInput(a.page);
      const lockedWhileUnknown = await Promise.all(
        [reset, targetSelect, backupMode, backupInput].map((control) => control.isDisabled()),
      );
      a.state.recordRevoked = true;
      const retry = a.page.getByRole("button", { name: "核对签到结果", exact: true });
      await retry.click();
      await a.page.getByRole("heading", { name: "签到已撤销", exact: true }).waitFor();
      await retry.waitFor({ state: "hidden" });
      assert.deepEqual(lockedWhileUnknown, [true, true, true, true]);
      assert.equal(await a.page.getByRole("heading", { name: "签到成功", exact: true }).count(), 0);
      assert.equal(a.state.verifications.length, 1);
      assert.equal(a.state.records.length, 2);
      assert.deepEqual(a.state.records[1], a.state.records[0]);
      assert.equal(a.state.effect, 1);
      await reset.click();
      assert.equal(await targetSelect.isEnabled(), true);
      await a.page.getByText("完成扫码或输入备份码后，核验结果会显示在这里。", { exact: true }).waitFor();
      return {
        frozenWhileUnknown: true,
        originalRecordingRequestReplayed: true,
        revokedReceiptShown: true,
        syntheticEffects: 1,
      };
    } finally {
      await a.context.close();
    }
  });
  for (const [name, label] of [
    ["NotAllowedError", "没有授予摄像头权限"],
    ["NotFoundError", "没有找到摄像头"],
    ["NotReadableError", "占用"],
  ])
    await check("camera " + name + " recovers to backup entry", async () => {
      const a = await actor();
      try {
        await a.context.addInitScript((name) => {
          navigator.mediaDevices.getUserMedia = async () => {
            throw new DOMException("synthetic camera failure", name);
          };
        }, name);
        await open(a);
        await a.page.getByRole("button", { name: "开始扫码", exact: true }).click();
        await a.page.locator(".inline-message.error").waitFor();
        const message = await a.page.locator(".inline-message.error").innerText();
        assert.match(message, new RegExp(label));
        await manualInput(a.page).fill(token);
        await a.page.getByRole("button", { name: "核验签到凭证", exact: true }).click();
        await a.page.getByRole("button", { name: "确认签到", exact: true }).waitFor();
        assert.equal(a.state.records.length, 0);
        return { message, backupAvailable: true, attendanceWrites: 0 };
      } finally {
        await a.context.close();
      }
    });
  for (const deferred of [false, true])
    await check(
      `synthetic video ${deferred ? "late permission" : "active frames"} releases tracks on SPA leave`,
      async () => {
        const a = await actor();
        try {
          await a.page.setViewportSize({ width: 1280, height: 900 });
          await a.context.addInitScript((deferred) => {
            const state = { track: null, release: null };
            window.__checkinMediaQA = state;
            navigator.mediaDevices.getUserMedia = async () => {
              const canvas = document.createElement("canvas");
              canvas.width = 320;
              canvas.height = 240;
              const draw = () => {
                const c = canvas.getContext("2d");
                c.fillStyle = "white";
                c.fillRect(0, 0, 320, 240);
              };
              draw();
              const timer = setInterval(draw, 100);
              const stream = canvas.captureStream(10);
              state.track = stream.getVideoTracks()[0];
              state.track.addEventListener("ended", () => clearInterval(timer));
              if (deferred)
                await new Promise((resolve) => {
                  state.release = resolve;
                });
              return stream;
            };
          }, deferred);
          await open(a);
          await a.page.getByRole("button", { name: "开始扫码", exact: true }).click();
          if (deferred) await a.page.waitForFunction(() => !!window.__checkinMediaQA.release);
          else await a.page.getByText("摄像头画面已进入识别器", { exact: true }).waitFor();
          await a.page.getByRole("link", { name: "活动管理", exact: true }).click();
          await a.page.waitForURL(origin + "/activities");
          if (deferred) await a.page.evaluate(() => window.__checkinMediaQA.release());
          await a.page.waitForFunction(() => window.__checkinMediaQA.track.readyState === "ended");
          assert.equal(a.state.verifications.length, 0);
          return {
            syntheticMediaStream: true,
            actualFrames: !deferred,
            latePermission: deferred,
            trackEnded: true,
            posts: 0,
          };
        } finally {
          await a.context.close();
        }
      },
    );
  await check("stale worker decode cannot verify after stop and restart", async () => {
    const a = await actor();
    try {
      await a.context.addInitScript(() => {
        delete window.BarcodeDetector;
        const state = { held: [], streams: 0, terminated: 0, delivered: 0 };
        window.__checkinDecoderQA = state;
        window.Worker = class extends EventTarget {
          postMessage(message) {
            if (message.type === "decode") state.held.push({ worker: this, id: message.id });
          }
          terminate() {
            state.terminated++;
          }
        };
        navigator.mediaDevices.getUserMedia = async () => {
          const canvas = document.createElement("canvas");
          canvas.width = 320;
          canvas.height = 240;
          const draw = () => {
            const c = canvas.getContext("2d");
            c.fillStyle = "white";
            c.fillRect(0, 0, 320, 240);
          };
          draw();
          const timer = setInterval(draw, 100);
          const stream = canvas.captureStream(10);
          stream.getVideoTracks()[0].addEventListener("ended", () => clearInterval(timer));
          state.streams++;
          return stream;
        };
      });
      await open(a);
      await a.page.getByRole("button", { name: "开始扫码", exact: true }).click();
      await a.page.waitForFunction(() => window.__checkinDecoderQA.held.length > 0);
      await a.page.getByRole("button", { name: "停止扫码", exact: true }).click();
      await a.page.getByRole("button", { name: "开始扫码", exact: true }).click();
      await a.page.waitForFunction(() => window.__checkinDecoderQA.streams === 2);
      await a.page.evaluate((token) => {
        const state = window.__checkinDecoderQA,
          old = state.held[0];
        old.worker.dispatchEvent(
          new MessageEvent("message", {
            data: {
              id: old.id,
              data: token,
              cornerPoints: [
                { x: 0, y: 0 },
                { x: 10, y: 0 },
                { x: 10, y: 10 },
                { x: 0, y: 10 },
              ],
            },
          }),
        );
        state.delivered++;
      }, token);
      await a.page.waitForTimeout(800);
      assert.equal(
        a.state.verifications.length,
        0,
        "a decode from the previous scan must never start a new verification",
      );
      assert.equal(await a.page.locator(".camera-frame.active").count(), 1);
      assert.equal(
        await a.page
          .locator("video")
          .evaluate((video) => video.srcObject?.getVideoTracks()[0]?.readyState),
        "live",
      );
      await a.page.waitForFunction(() => window.__checkinDecoderQA.held.length > 1);
      await a.page.evaluate((token) => {
        const state = window.__checkinDecoderQA,
          current = state.held.at(-1);
        current.worker.dispatchEvent(
          new MessageEvent("message", {
            data: {
              id: current.id,
              data: token,
              cornerPoints: [
                { x: 0, y: 0 },
                { x: 10, y: 0 },
                { x: 10, y: 10 },
                { x: 0, y: 10 },
              ],
            },
          }),
        );
      }, token);
      await a.page.getByRole("button", { name: "确认签到", exact: true }).waitFor();
      assert.equal(a.state.verifications.length, 1);
      return {
        queuedOldWorkerResultDelivered: true,
        oldCredentialPosts: 0,
        newStreamAliveAfterOldCleanup: true,
        newDecodeAccepted: true,
        decoderResultIsSynthetic: true,
      };
    } finally {
      await a.context.close();
    }
  });
  for (const change of ["the selected target", "the manual credential mode"]) await check("late image decode cannot verify after changing " + change, async () => {
    const manual = change === "the manual credential mode";
    const code = qr(0, "M");
    code.addData(token);
    code.make();
    const bytes = await png(code.createSvgTag({ cellSize: 6, margin: 24 }));
    const a = await actor();
    try {
      await a.context.addInitScript(() => {
        const original = window.createImageBitmap.bind(window);
        window.__checkinImageQA = { release: null, entered: false };
        window.createImageBitmap = async (...args) => {
          const bitmap = await original(...args);
          window.__checkinImageQA.entered = true;
          await new Promise((resolve) => {
            window.__checkinImageQA.release = resolve;
          });
          return bitmap;
        };
      });
      await open(a);
      await a.page
        .getByLabel("选择二维码图片识别")
        .setInputFiles({ name: "synthetic-qr.png", mimeType: "image/png", buffer: bytes });
      await a.page.waitForFunction(() => window.__checkinImageQA.entered);
      if (manual) {
        await manualModeLabel(a.page, "扫码结果").click();
      } else {
        await chooseActivityOption(a.page, "签到场次", "选择已授权场次");
        // Re-selecting the same target must not revive the previous image request.
        await chooseActivityOption(a.page, "签到场次", targetLabel);
      }
      await a.page.evaluate(() => window.__checkinImageQA.release());
      await a.page.waitForTimeout(800);
      assert.equal(
        a.state.verifications.length,
        0,
        "discarded image decoding must never post after the operator changes context",
      );
      await a.page
        .getByRole("button", { name: "识别二维码图片", exact: true })
        .waitFor({ state: "visible" });
      assert.equal(
        await a.page.getByRole("button", { name: "开始扫码", exact: true }).isEnabled(),
        true,
      );
      if (manual) {
        const input = manualInput(a.page, "扫码结果");
        assert.equal(await input.inputValue(), "");
        await input.fill(manualToken);
        await a.page.getByRole("button", { name: "核验签到凭证", exact: true }).click();
        await a.page.getByRole("button", { name: "确认签到", exact: true }).waitFor();
        assert.equal(a.state.verifications.length, 1);
        assert.equal(a.state.verifications[0].body.presented_kind, "qr_token");
        assert.equal(a.state.verifications[0].body.presented_value, manualToken);
      }
      return {
        actualImageDecode: true,
        operatorChanged: change,
        staleCredentialPosts: 0,
        controlsRecovered: true,
      };
    } finally {
      await a.context.close();
    }
  });
  await check("credential digest locks context and cannot verify after SPA leave", async () => {
    const a = await actor();
    try {
      await a.page.setViewportSize({ width: 1280, height: 900 });
      await a.context.addInitScript((token) => {
        const original = crypto.subtle.digest.bind(crypto.subtle);
        window.__checkinDigestQA = { release: null };
        crypto.subtle.digest = async (...args) => {
          const digest = await original(...args);
          if (new TextDecoder().decode(args[1]) === token)
            await new Promise((resolve) => {
              window.__checkinDigestQA.release = resolve;
            });
          return digest;
        };
      }, token);
      await open(a);
      await verify(a);
      await a.page.waitForFunction(() => !!window.__checkinDigestQA.release);
      assert.equal(
        await sessionPicker(a.page).isDisabled(),
        true,
        "the original target must be locked throughout credential preparation",
      );
      assert.equal(
        await a.page.getByRole("button", { name: "正在核验…", exact: true }).isDisabled(),
        true,
      );
      await a.page.getByRole("link", { name: "活动管理", exact: true }).click();
      await a.page.waitForURL(origin + "/activities");
      await a.page.evaluate(() => window.__checkinDigestQA.release());
      await a.page.waitForTimeout(500);
      assert.equal(
        a.state.verifications.length,
        0,
        "leaving the page before dispatch must cancel the old verification",
      );
      return { actualSHA256: true, syntheticDelay: true, credentialPostsAfterLeave: 0 };
    } finally {
      await a.context.close();
    }
  });
  for (const manual of [false, true]) await check(manual ? "manual typing cancels delayed camera verification" : "real jsQR fallback decodes synthetic video when worker never responds", async () => {
    const code = qr(0, "M");
    code.addData(token);
    code.make();
    const dataURL =
      "data:image/svg+xml;base64," +
      Buffer.from(code.createSvgTag({ cellSize: 6, margin: 24 })).toString("base64");
    const a = await actor();
    try {
      await a.context.addInitScript(({ dataURL, manual }) => {
        delete window.BarcodeDetector;
        const state = { workerDecodeRequests: 0, track: null, delayedVerify: null };
        window.__checkinFallbackQA = state;
        if (manual) {
          const schedule = window.setTimeout.bind(window);
          window.setTimeout = (callback, delay, ...args) => {
            if (delay !== 180 || !state.track) return schedule(callback, delay, ...args);
            state.delayedVerify = () => callback(...args);
            return schedule(() => {}, 0);
          };
        }
        window.Worker = class extends EventTarget {
          postMessage(message) {
            if (message.type === "decode") window.__checkinFallbackQA.workerDecodeRequests++;
          }
          terminate() {}
        };
        navigator.mediaDevices.getUserMedia = async () => {
          const image = new Image();
          image.src = dataURL;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = 400;
          canvas.height = 400;
          const draw = () => {
            const context = canvas.getContext("2d");
            context.fillStyle = "white";
            context.fillRect(0, 0, 400, 400);
            context.drawImage(image, 0, 0, 400, 400);
          };
          draw();
          const timer = setInterval(draw, 100);
          const stream = canvas.captureStream(10);
          window.__checkinFallbackQA.track = stream.getVideoTracks()[0];
          stream.getVideoTracks()[0].addEventListener("ended", () => clearInterval(timer));
          return stream;
        };
      }, { dataURL, manual });
      await open(a);
      await a.page.getByRole("button", { name: "开始扫码", exact: true }).click();
      if (manual) {
        await a.page.waitForFunction(() => !!window.__checkinFallbackQA.delayedVerify);
        const input = manualInput(a.page, "扫码结果");
        await input.fill(manualToken);
        // Simulate a callback already queued when the operator took over.
        await a.page.evaluate(() => window.__checkinFallbackQA.delayedVerify());
        await a.page.waitForTimeout(500);
        assert.equal(a.state.verifications.length, 0, "late auto-verification must not post");
        assert.equal(await input.inputValue(), manualToken);
        await a.page.getByRole("button", { name: "核验签到凭证", exact: true }).click();
      }
      await a.page.getByRole("button", { name: "确认签到", exact: true }).waitFor();
      assert.equal(a.state.verifications.length, 1);
      assert.equal(a.state.verifications[0].body.presented_value, manual ? manualToken : token);
      assert.equal(a.state.verifications[0].body.presented_kind, "qr_token");
      assert.equal(a.state.records.length, 0);
      assert.equal(
        await a.page.evaluate(() => window.__checkinFallbackQA.track.readyState),
        "ended",
      );
      return {
        actualVideoFramesAndJsQR: true,
        manualInputTookOver: manual,
        workerResultsDelivered: 0,
        verificationPosts: 1,
        explicitConfirmationRequired: true,
        streamReleased: true,
      };
    } finally {
      await a.context.close();
    }
  });
  await check(
    "synthetic QR image is decoded by real image pipeline and never stores raw credential",
    async () => {
      const code = qr(0, "M");
      code.addData(token);
      code.make();
      const bytes = await png(code.createSvgTag({ cellSize: 6, margin: 24 }));
      const a = await actor();
      try {
        await open(a);
        await a.page
          .getByLabel("选择二维码图片识别")
          .setInputFiles({ name: "synthetic-qr.png", mimeType: "image/png", buffer: bytes });
        await a.page.getByRole("button", { name: "确认签到", exact: true }).waitFor();
        assert.equal(a.state.verifications.length, 1);
        assert.equal(a.state.verifications[0].body.presented_value, token);
        assert.equal(a.state.verifications[0].body.presented_kind, "qr_token");
        assert.equal(a.state.records.length, 0);
        assert.equal(
          (await a.page.evaluate(() => JSON.stringify(sessionStorage))).includes(token),
          false,
        );
        return {
          realImageDecode: true,
          explicitConfirmationRequired: true,
          noRawCredentialInStorage: true,
        };
      } finally {
        await a.context.close();
      }
    },
  );
  assert.deepEqual(errors, []);
  console.log("PASS checkin UI: " + rows.length + " isolated scenarios");
} finally {
  if (browser) await browser.close();
  const stopped =
    server.exitCode !== null
      ? Promise.resolve()
      : new Promise((resolve) => server.once("exit", resolve));
  server.kill();
  await stopped;
}
