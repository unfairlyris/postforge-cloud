import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {analyticsRoute} from '../src/analytics.js';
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
 const snap=await call('',payload);assert.equal(snap.remoteId,id);assert.equal(snap.data.metrics[0].value,'0');assert.equal(snap.data.metrics[2].value,null);assert.equal(snap.data.status,'partial');assert.equal(calls,3);
 assert.equal((await call('',payload)).cached,true);assert.equal(calls,3);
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
