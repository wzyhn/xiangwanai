import assert from 'node:assert/strict';
import { chooseActivityOption } from "./isolated-operator-session.mjs";
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.XIANGWAN_PLAYWRIGHT_MODULE||'playwright');
const {createXiangwanApi}=require('../../miniprogram-xiangwan/services/xiangwan-api.js');
const {projectActivityReview}=require('../../miniprogram-xiangwan/features/past-activities/model.js');
const {projectHomePage,projectSessionDetail}=require('../../miniprogram-xiangwan/features/catalog/model.js');
const appDirectory=fileURLToPath(new URL('../',import.meta.url));
// Started by the isolated Go integration fixture. Never targets production.
const root=process.env.XIANGWAN_VERIFY_ARTIFACTS||process.env.XIANGWAN_BROWSER_ARTIFACTS||fileURLToPath(new URL('../../../.plan/xiangwan-admin-crud/protocol-pg/',import.meta.url));
await fs.mkdir(root,{recursive:true});
const apiOrigin=process.env.XW_QA_API_ORIGIN,origin=process.env.XW_QA_ADMIN_ORIGIN;
assert.equal(new URL(apiOrigin).hostname,'127.0.0.1');assert.equal(new URL(origin).hostname,'127.0.0.1');assert.equal(new URL(origin).protocol,'https:');
const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const p=server.address().port;server.close(()=>resolve(p));});});
const local='http://127.0.0.1:'+port;
const server=spawn(process.execPath,[require.resolve('next/dist/bin/next'),'start','-H','127.0.0.1','-p',String(port)],{cwd:appDirectory,windowsHide:true,env:{...process.env,XIANGWAN_ADMIN_API_ORIGIN:apiOrigin},stdio:'ignore'});
const guard=setTimeout(()=>server.kill(),180000);
let browser,proxy;const contexts=[];const network=[],errors=[],results=[];
let interruptReceipt;
const save=()=>fs.writeFile(root+'/browser-real-pg.json',JSON.stringify({scope:'Edge UI -> Go API using a restricted PostgreSQL role -> mini program API client and view models; isolated TLS protocol IdP and local cover storage',results,network,errors},null,2));
try{
 for(let n=0;n<100;n++){if(server.exitCode!==null)throw Error('bounded candidate server exited');try{if((await fetch(local+'/login')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 proxy=https.createServer({cert:await fs.readFile(process.env.XW_QA_TLS_CERT_FILE),key:await fs.readFile(process.env.XW_QA_TLS_KEY_FILE)},(request,response)=>{
  const u=new URL(request.url,origin);assert.equal(u.origin,origin);const isAPI=u.pathname.startsWith('/api/');
  const upstream=http.request((isAPI?apiOrigin:local)+u.pathname+u.search,{method:request.method,headers:request.headers},reply=>{
   if(isAPI)network.push({path:u.pathname,method:request.method,status:reply.statusCode,hasCSRF:!!request.headers['x-xiangwan-csrf-token']});
   if(request.method==='POST'&&interruptReceipt?.matches(u.pathname)&&reply.statusCode===interruptReceipt.status){
    interruptReceipt=undefined;
    // Send headers before truncating the committed receipt so Chromium cannot
    // transparently replay the request on a fresh connection.
    response.writeHead(reply.statusCode,{'Content-Type':'application/json','Content-Length':32,'Connection':'close'});
    response.write('{',()=>response.destroy());
    reply.resume();
    return;
   }
   response.writeHead(reply.statusCode,reply.headers);reply.pipe(response);
  });upstream.on('error',()=>{if(response.destroyed)return;if(!response.headersSent)response.writeHead(502);response.end('isolated upstream unavailable');});request.pipe(upstream);
 });
 await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(Number(new URL(origin).port),'127.0.0.1',resolve);});
 browser=await chromium.launch({headless:true,...(process.env.XIANGWAN_BROWSER_EXECUTABLE?{executablePath:process.env.XIANGWAN_BROWSER_EXECUTABLE}:{})});
 async function newPage(actor){
  const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1280,height:900}});contexts.push(context);
  const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push({actor,error:e.message}));return {context,page};
 }
 async function login(actor){
  const {context,page}=await newPage(actor);await page.goto(origin+'/login?return_to=%2Fseries');
  await page.getByRole('link',{name:'使用统一身份登录',exact:true}).click();
  await page.locator('input[name="username"]').fill(actor);await page.locator('input[name="password"]').fill('isolated-password');
  await page.getByRole('button',{name:'登录隔离身份',exact:true}).click();
  await page.waitForURL(origin+'/series');
  const status=await page.evaluate(async()=>{const r=await fetch('/api/v1/xiangwan/admin/auth/status');return {http:r.status,...(await r.json()).data};});
  assert.equal(status.http,200);assert.equal(status.authenticated,true);
  const cookies=await context.cookies(origin);const session=cookies.find(c=>c.name==='__Host-xiangwan_admin_session');assert.ok(session?.secure&&session?.httpOnly);assert.equal(session.sameSite,'Lax');
  return {context,page,principalHash:createHash('sha256').update(status.principal_id).digest('hex')};
 }
 const guest=await newPage('guest');await guest.page.goto(origin+'/activities');await guest.page.waitForURL(/\/login/);
 assert.equal(await guest.page.evaluate(async()=>{const r=await fetch('/api/v1/xiangwan/admin/series');return r.status;}),401);results.push({case:'anonymous protected deep link and API',status:'PASSED'});await save();
 const deep='/activities/11111111-1111-4111-8111-111111111111?mode=edit&return_to=%2Factivities%3Fstatus%3Ddraft';
 const deepGuest=await newPage('deep-link');
 await deepGuest.page.goto(origin+deep);await deepGuest.page.waitForURL(/\/login/);
 assert.equal(new URL(deepGuest.page.url()).searchParams.get('return_to'),deep);
 await deepGuest.page.getByRole('link',{name:'使用统一身份登录',exact:true}).click();
 await deepGuest.page.locator('input[name="username"]').fill('super-a');
 await deepGuest.page.locator('input[name="password"]').fill('isolated-password');
 await deepGuest.page.getByRole('button',{name:'登录隔离身份',exact:true}).click();
 await deepGuest.page.waitForURL(origin+deep);
 results.push({case:'deep link mode and nested return_to round-trip through OIDC',status:'PASSED'});await save();
 const a=await login('super-a');await a.page.getByRole('button',{name:'新增系列',exact:true}).click();
 await a.page.getByLabel('系列名称',{exact:false}).fill('Protocol browser Series');await chooseActivityOption(a.page.getByRole('dialog'),'新系列活动类型','课程');await a.page.getByRole('button',{name:'创建系列',exact:true}).click();await a.page.getByRole('article',{name:'Protocol browser Series',exact:true}).waitFor();
 await a.page.reload();await a.page.getByRole('article',{name:'Protocol browser Series',exact:true}).waitFor();results.push({case:'normal TLS OIDC login, actual PostgreSQL Series create and reread',status:'PASSED'});await save();
 const b=await login('super-b');assert.notEqual(a.principalHash,b.principalHash);await b.page.getByRole('article',{name:'Protocol browser Series',exact:true}).waitFor();results.push({case:'independent second staff identity reads committed object',status:'PASSED'});await save();
 const finance=await login('finance');await finance.page.getByRole('heading',{name:'当前账号没有此页面权限',exact:true}).waitFor();assert.equal(await finance.page.evaluate(async()=>{const r=await fetch('/api/v1/xiangwan/admin/series');return r.status;}),403);results.push({case:'finance UI and actual backend both deny activity scope',status:'PASSED'});await save();
 const csrf=await a.page.evaluate(async()=>{const r=await fetch('/api/v1/xiangwan/admin/series',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({title:'Must never be persisted',activity_type:'course',home_visible:false})});return r.status;});assert.equal(csrf,403);results.push({case:'real browser staff cookie without CSRF cannot write',status:'PASSED'});
 try{
  const review=await verifyPublishedReview(a.page,b.page,guest.page);
  const source=await verifyActivityCreation(a.page,review);
  await verifyActivityCopy(a.page,review,source);
 }catch(error){
  await a.page.screenshot({path:root+'/admin-real-pg-review-failure.png'}).catch(()=>{});
  throw error;
 }
 assert.deepEqual(errors,[]);await a.page.screenshot({path:root+'/admin-real-pg-series.png',fullPage:true});await save();console.log('PASS real Edge + TLS protocol IdP + restricted PostgreSQL: '+results.length+' workflows; no auth mocks, no injected staff cookie');
}finally{await save();for(const context of contexts)await context.close().catch(()=>{});await browser?.close();proxy?.closeAllConnections();proxy?.close();clearTimeout(guard);server.kill();}

