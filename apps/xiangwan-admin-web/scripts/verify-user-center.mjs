// Isolated browser contracts: no production session, business writes or provider calls.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import net from "node:net";
import { fileURLToPath } from "node:url";
import {
  chooseActivityOption,
  newIsolatedOperatorContext,
  isolatedOperatorID,
  isolatedCSRF,
} from "./isolated-operator-session.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.XIANGWAN_PLAYWRIGHT_MODULE || "playwright");
const appDirectory = fileURLToPath(new URL("../", import.meta.url));
const artifacts =
  process.env.XIANGWAN_VERIFY_ARTIFACTS ||
  fileURLToPath(new URL("../../../.plan/xiangwan-admin-crud/", import.meta.url));
const id = (n) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const userId = id(1),
  registrationId = id(2),
  instanceId = id(3),
  sessionId = id(4),
  seriesId = id(5);
const user = {
  id: userId,
  nickname: "小禾",
  avatar_url: "",
  phone_masked: "+86****1234",
  occupation: "产品设计",
  introduction: "用户长期简介",
  tags: ["AI 实践", "社区协作"],
};
const registration = {
  id: registrationId,
  instance_id: instanceId,
  session_id: sessionId,
  series_id: seriesId,
  contact_name: "张*",
  contact_phone: "+86****1234",
  instance_title: "城市 AI 共创圆桌",
  session_title: "第十二场实践分享",
  participation_status: "confirmed",
  payment_status: "paid_confirmed",
  checkin_status: "checked_in",
  created_at: "2026-10-08T01:00:00Z",
  session_start_at: "2026-10-18T01:00:00Z",
  session_end_at: "2026-10-18T04:00:00Z",
};
const summary = {
  confirmed_registrations: 37,
  attended_sessions: 18,
  current_roles: [
    { role: "host", count: 5 },
    { role: "speaker", count: 3 },
  ],
};
const answer = {
  registration_id: registrationId,
  instance_id: instanceId,
  session_id: sessionId,
  items: Array.from({ length: 20 }, (_, index) => ({
    field_id: id(100 + index),
    field_label: `第 ${index + 1} 个问题：你希望参加哪些 AI 共创实践？`,
    required: index === 0,
    sort_order: index,
    options: [{ code: "other", label: "其他", allow_input: true }],
    answer_values:
      index === 0
        ? ["other:智能硬件与城市文化活动"]
        : [`布局验收答卷第 ${index + 1} 项\n这是一段较长的多行回答，用来核对手机端换行和滚动。`],
  })).reverse(),
};
const privateSearch = "13800001234";
const overviewTitle = "第十三期天津 AI 圆桌：最近有效现场参与流程验证";
const activityOverview = {
  confirmed_registrations: 4,
  latest_attended_activity: overviewTitle,
  roles: [
    { label: "本场领队", current: true },
    { label: "公益活动联合策划和嘉宾沟通负责人", current: false },
  ],
  additional_role_count: 2,
};
const secondCouponCursor = "isolated-next-coupon-page";
const searchRequests = [];
const couponQueries = [];
let server,
  browser,
  owner = isolatedOperatorID,
  heldAnswer,
  holdAnswers = false,
  heldSearch = null,
  legacyOverview = true,
  failSearchPageTwo = false,
  failCouponPageTwo = false,
  historyQueries = [];
