// Isolated browser contracts for the first admin editor acceptance unit.
import assert from "node:assert/strict";
import { chooseActivityOption, newIsolatedOperatorContext, isolatedOperatorID } from "./isolated-operator-session.mjs";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import net from "node:net";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.XIANGWAN_PLAYWRIGHT_MODULE || "playwright");
const appDirectory = fileURLToPath(new URL("../", import.meta.url));
const artifacts = process.env.XIANGWAN_BROWSER_ARTIFACTS || fileURLToPath(new URL("../../../.plan/xiangwan-admin-crud/", import.meta.url));
const uuid = (n) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const seriesID = uuid(1), instanceID = uuid(2), sessionID = uuid(3);
const envelope = (data) => ({ code: 0, message: "ok", data });
const writes = [], receipts = new Map(), errors = [];
let series = [], instance, session, extraSession, lostSeries = false, lostBasic = false, forceConflict = false, lostSession = false, rejectSession = false;
let server, browser;
let lockSessionOnConflict = false;
let lostPublication = false;
let replayOverride;
let reviewStatus, failReviewStatus = false;
const reviewResourcePath = `/admin/instances/${instanceID}/review-resources`;
let publicationSchedules = [];
let failSelectionRead = false;
let selection = { version: 0, selected_instance_id: null, selected: null };
let lostInstance=false, tagsFail=true, holdTagFailure=false, tagRows=[], dismissLeave=false;
const dialogs=[];
let holdFocusAuth = false, releaseFocusAuth, focusAuthHeld;
let coverUploads = 0;
let failQuestionnaireDefault = false;
let changedQuestionnaire = false, questionnaireSeriesVersion = 0;
let operatorID = isolatedOperatorID, switchCoverOwner = false;
const coverPath = "/api/v1/xiangwan/covers/0123456789abcdef0123456789abcdef.png";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/t0AAAAASUVORK5CYII=", "base64");

function reviewReceipt(body) {
  const id = body.session_id ? 301 : 311;
  return {
    relation_id: uuid(id), publication_id: uuid(id + 1), content_id: uuid(id + 2), tenant_id: uuid(320),
    instance_id: instanceID, ...(body.session_id && { session_id: body.session_id }),
    title: body.title, published_at: "2030-01-01T01:02:03.123456Z",
  };
}