async function verifyPublishedReview(editor, photos, guest) {
  const {
    XW_QA_REVIEW_INSTANCE_ID: past,
    XW_QA_CURRENT_INSTANCE_ID: current,
    XW_QA_CURRENT_SESSION_ID: session,
  } = process.env;
  for (const id of [past, current, session]) assert.match(id, /^[0-9a-f-]{36}$/);
  const endpoint = `/api/v1/xiangwan/instances/${past}/review`;
  const adminPublish = `/api/v1/xiangwan/admin/instances/${past}/review-materials/publish`;
  const readPublic = (url) =>
    guest.evaluate(async (url) => {
      const response = await fetch(url, { credentials: 'omit', cache: 'no-store' });
      return { status: response.status, body: await response.json() };
    }, url);
  const mini = createXiangwanApi({
    request: async ({ url, authMode }) => {
      assert.equal(authMode, 'none');
      const response = await readPublic(url);
      assert.equal(response.status, 200, `${url} ${JSON.stringify(response.body)}`);
      assert.equal(response.body.code, 0);
      return response.body.data;
    },
  });
  const projectOptions = { apiBaseUrl: origin };
  const reviewTitle = '验收回顾资料';
  const updatedTitle = '验收回顾资料更新版';
  const paragraph = '手机后台保存的回顾正文';
  const btn = (target, name) => target.getByRole('button', { name, exact: true });
  await editor.setViewportSize({ width: 390, height: 844 });
  await editor.goto(`${origin}/past-activities/${past}/resources`);
  await editor.getByLabel('回顾标题', { exact: true }).fill(reviewTitle);
  await btn(editor, '添加文字').click();
  await editor.getByLabel('文字内容', { exact: true }).fill(paragraph);
  await btn(editor, '添加图片组').click();
  const picker = editor.waitForEvent('filechooser');
  await btn(editor, '批量上传图片').click();
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAwAAAAMCAIAAADZF8uwAAAAQklEQVR4nGMQiW0jiBgIqgiePY+AouDZ8wgogqjApwiuAqciZBXYFaGpwKIIUwW6IqwqUBThUoFQhEcFVBF+FUBFAJ6ysVtIMP6zAAAAAElFTkSuQmCC',
    'base64',
  );
  await (
    await picker
  ).setFiles(
    [1, 2, 3, 4].map((n) => ({ name: `review-${n}.png`, mimeType: 'image/png', buffer: image })),
  );
  await editor.waitForFunction(
    () =>
      [...document.querySelectorAll('.review-edit-image img')].filter(
        (img) => img.complete && img.naturalWidth > 0,
      ).length === 4,
  );
  const assets = await editor
    .locator('.review-edit-image img')
    .evaluateAll((images) => images.map((img) => img.getAttribute('src')));
  assert.equal(new Set(assets).size, 4);
  for (const url of assets) assert.match(url, /^\/api\/v1\/xiangwan\/covers\/[0-9a-f]{32}\.png$/);
  await btn(editor, '保存草稿').click();
  await editor.getByText(/草稿已保存/).waitFor();
  const privateDraft = await readPublic(endpoint);
  assert.ok(
    privateDraft.status === 404 ||
      (privateDraft.status === 200 && privateDraft.body.data.documents.length === 0),
    JSON.stringify(privateDraft),
  );
  const preview = editor.getByRole('region', { name: '回顾预览', exact: true });
  async function previewDraft(title, expected, cover) {
    await btn(editor, '预览').click();
    await preview.getByText('即将发布', { exact: true }).waitFor();
    await preview.getByRole('heading', { name: title, exact: true }).waitFor();
    assert.deepEqual(
      await preview
        .locator('img')
        .evaluateAll((imgs) => imgs.map((img) => img.getAttribute('src'))),
      expected,
    );
    if (cover)
      assert.equal(
        await preview
          .locator('figure')
          .filter({ hasText: '封面' })
          .locator('img')
          .getAttribute('src'),
        cover,
      );
  }
  async function assertPublicReview(title, expected, cover) {
    const review = projectActivityReview(await mini.getPublicReview(past), projectOptions);
    const document = review.documents.find((doc) => doc.title === title);
    assert.ok(document, `missing published ${title}`);
    assert.ok(document.blocks.some((block) => block.text === paragraph));
    assert.deepEqual(
      document.blocks.filter((block) => block.isImage).map((block) => block.mediaUrl),
      expected.map((url) => origin + url),
    );
    assert.equal(review.heroImageUrl, origin + cover);
  }
  await previewDraft(reviewTitle, assets);
  await btn(editor, '发布').click();
  await editor.getByText(/回顾已发布/).waitFor();
  await assertPublicReview(reviewTitle, assets, assets[0]);
  results.push({
    case: 'mobile Edge uploads real files and saves a private draft, then publishes to the mini review client',
    status: 'PASSED',
  });
  await save();

  await photos.goto(`${origin}/past-activities/${past}/photos`);
  const row = (url) =>
    photos.locator('.photo-curation-row').filter({ has: photos.locator(`a[href="${url}"]`) });
  await btn(row(assets[3]), '上移').click();
  await btn(row(assets[3]), '设为封面').click();
  await btn(row(assets[0]), '隐藏').click();
  await btn(photos, '保存照片与封面').click();
  await photos.getByText('照片顺序和封面已保存。', { exact: true }).waitFor();
  const curated = [assets[1], assets[3], assets[2]];
  await assertPublicReview(reviewTitle, curated, assets[3]);
  await btn(editor, '查看回顾').click();
  await preview.getByText('当前公开版本', { exact: true }).waitFor();
  await preview.getByRole('heading', { name: reviewTitle, exact: true }).waitFor();
  await editor.getByLabel('回顾标题', { exact: true }).fill(updatedTitle);
  await btn(editor, '保存草稿').click();
  await editor.getByText(/草稿已保存/).waitFor();
  await previewDraft(updatedTitle, curated, assets[3]);
  await btn(row(assets[1]), '设为封面').click();
  await btn(photos, '保存照片与封面').click();
  await photos.getByText('照片顺序和封面已保存。', { exact: true }).waitFor();
  await btn(editor, '更新发布').click();
  await editor.getByText('公开照片设置已更新，请重新预览后发布。', { exact: true }).waitFor();
  await assertPublicReview(reviewTitle, curated, assets[1]);
  await previewDraft(updatedTitle, curated, assets[1]);
  const separatedPhotos = await preview.locator('img').evaluateAll((images) => {
    const boxes = images.map((image) => image.getBoundingClientRect());
    return boxes.slice(1).every((box, index) => box.top > boxes[index].bottom);
  });
  assert.equal(separatedPhotos, true);
  await editor.screenshot({ path: root + '/admin-real-pg-review-mobile.png' });

  const publishRequests = [];
  editor.on('request', (request) => {
    if (new URL(request.url()).pathname === adminPublish && request.method() === 'POST') {
      publishRequests.push({ key: request.headers()['idempotency-key'], body: request.postData() });
    }
  });
  interruptReceipt = { status: 200, matches: (pathname) => pathname === adminPublish };
  await btn(editor, '更新发布').click();
  await editor.getByText(/请求结果尚未确认/).waitFor();
  assert.equal(interruptReceipt, undefined);
  await assertPublicReview(updatedTitle, curated, assets[1]);
  await editor.reload();
  await btn(editor, '重试原请求').click();
  await editor.getByText(/回顾已发布/).waitFor();
  assert.equal(publishRequests.length, 2);
  assert.match(publishRequests[0].key, /^[0-9a-f-]{36}$/);
  assert.match(JSON.parse(publishRequests[0].body).expected_preview_token, /^[0-9a-f]{64}$/);
  assert.deepEqual(publishRequests[0], publishRequests[1]);
  results.push({
    case: 'second OIDC operator changes cover, stale preview is rejected, original committed publish replays after a dropped HTTP response',
    status: 'PASSED',
  });
  await save();

  const home = projectHomePage(await mini.getHomeSessions(), projectOptions);
  assert.equal(home.cards.find((card) => card.title === '发布验收本期')?.sessionId, session);
  const beforeSelection = projectSessionDetail(
    await mini.getSessionDetail(session),
    projectOptions,
  );
  assert.equal(beforeSelection.previousReview, null);
  await editor.goto(`${origin}/activities/${current}?mode=edit`);
  const previousSection = editor.locator('#activity-previous');
  await chooseActivityOption(editor, '往期精彩引用期次', '发布验收往期');
  await previousSection.getByText(/已自动带出 3 张公开图片/).waitFor();
  await btn(previousSection, '保存往期精彩').click();
  await editor.getByText('往期精彩选择已保存', { exact: true }).waitFor();
  const detail = projectSessionDetail(await mini.getSessionDetail(session), projectOptions);
  assert.equal(detail.previousReview?.instanceId, past);
  assert.deepEqual(
    detail.previousReview?.imageUrls,
    curated.map((url) => origin + url),
  );
  results.push({
    case: 'mini home resolves the exact session and reads three selected historical photos after the mobile admin binds the review',
    status: 'PASSED',
  });
  await save();
  return { mini, past, current, session, imageUrls: detail.previousReview.imageUrls };
}

