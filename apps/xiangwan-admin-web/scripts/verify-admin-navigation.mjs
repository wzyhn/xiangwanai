// Production-built UI with isolated read-only API fixtures; no real account or writes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import net from "node:net";
import { fileURLToPath } from "node:url";
import {
  chooseActivityOption,
  isolatedOperatorID,
  newIsolatedOperatorContext,
} from "./isolated-operator-session.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.XIANGWAN_PLAYWRIGHT_MODULE || "playwright");
const appDirectory = fileURLToPath(new URL("../", import.meta.url));
const artifacts =
  process.env.XIANGWAN_VERIFY_ARTIFACTS ||
  fileURLToPath(new URL("../../../.plan/xiangwan-admin-crud/", import.meta.url));
const uuid = (n) => `55555555-5555-4555-8555-${String(n).padStart(12, "0")}`;
const series = [1, 2].map((n) => ({
  id: uuid(n),
  title: `导航系列${n}`,
  activity_type: "course",
  status: "active",
  version: 1,
  is_recurring: false,
  home_visible: true,
}));
const items = Array.from({ length: 124 }, (_, i) => ({
  instance: {
    id: uuid(1000 + i),
    series_id: series[i < 121 ? 0 : 1].id,
    title: `导航活动${i + 1}`,
    activity_type: "course",
    status: "draft",
    version: 1,
    presentation_revision: 1,
    publication_version: 0,
    quick_tag_codes: [],
    detail_blocks: [],
  },
  series_title: series[i < 121 ? 0 : 1].title,
  session_count: 0,
}));
const onsiteAccounts = series.map((entry, index) => ({
  principal: uuid(500 + index),
  target: {
    series_id: entry.id,
    series_title: entry.title,
    instance_id: uuid(300 + index),
    instance_title: `授权活动${index + 1}`,
    session_id: uuid(8 + index),
    session_title: `授权场次${index + 1}`,
    session_start_at: "2026-10-07T01:30:00Z",
  },
}));
const envelope = (data) => ({ code: 0, message: "ok", data });
let server,
  browser,
  testOrigin,
  fail = false,
  empty = false,
  delay = false,
  onsiteAccount = 0,
  onsiteTargetsAvailable = true;
const errors = [],
  requests = [];

async function startServer() {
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
      cwd: appDirectory,
      windowsHide: true,
      env: { ...process.env, XIANGWAN_ADMIN_API_ORIGIN: "http://127.0.0.1:1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (value) => {
      output = (output + value).slice(-3000);
    });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw Error(output);
    try {
      if ((await fetch(origin)).ok) return origin;
    } catch {
      /* Server starting. */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error("Browser test server did not start: " + output);
}

async function contextFor(capability, scope = "tenant") {
  const context = await newIsolatedOperatorContext(browser, testOrigin, {
    viewport: { width: 1280, height: 800 },
    serviceWorkers: "block",
  });
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/xiangwan", "");
    requests.push({ capability, path, query: url.search, method: request.method() });
    assert.equal(request.method(), "GET", "navigation must not create business writes");
    const reply = (data) => route.fulfill({ json: envelope(data) });
    const onsite = scope === "session" ? onsiteAccounts[onsiteAccount] : null;
    if (request.method() === "GET" && path.endsWith("/activity-types"))
      return reply({
        items: [{ code: "course", name: "课程", version: 1, series_count: 0, reference_count: 0 }],
      });
    if (path === "/admin/auth/status")
      return reply({
        enabled: true,
        authenticated: true,
        principal_id: onsite?.principal ?? isolatedOperatorID,
        grants: [{
          capability,
          scope_type: scope,
          ...(onsite ? { scope_id: onsite.target.session_id } : {}),
        }],
      });
    if (path === "/admin/series")
      return reply({ items: series, total: series.length, page: 1, page_size: 100 });
    if (path === "/admin/instances") {
      assert.equal(
        capability,
        "activity_operator",
        "restricted roles never mount the activity reader",
      );
      if (fail)
        return route.fulfill({ status: 503, json: { code: 503, message: "isolated unavailable" } });
      const selected = url.searchParams.get("series_id");
      const rows = empty
        ? []
        : items.filter((item) => !selected || item.instance.series_id === selected);
      const page = Number(url.searchParams.get("page") || 1),
        size = Number(url.searchParams.get("page_size") || 100);
      if (delay && selected === series[0].id)
        await new Promise((resolve) => setTimeout(resolve, 900));
      return reply({
        items: rows.slice((page - 1) * size, page * size),
        total: rows.length,
        page,
        page_size: size,
      });
    }
    if (path.endsWith("/questionnaire-settings") || path.endsWith("/questionnaire-default"))
      return reply({
        version: 0,
        series_version: 0,
        scope: "series",
        enabled: false,
        questionnaire: { configured: false, fields: [] },
      });
    if (path.endsWith("/review-status"))
      return reply({ public_review_eligible: false, public_review_available: false, sessions: [] });
    const detail = items.find((item) => path === `/admin/instances/${item.instance.id}`);
    if (detail)
      return reply({
        instance: detail.instance,
        series: series.find((row) => row.id === detail.instance.series_id),
        sessions: [],
        questionnaire: { configured: false, fields: [] },
      });
    if (path === "/public-policies")
      return reply({ published_versions: [{ kind: "privacy", version: "privacy-test" }] });
    if (path === "/admin/brand-profile") return reply({ quick_tags: [] });
    if (path === "/admin/refund-cases")
      return reply({ items: [], has_more: false, status: "pending_manual" });
    if (onsite && path === "/admin/checkin-targets") {
      const targets = onsiteTargetsAvailable ? [onsite.target] : [];
      return reply({ items: targets, total: targets.length, page: 1, page_size: 100 });
    }
    if (onsite && path === "/admin/registrations") {
      const target = onsite.target;
      const query = url.searchParams;
      if (query.get("session_id") !== target.session_id)
        return route.fulfill({ status: 403, json: { code: 403, message: "场次超出授权范围" } });
      const matches = ["series_id", "instance_id"].every((key) => !query.has(key) || query.get(key) === target[key]);
      const page = Number(query.get("page"));
      const total = matches ? 51 : 0;
      return reply({
        items: page <= Math.ceil(total / 50) ? [{
          ...target,
          id: uuid(600 + onsiteAccount),
          contact_name: "李**",
          contact_phone: "****0440",
          participation_status: "confirmed",
          checkin_status: "not_checked_in",
          created_at: target.session_start_at,
        }] : [],
        total,
        page,
        page_size: 50,
      });
    }
    return reply({ items: [], total: 0, page: 1, page_size: 100 });
  });
  context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
  return context;
}

