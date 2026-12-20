import { newIsolatedOperatorContext, isolatedOperatorID } from "./isolated-operator-session.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import net from "node:net";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.XIANGWAN_PLAYWRIGHT_MODULE || "playwright");
const appDirectory = fileURLToPath(new URL("../", import.meta.url));
const artifacts =
  process.env.XIANGWAN_VERIFY_ARTIFACTS ||
  fileURLToPath(new URL("../../../.plan/xiangwan-admin-crud/", import.meta.url));

const id = "33333333-3333-4333-8333-333333333333",
  seriesID = "11111111-1111-4111-8111-111111111111";
let server,
  browser,
  lost = false,
  conflict = false;
const templates = [],
  templateWrites = [],
  templateAssignments = [],
  templateArchives = [],
  noticeWrites = [];
let failPolicyRead = false, failTemplateRead = false;
let loseTemplateResponse = true, currentPrivacyVersion = "privacy-test";
const templateReceipts = new Map();
const errors = [],
  writes = [],
  receipts = new Map();
let settings = {
  version: 0,
  series_version: 0,
  enabled: false,
  scope: "series",
  questionnaire: { configured: false, fields: [] },
};
const instance = {
  id,
  series_id: seriesID,
  title: "问卷验收活动",
  status: "draft",
  activity_type: "course",
  quick_tag_codes: [],
  detail_blocks: [],
  presentation_revision: 1,
  publication_version: 0,
  version: 1,
  issue_no: 1,
};
const series = {
  id: seriesID,
  title: "问卷验收系列",
  activity_type: "course",
  status: "active",
  home_visible: true,
  version: 1,
};
const envelope = (data) => ({ code: 0, message: "ok", data });
async function startServer() {
  const port = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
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
    stream.on("data", (data) => {
      log = (log + data).slice(-3000);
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
    }),
    page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname.replace("/api/v1/xiangwan", "");
    const reply = (data) => route.fulfill({ json: envelope(data) });
    if (request.method() === "GET" && path.endsWith("/activity-types"))
      return reply({
        items: [{ code: "course", name: "课程", version: 1, series_count: 0, reference_count: 0 }],
      });
    if (request.method() === "GET") {
      if (path === "/public-policies") {
        if (failPolicyRead) { failPolicyRead = false; return route.fulfill({status:503,json:{code:503,message:"isolated policy read unavailable"}}); }
        return reply({published_versions:[{kind:"privacy",version:currentPrivacyVersion}]});
      }
      if (path === "/admin/auth/status")
        return reply({
          enabled: true,
          authenticated: true,
          principal_id: isolatedOperatorID,
          grants: [{ capability: "super_admin", scope_type: "tenant" }],
        });
      if (path === "/admin/questionnaire-templates") {
        if (failTemplateRead) {
          failTemplateRead = false;
          return route.fulfill({ status: 503, json: { code: 503, message: "isolated template read unavailable" } });
        }
        return reply({ items: templates, total: templates.length, page: 1, page_size: 100 });
      }
      if (path === "/admin/series")
        return reply({ items: [series], total: 1, page: 1, page_size: 100 });
      if (path === `/admin/series/${seriesID}/questionnaire-default`)
        return reply({ ...settings, scope: "series" });
      if (path === "/admin/instances") {
        return reply({ items: [{ instance, series_title: series.title }], total: 1, page: 1, page_size: 100 });
      }
      if (path === `/admin/instances/${id}`)
        return reply({ instance, series, sessions: [], questionnaire: settings.questionnaire });
      if (path.endsWith("/questionnaire-settings")) return reply(settings);
      if (path.endsWith("/leaders")) return reply({ version: 0, items: [] });
      if (path.endsWith("/previous-review"))
        return reply({ version: 0, selected_instance_id: null, selected: null });
      if (path.endsWith("/review-status"))
        return reply({
          public_review_eligible: false,
          public_review_available: false,
          sessions: [],
        });
      return reply({ items: [], total: 0, page: 1, page_size: 100 });
    }
    if (
      (path === "/admin/questionnaire-templates" && request.method() === "POST") ||
      (path === "/admin/questionnaire-templates/66666666-6666-4666-8666-666666666666" &&
        request.method() === "PATCH")
    ) {
      const body = request.postDataJSON();
      assert.ok(request.headers()["idempotency-key"]);
      assert.ok(request.headers()["x-xiangwan-csrf-token"]);
      const key = request.headers()["idempotency-key"];
      const prior = templateReceipts.get(key);
      if (prior) { assert.deepEqual(body, prior.body, "template retry keeps exact original bytes"); return reply(prior.value); }
      templateWrites.push(body);
      const value = {
        ...body,
        id: "66666666-6666-4666-8666-666666666666",
        version: request.method() === "POST" ? 1 : body.expected_version + 1,
        status: "active",
      };
      if (request.method() === "POST") templates.push(value);
      else {
        assert.equal(body.expected_version, templates[0].version);
        templates[0] = value;
      }
      templateReceipts.set(key, { body, value });
      if (loseTemplateResponse) { loseTemplateResponse = false; return route.abort("connectionreset"); }
      return reply(value);
    }
    if (path === "/admin/questionnaire-templates/66666666-6666-4666-8666-666666666666/assignments" && request.method() === "POST") {
      const body = request.postDataJSON();
      const operation = request.headers()["idempotency-key"];
      assert.ok(operation);
      assert.ok(request.headers()["x-xiangwan-csrf-token"]);
      templateAssignments.push({ body, operation });
      if (templateAssignments.length > 1) {
        assert.deepEqual(templateAssignments.at(-1), templateAssignments[0]);
        return reply({ version: 1 });
      }
      assert.deepEqual(body, {
        instance_id: id,
        expected_instance_version: instance.version,
        expected_template_version: templates[0].version,
        expected_assignment_version: settings.version,
      });
      return route.abort("connectionreset");
    }
    if (path === "/admin/questionnaire-templates/66666666-6666-4666-8666-666666666666" && request.method() === "DELETE") {
      const body = request.postDataJSON();
      assert.ok(request.headers()["idempotency-key"]);
      assert.ok(request.headers()["x-xiangwan-csrf-token"]);
      assert.equal(body.expected_version, templates[0].version);
      templateArchives.push(body);
      return reply({ ...templates.shift(), status: "archived" });
    }
    if (path === `/admin/instances/${id}` && request.method() === "PATCH") {
      const body = request.postDataJSON();
      assert.ok(request.headers()["idempotency-key"]);
      assert.equal(body.expected_presentation_revision, instance.presentation_revision);
      noticeWrites.push(body);
      if (body.detail_blocks) instance.detail_blocks = body.detail_blocks;
      if (body.registration_settings) instance.registration_settings = { ...body.registration_settings, notice_version: 1 };
      instance.presentation_revision++;
      return reply(instance);
    }
    assert.equal(path, `/admin/instances/${id}/questionnaire-settings`);
    assert.equal(request.method(), "PUT");
    const body = request.postDataJSON(),
      operation = request.headers()["idempotency-key"];
    assert.ok(operation);
    writes.push({ body, operation });
    if (receipts.has(operation)) {
      assert.deepEqual(body, receipts.get(operation).body);
      return reply(receipts.get(operation).value);
    }
    if (conflict) {
      conflict = false;
      settings.version++;
      settings.questionnaire.fields[0].label = "同事保存的新标题";
      return route.fulfill({ status: 409, json: { code: 409, message: "问卷版本已变化" } });
    }
    assert.equal(body.expected_version, settings.version);
    settings = {
      version: settings.version + 1,
      series_version: settings.series_version + (body.scope === "series" ? 1 : 0),
      enabled: body.enabled,
      scope: body.scope,
      questionnaire: {
        configured: body.fields.length > 0,
        questionnaire_version_id: operation,
        privacy_purpose: body.privacy_purpose,
        privacy_policy_version: body.privacy_policy_version,
        fields: body.fields.map((f, i) => ({
          ...f,
          field_id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(i + 1).padStart(12, "0")}`,
        })),
      },
    };
    receipts.set(operation, { body, value: structuredClone(settings) });
    if (lost) {
      lost = false;
      return route.abort("failed");
    }
    return reply(settings);
  });
  const editor = () => page.locator("#activity-questionnaire"),
    open = async () => {
      await page.goto(`${origin}/activities/${id}`);
      await editor().getByRole("button", { name: "编辑问卷", exact: true }).click();
    },
    save = async () => {
      await editor().getByRole("button", { name: "保存问卷", exact: true }).click();
      await editor().getByText("报名问卷已保存。", { exact: true }).waitFor();
    };
  const fieldType = (card) => card.getByRole("combobox", { name: "字段类型", exact: true });
  const chooseFieldType = async (card, name) => {
    await fieldType(card).click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  await open();
  await editor().getByText("启用报名问卷", { exact: true }).click();
  assert.equal(await editor().getByLabel("启用报名问卷", { exact: true }).isChecked(), true);
  await editor().getByRole("button", { name: "保存问卷", exact: true }).click();
  await editor().getByText("启用问卷时请至少添加一个问题", { exact: true }).waitFor();
  assert.equal(writes.length, 0);
  await editor().getByRole("button", { name: "添加报名字段", exact: true }).click();
  await editor().getByLabel("字段标题", { exact: false }).fill("你的期待");
  await editor()
    .getByLabel(/^最少字数/)
    .fill("3");
  await editor()
    .getByLabel(/字数上限/)
    .fill("50");
  await editor().getByText("必填", { exact: true }).click();
  assert.equal(await editor().getByRole("checkbox", { name: "必填", exact: true }).isChecked(), true);
  await editor().getByLabel("隐私政策版本", { exact: true }).fill("privacy-test");
  await save();
  assert.equal(writes[0].body.scope, "series");
  assert.equal(writes[0].body.fields[0].required, true);
  assert.equal(writes[0].body.fields[0].min_length, 3);
  assert.equal(writes[0].body.fields[0].max_length, 50);
  console.log("PASS questionnaire enable, validation and initial series configuration");
  await editor().getByRole("button", { name: "编辑问卷", exact: true }).click();
  const saveQuestionnaire = editor().getByRole("button", { name: "保存问卷", exact: true });
  assert.equal(await saveQuestionnaire.isDisabled(), true);
  const existingTitle = editor().getByLabel("字段标题", { exact: false });
  await existingTitle.fill(" 你的期待 ");
  assert.equal(await saveQuestionnaire.isDisabled(), true);
  assert.equal(writes.length, 1);
  console.log("PASS unchanged questionnaire cannot create a new version in the editor");
  await editor().getByRole("button", { name: "添加报名字段", exact: true }).click();
  const cards = editor().locator("article");
  await cards.nth(1).getByLabel("字段标题", { exact: false }).fill("喜欢的话题");
  await chooseFieldType(cards.nth(1), "多选");
  await cards.nth(1).getByLabel("选项 1 名称", { exact: true }).fill("AI");
  await cards.nth(1).getByLabel("选项 2 名称", { exact: true }).fill("产品");
  await cards.nth(1).getByRole("button", { name: "上移", exact: true }).click();
  await editor().getByRole("combobox", { name: "适用范围", exact: true }).click();
  await page.getByRole("option", { name: "仅本场", exact: true }).click();
  await save();
  assert.equal(writes.at(-1).body.fields[0].type, "multiple_choice");
  assert.equal(writes.at(-1).body.scope, "instance");
  console.log("PASS question type, options, required, reorder and instance override");
  await editor().getByRole("button", { name: "编辑问卷", exact: true }).click();
  await cards.nth(0).getByRole("button", { name: "删除字段", exact: true }).click();
  lost = true;
  await editor().getByRole("button", { name: "保存问卷", exact: true }).click();
  await editor().getByText("保存结果未知。题目已保留，请用原操作重试。", { exact: true }).waitFor();
  const frozenType = fieldType(cards.first());
  assert.equal(await frozenType.isDisabled(), true);
  await frozenType.locator("..").click({ force: true });
  assert.equal(await frozenType.getAttribute("aria-expanded"), "false");
  assert.equal(await page.getByRole("listbox").count(), 0);
  const before = writes.at(-1);
  await page.reload();
  await editor().getByRole("button", { name: "使用原操作重试", exact: true }).click();
  await editor().getByText("报名问卷已保存。", { exact: true }).waitFor();
  assert.deepEqual(writes.at(-1), before);
  console.log("PASS delete and exact frozen operation recovery after reload");
  await editor().getByRole("button", { name: "编辑问卷", exact: true }).click();
  await editor().getByLabel("字段标题", { exact: false }).fill("保留我的本地编辑");
  conflict = true;
  await editor().getByRole("button", { name: "保存问卷", exact: true }).click();
  await editor().getByRole("button", { name: "重新读取问卷", exact: true }).waitFor();
  assert.equal(
    await editor().getByRole("button", { name: "保存问卷", exact: true }).isDisabled(),
    true,
  );
  await editor().getByRole("button", { name: "重新读取问卷", exact: true }).click();
  await editor()
    .getByText("已读取当前版本，保留你的编辑，请核对后保存。", { exact: true })
    .waitFor();
  assert.equal(await editor().getByLabel("字段标题", { exact: false }).inputValue(), "保留我的本地编辑");
  await editor().getByText("启用报名问卷", { exact: true }).click();
  assert.equal(await editor().getByLabel("启用报名问卷", { exact: true }).isChecked(), false);
  await save();
  assert.equal(settings.enabled, false);
  assert.equal(writes.at(-1).body.fields[0].label, "保留我的本地编辑");
  console.log("PASS conflict reload gate, retained edits and disable");
  await page.setViewportSize({ width: 390, height: 844 });
  await editor().getByRole("button", { name: "编辑问卷", exact: true }).click();
  const mobileTitle = editor().getByLabel("字段标题", { exact: false });
  await mobileTitle.fill("");
  const priorWrites = writes.length;
  await saveQuestionnaire.click();
  const mobileFeedback = editor().locator(".questionnaire-settings-feedback[role=alert]");
  await mobileFeedback.waitFor();
  await page.waitForFunction(() => document.activeElement?.matches(".questionnaire-settings-feedback[role=alert]"));
  const feedbackBounds = await mobileFeedback.boundingBox();
  assert.ok(feedbackBounds && feedbackBounds.y >= 0 && feedbackBounds.y + feedbackBounds.height <= 844);
  assert.equal(writes.length, priorWrites);
  await page.screenshot({
    path: artifacts + "fifth-part-questionnaire-mobile.png",
    fullPage: true,
  });
  await mobileTitle.fill("手机端修正后的问题");
  await save();
  assert.equal(writes.length, priorWrites + 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  console.log("PASS questionnaire mobile layout, visible validation feedback, correction and no runtime errors");
  failPolicyRead = true;
  await page.goto(`${origin}/questionnaire-templates`);
  await page.getByRole('alert').filter({hasText:'当前隐私政策版本读取失败'}).waitFor();
  await page.getByLabel(/模板名称/).fill("报名问卷模板");
  await page.getByRole('button',{name:'重试读取隐私政策版本',exact:true}).click();
  await page.waitForFunction(() => [...document.querySelectorAll('label')].find(n => n.textContent.includes('隐私政策版本'))?.querySelector('input')?.value === 'privacy-test');
  assert.equal(await page.getByLabel(/模板名称/).inputValue(),"报名问卷模板","policy retry cannot overwrite edited template data");
  console.log('PASS new template reads published privacy version and retry preserves input');
  const templateCards = page.locator(".questionnaire-field-card");
  await templateCards
    .first()
    .getByLabel(/字段标题/)
    .fill("你的行业");
  const templateType = fieldType(templateCards.first());
  await templateType.press("ArrowDown");
  await page.getByRole("listbox").waitFor();
  assert.equal(await templateType.getAttribute("aria-expanded"), "true");
  await templateType.press("Escape");
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  await chooseFieldType(templateCards.first(), "单选");
  await templateCards.first().getByLabel("选项 1 名称", { exact: true }).fill("互联网");
  await templateCards.first().getByLabel("选项 2 名称", { exact: true }).fill("教育");
  await chooseFieldType(templateCards.first(), "多选");
  assert.equal(
    await templateCards.first().getByLabel("选项 1 名称", { exact: true }).inputValue(),
    "互联网",
  );
  await templateCards
    .first()
    .getByLabel(/最多选择/)
    .fill("3");
  await templateCards.first().getByRole("button", { name: "删除选项", exact: true }).nth(1).click();
  assert.equal(
    await templateCards
      .first()
      .getByLabel(/最多选择/)
      .inputValue(),
    "2",
  );
  await templateCards.first().getByRole("button", { name: "添加选项", exact: true }).click();
  await templateCards.first().getByLabel("选项 2 名称", { exact: true }).fill("教育");
  await page.getByRole("button", { name: "添加报名字段", exact: true }).click();
  await templateCards
    .nth(1)
    .getByLabel(/字段标题/)
    .fill("你的期待");
  await templateCards.nth(1).getByRole("button", { name: "上移", exact: true }).click();
  await templateCards.first().getByText("小程序题目：1、你的期待", { exact: true }).waitFor();
  await page.getByLabel(/模板名称/).fill("");
  await page.getByRole("button", { name: "创建模板", exact: true }).click();
  await page.locator('.questionnaire-template-actions').getByRole('status').waitFor();
  await page.waitForFunction(() => document.activeElement?.closest('label')?.textContent.includes('模板名称'));
  assert.equal(templateWrites.length,0,"invalid template must not publish a partial definition");
  assert.equal(await page.getByText("模板读取失败，请重试。", { exact: true }).count(), 0,
    "a form validation failure must not report a successful empty template read as failed");
  await page.getByText("暂无模板", { exact: true }).waitFor();
  await page.getByLabel(/模板名称/).fill("报名问卷模板");
  assert.equal(await page.locator('#questionnaire-template-error').count(),0,"corrected input clears the obsolete template error");
  assert.equal(await page.getByLabel(/模板名称/).inputValue(),"报名问卷模板","correcting a validation error must retain the first edit");
  console.log('PASS template feedback stays at the save button and focuses the missing field');
  await templateCards
    .first()
    .getByLabel(/^最少字数/)
    .fill("100");
  await templateCards.nth(1).getByText("小程序题目：2、你的行业", { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await templateCards
    .first()
    .getByLabel(/^最少字数/)
    .evaluate((input) => input.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: artifacts + "review-minimum-length-390-20261009.png" });
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    if (width <= 760)
      await page.waitForFunction(
        () => document.querySelector("#admin-sidebar").getBoundingClientRect().right <= 0,
      );
    await templateCards.nth(1).scrollIntoViewIfNeeded();
    await page.screenshot({ path: artifacts + `questionnaire-library-${width}-20261008.png` });
  }
  const advanced = templateCards.first().getByRole("button", { name: "高级设置：字段与选项编码" });
  await advanced.press("Enter");
  assert.equal(await advanced.getAttribute("aria-expanded"), "true");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "字段编码");
  await templateCards.first().getByLabel("字段编码", { exact: true }).fill("A");
  await templateCards
    .first()
    .getByText(/字段编码须以小写字母开头/)
    .waitFor();
  await page.getByRole("button", { name: "创建模板", exact: true }).click();
  assert.equal(templateWrites.length, 0);
  await templateCards.first().getByLabel("字段编码", { exact: true }).fill("expectation");
  assert.equal(await templateCards.first().getByLabel("字段编码", { exact: true }).inputValue(),"expectation");
  await page.getByRole("button", { name: "创建模板", exact: true }).click();
  await page.locator('.questionnaire-template-actions').getByRole('button',{name:'核对结果并重试',exact:true}).waitFor();
  currentPrivacyVersion = "privacy-next";
  await page.locator('.questionnaire-template-actions').getByRole('button',{name:'核对结果并重试',exact:true}).click();
  await page.getByText("模板已保存为新版本，历史报名不受影响。", { exact: true }).waitFor();
  assert.equal(templateWrites.length, 1);
  assert.equal(templateWrites[0].privacy_policy_version,"privacy-test","policy refresh cannot replace an unknown template request");
  console.log('PASS template footer retries its committed unknown write without changing the original policy or payload');
  assert.deepEqual(
    templateWrites[0].fields.map((field) => [field.label, field.sort_order]),
    [
      ["你的期待", 0],
      ["你的行业", 1],
    ],
  );
  assert.deepEqual(
    templateWrites[0].fields[1].options.map((option) => option.code),
    ["option_1", "option_2", "other_1"],
  );
  assert.equal(templateWrites[0].fields[1].options[2].allow_input, true);
  assert.equal(
    await templateCards.nth(1).getByLabel("选项 3 名称", { exact: true }).getAttribute("readonly"),
    "",
  );
  assert.equal(
    await templateCards
      .nth(1)
      .getByRole("button", { name: "删除选项", exact: true })
      .nth(2)
      .isDisabled(),
    true,
  );
  await page.reload();
  await page.getByRole("button", { name: "编辑模板", exact: true }).click();
  const templateTitle = page.getByRole("heading", { name: "编辑：报名问卷模板", exact: true });
  await page.waitForFunction(() => document.activeElement?.matches(".questionnaire-template-editor-title"));
  const editorTitleBounds = await templateTitle.boundingBox();
  assert.ok(editorTitleBounds && editorTitleBounds.y >= 0 && editorTitleBounds.y + editorTitleBounds.height <= 844);
  await templateCards.nth(1).getByLabel("选项 2 名称", { exact: true }).waitFor();
  assert.equal(
    await templateCards.nth(1).getByLabel("选项 2 名称", { exact: true }).inputValue(),
    "教育",
  );
  assert.equal(
    await templateCards
      .first()
      .getByLabel(/^最少字数/)
      .inputValue(),
    "100",
  );
  await templateCards
    .first()
    .getByLabel(/字数上限/)
    .fill("50");
  await page.getByRole("button", { name: "保存新版本", exact: true }).click();
  await templateCards.first().getByText("第 1 个文本字段的最少字数无效", { exact: true }).waitFor();
  assert.equal(templateWrites.length, 1, "invalid minimum/maximum does not write");
  await templateCards
    .first()
    .getByLabel(/^最少字数/)
    .fill("0");
  await page.getByRole("button", { name: "保存新版本", exact: true }).click();
  await page.getByText("模板已保存为新版本，历史报名不受影响。", { exact: true }).waitFor();
  assert.equal(templateWrites.at(-1).fields[0].min_length, null);
  assert.equal(templateWrites.at(-1).fields[0].max_length, 50);
  await page.reload();
  await page.getByRole("button", { name: "编辑模板", exact: true }).click();
  assert.equal(
    await templateCards
      .first()
      .getByLabel(/^最少字数/)
      .inputValue(),
    "",
  );
  assert.equal(
    await templateCards
      .first()
      .getByLabel(/字数上限/)
      .inputValue(),
    "50",
  );
  console.log(
    "PASS template limits: retained minimum, repair after lower maximum, zero clears limit, saved reload",
  );
  console.log(
    "PASS template library shared editor, reordering, advanced code validation, choice preservation and saved reload",
  );
  await page.goto(`${origin}/questionnaire-templates`);
  await page.waitForFunction(() => [...document.querySelectorAll('label')].find(n => n.textContent.includes('隐私政策版本'))?.querySelector('input')?.value === 'privacy-next');
  assert.equal(await page.getByText('有未保存修改，请先保存模板再复制。',{exact:true}).count(),0,"automatic policy fill does not create false unsaved edits");
  await page.getByRole('button',{name:'编辑模板',exact:true}).click();
  assert.equal(await page.getByLabel(/隐私政策版本/).inputValue(),'privacy-test',"editing a saved template keeps its historical policy version");
  console.log('PASS current policy applies only to a new template without overwriting a saved version or false dirty state');
  failTemplateRead = true;
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.getByText("模板读取失败，请重试。", { exact: true }).waitFor();
  assert.equal(await page.getByLabel(/模板名称/).inputValue(), "报名问卷模板", "list failure retains the loaded editor");
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.getByRole("button", { name: "编辑模板", exact: true }).waitFor();
  assert.equal(await page.getByText("模板读取失败，请重试。", { exact: true }).count(), 0);
  console.log("PASS template list read error and retry stay independent of form validation");
  await page.goto(`${origin}/activities/${id}`);
  await editor().getByRole("button", { name: "编辑问卷", exact: true }).click();
  const picker = editor().getByRole("combobox", { name: "从现有模板带入", exact: true });
  await picker.click();
  await page.getByRole("option", { name: "报名问卷模板", exact: true }).click();
  assert.equal(await picker.inputValue(), "");
  assert.equal(await cards.count(), 2);
  assert.equal(await cards.nth(1).getByLabel("选项 2 名称", { exact: true }).inputValue(), "教育");
  assert.equal(await editor().getByLabel("隐私政策版本", { exact: true }).inputValue(), "privacy-test");
  assert.equal(await editor().getByRole("link", { name: "管理问卷库" }).getAttribute("href"), "/questionnaire-templates");
  await editor().getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("dialog", { name: "放弃未保存的修改", exact: true })
    .getByRole("button", { name: "放弃修改", exact: true }).click();
  await editor().getByText("手机端修正后的问题", { exact: false }).waitFor();
  console.log("PASS template picker copies the draft and policy, resets the choice, and cancels without saving");
  const details = page.locator("#activity-group-join");
  await details.getByRole("button", { name: "编辑报名设置", exact: true }).click();
  await details
    .getByLabel("须知内容（可选）", { exact: true })
    .fill("请提前 10 分钟到场\n携带电脑");
  await details.getByRole("button", { name: "保存报名设置", exact: true }).click();
  await details.getByText("报名设置已保存，须知与正文分别维护。", { exact: true }).waitFor();
  assert.equal(noticeWrites[0].registration_settings.notice_text, "请提前 10 分钟到场\n携带电脑");
  assert.equal(noticeWrites[0].detail_blocks, undefined, "editing a notice must not replace the body");
  assert.deepEqual(instance.detail_blocks, []);
  await page.reload();
  await details.getByRole("button", { name: "编辑报名设置", exact: true }).click();
  assert.equal(
    await details.getByLabel("须知内容（可选）", { exact: true }).inputValue(),
    "请提前 10 分钟到场\n携带电脑",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(
    () => document.querySelector("#admin-sidebar").getBoundingClientRect().right <= 0,
  );
  await details.getByLabel("须知内容（可选）", { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: artifacts + "activity-notice-mobile-20261008.png" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log(
    "PASS explicit activity notice entry, existing versioned save and read-back at mobile width",
  );
  await page.goto(`${origin}/questionnaire-templates`);
  const editTemplate = page.getByRole("button", { name: "编辑模板", exact: true });
  await editTemplate.press("Enter");
  const description = page.getByRole("textbox", { name: "模板说明", exact: true });
  await description.fill("本地未保存说明");
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await editTemplate.waitFor();
  assert.equal(await description.inputValue(), "本地未保存说明");
  assert.equal(await page.getByRole("dialog").count(), 0);
  await page.getByRole("button", { name: "新建模板", exact: true }).click();
  const discard = page.getByRole("dialog", { name: "确认放弃修改" });
  await discard.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(await description.inputValue(), "本地未保存说明");
  await editTemplate.click();
  await discard.getByRole("button", { name: "放弃修改", exact: true }).click();
  assert.equal(await description.inputValue(), "");
  console.log("PASS template list refresh preserves input and editor switch requires explicit discard");

  const target = page.getByRole("combobox", { name: "目标期次", exact: true });
  const startAssignment = page.getByRole("button", { name: "复制并启用", exact: true });
  assert.equal(await startAssignment.isDisabled(), true);
  await target.click();
  await target.fill("问卷验收活动");
  await page.getByRole("option", { name: "问卷验收活动 · 问卷验收系列", exact: true }).click();
  await startAssignment.click();
  const assignment = page.getByRole("dialog", { name: "确认复制问卷" });
  await assignment.getByText(/报名问卷模板.*问卷验收活动/).waitFor();
  await page.screenshot({ path: artifacts + "questionnaire-template-copy-mobile.png" });
  await assignment.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(templateAssignments.length, 0);
  await startAssignment.click();
  await assignment.getByRole("button", { name: "复制并启用", exact: true }).click();
  const retryAssignment = page.locator(".questionnaire-template-actions").getByRole("button", { name: "核对结果并重试", exact: true });
  await retryAssignment.waitFor();
  await page.reload();
  await retryAssignment.click();
  await page.getByText(/已将保存的模板版本复制到目标期次/).waitFor();
  assert.equal(templateAssignments.length, 2);
  assert.deepEqual(templateAssignments[1], templateAssignments[0]);

  const startArchive = page.getByRole("button", { name: "归档模板", exact: true });
  await startArchive.press("Enter");
  const archive = page.getByRole("dialog", { name: "确认归档模板" });
  await archive.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(templateArchives.length, 0);
  await startArchive.click();
  await archive.getByRole("button", { name: "归档模板", exact: true }).click();
  await page.getByText("暂无模板", { exact: true }).waitFor();
  assert.equal(templateArchives.length, 1);
  console.log("PASS searchable target, explicit copy and archive confirmations, and exact assignment retry after reload");

  await page.goto(`${origin}/activities/new?series_id=${seriesID}`);
  const inheritedType = fieldType(editor().locator("article").first());
  await inheritedType.waitFor();
  assert.equal(await inheritedType.isDisabled(), true);
  assert.equal(
    await editor().getByRole("combobox", { name: "从现有模板带入", exact: true }).isDisabled(),
    true,
  );
  const inheritSeriesQuestionnaire = editor().getByRole("checkbox", { name: "沿用系列问卷配置", exact: true });
  assert.equal(await inheritSeriesQuestionnaire.isChecked(), true);
  await inheritSeriesQuestionnaire.press("Space");
  assert.equal(await inheritSeriesQuestionnaire.isChecked(), false);
  await inheritedType.press("ArrowDown");
  const multilineOption = page.getByRole("option", { name: "多行文本", exact: true });
  const multilineID = await multilineOption.getAttribute("id");
  for (let i = 0; i < 5 && await inheritedType.getAttribute("aria-activedescendant") !== multilineID; i++) {
    await inheritedType.press("ArrowDown");
  }
  assert.equal(await inheritedType.getAttribute("aria-activedescendant"), multilineID);
  await inheritedType.press("Enter");
  assert.equal(await inheritedType.getAttribute("data-selected-value"), "multiline");
  assert.equal(await editor().getByRole("spinbutton", { name: "字数上限" }).getAttribute("max"), "2000");
  assert.equal(await page.locator("form.activity-editor-page").getAttribute("data-validation-attempted"), null);
  console.log("PASS activity creation protects inherited questionnaire fields and supports keyboard selection without submitting");
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server?.kill();
}
