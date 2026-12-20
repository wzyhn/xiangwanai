import { chooseActivityOption, newIsolatedOperatorContext } from "./isolated-operator-session.mjs";
// Built UI + intercepted contracts. No live accounts or business writes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import net from "node:net";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.XIANGWAN_PLAYWRIGHT_MODULE || "playwright");
const cwd = fileURLToPath(new URL("../", import.meta.url));
const artifacts =
  process.env.XIANGWAN_VERIFY_ARTIFACTS ||
  fileURLToPath(new URL("../../../.plan/xiangwan-admin-crud/", import.meta.url));
const id = (n) => `55555555-5555-4555-8555-${String(n).padStart(12, "0")}`;
const at = "2026-10-07T01:30:00Z";
const series = {
  id: id(1),
  title: "手机运营系列",
  activity_type: "course",
  status: "active",
  version: 1,
  is_recurring: true,
  home_visible: true,
};
const instance = (n) => ({
  id: id(100 + n),
  series_id: series.id,
  title: `手机往期活动${n}`,
  status: "completed",
  activity_type: "course",
  version: 1,
  presentation_revision: 1,
  publication_version: 1,
  updated_at: at,
  quick_tag_codes: [],
  detail_blocks: [],
});
const instances = Array.from({ length: 25 }, (_, n) => ({
  instance: instance(n),
  series_title: series.title,
  session_count: 1,
  past_eligible: true,
  review: {
    status: ["not_started", "draft", "published", "unpublished_changes"][n % 4],
    updated_at: at,
  },
}));
const reg = {
  id: id(3),
  series_id: series.id,
  instance_id: id(100),
  session_id: id(2),
  instance_title: "手机测试活动",
  session_title: "真实上午场",
  session_start_at: at,
  session_end_at: "2026-10-07T03:30:00Z",
  contact_name: "王**",
  contact_phone: "+86****8000",
  participation_status: "confirmed",
  payment_status: "settled_zero",
  checkin_status: "not_checked_in",
  created_at: at,
};
const trade = {
  order_id: id(5),
  case_id: id(6),
  registration_id: id(3),
  contact_name: "王**",
  contact_phone: "+86****8000",
  instance_title: "金额与按钮完整显示测试活动",
  series_title: series.title,
  session_title: "上午场",
  payment_status: "paid_confirmed",
  original_price_cents: "10000",
  discount_cents: "2000",
  payable_cents: "8000",
  actual_paid_cents: "8000",
  requested_refund_cents: "8000",
  successful_refund_cents: "0",
  status: "pending_manual",
  reason_code: "user_cancelled",
  created_at: at,
  updated_at: at,
};
const registrationSessionOption = `${reg.instance_title} · ${reg.session_title} · 2026/10/07 09:30:00`;
const registrationPageSize = 50;
const registrationGates = new Map();
const answerText = {
  activity_coordination: "合成联络答卷",
  event_followup: "合成回访答卷",
};
const answerGates = new Map();
const directContacts = {
  activity_coordination: { name: "合成报名联络人", phone: "13800138110" },
  onsite_verification: { name: "合成现场核对人", phone: "13800138120" },
};
let currentPage;
let server,
  browser,
  failRegistrations = false,
  delayExport = false,
  delayContact = false,
  includeAnswer = false,
  failOrderDetail = false,
  operator = id(9),
  registrationReadGate = null,
  registrationReadFailure = "",
  registrationContactGate = null,
  wrongContactScope = false,
  onsiteRegistrationView = false,
  positionMode = false,
  registrationTotal = 101,
  auditPageTwo = null,
  couponPageTwo = null,
  changedList = "";
const errors = [],
  requests = [];