async function verifyActivityCreation(editor, { mini, past, current, session, imageUrls }) {
  const draftTitle = '手机后台新建验收活动';
  const finalTitle = '手机后台修改后的验收活动';
  const projectOptions = { apiBaseUrl: origin };
  const btn = (target, name) => target.getByRole('button', { name, exact: true });
  const readHome = async () => projectHomePage(await mini.getHomeSessions(), projectOptions);
  await editor.goto(origin + '/series');
  const series = editor.getByRole('article', { name: '发布验收系列', exact: true });
  await series.getByRole('link', { name: '新建一期', exact: true }).click();
  await editor.waitForURL((url) => url.pathname === '/activities/new' && url.searchParams.has('series_id'));
  const type = editor.getByLabel('活动类型（由系列带出）', { exact: true });
  await editor.waitForFunction(() => [...document.querySelectorAll('input')].some((input) => input.value === '专题活动'));
  assert.equal(await type.inputValue(), '专题活动');
  assert.equal(await type.getAttribute('readonly'), '');
  await editor.locator('input[data-activity-field="instanceTitle"]').fill(draftTitle);

  const dates = editor.locator('#activity-schedule');
  const now = Date.now();
  const localTime = (hoursFromNow) => new Date(now + (8 + hoursFromNow) * 3600000)
    .toISOString().slice(0, 16).replace('T', ' ');
  const dateValues = [['报名开始', -1], ['报名截止', 2], ['活动开始', 3], ['活动结束', 4]];
  const dateField = (name) => dates.getByRole('textbox', { name, exact: true });
  for (const [label, offset] of dateValues) await dateField(label).fill(localTime(offset));
  const start = localTime(3);
  await btn(dates, '选择活动开始日期').click();
  await editor.locator('.t-date-picker__cell:not(.t-date-picker__cell--additional)')
    .getByText(String(Number(start.slice(8, 10))), { exact: true }).click();
  assert.equal(await dateField('活动开始').inputValue(), start);

  await editor.getByLabel('场地名称', { exact: false }).fill('本地验收场地');
  await editor.getByLabel('完整地址', { exact: false }).fill('天津市河西区本地验收地址');
  await editor.getByText('手动输入或粘贴坐标', { exact: true }).click();
  await editor.getByLabel('地图坐标', { exact: true }).fill('117.2, 39.1');
  await btn(editor, '填入坐标').click();
  await editor.getByText(/已设置地图位置/).waitFor();
  await chooseActivityOption(editor, '往期精彩引用期次', '发布验收往期');
  await editor.locator('#activity-previous').getByText(/已自动带出 3 张公开图片/).waitFor();
  await btn(editor, '预览').click();
  const createPreview = editor.getByRole('dialog', { name: '活动预览', exact: true });
  await createPreview.waitFor();
  await createPreview.getByRole('tab', { name: '活动详情预览', exact: true }).click();
  const photos = createPreview.getByRole('img', { name: /往期照片/ });
  await photos.first().waitFor();
  const previews = await photos.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).backgroundImage));
  assert.deepEqual(previews, imageUrls.map((url) => `url("${url}")`));
  await editor.screenshot({ path: root + '/admin-real-pg-create-preview-mobile.png' });
  await btn(createPreview, '继续编辑').click();

  const sessionEndpoint = /^\/api\/v1\/xiangwan\/admin\/instances\/[0-9a-f-]+\/sessions$/;
  const sessionRequests = [];
  const recordSessionRequest = (request) => {
    const pathname = new URL(request.url()).pathname;
    if (sessionEndpoint.test(pathname) && request.method() === 'POST') {
      sessionRequests.push({ pathname, key: request.headers()['idempotency-key'], body: request.postData() });
    }
  };
  editor.on('request', recordSessionRequest);
  interruptReceipt = { status: 201, matches: (pathname) => sessionEndpoint.test(pathname) };
  await btn(editor, '保存活动草稿').click();
  const retry = btn(editor, '确认未知结果并重试');
  await retry.waitFor();
  assert.equal(interruptReceipt, undefined);
  await editor.reload();
  await retry.click();
  const saved = editor.getByRole('dialog', { name: '草稿已保存', exact: true });
  await saved.waitFor();
  editor.off('request', recordSessionRequest);
  const instanceId = new URL(editor.url()).searchParams.get('saved');
  assert.match(instanceId, /^[0-9a-f-]{36}$/);
  assert.equal(sessionRequests.length, 2);
  assert.equal(sessionRequests[0].pathname, `/api/v1/xiangwan/admin/instances/${instanceId}/sessions`);
  assert.match(sessionRequests[0].key, /^[0-9a-f-]{36}$/);
  assert.deepEqual(sessionRequests[0], sessionRequests[1]);
  assert.ok(!(await readHome()).cards.some((card) => card.title === draftTitle));
  results.push({
    case: 'mobile series creates a draft and recovers the exact committed first session after receipt loss',
    status: 'PASSED',
  });
  await save();

  await btn(saved, '留在草稿列表').click();
  await editor.getByRole('link', { name: '编辑', exact: true }).click();
  await btn(editor, '编辑基础信息').click();
  await editor.getByLabel('活动名称', { exact: false }).fill(finalTitle);
  await btn(editor, '保存基础信息').click();
  await editor.getByText('基础信息已保存。', { exact: true }).waitFor();
  await btn(editor, '发布与场次').click();
  await btn(editor, '发布到小程序').click();
  const confirmation = editor.getByRole('dialog', { name: '确认发布活动', exact: true });
  await confirmation.waitFor();
  assert.ok(!(await readHome()).cards.some((card) => card.title === finalTitle));
  await btn(confirmation, '确认发布').click();
  const published = editor.getByRole('dialog', { name: '发布结果', exact: true });
  await published.getByRole('status').getByText(/发布成功，本次回执的公开版本为 v1/).waitFor();
  const layout = await published.evaluate((dialog) => {
    const bounds = dialog.getBoundingClientRect();
    return { height: bounds.height, top: bounds.top, bottom: innerHeight - bounds.bottom,
      left: bounds.left, right: innerWidth - bounds.right, viewportHeight: innerHeight };
  });
  assert.ok(layout.height < layout.viewportHeight / 2 && layout.left >= 15 && layout.right >= 15 &&
    Math.abs(layout.top - layout.bottom) < 2, JSON.stringify(layout));
  const home = await readHome();
  const card = home.cards.find((item) => item.title === finalTitle);
  assert.ok(card, 'the new current issue should appear at the public home');
  assert.ok(!home.cards.some((item) => item.title === '发布验收本期'));
  const payload = await mini.getSessionDetail(card.sessionId);
  const detail = projectSessionDetail(payload, projectOptions);
  assert.equal(payload.instance_id, instanceId);
  assert.equal(payload.activity_type, 'special_event');
  assert.equal(detail.sessionId, card.sessionId);
  assert.equal(detail.previousReview?.instanceId, past);
  assert.deepEqual(detail.previousReview?.imageUrls, imageUrls);
  assert.equal((await mini.getSessionDetail(session)).instance_id, current);
  await editor.screenshot({ path: root + '/admin-real-pg-activity-published-mobile.png' });
  await btn(published, '知道了').click();
  await published.waitFor({ state: 'detached' });
  results.push({
    case: 'mobile edit and publish moves the home pointer and preserves three selected photos on the exact mini session',
    status: 'PASSED',
  });
  await save();
  return { instanceId, sessionId: card.sessionId, title: finalTitle, sessionTitle: draftTitle };
}

