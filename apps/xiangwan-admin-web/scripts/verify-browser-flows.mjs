import { chooseActivityOption, newIsolatedOperatorContext, isolatedOperatorID } from "./isolated-operator-session.mjs";
// Runs the built UI in a real browser with isolated, intercepted API contracts.
// No production authentication bypass or database fixture is installed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import net from "node:net";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.XIANGWAN_PLAYWRIGHT_MODULE || "playwright");
const appDirectory = fileURLToPath(new URL("../", import.meta.url));
const uuid = (n) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const seriesID = uuid(1),
  sourceID = uuid(2),
  targetID = uuid(3);
const recoveryKey = "xiangwan-admin:activity-create-recovery:v1";
const series = {
  id: seriesID,
  title: "浏览器验证系列",
  activity_type: "custom",
  activity_type_locked: true,
  version: 4,
  status: "active",
  is_recurring: true,
  home_visible: true,
  published_instances: 1,
  favorite_count: 0,
  registration_count: 0,
  updated_at: "2026-10-01T00:00:00Z",
};
const instance = {
  id: sourceID,
  series_id: seriesID,
  issue_no: 1,
  title: "第1期浏览器验证系列",
  version: 7,
  presentation_revision: 2,
  status: "completed",
  activity_type: "custom",
  quick_tag_codes: [],
  publication_version: 1,
  detail_blocks: [{ type: "text", title: "简介", body: "复制内容" }],
  updated_at: "2026-10-01T00:00:00Z",
};
const session = (id, index) => ({
  id,
  instance_id: sourceID,
  title: `来源场次${index + 1}`,
  status: "ended",
  sort_order: index,
  version: 1,
  capacity: 20,
  group_minimum: 2,
  low_stock_threshold: 3,
  price_cents: 0,
  delivery_mode: "offline",
  area: "hexi",
  venue_name: "测试场地",
  address: "测试地址",
  longitude: 117.2,
  latitude: 39.08,
  confirmed_registration_count: 0,
});
const source = {
  series,
  instance,
  sessions: [session(uuid(4), 0), session(uuid(5), 1), session(uuid(6), 2)],
  questionnaire: { configured: false, fields: [] },
};
const envelope = (data) => ({ code: 0, message: "ok", data });
const operationPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function startServer() {
  const port = await new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const port = socket.address().port;
      socket.close(() => resolve(port));
    });
  });
  const origin = `http://127.0.0.1:${port}`;
  const standalone = process.env.XIANGWAN_VERIFY_STANDALONE === "true";
  const serverArguments = standalone
    ? [
        fileURLToPath(
          new URL("../.next/standalone/apps/xiangwan-admin-web/server.js", import.meta.url),
        ),
      ]
    : [require.resolve("next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)];
  const server = spawn(process.execPath, serverArguments, {
    cwd: appDirectory,
    windowsHide: true,
    env: {
      ...process.env,
      XIANGWAN_ADMIN_API_ORIGIN: "http://127.0.0.1:1",
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (data) => {
      output = (output + data).slice(-4000);
    });
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (server.exitCode !== null) throw new Error(`Test server exited: ${output}`);
      try {
        if ((await fetch(origin)).ok) return { server, origin };
      } catch {
        /* starting */
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Test server did not start: ${output}`);
  } catch (error) {
    server.kill();
    throw error;
  }
}

async function verifyCopy(browser, origin, loseSecondReceipt) {
  const context = await newIsolatedOperatorContext(browser, origin, { serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [],
    writes = [],
    receipts = new Map(),
    created = [];
  let currentVersion = 1,
    copyCount = 0,
    lost = false;
  const target = () => ({
    series,
    instance: {
      ...instance,
      id: targetID,
      issue_no: 2,
      title: "第2期浏览器验证系列",
      status: "draft",
      version: currentVersion,
    },
    sessions: created,
    questionnaire: source.questionnaire,
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1/xiangwan", "");
    const reply = (data) => route.fulfill({ json: envelope(data) });
    if (request.method() === "GET" && path.endsWith("/activity-types")) return reply({items: [{code:"course",name:"课程",version:1,series_count:0,reference_count:0}]});
    if (request.method()==="GET" && path.endsWith("/review-candidates"))return reply({items:[]});
    if (request.method()==="GET" && path.endsWith("/previous-review"))return reply({version:0,selected_instance_id:null,selected:null});
    if (request.method() === "GET") {
      if(path.endsWith("/presentation-roles")) return route.fulfill({json:{code:0,message:"ok",data:{items:[["leader","本场领队"],["host","主持人"],["speaker","分享嘉宾"],["invited_guest","特邀嘉宾"],["partner","协办伙伴"],["other","其他"]].map(([code,name])=>({code,name,active:true,version:0,reference_count:0}))}}});
      if(path.endsWith("/questionnaire-settings")||path.endsWith("/questionnaire-default"))return reply({version:0,series_version:0,enabled:false,scope:"series",questionnaire:{configured:false,fields:[]}});
      if(path==="/admin/questionnaire-templates")return reply({items:[],total:0,page:1,page_size:100});

      if (path.endsWith("/publication-schedules")) return reply({ items: [] });
      if (path === "/admin/auth/status")
        return reply({
          enabled: true,
          authenticated: true,
          principal_id: uuid(99),
          grants: [{ capability: "super_admin", scope_type: "tenant" }],
        });
      if (path === "/public-policies")
        return reply({ published_versions: [{ kind: "privacy", version: "test-v1" }] });
      if (path === "/admin/series")
        return reply({ items: [series], page: 1, page_size: 100, total: 1 });
      if (path === "/admin/brand-profile") return reply({ quick_tags: [] });
      if (path === "/admin/instances") return reply({ items: [{ instance: target().instance, series_title: series.title }], page: 1, page_size: 100, total: 1 });
      if (path === `/admin/instances/${sourceID}`) return reply(source);
      if (path === `/admin/instances/${targetID}`) return reply(target());
      if (path.endsWith("/review-status"))
        return reply({
          instance_id: targetID,
          instance_status: "draft",
          public_review_eligible: false,
          public_review_available: false,
          instance_review_document_count: 0,
          public_session_resource_count: 0,
          sessions: [],
        });
      if (path.endsWith("/roles") || path === "/admin/people")
        return reply({ items: [], total: 0, page: 1, page_size: 100 });
      throw new Error(`Unexpected test read ${path}`);
    }
    const body = request.postDataJSON(),
      operation = request.headers()["idempotency-key"];
    assert.match(operation, operationPattern);
    writes.push({ path, operation, body });
    if (receipts.has(operation)) {
      const prior = receipts.get(operation);
      assert.deepEqual({ path, body }, { path: prior.path, body: prior.body });
      return reply(prior.result);
    }
    let result;
    if (path === `/admin/instances/${sourceID}/copies`) {
      assert.equal(++copyCount, 1);
      assert.equal(body.expected_source_version, 7);
      assert.equal(body.expected_source_presentation_revision, 2);
      assert.equal(body.expected_series_version, 4);
      assert.equal(body.expected_source_questionnaire_version_id, "");
      assert.equal(body.activity_type, "custom");
      result = target().instance;
    } else if (path === `/admin/instances/${targetID}/sessions`) {
      assert.equal(body.expected_instance_version, currentVersion);
      assert.equal(body.sort_order, created.length);
      result = {
        ...session(uuid(10 + created.length), created.length),
        ...body,
        instance_id: targetID,
        status: "draft",
      };
      created.push(result);
      currentVersion++;
    } else throw new Error(`Unexpected test write ${path}`);
    receipts.set(operation, { path, body, result });
    if (loseSecondReceipt && created.length === 2 && !lost) {
      lost = true;
      return route.abort("connectionreset");
    }
    return reply(result);
  });
  try {
    await page.goto(`${origin}/activities/new?copy_instance_id=${sourceID}`);
    await page.getByText(/已带入.*3 个场次设置/).waitFor();
    assert.equal(await page.getByLabel("活动类型（由系列带出）").getAttribute("aria-readonly"), "true");
    const activityName = "复制后的自主活动名称";
    await page.getByLabel("活动名称", { exact: false }).fill(activityName);
    assert.equal(await page.getByLabel("活动简介（可选）").count(), 0);
    assert.equal(await page.locator("#activity-details .detail-block-item").count(), 2);
    assert.equal(await page.locator("#activity-details .detail-block-item textarea").inputValue(), "复制内容");
    const marks = await page
      .locator(".required-mark")
      .evaluateAll((elements) => elements.map((element) => getComputedStyle(element).color));
    assert.ok(marks.length > 20);
    assert.ok(
      marks.every((color) => color === "rgb(180, 35, 24)"),
      "required markers must be red",
    );
    const markerLines = await page.locator("label > .required-mark").evaluateAll((elements) =>
      elements.map((element) => {
        const text = [...element.parentElement.childNodes].find(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim(),
        );
        if (!text) return true;
        const caption = document.createRange();
        caption.selectNodeContents(text);
        const captionBox = caption.getBoundingClientRect(),
          markerBox = element.getBoundingClientRect();
        return Math.abs(captionBox.top - markerBox.top) < 3;
      }),
    );
    assert.ok(
      markerLines.length > 10 && markerLines.every(Boolean),
      "required markers must share the caption line",
    );
    const inputs = page.locator('#activity-basic input[data-activity-field$="At"]');
    assert.equal(await inputs.count(), 12);
    for (let i = 0; i < 12; i++) {
      assert.equal(await inputs.nth(i).inputValue(), "", "source schedule must not copy");
      await inputs
        .nth(i)
        .fill(
          `2027-01-${String(10 + Math.floor(i / 4)).padStart(2, "0")}T${["09:00", "10:00", "11:00", "12:00"][i % 4]}`,
        );
    }
    const save = page.getByRole("button", { name: "保存活动草稿", exact: true });
    const secondTitleField = '[data-activity-field="additional-0-sessionTitle"]';
    const secondTitle = page.locator(secondTitleField);
    const additionalName = "复制后的第二场次";
    await page.getByLabel("首场次名称（可选）", { exact: true }).fill("");
    await secondTitle.fill("   ");
    await save.click();
    await page.getByRole("button", { name: "第 2 个场次：请填写场次名称", exact: true }).waitFor();
    await page.waitForFunction((field) => document.activeElement?.matches(field), secondTitleField);
    assert.equal(writes.length, 0, "blank additional title must block every write before copying");

    const tooLong = "长".repeat(201);
    await secondTitle.evaluate((input, value) => {
      // Emulate a draft loaded beyond the native input's maxlength.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, tooLong);
    await save.click();
    await page.getByRole("button", { name: "第 2 个场次：场次名称最多 200 字", exact: true }).waitFor();
    await page.waitForFunction((field) => document.activeElement?.matches(field), secondTitleField);
    assert.equal(writes.length, 0, "oversized additional title must block every write before copying");

    await secondTitle.fill(additionalName);
    await save.click();
    if (loseSecondReceipt) {
      await page.getByRole("button", { name: "确认未知结果并重试" }).waitFor();
      const saved = await page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key)).request,
        recoveryKey,
      );
      assert.equal(saved.instanceCheckpoint.id, targetID);
      assert.equal(saved.additionalSessionExpectedVersion, 2);
      assert.equal(saved.additionalSessionCheckpoints.length, 0);
      assert.equal(saved.sessionCheckpoint.id, uuid(10));
      const uncertainWrite = writes.at(-1);
      assert.equal(saved.additionalSessionOperation, uncertainWrite.operation);
      await page.reload();
      await page.getByRole("button", { name: "确认未知结果并重试" }).waitFor();
      await page.getByRole("button", { name: "确认未知结果并重试" }).click();
      await page.waitForURL(url => url.pathname === "/activities" && url.searchParams.get("series_id") === seriesID && url.searchParams.get("status") === "draft");
      assert.deepEqual(
        writes[3],
        uncertainWrite,
        "reload must replay the exact second Session request",
      );
      assert.equal(writes[4].body.expected_instance_version, 3);
    } else await page.waitForURL(url => url.pathname === "/activities" && url.searchParams.get("series_id") === seriesID && url.searchParams.get("status") === "draft");
    assert.equal(copyCount, 1);
    assert.equal(created.length, 3);
    assert.equal(created[0].title, activityName, "blank primary title must fall back to the Activity name");
    assert.equal(created[1].title, additionalName);
    assert.equal(created[2].title, source.sessions[2].title);
    assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), recoveryKey), null);
    assert.deepEqual(errors, []);
    console.log(
      `PASS browser: copy three Sessions${loseSecondReceipt ? " with committed response loss and reload" : " sequentially"}; additional title bounds, exact focus, zero pre-validation writes, and primary fallback`,
    );
  } finally {
    await context.close();
  }
}

async function verifyPeople(browser, origin) {
  const context = await newIsolatedOperatorContext(browser, origin, { serviceWorkers: "block" });
  const page = await context.newPage();
  const publicPerson = {
    id: uuid(71), display_name: "浏览器名档验证人物", headline: "社区作品策展",
    introduction: "公开人物简介", profile_status: "published", moderation_status: "approved",
    version: 1, has_active_binding: true, updated_at: "2026-10-01T00:00:00Z",
  };
  const errors = [],
    roleReads = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/api/v1/xiangwan/admin/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1/xiangwan/admin", "");
    const reply = (data) => route.fulfill({ json: envelope(data) });
    if (request.method() === "GET" && path.endsWith("/activity-types")) return reply({items: [{code:"course",name:"课程",version:1,series_count:0,reference_count:0}]});
    if (request.method()==="GET" && path.endsWith("/review-candidates"))return reply({items:[]});
    if (request.method()==="GET" && path.endsWith("/previous-review"))return reply({version:0,selected_instance_id:null,selected:null});
    if (path === "/users/search") {
      assert.equal(request.method(), "POST");
      assert.deepEqual(request.postDataJSON(), { query: "", page: 1, page_size: 20 });
      return reply({ items: [], page: 1, page_size: 20, total: 0 });
    }
    assert.equal(request.method(), "GET", "People read verification must not write");
    if (path === "/auth/status")
      return reply({
        enabled: true,
        authenticated: true,
        principal_id: uuid(99),
        grants: [{ capability: "super_admin", scope_type: "tenant" }],
      });
    if (path === "/people") return reply({ items: [publicPerson], page: 1, page_size: 100, total: 1 });
    if (path === "/instances")
      return reply({
        page: 1,
        page_size: 100,
        total: 2,
        items: [
          { instance, series_title: series.title },
          {
            instance: { ...instance, id: targetID, title: "第2期浏览器验证系列" },
            series_title: series.title,
          },
        ],
      });
    if (path === `/instances/${sourceID}/roles`) {
      roleReads.push(sourceID);
      return reply({ items: [] });
    }
    if (path === `/instances/${targetID}/roles`) {
      roleReads.push(targetID);
      return reply({
        items: [
          {
            id: uuid(70),
            instance_id: targetID,
            people_profile_id: uuid(71),
            display_name: "浏览器角色验证人物",
            role_code: "host",
            role_status: "active",
            grant_reason: "浏览器验证",
            version: 1,
            granted_at: "2026-10-01T00:00:00Z",
          },
        ],
      });
    }
    throw new Error(`Unexpected People test read ${path}`);
  });
  try {
    await page.goto(`${origin}/people`);
    await page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
    await page.getByText("当前活动暂无角色", { exact: true }).waitFor();
    const target = page.getByRole("combobox", { name: "目标活动", exact: true });
    await target.focus();
    await target.press("ArrowDown");
    await page.getByRole("option", { name: "第2期浏览器验证系列 · 浏览器验证系列", exact: true }).waitFor();
    await target.press("Escape");
    await chooseActivityOption(page, "目标活动", "第2期浏览器验证系列 · 浏览器验证系列");
    await page.getByRole("cell", { name: /^浏览器角色验证人物/ }).waitFor();
    await chooseActivityOption(page, "目标活动", "第1期浏览器验证系列 · 浏览器验证系列");
    await page.getByText("当前活动暂无角色", { exact: true }).waitFor();
    assert.deepEqual(roleReads, [sourceID, targetID, sourceID]);
    const modes = page.getByRole("navigation", { name: "用户管理视图" });
    const userMode = modes.getByRole("button", { name: "用户管理", exact: true });
    const profileMode = modes.getByRole("button", { name: "公开人物与权益角色", exact: true });
    const displayName = page.getByRole("textbox", { name: /姓名\/显示名称/ });
    const roleReason = page.getByRole("textbox", { name: /绑定原因/ });
    const leave = page.getByRole("dialog", { name: "放弃未保存的修改？", exact: true });
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 770 });
      await displayName.fill("尚未保存的人物资料");
      await roleReason.fill("尚未提交的绑定原因");
      const newProfile = page.getByRole("button", { name: "新增人物", exact: true });
      await newProfile.focus();
      await newProfile.press("Enter");
      const draft = page.getByRole("dialog", { name: "放弃编辑", exact: true });
      await draft.waitFor();
      await page.keyboard.press("Escape");
      await draft.waitFor({ state: "detached" });
      assert.equal(await newProfile.evaluate((button) => document.activeElement === button), true);
      await userMode.click();
      await leave.waitFor();
      const actions = await leave.getByRole("button").all();
      for (const action of actions) {
        const box = await action.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1);
      }
      if (width === 320) await page.keyboard.press("Escape");
      else await leave.getByRole("button", { name: "继续编辑", exact: true }).click();
      await leave.waitFor({ state: "detached" });
      assert.equal(await userMode.evaluate((button) => document.activeElement === button), true);
      assert.equal(await displayName.inputValue(), "尚未保存的人物资料");
      assert.equal(await roleReason.inputValue(), "尚未提交的绑定原因");
      await userMode.click();
      await leave.getByRole("button", { name: "放弃修改并切换", exact: true }).click();
      await page.getByRole("heading", { name: "用户管理", exact: true, level: 2 }).waitFor();
      assert.equal(await userMode.getAttribute("aria-current"), "page");
      await profileMode.click();
      assert.equal(await displayName.inputValue(), "");
      assert.equal(await roleReason.inputValue(), "");
      const publicRow = page.getByRole("row").filter({ hasText: publicPerson.display_name });
      await publicRow.getByRole("button", { name: "选择", exact: true }).press("Enter");
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "活动角色");
      assert.equal(await page.getByRole("combobox", { name: "人物", exact: true }).getAttribute("data-selected-value"), publicPerson.id);
      await newProfile.click();
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "姓名/显示名称");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.XIANGWAN_VERIFY_ARTIFACTS) {
        await page.evaluate(() => scrollTo(0, 0));
        await page.screenshot({
          path: process.env.XIANGWAN_VERIFY_ARTIFACTS + `people-profile-${width}.png`,
          fullPage: true,
        });
      }
    }
    assert.deepEqual(errors, []);
    console.log(
      "PASS browser: People TDesign role list and 320/390px keyboard navigation, draft and tab confirmation, cancellation and focus",
    );
  } finally {
    await context.close();
  }
}

async function verifyBrand(browser, origin) {
  const context = await newIsolatedOperatorContext(browser, origin, {
    serviceWorkers: "block",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  const errors = [],
    writes = [];
  let current = {
    configured: true,
    version: 1,
    publication_version: 1,
    lifecycle_status: "active",
    community_name: "首页社区测试",
    brand_intro: "首页介绍测试",
    hero_mode: "image",
    hero_eyebrow: "首页眉题测试",
    hero_subtitle: "首页副标题测试",
    hero_image_url: "https://assets.example.com/banner.jpg",
    hero_image_alt: "",
    quick_tags: [],
  };
  let imageUnavailable = true;
  await context.route(current.hero_image_url, (route) =>
    imageUnavailable
      ? route.fulfill({ status: 503 })
      : route.fulfill({
          contentType: "image/png",
          body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/t0AAAAASUVORK5CYII=", "base64"),
        }),
  );
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname.replace("/api/v1/xiangwan", "");
    if (path === "/admin/auth/status")
      return route.fulfill({
        json: envelope({
          enabled: true,
          authenticated: true, principal_id: isolatedOperatorID,
          grants: [{ capability: "super_admin", scope_type: "tenant" }],
        }),
      });
    if (path === "/public-policies")
      return route.fulfill({ json: envelope({ published_versions: [] }) });
    assert.equal(path, "/admin/brand-profile");
    if (request.method() === "PATCH") {
      const body = request.postDataJSON();
      writes.push(body);
      assert.match(request.headers()["idempotency-key"], operationPattern);
      if (body.expected_version !== current.version)
        return route.fulfill({ status: 409, json: { code: 409, message: "版本冲突", data: null } });
      current = {
        ...current,
        ...body,
        version: current.version + 1,
        publication_version: current.publication_version + 1,
      };
    }
    return route.fulfill({ json: envelope(current) });
  });
  try {
    await page.goto(`${origin}/brand`);
    const preview = page.locator(".brand-phone-preview");
    await preview.getByRole("heading", { name: "首页社区测试" }).waitFor();
    for (const text of ["首页眉题测试", "首页副标题测试", "首页介绍测试"])
      await preview.getByText(text, { exact: true }).waitFor();
    const retryImage = page.getByRole("button", { name: "重试加载横幅预览" });
    await retryImage.waitFor();
    assert.equal(await preview.locator(".brand-preview-image").count(), 0);
    imageUnavailable = false;
    await retryImage.click();
    await preview.getByRole("img", { name: "品牌横幅预览", exact: true }).waitFor();
    await page.getByRole("button", { name: "发布首页配置", exact: true }).click();
    await page.getByText("首页品牌区已发布为第 2 版").waitFor();
    assert.equal(writes[0].hero_image_alt, "");
    await page.getByRole("button", { name: "移除横幅图片" }).click();
    for (const label of ["社区名称", "副标题", "品牌介绍", "图片说明"])
      await page.getByLabel(label).fill("");
    await page.getByRole("button", { name: "添加主题" }).click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    current = {
      ...current, version: 3, publication_version: 3,
      community_name: "另一位运营已提交", hero_eyebrow: "另一位运营更新的眉题",
    };
    const publish = page.getByRole("button", { name: "发布首页配置", exact: true });
    await publish.click();
    await page.getByText("发布版本已变化。请同步最新版本后核对当前内容。").waitFor();
    assert.equal(await publish.isDisabled(), true);
    assert.equal(current.community_name, "另一位运营已提交");
    await page.getByRole("button", { name: "同步最新版本", exact: true }).click();
    await page.getByText("最新发布版本已同步。请核对当前内容后发布。").waitFor();
    assert.equal(await page.getByLabel("社区名称", { exact: true }).inputValue(), "");
    assert.equal(await page.getByLabel("眉题", { exact: true }).inputValue(), "另一位运营更新的眉题");
    await publish.click();
    await page.getByText("首页品牌区已发布为第 4 版").waitFor();
    assert.equal(writes[1].expected_version, 2);
    assert.deepEqual(writes[2], {
      expected_version: 3,
      community_name: "",
      brand_intro: "",
      hero_mode: "image",
      hero_eyebrow: "另一位运营更新的眉题",
      hero_subtitle: "",
      hero_image_url: "",
      hero_image_alt: "",
      quick_tags: [],
    });
    assert.equal(await preview.locator(".brand-preview-image").count(), 0);
    await preview.getByText("另一位运营更新的眉题", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log(
      "PASS browser: homepage preview loads and retries a missing banner, mobile fits, version sync preserves fields, and blank optional content publishes",
    );
  } finally {
    await context.close();
  }
}

let server, browser;
async function verifyCorrection(browser, origin, storageUnavailable) {
  const context = await newIsolatedOperatorContext(browser, origin, { serviceWorkers: "block" });
  const page = await context.newPage();
  const correctionAttempts = [],
    replenishmentAttempts = [],
    policyAttempts = [],
    errors = [];
  let resolved = false;
  let replenishmentReceipt;
  let couponListUnavailable = false;
  let holdWrongCouponReceipt;
  const key = "xiangwan:coupon-correction-action:v1";
  const replenishmentKey = "xiangwan:coupon-replenishment:v1";
  const faceValue = "9007199254740993";
  const policy = {
    tenant_id: uuid(49),
    policy_version: "fixture-policy-v2",
    enabled: false,
    face_value_cents: null,
    validity_seconds: null,
    scope_type: null,
    scope_activity_type: null,
    scope_series_id: null,
    minimum_order_cents: null,
    evidence_ref: "synthetic-approval",
    approved_at: "2026-09-01T00:00:00Z",
    effective_at: "2026-10-02T10:00:00Z",
  };
  const rawPolicy = `\n${JSON.stringify(policy, null, 2)}\n`;
  const signature = Buffer.alloc(64).toString("base64");
  const recordedAt = "2026-10-01T10:00:00Z";
  const readCheckpoint = (name) => page.evaluate((storageKey) => sessionStorage.getItem(storageKey), name);
  page.on("pageerror", (error) => errors.push(error.message));
  if (storageUnavailable)
    await context.addInitScript((key) => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key) throw new DOMException("storage blocked", "SecurityError");
        return original.call(this, name, value);
      };
    }, key);
  await context.route("**/api/v1/xiangwan/admin/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1/xiangwan/admin", "");
    const reply = (data) => route.fulfill({ json: envelope(data) });
    const retryable = (status, message) => route.fulfill({ status, json: { code: status, message } });
    const generationConflict = () => route.fulfill({
      status: 409,
      json: { code: 10005, message: "运行代际暂不可用" },
    });
    if (request.method() === "GET" && path.endsWith("/activity-types")) return reply({items: [{code:"course",name:"课程",version:1,series_count:0,reference_count:0}]});
    if (request.method()==="GET" && path.endsWith("/review-candidates"))return reply({items:[]});
    if (request.method()==="GET" && path.endsWith("/previous-review"))return reply({version:0,selected_instance_id:null,selected:null});
    if (path === "/auth/status")
      return reply({
        enabled: true,
        authenticated: true, principal_id: isolatedOperatorID,
        grants: [{ capability: "super_admin", scope_type: "tenant" }],
      });
    if (path === "/coupon-corrections")
      return couponListUnavailable ? retryable(503, "异常列表暂不可用") : reply({
        page: 1,
        page_size: 50,
        total: 1,
        as_of: "2026-10-01T10:00:00Z",
        items: [
          {
            entry_id: uuid(40),
            coupon_id: uuid(41),
            face_value_cents: faceValue,
            source_checkin_event_id: uuid(42),
            related_entry_type: "redeemed",
            recorded_at: "2026-10-01T09:00:00Z",
            handling_status: resolved ? "resolved" : "processing",
            handling_version: resolved ? 2 : 1,
            evidence_kind: resolved ? "financial" : "",
            adjustment_cents: resolved ? faceValue : "0",
          },
        ],
      });
    assert.equal(request.method(), "POST");
    assert.equal(request.headers()["x-xiangwan-csrf-token"], "isolated-admin-csrf");
    if (path === "/coupon-grant-policies") {
      const payload = request.postDataJSON();
      policyAttempts.push(payload);
      assert.deepEqual(payload, {
        payload_base64: Buffer.from(rawPolicy, "utf8").toString("base64"),
        signature_base64: signature,
      });
      return reply({
        policy_version: policyAttempts.length === 1 ? "other-version" : policy.policy_version,
        enabled: policy.enabled,
        effective_at: policy.effective_at,
        recorded_at: recordedAt,
        duplicate: policyAttempts.length > 1,
      });
    }
    if (path === "/coupon-grants") {
      const payload = request.postDataJSON();
      assert.match(payload.operation_id, operationPattern);
      const raw = request.postData();
      replenishmentAttempts.push(raw);
      if (!replenishmentReceipt) {
        assert.equal(payload.source_coupon_id, uuid(41));
        replenishmentReceipt = {
          source_coupon_id: payload.source_coupon_id,
          business_key: `manual:${payload.source_coupon_id}:${payload.operation_id}`,
          coupon_ids: [44, 45, 46, 47, 48].map(uuid),
          granted_at: "2026-10-01T10:00:00Z",
        };
        return retryable(503, "夹具已提交补发，回执暂不可用");
      }
      assert.equal(raw, replenishmentAttempts[0]);
      if (replenishmentAttempts.length === 2) return retryable(429, "操作过于频繁，请稍后再试");
      if (replenishmentAttempts.length === 3) return generationConflict();
      if (replenishmentAttempts.length === 4)
        return reply({ ...replenishmentReceipt, business_key: "manual:another-operation", duplicate: true });
      return reply({ ...replenishmentReceipt, duplicate: true });
    }
    assert.equal(path, `/coupon-corrections/${uuid(40)}/actions`);
    const command = {
      operation: request.headers()["idempotency-key"],
      body: request.postData(),
    };
    assert.match(command.operation, operationPattern);
    correctionAttempts.push(command);
    if (!resolved) {
      resolved = true;
      return retryable(503, "夹具已提交更正，回执暂不可用");
    }
    assert.deepEqual(command, correctionAttempts[0]);
    if (holdWrongCouponReceipt) {
      await holdWrongCouponReceipt;
      return reply({ correction_entry_id: uuid(40), coupon_id: uuid(43), status: "resolved", version: 2,
        evidence_kind: "financial", adjustment_cents: faceValue, recorded_at: recordedAt });
    }
    if (correctionAttempts.length === 3) return retryable(429, "操作过于频繁，请稍后再试");
    if (correctionAttempts.length === 4) return generationConflict();
    if (correctionAttempts.length === 5)
      return route.fulfill({ status: 403, json: { code: 30603, message: "当前账号没有此操作权限" } });
    return reply({
      correction_entry_id: correctionAttempts.length === 6 ? uuid(43) : uuid(40),
      coupon_id: uuid(41),
      status: "resolved",
      version: 2,
      evidence_kind: "financial",
      adjustment_cents: faceValue,
      recorded_at: recordedAt,
    });
  });
  try {
    await page.setViewportSize({ width: 390, height: 750 });
    await page.goto(`${origin}/coupon-corrections`);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const openReplenishment = () => button("展开人工补发优惠券").press("Enter");
    const replenish = button("核对余额并补发");
    const select = button("登记结果");
    const review = page.getByRole("dialog", { name: "登记人工处理结果", exact: true });
    await select.waitFor();
    assert.equal(await button("展开人工补发优惠券").getAttribute("aria-expanded"), "false");
    assert.equal(await button("展开优惠券签收策略登记").getAttribute("aria-expanded"), "false");
    assert.ok((await page.locator(".operations-queue-pagination").boundingBox()).y < (await select.boundingBox()).y);
    const firstAction = await select.boundingBox();
    assert.ok(firstAction.y + firstAction.height <= 750, `Coupon first action must fit the 390px queue: ${JSON.stringify(firstAction)}`);
    if (!storageUnavailable && process.env.XIANGWAN_VERIFY_ARTIFACTS)
      await page.screenshot({ path: process.env.XIANGWAN_VERIFY_ARTIFACTS + "coupon-queue-390.png" });
    await page.setViewportSize({ width: 320, height: 700 });
    const narrowAction = await select.boundingBox();
    assert.ok(narrowAction.y + narrowAction.height <= 700, `Coupon first action must fit the 320px queue: ${JSON.stringify(narrowAction)}`);
    await select.press("Enter");
    await review.waitFor();
    assert.ok(await review.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1));
    assert.ok(await review.getByText(uuid(41), { exact: true }).isVisible());
    if (!storageUnavailable && process.env.XIANGWAN_VERIFY_ARTIFACTS) {
      await button("核验并登记结案").scrollIntoViewIfNeeded();
      await page.screenshot({ path: process.env.XIANGWAN_VERIFY_ARTIFACTS + "coupon-review-320.png" });
    }
    await page.getByLabel("外部凭证或工单引用").fill("official-case-1");
    await page.getByLabel("处理说明").fill("核对官方最终记录");
    const settle = page.getByRole("button", { name: "核验并登记结案" });
    if (!storageUnavailable) {
      const proofAmount = page.getByRole("textbox", { name: "调整金额（分，须等于券面额）", exact: true });
      await proofAmount.fill("100");
      await settle.click();
      await page.getByText("财务凭证金额须等于券面额，请重新核对。", { exact: true }).waitFor();
      assert.equal(correctionAttempts.length, 0);
      await proofAmount.fill(faceValue);
    }
    await settle.click();
    if (storageUnavailable) {
      await page.getByText(/本次未提交/).waitFor();
      assert.equal(correctionAttempts.length, 0);
      await page.getByRole("button", { name: "核验并登记结案" }).waitFor({ state: "visible" });
    } else {
      await page.getByText(/结果未知，请保持原操作并重试/).waitFor();
      assert.equal(JSON.parse(correctionAttempts[0].body).adjustment_cents, faceValue);
      const correctionCheckpoint = await readCheckpoint(key);
      assert.ok(correctionCheckpoint);
      assert.equal(JSON.parse(correctionCheckpoint).owner, isolatedOperatorID);
      const retryCorrection = page.getByRole("button", { name: "原样重试", exact: true });
      couponListUnavailable = true;
      await button("刷新").click();
      await page.getByText("异常标记读取失败，请重试。", { exact: true }).waitFor();
      await openReplenishment();
      await page.getByLabel("用户已有优惠券 ID").fill(uuid(41));
      await page.getByLabel("补发原因").fill("补发合成草稿");
      await page.getByLabel("工单引用").fill("fixture-guard");
      assert.equal(await replenish.isEnabled(), true);
      const wrongCouponReceipt = Promise.withResolvers();
      holdWrongCouponReceipt = wrongCouponReceipt.promise;
      try {
        await retryCorrection.click();
        await button("正在核对…").waitFor();
        assert.equal(await replenish.isDisabled(), true);
      } finally {
        wrongCouponReceipt.resolve();
      }
      await page.getByText(/处理回执与原请求不匹配.*结果未知/).waitFor();
      holdWrongCouponReceipt = null;
      assert.equal(await readCheckpoint(key), correctionCheckpoint);
      await page.reload();
      await page.getByText("异常标记读取失败，请重试。", { exact: true }).waitFor();
      assert.equal(await page.getByLabel("补发原因").count(), 0);
      assert.ok((await retryCorrection.boundingBox()).y < (await page.locator(".operations-queue-pagination").boundingBox()).y);
      await retryCorrection.click();
      await page.getByText(/操作过于频繁.*结果未知/).waitFor();
      assert.equal(await readCheckpoint(key), correctionCheckpoint);
      await retryCorrection.click();
      await page.getByText(/运行代际暂不可用.*结果未知/).waitFor();
      assert.equal(await readCheckpoint(key), correctionCheckpoint);
      await retryCorrection.click();
      await page.getByText(/当前账号没有此操作权限.*结果未知/).waitFor();
      assert.equal(await readCheckpoint(key), correctionCheckpoint);
      await retryCorrection.click();
      await page.getByText(/处理回执与原请求不匹配.*结果未知/).waitFor();
      assert.equal(await readCheckpoint(key), correctionCheckpoint);
      couponListUnavailable = false;
      await retryCorrection.click();
      await page.getByText(/人工处理证据已登记/).waitFor();
      assert.equal(correctionAttempts.length, 7);
      assert.equal(await readCheckpoint(key), null);

      await openReplenishment();
      await page.getByLabel("用户已有优惠券 ID").fill(uuid(41));
      await page.getByLabel("补发原因").fill("已核对用户券余额");
      await page.getByLabel("工单引用").fill("official-case-2");
      await button("收起人工补发优惠券").press("Space");
      assert.equal(await page.getByLabel("补发原因").count(), 0);
      await openReplenishment();
      assert.equal(await page.getByLabel("补发原因").inputValue(), "已核对用户券余额");
      assert.equal(await page.getByLabel("工单引用").inputValue(), "official-case-2");
      await replenish.click();
      await page.getByText(/结果未知，请保持原请求并重试/).waitFor();
      const replenishmentCheckpoint = await readCheckpoint(replenishmentKey);
      assert.ok(replenishmentCheckpoint);
      assert.equal(JSON.parse(replenishmentCheckpoint).owner, isolatedOperatorID);
      const retryReplenishment = page.getByRole("button", { name: "原样重试上次补发", exact: true });
      await button("收起人工补发优惠券").click();
      assert.ok((await retryReplenishment.boundingBox()).y < (await page.locator(".operations-queue-pagination").boundingBox()).y);
      await retryReplenishment.click();
      await page.getByText(/操作过于频繁.*结果未知/).waitFor();
      assert.equal(await readCheckpoint(replenishmentKey), replenishmentCheckpoint);
      await retryReplenishment.click();
      await page.getByText(/运行代际暂不可用.*结果未知/).waitFor();
      assert.equal(await readCheckpoint(replenishmentKey), replenishmentCheckpoint);
      await retryReplenishment.click();
      await page.getByText(/补发回执与原请求不匹配.*结果未知/).waitFor();
      assert.equal(await readCheckpoint(replenishmentKey), replenishmentCheckpoint);

      await page.evaluate((key) => {
        const remove = Storage.prototype.removeItem;
        Storage.prototype.removeItem = function (name) {
          if (name === key) {
            Storage.prototype.removeItem = remove;
            throw new DOMException("cleanup blocked", "SecurityError");
          }
          return remove.call(this, name);
        };
      }, replenishmentKey);
      await retryReplenishment.click();
      await page.getByText(/已收到补发回执，恢复记录尚未清理/).waitFor();
      assert.equal(await readCheckpoint(replenishmentKey), replenishmentCheckpoint);
      await retryReplenishment.click();
      await page.getByText(/已找回同一笔补发的原回执/).waitFor();
      assert.equal(replenishmentAttempts.length, 6);
      assert.equal(await readCheckpoint(replenishmentKey), null);

      await button("展开优惠券签收策略登记").press("Enter");
      const policyInput = page.getByLabel(/已签名的原始 JSON/);
      await policyInput.fill(rawPolicy);
      await page.getByLabel("Ed25519 签名（标准 Base64）", { exact: true }).fill(signature);
      await button("收起优惠券签收策略登记").press("Space");
      assert.equal(await policyInput.count(), 0);
      await button("展开优惠券签收策略登记").press("Enter");
      assert.equal(await policyInput.inputValue(), rawPolicy);
      const registerPolicy = page.getByRole("button", { name: "核验并登记策略", exact: true });
      await registerPolicy.click();
      await page.getByText(/签收策略回执与原请求不匹配/).waitFor();
      await registerPolicy.click();
      await page.getByText("已返回这份签收策略的原始登记回执。", { exact: true }).waitFor();
      assert.deepEqual(policyAttempts, [policyAttempts[0], policyAttempts[0]]);
    }
    assert.deepEqual(errors, []);
    console.log(
      `PASS browser: Coupon ${storageUnavailable ? "correction blocks submission without recovery storage" : "receipts match exact correction, replenishment and signed policy requests with ambiguous retry recovery"}`,
    );
  } finally {
    await context.close();
  }
}

async function verifyIndependentCouponReviewer(browser, origin) {
  const initialActor = uuid(701), reviewer = uuid(702);
  const entryID = uuid(703), couponID = uuid(704);
  const at = "2026-10-01T10:00:00Z";
  const checkpointKey = "xiangwan:coupon-correction-action:v1";
  const writes = [], errors = [];
  let status = "pending";
  let legacyProjection = false;
  let deniedAttempt;

  async function openActor(owner) {
    const context = await newIsolatedOperatorContext(browser, origin, {
      serviceWorkers: "block", viewport: { width: 390, height: 800 },
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await context.route("**/api/v1/xiangwan/admin/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.replace("/api/v1/xiangwan/admin", "");
      const reply = (data) => route.fulfill({ json: envelope(data) });
      if (path === "/auth/status") return reply({
        enabled: true, authenticated: true, principal_id: owner,
        grants: [{ capability: "super_admin", scope_type: "tenant" }],
      });
      if (path === "/coupon-corrections") return reply({
        page: 1, page_size: 50, total: 1, as_of: at,
        items: [{
          entry_id: entryID, coupon_id: couponID, face_value_cents: "5000",
          source_checkin_event_id: uuid(705), related_entry_type: "redeemed", recorded_at: at,
          handling_status: status, handling_version: { pending: 0, processing: 1, resolved: 2 }[status],
          adjustment_cents: status === "resolved" ? "5000" : "0",
          ...(legacyProjection && owner === initialActor ? {} : {
            can_register_result: status === "processing" && owner === reviewer,
          }),
        }],
      });
      assert.equal(path, `/coupon-corrections/${entryID}/actions`);
      assert.equal(request.method(), "POST");
      const write = {
        key: request.headers()["idempotency-key"],
        body: request.postDataJSON(),
        owner,
      };
      assert.match(write.key, operationPattern);
      writes.push(write);
      if (write.body.action === "start") {
        assert.equal(owner, initialActor);
        assert.equal(write.body.expected_version, 0);
        status = "processing";
        return reply({
          correction_entry_id: entryID, coupon_id: couponID, status, version: 1,
          adjustment_cents: "0", recorded_at: at,
        });
      }
      assert.equal(write.body.expected_version, 1);
      assert.equal(write.body.adjustment_cents, "5000");
      if (owner === initialActor) {
        if (!deniedAttempt) {
          deniedAttempt = write;
          return route.fulfill({ status: 503, json: { code: 503, message: "夹具尚未返回拒绝结果" } });
        }
        assert.deepEqual(write, deniedAttempt);
        legacyProjection = false;
        return route.fulfill({
          status: 403,
          json: {
            code: 30603,
            message: "当前账号没有此操作权限",
            data: { reason: "coupon_correction_requires_independent_reviewer" },
          },
        });
      }
      assert.equal(owner, reviewer);
      status = "resolved";
      return reply({
        correction_entry_id: entryID, coupon_id: couponID, status, version: 2,
        evidence_kind: "financial", adjustment_cents: "5000", recorded_at: at,
      });
    });
    return { context, page };
  }

  const first = await openActor(initialActor);
  const second = await openActor(reviewer);
  const url = `${origin}/coupon-corrections`;
  try {
    const page = first.page;
    await page.goto(url);
    await page.locator("tbody").getByRole("button", { name: "开始处理", exact: true }).click();
    await page.getByRole("textbox", { name: "处理说明", exact: true }).fill("发起合成复核");
    await page.getByRole("dialog", { name: "开始人工处理", exact: true }).getByRole("button", { name: "开始处理", exact: true })
      .evaluate((button) => { button.click(); button.click(); });
    const noResult = page.getByText("当前暂不可登记，请核对复核人和券状态。", { exact: true });
    await noResult.waitFor();
    assert.equal(writes.length, 1);
    assert.equal(await page.getByRole("button", { name: "登记结果", exact: true }).count(), 0);

    legacyProjection = true;
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await page.getByRole("button", { name: "登记结果", exact: true }).click();
    await page.getByRole("textbox", { name: "外部凭证或工单引用", exact: true }).fill("fixture-receipt");
    await page.getByRole("textbox", { name: "处理说明", exact: true }).fill("核对合成凭证");
    await page.getByRole("button", { name: "核验并登记结案", exact: true }).click();
    await page.getByText(/结果未知，请保持原操作并重试/).waitFor();
    assert.ok(await page.evaluate((key) => sessionStorage.getItem(key), checkpointKey));
    await page.reload();
    await page.getByRole("button", { name: "原样重试", exact: true }).click();
    await page.getByText("结案须由另一名超级管理员登记。", { exact: true }).waitFor();
    assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), checkpointKey), null);
    await noResult.waitFor();
    assert.equal(status, "processing");

    await second.page.goto(url);
    await second.page.setViewportSize({ width: 320, height: 700 });
    await second.page.getByRole("button", { name: "登记结果", exact: true }).click();
    const review = second.page.getByRole("dialog", { name: "登记人工处理结果", exact: true });
    const choice = second.page.getByRole("combobox", { name: "处理类型", exact: true });
    const entitlement = second.page.getByRole("option", { name: "未核销券：账本已失效", exact: true });
    await choice.press("ArrowDown");
    await entitlement.waitFor();
    assert.equal(await entitlement.evaluate((option) => option.closest("dialog")?.open), true);
    await second.page.keyboard.press("Escape");
    await entitlement.waitFor({ state: "hidden" });
    assert.equal(await review.isVisible(), true);
    await choice.press("ArrowDown");
    await entitlement.click();
    const amount = second.page.getByRole("textbox", { name: "调整金额（分，须等于券面额）", exact: true });
    assert.equal(await amount.count(), 0);
    await chooseActivityOption(second.page, "处理类型", "核销券：外部财务调整");
    assert.equal(await amount.inputValue(), "5000");
    await second.page.getByRole("textbox", { name: "外部凭证或工单引用", exact: true }).fill("fixture-receipt");
    await second.page.getByRole("textbox", { name: "处理说明", exact: true }).fill("第二人核验合成凭证");
    await second.page.getByRole("button", { name: "核验并登记结案", exact: true }).click();
    await second.page.getByText(/人工处理证据已登记/).waitFor();
    await second.page.locator("tbody").getByText(/^已登记结案/).waitFor();
    assert.equal(writes.length, 4);
    assert.deepEqual(errors, []);
    console.log("PASS browser: coupon initiator is gated, legacy exact retry settles on typed refusal, and another administrator resolves");
  } finally {
    await first.context.close();
    await second.context.close();
  }
}

async function verifyReviewEditor(browser, origin) {
 const context=await newIsolatedOperatorContext(browser, origin, {serviceWorkers:"block",viewport:{width:1280,height:900}}),page=await context.newPage();
 const errors=[],writes=[],receipts=new Map();let lost=true,upload=0;
 let initialReadFailed=true, failFollowUpRead=false, releasePublicRead, slowPublicRead;
 let releaseDraftRead, slowDraftRead, curated=false, photoRevision=0, losePublishReceipt=false;
 const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAwAAAAMCAIAAADZF8uwAAAAQklEQVR4nGMQiW0jiBgIqgiePY+AouDZ8wgogqjApwiuAqciZBXYFaGpwKIIUwW6IqwqUBThUoFQhEcFVBF+FUBFAJ6ysVtIMP6zAAAAAElFTkSuQmCC", "base64");
 let state={version:0,expected_target_version:7,title:"",blocks:[],draft_relation_id:null,published_relation_id:null,has_unpublished_changes:false};
 const previewToken=()=>String(state.version*100+photoRevision).padStart(64,"0");
 page.on("pageerror",e=>errors.push(e.message));page.on("dialog",d=>d.accept());
 await context.route("**/api/v1/xiangwan/**",async route=>{
  const request=route.request(),path=new URL(request.url()).pathname.replace("/api/v1/xiangwan","");const reply=data=>route.fulfill({json:envelope(data)});
  if(request.method()==="GET"){
      if(path.endsWith("/questionnaire-settings")||path.endsWith("/questionnaire-default"))return reply({version:0,series_version:0,enabled:false,scope:"series",questionnaire:{configured:false,fields:[]}});
      if(path==="/admin/questionnaire-templates")return reply({items:[],total:0,page:1,page_size:100});

   if(path==="/admin/auth/status")return reply({enabled:true,authenticated: true, principal_id: isolatedOperatorID,grants:[{capability:"super_admin",scope_type:"tenant"}]});
   if(path===`/admin/instances/${sourceID}`)return reply(source);
   if(path.startsWith("/covers/"))return route.fulfill({contentType:"image/png",body:image});
   if(path.endsWith("/review-materials")){
    if(initialReadFailed){initialReadFailed=false;return route.fulfill({status:503,json:{code:1,message:"资料暂时不可读"}})}
    if(failFollowUpRead){failFollowUpRead=false;return reply({...state,blocks:null})}
    if(new URL(request.url()).searchParams.get("preview")==="publication"){
     if(slowDraftRead)await slowDraftRead;
     const blocks=state.blocks.flatMap(block=>block.type==="image_group"
       ? (curated?block.images.slice(1):block.images).map(item=>({type:"image_group",images:[item],is_cover:curated}))
       : [block]);
     return reply({...state,publication_preview:{token:previewToken(),blocks}});
    }
    return reply(state);
   }
   if(path===`/instances/${sourceID}/review`){
    if(slowPublicRead)await slowPublicRead;
    return reply({instance_title:"公开回顾",documents:[{blocks:[{type:"text",text:"当前公开正文",availability:"available"}]}]});
   }
  }
  if(path==="/admin/cover-images"){upload++;return reply({url:`/api/v1/xiangwan/covers/${String(upload).padStart(32,"0")}.png`})}
  if(["PUT","POST"].includes(request.method())&&path.includes("/review-materials")){
   const body=request.postDataJSON(),operation=request.headers()["idempotency-key"];assert.ok(operationPattern.test(operation));writes.push({body,operation,path});
   if(receipts.has(operation)){assert.deepEqual({body,path},receipts.get(operation).intent);return reply(receipts.get(operation).result)}
   if(body.expected_version!==state.version)return route.fulfill({status:409,json:{code:1,message:"其他运营人员刚保存了新版本"}});
   if(path.endsWith("/publish")&&body.expected_preview_token!==previewToken()){
    return route.fulfill({status:409,json:{code:1,message:"预览已更新",data:{reason:"review_preview_changed"}}});
   }
   if(request.method()==="PUT")state={...state,version:state.version+1,title:body.title,blocks:body.blocks,draft_relation_id:uuid(30+state.version),has_unpublished_changes:true};
   else if(path.endsWith("/unpublish"))state={...state,version:state.version+1,published_relation_id:null,has_unpublished_changes:true};
   else state={...state,version:state.version+1,published_relation_id:state.draft_relation_id,has_unpublished_changes:false};
   receipts.set(operation,{intent:{body,path},result:structuredClone(state)});
   if(losePublishReceipt&&path.endsWith("/publish")){losePublishReceipt=false;return route.abort("failed")}
   if(lost){lost=false;return route.abort("failed")}return reply(state)
  }
  return route.fulfill({status:404,json:{code:1,message:"Unexpected review fixture request"}})
 });
 try{
  await page.goto(`${origin}/past-activities/${sourceID}/resources`);
  await page.getByRole("button",{name:"重试读取往期资料",exact:true}).click();
  await page.getByLabel("回顾标题",{exact:true}).fill("往期资料测试");
  assert.equal(await page.getByRole("heading",{name:"上传原始资料",exact:true}).count(),0);
  await page.getByRole("button",{name:"添加标题",exact:true}).click();await page.getByLabel("标题内容",{exact:true}).fill("精彩瞬间");
  await page.getByRole("button",{name:"添加文字",exact:true}).click();await page.getByLabel("文字内容",{exact:true}).fill("活动文字资料");
  await page.getByRole("button",{name:"添加图片组",exact:true}).click();
  const picker=page.waitForEvent("filechooser");
  await page.getByRole("button",{name:"批量上传图片",exact:true}).click();
  await (await picker).setFiles([{name:"1.png",mimeType:"image/png",buffer:image},{name:"2.png",mimeType:"image/png",buffer:image}]);
  await page.getByRole("button",{name:"后移图片 1",exact:true}).waitFor();await page.getByRole("button",{name:"后移图片 1",exact:true}).click();
  await page.waitForFunction(()=>[...document.querySelectorAll('.review-edit-image img')].filter(image=>image.complete&&image.naturalWidth>0).length===2);
  await page.getByRole("button",{name:"添加链接",exact:true}).click();let section=page.getByRole("region",{name:"第 4 块链接"});await section.getByLabel("显示标题").fill("活动纪要");await section.getByLabel("HTTPS 地址").fill("https://feishu.cn/docx/review");
  await page.getByRole("button",{name:"添加视频",exact:true}).click();section=page.getByRole("region",{name:"第 5 块视频"});await section.getByLabel("显示标题").fill("回顾视频");
  await chooseActivityOption(page,"视频方式","微信视频号");
  await section.getByLabel("视频号 ID",{exact:true}).waitFor();
  await chooseActivityOption(page,"视频方式","受控 HTTPS 视频");
  await section.getByLabel("HTTPS 地址").fill("https://media.example.com/review.mp4");
  assert.equal(await page.getByRole("button",{name:"发布",exact:true}).isDisabled(),true);
  await page.getByRole("button",{name:"保存草稿",exact:true}).click();await page.getByText(/请求结果尚未确认/).waitFor();assert.equal(await page.getByLabel("回顾标题",{exact:true}).isDisabled(),true);
  await page.reload();await page.getByRole("button",{name:"重试原请求",exact:true}).click();await page.getByText(/草稿已保存/).waitFor();assert.deepEqual(writes[0],writes[1]);
  assert.deepEqual(writes[0].body.blocks.map(b=>b.type),["title","text","image_group","link","video"]);assert.ok(writes[0].body.blocks[2].images[0].url.endsWith("0002.png"));
  await page.getByRole("button",{name:"预览",exact:true}).click();await page.getByRole("button",{name:"发布",exact:true}).click();await page.getByText(/回顾已发布/).waitFor();const original=state.published_relation_id;
  await page.getByRole("button",{name:"查看回顾",exact:true}).click();await page.getByText("当前公开正文",{exact:true}).waitFor();
  slowPublicRead=new Promise(resolve=>{releasePublicRead=resolve});
  const requestStarted=page.waitForRequest(r=>new URL(r.url()).pathname===`/api/v1/xiangwan/instances/${sourceID}/review`);
  await page.getByRole("button",{name:"查看回顾",exact:true}).click();
  await requestStarted;
  await page.getByLabel("文字内容",{exact:true}).fill("更新后的正文");
  releasePublicRead(); slowPublicRead=null;
  await page.getByLabel("文字内容",{exact:true}).fill("活动文字资料");
  slowDraftRead=new Promise(resolve=>{releaseDraftRead=resolve});
  const draftRequested=page.waitForRequest(r=>new URL(r.url()).searchParams.get("preview")==="publication");
  await page.getByRole("button",{name:"预览",exact:true}).click();
  await draftRequested;
  await page.getByLabel("文字内容",{exact:true}).fill("更新后的正文");
  releaseDraftRead(); slowDraftRead=null;
  failFollowUpRead=true;
  await page.getByRole("button",{name:"保存草稿",exact:true}).click();
  await page.getByText(/操作已确认，但最新资料读取失败/).waitFor();
  assert.equal(await page.getByLabel("文字内容",{exact:true}).inputValue(),"更新后的正文");
  assert.equal(await page.getByText("有未保存修改，请先保存草稿。",{exact:true}).count(),0);
  await page.getByRole("button",{name:"读取最新资料",exact:true}).click();
  await page.getByText("已读取最新资料。",{exact:true}).waitFor();
  assert.equal(state.published_relation_id,original);
  assert.equal(await page.getByRole("button",{name:"更新发布",exact:true}).isDisabled(),true);
  assert.equal(await page.getByText("当前公开正文",{exact:true}).count(),0);
  assert.equal(await page.getByText("即将发布",{exact:true}).count(),0);
  await page.screenshot({path:fileURLToPath(new URL("../../../.plan/xiangwan-admin-crud/fourth-part-review-desktop.png",import.meta.url)),fullPage:true});
  for(const width of [320,390]){
    await page.setViewportSize({width,height:844});
    await page.waitForFunction(()=>document.querySelector(".sidebar").getBoundingClientRect().right<=0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  }
  curated=true;
  await page.getByRole("button",{name:"预览",exact:true}).click();
  const preview=page.getByRole("region",{name:"回顾预览",exact:true});
  await preview.getByText("即将发布",{exact:true}).waitFor();
  const cover=preview.locator(".review-preview-cover");
  await cover.getByText("封面",{exact:true}).waitFor();
  assert.equal(await cover.evaluate(node=>{
    const rect=node.getBoundingClientRect(), photo=node.closest("figure").querySelector("img").getBoundingClientRect();
    return node.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)) &&
      rect.x>=photo.x && rect.right<=photo.right && rect.y>=photo.y && rect.bottom<=photo.bottom;
  }),true);
  assert.equal(await preview.locator(".review-content-preview").evaluate(node=>getComputedStyle(node).overflowY),"visible");
  assert.equal(await preview.locator('img[src$="0001.png"]').count(),1);
  assert.equal(await preview.locator('img[src$="0002.png"]').count(),0);
  assert.equal(await page.locator('.review-edit-image img').count(),2);
  assert.equal(await preview.evaluate(node=>document.activeElement===node),true);
  assert.equal(await preview.locator(".preview-head").evaluate(node=>{const r=node.getBoundingClientRect();return r.top>=56&&r.bottom<innerHeight}),true);
  await page.screenshot({path:fileURLToPath(new URL("../../../.plan/xiangwan-admin-crud/review-preview-mobile.png",import.meta.url))});
  await page.screenshot({path:fileURLToPath(new URL("../../../.plan/xiangwan-admin-crud/fourth-part-review-mobile.png",import.meta.url)),fullPage:true});
  photoRevision++;
  await page.getByRole("button",{name:"更新发布",exact:true}).click();
  await page.getByText("公开照片设置已更新，请重新预览后发布。",{exact:true}).waitFor();
  assert.equal(state.published_relation_id,original);
  assert.equal(await page.getByRole("button",{name:"更新发布",exact:true}).isDisabled(),true);
  await page.getByRole("button",{name:"预览",exact:true}).click();
  await preview.getByText("即将发布",{exact:true}).waitFor();
  state={...state,version:state.version+1,title:"另一位运营刚保存的标题",draft_relation_id:uuid(90),has_unpublished_changes:true};
  await page.getByRole("button",{name:"更新发布",exact:true}).click();
  await page.getByText(/其他运营人员刚保存了新版本/).waitFor();
  assert.equal(state.published_relation_id,original);
  await page.getByRole("button",{name:"读取最新资料",exact:true}).click();
  await page.getByText("已读取最新资料。",{exact:true}).waitFor();
  assert.equal(await page.getByLabel("回顾标题",{exact:true}).inputValue(),"另一位运营刚保存的标题");
  assert.equal(await page.getByRole("button",{name:"保存草稿",exact:true}).isDisabled(),true);
  assert.equal(await page.getByRole("button",{name:"更新发布",exact:true}).isDisabled(),true);
  await page.getByRole("button",{name:"预览",exact:true}).click();
  losePublishReceipt=true;
  await page.getByRole("button",{name:"更新发布",exact:true}).click();
  await page.getByText(/请求结果尚未确认/).waitFor();
  assert.notEqual(state.published_relation_id,original);
  await page.reload();
  await page.getByRole("button",{name:"重试原请求",exact:true}).click();
  await page.getByText(/回顾已发布/).waitFor();
  assert.deepEqual(writes.at(-2),writes.at(-1));
  const beforeUnpublish=writes.length;
  await page.getByRole("button",{name:"取消发布",exact:true}).click();
  const confirm=page.getByRole("dialog",{name:"取消发布回顾",exact:true});
  await confirm.getByRole("button",{name:"返回",exact:true}).click();
  assert.equal(writes.length,beforeUnpublish);
  await page.getByRole("button",{name:"取消发布",exact:true}).click();
  await confirm.getByRole("button",{name:"确认取消发布",exact:true}).click();
  await page.getByText(/已取消发布/).waitFor();assert.equal(state.published_relation_id,null);assert.deepEqual(errors,[]);
  console.log("PASS browser: review editing, authoritative mobile preview and cover, stale preview recovery, concurrent draft conflict, exact save and publish receipt replay, safe withdrawal");
 }catch(error){console.log(JSON.stringify({state,writes,text:await page.locator("main").innerText().catch(()=>"no main")}));throw error}finally{await context.close()}
}

async function verifyPreviousReview(browser,origin){
 const context=await newIsolatedOperatorContext(browser, origin, {serviceWorkers:"block"}),page=await context.newPage(),writes=[],receipts=new Map(),errors=[];
 const candidate={instance_id:uuid(70),title:"手动选中的往期",available:true,completed_at:"2026-10-01T00:00:00Z",images:["https://media.example.com/1.png","https://media.example.com/2.png","https://media.example.com/3.png"]};
 let state={version:0,selected_instance_id:null,selected:null},lost=true,available=true;
 page.on("pageerror",e=>errors.push(e.message));
 await context.route("**/api/v1/xiangwan/**",async route=>{
  const request=route.request(),path=new URL(request.url()).pathname.replace("/api/v1/xiangwan","");const reply=data=>route.fulfill({json:envelope(data)});
  if(request.method()==="GET"){
      if(path.endsWith("/questionnaire-settings")||path.endsWith("/questionnaire-default"))return reply({version:0,series_version:0,enabled:false,scope:"series",questionnaire:{configured:false,fields:[]}});
      if(path==="/admin/questionnaire-templates")return reply({items:[],total:0,page:1,page_size:100});

   if(path==="/admin/auth/status")return reply({enabled:true,authenticated: true, principal_id: isolatedOperatorID,grants:[{capability:"super_admin",scope_type:"tenant"}]});
   if(path===`/admin/instances/${sourceID}`)return reply(source);
   if(path.endsWith("/review-candidates"))return reply({items:available?[candidate]:[]});
   if(path.endsWith("/previous-review"))return reply(state);
    if(path.endsWith("/review-status"))return reply({public_review_eligible:false,public_review_available:false,sessions:[]});
    if(path.endsWith("/review-materials"))return reply({version:0,expected_target_version:7,title:"",blocks:[],draft_relation_id:null,published_relation_id:null,has_unpublished_changes:false});
   return reply({items:[],total:0,page:1,page_size:100,version:0})
  }
  if(request.method()==="PUT"&&path.endsWith("/previous-review")){
   const body=request.postDataJSON(),operation=request.headers()["idempotency-key"];writes.push({body,operation});if(receipts.has(operation)){assert.deepEqual(body,receipts.get(operation).body);return reply(receipts.get(operation).result)}
   assert.equal(body.expected_version,state.version);state={version:state.version+1,selected_instance_id:body.selected_instance_id,selected:body.selected_instance_id?candidate:null};receipts.set(operation,{body,result:structuredClone(state)});
   if(lost){lost=false;return route.abort("failed")}return reply(state)
  }
  throw Error(`Unexpected selection write ${path}`)
 });
 try{
   await page.goto(`${origin}/activities/${sourceID}`);const picker=page.getByRole("combobox",{name:"往期精彩引用期次",exact:true});await picker.waitFor();assert.equal(await picker.getAttribute("data-selected-value"),"");assert.equal(await page.locator(".previous-review-images").count(),0);
   await page.getByRole("button",{name:"发布与场次",exact:true}).click();const materials=page.getByRole("region",{name:"本期资料",exact:true});await materials.getByRole("link",{name:"整理资料 / 查看回顾",exact:true}).waitFor();assert.equal(await page.getByRole("heading",{name:"公开回顾资源",exact:true}).count(),0);assert.equal(await materials.getByRole("link",{name:"整理资料 / 查看回顾",exact:true}).getAttribute("href"),`/past-activities/${sourceID}/resources`);
  await page.getByRole("button",{name:"编辑活动",exact:true}).click();await chooseActivityOption(page,"往期精彩引用期次",candidate.title);assert.equal(await page.locator(".previous-review-selector .previous-review-images>div").count(),3);
  const boxes=await page.locator(".previous-review-selector .previous-review-images>div").evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect();return{x:r.x,y:r.y,height:r.height}}));assert.ok(boxes[0].x<boxes[1].x&&boxes[1].x===boxes[2].x&&boxes[1].y<boxes[2].y&&boxes[0].height>boxes[1].height,"left large image and two stacked right images");
  await page.getByRole("button", {name: "保存往期精彩", exact: true}).click();
  await page.locator(".previous-review-selector p[role='alert']").waitFor();
  assert.equal(writes.length, 1);
  assert.equal(state.selected_instance_id, candidate.instance_id);
  await page.reload();
  await page.getByRole("button", {name: "重试原选择请求", exact: true}).click();
  await page.getByText("往期精彩选择已保存", {exact: true}).waitFor();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  available=false;state={...state,selected:{...candidate,available:false,images:[]}};await page.reload();await page.locator(".previous-review-selector").getByText("暂无活动资料",{exact:false}).waitFor();assert.equal(await page.locator(".previous-review-selector").getByRole("link",{name:"去新增资料"}).getAttribute("href"),`/past-activities/${candidate.instance_id}/resources`);
  await chooseActivityOption(page,"往期精彩引用期次","不引用往期精彩");await page.getByRole("button",{name:"保存往期精彩",exact:true}).click();await page.getByText("往期精彩选择已保存",{exact:true}).waitFor();assert.equal(writes.at(-1).body.selected_instance_id,null);assert.equal(state.selected_instance_id,null);assert.deepEqual(errors,[]);
  console.log("PASS browser: no automatic binding, manual first-three preview, exact selection retry, unavailable source helper and clear reference");
 }finally{await context.close()}
}

async function verifySessionCancellation(browser, origin) {
  const context = await newIsolatedOperatorContext(browser, origin, { serviceWorkers: "block" });
  const page = await context.newPage();
  const current = {
    ...source,
    instance: { ...source.instance, status: "published" },
    sessions: source.sessions.map((item) => ({ ...item, status: "published" })),
  };
  const writes = [],
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1/xiangwan", "");
    const reply = (data) => route.fulfill({ json: envelope(data) });
    if (request.method() === "GET" && path.endsWith("/activity-types")) return reply({items: [{code:"course",name:"课程",version:1,series_count:0,reference_count:0}]});
    if (request.method()==="GET" && path.endsWith("/review-candidates"))return reply({items:[]});
    if (request.method()==="GET" && path.endsWith("/previous-review"))return reply({version:0,selected_instance_id:null,selected:null});
    if (request.method() === "GET") {
      if(path.endsWith("/presentation-roles")) return route.fulfill({json:{code:0,message:"ok",data:{items:[["leader","本场领队"],["host","主持人"],["speaker","分享嘉宾"],["invited_guest","特邀嘉宾"],["partner","协办伙伴"],["other","其他"]].map(([code,name])=>({code,name,active:true,version:0,reference_count:0}))}}});
      if(path.endsWith("/questionnaire-settings")||path.endsWith("/questionnaire-default"))return reply({version:0,series_version:0,enabled:false,scope:"series",questionnaire:{configured:false,fields:[]}});
      if(path==="/admin/questionnaire-templates")return reply({items:[],total:0,page:1,page_size:100});

      if (path === "/admin/auth/status")
        return reply({
          enabled: true,
          authenticated: true,
          principal_id: uuid(99),
          grants: [{ capability: "super_admin", scope_type: "tenant" }],
        });
      if (path === "/public-policies") return reply({ published_versions: [] });
      if (path === `/admin/instances/${sourceID}`) return reply(current);
      if (path.endsWith("/review-status"))
        return reply({
          instance_id: sourceID,
          instance_status: "published",
          public_review_eligible: false,
          public_review_available: false,
          instance_review_document_count: 0,
          public_session_resource_count: 0,
          sessions: [],
        });
      if (path.endsWith("/roles") || path === "/admin/people")
        return reply({ items: [], total: 0, page: 1, page_size: 100 });
    }
    if (request.method() === "POST" && path.includes(`/sessions/${uuid(4)}/cancellation`)) {
      const body = request.postDataJSON(),
        operation = request.headers()["idempotency-key"];
      assert.match(operation, operationPattern);
      writes.push({ path, body, operation });
      if (path.endsWith("/cancellation-previews"))
        return reply({
          id: uuid(70),
          session_id: uuid(4),
          expected_session_version: 1,
          cancelled_registration_count: 2,
          pending_order_count: 1,
          unknown_payment_count: 1,
          requested_refund_cents: 8800,
          coupon_adjustment_count: 0,
          expires_at: "2099-01-01T00:00:00Z",
        });
      assert.deepEqual(body, {
        preview_id: uuid(70),
        expected_session_version: 1,
        reason: "场地调整",
      });
      current.sessions[0] = { ...current.sessions[0], status: "cancelled", version: 2 };
      if (writes.length === 2) return route.abort("failed");
      assert.deepEqual(writes[2], writes[1]);
      return reply({
        session: current.sessions[0],
        receipt_id: uuid(71),
        cancelled_at: "2026-10-02T04:00:00Z",
      });
    }
    return route.fulfill({ status: 404, json: { code: 1, message: "Unexpected fixture request" } });
  });
  try {
    await page.goto(`${origin}/activities/${sourceID}?mode=manage`);
    await page.getByRole("button", { name: "取消本场次", exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    const reason = dialog.getByRole("textbox", { name: "原因", exact: true });
    await reason.waitFor();
    assert.equal(await reason.evaluate((node) => node === document.activeElement), true);
    await dialog.getByRole("button", { name: "继续", exact: true }).click();
    assert.equal(writes.length, 0);
    await reason.fill("   ");
    await dialog.getByRole("button", { name: "继续", exact: true }).click();
    assert.equal(await reason.evaluate((node) => node.validationMessage), "请填写原因");
    assert.equal(writes.length, 0);
    await reason.fill(" 场地调整 ");
    await dialog.getByRole("button", { name: "继续", exact: true }).click();
    const confirmation = page.getByRole("dialog", { name: "确认取消本场次" });
    const keepSession = confirmation.getByRole("button", { name: "暂不操作", exact: true });
    await keepSession.waitFor();
    assert.equal(await keepSession.evaluate((node) => node === document.activeElement), true);
    await confirmation.getByRole("button", { name: "确认取消场次", exact: true }).click();
    await page.getByText(/再次操作将沿用原请求/).waitFor();
    await page.reload();
    await page.getByRole("button", { name: "核对取消结果", exact: true }).click();
    await page.getByRole("dialog", { name: "确认取消本场次" }).getByRole("button", { name: "确认取消场次", exact: true }).click();
    await page.getByText(/本场次已取消，请按报名名单/).waitFor();
    assert.equal(writes.length, 3);
    assert.equal(current.instance.status, "published");
    assert.deepEqual(
      current.sessions.slice(1).map((item) => item.status),
      ["published", "published"],
    );
    assert.equal(
      await page.evaluate(
        (key) => sessionStorage.getItem(key),
        `xiangwan-admin:session-cancellation:${uuid(4)}:v1`,
      ),
      null,
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS browser: required Session reason, exact preview, lost receipt reload recovery and unchanged sibling Sessions",
    );
  } finally {
    await context.close();
  }
}

async function verifyInstanceCancellation(browser, origin, width, storageBlocked = false, expiredReplay = false) {
  const context = await newIsolatedOperatorContext(browser, origin, { serviceWorkers: "block", viewport: { width, height: 760 } });
  const page = await context.newPage();
  const current = { ...source, instance: { ...source.instance, status: "published" }, sessions: source.sessions.map(item => ({ ...item, status: "published" })) };
  const writes = [], errors = [];
  let finalAttempts = 0;
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", dialog => dialog.accept());
  if (storageBlocked) await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith("xiangwan-admin:activity-cancellation:")) throw new Error("storage unavailable");
      return original.call(this, key, value);
    };
  });
  await context.route("**/api/v1/xiangwan/**", async route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace("/api/v1/xiangwan", "");
    const reply = data => route.fulfill({ json: envelope(data) });
    if (request.method() === "GET") {
      if(path.endsWith("/presentation-roles")) return route.fulfill({json:{code:0,message:"ok",data:{items:[["leader","本场领队"],["host","主持人"],["speaker","分享嘉宾"],["invited_guest","特邀嘉宾"],["partner","协办伙伴"],["other","其他"]].map(([code,name])=>({code,name,active:true,version:0,reference_count:0}))}}});
      if (path === "/admin/auth/status") return reply({ enabled: true, authenticated: true, principal_id: isolatedOperatorID, grants: [{ capability: "super_admin", scope_type: "tenant" }] });
      if (path === `/admin/instances/${sourceID}`) return reply(current);
      if (path.endsWith("/activity-types")) return reply({ items: [{ code: "custom", name: "活动", version: 1 }] });
      if (path.endsWith("/previous-review")) return reply({ version: 0, selected_instance_id: null, selected: null });
      if (path.endsWith("/questionnaire-settings") || path.endsWith("/questionnaire-default")) return reply({ version: 0, enabled: false, scope: "series", questionnaire: { configured: false, fields: [] } });
      if (path.endsWith("/review-status")) return reply({ instance_id: sourceID, instance_status: current.instance.status, public_review_eligible: false, public_review_available: false, sessions: [] });
      if (path === "/public-policies") return reply({ published_versions: [] });
      return reply({ items: [], total: 0, page: 1, page_size: 100 });
    }
    if (request.method() === "POST" && path.includes(`/instances/${sourceID}/cancellation`)) {
      const body = request.postDataJSON(), operation = request.headers()["idempotency-key"];
      assert.match(operation, operationPattern);
      writes.push({ path, body, operation });
      if (path.endsWith("/cancellation-previews")) return reply({ id: uuid(72), instance_id: sourceID, expected_instance_version: 7, cancelled_registration_count: 2, requested_refund_cents: 8800, coupon_adjustment_count: 1 });
      assert.deepEqual(body, { preview_id: uuid(72), expected_instance_version: 7, reason: "活动安排调整" });
      finalAttempts++;
      current.instance = { ...current.instance, status: "cancelled", version: 8 };
      current.sessions = current.sessions.map(item => ({ ...item, status: "cancelled" }));
      if (finalAttempts === 1) return route.abort("failed");
      if (expiredReplay && finalAttempts === 2) return route.fulfill({ status: 401, json: { code: 1, message: "登录已过期" } });
      assert.deepEqual(writes.at(-1), writes.at(-2), "replay must preserve operation, reason and original version");
      return reply({ instance: current.instance, receipt_id: uuid(73), cancelled_at: "2026-10-08T04:00:00Z", resulting_instance_version: 8 });
    }
    return route.fulfill({ status: 404, json: { code: 1, message: "Unexpected fixture request" } });
  });
  const visibleInsideDialog = async label => {
    const dialog = page.getByRole("dialog");
    const button = dialog.getByRole("button", { name: label, exact: true });
    await button.scrollIntoViewIfNeeded();
    const [frame, box] = await Promise.all([dialog.boundingBox(), button.boundingBox()]);
    assert.ok(frame && box && box.x >= frame.x && box.x + box.width <= frame.x + frame.width + 1 && box.y >= frame.y && box.y + box.height <= frame.y + frame.height + 1 && box.y + box.height <= 760, "confirmation action must stay inside the visible dialog");
    if (label === "确认下架") await page.screenshot({ path: fileURLToPath(new URL(`../../../.plan/xiangwan-admin-crud/cancellation-confirm-${width}.png`, import.meta.url)) });
    await button.click();
  };
  try {
    await page.goto(`${origin}/activities/${sourceID}?mode=manage`);
    await page.getByRole("button", { name: "下架活动", exact: true }).click();
    await visibleInsideDialog("继续");
    if (storageBlocked) {
      await page.getByText(/浏览器无法保存下架核对记录/).waitFor();
      assert.equal(writes.length, 0, "storage failure must not dispatch a preview or cancellation");
      assert.equal(current.instance.status, "published");
    } else {
      await page.getByRole("dialog", { name: "确认下架活动" }).waitFor();
      await page.getByRole("dialog").getByRole("button", { name: "暂不操作", exact: true }).click();
      assert.equal(writes.length, 1);
      assert.equal(current.instance.status, "published");
      assert.equal(await page.evaluate(id => sessionStorage.getItem(`xiangwan-admin:activity-cancellation:${id}:v1`), sourceID), null);
      await page.getByRole("button", { name: "下架活动", exact: true }).click();
      await visibleInsideDialog("继续");
      await visibleInsideDialog("确认下架");
      await page.getByRole("button", { name: "核对下架结果", exact: true }).waitFor();
      await page.reload();
      await page.getByRole("button", { name: "核对下架结果", exact: true }).click();
      assert.notEqual(await page.locator(".editor-form > .editor-fieldset").getAttribute("disabled"), null);
      await visibleInsideDialog("核对原下架请求");
      if (expiredReplay) {
        await page.getByRole("button", { name: "核对下架结果", exact: true }).waitFor();
        assert.ok(await page.evaluate(id => sessionStorage.getItem(`xiangwan-admin:activity-cancellation:${id}:v1`), sourceID), "expired auth cannot settle an earlier unknown cancellation");
        await page.getByRole("button", { name: "核对下架结果", exact: true }).click();
        await visibleInsideDialog("核对原下架请求");
      }
      await page.getByText(/活动已下架，报名/).waitFor();
      assert.equal(finalAttempts, expiredReplay ? 3 : 2);
      assert.equal(writes.length, expiredReplay ? 5 : 4);
      assert.equal(await page.evaluate(id => sessionStorage.getItem(`xiangwan-admin:activity-cancellation:${id}:v1`), sourceID), null);
    }
    assert.deepEqual(errors, []);
    console.log(`PASS cancellation ${width}px: ${storageBlocked ? "storage fail closed" : "visible reason and final actions, decline no final write, cancelled-state reload original replay"}`);
  } finally { await context.close(); }
}


async function verifyActivityLifecycle(browser, origin) {
  const firstSession = source.sessions[0];
  const scenarios = [
    { kind: "complete", width: 320, trigger: "标记为已结束", title: "确认结束活动",
      confirm: "确认标记为已结束", retry: "核对结束结果", success: /^已标记为已结束/ },
    { kind: "archive-instance", width: 390, trigger: "归档本期", title: "确认归档本期",
      confirm: "确认归档本期", retry: "核对期次归档结果", success: /^本期已归档/ },
    { kind: "archive-session", width: 320, trigger: "归档场次", title: "确认归档场次",
      confirm: "确认归档场次", retry: `核对场次归档结果 ${firstSession.title}`, success: /^场次已归档/ },
  ];
  for (const scenario of scenarios) {
    const isCompletion = scenario.kind === "complete";
    const isSession = scenario.kind === "archive-session";
    const context = await newIsolatedOperatorContext(browser, origin, {
      viewport: { width: scenario.width, height: 760 }, serviceWorkers: "block",
    });
    const page = await context.newPage();
    const attempts = [], errors = [];
    let receipt, terminalReads = 0;
    const current = {
      ...source,
      instance: { ...source.instance, status: isCompletion ? "published" : "completed" },
      sessions: [{ ...firstSession }],
    };
    const targetId = isSession ? firstSession.id : sourceID;
    const checkpointKey = isCompletion ? `xiangwan-admin:activity-completion:${targetId}:v1`
      : `xiangwan-admin:archive:${isSession ? `session:${targetId}` : "instance"}:${targetId}:v1`;
    const actionPath = `/admin/${isSession ? "sessions" : "instances"}/${targetId}/${isCompletion ? "completion" : "archives"}`;
    const expectedVersion = isSession ? firstSession.version : source.instance.version;
    const expectedBody = isSession ? { expected_session_version: expectedVersion } : { expected_instance_version: expectedVersion };
    const checkpoint = () => page.evaluate((key) => sessionStorage.getItem(key), checkpointKey);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("dialog", async (dialog) => {
      if (dialog.type() === "beforeunload") await dialog.accept();
      else {
        errors.push(`Unexpected native lifecycle prompt: ${dialog.type()}`);
        await dialog.dismiss();
      }
    });
    await context.route("**/api/v1/xiangwan/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.replace("/api/v1/xiangwan", "");
      const reply = (data) => route.fulfill({ json: envelope(data) });
      if (request.method() === "GET") {
        if (path === "/admin/auth/status") return reply({ enabled: true, authenticated: true, principal_id: isolatedOperatorID, grants: [{ capability: "super_admin", scope_type: "tenant" }] });
        if (path === `/admin/instances/${sourceID}`) {
          if (receipt) terminalReads++;
          return reply(current);
        }
        if (path.endsWith("/activity-types")) return reply({ items: [{ code: "custom", name: "活动", version: 1 }] });
        if (path.endsWith("/previous-review")) return reply({ version: 0, selected_instance_id: null, selected: null });
        if (path.endsWith("/questionnaire-settings")) return reply({ version: 0, enabled: false, scope: "series", questionnaire: { configured: false, fields: [] } });
        if (path.endsWith("/review-status")) return reply({ instance_id: sourceID, instance_status: current.instance.status, public_review_eligible: false, sessions: [] });
        if (path === "/public-policies") return reply({ published_versions: [] });
        return reply({ items: [], total: 0, page: 1, page_size: 100 });
      }
      assert.equal(request.method(), "POST");
      assert.equal(path, actionPath);
      assert.equal(request.headers()["x-xiangwan-csrf-token"], "isolated-admin-csrf");
      const operation = request.headers()["idempotency-key"];
      assert.match(operation, operationPattern);
      assert.deepEqual(request.postDataJSON(), expectedBody);
      const attempt = { operation, body: request.postData() };
      attempts.push(attempt);
      if (attempts.length === 1) {
        receipt = { ...(isSession ? current.sessions[0] : current.instance),
          status: isCompletion ? "completed" : "archived", version: expectedVersion + 1 };
        if (isSession) current.sessions = [receipt];
        else if (isCompletion) current.instance = { ...receipt, status: "archived", version: receipt.version + 1 };
        else current.instance = receipt;
        return route.fulfill({ status: 503, json: { code: 503, message: "隔离夹具已提交，回执丢失" } });
      }
      assert.deepEqual(attempt, attempts[0]);
      if (attempts.length === 2) {
        const mismatched = isSession ? { ...receipt, instance_id: uuid(70) } : isCompletion
          ? { ...receipt, version: receipt.version + 1 } : { ...receipt, id: uuid(70) };
        return reply(mismatched);
      }
      return reply(receipt);
    });

    try {
      await page.goto(`${origin}/activities/${sourceID}?mode=manage`);
      const trigger = page.getByRole("button", { name: scenario.trigger, exact: true });
      const dialog = page.getByRole("dialog", { name: scenario.title, exact: true });
      await trigger.click();
      await dialog.getByRole("button", { name: "返回", exact: true }).click();
      assert.equal(attempts.length, 0);
      assert.equal(await checkpoint(), null);

      await page.evaluate(({ key, silent }) => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (name !== key) return set.call(this, name, value);
          Storage.prototype.setItem = set;
          if (!silent) throw new DOMException("storage blocked", "SecurityError");
        };
      }, { key: checkpointKey, silent: scenario.kind === "archive-instance" });
      await trigger.click();
      const confirm = dialog.getByRole("button", { name: scenario.confirm, exact: true });
      assert.equal(await confirm.evaluate((node) => node.tagName), "BUTTON");
      const bounds = await confirm.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= scenario.width + 1);
      await confirm.click();
      await dialog.getByRole("alert").getByText(/本次尚未提交/).waitFor();
      assert.equal(attempts.length, 0);
      assert.equal(await checkpoint(), null);

      await confirm.click();
      await dialog.getByRole("alert").getByText(/原请求已保留/).waitFor();
      const stored = await checkpoint();
      assert.ok(stored);
      const ownerRecord = JSON.parse(stored);
      assert.equal(ownerRecord.owner, isolatedOperatorID);
      assert.deepEqual(JSON.parse(ownerRecord.request), isCompletion
        ? { version: 1, operation: attempts[0].operation, expectedInstanceVersion: expectedVersion }
        : { version: 1, operation: attempts[0].operation, expectedVersion });
      await page.reload();
      const recover = page.getByRole("button", { name: scenario.retry, exact: true });
      await recover.waitFor();
      assert.ok(terminalReads > 0);
      assert.equal(await checkpoint(), stored);
      assert.equal(await page.getByText(scenario.success).count(), 0);
      assert.equal(attempts.length, 1);

      await recover.click();
      const replay = dialog.getByRole("button", { name: "核对原请求", exact: true });
      await replay.click();
      await dialog.getByRole("alert").getByText(/操作回执与原请求不匹配/).waitFor();
      assert.equal(await checkpoint(), stored);
      await replay.click();
      await page.getByText(scenario.success).waitFor();
      assert.equal(await checkpoint(), null);
      assert.equal(attempts.length, 3);
      if (isCompletion) await page.locator(".detail-hero").getByText("已归档", { exact: true }).waitFor();
      assert.deepEqual(errors, []);
      console.log(`PASS browser: ${scenario.kind} at ${scenario.width}px, cancel and storage fail closed, terminal reload, malformed receipt and exact replay`);
    } finally {
      await context.close();
    }
  }
}

async function verifyCheckinRevocation(browser, origin) {
  const context = await newIsolatedOperatorContext(browser, origin, { serviceWorkers: "block" });
  const page = await context.newPage();
  const registrationId = uuid(80),
    checkinId = uuid(81),
    writes = [],
    errors = [];
  let revoked = false;
  const detail = () => ({
    id: registrationId,
    series_id: seriesID,
    instance_id: sourceID,
    session_id: uuid(4),
    instance_title: "签到验证活动",
    session_title: "第一场",
    contact_name: "已脱敏",
    contact_phone: "****1234",
    participation_status: "confirmed",
    checkin_status: revoked ? "revoked" : "checked_in",
    checkin_id: checkinId,
    checked_in_at: "2026-10-02T04:00:00Z",
    instance_publication_version: 1,
    session_version: 1,
    privacy_policy_version: "test-v1",
  });
  const fact = () => ({
    checkin_id: checkinId,
    registration_id: registrationId,
    status: revoked ? "revoked" : "checked_in",
    version: revoked ? 2 : 1,
    checked_in_at: "2026-10-02T04:00:00Z",
    revocation_reason: revoked ? "误签纠正" : undefined,
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname.replace("/api/v1/xiangwan", "");
    const reply = (data) => route.fulfill({ json: envelope(data) });
    if (request.method() === "GET" && path.endsWith("/activity-types")) return reply({items: [{code:"course",name:"课程",version:1,series_count:0,reference_count:0}]});
    if (request.method()==="GET" && path.endsWith("/review-candidates"))return reply({items:[]});
    if (request.method()==="GET" && path.endsWith("/previous-review"))return reply({version:0,selected_instance_id:null,selected:null});
    if (request.method() === "GET") {
      if(path.endsWith("/presentation-roles")) return route.fulfill({json:{code:0,message:"ok",data:{items:[["leader","本场领队"],["host","主持人"],["speaker","分享嘉宾"],["invited_guest","特邀嘉宾"],["partner","协办伙伴"],["other","其他"]].map(([code,name])=>({code,name,active:true,version:0,reference_count:0}))}}});
      if(path.endsWith("/questionnaire-settings")||path.endsWith("/questionnaire-default"))return reply({version:0,series_version:0,enabled:false,scope:"series",questionnaire:{configured:false,fields:[]}});
      if(path==="/admin/questionnaire-templates")return reply({items:[],total:0,page:1,page_size:100});

      if (path === "/admin/auth/status")
        return reply({
          enabled: true,
          authenticated: true,
          principal_id: uuid(99),
          grants: [{ capability: "super_admin", scope_type: "tenant" }],
        });
      if (path === `/admin/registrations/${registrationId}`) return reply(detail());
      if (path === `/admin/registrations/${registrationId}/checkin`) return reply(fact());
    }
    if (
      request.method() === "POST" &&
      path === `/admin/registrations/${registrationId}/checkin-revocations`
    ) {
      const body = request.postDataJSON(),
        operation = request.headers()["idempotency-key"];
      assert.match(operation, operationPattern);
      assert.deepEqual(body, { checkin_id: checkinId, expected_version: 1, reason: "误签纠正" });
      writes.push({ path, body, operation });
      revoked = true;
      if (writes.length === 1) return route.abort("failed");
      assert.deepEqual(writes[1], writes[0]);
      return reply({ checkin: fact(), event_id: uuid(82), duplicate: true });
    }
    return route.fulfill({ status: 404, json: { code: 1, message: "Unexpected fixture request" } });
  });
  try {
    await page.goto(`${origin}/registrations/${registrationId}`);
    await page.getByRole("button", { name: "撤销签到", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "继续", exact: true }).click();
    assert.equal(writes.length, 0);
    await dialog.getByRole("textbox").fill("误签纠正");
    await dialog.getByRole("button", { name: "继续", exact: true }).click();
    const revocation = page.getByRole("dialog", { name: "确认撤销签到", exact: true });
    await revocation.getByText(/原因：误签纠正/).waitFor();
    assert.equal(writes.length, 0);
    await revocation.getByRole("button", { name: "确认撤销", exact: true }).click();
    await page.getByText(/再次操作将沿用原请求核对/).waitFor();
    await page.reload();
    await page.getByRole("button", { name: "核对撤销结果", exact: true }).click();
    await revocation.getByRole("button", { name: "核对原撤销请求", exact: true }).click();
    await page.getByText(/签到已撤销；原记录已保留/).waitFor();
    assert.equal(writes.length, 2);
    assert.equal(
      await page.evaluate(
        (key) => sessionStorage.getItem(key),
        `xiangwan-admin:checkin-revocation:${registrationId}:v1`,
      ),
      null,
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS browser: required Checkin reason, lost receipt reload, exact operation/version replay and authoritative revoked status",
    );
  } finally {
    await context.close();
  }
}

async function verifyPeopleBinding(browser, origin) {
  const context = await newIsolatedOperatorContext(browser, origin, { serviceWorkers: "block" });
  const page = await context.newPage(),
    writes = [],
    errors = [];
  const profileId = uuid(85),
    boundProfileId = uuid(86),
    bindingId = uuid(87),
    recovery = `xiangwan:people-binding:v1:${profileId}`;
  const firstReceipt = Promise.withResolvers();
  const lateReceipt = Promise.withResolvers();
  const lateRequest = Promise.withResolvers();
  const receipts = new Map();
  const revocations = [];
  const bindingRevocations = [];
  let bindingActive = true;
  let bindingReads = 0;
  let nextReceipt = "regular";
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/api/v1/xiangwan/admin/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname.replace("/api/v1/xiangwan/admin", "");
    const reply = (data) => route.fulfill({ json: envelope(data) });
    if (request.method() === "GET" && path.endsWith("/activity-types")) return reply({items: [{code:"course",name:"课程",version:1,series_count:0,reference_count:0}]});
    if (request.method()==="GET" && path.endsWith("/review-candidates"))return reply({items:[]});
    if (request.method()==="GET" && path.endsWith("/previous-review"))return reply({version:0,selected_instance_id:null,selected:null});
    if (path === "/users/search") {
      assert.equal(request.method(), "POST");
      assert.deepEqual(request.postDataJSON(), { query: "", page: 1, page_size: 20 });
      return reply({ items: [], page: 1, page_size: 20, total: 0 });
    }
    if (request.method() === "GET") {
      if(path.endsWith("/presentation-roles")) return route.fulfill({json:{code:0,message:"ok",data:{items:[["leader","本场领队"],["host","主持人"],["speaker","分享嘉宾"],["invited_guest","特邀嘉宾"],["partner","协办伙伴"],["other","其他"]].map(([code,name])=>({code,name,active:true,version:0,reference_count:0}))}}});
      if(path.endsWith("/questionnaire-settings")||path.endsWith("/questionnaire-default"))return reply({version:0,series_version:0,enabled:false,scope:"series",questionnaire:{configured:false,fields:[]}});
      if(path==="/admin/questionnaire-templates")return reply({items:[],total:0,page:1,page_size:100});

      if (path === "/auth/status")
        return reply({
          enabled: true,
          authenticated: true,
          principal_id: uuid(99),
          grants: [{ capability: "super_admin", scope_type: "tenant" }],
        });
      if (path === "/people")
        return reply({
          items: [
            {
              id: profileId,
              display_name: "本人绑定验证",
              headline: "人物",
              introduction: "公开简介",
              profile_status: "published",
              moderation_status: "approved",
              version: 2,
              has_active_binding: false,
              updated_at: "2026-10-02T00:00:00Z",
            },
            {
              id: boundProfileId, display_name: `可信账号撤销验证 ${"DisplayName".repeat(6)}`, headline: "人物",
              introduction: "另一人的公开简介", profile_status: "published", moderation_status: "approved",
              version: 4, has_active_binding: bindingActive, updated_at: "2026-10-02T00:00:00Z",
            },
          ],
          page: 1,
          page_size: 100,
          total: 2,
        });
      if (path === `/people/${boundProfileId}/binding`) {
        bindingReads += 1;
        assert.ok(bindingActive, "exact replay must not read a new active binding");
        return reply({ id: bindingId, people_profile_id: boundProfileId, status: "active", version: 3 });
      }
      if (path === "/instances") return reply({ items: [], page: 1, page_size: 100, total: 0 });
    }
    if (request.method() === "POST" && path === `/people/${boundProfileId}/binding-revocations`) {
      const operation = request.headers()["idempotency-key"];
      assert.match(operation, operationPattern);
      assert.deepEqual(request.postDataJSON(), { expected_version: 3, reason: "可信账号核对后撤销", binding_id: bindingId });
      bindingRevocations.push({ operation, body: request.postData() });
      if (bindingRevocations.length === 1) {
        bindingActive = false;
        return route.abort("failed");
      }
      return reply({ id: bindingId, people_profile_id: boundProfileId, status: "revoked", version: 4 });
    }
    if (request.method() === "POST" && path === `/people/${profileId}/binding-invitations`) {
      const operation = request.headers()["idempotency-key"],
        body = request.postDataJSON();
      assert.match(operation, operationPattern);
      assert.deepEqual(body, { expected_version: 2, reason: "核对本人" });
      writes.push({ path, operation, body });
      const mode = nextReceipt;
      nextReceipt = "regular";
      if (!receipts.has(operation)) {
        const duration = mode === "short" ? 4_000 : mode === "expired" ? -1_000 : 120_000;
        receipts.set(operation, {
          id: operation,
          people_profile_id: profileId,
          profile_version: 2,
          status: mode === "accepted" ? "accepted" : "pending",
          version: mode === "accepted" ? 2 : 1,
          expires_at: new Date(Date.now() + duration).toISOString(),
          code: operation + "." + "a".repeat(43),
        });
      }
      if (writes.length === 1) {
        await firstReceipt.promise;
        return route.abort("failed");
      }
      if (mode === "late") {
        lateRequest.resolve();
        await lateReceipt.promise;
      }
      const receipt = receipts.get(operation);
      return reply(mode === "wrong-code" ? { ...receipt, code: uuid(999) + "." + "a".repeat(43) } : receipt);
    }
    if (
      request.method() === "POST" &&
      path === `/people/${profileId}/binding-invitation-revocations`
    ) {
      const body = request.postDataJSON();
      assert.equal(body.binding_id, writes.at(-1).operation);
      const receipt = receipts.get(body.binding_id);
      assert.ok(receipt, "revocation targets the exact verified invitation");
      assert.equal(body.expected_version, 1);
      assert.equal(body.reason, "邀请取消");
      assert.match(request.headers()["idempotency-key"], operationPattern);
      revocations.push(body.binding_id);
      return reply({
        id: body.binding_id,
        people_profile_id: profileId,
        profile_version: 2,
        status: "revoked",
        version: 2,
        expires_at: receipt.expires_at,
      });
    }
    throw new Error(`Unexpected binding fixture ${path}`);
  });
  try {
    await page.setViewportSize({ width: 390, height: 770 });
    await page.goto(`${origin}/people`);
    const profileMode = page.getByRole("button", { name: "公开人物与权益角色", exact: true });
    const userMode = page.getByRole("button", { name: "用户管理", exact: true });
    const inviteRow = page.getByRole("row").filter({ hasText: "本人绑定验证" });
    const invite = inviteRow.getByRole("button", { name: "邀请本人绑定", exact: true });
    const retry = inviteRow.getByRole("button", { name: "核对绑定原操作", exact: true });
    const revoke = inviteRow.getByRole("button", { name: "撤销未使用邀请", exact: true });
    const input = page.getByRole("textbox", { name: "本人确认邀请码", exact: true });
    const dialog = page.getByRole("dialog");
    const reason = dialog.getByRole("textbox", { name: "原因", exact: true });
    const continueButton = dialog.getByRole("button", { name: "继续", exact: true });
    async function generate(mode) {
      nextReceipt = mode;
      await invite.click();
      await reason.fill("核对本人");
      await continueButton.click();
    }
    async function revokePending() {
      const operation = writes.at(-1).operation;
      await revoke.click();
      await reason.fill("邀请取消");
      await continueButton.click();
      await page.locator(".people-workspace").getByText("未使用邀请已撤销，原邀请码立即失效。", { exact: true }).waitFor();
      await invite.waitFor();
      assert.equal(revocations.at(-1), operation);
    }
    await profileMode.click();
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 770 });
      await invite.focus();
      await invite.press("Enter");
      await reason.waitFor();
      assert.equal(await reason.evaluate((element) => document.activeElement === element), true);
      for (const action of await dialog.getByRole("button").all()) {
        const box = await action.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1);
      }
      if (process.env.XIANGWAN_VERIFY_ARTIFACTS)
        await dialog.screenshot({ path: process.env.XIANGWAN_VERIFY_ARTIFACTS + `people-invite-dialog-${width}.png` });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await invite.evaluate((element) => document.activeElement === element), true);
    }
    await invite.click();
    await continueButton.click();
    assert.equal(writes.length, 0);
    await reason.fill("核对本人");
    const sent = page.waitForRequest((request) =>
      request.method() === "POST" && request.url().endsWith(`/people/${profileId}/binding-invitations`),
    );
    await continueButton.click();
    await sent;
    await userMode.click();
    await page.getByText("当前操作仍在处理中，请稍后切换分区。", { exact: true }).waitFor();
    assert.equal(await profileMode.getAttribute("aria-current"), "page");
    firstReceipt.resolve();
    await page.getByText(/再次操作将沿用原请求核对/).waitFor();
    const saved = await page.evaluate((key) => sessionStorage.getItem(key), recovery);
    assert.ok(saved);
    assert.equal(JSON.parse(saved).code, undefined);
    const leave = page.getByRole("dialog", { name: "原操作待核对", exact: true });
    await userMode.click();
    await leave.getByRole("button", { name: "继续核对", exact: true }).click();
    await leave.waitFor({ state: "detached" });
    assert.equal(await userMode.evaluate((button) => document.activeElement === button), true);
    await userMode.click();
    await leave.getByRole("button", { name: "保留原请求并切换", exact: true }).click();
    await page.getByRole("heading", { name: "用户管理", exact: true, level: 2 }).waitFor();
    assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), recovery), saved);
    await page.reload();
    await profileMode.click();
    await retry.click();
    assert.match(await dialog.innerText(), /原操作原因\s+核对本人/);
    assert.equal(await reason.count(), 0);
    await dialog.getByRole("button", { name: "按原请求重试", exact: true }).click();
    await input.waitFor();
    assert.equal(await input.inputValue(), writes[0].operation + "." + "a".repeat(43));
    assert.deepEqual(writes[1], writes[0]);
    assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), recovery), null);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 770 });
      const box = await input.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.XIANGWAN_VERIFY_ARTIFACTS)
        await page.locator(".people-profile-page td.people-binding-cell").filter({ has: input }).screenshot({
          path: process.env.XIANGWAN_VERIFY_ARTIFACTS + `people-binding-${width}.png`,
        });
    }
    const copy = page.getByRole("button", { name: "复制邀请码", exact: true });
    const manual = page.getByText("无法自动复制，请手动选择邀请码复制。", { exact: true });
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }));
    await copy.click();
    await manual.waitFor();
    assert.equal(await input.evaluate((element) => {
      element.select();
      return element.readOnly && element.selectionEnd - element.selectionStart === element.value.length;
    }), true);
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText() { throw new DOMException("Clipboard denied", "NotAllowedError"); } },
    }));
    await copy.click();
    await manual.waitFor();
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText() { return new Promise((resolve) => { window.completePeopleCopy = resolve; }); } },
    }));
    await copy.click();
    await page.waitForFunction(() => typeof window.completePeopleCopy === "function");
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.completePeopleCopy();
    });
    await input.waitFor({ state: "detached" });
    assert.equal(await page.getByText(/邀请码已复制/).count(), 0);
    await revokePending();

    await generate("short");
    await input.waitFor();
    await page.getByText("邀请码已过期并收起，仍可撤销未使用邀请。", { exact: true }).waitFor();
    assert.equal(await input.count(), 0);
    await revokePending();
    await generate("expired");
    await page.getByText("邀请码已过期并收起，仍可撤销未使用邀请。", { exact: true }).waitFor();
    assert.equal(await input.count(), 0);
    await revokePending();
    await generate("accepted");
    await page.locator(".people-workspace").getByText("原邀请状态已核对，请查看当前绑定。", { exact: true }).waitFor();
    await invite.waitFor();
    assert.equal(await input.count(), 0);
    assert.equal(await revoke.count(), 0);

    await generate("wrong-code");
    await page.getByText(/邀请回执无法确认/).waitFor();
    assert.equal(await input.count(), 0);
    const invalidReceiptWrite = writes.at(-1);
    assert.ok(await page.evaluate((key) => sessionStorage.getItem(key), recovery));
    await retry.click();
    await dialog.getByRole("button", { name: "按原请求重试", exact: true }).click();
    await input.waitFor();
    assert.deepEqual(writes.at(-1), invalidReceiptWrite);
    await page.getByRole("button", { name: "关闭显示", exact: true }).click();
    await input.waitFor({ state: "detached" });
    await revokePending();

    await generate("late");
    await lateRequest.promise;
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    lateReceipt.resolve();
    await page.getByText("邀请码已收起。需要时可重新生成邀请。", { exact: true }).waitFor();
    assert.equal(await input.count(), 0);
    await revokePending();
    const boundRow = page.getByRole("row").filter({ hasText: "可信账号撤销验证" });
    await page.setViewportSize({ width: 320, height: 770 });
    await boundRow.getByRole("button", { name: "撤销账号绑定", exact: true }).click();
    assert.ok(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1));
    const close = await dialog.getByRole("button", { name: /^关闭撤销/ }).boundingBox();
    assert.ok(close && close.x >= 0 && close.x + close.width <= 321);
    await reason.fill("可信账号核对后撤销");
    await continueButton.click();
    await boundRow.getByText(/再次操作将沿用原请求核对/).waitFor();
    await page.reload();
    await profileMode.click();
    await boundRow.getByRole("button", { name: "核对绑定原操作", exact: true }).click();
    await dialog.getByRole("button", { name: "按原请求重试", exact: true }).click();
    await page.locator(".people-workspace").getByText("账号绑定已撤销，历史事实已保留。", { exact: true }).waitFor();
    assert.equal(bindingReads, 1);
    assert.deepEqual(bindingRevocations, [bindingRevocations[0], bindingRevocations[0]]);
    assert.equal(await page.evaluate((id) => sessionStorage.getItem(`xiangwan:people-binding:v1:${id}`), boundProfileId), null);
    assert.deepEqual(errors, []);
    console.log(
      "PASS browser: People binding modal keyboard and 320/390px, exact invite and active-binding replay/revocation, manual Clipboard, expiry, invalid receipt and pagehide fencing",
    );
  } finally {
    firstReceipt.resolve();
    lateReceipt.resolve();
    await context.close();
  }
}

async function verifyHostApplications(browser, origin) {
  const context = await newIsolatedOperatorContext(browser, origin, { serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [], writes = [], listReads = [];
  const id = uuid(88), originalOwner = uuid(89), secondPageID = uuid(91);
  const key = "xiangwan:host-operation:v1";
  const checkpoint = () => page.evaluate((name) => sessionStorage.getItem(name), key);
  let owner = originalOwner, ruleReads = 0, applicationStatus = "pending";
  let listUnavailable = false, rulesUnavailable = false, detailUnavailable = false;
  let detailGate, secondPageGate, paginate = false, lastPending = true, ruleReceipt;
  let rules = {
    version: 0, application_cycle: "", policy_version: "", requirements: "",
    benefits: "", enabled: false,
  };
  const item = (itemID = id, status = applicationStatus) => ({
    id: itemID,
    application_cycle: "cycle-v1",
    policy_version: "host-v1",
    status,
    version: status === "pending" ? 1 : 2,
    submitted_at: "2026-10-02T00:00:00Z",
    updated_at: "2026-10-02T00:00:00Z",
  });

  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/api/v1/xiangwan/admin/**", async (route) => {
    const request = route.request(), url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/xiangwan/admin", "");
    const reply = (data) => route.fulfill({ json: envelope(data) });
    const fail = (status, code, message) => route.fulfill({ status, json: { code, message } });
    if (request.method() === "GET") {
      if (path === "/auth/status") return reply({
        enabled: true, authenticated: true, principal_id: owner,
        grants: [{ capability: "super_admin", scope_type: "tenant" }],
      });
      if (path === "/host-rules") {
        ruleReads++;
        if (rulesUnavailable) return fail(503, 30601, "规则暂时无法读取");
        return reply(rules);
      }
      if (path === "/host-applications") {
        const filter = url.searchParams.get("status"), number = Number(url.searchParams.get("page"));
        const size = Number(url.searchParams.get("page_size"));
        listReads.push({ status: filter, page: number, page_size: size });
        assert.equal(size, 20);
        if (listUnavailable) return fail(503, 30601, "申请列表暂时无法读取");
        if (paginate && filter === "pending") {
          if (number === 2 && secondPageGate) {
            await secondPageGate.promise;
            return fail(503, 30601, "第二页暂时无法读取");
          }
          const items = number === 1
            ? Array.from({ length: 20 }, (_, index) => item(uuid(200 + index), "pending"))
            : lastPending && number === 2 ? [item(secondPageID, "pending")] : [];
          return reply({ items, page: number, page_size: size, total: lastPending ? 21 : 20 });
        }
        const visible = !filter || filter === applicationStatus ? [item()] : [];
        return reply({ items: number === 1 ? visible : [], page: number, page_size: size, total: visible.length });
      }
      if ([`/host-applications/${id}`, `/host-applications/${secondPageID}`].includes(path)) {
        assert.equal(url.searchParams.get("purpose"), "host_application_review");
        if (detailUnavailable) return fail(503, 30601, "申请详情暂时无法读取");
        if (detailGate) await detailGate.promise;
        const current = path.endsWith(id) ? item() : item(secondPageID, "pending");
        return reply({
          ...current, personal_introduction: "申请原文", relevant_experience: "经验原文",
          availability: "周末", contact_method: "private-review-contact",
        });
      }
    }
    if (request.method() === "POST") {
      const operation = request.headers()["idempotency-key"], body = request.postDataJSON();
      assert.match(operation, operationPattern);
      writes.push({ path, operation, body, raw: request.postData() });
      const same = writes.filter((write) => write.path === path);
      if (path === "/host-rules") {
        assert.equal(body.expected_version, 0);
        if (same.length === 1) {
          ruleReceipt = { ...body, version: 1 };
          rules = ruleReceipt;
          return route.abort("failed");
        }
        assert.deepEqual(same.at(-1), same[0]);
        if (same.length === 2) return fail(400, 10001, "规则安全检查要求重新确认");
        if (same.length === 3) return fail(409, 30605, "运行代际暂不可用");
        if (same.length === 4) return reply({ ...ruleReceipt, benefits: "错误的回执内容" });
        return reply(ruleReceipt);
      }
      if (path === `/host-applications/${id}/reviews`) {
        assert.deepEqual(body, { expected_version: 1, decision: "approved", comment: "经审核通过" });
        applicationStatus = "approved";
        if (same.length === 1) return route.abort("failed");
        assert.deepEqual(same.at(-1), same[0]);
        if (same.length === 2) return reply({ ...item(), id: "" });
        return reply(item());
      }
      if (path === `/host-applications/${secondPageID}/reviews`) {
        assert.deepEqual(body, { expected_version: 1, decision: "approved", comment: "核对本页最后一份申请" });
        lastPending = false;
        return reply(item(secondPageID, "approved"));
      }
    }
    throw new Error(`Unexpected host fixture ${path}`);
  });

  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByRole("textbox", { name, exact: true });
  const check = page.getByRole("checkbox", { name: "开放申请", exact: true });
  const footer = page.locator(".pagination-row > span");
  const retry = button("重试原操作");
  const retryReady = page.getByRole("button", { name: "重试原操作", exact: true, disabled: false });
  const openRules = () => button("展开主理人规则").press("Enter");
  const reviewButton = button("审核申请");
  const reviewDrawer = () => page.getByRole("dialog", { name: "申请详情", exact: true });
  const chooseStatus = (name) => chooseActivityOption(page, "审核状态", name);
  const confirm = (title, action) => page.getByRole("dialog", { name: title, exact: true })
    .getByRole("button", { name: action, exact: true }).click();

  try {
    await page.goto(`${origin}/host-applications`);
    await page.setViewportSize({ width: 320, height: 700 });
    await reviewButton.waitFor();
    assert.deepEqual(listReads[0], { status: "pending", page: 1, page_size: 20 });
    assert.equal(await button("展开主理人规则").getAttribute("aria-expanded"), "false");
    assert.equal(await field("申请要求").count(), 0);
    assert.ok((await footer.boundingBox()).y < (await reviewButton.boundingBox()).y);
    if (process.env.XIANGWAN_VERIFY_ARTIFACTS)
      await page.screenshot({ path: process.env.XIANGWAN_VERIFY_ARTIFACTS + "host-queue-320.png" });
    const firstAction = await reviewButton.boundingBox();
    assert.ok(firstAction.y + firstAction.height <= 700, `Host first action must fit the 320px queue: ${JSON.stringify(firstAction)}`);
    await openRules();
    await button("保存规则版本").click();
    assert.equal(await page.getByRole("dialog").count(), 0);
    await field("申请周期").fill("cycle/v1");
    await field("规则版本").fill("host-v1");
    await field("申请要求").fill("客户申请要求");
    await field("可获支持").fill("客户支持说明");
    await field("发布原因").fill("客户确认规则");
    await page.locator("label.t-checkbox").getByText("开放申请", { exact: true }).click();
    assert.equal(await check.isChecked(), true);
    await button("保存规则版本").click();
    assert.equal(await field("申请周期").evaluate((input) => input.validity.patternMismatch), true);
    assert.equal(await page.getByRole("dialog").count(), 0);
    await field("申请周期").fill("cycle-v1");
    const originalRuleReads = ruleReads;
    await button("收起主理人规则").press("Space");
    assert.equal(await field("发布原因").count(), 0);
    await chooseStatus("已通过");
    await page.getByText("当前筛选没有申请。", { exact: true }).waitFor();
    await chooseStatus("待审核");
    await reviewButton.waitFor();
    await openRules();
    assert.equal(ruleReads, originalRuleReads);
    assert.equal(await field("规则版本").inputValue(), "host-v1");
    assert.equal(await field("申请要求").inputValue(), "客户申请要求");
    assert.equal(await field("发布原因").inputValue(), "客户确认规则");
    assert.equal(writes.length, 0);
    await button("重读规则").click();
    await confirm("确认重读规则", "取消");
    assert.equal(await field("发布原因").inputValue(), "客户确认规则");

    await button("保存规则版本").click();
    await confirm("确认发布规则", "确认发布");
    await retryReady.waitFor();
    const savedRule = await checkpoint();
    assert.equal(JSON.parse(savedRule).owner, originalOwner);
    owner = uuid(90);
    await page.reload();
    await page.getByText(/原操作恢复记录无法核对/).waitFor();
    assert.equal(await button("保存规则版本").count(), 0);
    assert.equal(await checkpoint(), savedRule);
    assert.equal(writes.length, 1);
    owner = originalOwner;
    rules = { ...ruleReceipt, version: 2, policy_version: "host-v2", requirements: "目前生效的新版要求" };
    listUnavailable = true;
    await page.reload();
    await page.getByText("申请列表读取失败，请重试。", { exact: true }).waitFor();
    await page.getByText(/当前版本 2/).waitFor();
    assert.equal(await field("规则版本").count(), 0);
    assert.ok((await retry.boundingBox()).y < (await footer.boundingBox()).y);
    for (const message of ["规则安全检查要求重新确认", "运行代际暂不可用", "操作回执与原请求不匹配，请重试核对。"]) {
      await retry.click();
      await page.getByText(message, { exact: true }).waitFor();
      assert.equal(await checkpoint(), savedRule);
    }
    rulesUnavailable = true;
    await retry.click();
    await page.getByText("规则版本已保存", { exact: true }).waitFor();
    await openRules();
    await page.getByText("规则暂时无法读取", { exact: true }).waitFor();
    assert.equal(await field("规则版本").inputValue(), "host-v2");
    assert.equal(await checkpoint(), null);
    rulesUnavailable = false;
    await button("重读规则").click();
    await page.getByText("规则暂时无法读取", { exact: true }).waitFor({ state: "hidden" });
    assert.equal(await field("规则版本").inputValue(), "host-v2");
    listUnavailable = false;
    await button("重试读取申请").click();
    await reviewButton.waitFor();

    const held = Promise.withResolvers();
    detailGate = held;
    try {
      const request = page.waitForRequest((request) =>
        new URL(request.url()).pathname.endsWith(`/host-applications/${id}`));
      await reviewButton.press("Enter");
      await request;
      await page.getByText("正在读取申请详情…", { exact: true }).waitFor();
      await reviewDrawer().waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.closest("dialog")?.open), true);
      await page.keyboard.press("Escape");
      await reviewDrawer().waitFor({ state: "hidden" });
      assert.equal(await reviewButton.evaluate((rowAction) => rowAction === document.activeElement), true);
      await chooseStatus("已通过");
      await page.getByText("当前筛选没有申请。", { exact: true }).waitFor();
      assert.equal(await reviewDrawer().count(), 0);
      held.resolve();
      assert.equal(await page.getByText("private-review-contact", { exact: true }).count(), 0);
    } finally {
      held.resolve();
      detailGate = null;
    }
    await chooseStatus("待审核");
    detailUnavailable = true;
    await reviewButton.click();
    await page.getByText("申请详情暂时无法读取", { exact: true }).waitFor();
    detailUnavailable = false;
    await button("重试读取详情").click();
    await page.getByText("private-review-contact", { exact: true }).waitFor();
    assert.ok(await reviewDrawer().evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1));
    if (process.env.XIANGWAN_VERIFY_ARTIFACTS)
      await page.screenshot({ path: process.env.XIANGWAN_VERIFY_ARTIFACTS + "host-review-320.png" });
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    await reviewDrawer().waitFor({ state: "hidden" });
    assert.equal(await page.getByText("private-review-contact", { exact: true }).count(), 0);
    await reviewButton.click();
    await page.getByText("private-review-contact", { exact: true }).waitFor();
    await button("通过申请").click();
    assert.equal(writes.length, 5);
    await field("审核意见").fill("经审核通过");
    await button("通过申请").click();
    assert.equal(await page.getByRole("dialog").count(), 1);
    await confirm("确认审核结果", "确认审核");
    await retryReady.waitFor();
    assert.equal(await page.getByText("private-review-contact", { exact: true }).count(), 0);
    const savedReview = await checkpoint();
    assert.ok(savedReview);
    assert.ok(!savedReview.includes("private-review-contact") && !savedReview.includes("申请原文"));
    await page.reload();
    await retry.click();
    await page.getByText("操作回执与原请求不匹配，请重试核对。", { exact: true }).waitFor();
    assert.equal(await checkpoint(), savedReview);
    await retry.click();
    await page.getByText("审核结果已保存", { exact: true }).waitFor();
    assert.equal(await checkpoint(), null);

    paginate = true;
    await button("刷新申请").click();
    await page.getByText("共 21 份 · 第 1 / 2 页", { exact: true }).waitFor();
    const holdPage = Promise.withResolvers();
    secondPageGate = holdPage;
    try {
      await button("下一页").click();
      await page.getByText("正在读取申请…", { exact: true }).waitFor();
      assert.equal(await footer.innerText(), "第 2 页");
      assert.equal(await reviewButton.count(), 0);
      holdPage.resolve();
      await page.getByText("申请列表读取失败，请重试。", { exact: true }).waitFor();
      assert.equal(await footer.innerText(), "第 2 页");
    } finally {
      holdPage.resolve();
      secondPageGate = null;
    }
    await button("重试读取申请").click();
    await page.getByText("共 21 份 · 第 2 / 2 页", { exact: true }).waitFor();
    assert.deepEqual(listReads.at(-1), { status: "pending", page: 2, page_size: 20 });
    for (const width of [320, 390, 760]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    await page.setViewportSize({ width: 390, height: 800 });
    if (process.env.XIANGWAN_VERIFY_ARTIFACTS) {
      await page.evaluate(() => scrollTo(0, 0));
      await page.screenshot({ path: process.env.XIANGWAN_VERIFY_ARTIFACTS + "host-rules-390.png", fullPage: true });
    }
    await reviewButton.click();
    await field("审核意见").fill("核对本页最后一份申请");
    await button("通过申请").click();
    await page.getByRole("dialog", { name: "确认审核结果", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await reviewDrawer().waitFor();
    assert.equal(await field("审核意见").inputValue(), "核对本页最后一份申请");
    const beforeCap = listReads.length;
    await button("通过申请").click();
    await confirm("确认审核结果", "确认审核");
    await page.getByText("共 20 份 · 第 1 / 1 页", { exact: true }).waitFor();
    assert.deepEqual(listReads.slice(beforeCap), [2, 1].map((page) => ({ status: "pending", page, page_size: 20 })));
    assert.deepEqual(errors, []);
    console.log("PASS browser: independent Host reads and rule receipt v1 recover alongside v2 through ambiguous responses");
    console.log("PASS browser: scoped private review reads, exact receipt checks and same-page mobile retry with page cap");
  } finally {
    await context.close();
  }
}

try {
  const started = await startServer();
  server = started.server;
  browser = await chromium.launch({
    headless: true,
    ...(process.env.XIANGWAN_BROWSER_EXECUTABLE
      ? { executablePath: process.env.XIANGWAN_BROWSER_EXECUTABLE }
      : {}),
  });
  const flow = process.env.XIANGWAN_VERIFY_FLOW;
  if (flow === "people") {
    await verifyPeople(browser, started.origin);
    await verifyPeopleBinding(browser, started.origin);
  } else {
    if (flow !== "cancellation") {
      await verifyCopy(browser, started.origin, false);
      await verifyCopy(browser, started.origin, true);
      await verifyCorrection(browser, started.origin, false);
      await verifyCorrection(browser, started.origin, true);
      await verifyIndependentCouponReviewer(browser, started.origin);
      await verifyPeople(browser, started.origin);
      await verifyBrand(browser, started.origin);
      await verifyReviewEditor(browser, started.origin);
      await verifyPreviousReview(browser, started.origin);
    }
    await verifyInstanceCancellation(browser, started.origin, 390);
    await verifyInstanceCancellation(browser, started.origin, 1280);
    await verifyInstanceCancellation(browser, started.origin, 390, true);
    await verifyInstanceCancellation(browser, started.origin, 390, false, true);
    await verifySessionCancellation(browser, started.origin);
    if (flow !== "cancellation") {
      await verifyActivityLifecycle(browser, started.origin);
      await verifyCheckinRevocation(browser, started.origin);
      await verifyPeopleBinding(browser, started.origin);
      await verifyHostApplications(browser, started.origin);
    }
  }
} finally {
  if (browser) await browser.close();
  if (server) {
    const exited = new Promise((resolve) => server.once("exit", resolve));
    server.kill();
    await exited;
  }
}
