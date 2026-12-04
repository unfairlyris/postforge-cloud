import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {analyticsRoute,analyticsSummary} from '../src/analytics.js';
import {dailySeries,comparePeriods,rankKnownClips,csvCell,snapshotCsv,rankSocialClips} from '../src/analytics-insights.js';
const migrate=(db,n)=>db.exec(readFileSync(new URL('../migrations/'+n+'.sql',import.meta.url),'utf8'));
function fixture(){
 const db=new DatabaseSync(':memory:');migrate(db,'0001_init');migrate(db,'0008_analytics_snapshots');
 let network=0;const e={PF_FETCH:async()=>{network++;throw Error('Unexpected provider fetch')}};
 const x={one:async(e,q,...a)=>db.prepare(q).get(...a)||null,all:async(e,q,...a)=>db.prepare(q).all(...a),now:()=>2000000000,body:r=>r.json(),error:(msg,status=400)=>Object.assign(new Error(msg),{status}),accountList:async()=>[{accountId:'legacy',connected:true}],run:async(e,q,...a)=>({meta:{changes:Number(db.prepare(q).run(...a).changes)}}),unseal:async(e,v)=>JSON.parse(v),id:()=>crypto.randomUUID()};
 const call=(suffix='',body)=>{const u=new URL('https://postforge.test/api/studio/analytics'+suffix);return analyticsRoute(new Request(u,body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),e,x,u)};
 return {db,call,e,network:()=>network};
}
test('analytics v9 upgrade preserves snapshots and tombstones, isolates disconnect by platform',()=>{
 const {db}=fixture();const insert=(id,platform,account,reason=null)=>db.prepare("INSERT INTO analytics_snapshots(id,platform,account_id,channel_id,scope,remote_id,created,state,data_json,reason) VALUES(?,?,?,'channel','lifetime','remote',123,?,?,?)").run(id,platform,account,reason?'failed':'ready',reason?null:'{}',reason);
 insert('old','youtube','123');insert('tomb','youtube','legacy','disconnected');
 const before=db.prepare('SELECT * FROM analytics_snapshots ORDER BY id').all();
 migrate(db,'0009_analytics_platforms');
 assert.deepEqual(db.prepare('SELECT * FROM analytics_snapshots ORDER BY id').all(),before);
 for(const p of ['facebook','instagram','tiktok'])insert(p,p,'123');
 for(const k of ['youtube:123','meta:facebook:123','meta:instagram:123','tiktok:123','youtube'])db.prepare('INSERT INTO oauth VALUES(?,?)').run(k,'sealed');
 db.prepare('DELETE FROM oauth WHERE key=?').run('meta:facebook:123');
 assert.equal(db.prepare("SELECT reason FROM analytics_snapshots WHERE id='facebook'").get().reason,'disconnected');
 assert.equal(db.prepare("SELECT data_json FROM analytics_snapshots WHERE id='facebook'").get().data_json,null);
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM analytics_snapshots WHERE state='ready'").get().n,3);
 db.prepare('DELETE FROM oauth WHERE key=?').run('youtube:123');
 assert.equal(db.prepare("SELECT reason FROM analytics_snapshots WHERE id='old'").get().reason,'disconnected');
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM analytics_snapshots WHERE state='ready'").get().n,2);
 assert.throws(()=>insert('invalid','unknown','123'));
 db.close();
});
test('analytics capabilities and unsupported platform are fail-closed without provider calls on old and new schema',async()=>{
 const {db,call,network}=fixture();
 db.prepare('INSERT INTO settings VALUES(?,?)').run('studio:meta-account:instagram:123',JSON.stringify({platform:'instagram',id:'123',title:'Fixture',verifiedAt:1}));
 db.prepare('INSERT INTO oauth VALUES(?,?)').run('meta:instagram:123','never expose this token');
 let v=await call();assert.equal(v.ready,true);assert.equal(v.multiPlatformReady,false);
 assert.equal(v.platforms.find(p=>p.id==='instagram').accounts[0].connected,true);
 assert.equal(v.platforms.find(p=>p.id==='instagram').scopesVerified,false);
 assert.doesNotMatch(JSON.stringify(v),/never expose/);
 for(const platform of ['instagram','facebook','tiktok','wrong']){
  const status=platform==='wrong'?400:503;
  await assert.rejects(call('',{platform,confirm:true}),e=>e.status===status);
  await assert.rejects(call('/history?platform='+platform),e=>e.status===status);
 }
 migrate(db,'0009_analytics_platforms');v=await call();assert.equal(v.multiPlatformReady,true);
 db.prepare("INSERT INTO oauth VALUES('youtube','sealed')").run();
 db.prepare("INSERT INTO analytics_snapshots(id,platform,account_id,scope,created,state,data_json) VALUES('foreign','instagram','legacy','lifetime',2000000000,'ready','{}')").run();
 assert.equal((await call('/history')).rows.length,0);
 await assert.rejects(call('/detail?id=foreign'),e=>e.status===404);
 assert.equal(network(),0);db.close();
});

