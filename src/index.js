import {cleanupAnalytics} from './analytics.js';
import {localCancelGuard} from './schedule-policy.js';
import {workflowRoute,workflowTick,workflowJobTick,workflowEventTick,expireApprovals} from './workflows.js';
import {agentOwner,agentHeartbeat,ingestIdentity} from './worker-agents.js';
import {assetRoute,agentSidecar} from './assets.js';
import {uploadRoute} from './uploads.js';
import {limitGuard,wibStart} from './monitor.js';
import {tiktokRoute,tiktokJob,tiktokMedia} from './tiktok.js';
import {metaRoute,metaJob} from './meta.js';
import {uploadStatus,remoteSchedule,retryPlan,providerError,LEAD_SECONDS} from './publishing.js';
import {studio,heartbeat,external} from './studio.js';
import {externalWrite} from './external-requests.js';
import {draftRoute} from './drafts.js';
const enc = new TextEncoder(), dec = new TextDecoder();
const now = () => Math.floor(Date.now()/1000);
const id = () => crypto.randomUUID();
const json = (data,status=200) => new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'}});
const error = (message,status=400) => Object.assign(new Error(message),{status});
const b64 = x => btoa(String.fromCharCode(...new Uint8Array(x))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const un64 = x => Uint8Array.from(atob(x.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(x.length/4)*4,'=')), c=>c.charCodeAt(0));
const sha = async s => new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s)));
async function equal(a,b){if(!a||!b)return false;const x=await sha(a),y=await sha(b);let d=0;for(let i=0;i<x.length;i++)d|=x[i]^y[i];return d===0;}
// Google owner sign-in is separate from the YouTube publishing OAuth client.
const SESSION='__Host-pf_session', TX='__Host-pf_login';
const random=()=>b64(crypto.getRandomValues(new Uint8Array(32)));
const loginReady=e=>!!(e.OWNER_EMAIL&&e.APP_ORIGIN&&e.LOGIN_GOOGLE_CLIENT_ID&&e.LOGIN_GOOGLE_CLIENT_SECRET&&/^[A-Za-z0-9_-]{43}$/.test(e.SESSION_SECRET||'')&&un64(e.SESSION_SECRET).length===32);
const sessionKey=e=>crypto.subtle.importKey('raw',un64(e.SESSION_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
async function signed(e,value){const p=b64(enc.encode(JSON.stringify(value)));return p+'.'+b64(await crypto.subtle.sign('HMAC',await sessionKey(e),enc.encode(p)));}
async function readSigned(e,s,kind){try{if(!s||s.length>4096)return null;const [p,m,...rest]=s.split('.');if(!m||rest.length||!await crypto.subtle.verify('HMAC',await sessionKey(e),un64(m),enc.encode(p)))return null;const v=JSON.parse(dec.decode(un64(p)));return v.kind===kind&&Number.isSafeInteger(v.exp)&&v.exp>now()?v:null;}catch{return null;}}
function cookie(req,name){return (req.headers.get('cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='))?.slice(name.length+1)||'';}
const setCookie=(name,value,age)=>`${name}=${value}; Path=/; Max-Age=${age}; Secure; HttpOnly; SameSite=Lax`;
function loginResponse(body,status=200,cookies=[],location){const h=new Headers({'cache-control':'no-store','content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",'x-content-type-options':'nosniff','referrer-policy':'no-referrer'});for(const c of cookies)h.append('set-cookie',c);if(location)h.set('location',location);return new Response(body,{status,headers:h});}
function loginPage(message='',status=200,ready=true,cookies=[]){return loginResponse(`<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PostForge — Sign in</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f2eb;color:#293b55;font:16px system-ui,sans-serif;padding:24px}main{width:min(100%,390px)}.brand{font-weight:750;font-size:24px;letter-spacing:-1px}h1{font-size:38px;line-height:1.08;letter-spacing:-1.8px;margin:38px 0 12px}p{line-height:1.55;color:#526174}a{display:block;margin-top:26px;padding:14px 18px;background:#293b55;color:white;text-align:center;text-decoration:none;border-radius:8px;font-weight:600}small{display:block;margin-top:22px;color:#526174}.notice{color:#8c3535}</style></head><body><main><div class="brand">✦ PostForge</div><h1>Welcome to your studio.</h1><p>Private workspace. Sign in with your authorized Google account.</p>${message?`<p class="notice">${message}</p>`:''}${ready?'<a href="/auth/google">Continue with Google</a>':''}<small>Owner access only · No public registration</small></main></body></html>`,status,cookies);}
export async function verifyOwner(req,e){origin(req,e);if(!loginReady(e))throw error('Google login belum dikonfigurasi.',503);const s=await readSigned(e,cookie(req,SESSION),'session');if(!s||typeof s.email!=='string'||s.email!==e.OWNER_EMAIL.trim().toLowerCase()||typeof s.sub!=='string'||!s.sub)throw error('Authentication required.',401);return s.email;}
async function loginStart(req,e){const o=origin(req,e);if(!loginReady(e))return loginPage('Google login belum dikonfigurasi.',503,false);const state=random(),verifier=random(),nonce=random();const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');u.search=new URLSearchParams({client_id:e.LOGIN_GOOGLE_CLIENT_ID.trim(),redirect_uri:o+'/auth/google/callback',response_type:'code',scope:'openid email',state,nonce,code_challenge:b64(await sha(verifier)),code_challenge_method:'S256',prompt:'select_account',login_hint:e.OWNER_EMAIL});return loginResponse(null,303,[setCookie(TX,await signed(e,{kind:'login',state,verifier,nonce,exp:now()+600}),600)],u.href);}
// Accept Google's documented verified-email representation, but never truthy strings such as "false".
const loginFail=(code)=>{throw Object.assign(new Error(code),{loginCode:code});};
async function googleIdentity(token,e,nonce){
  if(typeof token!=='string'||token.length>16000)loginFail('ID_TOKEN_MISSING');
  const [h,p,s,...rest]=token.split('.');
  if(!h||!p||!s||rest.length)loginFail('ID_TOKEN_FORMAT');
  let head,c;
  try{head=JSON.parse(dec.decode(un64(h)));c=JSON.parse(dec.decode(un64(p)));}catch{loginFail('ID_TOKEN_FORMAT');}
  if(!head||!c||head.alg!=='RS256'||typeof head.kid!=='string')loginFail('ID_TOKEN_ALGORITHM');
  if(!['https://accounts.google.com','accounts.google.com'].includes(c.iss))loginFail('ISSUER');
  if(c.aud!==e.LOGIN_GOOGLE_CLIENT_ID.trim()||(c.azp&&c.azp!==e.LOGIN_GOOGLE_CLIENT_ID.trim()))loginFail('CLIENT_ID');
  if(!Number.isSafeInteger(c.exp)||c.exp<=now()||!Number.isSafeInteger(c.iat)||c.iat>now()+60)loginFail('TOKEN_TIME');
  if(c.nonce!==nonce)loginFail('NONCE');
  if(c.email_verified!==true&&c.email_verified!=='true')loginFail('EMAIL_UNVERIFIED');
  if(typeof c.email!=='string'||typeof c.sub!=='string'||!c.sub)loginFail('IDENTITY_MISSING');
  let jwk;
  try{
    const r=await fetch('https://www.googleapis.com/oauth2/v3/certs',{redirect:'error'});
    if(!r.ok)loginFail('CERTIFICATES');
    jwk=(await r.json()).keys?.find(k=>k.kid===head.kid&&k.kty==='RSA');
  }catch{loginFail('CERTIFICATES');}
  if(!jwk)loginFail('CERTIFICATE_KEY');
  let valid=false;
  try{const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);valid=await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,un64(s),enc.encode(h+'.'+p));}catch{loginFail('SIGNATURE');}
  if(!valid)loginFail('SIGNATURE');
  return c;
}
const loginMessages={
  INVALID_CLIENT:'Google menolak Client ID atau Client Secret. Periksa LOGIN_GOOGLE_CLIENT_ID dan LOGIN_GOOGLE_CLIENT_SECRET.',
  INVALID_GRANT:'Kode login sudah tidak berlaku atau konfigurasi redirect URI tidak cocok. Mulai login baru.',
  UNAUTHORIZED_CLIENT:'Google tidak mengizinkan OAuth client ini. Periksa tipe Web application dan konfigurasi client.',
  REDIRECT_URI:'Redirect URI Google tidak cocok dengan callback PostForge.',
  TOKEN_HTTP:'Google menolak pertukaran kode OAuth. Periksa konfigurasi Google.',
  TOKEN_NETWORK:'PostForge gagal menghubungi server token Google. Coba lagi.',
  TOKEN_RESPONSE:'Respons server token Google tidak valid.',
  ID_TOKEN_MISSING:'Google tidak mengirim ID token. Periksa scope openid.',
  ID_TOKEN_FORMAT:'Format ID token Google tidak valid.',
  ID_TOKEN_ALGORITHM:'Algoritma ID token Google tidak valid.',
  ISSUER:'Penerbit ID token tidak cocok.',
  CLIENT_ID:'ID token diterbitkan untuk OAuth Client ID lain.',
  TOKEN_TIME:'Masa berlaku ID token tidak valid.',
  NONCE:'Sesi login tidak cocok. Mulai login baru.',
  EMAIL_UNVERIFIED:'Email Google belum terverifikasi.',
  IDENTITY_MISSING:'Identitas akun Google tidak lengkap.',
  CERTIFICATES:'PostForge gagal mengambil sertifikat Google. Coba lagi.',
  CERTIFICATE_KEY:'Kunci penandatangan Google tidak ditemukan. Coba lagi.',
  SIGNATURE:'Tanda tangan ID token Google tidak dapat diverifikasi.',
  SESSION:'PostForge gagal membuat sesi aman.'
};
async function loginCallback(req,e,u){
  const o=origin(req,e);
  if(!loginReady(e))return loginPage('Google login belum dikonfigurasi.',503,false);
  const clear=setCookie(TX,'',0),s=await readSigned(e,cookie(req,TX),'login'),code=u.searchParams.get('code');
  if(!s||!code||code.length>4096||!await equal(s.state,u.searchParams.get('state')))return loginPage('Login kedaluwarsa atau dibatalkan. Coba lagi.',403,true,[clear]);
  let stage='TOKEN_NETWORK';
  try{
    const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:e.LOGIN_GOOGLE_CLIENT_ID.trim(),client_secret:e.LOGIN_GOOGLE_CLIENT_SECRET.trim(),grant_type:'authorization_code',code,redirect_uri:o+'/auth/google/callback',code_verifier:s.verifier}),redirect:'error'});
    stage='TOKEN_RESPONSE';
    let result;
    try{result=await r.json();}catch{loginFail(r.ok?'TOKEN_RESPONSE':'TOKEN_HTTP');}
    if(!r.ok){
      const known={invalid_client:'INVALID_CLIENT',invalid_grant:'INVALID_GRANT',unauthorized_client:'UNAUTHORIZED_CLIENT',redirect_uri_mismatch:'REDIRECT_URI'};
      loginFail(Object.hasOwn(known,result?.error)?known[result.error]:'TOKEN_HTTP');
    }
    stage='ID_TOKEN_FORMAT';
    const c=await googleIdentity(result?.id_token,e,s.nonce);
    if(c.email.toLowerCase()!==e.OWNER_EMAIL.trim().toLowerCase())return loginPage('Akun Google ini tidak diizinkan.',403,true,[clear]);
    stage='SESSION';
    const session=await signed(e,{kind:'session',email:c.email.toLowerCase(),sub:c.sub,exp:now()+28800});
    return loginResponse(null,303,[clear,setCookie(SESSION,session,28800)],o+'/');
  }catch(err){
    const reason=Object.hasOwn(loginMessages,err?.loginCode)?err.loginCode:stage;
    console.warn('[PostForge Google Login] '+reason);
    return loginPage(loginMessages[reason]+' ('+reason+')',403,true,[clear]);
  }
}
const run=(e,q,...a)=>e.DB.prepare(q).bind(...a).run();
const one=(e,q,...a)=>e.DB.prepare(q).bind(...a).first();
const all=async(e,q,...a)=>(await e.DB.prepare(q).bind(...a).all()).results;
const audit=(e,a,r='')=>run(e,'INSERT INTO audit(at,action,ref) VALUES(?,?,?)',now(),a,r);
const setting=async(e,k)=>(await one(e,'SELECT value FROM settings WHERE key=?',k))?.value;
const vaultKey=async e=>{const k=un64(e.ENCRYPTION_KEY||'');if(k.length!==32)throw error('Encryption key belum dikonfigurasi.',503);return crypto.subtle.importKey('raw',k,'AES-GCM',false,['encrypt','decrypt']);};
async function seal(e,value){const iv=crypto.getRandomValues(new Uint8Array(12));return b64(iv)+'.'+b64(await crypto.subtle.encrypt({name:'AES-GCM',iv},await vaultKey(e),enc.encode(JSON.stringify(value))));}
async function unseal(e,value){const [iv,c]=value.split('.');return JSON.parse(dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:un64(iv)},await vaultKey(e),un64(c))));}
const saveToken=async(e,t)=>run(e,'INSERT INTO oauth(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value','youtube',await seal(e,t));
const readToken=async e=>{let r=await one(e,"SELECT value FROM oauth WHERE key='youtube'");return r?unseal(e,r.value):null;};
const maxFile=e=>Math.min(80000000,Math.max(1,Number(e.MAX_FILE_BYTES)||80000000));
const maxStorage=e=>Math.min(8000000000,Math.max(1,Number(e.MAX_STORAGE_BYTES)||1000000000));
const ensureStorage=e=>{if(!e.MEDIA)throw error('Storage belum aktif. Lihat README.',503);};
async function body(req){if(!req.headers.get('content-type')?.includes('application/json'))throw error('JSON required.',415);const limit=262144;if(Number(req.headers.get('content-length'))>limit)throw error('Payload terlalu besar (256 KiB).',413);if(!req.body)throw error('JSON required.');const reader=req.body.getReader(),decoder=new TextDecoder();let count=0,s='';try{while(true){const {done,value}=await reader.read();if(done)break;count+=value.byteLength;if(count>limit){await reader.cancel();throw error('Payload terlalu besar (256 KiB).',413)}s+=decoder.decode(value,{stream:true})}s+=decoder.decode();}finally{reader.releaseLock()}try{const d=JSON.parse(s);if(!d||typeof d!=='object'||Array.isArray(d))throw Error();return d}catch{throw error('JSON invalid.');}}
const text=(s,n)=>{if(typeof s!=='string'||s.length>n)throw error('Teks tidak valid.');return s.trim();};
const changed=r=>r.meta.changes>0;
export function range(value,size){if(!value)return null;const m=/^bytes=(\d*)-(\d*)$/.exec(value);if(!m||(!m[1]&&!m[2])||!size)return false;let start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2])),end=m[1]?(m[2]?Math.min(size-1,Number(m[2])):size-1):size-1;if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)return false;return {offset:start,length:end-start+1};}
export function validateSchedule(d,t=now()){const title=text(d.title,100),caption=text(d.caption||'',4500),platforms=d.platforms;if(!title||!Array.isArray(platforms)||!platforms.length||new Set(platforms).size!==platforms.length||platforms.some(p=>!['youtube','tiktok','instagram','facebook'].includes(p))||d.rights!==true)throw error('Judul, platform dan konfirmasi hak konten wajib.');if(!Number.isSafeInteger(d.due)||d.due<t-60||d.due>t+365*86400)throw error('Jadwal tidak valid.');if(!['private','unlisted','public'].includes(d.privacy))throw error('Privasi invalid.');if(typeof d.madeForKids!=='boolean')throw error('Pilih status konten anak.');return {title,caption,platforms,due:d.due,privacy:d.privacy,madeForKids:d.madeForKids};}
async function upload(req,e,source){ensureStorage(e);const size=Number(req.headers.get('content-length')),name=text(req.headers.get('x-filename')||'clip.mp4',200);if(!Number.isSafeInteger(size)||size<12||size>maxFile(e)||!name.toLowerCase().endsWith('.mp4')||!req.body)throw error('MP4 wajib, 12 byte–'+maxFile(e)+' byte, Content-Length diperlukan.',413);
  const ref=req.headers.get('x-upload-id');if(source==='openshorts'&&!/^[a-f0-9]{64}$/.test(ref||''))throw error('X-Upload-Id (SHA-256) wajib.');if(ref){const existing=await one(e,'SELECT id,state,size FROM media WHERE source_ref=?',ref);if(existing?.state==='deleted'){await run(e,"UPDATE media SET source_ref=NULL WHERE id=? AND state='deleted'",existing.id);}else if(existing){if(existing.size!==size||existing.state==='uploading')throw error('Upload ID sedang diproses atau ukuran tidak cocok.',409);return json({id:existing.id,state:existing.state,duplicate:true});}}const key=id();const r=await run(e,`INSERT INTO media(id,name,size,state,created,source,source_ref) SELECT ?,?,?,'uploading',?,?,? WHERE (SELECT COALESCE(SUM(size),0) FROM media WHERE state!='deleted')+?<=?`,key,name,size,now(),source,ref,size,maxStorage(e));if(!changed(r))throw error('Batas storage tercapai.',409);
  try{const o=await e.MEDIA.put(key,req.body,{httpMetadata:{contentType:'video/mp4'}});if(o.size!==size)throw error('Ukuran file berbeda.');await run(e,"UPDATE media SET state='review' WHERE id=?",key);await audit(e,'media_uploaded',key);return json({id:key,state:'review'},201);}catch(err){try{await e.MEDIA.delete(key);await run(e,"UPDATE media SET state='deleted',deleted=?,source_ref=NULL WHERE id=?",now(),key);}catch{}throw error('Upload gagal; periksa storage.',502);}
}
async function preview(req,e,key,download=false){ensureStorage(e);const m=await one(e,"SELECT * FROM media WHERE id=? AND state NOT IN ('deleted','uploading') AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:trash:'||media.id) AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:deleting:'||media.id)",key);if(!m)throw error('File tidak ditemukan.',404);const r=range(req.headers.get('range'),m.size);if(r===false)return new Response(null,{status:416,headers:{'content-range':`bytes */${m.size}`}});const o=await e.MEDIA.get(key,r?{range:r}:undefined);if(!o)throw error('File tidak tersedia.',404);const h=new Headers({'content-type':'video/mp4','content-length':String(r?r.length:m.size),'accept-ranges':'bytes','cache-control':'private,no-store','x-content-type-options':'nosniff'});if(r)h.set('content-range',`bytes ${r.offset}-${r.offset+r.length-1}/${m.size}`);if(download)h.set('content-disposition',`attachment; filename="${m.name.replace(/[^a-zA-Z0-9._-]/g,'_')}"`);return new Response(o.body,{status:r?206:200,headers:h});}
async function clean(e,key,manual=false){ensureStorage(e);const m=await one(e,'SELECT * FROM media WHERE id=?',key);if(!m||m.state==='deleted')return;const n=await one(e,"SELECT COUNT(*) n,SUM(CASE WHEN state NOT IN ('published','cancelled') THEN 1 ELSE 0 END) active,SUM(CASE WHEN state='published' THEN 1 ELSE 0 END) done FROM posts WHERE media_id=?",key);if(n.active||(!manual&&!n.done)||m.state==='uploading')throw error('Video masih diperlukan.',409);if(manual&&!['rejected','review','approved'].includes(m.state))throw error('Tidak dapat menghapus.',409); // lock blocks scheduling during deletion
  const marker='studio:deleting:'+key;
  const locked=await e.DB.batch([e.DB.prepare("UPDATE media SET state='rejected' WHERE id=? AND state IN ('approved','review','rejected') AND NOT EXISTS(SELECT 1 FROM posts WHERE media_id=? AND state NOT IN ('published','cancelled')) AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:trash:'||media.id)").bind(key,key),e.DB.prepare("INSERT OR IGNORE INTO settings(key,value) SELECT ?,'1' WHERE changes()=1").bind(marker)]);
  if(!changed(locked[0]))throw error('Video masih diperlukan atau ada di recycle bin.',409);
  await e.MEDIA.delete(key);
  await e.DB.batch([e.DB.prepare("UPDATE media SET state='deleted',deleted=? WHERE id=?").bind(now(),key),e.DB.prepare("DELETE FROM settings WHERE key IN (?,?,?)").bind(marker,'studio:asset:'+key,'studio:media-collection:'+key)]);
  await audit(e,'media_deleted',key);
}
function origin(req,e){const u=new URL(req.url);if(!e.APP_ORIGIN||u.origin!==e.APP_ORIGIN)throw error('APP_ORIGIN tidak sesuai.',503);return u.origin;}
async function googleToken(e,params){const res=await (e.PF_FETCH||fetch)('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({...params,client_id:e.GOOGLE_CLIENT_ID,client_secret:e.GOOGLE_CLIENT_SECRET}),redirect:'error'});if(!res.ok)throw await providerError(res,'Google OAuth gagal; periksa koneksi akun');return res.json();}

const channelKey='studio:youtube-binding';
async function channelBinding(e){const row=await one(e,'SELECT value FROM settings WHERE key=?',channelKey);if(!row)return null;const b=JSON.parse(row.value);if(!b||typeof b.id!=='string'||!b.id)throw error('Identitas channel tidak valid.',409);return b;}
async function channelIdentity(e,token){const r=await (e.PF_FETCH||fetch)('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',{headers:{authorization:'Bearer '+token},redirect:'error'});if(!r.ok)throw await providerError(r,'Verifikasi channel YouTube gagal');const items=(await r.json()).items;if(!Array.isArray(items)||items.length!==1||typeof items[0].id!=='string'||!items[0].id)throw error('Channel tidak dapat ditentukan secara unik.',409);return {id:items[0].id,title:String(items[0].snippet?.title||items[0].id).slice(0,150),verifiedAt:now()};}
async function pinChannel(e,v){await run(e,'INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)',channelKey,JSON.stringify(v));const bound=await channelBinding(e);if(bound.id!==v.id)throw error('Channel berbeda dari channel yang terikat ke workspace. Gunakan channel yang sama.',409);await run(e,"UPDATE settings SET value=? WHERE key=?",JSON.stringify(v),channelKey);return v;}
async function verifiedAccess(e,force=false){const raw=await one(e,"SELECT value FROM oauth WHERE key='youtube'");if(!raw)throw error('YouTube belum terhubung.',409);const saved=await unseal(e,raw.value);if(!saved?.refresh)throw error('YouTube belum terhubung.',409);const token=(await googleToken(e,{grant_type:'refresh_token',refresh_token:saved.refresh})).access_token;let account=await channelBinding(e);if(force||!account||!saved.channelId){const v=await channelIdentity(e,token);if((await one(e,"SELECT value FROM oauth WHERE key='youtube'"))?.value!==raw.value)throw error('Koneksi berubah; coba lagi.',409);if(saved.channelId&&saved.channelId!==v.id)throw error('Identitas token tidak cocok.',409);account=await pinChannel(e,v);if(!saved.channelId)await run(e,"UPDATE oauth SET value=? WHERE key='youtube' AND value=?",await seal(e,{...saved,channelId:account.id}),raw.value);}if(saved.channelId&&saved.channelId!==account.id)throw error('Identitas token tidak cocok.',409);return {token,account};}
async function connectChannel(e,t){const old=await one(e,"SELECT value FROM oauth WHERE key='youtube'");let account=await channelBinding(e);if(!account&&old){await verifiedAccess(e,true);account=await channelBinding(e);}if(!account&&!old&&await one(e,"SELECT id FROM posts WHERE platform='youtube' AND state IN ('scheduled','uploading','processing','review') AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:post-account:'||posts.id) LIMIT 1"))throw error('Antrean lama belum memiliki identitas channel. Selesaikan antrean dahulu.',409);const v=await channelIdentity(e,t.access_token);if(await one(e,'SELECT key FROM settings WHERE key=?','studio:account:'+v.id))throw error('Channel sudah terdaftar sebagai akun tambahan. Gunakan reconnect akun tersebut.',409);await pinChannel(e,v);await saveToken(e,{refresh:t.refresh_token,channelId:v.id});await run(e,"DELETE FROM settings WHERE key='studio:youtube'");}
async function remoteVideo(e,token,id){if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(id))throw error('Video ID invalid.');const r=await (e.PF_FETCH||fetch)('https://www.googleapis.com/youtube/v3/videos?part=snippet,status,processingDetails&id='+encodeURIComponent(id),{headers:{authorization:'Bearer '+token},redirect:'error'});if(!r.ok)throw await providerError(r,'Status YouTube gagal diperiksa');return (await r.json()).items?.[0]||null;}
function assessRemote(v,p,account){if(!v||v.snippet?.channelId!==account.id)return {state:'review',error:'Video remote tidak ditemukan pada channel terikat.'};const status=v.status||{};if(['failed','rejected','deleted'].includes(status.uploadStatus)||['failed','terminated'].includes(v.processingDetails?.processingStatus))return {state:'review',error:'YouTube processing failed'};if(status.uploadStatus!=='processed')return {state:'processing',error:null};if(status.privacyStatus!==p.privacy)return {state:'review',error:'Privasi aktual '+String(status.privacyStatus||'tidak diketahui')+' berbeda dari target '+p.privacy+'. Periksa YouTube Studio.'};return {state:'published',error:null};}
async function recordRemote(e,p,v,account,result){const t=now(),evidence=JSON.stringify({at:t,channelId:account.id,remoteId:p.remote_id,privacy:v?.status?.privacyStatus||null,uploadStatus:v?.status?.uploadStatus||null,publishAt:v?.status?.publishAt||null,state:result.state});await e.DB.batch([e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM posts WHERE id=? AND lease=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind('studio:remote:'+p.id,evidence,p.id,p.lease),e.DB.prepare("UPDATE posts SET state=?,error=?,next_try=?,updated=? WHERE id=? AND lease=?").bind(result.state,result.error,result.state==='processing'?(result.nextTry||t+300):0,t,p.id,p.lease)]);}


const accountOK=a=>a==='legacy'||(typeof a==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(a));
const accountTokenKey=a=>a==='legacy'?'youtube':'youtube:'+a;
const postAccountSQL="COALESCE((SELECT value FROM settings WHERE key='studio:post-account:'||posts.id),'legacy')";
async function postAccount(e,p){const a=await setting(e,'studio:post-account:'+p.id)||'legacy';if(!accountOK(a))throw error('Target akun tidak valid.',409);return a;}
async function accountList(e){const [legacy,rows,keys,pauses]=await Promise.all([channelBinding(e),all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:account:%' ORDER BY key LIMIT 30"),all(e,"SELECT key FROM oauth WHERE key='youtube' OR key LIKE 'youtube:%'"),all(e,"SELECT key FROM settings WHERE key LIKE 'studio:account-pause:%' AND value='1'")]);const paused=new Set(pauses.map(p=>p.key.slice('studio:account-pause:'.length)));const connected=new Set(keys.map(k=>k.key));return [{accountId:'legacy',id:legacy?.id||null,title:legacy?.title||'Channel lama / default',verifiedAt:legacy?.verifiedAt||null,paused:paused.has('legacy'),connected:connected.has('youtube')},...rows.flatMap(row=>{try{const v=JSON.parse(row.value),a=row.key.slice('studio:account:'.length);return [{accountId:a,id:v.id,title:v.title,verifiedAt:v.verifiedAt,paused:paused.has(a),connected:connected.has(accountTokenKey(a))}]}catch{return []}})];}
async function accountAccess(e,a='legacy',force=false){if(!accountOK(a))throw error('Target akun invalid.');if(a==='legacy')return verifiedAccess(e,force);const key=accountTokenKey(a),raw=await one(e,'SELECT value FROM oauth WHERE key=?',key);if(!raw)throw error('Akun target tidak terhubung.',409);const saved=await unseal(e,raw.value);if(saved.channelId!==a||!saved.refresh)throw error('Identitas token tidak cocok.',409);const token=(await googleToken(e,{grant_type:'refresh_token',refresh_token:saved.refresh})).access_token;if(!token)throw error('Access token tidak tersedia.',502);const identity=await channelIdentity(e,token);if(identity.id!==a)throw error('Channel token tidak cocok dengan target.',409);if((await one(e,'SELECT value FROM oauth WHERE key=?',key))?.value!==raw.value)throw error('Koneksi berubah; coba lagi.',409);if(force)await run(e,"UPDATE settings SET value=? WHERE key=?",JSON.stringify(identity),'studio:account:'+a);return {token,account:identity};}
async function connectAdditional(e,t,mode,target){const v=await channelIdentity(e,t.access_token);if(!accountOK(v.id)||v.id==='legacy')throw error('Channel ID invalid.',409);if(mode==='reconnect'&&target!==v.id)throw error('Channel berbeda dari target reconnect.',409);let legacy=await channelBinding(e);if(!legacy&&await one(e,"SELECT key FROM oauth WHERE key='youtube'")){await verifiedAccess(e,true);legacy=await channelBinding(e);}if(legacy?.id===v.id)throw error('Channel ini adalah akun lama. Gunakan reconnect akun lama.',409);
 const key='studio:account:'+v.id,existing=await one(e,'SELECT key FROM settings WHERE key=?',key);if(mode==='add'&&existing)throw error('Channel sudah terdaftar; gunakan reconnect.',409);if(mode==='reconnect'&&!existing)throw error('Akun belum terdaftar.',404);const token=await seal(e,{refresh:t.refresh_token,channelId:v.id});
 if(mode==='add'){try{await e.DB.batch([e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:account:%')<30").bind(key,JSON.stringify(v)),e.DB.prepare("INSERT INTO oauth(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=?)").bind(accountTokenKey(v.id),token,key)]);}catch{throw error('Akun sudah terdaftar; gunakan reconnect.',409)}if(!await one(e,'SELECT key FROM oauth WHERE key=?',accountTokenKey(v.id)))throw error('Batas akun tercapai.',409);}
 else await e.DB.batch([e.DB.prepare("UPDATE settings SET value=? WHERE key=?").bind(JSON.stringify(v),key),e.DB.prepare("INSERT INTO oauth(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(accountTokenKey(v.id),token)]);
}
async function disconnectAccount(e,a){if(!accountOK(a))throw error('Akun invalid.');const key=accountTokenKey(a);const result=await run(e,"DELETE FROM oauth WHERE key=? AND NOT EXISTS(SELECT 1 FROM posts WHERE platform='youtube' AND state IN ('scheduled','uploading','processing','review') AND "+postAccountSQL+"=?)",key,a);if(!changed(result)){if(await one(e,'SELECT key FROM oauth WHERE key=?',key))throw error('Selesaikan atau hentikan job aktif pada akun ini sebelum disconnect.',409);return;}if(a==='legacy')await run(e,"DELETE FROM settings WHERE key='studio:youtube'");await audit(e,'youtube_disconnected',a);}

async function oauthStart(e,req){const input=await body(req),mode=input.mode||'legacy',target=input.accountId||'legacy';if(!['legacy','add','reconnect'].includes(mode)||!accountOK(target)||(mode==='reconnect'&&target==='legacy'))throw error('Mode akun invalid.');const o=origin(req,e);if(!e.GOOGLE_CLIENT_ID||!e.GOOGLE_CLIENT_SECRET)throw error('Google OAuth belum dikonfigurasi.',503);await vaultKey(e);const state=b64(crypto.getRandomValues(new Uint8Array(32))),verifier=b64(crypto.getRandomValues(new Uint8Array(32)));await run(e,"INSERT INTO oauth(key,value) VALUES('state',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",await seal(e,{state,verifier,exp:now()+600,mode,target}));const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');u.search=new URLSearchParams({client_id:e.GOOGLE_CLIENT_ID,redirect_uri:o+'/api/oauth/callback',response_type:'code',scope:'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly'+(e.ENABLE_YOUTUBE_CAPTIONS==='1'?' https://www.googleapis.com/auth/youtube.force-ssl':'')+(e.ENABLE_YOUTUBE_ANALYTICS==='1'?' https://www.googleapis.com/auth/yt-analytics.readonly':''),access_type:'offline',prompt:'consent select_account',state,code_challenge:b64(await sha(verifier)),code_challenge_method:'S256'});return json({url:u.href});}
async function oauthCallback(e,req,u){const r=await one(e,"SELECT value FROM oauth WHERE key='state'");if(!r)throw error('OAuth state tidak ada.',403);const s=await unseal(e,r.value);if(s.exp<now()||!await equal(s.state,u.searchParams.get('state'))||!u.searchParams.get('code'))throw error('OAuth state invalid.',403);const del=await run(e,"DELETE FROM oauth WHERE key='state' AND value=?",r.value);if(!changed(del))throw error('OAuth state sudah digunakan.',403);const t=await googleToken(e,{grant_type:'authorization_code',code:u.searchParams.get('code'),redirect_uri:origin(req,e)+'/api/oauth/callback',code_verifier:s.verifier});if(!t.refresh_token)throw error('Refresh token tidak diberikan.',502);if(s.mode==='add'||s.mode==='reconnect')await connectAdditional(e,t,s.mode,s.target);else await connectChannel(e,t);await audit(e,'youtube_connected');return Response.redirect(origin(req,e)+'/#accounts',303);}
async function accessToken(e){return (await verifiedAccess(e)).token;}
async function yt(e,p){const preupload=await setting(e,'studio:preupload:'+p.id)==='1';const m=await one(e,'SELECT * FROM media WHERE id=?',p.media_id);if(!m||m.state==='deleted')throw error('Media hilang.');const {token,account}=await accountAccess(e,await postAccount(e,p));const auth={authorization:'Bearer '+token};if(p.remote_id){const v=await remoteVideo(e,token,p.remote_id);let result=assessRemote(v,p,account);if(preupload&&now()<p.due&&v?.snippet?.channelId===account.id&&!['failed','rejected','deleted'].includes(v?.status?.uploadStatus)&&!['failed','terminated'].includes(v?.processingDetails?.processingStatus))result=remoteSchedule(v,p,preupload,now());await recordRemote(e,p,v,account,result);return;}
  let session=p.session?await unseal(e,p.session):null;if(!session){const r=await (e.PF_FETCH||fetch)('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',{method:'POST',headers:{...auth,'content-type':'application/json','x-upload-content-length':String(m.size),'x-upload-content-type':'video/mp4'},body:JSON.stringify({snippet:{title:p.title,description:p.caption,categoryId:'22'},status:uploadStatus(p,preupload,now())}),redirect:'error'});if(!r.ok)throw await providerError(r,'Inisialisasi upload YouTube gagal');session=r.headers.get('location');if(!session)throw error('YouTube tidak memberikan upload URL.',502);const su=new URL(session);if(su.protocol!=='https:'||su.hostname!=='www.googleapis.com')throw error('Upload URL invalid.',502);if(!changed(await run(e,'UPDATE posts SET session=?,updated=? WHERE id=? AND lease=?',await seal(e,session),now(),p.id,p.lease)))throw error('Job lease berubah.',409);}
  const sessionUrl=new URL(session);if(sessionUrl.protocol!=='https:'||sessionUrl.hostname!=='www.googleapis.com')throw error('Upload URL invalid.',502);
  // Query server offset first: never create a fresh session after ambiguous upload.
  let r=await (e.PF_FETCH||fetch)(session,{method:'PUT',headers:{...auth,'content-length':'0','content-range':`bytes */${m.size}`},body:new Uint8Array(0),redirect:'manual'});
  const finish=async res=>{const j=await res.json();if(!j.id)throw error('YouTube response tanpa ID.',502);await run(e,"UPDATE posts SET remote_id=?,state='processing',offset=?,next_try=?,updated=? WHERE id=? AND lease=?",j.id,m.size,now()+300,now(),p.id,p.lease);};
  if(r.ok){await finish(r);return;}if([404,410].includes(r.status)){await run(e,"UPDATE posts SET state='review',error=?,updated=? WHERE id=? AND lease=?",'Sesi upload kedaluwarsa. Cek YouTube Studio sebelum rekonsiliasi; tidak diulang otomatis.',now(),p.id,p.lease);return;}if(r.status!==308)throw await providerError(r,'Upload session perlu diperiksa');const end=/^bytes=0-(\d+)$/.exec(r.headers.get('range')||'');const start=end?Number(end[1])+1:0;if(start>=m.size)throw error('Offset YouTube invalid.',502);const length=Math.min(4*1024*1024,m.size-start);const o=await e.MEDIA.get(m.id,{range:{offset:start,length}});if(!o)throw error('Media hilang.',502);r=await (e.PF_FETCH||fetch)(session,{method:'PUT',headers:{...auth,'content-type':'video/mp4','content-range':`bytes ${start}-${start+length-1}/${m.size}`},body:await o.arrayBuffer(),redirect:'manual'});if(r.ok){await finish(r);return;}if([404,410].includes(r.status)){await run(e,"UPDATE posts SET state='review',error=?,updated=? WHERE id=? AND lease=?",'Sesi upload kedaluwarsa. Cek YouTube Studio sebelum rekonsiliasi; tidak diulang otomatis.',now(),p.id,p.lease);return;}if(r.status!==308)throw await providerError(r,'Upload chunk gagal');const ack=/^bytes=0-(\d+)$/.exec(r.headers.get('range')||'');const offset=ack?Number(ack[1])+1:0;if(offset<start||offset>start+length||offset>=m.size)throw error('Offset server tidak valid.',502);await run(e,"UPDATE posts SET state='uploading',offset=?,next_try=?,updated=? WHERE id=? AND lease=?",offset,now()+60,now(),p.id,p.lease);
}
async function tick(e){
 try{await cleanupAnalytics(e,{one,run,now})}catch{console.warn('Analytics cleanup failed')}
 try{await expireApprovals(e,{one,run,now})}catch{console.warn('Approval expiry sweep failed')}
 if(await setting(e,'paused')!=='0'||!e.MEDIA)return;
 try{await workflowEventTick(e,{one,all,run,now,id,error})}catch{console.warn('Workflow event dispatch failed')}
 try{await workflowJobTick(e,{one,all,run,now,id,error})}catch{console.warn('Workflow queue tick failed')}
 const t=now();if(t%300<60){try{await workflowTick(e,{one,all,run,now,id,error,audit})}catch{console.warn('Workflow execution failed')}}
 const eligible="(due<=? OR (due<=? AND EXISTS(SELECT 1 FROM settings WHERE key='studio:preupload:'||posts.id AND value='1')))";
 const unpaused="(platform!='youtube' OR NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:account-pause:'||"+postAccountSQL+" AND value='1'))";
 const limit=limitGuard();
 const cap=e.PUBLISH_JOBS_PER_TICK==='2'?2:1;
 const jobs=await all(e,"SELECT * FROM posts WHERE (platform='youtube' OR (platform IN ('instagram','facebook') AND EXISTS(SELECT 1 FROM settings WHERE key='studio:meta-target:'||posts.id)) OR (platform='tiktok' AND EXISTS(SELECT 1 FROM settings WHERE key='studio:tt-target:'||posts.id))) AND state IN ('scheduled','uploading','processing') AND "+eligible+" AND next_try<=? AND lease<? AND "+unpaused+" AND "+limit+" ORDER BY next_try,due,id LIMIT ?",t,t+LEAD_SECONDS,t,t,wibStart(t),cap);
 for(const p of jobs){
  const clock=now();if(await setting(e,'paused')!=='0')break;
  const lease=clock+600;
  const claim=await e.DB.batch([e.DB.prepare("UPDATE posts SET lease=?,state=CASE WHEN state='scheduled' THEN 'uploading' ELSE state END WHERE id=? AND lease<? AND state=? AND due=? AND next_try=? AND updated=? AND "+eligible+" AND "+unpaused+" AND "+limit).bind(lease,p.id,clock,p.state,p.due,p.next_try,p.updated,clock,clock+LEAD_SECONDS,wibStart(clock)),e.DB.prepare("INSERT INTO audit(at,action,ref) SELECT ?,'job_started',? WHERE changes()=1 AND ?='scheduled'").bind(clock,p.id,p.state)]);
  if(!changed(claim[0]))continue;
  let requests=0;
  const jobEnv={...e,PF_FETCH:(...args)=>{requests++;return fetch(...args)}};
  try{
   if(p.platform==='youtube')await yt(jobEnv,{...p,lease});else if(p.platform==='tiktok')await tiktokJob(jobEnv,{one,all,run,now,error,seal,unseal,random,b64,sha},{...p,lease});else await metaJob(jobEnv,{one,all,run,now,error,seal,unseal},{...p,lease});
   const current=await one(e,"SELECT state,offset,remote_id FROM posts WHERE id=? AND lease=?",p.id,lease);
   if(current){await run(e,"UPDATE posts SET attempts=0,error=CASE WHEN state='review' THEN error ELSE NULL END WHERE id=? AND lease=?",p.id,lease);if(current.state!==p.state||current.remote_id!==p.remote_id)try{await audit(e,'job_'+current.state,p.id)}catch{}}
  }catch(err){const attempts=p.attempts+1,plan=p.platform==='youtube'?retryPlan(err,attempts,now()):{terminal:true,code:p.platform+'_review',message:err.status?String(err.message).slice(0,250):'Provider network/runtime error; periksa platform sebelum tindakan berikutnya.',nextTry:0};
   await run(e,"UPDATE posts SET state=CASE WHEN ?=1 THEN 'review' ELSE state END,attempts=?,error=?,next_try=?,updated=? WHERE id=? AND lease=?",plan.terminal?1:0,attempts,plan.message,plan.nextTry,now(),p.id,lease);
   try{await audit(e,'job_'+(plan.terminal?'dead_letter_':'retry_')+plan.code,p.id)}catch{}
  }finally{try{if(requests)await audit(e,'job_api_attempts:'+requests,p.id)}catch{}await run(e,'UPDATE posts SET lease=0 WHERE id=? AND lease=?',p.id,lease);}
 }
 if(jobs.length===2)return;

  if(await setting(e,'cleanup')!=='1')return;
  const subtitleHold=e.ENABLE_YOUTUBE_CAPTIONS==='1'?" AND NOT (EXISTS(SELECT 1 FROM settings WHERE key='studio:asset:'||m.id AND json_type(value,'$.subtitle')='object') AND EXISTS(SELECT 1 FROM posts p WHERE p.media_id=m.id AND p.platform='youtube' AND p.state='published' AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:yt-subtitle:'||p.id AND json_extract(value,'$.state')='acknowledged')))":"";
  const ready=await all(e,"SELECT m.id FROM media m WHERE m.state IN ('approved','rejected') AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:trash:'||m.id) AND EXISTS(SELECT 1 FROM posts p WHERE p.media_id=m.id AND p.state='published') AND NOT EXISTS(SELECT 1 FROM posts p WHERE p.media_id=m.id AND p.state NOT IN ('published','cancelled')) AND NOT EXISTS(SELECT 1 FROM posts p WHERE p.media_id=m.id AND p.platform IN ('instagram','facebook','tiktok') AND p.session IS NOT NULL AND p.state='cancelled') AND NOT EXISTS(SELECT 1 FROM posts p WHERE p.media_id=m.id AND p.platform='youtube' AND p.state='published' AND NOT EXISTS(SELECT 1 FROM settings s WHERE s.key='studio:remote:'||p.id AND json_extract(s.value,'$.state')='published'))"+subtitleHold+" LIMIT 3");for(const m of ready){try{await clean(e,m.id);}catch{}}
}
async function handler(req,e){const u=new URL(req.url),p=u.pathname;const method=req.method;
  const sx={one,all,run,body,now,id,error,accessToken,random,b64,sha,equal,audit,channelBinding,verifiedAccess,accountList,accountAccess,postAccount,remoteVideo,seal,unseal,range};
  if(p==='/api/v1/agent/ingest/sidecar'){origin(req,e);const agentId=await ingestIdentity(req,e,sx,u);return json(await agentSidecar(req,e,sx,agentId));}
  if(['/api/v1/agent/ingest/start','/api/v1/agent/ingest/part','/api/v1/agent/ingest/complete'].includes(p)){origin(req,e);const agentId=await ingestIdentity(req,e,sx,u);const v=new URL(u);v.pathname=p.replace('/api/v1/agent/ingest/','/api/studio/uploads/');return json(await uploadRoute(req,e,{...sx,maxFile,maxStorage,agentId},v));}
  if(p==='/api/v1/agent/heartbeat'){origin(req,e);return json(await agentHeartbeat(req,e,sx));}
  if(p==='/api/v1/worker/heartbeat'&&method==='POST'){origin(req,e);if(!e.WORKER_TOKEN||e.WORKER_TOKEN.length<32||!await equal(req.headers.get('authorization'),'Bearer '+e.WORKER_TOKEN))throw error('Worker access denied.',401);return json(await heartbeat(req,e,sx));}
  if(['/api/v1/status','/api/v1/media','/api/v1/posts'].includes(p)){origin(req,e);return json(await external(req,e,sx));}
  if(['/api/v1/drafts','/api/v1/schedule-requests'].includes(p)){origin(req,e);return json(await externalWrite(req,e,sx,u));}
  if(p==='/api/v1/worker/upload'&&method==='POST'){origin(req,e);if(!e.WORKER_TOKEN||e.WORKER_TOKEN.length<32||!await equal(req.headers.get('authorization'),'Bearer '+e.WORKER_TOKEN))throw error('Worker access denied.',401);return upload(req,e,'openshorts');}
  origin(req,e);
  if(p.startsWith('/api/tiktok-media/'))return tiktokMedia(req,e,sx,u);
  if(p==='/auth/google'&&method==='GET')return loginStart(req,e);
  if(p==='/auth/google/callback'&&method==='GET')return loginCallback(req,e,u);
  if(p==='/auth/logout'&&method==='POST'){if(req.headers.get('origin')!==e.APP_ORIGIN)throw error('Origin denied.',403);return loginResponse(null,303,[setCookie(SESSION,'',0),setCookie(TX,'',0)],e.APP_ORIGIN+'/');}
  let owner;try{owner=await verifyOwner(req,e);}catch(err){if((p==='/'||p==='/index.html')&&method==='GET')return loginPage(err.status===503?'Google login belum dikonfigurasi.':'',err.status===503?503:200,err.status!==503);throw err;}
  if(method==='POST'){if(req.headers.get('origin')!==origin(req,e))throw error('Origin denied.',403);}
  if(p==='/api/studio/tiktok'||p.startsWith('/api/studio/tiktok/')){const v=await tiktokRoute(req,e,sx,u);return v.redirect?new Response(null,{status:303,headers:{location:v.redirect,'cache-control':'no-store','referrer-policy':'no-referrer'}}):json(v);}
  if(p==='/api/studio/meta'||p.startsWith('/api/studio/meta/')){const v=await metaRoute(req,e,sx,u);return v.redirect?new Response(null,{status:303,headers:{location:v.redirect,'cache-control':'no-store','referrer-policy':'no-referrer'}}):json(v);}
  if(p==='/api/studio/workflows'||p.startsWith('/api/studio/workflows/'))return json(await workflowRoute(req,e,sx,u));
  if(p==='/api/studio/agents')return json(await agentOwner(req,e,sx,u));
  if(p==='/api/studio/assets'||p.startsWith('/api/studio/assets/')){const v=await assetRoute(req,e,sx,u);return v instanceof Response?v:json(v);}
  if(p==='/api/studio/uploads'||p.startsWith('/api/studio/uploads/'))return json(await uploadRoute(req,e,{...sx,maxFile,maxStorage},u));
  if(p==='/api/studio'||p.startsWith('/api/studio/'))return json(await studio(req,e,sx));
  if(p==='/api/state'&&method==='GET'){return json({owner,storageUsed:(await one(e,"SELECT COALESCE(SUM(size),0) AS total FROM media WHERE state!='deleted'")).total,storageEnabled:!!e.MEDIA,storageLimit:maxStorage(e),fileLimit:maxFile(e),paused:await setting(e,'paused')!=='0',youtubeConnected:!!await one(e,"SELECT key FROM oauth WHERE key='youtube' OR key LIKE 'youtube:%' LIMIT 1"),media:await all(e,"SELECT * FROM media WHERE NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:trash:'||media.id) AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:deleting:'||media.id) ORDER BY created DESC LIMIT 500"),posts:await all(e,'SELECT id,media_id,platform,title,caption,privacy,due,state,remote_id,offset,error,updated,made_for_kids,attempts,next_try,(SELECT value FROM settings WHERE key=\'studio:remote:\'||posts.id) AS remoteEvidence,(SELECT value FROM settings WHERE key=\'studio:post-account:\'||posts.id) AS accountId,(SELECT value FROM settings WHERE key=\'studio:preupload:\'||posts.id) AS preupload,(SELECT value FROM settings WHERE key=\'studio:meta-target:\'||posts.id) AS metaTarget,(SELECT value FROM settings WHERE key=\'studio:tt-target:\'||posts.id) AS ttTarget FROM posts ORDER BY due DESC LIMIT 500'),audit:await all(e,'SELECT * FROM audit ORDER BY id DESC LIMIT 30')});}
  if(p==='/api/upload'&&method==='POST')return upload(req,e,'browser');
  let match=/^\/api\/media\/([a-f0-9-]+)(\/download)?$/.exec(p);if(match&&method==='GET')return preview(req,e,match[1],!!match[2]);
  if(p==='/api/oauth/callback'&&method==='GET')return oauthCallback(e,req,u);
  if(p==='/api/oauth/start'&&method==='POST')return oauthStart(e,req);
  if(p==='/api/oauth/disconnect'&&method==='POST'){const input=await body(req);await disconnectAccount(e,input.accountId||'legacy');return json({ok:true});}
  if(p==='/api/scheduler'&&method==='POST'){const d=await body(req);if(typeof d.paused!=='boolean')throw error('Invalid pause value.');await run(e,"UPDATE settings SET value=? WHERE key='paused'",d.paused?'1':'0');await audit(e,d.paused?'scheduler_paused':'scheduler_resumed');return json({ok:true});}
  if(p==='/api/review'&&method==='POST'){const d=await body(req);if(!['approved','rejected'].includes(d.state))throw error('Invalid state.');if(!changed(await run(e,"UPDATE media SET state=? WHERE id=? AND state='review' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id))",d.state,d.id)))throw error('Review state changed.',409);await audit(e,'media_'+d.state,d.id);return json({ok:true});}
  if(p==='/api/delete'&&method==='POST'){const d=await body(req);if(d.confirm!==true)throw error('Konfirmasi wajib.');await clean(e,d.id,true);return json({ok:true});}
  if(p==='/api/draft'&&method==='POST')return json(await draftRoute(req,e,{body,validateSchedule,one,run,audit,changed,id,now,error,accountOK,accountTokenKey,postAccount}));
  if(p==='/api/schedule'&&method==='POST'){const raw=await body(req);validateSchedule(raw);return json(await draftRoute(req,e,{body:async()=>({...raw,action:'save',mode:raw.due>now()?'schedule':'now'}),validateSchedule,one,run,audit,changed,id,now,error,accountOK,accountTokenKey,postAccount}));}
  if(p==='/api/post/reconcile'&&method==='POST'){const d=await body(req);if(d.confirm!==true||typeof d.id!=='string')throw error('Konfirmasi wajib.');const post=await one(e,"SELECT * FROM posts WHERE id=? AND platform='youtube' AND state='review' AND lease=0",d.id);if(!post||post.remote_id&&post.remote_id!==d.remoteId)throw error('Job tidak dapat direkonsiliasi.',409);const {token,account}=await accountAccess(e,await postAccount(e,post),true),v=await remoteVideo(e,token,d.remoteId),result=assessRemote(v,post,account);if(await setting(e,'studio:preupload:'+post.id)==='1'&&post.due>now())throw error('Jadwal belum tiba. Periksa YouTube Studio.',409);if(result.state!=='published')throw error(result.error||'Video belum selesai diproses.',409);const evidence=JSON.stringify({at:now(),channelId:account.id,remoteId:d.remoteId,privacy:v.status.privacyStatus,uploadStatus:v.status.uploadStatus,state:'published'});const rows=await e.DB.batch([e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM posts WHERE id=? AND state='review' AND lease=0 AND (remote_id IS NULL OR remote_id=?)) AND NOT EXISTS(SELECT 1 FROM posts WHERE platform='youtube' AND remote_id=? AND id!=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind('studio:remote:'+post.id,evidence,post.id,d.remoteId,d.remoteId,post.id),e.DB.prepare("UPDATE posts SET remote_id=?,state='published',error=NULL,updated=?,next_try=0 WHERE id=? AND state='review' AND lease=0 AND (remote_id IS NULL OR remote_id=?) AND NOT EXISTS(SELECT 1 FROM posts p2 WHERE p2.platform='youtube' AND p2.remote_id=? AND p2.id!=?)").bind(d.remoteId,now(),post.id,d.remoteId,d.remoteId,post.id)]);if(!changed(rows[1]))throw error('Job berubah atau video remote sudah terkait post lain.',409);await audit(e,'post_reconciled',post.id);return json({ok:true});}
  if(p==='/api/post/action'&&method==='POST'){const d=await body(req);let q;switch(d.action){case 'cancel':q="UPDATE posts SET state='cancelled',updated=? WHERE id=? AND state IN ('scheduled','manual') AND "+localCancelGuard;break;case 'confirm':if(d.confirm!==true)throw error('Konfirmasi wajib.');q="UPDATE posts SET state='published',updated=? WHERE id=? AND state='manual' AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:meta-target:'||posts.id) AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:tt-target:'||posts.id)";break;case 'abandon':if(d.confirm!==true)throw error('Konfirmasi wajib.');q="UPDATE posts SET state='cancelled',updated=? WHERE id=? AND state='review' AND lease=0";break;case 'retry':if(d.confirm!==true)throw error('Konfirmasi wajib.');q="UPDATE posts SET state=CASE WHEN remote_id IS NOT NULL THEN 'processing' ELSE 'uploading' END,attempts=0,next_try=0,error=NULL,updated=? WHERE id=? AND platform='youtube' AND state='review' AND lease=0 AND (error IS NULL OR (error NOT LIKE 'Sesi upload kedaluwarsa%' AND error NOT LIKE 'Pre-upload melewati%')) ";break;default:throw error('Invalid action.');}if(!changed(await run(e,q,now(),d.id)))throw error('Tindakan tidak tersedia.',409);await audit(e,'post_'+d.action,d.id);return json({ok:true});}
  if(p.startsWith('/api/'))throw error('Not found.',404);if(method!=='GET'&&method!=='HEAD')throw error('Method not allowed.',405);
  const res=await e.ASSETS.fetch(req);const h=new Headers(res.headers);h.set('cache-control','private,no-store');h.set('content-security-policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");h.set('x-content-type-options','nosniff');h.set('referrer-policy','no-referrer');return new Response(res.body,{status:res.status,headers:h});
}
export default {async fetch(req,e){try{return await handler(req,e);}catch(err){return json({error:err.status?err.message:'Internal error. Periksa Worker logs.'},err.status||500);}},async scheduled(event,e,ctx){ctx.waitUntil(tick(e));}};