async function verifyActivityCopy(editor, { mini, past, imageUrls }, source) {
  const title = '手机后台复制的新一期';
  const sessionTitle = '下一期首场';
  const projectOptions = { apiBaseUrl: origin };
  const readHome = async () => projectHomePage(await mini.getHomeSessions(), projectOptions);
  const btn = (target, name) => target.getByRole('button', { name, exact: true });
  const sourceRead = `**/api/v1/xiangwan/admin/instances/${source.instanceId}`;
  let releaseRead;
  const delayedRead = new Promise((resolve) => { releaseRead = resolve; });
  await editor.route(sourceRead, async (route) => {
    await delayedRead;
    await route.fulfill({ status: 503, json: { code: 503, message: '隔离测试暂停读取复制来源' } });
  });
  try {
    await editor.getByRole('link', { name: '复制为新一期', exact: true }).click();
    await editor.waitForURL((url) => url.searchParams.get('copy_instance_id') === source.instanceId);
    await editor.getByText('正在读取复制来源…', { exact: true }).waitFor();
    assert.equal(await editor.locator('input[data-activity-field="instanceTitle"]').count(), 0);
    releaseRead();
    await editor.getByText('复制来源暂不可读取', { exact: true }).waitFor();
    assert.equal(await btn(editor, '保存活动草稿').count(), 0);
  } finally {
    releaseRead();
    await editor.unroute(sourceRead);
  }
  const catalogue = /\/api\/v1\/xiangwan\/admin\/series(?:\?.*)?$/;
  let releaseCatalogue;
  const delayedCatalogue = new Promise((resolve) => { releaseCatalogue = resolve; });
  await editor.route(catalogue, async (route) => {
    await delayedCatalogue;
    await route.continue();
  }, { times: 1 });
  try {
    const sourceResponse = editor.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith(`/admin/instances/${source.instanceId}`) &&
      response.status() === 200,
    );
    await btn(editor, '重新读取复制来源').click();
    await sourceResponse;
    await editor.getByText('正在读取复制来源…', { exact: true }).waitFor();
    assert.equal(await editor.locator('input[data-activity-field="instanceTitle"]').count(), 0);
  } finally {
    releaseCatalogue();
  }
  await editor.getByText(/已带入.*1 个场次设置/).waitFor();
  const issueTitle = editor.locator('input[data-activity-field="instanceTitle"]');
  assert.equal(await issueTitle.inputValue(), '');
  assert.equal(await editor.locator('input[data-activity-field="issueNo"]').inputValue(), '');
  assert.equal(await editor.getByLabel('活动类型（由系列带出）', { exact: true }).inputValue(), '专题活动');
  assert.equal(await editor.getByLabel('场地名称', { exact: false }).inputValue(), '本地验收场地');
  assert.equal(await editor.locator('input[data-activity-field="priceYuan"]').inputValue(), '0.00');
  const previous = editor.getByRole('combobox', { name: '往期精彩引用期次', exact: true });
  assert.equal(await previous.getAttribute('data-selected-value'), '');
  await issueTitle.fill(title);
  await editor.getByRole('link', { name: '去填写场次时间', exact: true }).click();
  await editor.waitForURL((url) => url.hash === '#activity-schedule');
  await editor.waitForFunction(() => {
    const navigation = document.querySelector('.activity-editor-nav')?.getBoundingClientRect();
    const schedule = document.querySelector('#activity-schedule h3')?.getBoundingClientRect();
    return navigation && schedule && schedule.top >= navigation.bottom - 1 && schedule.bottom <= innerHeight;
  });
  const firstSession = editor.getByRole('textbox', { name: '首场次名称（可选）', exact: true });
  assert.equal(await firstSession.inputValue(), source.sessionTitle);
  await editor.screenshot({ path: root + '/admin-real-pg-copy-schedule-mobile.png' });
  await firstSession.fill(sessionTitle);
  const dateFields = editor.locator('#activity-schedule input[data-activity-field$="At"]');
  assert.deepEqual(await dateFields.evaluateAll((inputs) => inputs.map((input) => input.value)), ['', '', '', '']);
  const now = Date.now();
  for (const [index, offset] of [-1, 26, 27, 28].entries()) {
    const localTime = new Date(now + (8 + offset) * 3600000).toISOString().slice(0, 16).replace('T', ' ');
    await dateFields.nth(index).fill(localTime);
  }
  await chooseActivityOption(editor, '往期精彩引用期次', '发布验收往期');
  await editor.locator('#activity-previous').getByText(/已自动带出 3 张公开图片/).waitFor();

  const endpoint = `/api/v1/xiangwan/admin/instances/${source.instanceId}/copies`;
  const requests = [];
  const recordCopy = (request) => {
    if (new URL(request.url()).pathname === endpoint && request.method() === 'POST') {
      requests.push({ key: request.headers()['idempotency-key'], body: request.postData() });
    }
  };
  editor.on('request', recordCopy);
  interruptReceipt = { status: 201, matches: (pathname) => pathname === endpoint };
  await btn(editor, '保存活动草稿').click();
  const retry = btn(editor, '确认未知结果并重试');
  await retry.waitFor();
  assert.equal(interruptReceipt, undefined);
  await editor.reload();
  await editor.getByText('已恢复本次复制的设置。', { exact: true }).waitFor();
  await retry.click();
  const saved = editor.getByRole('dialog', { name: '草稿已保存', exact: true });
  await saved.waitFor();
  editor.off('request', recordCopy);
  const copyId = new URL(editor.url()).searchParams.get('saved');
  assert.match(copyId, /^[0-9a-f-]{36}$/);
  assert.notEqual(copyId, source.instanceId);
  assert.equal(requests.length, 2);
  assert.match(requests[0].key, /^[0-9a-f-]{36}$/);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(JSON.parse(requests[0].body).previous_review_instance_id, past);
  const draftHome = await readHome();
  assert.equal(draftHome.cards.find((card) => card.title === source.title)?.sessionId, source.sessionId);
  assert.ok(!draftHome.cards.some((card) => card.title === title));
  results.push({ case: 'copy blocks edits on source failure, retries the read, resets dates and replays its exact committed draft once', status: 'PASSED' });
  await save();

  await saved.getByRole('link', { name: '去发布', exact: true }).click();
  const confirmation = editor.getByRole('dialog', { name: '确认发布活动', exact: true });
  await btn(confirmation, '确认发布').click();
  await editor.getByRole('dialog', { name: '发布结果', exact: true }).getByText(/发布成功/).waitFor();
  const newCard = (await readHome()).cards.find((card) => card.title === title);
  assert.ok(newCard);
  assert.notEqual(newCard.sessionId, source.sessionId);
  const before = await mini.getSessionDetail(source.sessionId);
  const after = await mini.getSessionDetail(newCard.sessionId);
  assert.equal(before.instance_id, source.instanceId);
  assert.equal(after.instance_id, copyId);
  assert.equal(before.session_title, source.sessionTitle);
  assert.equal(after.session_title, sessionTitle);
  assert.notEqual(after.session_start_at, before.session_start_at);
  assert.equal(after.price_cents, before.price_cents);
  assert.equal(after.delivery.venue_name, '本地验收场地');
  assert.equal(after.delivery.venue_name, before.delivery.venue_name);
  for (const detail of [before, after]) {
    const previousReview = projectSessionDetail(detail, projectOptions).previousReview;
    assert.equal(previousReview?.instanceId, past);
    assert.deepEqual(previousReview?.imageUrls, imageUrls);
  }
  await editor.screenshot({ path: root + '/admin-real-pg-copy-published-mobile.png' });
  results.push({ case: 'publishing the copied issue updates the mini home pointer and preserves the source session and review links', status: 'PASSED' });
  await save();
}
