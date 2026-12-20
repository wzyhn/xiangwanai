// Synthetic HTTP contracts in real Edge; never forwards financial writes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import net from "node:net";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { newIsolatedOperatorContext } from "./isolated-operator-session.mjs";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.XIANGWAN_PLAYWRIGHT_MODULE || "playwright");
const cwd = fileURLToPath(new URL("../", import.meta.url));
const out =
  process.env.XIANGWAN_VERIFY_ARTIFACTS ||
  fileURLToPath(new URL("../../../.plan/xiangwan-refund-actions/", import.meta.url));
await fs.mkdir(out, { recursive: true });
const id = (n) => "dddddddd-dddd-4ddd-8ddd-" + String(n).padStart(12, "0"),
  delay = (ms) => new Promise((r) => setTimeout(r, ms));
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
let tail = "";
for (const s of [server.stdout, server.stderr])
  s.on("data", (b) => (tail = (tail + b).slice(-3000)));
let browser;
const results = [],
  errors = [];
const cases = new Map(),
  receipts = new Map(),
  manualFaults = new Map(),
  automaticFaults = new Map(),
  writes = [];
let loseOnce = false;
function fresh(n) {
  const c = {
    case_id: id(n),
    order_id: id(n + 100),
    registration_id: id(n + 200),
    instance_id: id(1),
    session_id: id(2),
    series_title: "隔离系列",
    instance_title: "隔离退款操作",
    session_title: "测试场次",
    contact_name: "测*",
    contact_phone: "138****0000",
    status: "pending_manual",
    reason_code: "user_cancelled",
    requested_refund_cents: "100",
    successful_refund_cents: "0",
    version: 1,
    created_at: "2026-10-28T00:00:00Z",
    updated_at: "2026-10-28T00:00:00Z",
    events: [],
    handler: null,
  };
  cases.set(c.case_id, c);
  return c;
}
async function actor(number, capability) {
  const context = await newIsolatedOperatorContext(browser, origin, {
    viewport: { width: 390, height: 844 },
    serviceWorkers: "block",
  });
  const principal = id(number);
  let identityGate = null;
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    try {
      const req = route.request(),
        path = new URL(req.url()).pathname.replace("/api/v1/xiangwan/admin", ""),
        reply = (data) => route.fulfill({ json: { code: 0, message: "ok", data } });
      const reject = (status, message) =>
        route.fulfill({ status, json: { code: status, message } });
      if (path === "/auth/status") {
        if (identityGate) {
          identityGate.notify();
          await identityGate.wait;
        }
        return reply({
          enabled: true,
          authenticated: true,
          principal_id: principal,
          grants: [{ capability, scope_type: "tenant" }],
        });
      }
      if(path.endsWith("/automatic-execution") && req.method()==="GET") {
        const c=cases.get(path.split("/")[2]);
        return reply(c?.automatic || {available:false,unavailable_reason:"isolated automatic refunds off"});
      }
      if(path.endsWith("/automatic-approvals") && req.method()==="POST") {
        const c=cases.get(path.split("/")[2]);
        const body=req.postDataJSON();
        const key=req.headers()["x-operation-key"] || req.headers()["idempotency-key"];
        assert.equal(req.headers()["x-xiangwan-csrf-token"], "isolated-admin-csrf");
        c.automaticWrites ||= [];
        c.automaticWrites.push({key,body,principal});
        const old=receipts.get(key);
        if(old) {
          assert.deepEqual(body,old.body);
          assert.equal(principal,old.principal);
        }
        const fault = automaticFaults.get(c.case_id);
        if (fault) {
          automaticFaults.delete(c.case_id);
          return fault.status ? reject(fault.status, fault.message) : reply(fault.receipt);
        }
        if(old) return reply(old.receipt);
        assert.equal(body.expected_version,1);
        const execution={status:"queued",refund_cents:body.refund_cents,out_refund_no:"XWR"+c.case_id.replaceAll("-", ""),attempt_count:0,last_error:"",updated_at:new Date().toISOString()};
        c.status="processing"; c.version++;
        c.automatic={available:false,execution};
        receipts.set(key,{body,principal,receipt:execution});
        return route.abort("connectionreset");
      }
      const match = /^\/refund-cases\/([^/]+)(\/actions)?$/.exec(path),
        c = match && cases.get(match[1]);
      if (!c) return reject(404, "undefined isolated route");
      if (req.method() === "GET")
        return reply({ case: { ...c, events: undefined, handler: undefined }, events: c.events,
          manual_actions_allowed:!c.automatic?.execution || c.automatic.execution.status==="CLOSED",
          original_payment_merchant_suffix:"7123",coupon_adjustment_pending:!!c.couponPending });
      assert.ok(match[2]);
      const body = req.postDataJSON(),
        key = req.headers()["x-operation-key"] || req.headers()["idempotency-key"];
      assert.match(key, /^[0-9a-f-]{14}4[0-9a-f-]{21}$/);
      assert.equal(req.headers()["x-xiangwan-csrf-token"], "isolated-admin-csrf");
      const old = receipts.get(key);
      writes.push({ case: c.case_id, principal, body, key });
      if (old) {
        assert.equal(old.body, JSON.stringify(body));
        assert.equal(principal, old.principal);
      }
      const fault = manualFaults.get(c.case_id);
      if (fault) {
        manualFaults.delete(c.case_id);
        return fault.status ? reject(fault.status, fault.message) : reply(fault.receipt);
      }
      if (old) {
        return reply({
          case_id: c.case_id,
          status: c.status,
          version: c.version,
          successful_refund_cents: c.successful_refund_cents,
          event_sequence: old.receipt.event_sequence,
        });
      }
      if (body.expected_version !== c.version) return reject(409, "isolated version conflict");
      const before = c.status,
        a = body.action;
      if (a === "start") {
        assert.ok(["pending_manual", "failed"].includes(before));
        c.handler = principal;
        c.status = "processing";
      } else if (a === "fail") {
        assert.equal(before, "processing");
        assert.ok(body.failure_reason);
        c.status = "failed";
      } else if (a === "reject") {
        assert.equal(capability, "super_admin");
        assert.ok(body.failure_reason);
        c.status = "rejected";
      } else if (a === "complete") {
        if (capability !== "super_admin" || principal === c.handler)
          return reject(403, "必须另一名超级管理员核对");
        assert.equal(body.successful_refund_cents, c.requested_refund_cents);
        assert.ok(body.external_refund_id && body.evidence_reference);
        c.status = "refunded";
        c.successful_refund_cents = c.requested_refund_cents;
      } else throw Error("unknown action");
      c.version++;
      c.events.push({
        sequence: c.version - 1,
        type: {
          start: "processing_started",
          fail: "refund_failed",
          reject: "refund_rejected",
          complete: "refund_completed",
        }[a],
        from_status: before,
        to_status: c.status,
        successful_refund_cents: c.successful_refund_cents,
        resulting_refund_version: c.version,
        occurred_at: new Date().toISOString(),
      });
      const receipt = {
        case_id: c.case_id,
        status: c.status,
        version: c.version,
        successful_refund_cents: c.successful_refund_cents,
        event_sequence: c.version - 1,
      };
      receipts.set(key, { body: JSON.stringify(body), principal, receipt });
      if (loseOnce) {
        loseOnce = false;
        return route.abort("failed");
      }
      return reply(receipt);
    } catch (error) {
      errors.push(error.message);
      await route.fulfill({
        status: 500,
        json: { code: 500, message: "isolated harness assertion failed" },
      });
    }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept());
  return { context, page, principal, delayIdentity() {
    let notify, release;
    const started = new Promise((resolve) => { notify = resolve; });
    const wait = new Promise((resolve) => { release = resolve; });
    identityGate = { notify, wait };
    return { started, release() { identityGate = null; release(); } };
  } };
}
async function open(a, c) {
  await a.page.goto(origin + "/refunds/" + c.case_id);
  await a.page.getByRole("heading", { name: "处理时间线", exact: true }).waitFor();
  assert.equal(await a.page.getByRole("heading",{name:"微信原路退款",exact:true}).count(),1,"rerenders must retain a single automatic panel");
}
function readRecovery(page, key) {
  return page.evaluate((key) => sessionStorage.getItem(key), key);
}
async function choose(a, label) {
  await a.page.getByRole("button", { name: label, exact: true }).click();
  await a.page.locator(".refund-action-form").waitFor();
}
async function submit(a, label, confirm = false) {
  await a.page
    .locator(".refund-action-form")
    .getByRole("button", { name: label, exact: true })
    .click();
  if (confirm) {
    const dialog = a.page.getByRole("dialog", { name: "确认退款操作" });
    await dialog.getByRole("button", { name: "确认登记", exact: true }).click();
  }
}
async function assertRequired(control, maxLength) {
  assert.equal(await control.getAttribute("aria-required"), "true");
  assert.equal(await control.evaluate((input) => input.required), true);
  if (maxLength !== undefined) {
    assert.equal(await control.evaluate((input) => input.maxLength), maxLength);
  }
}
async function proof(a) {
  await a.page.getByRole("textbox", { name: "外部退款单号" }).fill("SYNTHETIC-REFUND-ONLY");
  const reference = a.page.getByRole("textbox", { name: "官方记录引用" });
  await reference.fill("synthetic://not-real-provider-evidence");
  await reference.press("Tab");
  const check = a.page.getByRole("checkbox", { name: /我已核对渠道状态/ });
  assert.equal(await check.evaluate((input) => input === document.activeElement), true);
  await a.page.keyboard.press("Space");
  assert.equal(await check.isChecked(), true);
}
async function check(name, fn) {
  await fn();
  results.push({
    name,
    status: "PASSED",
    scope: "G real Edge with explicit synthetic auth/API; no financial provider effects",
  });
  await fs.writeFile(out + "/financial-ui.json", JSON.stringify({ results, errors }, null, 2));
  console.log("PASS " + name);
}
try {
  for (let n = 0; n < 120; n++) {
    if (server.exitCode !== null) throw Error(tail);
    try {
      if ((await fetch(origin + "/login")).ok) break;
    } catch {}
    await delay(100);
  }
  browser = await chromium.launch({
    headless: true,
    ...(process.env.XIANGWAN_BROWSER_EXECUTABLE
      ? { executablePath: process.env.XIANGWAN_BROWSER_EXECUTABLE }
      : {}),
  });
  const finance = await actor(901, "finance"),
    superA = await actor(902, "super_admin"),
    superB = await actor(903, "super_admin");
  await check(
    "finance claim, required failure reason, failure and a new business attempt",
    async () => {
      const c = fresh(10);
      await open(finance, c);
      assert.equal(
        await finance.page.getByRole("button", { name: "确认已退款", exact: true }).count(),
        0,
      );
      await choose(finance, "开始处理");
      const key = "xiangwan-admin-refund-action:" + c.case_id;
      manualFaults.set(c.case_id, { status: 409, message: "isolated stale version before any commit" });
      await submit(finance, "开始处理");
      await finance.page.getByText("内容已更新，请刷新后重试", { exact: true }).waitFor();
      assert.equal(await readRecovery(finance.page, key), null);
      assert.equal(c.events.length, 0);
      const rejectedKey = writes.at(-1).key;
      await submit(finance, "开始处理");
      await finance.page.getByRole("button", { name: "登记处理失败", exact: true }).waitFor();
      assert.notEqual(writes.at(-1).key, rejectedKey);
      await choose(finance, "登记处理失败");
      const before = writes.length;
      await submit(finance, "登记处理失败");
      await finance.page.getByText("请填写处理原因。", { exact: true }).waitFor();
      assert.equal(writes.length, before);
      const reason = finance.page.getByRole("textbox", { name: "渠道失败或无法核实的原因", exact: true });
      await assertRequired(reason, 500);
      await reason.fill("合成渠道未完成");
      await submit(finance, "登记处理失败");
      await finance.page.getByRole("button", { name: "开始处理", exact: true }).waitFor();
      const failedKey = writes.at(-1).key;
      await choose(finance, "开始处理");
      await submit(finance, "开始处理");
      await finance.page.getByRole("button", { name: "登记处理失败", exact: true }).waitFor();
      assert.notEqual(writes.at(-1).key, failedKey);
      assert.equal(c.status, "processing");
    },
  );
  await check(
    "same handler denied; independent reviewer validates proof then reads terminal timeline",
    async () => {
      const c = fresh(11);
      await open(superA, c);
      await choose(superA, "开始处理");
      await submit(superA, "开始处理");
      await superA.page.getByRole("button", { name: "确认已退款", exact: true }).waitFor();
      await choose(superA, "确认已退款");
      const before = writes.length;
      await submit(superA, "确认已退款");
      await superA.page.getByText(/请核对商户渠道的最终成功结果，并填写/).waitFor();
      assert.equal(writes.length, before);
      await proof(superA);
      await submit(superA, "确认已退款");
      const dialog = superA.page.getByRole("dialog", { name: "确认退款操作" });
      await dialog.getByText(/金额为 ¥1.00/).waitFor();
      await dialog.getByRole("button", { name: "取消", exact: true }).click();
      assert.equal(writes.length, before);
      assert.equal(await superA.page.getByRole("textbox", { name: "外部退款单号" }).inputValue(), "SYNTHETIC-REFUND-ONLY");
      await submit(superA, "确认已退款", true);
      await superA.page.getByText(/必须另一名超级管理员核对/).waitFor();
      assert.equal(c.status, "processing");
      await open(superB, c);
      await choose(superB, "确认已退款");
      const page = superB.page;
      await assertRequired(page.getByRole("textbox", { name: "外部退款单号", exact: true }), 128);
      await assertRequired(page.getByRole("textbox", { name: "官方记录引用", exact: true }), 500);
      await assertRequired(page.getByRole("checkbox", { name: /我已核对渠道状态/ }));
      await page.setViewportSize({ width: 320, height: 800 });
      try {
        const form = page.locator(".refund-action-form");
        assert.equal(await form.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
        assert.ok(await form.locator(".refund-evidence-check").evaluate((label) => label.offsetHeight) >= 44);
        await form.screenshot({ path: out + "/refund-manual-form-mobile.png" });
      } finally {
        await page.setViewportSize({ width: 390, height: 844 });
      }
      await proof(superB);
      await submit(superB, "确认已退款", true);
      await superB.page.getByText("已退款", { exact: true }).first().waitFor();
      await superB.page.waitForFunction(
        (key) => sessionStorage.getItem(key) === null,
        "xiangwan-admin-refund-action:" + c.case_id,
      );
      assert.equal(c.status, "refunded");
      await superB.page.reload();
      await superB.page.getByRole("heading", { name: "处理时间线", exact: true }).waitFor();
      const timeline = page.locator(".admin-tdesign-table table");
      await timeline.getByRole("cell", { name: /退款完成$/ }).waitFor();
      assert.deepEqual(await timeline.locator('td[data-label="事件"]').allTextContents(),
        ["创建退款记录", "开始处理", "退款完成"]);
      assert.deepEqual(await timeline.locator('td[data-label="已退金额"]').allTextContents(), ["—", "—", "¥1.00"]);
      await timeline.screenshot({ path: out + "/refund-history-terminal-390.png" });
      assert.equal(
        await superB.page.getByRole("button", { name: "确认已退款", exact: true }).count(),
        0,
      );
    },
  );
  await check("double tap retains the exact event through a higher terminal case and missing or wrong event sequence", async () => {
    const c = fresh(31);
    await open(finance, c);
    await choose(finance, "开始处理");
    const button = finance.page.locator(".refund-action-form").getByRole("button", { name: "开始处理", exact: true });
    const gate = finance.delayIdentity();
    const currentWrites = () => writes.filter((write) => write.case === c.case_id);
    loseOnce = true;
    try {
      await button.evaluate((control) => { control.click(); control.click(); });
      await Promise.race([gate.started, delay(4000).then(() => { throw Error("身份核验未开始"); })]);
      assert.equal(currentWrites().length, 0);
      assert.equal(await finance.page.locator(".refund-action-form").getByRole("button", { name: "正在提交…", exact: true }).isDisabled(), true);
    } finally {
      gate.release();
    }
    const retry = finance.page.getByRole("button", { name: "使用原操作键重试开始处理", exact: true });
    await retry.waitFor();
    await finance.page.waitForFunction(() => !document.querySelector(".refund-action-form button")?.disabled);
    assert.equal(currentWrites().length, 1);
    const original = currentWrites()[0];
    const key = "xiangwan-admin-refund-action:" + c.case_id;
    const raw = await readRecovery(finance.page, key);
    assert.ok(raw?.includes(original.key));
    await finance.page.getByRole("button", { name: "已核对，清除待核对操作", exact: true }).click();
    await finance.page.getByRole("dialog", { name: "确认退款操作" }).getByRole("button", { name: "取消", exact: true }).click();
    assert.equal(await retry.isVisible(), true);
    await open(superB, c);
    await choose(superB, "确认已退款");
    await proof(superB);
    await submit(superB, "确认已退款", true);
    await superB.page.locator(".detail-hero").getByText("已退款", { exact: true }).waitFor();
    assert.ok(c.version > original.body.expected_version + 1);
    const completion = currentWrites()[1];
    await finance.page.reload();
    await finance.page.locator(".detail-hero").getByText("已退款", { exact: true }).waitFor();
    for (const event_sequence of [undefined, c.version - 1]) {
      manualFaults.set(c.case_id, { receipt: {
        case_id: c.case_id, status: c.status, version: c.version,
        successful_refund_cents: c.successful_refund_cents, event_sequence,
      } });
      await retry.click();
      await finance.page.getByText(/服务返回的退款回执与当前记录不匹配/).waitFor();
      assert.equal(await readRecovery(finance.page, key), raw);
    }
    await retry.click();
    await finance.page.getByText("开始处理的回执已核对。", { exact: true }).waitFor();
    assert.equal(await readRecovery(finance.page, key), null);
    await finance.page.locator(".detail-hero").getByText("已退款", { exact: true }).waitFor();
    assert.deepEqual(currentWrites(), [original, completion, original, original, original]);
    assert.equal(c.events.length, 2);
  });
  await check("business rejection requires reason and stays terminal after reload", async () => {
    const c = fresh(12);
    await open(superB, c);
    await choose(superB, "登记不予退款");
    let before = writes.length;
    await submit(superB, "登记不予退款");
    await superB.page.getByText("请填写处理原因。", { exact: true }).waitFor();
    assert.equal(writes.length, before);
    await superB.page
      .getByRole("textbox", { name: /确实无需退款的业务依据/ })
      .fill("合成业务依据，仅隔离夹具");
    await submit(superB, "登记不予退款", true);
    await superB.page.getByText("不予退款", { exact: true }).first().waitFor();
    await superB.page.waitForFunction(
      (key) => sessionStorage.getItem(key) === null,
      "xiangwan-admin-refund-action:" + c.case_id,
    );
    assert.equal(c.status, "rejected");
    await superB.page.reload();
    await superB.page.getByRole("heading", { name: "处理时间线", exact: true }).waitFor();
    assert.equal(
      await superB.page.getByRole("button", { name: "登记不予退款", exact: true }).count(),
      0,
    );
  });
  await check(
    "committed completion response loss reuses original key/version after proof reentry",
    async () => {
      const c = fresh(13);
      c.status = "processing";
      c.handler = superA.principal;
      await open(superB, c);
      await choose(superB, "确认已退款");
      await proof(superB);
      loseOnce = true;
      await submit(superB, "确认已退款", true);
      await superB.page.getByText(/结果尚未确认/).waitFor();
      const original = writes.at(-1);
      assert.equal(c.events.length, 1);
      const stored = await superB.page.evaluate(
        (key) => sessionStorage.getItem(key),
        "xiangwan-admin-refund-action:" + c.case_id,
      );
      assert.ok(stored?.includes(original.key));
      assert.ok(!stored.includes(original.body.external_refund_id));
      assert.ok(!stored.includes(original.body.evidence_reference));
      await superB.page.reload();
      await superB.page
        .getByRole("button", { name: "使用原操作键重试确认已退款", exact: true })
        .waitFor();
      assert.equal(await superB.page.getByRole("textbox", { name: "外部退款单号" }).inputValue(), "");
      assert.equal(await superB.page.getByRole("textbox", { name: "官方记录引用" }).inputValue(), "");
      assert.equal(await superB.page.getByRole("checkbox", { name: /我已核对渠道状态/ }).isChecked(), false);
      await proof(superB);
      await submit(superB, "使用原操作键重试确认已退款", true);
      await superB.page.getByText("已退款", { exact: true }).first().waitFor();
      await superB.page.waitForFunction(
        (key) => sessionStorage.getItem(key) === null,
        "xiangwan-admin-refund-action:" + c.case_id,
      );
      assert.equal(writes.at(-1).key, original.key);
      assert.deepEqual(writes.at(-1).body, original.body);
      assert.equal(c.events.length, 1);
    },
  );
  await check("unknown pre-commit completion keeps an exact digest and preserves generic replay conflicts", async () => {
    const c = fresh(35);
    c.status = "processing";
    c.version = 2;
    c.handler = superA.principal;
    await open(superB, c);
    const { page } = superB;
    await choose(superB, "确认已退款");
    await proof(superB);
    manualFaults.set(c.case_id, { status: 503, message: "isolated pre-commit unavailable" });
    await submit(superB, "确认已退款", true);
    await page.getByText(/结果尚未确认/).waitFor();
    const original = writes.at(-1);
    const key = "xiangwan-admin-refund-action:" + c.case_id;
    const saved = await readRecovery(page, key);
    const envelope = JSON.parse(saved);
    assert.equal(envelope.owner, superB.principal);
    assert.deepEqual(JSON.parse(envelope.request), {
      caseId: c.case_id, action: "complete", expectedVersion: 2, operationKey: original.key,
      bodyDigest: createHash("sha256").update(JSON.stringify(original.body)).digest("hex"),
    });
    await page.reload();
    const retryLabel = "使用原操作键重试确认已退款";
    await page.getByRole("button", { name: retryLabel, exact: true }).waitFor();
    await proof(superB);
    const refundId = page.getByRole("textbox", { name: "外部退款单号", exact: true });
    await refundId.fill("DIFFERENT-SYNTHETIC-PROOF");
    const currentWrites = () => writes.filter((write) => write.case === c.case_id);
    await submit(superB, retryLabel, true);
    await page.getByText(/填写的内容与原退款请求不一致/).waitFor();
    assert.deepEqual(currentWrites(), [original]);
    assert.equal(await readRecovery(page, key), saved);
    assert.equal(c.events.length, 0);
    await refundId.fill(original.body.external_refund_id);
    for (const [status, message] of [[403, "当前账号没有此操作权限"], [409, "内容已更新，请刷新后重试"]]) {
      manualFaults.set(c.case_id, { status, message: `isolated unresolved manual ${status}` });
      await submit(superB, retryLabel, true);
      await page.getByText(new RegExp(message)).waitFor();
      assert.equal(await readRecovery(page, key), saved);
      assert.equal(c.events.length, 0);
    }
    await submit(superB, retryLabel, true);
    await page.getByText("确认已退款的回执已核对。", { exact: true }).waitFor();
    assert.equal(await readRecovery(page, key), null);
    assert.deepEqual(currentWrites(), [original, original, original, original]);
    assert.equal(c.events.length, 1);
  });
  await check("legacy manual start replays its fixed body and legacy financial proof stays in timeline review", async () => {
    const start = fresh(36);
    await open(finance, start);
    await choose(finance, "开始处理");
    loseOnce = true;
    await submit(finance, "开始处理");
    await finance.page.getByText(/结果尚未确认/).waitFor();
    const first = writes.at(-1);
    const startKey = "xiangwan-admin-refund-action:" + start.case_id;
    await finance.page.evaluate((key) => {
      const envelope = JSON.parse(sessionStorage.getItem(key));
      const request = JSON.parse(envelope.request);
      delete request.bodyDigest;
      sessionStorage.setItem(key, JSON.stringify({ ...envelope, request: JSON.stringify(request) }));
    }, startKey);
    await finance.page.reload();
    await finance.page.getByRole("button", { name: "使用原操作键重试开始处理", exact: true }).click();
    await finance.page.getByText("开始处理的回执已核对。", { exact: true }).waitFor();
    assert.deepEqual(writes.at(-1), first);
    assert.equal(start.events.length, 1);
    assert.equal(await readRecovery(finance.page, startKey), null);

    const legacy = fresh(37);
    legacy.status = "processing";
    legacy.version = 2;
    await open(superB, legacy);
    const { page } = superB;
    const key = "xiangwan-admin-refund-action:" + legacy.case_id;
    const raw = JSON.stringify({ owner: superB.principal, request: JSON.stringify({
      caseId: legacy.case_id, action: "complete", expectedVersion: 2, operationKey: id(570),
    }) });
    await page.evaluate(({ key, raw }) => sessionStorage.setItem(key, raw), { key, raw });
    await page.reload();
    await page.getByText(/旧记录缺少请求摘要/).waitFor();
    await page.getByRole("heading", { name: "处理时间线", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "使用原操作键重试确认已退款", exact: true }).count(), 0);
    assert.equal(await page.getByRole("textbox", { name: "外部退款单号", exact: true }).count(), 0);
    await page.getByRole("button", { name: "已核对，清除待核对操作", exact: true }).click();
    await page.getByRole("dialog", { name: "确认退款操作" }).getByRole("button", { name: "取消", exact: true }).click();
    assert.equal(await readRecovery(page, key), raw);
    assert.equal(writes.some((write) => write.case === legacy.case_id), false);
  });
  await check("automatic approval keeps exact decimals, survives replay conflicts and checks the immutable approval receipt", async () => {
    const c = fresh(20);
    c.automatic = { available: true };
    await open(finance, c);
    const page = finance.page;
    const amount = page.getByRole("textbox", { name: "退款金额（元）", exact: true });
    const note = page.getByRole("textbox", { name: "审核说明", exact: true });
    const confirmation = page.getByRole("checkbox", { name: /已核对本笔金额/ });
    const confirmationLabel = page.locator(".automatic-refund-form label.refund-evidence-check");
    const approve = page.getByRole("button", { name: "核对并批准退款", exact: true });
    const retry = page.getByRole("button", { name: "核对并重试原批准请求", exact: true });
    const policyNote = "隔离的部分退款政策";
    await assertRequired(amount);
    await assertRequired(note, 1000);
    await assertRequired(confirmation);
    assert.equal(await amount.getAttribute("inputmode"), "decimal");
    await amount.fill("");
    assert.equal(await amount.inputValue(), "", "an empty amount must remain editable");
    await amount.pressSequentially("0.");
    assert.equal(await amount.inputValue(), "0.", "a trailing decimal point must remain editable");
    await amount.pressSequentially("501");
    assert.equal(await amount.inputValue(), "0.501");
    await note.fill(policyNote);
    await confirmationLabel.click();
    assert.equal(await confirmation.isChecked(), true);
    await approve.click();
    await page.getByText("请输入不超过申请金额的退款金额，最多两位小数。", { exact: true }).waitFor();
    assert.equal(c.automaticWrites, undefined);
    await amount.fill("0.50");
    await page.getByText(/本次为部分退款/).waitFor();
    await page.setViewportSize({ width: 1280, height: 960 });
    try {
      await page.locator(".automatic-refund-form").screenshot({ path: out + "/refund-automatic-form-desktop.png" });
    } finally {
      await page.setViewportSize({ width: 390, height: 844 });
    }
    const lost = page.waitForEvent("requestfailed", (request) => request.url().endsWith("/automatic-approvals"));
    await approve.click();
    await lost;
    await retry.waitFor();
    const original = c.automaticWrites[0];
    assert.equal(original.body.refund_cents, "50");
    const key = "xiangwan-automatic-refund-v1:" + c.case_id;
    const stored = await readRecovery(page, key);
    assert.ok(stored?.includes(original.key));
    assert.ok(!stored.includes(policyNote));
    await page.reload();
    await retry.waitFor();
    assert.equal(await amount.isDisabled(), true);
    assert.equal(await amount.inputValue(), "0.50");
    assert.equal(await note.inputValue(), "");
    assert.equal(await confirmation.isChecked(), false);
    assert.equal(await retry.isDisabled(), true);
    await note.fill("与原退款说明不同");
    await confirmationLabel.click();
    await retry.click();
    await page.getByText(/请逐字重新填写原审核说明/).waitFor();
    assert.equal(c.automaticWrites.length, 1);
    await note.fill(policyNote);
    for (const [status, message] of [[403, "当前账号没有此操作权限"], [409, "内容已更新，请刷新后重试"]]) {
      automaticFaults.set(c.case_id, { status, message: `isolated unresolved automatic ${status}` });
      await retry.click();
      await page.getByText(message, { exact: true }).waitFor();
      assert.equal(await readRecovery(page, key), stored);
    }
    const approval = c.automatic.execution;
    c.automatic.execution={...approval,status:"SUCCESS",attempt_count:1};
    c.status="refunded"; c.successful_refund_cents="50"; c.version++;
    await page.getByRole("button",{name:"刷新渠道状态",exact:true}).click();
    await page.getByText("微信确认退款成功",{exact:true}).waitFor();
    await page.locator(".detail-hero").getByText("已部分退款", { exact: true }).waitFor();
    for (const receipt of [
      { ...approval, out_refund_no: "XWR" + id(99).replaceAll("-", "") },
      c.automatic.execution,
    ]) {
      automaticFaults.set(c.case_id, { receipt });
      await retry.click();
      await page.getByText(/微信退款批准回执无法核对/).waitFor();
      assert.equal(await readRecovery(page, key), stored);
    }
    await retry.click();
    await page.getByText("已核对微信退款批准回执。", { exact: true }).waitFor();
    await note.waitFor({ state: "hidden" });
    assert.equal(await readRecovery(page, key), null);
    assert.deepEqual(c.automaticWrites, Array(6).fill(original));
    await page.getByText("微信确认退款成功",{exact:true}).waitFor();
    await page.locator(".detail-hero").getByText("已部分退款", { exact: true }).waitFor();
    await page.locator(".fact-grid article").filter({ hasText: "已退金额" }).getByText("¥0.50", { exact: true }).waitFor();
    await page.getByText("正在更新退款详情…", { exact: true }).waitFor({ state: "hidden" });
    await page.screenshot({ path: out + "/refund-terminal-mobile.png", fullPage: true });
  });
  await check("channel close refreshes manual eligibility on the same page", async () => {
    const c = fresh(33);
    c.status = "processing";
    c.version = 2;
    c.automatic = { available: false, execution: {
      status: "PROCESSING", refund_cents: "100", out_refund_no: "XWR" + c.case_id,
      updated_at: c.updated_at, attempt_count: 1, last_error: "",
    } };
    await open(finance, c);
    const page = finance.page;
    await page.getByText("微信退款处理中", { exact: true }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "人工退款处理", exact: true }).count(), 0);
    c.automatic.execution.status = "CLOSED";
    c.status = "failed";
    c.version = 3;
    await page.getByRole("button", { name: "刷新渠道状态", exact: true }).click();
    await page.getByText("退款已关闭", { exact: true }).waitFor();
    await page.getByRole("heading", { name: "人工退款处理", exact: true }).waitFor();
    await page.getByRole("button", { name: "开始处理", exact: true }).waitFor();
  });
  await check("cash-complete coupon recovery and original merchant remain visible",async()=>{
    const c=fresh(21);
    c.status="refunded";c.successful_refund_cents="100";c.couponPending=true;
    await open(superB,c);
    await superB.page.getByText(/现金退款已登记成功，优惠券正在补记/).waitFor();
    const pending=fresh(22);
    await open(finance,pending);
    await finance.page.getByText(/原支付商户尾号 7123/).waitFor();
  });
  assert.deepEqual(errors, []);
  console.log("FINANCIAL_UI_PASS");
} catch (error) {
  const pages = await Promise.all((browser?.contexts() ?? []).flatMap(c => c.pages()).map(async page => ({
    url:page.url(),text:(await page.locator("body").innerText().catch(()=>"unavailable")).slice(0,6000)
  })));
  await fs.writeFile(
    out + "/financial-ui-failure.json",
    JSON.stringify({ error: error.message, results, errors, pages }, null, 2),
  );
  throw error;
} finally {
  await browser?.close();
  server.kill();
  await new Promise((resolve) => {
    if (server.exitCode !== null) return resolve();
    server.once("exit", resolve);
    setTimeout(resolve, 3000);
  });
}
