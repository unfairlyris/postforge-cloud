import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker,{range,validateSchedule} from '../src/index.js';
import {workflowJobTick,workflowTick,workflowEventTick} from '../src/workflows.js';
const origin='https://postforge-test.workers.dev',team='test.cloudflareaccess.com';
const base64=x=>Buffer.from(x).toString('base64url');
const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'test-key'};
const secret=base64(crypto.getRandomValues(new Uint8Array(32)));
const hmac=await crypto.subtle.importKey('raw',Buffer.from(secret,'base64url'),{name:'HMAC',hash:'SHA-256'},false,['sign']);
async function token(claims={}){let p=base64(JSON.stringify({kind:'session',sub:'google-123',email:'owner@example.com',exp:Math.floor(Date.now()/1000)+3600,...claims}));return p+'.'+base64(await crypto.subtle.sign('HMAC',hmac,new TextEncoder().encode(p)));}
let loginClaims={};let loginNonce='';
async function googleID(){let t=Math.floor(Date.now()/1000),p=base64(JSON.stringify({alg:'RS256',kid:'test-key'}))+'.'+base64(JSON.stringify({iss:'https://accounts.google.com',aud:'login-mock',email:'owner@example.com',email_verified:true,sub:'google-123',exp:t+3600,iat:t,nonce:loginNonce,...loginClaims}));return p+'.'+base64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(p)));}
function setup(){const db=new DatabaseSync(':memory:');db.exec(readFileSync(new URL('../migrations/0001_init.sql',import.meta.url),'utf8'));db.exec("INSERT INTO settings VALUES('cleanup','1')");const DB={prepare(q){return {bind(...args){return {async run(){const r=db.prepare(q).run(...args);return {meta:{changes:Number(r.changes)}}},async first(){return db.prepare(q).get(...args)||null},async all(){return {results:db.prepare(q).all(...args)}}}}}},async batch(stmts){db.exec('BEGIN');try{const r=[];for(const s of stmts)r.push(await s.run());db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}};const objects=new Map();const MEDIA={async put(k,stream){const b=await new Response(stream).arrayBuffer();objects.set(k,b);return {size:b.byteLength}},async get(k,opt){if(!objects.has(k))return null;let b=objects.get(k),r=opt?.range;if(r)b=b.slice(r.offset,r.offset+r.length);return {body:new Response(b).body,arrayBuffer:async()=>b}},async delete(k){objects.delete(k)}};return {db,objects,e:{DB,MEDIA,ASSETS:{fetch:async()=>new Response('PRIVATE ASSET')},OWNER_EMAIL:'owner@example.com',LOGIN_GOOGLE_CLIENT_ID:'login-mock',LOGIN_GOOGLE_CLIENT_SECRET:'login-secret',SESSION_SECRET:secret,APP_ORIGIN:origin,WORKER_TOKEN:'x'.repeat(48),ENCRYPTION_KEY:base64(crypto.getRandomValues(new Uint8Array(32))),GOOGLE_CLIENT_ID:'mock',GOOGLE_CLIENT_SECRET:'mock',MAX_FILE_BYTES:'80000000',MAX_STORAGE_BYTES:'1000'}};}
const js=(v,status=200,headers={})=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json',...headers}});
const owner=await token();const wrong=await token({email:'stranger@example.com'});const expired=await token({exp:1});const oldFetch=globalThis.fetch;let ytMode='',ytPrivacy='private',ytChannel='UC_mock_channel',remoteChannel='UC_mock_channel',expiredUpload=false,remotePublishAt=null,lastUploadStatus=null;let uploads=0;
globalThis.fetch=async (url,opts={})=>{url=String(url);if(url==='https://www.googleapis.com/oauth2/v3/certs')return js({keys:[jwk]});if(url==='https://oauth2.googleapis.com/token'){if(opts.body.get('client_id')==='login-mock')return js({id_token:await googleID()});return js({access_token:'access',refresh_token:'refresh'});}if(url.startsWith('https://www.googleapis.com/youtube/v3/channels?'))return js({items:[{id:ytChannel,snippet:{title:'Mock channel'}}]});if(url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos?')){lastUploadStatus=JSON.parse(opts.body).status;return js({},200,{location:'https://www.googleapis.com/resumable/test'});}if(url==='https://www.googleapis.com/resumable/test'){if(expiredUpload)return new Response(null,{status:404});if(String(opts.headers['content-range']).startsWith('bytes */'))return new Response(null,{status:308});uploads++;return js({id:'test-video'},201)}if(url.startsWith('https://www.googleapis.com/youtube/v3/videos?'))return js({items:[{snippet:{channelId:remoteChannel},status:{uploadStatus:ytMode||'processed',privacyStatus:ytPrivacy,...(remotePublishAt?{publishAt:remotePublishAt}:{})}}]});throw new Error('Unexpected fetch: '+url);};
async function call(e,path,{method='GET',data,auth=owner,headers={},raw}={}){const h={...headers};if(auth)h.cookie??='__Host-pf_session='+auth;if(method==='POST')h.origin??=origin;if(data!==undefined){h['content-type']='application/json';raw=JSON.stringify(data)}return worker.fetch(new Request(origin+path,{method,headers:h,body:raw}),e);}
const bytes=new Uint8Array(100).fill(7);
async function upload(e,workerAuth=false){return call(e,workerAuth?'/api/v1/worker/upload':'/api/upload',{method:'POST',auth:workerAuth?null:owner,raw:bytes,headers:{'content-length':'100','x-filename':'sample.mp4',...(workerAuth?{'authorization':'Bearer '+e.WORKER_TOKEN,'x-upload-id':'a'.repeat(64)}:{})}})}
const schedule=(mediaId,platforms)=>({mediaId,platforms,title:'Test clip',caption:'Caption',privacy:'private',due:Math.floor(Date.now()/1000),rights:true,madeForKids:false});
async function tick(e){let work;await worker.scheduled({},e,{waitUntil(p){work=p}});await work;}
test('range and schedule validators',()=>{assert.deepEqual(range('bytes=0-19',100),{offset:0,length:20});assert.deepEqual(range('bytes=-10',100),{offset:90,length:10});assert.equal(range('bytes=100-',100),false);assert.throws(()=>validateSchedule({...schedule('id',['youtube']),rights:false}));});
test('default deny, forged session, wrong owner, expiry and origin rejected',async()=>{const {e}=setup();assert.match(await (await call(e,'/',{auth:null})).text(),/Continue with Google/);for(const auth of [null,wrong,expired,owner+'x'])assert.equal((await call(e,'/api/state',{auth})).status,401);assert.equal((await call(e,'/',{auth:owner})).status,200);assert.equal((await call(e,'/api/scheduler',{method:'POST',headers:{origin:'https://evil.example'},data:{paused:false}})).status,403);assert.equal((await call({...e,OWNER_EMAIL:''},'/')).status,503);assert.equal((await call(e,'/api/state',{auth:null,headers:{authorization:'Bearer '+e.WORKER_TOKEN}})).status,401);assert.equal((await call(e,'/style.css',{auth:null})).status,401);assert.equal((await call(e,'/auth/logout',{method:'POST',headers:{origin:'https://evil.example'}})).status,403);assert.match((await call(e,'/auth/logout',{method:'POST'})).headers.get('set-cookie'),/Max-Age=0/);});
test('Google login: PKCE, state, nonce, verified identity, owner-only session',async()=>{const {e}=setup();async function begin(){const r=await call(e,'/auth/google',{auth:null});assert.equal(r.status,303);const u=new URL(r.headers.get('location'));assert.equal(u.searchParams.get('scope'),'openid email');assert.equal(u.searchParams.get('code_challenge_method'),'S256');assert.equal(u.searchParams.get('client_id'),'login-mock');loginNonce=u.searchParams.get('nonce');return {state:u.searchParams.get('state'),cookie:r.headers.get('set-cookie').split(';')[0]};}async function callback(t,state=t.state){return call(e,'/auth/google/callback?code=mock&state='+state,{auth:null,headers:{cookie:t.cookie}});}let t=await begin();assert.equal((await callback(t,'bad')).status,403);assert.equal((await call(e,'/auth/google/callback?code=mock&state='+t.state,{auth:null})).status,403);for(const claims of [{email:'other@gmail.com'},{email_verified:false},{aud:'wrong'},{nonce:'wrong'},{exp:1}]){loginClaims=claims;t=await begin();assert.equal((await callback(t)).status,403);}loginClaims={};t=await begin();let r=await callback(t);assert.equal(r.status,303);const cookies=r.headers.getSetCookie();const session=cookies.find(c=>c.startsWith('__Host-pf_session='));assert.match(session,/Secure; HttpOnly; SameSite=Lax/);assert.equal((await call(e,'/api/state',{auth:null,headers:{cookie:session.split(';')[0]}})).status,200);});
test('worker upload, dedup, preview, quota, review, manual queue and cleanup',async()=>{const {e,db,objects}=setup();assert.equal((await upload({...e,MEDIA:undefined})).status,503);let r=await upload(e,true);assert.equal(r.status,201);let m=await r.json();assert.equal((await (await upload(e,true)).json()).id,m.id);assert.equal(objects.size,1);assert.equal((await call(e,'/api/media/'+m.id,{auth:null})).status,401);r=await call(e,'/api/media/'+m.id,{headers:{range:'bytes=5-14'}});assert.equal(r.status,206);assert.equal((await r.arrayBuffer()).byteLength,10);assert.equal((await upload({...e,MAX_STORAGE_BYTES:'100'})).status,409);assert.equal((await call(e,'/api/schedule',{method:'POST',data:schedule(m.id,['tiktok'])})).status,409);assert.equal((await call(e,'/api/review',{method:'POST',data:{id:m.id,state:'approved'}})).status,200);assert.equal((await call(e,'/api/schedule',{method:'POST',data:schedule(m.id,['tiktok','facebook'])})).status,200);assert.equal((await call(e,'/api/schedule',{method:'POST',data:schedule(m.id,['tiktok'])})).status,409);const [a,b]=db.prepare('SELECT * FROM posts ORDER BY platform').all();assert.equal((await call(e,'/api/delete',{method:'POST',data:{id:m.id,confirm:true}})).status,409);await call(e,'/api/scheduler',{method:'POST',data:{paused:false}});await call(e,'/api/post/action',{method:'POST',data:{id:a.id,action:'confirm',confirm:true}});await tick(e);assert.equal(objects.size,1);await call(e,'/api/post/action',{method:'POST',data:{id:b.id,action:'confirm',confirm:true}});await tick(e);assert.equal(objects.size,0);assert.equal(db.prepare('SELECT state FROM media WHERE id=?').get(m.id).state,'deleted');assert.equal(db.prepare('SELECT COUNT(*) AS n FROM posts').get().n,2);});
test('YouTube OAuth, PKCE, encrypted token, scheduler, processing and cleanup (mocked)',async()=>{const {e,db,objects}=setup();let r=await call(e,'/api/oauth/start',{method:'POST',data:{}});assert.equal(r.status,200);let url=new URL((await r.json()).url);assert.equal(url.searchParams.get('code_challenge_method'),'S256');const s=url.searchParams.get('state');r=await call(e,'/api/oauth/callback?code=mock&state=bad');assert.equal(r.status,403);r=await call(e,'/api/oauth/callback?code=mock&state='+s);assert.equal(r.status,303);assert.equal((await call(e,'/api/oauth/callback?code=mock&state='+s)).status,403);assert.ok(!db.prepare("SELECT value FROM oauth WHERE key='youtube'").get().value.includes('refresh'));let m=await (await upload(e)).json();await call(e,'/api/review',{method:'POST',data:{id:m.id,state:'approved'}});assert.equal((await call(e,'/api/schedule',{method:'POST',data:schedule(m.id,['youtube'])})).status,200);await tick(e);assert.equal(uploads,0);await call(e,'/api/scheduler',{method:'POST',data:{paused:false}});await tick(e);assert.equal(uploads,1);assert.equal(db.prepare('SELECT state FROM posts').get().state,'processing');assert.equal(objects.size,1);db.exec('UPDATE posts SET next_try=0');ytMode='uploaded';await tick(e);assert.equal(objects.size,1);db.exec('UPDATE posts SET next_try=0');ytMode='processed';await tick(e);assert.equal(db.prepare('SELECT state FROM posts').get().state,'published');assert.equal(objects.size,0);assert.equal(uploads,1);});
test.after(()=>{globalThis.fetch=oldFetch});

test('owner drafts: access control, create, update, duplicate, cancel, scheduler guard',async()=>{
 const {e,db}=setup();
 const media=(await (await upload(e)).json()).id;
 await call(e,'/api/review',{method:'POST',data:{id:media,state:'approved'}});
 const d={...schedule(media,['youtube']),action:'save',mode:'draft',due:Math.floor(Date.now()/1000)};
 assert.equal((await call(e,'/api/draft',{method:'POST',auth:null,data:d})).status,401);
 assert.equal((await call(e,'/api/draft',{method:'POST',headers:{origin:'https://evil.example'},data:d})).status,403);
 assert.equal((await call(e,'/api/draft',{method:'POST',data:d})).status,200);
 const p=db.prepare("SELECT * FROM posts WHERE media_id=?").get(media);
 assert.equal(p.state,'draft');
 assert.equal((await call(e,'/api/draft',{method:'POST',data:d})).status,409);
 assert.equal((await call(e,'/api/draft',{method:'POST',data:{...d,id:p.id,title:'Edited'}})).status,200);
 assert.equal(db.prepare('SELECT title FROM posts WHERE id=?').get(p.id).title,'Edited');
 assert.equal((await call(e,'/api/draft',{method:'POST',data:{...d,id:p.id,mode:'now'}})).status,409);
 assert.equal((await call(e,'/api/draft',{method:'POST',data:{action:'cancel',id:p.id}})).status,200);
 assert.equal(db.prepare('SELECT state FROM posts WHERE id=?').get(p.id).state,'cancelled');
});

test('studio records, machine key read scope and heartbeat authentication',async()=>{
 const {e,db}=setup();
 const data={kind:'idea',action:'save',title:'Clip idea',notes:'Test'};
 assert.equal((await call(e,'/api/studio',{method:'POST',auth:null,data})).status,401);
 assert.equal((await call(e,'/api/studio',{method:'POST',data})).status,200);
 let v=await (await call(e,'/api/studio')).json();assert.equal(v.ideas[0].title,'Clip idea');
 const k=await (await call(e,'/api/studio',{method:'POST',data:{kind:'key',action:'save',label:'Test',scopes:['posts:read']}})).json();assert.match(k.token,/^pf_/);
 assert.ok(!db.prepare("SELECT value FROM settings WHERE key=?").get('studio:key:'+k.id).value.includes(k.token));
 v=await (await call(e,'/api/studio')).json();assert.equal(v.keys[0].digest,undefined);
 assert.equal((await call(e,'/api/v1/posts',{auth:null,headers:{authorization:'Bearer '+k.token}})).status,200);
 assert.equal((await call(e,'/api/draft',{method:'POST',auth:null,headers:{authorization:'Bearer '+k.token},data:{}})).status,401);
 assert.equal((await call(e,'/api/v1/worker/heartbeat',{method:'POST',auth:null,data:{id:'pc'}})).status,401);
 assert.equal((await call(e,'/api/v1/worker/heartbeat',{method:'POST',auth:null,headers:{authorization:'Bearer '+e.WORKER_TOKEN},data:{id:'pc',progress:42}})).status,200);
 v=await (await call(e,'/api/studio')).json();assert.equal(v.workers[0].progress,42);
 await call(e,'/api/studio',{method:'POST',data:{kind:'key',action:'delete',id:k.id}});
 assert.equal((await call(e,'/api/v1/posts',{auth:null,headers:{authorization:'Bearer '+k.token}})).status,401);
 assert.equal((await call(e,'/api/studio',{method:'POST',data:{kind:'prefs',action:'save',timezone:'Asia/Jakarta',dailyTarget:3,cleanup:false}})).status,200);
 assert.equal(db.prepare("SELECT value FROM settings WHERE key='cleanup'").get().value,'0');
});

test('per-platform caption and title overrides',async()=>{
 const {e,db}=setup();const media=(await (await upload(e)).json()).id;
 await call(e,'/api/review',{method:'POST',data:{id:media,state:'approved'}});
 const d={...schedule(media,['youtube','tiktok']),action:'save',mode:'draft',overrides:{youtube:{title:'YT title',caption:'YT caption'},tiktok:{title:'TT title',caption:'TT caption'}}};
 assert.equal((await call(e,'/api/draft',{method:'POST',data:d})).status,200);
 assert.equal(db.prepare("SELECT title FROM posts WHERE platform='youtube'").get().title,'YT title');
 assert.equal(db.prepare("SELECT caption FROM posts WHERE platform='tiktok'").get().caption,'TT caption');
 const rows=db.prepare("SELECT id,platform FROM posts").all(),now=Math.floor(Date.now()/1000),due=now+86400;
 const edit={...schedule(media,['tiktok']),action:'save',mode:'schedule',id:rows.find(r=>r.platform==='tiktok').id,due,overrides:{tiktok:{privacy:'public',due:due+3600}}};
 assert.equal((await call(e,'/api/draft',{method:'POST',data:{...edit,overrides:{tiktok:{privacy:'invalid'}}}})).status,400);
 assert.equal((await call(e,'/api/draft',{method:'POST',data:{...edit,overrides:{tiktok:{due:now-10}}}})).status,400);
 assert.equal((await call(e,'/api/draft',{method:'POST',data:edit})).status,200);
 const actual=db.prepare("SELECT privacy,due,state FROM posts WHERE platform='tiktok'").get();assert.equal(actual.privacy,'public');assert.equal(actual.due,due+3600);assert.equal(actual.state,'manual');
 const media2='override-2';db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(media2,'clip.mp4',100,'approved',now,'worker');
 const multi={...schedule(media2,['instagram','facebook']),action:'save',mode:'schedule',due,overrides:{instagram:{privacy:'public',due:due+7200},facebook:{privacy:'unlisted',due:due+86400}}};
 assert.equal((await call(e,'/api/draft',{method:'POST',data:{...multi,mode:'now'}})).status,400);
 assert.equal((await call(e,'/api/draft',{method:'POST',data:multi})).status,200);
 assert.deepEqual(db.prepare("SELECT platform,privacy,due FROM posts WHERE media_id=? ORDER BY platform").all(media2).map(r=>[r.platform,r.privacy,r.due]),[['facebook','unlisted',due+86400],['instagram','public',due+7200]]);
});

test('command center: aggregate counts, paginated jobs, owner-only read persistence',async()=>{
 const {e,db}=setup();const now=Math.floor(Date.now()/1000);
 db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run('m1','Clip.mp4',100,'approved',now,'browser');
 const insert=db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated) VALUES(?,?,?,?,?,?,?,?,?)");
 // 26 distinct media so the existing unique media/platform index remains valid.
 for(let i=0;i<26;i++){const m='media-'+i;db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(m,'Clip.mp4',1,'approved',now,'browser');insert.run('p'+i,m,'youtube','Upcoming '+i,'','private',now+3600,'scheduled',now);}
 insert.run('failed','m1','youtube','Failed clip','','private',now-60,'review',now);db.prepare("UPDATE posts SET error='Mock failure' WHERE id='failed'").run();
 assert.equal((await call(e,'/api/studio/center',{auth:null})).status,401);
 let r=await call(e,'/api/studio/center');assert.equal(r.status,200);let data=await r.json();
 assert.equal(data.upcoming24,26);assert.equal(data.upcoming7,26);assert.equal(data.media[0].total,27);assert.equal(data.upcoming.length,10);
 const n=data.notifications.find(n=>n.postId==='failed');assert.ok(n);assert.equal(n.read,false);
 assert.equal((await call(e,'/api/studio/notifications',{method:'POST',headers:{origin:'https://evil.example'},data:{ids:[n.id],read:true}})).status,403);
 assert.equal((await call(e,'/api/studio/notifications',{method:'POST',data:{ids:[n.id],read:true}})).status,200);
 data=await (await call(e,'/api/studio/center')).json();assert.equal(data.notifications.find(x=>x.id===n.id).read,true);
 let jobs=await (await call(e,'/api/studio/jobs?status=scheduled&platform=youtube&page=1')).json();assert.equal(jobs.total,26);assert.equal(jobs.rows.length,1);
 jobs=await (await call(e,'/api/studio/jobs?status=review&q=Failed')).json();assert.equal(jobs.total,1);assert.equal(jobs.rows[0].id,'failed');
 assert.equal((await call(e,'/api/studio/jobs?status=bogus')).status,400);
});

test('workspace channel pin blocks wrong-account reconnect and validates real remote privacy',async()=>{
 const {e,db,objects}=setup();async function connect(){const r=await call(e,'/api/oauth/start',{method:'POST',data:{}});const state=new URL((await r.json()).url).searchParams.get('state');return call(e,'/api/oauth/callback?code=mock&state='+state)}
 const previousUploads=uploads;try{ytChannel=remoteChannel='UC_mock_channel';ytPrivacy='private';ytMode='processed';
 assert.equal((await connect()).status,303);
 const old=db.prepare("SELECT value FROM oauth WHERE key='youtube'").get().value;
 ytChannel='UC_other';assert.equal((await connect()).status,409);assert.equal(db.prepare("SELECT value FROM oauth WHERE key='youtube'").get().value,old);ytChannel='UC_mock_channel';
 const m=await (await upload(e)).json();await call(e,'/api/review',{method:'POST',data:{id:m.id,state:'approved'}});
 assert.equal((await call(e,'/api/schedule',{method:'POST',data:{...schedule(m.id,['youtube']),privacy:'public'}})).status,200);
 assert.equal((await call(e,'/api/oauth/disconnect',{method:'POST',data:{}})).status,409);
 await call(e,'/api/scheduler',{method:'POST',data:{paused:false}});await tick(e);assert.equal(uploads,previousUploads+1);
 db.exec('UPDATE posts SET next_try=0');await tick(e);let p=db.prepare('SELECT * FROM posts').get();assert.equal(p.state,'review');assert.match(p.error,/Privasi aktual/);assert.equal(objects.size,1);
 assert.equal((await call(e,'/api/post/reconcile',{method:'POST',data:{id:p.id,remoteId:'test-video',confirm:true}})).status,409);
 ytPrivacy='public';remoteChannel='UC_other';assert.equal((await call(e,'/api/post/reconcile',{method:'POST',data:{id:p.id,remoteId:'test-video',confirm:true}})).status,409);
 remoteChannel='UC_mock_channel';assert.equal((await call(e,'/api/post/reconcile',{method:'POST',data:{id:p.id,remoteId:'test-video',confirm:true}})).status,200);assert.equal(db.prepare('SELECT state FROM posts').get().state,'published');assert.equal(uploads,previousUploads+1);
 const saved=JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get('studio:remote:'+p.id).value);assert.equal(saved.privacy,'public');
 }finally{ytChannel=remoteChannel='UC_mock_channel';ytPrivacy='private';ytMode='processed'}
});
test('expired resumable session stops rather than starting duplicate upload',async()=>{
 const {e,db}=setup();const r=await call(e,'/api/oauth/start',{method:'POST',data:{}});const state=new URL((await r.json()).url).searchParams.get('state');assert.equal((await call(e,'/api/oauth/callback?code=mock&state='+state)).status,303);const m=await(await upload(e)).json();await call(e,'/api/review',{method:'POST',data:{id:m.id,state:'approved'}});await call(e,'/api/schedule',{method:'POST',data:schedule(m.id,['youtube'])});await call(e,'/api/scheduler',{method:'POST',data:{paused:false}});
 const previous=uploads;try{expiredUpload=true;await tick(e);const p=db.prepare('SELECT * FROM posts').get();assert.equal(p.state,'review');assert.match(p.error,/Sesi upload kedaluwarsa/);assert.equal(uploads,previous);assert.equal((await call(e,'/api/post/action',{method:'POST',data:{id:p.id,action:'retry',confirm:true}})).status,409);assert.equal((await call(e,'/api/post/action',{method:'POST',data:{id:p.id,action:'abandon',confirm:true}})).status,200);assert.equal(db.prepare('SELECT state FROM posts').get().state,'cancelled')}finally{expiredUpload=false}
});

test('multiple YouTube accounts keep encrypted tokens and immutable post targets',async()=>{
 const {e,db}=setup();async function connect(mode='legacy',accountId='legacy'){const r=await call(e,'/api/oauth/start',{method:'POST',data:{mode,accountId}});assert.equal(r.status,200);const state=new URL((await r.json()).url).searchParams.get('state');return call(e,'/api/oauth/callback?code=mock&state='+state)}
 const previous=uploads;try{
 ytChannel=remoteChannel='UC_mock_channel';ytPrivacy='private';ytMode='processed';
 assert.equal((await connect()).status,303);const old=db.prepare("SELECT value FROM oauth WHERE key='youtube'").get().value;
 ytChannel='UC_second';assert.equal((await connect('add')).status,303);
 assert.equal(db.prepare("SELECT value FROM oauth WHERE key='youtube'").get().value,old);
 const second=db.prepare("SELECT value FROM oauth WHERE key='youtube:UC_second'").get().value;assert.ok(!second.includes('refresh'));
 assert.equal((await connect('add')).status,409);
 ytChannel='UC_wrong';assert.equal((await connect('reconnect','UC_second')).status,409);assert.equal(db.prepare("SELECT value FROM oauth WHERE key='youtube:UC_second'").get().value,second);
 let data=await(await call(e,'/api/studio')).json();assert.equal(data.accounts.length,2);assert.ok(data.accounts.some(a=>a.accountId==='UC_second'&&a.connected));assert.ok(!JSON.stringify(data.accounts).includes(second));
 const m=await(await upload(e)).json();await call(e,'/api/review',{method:'POST',data:{id:m.id,state:'approved'}});
 const base={...schedule(m.id,['youtube']),accountId:'UC_second',action:'save',mode:'draft'};
 assert.equal((await call(e,'/api/draft',{method:'POST',data:base})).status,200);
 const p=db.prepare('SELECT * FROM posts').get();assert.equal(db.prepare("SELECT value FROM settings WHERE key=?").get('studio:post-account:'+p.id).value,'UC_second');
 assert.equal((await call(e,'/api/draft',{method:'POST',data:{...base,id:p.id,accountId:'legacy'}})).status,409);
 assert.equal((await call(e,'/api/draft',{method:'POST',data:{...base,id:p.id,mode:'now'}})).status,200);
 assert.equal((await call(e,'/api/oauth/disconnect',{method:'POST',data:{accountId:'UC_second'}})).status,409);
 assert.equal((await call(e,'/api/oauth/disconnect',{method:'POST',data:{accountId:'legacy'}})).status,200);
 await call(e,'/api/scheduler',{method:'POST',data:{paused:false}});
 ytChannel='UC_wrong';await tick(e);assert.equal(uploads,previous);assert.equal(db.prepare('SELECT state FROM posts').get().state,'review');
 ytChannel=remoteChannel='UC_second';assert.equal((await call(e,'/api/post/action',{method:'POST',data:{id:p.id,action:'retry',confirm:true}})).status,200);await tick(e);assert.equal(uploads,previous+1);
 db.exec('UPDATE posts SET next_try=0');await tick(e);assert.equal(db.prepare('SELECT state FROM posts').get().state,'published');
 assert.equal((await call(e,'/api/oauth/disconnect',{method:'POST',data:{accountId:'UC_second'}})).status,200);
 data=await(await call(e,'/api/studio')).json();assert.equal(data.accounts.find(a=>a.accountId==='UC_second').connected,false);
 }finally{ytChannel=remoteChannel='UC_mock_channel';ytPrivacy='private';ytMode='processed'}
});

test('opt-in preupload, pause, matching remote schedule and job history',async()=>{
 const {e,db}=setup();const r=await call(e,'/api/oauth/start',{method:'POST',data:{}});const state=new URL((await r.json()).url).searchParams.get('state');assert.equal((await call(e,'/api/oauth/callback?code=mock&state='+state)).status,303);
 const m=await(await upload(e)).json();await call(e,'/api/review',{method:'POST',data:{id:m.id,state:'approved'}});
 const due=Math.floor(Date.now()/1000)+1800;assert.equal((await call(e,'/api/schedule',{method:'POST',data:{...schedule(m.id,['youtube']),due,privacy:'public'}})).status,200);
 const p=db.prepare('SELECT * FROM posts').get(),previous=uploads;
 const opt={id:p.id,enabled:true,confirm:true};
 try{
 await call(e,'/api/scheduler',{method:'POST',data:{paused:false}});
 await tick(e);assert.equal(uploads,previous);
 assert.equal((await call(e,'/api/studio/job/preupload',{method:'POST',data:{...opt,confirm:false}})).status,400);
 assert.equal((await call(e,'/api/studio/job/preupload',{method:'POST',data:opt})).status,200);
 assert.equal((await call(e,'/api/studio/account/pause',{method:'POST',data:{accountId:'legacy',paused:true}})).status,200);
 await tick(e);assert.equal(uploads,previous);
 assert.equal((await call(e,'/api/studio/account/pause',{method:'POST',data:{accountId:'legacy',paused:false}})).status,200);
 await tick(e);assert.equal(uploads,previous+1);assert.equal(lastUploadStatus.privacyStatus,'private');assert.equal(lastUploadStatus.publishAt,new Date(due*1000).toISOString());
 assert.equal((await call(e,'/api/studio/job/preupload',{method:'POST',data:{...opt,enabled:false}})).status,409);
 ytMode='processed';ytPrivacy='private';remotePublishAt=lastUploadStatus.publishAt;
 db.exec('UPDATE posts SET next_try=0');await tick(e);assert.equal(db.prepare('SELECT state FROM posts').get().state,'processing');assert.equal(db.prepare('SELECT next_try FROM posts').get().next_try,due);
 const history=await(await call(e,'/api/studio/job/history?id='+p.id)).json();assert.ok(history.events.some(v=>v.action==='job_started'));assert.ok(history.events.some(v=>v.action==='preupload_enabled'));
 db.prepare('UPDATE posts SET due=?,next_try=0').run(Math.floor(Date.now()/1000)-1);ytPrivacy='public';await tick(e);assert.equal(db.prepare('SELECT state FROM posts').get().state,'published');assert.equal(uploads,previous+1);
 }finally{ytMode='processed';ytPrivacy='private';remotePublishAt=null}
});

test('Meta OAuth, explicit public opt-in, private R2 upload, verification and ambiguity guard',async()=>{
 const previous=globalThis.fetch;let igPublished=false,fbPublished=false,failPublish=false,finishes=0,uploadsMeta=0;
 globalThis.fetch=async(url,opts={})=>{const u=new URL(String(url));if(u.hostname==='rupload.facebook.com'){assert.match(opts.headers.Authorization,/^OAuth page-token$/);assert.equal((await new Response(opts.body).arrayBuffer()).byteLength,100);uploadsMeta++;return js({success:true})}
 if(u.hostname!=='graph.facebook.com')return previous(url,opts);
 const p=u.pathname.replace('/v27.0/','');
 if(p==='oauth/access_token')return js({access_token:'user-token'});
 if(p==='me/accounts')return js({data:[{id:'123',name:'Page A',access_token:'page-token',instagram_business_account:{id:'456',username:'ig_a'}}]});
 assert.equal(opts.headers.Authorization,'Bearer page-token');
 if(p==='me')return js({id:'123',name:'Page A',instagram_business_account:{id:'456',username:'ig_a'}});
 if(p==='456/media'){assert.equal(opts.body.get('upload_type'),'resumable');return js({id:'789',uri:'https://rupload.facebook.com/ig-api-upload/v27.0/789'})}
 if(p==='789')return js({status_code:igPublished?'PUBLISHED':'FINISHED'});
 if(p==='456/media_publish'){finishes++;if(failPublish)throw Error('ambiguous');igPublished=true;return js({id:'890'})}
 if(p==='123/video_reels'){if(opts.body.get('upload_phase')==='start')return js({video_id:'991',upload_url:'https://rupload.facebook.com/video-upload/v27.0/991'});finishes++;assert.equal(opts.body.get('video_state'),'PUBLISHED');fbPublished=true;return js({success:true})}
 if(p==='991')return js({status:{publishing_phase:{publish_status:fbPublished?'published':'draft'}}});
 throw Error('Unexpected Meta endpoint: '+p);
 };
 try{
 for(const [scenario,platform] of ['instagram','facebook','instagram'].entries()){
  const {e,db}=setup();Object.assign(e,{META_APP_ID:'1234',META_APP_SECRET:'app-secret',META_LOGIN_CONFIG_ID:'1235',META_GRAPH_VERSION:'v27.0'});
  failPublish=scenario===2;igPublished=false;fbPublished=false;
  assert.equal((await call(e,'/api/studio/meta',{auth:null})).status,401);
  const start=await call(e,'/api/studio/meta/start',{method:'POST',data:{}});assert.equal(start.status,200);
  const state=new URL((await start.json()).url).searchParams.get('state');
  assert.equal((await call(e,'/api/studio/meta/callback?code=x&state=bad')).status,403);
  assert.equal((await call(e,'/api/studio/meta/callback?code=x&state='+state)).status,303);
  assert.equal((await call(e,'/api/studio/meta/callback?code=x&state='+state)).status,403);
  const candidates=await(await call(e,'/api/studio/meta/candidates')).json();assert.equal(candidates.pages[0].igId,'456');assert.ok(!JSON.stringify(candidates).includes('page-token'));
  assert.equal((await call(e,'/api/studio/meta/connect',{method:'POST',data:{pageId:'123',platform,confirm:true}})).status,200);
  const target=platform+':'+(platform==='instagram'?'456':'123');
  assert.ok(!db.prepare('SELECT value FROM oauth WHERE key=?').get('meta:'+target).value.includes('page-token'));
  const m=await(await upload(e)).json();await call(e,'/api/review',{method:'POST',data:{id:m.id,state:'approved'}});
  assert.equal((await call(e,'/api/schedule',{method:'POST',data:{...schedule(m.id,[platform]),privacy:'public'}})).status,200);
  const p=db.prepare('SELECT * FROM posts').get();assert.equal(p.state,'manual');
  assert.equal((await call(e,'/api/studio/meta/enable',{method:'POST',data:{id:p.id,target,confirm:false}})).status,400);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run('studio:schedule-policy',JSON.stringify({enabled:true,dailyCap:1,accountCap:1,gapMinutes:30}));
  db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run('meta-limit','limit.mp4',100,'approved',p.updated,'worker');
  db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated) VALUES(?,?,?,?,?,?,?,?,?)").run('meta-limit-post','meta-limit',platform,'Limit','','public',p.due,'manual',p.updated);
  assert.equal((await call(e,'/api/studio/meta/enable',{method:'POST',data:{id:p.id,target,confirm:true}})).status,409);
  db.prepare("UPDATE settings SET value=? WHERE key='studio:schedule-policy'").run(JSON.stringify({enabled:true,dailyCap:3,accountCap:1,gapMinutes:30}));
  db.prepare("INSERT INTO settings(key,value) VALUES('studio:meta-target:meta-limit-post',?)").run(target);
  assert.equal((await call(e,'/api/studio/meta/enable',{method:'POST',data:{id:p.id,target,confirm:true}})).status,409);
  db.prepare("UPDATE settings SET value=? WHERE key='studio:meta-target:meta-limit-post'").run(platform+':999');
  assert.equal((await call(e,'/api/studio/meta/enable',{method:'POST',data:{id:p.id,target,confirm:true}})).status,200);
  db.prepare("DELETE FROM settings WHERE key='studio:meta-target:meta-limit-post'").run();
  db.prepare("DELETE FROM posts WHERE id='meta-limit-post'").run();
  assert.equal((await call(e,'/api/studio/meta/disconnect',{method:'POST',data:{target,confirm:true}})).status,409);
  assert.equal((await call(e,'/api/draft',{method:'POST',data:{...schedule(m.id,[platform]),id:p.id,privacy:'public',action:'save',mode:'now'}})).status,409);
  await call(e,'/api/scheduler',{method:'POST',data:{paused:false}});
  const before=finishes,transfer=uploadsMeta;
  for(let i=0;i<7;i++){db.exec('UPDATE posts SET next_try=0');await tick(e)}
  const result=db.prepare('SELECT * FROM posts').get();assert.equal(result.state,failPublish?'review':'published');assert.equal(finishes,before+1);assert.equal(uploadsMeta,transfer+1);
  const check=confirm=>call(e,'/api/studio/meta/reconcile',{method:'POST',data:{id:p.id,confirm}});
  if(failPublish){
   assert.equal((await call(e,'/api/post/action',{method:'POST',data:{id:p.id,action:'retry',confirm:true}})).status,409);
   assert.equal((await check(false)).status,400);
   const pending=await(await check(true)).json();assert.equal(pending.verified,false);
   igPublished=true;const ambiguous=await(await check(true)).json();assert.equal(ambiguous.reason,'remote_id_missing');assert.equal(db.prepare('SELECT state FROM posts WHERE id=?').get(p.id).state,'review');
  }else{
   db.prepare("UPDATE posts SET state='review' WHERE id=?").run(p.id);
   const v=await(await check(true)).json();assert.equal(v.verified,true);assert.equal(v.remoteId,platform==='instagram'?'890':'991');
   assert.equal(db.prepare('SELECT state FROM posts WHERE id=?').get(p.id).state,'published');
   assert.equal(JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get('studio:remote:'+p.id).value).reconciled,true);
  }
  assert.equal(finishes,before+1);assert.equal(uploadsMeta,transfer+1);
 }
 }finally{globalThis.fetch=previous}
});