async function startServer() {
  const port = await new Promise((resolve) => {
    const socket = net.createServer();
    socket.listen(0, "127.0.0.1", () => { const port = socket.address().port; socket.close(() => resolve(port)); });
  });
  const origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: appDirectory, windowsHide: true, env: { ...process.env, XIANGWAN_ADMIN_API_ORIGIN: "http://127.0.0.1:1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (value) => { output = (output + value).slice(-3000); });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(output);
    try { if ((await fetch(origin)).ok) return origin; } catch { /* Server starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Browser test server did not start: " + output);
}

try {
  await mkdir(artifacts, { recursive: true });
  const origin = await startServer();
  browser = await chromium.launch({ headless: true, ...(process.env.XIANGWAN_BROWSER_EXECUTABLE ? { executablePath: process.env.XIANGWAN_BROWSER_EXECUTABLE } : {}) });
  const context = await newIsolatedOperatorContext(browser, origin, { viewport: { width: 1280, height: 900 }, serviceWorkers: "block", timezoneId: "America/New_York" });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", async dialog => {dialogs.push(dialog.message()); if(dismissLeave) await dialog.dismiss(); else await dialog.accept();});
  await context.route("**/api/location-picker", route => route.fulfill({json:{enabled:true,key:"isolated-map-component-key"}}));
  await context.route("https://apis.map.qq.com/tools/locpicker**", route => route.fulfill({contentType:"text/html; charset=utf-8",body:'<script>location.replace("https://mapapi.qq.com/web/mapComponents/locationPicker/v/index.html")</script>'}));
  await context.route("https://mapapi.qq.com/web/mapComponents/locationPicker/v/index.html", route => route.fulfill({contentType:"text/html; charset=utf-8",body:`<button onclick='parent.postMessage({module:"locationPicker",latlng:{lng:117.2,lat:39.08},poiname:"天津活动场地",poiaddress:"天津市和平区测试地址"},"*")'>选择测试场地</button>`}));
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1/xiangwan", "");
    const reply = (data, status = 200) => route.fulfill({ status, json: envelope(data) });
    if (request.method() === "GET" && path.endsWith("/activity-types")) return reply({items: [{code:"course",name:"课程",version:1,series_count:0,reference_count:0}]});
    if (request.method() === "GET") {
      if (path.endsWith("/questionnaire-default") && failQuestionnaireDefault) {
        failQuestionnaireDefault = false;
        return route.fulfill({ status: 503, json: { code: 503, message: "isolated questionnaire default unavailable" } });
      }
      if(path.endsWith("/questionnaire-settings")||path.endsWith("/questionnaire-default"))return reply({version:0,series_version:questionnaireSeriesVersion,enabled:false,scope:"series",questionnaire:{configured:false,fields:[]}});
      if(path==="/admin/questionnaire-templates")return reply({items:[],total:0,page:1,page_size:100});

      if (path.endsWith("/review-candidates")) return reply({ items: [{instance_id:uuid(70),title:"上一期精彩",available:true,images:[],completed_at:"2026-01-01T00:00:00Z"}] });
      if (path.endsWith("/previous-review")) {
        if (failSelectionRead) return route.fulfill({status:503,json:{code:503,message:"isolated follow-up read unavailable"}});
        return reply(selection);
      }
      if (path === "/admin/auth/status") {
        if (holdFocusAuth) { holdFocusAuth=false; focusAuthHeld(); await new Promise(resolve => {releaseFocusAuth=resolve;}); }
        return reply({ enabled: true, authenticated: true, principal_id: operatorID, grants: [{ capability: "super_admin", scope_type: "tenant" }] });
      }
      if (path === coverPath.replace("/api/v1/xiangwan", "")) return route.fulfill({contentType:"image/png",body:png});
      if (path === "/admin/instances") return reply({ items: instance ? [{ instance, series_title: series[0]?.title || "", session_count: session ? 1 : 0 }] : [], total: instance ? 1 : 0, page: 1, page_size: 100 });
      if (path === "/admin/series") return reply({ items: series, total: series.length, page: 1, page_size: 100 });
      if (path === "/admin/brand-profile") {
        if(tagsFail || holdTagFailure){tagsFail=false;return route.fulfill({status:500,json:{code:500,message:"isolated unavailable"}});}
        return reply({quick_tags:tagRows});
      }
      if (path === "/public-policies") return reply({ published_versions: [{ kind: "privacy", version: "privacy-test" }] });
      if (path === `/admin/instances/${instanceID}`) return reply({ series: series.find(s => s.id === instance.series_id) || series[0], instance, sessions: session ? [session, ...(extraSession ? [extraSession] : [])] : [], questionnaire: { configured: false, fields: [] } });
      if (path.endsWith("/publication-schedules")) return reply({ items: publicationSchedules });
      if (path.endsWith("/review-status")) {
        if (failReviewStatus) return route.fulfill({ status: 503, json: { code: 503, message: "回顾状态暂未读取" } });
        return reply(reviewStatus || { public_review_eligible: false, public_review_available: false, sessions: [] });
      }
      return reply({ items: [], total: 0, page: 1, page_size: 100 });
    }
    if (path === "/admin/cover-images" && request.method() === "POST") {
      coverUploads++;
      assert.match(request.headers()["content-type"], /multipart\/form-data/);
      assert.ok(request.headers()["x-xiangwan-csrf-token"]);
      if (coverUploads === 1) return route.fulfill({status:503,json:{code:503,message:"封面上传暂时不可用"}});
      if (switchCoverOwner) { switchCoverOwner=false; operatorID=uuid(90); }
      return reply({url:coverPath});
    }
    const operation = request.headers()["idempotency-key"];
    assert.match(operation, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const body = request.postDataJSON();
    const raw = request.postData();
    writes.push({ path, operation, body, raw });
    if (receipts.has(operation)) {
      const receipt = receipts.get(operation);
      assert.deepEqual({ path, body }, receipt.intent, "retry preserves the exact original request");
      if (receipt.raw !== undefined) assert.equal(raw, receipt.raw, "retry preserves serialized request bytes");
      if (replayOverride?.operation === operation) {
        const { status, message, fields } = replayOverride;
        replayOverride = undefined;
        if (status) return route.fulfill({ status, json: { code: status, message } });
        return reply({ ...receipt.value, ...fields }, receipt.status);
      }
      return reply(receipt.value, receipt.status);
    }
    if (path === reviewResourcePath && request.method() === "POST") {
      assert.equal(instance.status, "completed");
      assert.deepEqual(body, {
        expected_target_version: instance.version,
        session_id: sessionID,
        title: "原场次视频标题",
        description: "原场次说明",
        video_url: "https://channels.weixin.qq.com/original",
        sort_order: 2,
      });
      const value = reviewReceipt(body);
      reviewStatus.sessions[0].public_resource_count++;
      receipts.set(operation, { intent: { path, body }, raw, value, status: 201 });
      return route.fulfill({ status: 503, json: { code: 503, message: "发布回执暂未送达" } });
    }
    if (path.endsWith("/previous-review") && request.method() === "PUT") {
      selection = { version: selection.version + 1, selected_instance_id:body.selected_instance_id, selected:null };
      failSelectionRead = true;
      return reply(selection);
    }
    if (path.endsWith("/publication-schedules") && request.method() === "POST") {
      assert.equal(body.expected_instance_version, instance.version);
      assert.equal(body.scheduled_at, "2031-03-08T18:15:07.123Z");
      instance = { ...instance, status: "pending_publish", version: instance.version + 1, scheduled_at: body.scheduled_at };
      const value = { id: uuid(85), instance_id: instanceID, status: "pending", scheduled_at: body.scheduled_at };
      publicationSchedules = [value];
      receipts.set(operation, { intent: { path, body }, value });
      return route.abort("connectionreset");
    }
    if (path.endsWith(`/publication-schedules/${uuid(85)}/cancellation`) && request.method() === "POST") {
      assert.equal(body, null);
      assert.equal(publicationSchedules[0].status, "pending");
      instance = { ...instance, status: "draft", version: instance.version + 1, scheduled_at: null };
      const value = { ...publicationSchedules[0], status: "cancelled" };
      publicationSchedules = [value];
      receipts.set(operation, { intent: { path, body }, value });
      return route.abort("connectionreset");
    }
    if (path.endsWith("/publications") && request.method() === "POST") {
      assert.equal(body.expected_instance_version, instance.version);
      instance = {...instance,status:"published",version:instance.version+1,publication_version:1};
      session = {...session,status:"published"};
      const value = { id: uuid(86), instance_id: instanceID, publication_version: 1, session_count: 2, published_at: "2030-01-01T01:02:03.123456Z" };
      receipts.set(operation, { intent: { path, body }, raw, value });
      if (!lostPublication) {lostPublication=true;return route.abort("connectionreset");}
      return reply(value);
    }
    if (path === "/admin/series") {
      assert.equal(body.activity_type, "course");
      const value = { id: seriesID, title: body.title, activity_type: body.activity_type, activity_type_locked: false, home_visible: body.home_visible, status: "draft", version: 1, is_recurring: false, published_instances: 0, favorite_count: 0, registration_count: 0 };
      series = [value];
      receipts.set(operation, { intent: { path, body }, value });
      if (!lostSeries) { lostSeries = true; return route.abort("connectionreset"); }
      return reply(value);
    }
    if (path === "/admin/instances" && request.method() === "POST") {
      if (changedQuestionnaire) {
        changedQuestionnaire = false;
        questionnaireSeriesVersion += 1;
        return route.fulfill({status:409,json:{code:409,message:"系列问卷已变化"}});
      }
      assert.equal(body.questionnaire_configuration.expected_series_version, questionnaireSeriesVersion);
      assert.equal(body.title, "运营填写的活动名称");
      assert.equal(body.activity_type, "course");
      assert.equal(body.expected_series_version, 1);
      instance = { id: instanceID, series_id: seriesID, title: body.title, activity_type: "course", status: "draft", issue_no: 1, version: 1, presentation_revision: 1, publication_version: 0, quick_tag_codes: [], detail_blocks: [{ type: "text", title: "活动介绍", body: "保留原详情" }] };
      series[0] = { ...series[0], version: 2, activity_type_locked: true };
      receipts.set(operation,{intent:{path,body},value:{...instance}});
      if(!lostInstance){lostInstance=true;return route.abort("connectionreset");}
      return reply(instance);
    }
    if (path === `/admin/instances/${instanceID}/sessions` && request.method() === "POST") {
      if (session) {
        assert.equal(body.expected_instance_version, 3);
        assert.equal(body.price_cents, 1290);
        extraSession = { ...body, id: uuid(4), instance_id: instanceID, status: "draft", version: 1, confirmed_registration_count: 0 };
        instance.version++;
        receipts.set(operation, { intent: { path, body }, raw, value: { ...extraSession }, status: 201 });
        return route.abort("connectionreset");
      }
      assert.equal(body.title, "运营填写的活动名称", "no second public Session name needed");
      assert.equal(body.registration_start_at, "2027-01-10T01:00:07.123Z", "Beijing wall time retains millisecond precision in a New York browser");
      assert.equal(body.longitude, 117.2); assert.equal(body.latitude, 39.08);
      assert.equal(body.expected_instance_version, 1);
      session = { ...body, id: sessionID, instance_id: instanceID, status: "draft", version: 1, confirmed_registration_count: 0 };
      instance.version = 2;
      return reply(session);
    }
    if (path === `/admin/instances/${instanceID}/sessions/${sessionID}` && request.method() === "PATCH") {
      if (rejectSession) {
        rejectSession = false;
        if (lockSessionOnConflict) {
          session = { ...session, operational_editable: false, operational_edit_reason: "当前场次已有报名" };
          lockSessionOnConflict = false;
        }
        return route.fulfill({ status: 409, json: { code: 409, message: "session version conflict" } });
      }
      assert.equal(body.expected_instance_version, instance.version);
      assert.equal(body.expected_session_version, session.version);
      assert.equal(body.price_cents, 1290, "yuan converts to cents without hidden scaling");
      session = { ...session, ...body, version: session.version + 1 };
      instance.version++;
      receipts.set(operation, { intent: { path, body }, value: { ...session } });
      if (!lostSession) { lostSession = true; return route.abort("connectionreset"); }
      return reply(session);
    }
    if (path === `/admin/instances/${instanceID}` && request.method() === "PATCH") {
      assert.equal(Object.hasOwn(body, "detail_blocks"), false, "basic edits cannot overwrite details");
      if (forceConflict) {
        forceConflict = false;
        instance = { ...instance, title: "他人最新名称", presentation_revision: instance.presentation_revision + 1 };
        return route.fulfill({ status: 409, json: { code: 409, message: "version conflict" } });
      }
      assert.equal(body.expected_presentation_revision, instance.presentation_revision);
      if (body.series_id) {
        const target = series.find(s => s.id === body.series_id);
        assert.equal(body.expected_series_version, target.version);
        assert.equal(body.expected_instance_version, instance.version);
        assert.equal(instance.status, "draft");
        instance = {...instance, series_id:target.id, activity_type:target.activity_type, version:instance.version+1, issue_no:2};
        target.version++;
      }
      instance = { ...instance, title: body.title, cover_image_url: body.cover_image_url, presentation_revision: instance.presentation_revision + 1 };
      receipts.set(operation, { intent: { path, body }, value: { ...instance } });
      if (!lostBasic) { lostBasic = true; return route.abort("connectionreset"); }
      return reply(instance);
    }
    throw new Error(`Unexpected write: ${request.method()} ${path}`);
  });

  await page.goto(`${origin}/series`);
  await page.getByRole("button", { name: "新增系列", exact: true }).click();
  await page.getByLabel("系列名称", { exact: false }).fill("本次验收系列");
  await chooseActivityOption(page.getByRole("dialog"), "新系列活动类型", "课程");
  await page.getByRole("button", { name: "创建系列", exact: true }).click();
  await page.getByRole("button", { name: "核对并重试", exact: true }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "核对并重试", exact: true }).click();
  await page.getByRole("link", { name: "创建活动", exact: true }).click();
  assert.equal(series.length, 1);
  assert.deepEqual(writes[0], writes[1]);
  console.log("PASS series create, committed receipt loss, reload and exact retry");

  failQuestionnaireDefault = true;
  const seriesBox = page.getByRole("combobox", { name: "活动系列", exact: true });
  const writesBeforeSeriesSelection = writes.length;
  await seriesBox.press("ArrowDown");
  await seriesBox.fill("不存在的活动系列");
  await page.locator(".t-select__empty").waitFor();
  await seriesBox.press("ArrowDown");
  await seriesBox.press("Enter");
  assert.equal(await seriesBox.getAttribute("aria-expanded"), "true", "an empty search remains editable");
  assert.deepEqual(errors, []);
  await seriesBox.fill("本次验收");
  const seriesOption = page.getByRole("option", { name: "本次验收系列", exact: true });
  await seriesOption.waitFor();
  await seriesBox.press("ArrowDown");
  const highlighted = await seriesBox.getAttribute("aria-activedescendant");
  assert.equal(highlighted, await seriesOption.getAttribute("id"));
  await seriesBox.press("Enter");
  assert.equal(await seriesBox.getAttribute("data-selected-value"), seriesID);
  assert.equal(writes.length, writesBeforeSeriesSelection, "Enter chooses an option without submitting the activity");
  await page.locator('#activity-questionnaire [role="alert"]').waitFor();
  await page.getByLabel("信息用途说明", { exact: false }).fill("读取失败后运营填写的用途");
  await page.getByRole("button", { name: "重新读取系列问卷", exact: true }).click({ timeout: 3000 });
  await page.waitForFunction(() => !document.querySelector('#activity-questionnaire [role="alert"]'));
  assert.equal(await page.getByLabel("信息用途说明", { exact: false }).inputValue(), "读取失败后运营填写的用途", "retry keeps operator input");
  const inheritQuestionnaire = page.getByRole("checkbox", { name: "沿用系列问卷配置", exact: true });
  if (!await inheritQuestionnaire.isChecked()) {
    await page.getByText("沿用系列问卷配置", { exact: true }).click();
  }
  assert.equal(await inheritQuestionnaire.isChecked(), true);
  assert.equal(await page.getByLabel("信息用途说明", { exact: false }).isDisabled(), true, "inherited definition is read-only");
  console.log("PASS questionnaire default retry keeps input and inherited fields remain read-only");
  assert.equal(await page.getByLabel("活动类型（由系列带出）").inputValue(), "课程");
  assert.equal(await page.getByLabel("活动类型（由系列带出）").getAttribute("aria-readonly"), "true");
  await page.getByRole("button", { name: "使用建议名称", exact: true }).click();
  assert.equal(await page.getByLabel("活动名称", { exact: false }).inputValue(), "本次验收系列");
  await page.getByLabel("活动名称", { exact: false }).fill("运营填写的活动名称");
  await page.getByLabel("容量", { exact: false }).fill("");
  await page.getByRole("button", { name: "保存活动草稿", exact: true }).click();
  await page.getByRole("button", { name: "在本标签页暂存", exact: true }).click();
  await page.getByRole("button", { name: "移除本地暂存", exact: true }).waitFor();
  assert.equal(writes.length, 2, "local draft must never submit a business write");
  await page.reload();
  await page.getByRole("button", { name: "移除本地暂存", exact: true }).waitFor();
  assert.equal(await page.getByLabel("活动名称", { exact: false }).inputValue(), "运营填写的活动名称");
  assert.equal(await page.getByLabel("容量", { exact: false }).inputValue(), "");
  await page.getByRole("button", { name: "移除本地暂存", exact: true }).click();
  await page.getByRole("button", { name: "移除本地暂存", exact: true }).waitFor({ state: "detached" });
  await page.getByLabel("容量", { exact: false }).fill("30");
  console.log("PASS incomplete draft saves in the current authorized tab, survives reload and never sends a business write");
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button",{name:"添加活动封面",exact:true}).click();
  const chooser = await chooserPromise;
  const held = new Promise(resolve => {focusAuthHeld=resolve;});
  holdFocusAuth=true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await held;
  assert.equal(await page.getByLabel("活动名称", {exact:false}).isVisible(), true, "owner verification never blanks the form");
  const coverResponse = page.waitForResponse(response => response.url().endsWith("/admin/cover-images"));
  await chooser.setFiles({name:"cover.png",mimeType:"image/png",buffer:png});
  releaseFocusAuth();
  await coverResponse;
  await page.getByRole("alert").filter({hasText:"封面上传暂时不可用"}).waitFor();
  await page.getByRole("button",{name:"重试上传已选封面",exact:true}).click();
  await page.getByRole("button",{name:"更换活动封面",exact:true}).waitFor();
  assert.equal(coverUploads,2,"file selection survives an overlapping focus identity check and same-file retry");
  await page.getByRole("button",{name:"移除封面",exact:true}).click();
  console.log("PASS visible cover chooser, focus-check upload race, error feedback and same-file retry");
  const timedOutFocus = new Promise(resolve => { focusAuthHeld=resolve; });
  holdFocusAuth=true;
  await page.evaluate(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
  await timedOutFocus;
  try {
    await page.getByRole("button",{name:"重新核对登录状态",exact:true}).waitFor({timeout:15000});
  } catch (error) {
    await writeFile(`${artifacts}/focus-timeout-failure.txt`, await page.locator('body').innerText());
    await page.screenshot({path:`${artifacts}/focus-timeout-failure.png`,fullPage:true});
    throw error;
  }
  assert.equal(await page.getByLabel("活动名称",{exact:false}).inputValue(),"运营填写的活动名称");
  assert.equal(await page.getByLabel("活动名称",{exact:false}).isVisible(),true);
  releaseFocusAuth();
  await page.getByRole("button",{name:"重新核对登录状态",exact:true}).click();
  await page.waitForFunction(() => !document.querySelector('form[aria-busy="true"]') && ![...document.querySelectorAll('button')].some(b => b.textContent === '重新核对登录状态'));
  assert.equal(await page.getByLabel("活动名称",{exact:false}).inputValue(),"运营填写的活动名称");
  console.log("PASS bounded focus/visibility recheck, preserved visible inputs and in-place recovery");
  holdTagFailure=true;
  await page.getByRole("button",{name:"刷新标签配置",exact:true}).click();
  await page.getByRole("alert").filter({hasText:"标签配置读取失败"}).waitFor();
  holdTagFailure=false;
  tagRows=[{code:"ai",label:"AI 探索"}];
  await page.getByRole("button",{name:"刷新标签配置",exact:true}).click();
  const tagButton = page.getByRole("button", { name: "#AI 探索", exact: true });
  assert.equal(await tagButton.getAttribute("aria-pressed"), "false");
  await tagButton.press("Space");
  assert.equal(await tagButton.getAttribute("aria-pressed"), "true");
  tagRows=[];
  await page.getByRole("button",{name:"刷新标签配置",exact:true}).click();
  await page.getByRole("button",{name:"移除未匹配标签 ai",exact:true}).click();
  assert.equal(await page.getByLabel("活动名称",{exact:false}).inputValue(),"运营填写的活动名称");
  dismissLeave=true;
  await page.getByRole("link",{name:"返回活动管理",exact:true}).click();
  assert.match(dialogs.at(-1),/未保存/);
  assert.match(page.url(),/activities\/new/);
  const count=dialogs.length;
  await page.getByRole("navigation",{name:"活动编辑模块"}).getByRole("link",{name:/报名问卷/}).click();
  assert.equal(dialogs.length,count,"module anchors keep edits without prompting");
  dismissLeave=false;
  console.log("PASS tag load failure, refresh, removed selection and unsaved leave protection");
  const dates = page.locator('#activity-basic input[data-activity-field$="At"]');
  await dates.nth(2).fill("2027-01-10T11:00");
  await page.getByRole("button", { name: "选择活动开始日期", exact: true }).click();
  await page.locator(".t-date-picker__cell:not(.t-date-picker__cell--additional)").getByText("11", { exact: true }).click();
  assert.equal(await dates.nth(2).inputValue(), "2027-01-11 11:00", "calendar selection keeps the time");
  await dates.nth(2).fill("2027-01-10 11:00");
  await page.getByRole("button",{name:"补齐报名时间",exact:true}).click();
  assert.equal(await dates.nth(1).inputValue(),"2027-01-10 11:00");
  assert.ok(await dates.nth(0).inputValue());
  for (let i = 0; i < 4; i++) await dates.nth(i).fill(`2027-01-10T${["09:00", "10:00", "11:00", "12:00"][i]}`);
  await dates.nth(0).fill("2027-01-10 09:00:07.123");
  await page.getByLabel("场地名称", { exact: false }).fill("天津活动场地");
  await page.getByLabel("完整地址", { exact: false }).fill("天津测试地址");
  await page.getByLabel("价格（元）", { exact: false }).fill("9.999");
  await page.getByRole("button", { name: "保存活动草稿", exact: true }).click();
  const issueSummary = page.locator("#activity-create-error");
  await issueSummary.getByText("请输入有效的非负价格", { exact: true }).waitFor();
  await issueSummary.getByRole("button", { name: /经度和纬度/ }).click();
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-activity-field") === "longitude");
  assert.equal(writes.length, 2, "multiple invalid fields must prevent every create write");
  await page.getByLabel("价格（元）", { exact: false }).fill("0.00");
  assert.equal(await issueSummary.getByText("请输入有效的非负价格", { exact: true }).count(), 0);
  console.log("PASS one validation summary exposes every blocking section and jumps to a selected field");
  await page.getByRole("button", { name: "保存活动草稿", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "经度和纬度" }).waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-activity-field') === 'longitude');
  assert.equal(await page.getByLabel("经度",{exact:false}).evaluate(node => document.activeElement === node),true,"invalid hidden coordinates expand and receive focus");
  assert.match(await page.locator(".activity-action-feedback").innerText(),/经度和纬度/);
  assert.equal(writes.length, 2, "blank coordinates cannot create partial business records");
  await page.getByLabel("地图坐标", { exact: true }).fill("117.2,");
  await page.getByRole("button", { name: "填入坐标", exact: true }).click();
  await page.getByRole("alert").filter({hasText:"请填写完整的经度和纬度"}).waitFor();
  assert.equal(await page.getByLabel("纬度",{exact:false}).inputValue(), "");
  await page.evaluate(() => {
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{readText:()=>new Promise(resolve=>{window.__resolveCoordinates=resolve;})}});
  });
  await page.getByRole("button",{name:"从剪贴板粘贴",exact:true}).click();
  await page.getByLabel("经度",{exact:false}).fill("116.5");
  await page.getByLabel("纬度",{exact:false}).fill("38.2");
  await page.evaluate(async()=>{window.__resolveCoordinates("118.2, 40.08");await new Promise(resolve=>setTimeout(resolve,0));});
  assert.equal(await page.getByLabel("经度",{exact:false}).inputValue(),"116.5","a late clipboard read must not replace manually edited coordinates");
  assert.equal(await page.getByLabel("纬度",{exact:false}).inputValue(),"38.2");
  await page.getByLabel("经度",{exact:false}).fill("");
  await page.getByLabel("纬度",{exact:false}).fill("");
  await page.setViewportSize({width:390,height:844});
  const areaBox = page.getByRole("combobox", { name: "区域", exact: true });
  await areaBox.click();
  await page.getByRole("option", { name: "和平区", exact: true }).waitFor();
  const areaMenu = await page.getByRole("listbox").boundingBox();
  assert.ok(areaMenu.x >= 0 && areaMenu.x + areaMenu.width <= 391, "area picker stays within the phone viewport");
  await areaBox.press("Tab");
  assert.equal(await areaBox.getAttribute("aria-expanded"),"false", "Tab dismisses the area picker");
  await page.getByRole("button",{name:"选择地点",exact:true}).click();
  await page.frameLocator('iframe[title="腾讯地图选点"]').getByRole("button",{name:"选择测试场地"}).waitFor();
  await page.evaluate(() => window.postMessage({module:"locationPicker",latlng:{lng:1,lat:1},poiname:"伪造场地",poiaddress:"伪造地址"},"*"));
  assert.equal(await page.getByRole("dialog",{name:"选择活动地点"}).isVisible(), true,"messages outside Tencent iframe cannot fill the form");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({path:artifacts+"map-picker-mobile.png"});
  await page.frameLocator('iframe[title="腾讯地图选点"]').getByRole("button",{name:"选择测试场地"}).click();
  await page.getByRole("dialog",{name:"选择活动地点"}).waitFor({state:"detached"});
  assert.equal(await page.getByLabel("场地名称",{exact:false}).inputValue(),"天津活动场地");
  assert.equal(await page.getByLabel("完整地址",{exact:false}).inputValue(),"天津市和平区测试地址");
  await page.getByRole("button",{name:"选择地点",exact:true}).click();
  await page.getByRole("dialog",{name:"选择活动地点"}).getByRole("button",{name:"关闭选择活动地点",exact:true}).click();
  assert.equal(await page.getByLabel("场地名称",{exact:false}).inputValue(),"天津活动场地","cancel preserves selection");
  await page.route("**/api/location-picker", (route) => route.fulfill({ json: { enabled: false } }), { times: 1 });
  await page.getByRole("button", { name: "选择地点", exact: true }).click();
  const fallbackPicker = page.getByRole("dialog", { name: "选择活动地点" });
  const externalMapLink = fallbackPicker.getByRole("link", { name: "腾讯地图坐标拾取工具" });
  assert.equal(await externalMapLink.getAttribute("target"), "_blank");
  assert.equal(await externalMapLink.getAttribute("rel"), "noopener noreferrer");
  await fallbackPicker.getByRole("button", { name: "已有场地", exact: true }).press("Space");
  const venueSearch = fallbackPicker.getByRole("searchbox", { name: "搜索已有场地" });
  await venueSearch.fill("测试");
  await venueSearch.press("Enter");
  assert.equal(await fallbackPicker.isVisible(), true, "venue search Enter keeps the location dialog open");
  assert.equal(await venueSearch.inputValue(), "测试");
  assert.equal(writes.length, 2, "venue search cannot submit the create form");
  await fallbackPicker.getByRole("button", { name: "关闭选择活动地点", exact: true }).click();
  await page.setViewportSize({width:1280,height:900});
  assert.equal(await page.getByLabel("经度", { exact: false }).inputValue(), "117.2");
  assert.equal(await page.getByLabel("纬度", { exact: false }).inputValue(), "39.08");
  assert.equal(await page.locator("#activity-create-error").count(), 0, "choosing a valid location clears the obsolete coordinate error");
  console.log("PASS incomplete coordinates rejected, map origin guard, mobile selection autofill and cancel");
  await dates.nth(1).fill("2027-02-30 10:00");
  await page.getByRole("button", { name: "保存活动草稿", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "请填写有效的报名截止时间" }).waitFor();
  assert.equal(await dates.nth(1).inputValue(), "2027-02-30 10:00");
  assert.equal(writes.length, 2, "an invalid calendar date stays visible and does not write");
  await dates.nth(1).fill("2027-01-10T11:30");
  await page.getByRole("button", { name: "保存活动草稿", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "报名截止时间不能晚于活动开始时间" }).waitFor();
  assert.equal(writes.length, 2);
  await page.waitForFunction(() => {
    const active = document.activeElement;
    return active?.getAttribute("data-activity-field") === "registrationEndAt" &&
      active.getAttribute("aria-invalid") === "true";
  });
  assert.equal(await dates.nth(1).evaluate(node=>document.activeElement===node),true);
  await dates.nth(1).fill("2027-01-10T10:00");
  await page.getByLabel("容量", { exact: false }).fill("3");
  await page.getByRole("button", { name: "保存活动草稿", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "余量提醒必须是大于 0 且小于容量的整数" }).waitFor();
  assert.equal(writes.length, 2, "a filled but inconsistent form must not create partial activities");
  await page.waitForFunction(() => document.activeElement?.closest('label')?.textContent.includes('余量提醒'));
  assert.equal(await page.getByLabel("余量提醒", { exact: false }).evaluate(node => document.activeElement === node), true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().right <= 0);
  const saveBox = await page.getByRole("button", { name: "保存活动草稿", exact: true }).boundingBox();
  assert.ok(saveBox.y >= 0 && saveBox.y + saveBox.height <= 844, "save remains inside the viewport when validation feedback wraps");
  await page.screenshot({ path: artifacts + "form-validation-feedback-mobile-20261028.png" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByLabel("容量", { exact: false }).fill("30");
  console.log("PASS fully filled inconsistent numbers explain the block and focus the exact field");
  assert.equal(await page.locator('#activity-basic input[type="file"]').count(), 1);
  assert.equal(await page.locator('#activity-details input[type="file"]').count(), 0);
  const navigation = page.getByRole("navigation", { name: "活动编辑模块" });
  assert.equal(await navigation.locator(":scope > *").count(), 6);
  assert.equal(await navigation.getByRole("link",{name:/报名须知与成功页/}).getAttribute("href"),"#activity-registration-settings");
  assert.equal(await navigation.locator('[aria-disabled="true"]').count(), 0);
  assert.equal(await navigation.getByRole("link",{name:/往期精彩/}).getAttribute("href"),"#activity-previous");
  const preview = page.locator(".activity-home-preview");
  assert.match(await preview.innerText(), /01-10 11:00/);
  assert.doesNotMatch(await preview.innerText(), /场次：/);
  const coverBox = await preview.locator(".activity-preview-cover-fallback").boundingBox();
  const bodyBox = await preview.locator(".activity-preview-body").boundingBox();
  assert.ok(bodyBox.x > coverBox.x + coverBox.width, "home preview uses a horizontal card");
  await page.screenshot({ path: artifacts + "first-part-refined-create-home.png", fullPage: true });
  await page.getByRole("tab", { name: "活动详情预览", exact: true }).click();
  assert.match(await page.locator(".activity-detail-preview").innerText(), /运营填写的活动名称/);
  await page.locator("#activity-details").getByRole("button", {name: "添加文本", exact: true}).click();
  await page.locator("#activity-details .detail-block-item textarea").fill("草稿详情预览内容");
  assert.match(await page.locator(".activity-detail-preview").innerText(), /草稿详情预览内容/);
  await page.screenshot({ path: artifacts + "first-part-refined-create-detail.png", fullPage: true });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForFunction(() => document.querySelector(".sidebar").getBoundingClientRect().right <= 0);
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForFunction(() => scrollY === 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `create form fits ${width}px`);
    assert.equal(await navigation.evaluate((nav) => {
      const bounds = nav.getBoundingClientRect();
      return nav.querySelectorAll("a").length === 6 && [...nav.querySelectorAll("a")].every((link) => {
        const area = link.getBoundingClientRect();
        return area.left >= bounds.left && area.right <= bounds.right && area.bottom <= bounds.bottom;
      });
    }), true, `all six editor destinations fit ${width}px`);
    assert.equal(await page.locator(".activity-create-actions > button").evaluateAll((buttons) =>
      buttons.length === 3 && buttons.every((button) => {
        const area = button.getBoundingClientRect();
        return area.height >= 44 && area.left >= 0 && area.right <= innerWidth && area.bottom <= innerHeight;
      })
    ), true, `the three create actions are reachable at ${width}px`);
    if (width === 390) await page.screenshot({ path: artifacts + "first-part-refined-mobile.png", fullPage: true });
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: artifacts + (width === 320 ? "workflow-new-mobile-320.png" : "workflow-new-mobile.png") });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  const beforePreview = writes.length;
  await page.getByRole("button", { name: "预览", exact: true }).click();
  await page.getByRole("dialog", { name: "活动预览", exact: true }).waitFor();
  assert.equal(writes.length, beforePreview, "preview never saves or publishes");
  await page.getByRole("button", { name: "继续编辑", exact: true }).click();
  changedQuestionnaire = true;
  await page.getByRole("button", { name: "保存活动草稿", exact: true }).click();
  await page.locator("#activity-create-error").waitFor();
  const rejectedQuestionnaireRequest = writes.at(-1);
  assert.equal(instance, undefined, "a questionnaire conflict cannot create an instance");
  await page.getByRole("button", { name: "重新读取系列问卷", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('#activity-questionnaire')?.textContent.includes('正在读取系列问卷'));
  assert.equal(await page.locator('#activity-create-error').count(),0,"an explicit fresh read clears the obsolete rejection message");
  await page.getByRole("button", { name: "保存活动草稿", exact: true }).click();
  await page.getByRole("button",{name:"确认未知结果并重试",exact:true}).waitFor();
  const unknownCreation=writes.at(-1);
  assert.notEqual(unknownCreation.operation,rejectedQuestionnaireRequest.operation,"only a definitive rejection permits a new request");
  assert.equal(unknownCreation.body.questionnaire_configuration.expected_series_version,1,"refresh updates the questionnaire fence after a known rejection");
  console.log("PASS questionnaire version conflict refreshes after definitive rejection and freezes unknown retries");
  await page.getByRole("link",{name:"返回活动管理",exact:true}).click();
  await page.waitForURL(`${origin}/activities?series_id=${seriesID}`);
  assert.match(dialogs.at(-1),/不会撤销/);
  assert.ok(await page.evaluate(()=>sessionStorage.getItem("xiangwan-admin:activity-create-recovery:v1")));
  await page.goto(`${origin}/activities/new`);
  const beforeSavedDialogs = dialogs.length;
  await page.getByRole("button",{name:"确认未知结果并重试",exact:true}).click();
  await page.waitForURL(new RegExp(`/activities\\?status=draft&series_id=${seriesID}&saved=${instanceID}$`));
  await page.getByRole("dialog", { name: "草稿已保存", exact: true }).waitFor();
  assert.equal(dialogs.length, beforeSavedDialogs, "confirmed save does not trigger a false unsaved dialog");
  assert.equal(instance.status, "draft", "save never publishes");
  await page.getByRole("button", { name: "留在草稿列表", exact: true }).click();
  await page.getByRole("link", { name: "编辑", exact: true }).click();
  await page.waitForURL(new RegExp(`/activities/${instanceID}\\?mode=edit`));
  assert.deepEqual(writes.at(-2),unknownCreation,"leaving and returning keeps the original create operation");
  console.log("PASS unknown creation can exit and return without losing or replacing its operation");
  console.log("PASS inherited type, custom name, one cover entry, schedule/coordinate rejection, draft save and two viewports");

  const editCoverChooserPromise = page.waitForEvent("filechooser", { timeout: 3000 });
  await page.getByRole("button", { name: "添加封面", exact: true }).click();
  await (await editCoverChooserPromise).setFiles([]);
  assert.equal(await page.getByLabel("选择活动封面文件", { exact: true }).count(), 1, "toolbar uses the only cover input");
  console.log("PASS maintenance cover entry opens the native picker with one click");
  await page.getByRole("button",{name:"选择地点",exact:true}).click();
  await page.getByRole("button",{name:"已有场地",exact:true}).click();
  await page.getByRole("button",{name:/天津活动场地.*天津市和平区测试地址/}).click();
  assert.equal(await page.getByLabel("完整地址",{exact:false}).inputValue(),"天津市和平区测试地址");
  switchCoverOwner=true;
  await page.getByLabel("选择活动封面文件",{exact:true}).setInputFiles({name:"cover.png",mimeType:"image/png",buffer:png});
  await page.getByRole("alert").filter({hasText:"登录账号已改变"}).waitFor();
  assert.equal(await page.getByRole("button",{name:"添加活动封面",exact:true}).count(),1,"upload returned after an account switch cannot enter the draft");
  operatorID=isolatedOperatorID;
  console.log("PASS saved venue reuse and cover response rejected after operator switch");
  await page.getByLabel("活动名称", { exact: false }).fill("修改后的活动名称");
  await page.getByRole("button", { name: "保存基础信息" }).click();
  await page.getByRole("button", { name: "核对结果并重试" }).waitFor();
  const uncertainRequest = writes.at(-1);
  await page.getByRole("button",{name:"收起编辑并保留恢复记录",exact:true}).click();
  await page.getByRole("button",{name:"继续核对基础信息",exact:true}).click();
  assert.equal(await page.getByLabel("活动名称",{exact:false}).inputValue(),"修改后的活动名称");
  assert.equal(await page.getByLabel("活动名称",{exact:false}).isDisabled(),true);
  console.log("PASS unknown basic save folds and reopens the frozen original request");
  await page.reload();
  await page.getByRole("button", { name: "核对结果并重试" }).click();
  await page.getByText("基础信息已保存。", { exact: true }).waitFor();
  assert.deepEqual(writes.at(-1), uncertainRequest);
  assert.equal(instance.presentation_revision, 2);
  assert.equal(instance.version, 2);
  assert.equal(instance.detail_blocks[0].body, "保留原详情");
  const cleanDialogs = dialogs.length;
  await page.getByRole("link", { name: "返回活动管理", exact: true }).click();
  await page.waitForURL(new RegExp(`/activities\\?`));
  assert.equal(dialogs.length, cleanDialogs, "saved basic editor leaves without warning");
  await page.getByRole("link", { name: "编辑", exact: true }).click();
  console.log("PASS name edit, isolated PATCH, committed receipt loss, exact retry and clean leave after save");

  await page.getByRole("button", { name: "编辑基础信息" }).click();
  await page.getByLabel("活动名称", { exact: false }).fill("发生冲突时保留的输入");
  forceConflict = true;
  await page.getByRole("button", { name: "保存基础信息" }).click();
  await page.getByText(/内容已被其他操作更新，当前输入已保留/).waitFor();
  assert.equal(await page.getByLabel("活动名称", { exact: false }).inputValue(), "发生冲突时保留的输入");
  const discardChanges = page.getByRole("dialog", { name: "放弃未保存的修改", exact: true });
  await page.getByRole("button", { name: "取消编辑", exact: true }).click();
  await discardChanges.getByRole("button", { name: "暂不操作", exact: true }).click();
  assert.equal(await page.getByLabel("活动名称", { exact: false }).inputValue(), "发生冲突时保留的输入");
  await page.getByRole("button", { name: "取消编辑", exact: true }).click();
  await discardChanges.getByRole("button", { name: "放弃修改", exact: true }).click();
  await page.getByRole("button", { name: "编辑基础信息" }).click();
  assert.equal(await page.getByLabel("活动名称", { exact: false }).inputValue(), "他人最新名称");
  await page.getByLabel("活动名称", { exact: false }).fill("核对后重新保存的名称");
  await page.getByRole("button", { name: "保存基础信息" }).click();
  await page.getByText("基础信息已保存。", { exact: true }).waitFor();
  assert.equal(writes.at(-1).body.expected_presentation_revision, 3);
  assert.equal(instance.title, "核对后重新保存的名称");
  await page.getByRole("button", { name: "编辑基础信息" }).click();
  await page.getByLabel("活动名称", { exact: false }).fill("组合保存的活动名称");
  await page.getByLabel("价格（元）", { exact: false }).fill("12.90");
  await page.getByRole("tab", { name: "活动详情预览", exact: true }).click();
  assert.match(await page.locator(".activity-detail-preview").innerText(), /组合保存的活动名称/);
  assert.match(await page.locator(".activity-detail-preview").innerText(), /¥12\.90/);
  const beforeCombined = writes.length;
  await page.getByRole("button", { name: "保存基础信息" }).click();
  await page.getByRole("button", { name: "核对结果并重试" }).waitFor();
  assert.equal(writes.length, beforeCombined + 2);
  const uncertainSession = writes.at(-1);
  await page.reload();
  await page.getByRole("button", { name: "核对结果并重试" }).click();
  await page.getByText("基础信息已保存。", { exact: true }).waitFor();
  assert.equal(writes.length, beforeCombined + 3, "known completed presentation is not resubmitted");
  assert.deepEqual(writes.at(-1), uncertainSession);
  assert.equal(session.price_cents, 1290);
  assert.equal(session.version, 2);
  assert.equal(instance.version, 3);
  assert.equal(instance.detail_blocks[0].body, "保留原详情");
  console.log("PASS unified basics, yuan price, detail preview, partial commit and exact session retry after reload");

  await page.getByRole("button", { name: "编辑基础信息" }).click();
  await page.getByLabel("活动名称", { exact: false }).fill("部分保存后的名称");
  await page.getByLabel("价格（元）", { exact: false }).fill("13.00");
  rejectSession = true;
  await page.getByRole("button", { name: "保存基础信息" }).click();
  await page.getByText(/活动名称和封面已保存.*时间、价格和地点未保存.*内容已被其他操作更新/).waitFor();
  assert.equal(await page.getByLabel("价格（元）", { exact: false }).inputValue(), "13.00");
  assert.equal(session.price_cents, 1290);
  await page.getByRole("button", { name: "取消编辑", exact: true }).click();
  await discardChanges.getByRole("button", { name: "放弃修改", exact: true }).click();
  await page.getByRole("button", { name: "编辑基础信息" }).click();
  assert.equal(await page.getByLabel("价格（元）", { exact: false }).inputValue(), "12.90");
  assert.equal(await page.getByRole("heading", { name: "发布与场次管理", exact: true }).count(), 0, "operational controls are outside the editor view");
  await page.screenshot({ path: artifacts + "first-part-refined-edit.png", fullPage: true });
  const workspace = page.getByRole("navigation", { name: "活动工作区", exact: true });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForFunction(() => document.querySelector(".sidebar").getBoundingClientRect().right <= 0);
    await page.evaluate(() => scrollTo(0, 0));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `activity editing fits ${width}px`);
    assert.equal(await workspace.getByRole("button").evaluateAll((buttons) =>
      buttons.length === 3 && buttons.every((button) => {
        const area = button.getBoundingClientRect();
        return area.height >= 44 && area.left >= 0 && area.right <= innerWidth && area.bottom <= innerHeight;
      })
    ), true, `workspace actions stay visible at ${width}px`);
    if (width === 390) await page.screenshot({ path: artifacts + "first-part-refined-edit-mobile.png", fullPage: true });
    await page.screenshot({ path: artifacts + (width === 320 ? "workflow-edit-mobile-320.png" : "workflow-edit-mobile.png") });
  }
  await page.getByRole("button", { name: "取消编辑", exact: true }).click();
  const anchors = page.getByRole("navigation", { name: "活动编辑模块" });
  await anchors.getByRole("link", { name: "往期精彩", exact: true }).click();
  await page.waitForFunction(() => {
    const bar = document.querySelector(".activity-editor-nav")?.getBoundingClientRect();
    const target = document.getElementById("activity-previous")?.getBoundingClientRect();
    return bar && target && bar.top >= 75 && bar.top <= 77 && target.top >= bar.bottom && target.top < innerHeight;
  });
  await anchors.getByRole("link", { name: "活动详情", exact: true }).click();
  await page.waitForFunction(() => location.hash === "#activity-details");
  await page.getByRole("button", { name: "预览活动", exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get("mode") === "preview");
  await page.locator(".activity-workspace-preview").waitFor();
  await page.goBack();
  await page.waitForURL((url) => url.hash === "#activity-previous" && url.searchParams.get("mode") !== "preview");
  await anchors.getByRole("link", { name: "基础信息", exact: true }).waitFor();
  console.log("PASS mobile sticky edit navigation, visible anchor headings and browser Back restores the URL's editor pane");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "发布与场次", exact: true }).click();
  assert.ok((await page.getByRole("heading", { name: "发布与场次管理", exact: true }).boundingBox()).width > 160);
  await page.getByRole("button", { name: "新增场次", exact: true }).click();
  const createSession = page.getByRole("button", { name: "保存并新增场次", exact: true });
  const sessionCreateKey = `xiangwan-admin:session-create:${instanceID}:v2`;
  const beforeSessionCreate = writes.length;
  await page.evaluate((key) => {
    const original = Storage.prototype.setItem;
    window.__restoreSessionCreateStorage = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function(name, value) { if (name !== key) return original.call(this, name, value); };
  }, sessionCreateKey);
  await createSession.click();
  await page.getByText(/无法核对场次新增恢复记录/).waitFor();
  assert.equal(writes.length, beforeSessionCreate, "silently refused session-create storage blocks dispatch");
  await page.evaluate(() => window.__restoreSessionCreateStorage());
  await createSession.click();
  const recoverCreate = page.getByRole("button", { name: "核对上次新增场次", exact: true });
  await page.getByText(/原请求已保留，请核对上次新增场次/).waitFor();
  const uncertainCreate = writes.at(-1);
  const createRecovery = await page.evaluate(key => sessionStorage.getItem(key), sessionCreateKey);
  const createRequest = JSON.parse(JSON.parse(createRecovery).request);
  assert.equal(createRequest.body, uncertainCreate.raw);
  assert.equal(createRequest.operation, uncertainCreate.operation);
  assert.equal(await page.getByLabel("内部场次名称", { exact: false }).isDisabled(), true);
  assert.equal(instance.version, 4);
  const beforeSessionPublication = { ...instance };
  const originalSessionSnapshot = { ...extraSession };
  instance = { ...instance, status: "published", version: 9, publication_version: 2 };
  extraSession = { ...extraSession, status: "published", title: "期次发布后的最新场次名称", version: 4 };
  await page.reload();
  await page.getByRole("heading", { name: extraSession.title, exact: true }).waitFor();
  assert.equal(await page.getByText(/场次已新增/).count(), 0, "instance publication does not prove the session receipt");
  await recoverCreate.click();
  const createDialog = page.getByRole("dialog", { name: "核对场次新增结果", exact: true });
  assert.equal(await createDialog.getByRole("button", { name: "核对原请求", exact: true }).evaluate(node => node.tagName), "BUTTON");
  await createDialog.getByRole("button", { name: "返回", exact: true }).click();
  assert.equal(writes.length, beforeSessionCreate + 1, "cancelling exact session recovery does not write");
  await recoverCreate.click();
  replayOverride = { operation: uncertainCreate.operation, fields: { instance_id: uuid(305), version: 4 } };
  const replayCreate = createDialog.getByRole("button", { name: "核对原请求", exact: true });
  await replayCreate.click();
  await createDialog.getByText(/场次新增回执与原请求不匹配/).waitFor();
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), sessionCreateKey), createRecovery);
  await replayCreate.click();
  await page.getByText("场次已新增。已读取当前活动详情。", { exact: true }).waitFor();
  assert.deepEqual(writes.slice(beforeSessionCreate), [uncertainCreate, uncertainCreate, uncertainCreate]);
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), sessionCreateKey), null);
  await page.getByRole("heading", { name: extraSession.title, exact: true }).waitFor();
  assert.equal(await page.getByRole("heading", { name: originalSessionSnapshot.title, exact: true }).count(), 0);
  const priorSessionCreate = JSON.parse(createRecovery);
  const { operation, draft, expectedInstanceVersion } = createRequest;
  const legacySessionCreate = JSON.stringify({ ...priorSessionCreate, request: JSON.stringify({ version: 1, operation, draft, expectedInstanceVersion }) });
  await page.evaluate(([key, value]) => sessionStorage.setItem(key, value), [sessionCreateKey, legacySessionCreate]);
  await page.reload();
  await recoverCreate.click();
  await replayCreate.click();
  await page.getByText("场次已新增。已读取当前活动详情。", { exact: true }).waitFor();
  assert.deepEqual(writes.slice(beforeSessionCreate), Array(4).fill(uncertainCreate), "previous draft-only format safely restores exact bytes");
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), sessionCreateKey), null);
  instance = beforeSessionPublication;
  extraSession = originalSessionSnapshot;
  await page.reload();
  console.log("PASS session creation storage fence, terminal parent GET, malformed receipt and exact replay preserve current detail");
  console.log("PASS explicit partial success and rejection preserves input without claiming all fields saved");
  assert.deepEqual(errors, []);
  console.log("PASS version conflict preserves input and requires fresh revision before saving");

  await page.getByRole("button", { name: "编辑活动", exact: true }).click();
  await chooseActivityOption(page, "往期精彩引用期次", "上一期精彩");
  await page.getByRole("button", { name: "保存往期精彩", exact: true }).click();
  await page.getByText("选择已保存，但最新状态读取失败，请读取最新版本后继续。",{exact:true}).waitFor();
  const selectionDialogs = dialogs.length;
  await page.getByRole("link", { name: "返回活动管理", exact: true }).click();
  await page.waitForURL(new RegExp(`/activities\\?`));
  assert.equal(dialogs.length, selectionDialogs, "confirmed selection stays saved when follow-up GET fails");
  failSelectionRead = false;
  console.log("PASS confirmed previous-review selection does not become unsaved after read failure");

  const beforePublishIntent = writes.length;
  await page.getByRole("link", { name: "发布", exact: true }).click();
  await page.getByRole("dialog", { name: "确认发布活动", exact: true }).waitFor();
  assert.equal(writes.length,beforePublishIntent,"opening publication confirmation does not publish");
  await page.getByRole("button",{name:"暂不发布",exact:true}).click();
  assert.equal(writes.length,beforePublishIntent);

  await page.getByLabel("计划发布时间", { exact: true }).fill("2031-03-09 02:15:07.123");
  const scheduleButton = page.getByRole("button", { name: "保存定时发布", exact: true });
  const scheduleDialog = page.getByRole("dialog", { name: "确认定时发布", exact: true });
  await scheduleButton.click();
  await scheduleDialog.getByText(/北京时间/).waitFor();
  await page.keyboard.press("Escape");
  await scheduleDialog.waitFor({state:"detached"});
  assert.equal(await scheduleButton.evaluate(el => document.activeElement === el), true);
  assert.equal(writes.length,beforePublishIntent,"opening and dismissing a schedule confirmation does not write");
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.__restoreScheduleStorage = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith("xiangwan-admin:activity-publication-schedule:")) throw new DOMException("Storage disabled", "SecurityError");
      return original.call(this, key, value);
    };
  });
  await scheduleButton.click();
  await scheduleDialog.getByRole("button", {name:"确认排期", exact:true}).click();
  await scheduleDialog.waitFor({state:"detached"});
  assert.equal(writes.length,beforePublishIntent,"failure to persist the recovery record blocks dispatch");
  await page.evaluate(() => { window.__restoreScheduleStorage(); });
  await scheduleButton.click();
  await scheduleDialog.getByRole("button", {name:"确认排期", exact:true}).click();
  await scheduleDialog.waitFor({state:"detached"});
  const lostSchedule = writes.at(-1);
  await page.getByRole("button",{name:"核对上次定时发布",exact:true}).click();
  await scheduleDialog.getByRole("button",{name:"核对原请求",exact:true}).click();
  const cancelSchedule = page.getByRole("button",{name:"取消定时发布后改期",exact:true});
  await cancelSchedule.waitFor();
  assert.deepEqual(writes.at(-1),lostSchedule);
  assert.equal(await page.getByLabel("计划发布时间",{exact:true}).inputValue(),"2031-03-09 02:15:07.123");

  const cancelDialog = page.getByRole("dialog",{name:"确认取消定时发布",exact:true});
  await cancelSchedule.click();
  await cancelDialog.getByRole("button",{name:"确认取消排期",exact:true}).click();
  await cancelDialog.waitFor({state:"detached"});
  const lostScheduleCancellation = writes.at(-1);
  await page.reload();
  await page.getByRole("button",{name:"发布与场次",exact:true}).click();
  await page.getByRole("button",{name:"核对上次取消排期",exact:true}).click();
  await cancelDialog.getByRole("button",{name:"核对原请求",exact:true}).click();
  await page.getByText(/定时发布已取消，可以重新选择发布时间/).waitFor();
  assert.deepEqual(writes.at(-1),lostScheduleCancellation);
  assert.equal(instance.status,"draft");
  console.log("PASS TDesign calendar, strict Beijing time, storage fence, same-page schedule retry and cancellation retry after reload");

  const beforePublishWrite = writes.length;
  await page.getByRole("button",{name:"发布到小程序",exact:true}).click();
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.__restorePublicationStorage = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith("xiangwan-admin:activity-publication:")) throw new DOMException("Storage disabled", "SecurityError");
      return original.call(this, key, value);
    };
  });
  await page.getByRole("button",{name:"确认发布",exact:true}).click();
  await page.getByRole("dialog").getByText(/本次尚未提交发布/).waitFor();
  assert.equal(writes.length,beforePublishWrite,"missing recovery storage blocks publication before any write");
  await page.evaluate(() => { window.__restorePublicationStorage(); });
  await page.getByRole("button",{name:"确认发布",exact:true}).click();
  await page.getByRole("dialog").getByText(/请求失败，请稍后重试/).waitFor();
  const uncertainPublication = writes.at(-1);
  const publicationKey = `xiangwan-admin:activity-publication:${instanceID}:v1`;
  const publicationRecovery = await page.evaluate(key => sessionStorage.getItem(key), publicationKey);
  assert.ok(publicationRecovery);
  dismissLeave=true;
  await page.getByRole("dialog",{name:"核对发布结果",exact:true}).getByRole("button",{name:"返回",exact:true}).click();
  await page.getByRole("link",{name:"返回活动管理",exact:true}).click();
  assert.match(dialogs.at(-1),/结果尚未确认/);
  assert.match(page.url(),new RegExp(`/activities/${instanceID}`));
  dismissLeave=false;
  instance = { ...instance, status: "archived", version: instance.version + 4, publication_version: 2 };
  await page.reload();
  await page.getByRole("button",{name:"编辑活动",exact:true}).click();
  assert.equal(await page.getByRole("button",{name:"编辑基础信息",exact:true}).isDisabled(),true,"unknown publication freezes content editing");
  await page.getByRole("button",{name:"发布与场次",exact:true}).click();
  assert.equal(await page.getByRole("button",{name:"下架活动",exact:true}).count(),0,"other lifecycle actions remain hidden during unknown publication");
  assert.equal(await page.getByRole("dialog",{name:"发布结果",exact:true}).count(),0,"terminal GET does not settle publication");
  await page.getByRole("button",{name:"核对上次发布",exact:true}).click();
  const publicationDialog = page.getByRole("dialog",{name:"核对发布结果",exact:true});
  const replayPublication = publicationDialog.getByRole("button",{name:"核对原请求",exact:true});
  assert.equal(await replayPublication.evaluate(node => node.tagName), "BUTTON");
  replayOverride = { operation: uncertainPublication.operation, status: 409, message: "当前标签不可用" };
  await replayPublication.click();
  await publicationDialog.getByText(/当前标签不可用；原发布请求已保留/).waitFor();
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), publicationKey), publicationRecovery);
  replayOverride = { operation: uncertainPublication.operation, fields: { instance_id: uuid(304), publication_version: 0 } };
  await replayPublication.click();
  await publicationDialog.getByText(/发布回执与原活动不匹配/).waitFor();
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), publicationKey), publicationRecovery);
  await replayPublication.click();
  const publicationResult = page.getByRole("dialog",{name:"发布结果",exact:true});
  await publicationResult.getByText(/本次回执的公开版本为 v1/).waitFor();
  assert.deepEqual(writes.slice(beforePublishWrite), Array(4).fill(uncertainPublication));
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), publicationKey), null);
  await page.getByRole("button",{name:"知道了",exact:true}).click();
  await page.getByText("已发布 2 次", { exact: true }).waitFor();
  const afterPublicationDialogs = dialogs.length;
  await page.getByRole("link",{name:"返回活动管理",exact:true}).click();
  await page.waitForURL(new RegExp(`/activities\\?`));
  assert.equal(dialogs.length,afterPublicationDialogs,"confirmed publish clears pending leave protection");
  console.log("PASS publication storage fence, archived GET, rejected/malformed replays and verified historical receipt");
  instance = {...instance,status:"draft",publication_version:0};
  series.push({...series[0],id:uuid(80),title:"更换目标系列",activity_type:"special_event",version:1});
  await page.goto(`${origin}/activities/${instanceID}`);
  await page.getByRole("button",{name:"编辑活动",exact:true}).click();
  await page.getByRole("button",{name:"编辑基础信息",exact:true}).click();
  await chooseActivityOption(page, "活动系列", "更换目标系列");
  assert.equal(await page.getByLabel("活动类型（由系列带出）",{exact:true}).inputValue(),"专题活动");
  await page.getByRole("button",{name:"保存基础信息",exact:true}).click();
  await page.getByText(/类型和期号已按新系列更新/).waitFor();
  assert.equal(instance.series_id,uuid(80));
  assert.equal(instance.activity_type,"special_event");
  await page.waitForFunction(() => document.querySelector('#activity-basic input[aria-label="活动系列"]')?.value === "更换目标系列");
  await page.getByRole("button",{name:"编辑基础信息",exact:true}).click();
  await page.locator('#activity-basic').getByLabel("活动名称",{exact:false}).fill("回执清理失败输入仍保留");
  await page.evaluate(() => {
    const original = Storage.prototype.removeItem;
    window.__restoreRecoveryCleanup = () => { Storage.prototype.removeItem = original; };
    Storage.prototype.removeItem = function(key) {
      if (key.startsWith("xiangwan-admin:activity-basic:")) throw new DOMException("Storage disabled", "SecurityError");
      return original.call(this,key);
    };
  });
  await page.getByRole("button",{name:"保存基础信息",exact:true}).click();
  await page.getByText(/保存已确认，恢复记录尚未清理/).waitFor();
  const afterConfirmedWrite = writes.length;
  assert.equal(await page.locator('#activity-basic').getByLabel("活动名称",{exact:false}).isDisabled(),true);
  await page.evaluate(() => window.__restoreRecoveryCleanup());
  await page.getByRole("button",{name:"核对结果并重试",exact:true}).click();
  await page.getByText("基础信息已保存。",{exact:true}).waitFor();
  assert.equal(writes.length,afterConfirmedWrite,"a confirmed persisted checkpoint only retries cleanup, never a new write");
  console.log("PASS draft series dropdown, inherited type, persisted move and failed cleanup retains confirmed checkpoint");
  instance = { ...instance, status: "published", publication_version: 1 };
  const future = offset => new Date(Date.now() + offset * 3600000).toISOString();
  session = {
    ...session, status: "published", operational_editable: true,
    registration_start_at: future(-2), registration_end_at: future(1),
    session_start_at: future(2), session_end_at: future(3),
  };
  extraSession = {
    ...extraSession, status: "published", operational_editable: false,
    operational_edit_reason: "当前场次已有报名",
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/activities/" + instanceID + "?mode=edit");
  const basic = page.locator("#activity-basic");
  const selector = basic.getByLabel("日期／时段");
  const price = basic.getByLabel("价格（元）");
  const saveBasic = basic.getByRole("button", { name: "保存基础信息", exact: true });
  await basic.getByRole("button", { name: "编辑基础信息", exact: true }).click();
  assert.equal(await selector.getAttribute("data-selected-value"), sessionID);
  await price.fill("18.90");
  await saveBasic.click();
  await basic.getByText("请填写本次更正原因（最多 500 字）。", { exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement?.id === "activity-change-reason");
  await basic.getByLabel("更正原因").fill("测试更正");
  await selector.click();
  await page.getByRole("option",{name:/^2 ·/}).click();
  const switchSession = page.getByRole("dialog", { name: "切换编辑场次", exact: true });
  await switchSession.getByRole("button", { name: "暂不操作", exact: true }).click();
  await page.waitForFunction((id) => document.querySelector('#activity-basic [aria-label="日期／时段"]')?.dataset.selectedValue === id, sessionID);
  assert.equal(await price.inputValue(), "18.90");
  const beforeConflict = writes.length;
  rejectSession = true;
  lockSessionOnConflict = true;
  await saveBasic.click();
  const correction = page.getByRole("dialog", { name: "确认更正已发布场次", exact: true });
  await correction.getByText(/价格：12\.90 元 → 18\.90 元/).waitFor();
  assert.equal(writes.length, beforeConflict);
  await correction.getByRole("button", { name: "确认更正", exact: true }).click();
  await basic.getByText(/时间、价格和地点未保存/).waitFor();
  await basic.getByText("查看本次未保存的场次修改", { exact: true }).waitFor();
  assert.equal(await price.inputValue(), "18.90");
  assert.equal(await price.isDisabled(), true);
  assert.equal(writes.length, beforeConflict + 1);
  await saveBasic.click();
  await basic.getByText(/本次场次修改未保存，输入仍保留/).waitFor();
  assert.equal(writes.length, beforeConflict + 1, "new lock must not discard edits or resubmit");
  console.log("PASS mobile published correction preview, switch cancellation, competing booking and preserved edits");

  instance = { ...instance, status: "completed", version: 19, title: "回顾恢复活动" };
  session = { ...session, status: "ended", title: "原场次展示标题" };
  extraSession = { ...extraSession, status: "archived", title: "仅保留旧版操作键的场次" };
  reviewStatus = {
    instance_id: instanceID, instance_status: "completed", public_review_eligible: true,
    public_review_available: true, public_session_resource_count: 2, instance_review_document_count: 1,
    sessions: [
      { session_id: sessionID, status: "ended", public_resource_count: 2, public_review_available: true },
      { session_id: extraSession.id, status: "archived", public_resource_count: 0, public_review_available: false },
    ],
  };
  const instanceReviewKey = `xiangwan-admin:activity-review:${instanceID}:v2`;
  const sessionReviewKey = `xiangwan-admin:session-review:${instanceID}:${sessionID}:v1`;
  const legacySessionKey = `xiangwan-admin:session-review:${instanceID}:${extraSession.id}:v1`;
  const instanceReviewOperation = uuid(321);
  const instanceReviewBody = {
    expected_target_version: 15, title: "本期原回顾", description: "原整期资料说明",
    video_url: `https://channels.weixin.qq.com/instance?ref=${"original%2F".repeat(14)}`,
    photos: [], files: [], sort_order: 0,
  };
  const instanceReviewRaw = JSON.stringify(instanceReviewBody, null, 2);
  const instanceReviewRecord = JSON.stringify({
    owner: isolatedOperatorID,
    request: JSON.stringify({ version: 2, operation: instanceReviewOperation, body: instanceReviewRaw }),
  });
  const legacyReviewRecord = JSON.stringify({
    owner: isolatedOperatorID, request: JSON.stringify({ version: 1, operation: uuid(322) }),
  });
  receipts.set(instanceReviewOperation, {
    intent: { path: reviewResourcePath, body: instanceReviewBody }, raw: instanceReviewRaw,
    value: reviewReceipt(instanceReviewBody), status: 201,
  });
  await page.goto(origin + "/activities/" + instanceID + "?mode=manage");
  const resources = page.getByRole("region", { name: "回顾与场次资源", exact: true });
  const sessionForm = resources.locator(".target-summary").filter({ has: page.getByText(session.title, { exact: true }) });
  const saveSessionReview = sessionForm.getByRole("button", { name: "保存并发布场次资源", exact: true });
  const recoverInstanceReview = page.getByRole("button", { name: "核对上次回顾发布", exact: true });
  const reviewDialog = page.getByRole("dialog", { name: "核对回顾发布结果", exact: true });
  await saveSessionReview.waitFor();
  assert.deepEqual(await page.evaluate((keys) => keys.map((key) => sessionStorage.getItem(key)), [instanceReviewKey, sessionReviewKey]), [null, null]);
  assert.equal(await recoverInstanceReview.count(), 0);
  assert.equal(await reviewDialog.count(), 0);
  const managedMaterials = page.getByRole("link", { name: "整理资料 / 查看回顾", exact: true });
  await managedMaterials.waitFor();
  assert.equal(new URL(await managedMaterials.getAttribute("href"), origin).pathname, `/past-activities/${instanceID}/resources`);
  assert.equal(await page.locator(`a[href^="/past-activities/${instanceID}/resources"]:visible`).count(), 1);
  const instanceReviewPath = `/pages/activity-review/index?instance_id=${instanceID}`;
  const sessionReviewPath = `${instanceReviewPath}&session_id=${sessionID}`;
  await resources.getByText(instanceReviewPath, { exact: true }).waitFor();
  await sessionForm.getByText(sessionReviewPath, { exact: true }).waitFor();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.equal(await saveSessionReview.isEnabled(), true);
    await resources.screenshot({ path: `${artifacts}activity-resources-without-checkpoint-${width}.png` });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await sessionForm.getByLabel(/场次资源标题/).fill("原场次视频标题");
  await sessionForm.getByLabel(/资源描述/).fill("原场次说明");
  await sessionForm.getByLabel(/视频号链接/).fill("https://channels.weixin.qq.com/original");
  const beforeReviewWrites = writes.length;
  await page.evaluate((key) => {
    const original = Storage.prototype.setItem;
    window.__restoreSessionReviewStorage = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function(name, value) {
      if (name === key) throw new DOMException("Storage disabled", "SecurityError");
      return original.call(this, name, value);
    };
  }, sessionReviewKey);
  await saveSessionReview.click();
  await page.getByText(/无法核对回顾恢复记录，本次尚未提交/).waitFor();
  assert.equal(writes.length, beforeReviewWrites);
  assert.equal(await sessionForm.getByLabel(/场次资源标题/).inputValue(), "原场次视频标题");
  await page.evaluate(() => window.__restoreSessionReviewStorage());
  await saveSessionReview.click();
  await page.getByText(/发布回执暂未送达；原回顾请求已保留/).waitFor();
  const uncertainSessionReview = writes.at(-1);
  const sessionReviewRecord = await page.evaluate(key => sessionStorage.getItem(key), sessionReviewKey);
  assert.equal(JSON.parse(JSON.parse(sessionReviewRecord).request).body, uncertainSessionReview.raw);
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), instanceReviewKey), null);
  assert.equal(reviewStatus.sessions[0].public_resource_count, 3);
  console.log("PASS eligible Session controls, managed link, and independent exact Session write with no Instance checkpoint at 320/390px");

  await page.evaluate(([key, record]) => sessionStorage.setItem(key, record), [instanceReviewKey, instanceReviewRecord]);
  await page.reload();
  await recoverInstanceReview.waitFor();
  const siblingResource = resources.locator(".target-summary").filter({ has: page.getByText(extraSession.title, { exact: true }) });
  await siblingResource.getByLabel(/场次资源标题/).waitFor();
  await page.evaluate(() => {
    window.__attemptedReviewClipboard = [];
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      async value(path) {
        window.__attemptedReviewClipboard.push(path);
        throw new DOMException("Fixture clipboard permission denied", "NotAllowedError");
      },
    });
  });
  await sessionForm.getByRole("button", { name: "复制场次路径", exact: true }).click();
  await page.getByText("无法复制小程序入口，请手动复制显示的路径。", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__attemptedReviewClipboard), [sessionReviewPath]);
  assert.equal(await recoverInstanceReview.count(), 1);
  assert.equal(await recoverInstanceReview.isVisible(), true);
  assert.equal(await siblingResource.getByLabel(/场次资源标题/).isEnabled(), true);
  await sessionForm.getByText(sessionReviewPath, { exact: true }).waitFor();
  await recoverInstanceReview.focus();
  await page.keyboard.press("Enter");
  const originalRequest = reviewDialog.locator(".t-descriptions");
  for (const value of [instanceReviewBody.title, instanceReviewBody.description, instanceReviewBody.video_url]) {
    await originalRequest.getByText(value, { exact: true }).waitFor();
  }
  assert.equal(await reviewDialog.getByRole("textbox").count(), 0);
  assert.equal(await reviewDialog.getByRole("link").count(), 0);
  await page.keyboard.press("Escape");
  await reviewDialog.waitFor({ state: "hidden" });
  assert.equal(await recoverInstanceReview.evaluate(node => node === document.activeElement), true);
  assert.equal(writes.length, beforeReviewWrites + 1, "clipboard failure, opening the snapshot, and closing it never dispatch a write");
  console.log("PASS clipboard rejection leaves the exact deep path, independent Session controls, and keyboard-reachable recovery snapshot");

  await page.evaluate(([key, record]) => sessionStorage.setItem(key, record), [legacySessionKey, legacyReviewRecord]);

  instance = { ...instance, status: "archived", version: 25, title: "归档后的活动详情" };
  session = { ...session, status: "archived", title: "归档后的场次详情" };
  failReviewStatus = true;
  await page.setViewportSize({ width: 320, height: 760 });
  await page.reload();
  await page.getByText(/旧版回顾只保存了操作键/).waitFor();
  assert.equal(await page.getByRole("button", { name: `核对场次回顾 ${extraSession.title}`, exact: true }).count(), 0);
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), legacySessionKey), legacyReviewRecord);
  assert.equal(await page.getByText(/已核对.*发布回执/).count(), 0);
  assert.equal(writes.length, beforeReviewWrites + 1);

  const replayReview = reviewDialog.getByRole("button", { name: "核对原请求", exact: true });
  await recoverInstanceReview.click();
  await originalRequest.getByText(instanceReviewBody.title, { exact: true }).waitFor();
  assert.ok(await originalRequest.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), "the original signed link wraps at 320px");
  await page.screenshot({ path: `${artifacts}activity-original-review-request-320.png` });
  assert.equal(await replayReview.evaluate(node => node.tagName), "BUTTON");
  await reviewDialog.getByRole("button", { name: "返回", exact: true }).click();
  assert.equal(writes.length, beforeReviewWrites + 1, "cancelling review recovery does not write");
  await recoverInstanceReview.click();
  await page.evaluate(key => sessionStorage.removeItem(key), instanceReviewKey);
  await replayReview.click();
  await reviewDialog.getByText(/无法核对回顾恢复记录，本次尚未提交/).waitFor();
  assert.equal(writes.length, beforeReviewWrites + 1, "a stale recovery dialog cannot dispatch after its record changes");
  await page.evaluate(([key, value]) => sessionStorage.setItem(key, value), [instanceReviewKey, instanceReviewRecord]);
  replayOverride = { operation: instanceReviewOperation, status: 400, message: "回顾资源外链未通过白名单校验" };
  await replayReview.click();
  await reviewDialog.getByText(/回顾资源外链未通过白名单校验；原回顾请求已保留/).waitFor();
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), instanceReviewKey), instanceReviewRecord);
  replayOverride = { operation: instanceReviewOperation, fields: { title: instance.title } };
  await replayReview.click();
  await reviewDialog.getByText(/回顾发布回执与原请求不匹配/).waitFor();
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), instanceReviewKey), instanceReviewRecord);
  await replayReview.click();
  const instanceReviewFeedback = page.getByText("已核对本期回顾发布回执。", { exact: true });
  await instanceReviewFeedback.waitFor();
  assert.equal(await instanceReviewFeedback.evaluate((node) => Boolean(node.closest(".t-alert--success"))), true);
  const exactInstanceReview = {
    path: reviewResourcePath, operation: instanceReviewOperation, body: instanceReviewBody, raw: instanceReviewRaw,
  };
  assert.deepEqual(writes.slice(beforeReviewWrites + 1), [exactInstanceReview, exactInstanceReview, exactInstanceReview]);
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), instanceReviewKey), null);

  const beforeSessionReplay = writes.length;
  await page.getByRole("button", { name: `核对场次回顾 ${session.title}`, exact: true }).click();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  replayOverride = { operation: uncertainSessionReview.operation, fields: { session_id: extraSession.id } };
  await replayReview.click();
  await reviewDialog.getByText(/回顾发布回执与原请求不匹配/).waitFor();
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), sessionReviewKey), sessionReviewRecord);
  await replayReview.click();
  const sessionReviewFeedback = page.getByText("已核对场次回顾发布回执。", { exact: true });
  await sessionReviewFeedback.waitFor();
  assert.equal(await sessionReviewFeedback.evaluate((node) => Boolean(node.closest(".t-alert--success"))), true);
  assert.deepEqual(writes.slice(beforeSessionReplay), [uncertainSessionReview, uncertainSessionReview]);
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), sessionReviewKey), null);
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), legacySessionKey), legacyReviewRecord);
  await page.getByRole("heading", { name: instance.title, exact: true }).waitFor();
  await page.getByRole("heading", { name: session.title, exact: true }).waitFor();
  console.log("PASS instance and session review storage gates, immutable request bytes, unavailable GET, malformed receipt and retained legacy key");

  const homeSeries = series.find((row) => row.id === instance.series_id);
  assert.ok(homeSeries);
  const homeOperation = uuid(323);
  const homeBody = { home_visible: false, expected_version: homeSeries.version };
  const homeRaw = JSON.stringify(homeBody);
  const homePath = `/admin/series/${homeSeries.id}`;
  const homeKey = `xiangwan-admin:home-visible:${homeSeries.id}:v1`;
  const homeRecord = JSON.stringify({
    owner: isolatedOperatorID, request: JSON.stringify({ operation: homeOperation, body: homeBody }),
  });
  const homeReceipt = { ...homeSeries, home_visible: false, version: homeSeries.version + 1 };
  receipts.set(homeOperation, { intent: { path: homePath, body: homeBody }, raw: homeRaw, value: homeReceipt });
  series = series.map((row) => row.id === homeSeries.id
    ? { ...homeReceipt, status: "archived", version: homeReceipt.version + 1 } : row);
  await page.evaluate(([key, record]) => sessionStorage.setItem(key, record), [homeKey, homeRecord]);
  await page.goto(origin + "/activities/" + instanceID + "?mode=preview");
  const home = page.getByRole("region", { name: "小程序首页展示", exact: true });
  const retryHome = home.getByRole("button", { name: "核对展示设置并重试", exact: true });
  const beforeHome = writes.length;
  replayOverride = { operation: homeOperation, fields: { id: uuid(324) } };
  await retryHome.click();
  await home.getByText(/展示设置回执与原请求不一致/).waitFor();
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), homeKey), homeRecord);
  await workspace.getByRole("button", { name: "发布与场次", exact: true }).click();
  await retryHome.click();
  await home.getByText("系列已归档，首页不展示", { exact: true }).waitFor();
  await home.getByRole("button", { name: "开启此系列首页展示", exact: true }).waitFor();
  assert.equal(await home.getByRole("button", { name: "开启此系列首页展示", exact: true }).isDisabled(), true);
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), homeKey), null);
  const exactHome = { path: homePath, operation: homeOperation, body: homeBody, raw: homeRaw };
  assert.deepEqual(writes.slice(beforeHome), [exactHome, exactHome]);
  assert.deepEqual(errors, []);
  console.log("PASS homepage visibility exact retry after Series archiving and malformed receipt, with fresh edits disabled");
  await context.close();
} finally {
  if (browser) await browser.close();
  if (server) { const exited = new Promise((resolve) => server.once("exit", resolve)); server.kill(); await exited; }
}
