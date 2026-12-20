import { chooseActivityOption, newIsolatedOperatorContext, isolatedOperatorID } from "./isolated-operator-session.mjs";
// Real browser, isolated API and no customer data or writes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import net from "node:net";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.XIANGWAN_PLAYWRIGHT_MODULE || "playwright");
const appDirectory = fileURLToPath(new URL("../", import.meta.url));
const artifacts = fileURLToPath(new URL("../../../.plan/xiangwan-admin-crud/", import.meta.url));
const id = (n) => `66666666-6666-4666-8666-${String(n).padStart(12, "0")}`;
const initial = {
  id: id(1),
  title: "已有课程系列",
  activity_type: "course",
  activity_type_locked: true,
  status: "active",
  home_visible: true,
  published_instances: 3,
  registration_count: 48,
  favorite_count: 2,
  version: 4,
};
let rows = [initial],
  types = [
    { code: "course", name: "课程", version: 1, series_count: 1, reference_count: 4 },
    { code: "competition", name: "赛事", version: 1, series_count: 0, reference_count: 0 },
    { code: "special_event", name: "测试临时类型", version: 1, series_count: 0, reference_count: 0 },
  ];
const writes = [],
  receipts = new Map(),
  errors = [],
  dialogs = [];
let server,
  browser,
  loseCreate = true,
  loseDelete = true,
  failCatalogue = false,
  rejectNext = false;