test('TikTok Inbox OAuth, capability-only download, inbox vs published, and ambiguous init',async()=>{
 const previous=globalThis.fetch;let e,account='TT_A',status='PROCESSING_DOWNLOAD',cap='',inits=0,ambiguous=false;
 globalThis.fetch=async(url,opts={})=>{const u=new URL(String(url));if(u.hostname!=='open.tiktokapis.com')return previous(url,opts);
 if(u.pathname==='/v2/oauth/token/')return js({open_id:account,access_token:'tt-private-token',scope:'user.info.basic,video.upload',expires_in:86400});
 assert.equal(opts.headers.Authorization,'Bearer tt-private-token');
 if(u.pathname==='/v2/user/info/')return js({data:{user:{open_id:account,display_name:'TikTok A'}},error:{code:'ok'}});
 if(u.pathname==='/v2/post/publish/inbox/video/init/'){inits++;const source=JSON.parse(opts.body).source_info;assert.equal(source.source,'PULL_FROM_URL');cap=new URL(source.video_url).pathname;assert.match(cap,/^\/api\/tiktok-media\/[A-Za-z0-9_-]{43}$/);
 const r=await call(e,cap,{auth:null,headers:{range:'bytes=0-9'}});assert.equal(r.status,206);assert.equal((await r.arrayBuffer()).byteLength,10);
 if(ambiguous)throw Error('ambiguous init');return js({data:{publish_id:'inbox_test'},error:{code:'ok'}})}
 if(u.pathname==='/v2/post/publish/status/fetch/'){assert.equal(JSON.parse(opts.body).publish_id,'inbox_test');return js({data:{status},error:{code:'ok'}})}
 throw Error('Unexpected TikTok endpoint');};
 try{
 const setupData=setup();e=setupData.e;const {db,objects}=setupData;Object.assign(e,{TIKTOK_CLIENT_KEY:'mock',TIKTOK_CLIENT_SECRET:'secret',TIKTOK_VERIFIED_MEDIA_ORIGIN:origin});
 assert.equal((await call(e,'/api/studio/tiktok',{auth:null})).status,401);
 assert.equal((await call(e,'/api/tiktok-media/'+'x'.repeat(43),{auth:null})).status,404);
 async function login(target=null){const r=await call(e,'/api/studio/tiktok/start',{method:'POST',data:{accountId:target}});assert.equal(r.status,200);return new URL((await r.json()).url).searchParams.get('state')}
 let state=await login();assert.equal((await call(e,'/api/studio/tiktok/callback?code=x&state=bad')).status,403);assert.equal((await call(e,'/api/studio/tiktok/callback?code=x&state='+state)).status,303);assert.equal((await call(e,'/api/studio/tiktok/callback?code=x&state='+state)).status,403);
 state=await login('TT_A');account='TT_B';assert.equal((await call(e,'/api/studio/tiktok/callback?code=x&state='+state)).status,409);account='TT_A';
 assert.ok(!db.prepare("SELECT value FROM oauth WHERE key='tiktok:TT_A'").get().value.includes('tt-private-token'));
 const snap=await(await call(e,'/api/studio/tiktok')).json();assert.equal(snap.accounts[0].id,'TT_A');assert.ok(!JSON.stringify(snap).includes('tt-private-token'));
 async function make(){const m=await(await upload(e)).json();await call(e,'/api/review',{method:'POST',data:{id:m.id,state:'approved'}});assert.equal((await call(e,'/api/schedule',{method:'POST',data:schedule(m.id,['tiktok'])})).status,200);return db.prepare("SELECT * FROM posts WHERE media_id=?").get(m.id)}
 let p=await make(),opt={id:p.id,accountId:'TT_A',confirm:true};
 assert.equal((await call(e,'/api/studio/tiktok/enable',{method:'POST',data:{...opt,confirm:false}})).status,400);
 assert.equal((await call({...e,TIKTOK_VERIFIED_MEDIA_ORIGIN:''},'/api/studio/tiktok/enable',{method:'POST',data:opt})).status,503);
 db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run('studio:schedule-policy',JSON.stringify({enabled:true,dailyCap:1,accountCap:1,gapMinutes:30}));
 db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run('tt-limit','limit.mp4',100,'approved',p.updated,'worker');
 db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated) VALUES(?,?,?,?,?,?,?,?,?)").run('tt-limit-post','tt-limit','tiktok','Limit','','private',p.due,'manual',p.updated);
 assert.equal((await call(e,'/api/studio/tiktok/enable',{method:'POST',data:opt})).status,409);
 db.prepare("UPDATE settings SET value=? WHERE key='studio:schedule-policy'").run(JSON.stringify({enabled:true,dailyCap:3,accountCap:1,gapMinutes:30}));
 db.prepare("INSERT INTO settings(key,value) VALUES('studio:tt-target:tt-limit-post','TT_A')").run();
 assert.equal((await call(e,'/api/studio/tiktok/enable',{method:'POST',data:opt})).status,409);
 db.prepare("UPDATE settings SET value='TT_B' WHERE key='studio:tt-target:tt-limit-post'").run();
 assert.equal((await call(e,'/api/studio/tiktok/enable',{method:'POST',data:opt})).status,200);
 db.prepare("DELETE FROM settings WHERE key='studio:tt-target:tt-limit-post'").run();
 db.prepare("DELETE FROM posts WHERE id='tt-limit-post'").run();
 db.prepare("DELETE FROM settings WHERE key='studio:schedule-policy'").run();
 assert.equal((await call(e,'/api/studio/tiktok/disconnect',{method:'POST',data:{accountId:'TT_A',confirm:true}})).status,409);
 await call(e,'/api/scheduler',{method:'POST',data:{paused:false}});await tick(e);assert.equal(inits,1);
 assert.equal(db.prepare('SELECT state FROM posts WHERE id=?').get(p.id).state,'processing');
 assert.equal((await call(e,'/api/media/'+p.media_id,{auth:null})).status,401);
 assert.equal((await call(e,cap,{auth:null,method:'HEAD'})).headers.get('content-length'),'100');
 assert.equal((await call(e,cap+'?x=1',{auth:null})).status,404);
 const key=db.prepare("SELECT key FROM settings WHERE key LIKE 'studio:tt-download:%'").get().key;assert.ok(!key.includes(cap.split('/').pop()));
 const saved=db.prepare('SELECT value FROM settings WHERE key=?').get(key).value;
 db.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify({...JSON.parse(saved),exp:1}),key);
 assert.equal((await call(e,cap,{auth:null})).status,404);db.prepare('UPDATE settings SET value=? WHERE key=?').run(saved,key);
 status='SEND_TO_USER_INBOX';db.exec('UPDATE posts SET next_try=0');await tick(e);
 assert.equal(db.prepare('SELECT state FROM posts WHERE id=?').get(p.id).state,'processing');
 assert.equal(objects.size,1);assert.equal((await call(e,cap,{auth:null})).status,404);
 const ev=JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get('studio:remote:'+p.id).value);assert.equal(ev.status,'SEND_TO_USER_INBOX');
 status='PUBLISH_COMPLETE';db.exec('UPDATE posts SET next_try=0');await tick(e);assert.equal(db.prepare('SELECT state FROM posts WHERE id=?').get(p.id).state,'published');assert.equal(inits,1);
 p=await make();ambiguous=true;assert.equal((await call(e,'/api/studio/tiktok/enable',{method:'POST',data:{...opt,id:p.id}})).status,200);
 await tick(e);assert.equal(db.prepare('SELECT state FROM posts WHERE id=?').get(p.id).state,'review');
 assert.equal((await call(e,'/api/studio/tiktok/resume-status',{method:'POST',data:{id:p.id,confirm:true}})).status,409);
 assert.equal((await call(e,cap,{auth:null})).status,404);await tick(e);assert.equal(inits,2);
 }finally{globalThis.fetch=previous}
});

test('publishing monitor: WIB local limit guards new starts, does not block existing processing',async()=>{
 const {e,db}=setup();const login=await call(e,'/api/oauth/start',{method:'POST',data:{}});const st=new URL((await login.json()).url).searchParams.get('state');assert.equal((await call(e,'/api/oauth/callback?code=mock&state='+st)).status,303);
 const make=async()=>{const m=await(await upload(e)).json();await call(e,'/api/review',{method:'POST',data:{id:m.id,state:'approved'}});assert.equal((await call(e,'/api/schedule',{method:'POST',data:schedule(m.id,['youtube'])})).status,200);return db.prepare('SELECT * FROM posts WHERE media_id=?').get(m.id)};
 const p=await make(),q=await make();db.prepare('UPDATE posts SET due=due-10 WHERE id=?').run(p.id);
 assert.equal((await call(e,'/api/studio/publishing-monitor',{auth:null})).status,401);
 const cap={account:'youtube:legacy',limit:1};assert.equal((await call(e,'/api/studio/publishing-limit',{method:'POST',headers:{origin:'https://evil.example'},data:cap})).status,403);
 assert.equal((await call(e,'/api/studio/publishing-limit',{method:'POST',data:{...cap,limit:-1}})).status,400);
 assert.equal((await call(e,'/api/studio/publishing-limit',{method:'POST',data:{...cap,account:'youtube:unknown'}})).status,404);
 assert.equal((await call(e,'/api/studio/publishing-limit',{method:'POST',data:cap})).status,200);
 await call(e,'/api/scheduler',{method:'POST',data:{paused:false}});
 const prior=uploads;await tick(e);assert.equal(uploads,prior+1);
 db.exec('UPDATE posts SET next_try=0');await tick(e);assert.equal(db.prepare('SELECT state FROM posts WHERE id=?').get(p.id).state,'published');
 await tick(e);assert.equal(db.prepare('SELECT state FROM posts WHERE id=?').get(q.id).state,'scheduled');assert.equal(uploads,prior+1);
 const m=await(await call(e,'/api/studio/publishing-monitor')).json(),a=m.rows.find(a=>a.account==='youtube:legacy');
 assert.equal(a.started,1);assert.equal(a.limit,1);assert.equal(a.verified,1);assert.ok(a.requests>=5);assert.equal(m.dayEnd-m.dayStart,86400);assert.equal((m.dayStart+25200)%86400,0);
 assert.ok(m.history.some(h=>h.action.startsWith('job_api_attempts:')));assert.ok(!JSON.stringify(m).includes('refresh'));
 assert.equal((await call(e,'/api/studio/publishing-limit',{method:'POST',data:{...cap,limit:0}})).status,200);
 await tick(e);assert.equal(uploads,prior+2);
});
test('TikTok refresh token rotates only for the same account and legacy credentials remain safe',async()=>{
 const previous=globalThis.fetch,{e,db}=setup();let refreshes=0,wrongId=true;
 Object.assign(e,{TIKTOK_CLIENT_KEY:'mock',TIKTOK_CLIENT_SECRET:'secret',TIKTOK_VERIFIED_MEDIA_ORIGIN:origin});
 globalThis.fetch=async(url,opts={})=>{const u=new URL(String(url));if(u.hostname!=='open.tiktokapis.com')return previous(url,opts);
 if(u.pathname==='/v2/oauth/token/'){
  if(opts.body.get('grant_type')==='refresh_token'){refreshes++;assert.equal(opts.body.get('refresh_token'),'refresh-old');return js({open_id:wrongId?'TT_OTHER':'TT_A',access_token:'new-access',refresh_token:'refresh-new',expires_in:86400,refresh_expires_in:3600,scope:'user.info.basic,video.upload'})}
  return js({open_id:'TT_A',access_token:'old-access',refresh_token:'refresh-old',expires_in:61,refresh_expires_in:3600,scope:'user.info.basic,video.upload'});
 }
 if(u.pathname==='/v2/user/info/')return js({data:{user:{open_id:'TT_A',display_name:'TikTok A'}},error:{code:'ok'}});
 throw Error('Unexpected endpoint');};
 try{
 const login=await call(e,'/api/studio/tiktok/start',{method:'POST',data:{}});const st=new URL((await login.json()).url).searchParams.get('state');assert.equal((await call(e,'/api/studio/tiktok/callback?code=x&state='+st)).status,303);
 const old=db.prepare("SELECT value FROM oauth WHERE key='tiktok:TT_A'").get().value;
 const verify=()=>call(e,'/api/studio/tiktok/verify',{method:'POST',data:{accountId:'TT_A'}});
 assert.equal((await verify()).status,409);assert.equal(db.prepare("SELECT value FROM oauth WHERE key='tiktok:TT_A'").get().value,old);
 wrongId=false;assert.equal((await verify()).status,200);assert.equal(refreshes,2);
 const fresh=db.prepare("SELECT value FROM oauth WHERE key='tiktok:TT_A'").get().value;assert.notEqual(fresh,old);assert.ok(!fresh.includes('refresh-new'));assert.equal((await verify()).status,200);assert.equal(refreshes,2);
 const snap=await(await call(e,'/api/studio/tiktok')).json();assert.equal(snap.accounts[0].refreshAvailable,true);assert.ok(!JSON.stringify(snap).includes('refresh-new'));
 assert.equal(db.prepare("SELECT COUNT(*) n FROM settings WHERE key LIKE 'studio:tt-refresh-lock:%'").get().n,0);
 }finally{globalThis.fetch=previous}
});

