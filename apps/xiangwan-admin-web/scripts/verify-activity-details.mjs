import { newIsolatedOperatorContext, isolatedOperatorID } from "./isolated-operator-session.mjs";
// Isolated browser contracts for activity detail CRUD and receipt recovery.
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
const envelope = (data) => ({ code: 0, message: "ok", data });
let server,
  browser,
  instance,
  uploads = 0,
  failUploadAt = 0,
  lostReceipt = false,
  malformedReceipt = false,
  conflict = false;
const writes = [],
  receipts = new Map(),
  errors = [];
let holdNextUpload = false,
  releaseUpload,
  failCoverPreview = false;
async function startServer() {
  const port = await new Promise((resolve) => {
    const socket = net.createServer();
    socket.listen(0, "127.0.0.1", () => {
      const port = socket.address().port;
      socket.close(() => resolve(port));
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
  let output = "";
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (data) => {
      output = (output + data).slice(-3000);
    });
  const origin = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw Error(output);
    try {
      if ((await fetch(origin)).ok) return origin;
    } catch {
      /* Starting. */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error(output);
}
function reset() {
  instance = {
    id,
    series_id: seriesID,
    title: "详情编辑验收",
    status: "draft",
    activity_type: "course",
    quick_tag_codes: [],
    detail_blocks: [],
    presentation_revision: 1,
    publication_version: 0,
    version: 1,
    issue_no: 1,
  };
  writes.length = 0;
  receipts.clear();
  lostReceipt = false;
  malformedReceipt = false;
  conflict = false;
  failUploadAt = 0;
}
const image = (name) => ({
  name,
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+i6X8AAAAASUVORK5CYII=",
    "base64",
  ),
});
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
  let acceptDialog = true,
    dialogCount = 0;
  page.on("dialog", async (dialog) => {
    dialogCount++;
    await (acceptDialog ? dialog.accept() : dialog.dismiss());
  });
  await context.route("**/api/v1/xiangwan/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname.replace("/api/v1/xiangwan", "");
    const reply = (data) => route.fulfill({ json: envelope(data) });
    if (request.method() === "GET" && path.endsWith("/activity-types"))
      return reply({
        items: [{ code: "course", name: "课程", version: 1, series_count: 0, reference_count: 0 }],
      });
    if (request.method() === "GET") {
      if (path.endsWith("/questionnaire-settings") || path.endsWith("/questionnaire-default"))
        return reply({
          version: 0,
          series_version: 0,
          enabled: false,
          scope: "series",
          questionnaire: { configured: false, fields: [] },
        });
      if (path === "/admin/questionnaire-templates")
        return reply({ items: [], total: 0, page: 1, page_size: 100 });

      if (path === "/admin/auth/status")
        return reply({
          enabled: true,
          authenticated: true,
          principal_id: isolatedOperatorID,
          grants: [{ capability: "super_admin", scope_type: "tenant" }],
        });
      if (path === "/admin/instances")
        return reply({
          items: [{ instance, series_title: "详情测试系列", session_count: 0 }],
          total: 1,
          page: 1,
          page_size: 100,
        });
      if (path === "/admin/series")
        return reply({
          items: [
            {
              id: seriesID,
              title: "详情测试系列",
              status: "active",
              activity_type: "course",
              version: 1,
            },
          ],
          total: 1,
          page: 1,
          page_size: 100,
        });
      if (path === `/admin/instances/${id}`)
        return reply({
          instance,
          series: { id: seriesID, title: "详情测试系列", status: "active", version: 1 },
          sessions: [],
          questionnaire: { configured: false, fields: [] },
        });
      if (path === `/admin/instances/${id}/leaders`) return reply({ version: 0, items: [] });
      if (path.endsWith("/review-status"))
        return reply({
          public_review_available: false,
          public_review_eligible: false,
          sessions: [],
        });
      if (path.startsWith("/covers/") && failCoverPreview)
        return route.fulfill({ status: 503, body: "temporary image failure" });
      if (path.startsWith("/covers/"))
        return route.fulfill({ contentType: "image/png", body: image("preview.png").buffer });
      return reply({ items: [], total: 0, page: 1, page_size: 100 });
    }
    if (path === "/admin/cover-images") {
      uploads++;
      if (holdNextUpload) {
        holdNextUpload = false;
        await new Promise((resolve) => {
          releaseUpload = resolve;
        });
      }
      if (uploads === failUploadAt)
        return route.fulfill({ status: 500, json: { code: 500, message: "upload failed" } });
      return reply({ url: `/api/v1/xiangwan/covers/${String(uploads).padStart(32, "0")}.png` });
    }
    assert.equal(path, `/admin/instances/${id}`);
    assert.equal(request.method(), "PATCH");
    const body = request.postDataJSON(),
      operation = request.headers()["x-operation-id"] || request.headers()["idempotency-key"];
    writes.push({ body, operation });
    assert.ok(operation, "operation header missing");
    if (receipts.has(operation)) {
      const receipt = receipts.get(operation);
      assert.deepEqual(body, receipt.body);
      if (malformedReceipt) {
        malformedReceipt = false;
        return reply({ ...receipt.result, detail_blocks: [{ type: "text", body: "错误回执正文" }] });
      }
      return reply(receipt.result);
    }
    if (conflict)
      return route.fulfill({ status: 409, json: { code: 409, message: "version conflict" } });
    assert.equal(body.expected_presentation_revision, instance.presentation_revision);
    assert.deepEqual(Object.keys(body).sort(), ["detail_blocks", "expected_presentation_revision"]);
    instance = {
      ...instance,
      detail_blocks: body.detail_blocks,
      presentation_revision: instance.presentation_revision + 1,
    };
    receipts.set(operation, { body, result: structuredClone(instance) });
    if (lostReceipt) {
      lostReceipt = false;
      return route.abort("failed");
    }
    return reply(instance);
  });
  const open = async () => {
    await page.goto(`${origin}/activities/${id}`);
    await page.getByRole("button", { name: "编辑活动详情", exact: true }).click();
  };
  const editor = () => page.locator("#activity-details");
  const block = (index) => editor().locator(".detail-block-item").nth(index);
  const add = async (type) =>
    editor()
      .getByRole("button", { name: `添加${type}`, exact: true })
      .click();
  reset();
  await page.goto(`${origin}/activities`);
  await page.locator(`a[href^="/activities/${id}?mode=edit"]`).first().click();
  await page.getByRole("button", { name: "编辑活动详情", exact: true }).click();
  await add("文本");
  await block(0).getByRole("textbox").fill("离开保护输入");
  acceptDialog = false;
  let count = dialogCount;
  const discard = page.getByRole("dialog", { name: "放弃详情修改", exact: true });
  const cancelEdit = editor().getByRole("button", { name: "取消编辑", exact: true });
  await cancelEdit.click();
  await discard.getByRole("button", { name: "继续编辑", exact: true }).click();
  await discard.waitFor({ state: "detached" });
  assert.equal(dialogCount, count);
  assert.equal(await cancelEdit.evaluate((button) => document.activeElement === button), true);
  assert.equal(await block(0).getByRole("textbox").inputValue(), "离开保护输入");
  count = dialogCount;
  await page
    .getByRole("navigation", { name: "活动编辑模块" })
    .getByRole("link", { name: /基础信息/ })
    .click();
  assert.equal(dialogCount, count, "same-page module links preserve editing without prompting");
  const historyLength = await page.evaluate(() => history.length);
  count = dialogCount;
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => !location.hash);
  assert.equal(dialogCount, count, "module history within the editor does not discard input");
  assert.equal(await page.evaluate(() => history.length), historyLength);
  acceptDialog = false;
  count = dialogCount;
  await page.evaluate(() => history.back());
  await page.waitForFunction((url) => location.href === url, `${origin}/activities/${id}?mode=edit`);
  assert.equal(dialogCount, count + 1);
  assert.equal(await block(0).getByRole("textbox").inputValue(), "离开保护输入");
  acceptDialog = true;
  await page.evaluate(() => history.back());
  await page.waitForURL(`${origin}/activities`);
  await page.evaluate(() => history.forward());
  await page.waitForURL(`${origin}/activities/${id}?mode=edit`);
  await page.getByRole("button", { name: "编辑活动详情", exact: true }).click();
  assert.equal(await block(0).count(), 0);
  assert.equal(writes.length, 0);
  await add("文本");
  await block(0).getByRole("textbox").fill("取消后恢复预览");
  await cancelEdit.click();
  await discard.getByRole("button", { name: "放弃修改", exact: true }).click();
  await discard.waitFor({ state: "detached" });
  assert.equal(await page.getByText("取消后恢复预览", { exact: true }).count(), 0);
  console.log(
    "PASS 0: ordinary cancel, module links, declined/accepted browser back and forward preserve navigation history",
  );
  reset();
  await open();
  await add("标题");
  await block(0).getByRole("textbox").fill("活动安排");
  await add("文本");
  await block(1).getByRole("textbox").fill("第一行\n第二行");
  await add("图片组");
  holdNextUpload = true;
  const selectImages = page.waitForEvent("filechooser");
  await block(2).getByRole("button", { name: "批量添加图片", exact: true }).click();
  const imagePicker = await selectImages;
  assert.equal(await imagePicker.element().getAttribute("multiple"), "");
  assert.equal(await imagePicker.element().evaluate((input) => input.closest("section")?.getAttribute("aria-label")), "第 3 块图片组");
  await imagePicker.setFiles([image("a.png"), image("b.png")]);
  await page.getByText(/正在上传 1\/2/).waitFor();
  assert.equal(
    await editor().getByRole("button", { name: "保存活动详情", exact: true }).isDisabled(),
    true,
  );
  assert.equal(await block(0).getByRole("textbox").isDisabled(), true);
  assert.equal(
    await page.getByRole("button", { name: "编辑基础信息", exact: true }).isDisabled(),
    true,
  );
  assert.equal(
    await page.getByRole("button", { name: "新增场次", exact: true, includeHidden: true }).isDisabled(),
    true,
  );
  assert.equal(typeof releaseUpload, "function");
  releaseUpload();
  await page.waitForFunction(() => document.querySelectorAll(".detail-image-item").length === 2);
  await block(2).getByRole("button", { name: "图片 2上移", exact: true }).click();
  await add("链接");
  await block(3).getByRole("textbox").nth(0).fill("活动资料");
  await block(3).getByRole("textbox").nth(1).fill("https://example.com/docs?a=1&b=2");
  await block(3).getByRole("button", { name: "上移", exact: true }).click();
  await page.getByRole("tab", { name: "活动详情预览" }).click();
  assert.equal(await page.locator(".activity-preview-content h5").textContent(), "活动安排");
  assert.equal(
    await page.locator(".activity-preview-content .activity-content-images img").count(),
    2,
  );
  assert.equal(await page.locator(".activity-preview-content .activity-content-link").count(), 1);
  await page.screenshot({ path: `${artifacts}/second-part-details-desktop.png`, fullPage: true });
  for (const width of [320, 390, 428]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForFunction(
      () => document.querySelector(".sidebar").getBoundingClientRect().right <= 0,
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    if (width === 390) {
      await page.screenshot({ path: `${artifacts}/second-part-details-mobile-top.png` });
    }

    const activeToolbar = editor().locator(".detail-block-editor > .detail-block-toolbar");
    const toolbarStart = await activeToolbar.evaluate(
      (element) => window.scrollY + element.getBoundingClientRect().top,
    );
    await page.evaluate((target) => window.scrollTo(0, target), toolbarStart + 70);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    const layout = await activeToolbar.evaluate((element) => {
      const navigation = document.querySelector(".activity-editor-nav").getBoundingClientRect();
      const tools = element.getBoundingClientRect();
      const button = element.querySelector("button");
      const tap = button.getBoundingClientRect();
      return {
        scroll: window.scrollY,
        navBottom: navigation.bottom,
        toolbarTop: tools.top,
        toolbarBottom: tools.bottom,
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
        buttonHit: button.contains(document.elementFromPoint(tap.left + tap.width / 2, tap.top + tap.height / 2)),
      };
    });
    assert.ok(layout.scroll > toolbarStart, `${width}px scroll must pass the toolbar's normal position`);
    assert.ok(layout.toolbarTop >= layout.navBottom - 1 && layout.toolbarBottom < 844 && layout.buttonHit, JSON.stringify({ width, ...layout }));
    assert.equal(layout.horizontalOverflow, false, `${width}px viewport must not overflow`);

    const labelsStayInline = await editor().locator(".detail-block-item label:has(.required-mark)").evaluateAll((labels) => labels.every((label) => {
      const mark = label.querySelector(".required-mark").getBoundingClientRect();
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        if (!/^(标题|文本|链接标题|HTTPS 链接)$/.test(text.textContent.trim())) continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        const caption = range.getBoundingClientRect();
        return Math.abs((mark.top + mark.height / 2) - (caption.top + caption.height / 2)) <= 4;
      }
      return false;
    }));
    assert.equal(labelsStayInline, true, `${width}px required indicators should stay with their labels`);

    if (width === 390) {
      await page.screenshot({ path: `${artifacts}/second-part-details-mobile.png` });
      const priorCount = await editor().locator(".detail-block-item").count();
      await activeToolbar.getByRole("button", { name: "添加标题", exact: true }).click();
      assert.equal(await editor().locator(".detail-block-item").count(), priorCount + 1);
      await block(priorCount).getByRole("button", { name: "删除块", exact: true }).click();
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await editor().getByRole("button", { name: "保存活动详情", exact: true }).click();
  await page.getByText("活动详情已保存。", { exact: true }).waitFor();
  assert.deepEqual(
    instance.detail_blocks.map((item) => item.type),
    ["title", "text", "link", "image"],
  );
  assert.ok(instance.detail_blocks[3].images[0].url.endsWith("0002.png"));
  await page.reload();
  await page.getByRole("button", { name: "编辑活动详情", exact: true }).waitFor();
  assert.equal(await editor().getByText("第一行\n第二行", { exact: true }).count(), 1);
  console.log(
    "PASS 1: four types, block/image sorting, live preview, save/read and 1280/390 layouts",
  );

  reset();
  await open();
  await add("图片组");
  failUploadAt = uploads + 2;
  await block(0)
    .locator('input[type="file"]')
    .setInputFiles([image("first.png"), image("second.png")]);
  await page.getByText(/已上传 1\/2 张/).waitFor();
  assert.equal(await block(0).locator(".detail-image-item").count(), 1);
  failUploadAt = 0;
  await block(0)
    .locator('input[type="file"]')
    .setInputFiles([image("retry.png")]);
  await page.waitForFunction(() => document.querySelectorAll(".detail-image-item").length === 2);
  await block(0).getByRole("button", { name: "删除图片 1", exact: true }).click();
  assert.equal(await block(0).locator(".detail-image-item").count(), 1);
  await block(0).getByRole("button", { name: "删除块", exact: true }).click();
  await add("链接");
  await block(0).getByRole("textbox").nth(0).fill("错误链接");
  await block(0).getByRole("textbox").nth(1).fill("http://example.com/docs");
  await editor().getByRole("button", { name: "保存活动详情", exact: true }).click();
  await page.getByText(/需要填写 HTTPS 链接/).waitFor();
  assert.equal(writes.length, 0);
  console.log(
    "PASS 2: partial batch upload preserves successes, retry/delete and invalid-link validation",
  );

  reset();
  await page.reload();
  await page.getByRole("button", { name: "编辑活动详情", exact: true }).click();
  await add("文本");
  await block(0).getByRole("textbox").fill("原请求正文");
  lostReceipt = true;
  await editor().getByRole("button", { name: "保存活动详情", exact: true }).click();
  await page.getByText(/保存结果未知，当前内容已冻结/).waitFor();
  assert.equal(await block(0).getByRole("textbox").isDisabled(), true);
  const original = structuredClone(writes[0]);
  instance = {
    ...instance,
    presentation_revision: 4,
    detail_blocks: [{ type: "text", body: "另一位运营保存的新正文" }],
  };
  await page.reload();
  await page.getByText(/上次保存结果未知/).waitFor();
  assert.equal(await block(0).getByRole("textbox").inputValue(), "原请求正文");
  const retryDetail = editor().getByRole("button", { name: "核对原操作并重试", exact: true });
  malformedReceipt = true;
  await retryDetail.click();
  await page.getByText(/保存结果未知，当前内容已冻结/).waitFor();
  assert.deepEqual(writes[1], original);
  assert.equal(await block(0).getByRole("textbox").inputValue(), "原请求正文");
  await retryDetail.click();
  await page.getByText("活动详情已保存。", { exact: true }).waitFor();
  await editor().getByText("另一位运营保存的新正文", { exact: true }).waitFor();
  assert.deepEqual(writes[2], original);
  assert.equal(instance.presentation_revision, 4);
  console.log("PASS 3: malformed historical receipt remains pending, exact retry confirms and reload preserves current content");

  reset();
  await open();
  await add("文本");
  await block(0).getByRole("textbox").fill("冲突时保留的输入");
  conflict = true;
  instance.presentation_revision = 4;
  await editor().getByRole("button", { name: "保存活动详情", exact: true }).click();
  await page.getByText(/编辑内容已保留/).waitFor();
  assert.equal(await block(0).getByRole("textbox").inputValue(), "冲突时保留的输入");
  await cancelEdit.click();
  await discard.getByRole("button", { name: "放弃修改", exact: true }).click();
  conflict = false;
  await page.getByRole("button", { name: "编辑活动详情", exact: true }).click();
  await add("文本");
  await block(0).getByRole("textbox").fill("重新读取后保存");
  await editor().getByRole("button", { name: "保存活动详情", exact: true }).click();
  await page.getByText("活动详情已保存。", { exact: true }).waitFor();
  assert.equal(writes.at(-1).body.expected_presentation_revision, 4);
  console.log("PASS 4: conflict preserves inputs and reopening uses fresh server revision");

  reset();
  instance.cover_image_url = "/api/v1/xiangwan/covers/abcdefabcdefabcdefabcdefabcdefab.png";
  instance.detail_blocks = [{ type: "text", body: "保留原正文" }];
  failCoverPreview = true;
  await open();
  await page.getByRole("button", { name: "重新加载封面预览", exact: true }).waitFor();
  failCoverPreview = false;
  await page.getByRole("button", { name: "重新加载封面预览", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".activity-preview-cover img")?.naturalWidth > 0);
  const uploadsBeforeReuse = uploads;
  await page.setViewportSize({ width: 390, height: 844 });
  const toolbar = editor().locator(".detail-block-editor > .detail-block-toolbar");
  assert.equal(await toolbar.count(),1);
  assert.equal(await toolbar.evaluate((element) => getComputedStyle(element).position),"sticky");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await editor().getByRole("button", { name: "将封面加入详情", exact: true }).click();
  assert.equal(await block(0).locator(".detail-image-item").count(), 1);
  assert.equal(await block(1).getByRole("textbox").inputValue(), "保留原正文");
  assert.equal(await editor().getByRole("button", { name: "封面已加入详情", exact: true }).isDisabled(), true);
  assert.equal(uploads, uploadsBeforeReuse, "cover reuse must not upload a second file");
  await editor().getByRole("button", { name: "保存活动详情", exact: true }).click();
  await page.getByText("活动详情已保存。", { exact: true }).waitFor();
  assert.equal(instance.detail_blocks[0].images[0].url, instance.cover_image_url);
  assert.equal(instance.detail_blocks[1].body, "保留原正文");
  await page.reload();
  await page.getByRole("button", { name: "编辑活动详情", exact: true }).click();
  assert.equal(await editor().getByRole("button", { name: "封面已加入详情", exact: true }).isDisabled(), true);
  console.log("PASS cover preview recovers after 503; cover reuse preserves text/order, prevents duplicate insertion and persists without another upload");

  reset();
  await open();
  await add("文本");
  await block(0).getByRole("textbox").fill("存储不可用时不提交");
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw Error("storage blocked");
    };
  });
  await editor().getByRole("button", { name: "保存活动详情", exact: true }).click();
  await page.getByText(/无法保存操作恢复记录，尚未提交/).waitFor();
  assert.equal(writes.length, 0);
  assert.deepEqual(errors, []);
  console.log("PASS 5: storage failure prevents submission; no browser runtime errors");
} finally {
  await browser?.close();
  server?.kill();
}