const listener = net.createServer();
const port = await new Promise((resolve) =>
  listener.listen(0, "127.0.0.1", () => {
    const port = listener.address().port;
    listener.close(() => resolve(port));
  }),
);
const origin = `http://127.0.0.1:${port}`;
try {
  await mkdir(artifacts, { recursive: true });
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
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error(log);
    try {
      if ((await fetch(origin)).ok) break;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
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
    const req = route.request(),
      path = new URL(req.url()).pathname.replace("/api/v1/xiangwan/admin", "");
    const reply = (data) => route.fulfill({ json: { code: 0, message: "ok", data } });
    if (req.method() === "GET") {
      if (path === "/auth/status")
        return reply({
          enabled: true,
          authenticated: true,
          principal_id: isolatedOperatorID,
          grants: [{ capability: "super_admin", scope_type: "tenant" }],
        });
      if (path === "/series")
        return reply({ items: rows, total: rows.length, page: 1, page_size: 100 });
      if (path === "/activity-types") {
        if (failCatalogue) return route.fulfill({ status: 503, json: { code: 503, message: "目录暂不可用" } });
        return reply({ items: types });
      }
      if (path.endsWith("/questionnaire-settings") || path.endsWith("/questionnaire-default"))
        return reply({
          version: 0,
          series_version: 0,
          enabled: false,
          scope: "series",
          questionnaire: { configured: false, fields: [] },
        });
      if (path === "/brand-profile") return reply({ quick_tags: [] });
      if (path.endsWith("/public-policies")) return reply({ published_versions: [] });
      return reply({ items: [], total: 0, page: 1, page_size: 100 });
    }
    const body = req.postDataJSON(),
      operation = req.headers()["idempotency-key"];
    assert.match(operation, /^[0-9a-f-]{36}$/);
    const intent = { path, method: req.method(), body, operation };
    writes.push(intent);
    if (receipts.has(operation)) {
      assert.deepEqual(intent, receipts.get(operation).intent);
      return reply(receipts.get(operation).value);
    }
    if (rejectNext) {
      rejectNext = false;
      return route.fulfill({ status: 409, json: { code: 10005, message: "version conflict" } });
    }
    let value;
    if (path === "/activity-types") {
      assert.equal(req.method(), "POST");
      assert.ok(!types.some((item) => item.name === body.name));
      value = {
        code: operation.replaceAll("-", ""),
        name: body.name,
        version: 1,
        series_count: 0,
        reference_count: 0,
      };
      types = [...types, value];
      receipts.set(operation, { intent, value });
      if (loseCreate) {
        loseCreate = false;
        return route.abort("connectionreset");
      }
    } else if (path.startsWith("/activity-types/")) {
      assert.equal(req.method(), "DELETE");
      value = types.find((item) => path.endsWith(item.code));
      assert.ok(value);
      assert.equal(value.reference_count, 0);
      assert.equal(body.expected_version, value.version);
      types = types.filter((item) => item.code !== value.code);
      value = { ...value, version: value.version + 1 };
      receipts.set(operation, { intent, value });
      if (loseDelete) {
        loseDelete = false;
        return route.abort("connectionreset");
      }
    } else if (path === "/series") {
      assert.equal(req.method(), "POST");
      value = {
        ...initial,
        ...body,
        id: id(2),
        status: "draft",
        activity_type_locked: false,
        published_instances: 0,
        registration_count: 0,
        version: 1,
      };
      rows = [value, ...rows];
      types = types.map((item) =>
        item.code === body.activity_type
          ? {
              ...item,
              series_count: item.series_count + 1,
              reference_count: item.reference_count + 1,
            }
          : item,
      );
    } else if (path.startsWith("/series/")) {
      assert.equal(body.expected_version, initial.version);
      value = { ...initial, ...body, version: initial.version + 1 };
      rows = rows.map((item) => (item.id === value.id ? value : item));
    } else throw Error(`Unexpected write ${path}`);
    receipts.set(operation, { intent, value });
    return reply(value);
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.accept();
  });
  await page.goto(origin + "/series");
  await page.getByRole("article", { name: initial.title, exact: true }).waitFor();
  async function blockRecoveryCleanup(key) {
    await page.evaluate((key) => {
      const remove = Storage.prototype.removeItem;
      window.__restoreSeriesCleanup = () => { Storage.prototype.removeItem = remove; };
      Storage.prototype.removeItem = function (name) {
        if (name === key) throw new Error("隔离测试阻断清理");
        return remove.call(this, name);
      };
    }, key);
  }
  await chooseActivityOption(page, "活动类型", "测试临时类型");
  types = types.filter(item => item.code !== "special_event");
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.getByText("所选类型已不在目录中，已恢复显示全部类型。", { exact: true }).waitFor();
  await page.getByRole("article", { name: initial.title, exact: true }).waitFor();
  assert.equal(await page.getByRole("combobox", { name: "活动类型", exact: true }).getAttribute("data-selected-value"), "");
  rows = [...rows, { ...initial, id: id(9), title: "服务器新增系列" }];
  failCatalogue = true;
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.getByRole("alert").filter({hasText:"类型读取失败"}).waitFor();
  await page.getByRole("article", { name: "服务器新增系列", exact: true }).waitFor();
  await page.getByRole("article", { name: initial.title }).getByRole("button", { name: "编辑系列", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "保存修改", exact: true }).isEnabled(), true);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  failCatalogue = false;
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.getByRole("alert").filter({hasText:"类型读取失败"}).waitFor({state:"hidden"});
  console.log("PASS removed catalogue filter clears, directory failure retains updated series and locked-type editing");
  assert.equal(await page.locator(".series-panel table").count(), 0);
  await page.getByRole("button", { name: "类型管理", exact: true }).click();
  assert.equal(
    await page.getByRole("button", { name: "删除课程", exact: true }).isDisabled(),
    true,
  );
  await page.getByLabel("新增类型", { exact: true }).fill("课程");
  const before = writes.length;
  await page.getByRole("button", { name: "新增类型", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "已有同名" }).waitFor();
  assert.equal(writes.length, before);
  await page.getByLabel("新增类型", { exact: true }).fill("城市共学");
  await page.getByRole("button", { name: "新增类型", exact: true }).click();
  await page.getByRole("button", { name: "核对并重试", exact: true }).waitFor();
  await page.reload();
  await blockRecoveryCleanup("xiangwan-admin:activity-type-write:v1");
  await page.getByRole("button", { name: "核对并重试", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "原请求记录尚未清理" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "完成", exact: true }).isDisabled(), true);
  await page.evaluate(() => window.__restoreSeriesCleanup());
  await page.getByRole("button", { name: "核对并重试", exact: true }).click();
  await page.getByRole("dialog").getByText("城市共学", { exact: true }).waitFor();
  await page.getByRole("button", { name: "核对并重试", exact: true }).waitFor({state:"hidden"});
  assert.deepEqual(writes[0], writes[1]);
  assert.deepEqual(writes[0], writes[2]);
  assert.equal(types.filter((item) => item.name === "城市共学").length, 1);
  await page.getByRole("button", { name: "完成", exact: true }).click();
  console.log(
    "PASS catalogue duplicate, used delete fence, unknown create and exact retry after reload",
  );
  await page.getByRole("button", { name: "新增系列", exact: true }).click();
  await page.getByLabel("系列名称", { exact: false }).fill("新共学系列");
  const managed = types.find((item) => item.name === "城市共学");
  await chooseActivityOption(page.getByRole("dialog"), "新系列活动类型", managed.name);
  await blockRecoveryCleanup("xiangwan-admin:series-write:v1");
  await page.getByRole("button", { name: "创建系列", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "系列已保存，原请求记录尚未清理" }).waitFor();
  const confirmedSeries = writes.at(-1);
  assert.equal(await page.getByLabel("系列名称", { exact: true }).isDisabled(), true);
  await page.evaluate(() => window.__restoreSeriesCleanup());
  await page.getByRole("button", { name: "核对并重试", exact: true }).click();
  assert.deepEqual(writes.at(-1), confirmedSeries);
  assert.equal(rows.filter(item => item.id === id(2)).length, 1);
  await page.getByRole("article", { name: "新共学系列", exact: true }).waitFor();
  await page
    .getByRole("article", { name: "新共学系列", exact: true })
    .getByRole("link", { name: "新建一期", exact: true })
    .click();
  await page.getByLabel("活动类型（由系列带出）").waitFor();
  await page.waitForFunction(
    (code) => document.querySelector('input[aria-readonly="true"]')?.value === code,
    "城市共学",
  );
  assert.equal(await page.getByRole("combobox", { name: "活动系列", exact: true }).getAttribute("data-selected-value"), id(2));
  assert.equal(await page.getByLabel("活动类型（由系列带出）").inputValue(), "城市共学");
  assert.equal(
    await page.getByRole("link", { name: "返回活动管理", exact: true }).getAttribute("href"),
    `/activities?series_id=${id(2)}`,
  );
  console.log(
    "PASS new type -> Series -> preselected Instance and inherited display name / list return",
  );
  await page.goto(origin + "/series");
  await page
    .getByRole("article", { name: initial.title, exact: true })
    .getByRole("button", { name: "编辑系列", exact: true })
    .click();
  assert.equal(
    await page.getByRole("dialog").getByRole("combobox", {name:"新系列活动类型",exact:true}).count(),
    0,
    "locked type is a read-only chip",
  );
  await page.getByLabel("系列名称", { exact: false }).fill("保留修改");
  const nativeDialogCount = dialogs.length;
  await page.keyboard.press("Escape");
  const discard = page.getByRole("dialog", { name: "放弃未保存的修改", exact: true });
  await discard.getByRole("button", { name: "暂不操作", exact: true }).click();
  assert.equal(await page.getByLabel("系列名称", { exact: false }).inputValue(), "保留修改");
  rejectNext = true;
  await page.getByRole("button", { name: "保存修改", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "修改仍保留" }).waitFor();
  assert.equal(await page.getByLabel("系列名称", { exact: false }).inputValue(), "保留修改");
  assert.doesNotMatch(
    await page.getByRole("alert").filter({ hasText: "修改仍保留" }).innerText(),
    /类型不可更改/,
  );
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await discard.getByRole("button", { name: "放弃修改", exact: true }).click();
  assert.equal(dialogs.length, nativeDialogCount);
  console.log(
    "PASS locked-type read mode, dirty close protection and version failure retains input",
  );
  await page.getByRole("button", { name: "类型管理", exact: true }).click();
  await page.getByRole("button", { name: "删除赛事", exact: true }).click();
  const deletion = page.getByRole("dialog", { name: "删除活动类型", exact: true });
  await deletion.getByRole("button", { name: "删除类型", exact: true }).click();
  await page.getByRole("button", { name: "核对并重试", exact: true }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "核对并重试", exact: true }).click();
  await page.waitForFunction(
    () => !sessionStorage.getItem("xiangwan-admin:activity-type-write:v1"),
  );
  assert.deepEqual(writes.at(-1), writes.at(-2));
  assert.equal(await page.getByRole("button", { name: "删除赛事", exact: true }).count(), 0);
  await page.getByRole("button", { name: "完成", exact: true }).click();
  console.log(
    "PASS unknown delete receipt, refreshed list and original replay without resurrection",
  );
  for (const width of [360, 390, 430, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => scrollTo(0, 0));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const card = page.getByRole("article", { name: "新共学系列", exact: true });
    for (const button of await card.locator("button,a").all()) {
      const box = await button.boundingBox();
      assert.ok(box.height >= 44 && box.x >= 0 && box.x + box.width <= width + 1);
    }
    await page.getByRole("button", { name: "类型管理", exact: true }).click();
    const dialog = page.getByRole("dialog");
    if (width <= 760) {
      const box = await dialog.boundingBox();
      assert.equal(Math.round(box.width), width);
      assert.equal(Math.round(box.height), 844);
      assert.equal(
        await dialog.locator("input").evaluate((el) => getComputedStyle(el).fontSize),
        "16px",
      );
    }
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).overflow), "hidden");
    await page.screenshot({ path: artifacts + `type-manager-${width}.png`, fullPage: true });
    await page.keyboard.press("Escape");
    assert.equal(
      await page
        .getByRole("button", { name: "类型管理", exact: true })
        .evaluate((el) => document.activeElement === el),
      true,
    );
    await page.screenshot({ path: artifacts + `series-cards-${width}.png`, fullPage: true });
  }
  console.log(
    "PASS 360/390/430/768/1280 cards, touch targets, full-screen modal, Escape, focus and scroll lock",
  );
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw Error("disabled storage");
    };
  });
  await page.getByRole("button", { name: "新增系列", exact: true }).click();
  await page.getByLabel("系列名称", { exact: false }).fill("存储失败不提交");
  await chooseActivityOption(page.getByRole("dialog"), "新系列活动类型", "课程");
  const count = writes.length;
  await page.getByRole("button", { name: "创建系列", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "本次未提交" }).waitFor();
  assert.equal(writes.length, count);
  assert.deepEqual(errors, []);
  console.log("PASS unavailable storage stops command; no browser errors");
} finally {
  if (browser) await browser.close();
  if (server && server.exitCode === null) server.kill();
}