test('Facebook Reel refresh uses shared accounting, local evidence and verified Page ownership',async()=>{
 const {db,call,e}=fixture(),now=2000000000;
 Object.assign(e,{ENABLE_FACEBOOK_ANALYTICS:'1',META_APP_ID:'99',META_APP_SECRET:'fixture',META_LOGIN_CONFIG_ID:'fixture',META_GRAPH_VERSION:'v27.0'});
 const payload={platform:'facebook',accountId:'123',scope:'video',remoteId:'456',confirm:true};
 await assert.rejects(call('',payload),err=>err.status===503);
 migrate(db,'0009_analytics_platforms');migrate(db,'0010_analytics_meta_reconnect');
 const setting=(k,v)=>db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(k,typeof v==='string'?v:JSON.stringify(v));
 setting('studio:meta-account:facebook:123',{platform:'facebook',id:'123',pageId:'123',title:'Page',analysisTask:true});
 db.prepare('INSERT INTO oauth VALUES(?,?)').run('meta:facebook:123',JSON.stringify({id:'123',pageId:'123',token:'fixture-token'}));
 db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES('m','m.mp4',100,'approved',?,'browser')").run(now);
 db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,remote_id,updated) VALUES('p','m','facebook','Clip','','public',?,'published','456',?)").run(now,now);
 setting('studio:meta-target:p','facebook:123');
 await assert.rejects(call('',payload),err=>err.status===409);
 setting('studio:remote:p',{remoteId:'456',accountId:'123',state:'published'});
 let calls=0,wrongOwner=false,wrongScope=false;
 e.PF_FETCH=async(url,opts)=>{
  calls++;const u=new URL(url);assert.equal(u.hostname,'graph.facebook.com');assert.equal(opts.redirect,'error');assert.equal(opts.method,undefined);
  if(u.pathname.endsWith('/debug_token'))return Response.json({data:{is_valid:true,app_id:'99',profile_id:'123',scopes:wrongScope?[]:['read_insights','pages_manage_engagement','pages_read_engagement']}});
  if(u.pathname.endsWith('/me'))return Response.json({id:'123'});
  if(u.pathname.endsWith('/456'))return Response.json({id:'456',from:{id:wrongOwner?'999':'123'},status:{publishing_phase:{publish_status:'published'}}});
  if(u.pathname.endsWith('/456/video_insights'))return Response.json({data:[{name:'blue_reels_play_count',period:'lifetime',values:[{value:0}]}]});
  throw Error('unexpected path');
 };
 assert.equal((await call('/videos?platform=facebook&accountId=123')).rows[0].remote_id,'456');
 await assert.rejects(call('',{...payload,confirm:false}),err=>err.status===400);
 assert.equal(calls,0);
 const snap=await call('',payload);assert.equal(snap.platform,'facebook');assert.equal(snap.data.metrics[0].value,'0');assert.equal(snap.data.metrics[1].value,null);assert.equal(snap.data.status,'partial');assert.equal(calls,4);
 assert.equal((await call('',payload)).cached,true);assert.equal(calls,4);
 assert.equal((await call('/history?platform=facebook&accountId=123')).rows.length,1);
 await assert.rejects(call('/detail?id='+snap.id),err=>err.status===404);
 await assert.rejects(call('/detail?platform=facebook&id='+snap.id+'&accountId=999'),err=>err.status===404);
 db.prepare("UPDATE oauth SET value=? WHERE key='meta:facebook:123'").run(JSON.stringify({id:'123',pageId:'123',token:'new-token'}));
 await assert.rejects(call('/detail?platform=facebook&id='+snap.id),err=>err.status===404);
 await assert.rejects(call('',payload),err=>err.status===429);
 db.prepare('UPDATE analytics_snapshots SET created=?').run(now-61);
 wrongOwner=true;await assert.rejects(call('',payload),err=>err.status===409);assert.equal(calls,7);
 db.prepare('UPDATE analytics_snapshots SET created=?').run(now-61);
 wrongOwner=false;wrongScope=true;await assert.rejects(call('',payload),err=>err.status===409);assert.equal(calls,8);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM analytics_snapshots WHERE state='ready'").get().n,0);
 db.close();
});