test('library pagination, search, distribution, virtual collections, access and bulk assignment',async()=>{
 const {e,db}=setup();const now=Math.floor(Date.now()/1000);
 for(let i=0;i<30;i++)db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run('lib'+i,'Video '+i,100+i,'approved',now+i,'worker');
 db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run('studio:metadata:lib0',JSON.stringify({tags:'special keyword',transcript:'long transcript',score:91}));
 assert.equal((await call(e,'/api/studio/library',{auth:null})).status,401);
 const get=async(s='')=>(await(await call(e,'/api/studio/library?'+s)).json());
 let v=await get();assert.equal(v.total,30);assert.equal(v.rows.length,24);
 assert.equal((await get('page=1')).rows.length,6);
 v=await get('q=special');assert.equal(v.total,1);assert.equal(v.rows[0].id,'lib0');assert.equal(v.rows[0].metadata.transcript,undefined);
 assert.equal((await call(e,'/api/studio/library?sort=invalid')).status,400);
 const detail=await(await call(e,'/api/studio/library/detail?id=lib0')).json();assert.equal(detail.media.metadata.transcript,'long transcript');
 const post=await call(e,'/api/schedule',{method:'POST',data:schedule('lib0',['instagram'])});assert.equal(post.status,200);
 assert.equal((await get('platform=instagram')).total,1);assert.equal((await get('platform=unused')).total,29);
 const create=await call(e,'/api/studio/library/collection',{method:'POST',data:{action:'create',name:'Highlights'}});assert.equal(create.status,200);const c=await create.json();
 const assign=await call(e,'/api/studio/library/assign',{method:'POST',data:{ids:['lib0','lib1','missing'],collectionId:c.id}});assert.equal(assign.status,200);assert.deepEqual((await assign.json()).results.map(x=>x.ok),[true,true,false]);
 v=await get('collection='+c.id);assert.equal(v.total,2);assert.equal(v.collections.find(x=>x.id===c.id).count,2);
 assert.equal((await call(e,'/api/studio/library/collection',{method:'POST',data:{action:'rename',id:c.id,name:'New name'}})).status,200);
 assert.equal((await get()).collections[0].name,'New name');
 const col=data=>call(e,'/api/studio/library/collection',{method:'POST',data});
 assert.equal((await col({action:'create',name:'Orphan',parentId:'missing'})).status,404);
 const child=await(await col({action:'create',name:'Shorts',parentId:c.id})).json();assert.equal(child.depth,1);
 const member=(ids,collectionId,mode)=>call(e,'/api/studio/library/assign',{method:'POST',data:{ids,collectionId,mode}});
 assert.equal((await member(['lib0'],child.id,'add')).status,200);
 assert.equal((await member(['lib0'],child.id,'add')).status,200);
 let both=(await(await call(e,'/api/studio/library/detail?id=lib0')).json()).media;
 assert.deepEqual(both.collectionIds,[c.id,child.id]);
 assert.equal((await get('collection='+child.id)).total,1);
 assert.equal((await get('collection='+c.id)).total,2);
 assert.equal((await get()).collections.find(v=>v.id===child.id).count,1);
 assert.equal((await member(['lib0'],c.id,'remove')).status,200);
 assert.equal((await get('collection='+c.id)).total,1);
 assert.equal((await member(['lib0'],c.id,'add')).status,200);
 assert.equal((await member(['lib1'],child.id,'add')).status,200);
 assert.equal((await member(['lib1'],c.id,'replace')).status,200);
 assert.equal((await get('collection='+child.id)).total,1);
 assert.equal((await member(['lib0'],null,'add')).status,400);
 const grand=await(await col({action:'create',name:'Gaming',parentId:child.id})).json();
 const leaf=await(await col({action:'create',name:'Clips',parentId:grand.id})).json();assert.equal(leaf.depth,3);
 assert.equal((await col({action:'create',name:'Too deep',parentId:leaf.id})).status,400);
 assert.equal((await col({action:'rename',id:child.id,name:'Highlights'})).status,200);
 assert.equal((await get()).collections.find(x=>x.id===leaf.id).path,'New name / Highlights / Gaming / Clips');
 assert.equal((await col({action:'delete',id:c.id,confirm:true})).status,409);
 assert.equal((await get('collection='+c.id)).total,2);
 for(const id of [leaf.id,grand.id,child.id])assert.equal((await col({action:'delete',id,confirm:true})).status,200);
 const remaining=(await(await call(e,'/api/studio/library/detail?id=lib0')).json()).media;assert.deepEqual(remaining.collectionIds,[c.id]);
 assert.equal((await col({action:'delete',id:c.id,confirm:true})).status,200);
 assert.equal((await get('collection=none')).total,30);assert.equal(db.prepare('SELECT COUNT(*) n FROM media').get().n,30);
});

test('cloud draft workspace: no publish, stale revision protection, five versions, restore and delete',async()=>{
 const {e,db}=setup(),path='/api/studio/cloud-drafts',id='scratch1';
 const snap={mediaId:'',title:'',caption:'unfinished',platforms:['youtube','instagram'],privacy:'private',mode:'draft',scheduled:'',accountId:'legacy',madeForKids:false,rights:true,overrides:{instagram:{caption:'ig',privacy:'public',scheduled:'2027-01-20T09:00'}}};
 const save=(revision,snapshot=snap)=>call(e,path,{method:'POST',data:{id,action:'save',revision,snapshot}});
 assert.equal((await call(e,path,{auth:null})).status,401);
 assert.equal((await call(e,path,{method:'POST',headers:{origin:'https://evil.example'},data:{id,action:'save',revision:0,snapshot:snap}})).status,403);
 let v=await save(0);assert.equal(v.status,200);assert.equal((await v.json()).revision,1);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 assert.equal((await save(0)).status,409);
 assert.equal((await(await save(1)).json()).revision,1);
 assert.equal((await save(1,{...snap,id:'existing-post'})).status,400);
 assert.equal((await save(1,{...snap,title:'x'.repeat(101)})).status,400);
 for(let i=1;i<=7;i++){v=await save(i,{...snap,title:'version '+i});assert.equal(v.status,200);assert.equal((await v.json()).revision,i+1)}
 const get=async()=>await(await call(e,path+'/detail?id='+id)).json();
 let d=await get();assert.equal(d.revision,8);assert.equal(d.history.length,5);assert.equal(d.history[0].revision,7);assert.equal(d.snapshot.rights,undefined);assert.equal(d.snapshot.overrides.instagram.caption,'ig');assert.equal(d.snapshot.overrides.instagram.privacy,'public');assert.equal(d.snapshot.overrides.instagram.scheduled,'2027-01-20T09:00');
 const list=await(await call(e,path)).json();assert.equal(list.rows[0].title,'version 7');assert.equal(list.rows[0].snapshot,undefined);
 v=await call(e,path,{method:'POST',data:{action:'restore',id,revision:7,fromRevision:6,confirm:true}});assert.equal(v.status,409);
 v=await call(e,path,{method:'POST',data:{action:'restore',id,revision:8,fromRevision:6,confirm:true}});assert.equal(v.status,200);d=await get();assert.equal(d.revision,9);assert.equal(d.snapshot.title,'version 5');
 const copy=await call(e,path,{method:'POST',data:{action:'save',id:'copy',revision:0,snapshot:d.snapshot}});assert.equal(copy.status,200);
 assert.equal((await call(e,path,{method:'POST',data:{action:'delete',id,revision:8,confirm:true}})).status,409);
 assert.equal((await call(e,path,{method:'POST',data:{action:'delete',id,revision:9,confirm:true}})).status,200);
 assert.equal((await save(9)).status,409);assert.equal((await call(e,path+'/detail?id='+id)).status,404);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
});

test('publishing presets: validated metadata, favorite ordering, safe import and capacity',async()=>{
 const {e,db}=setup(),path='/api/studio/presets';
 const p={kind:'publishing',name:'Gaming',category:'Clips',favorite:false,platforms:['youtube','instagram'],privacy:'public',accountId:'legacy',title:'{{title}}',caption:'{{filename}} #gaming',overrides:{instagram:{caption:'{{tags}} #reels'}},rights:true,mode:'now',token:'do-not-retain'};
 const tags={kind:'hashtags',name:'Shorts tags',category:'Clips',favorite:true,hashtags:'#shorts #gaming'};
 const post=d=>call(e,path,{method:'POST',data:d});
 assert.equal((await call(e,path,{auth:null})).status,401);
 assert.equal((await call(e,path,{method:'POST',headers:{origin:'https://evil.example'},data:{action:'save',preset:p}})).status,403);
 const saved=await post({action:'save',preset:p});assert.equal(saved.status,200);const {id}=await saved.json();
 assert.equal((await post({action:'save',preset:{...p,platforms:['youtube','youtube']}})).status,400);
 assert.equal((await post({action:'save',preset:{...p,title:'x'.repeat(101)}})).status,400);
 assert.equal((await post({action:'save',preset:tags})).status,200);
 const list=async()=>await(await call(e,path)).json();
 let rows=(await list()).rows;assert.equal(rows.length,2);assert.equal(rows[0].name,'Shorts tags');
 const record=rows.find(v=>v.id===id);assert.equal(record.rights,undefined);assert.equal(record.mode,undefined);assert.equal(record.token,undefined);assert.equal(record.overrides.instagram.caption,'{{tags}} #reels');
 assert.equal((await post({action:'save',id,preset:{...p,favorite:true}})).status,200);
 assert.equal((await post({action:'import',rows:[p,tags],confirm:false})).status,400);
 assert.equal((await post({action:'import',rows:[p,{...tags,hashtags:''}],confirm:true})).status,400);assert.equal((await list()).rows.length,2);
 const imported=await post({action:'import',rows:[p,tags],confirm:true});assert.equal(imported.status,200);assert.equal((await imported.json()).imported,2);
 rows=(await list()).rows;assert.equal(rows.length,4);assert.equal(new Set(rows.map(v=>v.id)).size,4);
 for(let i=0;i<95;i++)db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run('studio:preset:fill'+i,JSON.stringify(tags));
 assert.equal((await post({action:'import',rows:[p,tags],confirm:true})).status,409);
 assert.equal((await list()).rows.length,99);
 assert.equal((await post({action:'import',rows:[p],confirm:true})).status,200);
 assert.equal((await list()).rows.length,100);
 assert.equal((await post({action:'save',preset:tags})).status,409);
 assert.equal((await post({action:'delete',id,confirm:false})).status,400);
 assert.equal((await post({action:'delete',id,confirm:true})).status,200);
 assert.equal((await list()).rows.length,99);assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
});

test('resumable uploads: verified part hashes, durable checkpoint, dedup, reservation, cancellation',async()=>{
 const {e,db,objects}=setup();e.MAX_STORAGE_BYTES='20000000';const multipart=new Map(),metadata=new Map();let writes=0;
 e.MEDIA.head=async k=>objects.has(k)?{size:objects.get(k).byteLength,customMetadata:metadata.get(k)}:null;
 e.MEDIA.createMultipartUpload=async(k,opt)=>{const uploadId=crypto.randomUUID();multipart.set(uploadId,{k,parts:new Map(),meta:opt.customMetadata});return {uploadId}};
 e.MEDIA.resumeMultipartUpload=(k,id)=>({async uploadPart(n,b){const v=multipart.get(id);assert.equal(v.k,k);writes++;const etag='etag-'+n;v.parts.set(n,{b:new Uint8Array(b),etag});return {partNumber:n,etag}},async complete(parts){const v=multipart.get(id),buffers=parts.map(p=>{const item=v.parts.get(p.partNumber);assert.equal(item.etag,p.etag);return item.b});objects.set(k,await new Blob(buffers).arrayBuffer());metadata.set(k,v.meta);multipart.delete(id);return {size:objects.get(k).byteLength}},async abort(){multipart.delete(id)}});
 const first=new Uint8Array(5*1024*1024).fill(3),last=new Uint8Array(17).fill(4),digest=async b=>Buffer.from(await crypto.subtle.digest('SHA-256',b)).toString('hex');
 const data={name:'resume.mp4',size:first.length+last.length,hashes:[await digest(first),await digest(last)]};
 const path='/api/studio/uploads',post=(action,d)=>call(e,path+'/'+action,{method:'POST',data:d});
 assert.equal((await call(e,path,{auth:null})).status,401);
 assert.equal((await call(e,path+'/start',{method:'POST',data,headers:{origin:'https://evil.example'}})).status,403);
 let res=await post('start',data);assert.equal(res.status,200);let s=await res.json();const id=s.id;assert.equal(s.offset,0);assert.equal(s.state,'uploading');assert.equal((await call(e,'/api/media/'+id)).status,404);
 const part=(n,b)=>call(e,path+'/part?id='+id+'&part='+n,{method:'POST',raw:b,headers:{'content-length':String(b.length),'content-type':'application/octet-stream'}});
 assert.equal((await post('complete',{id})).status,409);
 assert.equal((await part(2,last)).status,409);assert.equal((await part(1,new Uint8Array(first.length))).status,409);
 res=await part(1,first);assert.equal(res.status,200);assert.equal((await res.json()).offset,first.length);assert.equal(writes,1);
 assert.equal((await(await post('start',data)).json()).offset,first.length);
 assert.equal((await part(1,first)).status,200);assert.equal(writes,1);
 assert.equal((await part(2,last)).status,200);
 res=await post('complete',{id});assert.equal(res.status,200);assert.equal((await res.json()).state,'review');assert.equal(objects.get(id).byteLength,data.size);
 assert.equal((await(await post('start',data)).json()).duplicate,true);assert.equal((await(await call(e,path)).json()).rows.length,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 const other={name:'cancel.mp4',size:last.length,hashes:[await digest(new Uint8Array(last.length))]};
 const c=await(await post('start',other)).json();assert.equal((await post('cancel',{id:c.id,confirm:false})).status,400);
 assert.equal((await(await post('cancel',{id:c.id,confirm:true})).json()).state,'deleted');
 const pending=await(await post('start',other)).json();
 assert.equal(pending.state,'uploading');
 assert.equal((await post('cleanup',{confirm:true})).status,200);
 assert.equal(db.prepare('SELECT state FROM media WHERE id=?').get(pending.id).state,'uploading');
 db.prepare("UPDATE settings SET value=json_set(value,'$.expires',1) WHERE key=?").run('studio:upload:'+pending.id);
 const expired=await post('cleanup',{confirm:true});assert.equal(expired.status,200);assert.equal((await expired.json()).results[0].ok,true);
 assert.equal(db.prepare('SELECT state FROM media WHERE id=?').get(pending.id).state,'deleted');
 assert.equal((await call({...e,MAX_STORAGE_BYTES:'1'},path+'/start',{method:'POST',data:{...other,hashes:[await digest(last)]}})).status,409);
});

test('asset sidecars and recycle bin: owner guards, restore, active-job protection, confirmed purge',async()=>{
 const {e,db,objects}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/assets';
 for(const id of ['asset1','asset2','asset3'])db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,id+'.mp4',100,'approved',now,'worker');
 const post=(suffix,d,env=e)=>call(env,path+suffix,{method:'POST',data:d});
 const get=async(id)=>await(await call(e,path+'?id='+id)).json();
 const meta={action:'metadata',id:'asset1',group:'clip A',sourceUrl:'https://example.com/clip',width:1080,height:1920,duration:12.5,fps:30,codec:'h264'};
 assert.equal((await call(e,path+'?id=asset1',{auth:null})).status,401);
 assert.equal((await post('',{...meta,sourceUrl:'javascript:alert(1)'})).status,400);
 assert.equal((await post('',meta)).status,200);assert.equal((await post('',{...meta,id:'asset2'})).status,200);
 let a=await get('asset1');assert.equal(a.asset.width,1080);assert.equal(a.variants[0].id,'asset2');
 assert.equal((await post('',{id:'asset1',action:'subtitle',subtitle:{name:'bad.vtt',format:'vtt',content:'bad'}})).status,400);
 assert.equal((await post('',{id:'asset1',action:'subtitle',subtitle:{name:'clip.vtt',format:'vtt',content:'WEBVTT\n\n00:00.000 --> 00:01.000\nHello'}})).status,200);
 assert.equal((await call(e,path+'/subtitle?id=asset1')).headers.get('content-disposition'),'attachment; filename="subtitle.vtt"');
 const cover={type:'image/png',base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII='};
 assert.equal((await post('',{id:'asset1',action:'cover',cover:{...cover,type:'image/jpeg'}})).status,400);
 assert.equal((await post('',{id:'asset1',action:'cover',cover})).status,200);assert.equal((await call(e,path+'/cover?id=asset1')).headers.get('content-type'),'image/png');
 a=await get('asset1');assert.equal(a.asset.coverType,'image/png');assert.equal(a.asset.cover,undefined);assert.equal(a.asset.subtitle,undefined);
 assert.equal((await call(e,'/api/schedule',{method:'POST',data:schedule('asset3',['instagram'])})).status,200);
 const trash=(id,action,env=e)=>post('/trash',{id,action,confirm:true},env);
 assert.equal((await trash('asset3','move')).status,409);
 assert.equal((await trash('asset1','move',{...e,MEDIA:undefined})).status,200);
 assert.equal(db.prepare("SELECT state FROM media WHERE id='asset1'").get().state,'rejected');
 assert.equal((await call(e,path+'?id=asset1')).status,404);
 assert.equal((await call(e,'/api/studio/library/detail?id=asset1')).status,404);
 assert.equal((await call(e,'/api/delete',{method:'POST',data:{id:'asset1',confirm:true}})).status,409);
 assert.equal((await trash('asset1','purge',{...e,MEDIA:undefined})).status,503);
 assert.equal((await trash('asset1','restore')).status,200);
 assert.equal((await get('asset1')).asset.coverType,'image/png');
 assert.equal(db.prepare("SELECT state FROM media WHERE id='asset1'").get().state,'approved');
 assert.equal((await trash('asset1','move')).status,200);
 objects.set('asset1',new Uint8Array(100).buffer);
 assert.equal((await trash('asset1','purge')).status,200);assert.equal(objects.has('asset1'),false);
 assert.equal(db.prepare("SELECT state FROM media WHERE id='asset1'").get().state,'deleted');
 assert.equal(db.prepare("SELECT COUNT(*) n FROM settings WHERE key='studio:asset:asset1'").get().n,0);
 assert.equal((await trash('asset1','restore')).status,404);
});

test('planner period query includes old posts outside global snapshot, filters and bounded range',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/planner';
 db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run('planner-media','clip.mp4',100,'approved',now,'worker');
 const insert=db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated) VALUES(?,?,?,?,?,?,?,?,?)");
 const add=(id,p,due,state,title)=>insert.run(id,'planner-media',p,title,'caption','private',due,state,now);
 const from=now-90*86400,to=from+86400;
 add('calendar-old','instagram',from,'manual','Old highlight');
 add('calendar-end','facebook',to,'published','Excluded boundary');
 add('calendar-draft','youtube',from+60,'draft','Draft');
 for(let i=0;i<510;i++)add('later-'+i,'tiktok',now+i,'cancelled','Later');
 const get=(extra='',env=e)=>call(env,path+'?from='+from+'&to='+to+extra);
 assert.equal((await call(e,path+'?from='+from+'&to='+to,{auth:null})).status,401);
 assert.equal((await call(e,path+'?from='+from+'&to='+(from+44*86400))).status,400);
 assert.equal((await get('&status=invalid')).status,400);
 let v=await(await get()).json();assert.equal(v.total,1);assert.equal(v.rows[0].id,'calendar-old');assert.equal(v.rows[0].session,undefined);assert.equal(v.truncated,false);
 assert.equal((await(await get('&platform=youtube')).json()).total,0);
 assert.equal((await(await get('&status=manual&q=HIGHLIGHT')).json()).total,1);
 assert.equal((await(await get('&q=unknown')).json()).total,0);
 for(let i=0;i<501;i++)add('extra-'+i,'facebook',from+120,'cancelled','Bulk');
 // Use distinct media for active entries because each media/platform has a uniqueness guard.
 for(let i=0;i<501;i++){const id='planner-m'+i;db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,'clip.mp4',100,'approved',now,'worker');insert.run('active-'+i,id,'facebook','Bulk','caption','private',from+120,'published',now)}
 v=await(await get()).json();assert.equal(v.total,502);assert.equal(v.rows.length,500);assert.equal(v.truncated,true);
 const filtered=await(await get('&platform=youtube')).json();assert.equal(filtered.total,0);assert.ok(filtered.capacity.days.reduce((n,d)=>n+d.used,0)>=502);
 await call(e,'/api/studio/schedule-policy',{method:'POST',data:{enabled:true,dailyCap:3,accountCap:2,gapMinutes:30}});
 const capped=await(await get('&platform=youtube')).json();assert.equal(capped.capacity.enabled,true);assert.equal(capped.capacity.dailyCap,3);assert.ok(capped.capacity.days.some(d=>d.used>=501&&d.remaining===0));
});

test('planner backlog and guarded bulk scheduling: explicit rights, audience, stale snapshot and account protection',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000);
 for(let i=0;i<26;i++){
  db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run('back-m'+i,'Backlog '+i+'.mp4',100,'approved',now,'worker');
  db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated) VALUES(?,?,?,?,?,?,?,?,?)").run('back-p'+i,'back-m'+i,i===25?'youtube':'instagram','Backlog '+i,'caption','private',now,'draft',now);
 }
 const path='/api/studio/planner/backlog',get=async(q='')=>(await(await call(e,path+q)).json());
 assert.equal((await call(e,path,{auth:null})).status,401);
 assert.equal((await call(e,path+'?page=-1')).status,400);
 let v=await get();assert.equal(v.total,26);assert.equal(v.rows.length,24);assert.equal(v.media.length,12);
 assert.equal((await get('?page=1')).rows.length,2);assert.equal((await get('?q=Backlog%2025')).rows.length,1);
 const ids=['back-p0','back-p1','back-p25'],expected=ids.map(id=>({id,state:'draft',due:now,updated:now}));
 const d={ids,expected,action:'schedule',confirm:true,rights:true,due:now+3600,interval:15,madeForKids:false},bulk=data=>call(e,'/api/studio/bulk',{method:'POST',data});
 assert.equal((await bulk({...d,rights:false})).status,400);
 assert.equal((await bulk({...d,expected:[expected[1],expected[0],expected[2]]})).status,400);
 db.prepare("UPDATE posts SET updated=? WHERE id='back-p1'").run(now+1);
 const res=await bulk(d);assert.equal(res.status,200);assert.deepEqual((await res.json()).results.map(r=>r.ok),[true,false,false]);
 assert.equal(db.prepare("SELECT state FROM posts WHERE id='back-p0'").get().state,'manual');
 assert.equal(db.prepare("SELECT state FROM posts WHERE id='back-p1'").get().state,'draft');
 assert.equal((await get()).total,25);
 assert.equal((await(await bulk(d)).json()).results[0].ok,false);
});

test('recurring WIB templates: revision guard, exceptions, occupied slot and daily target',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/recurring';
 const start=Math.floor((now+25200)/86400)*86400-25200,day=86400;
 const weekday=i=>new Date((start+i*day+25200)*1000).getUTCDay(),date=i=>new Date((start+i*day+25200)*1000).toISOString().slice(0,10);
 const slots=Array.from({length:7},(_,i)=>({id:'slot'+i,platform:'instagram',accountId:'manual',weekday:i,minute:540,enabled:true}));
 slots.push({id:'yt1',platform:'youtube',accountId:'UC_test',weekday:weekday(1),minute:600,enabled:true});
 const save=d=>call(e,path,{method:'POST',data:d});
 const get=async suffix=>await(await call(e,path+(suffix||''))).json();
 assert.equal((await call(e,path,{auth:null})).status,401);
 assert.equal((await save({revision:0,slots:[...slots,{...slots[0],id:'duplicate'}],exceptions:[]})).status,400);
 assert.equal((await save({revision:0,slots,exceptions:['2026-02-30']})).status,400);
 const res=await save({revision:0,slots,exceptions:[date(0),date(1)]});assert.equal(res.status,200);assert.equal((await res.json()).revision,1);
 assert.equal((await save({revision:0,slots,exceptions:[]})).status,409);
 assert.equal((await get()).timezone,'Asia/Jakarta');
 for(let i=0;i<3;i++)db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run('rec-m'+i,'clip.mp4',100,'approved',now,'worker');
 const insert=db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated) VALUES(?,?,?,?,?,?,?,?,?)");
 insert.run('rec-occupied','rec-m0','instagram','Occupied','','private',start+2*day+540*60,'manual',now);
 insert.run('rec-target','rec-m1','facebook','Target','','private',start+3*day+600*60,'manual',now);
 insert.run('rec-ignore','rec-m2','instagram','Cancelled','','private',start+4*day+540*60,'cancelled',now);
 db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run('studio:prefs',JSON.stringify({dailyTarget:1,timezone:'Asia/Jakarta',cleanup:false}));
 let v=await get('/next?platform=instagram');assert.equal(v.dailyTarget,1);assert.equal(v.slots[0].due,start+4*day+540*60);assert.equal(v.slots[0].date,date(4));
 assert.equal((await get('/next?platform=youtube&accountId=legacy')).slots.length,0);
 v=await get('/next?platform=youtube&accountId=UC_test');assert.ok(v.slots.length);assert.ok(v.slots.every(s=>s.accountId==='UC_test'));
 assert.equal(db.prepare("SELECT COUNT(*) n FROM posts").get().n,3);
 db.prepare("UPDATE settings SET value=? WHERE key='studio:prefs'").run(JSON.stringify({dailyTarget:100}));
 db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run('studio:schedule-policy',JSON.stringify({enabled:true,dailyCap:100,accountCap:1,gapMinutes:60}));
 db.prepare("UPDATE posts SET due=? WHERE id='rec-occupied'").run(start+2*day+510*60);
 v=await get('/next?platform=instagram');assert.equal(v.policyApplied,true);assert.equal(v.slots[0].due,start+3*day+540*60);
 db.prepare("UPDATE settings SET value=? WHERE key='studio:schedule-policy'").run(JSON.stringify({enabled:true,dailyCap:100,accountCap:100,gapMinutes:60}));
 v=await get('/next?platform=instagram');assert.equal(v.slots[0].due,start+3*day+540*60);
 assert.equal((await save({revision:1,slots:[],exceptions:[]})).status,200);
 assert.equal((await get('/next?platform=instagram')).slots.length,0);
});

