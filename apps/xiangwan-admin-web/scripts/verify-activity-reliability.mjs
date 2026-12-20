// Production-build regression for field ownership and initial read recovery.
// Run from this app after `next build`; all business requests use isolated mocks.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { newIsolatedOperatorContext, isolatedOperatorID } from './isolated-operator-session.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.XIANGWAN_PLAYWRIGHT_MODULE || 'playwright');
const cwd=fileURLToPath(new URL('../',import.meta.url));
const output=fileURLToPath(new URL('../../../.plan/xiangwan-optimize-20261101/browser/',import.meta.url));
await mkdir(output,{recursive:true});
const id='33333333-3333-4333-8333-333333333333',seriesId='11111111-1111-4111-8111-111111111111';
const instance={id,series_id:seriesId,title:'字段归属与恢复验收',status:'published',activity_type:'course',version:2,presentation_revision:1,publication_version:1,quick_tag_codes:[],cover_image_url:'/api/v1/xiangwan/covers/0123456789abcdef0123456789abcdef.png',detail_blocks:[{type:'title',title:'活动介绍'},{type:'text',body:'仅展示明确添加的正文，不自动插入海报。'}]};
const series={id:seriesId,title:'恢复验收系列',activity_type:'course',status:'active',home_visible:true,version:2};
let server,browser;
try{
 const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
 server=spawn(process.execPath,[require.resolve('next/dist/bin/next'),'start','-H','127.0.0.1','-p',String(port)],{cwd,windowsHide:true,env:{...process.env,XIANGWAN_ADMIN_API_ORIGIN:'http://127.0.0.1:1'},stdio:'ignore'});
 const origin=`http://127.0.0.1:${port}`;
 for(let i=0;i<100;i++){try{if((await fetch(origin)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 browser=await chromium.launch({headless:true,...(process.env.XIANGWAN_BROWSER_EXECUTABLE?{executablePath:process.env.XIANGWAN_BROWSER_EXECUTABLE}:{})});
 const context=await newIsolatedOperatorContext(browser,origin,{viewport:{width:390,height:844},serviceWorkers:'block'});
 let authReads=0,ownerFailure=true,imageFailure=true,writes=0;
 const errors=[];
 await context.route('**/api/v1/xiangwan/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname.replace('/api/v1/xiangwan','');
  const reply=data=>route.fulfill({json:{code:0,data,message:'ok'}});
  if(path.startsWith('/covers/')){
   if(imageFailure)return route.abort('failed');
   return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="#18365c"/></svg>'});
  }
  assert.equal(request.method(),'GET','recovery/preview must not resend a business write');
  if(path==='/admin/auth/status'){
   authReads++;
   if(authReads>1 && ownerFailure)return route.fulfill({status:503,json:{code:503,message:'账号读取暂时不可用'}});
   return reply({enabled:true,authenticated:true,principal_id:isolatedOperatorID,grants:[{capability:'super_admin',scope_type:'tenant'}]});
  }
  if(path===`/admin/instances/${id}`)return reply({instance,series,sessions:[],questionnaire:{configured:false,fields:[]}});
  if(path.endsWith('/activity-types'))return reply({items:[{code:'course',name:'课程',version:1}]});
  if(path.endsWith('/questionnaire-settings'))return reply({version:0,series_version:0,enabled:false,scope:'instance',questionnaire:{configured:false,fields:[]}});
  if(path.endsWith('/previous-review'))return reply({version:0,selected_instance_id:null,selected:null});
  if(path.endsWith('/leaders'))return reply({version:0,items:[]});
  if(path.endsWith('/review-status'))return reply({public_review_eligible:false,public_review_available:false,sessions:[]});
  return reply({items:[],total:0,page:1,page_size:100});
 });
 const page=await context.newPage();page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(!['GET','HEAD','OPTIONS'].includes(r.method()))writes++;});
 await page.goto(`${origin}/activities/${id}?mode=edit`);
 await page.getByRole('button',{name:'重新核对账号',exact:true}).waitFor();
 ownerFailure=false;
 await page.getByRole('button',{name:'重新核对账号',exact:true}).click();
 await page.getByRole('button',{name:'编辑基础信息',exact:true}).waitFor();
 assert.equal(writes,0,'identity recovery resubmitted a write');
 console.log('PASS initial identity 503 recovers in place without reloading or writing');
 await page.getByRole('button',{name:'编辑基础信息',exact:true}).click();
 await page.getByRole('button',{name:'重新加载预览',exact:true}).waitFor();
 imageFailure=false;
 await page.getByRole('button',{name:'重新加载预览',exact:true}).click();
 await page.getByAltText('当前活动封面').waitFor();
 await page.waitForFunction(()=>{const i=document.querySelector('img[alt="当前活动封面"]');return i?.naturalWidth>0;});
 assert.equal(await page.locator('#activity-previous').getByRole('combobox').isDisabled(),true);
 assert.equal(await page.getByRole('button',{name:'刷新往期活动',exact:true}).isDisabled(),true);
 console.log('PASS image read retries same URL and basic editor excludes previous-review edits');
 await page.getByRole('button',{name:'取消编辑',exact:true}).click();
 await page.getByRole('button',{name:'预览活动',exact:true}).click();
 await page.getByRole('tab',{name:'活动详情预览',exact:true}).click();
 assert.equal(await page.locator('.activity-detail-preview img').count(),0,'a card cover was injected into the detail body');
 assert.equal(await page.locator('.activity-detail-preview').getByText('仅展示明确添加的正文，不自动插入海报。',{exact:true}).count(),1);
 await page.getByRole('button',{name:'编辑活动',exact:true}).click();
 await page.getByRole('button',{name:'编辑报名设置',exact:true}).click();
 await page.getByLabel('须知内容（可选）',{exact:true}).fill('携带电脑');
 assert.equal(await page.locator('#activity-details').getByText('携带电脑',{exact:true}).count(),0);
 for(const width of [360,390,768,1440]){
  await page.setViewportSize({width,height:900});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,`overflow at ${width}`);
 }
 await page.setViewportSize({width:390,height:844});
 await page.screenshot({path:output+'registration-settings-mobile.png',fullPage:true});
 assert.equal(writes,0);assert.deepEqual(errors,[]);
 console.log(JSON.stringify({status:'PASS',owner_recovery:true,cover_read_retry:true,body_ownership:true,section_exclusion:true,widths:[360,390,768,1440],business_writes:writes,auth_reads:authReads}));
 await context.close();
 const brandContext=await newIsolatedOperatorContext(browser,origin,{viewport:{width:390,height:844},serviceWorkers:'block'});
 const brandForm={community_name:'待核对的首页文案',brand_intro:'保留输入',hero_mode:'text',hero_eyebrow:'',hero_subtitle:'',hero_image_url:'',hero_image_alt:'',quick_tags:[]};
 const originalBody=JSON.stringify({expected_version:1,...brandForm});
 const operation='66666666-6666-4666-8666-666666666666';
 const pendingKey='xiangwan.admin.brand.pending.v1';
 await brandContext.addInitScript(({key,owner,operation,body})=>{
  if(sessionStorage.getItem(key)===null)sessionStorage.setItem(key,JSON.stringify({owner,request:JSON.stringify({key:operation,body})}));
 },{key:pendingKey,owner:isolatedOperatorID,operation,body:originalBody});
 const brandWrites=[];
 await brandContext.route('**/api/v1/xiangwan/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  const reply=data=>route.fulfill({json:{code:0,message:'ok',data}});
  if(path.endsWith('/auth/status'))return reply({enabled:true,authenticated:true,principal_id:isolatedOperatorID,grants:[{capability:'super_admin',scope_type:'tenant'}]});
  if(path.endsWith('/brand-profile')){
   if(request.method()==='PATCH'){
    brandWrites.push({operation:request.headers()['idempotency-key'],body:request.postData()});
    return reply({...brandForm,version:2,publication_version:2});
   }
   return reply({...brandForm,community_name:'服务器当前文案',version:1,publication_version:1});
  }
  assert.equal(request.method(),'GET');return reply({items:[]});
 });
 const brandPage=await brandContext.newPage();brandPage.setDefaultTimeout(12000);
 await brandPage.goto(origin+'/brand');
 await brandPage.getByRole('button',{name:'重试上次发布',exact:true}).waitFor();
 assert.equal(await brandPage.getByRole('textbox',{name:'社区名称',exact:true}).inputValue(),brandForm.community_name);
 await brandPage.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await brandPage.waitForTimeout(3200);
 assert.equal(brandWrites.length,0,'restoring identity or focus replayed a business write');
 await brandPage.getByRole('button',{name:'重试上次发布',exact:true}).click();
 await brandPage.getByText('首页品牌区已发布为第 2 版',{exact:true}).waitFor();
 assert.deepEqual(brandWrites,[{operation,body:originalBody}]);
 console.log('PASS brand unresolved write waits for explicit retry and preserves original payload');
 await brandContext.close();

}finally{
 await browser?.close();if(server && !server.killed)server.kill();
}
