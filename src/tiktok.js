import {workspaceZone} from './timezone.js';
import {providerActivationGuard,localCancelGuard} from './schedule-policy.js';
// Experimental TikTok Inbox adapter. No Direct Post or implicit consent.
const apiRoot='https://open.tiktokapis.com';
const goodId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const configured=e=>!!(e.TIKTOK_CLIENT_KEY&&e.TIKTOK_CLIENT_SECRET);
const pullReady=e=>configured(e)&&typeof e.APP_ORIGIN==='string'&&e.APP_ORIGIN.startsWith('https://')&&e.TIKTOK_VERIFIED_MEDIA_ORIGIN===e.APP_ORIGIN;
const get=async(e,x,k)=>(await x.one(e,'SELECT value FROM settings WHERE key=?',k))?.value;
const put=(e,x,k,v)=>x.run(e,'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',k,v);
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
const tk=a=>'tiktok:'+a,ak=a=>'studio:tt-account:'+a,pk=id=>'studio:tt-target:'+id;
const callback=e=>e.APP_ORIGIN+'/api/studio/tiktok/callback';
async function provider(e,x,path,token,data){
 const opts={redirect:'error',headers:{Authorization:'Bearer '+token}};
 if(data){opts.method='POST';opts.headers['Content-Type']='application/json';opts.body=JSON.stringify(data)}
 const r=await (e.PF_FETCH||fetch)(apiRoot+path,opts);let v;try{v=await r.json()}catch{}
 if(!r.ok||v?.error?.code!=='ok'||!v.data)throw x.error('TikTok API menolak permintaan ('+r.status+'). Periksa izin, kuota dan status akun.',502);
 return v.data;
}
async function exchange(e,x,params){
 const r=await (e.PF_FETCH||fetch)(apiRoot+'/v2/oauth/token/',{method:'POST',redirect:'error',body:new URLSearchParams({client_key:e.TIKTOK_CLIENT_KEY,client_secret:e.TIKTOK_CLIENT_SECRET,...params})});
 let v;try{v=await r.json()}catch{}
 const scopes=String(v?.scope||'').split(',');
 if(!r.ok||v?.error||!goodId(v?.open_id)||typeof v.access_token!=='string'||!v.access_token||!Number.isFinite(v.expires_in)||v.expires_in<=60||!scopes.includes('video.upload')||!scopes.includes('user.info.basic'))throw x.error('TikTok OAuth gagal atau scope tidak lengkap.',409);
 return v;
}
async function identity(e,x,token,expected){
 const v=await provider(e,x,'/v2/user/info/?fields=open_id,display_name',token);
 if(v.user?.open_id!==expected)throw x.error('Identitas akun TikTok tidak cocok.',409);
 return {id:expected,title:String(v.user.display_name||expected).slice(0,150),verifiedAt:x.now()};
}
function tokenRecord(v,t){return {analyticsScope:String(v.scope||'').split(',').includes('video.list'),id:v.open_id,token:v.access_token,exp:t+Math.min(v.expires_in,86400),refresh:typeof v.refresh_token==='string'?v.refresh_token:null,refreshExp:Number.isFinite(v.refresh_expires_in)&&v.refresh_expires_in>0?t+v.refresh_expires_in:0};}
async function credential(e,x,a){
 if(!configured(e)||!goodId(a))throw x.error('TikTok belum dikonfigurasi atau akun invalid.',409);
 const row=await x.one(e,'SELECT value FROM oauth WHERE key=?',tk(a));if(!row)throw x.error('Akun TikTok terputus.',409);
 const saved=await x.unseal(e,row.value);if(!saved||saved.id!==a||typeof saved.token!=='string'||!saved.token)throw x.error('Identitas token tidak cocok.',409);
 return {row,saved};
}
// No token refresh in analytics: reserve against the exact current credential.
export async function tiktokAnalyticsAccess(e,x,a){
 const {row,saved}=await credential(e,x,a);
 if(saved.analyticsScope!==true||!Number.isFinite(saved.exp)||saved.exp<=x.now()+120)throw x.error('Reconnect TikTok dengan izin video.list dan token aktif.',409);
 return {token:saved.token,account:{id:a},credential:row.value};
}
async function access(e,x,a){
 const {row,saved}=await credential(e,x,a);
 if(saved.exp>x.now()+120)return saved.token;
 if(!saved.refresh||saved.refreshExp<=x.now()+60)throw x.error('Token TikTok kedaluwarsa. Login ulang akun yang sama.',409);
 const lockKey='studio:tt-refresh-lock:'+a,lock=x.random(),t=x.now();
 const lockValue=JSON.stringify({id:lock,exp:t+120});
 const acquired=await x.run(e,"INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE json_extract(settings.value,'$.exp')<=?",lockKey,lockValue,t);
 if(!acquired.meta?.changes)throw x.error('Refresh token sedang berlangsung. Coba kembali.',409);
 try{
  const latest=await x.one(e,'SELECT value FROM oauth WHERE key=?',tk(a));if(latest?.value!==row.value)throw x.error('Koneksi berubah. Coba kembali.',409);
  const v=await exchange(e,x,{grant_type:'refresh_token',refresh_token:saved.refresh});
  if(v.open_id!==a)throw x.error('Identitas refresh token tidak cocok.',409);
  const fresh=tokenRecord(v,x.now());if(!fresh.refresh||!fresh.refreshExp)throw x.error('Refresh token baru tidak tersedia. Login ulang.',409);
  const account=parse(await get(e,x,ak(a)));if(!account||account.id!==a)throw x.error('Identitas akun tidak ditemukan.',409);
  const result=await e.DB.batch([e.DB.prepare("UPDATE oauth SET value=? WHERE key=? AND value=? AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)").bind(await x.seal(e,fresh),tk(a),row.value,lockKey,lockValue),e.DB.prepare("UPDATE settings SET value=? WHERE key=? AND changes()=1").bind(JSON.stringify({...account,expiresAt:fresh.exp,refreshExpiresAt:fresh.refreshExp,analyticsScope:fresh.analyticsScope}),ak(a))]);
  if(!result[0].meta?.changes)throw x.error('Koneksi berubah saat refresh; login ulang bila diperlukan.',409);
  return fresh.token;
 }finally{await x.run(e,'DELETE FROM settings WHERE key=? AND value=?',lockKey,lockValue)}
}
export async function tiktokSnapshot(e,x){
 const [rows,keys]=await Promise.all([x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:tt-account:%' ORDER BY key LIMIT 30"),x.all(e,"SELECT key FROM oauth WHERE key LIKE 'tiktok:%'")]);
 const connected=new Set(keys.map(k=>k.key));
 return {configured:configured(e),pullReady:pullReady(e),accounts:rows.flatMap(row=>{const v=parse(row.value);return v&&goodId(v.id)?[{id:v.id,title:v.title,verifiedAt:v.verifiedAt,analyticsScope:v.analyticsScope===true,analyticsTokenActive:v.expiresAt>x.now()+120,expiresAt:v.expiresAt,refreshExpiresAt:v.refreshExpiresAt||null,connected:connected.has(tk(v.id))&&(v.expiresAt>x.now()||v.refreshExpiresAt>x.now()),refreshAvailable:connected.has(tk(v.id))&&v.refreshExpiresAt>x.now()}]:[]})};
}
export async function tiktokRoute(req,e,x,u){
 const p=u.pathname,method=req.method;
 if(p==='/api/studio/tiktok'&&method==='GET')return tiktokSnapshot(e,x);
 if(!configured(e))throw x.error('Set TIKTOK_CLIENT_KEY dan TIKTOK_CLIENT_SECRET.',503);
 if(p==='/api/studio/tiktok/start'&&method==='POST'){
  const d=await x.body(req),target=d.accountId||null;if(target!==null&&!goodId(target))throw x.error('Akun invalid.');
  const analytics=d.analytics===true;if(analytics&&(e.ENABLE_TIKTOK_ANALYTICS!=='1'||d.confirm!==true||!target))throw x.error('Izin Analytics eksplisit dan akun reconnect wajib.',409);
  const state=x.random();await put(e,x,'studio:tt-oauth-state',await x.seal(e,{state,target,analytics,exp:x.now()+600}));
  const url=new URL('https://www.tiktok.com/v2/auth/authorize/');url.search=new URLSearchParams({client_key:e.TIKTOK_CLIENT_KEY,response_type:'code',scope:'user.info.basic,video.upload'+(analytics?',video.list':''),redirect_uri:callback(e),state,disable_auto_auth:'1'});return {url:url.href};
 }
 if(p==='/api/studio/tiktok/callback'&&method==='GET'){
  const raw=await get(e,x,'studio:tt-oauth-state');if(!raw)throw x.error('OAuth state invalid.',403);
  const s=await x.unseal(e,raw),code=u.searchParams.get('code');if(!code||s.exp<x.now()||!await x.equal(s.state,u.searchParams.get('state')))throw x.error('OAuth state invalid.',403);
  if(!(await x.run(e,"DELETE FROM settings WHERE key='studio:tt-oauth-state' AND value=?",raw)).meta?.changes)throw x.error('OAuth state consumed.',403);
  const v=await exchange(e,x,{grant_type:'authorization_code',code,redirect_uri:callback(e)});
  if(s.analytics===true&&(!String(v.scope||'').split(',').includes('video.list')||e.ENABLE_TIKTOK_ANALYTICS!=='1'))throw x.error('Izin Analytics belum diberikan.',409);
  if(s.target&&s.target!==v.open_id)throw x.error('Reconnect menggunakan akun berbeda.',409);
  const a=await identity(e,x,v.access_token,v.open_id);const old=await get(e,x,ak(a.id));
  if(!old&&(await x.one(e,"SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'studio:tt-account:%'")).n>=30)throw x.error('Batas akun TikTok tercapai.',409);
  const saved=tokenRecord(v,x.now());a.expiresAt=saved.exp;a.refreshExpiresAt=saved.refreshExp;a.analyticsScope=saved.analyticsScope;
  await e.DB.batch([e.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(ak(a.id),JSON.stringify(a)),e.DB.prepare('INSERT INTO oauth(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(tk(a.id),await x.seal(e,saved))]);
  return {redirect:e.APP_ORIGIN+'/#settings'};
 }
 if(p==='/api/studio/tiktok/verify'&&method==='POST'){const d=await x.body(req),token=await access(e,x,d.accountId);return identity(e,x,token,d.accountId);}
 if(p==='/api/studio/tiktok/disconnect'&&method==='POST'){
  const d=await x.body(req);if(!goodId(d.accountId)||d.confirm!==true)throw x.error('Konfirmasi wajib.');
  const res=await x.run(e,"DELETE FROM oauth WHERE key=? AND NOT EXISTS(SELECT 1 FROM posts WHERE platform='tiktok' AND state IN ('scheduled','uploading','processing','review') AND EXISTS(SELECT 1 FROM settings WHERE key='studio:tt-target:'||posts.id AND value=?))",tk(d.accountId),d.accountId);
  if(!res.meta?.changes&&await x.one(e,'SELECT key FROM oauth WHERE key=?',tk(d.accountId)))throw x.error('Akun masih mempunyai job aktif.',409);
  return {ok:true};
 }
 if(p==='/api/studio/tiktok/enable'&&method==='POST'){
  const d=await x.body(req);if(typeof d.id!=='string'||!goodId(d.accountId)||d.confirm!==true)throw x.error('Konfirmasi upload wajib.');
  if(!pullReady(e)||!e.MEDIA)throw x.error('Domain media TikTok belum diverifikasi atau R2 belum aktif.',503);
  await access(e,x,d.accountId);
  const guard="id=? AND platform='tiktok' AND state='manual' AND "+localCancelGuard+" AND EXISTS(SELECT 1 FROM media WHERE media.id=posts.media_id AND media.state='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:trash:'||media.id)) AND EXISTS(SELECT 1 FROM oauth WHERE key=?) AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:tt-target:'||posts.id)";
  const scheduled=await x.one(e,"SELECT due FROM posts WHERE id=?",d.id);if(!scheduled)throw x.error('Post tidak ditemukan.',404);
  const policy=providerActivationGuard(d.accountId,scheduled.due,await workspaceZone(e,x));
  const rows=await e.DB.batch([e.DB.prepare("UPDATE posts SET state='scheduled',updated=? WHERE "+guard+" AND "+policy.sql).bind(x.now(),d.id,tk(d.accountId),...policy.args),e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE changes()=1").bind(pk(d.id),d.accountId)]);
  if(!rows[0].meta?.changes||!rows[1].meta?.changes)throw x.error('Pilih job TikTok manual yang belum diunggah.',409);
  return {ok:true};
 }
 if(p==='/api/studio/tiktok/resume-status'&&method==='POST'){
  const d=await x.body(req);if(typeof d.id!=='string'||d.confirm!==true)throw x.error('Konfirmasi wajib.');
  const post=await x.one(e,"SELECT * FROM posts WHERE id=? AND platform='tiktok' AND state='review' AND lease=0",d.id);
  const session=post?.session?await x.unseal(e,post.session):null;
  if(session?.phase!=='poll')throw x.error('Hanya pemeriksaan status setelah upload yang bisa dilanjutkan.',409);
  await access(e,x,await get(e,x,pk(post.id)));
  const res=await x.run(e,"UPDATE posts SET state='processing',error=NULL,next_try=0,attempts=0,updated=? WHERE id=? AND state='review' AND lease=0 AND session=?",x.now(),post.id,post.session);if(!res.meta?.changes)throw x.error('Job berubah.',409);return {ok:true};
 }
 throw x.error('Not found.',404);
}
// One unguessable, time-limited capability per approved job. Store only the digest.
// The route intentionally requires no owner cookie: TikTok retrieves it server-to-server.
const mediaKey=async(x,token)=>'studio:tt-download:'+x.b64(await x.sha(token));
export async function tiktokMedia(req,e,x,u){
 if(!pullReady(e)||!e.MEDIA||u.search||!['GET','HEAD'].includes(req.method))throw x.error('Not found.',404);
 const token=u.pathname.slice('/api/tiktok-media/'.length);
 if(!/^[A-Za-z0-9_-]{43}$/.test(token))throw x.error('Not found.',404);
 const key=await mediaKey(x,token),v=parse(await get(e,x,key));
 if(!v||v.exp<=x.now())throw x.error('Not found.',404);
 const m=await x.one(e,"SELECT m.id,m.size FROM media m JOIN posts p ON p.media_id=m.id WHERE p.id=? AND p.platform='tiktok' AND p.state IN ('uploading','processing') AND m.id=? AND m.state='approved' AND EXISTS(SELECT 1 FROM settings WHERE key='studio:tt-target:'||p.id)",v.post,v.media);
 if(!m)throw x.error('Not found.',404);
 const range=x.range(req.headers.get('range'),m.size);
 if(range===false)return new Response(null,{status:416,headers:{'content-range':'bytes */'+m.size,'cache-control':'private,no-store'}});
 const headers=new Headers({'content-type':'video/mp4','content-length':String(range?range.length:m.size),'accept-ranges':'bytes','cache-control':'private,no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow'});
 if(range)headers.set('content-range','bytes '+range.offset+'-'+(range.offset+range.length-1)+'/'+m.size);
 const o=req.method==='HEAD'?null:await e.MEDIA.get(m.id,range?{range}:undefined);
 if(req.method==='GET'&&!o)throw x.error('Not found.',404);
 return new Response(o?.body||null,{status:range?206:200,headers});
}
export async function tiktokJob(e,x,p){
 const a=await get(e,x,pk(p.id)),token=await access(e,x,a);
 let s=p.session?await x.unseal(e,p.session):null;
 const save=async(v,state='uploading',offset=p.offset,delay=60)=>{
  const res=await x.run(e,"UPDATE posts SET session=?,state=?,offset=?,next_try=?,updated=? WHERE id=? AND lease=?",await x.seal(e,v),state,offset,x.now()+delay,x.now(),p.id,p.lease);if(!res.meta?.changes)throw x.error('Job lease berubah.',409);
 };
 const review=message=>x.run(e,"UPDATE posts SET state='review',error=?,updated=? WHERE id=? AND lease=?",message,x.now(),p.id,p.lease);
 if(s?.phase?.endsWith('_intent'))return review('TikTok: hasil transfer tidak pasti. Periksa Inbox; tidak diulang otomatis.');
 if(!s){
  if(!pullReady(e))throw x.error('Domain media TikTok belum diverifikasi.',503);
  await identity(e,x,token,a);
  const m=await x.one(e,"SELECT id,size FROM media WHERE id=? AND state='approved'",p.media_id);if(!m)throw x.error('Media tidak tersedia.',409);
  if(!Number.isSafeInteger(m.size)||m.size<1||m.size>80000000)throw x.error('Ukuran media tidak didukung.',409);
  const capability=x.random(),key=await mediaKey(x,capability);
  // Persist intent before network side effect. A restart cannot create another upload.
  await save({phase:'init_intent',key});
  await put(e,x,key,JSON.stringify({post:p.id,media:m.id,exp:x.now()+3600}));
  const v=await provider(e,x,'/v2/post/publish/inbox/video/init/',token,{source_info:{source:'PULL_FROM_URL',video_url:e.APP_ORIGIN+'/api/tiktok-media/'+capability}});
  if(typeof v.publish_id!=='string'||!v.publish_id||v.publish_id.length>200)throw x.error('TikTok publish ID invalid.',502);
  await save({phase:'poll',id:v.publish_id,key,size:m.size,created:x.now()},'processing',0);return;
 }
 if(s.phase==='poll'){
  const v=await provider(e,x,'/v2/post/publish/status/fetch/',token,{publish_id:s.id});
  const status=String(v.status||'UNKNOWN');
  const evidence=JSON.stringify({at:x.now(),accountId:a,publishId:s.id,status,state:status==='PUBLISH_COMPLETE'?'published':'processing'});
  if(['SEND_TO_USER_INBOX','PUBLISH_COMPLETE','FAILED'].includes(status)&&s.key)await x.run(e,'DELETE FROM settings WHERE key=?',s.key);
  if(status==='PUBLISH_COMPLETE'){
   await e.DB.batch([e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM posts WHERE id=? AND lease=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind('studio:remote:'+p.id,evidence,p.id,p.lease),e.DB.prepare("UPDATE posts SET state='published',remote_id=?,offset=?,error=NULL,next_try=0,updated=? WHERE id=? AND lease=?").bind(s.id,s.size,x.now(),p.id,p.lease)]);return;
  }
  await x.run(e,"INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM posts WHERE id=? AND lease=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",'studio:remote:'+p.id,evidence,p.id,p.lease);
  if(status==='FAILED')return review('TikTok processing failed: '+String(v.fail_reason||'unknown').slice(0,100));
  if(!['PROCESSING_UPLOAD','PROCESSING_DOWNLOAD','SEND_TO_USER_INBOX'].includes(status)||x.now()-s.created>7*86400)return review('TikTok status perlu diperiksa.');
  await save(s,'processing',status==='SEND_TO_USER_INBOX'?s.size:p.offset,status==='SEND_TO_USER_INBOX'?900:60);return;
 }
 return review('TikTok job phase invalid.');
}

export {pullReady as tiktokPullReady};