try {
  await mkdir(artifacts, { recursive: true });
  const origin = await startServer();
  testOrigin = origin;
  browser = await chromium.launch({
    headless: true,
    ...(process.env.XIANGWAN_BROWSER_EXECUTABLE
      ? { executablePath: process.env.XIANGWAN_BROWSER_EXECUTABLE }
      : {}),
  });
  const context = await contextFor("activity_operator");
  const page = await context.newPage();
  const listURL = `${origin}/activities?series_id=${series[0].id}&page=2`;
  await page.goto(listURL);
  await page.getByText("共 121 期 · 第 2 / 7 页", { exact: true }).waitFor();
  assert.equal(await page.locator("tbody tr").count(), 20);
  assert.ok(
    requests.some(
      (row) =>
        row.path === "/admin/instances" && new URLSearchParams(row.query).get("page") === "2",
    ),
    "all backend pages are read before local pagination",
  );
  assert.equal(await page.getByRole("combobox", { name: "活动系列", exact: true }).getAttribute("data-selected-value"), series[0].id);
  await page.getByRole("link", { name: "编辑", exact: true }).first().click();
  await page.getByRole("link", { name: "返回活动管理", exact: true }).waitFor();
  await page.reload();
  await page.getByRole("link", { name: "返回活动管理", exact: true }).click();
  await page.waitForURL(listURL);
  await page.getByText("共 121 期 · 第 2 / 7 页", { exact: true }).waitFor();
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await page.getByText("共 121 期 · 第 3 / 7 页", { exact: true }).waitFor();
  await page.goBack();
  await page.getByText("共 121 期 · 第 2 / 7 页", { exact: true }).waitFor();
  await page.getByRole("link", { name: "创建新一期", exact: true }).click();
  await page.getByRole("link", { name: "取消", exact: true }).click();
  await page.waitForURL(listURL);
  console.log(
    "PASS activity pagination, detail reload, create cancel and browser back preserve series/page",
  );

  await page.getByText("共 121 期 · 第 2 / 7 页", { exact: true }).waitFor();
  fail = true;
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "活动加载失败" }).waitFor();
  assert.equal(await page.getByRole("link", { name: "查看", exact: true }).count(), 0);
  assert.deepEqual(await page.locator(".metric strong").allTextContents(), ["—", "—", "—", "—"]);
  assert.equal(await page.getByText(/暂无活动期次/).count(), 0);
  fail = false;
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.getByText("共 121 期 · 第 2 / 7 页", { exact: true }).waitFor();
  empty = true;
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.getByText("当前系列暂无活动期次，可清除筛选查看其他系列。", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "下一页", exact: true }).isDisabled(), true);
  empty = false;
  await page.reload();
  await page.getByText("共 121 期 · 第 2 / 7 页", { exact: true }).waitFor();
  console.log(
    "PASS failed refresh hides stale rows/metrics, retry retains filters and empty result stays distinct",
  );

  delay = true;
  const waiting = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname.endsWith("/admin/instances") &&
      request.url().includes(series[0].id),
  );
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await waiting;
  await chooseActivityOption(page, "活动系列", series[1].title);
  await page.getByText("共 3 期 · 第 1 / 1 页", { exact: true }).waitFor();
  await page.waitForTimeout(1100);
  assert.equal(await page.locator("tbody tr").count(), 3);
  assert.ok((await page.locator("tbody").innerText()).includes("导航活动122"));
  delay = false;
  await page.getByRole("button", { name: "清除筛选", exact: true }).click();
  await page.getByText("共 124 期 · 第 1 / 7 页", { exact: true }).waitFor();
  await page.goto(`${origin}/activities?series_id=invalid&page=-2`);
  await page.getByText("共 124 期 · 第 1 / 7 页", { exact: true }).waitFor();
  console.log(
    "PASS filter race ignores stale requests, changing series resets page and invalid query uses safe defaults",
  );

  const shortcuts = page.getByRole("navigation", { name: "活动运营常用入口" });
  assert.deepEqual(
    await shortcuts
      .locator("a")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href"))),
    ["/questionnaire-templates", "/people", "/registrations", "/checkin-live"],
  );
  await page.setViewportSize({ width: 1280, height: 480 });
  const nav = page.getByRole("navigation", { name: "后台导航" });
  await nav.getByRole("link", { name: "签到核销", exact: true }).scrollIntoViewIfNeeded();
  assert.equal(await nav.evaluate((node) => node.scrollTop > 0), true);
  assert.equal(await page.getByRole("button", { name: "退出登录", exact: true }).isVisible(), true);
  await page.setViewportSize({ width: 390, height: 700 });
  const menuToggle = page.getByRole("button", { name: "打开菜单", exact: true });
  await menuToggle.click();
  await nav.hover();
  await page.mouse.wheel(0, 1000);
  await page.waitForFunction(() => {
    const navigation = document.querySelector('[aria-label="后台导航"]');
    return navigation.scrollTop > 0 && navigation.scrollHeight - navigation.clientHeight - navigation.scrollTop < 2;
  });
  assert.equal(await nav.getByRole("link", { name: "首页配置", exact: true }).evaluate((link) => {
    const bounds = link.getBoundingClientRect();
    const scrollport = link.closest("nav").getBoundingClientRect();
    return bounds.top >= scrollport.top && bounds.bottom <= scrollport.bottom + 1;
  }), true);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "打开菜单");
  await menuToggle.click();
  await nav.getByRole("link", { name: "活动管理", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector(".sidebar").classList.contains("open"));
  await page.waitForFunction(
    () => document.querySelector(".sidebar").getBoundingClientRect().right <= 0,
  );
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({ path: artifacts + "eighth-activity-list-mobile.png", fullPage: true });
  console.log(
    "PASS four operational shortcuts, short sidebar scrolling and mobile overview closes the menu",
  );

  await page.goto(`${origin}/checkin-live`);
  await page.getByRole("heading", { name: "扫码签到", exact: true }).waitFor();
  for (const width of [768, 900, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `check-in fits the ${width}px tablet beside the sidebar`);
    await page.screenshot({ path: artifacts + `checkin-tablet-${width}-20261028.png` });
  }
  console.log("PASS check-in tablet layout does not force the fixed minimum column widths offscreen");

  const financeContext = await contextFor("finance");
  const financePage = await financeContext.newPage();
  await financePage.goto(`${origin}/activities`);
  await financePage.getByRole("heading", { name: "当前账号没有此页面权限", exact: true }).waitFor();
  assert.match(
    await financePage.getByRole("alert").filter({ hasText: "当前账号没有此页面权限" }).innerText(),
    /需要活动运营权限/,
  );
  assert.equal(
    await financePage
      .getByRole("navigation", { name: "后台导航" })
      .getByRole("link", { name: "活动管理", exact: true })
      .count(),
    0,
  );
  assert.equal(
    requests.filter((row) => row.capability === "finance" && row.path === "/admin/instances")
      .length,
    0,
  );
  await financePage.screenshot({ path: artifacts + "eighth-finance-denied.png", fullPage: true });
  await financePage.getByRole("link", { name: "前往可用入口", exact: true }).click();
  await financePage.waitForURL(`${origin}/refunds`);
  await financePage.getByText("当前状态没有退款记录。", { exact: true }).waitFor();
  await financePage.screenshot({ path: artifacts + "eighth-finance-entry.png", fullPage: true });
  const financeEmpty = financePage.locator(".admin-tdesign-table .t-table__empty-row");
  for (const width of [390, 320]) {
    await financePage.setViewportSize({ width, height: 700 });
    const box = await financeEmpty.boundingBox();
    assert.ok(box.height <= 72 && box.x >= 0 && box.x + box.width <= width + 1);
  }
  await financeEmpty.screenshot({ path: artifacts + "refund-table-empty-320.png" });
  console.log(
    "PASS finance denied activity reader has an explanation and can enter its authorized refund page",
  );

  const onsiteContext = await contextFor("onsite_checkin", "session");
  const onsitePage = await onsiteContext.newPage();
  await onsitePage.goto(`${origin}/people`);
  await onsitePage.getByRole("heading", { name: "当前账号没有此页面权限", exact: true }).waitFor();
  const onsiteNav = onsitePage.getByRole("navigation", { name: "后台导航" });
  assert.equal(await onsiteNav.getByRole("link", { name: "签到核销", exact: true }).count(), 1);
  assert.equal(await onsiteNav.getByRole("link", { name: "用户管理", exact: true }).count(), 0);
  assert.equal(
    requests.filter(
      (row) => row.capability === "onsite_checkin" && row.path.startsWith("/admin/users"),
    ).length,
    0,
  );
  await onsitePage.goto(`${origin}/registrations`);
  const firstTarget = onsiteAccounts[0].target;
  const scopedSession = onsitePage.getByRole("combobox", { name: "场次", exact: true });
  await onsitePage.getByText("共 51 条 · 第 1 / 2 页", { exact: true }).waitFor();
  await scopedSession.click();
  const firstOption = onsitePage.getByRole("option", { name: /^授权活动1 · 授权场次1 · / });
  await firstOption.waitFor();
  assert.equal(await firstOption.getAttribute("aria-selected"), "true");
  assert.equal(await onsitePage.getByRole("option").count(), 1);
  await onsitePage.keyboard.press("Escape");
  await firstOption.waitFor({ state: "hidden" });
  await chooseActivityOption(onsitePage, "活动系列", firstTarget.series_title);
  await chooseActivityOption(onsitePage, "活动期次", firstTarget.instance_title);
  await chooseActivityOption(onsitePage, "参与状态", "已确认");
  await onsitePage.getByRole("button", { name: "下一页", exact: true }).click();
  await onsitePage.getByText("共 51 条 · 第 2 / 2 页", { exact: true }).waitFor();
  assert.deepEqual(Object.fromEntries(new URLSearchParams(
    requests.findLast(({ path }) => path === "/admin/registrations").query,
  )), {
    page: "2",
    page_size: "50",
    series_id: firstTarget.series_id,
    instance_id: firstTarget.instance_id,
    session_id: firstTarget.session_id,
    participation_status: "confirmed",
  });
  await onsitePage.goto(`${origin}/people`);
  await onsitePage.getByRole("heading", { name: "当前账号没有此页面权限", exact: true }).waitFor();
  onsiteAccount = 1;
  const returnStart = requests.length;
  await onsiteNav.getByRole("link", { name: "报名管理", exact: true }).click();
  await onsitePage.getByText("共 51 条 · 第 1 / 2 页", { exact: true }).waitFor();
  const secondTarget = onsiteAccounts[1].target;
  await onsitePage.locator("tbody").getByText(secondTarget.instance_title, { exact: true }).waitFor();
  assert.deepEqual(requests.slice(returnStart)
    .filter(({ path }) => path === "/admin/registrations")
    .map(({ query }) => Object.fromEntries(new URLSearchParams(query))), [{
      page: "1",
      page_size: "50",
      session_id: secondTarget.session_id,
      participation_status: "confirmed",
    }]);
  assert.equal(await scopedSession.getAttribute("data-selected-value"), secondTarget.session_id);
  for (const label of ["活动系列", "活动期次"]) {
    assert.equal(
      await onsitePage.getByRole("combobox", { name: label, exact: true }).getAttribute("data-selected-value"),
      "",
    );
  }
  assert.equal(await onsitePage.getByRole("button", { name: /查看问卷|答卷汇总|导出筛选报名名单/ }).count(), 0);
  console.log("PASS switching onsite accounts recovers the saved scope before the first list request");

  onsiteTargetsAvailable = false;
  const refreshStart = requests.length;
  await onsitePage.getByRole("button", { name: "刷新", exact: true }).click();
  await onsitePage.getByText("共 0 条 · 第 1 / 1 页", { exact: true }).waitFor();
  assert.equal(await scopedSession.isDisabled(), true);
  assert.equal(await scopedSession.inputValue(), "暂无授权场次");
  assert.equal(requests.slice(refreshStart).filter(({ path }) => path === "/admin/registrations").length, 0);
  console.log("PASS session-scoped navigation keeps users and answer exports private, and empty scope sends no list request");
  assert.deepEqual(errors, []);
  await onsiteContext.close();
  await financeContext.close();
  await context.close();
} finally {
  await browser?.close();
  server?.kill();
}
