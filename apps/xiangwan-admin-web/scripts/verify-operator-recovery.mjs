// Review regressions against a production build and isolated API contracts.
// Run: node scripts/verify-review-regressions.mjs (from this app).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import net from "node:net";
import { chooseActivityOption, newIsolatedOperatorContext } from "./isolated-operator-session.mjs";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.XIANGWAN_PLAYWRIGHT_MODULE || "playwright");
const cwd = fileURLToPath(new URL("../", import.meta.url));
const artifacts = fileURLToPath(new URL("../../../.plan/xiangwan-admin-crud/", import.meta.url));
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
  async function session({ storageBlocked = false, otherOwner = false, activity = false, loseStage = "", draftDeletion = false } = {}) {
    const context = await newIsolatedOperatorContext(browser, origin, {
      viewport: { width: 390, height: 844 },
      serviceWorkers: "block",
    });
    const errors = [],
      writes = [],
      receipts = new Map();
    let rejectWrite = 0;
    let draftDeleted = false;
    let refund = {case_id:id(90),order_id:id(91),registration_id:id(92),instance_id:id(10),session_id:id(30),series_title:"系列",instance_title:"退款恢复测试",session_title:"测试场次",contact_name:"测*",contact_phone:"138****0000",status:"pending_manual",reason_code:"user_cancelled",requested_refund_cents:"100",successful_refund_cents:"0",version:1,created_at:"2026-10-27T00:00:00Z",updated_at:"2026-10-27T00:00:00Z"};
    let beforeIdentityReply = null;
    let stageLost = false;
    let lose = !activity,
      person = null,
      createdSeries = activity ? {id:id(1),title:"测试系列",activity_type:"course",status:"active",version:1,home_visible:true} : null;
    let template = {
      id: id(70),
      version_id: id(71),
      name: "已保存模板",
      description: "",
      privacy_purpose: "用于报名",
      privacy_policy_version: "privacy-v1",
      version: 1,
      status: "active",
      fields: [
        {
          field_id: id(72),
          code: "expectation",
          type: "single_line",
          label: "期待什么",
          help_text: "",
          required: false,
          max_length: 100,
          options: [],
        },
      ],
    };
    if (storageBlocked)
      await context.addInitScript(() => {
        for (const method of ["getItem", "setItem", "removeItem"])
          Object.defineProperty(Storage.prototype, method, {
            value() {
              throw new DOMException("disabled", "SecurityError");
            },
          });
      });
    if (otherOwner)
      await context.addInitScript(
        ({ owner, operation }) =>
          sessionStorage.setItem(
            "xiangwan:operator-write:people:v1",
            JSON.stringify({
              version: 1,
              owner,
              operation,
              kind: "profile.create",
              label: "原账号新增人物",
              path: "/people",
              method: "POST",
              body: JSON.stringify({ display_name: "原账号人物", headline: "", introduction: "" }),
            }),
          ),
        { owner: id(98), operation: id(97) },
      );
    await context.route("**/api/v1/xiangwan/**", async (route) => {
      const request = route.request(),
        path = new URL(request.url()).pathname.replace("/api/v1/xiangwan/admin", ""),
        method = request.method();
      const reply = (data) => route.fulfill({ json: { code: 0, message: "ok", data } }),
        paged = (items) => reply({ items, total: items.length, page: 1, page_size: 100 });
      if(path.endsWith("/presentation-roles") && request.method()==="GET") return route.fulfill({json:{code:0,message:"ok",data:{items:[["leader","本场领队"],["host","主持人"],["speaker","分享嘉宾"],["invited_guest","特邀嘉宾"],["partner","协办伙伴"],["other","其他"]].map(([code,name])=>({code,name,active:true,version:0,reference_count:0}))}}});
    if (path === "/auth/status") {
        const callback = beforeIdentityReply;
        beforeIdentityReply = null;
        if (callback) await callback();
        return reply({
          enabled: true,
          authenticated: true,
          principal_id: id(99),
          grants: [{ capability: "super_admin", scope_type: "tenant" }],
        });
      }
      if (path === "/users/search") return paged([]);
      if (method === "GET") {
        if(path.endsWith("/automatic-execution")) return reply({available:false,unavailable_reason:"isolated automatic off"});
        if (path === `/refund-cases/${id(90)}`) return reply({case:refund,events:[]});
        if (path === "/coupon-corrections") return reply({items:[],total:0,page:1,page_size:50,as_of:"2026-10-27T00:00:00Z"});
        if (path.endsWith("/public-policies"))
          return reply({ published_versions: [{ kind: "privacy", version: "privacy-v1" }] });
        if (path === "/activity-types")
          return reply({
            items: [
              { code: "course", name: "课程", version: 1, series_count: 0, reference_count: 0 },
            ],
          });
        if (path === "/brand-profile") return reply({ quick_tags: [] });
        if (path === "/series") return paged(createdSeries ? [createdSeries] : []);
        if (path.endsWith("/questionnaire-default"))
          return reply({
            version: 0,
            series_version: 0,
            enabled: false,
            scope: "series",
            questionnaire: { configured: false, fields: [] },
          });
        if (path.endsWith("/review-candidates")) return reply({ items: [] });
        if (path === "/people") return paged(person ? [person] : []);
        if (path === "/instances")
          return paged(draftDeleted ? [] : [
            {
              instance: { ...instance(10), status: "draft", ...(draftDeletion ? { version: 9, publication_version: 0 } : {}) },
              series_title: "系列",
              session_count: 0,
            },
          ]);
        if (path.endsWith("/roles")) return reply({ items: [] });
        if (path === "/questionnaire-templates")
          return paged(template.status === "active" ? [template] : []);
        if (path === `/instances/${id(10)}`)
          return reply({
            instance: { ...instance(10), status: "draft", version: 9 },
            series: { id: id(1) },
            sessions: [],
          });
        if (path.endsWith("/questionnaire-settings"))
          return reply({ version: 3, series_version: 2, enabled: true, scope: "instance" });
        throw Error(`Unexpected isolated read ${path}`);
      }
      const body = request.postData(),
        operation = request.headers()["idempotency-key"];
      writes.push({ path, method, body, operation });
      assert.equal(request.headers()["x-xiangwan-csrf-token"], "isolated-admin-csrf");
      if (draftDeletion && path === `/instances/${id(10)}/deletions`) {
        assert.equal(method, "POST");
        if (writes.length === 2)
          return route.fulfill({ status: 409, json: { code: 409, message: "回执暂未确认" } });
        draftDeleted = writes.length === 3;
        return reply({ instance_id: draftDeleted ? id(10) : id(11), version: 10, deleted_at: "2026-10-27T00:00:00Z" });
      }
      if (rejectWrite)
        return route.fulfill({
          status: rejectWrite,
          json: { code: 30601, message: "登录或权限已变化" },
        });
      if (!receipts.has(operation)) {
        const value = JSON.parse(body);
        let result;
        if (path === "/series")
          result = createdSeries = {
            id: id(20),
            title: value.title,
            activity_type: value.activity_type,
            status: "active",
            version: 1,
            home_visible: true,
          };
        else if (path === "/instances")
          result = {...instance(10), status:"draft"};
        else if (path === `/instances/${id(10)}/sessions`)
          result = {id:id(30),version:1};
        else if (path === "/people")
          result = person = {
            id: id(60),
            display_name: value.display_name,
            headline: value.headline,
            introduction: value.introduction,
            version: 1,
            profile_status: "draft",
            moderation_status: "pending",
            has_active_binding: false,
          };
        else if (path === `/questionnaire-templates/${id(70)}` && method === "PATCH")
          result = template = { ...template, ...value, version: template.version + 1 };
        else if (path === `/questionnaire-templates/${id(70)}` && method === "DELETE")
          result = template = { ...template, status: "archived", version: template.version + 1 };
        else if (path.endsWith("/assignments"))
          result = { configured: true, questionnaire_version_id: id(80), fields: template.fields };
        else if (path === `/refund-cases/${id(90)}/actions`) {
          assert.equal(value.action,"start");
          assert.equal(value.expected_version,1);
          refund={...refund,status:"processing",version:2};
          result={case_id:refund.case_id,status:refund.status,version:2,successful_refund_cents:"0",event_sequence:1};
        }
        else throw Error(`Unexpected isolated effect ${path}`);
        receipts.set(operation, result);
      }
      if (!stageLost && loseStage && path === (loseStage === "instance" ? "/instances" : `/instances/${id(10)}/sessions`)) {
        stageLost = true;
        return route.abort("failed");
      }
      if (lose) {
        lose = false;
        return route.abort("failed");
      }
      return reply(receipts.get(operation));
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (dialog) => dialog.accept());
    return {
      context,
      page,
      errors,
      writes,
      receipts,
      onNextIdentity: (callback) => {
        beforeIdentityReply = callback;
      },
      reject: (status) => {
        rejectWrite = status;
      },
      lose: () => {
        lose = true;
      },
    };
  }
  await check("account cookie changed during identity read prevents any write", async () => {
    const s = await session();
    try {
      await s.page.goto(origin + "/people");
      await s.page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
      await s.page.getByLabel(/姓名\/显示名称/).fill("账号切换不得提交");
      await s.page.getByRole("button", { name: "创建资料", exact: true }).waitFor();
      s.onNextIdentity(async () => {
        await s.context.addCookies([
          {
            name: "__Host-xiangwan_admin_csrf",
            value: "different-session",
            url: origin.replace(/^http:/, "https:") + "/",
            secure: true,
            sameSite: "Lax",
          },
        ]);
      });
      await s.page.getByRole("button", { name: "创建资料", exact: true }).click();
      await s.page.getByText(/登录状态已改变，请重新登录并核对原操作/).waitFor();
      assert.equal(s.writes.length, 0);
      assert.equal(
        await s.page.evaluate(() => sessionStorage.getItem("xiangwan:operator-write:people:v1")),
        null,
      );
      assert.deepEqual(s.errors, []);
    } finally {
      await s.context.close();
    }
  });
  await check("blocked People tab during write preflight and exact recovery after switching", async () => {
    const s = await session();
    let release;
    try {
      await s.page.setViewportSize({ width: 1280, height: 900 });
      await s.page.goto(origin + "/people");
      await s.page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
      await s.page.getByLabel(/姓名\/显示名称/).fill("离页不得迟到提交");
      let started;
      const identityStarted = new Promise((resolve) => {
        started = resolve;
      });
      const held = new Promise((resolve) => {
        release = resolve;
      });
      s.onNextIdentity(async () => {
        started();
        await held;
      });
      await s.page.getByRole("button", { name: "创建资料", exact: true }).click();
      await identityStarted;
      const userMode = s.page.getByRole("button", { name: "用户管理", exact: true });
      await userMode.click();
      await s.page.getByText("当前操作仍在处理中，请稍后切换分区。", { exact: true }).waitFor();
      assert.equal(await s.page.getByLabel(/姓名\/显示名称/).inputValue(), "离页不得迟到提交");
      assert.equal(s.writes.length, 0);
      release();
      await s.page.getByText(/操作结果未知，原请求已保留/).waitFor();
      const retained = await s.page.evaluate(() => sessionStorage.getItem("xiangwan:operator-write:people:v1"));
      assert.ok(retained);
      await userMode.click();
      await s.page.getByRole("dialog", { name: "原操作待核对", exact: true })
        .getByRole("button", { name: "保留原请求并切换", exact: true }).click();
      await s.page.getByRole("heading", { name: "用户管理", exact: true, level: 2 }).waitFor();
      assert.equal(await s.page.evaluate(() => sessionStorage.getItem("xiangwan:operator-write:people:v1")), retained);
      await s.page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
      await s.page.locator('input[value="离页不得迟到提交"]').waitFor();
      assert.equal(await s.page.getByLabel(/姓名\/显示名称/).inputValue(), "离页不得迟到提交");
      await s.page.getByRole("button", { name: "核对原操作并重试", exact: true }).click();
      await s.page.getByText("人物资料已保存，请审核后继续绑定活动角色。", { exact: true }).waitFor();
      assert.equal(s.writes.length, 2);
      assert.deepEqual(s.writes[1], s.writes[0]);
      assert.equal(s.receipts.size, 1);
      assert.deepEqual(s.errors, []);
    } finally {
      release?.();
      await s.context.close();
    }
  });
  for (const status of [401, 403])
    await check(
      `unknown profile receipt survives ${status} on replay with original operation`,
      async () => {
        const s = await session();
        try {
          await s.page.goto(origin + "/people");
          await s.page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
          await s.page.getByLabel(/姓名\/显示名称/).fill("核对期间登录变化");
          await s.page.getByRole("button", { name: "创建资料", exact: true }).click();
          const retry = s.page.getByRole("button", { name: "核对原操作并重试", exact: true });
          await retry.waitFor();
          const original = s.writes[0];
          const retained = await s.page.evaluate(() =>
            sessionStorage.getItem("xiangwan:operator-write:people:v1"),
          );
          s.reject(status);
          await retry.click();
          await s.page.getByText(/操作结果未知，原请求已保留/).waitFor();
          assert.equal(
            await s.page.evaluate(() =>
              sessionStorage.getItem("xiangwan:operator-write:people:v1"),
            ),
            retained,
          );
          assert.equal(await s.page.getByLabel(/姓名\/显示名称/).isDisabled(), true);
          s.reject(0);
          await retry.click();
          await s.page
            .getByText("人物资料已保存，请审核后继续绑定活动角色。", { exact: true })
            .waitFor();
          assert.deepEqual(s.writes, [original, original, original]);
          assert.equal(s.receipts.size, 1);
          assert.deepEqual(s.errors, []);
        } finally {
          await s.context.close();
        }
      },
    );
  await check(
    "confirmed receipt retains frozen request until storage cleanup succeeds",
    async () => {
      const s = await session();
      try {
        await s.page.goto(origin + "/people");
        await s.page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
        await s.page.getByLabel(/姓名\/显示名称/).fill("清理失败保留原操作");
        await s.page.getByRole("button", { name: "创建资料", exact: true }).click();
        const retry = s.page.getByRole("button", { name: "核对原操作并重试", exact: true });
        await retry.waitFor();
        await s.page.evaluate(() => {
          window.restoreOperatorStorage = Storage.prototype.removeItem;
          Storage.prototype.removeItem = function (key) {
            if (key === "xiangwan:operator-write:people:v1")
              throw new DOMException("blocked", "SecurityError");
            return window.restoreOperatorStorage.call(this, key);
          };
        });
        await retry.click();
        await s.page.getByText(/操作已确认，但原请求记录尚未清理/).waitFor();
        assert.equal(await s.page.getByLabel(/姓名\/显示名称/).isDisabled(), true);
        await s.page.evaluate(() => {
          Storage.prototype.removeItem = window.restoreOperatorStorage;
        });
        await retry.click();
        await s.page
          .getByText("人物资料已保存，请审核后继续绑定活动角色。", { exact: true })
          .waitFor();
        assert.deepEqual(s.writes, [s.writes[0], s.writes[0], s.writes[0]]);
        assert.equal(s.receipts.size, 1);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.context.close();
      }
    },
  );
  await check(
    "profile committed response loss: refresh and original-body/key recovery without duplicate",
    async () => {
      const s = await session();
      try {
        await s.page.goto(origin + "/people");
        await s.page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
        await s.page.getByLabel(/姓名\/显示名称/).fill("恢复测试人物");
        await s.page.getByRole("button", { name: "创建资料", exact: true }).click();
        await s.page.getByRole("button", { name: "核对原操作并重试", exact: true }).waitFor();
        assert.equal(await s.page.getByLabel(/姓名\/显示名称/).isDisabled(), true);
        await s.page.reload();
        await s.page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
        await s.page.getByRole("button", { name: "核对原操作并重试", exact: true }).click();
        await s.page
          .getByText("人物资料已保存，请审核后继续绑定活动角色。", { exact: true })
          .waitFor();
        assert.equal(s.writes.length, 2);
        assert.deepEqual(s.writes[0], s.writes[1]);
        assert.equal(s.receipts.size, 1);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.context.close();
      }
    },
  );
  await check(
    "template dirty copy prevention, lost-save/apply/archive receipts and latest target versions",
    async () => {
      const s = await session();
      try {
        await s.page.goto(origin + "/questionnaire-templates");
        await s.page.getByRole("button", { name: "编辑模板", exact: true }).click();
        await s.page.getByLabel(/模板名称/).fill("修改后的模板");
        assert.equal(
          await s.page.getByRole("button", { name: "复制并启用", exact: true }).isDisabled(),
          true,
        );
        await s.page.getByRole("button", { name: "保存新版本", exact: true }).click();
        await s.page.getByRole("button", { name: "核对原操作并重试", exact: true }).waitFor();
        await s.page.reload();
        await s.page.getByRole("button", { name: "核对原操作并重试", exact: true }).click();
        await s.page.getByText("模板已保存为新版本，历史报名不受影响。", { exact: true }).waitFor();
        assert.deepEqual(s.writes[0], s.writes[1]);
        await chooseActivityOption(s.page, "目标期次", `${instance(10).title} · 系列`);
        s.lose();
        const beforeAssignment = s.writes.length;
        await s.page.getByRole("button", { name: "复制并启用", exact: true }).click();
        const assignmentDialog = s.page.getByRole("dialog", { name: "确认复制问卷", exact: true });
        await assignmentDialog.waitFor();
        assert.equal(s.writes.length, beforeAssignment);
        await assignmentDialog.getByRole("button", { name: "复制并启用", exact: true }).click();
        await s.page.getByRole("button", { name: "核对原操作并重试", exact: true }).waitFor();
        const assignment = s.writes.at(-1);
        assert.deepEqual(JSON.parse(assignment.body), {
          instance_id: id(10),
          expected_instance_version: 9,
          expected_template_version: 2,
          expected_assignment_version: 3,
        });
        await s.page.reload();
        await s.page.getByRole("button", { name: "核对原操作并重试", exact: true }).click();
        await s.page
          .getByText("已将保存的模板版本复制到目标期次，仅本场启用；历史报名不受影响。", {
            exact: true,
          })
          .waitFor();
        assert.deepEqual(s.writes.at(-1), assignment);
        s.lose();
        const beforeArchive = s.writes.length;
        await s.page.getByRole("button", { name: "归档模板", exact: true }).click();
        const archiveDialog = s.page.getByRole("dialog", { name: "确认归档模板", exact: true });
        await archiveDialog.waitFor();
        assert.equal(s.writes.length, beforeArchive);
        await archiveDialog.getByRole("button", { name: "归档模板", exact: true }).click();
        await s.page.getByRole("button", { name: "核对原操作并重试", exact: true }).waitFor();
        const archive = s.writes.at(-1);
        await s.page.reload();
        await s.page.getByRole("button", { name: "核对原操作并重试", exact: true }).click();
        await s.page.getByText("模板归档已确认，历史报名和问卷保留。", { exact: true }).waitFor();
        assert.deepEqual(s.writes.at(-1), archive);
        assert.equal(s.receipts.size, 3);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.context.close();
      }
    },
  );
  await check(
    "inline series retains activity draft and replays original creation after refresh; mobile full preview returns to input",
    async () => {
      const s = await session();
      try {
        await s.page.goto(origin + "/activities/new");
        await s.page.getByLabel("活动名称", { exact: false }).first().fill("未提交的活动名称");
        await s.page.getByText("启用报名问卷", { exact: true }).click();
        assert.equal(await s.page.getByRole("checkbox", { name: "启用报名问卷", exact: true }).isChecked(), true);
        await s.page.getByRole("button", { name: "添加报名字段", exact: true }).click();
        await s.page.getByLabel("字段标题", { exact: false }).fill("草稿中保留的问题");
        await s.page.getByRole("button", { name: "新建系列并选中", exact: true }).click();
        const dialog = s.page.getByRole("dialog", { name: "新建活动系列", exact: true });
        await dialog.getByLabel("系列名称", { exact: true }).fill("原地创建系列");
        const typeBox = dialog.getByRole("combobox", { name: "活动类型", exact: true });
        await typeBox.press("ArrowDown");
        await dialog.getByRole("option", { name: "课程", exact: true }).waitFor();
        await typeBox.press("Escape");
        assert.equal(await dialog.isVisible(), true);
        assert.equal(await typeBox.getAttribute("aria-expanded"), "false", "Escape closes the type menu before closing the dialog");
        await chooseActivityOption(dialog, "活动类型", "课程");
        await dialog.getByRole("button", { name: "创建并选中", exact: true }).click();
        await dialog.getByRole("button", { name: "核对原操作并重试", exact: true }).waitFor();
        assert.equal(
          await s.page.getByLabel("活动名称", { exact: false }).first().isDisabled(),
          true,
        );
        const original = s.writes[0];
        await s.page.reload();
        const restored = s.page.getByRole("dialog", { name: "新建活动系列", exact: true });
        await restored.getByRole("button", { name: "核对原操作并重试", exact: true }).click();
        await restored.waitFor({ state: "hidden" });
        assert.equal(
          await s.page.getByLabel("活动名称", { exact: false }).first().inputValue(),
          "未提交的活动名称",
        );
        assert.equal(
          await s.page.getByRole("combobox", { name: "活动系列", exact: true }).getAttribute("data-selected-value"),
          id(20),
        );
        assert.equal(
          await s.page.getByLabel("活动类型（由系列带出）", { exact: true }).inputValue(),
          "课程",
        );
        assert.equal(
          await s.page.getByLabel("字段标题", { exact: false }).inputValue(),
          "草稿中保留的问题",
        );
        assert.equal(await s.page.getByLabel("启用报名问卷", { exact: false }).isChecked(), true);
        await chooseActivityOption(s.page, "问卷适用范围", "仅本场");
        assert.equal(
          await s.page.getByRole("combobox", { name: "问卷适用范围", exact: true }).getAttribute("data-selected-value"),
          "instance",
        );
        assert.equal(await s.page.getByRole("textbox", { name: /信息用途说明/ }).evaluate((input) => input.required), true);
        assert.deepEqual(s.writes[1], original);
        assert.equal(s.receipts.size, 1);
        for (const width of [320, 390, 430]) {
          await s.page.setViewportSize({ width, height: 844 });
          await s.page
            .getByRole("navigation", { name: "活动编辑模块" })
            .getByRole("link", { name: /报名问卷/ })
            .click();
          const nav = await s.page.getByRole("navigation", { name: "活动编辑模块" }).boundingBox();
          assert.ok(
            nav.y >= 0 && nav.y < 100,
            "module navigation remains visible in a long phone form",
          );
          const before = await s.page.evaluate(() => scrollY);
          await s.page.getByRole("button", { name: "预览", exact: true }).click();
          const preview = s.page.getByRole("dialog", { name: "活动预览", exact: true });
          await preview.getByRole("tab", { name: "活动详情预览", exact: true }).click();
          assert.equal(await preview.getByText("未提交的活动名称", { exact: true }).count(), 1);
          assert.equal(
            await s.page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
          );
          await s.page.screenshot({
            path: artifacts + `optimize-preview-${width}.png`,
            fullPage: false,
          });
          await preview.getByRole("button", { name: "关闭活动预览", exact: true }).click();
          assert.ok(Math.abs((await s.page.evaluate(() => scrollY)) - before) < 3);
          assert.equal(
            await s.page
              .getByRole("button", { name: "预览", exact: true })
              .evaluate((e) => e === document.activeElement),
            true,
          );
        }
        assert.deepEqual(s.errors, []);
      } finally {
        await s.context.close();
      }
    },
  );

  async function fillActivity(page) {
    await page.goto(origin + "/activities/new");
    await page.getByLabel("活动名称",{exact:false}).first().fill("恢复回归测试活动");
    await chooseActivityOption(page,"活动系列","测试系列");
    for (const [label,value] of [["报名开始","2098-01-01T08:00"],["报名截止","2098-01-02T08:00"],["活动开始","2098-01-03T08:00"],["活动结束","2098-01-03T10:00"]])
      await page.getByLabel(label,{exact:false}).first().fill(value);
    await page.getByRole("group",{name:"参与方式",exact:true}).getByText("线上",{exact:true}).click();
    const compliance = page.getByRole("checkbox", { name: "已确认线上参与方式符合发布要求", exact: true });
    assert.equal(await compliance.evaluate((input) => input.required && input.validity.valueMissing), true);
    await page.getByRole("textbox", { name: /参与方式说明/ }).focus();
    await page.keyboard.press("Tab");
    assert.equal(await compliance.evaluate((input) => input === document.activeElement), true, "Tab focuses the native compliance checkbox");
    await page.keyboard.press("Space");
    assert.equal(await compliance.isChecked(), true, "Space changes the controlled checkbox");
  }
  for (const loseStage of ["instance","session"])
    await check(`activity ${loseStage} committed response loss retains exact bytes and one receipt across refresh`,async()=>{
      const s=await session({activity:true,loseStage});
      try {
        await fillActivity(s.page);
        await s.page.getByRole("button",{name:"保存活动草稿",exact:true}).click();
        await s.page.getByRole("button",{name:"确认未知结果并重试",exact:true}).waitFor();
        const original=s.writes.at(-1);
        const stored=await s.page.evaluate(()=>JSON.parse(sessionStorage.getItem("xiangwan-admin:activity-create-recovery:v1")));
        assert.equal(stored.owner,id(99));
        assert.equal(stored.request.pendingRequest.body,original.body);
        assert.equal(stored.request.pendingRequest.operation,original.operation);
        await s.page.reload();
        await s.page.getByRole("button",{name:"确认未知结果并重试",exact:true}).click();
        await s.page.waitForURL(/\/activities\?status=draft/);
        const same=s.writes.filter(w=>w.path===original.path);
        assert.equal(same.length,2);
        assert.deepEqual(same[0],same[1]);
        assert.equal(s.receipts.size,2);
        assert.equal(await s.page.evaluate(()=>sessionStorage.getItem("xiangwan-admin:activity-create-recovery:v1")),null);
        assert.deepEqual(s.errors,[]);
      } finally {await s.context.close()}
    });
  await check("activity storage silently refusing the checkpoint prevents every POST",async()=>{
    const s=await session({activity:true});
    try {
      await fillActivity(s.page);
      await s.page.evaluate(()=>Object.defineProperty(Storage.prototype,"setItem",{value(){}}));
      await s.page.getByRole("button",{name:"保存活动草稿",exact:true}).click();
      await s.page.getByText(/无法保存并核对活动创建恢复记录/).waitFor();
      assert.equal(s.writes.length,0);
      assert.deepEqual(s.errors,[]);
    } finally {await s.context.close()}
  });
  await check("foreign activity recovery stays preserved without exposing its form or replaying",async()=>{
    const s=await session({activity:true,loseStage:"instance"});
    try {
      await fillActivity(s.page);
      await s.page.getByRole("button",{name:"保存活动草稿",exact:true}).click();
      await s.page.getByRole("button",{name:"确认未知结果并重试",exact:true}).waitFor();
      const preserved=await s.page.evaluate((owner)=>{
        const key="xiangwan-admin:activity-create-recovery:v1";
        const value=JSON.parse(sessionStorage.getItem(key));value.owner=owner;
        const raw=JSON.stringify(value);sessionStorage.setItem(key,raw);return raw;
      },id(98));
      await s.page.reload();
      await s.page.getByText(/活动创建恢复记录属于另一个账号/).waitFor();
      assert.equal(await s.page.getByLabel("活动名称",{exact:false}).count(),0);
      assert.equal(s.writes.length,1);
      assert.equal(await s.page.evaluate(()=>sessionStorage.getItem("xiangwan-admin:activity-create-recovery:v1")),preserved);
      assert.deepEqual(s.errors,[]);
    } finally {await s.context.close()}
  });
  for (const options of [{ storageBlocked: true }, { otherOwner: true }])
    await check("unavailable storage or different operator cannot submit or replay", async () => {
      const s = await session(options);
      try {
        await s.page.goto(origin + "/people");
        await s.page.getByRole("button", { name: "公开人物与权益角色", exact: true }).click();
        await s.page.getByText(/本页暂不提交写操作/).waitFor();
        assert.equal(
          await s.page.getByRole("button", { name: "创建资料", exact: true }).isDisabled(),
          true,
        );
        assert.equal(s.writes.length, 0);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.context.close();
      }
    });
  await check("shared writer detects silently refused checkpoints before every POST",async()=>{
    const s=await session();
    try {
      await s.page.goto(origin+"/people");
      await s.page.getByRole("button",{name:"公开人物与权益角色",exact:true}).click();
      await s.page.getByLabel(/姓名\/显示名称/).fill("静默存储失败不得提交");
      await s.page.evaluate(()=>Object.defineProperty(Storage.prototype,"setItem",{value(){}}));
      await s.page.getByRole("button",{name:"创建资料",exact:true}).click();
      await s.page.getByText(/无法保存原请求恢复记录/).waitFor();
      assert.equal(s.writes.length,0);
      assert.deepEqual(s.errors,[]);
    } finally {await s.context.close();}
  });
  for(const legacy of [true,false]) await check(`activity operations preserve and block ${legacy?"ownerless":"foreign-owner"} publication recovery`,async()=>{
    const s=await session();
    try {
      const key=`xiangwan-admin:activity-publication:${id(10)}:v1`;
      const request=JSON.stringify({operation:id(95),expectedInstanceVersion:9});
      const raw=legacy?request:JSON.stringify({owner:id(98),request});
      await s.context.addInitScript(({key,raw})=>sessionStorage.setItem(key,raw),{key,raw});
      await s.page.goto(origin+`/activities/${id(10)}`);
      await s.page.getByText(/恢复记录不属于当前账号或缺少身份信息/).waitFor();
      assert.equal(await s.page.evaluate(key=>sessionStorage.getItem(key),key),raw);
      assert.equal(s.writes.length,0);
      assert.deepEqual(s.errors,[]);
    }finally{await s.context.close();}
  });
  await check("draft deletion keeps mismatched and conflicting replies pending and settles only the exact receipt", async () => {
    const s = await session({ draftDeletion: true });
    const key = "xiangwan-draft-deletion-v1";
    const stored = () => s.page.evaluate((name) => sessionStorage.getItem(name), key);
    try {
      await s.page.goto(origin + "/activities?status=draft");
      await s.page.getByRole("button", { name: "删除", exact: true }).click();
      const dialog = s.page.getByRole("dialog", { name: /删除草稿/ });
      await dialog.getByRole("textbox", { name: "删除原因", exact: true }).fill(" 清理重复草稿 ");
      await dialog.getByRole("button", { name: "确认删除草稿", exact: true }).click();
      await dialog.getByText("删除结果尚未确认，请使用原请求核对并重试。", { exact: true }).waitFor();
      const original = await stored();
      assert.ok(original);
      await dialog.getByRole("button", { name: "返回", exact: true }).click();
      assert.equal(await stored(), original);
      const retry = s.page.getByRole("button", { name: "核对并重试原请求", exact: true });
      await retry.click();
      await s.page.getByText("删除结果尚未确认，请使用原请求核对并重试。", { exact: true }).waitFor();
      assert.equal(await stored(), original);
      const exactReceipt = s.page.waitForResponse((response) =>
        response.url().endsWith(`/instances/${id(10)}/deletions`) && response.status() === 200);
      await retry.click();
      await exactReceipt;
      await s.page.waitForFunction((name) => sessionStorage.getItem(name) === null, key);
      await retry.waitFor({ state: "hidden" });
      assert.equal(await stored(), null);
      assert.equal(s.writes.length, 3);
      assert.deepEqual(s.writes.slice(1), [s.writes[0], s.writes[0]]);
      assert.deepEqual(JSON.parse(s.writes[0].body), { expected_version: 9, reason: "清理重复草稿" });
      assert.ok(s.writes[0].operation);
      assert.deepEqual(s.errors, []);
    } finally { await s.context.close(); }
  });
  await check("coupon replenishment cannot post or remain busy when checkpoint persistence is silently refused",async()=>{
    const s=await session();
    try {
      await s.page.goto(origin+"/coupon-corrections");
      await s.page.getByRole("button",{name:"展开人工补发优惠券",exact:true}).press("Enter");
      await s.page.getByLabel("用户已有优惠券 ID",{exact:false}).fill(id(94));
      await s.page.getByLabel("补发原因",{exact:false}).fill("恢复记录测试");
      await s.page.getByLabel("工单引用",{exact:false}).fill("isolated-case");
      await s.page.evaluate(()=>Object.defineProperty(Storage.prototype,"setItem",{value(){}}));
      const submit=s.page.getByRole("button",{name:"核对余额并补发",exact:true});
      await submit.click();
      await s.page.getByText(/恢复记录未能保存，本次尚未提交/).waitFor();
      assert.equal(await submit.isEnabled(),true);
      assert.equal(await s.page.getByText(/结果未知，请保持原请求并重试/).count(),0);
      assert.equal(s.writes.length,0);
      assert.deepEqual(s.errors,[]);
    }finally{await s.context.close();}
  });
  for(const rejection of [401,403]) await check(`refund receipt loss and ${rejection} preserve the original operation after the server version advances`,async()=>{
    const s=await session();
    try {
      const key=`xiangwan-admin-refund-action:${id(90)}`;
      await s.page.goto(origin+`/refunds/${id(90)}`);
      await s.page.getByRole("button",{name:"开始处理",exact:true}).click();
      await s.page.getByRole("button",{name:"开始处理",exact:true}).last().click();
      await s.page.getByText(/结果尚未确认/).waitFor();
      const original=s.writes.at(-1);
      const stored=await s.page.evaluate(key=>sessionStorage.getItem(key),key);
      assert.equal(JSON.parse(stored).owner,id(99));
      s.reject(rejection);
      await s.page.reload();
      await s.page.getByRole("button",{name:"使用原操作键重试开始处理",exact:true}).click();
      await s.page.getByText(/结果尚未确认/).waitFor();
      assert.equal(await s.page.evaluate(key=>sessionStorage.getItem(key),key),stored);
      s.reject(0);
      await s.page.reload();
      await s.page.getByRole("button",{name:"使用原操作键重试开始处理",exact:true}).click();
      await s.page.getByText("开始处理的回执已核对。", { exact: true }).waitFor();
      assert.equal(await s.page.evaluate(key=>sessionStorage.getItem(key),key),null);
      assert.equal(s.writes.length,3);
      for(const write of s.writes)assert.deepEqual(write,original);
      assert.equal(s.receipts.size,1);
      assert.deepEqual(s.errors,[]);
    }finally{await s.context.close();}
  });
  for (const [path,key] of [
    ["/coupon-corrections","xiangwan:coupon-correction-action:v1"],
    ["/coupon-corrections","xiangwan:coupon-replenishment:v1"],
    ["/checkin","xiangwan.admin.checkin.verification.pending.v1"],
    ["/brand","xiangwan.admin.brand.pending.v1"],
  ]) await check(`${path} retains malformed owned recovery and blocks writes`,async()=>{
    const s=await session();
    try {
      const raw=JSON.stringify({owner:id(99),request:JSON.stringify({broken:true})});
      await s.context.addInitScript(({key,raw})=>sessionStorage.setItem(key,raw),{key,raw});
      await s.page.goto(origin+path);
      await s.page.getByText(/原操作恢复记录无法核对|原发布恢复记录无法核对|浏览器无法保存恢复记录/).first().waitFor();
      assert.equal(await s.page.evaluate(key=>sessionStorage.getItem(key),key),raw);
      assert.equal(s.writes.length,0);
      assert.deepEqual(s.errors,[]);
    }finally{await s.context.close();}
  });
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  server?.kill();
}