test('TikTok analytics verifies exact public int64 ID against completed receipt and scoped account',async()=>{
 const {db,call,e}=fixture(),now=2000000000,id='7361234567890123456';
 Object.assign(e,{ENABLE_TIKTOK_ANALYTICS:'1',TIKTOK_CLIENT_KEY:'fixture',TIKTOK_CLIENT_SECRET:'fixture'});
 const payload={platform:'tiktok',accountId:'TT_A',scope:'video',postId:'p',remoteId:id,confirm:true};
 await assert.rejects(call('',payload),err=>err.status===503);
 migrate(db,'0009_analytics_platforms');migrate(db,'0011_analytics_tiktok_reconnect');
 const setting=(k,v)=>db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(k,typeof v==='string'?v:JSON.stringify(v));
 setting('studio:tt-account:TT_A',{id:'TT_A',title:'Fixture',analyticsScope:true,expiresAt:now+3600});
 const token={id:'TT_A',token:'fixture-token',exp:now+3600,analyticsScope:false};
 const save=()=>db.prepare("INSERT INTO oauth VALUES('tiktok:TT_A',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(token));save();
 db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES('m','m.mp4',100,'approved',?,'browser')").run(now);
 db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,remote_id,updated) VALUES('p','m','tiktok','Clip','','public',?,'published','receipt-1',?)").run(now,now);
 setting('studio:tt-target:p','TT_A');setting('studio:remote:p',{publishId:'receipt-1',accountId:'TT_A',status:'PUBLISH_COMPLETE',state:'published'});
 let calls=0,wrongOwner=false,wrongId=false,wrongVideo=false;
 e.PF_FETCH=async(url,opts)=>{
  calls++;const u=new URL(url);assert.equal(u.hostname,'open.tiktokapis.com');assert.equal(opts.redirect,'error');
  if(u.pathname==='/v2/user/info/')return Response.json({error:{code:'ok'},data:{user:{open_id:wrongOwner?'OTHER':'TT_A'}}});
  if(u.pathname==='/v2/post/publish/status/fetch/'){assert.equal(JSON.parse(opts.body).publish_id,'receipt-1');return new Response('{"error":{"code":"ok"},"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":['+(wrongId?'7361234567890123457':id)+']}}')}
  if(u.pathname==='/v2/video/query/'){assert.deepEqual(JSON.parse(opts.body).filters.video_ids,[id]);return Response.json({error:{code:'ok'},data:{videos:[{id:wrongVideo?'other':id,view_count:0,like_count:5,share_count:2}]}})}
  throw Error('unexpected path');
 };
 await assert.rejects(call('',payload),err=>err.status===409);
 assert.equal(calls,0);token.analyticsScope=true;save();
 const rows=(await call('/videos?platform=tiktok&accountId=TT_A')).rows;assert.equal(rows[0].post_id,'p');assert.equal(rows[0].receipt,undefined);
 await assert.rejects(call('',{...payload,remoteId:'receipt-1'}),err=>err.status===400);assert.equal(calls,0);
 const snap=await call('',payload);assert.equal(snap.remoteId,id);assert.equal(snap.data.metrics[0].value,'0');assert.equal(snap.data.metrics[2].value,null);assert.equal(snap.data.status,'partial');assert.equal(calls,3);assert.equal(snap.data.receiptFingerprint,undefined);assert.equal(snap.insights.socialRank.rows[0].value,'0');
 assert.equal((await call('',payload)).cached,true);assert.equal(calls,3);
 db.prepare("UPDATE posts SET remote_id='receipt-2' WHERE id='p'").run();setting('studio:remote:p',{publishId:'receipt-2',accountId:'TT_A',status:'PUBLISH_COMPLETE',state:'published'});
 assert.equal((await call('/detail?platform=tiktok&id='+snap.id)).insights.socialRank.rankedSize,0);await assert.rejects(call('',payload),err=>err.status===429);assert.equal(calls,3);
 db.prepare("UPDATE posts SET remote_id='receipt-1' WHERE id='p'").run();setting('studio:remote:p',{publishId:'receipt-1',accountId:'TT_A',status:'PUBLISH_COMPLETE',state:'published'});
 assert.equal((await call('/history?platform=tiktok&accountId=TT_A')).rows.length,1);
 assert.equal((await call('/detail?platform=tiktok&id='+snap.id+'&accountId=TT_A')).id,snap.id);
 await assert.rejects(call('/detail?platform=tiktok&id='+snap.id+'&accountId=OTHER'),err=>err.status===404);
 token.token='rotated';save();await assert.rejects(call('/detail?platform=tiktok&id='+snap.id),err=>err.status===404);
 await assert.rejects(call('',payload),err=>err.status===429);
 const age=()=>db.prepare('UPDATE analytics_snapshots SET created=?').run(now-61);
 age();wrongOwner=true;await assert.rejects(call('',payload),err=>err.status===409);assert.equal(calls,4);
 age();wrongOwner=false;wrongId=true;await assert.rejects(call('',payload),err=>err.status===409);assert.equal(calls,6);
 age();wrongId=false;wrongVideo=true;await assert.rejects(call('',payload),err=>err.status===409);assert.equal(calls,9);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM analytics_snapshots WHERE state='ready'").get().n,0);db.close();
});