test('opt-in schedule limits: atomic capacity, same-target spacing, CSV dates and missed recovery',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),start=Math.floor((now+25200)/86400)*86400-25200+2*86400,at=start+36000;
 const route='/api/studio/schedule-policy',post=(p,data)=>call(e,p,{method:'POST',data});
 assert.equal((await call(e,route,{auth:null})).status,401);
 assert.equal((await post(route,{enabled:true,dailyCap:0,accountCap:2,gapMinutes:30})).status,400);
 assert.equal((await post(route,{enabled:true,dailyCap:2,accountCap:2,gapMinutes:30})).status,200);
 for(let i=0;i<5;i++)db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run('policy-m'+i,'clip.mp4',100,'approved',now,'worker');
 const insert=db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated) VALUES(?,?,?,?,?,?,?,?,?)");
 insert.run('policy-old','policy-m0','instagram','Existing','','private',at,'manual',now);
 insert.run('policy-a','policy-m1','instagram','A','','private',now,'draft',now);
 insert.run('policy-b','policy-m2','facebook','B','','private',now,'draft',now);
 insert.run('policy-c','policy-m3','tiktok','C','','private',now-600,'manual',now);
 const preview=await post('/api/studio/planner/import-preview',{rows:[{id:'policy-a',due:at+900},{id:'policy-b',due:at+3600}]});assert.equal(preview.status,200);const p=await preview.json();assert.deepEqual(p.rows.map(r=>r.ok),[false,true]);assert.ok(p.rows[0].reasons.includes('minimum_spacing'));assert.equal(p.advisory,true);
 const bulk=await post('/api/studio/bulk',{action:'schedule',ids:['policy-a','policy-b'],dates:[at+900,at+3600],due:at+900,interval:0,expected:p.rows.map(r=>({id:r.id,state:r.post.state,due:r.post.due,updated:r.post.updated})),confirm:true,rights:true,madeForKids:false});assert.equal(bulk.status,200);assert.deepEqual((await bulk.json()).results.map(r=>r.ok),[false,true]);
 const d={action:'save',mode:'schedule',mediaId:'policy-m4',title:'New',caption:'',privacy:'private',platforms:['facebook'],due:at+7200,rights:true,madeForKids:false,accountId:'legacy'};
 assert.equal((await post('/api/draft',d)).status,409);
 const missed=await(await call(e,'/api/studio/planner/missed')).json();assert.equal(missed.rows[0].id,'policy-c');
 assert.equal((await post('/api/studio/bulk',{action:'schedule',ids:['policy-c'],due:at+86400,interval:0,confirm:true,rights:true})).status,200);
 assert.equal((await(await call(e,'/api/studio/planner/missed')).json()).rows.length,0);
 assert.equal((await post(route,{enabled:false,dailyCap:2,accountCap:2,gapMinutes:30})).status,200);
 assert.equal((await post('/api/draft',d)).status,200);
});

test('scoped Windows agent: identity isolation, no storage, rotation and revocation',async()=>{
 const {e,db}=setup(),env={...e,MEDIA:undefined},path='/api/studio/agents';
 const enroll=id=>call(env,path,{method:'POST',data:{action:'enroll',id,label:'Windows',confirm:true}});
 assert.equal((await call(env,path,{auth:null})).status,401);
 assert.equal((await call(env,path,{method:'POST',headers:{origin:'https://evil.example'},data:{action:'enroll',id:'win1',label:'Windows',confirm:true}})).status,403);
 const a=await(await enroll('win1')).json(),b=await(await enroll('win2')).json();
 assert.match(a.token,/^pfa_[A-Za-z0-9_-]{43}$/);assert.notEqual(a.token,b.token);
 const heartbeat=(token,id='win1')=>call(env,'/api/v1/agent/heartbeat',{auth:null,method:'POST',headers:{authorization:'Bearer '+token},data:{id,state:'blocked_storage',version:'0.7.0',counts:{blocked_storage:2},ffprobe:true,path:'do-not-store'}});
 assert.equal((await heartbeat(a.token,'win2')).status,401);assert.equal((await heartbeat(e.WORKER_TOKEN)).status,401);
 const res=await heartbeat(a.token);assert.equal(res.status,200);assert.equal((await res.json()).storageEnabled,false);
 const progress=(p)=>call(env,'/api/v1/agent/heartbeat',{auth:null,method:'POST',headers:{authorization:'Bearer '+a.token},data:{id:'win1',state:'ready',version:'0.7.5',counts:{blocked_storage:2},ffprobe:true,progress:p}});
 assert.equal((await progress({active:1,confirmedBytes:21,totalBytes:20})).status,400);
 assert.equal((await progress({active:0,confirmedBytes:0,totalBytes:20})).status,400);
 assert.equal((await progress({active:1,confirmedBytes:10,totalBytes:20,path:'do-not-store'})).status,200);
 const pr=(await(await call(env,path)).json()).rows[0].report.progress;assert.deepEqual(pr,{active:1,confirmedBytes:10,totalBytes:20});
 const list=await(await call(env,path)).json();assert.equal(list.rows[0].report.counts.blocked_storage,2);assert.equal(list.rows[0].report.path,undefined);assert.equal(list.rows[0].digest,undefined);
 assert.equal(JSON.stringify(list).includes(a.token),false);assert.equal(db.prepare("SELECT value FROM settings WHERE key='studio:agent:win1'").get().value.includes(a.token),false);
 for(const route of ['/api/v1/posts','/api/state'])assert.equal((await call(env,route,{auth:null,headers:{authorization:'Bearer '+a.token}})).status,401);
 assert.equal((await call(env,'/api/v1/worker/upload',{auth:null,method:'POST',headers:{authorization:'Bearer '+a.token}})).status,401);
 const rotated=await(await enroll('win1')).json();assert.equal((await heartbeat(a.token)).status,401);assert.equal((await heartbeat(rotated.token)).status,200);
 assert.equal((await call(env,path,{method:'POST',data:{action:'revoke',id:'win1',confirm:true}})).status,200);
 assert.equal((await heartbeat(rotated.token)).status,401);assert.equal((await heartbeat(b.token,'win2')).status,200);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM media').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
});

test('scoped agent ingest: opt-in, isolation, resumable parts, verified receipt and R2 disabled',async()=>{
 const {e,db,objects}=setup();e.MAX_STORAGE_BYTES='20000000';const multipart=new Map(),metadata=new Map();let writes=0;
 e.MEDIA.head=async k=>objects.has(k)?{size:objects.get(k).byteLength,customMetadata:metadata.get(k)}:null;
 e.MEDIA.createMultipartUpload=async(k,opt)=>{const uploadId=crypto.randomUUID();multipart.set(uploadId,{k,parts:new Map(),meta:opt.customMetadata});return {uploadId}};
 e.MEDIA.resumeMultipartUpload=(k,id)=>({async uploadPart(n,b){const v=multipart.get(id);assert.equal(v.k,k);writes++;const etag='etag-'+n;v.parts.set(n,{b:new Uint8Array(b),etag});return {partNumber:n,etag}},async complete(parts){const v=multipart.get(id),buffers=parts.map(p=>{const item=v.parts.get(p.partNumber);assert.equal(item.etag,p.etag);return item.b});objects.set(k,await new Blob(buffers).arrayBuffer());metadata.set(k,v.meta);multipart.delete(id);return {size:objects.get(k).byteLength}},async abort(){multipart.delete(id)}});

 const make=async(id,ingest)=>await(await call(e,'/api/studio/agents',{method:'POST',data:{action:'enroll',id,label:id,confirm:true,ingest}})).json();
 const a=await make('a',true),b=await make('b',true),c=await make('c',false);
 const bytes=new Uint8Array(5*1024*1024+17).fill(9),hash=async b=>Buffer.from(await crypto.subtle.digest('SHA-256',b)).toString('hex'),part=bytes.slice(0,5*1024*1024),last=bytes.slice(part.length);
 const data={name:'clip.mp4',size:bytes.length,hashes:[await hash(part),await hash(last)]};
 const send=(agent,action,d,env=e,params='',raw)=>call(env,'/api/v1/agent/ingest/'+action+'?agent='+agent.id+params,{method:'POST',auth:null,data:d,raw,headers:{authorization:'Bearer '+agent.token,...(raw?{'content-type':'application/octet-stream','content-length':String(raw.length)}:{})}});
 assert.equal((await send(c,'start',data)).status,401);
 assert.equal((await send(a,'start',data,{...e,MEDIA:undefined})).status,503);
 const s=await(await send(a,'start',data)).json();assert.equal(s.state,'uploading');assert.equal(s.offset,0);
 assert.equal((await send(b,'complete',{id:s.id})).status,404);
 const p=await send(a,'part',undefined,e,'&id='+s.id+'&part=1',part);assert.equal(p.status,200);assert.equal((await p.json()).offset,part.length);
 assert.equal((await(await send(a,'start',data)).json()).offset,part.length);
 const key='studio:upload:'+s.id,session=()=>JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(key).value),setSession=v=>db.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(v),key);
 const old=session();setSession({...old,expires:1});
 assert.equal((await send(a,'start',data)).status,409);
 assert.equal((await send(c,'start',{...data,recoverExpired:true})).status,401);
 objects.set(s.id,new Uint8Array(12).buffer);
 assert.equal((await send(a,'start',{...data,recoverExpired:true})).status,409);
 assert.ok(multipart.has(old.uploadId));objects.delete(s.id);
 const recovered=await(await send(a,'start',{...data,recoverExpired:true})).json();
 assert.equal(recovered.id,s.id);assert.equal(recovered.offset,0);assert.ok(!multipart.has(old.uploadId));assert.notEqual(session().uploadId,old.uploadId);
 assert.equal((await send(a,'part',undefined,e,'&id='+s.id+'&part=1',part)).status,200);
 assert.equal((await send(a,'part',undefined,e,'&id='+s.id+'&part=2',last)).status,200);
 const final=await(await send(a,'complete',{id:s.id})).json();assert.equal(final.receipt,true);assert.equal(final.state,'review');assert.equal(final.offset,bytes.length);
 assert.equal((await(await send(a,'start',data)).json()).receipt,true);
 const side={id:s.id,metadata:{width:1080,height:1920,codec:'h264'},subtitle:{name:'clip.srt',format:'srt',content:'1\n00:00:00,000 --> 00:00:01,000\nTest'}};
 assert.equal((await send(b,'sidecar',side)).status,404);
 assert.equal((await send(c,'sidecar',side)).status,401);
 assert.equal((await send(a,'sidecar',side,{...e,MEDIA:undefined})).status,503);
 assert.equal((await send(a,'sidecar',{...side,metadata:{width:99999}})).status,400);
 assert.equal((await(await send(a,'sidecar',side)).json()).sidecar,true);
 assert.equal((await(await send(a,'sidecar',side)).json()).unchanged,true);
 assert.equal((await send(a,'sidecar',{...side,metadata:{width:720}})).status,409);
 const asset=await(await call(e,'/api/studio/assets?id='+s.id)).json();assert.equal(asset.asset.width,1080);assert.equal(asset.asset.subtitleName,'clip.srt');
 db.prepare("UPDATE media SET state='approved' WHERE id=?").run(s.id);
 assert.equal((await send(a,'sidecar',side)).status,409);
 db.prepare("UPDATE media SET state='review' WHERE id=?").run(s.id);
 assert.equal(db.prepare('SELECT source FROM media WHERE id=?').get(s.id).source,'openshorts');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 objects.delete(s.id);assert.equal((await send(a,'complete',{id:s.id})).status,409);
});
test('workflow validation, dry run, filtered media, private draft, dedup, history and revision',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/workflows';
 for(const [id,source,state] of [['wf-m1','openshorts','approved'],['wf-m2','browser','approved'],['wf-m3','openshorts','review']])db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,id+'.mp4',100,state,now,source);
 const w={name:'Clips',trigger:'approved_scan',enabled:true,nodes:[{id:'n1',kind:'source',value:'openshorts'},{id:'n2',kind:'draft',platform:'instagram',caption:'Test'}]};
 const post=(suffix,data)=>call(e,path+suffix,{method:'POST',data});
 assert.equal((await call(e,path,{auth:null})).status,401);
 assert.equal((await post('',{action:'save',id:'flow1',revision:0,confirm:true,workflow:{...w,nodes:[...w.nodes].reverse()}})).status,400);
 assert.equal((await post('',{action:'save',id:'flow1',revision:0,confirm:true,workflow:w})).status,200);
 assert.equal((await post('',{action:'save',id:'flow1',revision:0,confirm:true,workflow:w})).status,409);
 const dry=await(await post('/run',{id:'flow1',dryRun:true})).json();assert.equal(dry.dryRun,true);assert.deepEqual(dry.results.map(r=>r.status),['would_create','filtered']);assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 assert.equal((await post('/run',{id:'flow1',dryRun:false})).status,400);
 const run=await(await post('/run',{id:'flow1',dryRun:false,confirm:true})).json();assert.equal(run.created,1);
 assert.equal(db.prepare('SELECT state FROM posts').get().state,'draft');assert.equal(db.prepare('SELECT privacy FROM posts').get().privacy,'private');
 const again=await(await post('/run',{id:'flow1',dryRun:false,confirm:true,mediaId:'wf-m1'})).json();assert.equal(again.created,0);
 const history=await(await call(e,path+'/history')).json();assert.equal(history.rows.length,2);const saved=history.rows.find(r=>r.id===run.id);assert.equal(saved.evidence,'atomic');assert.equal(saved.created,1);assert.equal(saved.definition.nodes[1].platform,'instagram');assert.ok(saved.results.some(v=>v.status==='created'));
 assert.equal((await post('',{action:'delete',id:'flow1',revision:1,confirm:true})).status,200);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,1);
 db.prepare('DELETE FROM posts').run();
 const after=(await(await call(e,path+'/history')).json()).rows.find(r=>r.id===run.id);assert.deepEqual(after,saved);
 const old={id:'old-run',workflowId:'old',name:'Legacy',revision:1,at:now-1,automatic:false,results:[{mediaId:'wf-m1',name:'legacy',steps:[],status:'pending',postId:'missing'}]};
 db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('studio:workflow-run:old-run',JSON.stringify(old));
 const legacy=(await(await call(e,path+'/history')).json()).rows.find(r=>r.id==='old-run');assert.equal(legacy.evidence,'legacy');assert.equal(legacy.results[0].status,'unknown_legacy');
 assert.equal((await call(e,path+'/history?offset=1')).status,400);
 for(let i=0;i<22;i++)db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('studio:workflow-run:page-'+i,JSON.stringify({...old,id:'page-'+i,at:now-2-i}));
 const first=await(await call(e,path+'/history')).json();assert.equal(first.rows.length,20);assert.equal(first.hasMore,true);
 const second=await(await call(e,path+'/history?offset=20')).json();assert.equal(second.rows.length,5);assert.equal(second.hasMore,false);assert.ok(second.rows.every(r=>!first.rows.some(q=>q.id===r.id)));
});


test('branching graph: true/false actions, cycle/unreachable rejection and immutable graph evidence',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/workflows';
 for(const [id,source] of [['graph-a','openshorts'],['graph-b','browser']])db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,id+'.mp4',100,'approved',now,source);
 const nodes=[{id:'cond',kind:'source',value:'openshorts'},{id:'yes',kind:'draft',platform:'instagram',caption:'A'},{id:'no',kind:'draft',platform:'facebook',caption:'B'}],graph={entry:'cond',edges:[{from:'cond',port:'true',to:'yes'},{from:'cond',port:'false',to:'no'}]};
 const w={name:'Branch',trigger:'approved_scan',enabled:true,nodes,graph};
 assert.equal((await call(e,path,{method:'POST',data:{action:'save',id:'bad-layout',revision:0,confirm:true,workflow:{...w,graph:{...graph,layout:{cond:{x:-1,y:20}}}}}})).status,400);
 const post=(suffix,data)=>call(e,path+suffix,{method:'POST',data});const save=workflow=>post('',{action:'save',id:'branch',revision:0,confirm:true,workflow});
 assert.equal((await save({...w,graph:{...graph,edges:graph.edges.slice(0,1)}})).status,400);
 assert.equal((await save({...w,graph:{...graph,edges:[...graph.edges,{from:'yes',port:'true',to:'cond'}]}})).status,400);
 const cycleNodes=[{id:'cond',kind:'source',value:'openshorts'},{id:'cond2',kind:'tag',value:'x'},nodes[1]];
 assert.equal((await save({...w,nodes:cycleNodes,graph:{entry:'cond',edges:[{from:'cond',port:'true',to:'cond2'},{from:'cond2',port:'true',to:'cond'},{from:'cond',port:'false',to:'yes'}]}})).status,400);
 graph.layout={cond:{x:30,y:40},yes:{x:300,y:100},no:{x:300,y:220}};
 assert.equal((await save(w)).status,200);
 const dry=await(await post('/run',{id:'branch',dryRun:true})).json();assert.deepEqual(dry.results.map(r=>[r.steps[0].branch,r.platform,r.status]),[['true','instagram','would_create'],['false','facebook','would_create']]);assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 const run=await(await post('/run',{id:'branch',dryRun:false,confirm:true})).json();assert.equal(run.created,2);assert.deepEqual(db.prepare('SELECT platform,privacy,state FROM posts ORDER BY platform').all().map(r=>[r.platform,r.privacy,r.state]),[['facebook','private','draft'],['instagram','private','draft']]);
 const saved=(await(await call(e,path+'/history')).json()).rows.find(r=>r.id===run.id);assert.deepEqual(saved.definition.graph,graph);assert.equal(saved.created,2);
 const again=await(await post('/run',{id:'branch',dryRun:false,confirm:true})).json();assert.equal(again.created,0);
 const before=db.prepare("SELECT COUNT(*) n FROM settings WHERE key LIKE 'studio:workflow:%'").get().n;
 const preview=await post('/validate',{workflow:{...w,enabled:true,secret:'not retained',nodes:w.nodes.map(n=>({...n,unexpected:'ignore'}))}});
 assert.equal(preview.status,200);const imported=(await preview.json()).workflow;
 assert.equal(imported.enabled,false);assert.equal(imported.secret,undefined);assert.equal(imported.nodes[0].unexpected,undefined);assert.deepEqual(imported.graph,w.graph);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM settings WHERE key LIKE 'studio:workflow:%'").get().n,before);
 assert.equal((await post('/validate',{workflow:{...w,graph:{...graph,entry:'missing'}}})).status,400);
 assert.equal((await call(e,path+'/validate',{method:'POST',auth:null,data:{workflow:w}})).status,401);
});


test('durable owner approval: migration gate, snapshot, dedup, reject, stale and atomic private draft',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/workflows';
 for(const id of ['approval-a','approval-b','approval-c'])db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,id+'.mp4',100,'approved',now,'openshorts');
 const w={name:'Approval workflow',trigger:'manual',enabled:true,requireApproval:true,nodes:[{id:'draft',kind:'draft',platform:'youtube',caption:'Review'}]};
 const post=(suffix,data)=>call(e,path+suffix,{method:'POST',data});
 const save=(workflow=w,revision=0)=>post('',{action:'save',id:'approval-workflow',revision,confirm:true,workflow});
 const run=(mediaId,dryRun=false)=>post('/run',{id:'approval-workflow',mediaId,dryRun,confirm:true});
 const action=(id,action)=>post('/approvals',{id,action,confirm:true});
 assert.equal((await(await call(e,path)).json()).approvalReady,false);
 assert.equal((await save()).status,503);
 assert.equal((await call(e,path+'/approvals')).status,503);
 db.exec(readFileSync(new URL('../migrations/0003_workflow_approvals.sql',import.meta.url),'utf8'));
 assert.equal((await(await call(e,path)).json()).approvalReady,true);
 assert.equal((await save({...w,trigger:'approved_scan'})).status,400);
 assert.equal((await save()).status,200);
 assert.equal((await call(e,path+'/approvals',{auth:null})).status,401);
 assert.equal((await run('approval-a',true)).status,200);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM workflow_approvals').get().n,0);
 const a=(await(await run('approval-a')).json()).approval;assert.equal(a.state,'pending');
 assert.equal((await(await run('approval-a')).json()).approval.id,a.id);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 assert.equal((await post('/approvals',{id:a.id,action:'approve',confirm:false})).status,400);
 const approved=(await(await action(a.id,'approve')).json()).approval;assert.equal(approved.state,'approved');assert.equal(approved.result.created,1);assert.equal(approved.result.approvalId,a.id);
 assert.equal((await(await action(a.id,'approve')).json()).approval.runId,approved.runId);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,1);
 assert.equal(db.prepare('SELECT state FROM posts').get().state,'draft');assert.equal(db.prepare('SELECT privacy FROM posts').get().privacy,'private');
 const b=(await(await run('approval-b')).json()).approval;
 db.prepare("UPDATE media SET name='changed.mp4' WHERE id='approval-b'").run();
 assert.equal((await action(b.id,'approve')).status,409);
 assert.equal((await run('approval-b')).status,409);
 assert.equal((await(await action(b.id,'reject')).json()).approval.state,'rejected');
 assert.equal((await action(b.id,'approve')).status,409);
 const c=(await(await run('approval-c')).json()).approval;
 assert.equal((await save({...w,name:'Revision 2'},1)).status,200);
 assert.equal((await action(c.id,'approve')).status,409);
 assert.equal((await action(c.id,'reject')).status,200);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,1);
 const list=await(await call(e,path+'/approvals')).json();assert.equal(list.total,3);assert.equal(list.pending,0);
 assert.equal(list.rows.find(r=>r.id===a.id).result.created,1);
});

test('local cancellation never hides remote evidence; preview simulates earlier accepted rows',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),at=Math.floor((now+25200)/86400)*86400-25200+2*86400+36000;
 const post=(p,data)=>call(e,p,{method:'POST',data});
 for(let i=0;i<5;i++){
  db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run('safe-m'+i,'clip.mp4',100,'approved',now,'worker');
  db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated) VALUES(?,?,?,?,?,?,?,?,?)").run('safe-p'+i,'safe-m'+i,'instagram','Clip','','private',at,i<2?'scheduled':'draft',now);
 }
 db.prepare("UPDATE posts SET remote_id='remote' WHERE id='safe-p0'").run();
 db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run('studio:remote:safe-p1','{}');
 assert.equal((await post('/api/post/action',{id:'safe-p0',action:'cancel'})).status,409);
 assert.equal((await post('/api/draft',{id:'safe-p0',action:'cancel'})).status,409);
 assert.equal((await post('/api/draft',{...schedule('safe-m0',['instagram']),id:'safe-p0',action:'save',mode:'draft'})).status,409);
 const remotePreview=await(await post('/api/studio/planner/import-preview',{rows:[{id:'safe-p0',due:at+3600}]})).json();
 assert.deepEqual(remotePreview.rows[0].reasons,['locked_or_missing']);
 const remoteBulk=await(await post('/api/studio/bulk',{action:'schedule',ids:['safe-p0'],due:at+3600,interval:0,rights:true,confirm:true})).json();assert.equal(remoteBulk.results[0].ok,false);
 const cancel=await(await post('/api/studio/bulk',{action:'cancel',ids:['safe-p0','safe-p1','safe-p4'],confirm:true})).json();
 assert.deepEqual(cancel.results.map(r=>r.ok),[false,false,true]);
 db.prepare("UPDATE posts SET state='cancelled' WHERE id IN ('safe-p0','safe-p1')").run();
 await post('/api/studio/schedule-policy',{enabled:true,dailyCap:10,accountCap:10,gapMinutes:30});
 const preview=await(await post('/api/studio/planner/import-preview',{rows:[{id:'safe-p2',due:at},{id:'safe-p3',due:at+600}]})).json();
 assert.deepEqual(preview.rows.map(r=>r.ok),[true,false]);assert.ok(preview.rows[1].reasons.includes('minimum_spacing'));
 assert.equal(db.prepare("SELECT COUNT(*) n FROM posts WHERE state='draft'").get().n,2);
 db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run('studio:deleting:safe-m2','{}');
 const blocked=await(await post('/api/studio/planner/import-preview',{rows:[{id:'safe-p2',due:at}]})).json();
 assert.deepEqual(blocked.rows[0].reasons,['media_not_approved']);
 assert.equal((await post('/api/draft',{...schedule('safe-m2',['facebook']),action:'save',mode:'draft'})).status,409);
 db.prepare("UPDATE media SET state='review' WHERE id='safe-m2'").run();
 assert.equal((await post('/api/review',{id:'safe-m2',state:'approved'})).status,409);
 const review=await(await post('/api/studio/bulk',{ids:['safe-m2'],action:'approve',confirm:true})).json();assert.equal(review.results[0].ok,false);
 assert.equal((await post('/api/studio/library/assign',{ids:['safe-m2'],collectionId:null})).status,200);
});

