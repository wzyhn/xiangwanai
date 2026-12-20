// Isolated UI contracts plus a real Next->HTTP streaming byte test. No real
// customer data, payments or refunds are changed by this suite.
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { chooseActivityOption, newIsolatedOperatorContext, isolatedOperatorID } from "./isolated-operator-session.mjs";

const require=createRequire(import.meta.url);
const {chromium}=require(process.env.XIANGWAN_PLAYWRIGHT_MODULE||"playwright");
const app=fileURLToPath(new URL("../",import.meta.url));
const out=process.env.XIANGWAN_VERIFY_ARTIFACTS || fileURLToPath(new URL("../../../.plan/xiangwan-remaining-20261101/browser-managed/",import.meta.url));
const id=n=>`88888888-8888-4888-8888-${String(n).padStart(12,"0")}`;
const target=id(1),workID=id(2),authorID=id(3);
let next,browser,upstream,byteReceipt;
const failures=[],writes=[];
const policyPublicationPath="/policies/privacy/publications";
const workDraftPath=`/works/${workID}/draft`;
const cancellationRestorePath="/policies/cancellation/restorations";
let policyReads=0;
let failPolicyRead=false;
const workSortPath=`/works/${workID}/sort-order`;
const lostResponses=new Set([policyPublicationPath,workDraftPath,workSortPath,cancellationRestorePath]);
let malformedSortReceipt=true;
let staleWithdrawAttempt=0;
let failImageFilter=true;
let pausedImageRead,pausedUnfilteredRead;
const attempts=[];
const authorSearches=[];
const roles=[["leader","本场领队"],["host","主持人"],["speaker","分享嘉宾"],["invited_guest","特邀嘉宾"],["partner","协办伙伴"],["other","其他"]].map(([code,name])=>({code,name,active:true,version:0,reference_count:0}));
const policies=["privacy","manual_contact","user_agreement","cancellation","customer_service","external_links"].map(kind=>({kind,version:0,draft_content:"",published_version:"",published_content:"",effective_version:"deployed-v1",effective_content:"当前享玩政策",history:[]}));
const cancellation=policies.find(item=>item.kind==="cancellation");
const cancellationBase="系统取消规则正文";
const cancellationSupplement="活动方发布的补充说明";
cancellation.effective_content=cancellationBase;
let work={id:workID,version:1,instance_id:target,instance_title:"已结束活动",expected_target_version:2,author_id:authorID,author_name:"作品作者",kind:"link",cover_image_url:"https://api.xiangwanai.cn/api/v1/xiangwan/covers/0123456789abcdef0123456789abcdef.png",title:"作品初稿",blocks:[{type:"link",title:"作品链接",url:"https://feishu.cn/docx/fixture"}],sort_order:7,status:"draft",published_relation_id:null,has_unpublished_changes:true};
const instance={id:target,series_id:id(4),title:"已结束活动",status:"completed",version:2,publication_version:1,presentation_revision:0};
const otherInstance={...instance,id:id(5),title:"另一场已结束活动"};
const syntheticPDF=Buffer.from("%PDF-1.4\n% isolated upload fixture\n%%EOF\n");
const privateHash=createHash("sha256").update(syntheticPDF).digest("hex");
const privateReceipts=new Map();
let losePrivateReview=true;
const receipts=new Map();
async function freePort(){return new Promise(resolve=>{const s=net.createServer();s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>resolve(p));});});}
try{
 await mkdir(out,{recursive:true});
 upstream=http.createServer(async(req,res)=>{
  const digest=createHash("sha256");let size=0;for await(const bytes of req){size+=bytes.length;digest.update(bytes);}
  byteReceipt={size,sha256:digest.digest("hex"),csrf:req.headers["x-xiangwan-csrf-token"],origin:req.headers.origin,cookie:req.headers.cookie,path:req.url};
  res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({code:0,message:"ok",data:byteReceipt}));
 });
 await new Promise((resolve,reject)=>{upstream.once("error",reject);upstream.listen(38082,"127.0.0.1",resolve);});
 const port=await freePort(),origin=`http://127.0.0.1:${port}`;
 next=spawn(process.execPath,[require.resolve("next/dist/bin/next"),"start","-H","127.0.0.1","-p",String(port)],{cwd:app,windowsHide:true,stdio:"ignore",env:{...process.env,XIANGWAN_ADMIN_API_ORIGIN:"http://127.0.0.1:38082"}});
 for(let i=0;i<80;i++){try{const r=await fetch(origin+"/login");if(r.ok)break;}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
 const bytes=Buffer.alloc(12*1024*1024+137);for(let i=0;i<bytes.length;i++)bytes[i]=(i*19)%251;
 const digest=createHash("sha256").update(bytes).digest("hex");
 const stream=await fetch(`${origin}/api/v1/xiangwan/admin/media-upload-intents/${id(9)}/bytes`,{method:"PUT",headers:{"content-type":"application/octet-stream","x-xiangwan-csrf-token":"fixture-csrf",origin,cookie:"synthetic=fixture"},body:bytes});
 assert.equal(stream.status,200);const body=await stream.json();assert.equal(body.data.size,bytes.length);assert.equal(body.data.sha256,digest);assert.equal(byteReceipt.csrf,"fixture-csrf");assert.equal(byteReceipt.origin,origin);assert.equal(byteReceipt.cookie,"synthetic=fixture");
 console.log(`PASS real Next streaming ${bytes.length} bytes, exact SHA-256 and original authority headers`);
 const invalid=await fetch(`${origin}/api/v1/xiangwan/admin/media-upload-intents/invalid/bytes`,{method:"PUT",headers:{"content-type":"application/octet-stream"},body:Buffer.from("x")});assert.equal(invalid.status,400);
 browser=await chromium.launch({headless:true,...(process.env.XIANGWAN_BROWSER_EXECUTABLE?{executablePath:process.env.XIANGWAN_BROWSER_EXECUTABLE}:{})});
 const context=await newIsolatedOperatorContext(browser,origin,{viewport:{width:390,height:844}});
 await context.route("**/api/v1/xiangwan/**",async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname.replace("/api/v1/xiangwan/admin","");
  const reply=data=>route.fulfill({json:{code:0,message:"ok",data}});
  if(path==="/auth/status")return reply({enabled:true,authenticated:true,principal_id:isolatedOperatorID,grants:[{capability:"super_admin",scope_type:"tenant"}]});
  if(request.method()==="GET"){
   if(path==="/policies"){
    policyReads++;
    if(failPolicyRead){
     failPolicyRead=false;
     return route.fulfill({status:503,json:{code:503,message:"隔离政策读取失败。"}});
    }
    return reply({items:policies});
   }
   if(path==="/presentation-roles")return reply({items:roles});
   if(path==="/instances")return reply({items:[instance,otherInstance].map(instance=>({instance,series_title:"系列",session_count:1,past_eligible:true})),page:1,page_size:100,total:2});
   const preview=path.match(/^\/media-upload-intents\/([^/]+)\/preview$/);
   if(preview){
    assert.ok(privateReceipts.has(preview[1]));
    assert.equal(request.headers()["x-xiangwan-csrf-token"],"isolated-admin-csrf");
    return route.fulfill({contentType:"application/pdf",body:syntheticPDF});
   }
   if(path===`/instances/${target}`)return reply({instance,series:{id:id(4)},sessions:[],questionnaire:{configured:false,fields:[]}});
   if(path==="/works"){
    const kind=url.searchParams.get("kind");
    if(kind==="image" && pausedImageRead) return pausedImageRead.promise.then(()=>route.abort().catch(()=>{}));
    if(!kind && pausedUnfilteredRead) await pausedUnfilteredRead.promise;
    if(kind==="image" && failImageFilter){
     failImageFilter=false;
     return route.fulfill({status:503,json:{code:503,message:"隔离作品筛选暂时无法读取。"}});
    }
    const items=work && (!kind || work.kind===kind)?[work]:[];
    return reply({items,total:items.length,page:1,page_size:20});
   }
   if(path===`/works/${workID}`)return reply(work);
  }
  if(request.method()==="GET" && url.pathname.includes("/covers/")) return route.fulfill({contentType:"image/png",body:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/t0AAAAASUVORK5CYII=","base64")});
  if(request.method()==="GET") throw Error(`Unexpected managed fixture read ${path}`);
  const input=request.postDataJSON();const op=request.headers()["idempotency-key"]||request.headers()["x-operation-key"];
   if(path==="/users/search"){
    assert.equal(request.method(),"POST");
    assert.equal(request.headers()["x-xiangwan-csrf-token"],"isolated-admin-csrf");
    assert.equal(request.headers()["x-xiangwan-user-overview"],undefined);
    assert.equal(url.search,"");
    authorSearches.push(input);
    const authors=[{id:authorID,nickname:"作品作者"},{id:id(43),nickname:"其他候选作者"}].map(user=>({...user,avatar_url:"",phone_masked:"",occupation:"",tags:[]}));
    const items=input.query?authors.filter(user=>user.nickname===input.query):authors;
    return reply({items,total:items.length,page:input.page,page_size:20});
   }
  assert.match(op,/^[0-9a-f-]{36}$/);assert.equal(request.headers()["x-xiangwan-csrf-token"],"isolated-admin-csrf");
  attempts.push({path,body:request.postData(),operation:op});
  if(path==="/media-upload-intents"){
   assert.equal(request.method(),"POST");
   assert.deepEqual(input,{instance_id:target,kind:"material",mime:"application/pdf",size:syntheticPDF.length,sha256:privateHash});
   const receipt={file_id:op,instance_id:target,sha256:privateHash,confirmed_at:"2026-06-01T12:00:00Z"};
   privateReceipts.set(op,receipt);
   return reply(receipt);
  }
  const review=path.match(/^\/media-upload-intents\/([^/]+)\/reviews$/);
  if(review){
   assert.equal(request.method(),"POST");
   assert.ok(privateReceipts.has(review[1]));
   assert.deepEqual(input,{sha256:privateHash,decision:"approved",reason:"人工核对文件和授权"});
   if(losePrivateReview){
    losePrivateReview=false;
    return route.fulfill({status:503,json:{code:503,message:"隔离审核回执丢失。"}});
   }
   return reply({file_id:review[1],sha256:privateHash,decision:"approved"});
  }
  const fingerprint=JSON.stringify({path,input});if(receipts.has(op)){const old=receipts.get(op);assert.equal(old.fingerprint,fingerprint);
   if(path===workSortPath && malformedSortReceipt){malformedSortReceipt=false;return reply({...old.result,sort_order:999});}
   return reply(old.result);}
  if(path===`/works/${workID}/unpublications` && input.reason==="下架版本冲突演练"){
   assert.equal(input.expected_version,4);
   staleWithdrawAttempt++;
   if(staleWithdrawAttempt===1){
    work={...work,version:work.version+1};
    return route.fulfill({status:503,json:{code:503,message:"隔离请求在写入前丢失。"}});
   }
   if(staleWithdrawAttempt===2) return route.fulfill({status:409,json:{code:409,message:"临时事务冲突。"}});
   return route.fulfill({status:409,json:{code:409,message:"作品版本已更新，请核对最新版本。",data:{reason:"work_version_conflict"}}});
  }
  writes.push({path,input,operation:op});let result;
  if(path.startsWith("/policies/")){
   const [, ,kind,action]=path.split("/");const p=policies.find(item=>item.kind===kind);
   if(input.expected_version!==p.version)return route.fulfill({status:409,json:{code:409,message:"政策已更新，请重新读取。"}});
   p.version++;
   if(action==="draft")p.draft_content=input.content;
   if(action==="restorations"){
    const version=p.history.find(item=>item.version===input.source_version);
    assert.ok(version);
    assert.equal(input.reason,"恢复经过复核");
    p.draft_content=version.content;
   }
   if(action==="publications"){p.published_version=`${kind}-test-r${p.version}`;p.published_content=p.draft_content;p.effective_version=p.published_version;p.effective_content=p.published_content;p.history.unshift({version:p.published_version,content:p.published_content,reason:input.reason,published_at:new Date().toISOString()});}
   result={...p};
  }else if(path==="/presentation-roles"){
   result={code:"custom_"+op.replaceAll("-",""),name:input.name,active:true,version:1,reference_count:0};roles.push(result);
  }else if(path.startsWith("/presentation-roles/")){
   const code=path.split("/").at(-1),r=roles.find(item=>item.code===code);assert.equal(input.expected_version,r.version);r.version++;r.name=input.name||r.name;r.active=input.active;
   result={...r};if(request.method()==="DELETE")roles.splice(roles.indexOf(r),1);
  }else if(path===workDraftPath){assert.equal(input.expected_version,work.version);work={...work,...input.draft,version:work.version+1};result=work;
  }else if(path===`/works/${workID}/publications`){assert.equal(input.expected_version,work.version);work={...work,version:work.version+1,status:"published",published_relation_id:id(20),has_unpublished_changes:false};result=work;
  }else if(path===workSortPath){assert.equal(input.expected_version,work.version);assert.equal(input.sort_order,0);
   work={...work,version:work.version+1,sort_order:input.sort_order};result=work;
  }else if(path===`/works/${workID}/unpublications`){
   assert.equal(input.expected_version,work.version);assert.equal(input.reason,"下架运营复核");
   work={...work,version:work.version+1,status:"offline",published_relation_id:null};result=work;
  }else if(path===`/works/${workID}/deletions`){
   assert.equal(input.expected_version,work.version);assert.equal(input.reason,"删除运营复核");
   result={...work,status:"deleted",version:work.version+1};work=null;
  }else throw Error(`Unexpected managed fixture request ${request.method()} ${path}`);
  result=structuredClone(result);receipts.set(op,{fingerprint,result});
  if(lostResponses.delete(path))return route.fulfill({status:503,json:{code:503,message:"隔离夹具已写入，回执丢失。"}});
  return reply(result);
 });
 const page=await context.newPage();
 const nativeDialogs=[];
 page.setDefaultTimeout(12000);
 page.on("pageerror",e=>failures.push(e.message));
 page.on("dialog",dialog=>{nativeDialogs.push(dialog.type());void dialog.dismiss();});
 await page.goto(origin+"/policies");await page.getByLabel("草稿正文",{exact:true}).fill("享玩 AI 新隐私正文");await page.getByRole("button",{name:"保存草稿",exact:true}).click();await page.getByText("草稿已保存，尚未影响小程序。",{exact:true}).waitFor();
 await page.getByLabel("修改或发布说明",{exact:true}).fill("逐条复核");
 const openPolicyPreview=page.getByRole("button",{name:"预览并发布",exact:true});
 const policyPreview=page.getByRole("dialog",{name:"隐私政策发布预览"});
 const confirmPolicy=policyPreview.getByRole("button",{name:"确认发布新版本",exact:true});
 const retryName={name:"核对并重试原请求",exact:true};
 await openPolicyPreview.click();
 policies[0].version++;
 await confirmPolicy.click();
 await policyPreview.getByRole("alert").getByText("政策已更新，请重新读取。",{exact:true}).waitFor();
 assert.equal(await policyPreview.getByRole("button",retryName).count(),0);
 await policyPreview.getByRole("button",{name:"关闭隐私政策发布预览",exact:true}).click();
 const refreshedPolicies=page.waitForResponse(response=>new URL(response.url()).pathname==="/api/v1/xiangwan/admin/policies"&&response.request().method()==="GET");
 await page.getByRole("button",{name:"重新读取政策",exact:true}).click();
 await refreshedPolicies;
 assert.equal(await page.getByLabel("修改或发布说明",{exact:true}).inputValue(),"逐条复核");
 await openPolicyPreview.click();
 await confirmPolicy.click();
 await policyPreview.getByRole("alert").getByText(/操作结果尚未确认/).waitFor();
 await policyPreview.getByRole("button",retryName).click();
 await page.getByText(/新版本已发布/).waitFor();
 const publications=attempts.filter(attempt=>attempt.path===policyPublicationPath);
 assert.equal(publications.length,3);
 assert.notEqual(publications[0].operation,publications[1].operation);
 assert.deepEqual(publications[1],publications[2]);
 assert.equal(policies[0].history.length,1);
 assert.equal(policies[0].published_content,"享玩 AI 新隐私正文");
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:out+"/policies-mobile.png",animations:"disabled"});
 const policyPicker=page.getByRole("combobox",{name:"选择政策",exact:true});
 const cancellationCopy=page.getByRole("button",{name:"复制已发布补充说明",exact:true});
 const policyDraft=page.getByLabel("草稿正文",{exact:true});
 const choosePolicy=async label=>{
  await policyPicker.click();
  await page.getByRole("option",{name:label,exact:true}).click();
 };
 const beforeSwitch=policyReads;
 await choosePolicy("取消与退款补充说明");
 assert.equal(policyReads,beforeSwitch,"policy switches reuse the loaded catalogue");
 assert.equal(await cancellationCopy.isDisabled(),true);
 const effectiveText=page.getByRole("button",{name:"查看当前生效正文",exact:true});
 await effectiveText.press("Enter");
 await page.getByText(cancellationBase,{exact:true}).waitFor();
 assert.equal(await effectiveText.getAttribute("aria-expanded"),"true");
 await policyDraft.fill("还没有保存的补充说明");
 await choosePolicy("隐私政策");
 const switchPolicy=page.getByRole("dialog",{name:"切换政策",exact:true});
 await switchPolicy.getByRole("button",{name:"取消",exact:true}).click();
 assert.equal(await policyDraft.inputValue(),"还没有保存的补充说明");
 assert.equal(policyReads,beforeSwitch);

 const reloadPolicy=async()=>{
  await page.getByRole("button",{name:"重新读取政策",exact:true}).click();
  const confirm=page.getByRole("dialog",{name:"重新读取政策",exact:true});
  await confirm.getByRole("button",{name:"读取最新版本",exact:true}).click();
 };
 failPolicyRead=true;
 await reloadPolicy();
 await page.getByRole("alert").getByText("隔离政策读取失败。",{exact:true}).waitFor();
 assert.equal(await policyDraft.inputValue(),"还没有保存的补充说明");
 assert.equal(await page.getByRole("button",{name:"保存草稿",exact:true}).isDisabled(),true);
 cancellation.version=1;
 cancellation.published_version="cancel-v1";
 cancellation.published_content=cancellationSupplement;
 cancellation.effective_content=cancellationBase+"\n\n活动方补充说明：\n"+cancellationSupplement;
 const historicVersion={version:"cancel-v1",content:cancellationSupplement,reason:"首次发布",published_at:new Date().toISOString()};
 cancellation.history=[historicVersion];
 await reloadPolicy();
 await cancellationCopy.click();
 assert.equal(await policyDraft.inputValue(),cancellationSupplement);
 await page.getByRole("button",{name:"保存草稿",exact:true}).click();
 await page.getByText("草稿已保存，尚未影响小程序。",{exact:true}).waitFor();
 assert.equal(cancellation.draft_content,cancellationSupplement);
 await page.getByLabel("修改或发布说明",{exact:true}).fill("恢复经过复核");
 const beforeRestore=attempts.length;
 await page.getByRole("button",{name:"恢复为新草稿",exact:true}).click();
 const restore=page.getByRole("dialog",{name:"恢复历史正文",exact:true});
 await restore.getByRole("button",{name:"取消",exact:true}).click();
 assert.equal(attempts.length,beforeRestore);
 await page.getByRole("button",{name:"恢复为新草稿",exact:true}).click();
 await restore.getByRole("button",{name:"恢复为新草稿",exact:true}).click();
 await restore.getByRole("alert").getByText(/操作结果尚未确认/).waitFor();
 await restore.getByRole("button",retryName).click();
 await restore.waitFor({state:"detached"});
 assert.deepEqual(attempts.slice(beforeRestore),[attempts.at(-1),attempts.at(-1)]);
 assert.equal(cancellation.effective_content,cancellationBase+"\n\n活动方补充说明：\n"+cancellationSupplement);
 console.log("PASS Policy: cached switches, failed refresh preserves edits, cancellation copies only the published supplement, and exact history restore");
 await page.goto(origin+"/presentation-roles");
 const newRole=page.getByLabel("身份名称",{exact:true});
 await newRole.fill("摄影师");
 await newRole.press("Enter");
 const role=page.locator("article").filter({hasText:"摄影师"});
 await role.getByRole("button",{name:"改名",exact:true}).waitFor();
 await newRole.fill("尚未提交的另一身份");
 await role.getByRole("button",{name:"改名",exact:true}).click();
 const rename=page.getByRole("dialog",{name:"修改展示名称"});
 await rename.getByLabel("展示名称",{exact:true}).fill("现场摄影师");
 await rename.getByLabel("展示名称",{exact:true}).press("Enter");
 await rename.waitFor({state:"detached"});
 const renamedRole=page.locator("article").filter({hasText:"现场摄影师"});
 await renamedRole.getByRole("button",{name:"停用",exact:true}).click();
 await renamedRole.getByText(/已停用/).waitFor();
 assert.equal(await newRole.inputValue(),"尚未提交的另一身份");
 const writesBeforeCancel=writes.length;
 await renamedRole.getByRole("button",{name:"删除",exact:true}).click();
 const remove=page.getByRole("dialog",{name:"删除身份"});
 await remove.getByRole("button",{name:"取消",exact:true}).click();
 await remove.waitFor({state:"detached"});
 assert.equal(writes.length,writesBeforeCancel);
 assert.equal(await renamedRole.count(),1);
 await renamedRole.getByRole("button",{name:"删除",exact:true}).click();
 await remove.getByRole("button",{name:"确认删除",exact:true}).click();
 await renamedRole.waitFor({state:"detached"});
 assert.equal(await newRole.inputValue(),"尚未提交的另一身份");
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await page.goto(origin+"/works");
 await page.getByText("作品初稿",{exact:true}).waitFor();
 const kindFilter=page.getByRole("combobox",{name:"类型",exact:true});
 assert.equal(await kindFilter.isVisible(),false);
 await page.getByRole("button",{name:"筛选条件",exact:true}).click();
 await kindFilter.click();
 await page.getByRole("option",{name:"图片",exact:true}).click();
 await page.getByText("暂时无法显示此筛选的作品。",{exact:true}).waitFor();
 assert.equal(await page.getByText("作品初稿",{exact:true}).count(),0);
 assert.equal(await page.getByRole("button",{name:"编辑 / 预览",exact:true}).count(),0);
 await page.getByRole("button",{name:"刷新",exact:true}).click();
 await page.getByText("当前筛选下暂无作品。",{exact:true}).waitFor();
 await kindFilter.click();
 await page.getByRole("option",{name:"全部类型",exact:true}).click();
 const editWork=page.getByRole("button",{name:"编辑 / 预览",exact:true});
 await editWork.waitFor();
 pausedImageRead=Promise.withResolvers();
 pausedUnfilteredRead=Promise.withResolvers();
 try {
  const imageRead=page.waitForRequest(req=>new URL(req.url()).pathname.endsWith("/admin/works")&&new URL(req.url()).searchParams.get("kind")==="image");
  await kindFilter.click();
  await page.getByRole("option",{name:"图片",exact:true}).click();
  await imageRead;
  const unfilteredRead=page.waitForRequest(req=>new URL(req.url()).pathname.endsWith("/admin/works")&&!new URL(req.url()).searchParams.get("kind"));
  await kindFilter.click();
  await page.getByRole("option",{name:"全部类型",exact:true}).click();
  await unfilteredRead;
  await page.getByText("正在读取作品…",{exact:true}).waitFor();
  assert.equal(await editWork.count(),0);
 } finally {
  pausedImageRead.resolve();
  pausedUnfilteredRead.resolve();
  pausedImageRead=undefined;
  pausedUnfilteredRead=undefined;
 }
 await page.getByRole("button",{name:"收起筛选",exact:true}).click();
 await editWork.click();
 const workEditor=page.getByRole("dialog",{name:"编辑优秀作品"});
 const beforeAuthorPicker=attempts.length;
 await workEditor.getByRole("button",{name:"选择已有用户",exact:true}).click();
 const otherAuthor=workEditor.getByRole("row").filter({hasText:"其他候选作者"});
 await otherAuthor.waitFor();
 assert.deepEqual(authorSearches,[{query:"",page:1,page_size:20}]);
 const authorSearch=workEditor.getByLabel("搜索用户",{exact:true});
 await authorSearch.fill("作品作者");
 await authorSearch.press("Enter");
 await otherAuthor.waitFor({state:"detached"});
 await workEditor.getByRole("row").filter({hasText:"作品作者"}).getByRole("button",{name:"选择",exact:true}).click();
 assert.deepEqual(authorSearches,[{query:"",page:1,page_size:20},{query:"作品作者",page:1,page_size:20}]);
 assert.equal(attempts.length,beforeAuthorPicker,"author selection is local until saving");
 console.log("PASS Works author picker: default results and one Enter search in the editor dialog");
 const fileChooser=page.waitForEvent("filechooser");
 await workEditor.getByRole("button",{name:"选择原文件",exact:true}).click();
 const privateFile=await fileChooser;
 assert.equal(privateFile.isMultiple(),false);
 assert.equal(await privateFile.element().getAttribute("accept"),".jpg,.jpeg,.png,.webp,.mp4,.mp3,.pdf");
 await privateFile.setFiles([]);
 assert.equal(attempts.length,beforeAuthorPicker,"opening the native private picker does not dispatch a write");
 console.log("PASS Works private media: TDesign trigger opens the constrained native picker without writing");
 const privateKey=`xiangwan-private-media-v2:${target}`;
 const readPrivate=()=>page.evaluate(key=>sessionStorage.getItem(key),privateKey);
 const privateDiscard=workEditor.getByRole("button",{name:"不再选用此暂存文件",exact:true});
 async function stagePrivate(){
  await workEditor.getByLabel("原始资料文件",{exact:true}).setInputFiles({name:"验收.pdf",mimeType:"application/pdf",buffer:syntheticPDF});
  await privateDiscard.waitFor();
  return JSON.parse(JSON.parse(await readPrivate()).request);
 }
 const discardedFile=await stagePrivate();
 const stagedBytes=await readPrivate();
 const beforeDiscard=attempts.length;
 await chooseActivityOption(page,"所属活动",otherInstance.title);
 await workEditor.getByRole("button",{name:"选择原文件",exact:true}).waitFor();
 assert.equal(await privateDiscard.count(),0);
 assert.equal(await readPrivate(),stagedBytes);
 await chooseActivityOption(page,"所属活动",instance.title);
 await privateDiscard.click();
 const discardFile=page.getByRole("dialog",{name:"放弃暂存文件",exact:true});
 await discardFile.getByRole("button",{name:"暂不操作",exact:true}).click();
 assert.equal(await readPrivate(),stagedBytes);
 await privateDiscard.click();
 await discardFile.getByRole("button",{name:"放弃文件",exact:true}).click();
 await privateDiscard.waitFor({state:"detached"});
 assert.equal(await readPrivate(),null);
 assert.equal(attempts.length,beforeDiscard);
 const reviewedFile=await stagePrivate();
 assert.notEqual(reviewedFile.operation,discardedFile.operation);
 const downloadPromise=page.waitForEvent("download");
 await workEditor.getByRole("button",{name:"下载并核对原文件",exact:true}).click();
 assert.equal((await downloadPromise).suggestedFilename(),`review-${reviewedFile.operation}.pdf`);
 await workEditor.getByLabel("人工审核说明",{exact:true}).fill("  人工核对文件和授权  ");
 const openReview=workEditor.getByRole("button",{name:"确认人工审核通过",exact:true});
 const beforeReview=attempts.length;
 const beforeReviewBytes=await readPrivate();
 await openReview.click();
 const reviewFile=page.getByRole("dialog",{name:"确认人工审核文件",exact:true});
 await reviewFile.waitFor();
 await page.keyboard.press("Escape");
 await reviewFile.waitFor({state:"detached"});
 assert.equal(await openReview.evaluate(button=>button===document.activeElement),true);
 assert.equal(attempts.length,beforeReview);
 assert.equal(await readPrivate(),beforeReviewBytes);
 await openReview.click();
 await reviewFile.getByRole("button",{name:"确认审核通过",exact:true}).click();
 await workEditor.getByRole("alert").getByText(/原文件记录仍保留/).waitFor();
 const firstReview=attempts.at(-1);
 assert.equal(firstReview.path,`/media-upload-intents/${reviewedFile.operation}/reviews`);
 assert.notEqual(firstReview.operation,reviewedFile.operation);
 await workEditor.getByRole("button",{name:"核对原审核请求",exact:true}).click();
 await workEditor.getByRole("button",{name:"添加到当前草稿",exact:true}).click();
 assert.deepEqual(attempts.at(-1),firstReview);
 assert.equal(await readPrivate(),null);
 console.log("PASS Works media: exact activity scope, dismiss/accept keeps original authority, identical review replay and local-only discard");
 await workEditor.getByLabel("作品名称",{exact:true}).fill("更新后的作品");
 const draftOrder=workEditor.getByLabel("展示排序",{exact:true});
 const beforeBlankDraft=attempts.length;
 await draftOrder.fill("");
 await workEditor.getByRole("button",{name:"保存草稿",exact:true}).click();
 await workEditor.getByRole("alert").getByText("请输入 0–10000 的展示排序整数",{exact:true}).waitFor();
 assert.equal(attempts.length,beforeBlankDraft);
 await draftOrder.fill("7");
 await workEditor.getByRole("button",{name:"保存草稿",exact:true}).click();
 await workEditor.getByRole("alert").getByText(/作品操作结果尚未确认/).waitFor();
 await workEditor.getByRole("button",retryName).click();
 await workEditor.getByText(/作品草稿已保存/).waitFor();
 const workSaves=attempts.filter(attempt=>attempt.path===workDraftPath);
 assert.equal(workSaves.length,2);
 assert.deepEqual(workSaves[0],workSaves[1]);
 assert.equal(work.version,2);
 assert.equal(work.title,"更新后的作品");
 assert.deepEqual(work.blocks.at(-1),{type:"file",title:"验收",file:{file_id:reviewedFile.operation,kind:"material",sha256:privateHash,reviewed:true}});
 await workEditor.getByRole("button",{name:"预览并审核发布",exact:true}).click();
 await workEditor.getByLabel("发布审核说明",{exact:true}).fill("已复核作品内容和授权");
 await workEditor.getByText("我已核对内容安全、创作者授权及所属活动",{exact:true}).click();
 assert.equal(await workEditor.getByRole("checkbox",{name:"我已核对内容安全、创作者授权及所属活动"}).isChecked(),true);
 await workEditor.getByRole("button",{name:"确认发布作品",exact:true}).click();
 const withdrawButton=page.getByRole("button",{name:"下架",exact:true});
 await withdrawButton.waitFor();
 const sortButton=page.getByRole("button",{name:"修改展示排序 · 更新后的作品",exact:true});
 const sortDialog=page.getByRole("dialog",{name:"修改展示排序",exact:true});
 const sortInput=sortDialog.getByLabel("展示排序",{exact:true});
 const confirmSort=sortDialog.getByRole("button",{name:"保存排序",exact:true});
 const beforeSort=attempts.length;
 await sortButton.click();
 for (const value of ["","  ","1.5","100000","7"]) {
  await sortInput.fill(value);
  assert.equal(await confirmSort.isDisabled(),true,`unexpected editable value: ${value}`);
 }
 await sortDialog.getByRole("button",{name:"取消",exact:true}).click();
 assert.equal(attempts.length,beforeSort);
 await sortButton.click();
 await sortInput.fill("0");
 await confirmSort.click();
 await sortDialog.getByRole("alert").getByText(/作品操作结果尚未确认/).waitFor();
 const firstSort=attempts.at(-1);
 assert.equal(firstSort.path,workSortPath);
 assert.deepEqual(JSON.parse(firstSort.body),{expected_version:3,sort_order:0});
 await sortDialog.getByRole("button",retryName).click();
 await sortDialog.getByRole("alert").getByText(/作品操作结果尚未确认/).waitFor();
 assert.deepEqual(attempts.at(-1),firstSort);
 await sortDialog.getByRole("button",retryName).click();
 await sortDialog.waitFor({state:"detached"});
 assert.deepEqual(attempts.at(-1),firstSort);
 assert.equal(work.sort_order,0);
 assert.equal(writes.filter(write=>write.path===workSortPath).length,1);
 assert.equal(await sortButton.innerText(),"0");
 await page.screenshot({path:out+"/works-mobile.png",animations:"disabled"});
 await withdrawButton.click();
 const withdraw=page.getByRole("dialog",{name:"下架作品",exact:true});
 const confirmWithdraw=withdraw.getByRole("button",{name:"确认下架",exact:true});
 await withdraw.getByLabel("下架原因",{exact:true}).fill("下架版本冲突演练");
 await confirmWithdraw.click();
 await withdraw.getByRole("alert").getByText(/作品操作结果尚未确认/).waitFor();
 const staleWithdrawal=attempts.at(-1);
 await withdraw.getByRole("button",retryName).click();
 await withdraw.getByRole("alert").getByText(/作品操作结果尚未确认/).waitFor();
 assert.equal(staleWithdrawAttempt,2);
 assert.deepEqual(attempts.at(-1),staleWithdrawal);
 await withdraw.getByRole("button",retryName).click();
 await withdraw.waitFor({state:"detached"});
 await page.getByRole("alert").getByText("作品版本已更新，请核对最新版本。",{exact:true}).waitFor();
 assert.equal(staleWithdrawAttempt,3);
 assert.deepEqual(attempts.at(-1),staleWithdrawal);
 assert.equal(await page.evaluate(()=>sessionStorage.getItem("xiangwan-works-command-v1")),null);
 await withdrawButton.click();
 const afterStaleWithdrawal=attempts.length;
 await withdraw.getByLabel("下架原因",{exact:true}).fill("   ");
 assert.equal(await confirmWithdraw.isDisabled(),true);
 assert.equal(attempts.length,afterStaleWithdrawal);
 await withdraw.getByLabel("下架原因",{exact:true}).fill("  下架运营复核  ");
 await confirmWithdraw.click();
 await withdraw.waitFor({state:"detached"});
 await page.getByText("已下架",{exact:true}).waitFor();
 const deleteButton=page.getByRole("button",{name:"删除",exact:true});
 const deletion=page.getByRole("dialog",{name:"删除作品",exact:true});
 const beforeDeletion=attempts.length;
 await deleteButton.click();
 await deletion.getByRole("button",{name:"取消",exact:true}).click();
 assert.equal(attempts.length,beforeDeletion);
 await page.setViewportSize({width:320,height:720});
 await deleteButton.click();
 await deletion.getByLabel("删除原因",{exact:true}).fill("  删除运营复核   ");
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await deletion.getByRole("button",{name:"确认删除",exact:true}).click();
 await page.getByText("当前筛选下暂无作品。",{exact:true}).waitFor();
 assert.equal(work,null);
 assert.deepEqual(nativeDialogs,[]);
 console.log("PASS Works: failed filter clears stale actions, explicit zero, exact replay of malformed receipts, definite version-conflict recovery, and 320px native-prompt-free withdrawal/deletion");
 assert.deepEqual(failures,[]);console.log("PASS policies draft/preview/conflict/exact publish recovery, role create/disable/delete, works exact draft recovery/publish/withdraw/delete, 390px layouts");
 await writeFile(out+"/result.json",JSON.stringify({stream_bytes:bytes.length,sha256:digest,commands:writes.length,runtime_errors:failures,status:"passed"},null,2));
}finally{await browser?.close();next?.kill();await new Promise(resolve=>upstream?.close(resolve)||resolve());}