const dailyFixture=(start,values,overrides={})=>{
 const startMs=Date.parse(start+'T00:00:00Z'),stamp=i=>new Date(startMs+i*86400000).toISOString().slice(0,10),days=values.length;
 return {id:'daily',platform:'youtube',accountId:'legacy',channelId:'UC_A',scope:'channel',remoteId:'',startDate:stamp(0),endDate:stamp(days-1),fetchedAt:2000000000,state:'ready',data:{source:'youtube_analytics',timezone:'America/Los_Angeles',status:values.includes(null)?'partial':'complete',columns:['day','views','estimatedMinutesWatched','averageViewDuration','averageViewPercentage','subscribersGained'],rows:values.map((n,i)=>[stamp(i),n,n,15,50,0])},...overrides};
};
test('insights compare only complete equivalent metrics; zero and null distinct; no sum of averages',()=>{
 const s=dailyFixture('2026-11-08',[0,null,12,3,0,1,2]),p=dailyFixture('2026-11-01',[0,0,0,0,0,0,0]);
 const series=dailySeries(s);assert.equal(series.metrics[0].coverage,6);assert.equal(series.metrics[0].observedTotal,18);assert.equal(series.metrics[2].observedTotal,null);
 let c=comparePeriods(s,p);assert.equal(c.metrics[0].delta,null);assert.equal(c.metrics[2].reason,'non_additive');assert.equal(c.metrics[4].delta,0);assert.equal(c.metrics[4].percent,null);
 const full=dailyFixture('2026-11-08',[0,1,12,3,0,1,2]);
 c=comparePeriods(full,p);assert.equal(c.metrics[0].delta,19);assert.equal(c.metrics[0].percent,null);assert.equal(c.metrics[0].reason,'baseline_zero');
 const earlier=dailyFixture('2026-11-01',[1,1,1,1,1,1,1]);assert.equal(comparePeriods(full,earlier).metrics[0].prior,7);
 for(const other of [{...p,accountId:'other'},{...p,channelId:'UC_B'},{...p,scope:'video',remoteId:'v'},{...p,startDate:'2026-11-02'},{...p,data:{...p.data,timezone:'UTC'}}])assert.equal(comparePeriods(full,other).status,'unavailable');
 assert.equal(dailySeries({...s,data:{...s.data,rows:s.data.rows.slice(1)}}),null);
});
test('rank verified known videos with exact integer ordering; CSV injection and null protected',()=>{
 const snapshot={id:'life',platform:'youtube',accountId:'legacy',channelId:'UC_A',scope:'lifetime',remoteId:'',startDate:'',endDate:'',fetchedAt:2000000000,state:'ready',data:{source:'youtube_data_api',status:'partial',channel:{title:'  =HYPERLINK("x")',views:'0',subscribers:null},videos:[{id:'a',postId:'p1',title:'=2+2',status:'available',views:'9007199254740992',likes:'0',comments:null},{id:'b',postId:'p2',title:'B',status:'available',views:'9007199254740993'},{id:'c',postId:'p3',title:'C',status:'available',views:'9999999999999999'},{id:'d',postId:'p4',status:'unavailable',views:'42'}]}};
 const rank=rankKnownClips(snapshot,[{remote_id:'a',post_id:'p1'},{remote_id:'b',post_id:'p2'},{remote_id:'c',post_id:'OTHER'},{remote_id:'d',post_id:'p4'}]);
 assert.deepEqual(rank.rows.map(r=>r.id),['b','a']);assert.equal(rank.rankedSize,2);assert.equal(rank.sampleSize,4);
 for(const v of ['=2+2',' +2','-2','@SUM(1)','\ttext','\rtext',' \t=1'])assert.ok(csvCell(v).startsWith('"\''));
 assert.equal(csvCell('x,"y"'),'"x,""y"""');assert.equal(csvCell(null),'""');assert.equal(csvCell(0),'"0"');
 const csv=snapshotCsv(snapshot);assert.match(csv,/"value_status"/);assert.match(csv,/"0","available"/);assert.match(csv,/"","missing"/);assert.ok(csv.includes('"\'=2+2"'));assert.ok(csv.includes('"\'  =HYPERLINK(""x"")"'));
 assert.equal(snapshotCsv({...snapshot,platform:'facebook'}),null);
});
test('local detail comparison/export and dashboard summary are account scoped, expire and never fetch provider',async()=>{
 const {db,call,e,network}=fixture(),now=2000000000;
 const x={one:async(e,q,...a)=>db.prepare(q).get(...a)||null,now:()=>now};
 assert.equal(await analyticsSummary(e,x),null);
 db.prepare("INSERT INTO oauth VALUES('youtube','sealed')").run();
 const insert=(s,id,created=now-100)=>db.prepare("INSERT INTO analytics_snapshots(id,platform,account_id,channel_id,scope,remote_id,start_date,end_date,created,fetched_at,state,data_json) VALUES(?,?,?,?,?,?,?,?,?,?,'ready',?)").run(id,s.platform,s.accountId,s.channelId,s.scope,s.remoteId,s.startDate,s.endDate,created,created,JSON.stringify(s.data));
 const s=dailyFixture('2026-11-08',[0,1,2,3,4,5,6]),p=dailyFixture('2026-11-01',[0,0,0,0,0,0,0]);
 insert(s,'current',now-100);insert(p,'prior',now-200);insert({...p,channelId:'other'},'wrong',now-150);
 const detail=await call('/detail?accountId=legacy&id=current');assert.equal(detail.insights.comparison.metrics[0].delta,21);assert.equal(detail.insights.series.metrics[0].coverage,7);
 const v=await call('/export?accountId=legacy&id=current');assert.equal(v.filename,'postforge-analytics-current.csv');assert.match(v.csv,/"2026-11-08"/);assert.equal(v.csv.trimEnd().split('\r\n').length,36);
 await assert.rejects(call('/export?accountId=other&id=current'),err=>err.status===404);
 assert.equal((await analyticsSummary(e,x)).id,'current');
 db.prepare("UPDATE analytics_snapshots SET created=?").run(now-31*86400);
 assert.equal(await analyticsSummary(e,x),null);await assert.rejects(call('/export?accountId=legacy&id=current'),err=>err.status===404);
 db.prepare("UPDATE analytics_snapshots SET created=?").run(now-100);
 db.prepare("DELETE FROM oauth WHERE key='youtube'").run();assert.equal(await analyticsSummary(e,x),null);await assert.rejects(call('/export?accountId=legacy&id=current'),err=>err.status===404);
 assert.equal(network(),0);db.close();
});