test('durable workflow jobs: migration gate, replay, pause, expired lease, cancellation, stale snapshot and bounded retry',async()=>{
 const {e,db}=setup(),path='/api/studio/workflows';let time=Math.floor(Date.now()/1000);
 const x={now:()=>time,id:()=>crypto.randomUUID(),one:(e,q,...a)=>e.DB.prepare(q).bind(...a).first(),all:async(e,q,...a)=>(await e.DB.prepare(q).bind(...a).all()).results,run:(e,q,...a)=>e.DB.prepare(q).bind(...a).run(),error:(message,status=400)=>Object.assign(Error(message),{status})};
 for(const id of ['job-a','job-b','job-c','job-d','job-e'])db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,id+'.mp4',100,'approved',time,'openshorts');
 const w={name:'Queue workflow',trigger:'manual',enabled:true,nodes:[{id:'draft',kind:'draft',platform:'youtube',caption:'Queued'}]};
 const post=(suffix,data)=>call(e,path+suffix,{method:'POST',data});
 const save=await post('',{action:'save',id:'queue-flow',revision:0,confirm:true,workflow:w});assert.equal(save.status,200);
 const enqueue=(id,mediaId)=>post('/jobs',{action:'enqueue',id,workflowId:'queue-flow',revision:1,mediaId,confirm:true});
 const action=(id,action)=>post('/jobs',{id,action,confirm:true});
 assert.equal((await(await call(e,path)).json()).jobsReady,false);
 assert.equal((await enqueue('req-a','job-a')).status,503);
 await workflowJobTick(e,x);
 db.exec(readFileSync(new URL('../migrations/0004_workflow_jobs.sql',import.meta.url),'utf8'));
 assert.equal((await(await call(e,path)).json()).jobsReady,true);
 assert.equal((await call(e,path+'/jobs',{auth:null})).status,401);
 const a=(await(await enqueue('req-a','job-a')).json()).job;assert.equal(a.state,'queued');
 assert.equal((await(await enqueue('req-a','job-a')).json()).job.id,a.id);
 assert.equal((await enqueue('req-a','job-b')).status,409);
 await workflowJobTick(e,x);assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 db.prepare("UPDATE settings SET value='0' WHERE key='paused'").run();
 await workflowJobTick({...e,MEDIA:undefined},x);assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 db.prepare("UPDATE workflow_jobs SET state='running',attempts=1,claim='old-claim',lease_until=? WHERE id='req-a'").run(time-1);
 await workflowJobTick(e,x);
 let r=db.prepare("SELECT * FROM workflow_jobs WHERE id='req-a'").get();assert.equal(r.state,'succeeded');assert.equal(r.attempts,2);assert.equal(JSON.parse(r.result_json).created,1);
 assert.equal(db.prepare("SELECT state FROM posts").get().state,'draft');assert.equal(db.prepare("SELECT privacy FROM posts").get().privacy,'private');
 await workflowJobTick(e,x);assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,1);
 assert.equal((await action('req-a','cancel')).status,409);
 await enqueue('req-b','job-b');assert.equal((await(await action('req-b','cancel')).json()).job.state,'cancelled');
 await enqueue('req-c','job-c');time=Math.max(time,db.prepare("SELECT next_try FROM workflow_jobs WHERE id='req-c'").get().next_try);db.prepare("UPDATE media SET name='changed' WHERE id='job-c'").run();await workflowJobTick(e,x);
 r=db.prepare("SELECT * FROM workflow_jobs WHERE id='req-c'").get();assert.equal(r.state,'failed');assert.equal(r.error,'snapshot_changed');assert.equal((await action('req-c','retry')).status,409);
 await enqueue('req-d','job-d');db.prepare("UPDATE workflow_jobs SET state='running',attempts=3,lease_until=? WHERE id='req-d'").run(time-1);
 await workflowJobTick(e,x);assert.equal(db.prepare("SELECT state FROM workflow_jobs WHERE id='req-d'").get().state,'failed');
 assert.equal((await(await action('req-d','retry')).json()).job.state,'queued');
 time=Math.max(time,db.prepare("SELECT next_try FROM workflow_jobs WHERE id='req-d'").get().next_try);
 await workflowJobTick(e,x);assert.equal(db.prepare("SELECT state FROM workflow_jobs WHERE id='req-d'").get().state,'succeeded');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,2);
 const list=await(await call(e,path+'/jobs')).json();assert.equal(list.active,0);assert.equal(list.total,4);
 assert.ok(list.rows.every(j=>j.claim===undefined&&j.workflow_json===undefined));
 const detail=await(await call(e,path+'/history/detail?id='+encodeURIComponent(list.rows.find(j=>j.id==='req-a').runId))).json();assert.equal(detail.run.jobId,'req-a');assert.equal(detail.run.definition.nodes[0].caption,'Queued');assert.equal(detail.run.evidence,'atomic');
 assert.equal((await call(e,path+'/history/detail?id=missing')).status,404);
 assert.equal((await call(e,path+'/history/detail?id='+encodeURIComponent(detail.run.id),{auth:null})).status,401);
 assert.equal((await call(e,path+'/jobs?offset=1')).status,400);
 for(let i=0;i<51;i++)db.prepare("INSERT INTO workflow_jobs(id,workflow_id,revision,media_id,workflow_json,media_json,state,created,updated,next_try) VALUES(?,?,?,?,?,?,'cancelled',?,?,?)").run('page-'+i,'queue-flow',1,'job-a',JSON.stringify(w),'[]',time+i,time+i,time+i);
 const first=await(await call(e,path+'/jobs')).json(),second=await(await call(e,path+'/jobs?offset=50')).json();assert.equal(first.rows.length,50);assert.equal(first.hasMore,true);assert.equal(second.rows.length,5);assert.equal(second.hasMore,false);assert.equal(first.capacity,200);assert.ok(second.rows.every(r=>!first.rows.some(q=>q.id===r.id)));
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,2);
});

test('multi-action path: sequential drafts, duplicate platform rejection, dry-run and approval snapshot',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/workflows';
 for(const id of ['multi-a','multi-b'])db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,id+'.mp4',100,'approved',now,'openshorts');
 const nodes=[{id:'one',kind:'draft',platform:'youtube',caption:'A'},{id:'two',kind:'draft',platform:'instagram',caption:'B'},{id:'three',kind:'draft',platform:'facebook',caption:'C'}],graph={entry:'one',edges:[{from:'one',port:'next',to:'two'},{from:'two',port:'next',to:'three'}]};
 const w={name:'Multi',trigger:'manual',enabled:true,nodes,graph},post=(suffix,data)=>call(e,path+suffix,{method:'POST',data});
 const save=(id,workflow)=>post('',{action:'save',id,revision:0,confirm:true,workflow});
 assert.equal((await save('invalid',{...w,nodes:[nodes[0],{...nodes[1],platform:'youtube'},nodes[2]]})).status,400);
 assert.equal((await save('multi',w)).status,200);
 const run=(id,mediaId,dryRun)=>post('/run',{id,mediaId,dryRun,confirm:true});
 const dry=await(await run('multi','multi-a',true)).json();assert.deepEqual(dry.results.map(r=>r.platform),['youtube','instagram','facebook']);assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 const actual=await(await run('multi','multi-a',false)).json();assert.equal(actual.created,3);
 assert.equal((await(await run('multi','multi-a',false)).json()).created,0);
 db.exec(readFileSync(new URL('../migrations/0003_workflow_approvals.sql',import.meta.url),'utf8'));
 assert.equal((await save('multi-approval',{...w,requireApproval:true})).status,200);
 const pending=(await(await run('multi-approval','multi-b',false)).json()).approval;assert.equal(pending.preview.actions.length,3);assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,3);
 const approved=(await(await post('/approvals',{id:pending.id,action:'approve',confirm:true})).json()).approval;assert.equal(approved.result.created,3);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM posts WHERE privacy='private' AND state='draft'").get().n,6);
});

test('edit scratch autosave never modifies posts; exact baseline protects same-second edits',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/cloud-drafts';
 db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run('edit-m','clip.mp4',100,'approved',now,'worker');
 db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated) VALUES(?,?,?,?,?,?,?,?,?)").run('edit-p','edit-m','instagram','Original','Old','private',now,'draft',now);
 const base={title:'Original',caption:'Old',privacy:'private',due:now,updated:now,state:'draft',made_for_kids:0};
 const snapshot={postId:'edit-p',base,mediaId:'edit-m',accountId:'legacy',platforms:['instagram'],title:'Edited',caption:'New',privacy:'private',mode:'draft',scheduled:'',madeForKids:false};
 const save=(revision,s=snapshot,id='edit-scratch')=>call(e,path,{method:'POST',data:{action:'save',id,revision,snapshot:s}});
 assert.equal((await save(0)).status,200);
 assert.equal(db.prepare("SELECT title FROM posts WHERE id='edit-p'").get().title,'Original');
 assert.equal((await save(1,{...snapshot,base:{...base,title:'Other'}})).status,409);
 assert.equal((await save(1,{...snapshot,title:'Edited again'})).status,200);
 const detail=await(await call(e,path+'/detail?id=edit-scratch')).json();assert.equal(detail.snapshot.postId,'edit-p');assert.deepEqual(detail.snapshot.base,base);
 const apply=()=>call(e,'/api/draft',{method:'POST',data:{...schedule('edit-m',['instagram']),action:'save',mode:'draft',id:'edit-p',title:'Edited',expected:base}});
 db.prepare("UPDATE posts SET caption='Other device' WHERE id='edit-p'").run();
 assert.equal((await apply()).status,409);
 assert.equal((await save(0,snapshot,'stale-copy')).status,409);
 db.prepare("UPDATE posts SET caption='Old' WHERE id='edit-p'").run();
 assert.equal((await apply()).status,200);assert.equal(db.prepare("SELECT title FROM posts WHERE id='edit-p'").get().title,'Edited');
 assert.equal((await apply()).status,409);
});

test('opt-in durable approved scan queues once per snapshot; no publish, cancellation and lease recovery',async()=>{
 const {e,db}=setup(),path='/api/studio/workflows';let time=Math.floor(Date.now()/1000);
 const x={now:()=>time,id:()=>crypto.randomUUID(),one:(e,q,...a)=>e.DB.prepare(q).bind(...a).first(),all:async(e,q,...a)=>(await e.DB.prepare(q).bind(...a).all()).results,run:(e,q,...a)=>e.DB.prepare(q).bind(...a).run(),error:(message,status=400)=>Object.assign(Error(message),{status})};
 for(const id of ['cron-a','cron-b'])db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,id+'.mp4',100,'approved',time,'openshorts');
 const w={name:'Cron',trigger:'approved_scan',enabled:true,durableCron:true,nodes:[{id:'draft',kind:'draft',platform:'youtube',caption:'Cron'}]};
 const save=workflow=>call(e,path,{method:'POST',data:{action:'save',id:'cron-flow',revision:0,confirm:true,workflow}});
 assert.equal((await save(w)).status,503);
 db.exec(readFileSync(new URL('../migrations/0004_workflow_jobs.sql',import.meta.url),'utf8'));
 assert.equal((await save({...w,trigger:'manual'})).status,400);assert.equal((await save(w)).status,200);
 await workflowTick(e,x);assert.equal(db.prepare('SELECT COUNT(*) n FROM workflow_jobs').get().n,0);
 db.prepare("UPDATE settings SET value='0' WHERE key='paused'").run();
 time+=300;await workflowTick(e,x);await workflowTick(e,x);
 let jobs=db.prepare("SELECT * FROM workflow_jobs").all();assert.equal(jobs.length,1);assert.equal(jobs[0].media_id,'cron-a');assert.equal(jobs[0].state,'queued');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 const first=jobs[0].id;assert.equal((await call(e,path+'/jobs',{method:'POST',data:{id:first,action:'cancel',confirm:true}})).status,200);
 time+=300;await workflowTick(e,x);
 jobs=db.prepare("SELECT * FROM workflow_jobs").all();assert.equal(jobs.length,2);
 const second=jobs.find(j=>j.media_id==='cron-b').id;
 db.prepare("UPDATE workflow_jobs SET state='running',attempts=1,claim='old',lease_until=? WHERE id=?").run(time-1,second);
 await workflowJobTick(e,x);
 const done=db.prepare("SELECT * FROM workflow_jobs WHERE id=?").get(second);assert.equal(done.state,'succeeded');assert.equal(done.attempts,2);assert.equal(JSON.parse(done.result_json).automatic,true);assert.equal(JSON.parse(done.result_json).created,1);
 for(let i=0;i<3;i++){time+=300;await workflowTick(e,x)}
 assert.equal(db.prepare('SELECT COUNT(*) n FROM workflow_jobs').get().n,2);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM posts WHERE state='draft' AND privacy='private'").get().n,1);
 assert.equal((await(await call(e,path+'/jobs')).json()).rows.every(j=>j.automatic),true);
});

test('workflow archives retain terminal evidence and replay; only live records count against capacity',async()=>{
 const {e,db}=setup(),path='/api/studio/workflows',now=Math.floor(Date.now()/1000);
 db.exec(readFileSync(new URL('../migrations/0003_workflow_approvals.sql',import.meta.url),'utf8'));
 db.exec(readFileSync(new URL('../migrations/0004_workflow_jobs.sql',import.meta.url),'utf8'));
 const w={name:'Archive test',trigger:'manual',enabled:true,nodes:[{id:'draft',kind:'draft',platform:'youtube',caption:'Test'}]};
 db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run('arch-m','clip.mp4',100,'approved',now,'worker');
 const post=(suffix,data)=>call(e,path+suffix,{method:'POST',data});
 assert.equal((await post('',{action:'save',id:'arch-flow',revision:0,confirm:true,workflow:w})).status,200);
 const job=(id,action)=>post('/jobs',{id,action,confirm:true});
 const enqueue=id=>post('/jobs',{id,action:'enqueue',confirm:true,workflowId:'arch-flow',revision:1,mediaId:'arch-m'});
 assert.equal((await enqueue('arch-one')).status,200);
 assert.equal((await job('arch-one','archive')).status,503);
 db.exec(readFileSync(new URL('../migrations/0005_workflow_archives.sql',import.meta.url),'utf8'));
 assert.equal((await job('arch-one','archive')).status,409);
 assert.equal((await job('arch-one','cancel')).status,200);
 assert.equal((await job('arch-one','archive')).status,200);
 assert.equal((await job('arch-one','archive')).status,200);
 assert.equal((await(await enqueue('arch-one')).json()).job.state,'cancelled');
 let live=await(await call(e,path+'/jobs')).json(),archive=await(await call(e,path+'/jobs?view=archive')).json();
 assert.equal(live.total,0);assert.equal(archive.total,1);assert.equal(archive.rows[0].id,'arch-one');assert.equal(live.archivedTotal,1);
 assert.equal((await call(e,path+'/jobs?view=archive',{auth:null})).status,401);
 for(let i=0;i<200;i++)db.prepare("INSERT INTO workflow_jobs(id,workflow_id,revision,media_id,workflow_json,media_json,state,created,updated,next_try) VALUES(?,?,?,?,?,?,'failed',?,?,?)").run('arch-'+i,'arch-flow',1,'arch-m',JSON.stringify(w),'[]',now,now,now);
 assert.equal((await enqueue('arch-extra')).status,409);
 assert.equal((await job('arch-0','archive')).status,200);
 assert.equal((await enqueue('arch-extra')).status,200);
 assert.equal((await job('arch-0','retry')).status,409);
 const approval={...w,requireApproval:true};
 assert.equal((await post('',{action:'save',id:'approval-arch',revision:0,confirm:true,workflow:approval})).status,200);
 const pending=(await(await post('/run',{id:'approval-arch',mediaId:'arch-m',dryRun:false,confirm:true})).json()).approval;
 const approve=action=>post('/approvals',{id:pending.id,action,confirm:true});
 assert.equal((await approve('archive')).status,409);
 assert.equal((await approve('reject')).status,200);assert.equal((await approve('archive')).status,200);
 assert.equal((await(await approve('reject')).json()).approval.state,'rejected');
 assert.equal((await(await call(e,path+'/approvals')).json()).total,0);
 assert.equal((await(await call(e,path+'/approvals?view=archive')).json()).rows[0].id,pending.id);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
});


test('workspace IANA timezone: DST bounds and ambiguous wall times, capacity and atomic timezone guard',async()=>{
 const {dayBounds,wallParse,zoneDayStart}=await import('../src/timezone.js');
 assert.equal(dayBounds(Date.parse('2027-03-14T12:00:00Z')/1000,'America/New_York').end-dayBounds(Date.parse('2027-03-14T12:00:00Z')/1000,'America/New_York').start,23*3600);
 assert.equal(dayBounds(Date.parse('2027-11-07T12:00:00Z')/1000,'America/New_York').end-dayBounds(Date.parse('2027-11-07T12:00:00Z')/1000,'America/New_York').start,25*3600);
 assert.ok(Number.isNaN(wallParse('2027-03-14T02:30','America/New_York')));
 assert.ok(Number.isNaN(wallParse('2027-11-07T01:30','America/New_York')));
 assert.equal(wallParse('2027-03-14T03:30','America/New_York'),Date.parse('2027-03-14T07:30:00Z'));
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),tz='America/New_York',start=zoneDayStart('2027-03-14',tz),end=zoneDayStart('2027-03-15',tz);
 db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run('studio:prefs',JSON.stringify({timezone:tz,dailyTarget:3}));
 for(let i=0;i<2;i++){db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run('tz-m'+i,'clip.mp4',100,'approved',now,'worker');db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated) VALUES(?,?,?,?,?,?,?,?,?)").run('tz-p'+i,'tz-m'+i,'instagram','TZ','','private',i?end:start,'manual',now)}
 const plan=await(await call(e,'/api/studio/planner?from='+start+'&to='+end)).json();assert.equal(plan.capacity.timezone,tz);assert.deepEqual(plan.capacity.days.map(d=>[d.date,d.used]),[['2027-03-14',1]]);
 const {scheduleGuard}=await import('../src/schedule-policy.js');const g=scheduleGuard(start,'instagram','legacy','',tz);assert.equal(db.prepare('SELECT '+g.sql+' AS ok').get(...g.args).ok,1);
 db.prepare("UPDATE settings SET value=? WHERE key='studio:prefs'").run(JSON.stringify({timezone:'Asia/Jakarta'}));assert.equal(db.prepare('SELECT '+g.sql+' AS ok').get(...g.args).ok,0);
});


test('gated YouTube subtitle delivery: explicit scope, pinned video, durable intent, receipt and no replay',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/job/subtitle';
 const start=await call(e,'/api/oauth/start',{method:'POST',data:{}});const auth=new URL((await start.json()).url);assert.ok(!auth.searchParams.get('scope').includes('youtube.force-ssl'));
 const enabled={...e,ENABLE_YOUTUBE_CAPTIONS:'1'};const oauth=await call(enabled,'/api/oauth/start',{method:'POST',data:{}}),u=new URL((await oauth.json()).url);assert.ok(u.searchParams.get('scope').includes('youtube.force-ssl'));assert.equal((await call(enabled,'/api/oauth/callback?code=x&state='+u.searchParams.get('state'))).status,303);
 let calls=0,track=null,ambiguous=false,remote='test-video';const previous=globalThis.fetch;
 enabled.PF_FETCH=async(url,opts={})=>{const s=String(url);if(new URL(s).pathname==='/youtube/v3/captions')return js({items:track?[track]:[]});if(new URL(s).pathname==='/upload/youtube/v3/captions'){calls++;assert.equal(opts.method,'POST');assert.match(opts.headers['content-type'],/multipart\/related/);assert.ok(opts.body.includes('Caption text'));const snippet=JSON.parse(opts.body.split('\r\n')[3]).snippet;track={id:'caption-track',snippet:{...snippet,status:'serving'}};if(ambiguous)throw Error('network');return js(track)}return previous(url,opts)};
 for(let i=0;i<2;i++){
 remote='test-video-'+i;const id='sub-p'+i,m='sub-m'+i;db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(m,'clip.mp4',100,'approved',now,'worker');
 db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated,remote_id) VALUES(?,?,?,?,?,?,?,?,?,?)").run(id,m,'youtube','Clip','','private',now,'published',now,remote);
 db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run('studio:remote:'+id,JSON.stringify({state:'published',remoteId:remote,channelId:'UC_mock_channel'}));
 db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run('studio:asset:'+m,JSON.stringify({subtitle:{name:'clip.srt',format:'srt',content:'1\n00:00:00,000 --> 00:00:01,000\nCaption text'}}));
 const post=(data,env=enabled)=>call(env,path,{method:'POST',data:{id,action:'deliver',language:'id',confirm:true,...data}});
 assert.equal((await post({},e)).status,503);assert.equal((await call(enabled,path+'?id='+id,{auth:null})).status,401);
 assert.equal((await post({confirm:false})).status,400);
 track=null;ambiguous=i===1;
 const before=calls,r=await post({});assert.equal(r.status,ambiguous?502:200,await r.clone().text());
 assert.equal(calls,before+1);
 const replay=await(await post({})).json();assert.equal(replay.record.state,ambiguous?'intent':'acknowledged');assert.equal(calls,before+1);
 const check=await(await post({action:'check'})).json();assert.equal(check.record.state,ambiguous?'found_unverified':'acknowledged');assert.equal(check.record.trackId,'caption-track');assert.equal(calls,before+1);
 assert.equal(db.prepare('SELECT state FROM posts WHERE id=?').get(id).state,'published');
 }
});


test('workflow technical conditions: validated filename, duration, orientation, missing metadata and stale approval',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/workflows';
 for(const id of ['tech-a','tech-b','tech-c'])db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,'CLIP-'+id+'.mp4',100,'approved',now,'browser');
 const asset=(id,v)=>db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run('studio:asset:'+id,JSON.stringify(v));
 asset('tech-a',{width:1080,height:1920,duration:45,subtitle:{content:'not in snapshot'}});
 asset('tech-b',{width:1920,height:1080,duration:45});
 const nodes=[{id:'file',kind:'filename',value:'CLIP'},{id:'length',kind:'duration',value:60},{id:'shape',kind:'orientation',value:'portrait'},{id:'draft',kind:'draft',platform:'instagram',caption:'Test'}];
 const w={name:'Technical',trigger:'manual',enabled:true,nodes};
 const post=(suffix,data)=>call(e,path+suffix,{method:'POST',data});
 for(const node of [{id:'length',kind:'duration',value:0},{id:'shape',kind:'orientation',value:'other'},{id:'file',kind:'filename',value:' '}])assert.equal((await post('/validate',{workflow:{...w,nodes:nodes.map(n=>n.id===node.id?node:n)}})).status,400);
 assert.equal((await post('',{action:'save',id:'tech',revision:0,confirm:true,workflow:w})).status,200);
 for(const [id,expected] of [['tech-a','would_create'],['tech-b','filtered'],['tech-c','filtered']]){
  const r=await post('/run',{id:'tech',dryRun:true,mediaId:id});assert.equal(r.status,200);assert.equal((await r.json()).results[0].status,expected);
 }
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 const live=await post('/run',{id:'tech',dryRun:false,confirm:true,mediaId:'tech-a'});assert.equal(live.status,200);assert.equal((await live.json()).created,1);
 assert.equal(db.prepare('SELECT privacy FROM posts').get().privacy,'private');
 assert.equal((await post('/run',{id:'tech',dryRun:false,confirm:true,mediaId:'tech-b'})).status,200);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,1);
 // Pending approvals bind only the technical projection, not private sidecar contents.
 db.exec(readFileSync(new URL('../migrations/0003_workflow_approvals.sql',import.meta.url),'utf8'));
 db.exec(readFileSync(new URL('../migrations/0004_workflow_jobs.sql',import.meta.url),'utf8'));
 asset('tech-b',{width:1080,height:1920,duration:45,subtitle:{content:'not in snapshot'}});
 assert.equal((await post('',{action:'save',id:'tech-approval',revision:0,confirm:true,workflow:{...w,requireApproval:true}})).status,200);
 const requested=await post('/run',{id:'tech-approval',dryRun:false,confirm:true,mediaId:'tech-b'});assert.equal(requested.status,200);
 const approval=(await requested.json()).approval;
 const snapshot=db.prepare('SELECT media_json FROM workflow_approvals WHERE id=?').get(approval.id).media_json;
 assert.ok(!snapshot.includes('not in snapshot'));assert.deepEqual(JSON.parse(JSON.parse(snapshot)[5]),[1080,1920,45]);
 asset('tech-b',{width:1080,height:1920,duration:90});
 assert.equal((await post('/approvals',{id:approval.id,action:'approve',confirm:true})).status,409);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,1);
 asset('tech-c',{width:1080,height:1920,duration:45});
 const queued=await post('/jobs',{action:'enqueue',id:'tech-job',workflowId:'tech',revision:1,mediaId:'tech-c',confirm:true});assert.equal(queued.status,200);
 asset('tech-c',{width:1920,height:1080,duration:45});
 db.prepare("UPDATE settings SET value='0' WHERE key='paused'").run();
 const x={now:()=>now+10,id:()=>crypto.randomUUID(),one:(e,q,...a)=>e.DB.prepare(q).bind(...a).first(),all:async(e,q,...a)=>(await e.DB.prepare(q).bind(...a).all()).results,run:(e,q,...a)=>e.DB.prepare(q).bind(...a).run(),error:(message,status=400)=>Object.assign(Error(message),{status})};
 await workflowJobTick(e,x);
 assert.equal(db.prepare("SELECT error FROM workflow_jobs WHERE id='tech-job'").get().error,'snapshot_changed');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,1);
});


