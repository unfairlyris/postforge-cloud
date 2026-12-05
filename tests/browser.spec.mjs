import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {zoneDays} from '../src/timezone.js';
import {dailySeries,comparePeriods,snapshotCsv} from '../src/analytics-insights.js';
const pages=['dashboard','compose','calendar','content','analytics','automation','settings','queue','ideas','templates','workers','integrations','health','ai','backup','notifications','jobs'];
test('Chromium workspace: navigation, keyboard palette, notifications, jobs, mobile layout',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
 const page=await browser.newPage({viewport:{width:1440,height:900},timezoneId:'America/Los_Angeles'}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const now=Math.floor(Date.now()/1000),post={id:'p1',media_id:'m1',platform:'youtube',title:'Clip A',caption:'caption',state:'review',due:now,updated:now,error:'Mock failure',privacy:'private',attempts:2},media={id:'m1',name:'clip.mp4',state:'approved',created:now,size:100};
 const ytSnapshot={id:'snapshot-fixture',platform:'youtube',accountId:'legacy',channelId:'UC_fixture',scope:'channel',remoteId:'',state:'ready',startDate:'2026-11-01',endDate:'2026-11-07',fetchedAt:now,data:{source:'youtube_analytics',timezone:'America/Los_Angeles',status:'partial',returnedDays:6,availableThrough:'2026-11-07',columns:['day','views','estimatedMinutesWatched','averageViewDuration','averageViewPercentage','subscribersGained'],rows:[0,null,10,2,3,4,5].map((n,i)=>['2026-11-0'+(i+1),n,n,n,n,n])}};ytSnapshot.insights={series:dailySeries(ytSnapshot),comparison:comparePeriods(ytSnapshot,null)};
 const notification={id:'post:p1:'+now,severity:'error',title:'Publikasi perlu perhatian',detail:'Clip A',at:now,target:'jobs',postId:'p1'};
 let aiCalls=0;let auditRow={id:'audit-fixture',provider:'openai',model:'fixture',state:'unknown',reason:'reservation_exceeded',created:now-700,updated:now-700,tokens:150,micros:300,reservedTokens:100,reservedMicros:200,reconcilable:true};let auditEvidence=null;let customPrompts=[];let batches=[];const aiPolicy={revision:0,enabled:true,dayRequests:5,monthRequests:50,dayTokens:10000,monthTokens:100000,dayCents:100,monthCents:500};let workspacePrefs={timezone:'Asia/Jakarta',dailyTarget:3,cleanup:false};let agentRows=[],flows=[];let read=false;const jobs=[];const submitted=[];const clouds=new Map();const transfers=new Map();const assignments=[];const sidecars=new Map();const presets=[{id:'preset1',kind:'publishing',name:'Gaming preset',category:'Gaming',favorite:false,platforms:['youtube','instagram'],privacy:'public',accountId:'legacy',title:'{{title}}',caption:'{{filename}} #gaming',overrides:{instagram:{caption:'IG {{title}}'}}},{id:'tags1',kind:'hashtags',name:'Gaming tags',category:'Gaming',favorite:true,hashtags:'#shorts #gaming'}];const freshMedia={id:'m2',name:'new-clip.mp4',state:'approved',created:now,size:100};const tt={id:'p3',media_id:'m1',platform:'tiktok',title:'TikTok Clip',caption:'caption',state:'manual',privacy:'private',due:now,updated:now};const ig={id:'p2',media_id:'m1',platform:'instagram',title:'Meta Clip',caption:'caption',state:'manual',privacy:'public',due:now,updated:now};
 let restoredCount=0,externalDecision=null;const recoveryManifest={format:'postforge-workspace-v2',category:'ideas',rows:[{id:'studio:idea:fixture',value:{title:'Recovered idea',notes:'notes'}}],checksum:'mock-checksum',nextCursor:null};
 const unscheduled=[{id:'draft-a',media_id:'m2',platform:'instagram',title:'Unscheduled A',caption:'',privacy:'private',state:'draft',due:now,updated:now,lease:0},{id:'draft-b',media_id:'m2',platform:'facebook',title:'Unscheduled B',caption:'',privacy:'private',state:'draft',due:now,updated:now,lease:0}];const plannerWrites=[];let policy={enabled:false,dailyCap:3,accountCap:3,gapMinutes:30};let recurring={revision:0,timezone:'Asia/Jakarta',slots:[],exceptions:[]};
 await page.route('https://postforge.test/**',async route=>{
  const u=new URL(route.request().url()),p=u.pathname;
  if(p.startsWith('/api/')){
   let data={};
   if(p==='/api/studio/backup/v2')data=recoveryManifest;
   else if(p==='/api/studio/restore/preview'){assert.equal(route.request().postDataJSON().manifest.checksum,'mock-checksum');data={remaining:200,rows:[{id:'studio:idea:fixture',title:'Recovered idea',status:'new'}],previewDigest:'mock-preview'}}
   else if(p==='/api/studio/restore/v2'){const d=route.request().postDataJSON();assert.equal(d.confirm,true);assert.equal(d.previewDigest,'mock-preview');assert.deepEqual(d.ids,['studio:idea:fixture']);restoredCount++;data={restored:1}}
   else if(p==='/api/studio/webhooks')data={ready:true,configured:false,subscriptions:[],deliveries:[],events:[],destinations:[],types:[]};
   else if(p==='/api/studio/external-requests'){if(route.request().method()==='POST'){externalDecision=route.request().postDataJSON();data={ok:true}}else data={ready:true,enabled:true,rows:externalDecision?[]:[{id:'request-fixture',kind:'schedule',state:'pending',created:now,key_id:'key-fixture',digest:'fixture-digest',proposal:{title:'Review fixture',accountId:'legacy',channelId:'channel',due:now+86400,privacy:'private',madeForKids:false,caption:'caption',postId:'p1',mediaId:'m1'}}],hasMore:false}}
   else if(p==='/api/state')data={posts:[post,ig,tt],media:[media,freshMedia],audit:[],storageEnabled:true,storageUsed:100,storageLimit:1000,fileLimit:80000000,paused:true};
   else if(p==='/api/studio'&&route.request().method()==='POST'){const d=route.request().postDataJSON();if(d.kind==='prefs')workspacePrefs={timezone:d.timezone,dailyTarget:d.dailyTarget,cleanup:d.cleanup};data={ok:true}}
   else if(p==='/api/studio')data={prefs:workspacePrefs,metadata:[{id:'m1',transcript:'Fixture media transcript'}],counts:[{platform:'youtube',state:'review',total:5}],mediaCounts:[{state:'approved',total:1}],version:'0.5.0',accounts:[{accountId:'legacy',title:'Default channel',connected:true},{accountId:'UC_B',title:'Second channel',connected:false}],tiktok:{configured:true,pullReady:true,accounts:[{id:'TT_A',title:'TikTok Test',connected:true,expiresAt:now+86400}]},meta:{configured:true,accounts:[{target:'instagram:456',platform:'instagram',id:'456',title:'IG Test',connected:true,verifiedAt:now}]}};
   else if(p==='/api/studio/analytics'&&route.request().method()==='GET')data={ready:true,enabled:true,accounts:[{accountId:'legacy',title:'Default channel',connected:true},{accountId:'UC_B',title:'Second channel',connected:false}],platforms:[{id:'youtube',status:'supported'},{id:'facebook',status:'supported',accounts:[{accountId:'123',title:'Page fixture',connected:true,analysisTask:true}]},{id:'instagram',status:'not_implemented',reason:'Credential Insights belum terverifikasi.',accounts:[{accountId:'456',title:'IG fixture',connected:true}]},{id:'tiktok',status:'supported',accounts:[{accountId:'TT_A',title:'TikTok fixture',connected:true,analyticsScope:true,analyticsTokenActive:true}]}]};
   else if(p==='/api/studio/analytics/videos')data={rows:[{remote_id:u.searchParams.get('platform')==='facebook'?'456':'video-fixture',post_id:'p1',title:'Clip fixture'}]};
   else if(p==='/api/studio/analytics'){const d=route.request().postDataJSON();assert.equal(d.confirm,true);if(d.platform==='facebook')data={id:'fb-snapshot',platform:'facebook',accountId:'123',channelId:'123',remoteId:'456',scope:'video',fetchedAt:now,data:{source:'facebook_video_insights',status:'partial',metrics:[{id:'blue_reels_play_count',unit:'count',value:'0'},{id:'fb_reels_total_plays',unit:'count',value:null}]}};else if(d.platform==='tiktok'){assert.equal(d.postId,'p1');assert.equal(d.remoteId,'7361234567890123456');data={id:'tt-snapshot',platform:'tiktok',accountId:'TT_A',channelId:'TT_A',remoteId:d.remoteId,scope:'video',fetchedAt:now,insights:{metricDefinitions:[{id:'view_count',definition:'Jumlah views menurut TikTok'}],socialRank:{metric:'view_count',sampleSize:1,rankedSize:1,unavailable:0,unverified:0,rows:[{id:d.remoteId,postId:'p1',value:'0',fetchedAt:now}]}},data:{source:'tiktok_display_api',status:'partial',metrics:[{id:'view_count',unit:'count',value:'0'},{id:'like_count',unit:'count',value:null}]}}}else data={...ytSnapshot,accountId:d.accountId,scope:d.scope}}
   else if(p==='/api/studio/analytics/detail')data=ytSnapshot;
   else if(p==='/api/studio/analytics/export'){assert.equal(u.searchParams.get('accountId'),'legacy');assert.equal(u.searchParams.get('id'),ytSnapshot.id);data={csv:snapshotCsv(ytSnapshot),filename:'fixture.csv'}}
   else if(p==='/api/studio/ai'&&route.request().method()==='GET')data={ready:true,reconciliationReady:true,policy:aiPolicy,customTemplates:customPrompts,templates:[{id:'balanced-v1',name:'Balanced',version:1,tone:'natural'},...customPrompts.filter(r=>!r.archived).map(r=>({id:'custom-'+r.id+'-v'+r.revision,name:r.versions.at(-1).name,version:r.revision,tone:r.versions.at(-1).tone}))],batches,providers:[{id:'openai',name:'OpenAI',model:'fixture',configured:true,priced:true,pricing:'https://openai.com/api/pricing/'}],usage:{daily:{requests:aiCalls,tokens:aiCalls*120,micros:aiCalls*140},monthly:{requests:aiCalls,tokens:aiCalls*120,micros:aiCalls*140}},rows:[auditRow]};
   else if(p==='/api/studio/ai/history')data={rows:[auditRow],offset:0,hasMore:false};
   else if(p==='/api/studio/ai/history/export')data={format:'postforge-ai-accounting-v1',rows:[{id:auditRow.id,tokens:auditRow.tokens}],offset:0};
   else if(p==='/api/studio/ai/history/prune-preview')data={retentionDays:30,cutoff:now-30*86400,limit:50,hasMore:false,rows:[]};
   else if(p==='/api/studio/ai/history/detail')data={usage:auditRow,reconciliation:auditEvidence,result:null};
   else if(p==='/api/studio/ai/history/reconcile'){const d=route.request().postDataJSON();assert.equal(d.id,auditRow.id);assert.equal(d.confirm,true);assert.equal(d.observedTokens,100);assert.equal(d.observedMicros,200);auditEvidence={checkedAt:now,evidenceKind:d.evidenceKind,evidenceRef:d.evidenceRef,observedTokens:d.observedTokens,observedMicros:d.observedMicros};auditRow={...auditRow,reconcilable:false,reconciledAt:now};data={usage:auditRow,reconciliation:auditEvidence}}
   else if(p==='/api/studio/ai/templates'){const d=route.request().postDataJSON();const old=customPrompts.find(r=>r.id===d.id);data={id:d.id,revision:d.revision+1,archived:false,versions:[...(old?.versions||[]),{version:d.revision+1,name:d.name,tone:d.tone,guidance:d.guidance,created:now}]};customPrompts=customPrompts.filter(r=>r.id!==d.id).concat(data)}
   else if(p==='/api/studio/ai/batches'){const d=route.request().postDataJSON();if(d.action==='retire'){const b=batches.find(v=>v.id===d.id);assert.equal(b.revision,d.revision);assert.equal(b.retirable,true);batches=batches.filter(v=>v.id!==d.id);data={id:d.id,retired:true}}else if(d.action==='cancel'){const b=batches.find(v=>v.id===d.id);assert.equal(d.revision,b.revision);b.revision++;for(const i of b.items)if(i.state==='pending')i.state='cancelled';b.retirable=true;data=b}else{data={id:d.id,revision:1,created:now,items:d.ids.map(id=>({id,name:'clip.mp4',requestId:'aib-fixture-'+id,state:'pending'}))};batches.push(data)}}
   else if(p==='/api/studio/ai/batches/item')data={id:u.searchParams.get('mediaId'),transcript:'Fixture media transcript',requestId:'aib-fixture-m1'}
   else if(p==='/api/studio/ai/preview')data={provider:'openai',model:'fixture',fingerprint:'mock-preview',inputCharacters:route.request().postDataJSON().transcript.length,reservedTokens:2000,maxOutput:1000,reservedMicros:3000,allowed:true};
   else if(p==='/api/studio/ai'){const d=route.request().postDataJSON();assert.equal(d.confirm,true);assert.equal(d.fingerprint,'mock-preview');aiCalls++;data={title:'AI fixture title',caption:'AI fixture caption',context:{platform:'youtube',template:'balanced-v1'},variants:[{title:'AI fixture title',caption:'AI fixture caption',hook:'Hook A',summary:'Summary A',hashtags:['#gaming']},{title:'Second fixture',caption:'Caption B',hook:'Hook B',summary:'Summary B',hashtags:[]}]};}
   else if(p==='/api/studio/workflows'){if(route.request().method()==='POST'){const d=route.request().postDataJSON();flows=[{id:d.id,...d.workflow,revision:d.revision+1}];data=flows[0]}else data={rows:flows,approvalReady:true,jobsReady:true,eventsReady:true,collections:[{id:'c1',name:'Highlights',path:'Highlights'},{id:'c2',name:'Gaming',path:'Highlights / Gaming'}],presets:[{id:'preset1',name:'Gaming preset',platforms:['youtube','instagram']}]}}
   else if(p==='/api/studio/workflows/jobs')data={rows:[],active:0,total:0,archiveReady:true,archived:u.searchParams.get('view')==='archive',archivedTotal:0};
   else if(p==='/api/studio/workflows/approvals')data={rows:[],pending:0,total:0};
   else if(p==='/api/studio/workflows/validate'){const d=route.request().postDataJSON();data={workflow:{...d.workflow,enabled:false}}}
   else if(p==='/api/studio/workflows/run'){const d=route.request().postDataJSON();data={dryRun:d.dryRun,created:0,results:[{name:'Clip fixture',status:'would_create',steps:[]}]}}
   else if(p==='/api/studio/workflows/history'||p==='/api/studio/workflows/history/detail'){const run={id:'fixture-run',name:'Fixture run',revision:1,at:now,evidence:'atomic',created:1,definition:{trigger:'manual',nodes:[{id:'cond',kind:'source',value:'openshorts'},{id:'draft',kind:'draft',platform:'youtube',caption:'Fixture'}]},results:[{mediaId:'m1',name:'Clip fixture',status:'created',platform:'youtube',steps:[{node:'cond',ok:true,branch:'true'}]}]};data=p.endsWith('/detail')?{run}:{rows:[run],liveTotal:1,archivedTotal:1,capacity:2100,archived:u.searchParams.get('view')==='archive'}}
   else if(p==='/api/studio/agents'){if(route.request().method()==='POST'){const d=route.request().postDataJSON();agentRows=[{id:d.id,label:d.label,revoked:false,report:null}];data={id:d.id,token:'pfa_mock_secret',scope:'worker:heartbeat'}}else data={rows:agentRows,storageEnabled:false}}
   else if(p==='/api/studio/center')data={at:now,analytics:{id:ytSnapshot.id,platform:'youtube',source:'youtube_analytics',scope:'channel',startDate:ytSnapshot.startDate,endDate:ytSnapshot.endDate,status:'partial',fetchedAt:now},counts:[{platform:'youtube',state:'review',total:5}],media:[{state:'approved',total:1}],upcoming:[],failures:[post],upcoming24:0,upcoming7:0,completed24:0,dailyTarget:3,workers:[],storage:{enabled:true,used:100,limit:1000},connected:false,paused:true,notifications:[{...notification,read}],unread:read?0:1};
   else if(p==='/api/studio/uploads/start'){const d=route.request().postDataJSON(),id='upload-'+transfers.size;transfers.set(id,{id,size:d.size,offset:0,state:'uploading'});data=transfers.get(id)}
   else if(p==='/api/studio/uploads/part'){const id=u.searchParams.get('id'),v=transfers.get(id);v.offset=route.request().postDataBuffer().length;data=v}
   else if(p==='/api/studio/uploads/complete'){const d=route.request().postDataJSON(),v=transfers.get(d.id);v.state='review';data=v}
   else if(p==='/api/studio/schedule-policy'){if(route.request().method()==='POST')policy=route.request().postDataJSON();data={policy,timezone:'Asia/Jakarta'}}
   else if(p==='/api/studio/planner/missed')data={rows:[],truncated:false};
   else if(p==='/api/studio/planner/import-preview'){const d=route.request().postDataJSON();data={rows:d.rows.map(r=>({...r,ok:true,post:unscheduled.find(p=>p.id===r.id)}))}}
   else if(p==='/api/studio/recurring'){if(route.request().method()==='POST'){const d=route.request().postDataJSON();assert.equal(d.revision,recurring.revision);recurring={...d,revision:d.revision+1,timezone:'Asia/Jakarta'}}data=recurring}
   else if(p==='/api/studio/recurring/next')data={slots:[{due:now+86400}],timezone:'Asia/Jakarta',dailyTarget:3};
   else if(p==='/api/studio/planner/backlog')data={page:0,total:unscheduled.filter(p=>p.state==='draft').length,rows:unscheduled.filter(p=>p.state==='draft'),media:[freshMedia]};
   else if(p==='/api/studio/bulk'){const d=route.request().postDataJSON();plannerWrites.push(d);d.ids.forEach((id,i)=>{const p=unscheduled.find(p=>p.id===id);if(p){p.state='manual';p.due=d.due+i*d.interval*60}});data={results:d.ids.map(id=>({id,ok:true}))}}
   else if(p==='/api/studio/planner'){const from=Number(u.searchParams.get('from')),to=Number(u.searchParams.get('to')),platform=u.searchParams.get('platform'),status=u.searchParams.get('status'),q=u.searchParams.get('q')||'';const rows=[post,ig,tt,...unscheduled.filter(p=>p.state!=='draft')].filter(p=>p.due>=from&&p.due<to&&(platform==='all'||p.platform===platform)&&(status==='all'||p.state===status)&&p.title.toLowerCase().includes(q.toLowerCase()));data={from,to,total:rows.length,rows,truncated:false,capacity:{timezone:workspacePrefs.timezone,enabled:true,dailyCap:3,days:zoneDays(from,to,workspacePrefs.timezone).map(d=>({date:d.date,used:3,remaining:0}))}}}
   else if(p==='/api/studio/assets/trash')data={rows:[]};
   else if(p==='/api/studio/assets'){if(route.request().method()==='POST'){const d=route.request().postDataJSON();sidecars.set(d.id,{...(sidecars.get(d.id)||{}),...d,...(d.subtitle?{subtitleName:d.subtitle.name}:{})});data={ok:true}}else data={asset:sidecars.get(u.searchParams.get('id'))||{},variants:[]}}
   else if(p==='/api/studio/library/assign'){const d=route.request().postDataJSON();assignments.push(d);data={results:d.ids.map(id=>({id,ok:true}))}}
   else if(p==='/api/studio/presets'){if(route.request().method()==='GET')data={rows:presets};else{const d=route.request().postDataJSON();if(d.action==='save'){const i=presets.findIndex(p=>p.id===d.id);if(i>=0)presets[i]={...d.preset,id:d.id};else presets.push({...d.preset,id:'new-preset'});data={ok:true}}}}
   else if(p==='/api/studio/cloud-drafts/detail')data=clouds.get(u.searchParams.get('id'));
   else if(p==='/api/studio/cloud-drafts'){if(route.request().method()==='GET')data={rows:[...clouds.values()].map(v=>({id:v.id,title:v.snapshot.title,revision:v.revision,updated:now}))};else{const d=route.request().postDataJSON(),old=clouds.get(d.id);if((old?.revision||0)!==d.revision)return route.fulfill({status:409,json:{error:'Konflik revisi'}});const v={id:d.id,revision:d.revision+1,updated:now,snapshot:d.snapshot,history:old?[{revision:old.revision,updated:now,snapshot:old.snapshot},...old.history]:[]};clouds.set(d.id,v);data={revision:v.revision,id:v.id}}}
   else if(p==='/api/draft'){const d=route.request().postDataJSON();if(d.id==='p2'&&(!d.expected||['title','caption','privacy','due','updated','state'].some(k=>d.expected[k]!==ig[k])))return route.fulfill({status:409,json:{error:'Post telah berubah. Buka ulang post.'}});submitted.push(d);data={ok:true}}
   else if(p==='/api/studio/library')data={page:Number(u.searchParams.get('page')||0),limit:24,total:25,rows:[{...media,metadata:{tags:'test tag'},distribution:'youtube:review'}],collections:[{id:'c1',name:'Highlights',count:1,path:'Highlights',depth:0},{id:'c2',name:'Gaming',count:0,path:'Highlights / Gaming',parentId:'c1',depth:1}]};
   else if(p==='/api/studio/library/detail')data={media:{...media,metadata:{tags:'test tag',transcript:'Example transcript'}},posts:[post]};
   else if(p==='/api/studio/meta/candidates')data={pages:[{id:'123',name:'Page Test',igId:'456',igName:'IG Test'}]};
   else if(p==='/api/studio/publishing-monitor')data={at:now,rows:[{account:'youtube:legacy',platform:'youtube',started:1,requests:3,limit:2}],limits:{'youtube:legacy':2},errors:[],history:[]};
   else if(p==='/api/studio/jobs'){jobs.push(u.searchParams.get('status'));data={page:0,total:1,rows:[post]}}
   else if(p==='/api/studio/notifications'){read=route.request().postDataJSON().read;data={ok:true}}
   else if(p.startsWith('/api/media/'))return route.fulfill({status:404,body:''});
   return route.fulfill({json:data});
  }
  const assets={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css'],'/assets/icon.png':['assets/icon.png','image/png']};
  if(!assets[p])return route.fulfill({status:404,body:''});
  const [file,type]=assets[p];return route.fulfill({contentType:type,body:await readFile(new URL('../public/'+file,import.meta.url))});
 });
 await page.goto('https://postforge.test/');
 await page.getByRole('heading',{name:'Command Center',exact:true}).waitFor();
 await page.getByRole('heading',{name:'Snapshot performa media sosial',exact:true}).waitFor();
 for(const id of pages){await page.locator('.sidebar [data-go="'+id+'"]').click();await page.locator('.sidebar [data-go="'+id+'"][aria-current="page"]').waitFor();}
 await page.locator('.sidebar [data-go=backup]').click();await page.locator('#backupcategory').selectOption('ideas');const recoveryDownload=page.waitForEvent('download');await page.locator('[data-ext=backup-download]').click();assert.match((await recoveryDownload).suggestedFilename(),/postforge-ideas-1\.json/);
 await page.locator('#restoreform textarea').fill(JSON.stringify(recoveryManifest));await page.locator('#restoreform button').click();await page.getByRole('heading',{name:'Preview restore',exact:true}).waitFor();assert.equal(restoredCount,0);await page.locator('#restoreconfirmform input[name=confirm]').check();await page.locator('#restoreconfirmform button').click();await page.waitForFunction(()=>!document.querySelector('dialog').open);assert.equal(restoredCount,1);
 await page.locator('.sidebar [data-go=integrations]').click();await page.locator('[data-ext=webhook-list]').click();await page.getByText('belum dikonfigurasi; tidak ada pengiriman',{exact:false}).waitFor();assert.equal(await page.locator('#webhookform').count(),0);await page.locator('dialog [data-close]').first().click();
 await page.locator('[data-ext=external-requests]').click();await page.getByRole('heading',{name:'Request eksternal',exact:true}).waitFor();page.once('dialog',d=>d.accept());await page.locator('[data-ext=external-review][data-value=reject]').click();await page.getByText('Belum ada request.',{exact:true}).waitFor();assert.deepEqual(externalDecision,{id:'request-fixture',digest:'fixture-digest',action:'reject',confirm:true,rights:false});await page.locator('dialog [data-close]').first().click();
 await page.locator('.sidebar [data-go=analytics]').click();
 await page.locator('#analyticsform button[type=submit]:enabled').waitFor();
 await page.locator('#analyticsform select[name=days]').selectOption('7');
 await page.locator('#analyticsform input[name=confirm]').check();
 await page.locator('#analyticsform button[type=submit]').click();
 await page.getByRole('heading',{name:'Laporan periode',exact:true}).waitFor();
 assert.match(await page.locator('#analyticsform').innerText(),/Pacific Time/);
 await page.locator('.analytics-trend').waitFor();
 assert.equal((await page.locator('.trend-line').getAttribute('d')).match(/M/g).length,2);
 assert.match(await page.locator('.analytics-insight').innerText(),/cakupan 6\/7 hari/);
 await page.locator('#analyticsmetric').selectOption('averageViewDuration');
 assert.match(await page.locator('.analytics-insight').innerText(),/Rata-rata durasi/);
 const downloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'Ekspor CSV',exact:true}).click();const downloaded=await downloadPromise;assert.equal(downloaded.suggestedFilename(),'fixture.csv');
 const content=await readFile(await downloaded.path(),'utf8');assert.equal(content,snapshotCsv(ytSnapshot));
 await page.locator('#analyticsform select[name=platform]').selectOption('facebook');
 await page.locator('#analyticsform select[name=remoteId] option[value="456"]').waitFor({state:'attached'});
 await page.locator('#analyticsform select[name=remoteId]').selectOption('456');
 await page.locator('#analyticsform input[name=confirm]').check();
 await page.locator('#analyticsform button[type=submit]').click();
 await page.getByRole('heading',{name:'Reel · statistik kumulatif',exact:true}).waitFor();
 assert.equal(await page.locator('#analyticsform').count(),1);
 await page.locator('#analyticsform select[name=platform]').selectOption('instagram');
 await page.getByRole('heading',{name:'Platform performance · Instagram',exact:true}).waitFor();
 assert.equal(await page.locator('#analyticsform button[type=submit]').isDisabled(),true);
 assert.equal(await page.locator('#analyticsform select[name=remoteId]').count(),0);
 await page.locator('#analyticsform select[name=platform]').selectOption('tiktok');
 await page.locator('#analyticsform select[name=postId] option[value="p1"]').waitFor({state:'attached'});
 await page.locator('#analyticsform select[name=postId]').selectOption('p1');
 await page.locator('#analyticsform input[name=remoteId]').fill('7361234567890123456');
 await page.locator('#analyticsform input[name=confirm]').check();
 await page.locator('#analyticsform button[type=submit]').click();
 await page.getByRole('heading',{name:'TikTok · statistik kumulatif',exact:true}).waitFor();
 await page.getByRole('heading',{name:'Top video · view_count kumulatif',exact:true}).waitFor();
 assert.equal(await page.locator('#analyticsform').count(),1);
 await page.locator('#analyticsform select[name=platform]').selectOption('youtube');
 await page.locator('#analyticsform select[name=days]').waitFor();
 await page.locator('.sidebar [data-go=ai]').click();
 await page.locator('#aiform select[name=provider] option[value=openai]').waitFor({state:'attached'});
 await page.getByRole('button',{name:'Audit usage',exact:true}).click();
 await page.locator('#aiauditform input[name=observedTokens]').fill('100');await page.locator('#aiauditform input[name=observedMicros]').fill('200');await page.locator('#aiauditform input[name=evidenceRef]').fill('fixture-record');await page.locator('#aiauditform input[name=confirm]').check();await page.locator('#aiauditform button[type=submit]').click();
 await page.locator('#aiauditform').waitFor({state:'hidden'});assert.equal(await page.locator('#modal').evaluate(el=>el.open),false);assert.equal(aiCalls,0);assert.equal(auditRow.tokens,150);assert.equal(auditRow.reconcilable,false);
 await page.getByRole('button',{name:'Retensi hasil',exact:true}).click();await page.getByText('Tidak ada hasil lama yang memenuhi syarat.',{exact:true}).waitFor();await page.locator('#modal [data-close]').click();
 await page.getByRole('button',{name:'Riwayat lengkap',exact:true}).click();await page.getByRole('button',{name:'Ekspor ledger halaman JSON',exact:true}).waitFor();const ledgerDownload=page.waitForEvent('download');await page.getByRole('button',{name:'Ekspor ledger halaman JSON',exact:true}).click();const ledgerFile=await ledgerDownload;assert.equal(ledgerFile.suggestedFilename(),'postforge-ai-ledger-0.json');await page.locator('#modal [data-close]').click();
 await page.locator('#aiform textarea[name=transcript]').fill('Browser AI fixture');
 await page.locator('#aiform button[type=submit]').click();
 await page.locator('#aiconfirm').waitFor();assert.equal(aiCalls,0);
 await page.locator('#aiconfirm input[name=confirm]').check();
 await page.locator('#aiconfirm button[type=submit]').click();
 await page.getByRole('heading',{name:'AI fixture title',exact:true}).waitFor();
 assert.equal(aiCalls,1);assert.equal(await page.locator('#aiform textarea[name=transcript]').inputValue(),'Browser AI fixture');
 await page.locator('#aiedit input[name=title]').fill('Edited AI fixture');
 await page.locator('[data-ext=ai-variant][data-value="1"]').click();
 assert.equal(await page.locator('#aiedit input[name=title]').inputValue(),'Second fixture');
 await page.locator('[data-ext=ai-variant][data-value="0"]').click();
 assert.equal(await page.locator('#aiedit input[name=title]').inputValue(),'Edited AI fixture');
 await page.locator('[data-ext=ai-prompt-new]').click();
 await page.locator('#aiprompt input[name=name]').fill('Custom fixture');
 await page.locator('#aiprompt textarea[name=guidance]').fill('Be concise');
 await page.locator('#aiprompt input[name=confirm]').check();
 await page.locator('#aiprompt button[type=submit]').click();
 await page.getByText('Custom fixture',{exact:true}).waitFor();
 assert.equal(customPrompts.length,1);
 await page.locator('[data-ext=ai-prompt-edit]').click();
 await page.locator('#aiprompt textarea[name=guidance]').fill('Be accurate');
 await page.locator('#aiprompt input[name=confirm]').check();
 await page.locator('#aiprompt button[type=submit]').click();
 await page.locator('dialog[open]').waitFor({state:'hidden'});
 assert.equal(customPrompts[0].revision,2);assert.equal(customPrompts[0].versions.length,2);
 await page.locator('#aibatch input[value=m1]').check();
 page.once('dialog',d=>d.accept());
 await page.locator('#aibatch button[type=submit]').click();
 await page.locator('[data-ext=ai-batch-pick]').waitFor();
 assert.equal(batches.length,1);
 await page.reload();
 await page.locator('[data-ext=ai-batch-pick]').waitFor();
 await page.locator('[data-ext=ai-batch-pick]').click();
 await page.waitForFunction(()=>document.querySelector('#aiform textarea[name=transcript]')?.value==='Fixture media transcript');
 page.once('dialog',d=>d.accept());
 await page.locator('[data-ext=ai-batch-cancel]').click();
 await page.getByText('clip.mp4 · cancelled',{exact:true}).waitFor();
 assert.equal(batches[0].items[0].state,'cancelled');assert.equal(aiCalls,1);
 page.once('dialog',d=>d.accept());
 await page.locator('[data-ext=ai-batch-retire]').click();await page.locator('[data-ext=ai-batch-retire]').waitFor({state:'detached'});assert.equal(batches.length,0);assert.equal(aiCalls,1);
 await page.locator('.sidebar [data-go=jobs]').click();
 await page.locator('#jobfilters select[name=status]').selectOption('review');
 await page.locator('#jobfilters button[type=submit]').click();
 await page.waitForFunction(()=>!!document.querySelector('table [data-post="p1"]'));
 assert.ok(jobs.includes('review'));
 await page.locator('table [data-post="p1"]').click();await page.locator('dialog[open]').waitFor();assert.match(await page.locator('dialog').innerText(),/Clip A/);await page.locator('dialog [data-close]').first().click();
 await page.keyboard.press('Control+k');await page.locator('#palette-query').fill('Jadwal');await page.locator('#palette-query').press('Enter');await page.locator('.sidebar [data-go=calendar][aria-current=page]').waitFor();
 await page.locator('.sidebar [data-go=notifications]').click();await page.locator('[data-ext=notice-read]').first().click();await page.getByRole('button',{name:'Tandai belum dibaca',exact:true}).waitFor();assert.equal(read,true);
 await page.reload();await page.getByRole('button',{name:'Tandai belum dibaca',exact:true}).waitFor();
 await page.locator('.sidebar [data-go=dashboard]').click();await page.locator('[data-ext=jump][data-value=content][data-id=approved]').first().click();await page.locator('.media-card').first().waitFor();
 await page.locator('[data-ext=library-view][data-value=list]').click();await page.locator('#librarybulk table').waitFor();assert.equal(await page.locator('#librarybulk select[name=action] option[value=collection-add]').count(),1);assert.equal(await page.locator('#librarybulk select[name=action] option[value=collection-remove]').count(),1);await page.locator('[data-ext=library-detail]').first().click();await page.getByRole('heading',{name:'Detail media',exact:true}).waitFor();await page.locator('dialog [data-close]').first().click();await page.getByRole('button',{name:'Highlights / Gaming (0)',exact:true}).waitFor();await page.locator('[data-ext=library-collection][data-id=c1]').click();await page.locator('#librarybulk table').waitFor();await page.locator('[data-ext=library-page][data-value=next]').click();await page.getByText('Halaman 2 / 2',{exact:true}).waitFor();await page.locator('[data-ext=library-view][data-value=grid]').click();await page.locator('.media-card').first().waitFor();
 await page.locator('[data-ext=sidebar]').click();await page.locator('.shell.collapsed').waitFor();await page.locator('[data-ext=sidebar]').click();
 await page.locator('.sidebar [data-go=settings]').click();await page.getByRole('heading',{name:'Meta Reels accounts',exact:true}).waitFor();
 await page.locator('[data-ext=meta-candidates]').click();await page.getByRole('heading',{name:'Page Test',exact:true}).waitFor();await page.locator('dialog [data-close]').first().click();
 await page.locator('.sidebar [data-go=queue]').click();await page.locator('[data-post="p2"]').first().click();await page.locator('[data-ext=meta-enable]').click();await page.getByRole('button',{name:'IG Test',exact:true}).waitFor();await page.locator('dialog [data-close]').first().click();
 await page.locator('.sidebar [data-go=settings]').click();await page.getByRole('heading',{name:'TikTok Inbox accounts',exact:true}).waitFor();
 await page.locator('.sidebar [data-go=queue]').click();await page.locator('[data-post="p3"]').first().click();await page.locator('[data-ext=tt-enable]').click();await page.getByRole('button',{name:'TikTok Test',exact:true}).waitFor();await page.locator('dialog [data-close]').first().click();
 await page.locator('.sidebar [data-go=health]').click();await page.getByRole('heading',{name:'Publishing monitor',exact:true}).waitFor();await page.locator('[data-ext=monitor-limit]').first().click();await page.locator('#monitorlimitform input[name=limit]').fill('4');await page.getByRole('button',{name:'Simpan batas',exact:true}).click();await page.locator('dialog[open]').waitFor({state:'hidden'});

 await page.locator('.sidebar [data-go=compose]').click();
 await page.locator('#composer-checks').getByText('Pilih video yang sudah disetujui.',{exact:false}).waitFor();
 await page.locator('#mediaId').selectOption('m2');
 await page.locator('#compose input[name=title]').fill('Shared title');
 await page.locator('#compose textarea[name=caption]').fill('Shared caption');
 await page.locator('#composer-preview-copy').getByText('Shared title',{exact:true}).waitFor();
 assert.match(await page.locator('#composer-general-count').innerText(),/12 \/ 100/);
 await page.locator('#compose input[name=platforms][value=instagram]').check();
 await page.locator('[data-ext=composer-tab][data-value=instagram]').click();
 await page.locator('#composer-fields-instagram').waitFor();
 await page.locator('#composer-fields-instagram textarea').fill('Instagram-specific caption');
 await page.locator('#composer-fields-instagram select[name=privacy_instagram]').selectOption('public');
 await page.locator('#composer-preview-copy').getByText('Instagram-specific caption',{exact:true}).waitFor();
 await page.locator('[data-ext=composer-tab][data-value=youtube]').click();
 await page.locator('#composer-preview-copy').getByText('Shared caption',{exact:true}).waitFor();
 await page.locator('[data-ext=composer-tab][data-value=instagram]').click();
 assert.equal(await page.locator('#composer-fields-instagram textarea').inputValue(),'Instagram-specific caption');
 await page.locator('#compose input[name=rights]').check();
 await page.locator('#composer-checks').getByText('Siap disimpan',{exact:true}).waitFor();
 await page.locator('#mode').selectOption('now');
 await page.locator('#compose select[name=accountId]').selectOption('UC_B');
 await page.locator('#composer-checks').getByText('Hubungkan channel YouTube tujuan sebelum antrean.',{exact:false}).waitFor();
 await page.locator('#compose button[type=submit]').click();assert.equal(submitted.length,0);
 await page.locator('#mode').selectOption('draft');
 await page.locator('#composer-checks').getByText('Siap disimpan',{exact:true}).waitFor();
 await page.locator('[data-ext=save-local]').click();
 await page.reload();
 await page.locator('#compose input[name=title]').waitFor();
 assert.equal(await page.locator('#compose input[name=title]').inputValue(),'Shared title');
 await page.locator('[data-ext=composer-tab][data-value=instagram]').click();
 assert.equal(await page.locator('#composer-fields-instagram textarea').inputValue(),'Instagram-specific caption');
 await page.setViewportSize({width:390,height:844});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2),'mobile composer overflow');
 await page.locator('#compose button[type=submit]').click();
 await page.locator('.sidebar [data-go=queue][aria-current=page]').waitFor();
 assert.equal(submitted.length,1);assert.equal(submitted[0].accountId,'UC_B');assert.equal(submitted[0].overrides.instagram.caption,'Instagram-specific caption');assert.equal(submitted[0].overrides.instagram.privacy,'public');assert.equal(submitted[0].overrides.instagram.due,undefined);assert.deepEqual(submitted[0].platforms,['youtube','instagram']);assert.equal(submitted[0].mode,'draft');
 await page.setViewportSize({width:1440,height:900});

 await page.locator('.sidebar [data-go=compose]').click();
 await page.locator('#compose input[name=title]').fill('Cloud first');
 await page.locator('[data-ext=cloud-save]').click();
 await page.waitForFunction(()=>document.querySelector('#cloud-save-status')?.textContent==='Tersimpan di cloud · r1');
 await page.locator('#compose textarea[name=caption]').fill('Autosaved caption');
 await page.waitForFunction(()=>document.querySelector('#cloud-save-status')?.textContent==='Tersimpan di cloud · r2');
 assert.equal(clouds.size,1);const first=[...clouds.values()][0];assert.equal(first.snapshot.caption,'Autosaved caption');assert.equal(submitted.length,1);
 // Simulate another device's newer revision; local changes must not overwrite it.
 clouds.set(first.id,{...first,revision:3,snapshot:{...first.snapshot,title:'Other device'}});
 await page.locator('#compose input[name=title]').fill('Local conflict');
 await page.waitForFunction(()=>document.querySelector('#cloud-save-status')?.textContent.includes('Konflik revisi'));
 assert.equal(clouds.get(first.id).snapshot.title,'Other device');
 await page.locator('[data-ext=cloud-fork]').click();
 await page.waitForFunction(()=>document.querySelector('#cloud-save-status')?.textContent==='Tersimpan di cloud · r1');
 assert.equal(clouds.size,2);
 await page.locator('[data-ext=cloud-list]').click();
 await page.getByRole('heading',{name:'Cloud drafts',exact:true}).waitFor();
 await page.locator('dialog [data-ext=cloud-history]').first().click();
 await page.getByRole('heading',{name:'Riwayat revisi',exact:true}).waitFor();
 await page.locator('dialog [data-close]').first().click();

 await page.locator('#mediaId').selectOption('m2');
 await page.locator('#compose input[name=title]').fill('Preset source');
 await page.locator('#compose input[name=rights]').check();
 await page.locator('#mode').selectOption('now');
 await page.locator('#compose [data-ext=preset-list]').click();
 await page.getByRole('heading',{name:'Publishing presets',exact:true}).waitFor();
 await page.locator('[data-ext=preset-preview][data-id=preset1]').click();
 await page.getByText('IG Preset source',{exact:true}).waitFor();
 await page.locator('[data-ext=preset-apply]').click();
 assert.equal(await page.locator('#mode').inputValue(),'draft');
 assert.equal(await page.locator('#compose input[name=rights]').isChecked(),false);
 assert.equal(await page.locator('#compose textarea[name=caption]').inputValue(),'new-clip.mp4 #gaming');
 await page.locator('[data-ext=composer-tab][data-value=instagram]').click();
 assert.equal(await page.locator('#composer-fields-instagram textarea').inputValue(),'IG Preset source');
 await page.locator('#compose [data-ext=preset-list]').click();
 await page.locator('[data-ext=preset-favorite][data-id=preset1]').click();
 await page.getByRole('heading',{name:'★ Gaming preset',exact:true}).waitFor();
 await page.locator('[data-ext=preset-preview][data-id=tags1]').click();
 await page.locator('[data-ext=preset-apply]').click();
 assert.match(await page.locator('#compose textarea[name=caption]').inputValue(),/#shorts #gaming$/);
 assert.equal(submitted.length,1);

 await page.locator('.sidebar [data-go=content]').click();
 await page.locator('[data-file-drop]').waitFor();
 const files=await page.evaluateHandle(()=>{const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(24).fill(1)],'one.mp4',{type:'video/mp4'}));dt.items.add(new File([new Uint8Array(32).fill(2)],'two.mp4',{type:'video/mp4'}));return dt});
 await page.locator('[data-file-drop]').dispatchEvent('drop',{dataTransfer:files});
 await page.waitForFunction(()=>document.querySelectorAll('#upload-jobs .upload-row').length===2&&[...document.querySelectorAll('#upload-jobs .upload-row')].every(r=>r.textContent.includes('done')));
 assert.equal(transfers.size,2);assert.equal(submitted.length,1);
 await page.locator('[data-media-drag="m1"]').first().dragTo(page.locator('.sidebar [data-go=compose]'));
 await page.locator('#mediaId').waitFor();assert.equal(await page.locator('#mediaId').inputValue(),'m1');
 assert.equal(await page.locator('#compose input[name=rights]').isChecked(),false);

 await page.locator('.sidebar [data-go=content]').click();
 await page.locator('[data-ext=library-detail]').first().click();
 await page.locator('dialog [data-ext=asset-inspect]').click();
 await page.getByRole('heading',{name:'Asset inspector',exact:true}).waitFor();
 await page.locator('#assetform input[name=width]').fill('1080');
 await page.locator('#assetform input[name=height]').fill('1920');
 await page.locator('#assetform input[name=group]').fill('clip A');
 const assetForm=await page.locator('#assetform').elementHandle();await page.locator('#assetform button[type=submit]').click();await page.waitForFunction(el=>!el.isConnected,assetForm);
 await page.locator('[data-asset-file=subtitle]').setInputFiles({name:'clip.vtt',mimeType:'text/vtt',buffer:Buffer.from('WEBVTT\n\n00:00.000 --> 00:01.000\nHello')});
 await page.getByRole('link',{name:'Unduh subtitle',exact:true}).waitFor();
 assert.equal(sidecars.get('m1').subtitle.name,'clip.vtt');
 await page.locator('dialog [data-close]').first().click();
 await page.locator('[data-ext=asset-trash]').click();await page.getByText('Recycle bin kosong.',{exact:true}).waitFor();
 await page.locator('dialog [data-close]').first().click();

 await page.locator('.sidebar [data-go=calendar]').click();
 await page.locator('.planner-grid').waitFor();
 assert.equal(await page.locator('.planner-cell').count(),42);assert.equal(await page.locator('.planner-cell .capacity-full').count(),42);
 await page.locator('[data-ext=planner-mode][data-value=week]').click();
 await page.locator('.planner-week').waitFor();assert.equal(await page.locator('.planner-week .planner-slot').count(),168);
 await page.locator('[data-ext=planner-mode][data-value=day]').click();
 await page.locator('.planner-day').waitFor();assert.equal(await page.locator('.planner-day .planner-event').count(),3);
 await page.locator('#plannerfilters select[name=platform]').selectOption('instagram');
 await page.locator('#plannerfilters button[type=submit]').click();
 await page.waitForFunction(()=>document.querySelectorAll('.planner-day .planner-event').length===1);
 await page.locator('.planner-day [data-post=p2]').click();await page.getByRole('heading',{name:'Detail post',exact:true}).waitFor();await page.locator('dialog [data-close]').first().click();
 await page.locator('[data-month="1"]').click();await page.locator('.planner-day').waitFor();assert.equal(await page.locator('.planner-day .planner-event').count(),0);
 await page.locator('[data-today]').click();await page.waitForFunction(()=>document.querySelectorAll('.planner-day .planner-event').length===1);

 await page.locator('[data-month="1"]').click();await page.locator('.planner-day .planner-slot').first().waitFor();
 assert.equal(await page.locator('.planner-day .planner-slot').count(),24);

 await page.locator('[data-ext=recurring-list]').click();
 await page.getByRole('heading',{name:'Jadwal rutin mingguan',exact:true}).waitFor();
 await page.locator('dialog [data-ext=recurring-new]').first().click();
 await page.locator('#recurringform select[name=platform]').selectOption('instagram');
 await page.locator('#recurringform input[name=time]').fill('10:30');
 await page.locator('#recurringform button[type=submit]').click();
 await page.locator('.recurring-card').waitFor();assert.equal(recurring.slots[0].minute,630);
 const slotDrag=await page.evaluateHandle(()=>new DataTransfer());
 await page.locator('.recurring-card').dispatchEvent('dragstart',{dataTransfer:slotDrag});
 page.once('dialog',async dialog=>{assert.match(dialog.message(),/Pindahkan slot/);await dialog.accept()});
 await page.locator('[data-recurring-day="2"]').dispatchEvent('drop',{dataTransfer:slotDrag});
 await page.waitForFunction(()=>document.querySelector('[data-recurring-day="2"] .recurring-card'));
 assert.equal(recurring.slots[0].weekday,2);
 await page.locator('[data-ext=recurring-exceptions]').click();
 await page.locator('#recurringexceptions textarea').fill('2027-01-01');
 await page.locator('#recurringexceptions button[type=submit]').click();
 await page.getByRole('heading',{name:'Jadwal rutin mingguan',exact:true}).waitFor();
 assert.deepEqual(recurring.exceptions,['2027-01-01']);
 await page.locator('dialog [data-close]').first().click();
 await page.locator('.planner-backlog [data-ext=planner-move][data-id=draft-a]').click();
 await page.locator('#plannermoveform [data-ext=recurring-next]').click();
 await page.locator('#recurring-suggestions [data-ext=recurring-use]').click();
 assert.equal(plannerWrites.length,0);
 await page.locator('dialog [data-close]').first().click();
 await page.locator('.planner-backlog [data-planner-pick=draft-a]').check();
 await page.locator('.planner-backlog [data-planner-pick=draft-b]').check();
 const dt=await page.evaluateHandle(()=>new DataTransfer());
 await page.locator('.planner-backlog [data-post=draft-a]').dispatchEvent('dragstart',{dataTransfer:dt});
 await page.locator('.planner-day [data-drop-hour="9"]').dispatchEvent('drop',{dataTransfer:dt});
 await page.getByRole('heading',{name:'Konfirmasi jadwal',exact:true}).waitFor();assert.equal(plannerWrites.length,0);
 assert.match(await page.locator('#plannermoveform input[name=when]').inputValue(),/T09:00$/);
 await page.locator('#plannermoveform select[name=audience]').selectOption('no');
 await page.locator('#plannermoveform input[name=interval]').fill('15');
 await page.locator('#plannermoveform input[name=rights]').check();
 await page.locator('#plannermoveform button[type=submit]').click();
 await page.locator('dialog[open]').waitFor({state:'hidden'});
 await page.waitForFunction(()=>!document.querySelector('.planner-backlog [data-post=draft-a]'));
 assert.deepEqual(plannerWrites[0].ids,['draft-a','draft-b']);assert.equal(plannerWrites[0].interval,15);assert.equal(plannerWrites[0].expected[0].state,'draft');

 await page.locator('[data-ext=policy-open]').click();
 await page.locator('#policyform input[name=enabled]').check();
 await page.locator('#policyform input[name=dailyCap]').fill('5');
 await page.locator('#policyform button[type=submit]').click();
 await page.locator('dialog[open]').waitFor({state:'hidden'});
 assert.equal(policy.dailyCap,5);assert.equal(policy.enabled,true);
 await page.locator('[data-ext=policy-missed]').click();
 await page.getByText('Tidak ada jadwal terlewat.',{exact:true}).waitFor();
 await page.locator('dialog [data-close]').first().click();
 await page.locator('[data-ext=policy-csv]').click();
 await page.locator('#csvscheduleform input[type=file]').setInputFiles({name:'schedule.csv',mimeType:'text/csv',buffer:Buffer.from('\uFEFF"post_id","scheduled_wib"\r\n"draft-a","2027-01-15T09:30"\r\n')});
 await page.locator('#csvscheduleform button[type=submit]').click();
 await page.getByRole('heading',{name:'Preview jadwal CSV',exact:true}).waitFor();
 assert.equal(plannerWrites.length,1);
 await page.locator('dialog [data-close]').first().click();
 await page.locator('[data-ext=planner-mode][data-value=month]').click();await page.locator('.planner-grid').waitFor();
 await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2),'mobile planner overflow');


 await page.locator('.sidebar [data-go=automation]').click();
 await page.locator('[data-ext=wf-list]').click();
 await page.getByRole('heading',{name:'Visual Workflow Builder',exact:true}).waitFor();
 await page.locator('[data-ext=wf-history]').click();
 await page.locator('[data-ext=wf-run-detail]').click();
 await page.getByRole('heading',{name:'Detail eksekusi workflow',exact:true}).waitFor();
 await page.getByText('Jejak kondisi (1)',{exact:true}).click();
 await page.getByText('Sumber video · pass · cabang true · openshorts',{exact:true}).waitFor();
 await page.locator('[data-ext=wf-history]').click();
 await page.getByRole('button',{name:'Arsip (1)',exact:true}).click();
 await page.getByRole('button',{name:'Live',exact:true}).waitFor();
 await page.locator('[data-ext=wf-run-detail]').click();
 await page.getByRole('button',{name:'Hapus arsip setelah ekspor',exact:true}).waitFor();
 await page.locator('dialog [data-ext=wf-history]').click();
 await page.getByRole('button',{name:'Live',exact:true}).click();
 await page.locator('dialog [data-ext=wf-list]').click();
 await page.locator('[data-ext=wf-jobs]').click();
 await page.getByRole('heading',{name:'Antrean workflow',exact:true}).waitFor();
 await page.getByRole('button',{name:'Arsip (0)',exact:true}).click();await page.getByRole('button',{name:'Kembali ke aktif',exact:true}).waitFor();await page.getByRole('button',{name:'Kembali ke aktif',exact:true}).click();await page.getByRole('button',{name:'Arsip (0)',exact:true}).waitFor();
 await page.locator('dialog [data-ext=wf-list]').click();
 await page.locator('[data-ext=wf-approvals]').click();
 await page.getByRole('heading',{name:'Workflow approvals',exact:true}).waitFor();
 await page.locator('dialog [data-ext=wf-list]').click();
 await page.locator('[data-ext=wf-new]').click();
 assert.equal(await page.locator('#wfeditor input[name=requireApproval]').isChecked(),false);assert.equal(await page.locator('#wfeditor input[name=durableCron]').isChecked(),false);
 await page.locator('#wfeditor input[name=name]').fill('OpenShorts workflow');
 const wfTransfer=await page.evaluateHandle(()=>new DataTransfer());
 await page.locator('[data-wf-kind=source]').dispatchEvent('dragstart',{dataTransfer:wfTransfer});
 await page.locator('[data-wf-drop="0"]').dispatchEvent('drop',{dataTransfer:wfTransfer});
 assert.equal(await page.locator('[data-wf-node]').count(),1);
 assert.equal(await page.locator('.wf-node select').count(),2);
 await page.locator('[data-ext=wf-branch]').click();
 await page.locator('[data-ext=wf-add][data-value=draft]').click();
 const draftId=await page.locator('#wfeditor select[name=graph-entry] option').last().getAttribute('value');
 const condId=await page.locator('#wfeditor select[name=graph-entry] option').first().getAttribute('value');
 await page.locator('#wfeditor select[name="edge-'+condId+'-false"]').selectOption(draftId);
 assert.equal(await page.locator('#wfgraph [data-wf-graph-node]').count(),3);
 const draftNode=page.locator('#wfgraph [data-wf-graph-node="'+draftId+'"]');
 await page.locator('[data-ext=wf-layout]').click();
 await page.locator('[data-ext=wf-select-all]').click();
 assert.equal(await page.locator('#wfgraph [aria-pressed=true]').count(),3);
 const transforms=()=>page.locator('#wfgraph [data-wf-graph-node]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('transform')));
 const beforeMove=await transforms();
 await draftNode.focus();await draftNode.press('ArrowRight');
 assert.ok((await transforms()).every((v,i)=>v!==beforeMove[i]));
 await page.locator('[data-ext=wf-undo]').click();assert.deepEqual(await transforms(),beforeMove);
 await page.locator('[data-ext=wf-select-one]').click();
 assert.equal(await page.locator('#wfgraph [aria-pressed=true]').count(),1);
 await draftNode.focus();await draftNode.press('ArrowRight');
 await page.locator('[data-ext=wf-undo]').click();
 await page.locator('[data-ext=wf-redo]').click();
 await draftNode.focus();await draftNode.press('Enter');
 await page.locator('#wfeditor select[name="v-'+draftId+'"]').selectOption('facebook');
 assert.equal(await page.locator('#wfeditor select[name="edge-'+draftId+'-next"]').count(),1);
 assert.equal(await page.locator('#wfgraph [data-wf-port=next]').count(),2);
 assert.equal(await page.locator('.wf-inspector .wf-node:visible').count(),1);
 await page.locator('#wfeditor input[name=enabled]').check();
 await page.locator('#wfeditor input[name=confirm]').check();
 await page.locator('#wfeditor button[type=submit]').click();
 await page.getByRole('heading',{name:'Visual Workflow Builder',exact:true}).waitFor();
 assert.deepEqual(flows[0].nodes.map(n=>n.kind),['source','draft','draft']);
 assert.ok(flows[0].graph.layout[draftId]);
 assert.equal(flows[0].graph.edges.length,2);assert.equal(flows[0].nodes.length,3);assert.equal(flows[0].nodes.at(-1).platform,'facebook');
 const original=JSON.parse(JSON.stringify(flows[0]));
 await page.locator('[data-ext=wf-duplicate]').click();
 assert.match(await page.locator('#wfeditor input[name=name]').inputValue(),/copy/);
 assert.equal(await page.locator('#wfeditor input[name=enabled]').isChecked(),false);
 assert.equal(await page.locator('#wfeditor select[name=trigger] option[value=media_approved]').count(),1);
 assert.equal(await page.locator('#wfeditor select[name=trigger] option[value=agent_receipt]').count(),1);
 // Extend the existing palette and inspector; never create a duplicate editor.
 for(const [kind,defaultValue] of [['filename','clip'],['duration','60'],['orientation','portrait'],['existing_post','youtube'],['account','youtube:legacy']]){
  await page.locator('[data-ext=wf-add][data-value='+kind+']').click();
  const id=await page.locator('#wfeditor select[name=graph-entry] option').last().getAttribute('value');
  assert.equal(await page.locator('#wfeditor [name="v-'+id+'"]').inputValue(),defaultValue);
 }
 assert.equal(await page.locator('#wfgraph [data-wf-graph-node]').count(),8);
 assert.equal(await page.locator('#wfeditor select option[value="youtube:UC_B"]').count(),1);
 assert.equal(await page.locator('#wfeditor select option[value="instagram:456"]').count(),1);
 assert.equal(await page.locator('#wfeditor select option[value="tiktok:TT_A"]').count(),1);
 assert.equal(await page.locator('.wf-inspector .wf-node:visible').count(),1);
 assert.deepEqual(flows[0],original);
 await page.locator('dialog [data-ext=wf-list]').click();
 await page.locator('[data-ext=wf-duplicate]').click();
 for(const [kind,value] of [['set_metadata','highlight'],['assign_collection','c1'],['apply_preset','preset1'],['suggest_schedule','youtube:legacy'],['request_review',null]]){
  await page.locator('[data-ext=wf-add][data-value='+kind+']').click();
  const id=await page.locator('#wfeditor select[name=graph-entry] option').last().getAttribute('value');
  if(value!==null)assert.equal(await page.locator('#wfeditor [name="v-'+id+'"]').inputValue(),value);
  assert.equal(await page.locator('#wfeditor select[name="edge-'+id+'-next"]').count(),1);
 }
 assert.equal(await page.locator('#wfgraph [data-wf-graph-node]').count(),8);
 assert.equal(await page.locator('.wf-inspector .wf-node:visible').count(),1);
 assert.deepEqual(flows[0],original);
 await page.locator('dialog [data-ext=wf-list]').click();
 await page.locator('[data-ext=wf-import]').click();
 await page.locator('#wfimport textarea').fill(JSON.stringify({schema:1,workflow:original}));
 await page.locator('#wfimport button[type=submit]').click();
 await page.locator('#wfeditor').waitFor();
 assert.equal(await page.locator('#wfeditor input[name=enabled]').isChecked(),false);
 assert.equal(await page.locator('#wfgraph [data-wf-graph-node]').count(),3);
 assert.deepEqual(flows[0],original);
 await page.locator('dialog [data-ext=wf-list]').click();
 await page.locator('[data-ext=wf-run]').click();
 await page.locator('#wfrun select[name=mediaId]').selectOption('m1');
 await page.locator('#wfrun input[name=confirm]').check();
 await page.locator('#wfrun button[type=submit]').click();
 await page.getByText('would_create',{exact:true}).waitFor();
 await page.locator('dialog [data-close]').first().click();
 await page.locator('.sidebar [data-go=workers]').click();
 await page.locator('[data-ext=agent-list]').click();
 await page.getByRole('heading',{name:'OpenShorts Windows Agents',exact:true}).waitFor();
 await page.locator('[data-ext=agent-new]').click();
 await page.locator('#agentform input[name=workerId]').fill('openshorts-win-01');
 await page.locator('#agentform input[name=label]').fill('OpenShorts Windows');
 await page.locator('#agentform input[name=confirm]').check();
 assert.equal(await page.locator('#agentform').evaluate(f=>f.checkValidity()),true);
 await page.locator('#agentform button[type=submit]').click();
 await page.getByRole('heading',{name:'Token agent — tampil sekali',exact:true}).waitFor();
 assert.equal(await page.locator('dialog input[readonly]').inputValue(),'pfa_mock_secret');
 await page.locator('dialog [data-ext=agent-list]').click();
 await page.getByRole('heading',{name:'OpenShorts Windows Agents',exact:true}).waitFor();
 await page.getByText('Belum melapor',{exact:false}).waitFor();
 assert.equal(await page.locator('.agent-card').count(),1);
 assert.match(await page.locator('.agent-card').innerText(),/Transfer review 0/);
 assert.equal(await page.locator('dialog input[value=pfa_mock_secret]').count(),0);
 // Simulate the next real heartbeat, not a report at enrollment.
 agentRows[0].report={at:Math.floor(Date.now()/1000),state:'degraded',version:'0.7.5',ffprobe:true,counts:{transfer_review:2},progress:{active:1,confirmedBytes:5000000,totalBytes:10000000}};
 await page.locator('dialog [data-ext=agent-list]').click();
 await page.locator('.agent-card').getByText('degraded',{exact:false}).waitFor();
 assert.match(await page.locator('.agent-card').innerText(),/Transfer review 2/);
 assert.match(await page.locator('.agent-card').innerText(),/5.0 MB \/ 10.0 MB terkonfirmasi · 50% · 1 aktif/);
 assert.match(await page.locator('.agent-card').innerText(),/OpenShorts Windows/);
 assert.equal(await page.locator('.agent-card').count(),1);
 assert.equal(await page.getByText('Belum melapor',{exact:false}).count(),0);
 assert.equal(await page.locator('dialog input[value=pfa_mock_secret]').count(),0);
 await page.locator('dialog [data-close]').first().click();
 // Edit scratch acceptance: local/cloud autosave, reload, conflict and explicit apply.
 await page.locator('.sidebar [data-go=queue]').click();
 await page.locator('[data-post="p2"]').first().click();
 await page.locator('dialog [data-edit="p2"]').click();
 await page.locator('#compose input[name=title]').fill('Edit workspace title');
 await page.locator('#mode').selectOption('draft');
 await page.locator('[data-ext=cloud-save]').click();
 await page.waitForFunction(()=>document.querySelector('#cloud-save-status')?.textContent==='Tersimpan di cloud · r1');
 const edit=[...clouds.values()].find(c=>c.snapshot.postId==='p2');assert.ok(edit);
 assert.equal(edit.snapshot.base.title,'Meta Clip');assert.equal(ig.title,'Meta Clip');
 assert.equal(edit.snapshot.base.caption,'caption');
 await page.locator('#compose textarea[name=caption]').fill('Edit scratch caption');
 await page.waitForFunction(()=>document.querySelector('#cloud-save-status')?.textContent==='Tersimpan di cloud · r2');
 assert.equal(clouds.get(edit.id).snapshot.caption,'Edit scratch caption');assert.equal(submitted.length,1);
 await page.reload();await page.locator('#compose input[name=title]').waitFor();
 assert.equal(await page.locator('#compose input[name=title]').inputValue(),'Edit workspace title');
 assert.equal(await page.locator('#compose textarea[name=caption]').inputValue(),'Edit scratch caption');
 assert.equal(await page.locator('#compose input[name=rights]').isChecked(),false);
 ig.caption='Changed externally';
 await page.locator('#compose input[name=rights]').check();
 await page.locator('#compose button[type=submit]').click();
 await page.getByText('Post telah berubah. Buka ulang post.',{exact:true}).waitFor();
 assert.equal(submitted.length,1);
 ig.caption='caption';
 await page.locator('#compose button[type=submit]').click();
 await page.locator('.sidebar [data-go=queue][aria-current=page]').waitFor();
 assert.equal(submitted.length,2);assert.equal(submitted[1].id,'p2');assert.deepEqual(submitted[1].expected,edit.snapshot.base);
 assert.equal(submitted[1].caption,'Edit scratch caption');
 assert.equal(await page.evaluate(()=>Number.isNaN(composerDue('2027-03-14T02:30'))),true);
 assert.equal(await page.evaluate(()=>Number.isNaN(composerDue('2027-11-07T01:30'))),true);
 assert.equal(await page.evaluate(()=>composerDue('2027-03-14T03:30')),Date.parse('2027-03-14T10:30:00Z'));
 await page.locator('.sidebar [data-go=settings]').click();
 await page.getByRole('button',{name:'Ubah preferensi',exact:true}).click();
 await page.locator('#studioform input[name=timezone]').fill('America/New_York');
 page.once('dialog',d=>d.accept());
 await page.locator('#studioform button[type=submit]').click();
 await page.getByText('Zona waktu workspace: America/New_York',{exact:false}).waitFor();
 assert.equal(workspacePrefs.timezone,'America/New_York');
 await page.locator('.sidebar [data-go=calendar]').click();
 await page.getByText('Kapasitas global America/New_York',{exact:false}).waitFor();
 assert.equal(await page.locator('.planner-cell .capacity-full').count(),42);
 await page.setViewportSize({width:390,height:844});await page.locator('.sidebar [data-go=dashboard]').click();await page.getByRole('heading',{name:'Command Center',exact:true}).waitFor();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2),'mobile dashboard overflow');
 assert.deepEqual(errors,[]);
 }finally{await browser.close()}
});