test('social rank uses source-specific lifetime observations, exact integers, current target and missing values',()=>{
 const base={platform:'facebook',accountId:'123',channelId:'123',scope:'video',startDate:'',endDate:'',fetchedAt:2000000000,state:'ready'};
 const item=(id,post,value,extra={})=>({...base,remoteId:id,data:{postId:post,source:'facebook_video_insights',aggregation:'lifetime',status:'partial',metrics:[{id:'fb_reels_total_plays',unit:'count',value}]},...extra});
 const known=['1','2','3','4','5'].map(id=>({remote_id:id,post_id:'p'+id}));
 const rows=[item('1','p1','9007199254740992'),item('2','p2','9007199254740993'),item('3','p3','0'),item('4','p4',null),item('5','bad','9999999999999999'),item('6','p1','999',{accountId:'other'}),item('7','p1','999',{platform:'tiktok'})];
 const rank=rankSocialClips(base,rows,known);assert.deepEqual(rank.rows.map(r=>r.id),['2','1','3']);assert.equal(rank.sampleSize,4);assert.equal(rank.unavailable,1);assert.equal(rank.unverified,1);
 const tt={...base,platform:'tiktok'};const video={...tt,remoteId:'777',data:{source:'tiktok_display_api',postId:'p1',aggregation:'lifetime',status:'complete',receiptFingerprint:'a',metrics:[{id:'view_count',unit:'count',value:'8'}]}};
 assert.equal(rankSocialClips(tt,[video],[{post_id:'p1',receiptFingerprint:'a'}]).rankedSize,1);
 assert.equal(rankSocialClips(tt,[video],[{post_id:'p1',receiptFingerprint:'b'}]).rankedSize,0);
 assert.equal(rankSocialClips(tt,[{...video,data:{...video.data,receiptFingerprint:undefined}}],[{post_id:'p1',receiptFingerprint:'a'}]).rankedSize,0);
});
