import { chooseActivityOption, newIsolatedOperatorContext } from "./isolated-operator-session.mjs";
// Review regressions against a production build and isolated API contracts.
// Run: node scripts/verify-review-regressions.mjs (from this app).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import net from "node:net";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.XIANGWAN_PLAYWRIGHT_MODULE || "playwright");
const cwd = fileURLToPath(new URL("../", import.meta.url));
const id = (n) => `55555555-5555-4555-8555-${String(n).padStart(12, "0")}`;
const instance = (n) => ({
  id: id(n),
  series_id: id(1),
  title: `AI 圆桌 ${n}`,
  activity_type: "course",
  status: "completed",
  version: 1,
  presentation_revision: 1,
  publication_version: 1,
  updated_at: "2026-10-07T01:00:00Z",
  quick_tag_codes: [],
  detail_blocks: [],
});
const material = {
  version: 1,
  expected_target_version: 1,
  title: "已保存回顾",
  blocks: [{ type: "text", text: "已保存正文" }],
  draft_relation_id: id(50),
  published_relation_id: id(50),
  has_unpublished_changes: false,
};
let server, browser;
const failures = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function start() {
  const port = await new Promise((resolve) => {
    const socket = net.createServer();
    socket.listen(0, "127.0.0.1", () => {
      const value = socket.address().port;
      socket.close(() => resolve(value));
    });
  });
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
    stream.on("data", (value) => (output = (output + value).slice(-2000)));
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error(output);
    try {
      if ((await fetch(origin)).ok) return origin;
    } catch {}
    await sleep(100);
  }
  throw Error(output);
}
async function check(name, action) {
  try {
    await action();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL ${name}: ${error.message}`);
  }
}
try {
  const origin = await start();
  browser = await chromium.launch({
    headless: true,
    ...(process.env.XIANGWAN_BROWSER_EXECUTABLE
      ? { executablePath: process.env.XIANGWAN_BROWSER_EXECUTABLE }
      : {}),
  });
  async function session({
    blockedStorage = false,
    failedTypes = false,
    typeResponses = [],
    binding = false,
    losePhotoReceipt = false,
  } = {}) {
    const context = await newIsolatedOperatorContext(browser, origin, {
      viewport: { width: 1280, height: 900 },
      serviceWorkers: "block",
      timezoneId: "America/Los_Angeles",
    });
    const errors = [],
      writes = [],
      roleReads = [];
    let actor = id(99),
      bindingFailure = 0,
      loseBinding = true;
    const removedRoles = new Set();
    const roleRecord = (target) => ({
      id: id(60 + Number(target.slice(-2))),
      instance_id: target,
      people_profile_id: id(60),
      display_name: `角色 ${target.slice(-2)}`,
      role_code: "host",
      role_status: "active",
      grant_reason: "测试授权",
      granted_at: "2026-10-07T01:00:00Z",
      version: 1,
    });
    const bindingReceipts = new Map();
    const photoReceipts = new Map();
    const photoCurations = new Map([30, 31].map((n) => [id(n), {
      relation_id: id(n),
      instance_id: id(10),
      title: `照片资料${n}`,
      version: 1,
      original_photos: [
        { block_id: id(40), url: "https://example.com/a.png" },
        { block_id: id(41), url: "https://example.com/b.png" },
      ],
      ordered_block_ids: [id(40), id(41)],
    }]));
    if (blockedStorage)
      await context.addInitScript(() => {
        for (const method of ["getItem", "setItem", "removeItem"])
          Object.defineProperty(Storage.prototype, method, {
            value() {
              throw new DOMException("Storage disabled", "SecurityError");
            },
          });
      });
    await context.route("**/api/v1/xiangwan/**", async (route) => {
      const request = route.request(),
        url = new URL(request.url()),
        path = url.pathname.replace("/api/v1/xiangwan", "");
      const reply = (data) => route.fulfill({ json: { code: 0, message: "ok", data } });
      const page = (items) => reply({ items, total: items.length, page: 1, page_size: 100 });
      if (request.method() !== "GET") {
        if (path === "/admin/users/search") return page([]);
        writes.push({
          path,
          method: request.method(),
          body: request.postData(),
          operation: request.headers()["idempotency-key"],
        });
        if (binding && path === `/admin/people/${id(60)}/binding-invitations`) {
          if (bindingFailure)
            return route.fulfill({
              status: bindingFailure,
              json: { code: 30601, message: "操作权限已变化" },
            });
          const operation = request.headers()["idempotency-key"];
          if (!bindingReceipts.has(operation))
            bindingReceipts.set(operation, {
              id: operation,
              people_profile_id: id(60),
              profile_version: 1,
              version: 1,
              status: "pending",
              expires_at: new Date(Date.now() + 120_000).toISOString(),
              code: `${operation}.${"A".repeat(43)}`,
            });
          if (loseBinding) {
            loseBinding = false;
            return route.abort("failed");
          }
          return reply(bindingReceipts.get(operation));
        }
        if (path.endsWith("/photo-curation")) {
          const write = writes.at(-1);
          const prior = photoReceipts.get(write.operation);
          if (prior) {
            assert.deepEqual(write, prior.write);
            return reply(prior.receipt);
          }
          const relationId = path.split("/").at(-2);
          const current = photoCurations.get(relationId);
          const body = request.postDataJSON();
          assert.ok(write.operation && current);
          if (body.expected_version !== current.version) {
            return route.fulfill({ status: 409, json: { code: 409, message: "照片已有新版本" } });
          }
          const receipt = {
            relation_id: relationId,
            version: current.version + 1,
            ordered_block_ids: body.ordered_block_ids,
            cover_block_id: body.cover_block_id,
          };
          photoReceipts.set(write.operation, { write, receipt });
          photoCurations.set(relationId, { ...current, ...receipt });
          if (losePhotoReceipt) {
            losePhotoReceipt = false;
            return route.abort("failed");
          }
          return reply(receipt);
        }
        if (path.endsWith("/review-materials/unpublish"))
          return reply({ ...material, version: 2, published_relation_id: null });
        if (path === `/admin/instances/${id(12)}/roles/${id(72)}/revocations`) {
          assert.deepEqual(request.postDataJSON(), { expected_version: 1, reason: "撤销当前活动角色" });
          assert.match(request.headers()["idempotency-key"], /^[0-9a-f-]{36}$/);
          removedRoles.add(id(12));
          return reply({ ...roleRecord(id(12)), role_status: "revoked", version: 2 });
        }
        return route.fulfill({
          status: 500,
          json: { code: 500, message: "unexpected isolated write" },
        });
      }
      if (path === "/admin/auth/status")
        return reply({
          enabled: true,
          authenticated: true,
          principal_id: actor,
          grants: [{ capability: "super_admin", scope_type: "tenant" }],
        });
      if (path.endsWith("/activity-types") && typeResponses.length)
        return reply(typeResponses.shift());
      if (path.endsWith("/activity-types") && failedTypes) {
        failedTypes = typeof failedTypes === "number" ? failedTypes - 1 : false;
        return route.fulfill({
          status: 503,
          json: { code: 503, message: "isolated catalogue failure" },
        });
      }
      if (path.endsWith("/activity-types"))
        return reply({ items: [{ code: "course", name: "课程", version: 1, reference_count: 1 }] });
      if (path === "/admin/series")
        return page([
          { id: id(1), title: "测试系列", activity_type: "course", version: 1, status: "active" },
        ]);
      if (path === "/admin/instances")
        return page(
          [10, 11, 12].map((n) => ({
            instance: instance(n),
            series_title: "测试系列",
            session_count: 1,
            past_eligible: true,
            review: { status: "published" },
          })),
        );
      if (/^\/admin\/instances\/[^/]+$/.test(path))
        return reply({
          instance: instance(10),
          series: { id: id(1), title: "测试系列" },
          sessions: [],
          leaders: [],
        });
      if (path.endsWith("/review-photo-curations"))
        return reply({ items: [...photoCurations.values()] });
      if (path.endsWith("/photo-curation")) {
        const current = photoCurations.get(path.split("/").at(-2));
        return current ? reply(current) : route.fulfill({ status: 404, json: { code: 404, message: "资料已下线" } });
      }
      if (path.endsWith("/review-materials")) return reply(material);
      if (path === "/admin/brand-profile")
        return reply({
          configured: true,
          version: 1,
          publication_version: 1,
          community_name: "测试品牌",
          updated_at: "2026-10-07T01:30:00Z",
          quick_tags: [],
        });
      if (path === "/admin/host-rules")
        return reply({
          version: 1,
          application_cycle: "test",
          policy_version: "test",
          requirements: "说明",
          benefits: "权益",
          enabled: false,
        });
      if (path === "/admin/host-applications")
        return reply({
          items: [{ id: id(70), status: "pending", version: 1, submitted_at: "2026-10-07T01:30:00Z" }],
          page: 1, page_size: 20, total: 1,
        });
      if (path === "/admin/people")
        return page(
          binding
            ? [
                {
                  id: id(60),
                  display_name: "绑定测试人物",
                  headline: "",
                  introduction: "",
                  profile_status: "published",
                  moderation_status: "approved",
                  version: 1,
                  has_active_binding: false,
                },
              ]
            : [],
        );
      if (path === "/admin/questionnaire-templates") return page([]);
      if (path.endsWith("/roles")) {
        const target = path.split("/")[3];
        roleReads.push(target);
        // B arrives after C, exposing an unguarded stale response.
        if (target === id(11)) await sleep(500);
        return reply({
          items: removedRoles.has(target) ? [] : [roleRecord(target)],
        });
      }
      return route.fulfill({
        status: 404,
        json: { code: 404, message: "isolated endpoint unavailable" },
      });
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    return {
      context,
      page,
      errors,
      writes,
      roleReads,
      photoCurations,
      setActor: (value) => {
        actor = value;
      },
      setBindingFailure: (value) => {
        bindingFailure = value;
      },
    };
  }
  await check(
    "binding: ownerless recovery cannot be adopted by a newly logged-in operator",
    async () => {
      const s = await session({ binding: true });
      const raw = JSON.stringify({
        version: 1,
        kind: "invite",
        profileId: id(60),
        expectedVersion: 1,
        operation: id(61),
        reason: "原账号未决邀请",
      });
      try {
        await s.context.addInitScript(({ key, raw }) => sessionStorage.setItem(key, raw), {
          key: `xiangwan:people-binding:v1:${id(60)}`,
          raw,
        });
        await s.page.goto(origin + "/people");
        await s.page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
        await s.page.getByText(/恢复记录不属于当前账号或缺少身份信息/).waitFor({ timeout: 4000 });
        assert.equal(
          await s.page.getByRole("button", { name: "邀请本人绑定", exact: true }).isDisabled(),
          true,
        );
        assert.equal(
          await s.page.evaluate(
            (key) => sessionStorage.getItem(key),
            `xiangwan:people-binding:v1:${id(60)}`,
          ),
          raw,
        );
        assert.equal(s.writes.length, 0);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.context.close();
      }
    },
  );
  for (const status of [401, 403])
    await check(
      `binding: unknown receipt survives reload and ${status}, then replays the same operation`,
      async () => {
        const s = await session({ binding: true });
        const key = `xiangwan:people-binding:v1:${id(60)}`;
        try {
          await s.page.goto(origin + "/people");
          await s.page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
          await s.page.getByRole("button", { name: "邀请本人绑定", exact: true }).click();
          await s.page
            .getByRole("textbox", { name: "原因", exact: true })
            .fill("本人身份已人工核对");
          await s.page.getByRole("button", { name: "继续", exact: true }).click();
          await s.page.getByText(/再次操作将沿用原请求核对/).waitFor();
          const original = s.writes[0];
          const raw = await s.page.evaluate((key) => sessionStorage.getItem(key), key);
          assert.equal(JSON.parse(raw).owner, id(99));
          s.setBindingFailure(status);
          await s.page.reload();
          await s.page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
          await s.page.getByRole("button", { name: "核对绑定原操作", exact: true }).click();
          await s.page.getByRole("button", { name: "按原请求重试", exact: true }).click();
          await s.page.getByText(/操作权限已变化/).waitFor();
          assert.equal(await s.page.evaluate((key) => sessionStorage.getItem(key), key), raw);
          s.setBindingFailure(0);
          await s.page.getByRole("button", { name: "核对绑定原操作", exact: true }).click();
          await s.page.getByRole("button", { name: "按原请求重试", exact: true }).click();
          await s.page.getByRole("textbox", { name: "本人确认邀请码", exact: true }).waitFor();
          assert.deepEqual(s.writes, [original, original, original]);
          assert.equal(await s.page.evaluate((key) => sessionStorage.getItem(key), key), null);
          await s.page.setViewportSize({ width: 360, height: 800 });
          assert.ok(
            await s.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          );
          await s.page.evaluate(() => window.dispatchEvent(new Event("blur")));
          await s.page
            .getByRole("textbox", { name: "本人确认邀请码", exact: true })
            .waitFor({ state: "hidden" });
          assert.deepEqual(s.errors, []);
        } finally {
          await s.context.close();
        }
      },
    );
  await check("binding: operator switch after reason entry prevents the write", async () => {
    const s = await session({ binding: true });
    try {
      await s.page.goto(origin + "/people");
      await s.page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
      await s.page.getByRole("button", { name: "邀请本人绑定", exact: true }).click();
      await s.page.getByRole("textbox", { name: "原因", exact: true }).fill("身份切换不得迟到提交");
      s.setActor(id(98));
      await s.page.getByRole("button", { name: "继续", exact: true }).click();
      await s.page.getByText(/登录账号已改变/).waitFor();
      assert.equal(s.writes.length, 0);
      assert.equal(await s.page.evaluate((key) => sessionStorage.getItem(key), `xiangwan:people-binding:v1:${id(60)}`), null);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.context.close();
    }
  });
  for (const path of ["/activities", "/past-activities"])
    await check(`${path}: spaced and rapid search, URL return`, async () => {
      const s = await session();
      try {
        await s.page.goto(origin + path);
        const input = s.page.getByRole("textbox", { name: "活动名称", exact: true });
        await input.waitFor();
        await input.pressSequentially("AI 圆桌", { delay: 100 });
        await sleep(350);
        assert.equal(await input.inputValue(), "AI 圆桌", "typing spaces must not collapse words");
        await input.dispatchEvent("compositionstart");
        await input.fill("拼音中间态");
        assert.equal(
          new URL(s.page.url()).searchParams.get("q"),
          "AI 圆桌",
          "IME intermediate text must not change the filter",
        );
        await input.dispatchEvent("compositionend", { data: "拼音中间态" });
        await sleep(100);
        assert.equal(new URL(s.page.url()).searchParams.get("q"), "拼音中间态");
        await input.fill("");
        await input.pressSequentially("rapid input", { delay: 1 });
        await sleep(450);
        assert.equal(
          await input.inputValue(),
          "rapid input",
          "rapid typing must not lose characters",
        );
        assert.equal(new URL(s.page.url()).searchParams.get("q"), "rapid input");
        await s.page.reload();
        assert.equal(await input.inputValue(), "rapid input");
        assert.deepEqual(s.errors, []);
      } finally {
        await s.context.close();
      }
    });
  await check(
    "photo curation: declined refresh, resource switch and leave retain ordinary edits",
    async () => {
      const s = await session();
      try {
        let confirmations = 0;
        s.page.on("dialog", async (d) => {
          confirmations++;
          await d.dismiss();
        });
        await s.page.goto(`${origin}/past-activities/${id(10)}/photos`);
        await s.page.getByRole("button", { name: "隐藏", exact: true }).first().click();
        await s.page.getByRole("heading", { name: "已隐藏（1）", exact: true }).waitFor();
        await s.page.getByRole("button", { name: "刷新", exact: true }).click();
        const dialog = s.page.getByRole("dialog", { name: "确认离开当前编辑", exact: true });
        await dialog.getByRole("button", { name: "返回编辑", exact: true }).click();
        await chooseActivityOption(s.page, "回顾资料", "整期 · 照片资料31");
        await dialog.getByRole("button", { name: "返回编辑", exact: true }).click();
        assert.equal(await s.page.getByRole("combobox", { name: "回顾资料" }).getAttribute("data-selected-value"), id(30));
        await s.page.getByRole("link", { name: "返回往期活动", exact: true }).click();
        assert.equal(confirmations, 1);
        assert.equal(
          await s.page.getByRole("heading", { name: "已隐藏（1）", exact: true }).count(),
          1,
        );
        await s.page.getByRole("button", { name: "刷新", exact: true }).click();
        await dialog.getByRole("button", { name: "确认继续", exact: true }).click();
        await s.page.getByRole("button", { name: "隐藏", exact: true }).nth(1).waitFor();
        assert.equal(
          await s.page.getByRole("heading", { name: "已隐藏（1）", exact: true }).count(),
          0,
        );
        assert.equal(s.writes.length, 0);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.context.close();
      }
    },
  );
  await check("photo curation: lost hide-all receipt replays across newer version and blocked cleanup", async () => {
    const s = await session({ losePhotoReceipt: true });
    try {
      await s.context.route("https://example.com/*.png", (route) => route.fulfill({
        contentType: "image/png",
        body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAwAAAAMCAIAAADZF8uwAAAAQklEQVR4nGMQiW0jiBgIqgiePY+AouDZ8wgogqjApwiuAqciZBXYFaGpwKIIUwW6IqwqUBThUoFQhEcFVBF+FUBFAJ6ysVtIMP6zAAAAAElFTkSuQmCC", "base64"),
      }));
      await s.context.addInitScript(() => {
        const remove = Storage.prototype.removeItem;
        Storage.prototype.removeItem = function (key) {
          if (window.blockPhotoRemoval && key.startsWith("xiangwan-admin-photo-curation:")) {
            throw new DOMException("Storage cleanup disabled", "SecurityError");
          }
          return remove.call(this, key);
        };
      });
      await s.page.goto(`${origin}/past-activities/${id(10)}/photos`);
      const hide = s.page.getByRole("button", { name: "隐藏", exact: true });
      await hide.first().waitFor();
      for (const width of [320, 390]) {
        await s.page.setViewportSize({ width, height: 844 });
        assert.equal(await hide.first().evaluate((button) => button.getBoundingClientRect().height >= 44), true);
        assert.equal(await s.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      }
      await s.page.waitForFunction(() => [...document.querySelectorAll('.photo-curation-thumb img')].some((image) => image.complete && image.naturalWidth > 0));
      await s.page.screenshot({ path: fileURLToPath(new URL("../../../.plan/xiangwan-admin-crud/photo-curation-mobile.png", import.meta.url)) });
      await hide.first().click();
      await hide.first().click();
      const save = s.page.getByRole("button", { name: "保存照片与封面", exact: true });
      await save.click();
      const confirm = s.page.getByRole("dialog", { name: "隐藏全部照片", exact: true });
      await confirm.getByRole("button", { name: "返回编辑", exact: true }).click();
      assert.equal(s.writes.length, 0);
      await save.click();
      await confirm.getByRole("button", { name: "确认继续", exact: true }).click();
      await s.page.getByText(/请用原操作核对结果/).waitFor();
      assert.equal(s.photoCurations.get(id(30)).version, 2);
      assert.deepEqual(JSON.parse(s.writes[0].body), { expected_version: 1, ordered_block_ids: [], cover_block_id: "" });
      await s.page.reload();
      await s.page.getByText(/已读取到较新的照片版本/).waitFor();
      await s.page.evaluate(() => { window.blockPhotoRemoval = true; });
      const retry = s.page.getByRole("button", { name: "用原操作键重试", exact: true });
      await retry.click();
      await s.page.getByText(/保存已确认。原操作记录尚未清理/).waitFor();
      assert.deepEqual(s.writes[0], s.writes[1]);
      assert.equal(await s.page.getByRole("button", { name: "恢复公开", exact: true }).first().isDisabled(), true);
      await s.page.evaluate(() => { window.blockPhotoRemoval = false; });
      await retry.click();
      await s.page.getByText(/原操作已确认/).waitFor();
      await save.waitFor();
      await s.page.getByRole("button", { name: "恢复公开", exact: true }).first().click();
      await s.page.getByRole("button", { name: "设为封面", exact: true }).click();
      await save.click();
      await s.page.getByText("照片顺序和封面已保存。", { exact: true }).waitFor();
      assert.deepEqual(s.writes[0], s.writes[2]);
      assert.equal(s.photoCurations.get(id(30)).version, 3);
      assert.equal(s.photoCurations.get(id(30)).cover_block_id, id(40));
      assert.deepEqual(s.errors, []);
    } finally {
      await s.context.close();
    }
  });
  await check("photo curation: a replaced relation keeps only its original recovery after reload", async () => {
    const s = await session({ losePhotoReceipt: true });
    try {
      await s.page.goto(`${origin}/past-activities/${id(10)}/photos`);
      await chooseActivityOption(s.page, "回顾资料", "整期 · 照片资料31");
      await s.page.waitForURL((url) => url.searchParams.get("relation_id") === id(31));
      await s.page.getByRole("button", { name: "设为封面", exact: true }).first().click();
      const save = s.page.getByRole("button", { name: "保存照片与封面", exact: true });
      await save.click();
      await s.page.getByText(/请用原操作核对结果/).waitFor();
      assert.equal(s.photoCurations.get(id(31)).version, 2);
      s.photoCurations.delete(id(31));
      await s.page.reload();
      await s.page.getByText("这份资料已下线，仍可核对原有保存操作。", { exact: true }).waitFor();
      assert.equal(await save.count(), 0);
      assert.equal(await s.page.getByRole("button", { name: "隐藏", exact: true }).count(), 0);
      await s.page.getByRole("button", { name: "用原操作键重试", exact: true }).click();
      await s.page.getByText(/原操作已确认/).waitFor();
      await s.page.waitForURL((url) => url.searchParams.get("relation_id") === id(30));
      assert.deepEqual(s.writes[0], s.writes[1]);
      assert.equal(await s.page.getByRole("button", { name: "用原操作键重试", exact: true }).count(), 0);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.context.close();
    }
  });
  await check("review: unpublish keeps unsaved edits, navigation is guarded", async () => {
    const s = await session();
    try {
      await s.page.goto(`${origin}/past-activities/${id(10)}/resources`);
      const title = s.page.getByRole("textbox", { name: "回顾标题", exact: true });
      await title.waitFor();
      await title.fill("尚未保存的新标题");
      assert.equal(
        await s.page.getByRole("button", { name: "取消发布", exact: true }).isDisabled(),
        true,
        "unpublish must not discard unsaved input",
      );
      let prompted = false;
      s.page.on("dialog", async (dialog) => {
        prompted = true;
        await dialog.dismiss();
      });
      await s.page.getByRole("link", { name: "返回往期活动" }).click();
      await sleep(100);
      assert.equal(prompted, true);
      assert.equal(await title.inputValue(), "尚未保存的新标题");
      assert.equal(s.writes.length, 0);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.context.close();
    }
  });
  await check("brand: unavailable storage permits reading, safely stops publishing", async () => {
    const s = await session({ blockedStorage: true });
    try {
      await s.page.goto(origin + "/brand");
      const name = s.page.getByRole("textbox", { name: "社区名称", exact: true });
      await name.waitFor({ timeout: 3000 });
      assert.equal(await name.inputValue(), "测试品牌");
      await s.page.getByText("暂时未完成账号或恢复记录核对；发布前请重新核对原操作。", { exact: true }).waitFor({ timeout: 3000 });
      const publish = s.page.getByRole("button", { name: "发布首页配置", exact: true });
      assert.equal(await name.isDisabled(), true);
      assert.equal(await publish.isDisabled(), true);
      assert.equal(await name.inputValue(), "测试品牌");
      assert.equal(s.writes.length, 0);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.context.close();
    }
  });
  await check("people: slow prior activity cannot overwrite or retarget the latest role revocation", async () => {
    const s = await session();
    try {
      await s.page.goto(origin + "/people");
      await s.page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
      await chooseActivityOption(s.page, "目标活动", "AI 圆桌 11 · 测试系列");
      for (let n = 0; n < 100 && !s.roleReads.includes(id(11)); n++) await sleep(10);
      assert.equal(s.roleReads.includes(id(11)), true);
      await chooseActivityOption(s.page, "目标活动", "AI 圆桌 12 · 测试系列");
      await sleep(700);
      const roles = s.page
        .locator("section")
        .filter({ has: s.page.getByRole("heading", { name: "当前角色", exact: true }) });
      assert.equal(await roles.getByText("角色 12", { exact: true }).count(), 1);
      assert.equal(await roles.getByText("角色 11", { exact: true }).count(), 0);
      const revoke = roles.getByRole("button", { name: "撤销角色 12角色", exact: true });
      const dialog = s.page.getByRole("dialog", { name: "撤销“角色 12”的角色", exact: true });
      await revoke.click();
      assert.match(await dialog.innerText(), /AI 圆桌 12/);
      await s.page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(s.writes.length, 0);
      await revoke.click();
      await dialog.getByRole("textbox", { name: "原因", exact: true }).fill("撤销当前活动角色");
      await dialog.getByRole("button", { name: "继续", exact: true }).click();
      await roles.getByText("当前活动暂无角色", { exact: true }).waitFor();
      assert.deepEqual(s.writes.map(({ path }) => path), [`/admin/instances/${id(12)}/roles/${id(72)}/revocations`]);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.context.close();
    }
  });
  await check("brand and host timestamps stay in Beijing time on an overseas browser", async () => {
    const s = await session();
    try {
      await s.page.goto(origin + "/brand");
      await s.page.getByText("上次发布：2026/10/07 09:30:00", { exact: true }).waitFor();
      await s.page.goto(origin + "/host-applications");
      await s.page.getByRole("cell", { name: "2026/10/07 09:30:00", exact: true }).waitFor();
      assert.deepEqual(s.errors, []);
    } finally {
      await s.context.close();
    }
  });
  for (const path of ["/activities", "/past-activities"])
    await check(`${path}: malformed catalogue stays recoverable without crashing`, async () => {
      const s = await session({
        typeResponses: [
          { items: [{ code: "course", name: "课程", version: 1, reference_count: 1 }] },
          { items: { course: "损坏目录" } },
          { items: [{ code: "course", name: "新名称", version: 1, reference_count: 1 }] },
        ],
      });
      try {
        await s.page.goto(origin + path);
        await chooseActivityOption(s.page, "活动类型", "课程");
        await s.page.getByRole("textbox", { name: "活动名称", exact: true }).fill("保留筛选");
        // Remount the page without reloading the document: retain a valid
        // shared catalogue, then return a malformed replacement response.
        const other = path === "/activities" ? "/past-activities" : "/activities";
        await s.page
          .getByRole("link", {
            name: other === "/activities" ? "活动管理" : "往期活动",
            exact: true,
          })
          .click();
        await s.page.waitForURL("**" + other);
        await s.page.getByRole("alert").filter({ hasText: "活动类型加载失败" }).waitFor();
        await chooseActivityOption(s.page, "活动类型", "课程");
        await s.page.getByRole("textbox", { name: "活动名称", exact: true }).fill("仍保留");
        await s.page.getByRole("button", { name: "重试加载类型", exact: true }).click();
        await s.page
          .getByRole("alert")
          .filter({ hasText: "活动类型加载失败" })
          .waitFor({ state: "hidden" });
        assert.equal(
          await s.page.getByRole("textbox", { name: "活动名称", exact: true }).inputValue(),
          "仍保留",
        );
        assert.equal(
          await s.page.getByRole("combobox", { name: "活动类型", exact: true }).getAttribute("data-selected-value"),
          "course",
        );
        await s.page.getByRole("combobox", { name: "活动类型", exact: true }).click();
        await s.page.getByRole("option", { name: "新名称", exact: true }).waitFor();
        await s.page.getByRole("combobox", { name: "活动类型", exact: true }).press("Escape");
        assert.deepEqual(s.errors, []);
      } finally {
        await s.context.close();
      }
    });
  for (const path of ["/activities", "/past-activities"])
    await check(`${path}: type-load failure is visible and retry preserves filters`, async () => {
      const s = await session({ failedTypes: 2 });
      try {
        await s.page.goto(origin + path);
        await s.page.getByRole("alert").filter({ hasText: "活动类型加载失败" }).waitFor();
        const input = s.page.getByRole("textbox", { name: "活动名称", exact: true });
        await input.fill("AI 圆桌");
        await s.page.getByRole("button", { name: "重试加载类型", exact: true }).click();
        await s.page.getByRole("button", { name: "重试加载类型", exact: true }).waitFor();
        await s.page.getByRole("alert").filter({ hasText: "活动类型加载失败" }).waitFor();
        assert.equal(await input.inputValue(), "AI 圆桌");
        await s.page.getByRole("button", { name: "重试加载类型", exact: true }).click();
        await s.page
          .getByRole("alert")
          .filter({ hasText: "活动类型加载失败" })
          .waitFor({ state: "hidden" });
        await chooseActivityOption(s.page, "活动类型", "课程");
        assert.equal(await input.inputValue(), "AI 圆桌");
        assert.equal(new URL(s.page.url()).searchParams.get("activity_type"), "course");
        // Next's route announcer also has role=alert; only the failed
        // catalogue message should disappear after the successful retry.
        assert.equal(
          await s.page.getByRole("alert").filter({ hasText: "活动类型加载失败" }).count(),
          0,
        );
        assert.deepEqual(s.errors, []);
      } finally {
        await s.context.close();
      }
    });
  await check(
    "template: delete middle question and add again keeps distinct field codes",
    async () => {
      const s = await session();
      try {
        await s.page.goto(origin + "/questionnaire-templates");
        const add = s.page.getByRole("button", { name: "添加报名字段", exact: true });
        await add.click();
        await add.click();
        await s.page.getByRole("button", { name: "删除字段", exact: true }).nth(1).click();
        await add.click();
        const advancedSettings = await s.page.getByRole("button", { name: "高级设置：字段与选项编码", exact: true }).all();
        assert.equal(advancedSettings.length, 3);
        for (const advanced of advancedSettings) {
          await advanced.click();
          assert.equal(await advanced.getAttribute("aria-expanded"), "true");
        }
        const codes = await s.page
          .getByRole("textbox", { name: /字段编码/ })
          .evaluateAll((inputs) => inputs.map((input) => input.value));
        assert.equal(codes.length, 3);
        assert.equal(new Set(codes).size, 3);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.context.close();
      }
    },
  );
  assert.deepEqual(failures, [], "review regressions");
} finally {
  await browser?.close();
  server?.kill();
}