const errors = [];
const envelope = (data) => ({ code: 0, message: "ok", data });
async function startServer() {
  const port = await new Promise((resolve) => {
    const listener = net.createServer();
    listener.listen(0, "127.0.0.1", () => {
      const port = listener.address().port;
      listener.close(() => resolve(port));
    });
  });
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
  let log = "";
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (value) => {
      log = (log + value).slice(-3000);
    });
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error(log);
    try {
      if ((await fetch(origin)).ok) return origin;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error(log);
}
try {
  await mkdir(artifacts, { recursive: true });
  const origin = await startServer();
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
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname.replace("/api/v1/xiangwan/admin", "");
    const reply = (data) => route.fulfill({ json: envelope(data) });
    if(path.endsWith("/presentation-roles") && request.method()==="GET") return route.fulfill({json:{code:0,message:"ok",data:{items:[["leader","本场领队"],["host","主持人"],["speaker","分享嘉宾"],["invited_guest","特邀嘉宾"],["partner","协办伙伴"],["other","其他"]].map(([code,name])=>({code,name,active:true,version:0,reference_count:0}))}}});
    if (path === "/auth/status")
      return reply({
        enabled: true,
        authenticated: true,
        principal_id: owner,
        grants: [{ capability: "super_admin", scope_type: "tenant" }],
      });
    if (path === "/checkin-targets")
      return reply({
        items: [
          {
            series_id: seriesId,
            series_title: "AI 系列",
            instance_id: instanceId,
            instance_title: registration.instance_title,
            session_id: sessionId,
            session_title: registration.session_title,
            session_start_at: registration.session_start_at,
          },
        ],
        total: 1,
        page: 1,
        page_size: 100,
      });
    if (path === "/registrations")
      return reply({ items: [registration], total: 1, page: 1, page_size: 50 });
    if (path === `/registrations/${registrationId}/answers`) {
      assert.equal(url.searchParams.get("purpose"), "activity_coordination");
      if (holdAnswers)
        await new Promise((resolve) => {
          heldAnswer = resolve;
        });
      return reply(answer).catch(() => {});
    }
    if (path === "/users/search") {
      assert.equal(request.method(), "POST");
      assert.equal(url.search, "");
      assert.equal(request.headers()["x-xiangwan-csrf-token"], isolatedCSRF);
      assert.equal(request.headers()["x-xiangwan-user-overview"], "1");
      const search = request.postDataJSON();
      searchRequests.push(search);
      const gate = search.query === privateSearch ? heldSearch : null;
      if (gate) {
        gate.started.resolve();
        await gate.release.promise;
        return reply({ items: [{ ...user, nickname: "前一账号查询结果" }], total: 21, page: 1, page_size: 20 });
      }
      if (search.page === 2 && failSearchPageTwo)
        return route.fulfill({ status: 503, json: { code: 503, message: "用户列表暂时无法读取" } });
      const matches = search.query === "无匹配搜索" ? []
        : search.page === 2 ? [{ ...user, id: id(60), nickname: "第二页合成用户" }] : [user];
      const items = legacyOverview ? matches : matches.map((item) => ({
        ...item,
        activity_summary: item.id === userId ? activityOverview
          : { confirmed_registrations: 0, roles: [], additional_role_count: 0 },
      }));
      return reply({
        items, total: search.query === privateSearch ? 21 : items.length, page: search.page, page_size: 20,
      });
    }
    if (path === `/users/${userId}/activities`) {
      historyQueries.push(url.search);
      let items = [
        {
          id: registrationId,
          instance_id: instanceId,
          session_id: sessionId,
          title: `${registration.instance_title} · ${registration.session_title}`,
          kind: "registration",
          status: "confirmed",
          occurred_at: registration.created_at,
        },
        {
          id: instanceId + ":leader",
          instance_id: instanceId,
          title: "本场主持活动",
          kind: "identity",
          status: "active",
          role: "host",
          occurred_at: registration.created_at,
        },
      ];
      for (const field of ["kind", "status", "role"])
        if (url.searchParams.has(field))
          items = items.filter((item) => item[field] === url.searchParams.get(field));
      return reply({
        user,
        items,
        summary,
        total: items.length,
        page: Number(url.searchParams.get("page")),
        page_size: 20,
      });
    }
    if (path === `/users/${userId}/coupons`) {
      const cursor = url.searchParams.get("cursor");
      couponQueries.push(Object.fromEntries(url.searchParams));
      assert.ok(cursor === null || cursor === secondCouponCursor);
      if (cursor && failCouponPageTwo)
        return route.fulfill({ status: 503, json: { code: 503, message: "优惠券暂时无法读取" } });
      return reply({
        user_id: userId,
        as_of: "2026-10-09T04:00:00Z",
        next_cursor: cursor ? "" : secondCouponCursor,
        items: [
          {
            id: cursor ? id(201) : id(200),
            face_value_cents: cursor ? "6000" : "5000",
            minimum_order_cents: "10000",
            state: "available",
            scope_type: "series",
            scope_label: "AI 圆桌系列",
            valid_from: "2026-10-01T00:00:00Z",
            expires_at: "2026-11-01T00:00:00Z",
          },
        ],
      });
    }
    errors.push(`unexpected ${request.method()} ${path}`);
    return route.abort();
  });
  await page.goto(origin + "/registrations");
  await page.getByRole("button", { name: "查看问卷", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "问卷内容", exact: true });
  await drawer.getByText("其他：智能硬件与城市文化活动", { exact: true }).waitFor();
  assert.equal(page.url(), origin + "/registrations");
  assert.equal(await page.getByRole("link", { name: "详情", exact: true }).count(), 0);
  const bounds = await drawer.boundingBox();
  assert.ok(bounds.x > 600 && bounds.x + bounds.width <= 1281 && bounds.height >= 899);
  assert.match(await drawer.locator("li").first().innerText(), /第 1 个问题/);
  await page.screenshot({ path: artifacts + "unified-questionnaire-desktop-20261009.png" });
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "detached" });
  assert.equal(
    await page
      .getByRole("button", { name: "查看问卷", exact: true })
      .evaluate((button) => button === document.activeElement),
    true,
  );
  console.log(
    "PASS registration row opens ordered questionnaire in right drawer; Escape restores focus; no detail navigation",
  );

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole("button", { name: "查看问卷", exact: true }).click();
    await drawer.getByText("其他：智能硬件与城市文化活动", { exact: true }).waitFor();
    assert.ok(await drawer.evaluate((element) => element.scrollWidth <= element.clientWidth + 1));
    await page.screenshot({ path: artifacts + `unified-questionnaire-${width}-20261009.png` });
    await drawer.evaluate((element) => (element.scrollTop = element.scrollHeight));
    const close = await drawer
      .getByRole("button", { name: "关闭问卷内容", exact: true })
      .boundingBox();
    assert.ok(close.y >= 0 && close.y + close.height < 100);
    await page.screenshot({
      path: artifacts + `unified-questionnaire-${width}-bottom-20261009.png`,
    });
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await drawer.getByText("答卷已收起，可重新查看。", { exact: true }).waitFor();
    assert.equal(
      await drawer.getByText("其他：智能硬件与城市文化活动", { exact: true }).count(),
      0,
    );
    await drawer.getByRole("button", { name: "关闭", exact: true }).click();
  }
  console.log(
    "PASS 320/390px long-answer wrapping, scrolling, fixed close control and background clearing",
  );

  holdAnswers = true;
  await page.getByRole("button", { name: "查看问卷", exact: true }).click();
  while (!heldAnswer) await new Promise((resolve) => setTimeout(resolve, 10));
  await drawer.getByRole("button", { name: "关闭", exact: true }).click();
  heldAnswer();
  heldAnswer = undefined;
  await page.waitForTimeout(150);
  assert.equal(await page.getByText("其他：智能硬件与城市文化活动", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "查看问卷", exact: true }).click();
  while (!heldAnswer) await new Promise((resolve) => setTimeout(resolve, 10));
  owner = id(999);
  heldAnswer();
  heldAnswer = undefined;
  await drawer.getByText("登录状态已改变，请重新打开问卷。", { exact: true }).waitFor();
  assert.equal(await drawer.getByText("其他：智能硬件与城市文化活动", { exact: true }).count(), 0);
  await drawer.getByRole("button", { name: "关闭", exact: true }).click();
  owner = isolatedOperatorID;
  holdAnswers = false;
  console.log("PASS closed drawer and changed operator reject late answers");

  await page.goto(origin + "/people");
  const searchInput = page.getByLabel("搜索用户", { exact: true });
  const retrySearch = page.getByRole("button", { name: "重试读取用户", exact: true });
  const searchError = page.locator(".consumer-user-search").getByRole("alert");
  const noUser = page.getByText("暂无匹配用户；用户完善资料或报名后自动进入用户管理。", { exact: true });
  const userRow = page.getByRole("row").filter({ hasText: user.nickname });
  await userRow.waitFor();
  for (const title of ["报名次数", "最近参与", "当前/历史身份"]) {
    assert.equal(await userRow.locator(`td[data-label="${title}"]`).innerText(), "—");
  }
  legacyOverview = false;
  const searchGate = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  heldSearch = searchGate;
  try {
    await searchInput.fill(privateSearch);
    await searchInput.press("Enter");
    await searchGate.started.promise;
    owner = id(998);
    heldSearch = null;
    searchGate.release.resolve();
    await searchError.filter({ hasText: "登录状态已改变" }).waitFor();
    assert.equal(await page.getByText("前一账号查询结果", { exact: true }).count(), 0);
    assert.equal(await noUser.count(), 0);
  } finally {
    searchGate.release.resolve();
    heldSearch = null;
    owner = isolatedOperatorID;
  }
  await retrySearch.click();
  await userRow.getByText(overviewTitle, { exact: true }).waitFor();
  assert.equal(await userRow.locator('td[data-label="报名次数"]').innerText(), "4");
  await userRow.getByText("本场领队", { exact: true }).waitFor();
  await userRow.getByText("曾任 公益活动联合策划和嘉宾沟通负责人", { exact: true }).waitFor();
  await userRow.getByText("+2", { exact: true }).waitFor();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.ok(await userRow.locator('td[data-label="当前/历史身份"] .t-tag').evaluateAll(
      (items) => {
        const rects = items.map((item) => item.getBoundingClientRect());
        const overlaps = (a, b) =>
          a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        return items.every((item, index) => {
          const rect = rects[index];
          const text = item.querySelector("span").getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth + 1 &&
            text.top >= rect.top && text.bottom <= rect.bottom &&
            rects.slice(index + 1).every((other) => !overlaps(rect, other));
        });
      },
    ));
    await page.screenshot({ path: artifacts + `people-overview-${width}.png`, fullPage: true, animations: "disabled" });
  }
  assert.deepEqual(searchRequests.at(-1), { query: privateSearch, page: 1, page_size: 20 });
  failSearchPageTwo = true;
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await searchError.filter({ hasText: "用户列表暂时无法读取" }).waitFor();
  assert.equal(await noUser.count(), 0);
  await searchInput.fill("未提交的搜索");
  failSearchPageTwo = false;
  await retrySearch.click();
  const secondUser = page.getByRole("row").filter({ hasText: "第二页合成用户" });
  await secondUser.waitFor();
  assert.equal(await secondUser.locator('td[data-label="报名次数"]').innerText(), "0");
  assert.equal(await secondUser.locator('td[data-label="最近参与"]').innerText(), "—");
  assert.equal(historyQueries.length, 0, "overview must not fetch individual user history");
  console.log("PASS 320/390px People overview summary, old-server omission, real zero and no per-user requests");
  assert.deepEqual(searchRequests.slice(-2),
    Array.from({ length: 2 }, () => ({ query: privateSearch, page: 2, page_size: 20 })));
  await searchInput.fill("无匹配搜索");
  await searchInput.press("Enter");
  await noUser.waitFor();
  assert.equal(await searchError.count(), 0);
  await searchInput.fill("");
  await searchInput.press("Enter");
  await page.getByRole("button", { name: "查看活动记录", exact: true }).click();
  await page.waitForURL(`**/people/${userId}`);
  await page.getByText("用户长期简介", { exact: true }).waitFor();
  assert.equal(
    await page
      .locator(".user-summary-grid strong")
      .allTextContents()
      .then((values) => values.join(",")),
    "37,18",
  );
  const confirmedRead = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname.endsWith(`/users/${userId}/activities`) &&
      url.searchParams.get("status") === "confirmed";
  });
  await chooseActivityOption(page, "状态", "已报名");
  await confirmedRead;
  await chooseActivityOption(page, "本场身份", "主持人");
  await page.getByText("本场主持活动", { exact: true }).waitFor();
  assert.match(historyQueries.at(-1), /kind=identity/);
  assert.match(historyQueries.at(-1), /role=host/);
  assert.equal(new URLSearchParams(historyQueries.at(-1)).has("status"), false);
  assert.equal(await page.getByRole("combobox", { name: "记录类型", exact: true })
    .getAttribute("data-selected-value"), "identity");
  assert.equal(
    await page
      .locator(".user-summary-grid strong")
      .allTextContents()
      .then((values) => values.join(",")),
    "37,18",
  );
  await page.getByRole("button", { name: "报名问卷", exact: true }).click();
  await page.getByRole("button", { name: "查看问卷", exact: true }).click();
  await drawer.getByText("其他：智能硬件与城市文化活动", { exact: true }).waitFor();
  await drawer.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "当前优惠券", exact: true }).click();
  await page.getByText("¥50.00", { exact: true }).waitFor();
  await page.getByText("满 ¥100.00 可用", { exact: true }).waitFor();
  failCouponPageTwo = true;
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "优惠券暂时无法读取" }).waitFor();
  await page.getByText("第 2 页", { exact: true }).waitFor();
  assert.equal(await page.getByText("当前分类没有优惠券", { exact: true }).count(), 0);
  failCouponPageTwo = false;
  await page.getByRole("button", { name: "重试读取优惠券", exact: true }).click();
  await page.getByText("¥60.00", { exact: true }).waitFor();
  assert.deepEqual(couponQueries.slice(-2),
    Array.from({ length: 2 }, () => ({ state: "available", limit: "20", cursor: secondCouponCursor })));
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await page.getByText("优惠券已收起，可重新读取。", { exact: true }).waitFor();
  assert.equal(await page.getByText("¥60.00", { exact: true }).count(), 0);
  const hiddenCoupons = page.locator(".admin-tdesign-table .t-table__empty-row").filter({ hasText: "优惠券已收起，可重新读取。" });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const box = await hiddenCoupons.boundingBox();
    assert.ok(box.height <= 72 && box.x >= 0 && box.x + box.width <= width + 1);
  }
  await hiddenCoupons.screenshot({ path: artifacts + "people-coupon-compact-390.png" });
  await page.getByRole("button", { name: "重新读取优惠券", exact: true }).click();
  await page.getByText("¥60.00", { exact: true }).waitFor();
  assert.equal(couponQueries.at(-1).cursor, secondCouponCursor);
  await page.getByRole("button", { name: "刷新优惠券", exact: true }).click();
  await page.getByText("¥50.00", { exact: true }).waitFor();
  assert.equal(Object.hasOwn(couponQueries.at(-1), "cursor"), false);
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({
    path: artifacts + "unified-user-center-390-20261009.png",
    fullPage: true,
  });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const stored = await page.evaluate(() =>
    JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
  );
  assert.ok(!stored.includes("智能硬件") && !stored.includes("用户长期简介") &&
    !stored.includes(privateSearch) && !stored.includes(overviewTitle));
  assert.equal(await page.getByRole("link", {name:"查看作品",exact:true}).getAttribute("href"), `/works?author_id=${userId}`);
  await page.getByRole("link", { name: "返回用户管理", exact: true }).click();
  await page.getByLabel("搜索用户", { exact: true }).waitFor();
  console.log(
    "PASS People account-fenced search, exact-page retry, compatible activity filters, full-history counts and exact coupon cursor recovery",
  );
  assert.deepEqual(errors, []);
  assert.ok(isolatedCSRF);
} finally {
  heldAnswer?.();
  heldSearch?.release.resolve();
  await browser?.close();
  server?.kill();
}
