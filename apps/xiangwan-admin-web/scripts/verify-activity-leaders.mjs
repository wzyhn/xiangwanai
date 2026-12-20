import { chooseActivityOption, newIsolatedOperatorContext, isolatedOperatorID } from "./isolated-operator-session.mjs";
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
const id = "33333333-3333-4333-8333-333333333333",
  seriesID = "11111111-1111-4111-8111-111111111111";
const users = [
  {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    nickname: "小禾",
    avatar_url: "",
    phone_masked: "+86****1234",
    occupation: "产品设计",
    introduction: "用户长期简介",
    tags: ["长期标签"],
  },
  {
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    nickname: "小林",
    avatar_url: "",
    phone_masked: "+86****5678",
    occupation: "",
    introduction: "",
    tags: ["协作"],
  },
];
const envelope = (data) => ({ code: 0, message: "ok", data });
let server,
  browser,
  reviewMode = "published",
  lost = false,
  conflict = false,
  mismatchedReceipt = false,
  leaders = { version: 0, items: [] },
  instance,
  series;
const writes = [],
  searches = [],
  errors = [],
  receipts = new Map();
function reset() {
  leaders = { version: 0, items: [] };
  writes.length = 0;
  receipts.clear();
  lost = false;
  conflict = false;
  mismatchedReceipt = false;
  reviewMode = "published";
  series = {
    id: seriesID,
    title: "领队验收系列",
    activity_type: "course",
    activity_type_locked: false,
    status: "active",
    home_visible: true,
    version: 1,
  };
  instance = {
    id,
    series_id: seriesID,
    title: "领队验收活动",
    status: "draft",
    activity_type: "course",
    quick_tag_codes: [],
    detail_blocks: [],
    presentation_revision: 1,
    publication_version: 0,
    version: 1,
    issue_no: 1,
  };
}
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
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname.replace("/api/v1/xiangwan", "");
    const reply = (data) => route.fulfill({ json: envelope(data) });
    if (request.method() === "GET" && path.endsWith("/activity-types")) return reply({items: [{code:"course",name:"课程",version:1,series_count:0,reference_count:0}]});
    if (request.method() === "GET") {
      if(path === "/admin/presentation-roles") return reply({items:[["leader","本场领队"],["host","主持人"],["speaker","分享嘉宾"],["invited_guest","特邀嘉宾"],["partner","协办伙伴"],["other","其他"]].map(([code,name])=>({code,name,active:true,version:0,reference_count:0}))});
      if(path.endsWith("/questionnaire-settings")||path.endsWith("/questionnaire-default"))return reply({version:0,series_version:0,enabled:false,scope:"series",questionnaire:{configured:false,fields:[]}});
      if(path==="/admin/questionnaire-templates")return reply({items:[],total:0,page:1,page_size:100});

      if (path === "/admin/auth/status")
        return reply({
          enabled: true,
          authenticated: true, principal_id: isolatedOperatorID,
          grants: [{ capability: "super_admin", scope_type: "tenant" }],
        });
      if (path === "/admin/series")
        return reply({ items: [series], total: 1, page: 1, page_size: 100 });
      if (path === "/admin/brand-profile") return reply({ quick_tags: [] });
      if (path === "/public-policies")
        return reply({ published_versions: [{ kind: "privacy", version: "privacy-test" }] });
      if (path === `/admin/instances/${id}`)
        return reply({
          instance,
          series,
          sessions: [],
          questionnaire: { configured: false, fields: [] },
        });
      if(path.endsWith("/review-candidates"))return reply({items:reviewMode === "published" ? [{instance_id:"cccccccc-cccc-4ccc-8ccc-cccccccccccc",title:"上一期公开回顾",available:true,completed_at:"2026-10-01T00:00:00Z",images:["https://media.example.com/1.png","https://media.example.com/2.png","https://media.example.com/3.png","https://media.example.com/4.png"]}] : []});
      if(path.endsWith("/previous-review"))return reply({version:0,selected_instance_id:null,selected:null});
      if (path === `/admin/instances/${id}/leaders`) return reply(leaders);
      if (path.endsWith("/review-status"))
        return reply({
          public_review_eligible: false,
          public_review_available: false,
          sessions: [],
        });
      if (path.endsWith("/activities") && path.startsWith("/admin/users/")) {
        const user = users.find((user) => path.includes(user.id));
        return reply({
          user,
          page: 1,
          page_size: 20,
          total: 2,
          summary: { confirmed_registrations: 1, attended_sessions: 0, current_roles: [] },
          items: [
            {
              id: "registration",
              instance_id: id,
              title: "已报名活动",
              kind: "registration",
              status: "confirmed",
              occurred_at: "2026-10-07T01:00:00Z",
            },
            {
              id: "identity",
              instance_id: id,
              title: "本场身份活动",
              kind: "identity",
              status: leaders.items.some((item) => item.user_id === user.id) ? "active" : "revoked",
              role: "host",
              occurred_at: "2026-10-07T02:00:00Z",
            },
          ],
        });
      }
      return reply({ items: [], total: 0, page: 1, page_size: 100 });
    }
    const body = request.postDataJSON();
    if (path === "/admin/users/search") {
      assert.equal(request.method(), "POST");
      assert.equal(url.search, "");
      assert.equal(request.headers()["x-xiangwan-user-overview"],
        new URL(request.frame().url()).pathname === "/people" ? "1" : undefined);
      searches.push(body);
      const matches = body.query
        ? users.filter(
            (user) =>
              user.nickname.includes(body.query) ||
              user.tags.includes(body.query) ||
              (body.query === "13800001234" && user === users[0]),
          )
        : users;
      return reply({ items: matches, total: matches.length, page: body.page, page_size: 20 });
    }
    const operation = request.headers()["idempotency-key"];
    assert.ok(operation);
    writes.push({ path, method: request.method(), body, operation, raw: request.postData() });
    if (receipts.has(operation)) {
      const receipt = receipts.get(operation);
      assert.deepEqual({ path, body }, receipt.intent);
      if (mismatchedReceipt && path === `/admin/instances/${id}/leaders`) {
        mismatchedReceipt = false;
        const items = receipt.value.items.map((item) => ({ ...item, description: "其他操作的回执" }));
        return reply({ ...receipt.value, items });
      }
      return reply(receipt.value);
    }
    if (path === `/admin/instances/${id}/leaders`) {
      assert.equal(request.method(), "PUT");
      if (conflict)
        return route.fulfill({ status: 409, json: { code: 409, message: "领队版本冲突" } });
      assert.equal(body.expected_version, leaders.version);
      assert.deepEqual(Object.keys(body).sort(), ["expected_version", "items"]);
      leaders = {
        version: leaders.version + 1,
        items: body.items.map((item) => ({
          ...item,
          nickname: users.find((user) => user.id === item.user_id).nickname,
          avatar_url: "",
          available: true,
        })),
      };
      receipts.set(operation, { intent: { path, body }, value: structuredClone(leaders) });
      if (lost) {
        lost = false;
        return route.abort("failed");
      }
      return reply(leaders);
    }
    if (path === "/admin/instances") {
      assert.equal(body.leaders.length, 1);
      assert.equal(body.leaders[0].user_id, users[0].id);
      instance = { ...instance, title: body.title };
      leaders = {
        version: 1,
        items: body.leaders.map((item) => ({
          ...item,
          nickname: "小禾",
          avatar_url: "",
          available: true,
        })),
      };
      receipts.set(operation, { intent: { path, body }, value: instance });
      return reply(instance);
    }
    if (path === `/admin/instances/${id}/sessions`)
      return reply({ id: "44444444-4444-4444-8444-444444444444", version: 1 });
    throw Error(`Unexpected write ${path}`);
  });
  const editor = () => page.locator("#activity-leaders");
  const open = async () => {
    await page.goto(`${origin}/activities/${id}`);
    await editor().getByRole("button", { name: "编辑本场领队", exact: true }).click();
  };
  const add = async (name) => {
    await editor().getByRole("button", { name: "添加领队", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "添加领队", exact: true });
    await dialog
      .getByRole("row")
      .filter({ hasText: name })
      .getByRole("button", { name: "选择", exact: true })
      .click();
  };
  const save = () => editor().getByRole("button", { name: "保存本场领队", exact: true }).click();
  const revoke = (name) => editor().getByRole("button", { name: `撤销${name}身份`, exact: true }).click();
  const revokeConfirmation = () => page.getByRole("dialog", { name: "确认撤销本场身份", exact: true });
  reset();
  await open();
  await add("小禾");
  await add("小林");
  await chooseActivityOption(page, "小禾本场身份", "主持人");
  await page.getByLabel("小禾本场标签", { exact: true }).fill("本场主持，活动组织");
  await page.getByLabel("小禾本场展示说明", { exact: true }).fill("仅本期说明\n第二行");
  await editor().getByRole("button", { name: "上移小林", exact: true }).click();
  await page.getByRole("tab", { name: "活动详情预览", exact: true }).click();
  const preview = page.locator(".activity-detail-preview");
  assert.deepEqual(await preview.locator(".leader-preview-row b").allTextContents(), [
    "小林",
    "小禾",
  ]);
  const previewLeader = preview.getByRole("button").filter({ hasText: "小禾" });
  await previewLeader.click();
  const person = page.getByRole("dialog", { name: "本场人物", exact: true });
  await person.getByText("仅本期说明", { exact: false }).waitFor();
  assert.equal(await person.getByRole("img", { name: "小禾头像", exact: true })
    .evaluate((node) => node.classList.contains("t-avatar")), true);
  assert.doesNotMatch(await person.innerText(), /长期简介|长期标签|1234/);
  await page.keyboard.press("Escape");
  await person.waitFor({ state: "hidden" });
  assert.equal(await previewLeader.evaluate((node) => node === document.activeElement), true);
  await save();
  await editor().getByText("本场领队已保存。", { exact: true }).waitFor();
  assert.deepEqual(
    leaders.items.map((item) => item.user_id),
    [users[1].id, users[0].id],
  );
  assert.equal(writes[0].body.items[1].description, "仅本期说明\n第二行");
  await page.reload();
  await editor().getByRole("button", { name: "编辑本场领队", exact: true }).click();
  assert.equal(
    await page.getByLabel("小禾本场展示说明", { exact: true }).inputValue(),
    "仅本期说明\n第二行",
  );
  console.log(
    "PASS existing-user selection, six identities, ordering, draft preview, popup and persisted reread",
  );

  const beforeRevocation = writes.length;
  await revoke("小林");
  await revokeConfirmation().getByRole("button", { name: "返回", exact: true }).click();
  assert.equal(await editor().getByRole("button", { name: "撤销小林身份", exact: true }).count(), 1);
  assert.equal(writes.length, beforeRevocation);
  await revoke("小林");
  await revokeConfirmation().getByRole("button", { name: "撤销身份", exact: true }).click();
  assert.equal(writes.length, beforeRevocation, "revoking in the editor changes the draft only");
  await save();
  await editor().getByText("本场领队已保存。", { exact: true }).waitFor();
  await page.goto(`${origin}/people`);
  await page
    .getByRole("row")
    .filter({ hasText: "小林" })
    .getByRole("button", { name: "查看活动记录", exact: true })
    .click();
  await page.waitForURL(`**/people/${users[1].id}`);
  await page
    .getByRole("row")
    .filter({ hasText: "本场身份活动" })
    .getByText("已撤销", { exact: true })
    .waitFor();
  assert.equal(await page.getByRole("row").filter({ hasText: "已报名活动" }).count(), 1);
  await page.getByRole("link", { name: "返回用户管理", exact: true }).click();
  const input = page.getByLabel("搜索用户", { exact: true });
  await page.getByRole("row").filter({ hasText: "小林" }).waitFor();
  await input.fill("13800001234");
  const beforePeopleSearch = searches.length;
  await input.press("Enter");
  await page.getByRole("row").filter({ hasText: "小林" }).waitFor({ state: "detached" });
  await page.getByRole("row").filter({ hasText: "+86****1234" }).waitFor();
  assert.equal(searches.length, beforePeopleSearch + 1);
  assert.equal(searches.at(-1).query, "13800001234");
  console.log(
    "PASS revocation preserves user and registration, identity history, masked phone POST search",
  );

  for (const status of ["archived", "cancelled"]) {
    reset();
    await open();
    await add("小禾");
    lost = true;
    await save();
    await editor().getByText(/保存结果未知/).waitFor();
    const original = structuredClone(writes.at(-1));
    const key = `xiangwan-admin:instance-leaders:${id}:v1`;
    const stored = await page.evaluate(key => sessionStorage.getItem(key), key);
    assert.ok(stored);
    assert.equal(await page.getByRole("combobox", { name: "小禾本场身份", exact: true }).isDisabled(), true);
    const latestDescription = status === "archived" ? "归档前保存的最新说明" : "取消前保存的最新说明";
    leaders = { version: 2, items: leaders.items.map(item => ({ ...item, description: latestDescription })) };
    instance = { ...instance, status, publication_version: 1, version: 6 };
    await page.reload();
    await page.locator(".detail-hero").getByText(status === "archived" ? "已归档" : "已下架", { exact: true }).waitFor();
    await editor().getByText(/上次保存结果未知/).waitFor();
    assert.equal(await page.getByRole("combobox", { name: "小禾本场身份", exact: true }).isDisabled(), true);
    assert.equal(await editor().getByRole("button", { name: "添加领队", exact: true }).isDisabled(), true);
    const retry = editor().getByRole("button", { name: "使用原操作重试", exact: true });
    assert.equal(await retry.evaluate(node => node.tagName), "BUTTON");
    if (status === "archived") {
      mismatchedReceipt = true;
      await retry.click();
      await editor().getByText(/回执与原请求不一致/).waitFor();
      assert.equal(await page.evaluate(key => sessionStorage.getItem(key), key), stored);
    }
    await retry.click();
    await editor().getByText("本场领队已保存。", { exact: true }).waitFor();
    assert.deepEqual(writes, Array(status === "archived" ? 3 : 2).fill(original));
    assert.equal(receipts.size, 1);
    assert.equal(leaders.version, 2);
    assert.equal(await page.evaluate(key => sessionStorage.getItem(key), key), null);
    assert.equal(await editor().getByRole("button", { name: "编辑本场领队", exact: true }).isDisabled(), true);
    await editor().locator(".leader-preview-row button").filter({ hasText: "小禾" }).click();
    const latest = editor().getByRole("dialog", { name: "本场人物", exact: true });
    await latest.getByText(latestDescription, { exact: true }).waitFor();
    await latest.getByRole("button", { name: "关闭", exact: true }).click();
    console.log(`PASS exact leader receipt after ${status} GET, original request, and current roster retained`);
  }

  reset();
  await open();
  await add("小禾");
  conflict = true;
  await save();
  await editor()
    .getByText(/编辑内容已保留/)
    .waitFor();
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), `xiangwan-admin:instance-leaders:${id}:v1`), null);
  assert.equal(writes.length, 1, "a definitive rejection of a new request clears only its checkpoint");
  const originalRole = page.getByRole("combobox", { name: "小禾本场身份", exact: true });
  assert.equal(await originalRole.getAttribute("data-selected-value"), "leader");
  await editor().getByRole("button", { name: "取消编辑", exact: true }).click();
  const discard = page.getByRole("dialog", { name: "确认放弃领队修改", exact: true });
  await discard.getByRole("button", { name: "继续编辑", exact: true }).click();
  assert.equal(await originalRole.getAttribute("data-selected-value"), "leader");
  await editor().getByRole("button", { name: "取消编辑", exact: true }).click();
  await discard.getByRole("button", { name: "放弃修改", exact: true }).click();
  reset();
  await open();
  await add("小禾");
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw Error("storage disabled");
    };
  });
  await save();
  await editor()
    .getByText(/尚未提交/)
    .waitFor();
  assert.equal(writes.length, 0);
  console.log(
    "PASS version conflict preserves draft and unavailable recovery storage prevents writes",
  );

  reset();
  reviewMode = "empty";
  await page.goto(`${origin}/activities/new`);
  await page.getByText("请先选择活动系列，再选择本系列的往期精彩。", { exact: true }).waitFor();
  await chooseActivityOption(page, "活动系列", "领队验收系列");
  await page.getByLabel("活动名称", { exact: false }).fill("新建活动与领队");
  const previous = page.locator(".previous-review-selector");
  await previous.getByText("本系列暂无可选的已发布往期资料。", { exact: true }).waitFor();
  assert.equal(await previous.getByRole("link", { name: "去新增资料", exact: true }).getAttribute("href"), `/past-activities?series_id=${seriesID}`);
  reviewMode = "published";
  await previous.getByRole("button", { name: "刷新往期活动", exact: true }).click();
  await previous.getByRole("combobox", { name: "往期精彩引用期次", exact: true }).waitFor();
  const reviewBox = previous.getByRole("combobox", { name: "往期精彩引用期次", exact: true });
  assert.equal(await reviewBox.getAttribute("data-selected-value"), "", "newly published candidates must not be automatically selected");
  await chooseActivityOption(page, "往期精彩引用期次", "上一期公开回顾");
  await previous.getByText("已自动带出 3 张公开图片，详情预览已同步。", { exact: true }).waitFor();
  const seriesBox = page.getByRole("combobox", { name: "活动系列", exact: true });
  await seriesBox.press("ArrowDown");
  await seriesBox.fill("领队验收系列");
  await page.getByRole("option", { name: "领队验收系列", exact: true }).waitFor();
  await seriesBox.press("ArrowDown");
  await seriesBox.press("Enter");
  assert.equal(await reviewBox.getAttribute("data-selected-value"), "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    "choosing the current series again preserves the referenced review");
  assert.equal(await previous.locator(".previous-review-images>div").count(), 3);
  assert.equal(await page.locator(".activity-detail-preview .previous-review-images>div").count(), 3, "selecting a past instance must immediately open and populate detail preview");
  assert.equal(await page.getByRole("tab", { name: "活动详情预览", exact: true }).getAttribute("aria-selected"), "true");
  const imageRefs = await previous.locator(".previous-review-images>div").evaluateAll((nodes) => nodes.map((node) => node.style.backgroundImage));
  assert.ok(imageRefs.every((ref, index) => ref.includes(`/${index + 1}.png`)));
  await page.getByRole("tab", { name: "首页预览", exact: true }).click();
  assert.equal(await page.locator(".activity-detail-preview").count(), 0, "home preview remains manually selectable");
  reviewMode = "unpublished";
  await previous.getByRole("button", { name: "刷新往期活动", exact: true }).click();
  await previous.getByText("暂无活动资料", { exact: false }).waitFor();
  assert.equal(await reviewBox.getAttribute("data-selected-value"), "cccccccc-cccc-4ccc-8ccc-cccccccccccc");
  assert.equal(await previous.locator(".previous-review-images>div").count(), 0);
  assert.equal(await previous.getByRole("link", { name: "去新增资料", exact: true }).last().getAttribute("href"), "/past-activities/cccccccc-cccc-4ccc-8ccc-cccccccccccc/resources");
  reviewMode = "published";
  await previous.getByRole("button", { name: "刷新往期活动", exact: true }).click();
  await previous.getByText("已自动带出 3 张公开图片，详情预览已同步。", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("活动名称", { exact: false }).inputValue(), "新建活动与领队", "refreshing candidates must preserve the activity draft");
  console.log("PASS new activity: material entry, refreshed candidates, manual selection auto-loads first three images and detail preview, unpublished source hides images without discarding the draft");
  const dates = page.locator('#activity-basic input[data-activity-field$="At"]');
  for (let i = 0; i < 4; i++)
    await dates.nth(i).fill(`2027-01-10T${["09:00", "10:00", "11:00", "12:00"][i]}`);
  await page.getByLabel("场地名称", { exact: false }).fill("测试场地");
  await page.getByLabel("完整地址", { exact: false }).fill("测试地址");
  await page.getByText("手动输入或粘贴坐标", { exact: true }).click();
  await page.getByLabel("地图坐标", { exact: true }).fill("117.2, 39.08");
  await page.getByRole("button", { name: "填入坐标", exact: true }).click();
  const addLeader = editor().getByRole("button", { name: "添加领队", exact: true });
  const picker = page.getByRole("dialog", { name: "添加领队", exact: true });
  const beforeDefaultSearch = searches.length;
  await addLeader.click();
  await picker.getByRole("row").filter({ hasText: "小林" }).waitFor();
  assert.deepEqual(searches.slice(beforeDefaultSearch), [{ query: "", page: 1, page_size: 20 }]);
  await page.evaluate(() => {
    window.__leaderActivitySubmits = 0;
    document.querySelector("form.activity-editor-page")?.addEventListener("submit", () => window.__leaderActivitySubmits++);
  });
  const searchField = picker.getByLabel("搜索用户", { exact: true });
  assert.equal(await searchField.evaluate(node => node.form === null && node.closest("dialog")?.open), true);
  await searchField.focus();
  await searchField.evaluate(node => {
    node.addEventListener("keydown", event => {
      if (event.key === "Enter") window.__leaderComposingEnter = event.isTrusted && event.isComposing;
    }, { once: true });
  });
  const beforePickerSearch = searches.length;
  const beforePickerWrites = writes.length;
  const ime = await context.newCDPSession(page);
  await ime.send("Input.imeSetComposition", { text: "小", selectionStart: 1, selectionEnd: 1 });
  await searchField.press("Enter");
  assert.equal(await page.evaluate(() => window.__leaderComposingEnter), true);
  assert.equal(await page.evaluate(() => window.__leaderActivitySubmits), 0);
  await ime.send("Input.insertText", { text: "小禾" });
  await ime.detach();
  assert.equal(await searchField.inputValue(), "小禾");
  await searchField.evaluate(node => {
    const event = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(event, "keyCode", { value: 229 });
    node.dispatchEvent(event);
  });
  await searchField.press("Enter");
  await picker.getByRole("row").filter({ hasText: "小林" }).waitFor({ state: "detached" });
  const matchedLeader = picker.getByRole("row").filter({ hasText: "小禾" });
  await matchedLeader.getByRole("button", { name: "选择", exact: true }).waitFor();
  assert.deepEqual(searches.slice(beforePickerSearch), [{ query: "小禾", page: 1, page_size: 20 }]);
  assert.equal(await page.evaluate(() => window.__leaderActivitySubmits), 0);
  assert.equal(writes.length, beforePickerWrites);
  await matchedLeader.getByRole("button", { name: "选择", exact: true }).click();
  await picker.waitFor({ state: "detached" });
  assert.equal(await addLeader.evaluate(node => node === document.activeElement), true);
  await chooseActivityOption(page, "小禾本场身份", "特邀嘉宾");
  await page.getByLabel("小禾本场展示说明", { exact: true }).fill("新建时设置的本期说明");
  await page.getByRole("tab", { name: "活动详情预览", exact: true }).click();
  assert.match(await page.locator(".activity-detail-preview").innerText(), /小禾/);
  await page.screenshot({ path: artifacts + "third-part-leaders-desktop.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(
    () => document.querySelector(".sidebar").getBoundingClientRect().right <= 0,
  );
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await addLeader.click();
    const bounds = await picker.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    const selectedAlready = picker.getByRole("button", { name: "已添加", exact: true });
    assert.equal(await selectedAlready.evaluate(node => node instanceof HTMLButtonElement && node.disabled), true);
    assert.ok(await picker.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    if (width === 390) await page.screenshot({ path: artifacts + "third-part-leaders-mobile.png", fullPage: true });
    if (width === 320) await page.keyboard.press("Escape");
    else await picker.getByRole("button", { name: "关闭添加领队", exact: true }).click();
    await picker.waitFor({ state: "detached" });
    assert.equal(await addLeader.evaluate(node => node === document.activeElement), true);
  }
  await page.getByRole("button", { name: "保存活动草稿", exact: true }).click();
  try {
    await page.waitForURL(`**/activities?status=draft&series_id=*&saved=${id}`);
  } catch (error) {
    console.error(
      JSON.stringify({
        url: page.url(),
        alerts: await page.getByRole("alert").allTextContents(),
        invalid: await page
          .locator("input:invalid,select:invalid,textarea:invalid")
          .evaluateAll((elements) =>
            elements.map((element) => ({
              id: element.id,
              placeholder: element.placeholder,
              required: element.required,
            })),
          ),
        writes: writes.map((write) => ({ path: write.path, method: write.method })),
      }),
    );
    throw error;
  }
  const creation = writes.find((write) => write.path === "/admin/instances");
  assert.equal(creation.body.previous_review_instance_id,"cccccccc-cccc-4ccc-8ccc-cccccccccccc");
  assert.equal(creation.body.leaders[0].role, "invited_guest");
  assert.deepEqual(Object.keys(creation.body.leaders[0]).sort(), [
    "description",
    "role",
    "tags",
    "user_id",
  ]);
  await page.goto(`${origin}/activities/${id}?mode=edit`);
  await editor().getByRole("button", { name: "编辑本场领队", exact: true }).click();
  assert.equal(
    await page.getByLabel("小禾本场展示说明", { exact: true }).inputValue(),
    "新建时设置的本期说明",
  );
  await revoke("小禾");
  await revokeConfirmation().getByRole("button", { name: "撤销身份", exact: true }).click();
  await save();
  await editor().getByText("本场领队已保存。", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "活动详情预览", exact: true }).click();
  assert.equal(await page.locator(".activity-detail-preview .leader-preview").count(), 0);
  console.log(
    "PASS nested IME and Enter search, default results, 320/390 picker focus, identity creation and empty module",
  );
  console.log("PASS leader browser contract checks complete");
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server?.kill();
}