test('workflow account and existing-post conditions use local evidence, protect snapshots and preserve multi-action paths',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/workflows';
 e.PF_FETCH=()=>{throw Error('Unexpected provider call')};
 for(const id of ['ctx-a','ctx-b','ctx-c','ctx-d','ctx-e','ctx-f','ctx-g'])db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,id+'.mp4',100,'approved',now,'browser');
 const setting=(key,value)=>db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key,value);
 const oauth=key=>db.prepare("INSERT INTO oauth(key,value) VALUES(?,?)").run(key,'fixture-secret-not-readable');
 setting('studio:youtube-binding',JSON.stringify({id:'UC_default',verifiedAt:now}));
 oauth('youtube');
 setting('studio:account:UC_other',JSON.stringify({id:'UC_other',verifiedAt:now}));
 oauth('youtube:UC_other');
 const post=(suffix,data)=>call(e,path+suffix,{method:'POST',data});
 const save=(id,workflow)=>post('',{action:'save',id,revision:0,confirm:true,workflow});
 const run=(id,mediaId,dryRun=true)=>post('/run',{id,mediaId,dryRun,confirm:true});
 const draft=(id,platform)=>({id,kind:'draft',platform,caption:'Private'});
 const account={id:'account',kind:'account',value:'youtube:legacy'},history={id:'history',kind:'existing_post',value:'youtube'};
 const base={name:'Context',enabled:true,trigger:'manual'};
 const w={...base,nodes:[account,history,draft('yes','instagram'),draft('no','facebook')],graph:{entry:'account',edges:[{from:'account',port:'true',to:'history'},{from:'history',port:'true',to:'yes'},{from:'history',port:'false',to:'no'}]}};
 for(const node of [{...account,value:"youtube:bad'key"},{...account,value:'instagram:abc'},{...history,value:'unknown'}])assert.equal((await post('/validate',{workflow:{...base,nodes:[node,draft('out','youtube')]}})).status,400);
 assert.equal((await save('ctx',w)).status,200);
 const result=async(id,mediaId)=>{const r=await run(id,mediaId);assert.equal(r.status,200);return (await r.json()).results[0]};
 assert.equal((await result('ctx','ctx-a')).platform,'facebook');
 db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated) VALUES(?,?,?,?,?,?,?,?,?)").run('cancelled-old','ctx-a','youtube','Old','','private',now,'cancelled',now);
 assert.equal((await result('ctx','ctx-a')).platform,'instagram');
 setting('studio:account-pause:legacy','1');
 assert.equal((await result('ctx','ctx-a')).status,'filtered');
 assert.equal((await save('other',{...base,nodes:[{...account,value:'youtube:UC_other'},draft('out','instagram')]})).status,200);
 assert.equal((await result('other','ctx-a')).status,'would_create');
 db.prepare("DELETE FROM settings WHERE key='studio:account-pause:legacy'").run();
 // All account adapters reuse local registered identity and provider configuration; no token decrypt/fetch.
 e.META_APP_ID='fixture';e.META_APP_SECRET='fixture';e.META_LOGIN_CONFIG_ID='fixture';e.META_GRAPH_VERSION='v99.0';
 e.TIKTOK_CLIENT_KEY='fixture';e.TIKTOK_CLIENT_SECRET='fixture';e.TIKTOK_VERIFIED_MEDIA_ORIGIN=e.APP_ORIGIN;
 for(const platform of ['instagram','facebook']){
  setting('studio:meta-account:'+platform+':123',JSON.stringify({id:'123',platform,verifiedAt:now}));oauth('meta:'+platform+':123');
  assert.equal((await save('ctx-'+platform,{...base,nodes:[{...account,value:platform+':123'},draft('out','youtube')]})).status,200);
  assert.equal((await result('ctx-'+platform,'ctx-b')).status,'would_create');
 }
 setting('studio:tt-account:TT_A',JSON.stringify({id:'TT_A',expiresAt:now+3600,refreshExpiresAt:0}));oauth('tiktok:TT_A');
 assert.equal((await save('ctx-tt',{...base,nodes:[{...account,value:'tiktok:TT_A'},draft('out','youtube')]})).status,200);
 assert.equal((await result('ctx-tt','ctx-b')).status,'would_create');
 setting('studio:tt-account:TT_A',JSON.stringify({id:'TT_A',expiresAt:now-10,refreshExpiresAt:now-10}));
 assert.equal((await result('ctx-tt','ctx-b')).status,'filtered');
 setting('studio:tt-account:TT_A',JSON.stringify({id:'TT_A',expiresAt:'invalid',refreshExpiresAt:'invalid'}));
 assert.equal((await result('ctx-tt','ctx-b')).status,'filtered');
 setting('studio:tt-account:TT_A',JSON.stringify({id:'TT_A',expiresAt:now-10,refreshExpiresAt:now+3600}));
 assert.equal((await result('ctx-tt','ctx-b')).status,'would_create');
 e.TIKTOK_VERIFIED_MEDIA_ORIGIN='https://wrong.invalid';
 assert.equal((await result('ctx-tt','ctx-b')).status,'filtered');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,1);
 db.exec(readFileSync(new URL('../migrations/0003_workflow_approvals.sql',import.meta.url),'utf8'));
 db.exec(readFileSync(new URL('../migrations/0004_workflow_jobs.sql',import.meta.url),'utf8'));
 assert.equal((await save('ctx-approval',{...w,requireApproval:true})).status,200);
 const a=await run('ctx-approval','ctx-b',false);assert.equal(a.status,200);const approval=(await a.json()).approval;
 const snap=db.prepare('SELECT media_json FROM workflow_approvals WHERE id=?').get(approval.id).media_json;
 assert.ok(!snap.includes('fixture-secret'));assert.deepEqual(JSON.parse(JSON.parse(snap)[5]),{account:1,history:0});
 db.prepare("DELETE FROM oauth WHERE key='youtube'").run();
 assert.equal((await post('/approvals',{id:approval.id,action:'approve',confirm:true})).status,409);
 oauth('youtube');
 assert.equal((await post('/approvals',{id:approval.id,action:'approve',confirm:true})).status,200);
 assert.equal((await save('ctx-post-approval',{...w,requireApproval:true})).status,200);
 const pending=(await(await run('ctx-post-approval','ctx-c',false)).json()).approval;
 db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated) VALUES(?,?,?,?,?,?,?,?,?)").run('new-history','ctx-c','youtube','Old','','private',now,'cancelled',now);
 assert.equal((await post('/approvals',{id:pending.id,action:'approve',confirm:true})).status,409);
 const queued=await post('/jobs',{action:'enqueue',id:'ctx-job',workflowId:'ctx',revision:1,mediaId:'ctx-d',confirm:true});assert.equal(queued.status,200);
 setting('studio:account-pause:legacy','1');
 setting('paused','0');
 const x={now:()=>now+10,id:()=>crypto.randomUUID(),one:(e,q,...a)=>e.DB.prepare(q).bind(...a).first(),all:async(e,q,...a)=>(await e.DB.prepare(q).bind(...a).all()).results,run:(e,q,...a)=>e.DB.prepare(q).bind(...a).run(),error:(message,status=400)=>Object.assign(Error(message),{status})};
 await workflowJobTick(e,x);
 assert.equal(db.prepare("SELECT error FROM workflow_jobs WHERE id='ctx-job'").get().error,'snapshot_changed');
 db.prepare("DELETE FROM settings WHERE key='studio:account-pause:legacy'").run();
 // Pre-run post history must not be changed by draft nodes earlier in the same transaction.
 const multi={...base,nodes:[history,draft('first','youtube'),draft('second','instagram')],graph:{entry:'history',edges:[{from:'history',port:'false',to:'first'},{from:'first',port:'next',to:'second'}]}};
 assert.equal((await save('ctx-multi',multi)).status,200);
 const live=await run('ctx-multi','ctx-e',false);assert.equal(live.status,200);assert.equal((await live.json()).created,2);
 assert.deepEqual(db.prepare("SELECT platform,state,privacy FROM posts WHERE media_id='ctx-e' ORDER BY platform").all().map(r=>[r.platform,r.state,r.privacy]),[['instagram','draft','private'],['youtube','draft','private']]);
 // Old technical-only and draft-only snapshot lengths remain unchanged (covered by earlier tests).
 assert.equal((await run('ctx-multi','ctx-e',false)).status,200);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM posts WHERE media_id='ctx-e'").get().n,2);
});


test('workflow library actions share collection membership, additive tags, atomic evidence and stale snapshots',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/workflows';
 for(const id of ['lib-a','lib-b','lib-c','lib-d','lib-e'])db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,id+'.mp4',100,'approved',now,'browser');
 const setting=(key,value)=>db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key,value);
 setting('studio:collection:c1',JSON.stringify({name:'Old',depth:0}));setting('studio:collection:c2',JSON.stringify({name:'Highlights',depth:0}));
 setting('studio:metadata:lib-a',JSON.stringify({tags:'Gaming',transcript:'preserve',score:80,source:'source',duration:42,updated:now}));
 setting('studio:media-collection:lib-a','c1');
 const post=(suffix,data)=>call(e,path+suffix,{method:'POST',data}),save=(id,w)=>post('',{action:'save',id,revision:0,confirm:true,workflow:w}),run=(id,mediaId,dryRun)=>post('/run',{id,mediaId,dryRun,confirm:true});
 const tag={id:'tag',kind:'set_metadata',value:'Highlight'},collection={id:'col',kind:'assign_collection',value:'c2'},draft={id:'draft',kind:'draft',platform:'youtube',caption:'Private'};
 const w={name:'Library',enabled:true,trigger:'manual',nodes:[tag,collection,draft],graph:{entry:'tag',edges:[{from:'tag',port:'next',to:'col'},{from:'col',port:'next',to:'draft'}]}};
 assert.equal((await save('bad-cron',{...w,trigger:'approved_scan'})).status,400);
 assert.equal((await save('bad-linear',{...w,graph:null})).status,400);
 assert.equal((await save('bad-tag',{...w,nodes:[{...tag,value:'x,y'},collection,draft]})).status,400);
 assert.equal((await save('library',w)).status,200);
 const get=k=>db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
 const old=get('studio:metadata:lib-a'),oldMembership=get('studio:media-collection:lib-a');
 const dry=await run('library','lib-a',true);assert.equal(dry.status,200);assert.deepEqual((await dry.json()).results.map(r=>r.status),['would_update','would_update','would_create']);
 assert.equal(get('studio:metadata:lib-a'),old);assert.equal(get('studio:media-collection:lib-a'),oldMembership);assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 const result=await run('library','lib-a',false);assert.equal(result.status,200);const live=await result.json();assert.deepEqual(live.results.map(r=>r.status),['updated','updated','created']);assert.equal(live.created,1);
 assert.deepEqual(JSON.parse(get('studio:metadata:lib-a')),{...JSON.parse(old),tags:'Gaming, Highlight',updated:JSON.parse(get('studio:metadata:lib-a')).updated});
 assert.deepEqual(JSON.parse(get('studio:media-collection:lib-a')),['c1','c2']);assert.equal(db.prepare('SELECT privacy FROM posts').get().privacy,'private');
 const history=await(await call(e,path+'/history/detail?id='+live.id)).json();assert.deepEqual(history.run.results,live.results);
 const after=get('studio:metadata:lib-a');const again=await(await run('library','lib-a',false)).json();assert.deepEqual(again.results.map(r=>r.status),['unchanged','unchanged','duplicate']);assert.equal(get('studio:metadata:lib-a'),after);
 setting('studio:media-collection:lib-b',JSON.stringify(Array.from({length:10},(_,i)=>'old'+i)));
 const blocked=await(await run('library','lib-b',true)).json();assert.equal(blocked.results[1].reason,'membership_limit');
 assert.equal((await run('library','lib-b',false)).status,409);assert.equal(get('studio:metadata:lib-b'),undefined);
 db.exec(readFileSync(new URL('../migrations/0003_workflow_approvals.sql',import.meta.url),'utf8'));db.exec(readFileSync(new URL('../migrations/0004_workflow_jobs.sql',import.meta.url),'utf8'));
 const only={...w,nodes:[tag,collection],graph:{entry:'tag',edges:[{from:'tag',port:'next',to:'col'}]},requireApproval:true};
 assert.equal((await save('library-approval',only)).status,200);
 const pending=await run('library-approval','lib-c',false);assert.equal(pending.status,200);const a=(await pending.json()).approval;
 assert.deepEqual(a.preview.actions.map(v=>v.kind),['set_metadata','assign_collection']);assert.equal(get('studio:metadata:lib-c'),undefined);
 setting('studio:collection:c2',JSON.stringify({name:'Renamed',depth:0}));
 assert.equal((await post('/approvals',{id:a.id,action:'approve',confirm:true})).status,409);
 assert.equal(get('studio:metadata:lib-c'),undefined);
 const b=(await(await run('library-approval','lib-d',false)).json()).approval;
 const approved=await post('/approvals',{id:b.id,action:'approve',confirm:true});assert.equal(approved.status,200);assert.deepEqual((await approved.json()).approval.result.results.map(v=>v.status),['updated','updated']);
 assert.equal((await post('/approvals',{id:b.id,action:'approve',confirm:true})).status,200);
 const job=await post('/jobs',{action:'enqueue',id:'library-job',workflowId:'library',revision:1,mediaId:'lib-e',confirm:true});assert.equal(job.status,200);
 setting('studio:media-collection:lib-e','c1');setting('paused','0');
 const x={now:()=>now+10,id:()=>crypto.randomUUID(),one:(e,q,...a)=>e.DB.prepare(q).bind(...a).first(),all:async(e,q,...a)=>(await e.DB.prepare(q).bind(...a).all()).results,run:(e,q,...a)=>e.DB.prepare(q).bind(...a).run(),error:(message,status=400)=>Object.assign(Error(message),{status})};
 await workflowJobTick(e,x);assert.equal(db.prepare("SELECT error FROM workflow_jobs WHERE id='library-job'").get().error,'snapshot_changed');assert.equal(get('studio:metadata:lib-e'),undefined);
 const next=await post('/jobs',{action:'enqueue',id:'library-job2',workflowId:'library',revision:1,mediaId:'lib-e',confirm:true});assert.equal(next.status,200);
 await workflowJobTick(e,x);assert.equal(db.prepare("SELECT state FROM workflow_jobs WHERE id='library-job2'").get().state,'succeeded');assert.deepEqual(JSON.parse(get('studio:media-collection:lib-e')),['c1','c2']);
});


test('workflow advanced actions reuse presets, review notification and recurring suggestions without scheduling',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/workflows';
 e.PF_FETCH=()=>{throw Error('No provider fetch')};
 for(const id of ['adv-a','adv-b','adv-c','adv-d'])db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,id+'.mp4',100,'approved',now,'browser');
 const setting=(key,value)=>db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key,value);
 const preset={kind:'publishing',name:'Preset fixture',category:'',favorite:false,platforms:['youtube'],privacy:'public',accountId:'other',title:'{{title}}!',caption:'{{filename}} {{tags}}',overrides:{}};
 setting('studio:preset:p1',JSON.stringify(preset));
 setting('studio:metadata:adv-a',JSON.stringify({tags:'gaming'}));
 setting('studio:recurring-slots',JSON.stringify({revision:1,exceptions:[],slots:Array.from({length:7},(_,weekday)=>({id:'s'+weekday,platform:'youtube',accountId:'legacy',weekday,minute:720,enabled:true}))}));
 const post=(suffix,data)=>call(e,path+suffix,{method:'POST',data}),save=(id,w)=>post('',{action:'save',id,revision:0,confirm:true,workflow:w}),run=(id,mediaId,dryRun)=>post('/run',{id,mediaId,dryRun,confirm:true});
 const a={id:'a',kind:'apply_preset',value:'p1',platform:'youtube'},b={id:'b',kind:'request_review'},c={id:'c',kind:'suggest_schedule',value:'youtube:legacy'};
 const w={name:'Advanced',enabled:true,trigger:'manual',nodes:[a,b,c],graph:{entry:'a',edges:[{from:'a',port:'next',to:'b'},{from:'b',port:'next',to:'c'}]}};
 assert.equal((await save('bad-advanced',{...w,trigger:'approved_scan'})).status,400);
 assert.equal((await save('bad-target',{...w,nodes:[a,b,{...c,value:'youtube:bad!'}]})).status,400);
 assert.equal((await save('bad-duplicate',{...w,nodes:[a,{id:'b',kind:'draft',platform:'youtube',caption:''},c]})).status,400);
 assert.equal((await save('advanced',w)).status,200);
 const dry=await run('advanced','adv-a',true);assert.equal(dry.status,200);const preview=await dry.json();
 assert.deepEqual(preview.results.map(v=>v.status),['would_create','would_request','suggested']);
 assert.equal(preview.results[0].title,'adv-a!');assert.equal(preview.results[0].caption,'adv-a.mp4 gaming');
 const direct=await(await call(e,'/api/studio/recurring/next?platform=youtube&accountId=legacy')).json();assert.deepEqual(preview.results[2].slot,direct.slots[0]);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);assert.equal(db.prepare("SELECT COUNT(*) n FROM audit WHERE action='workflow_review_requested'").get().n,0);
 const live=await run('advanced','adv-a',false);assert.equal(live.status,200);const result=await live.json();assert.deepEqual(result.results.map(v=>v.status),['created','requested','suggested']);assert.equal(result.created,1);
 const draft=db.prepare('SELECT * FROM posts').get();assert.equal(draft.privacy,'private');assert.equal(draft.state,'draft');assert.equal(draft.title,'adv-a!');assert.equal(draft.made_for_kids,0);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM settings WHERE key LIKE 'studio:post-account:%'").get().n,0);
 const center=await(await call(e,'/api/studio/center')).json();assert.ok(center.notifications.some(n=>n.mediaId==='adv-a'&&n.target==='content'));
 const again=await(await run('advanced','adv-a',false)).json();assert.deepEqual(again.results.map(v=>v.status),['duplicate','unchanged','suggested']);assert.equal(db.prepare("SELECT COUNT(*) n FROM audit WHERE action='workflow_review_requested'").get().n,1);
 assert.deepEqual((await(await call(e,path+'/history/detail?id='+result.id)).json()).run.results,result.results);
 db.exec(readFileSync(new URL('../migrations/0003_workflow_approvals.sql',import.meta.url),'utf8'));db.exec(readFileSync(new URL('../migrations/0004_workflow_jobs.sql',import.meta.url),'utf8'));
 assert.equal((await save('adv-approval',{...w,requireApproval:true})).status,200);
 const pending=await run('adv-approval','adv-b',false);assert.equal(pending.status,200);const approval=(await pending.json()).approval;
 assert.equal(approval.preview.actions[0].title,'adv-b!');assert.equal(approval.preview.actions[2].advisory,true);
 setting('studio:preset:p1',JSON.stringify({...preset,title:'Changed'}));
 assert.equal((await post('/approvals',{id:approval.id,action:'approve',confirm:true})).status,409);
 assert.equal((await post('/jobs',{action:'enqueue',id:'adv-job',workflowId:'advanced',revision:1,mediaId:'adv-c',confirm:true})).status,200);
 setting('studio:preset:p1',JSON.stringify({...preset,title:'Changed again'}));setting('paused','0');
 const x={now:()=>now+10,id:()=>crypto.randomUUID(),one:(e,q,...a)=>e.DB.prepare(q).bind(...a).first(),all:async(e,q,...a)=>(await e.DB.prepare(q).bind(...a).all()).results,run:(e,q,...a)=>e.DB.prepare(q).bind(...a).run(),error:(message,status=400)=>Object.assign(Error(message),{status})};
 await workflowJobTick(e,x);assert.equal(db.prepare("SELECT error FROM workflow_jobs WHERE id='adv-job'").get().error,'snapshot_changed');
 db.prepare("DELETE FROM settings WHERE key='studio:preset:p1'").run();
 const blocked=await(await run('advanced','adv-d',true)).json();assert.equal(blocked.results[0].reason,'preset_invalid_or_unavailable');
 assert.equal((await run('advanced','adv-d',false)).status,409);assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,1);assert.equal(db.prepare("SELECT COUNT(*) n FROM audit WHERE action='workflow_review_requested'").get().n,1);
});


test('transactional workflow event outbox: trusted transitions, approval wait, revision fencing and atomic handoff',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/workflows';let clock=now+10;
 const post=(suffix,data)=>call(e,path+suffix,{method:'POST',data}),save=(id,w,revision=0)=>post('',{action:'save',id,revision,confirm:true,workflow:w});
 const base={name:'Events',enabled:true,trigger:'media_approved',nodes:[{id:'d',kind:'draft',platform:'youtube',caption:'Private'}]};
 assert.equal((await save('event',base)).status,503);
 for(const n of ['0004_workflow_jobs','0005_workflow_archives','0006_workflow_events'])db.exec(readFileSync(new URL('../migrations/'+n+'.sql',import.meta.url),'utf8'));
 assert.equal((await save('event',base)).status,200);
 assert.equal((await save('upload',{...base,trigger:'media_uploaded',nodes:[{id:'d',kind:'draft',platform:'instagram',caption:''}]})).status,200);
 assert.equal((await save('agent',{...base,trigger:'agent_receipt',nodes:[{id:'d',kind:'draft',platform:'facebook',caption:''}]})).status,200);
 const insert=(id,source,ref)=>db.prepare("INSERT INTO media(id,name,size,state,created,source,source_ref) VALUES(?,?,100,'uploading',?,?,?)").run(id,id+'.mp4',now,source,ref);
 const state=(id,s)=>db.prepare("UPDATE media SET state=? WHERE id=?").run(s,id);
 const count=()=>db.prepare('SELECT COUNT(*) n FROM workflow_events').get().n;
 const x={now:()=>clock,id:()=>crypto.randomUUID(),one:(e,q,...a)=>e.DB.prepare(q).bind(...a).first(),all:async(e,q,...a)=>(await e.DB.prepare(q).bind(...a).all()).results,run:(e,q,...a)=>e.DB.prepare(q).bind(...a).run(),error:(message,status=400)=>Object.assign(Error(message),{status})};
 insert('ev-a','openshorts','agent:fixture:'+'a'.repeat(64));insert('ev-b','browser','browser:'+ 'b'.repeat(64));
 db.exec('BEGIN');state('ev-a','review');assert.equal(count(),2);db.exec('ROLLBACK');assert.equal(count(),0);
 state('ev-a','review');state('ev-b','review');assert.equal(count(),3);
 db.prepare("UPDATE settings SET value='0' WHERE key='paused'").run();
 await workflowEventTick(e,x);assert.equal(db.prepare('SELECT COUNT(*) n FROM workflow_jobs').get().n,0);
 assert.equal((await post('/run',{id:'event',mediaId:'ev-a',dryRun:false,confirm:true})).status,409);
 assert.equal((await post('/jobs',{action:'enqueue',id:'evt-1',workflowId:'event',revision:1,mediaId:'ev-a',confirm:true})).status,400);
 assert.equal((await call(e,'/api/review',{method:'POST',data:{id:'ev-a',state:'approved'}})).status,200);assert.equal(count(),4);
 db.prepare("UPDATE settings SET value='1' WHERE key='paused'").run();await workflowEventTick(e,x);assert.equal(db.prepare('SELECT COUNT(*) n FROM workflow_jobs').get().n,0);
 db.prepare("UPDATE settings SET value='0' WHERE key='paused'").run();clock+=301;
 for(let i=0;i<4;i++){await workflowEventTick(e,x);await workflowJobTick(e,x);}
 assert.equal(db.prepare("SELECT COUNT(*) n FROM workflow_events WHERE state='dispatched'").get().n,3);
 assert.deepEqual(db.prepare("SELECT platform,state,privacy FROM posts WHERE media_id='ev-a' ORDER BY platform").all().map(r=>[r.platform,r.state,r.privacy]),[['facebook','draft','private'],['instagram','draft','private'],['youtube','draft','private']]);
 await workflowEventTick(e,x);await workflowJobTick(e,x);assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,3);
 state('ev-a','rejected');state('ev-a','approved');assert.equal(count(),4);
 assert.equal((await save('upload',{...base,name:'Edited upload',trigger:'media_uploaded'},1)).status,200);
 state('ev-b','approved');clock+=301;
 for(let i=0;i<2;i++){await workflowEventTick(e,x);await workflowJobTick(e,x);}
 assert.equal(db.prepare("SELECT reason FROM workflow_events WHERE media_id='ev-b' AND event_type='media_uploaded'").get().reason,'workflow_changed');
 const jobs=await(await call(e,path+'/jobs')).json();assert.equal(jobs.events.ready,true);assert.ok(jobs.events.rows.some(v=>v.state==='skipped'));assert.ok(jobs.rows.some(v=>v.eventId&&v.automatic));
 const mut={...base,nodes:[{id:'tag',kind:'set_metadata',value:'event-tag'}],graph:{entry:'tag',edges:[]}};
 assert.equal((await save('event-tag',mut)).status,200);
 insert('ev-c','browser','browser:'+ 'c'.repeat(64));state('ev-c','review');state('ev-c','approved');
 for(let i=0;i<3;i++){await workflowEventTick(e,x);await workflowJobTick(e,x);}
 assert.equal(JSON.parse(db.prepare("SELECT value FROM settings WHERE key='studio:metadata:ev-c'").get().value).tags,'event-tag');
});


test('history retention archives evidence, capacity rejects writes and owner purge is explicit',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/workflows';
 db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES('ret-a','clip.mp4',100,'approved',?,'browser')").run(now);
 const post=(suffix,data)=>call(e,path+suffix,{method:'POST',data});
 const w={name:'Retention',enabled:true,trigger:'manual',nodes:[{id:'d',kind:'draft',platform:'youtube',caption:''}]};
 assert.equal((await post('',{action:'save',id:'retention',revision:0,confirm:true,workflow:w})).status,200);
 const insert=db.prepare('INSERT INTO settings(key,value) VALUES(?,?)');
 for(let i=0;i<100;i++)insert.run('studio:workflow-run:old-'+i,JSON.stringify({id:'old-'+i,name:'Old',at:now-100-i,results:[],evidence:'atomic'}));
 const run=await post('/run',{id:'retention',mediaId:'ret-a',dryRun:false,confirm:true});assert.equal(run.status,200);
 const old=await(await call(e,path+'/history/detail?id=old-99')).json();assert.equal(old.run.id,'old-99');
 const archive=await(await call(e,path+'/history?view=archive')).json();assert.equal(archive.archivedTotal,1);assert.equal(archive.liveTotal,100);assert.equal(archive.rows[0].id,'old-99');
 assert.equal((await post('/history/purge',{id:'old-99',confirm:true})).status,400);
 assert.equal((await post('/history/purge',{id:'old-99',confirm:true,exported:true})).status,200);
 assert.equal((await call(e,path+'/history/detail?id=old-99')).status,404);
 for(let i=0;i<2000;i++)insert.run('studio:workflow-archive:cap-'+i,JSON.stringify({id:'cap-'+i,at:now-1000-i,results:[]}));
 db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES('ret-b','clip.mp4',100,'approved',?,'browser')").run(now);
 assert.equal((await post('/run',{id:'retention',mediaId:'ret-b',dryRun:false,confirm:true})).status,409);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM posts WHERE media_id='ret-b'").get().n,0);
});
test('approval expiry and legacy conversion preserve replay and disable old rule',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/workflows';
 for(const n of ['0003_workflow_approvals','0005_workflow_archives'])db.exec(readFileSync(new URL('../migrations/'+n+'.sql',import.meta.url),'utf8'));
 db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES('life-a','clip.mp4',100,'approved',?,'browser')").run(now);
 const post=(suffix,data)=>call(e,path+suffix,{method:'POST',data}),w={name:'Approval',enabled:true,trigger:'manual',requireApproval:true,nodes:[{id:'d',kind:'draft',platform:'youtube',caption:''}]};
 assert.equal((await post('',{action:'save',id:'life',revision:0,confirm:true,workflow:w})).status,200);
 const request=()=>post('/run',{id:'life',mediaId:'life-a',dryRun:false,confirm:true});
 const a=(await(await request()).json()).approval;assert.equal(a.expiresAt,a.created+86400);
 db.prepare("UPDATE workflow_approvals SET created=? WHERE id=?").run(now-86401,a.id);
 assert.equal((await post('/approvals',{action:'approve',id:a.id,confirm:true})).status,409);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 const list=await(await call(e,path+'/approvals')).json();assert.equal(list.rows[0].state,'expired');
 const b=(await(await request()).json()).approval;assert.notEqual(b.id,a.id);assert.equal(b.state,'pending');
 assert.equal((await post('/approvals',{action:'archive',id:a.id,confirm:true})).status,200);
 const r={title:'Legacy',tag:'gaming',minScore:70,enabled:true,platform:'instagram',caption:'Fixture',updated:now};
 db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('studio:rule:legacy',JSON.stringify(r));
 assert.equal((await post('/convert-rule',{id:'legacy',expected:{...r,title:'stale'},confirm:true})).status,409);
 const converted=await post('/convert-rule',{id:'legacy',expected:r,confirm:true});assert.equal(converted.status,200);
 const v=await converted.json(),old=JSON.parse(db.prepare("SELECT value FROM settings WHERE key='studio:rule:legacy'").get().value);
 assert.equal(old.enabled,false);assert.equal(old.convertedTo,v.id);assert.deepEqual(v.workflow.nodes.map(n=>n.kind),['tag','score','draft']);
 assert.equal((await post('/convert-rule',{id:'legacy',expected:r,confirm:true})).status,409);
 const manual=await call(e,'/api/studio/rules/run',{method:'POST',data:{id:'legacy',confirm:true}});assert.equal((await manual.json()).created,0);
 assert.equal((await call(e,'/api/studio',{method:'POST',data:{kind:'rule',action:'save',id:'legacy',...r}})).status,409);
 db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run('studio:metadata:life-a',JSON.stringify({tags:'gaming',score:90}));
 db.prepare("UPDATE settings SET value='0' WHERE key='paused'").run();
 const x={now:()=>now+20,id:()=>crypto.randomUUID(),one:(e,q,...a)=>e.DB.prepare(q).bind(...a).first(),all:async(e,q,...a)=>(await e.DB.prepare(q).bind(...a).all()).results,run:(e,q,...a)=>e.DB.prepare(q).bind(...a).run(),audit:async()=>{},error:(message,status=400)=>Object.assign(Error(message),{status})};
 await workflowTick(e,x);await workflowTick(e,x);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM posts WHERE platform='instagram' AND state='draft'").get().n,1);
});
test('event retention skips expired pending delivery and exports terminal evidence without deleting dedup key',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),path='/api/studio/workflows';
 for(const n of ['0004_workflow_jobs','0006_workflow_events'])db.exec(readFileSync(new URL('../migrations/'+n+'.sql',import.meta.url),'utf8'));
 const w={name:'Event',enabled:true,trigger:'media_uploaded',nodes:[{id:'d',kind:'draft',platform:'youtube',caption:''}]};
 assert.equal((await call(e,path,{method:'POST',data:{action:'save',id:'ev-ret',revision:0,confirm:true,workflow:w}})).status,200);
 db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES('evt-ret-a','clip.mp4',100,'uploading',?,'browser')").run(now);
 db.prepare("UPDATE media SET state='review' WHERE id='evt-ret-a'").run();
 db.prepare("UPDATE workflow_events SET created=?,next_try=?").run(now-31*86400,now-1);
 db.prepare("UPDATE settings SET value='0' WHERE key='paused'").run();
 const x={now:()=>now+10,id:()=>crypto.randomUUID(),one:(e,q,...a)=>e.DB.prepare(q).bind(...a).first(),all:async(e,q,...a)=>(await e.DB.prepare(q).bind(...a).all()).results,run:(e,q,...a)=>e.DB.prepare(q).bind(...a).run(),error:(message,status=400)=>Object.assign(Error(message),{status})};
 await workflowEventTick(e,x);assert.equal(db.prepare("SELECT reason FROM workflow_events").get().reason,'event_expired');
 assert.equal(db.prepare("SELECT COUNT(*) n FROM workflow_jobs").get().n,0);
 db.prepare("UPDATE workflow_events SET updated=?").run(now-31*86400);
 const archive=await(await call(e,path+'/events?view=archive')).json();assert.equal(archive.total,1);assert.equal(archive.rows[0].reason,'event_expired');
 db.prepare("UPDATE media SET state='uploading' WHERE id='evt-ret-a'").run();db.prepare("UPDATE media SET state='review' WHERE id='evt-ret-a'").run();
 assert.equal(db.prepare("SELECT COUNT(*) n FROM workflow_events").get().n,1);
});