async function chooseStatusByKeyboard(page, field, label) {
  const picker = page.getByRole("combobox", { name: field, exact: true });
  await picker.press("ArrowDown");
  const option = page.getByRole("option", { name: label, exact: true });
  await option.waitFor();
  const listbox = await page.getByRole("listbox").boundingBox();
  assert.ok(listbox && listbox.x >= 0 && listbox.x + listbox.width <= page.viewportSize().width + 1);
  const optionId = await option.getAttribute("id");
  assert.ok(optionId);
  for (let step = 0; step < 6 && await picker.getAttribute("aria-activedescendant") !== optionId; step++) {
    await picker.press("ArrowDown");
  }
  assert.equal(await picker.getAttribute("aria-activedescendant"), optionId);
  await picker.press("Enter");
}
async function start() {
  const port = await new Promise((resolve) => {
    const socket = net.createServer();
    socket.listen(0, "127.0.0.1", () => {
      const port = socket.address().port;
      socket.close(() => resolve(port));
    });
  });
  const origin = `http://127.0.0.1:${port}`;
  server = spawn(
    process.execPath,
    [require.resolve("next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd,
      windowsHide: true,
      env: { ...process.env, XIANGWAN_ADMIN_API_ORIGIN: "http://127.0.0.1:1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (v) => (output = (output + v).slice(-2000)));
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error(output);
    try {
      if ((await fetch(origin)).ok) return origin;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error(output);
}
try {
  const origin = await start();
  browser = await chromium.launch({
    headless: true,
    ...(process.env.XIANGWAN_BROWSER_EXECUTABLE
      ? { executablePath: process.env.XIANGWAN_BROWSER_EXECUTABLE }
      : {}),
  });
  const context = await newIsolatedOperatorContext(browser, origin, {
    viewport: { width: 390, height: 700 },
    serviceWorkers: "block",
    acceptDownloads: true,
  });
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname.replace("/api/v1/xiangwan", "");
    requests.push({ path, query: url.search });
    assert.equal(route.request().method(), "GET", "mobile read checks never mutate business data");
    const reply = (data) => route.fulfill({ json: { code: 0, message: "ok", data } });
    const page = (items) =>
      reply({
        items,
        total: items.length,
        page: 1,
        page_size: 100,
        has_more: false,
        status: "pending_manual",
        as_of: at,
      });
    if (path === "/admin/auth/status")
      return reply({
        enabled: true,
        authenticated: true,
        principal_id: operator,
        grants: onsiteRegistrationView
          ? [{ capability: "onsite_checkin", scope_type: "session", scope_id: reg.session_id }]
          : [{ capability: "super_admin", scope_type: "tenant" }],
      });
    if (path.endsWith("/activity-types"))
      return reply({
        items: [{ code: "course", name: "课程", version: 1, series_count: 1, reference_count: 1 }],
      });
    if (path === "/admin/series") return page([series]);
    if (path === "/admin/instances") return page(instances);
    if (path === "/admin/checkin-targets")
      return page([
        {
          series_id: series.id,
          series_title: series.title,
          session_id: id(2),
          instance_id: id(100),
          instance_title: reg.instance_title,
          session_title: reg.session_title,
          session_start_at: at,
        },
      ]);
    if (path === "/admin/registrations") {
      const number = Number(url.searchParams.get("page"));
      const gate = registrationGates.get(number);
      if (gate) await gate;
      if (failRegistrations)
        return route.fulfill({ status: 503, json: { code: 503, message: "isolated unavailable" } });
      const total = positionMode ? registrationTotal : 1;
      return reply({
        items: (number - 1) * registrationPageSize < total ? [reg] : [],
        total,
        page: number,
        page_size: registrationPageSize,
      });
    }
    if (path === "/admin/registrations/answer-export") {
      if (delayExport) await new Promise((r) => setTimeout(r, 650));
      return route.fulfill({
        contentType: "text/csv;charset=utf-8",
        body: "\uFEFF报名人,题目,完整答案\n王测试,你的行业,其他：文旅与研学\n王测试,你的期待,一起交流产品设计的完整答案\n",
      });
    }
    if (path === "/admin/registrations/export")
      return route.fulfill({
        contentType: "text/csv;charset=utf-8",
        body:
          "registration_id,contact_phone_masked\n" +
          Array.from({ length: 101 }, (_, n) => `${id(1000 + n)},+86****8000`).join("\n"),
      });
    if (path === `/admin/registrations/${reg.id}`) {
      const purpose = url.searchParams.get("contact_purpose");
      const payload = { ...reg, privacy_policy_version: "privacy-v1" };
      if (purpose) {
        assert.ok(Object.hasOwn(directContacts, purpose));
        const gate = registrationContactGate;
        gate?.started.resolve();
        if (gate) await gate.release.promise;
        try {
          return await reply({
            ...payload,
            session_id: wrongContactScope ? id(999) : payload.session_id,
            contact: directContacts[purpose],
          });
        } finally {
          gate?.finished.resolve();
        }
      }
      const gate = registrationReadGate;
      gate?.started.resolve();
      if (gate) await gate.release.promise;
      if (registrationReadFailure === "unavailable")
        return route.fulfill({ status: 503, json: { code: 503, message: "报名详情暂时无法读取" } });
      return reply({ ...payload, id: registrationReadFailure === "different" ? id(998) : payload.id });
    }
    if (path === `/admin/registrations/${reg.id}/answers`) {
      const purpose = url.searchParams.get("purpose");
      assert.ok(Object.hasOwn(answerText, purpose));
      const gate = answerGates.get(purpose);
      if (gate) {
        answerGates.delete(purpose);
        await gate.release.promise;
      }
      try {
        return await reply({
          registration_id: reg.id,
          instance_id: reg.instance_id,
          session_id: reg.session_id,
          items: includeAnswer ? [{
            questionnaire_version_id: id(14), field_id: id(15), field_code: "note",
            field_type: "single_line", field_label: "合成问题", required: true, sort_order: 1,
            options: [], answer_values: [answerText[purpose]], created_at: at,
          }] : [],
        });
      } finally {
        gate?.finished.resolve();
      }
    }
    if (
      [
        `/admin/orders/${trade.order_id}/contact`,
        `/admin/refund-cases/${trade.case_id}/contact`,
      ].includes(path)
    ) {
      if (delayContact) await new Promise((r) => setTimeout(r, 650));
      return reply({ registration_id: reg.id, name: "王测试", phone: "13800138000" });
    }
    if (path === `/admin/orders/${trade.order_id}`) {
      if (failOrderDetail) {
        failOrderDetail = false;
        return route.fulfill({ status: 503, json: { code: 503, message: "isolated order detail unavailable" } });
      }
      return reply(trade);
    }
    if (path === `/admin/refund-cases/${trade.case_id}`)
      return reply({ case: { ...trade, version: 1 }, events: [] });
    if (changedList === path && url.searchParams.has("cursor")) {
      changedList = "";
      return route.fulfill({
        status: 409,
        json: { code: 10005, message: "记录已更新，请重新读取第一页" },
      });
    }
    if (positionMode && ["/admin/orders", "/admin/refund-cases"].includes(path))
      return reply({
        items: [trade],
        status: url.searchParams.get("status"),
        next_cursor: url.searchParams.has("cursor") ? "" : "isolated-page-2",
      });
    if (path === "/admin/orders") return page([trade]);
    if (path === "/admin/refund-cases")
      return reply({
        items: [
          {
            ...trade,
            status: url.searchParams.get("status") === "all" ? "refunded" : trade.status,
            successful_refund_cents:
              url.searchParams.get("status") === "all" && trade.successful_refund_cents === "0"
                ? "8000"
                : trade.successful_refund_cents,
          },
        ],
        status: url.searchParams.get("status"),
        next_cursor: "",
      });
    if (path === "/admin/audit-events") {
      const requestedPage = Number(url.searchParams.get("page"));
      if (requestedPage === 2 && auditPageTwo) {
        await auditPageTwo;
        return route.fulfill({ status: 503, json: { code: 503, message: "isolated unavailable" } });
      }
      return reply({
        items: [{
          id: id(7),
          actor_id: id(8),
          target_id: id(100),
          target_type: "instance",
          action_code: "registration.answer_summary_read",
          occurred_at: at,
        }],
        page: requestedPage,
        page_size: 50,
        total: 101,
        as_of: at,
      });
    }
    if (path === "/admin/host-rules")
      return reply({
        version: 1,
        application_cycle: "2026-10",
        policy_version: "v1",
        requirements: "申请要求",
        benefits: "权益",
        enabled: true,
      });
    if (path === "/admin/host-applications")
      return reply({
        items: [{
          id: id(10),
          application_cycle: "2026-10",
          policy_version: "v1",
          status: "pending",
          version: 1,
          submitted_at: at,
        }],
        page: 1, page_size: 20, total: 1,
      });
    if (path === "/admin/questionnaire-templates")
      return page([
        {
          id: id(11),
          name: "手机报名模板",
          version: 1,
          fields: [],
          privacy_purpose: "报名",
          privacy_policy_version: "privacy-v1",
        },
      ]);
    if (path === "/admin/coupon-corrections") {
      const number = Number(url.searchParams.get("page"));
      if (number === 2 && couponPageTwo) {
        await couponPageTwo;
        return route.fulfill({ status: 503, json: { code: 503, message: "异常列表暂不可用" } });
      }
      return reply({
        page: number, page_size: 50, total: 51, as_of: at,
        items: [{
          entry_id: id(number === 1 ? 12 : 15),
          recorded_at: at,
          coupon_id: id(13),
          face_value_cents: "10000",
          source_checkin_event_id: id(14),
          order_id: trade.order_id,
          registration_id: reg.id,
          related_entry_type: "redeemed",
          handling_status: "pending",
          handling_version: 0,
          can_register_result: false,
          adjustment_cents: "0",
        }],
      });
    }
    if (path.endsWith("/review-materials"))
      return reply({
        version: 0,
        expected_target_version: 1,
        title: "",
        blocks: [],
        has_unpublished_changes: false,
      });
    const item = instances.find((x) => path === `/admin/instances/${x.instance.id}`);
    if (item)
      return reply({
        instance: item.instance,
        series,
        sessions: [],
        questionnaire: { configured: false, fields: [] },
      });
    if (path.endsWith("/review-status"))
      return reply({ public_review_eligible: true, public_review_available: false, sessions: [] });
    if (path.endsWith("/questionnaire-settings") || path.endsWith("/questionnaire-default"))
      return reply({
        version: 0,
        series_version: 0,
        scope: "instance",
        enabled: false,
        questionnaire: { configured: false, fields: [] },
      });
    return page([]);
  });
  const page = await context.newPage();
  currentPage = page;
  page.on("pageerror", (e) => errors.push(e.message));
  for (const path of [
    "/activities",
    "/past-activities",
    "/registrations",
    "/orders",
    "/refunds",
    `/refunds/${trade.case_id}`,
    "/audit-events",
    "/host-applications",
    "/questionnaire-templates",
    "/coupon-corrections",
  ]) {
    await page.goto(origin + path);
    const table = page.locator(".admin-tdesign-table table.admin-data-table").first();
    const labeledCells = table.locator("tbody td[data-label]");
    await labeledCells.first().waitFor();
    assert.equal(await table.getAttribute("role"), "table");
    if (path === `/refunds/${trade.case_id}`) {
      assert.equal(await table.locator("tbody tr").count(), 1);
      assert.equal(await table.locator('td[data-label="事件"]').innerText(), "创建退款记录");
    }
    for (const width of [320, 390, 760]) {
      await page.setViewportSize({ width, height: 700 });
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        `${path} fits ${width}px`,
      );
      assert.ok(
        await table.locator("tbody tr").first().evaluate((el) => getComputedStyle(el).display === "grid"),
        `${path} has phone cards`,
      );
      const bad = await labeledCells.evaluateAll(
        (nodes) =>
          nodes.filter((el) => {
            const r = el.getBoundingClientRect();
            return r.x < 0 || r.right > innerWidth + 1;
          }).length,
      );
      assert.equal(bad, 0, `${path} cells/actions remain inside viewport`);
      if (path === `/refunds/${trade.case_id}` && width === 390) {
        await table.screenshot({ path: artifacts + "refund-history-table-390.png" });
      }
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    assert.equal(
      await table.evaluate((el) => getComputedStyle(el).display),
      "table",
    );
    console.log(`PASS ${path}: data-rich mobile cards 320/390/760 and desktop table`);
  }
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto(origin + "/coupon-corrections");
  const couponFooter = page.locator(".pagination-row > span");
  const couponNext = page.getByRole("button", { name: "下一页", exact: true });
  const couponStart = page.locator("tbody").getByRole("button", { name: "开始处理", exact: true });
  const couponNote = page.getByRole("textbox", { name: "处理说明", exact: true });
  const couponRequest = (number) => page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname.endsWith("/admin/coupon-corrections") && url.searchParams.get("page") === String(number);
  });
  await page.getByText("共 51 条 · 第 1 / 2 页", { exact: true }).waitFor();
  assert.equal(await couponStart.evaluate((action) => action.closest("td").dataset.actions), "true");
  await couponStart.press("Enter");
  await couponNote.fill("第一页面合成核查");
  await couponNext.evaluate((button) => button.focus());
  assert.equal(await page.evaluate(() => document.activeElement.closest("dialog")?.open), true);
  await page.keyboard.press("Escape");
  await couponNote.waitFor({ state: "hidden" });
  assert.equal(await couponStart.evaluate((rowAction) => rowAction === document.activeElement), true);
  const couponGate = Promise.withResolvers();
  couponPageTwo = couponGate.promise;
  try {
    const secondPage = couponRequest(2);
    await couponNext.click();
    assert.equal(new URL((await secondPage).url()).searchParams.get("as_of"), at);
    await page.getByText("正在读取异常标记…", { exact: true }).waitFor();
    assert.equal(await couponFooter.innerText(), "第 2 页");
    assert.equal(await couponStart.count(), 0);
    assert.equal(await couponNote.count(), 0);
    assert.equal(await couponNext.isDisabled(), true);
    couponGate.resolve();
    await page.getByText("异常标记读取失败，请重试。", { exact: true }).waitFor();
    assert.equal(await couponFooter.innerText(), "第 2 页");
    assert.equal(await couponStart.count(), 0);
  } finally {
    couponGate.resolve();
    couponPageTwo = null;
  }
  const retryCoupon = couponRequest(2);
  await page.getByRole("button", { name: "重试读取", exact: true }).click();
  assert.equal(new URL((await retryCoupon).url()).searchParams.get("as_of"), at);
  await page.getByText("共 51 条 · 第 2 / 2 页", { exact: true }).waitFor();
  await couponStart.click();
  await page.getByText(id(15), { exact: true }).waitFor();
  assert.equal(await couponNote.inputValue(), "");
  for (const width of [320, 390, 760]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  await page.setViewportSize({ width: 390, height: 800 });
  await page.screenshot({ path: artifacts + "coupon-correction-mobile-390.png", fullPage: true });
  await page.keyboard.press("Escape");
  await couponNote.waitFor({ state: "hidden" });
  const freshCoupon = couponRequest(1);
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  assert.equal(new URL((await freshCoupon).url()).searchParams.has("as_of"), false);
  await page.getByText("共 51 条 · 第 1 / 2 页", { exact: true }).waitFor();
  console.log("PASS coupon loading and failure keep truthful pager, retry the same snapshot and close stale row actions");

  await page.goto(origin + "/audit-events");
  const auditFooter = page.locator(".pagination-row > span");
  await page.getByText("共 101 条 · 第 1 / 3 页", { exact: true }).waitFor();
  const auditAction = page.locator('td[data-label="操作类型"]');
  assert.equal(await auditAction.getAttribute("data-actions"), "false");
  assert.equal(await auditAction.evaluate((cell) => getComputedStyle(cell, "::before").content), '"操作类型"');
  const auditPrevious = page.getByRole("button", { name: "上一页", exact: true });
  const auditNext = page.getByRole("button", { name: "下一页", exact: true });
  const auditRefresh = page.getByRole("button", { name: "刷新", exact: true });
  const auditEmpty = page.locator(".admin-tdesign-table .t-table__empty-row");
  async function compactAuditState(text, screenshot) {
    await auditEmpty.getByText(text, { exact: true }).waitFor();
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 700 });
      const box = await auditEmpty.boundingBox();
      assert.ok(box.height <= 72 && box.x >= 0 && box.x + box.width <= width + 1, `${text} fits ${width}px`);
    }
    await auditEmpty.screenshot({ path: artifacts + screenshot });
  }
  const auditRequest = (number) => page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname.endsWith("/admin/audit-events") && url.searchParams.get("page") === String(number);
  });
  const auditGate = Promise.withResolvers();
  auditPageTwo = auditGate.promise;
  try {
    const second = auditRequest(2);
    await auditNext.click();
    assert.equal(new URL((await second).url()).searchParams.get("as_of"), at);
    await compactAuditState("正在读取审计日志…", "audit-table-loading-390.png");
    assert.equal(await auditEmpty.getByRole("status").count(), 1);
    assert.equal(await auditFooter.innerText(), "第 2 页");
    assert.equal(await auditPrevious.isDisabled(), true);
    assert.equal(await auditNext.isDisabled(), true);
    auditGate.resolve();
    await compactAuditState("审计日志读取失败，请重试。", "audit-table-error-390.png");
    assert.equal(await auditFooter.innerText(), "第 2 页");
    assert.equal(await auditNext.isDisabled(), true);
  } finally {
    auditGate.resolve();
    auditPageTwo = null;
  }
  const auditBack = auditRequest(1);
  await auditPrevious.click();
  assert.equal(new URL((await auditBack).url()).searchParams.get("as_of"), at);
  await page.getByText("共 101 条 · 第 1 / 3 页", { exact: true }).waitFor();
  const auditFresh = auditRequest(1);
  await auditRefresh.click();
  assert.equal(new URL((await auditFresh).url()).searchParams.has("as_of"), false);
  await page.getByText("共 101 条 · 第 1 / 3 页", { exact: true }).waitFor();
  console.log("PASS audit action type label, truthful pager during deferred failure and snapshot-preserving back/refresh");
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const path of ["/activities", "/past-activities"]) {
    await page.goto(origin + path + "?page=2");
    await page.getByRole("button", { name:"上一页", exact:true }).waitFor();
    await page.evaluate(() => {
      const previous = [...document.querySelectorAll("button")].find(button => button.textContent.trim() === "上一页");
      const search = document.querySelector('input[placeholder="搜索活动或系列名称"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(search, "手机往期活动24");
      search.dispatchEvent(new Event("input", { bubbles:true }));
      previous.click();
    });
    await page.getByText("共 1 期 · 第 1 / 1 页", { exact:true }).waitFor();
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("q"), "手机往期活动24");
    assert.equal(params.get("page"), null);
  }
  console.log("PASS stale pagination clicks cannot overwrite a new search or override its first-page reset");
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto(origin + "/activities");
  await page.locator("td[data-label]").first().waitFor();
  const filterButton = page.getByRole("button", { name: "筛选条件", exact: true });
  await filterButton.click();
  const activityName = page.getByRole("textbox", { name: "活动名称", exact: true });
  await activityName.focus();
  const ime = await page.context().newCDPSession(page);
  await ime.send("Input.imeSetComposition", { text: "手机往", selectionStart: 3, selectionEnd: 3 });
  assert.equal(await activityName.inputValue(), "手机往");
  assert.equal(new URL(page.url()).searchParams.has("q"), false, "an IME candidate does not update the list URL");
  await ime.send("Input.insertText", { text: "手机往期活动24" });
  await ime.detach();
  await page.getByText("共 1 期 · 第 1 / 1 页", { exact: true }).waitFor();
  assert.match(page.url(), /q=/);
  await page.getByRole("link", { name: "查看", exact: true }).first().click();
  await page.getByRole("link", { name: "返回活动管理", exact: true }).click();
  await page.getByText("共 1 期 · 第 1 / 1 页", { exact: true }).waitFor();
  console.log(
    "PASS global activity search includes beyond first page and editor return retains query",
  );
  await page.setViewportSize({ width: 320, height: 760 });
  const missingSeries = "d0f00000-0000-4000-8000-000000000001";
  await page.goto(origin + "/activities?series_id=" + missingSeries + "&status=archived");
  for (const read of [0, 1]) {
    if (read) await page.reload();
    const quickStatuses = page.getByRole("navigation", { name: "活动状态筛选" });
    const targets = await quickStatuses.getByRole("button").evaluateAll((buttons) => buttons.map((button) => {
      const { width, height } = button.getBoundingClientRect();
      return { width, height };
    }));
    assert.ok(targets.length === 5 && targets.every(({ width, height }) => width >= 44 && height >= 44));
    await page.getByRole("button", { name: "筛选条件", exact: true }).click();
    const currentSeries = page.getByRole("combobox", { name: "活动系列", exact: true });
    const currentStatus = page.getByRole("combobox", { name: "活动状态", exact: true });
    assert.equal(await currentSeries.getAttribute("data-selected-value"), missingSeries);
    assert.equal(await currentStatus.getAttribute("data-selected-value"), "archived");
    await currentSeries.click();
    await page.getByRole("option", { name: "当前系列暂不可用", exact: true }).waitFor();
    await currentSeries.press("Escape");
    await chooseActivityOption(page, "活动状态", "待发布");
    assert.equal(new URL(page.url()).searchParams.get("status"), "pending_publish");
    await chooseActivityOption(page, "活动状态", "已归档");
    assert.equal(new URL(page.url()).searchParams.get("status"), "archived");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  }
  console.log("PASS activity status touch targets, archived/pending links and missing selected series survive 320px refresh");
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto(origin + "/past-activities");
  await page.locator("td[data-label]").first().waitFor();
  await page.getByRole("button", { name: "筛选条件", exact: true }).click();
  await chooseActivityOption(page, "资料状态", "新资料有待发布更新");
  await page.getByRole("link", { name: "编辑资料 / 更新发布", exact: true }).first().click();
  await page.getByRole("link", { name: "返回往期活动", exact: false }).click();
  await page.waitForURL(/\/past-activities\?review=unpublished_changes$/);
  await page.getByText("共 6 期 · 第 1 / 1 页", { exact: true }).waitFor();
  assert.equal(await page.locator('td[data-label="资料状态"]').getByText("新资料有待发布更新", { exact: true }).count(), 6);
  await page.screenshot({ path: artifacts + "mobile-lists-past.png", fullPage: false });
  console.log(
    "PASS material states filter by publication facts and resource editor returns to same past scope",
  );
  await page.goto(origin + "/registrations");
  await page.getByText("王**", { exact: true }).waitFor();
  const showRegistrationFilters = page.getByRole("button", { name: "筛选条件", exact: true });
  const hideRegistrationFilters = page.getByRole("button", { name: "收起筛选", exact: true });
  const registrationPicker = (label) => page.getByRole("combobox", { name: label, exact: true });
  const registrationSearch = page.getByRole("textbox", { name: "搜索本页脱敏结果", exact: true });
  const registrationFooter = page.locator(".pagination-row > span");
  const registrationNext = page.getByRole("button", { name: "下一页", exact: true });
  const registrationPrevious = page.getByRole("button", { name: "上一页", exact: true });
  const registrationRefresh = page.getByRole("button", { name: "刷新", exact: true });
  const registrationRequest = (number) => page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname.endsWith("/admin/registrations") && url.searchParams.get("page") === String(number);
  });
  for (const [field, key, value, title, empty] of [
    ["活动系列", "series_id", series.id, series.title, "全部授权系列"],
    ["活动期次", "instance_id", reg.instance_id, reg.instance_title, "全部授权期次"],
  ]) {
    await showRegistrationFilters.click();
    const scopedRequest = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname.endsWith("/admin/registrations") && url.searchParams.get(key) === value;
    });
    await chooseActivityOption(page, field, title);
    const scope = Object.fromEntries(new URL((await scopedRequest).url()).searchParams);
    assert.deepEqual(scope, { page: "1", page_size: "50", [key]: value });
    await hideRegistrationFilters.click();
    assert.equal(await showRegistrationFilters.getAttribute("aria-expanded"), "false");
    await page.getByText("共 1 条 · 本页 1 条 · 已筛选", { exact: true }).waitFor();
    await showRegistrationFilters.click();
    await chooseActivityOption(page, field, empty);
    await page.getByText("共 1 条 · 本页 1 条", { exact: true }).waitFor();
    await hideRegistrationFilters.click();
  }
  console.log("PASS collapsed registration filters report series-only and instance-only scopes");
  assert.match(await page.locator("tbody").first().innerText(), /09:30:00.*11:30:00/s);
  await showRegistrationFilters.click();
  await page.locator(".t-select__dropdown").waitFor({ state: "hidden" });
  for (const width of [320, 390, 760]) {
    await page.setViewportSize({ width, height: 700 });
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      `expanded registration filters fit ${width}px`,
    );
    for (const control of [
      ...["活动系列", "活动期次", "场次", "参与状态"].map(registrationPicker),
      registrationSearch,
      registrationRefresh,
    ]) {
      const bounds = await control.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    }
  }
  await page.setViewportSize({ width: 390, height: 700 });
  await chooseActivityOption(page, "场次", registrationSessionOption);
  await page.locator(".t-select__dropdown").waitFor({ state: "hidden" });
  await chooseStatusByKeyboard(page, "参与状态", "已确认");
  console.log("PASS expanded registration filters and keyboard selection fit the 320/390/760 phone and tablet layouts");
  const answerDownloadWait = page.waitForEvent("download");
  await page.getByRole("button", { name: "答卷汇总", exact: true }).click();
  const answerDownload = await answerDownloadWait;
  const { readFile } = await import("node:fs/promises");
  const answerCSV = await readFile(await answerDownload.path(), "utf8");
  assert.match(answerCSV, /王测试,你的行业,其他：文旅与研学/);
  assert.match(answerCSV, /一起交流产品设计的完整答案/);
  assert.ok(
    requests.some(
      (r) =>
        r.path.endsWith("answer-export") &&
        new URLSearchParams(r.query).get("participation_status") === "confirmed",
    ),
  );
  delayExport = true;
  const downloads = [];
  page.on("download", (d) => downloads.push(d));
  await page.getByRole("button", { name: "答卷汇总", exact: true }).click();
  assert.equal(
    await page.getByRole("button", { name: "正在汇总答卷…", exact: true }).isDisabled(),
    true,
  );
  await chooseActivityOption(page, "参与状态", "已取消");
  await page.waitForTimeout(800);
  assert.equal(downloads.length, 0, "old scope export response cannot trigger a download");
  const switchedExportRequest = page.waitForRequest((r) =>
    r.url().includes("/registrations/answer-export"),
  );
  await page.getByRole("button", { name: "答卷汇总", exact: true }).click();
  await switchedExportRequest;
  operator = id(10);
  await page.getByText("登录账号已改变，请重新导出", { exact: true }).waitFor();
  assert.equal(downloads.length, 0, "an answer export cannot download after account changes");
  operator = id(9);
  delayExport = false;
  failRegistrations = true;
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.getByText("报名记录读取失败，请重试。", { exact: true }).waitFor();
  assert.equal(await page.getByText("王**", { exact: true }).count(), 0);
  await page.screenshot({ path: artifacts + "mobile-lists-registration.png", fullPage: false });
  console.log(
    "PASS real schedule, full answer CSV, export scope, duplicate prevention and stale/error responses",
  );
  failRegistrations = false;
  positionMode = true;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(origin + "/registrations");
  await chooseActivityOption(page, "活动系列", series.title);
  await chooseActivityOption(page, "活动期次", reg.instance_title);
  await chooseActivityOption(page, "场次", registrationSessionOption);
  await chooseActivityOption(page, "参与状态", "已确认");
  await registrationSearch.fill("王");
  const downloadWait = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出筛选报名名单（脱敏）", exact: true }).click();
  const download = await downloadWait;
  assert.equal((await readFile(await download.path(), "utf8")).split("\n").length, 102);
  const roster = requests.findLast((r) => r.path === "/admin/registrations/export");
  const scope = new URLSearchParams(roster.query);
  assert.equal(scope.get("series_id"), series.id);
  assert.equal(scope.get("instance_id"), id(100));
  assert.equal(scope.get("session_id"), id(2));
  assert.equal(scope.get("participation_status"), "confirmed");
  assert.equal(scope.has("page"), false);
  assert.equal(scope.has("search"), false);
  const scopedAnswersWait = page.waitForEvent("download");
  await page.getByRole("button", { name: "答卷汇总", exact: true }).click();
  await scopedAnswersWait;
  const answerScope = new URLSearchParams(
    requests.findLast((r) => r.path.endsWith("answer-export")).query,
  );
  for (const [key, value] of scope) assert.equal(answerScope.get(key), value);
  assert.equal(answerScope.get("purpose"), "activity_coordination");
  assert.equal(answerScope.has("page"), false);
  assert.equal(answerScope.has("search"), false);
  const failedSecondPage = Promise.withResolvers();
  registrationGates.set(2, failedSecondPage.promise);
  failRegistrations = true;
  try {
    const second = registrationRequest(2);
    await registrationNext.click();
    const secondQuery = new URL((await second).url()).searchParams;
    assert.deepEqual(Object.fromEntries(secondQuery), {
      page: "2",
      page_size: "50",
      ...Object.fromEntries(scope),
    });
    assert.equal(await registrationFooter.innerText(), "第 2 页");
    assert.equal(await registrationPrevious.isDisabled(), true);
    assert.equal(await registrationNext.isDisabled(), true);
    failedSecondPage.resolve();
    await page.getByText("报名记录读取失败，请重试。", { exact: true }).waitFor();
    assert.equal(await registrationFooter.innerText(), "第 2 页");
    assert.equal(await registrationPrevious.isEnabled(), true);
    assert.equal(await registrationNext.isDisabled(), true);
  } finally {
    failedSecondPage.resolve();
    registrationGates.delete(2);
    failRegistrations = false;
  }
  await registrationRefresh.click();
  await page.getByText("共 101 条 · 第 2 / 3 页", { exact: true }).waitFor();
  console.log("PASS registration page two gives truthful loading/error counts and scoped retry retains its page");
  const registrationDetails = page.getByRole("link", { name: "查看详情", exact: true }).first();
  await registrationDetails.waitFor();
  assert.equal(await registrationDetails.getAttribute("href"), `/registrations/${reg.id}`);
  await page.getByRole("button", { name: "查看问卷", exact: true }).first().press("Enter");
  await page
    .getByRole("dialog", { name: "问卷内容", exact: true })
    .getByText("这笔报名没有问卷答卷。", { exact: true })
    .waitFor();
  await page
    .getByRole("dialog", { name: "问卷内容", exact: true })
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  await page.setViewportSize({ width: 320, height: 760 });
  const answerButton = page.getByRole("button", { name: "查看问卷", exact: true }).first();
  const answerDrawer = page.getByRole("dialog", { name: "问卷内容", exact: true });
  const purposePicker = answerDrawer.getByRole("combobox", { name: "查看用途", exact: true });
  const retryAnswers = answerDrawer.getByRole("button", { name: "重新查看", exact: true });
  const hiddenAnswers = answerDrawer.getByText("答卷已收起，可重新查看。", { exact: true });
  const coordinationAnswer = answerDrawer.getByText(answerText.activity_coordination, { exact: true });
  const followupAnswer = answerDrawer.getByText(answerText.event_followup, { exact: true });
  const heldReads = [];
  const hold = (purpose) => {
    const gate = {
      started: page.waitForRequest((request) => {
        const url = new URL(request.url());
        return url.pathname.endsWith(`/admin/registrations/${reg.id}/answers`) &&
          url.searchParams.get("purpose") === purpose;
      }),
      release: Promise.withResolvers(),
      finished: Promise.withResolvers(),
    };
    answerGates.set(purpose, gate);
    heldReads.push(gate);
    return gate;
  };
  const savedOperator = operator;
  includeAnswer = true;
  try {
    const initialRead = hold("activity_coordination");
    await answerButton.click();
    await initialRead.started;
    await purposePicker.press("ArrowDown");
    const purposeList = answerDrawer.getByRole("listbox");
    const popup = await purposeList.boundingBox();
    assert.ok(popup && popup.x >= 0 && popup.x + popup.width <= 321);
    await page.screenshot({ path: artifacts + "answer-drawer-purpose-320.png", animations: "disabled" });
    await page.keyboard.press("Escape");
    await purposeList.waitFor({ state: "detached" });
    assert.equal(await purposePicker.evaluate((input) => document.activeElement === input), true);
    await chooseActivityOption(answerDrawer, "查看用途", "活动回访");
    await followupAnswer.waitFor();
    initialRead.release.resolve();
    await initialRead.finished.promise;
    assert.equal(await coordinationAnswer.count(), 0);

    await page.setViewportSize({ width: 390, height: 760 });
    const delayed = hold("activity_coordination");
    await chooseActivityOption(answerDrawer, "查看用途", "活动联络");
    await delayed.started;
    assert.equal(await followupAnswer.count(), 0, "changing purpose immediately hides the old answer");
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await hiddenAnswers.waitFor();
    delayed.release.resolve();
    await delayed.finished.promise;
    assert.equal(await coordinationAnswer.count(), 0, "a late response cannot reopen hidden answers");

    await retryAnswers.click();
    await coordinationAnswer.waitFor();
    await page.screenshot({ path: artifacts + "answer-drawer-loaded-390.png", animations: "disabled" });
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      delete document.visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await hiddenAnswers.waitFor();
    assert.equal(await coordinationAnswer.count(), 0);
    const expiryStart = Date.now();
    await retryAnswers.click();
    await coordinationAnswer.waitFor();
    await hiddenAnswers.waitFor({ timeout: 65_000 });
    assert.ok(Date.now() - expiryStart >= 59_000, "answers should remain visible for one minute");
    assert.equal(await coordinationAnswer.count(), 0);

    const changedAccount = hold("activity_coordination");
    await retryAnswers.click();
    await changedAccount.started;
    operator = id(10);
    changedAccount.release.resolve();
    await answerDrawer.getByRole("alert").filter({ hasText: "登录状态已改变" }).waitFor();
    assert.equal(await coordinationAnswer.count(), 0);
    operator = savedOperator;

    const closing = hold("activity_coordination");
    await retryAnswers.click();
    await closing.started;
    await purposePicker.press("ArrowDown");
    await purposeList.waitFor();
    await page.keyboard.press("Escape");
    await purposeList.waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    await answerDrawer.waitFor({ state: "detached" });
    closing.release.resolve();
    await closing.finished.promise;
    assert.equal(await answerButton.evaluate((button) => document.activeElement === button), true);
    assert.equal(await page.getByText(answerText.activity_coordination, { exact: true }).count(), 0);
    assert.equal(await page.evaluate((values) =>
      [sessionStorage, localStorage].some((storage) =>
        Object.keys(storage).some((key) => values.some((text) => storage.getItem(key)?.includes(text))),
      ), Object.values(answerText)), false);
    console.log("PASS 320/390px answer drawer: TDesign popup, Escape/focus, purpose, blur/visibility, retry, expiry and stale account/closed reads");
  } finally {
    heldReads.forEach((gate) => gate.release.resolve());
    answerGates.clear();
    includeAnswer = false;
    operator = savedOperator;
  }
  await page.setViewportSize({ width: 320, height: 800 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await registrationDetails.click();
  await page.waitForURL(`${origin}/registrations/${reg.id}`);
  await page.getByRole("heading", { name: "实际场次时间", exact: true }).waitFor();
  await page.getByText("优惠券结算", { exact: true }).waitFor();
  reg.payment_status = "not_required";
  reg.refund_status = "none";
  await page.reload();
  await page.getByText("免费报名", { exact: true }).waitFor();
  await page.getByText("无退款", { exact: true }).waitFor();
  assert.equal(await page.getByText("状态待确认", { exact: true }).count(), 0);
  await page.getByRole("link", { name: "返回报名管理", exact: true }).click();
  await page.getByText("共 101 条 · 第 2 / 3 页", { exact: true }).waitFor();
  await showRegistrationFilters.click();
  for (const [label, value] of [
    ["活动系列", series.id],
    ["活动期次", reg.instance_id],
    ["场次", reg.session_id],
    ["参与状态", "confirmed"],
  ]) {
    assert.equal(await registrationPicker(label).getAttribute("data-selected-value"), value);
  }
  assert.equal(await registrationSearch.inputValue(), "");
  await page.locator("tbody").getByText("免费报名", { exact: true }).first().waitFor();
  await registrationNext.click();
  await page.getByText("共 101 条 · 第 3 / 3 页", { exact: true }).waitFor();
  await registrationDetails.click();
  await page.getByRole("heading", { name: "实际场次时间", exact: true }).waitFor();
  registrationTotal = 51;
  const restoreStart = requests.length;
  const obsoletePage = Promise.withResolvers();
  const cappedPage = Promise.withResolvers();
  registrationGates.set(3, obsoletePage.promise);
  registrationGates.set(2, cappedPage.promise);
  try {
    const requestedThird = registrationRequest(3);
    await page.getByRole("link", { name: "返回报名管理", exact: true }).click();
    await requestedThird;
    assert.equal(await registrationFooter.innerText(), "第 3 页");
    const requestedSecond = registrationRequest(2);
    obsoletePage.resolve();
    await requestedSecond;
    assert.equal(await registrationFooter.innerText(), "第 2 页");
    assert.equal(await registrationNext.isDisabled(), true);
    cappedPage.resolve();
    await page.getByText("共 51 条 · 第 2 / 2 页", { exact: true }).waitFor();
    await page.locator("tbody").getByText("免费报名", { exact: true }).first().waitFor();
  } finally {
    obsoletePage.resolve();
    cappedPage.resolve();
    registrationGates.clear();
  }
  assert.deepEqual(requests.slice(restoreStart)
    .filter(({ path }) => path === "/admin/registrations")
    .map(({ query }) => Object.fromEntries(new URLSearchParams(query))),
  ["3", "2"].map((number) => ({ page: number, page_size: "50", ...Object.fromEntries(scope) })));
  await page.setViewportSize({ width: 390, height: 844 });
  await showRegistrationFilters.click();
  await page.screenshot({ path: artifacts + "registration-tdesign-filters-390.png", fullPage: true });
  console.log("PASS returning to a shrunken registration scope caps page three to two with exact filters and no false totals");
  const detailPage = await context.newPage();
  currentPage = detailPage;
  detailPage.on("pageerror", (reason) => errors.push(reason.message));
  await detailPage.setViewportSize({ width: 320, height: 800 });
  await detailPage.addInitScript(() => {
    const schedule = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) =>
      schedule(callback, delay === 60_000 ? 3000 : delay, ...args);
  });
  const exactRegistration = `/admin/registrations/${reg.id}`;
  const registrationURL = `${origin}/registrations/${reg.id}`;
  const heldDetail = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  const heldContact = {
    started: Promise.withResolvers(),
    release: Promise.withResolvers(),
    finished: Promise.withResolvers(),
  };
  const initialOperator = operator;
  try {
    const registrationSchedule = detailPage.getByRole("heading", { name: "实际场次时间", exact: true });
    const retryDetail = detailPage.getByRole("button", { name: "重新读取报名详情", exact: true });
    const maskedStart = requests.length;
    registrationReadGate = heldDetail;
    await detailPage.goto(registrationURL);
    await heldDetail.started.promise;
    operator = id(999);
    registrationReadGate = null;
    heldDetail.release.resolve();
    await detailPage.getByRole("alert").filter({ hasText: "登录状态已改变" }).waitFor();
    assert.equal(await registrationSchedule.count(), 0);
    operator = initialOperator;
    registrationReadFailure = "unavailable";
    await retryDetail.click();
    await detailPage.getByRole("alert").filter({ hasText: "报名详情暂时无法读取" }).waitFor();
    registrationReadFailure = "different";
    await retryDetail.click();
    await detailPage.getByRole("alert").filter({ hasText: "报名详情与当前记录不匹配" }).waitFor();
    assert.equal(await registrationSchedule.count(), 0);
    registrationReadFailure = "";
    await retryDetail.click();
    await registrationSchedule.waitFor();
    assert.deepEqual(requests.slice(maskedStart).filter(({ path }) => path === exactRegistration),
      Array.from({ length: 4 }, () => ({ path: exactRegistration, query: "" })));

    const contactPanel = detailPage.getByRole("region", { name: "报名联系人", exact: true });
    const reveal = contactPanel.getByRole("button", { name: "查看姓名与电话", exact: true });
    const revealBox = await reveal.boundingBox();
    assert.ok(revealBox && revealBox.height >= 44 && revealBox.x + revealBox.width <= 321);
    assert.ok(await detailPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const onsite = contactPanel.getByRole("link", { name: directContacts.onsite_verification.phone, exact: true });
    const coordination = contactPanel.getByRole("link", { name: directContacts.activity_coordination.phone, exact: true });
    const checkPurpose = (purpose) =>
      detailPage.waitForRequest((request) => {
        const url = new URL(request.url());
        return url.pathname.endsWith(exactRegistration) && url.searchParams.get("contact_purpose") === purpose;
      });
    await chooseActivityOption(detailPage, "查看用途", "现场核对");
    registrationContactGate = heldContact;
    await reveal.click();
    await heldContact.started.promise;
    await detailPage.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await reveal.waitFor();
    registrationContactGate = null;
    heldContact.release.resolve();
    await heldContact.finished.promise;
    assert.equal(await onsite.count(), 0);
    const onsiteRead = checkPurpose("onsite_verification");
    wrongContactScope = true;
    await reveal.click();
    await onsiteRead;
    await contactPanel.getByRole("alert").filter({ hasText: "联系人与当前报名记录不匹配" }).waitFor();
    assert.equal(await onsite.count(), 0);
    wrongContactScope = false;
    await reveal.click();
    await onsite.waitFor();
    const hide = contactPanel.getByRole("button", { name: "收起联系人", exact: true });
    await hide.click();
    assert.equal(await reveal.evaluate((node) => document.activeElement === node), true);
    assert.equal(await onsite.count(), 0);

    await chooseActivityOption(detailPage, "查看用途", "活动联络");
    const coordinationRead = checkPurpose("activity_coordination");
    await reveal.click();
    await coordinationRead;
    await coordination.waitFor();
    await coordination.focus();
    await coordination.waitFor({ state: "detached" });
    assert.equal(await reveal.evaluate((node) => document.activeElement === node), true);

    includeAnswer = true;
    const directAnswer = detailPage.getByRole("button", { name: "查看本笔答卷", exact: true });
    const drawer = detailPage.getByRole("dialog", { name: "问卷内容", exact: true });
    await directAnswer.click();
    await drawer.getByText(answerText.activity_coordination, { exact: true }).waitFor();
    await chooseActivityOption(drawer, "查看用途", "活动回访");
    await drawer.getByText(answerText.event_followup, { exact: true }).waitFor();
    await detailPage.screenshot({ path: artifacts + "registration-direct-answer-320.png" });
    await detailPage.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    assert.equal(await directAnswer.evaluate((node) => document.activeElement === node), true);
    assert.equal(await detailPage.evaluate((values) =>
      [localStorage, sessionStorage].some((storage) =>
        Object.keys(storage).some((key) => values.some((value) => storage.getItem(key)?.includes(value))),
      ), [...Object.values(directContacts).map(({ phone }) => phone), ...Object.values(answerText)]), false);

    onsiteRegistrationView = true;
    const onsiteStart = requests.length;
    await detailPage.reload();
    await registrationSchedule.waitFor();
    await detailPage.getByRole("heading", { name: "王** · +86****8000", exact: true }).waitFor();
    assert.equal(await reveal.count(), 0);
    assert.equal(await directAnswer.count(), 0);
    assert.equal(requests.slice(onsiteStart).some(({ path, query }) =>
      path === exactRegistration + "/answers" || query.includes("contact_purpose")), false);
    assert.ok(await detailPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    console.log("PASS direct registration: same-record retry, account change, contact purpose/scope/pagehide/expiry, drawer focus and onsite masking");
  } finally {
    heldDetail.release.resolve();
    heldContact.release.resolve();
    registrationReadGate = null;
    registrationContactGate = null;
    registrationReadFailure = "";
    wrongContactScope = false;
    onsiteRegistrationView = false;
    includeAnswer = false;
    operator = initialOperator;
  }
  await detailPage.close();
  currentPage = page;
  for (const [path, status, filter, option, back] of [
    ["orders", "paid_confirmed", "支付状态", "已支付", "返回订单查询"],
    ["refunds", "failed", "处理状态", "处理失败", "返回退款管理"],
  ]) {
    await page.setViewportSize({ width: path === "orders" ? 320 : 390, height: 800 });
    await page.goto(origin + "/" + path);
    const selectedStatus = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname.endsWith(path === "orders" ? "/admin/orders" : "/admin/refund-cases") &&
        url.searchParams.get("status") === status;
    });
    await chooseStatusByKeyboard(page, filter, option);
    assert.equal(new URL((await selectedStatus).url()).searchParams.has("cursor"), false);
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    if (path === "orders") failOrderDetail = true;
    await page
      .getByRole("link", { name: path === "orders" ? "订单详情" : "退款详情", exact: true })
      .first()
      .press("Enter");
    if (path === "orders") {
      const detailPath = `/admin/orders/${trade.order_id}`;
      const retry = page.getByRole("button", { name: "重新读取订单详情", exact: true });
      const detailsRead = () => requests.filter((request) => request.path === detailPath).length;
      await page.getByText("服务暂时开小差，请稍后重试", { exact: true }).waitFor();
      const attempts = detailsRead();
      await retry.click();
      await page.getByRole("heading", { name: "支付与退款", exact: true }).waitFor();
      assert.equal(detailsRead(), attempts + 1);
      failOrderDetail = true;
      await page.getByRole("button", { name: "刷新", exact: true }).click();
      await page.getByText("服务暂时开小差，请稍后重试", { exact: true }).waitFor();
      assert.equal(await page.getByRole("heading", { name: "报名人信息", exact: true }).count(), 0);
      await retry.click();
      await page.getByRole("heading", { name: "支付与退款", exact: true }).waitFor();
      assert.equal(detailsRead(), attempts + 3);
      console.log("PASS order detail retries the same order after first-read and refresh failures");
    }
    await page.getByRole("heading", { name: "报名人信息", exact: true }).waitFor();
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForFunction(
        () => document.querySelector("#admin-sidebar").getBoundingClientRect().right <= 0,
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    await page.getByRole("button", { name: "查看姓名和联系方式", exact: true }).click();
    await page.getByRole("link", { name: "13800138000", exact: true }).waitFor();
    await page.getByText("王测试", { exact: true }).waitFor();
    const contactQuery = new URLSearchParams(
      requests.findLast((r) => r.path.endsWith("/contact")).query,
    );
    assert.equal(contactQuery.get("purpose"), "activity_coordination");
    assert.equal(
      await page.evaluate(() =>
        JSON.stringify({ ...localStorage, ...sessionStorage }).includes("13800138000"),
      ),
      false,
    );
    await page.getByRole("heading", { name: "报名人信息", exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({
      path: artifacts + `feedback-${path}-contact-mobile-20261008.png`,
      fullPage: false,
    });
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    const revealContact = page.getByRole("button", { name: "查看姓名和联系方式", exact: true });
    await revealContact.waitFor();
    assert.equal(await page.getByRole("link", { name: "13800138000", exact: true }).count(), 0);
    await revealContact.click();
    await page.getByRole("link", { name: "13800138000", exact: true }).waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await page.getByRole("button", { name: "查看姓名和联系方式", exact: true }).waitFor();
    assert.equal(await page.getByRole("link", { name: "13800138000", exact: true }).count(), 0);
    delayContact = true;
    const switchedContactRequest = page.waitForRequest((r) => r.url().includes("/contact?"));
    await page.getByRole("button", { name: "查看姓名和联系方式", exact: true }).click();
    await switchedContactRequest;
    operator = id(10);
    await page.getByText("登录账号已改变，请重新查看", { exact: true }).waitFor();
    assert.equal(await page.getByRole("link", { name: "13800138000", exact: true }).count(), 0);
    operator = id(9);
    delayContact = false;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("link", { name: back, exact: true }).click();
    await page.getByText("第 2 页", { exact: false }).waitFor();
    assert.equal(
      await page.getByRole("combobox", { name: filter, exact: true }).getAttribute("data-selected-value"),
      status,
    );
    assert.ok(
      requests.some(
        (r) =>
          r.path === (path === "orders" ? "/admin/orders" : "/admin/refund-cases") &&
          new URLSearchParams(r.query).get("cursor") === "isolated-page-2",
      ),
    );
  }
  console.log(
    "PASS keyboard status filters, hierarchical registration scope, complete masked CSV, real detail schedule and three lists restore status/page/cursor without storing search",
  );
  for (const path of ["orders", "refunds"]) {
    await page.goto(origin + "/" + path);
    const filter = page.getByRole("combobox", { name: path === "orders" ? "支付状态" : "处理状态", exact: true });
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await page.getByText("第 1 页", { exact: false }).waitFor();
    const status = await filter.getAttribute("data-selected-value");
    await page.getByRole("button", { name: "下一页", exact: true }).waitFor({ state: "visible" });
    changedList = path === "orders" ? "/admin/orders" : "/admin/refund-cases";
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await page
      .getByText(
        path === "orders"
          ? "订单记录已更新，已重新读取第一页，请重新核对。"
          : "退款记录已更新，已重新读取第一页，请重新核对。",
        { exact: true },
      )
      .waitFor();
    await page.getByText("第 1 页", { exact: false }).waitFor();
    await page.locator("tbody").getByText(trade.instance_title, { exact: true }).waitFor();
    assert.equal(await filter.getAttribute("data-selected-value"), status);
  }
  console.log(
    "PASS changed order/refund pagination returns to page one and preserves selected filter",
  );
  positionMode = false;
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto(origin + "/refunds");
  await chooseActivityOption(page, "处理状态", "全部");
  await page.locator("tbody").getByText("已退款", { exact: true }).waitFor();
  assert.ok(
    requests.some(
      (r) =>
        r.path === "/admin/refund-cases" && new URLSearchParams(r.query).get("status") === "all",
    ),
  );
  await page.screenshot({
    path: artifacts + "feedback-refund-all-mobile-20261008.png",
    fullPage: true,
  });
  console.log(
    "PASS order/refund temporary contact, blur cleanup, account-change races, phone layout and refund all terminal states",
  );
  failRegistrations = false;
  await page.goto(origin + "/activities");
  await page.locator("td[data-label]").first().waitFor();
  await page.evaluate(() => scrollTo(0, 300));
  const scrollBefore = await page.evaluate(() => scrollY);
  await page.getByRole("button", { name: "打开菜单", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "后台导航菜单" });
  await dialog.waitFor();
  assert.equal(await page.evaluate(() => document.body.style.position), "fixed");
  assert.equal(await page.locator(".admin-main").evaluate((el) => el.inert), true);
  await page.keyboard.press("Shift+Tab");
  assert.equal(
    await page
      .getByRole("button", { name: "退出登录", exact: true })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await page.keyboard.press("Tab");
  assert.equal(
    await dialog
      .getByRole("button", { name: "关闭菜单", exact: true })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await page.keyboard.press("Escape");
  assert.equal(
    await page.getByRole("button", { name: "打开菜单", exact: true }).getAttribute("aria-expanded"),
    "false",
  );
  assert.equal(await page.evaluate(() => document.body.style.position), "");
  assert.equal(await page.evaluate(() => scrollY), scrollBefore);
  assert.equal(
    await page
      .getByRole("button", { name: "打开菜单", exact: true })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await page.getByRole("button", { name: "打开菜单", exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForFunction(() => document.body.style.position === "");
  assert.equal(await page.evaluate(() => document.body.style.position), "");
  console.log(
    "PASS drawer Escape, focus cycle/restore, inert background, scroll restore and resize cleanup",
  );
  trade.status = "refunded";
  trade.refund_status = "refunded";
  trade.refund_case_id = trade.case_id;
  trade.successful_refund_cents = "4000";
  for (const path of [
    "/orders",
    `/orders/${trade.order_id}`,
    "/refunds",
    `/refunds/${trade.case_id}`,
  ]) {
    await page.goto(origin + path);
    if (path === "/refunds")
      await chooseActivityOption(page, "处理状态", "全部");
    await page.getByText("已部分退款", { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => document.querySelector("#admin-sidebar").getBoundingClientRect().right <= 0);
    await page.locator(".t-select__dropdown").waitFor({ state: "hidden" });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({
      path:
        artifacts +
        `review-partial-${path.includes("refunds") ? "refund" : "order"}-${path.split("/").length > 2 ? "detail" : "list"}-20261009.png`,
      fullPage: true,
      animations: "disabled",
    });
  }
  console.log("PASS partial refund amount/status in all four financial views with phone layout");
  assert.deepEqual(errors, []);
  await context.close();
} catch (error) {
  console.log(
    JSON.stringify({
      errors,
      lastRequests: requests.slice(-8),
      body: await currentPage?.locator("body").innerText(),
    }),
  );
  await currentPage?.screenshot({ path: artifacts + "mobile-lists-failure.png", fullPage: true });
  throw error;
} finally {
  await browser?.close();
  server?.kill();
}