test('AI provider registry requires migration, consent, quota reservation and exact preview; no real requests',async()=>{
 const {e,db}=setup(),path='/api/studio/ai';let requests=0,mode='success',release;
 Object.assign(e,{OPENAI_API_KEY:'fixture-secret',OPENAI_MODEL:'fixture-openai',OPENAI_INPUT_MICROS_PER_MILLION:'1000000',OPENAI_OUTPUT_MICROS_PER_MILLION:'2000000',DEEPSEEK_API_KEY:'fixture-deepseek-secret',DEEPSEEK_MODEL:'fixture-deepseek',DEEPSEEK_INPUT_MICROS_PER_MILLION:'100000',DEEPSEEK_OUTPUT_MICROS_PER_MILLION:'200000'});
 e.PF_FETCH=async(url,opts)=>{
  requests++;assert.equal(opts.redirect,'error');const d=JSON.parse(opts.body);
  if(mode==='wait')await new Promise(r=>release=r);
  if(mode==='http')return js({error:'fixture-secret'},429);
  if(url==='https://api.deepseek.com/chat/completions'){assert.equal(d.model,'fixture-deepseek');assert.equal(d.max_tokens,1000);return js({choices:[{finish_reason:'stop',message:{content:JSON.stringify({title:'DeepSeek title',caption:'Caption'})}}],usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}})}
  assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(d.model,'fixture-openai');assert.equal(d.store,false);assert.equal(d.max_output_tokens,1000);assert.equal(d.tools,undefined);
  return js({status:'completed',output:[{content:[{type:'output_text',text:mode==='bad'?'bad JSON':JSON.stringify({title:'Title',caption:'Caption'})}]}],...(mode==='missing'?{}:{usage:{input_tokens:mode==='over'?99999:100,output_tokens:20,total_tokens:mode==='over'?100019:120}})});
 };
 const post=(suffix,data,auth)=>call(e,path+suffix,{method:'POST',data,...(auth===undefined?{}:{auth})});
 const input={provider:'openai',transcript:'private fixture transcript',language:'Indonesia'};
 assert.equal((await post('/preview',input)).status,503);assert.equal(requests,0);
 db.exec(readFileSync(new URL('../migrations/0007_ai_usage.sql',import.meta.url),'utf8'));
 const status=await(await call(e,path)).json();assert.equal(status.policy.enabled,false);assert.equal(status.providers.length,2);assert.ok(!JSON.stringify(status).includes('fixture-secret'));
 const disabled=await(await post('/preview',input)).json();assert.equal(disabled.allowed,false);
 const q={revision:0,enabled:true,dayRequests:2,monthRequests:10,dayTokens:10000,monthTokens:100000,dayCents:100,monthCents:500,confirm:true};
 assert.equal((await post('/policy',q)).status,200);
 assert.equal((await post('/policy',q)).status,409);
 assert.equal((await post('/preview',{...input,provider:'https://evil.example'})).status,400);
 const preview=await(await post('/preview',input)).json();assert.equal(preview.allowed,true);assert.equal(requests,0);
 assert.equal((await post('',{...input,id:'request-a',fingerprint:preview.fingerprint,confirm:false})).status,400);
 assert.equal((await post('',{...input,transcript:'changed',id:'request-a',fingerprint:preview.fingerprint,confirm:true})).status,400);
 assert.notEqual((await post('',{...input,id:'request-a',fingerprint:preview.fingerprint,confirm:true},wrong)).status,200);assert.equal(requests,0);
 const payload={...input,id:'request-a',fingerprint:preview.fingerprint,confirm:true},first=await post('',payload);assert.equal(first.status,200);const result=await first.json();assert.equal(result.title,'Title');assert.equal(result.usage.tokens,120);assert.equal(result.usage.micros,140);
 assert.equal((await(await post('',payload)).json()).replayed,true);assert.equal(requests,1);
 const secondInput={...input,provider:'deepseek'},secondPreview=await(await post('/preview',secondInput)).json();
 const second=await post('',{...secondInput,id:'request-b',fingerprint:secondPreview.fingerprint,confirm:true});assert.equal(second.status,200);assert.equal((await second.json()).title,'DeepSeek title');assert.equal(requests,2);
 assert.equal((await post('',{...input,id:'request-c',fingerprint:preview.fingerprint,confirm:true})).status,409);assert.equal(requests,2);
 assert.ok(!JSON.stringify(db.prepare('SELECT * FROM ai_usage').all()).includes(input.transcript));
 assert.equal((await post('/policy',{...q,revision:1,dayRequests:10})).status,200);
 const pre=await(await post('/preview',input)).json();
 mode='missing';const unknown={...input,id:'request-unknown',fingerprint:pre.fingerprint,confirm:true};
 assert.equal((await post('',unknown)).status,502);assert.equal((await post('',unknown)).status,409);assert.equal(requests,3);
 const saved=db.prepare("SELECT * FROM ai_usage WHERE id='request-unknown'").get();assert.equal(saved.state,'unknown');assert.equal(saved.tokens,saved.reserved_tokens);assert.equal(saved.micros,saved.reserved_micros);assert.equal(saved.input_tokens,null);
 mode='bad';assert.equal((await post('',{...unknown,id:'request-bad'})).status,502);assert.equal(db.prepare("SELECT state FROM ai_usage WHERE id='request-bad'").get().state,'failed');
 mode='over';assert.equal((await post('',{...unknown,id:'request-over'})).status,502);assert.equal(db.prepare("SELECT reason FROM ai_usage WHERE id='request-over'").get().reason,'reservation_exceeded');
 assert.equal((await(await post('/preview',input)).json()).allowed,false);assert.equal(requests,5);
});
test('AI atomic reservation prevents concurrent over-budget calls',async()=>{
 const {e,db}=setup(),path='/api/studio/ai';db.exec(readFileSync(new URL('../migrations/0007_ai_usage.sql',import.meta.url),'utf8'));
 Object.assign(e,{OPENAI_API_KEY:'test',OPENAI_MODEL:'fixture',OPENAI_INPUT_MICROS_PER_MILLION:'1000000',OPENAI_OUTPUT_MICROS_PER_MILLION:'1000000'});
 let calls=0,unblock,started;const began=new Promise(r=>started=r);
 e.PF_FETCH=async()=>{calls++;started();await new Promise(r=>unblock=r);return js({status:'completed',output:[{content:[{type:'output_text',text:'{"title":"Title","caption":"Caption"}'}]}],usage:{input_tokens:100,output_tokens:20,total_tokens:120}})};
 const post=(s,data)=>call(e,path+s,{method:'POST',data});
 assert.equal((await post('/policy',{revision:0,enabled:true,dayRequests:1,monthRequests:1,dayTokens:10000,monthTokens:10000,dayCents:100,monthCents:100,confirm:true})).status,200);
 const input={transcript:'fixture',language:'Indonesia'},v=await(await post('/preview',input)).json(),payload={...input,fingerprint:v.fingerprint,confirm:true};
 const pending=post('',{...payload,id:'concurrent-a'});await began;
 try{assert.equal((await post('',{...payload,id:'concurrent-b'})).status,409);assert.equal((await post('',{...payload,id:'concurrent-a'})).status,409);assert.equal(calls,1)}finally{unblock()}
 assert.equal((await pending).status,200);
});


test('AI variants bind template, source and platform to consent; history delete retains usage and replay guard',async()=>{
 const {e,db}=setup(),path='/api/studio/ai',now=Math.floor(Date.now()/1000);db.exec(readFileSync(new URL('../migrations/0007_ai_usage.sql',import.meta.url),'utf8'));
 db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES('ai-media','clip.mp4',100,'approved',?,'browser')").run(now);
 Object.assign(e,{OPENAI_API_KEY:'test',OPENAI_MODEL:'fixture',OPENAI_INPUT_MICROS_PER_MILLION:'1000000',OPENAI_OUTPUT_MICROS_PER_MILLION:'1000000'});
 let calls=0,bad=false;
 e.PF_FETCH=async(url,opts)=>{calls++;const p=JSON.parse(opts.body);assert.match(p.instructions,/actual gameplay/);assert.equal(JSON.parse(p.input).platform,'youtube');assert.equal(JSON.parse(p.input).sourceId,undefined);const v={title:'Title A',hook:'Hook A',caption:'Caption A',summary:'Summary A',hashtags:['#gaming']};return js({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({variants:[v,bad?v:{...v,title:'Title B'}]})}]}],usage:{input_tokens:150,output_tokens:200,total_tokens:350}})};
 const post=(s,data)=>call(e,path+s,{method:'POST',data});
 assert.equal((await post('/policy',{revision:0,enabled:true,dayRequests:10,monthRequests:50,dayTokens:50000,monthTokens:500000,dayCents:100,monthCents:500,confirm:true})).status,200);
 const input={mode:'variants',provider:'openai',transcript:'Private source transcript',language:'Indonesia',template:'gaming-v1',tone:'energetic',platform:'youtube',count:2,sourceId:'ai-media'};
 assert.equal((await post('/preview',{...input,count:4})).status,400);assert.equal((await post('/preview',{...input,sourceId:'missing'})).status,409);
 const v=await(await post('/preview',input)).json();assert.equal(v.context.version,1);assert.equal(calls,0);
 const payload={...input,id:'variants-a',fingerprint:v.fingerprint,confirm:true};
 assert.equal((await post('',{...payload,tone:'natural'})).status,400);
 const r=await post('',payload);assert.equal(r.status,200);const result=await r.json();assert.equal(result.variants.length,2);assert.equal(result.context.sourceId,'ai-media');assert.equal(calls,1);
 const detail=await(await call(e,path+'/history/detail?id=variants-a')).json();assert.equal(detail.result.variants[1].title,'Title B');
 assert.equal((await(await call(e,path+'/history')).json()).rows[0].hasResult,true);
 assert.equal((await post('/history/delete',{id:'variants-a',confirm:true})).status,200);
 assert.equal((await(await call(e,path+'/history/detail?id=variants-a')).json()).result,null);
 assert.equal((await post('',payload)).status,409);assert.equal(calls,1);assert.equal(db.prepare("SELECT tokens FROM ai_usage WHERE id='variants-a'").get().tokens,350);
 bad=true;assert.equal((await post('',{...payload,id:'variants-b'})).status,502);assert.equal(calls,2);
 assert.ok(!JSON.stringify(db.prepare('SELECT * FROM ai_usage').all()).includes(input.transcript));
});


test('AI durable prompt revisions and batch snapshots: no duplicate charges, cancellation and reload',async()=>{
 const {e,db}=setup(),path='/api/studio/ai',now=Math.floor(Date.now()/1000);db.exec(readFileSync(new URL('../migrations/0007_ai_usage.sql',import.meta.url),'utf8'));
 Object.assign(e,{OPENAI_API_KEY:'test',OPENAI_MODEL:'fixture',OPENAI_INPUT_MICROS_PER_MILLION:'1000000',OPENAI_OUTPUT_MICROS_PER_MILLION:'1000000'});
 for(const id of ['batch-a','batch-b','batch-c']){db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,id+'.mp4',100,'approved',now,'browser');db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('studio:metadata:'+id,JSON.stringify({transcript:'Source '+id}))}
 let calls=0;
 e.PF_FETCH=async(url,opts)=>{calls++;const p=JSON.parse(opts.body),i=JSON.parse(p.input);assert.equal(i.styleGuidance,'Keep it concise');assert.equal(i.transcript,'Source batch-a');assert.equal(i.batchId,undefined);return js({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({variants:[{title:'Title',hook:'Hook',caption:'Caption',summary:'Summary',hashtags:['#gaming']}]})}]}],usage:{input_tokens:100,output_tokens:50,total_tokens:150}})};
 const post=(s,data)=>call(e,path+s,{method:'POST',data});
 assert.equal((await post('/policy',{revision:0,enabled:true,dayRequests:10,monthRequests:50,dayTokens:50000,monthTokens:500000,dayCents:100,monthCents:500,confirm:true})).status,200);
 const prompt={action:'save',id:'test-prompt',revision:0,name:'Custom',tone:'natural',guidance:'Keep it concise',confirm:true};
 assert.equal((await post('/templates',prompt)).status,200);assert.equal((await post('/templates',prompt)).status,409);
 const batch={action:'create',id:'batch-1',ids:['batch-a','batch-b','batch-c'],confirm:true};
 const b=await(await post('/batches',batch)).json();assert.equal(b.items.length,3);assert.equal((await(await post('/batches',batch)).json()).items[0].requestId,b.items[0].requestId);
 assert.equal((await post('/batches',{...batch,ids:['batch-a']})).status,409);
 const item=await(await call(e,path+'/batches/item?id=batch-1&mediaId=batch-a')).json();assert.equal(item.transcript,'Source batch-a');
 const input={mode:'variants',provider:'openai',transcript:item.transcript,language:'Indonesia',template:'custom-test-prompt-v1',tone:'natural',platform:'youtube',count:1,sourceId:'batch-a',batchId:'batch-1'};
 const preview=await(await post('/preview',input)).json();assert.equal(preview.requestId,item.requestId);assert.equal(preview.context.batchId,'batch-1');assert.equal(calls,0);
 assert.equal((await post('',{...input,id:'another',fingerprint:preview.fingerprint,confirm:true})).status,409);
 const {batchId,...standalone}=input;assert.equal((await post('',{...standalone,id:item.requestId,fingerprint:preview.fingerprint,confirm:true})).status,400);
 const payload={...input,id:item.requestId,fingerprint:preview.fingerprint,confirm:true};
 assert.equal((await post('',payload)).status,200);assert.equal((await(await post('',payload)).json()).replayed,true);assert.equal(calls,1);
 let snap=await(await call(e,path)).json();assert.equal(snap.batches[0].items[0].state,'succeeded');assert.equal(snap.batches[0].items[0].hasResult,true);
 assert.equal((await call(e,path+'/batches/item?id=batch-1&mediaId=batch-a')).status,409);
 assert.equal((await(await post('/preview',input)).json()).allowed,false);
 db.prepare("UPDATE settings SET value=? WHERE key='studio:metadata:batch-b'").run(JSON.stringify({transcript:'changed'}));
 assert.equal((await call(e,path+'/batches/item?id=batch-1&mediaId=batch-b')).status,409);
 assert.equal((await post('/batches',{action:'cancel',id:'batch-1',revision:1,confirm:true})).status,200);
 snap=await(await call(e,path)).json();assert.deepEqual(snap.batches[0].items.map(i=>i.state),['succeeded','cancelled','cancelled']);
 assert.equal((await call(e,path+'/batches/item?id=batch-1&mediaId=batch-c')).status,409);
 assert.equal((await post('/templates',{...prompt,revision:1,guidance:'New guidance'})).status,200);
 const stale={...standalone,template:'custom-test-prompt-v1'};assert.equal((await post('/preview',stale)).status,409);
 snap=await(await call(e,path)).json();assert.equal(snap.customTemplates[0].versions.length,2);
 assert.equal((await post('/templates',{action:'archive',id:'test-prompt',revision:2,confirm:true})).status,200);
 assert.equal((await post('/preview',{...stale,template:'custom-test-prompt-v2'})).status,409);
 assert.ok(!db.prepare("SELECT value FROM settings WHERE key='studio:ai-batch:batch-1'").get().value.includes('Source batch-a'));
 const retired=await post('/templates',{action:'retire',id:'test-prompt',revision:2,confirm:true});assert.equal(retired.status,200);const pt=JSON.parse(db.prepare("SELECT value FROM settings WHERE key='studio:ai-prompt:test-prompt'").get().value);assert.equal(pt.retired,true);assert.equal(pt.versions,undefined);assert.equal((await post('/templates',prompt)).status,409);
 const bt=await post('/batches',{action:'retire',id:'batch-1',revision:2,confirm:true});assert.equal(bt.status,200);const saved=JSON.parse(db.prepare("SELECT value FROM settings WHERE key='studio:ai-batch:batch-1'").get().value);assert.equal(saved.retired,true);assert.equal(saved.items[0].requestId,item.requestId);assert.equal(saved.items[0].name,undefined);assert.equal(saved.items[0].digest,undefined);assert.equal(saved.items[0].mediaId,undefined);assert.equal((await post('/batches',batch)).status,409);assert.equal((await call(e,path+'/batches/item?id=batch-1&mediaId=batch-a')).status,409);snap=await(await call(e,path)).json();assert.equal(snap.customTemplates.length,0);assert.equal(snap.batches.length,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_usage').get().n,1);
 const pending=await(await post('/batches',{...batch,id:'batch-2',ids:['batch-a']})).json();assert.equal(pending.retirable,false);assert.equal((await post('/batches',{action:'retire',id:'batch-2',revision:1,confirm:true})).status,409);
 assert.equal((await post('/templates',{...prompt,id:'active-prompt'})).status,200);assert.equal((await post('/templates',{action:'retire',id:'active-prompt',revision:1,confirm:true})).status,409);
 assert.equal(calls,1);
});


test('YouTube analytics snapshots are scoped, nullable, cached, bounded and removed on disconnect',async()=>{
 const {e,db}=setup(),path='/api/studio/analytics',now=Math.floor(Date.now()/1000);e.ENABLE_YOUTUBE_ANALYTICS='1';
 const connect=async(mode='legacy',accountId='legacy')=>{const r=await call(e,'/api/oauth/start',{method:'POST',data:{mode,accountId}});assert.equal(r.status,200);return call(e,'/api/oauth/callback?code=mock&state='+new URL((await r.json()).url).searchParams.get('state'))};
 const post=data=>call(e,path,{method:'POST',data});
 assert.equal((await(await call(e,path)).json()).ready,false);assert.equal((await post({confirm:true})).status,503);
 db.exec(readFileSync(new URL('../migrations/0008_analytics_snapshots.sql',import.meta.url),'utf8'));
 let reports=0,lifetime=0;
 try{
  ytChannel='UC_mock_channel';assert.equal((await connect()).status,303);ytChannel='UC_second';assert.equal((await connect('add')).status,303);
  for(const id of ['analytics-a','analytics-b'])db.prepare("INSERT INTO media(id,name,size,state,created,source) VALUES(?,?,?,?,?,?)").run(id,id+'.mp4',100,'approved',now,'browser');
  const insert=db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,remote_id,updated) VALUES(?,?,'youtube','Clip','','private',?,'published',?,?)");
  insert.run('analytics-post-a','analytics-a',now,'vidA',now);insert.run('analytics-post-b','analytics-b',now,'vidB',now);
  db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run('studio:post-account:analytics-post-b','UC_second');
  e.PF_FETCH=async(url,opts)=>{
   const u=new URL(url);
   if(u.hostname==='youtubeanalytics.googleapis.com'){reports++;assert.equal(u.searchParams.get('ids'),'channel==MINE');const filter=u.searchParams.get('filters');if(filter)assert.equal(filter,'video==vidB');return js({columnHeaders:['day','views','estimatedMinutesWatched','averageViewDuration','averageViewPercentage','subscribersGained'].map(name=>({name})),rows:[[u.searchParams.get('startDate'),0,12,30,80,1]]})}
   if(u.pathname==='/youtube/v3/channels'&&u.searchParams.get('part')==='snippet,statistics'){lifetime++;return js({items:[{id:ytChannel,snippet:{title:'Fixture'},statistics:{hiddenSubscriberCount:true,viewCount:'123'}}]})}
   if(u.pathname==='/youtube/v3/videos'){const id=u.searchParams.get('id');return js({items:[{id,snippet:{channelId:ytChannel,title:'Video fixture'},statistics:{viewCount:'42'},status:{privacyStatus:'private'}}]})}
   return globalThis.fetch(url,opts);
  };
  assert.equal((await post({accountId:'UC_second',scope:'video',remoteId:'vidA',days:7,confirm:true})).status,409);assert.equal(reports,0);
  assert.equal((await post({accountId:'UC_second',days:7})).status,400);
  const payload={accountId:'UC_second',scope:'video',remoteId:'vidB',days:7,confirm:true};
  const r=await post(payload);assert.equal(r.status,200);const snap=await r.json();assert.equal(snap.channelId,'UC_second');assert.equal(snap.data.rows.length,7);assert.equal(snap.data.rows[0][1],0);assert.equal(snap.data.rows[1][1],null);assert.equal(snap.data.status,'partial');assert.equal(snap.data.timezone,'America/Los_Angeles');assert.equal(reports,1);
  assert.equal((await(await post(payload)).json()).cached,true);assert.equal(reports,1);
  assert.equal((await post({...payload,scope:'channel'})).status,429);
  assert.equal((await(await call(e,path+'/history?accountId=legacy')).json()).rows.length,0);
  assert.equal((await(await call(e,path+'/history?accountId=UC_second')).json()).rows.length,1);
  assert.equal((await call(e,path+'/detail?id='+snap.id,{auth:null})).status,401);
  ytChannel='UC_mock_channel';const live=await post({accountId:'legacy',scope:'lifetime',confirm:true});assert.equal(live.status,200);const stats=await live.json();assert.equal(stats.data.channel.subscribers,null);assert.equal(stats.data.videos[0].views,'42');assert.equal(stats.data.videos[0].likes,null);assert.equal(lifetime,1);
  db.prepare("UPDATE analytics_snapshots SET created=? WHERE id=?").run(now-31*86400,stats.id);assert.equal((await call(e,path+'/detail?id='+stats.id)).status,404);
  assert.equal((await call(e,'/api/oauth/disconnect',{method:'POST',data:{accountId:'UC_second'}})).status,200);assert.equal((await call(e,path+'/detail?id='+snap.id)).status,404);assert.equal(db.prepare("SELECT COUNT(*) n FROM analytics_snapshots WHERE account_id='UC_second' AND data_json IS NOT NULL").get().n,0);
  assert.equal(db.prepare("SELECT reason FROM analytics_snapshots WHERE id=?").get(snap.id).reason,'disconnected');
 }finally{ytChannel='UC_mock_channel'}
});

test('AI reconciliation is owner-only, evidence-bound, atomic and never refunds or replays',async()=>{
 const {e,db}=setup(),path='/api/studio/ai',now=Math.floor(Date.now()/1000);delete e.MEDIA;
 let network=0;e.PF_FETCH=async()=>{network++;throw Error('unexpected fetch')};
 Object.assign(e,{OPENAI_API_KEY:'fixture-secret',OPENAI_MODEL:'fixture',OPENAI_INPUT_MICROS_PER_MILLION:'1000000',OPENAI_OUTPUT_MICROS_PER_MILLION:'2000000'});
 const post=(suffix,data,auth=owner,headers={})=>call(e,path+suffix,{method:'POST',data,auth,headers});
 db.exec(readFileSync(new URL('../migrations/0007_ai_usage.sql',import.meta.url),'utf8'));
 const insert=(id,state,updated,reason)=>db.prepare("INSERT INTO ai_usage(id,fingerprint,provider,model,day,month,created,updated,state,reserved_tokens,reserved_micros,tokens,micros,reason) VALUES(?,'fp','openai','fixture',?,?,?,?,?,100,200,150,300,?)").run(id,new Date(now*1000).toISOString().slice(0,10),new Date(now*1000).toISOString().slice(0,7),updated,updated,state,reason);
 insert('over-a','unknown',now-700,'reservation_exceeded');insert('over-b','unknown',now-700,'reservation_exceeded');insert('active','reserved',now,null);insert('stale','reserved',now-700,null);
 const payload={id:'over-a',expectedState:'unknown',expectedUpdated:now-700,expectedTokens:150,expectedMicros:300,observedTokens:10,observedMicros:20,evidenceKind:'provider_record',evidenceRef:'audit-1',confirm:true};
 assert.equal((await post('/history/reconcile',payload)).status,503);
 db.exec(readFileSync(new URL('../migrations/0012_ai_reconciliation.sql',import.meta.url),'utf8'));
 const status=await(await call(e,path)).json();assert.equal(status.policy.enabled,false);assert.equal(status.reconciliationReady,true);assert.equal(status.usage.blocked,true);
 assert.equal((await post('/history/reconcile',payload,null)).status,401);
 assert.equal((await post('/history/reconcile',payload,owner,{origin:'https://evil.example'})).status,403);
 assert.equal((await post('/history/reconcile',{...payload,confirm:false})).status,400);
 assert.equal((await post('/history/reconcile',{...payload,expectedTokens:151})).status,409);
 assert.equal((await post('/history/reconcile',{...payload,id:'active',expectedState:'reserved',expectedUpdated:now})).status,409);
 const v=await(await post('/history/reconcile',payload)).json();assert.equal(v.usage.tokens,150);assert.equal(v.usage.micros,300);assert.equal(v.usage.state,'unknown');assert.equal(v.usage.reason,'reservation_exceeded');assert.equal(v.usage.reconcilable,false);assert.equal(v.reconciliation.ownerAttested,true);assert.equal(v.totals.blocked,true);
 assert.equal((await post('/history/reconcile',payload)).status,409);
 const second=await(await post('/history/reconcile',{...payload,id:'over-b',observedTokens:200,observedMicros:400,evidenceRef:'audit-2'})).json();assert.equal(second.usage.tokens,200);assert.equal(second.usage.micros,400);assert.equal(second.totals.blocked,false);
 const stale=await(await post('/history/reconcile',{...payload,id:'stale',expectedState:'reserved',evidenceRef:'audit-stale'})).json();assert.equal(stale.usage.state,'unknown');assert.equal(stale.usage.reason,'owner_stale_reserved');
 const d=await(await call(e,path+'/history/detail?id=over-a')).json();assert.equal(d.reconciliation.previousTokens,150);assert.equal(d.reconciliation.observedTokens,10);assert.equal(d.result,null);
 assert.throws(()=>db.exec("DELETE FROM ai_usage_reconciliation WHERE id='over-a'"));assert.throws(()=>db.exec("UPDATE ai_usage_reconciliation SET observed_tokens=0 WHERE id='over-a'"));
 const input={provider:'openai',transcript:'fixture',language:'Indonesia'},pre=await(await post('/preview',input)).json();assert.equal(pre.allowed,false);
 assert.equal((await post('',{...input,id:'over-a',fingerprint:pre.fingerprint,confirm:true})).status,409);assert.equal(network,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_usage').get().n,4);db.close();
});

test('AI retention prunes only confirmed old results atomically and exports accounting without content',async()=>{
 const {e,db}=setup(),path='/api/studio/ai',now=Math.floor(Date.now()/1000),old=now-31*86400;delete e.MEDIA;
 let network=0;e.PF_FETCH=async()=>{network++;throw Error('unexpected provider fetch')};
 Object.assign(e,{OPENAI_API_KEY:'fixture-secret',OPENAI_MODEL:'fixture',OPENAI_INPUT_MICROS_PER_MILLION:'1000000',OPENAI_OUTPUT_MICROS_PER_MILLION:'2000000'});
 const post=(suffix,data,auth=owner,headers={})=>call(e,path+suffix,{method:'POST',data,auth,headers});
 db.exec(readFileSync(new URL('../migrations/0007_ai_usage.sql',import.meta.url),'utf8'));
 db.exec(readFileSync(new URL('../migrations/0012_ai_reconciliation.sql',import.meta.url),'utf8'));
 const insert=(id,state,updated,result)=>db.prepare("INSERT INTO ai_usage(id,fingerprint,provider,model,day,month,created,updated,state,reserved_tokens,reserved_micros,tokens,micros,result_json) VALUES(?,'private-fingerprint','openai','fixture','2026-01-01','2026-01',?,?,?,100,200,150,300,?)").run(id,updated,updated,state,result);
 insert('old-a','succeeded',old,'{"title":"private-result"}');insert('old-b','succeeded',old,'{"title":"private-result"}');insert('new','succeeded',now,'{"title":"private-result"}');insert('reserved','reserved',old,null);
 const v=await(await call(e,path+'/history/prune-preview')).json();assert.deepEqual(v.rows.map(r=>r.id),['old-a','old-b']);assert.equal(v.retentionDays,30);
 const payload={ids:['old-a','old-b'],cutoff:v.cutoff,confirm:true};
 assert.equal((await post('/history/prune',payload,null)).status,401);
 assert.equal((await post('/history/prune',payload,owner,{origin:'https://evil.example'})).status,403);
 assert.equal((await post('/history/prune',{...payload,confirm:false})).status,400);
 assert.equal((await post('/history/prune',{...payload,ids:['old-a','new']})).status,409);
 assert.equal((await post('/history/prune',{...payload,ids:['old-a','reserved']})).status,409);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM ai_usage WHERE result_json IS NOT NULL").get().n,3);
 const exp=await(await call(e,path+'/history/export?offset=0')).json();assert.equal(exp.rows.length,4);assert.equal(exp.rows.find(r=>r.id==='old-a').tokens,150);assert.doesNotMatch(JSON.stringify(exp),/private-result|private-fingerprint|fixture-secret/);
 assert.equal((await call(e,path+'/history/export?offset=1')).status,400);
 const pruned=await(await post('/history/prune',payload)).json();assert.equal(pruned.pruned,2);assert.equal(pruned.ledgerPreserved,true);
 assert.equal((await post('/history/prune',payload)).status,409);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_usage').get().n,4);assert.equal(db.prepare('SELECT SUM(tokens) n FROM ai_usage').get().n,600);
 const detail=await(await call(e,path+'/history/detail?id=old-a')).json();assert.equal(detail.result,null);assert.equal(detail.usage.state,'succeeded');
 const input={provider:'openai',transcript:'fixture',language:'Indonesia'},pre=await(await post('/preview',input)).json();assert.equal(pre.allowed,false);
 assert.equal((await post('',{...input,id:'old-a',fingerprint:pre.fingerprint,confirm:true})).status,409);assert.equal(network,0);db.close();
});

test('external keys isolate scopes, rotate atomically, expire and preserve legacy read only',async()=>{
 const {e,db}=setup(),path='/api/studio',post=data=>call(e,path,{method:'POST',data}),read=(route,token)=>call(e,'/api/v1/'+route,{auth:null,headers:{authorization:'Bearer '+token}});
 const create=await(await post({kind:'key',action:'save',label:'status only'})).json();assert.deepEqual(create.scopes,['status:read']);
 assert.equal((await read('status',create.token)).status,200);assert.equal((await read('posts',create.token)).status,403);assert.equal((await read('media',create.token)).status,403);
 assert.equal((await post({kind:'key',action:'save',scopes:['publish:write']})).status,400);
 const m=await(await post({kind:'key',action:'save',scopes:['media:read','posts:read'],days:1})).json();
 assert.equal((await read('posts?page=bad',m.token)).status,400);assert.equal((await read('posts',m.token)).status,200);assert.equal((await read('status',m.token)).status,403);
 assert.equal((await post({kind:'key',action:'rotate',id:m.id,generation:1,confirm:true,scopes:['status:read']})).status,400);
 const rotated=await(await post({kind:'key',action:'rotate',id:m.id,generation:1,confirm:true,scopes:['posts:read']})).json();assert.equal(rotated.generation,2);assert.equal((await read('posts',m.token)).status,401);assert.equal((await read('posts',rotated.token)).status,200);assert.equal((await read('media',rotated.token)).status,403);
 assert.equal((await post({kind:'key',action:'rotate',id:m.id,generation:1,confirm:true})).status,409);
 const key='studio:key:'+m.id,row=JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(key).value);row.expires=1;db.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(row),key);assert.equal((await read('posts',rotated.token)).status,401);
 const legacyToken='pf_'+base64(crypto.getRandomValues(new Uint8Array(32))),digest=base64(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(legacyToken)));db.prepare('INSERT INTO settings VALUES(?,?)').run('studio:key:legacy-test',JSON.stringify({label:'Legacy',created:1,digest}));
 for(const route of ['status','posts','media'])assert.equal((await read(route,legacyToken)).status,200);
 const visible=await(await call(e,path)).json();assert.ok(!JSON.stringify(visible).includes(digest));assert.equal(visible.keys.find(k=>k.id==='legacy-test').legacy,true);
 assert.equal((await post({kind:'key',action:'delete',id:'legacy-test'})).status,200);assert.equal((await read('posts',legacyToken)).status,401);db.close();
});

test('external write receipts: private scratch only, idempotent atomic quotas and owner schedule approval',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000),ownerPost=(path,data,auth=owner)=>call(e,path,{method:'POST',data,auth});
 const createKey=data=>ownerPost('/api/studio',{kind:'key',action:'save',...data});
 const request=(path,token,key,data)=>call(e,'/api/v1/'+path,{method:'POST',auth:null,headers:{authorization:'Bearer '+token,'idempotency-key':key},data});
 assert.equal((await createKey({scopes:['drafts:write'],confirm:true})).status,403);
 e.ENABLE_EXTERNAL_WRITES='1';const k=await(await createKey({scopes:['drafts:write','schedule:request'],confirm:true})).json();
 const draft={title:'Private scratch',caption:'Caption',platform:'youtube',madeForKids:false};
 assert.equal((await request('drafts',k.token,'draft-key-1',draft)).status,503);
 db.exec(readFileSync(new URL('../migrations/0013_external_requests.sql',import.meta.url),'utf8'));
 const first=await(await request('drafts',k.token,'draft-key-1',draft)).json();assert.ok(first.draftId,JSON.stringify(first));
 const again=await(await request('drafts',k.token,'draft-key-1',draft)).json();assert.deepEqual(again,first);
 assert.equal((await request('drafts',k.token,'draft-key-1',{...draft,title:'changed'})).status,409);
 assert.equal((await request('drafts',k.token,'draft-key-2',{...draft,privacy:'public'})).status,400);
 const v=JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get('studio:cloud-draft:'+first.draftId).value);assert.equal(v.snapshot.privacy,'private');assert.equal(v.snapshot.mode,'draft');assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n,0);
 const token=await(await createKey({scopes:['status:read']})).json();assert.equal((await request('drafts',token.token,'draft-key-3',draft)).status,403);
 db.prepare("INSERT INTO media(id,name,size,state,created) VALUES('m-ext','clip.mp4',100,'approved',?)").run(now);
 db.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated,made_for_kids) VALUES('p-ext','m-ext','youtube','Title','Caption','private',?,'draft',?,0)").run(now,now);
 db.prepare("INSERT INTO oauth VALUES('youtube','sealed')").run();db.prepare("INSERT INTO settings VALUES('studio:youtube-binding',?)").run(JSON.stringify({id:'UC_test'}));
 const p={postId:'p-ext',mediaId:'m-ext',title:'Title',caption:'Caption',privacy:'private',accountId:'legacy',channelId:'UC_test',updated:now,oldDue:now,due:now+3600,madeForKids:false};
 const context=await(await call(e,'/api/v1/schedule-requests?postId=p-ext',{auth:null,headers:{authorization:'Bearer '+k.token}})).json();const {due,...expected}=p;assert.deepEqual(context.proposal,expected);
 const proposal=await(await request('schedule-requests',k.token,'schedule-key-1',p)).json();assert.ok(proposal.id,JSON.stringify(proposal));assert.equal(db.prepare("SELECT state FROM posts WHERE id='p-ext'").get().state,'draft');
 const inbox=await(await call(e,'/api/studio/external-requests')).json(),row=inbox.rows.find(r=>r.id===proposal.id);
 const review={id:row.id,digest:row.digest,action:'approve',rights:true,confirm:true};
 assert.equal((await ownerPost('/api/studio/external-requests',review,null)).status,401);
 assert.equal((await ownerPost('/api/studio/external-requests',{...review,rights:false})).status,409);
 db.prepare("UPDATE posts SET title='changed' WHERE id='p-ext'").run();assert.equal((await ownerPost('/api/studio/external-requests',review)).status,409);
 db.prepare("UPDATE posts SET title='Title' WHERE id='p-ext'").run();
 const scheduled=await(await ownerPost('/api/studio/external-requests',review)).json();assert.equal(scheduled.state,'scheduled',JSON.stringify(scheduled));assert.equal(db.prepare("SELECT due FROM posts WHERE id='p-ext'").get().due,p.due);
 assert.equal((await ownerPost('/api/studio/external-requests',review)).status,409);assert.deepEqual(await(await request('schedule-requests',k.token,'schedule-key-1',p)).json(),proposal);
 for(let i=0;i<18;i++)assert.equal((await request('drafts',k.token,'draft-more-'+i,draft)).status,200);
 assert.equal((await request('drafts',k.token,'draft-over-limit',draft)).status,429);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM external_requests').get().n,20);assert.throws(()=>db.exec('DELETE FROM external_requests'));
 assert.equal((await ownerPost('/api/studio',{kind:'key',action:'delete',id:k.id})).status,200);assert.equal((await request('drafts',k.token,'draft-key-1',draft)).status,401);db.close();
});

test('external read quota atomic UTC counters, key rotation and typed failures',async()=>{
 const {e,db}=setup(),create=async data=>(await call(e,'/api/studio',{method:'POST',data:{kind:'key',action:'save',...data}})).json(),read=token=>call(e,'/api/v1/status',{auth:null,headers:{authorization:'Bearer '+token}});
 const k=await create({});assert.equal((await read(k.token)).status,200);assert.equal((await(await call(e,'/api/studio')).json()).externalReadQuota,false);
 db.exec(readFileSync(new URL('../migrations/0014_external_read_quota.sql',import.meta.url),'utf8'));
 assert.equal((await(await call(e,'/api/studio')).json()).externalReadQuota,true);
 const identity=JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get('studio:key:'+k.id).value).identity,day=new Date().toISOString().slice(0,10);
 db.prepare('INSERT INTO external_read_quota VALUES(?,?,499)').run(identity,day);
 const pair=await Promise.all([read(k.token),read(k.token)]);assert.deepEqual(pair.map(r=>r.status).sort(),[200,429]);assert.equal((await pair.find(r=>r.status===429).json()).code,'quota_exhausted');
 const rotated=await(await call(e,'/api/studio',{method:'POST',data:{kind:'key',action:'rotate',id:k.id,generation:1,confirm:true}})).json();assert.equal((await read(rotated.token)).status,429);
 const other=await create({});db.prepare('INSERT INTO external_read_quota VALUES(?,?,500)').run('old-a',day);db.prepare('INSERT INTO external_read_quota VALUES(?,?,500)').run('old-b',day);db.prepare('INSERT INTO external_read_quota VALUES(?,?,499)').run('old-c',day);
 assert.equal((await read(other.token)).status,200);const limited=await read(other.token);assert.equal(limited.status,429);assert.equal((await limited.json()).code,'quota_exhausted');assert.equal(db.prepare('SELECT SUM(n) n FROM external_read_quota').get().n,2000);
 assert.equal((await(await call(e,'/api/v1/posts',{auth:null,headers:{authorization:'Bearer '+other.token}})).json()).code,'scope_or_origin_denied');db.close();
});

test('webhook outbox signs minimal events, blocks arbitrary URL and never retries ambiguous delivery',async()=>{
 const {e,db}=setup(),now=Math.floor(Date.now()/1000);e.ENABLE_EXTERNAL_WRITES='1';
 for(const file of ['0013_external_requests.sql','0015_webhook_outbox.sql'])db.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
 const path='/api/studio/webhooks',post=data=>call(e,path,{method:'POST',data});
 assert.equal((await post({action:'create',destinationId:'trusted',events:['draft.created'],confirm:true})).status,503);
 const {verifyWebhook}=await import('../src/webhooks.js');let mode='not_sent',calls=0,secret;
 e.ENABLE_WEBHOOKS='1';e.WEBHOOK_DESTINATIONS='["trusted"]';e.WEBHOOK_EGRESS={fetch:async req=>{
  calls++;assert.equal(req.url,'https://webhook-egress.invalid/v1/deliver');const v=await req.json();assert.equal(v.destinationId,'trusted');
  const b=JSON.parse(v.body),h=v.headers;assert.equal(b.type,'draft.created');assert.equal(b.title,undefined);assert.equal(b.caption,undefined);
  assert.equal(await verifyWebhook(secret,Number(h['x-postforge-timestamp']),b.deliveryId,v.body,h['x-postforge-signature'],now),true);
  assert.equal(await verifyWebhook(secret,Number(h['x-postforge-timestamp']),b.deliveryId,v.body+' ',h['x-postforge-signature'],now),false);
  if(mode==='unknown')throw Error('lost response');return js({deliveryId:b.deliveryId,state:mode,retryable:true});
 }};
 assert.equal((await post({action:'create',destinationId:'https://127.0.0.1/',events:['draft.created'],confirm:true})).status,400);
 const s=await(await post({action:'create',destinationId:'trusted',events:['draft.created'],confirm:true})).json();secret=s.secret;assert.ok(secret);
 const key=await(await call(e,'/api/studio',{method:'POST',data:{kind:'key',action:'save',scopes:['drafts:write'],confirm:true}})).json();
 const draft={title:'private fixture',madeForKids:false};const create=id=>call(e,'/api/v1/drafts',{method:'POST',auth:null,headers:{authorization:'Bearer '+key.token,'idempotency-key':id},data:draft});
 assert.equal((await create('fixture-001')).status,200);assert.equal((await create('fixture-001')).status,200);
 const snap=await(await call(e,path)).json();assert.equal(snap.deliveries.length,1);assert.equal(snap.events[0].expected,1);assert.equal(snap.events[0].queued,1);assert.ok(!JSON.stringify(snap).includes(secret));assert.equal(calls,0);
 const d=snap.deliveries[0].id;assert.equal((await(await post({action:'dispatch',id:d,confirm:true})).json()).state,'pending');assert.equal(calls,1);
 assert.equal((await post({action:'dispatch',id:d,confirm:true})).status,409);
 db.prepare('UPDATE webhook_deliveries SET next_try=0 WHERE id=?').run(d);mode='unknown';
 assert.equal((await(await post({action:'dispatch',id:d,confirm:true})).json()).state,'unknown');assert.equal(calls,2);assert.equal((await post({action:'dispatch',id:d,confirm:true})).status,409);
 assert.equal((await create('fixture-002')).status,200);assert.equal((await post({action:'revoke',id:s.id,revision:1,confirm:true})).status,200);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM webhook_deliveries WHERE state='cancelled'").get().n,1);assert.equal(calls,2);db.close();
});

test('v2 recovery manifest: keyset, redaction, checksum, preview, atomic safe restore and no replay',async()=>{
 const {e,db}=setup();const b='/api/studio/backup/v2?category=',p='/api/studio/restore/preview',a='/api/studio/restore/v2';
 const put=db.prepare('INSERT INTO settings(key,value) VALUES(?,?)');for(let i=0;i<12;i++)put.run('studio:idea:i'+String(i).padStart(2,'0'),JSON.stringify({title:'Idea '+i,notes:'notes',updated:1,token:'MUST_NOT_EXPORT'}));
 put.run('studio:metadata:m1',JSON.stringify({tags:'tag',source:'https://example.com/MUST_NOT_EXPORT',transcript:'MUST_NOT_EXPORT',score:1}));put.run('studio:upload:m1',JSON.stringify({url:'MUST_NOT_EXPORT'}));put.run('studio:asset:m1',JSON.stringify({width:100,cover:{type:'image/png',base64:'MUST_NOT_EXPORT'},subtitle:{format:'srt',content:'MUST_NOT_EXPORT'}}));
 db.prepare('INSERT INTO media(id,name,size,state,created,source_ref) VALUES(?,?,?,?,?,?)').run('m1','C:\\MUST_NOT_EXPORT\\clip.mp4',20,'uploading',1,'MUST_NOT_EXPORT');
 db.prepare('INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,session,updated) VALUES(?,?,?,?,?,?,?,?,?,?)').run('p1','m1','youtube','Clip','','private',1,'cancelled','MUST_NOT_EXPORT',1);
 const read=async c=>{const r=await call(e,b+c);assert.equal(r.status,200);return r.json()};
 assert.equal((await call(e,b+'ideas',{auth:null})).status,401);assert.equal((await call(e,b+'__proto__')).status,400);
 const first=await read('ideas');assert.equal(first.rows.length,10);assert.ok(first.nextCursor);assert.equal((await read('ideas&cursor='+encodeURIComponent(first.nextCursor))).rows.length,2);
 for(const c of ['ideas','metadata','media','posts','sidecars'])assert.ok(!JSON.stringify(await read(c)).includes('MUST_NOT_EXPORT'));
 assert.equal((await read('media')).rows[0].value.incompleteTransfer,1);assert.equal((await read('posts')).rows[0].value.remoteEvidence,1);assert.equal((await read('workflowJobs')).available,false);
 const post=(path,data)=>call(e,path,{method:'POST',data});
 const changed=structuredClone(first);changed.rows[0].value.title='tampered';assert.equal((await post(p,{manifest:changed})).status,400);
 const v=await (await post(p,{manifest:first})).json();assert.equal(v.rows[0].status,'conflict');assert.equal(db.prepare("SELECT COUNT(*) n FROM settings WHERE key LIKE 'studio:idea:%'").get().n,12);
 db.exec("DELETE FROM settings WHERE key LIKE 'studio:idea:%'");const pv=await(await post(p,{manifest:first})).json();assert.equal(pv.rows[0].status,'new');assert.equal(db.prepare("SELECT COUNT(*) n FROM settings WHERE key LIKE 'studio:idea:%'").get().n,0);
 const input={manifest:first,previewDigest:pv.previewDigest,ids:[first.rows[0].id,first.rows[1].id],confirm:true};
 const rr=await post(a,input);assert.equal(rr.status,200);assert.equal((await rr.json()).restored,2);assert.equal((await post(a,input)).status,409);
 assert.equal((await post(p,{manifest:await read('posts')})).status,400);assert.equal(db.prepare("SELECT state FROM posts WHERE id='p1'").get().state,'cancelled');assert.equal(db.prepare("SELECT state FROM media WHERE id='m1'").get().state,'uploading');
});

test('legacy backup is redacted and legacy restore cannot bypass caps',async()=>{
 const {e,db}=setup(),put=db.prepare('INSERT INTO settings(key,value) VALUES(?,?)');
 put.run('studio:metadata:m1',JSON.stringify({tags:'okay',source:'PRIVATE_SENTINEL',transcript:'PRIVATE_SENTINEL',token:'PRIVATE_SENTINEL'}));
 put.run('studio:rule:r1',JSON.stringify({title:'Rule',convertedTo:'wf1',secret:'PRIVATE_SENTINEL'}));
 db.prepare('INSERT INTO media(id,name,size,state,created) VALUES(?,?,?,?,?)').run('m1','C:\\PRIVATE_SENTINEL\\clip.mp4',20,'approved',1);
 db.prepare('INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,remote_id,error,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('p1','m1','youtube','Clip','','private',1,'published','PRIVATE_SENTINEL','PRIVATE_SENTINEL',1);
 const b=await call(e,'/api/studio/backup');assert.equal(b.status,200);assert.ok(!JSON.stringify(await b.json()).includes('PRIVATE_SENTINEL'));assert.equal(b.headers.get('referrer-policy'),'no-referrer');
 const tok='pf_'+base64(crypto.getRandomValues(new Uint8Array(32)));put.run('studio:key:old',JSON.stringify({label:'Legacy',created:1,digest:base64(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(tok)))}));
 const read=await call(e,'/api/v1/posts',{auth:null,headers:{authorization:'Bearer '+tok}});assert.equal(read.status,200);const items=(await read.json()).items;assert.equal(items[0].remote_id,null);assert.equal(items[0].error,null);
 for(let i=0;i<199;i++)put.run('studio:idea:i'+i,JSON.stringify({title:'Idea',notes:''}));
 const restore=records=>call(e,'/api/studio/restore',{method:'POST',data:{format:'postforge-workspace-v1',confirm:true,records}});
 const rec=id=>({key:'studio:idea:'+id,value:{title:'New',notes:''}});
 assert.equal((await restore([rec('same'),rec('same')])).status,400);
 const rr=await restore([rec('a'),rec('b')]);assert.equal(rr.status,200);assert.deepEqual(await rr.json(),{restored:1,skipped:1});
 assert.equal(db.prepare("SELECT COUNT(*) n FROM settings WHERE key LIKE 'studio:idea:%'").get().n,200);
 assert.equal((await call(e,'/api/studio',{method:'POST',data:{kind:'idea',action:'save',id:'extra',title:'Extra'}})).status,409);
 assert.equal((await call(e,'/api/studio',{method:'POST',data:{kind:'idea',action:'save',id:'i0',title:'Updated'}})).status,200);
 put.run('studio:trash:m1',JSON.stringify({previous:'approved',at:1}));
 assert.equal((await call(e,'/api/studio',{method:'POST',data:{kind:'metadata',action:'save',id:'m1',tags:'changed'}})).status,409);
});
