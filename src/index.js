import {runRules} from './operations.js';
import {studio,heartbeat,external} from './studio.js';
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
async function preview(req,e,key,download=false){ensureStorage(e);const m=await one(e,"SELECT * FROM media WHERE id=? AND state NOT IN ('deleted','uploading')",key);if(!m)throw error('File tidak ditemukan.',404);const r=range(req.headers.get('range'),m.size);if(r===false)return new Response(null,{status:416,headers:{'content-range':`bytes */${m.size}`}});const o=await e.MEDIA.get(key,r?{range:r}:undefined);if(!o)throw error('File tidak tersedia.',404);const h=new Headers({'content-type':'video/mp4','content-length':String(r?r.length:m.size),'accept-ranges':'bytes','cache-control':'private,no-store','x-content-type-options':'nosniff'});if(r)h.set('content-range',`bytes ${r.offset}-${r.offset+r.length-1}/${m.size}`);if(download)h.set('content-disposition',`attachment; filename="${m.name.replace(/[^a-zA-Z0-9._-]/g,'_')}"`);return new Response(o.body,{status:r?206:200,headers:h});}
async function clean(e,key,manual=false){ensureStorage(e);const m=await one(e,'SELECT * FROM media WHERE id=?',key);if(!m||m.state==='deleted')return;const n=await one(e,"SELECT COUNT(*) n,SUM(CASE WHEN state NOT IN ('published','cancelled') THEN 1 ELSE 0 END) active,SUM(CASE WHEN state='published' THEN 1 ELSE 0 END) done FROM posts WHERE media_id=?",key);if(n.active||(!manual&&!n.done)||m.state==='uploading')throw error('Video masih diperlukan.',409);if(manual&&!['rejected','review','approved'].includes(m.state))throw error('Tidak dapat menghapus.',409); // lock blocks scheduling during deletion
  const locked=await run(e,"UPDATE media SET state='rejected' WHERE id=? AND state!='deleted' AND NOT EXISTS(SELECT 1 FROM posts WHERE media_id=? AND state NOT IN ('published','cancelled'))",key,key);if(!changed(locked))throw error('Video masih diperlukan.',409);
  await e.MEDIA.delete(key);await run(e,"UPDATE media SET state='deleted',deleted=? WHERE id=?",now(),key);await audit(e,'media_deleted',key);
}
function origin(req,e){const u=new URL(req.url);if(!e.APP_ORIGIN||u.origin!==e.APP_ORIGIN)throw error('APP_ORIGIN tidak sesuai.',503);return u.origin;}
async function googleToken(e,params){const res=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({...params,client_id:e.GOOGLE_CLIENT_ID,client_secret:e.GOOGLE_CLIENT_SECRET}),redirect:'error'});if(!res.ok)throw error('Google OAuth gagal; hubungkan ulang akun.',502);return res.json();}
async function oauthStart(e,req){const o=origin(req,e);if(!e.GOOGLE_CLIENT_ID||!e.GOOGLE_CLIENT_SECRET)throw error('Google OAuth belum dikonfigurasi.',503);await vaultKey(e);const state=b64(crypto.getRandomValues(new Uint8Array(32))),verifier=b64(crypto.getRandomValues(new Uint8Array(32)));await run(e,"INSERT INTO oauth(key,value) VALUES('state',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",await seal(e,{state,verifier,exp:now()+600}));const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');u.search=new URLSearchParams({client_id:e.GOOGLE_CLIENT_ID,redirect_uri:o+'/api/oauth/callback',response_type:'code',scope:'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly'+(e.ENABLE_YOUTUBE_ANALYTICS==='1'?' https://www.googleapis.com/auth/yt-analytics.readonly':''),access_type:'offline',prompt:'consent',state,code_challenge:b64(await sha(verifier)),code_challenge_method:'S256'});return json({url:u.href});}
async function oauthCallback(e,req,u){const r=await one(e,"SELECT value FROM oauth WHERE key='state'");if(!r)throw error('OAuth state tidak ada.',403);const s=await unseal(e,r.value);if(s.exp<now()||!await equal(s.state,u.searchParams.get('state'))||!u.searchParams.get('code'))throw error('OAuth state invalid.',403);const del=await run(e,"DELETE FROM oauth WHERE key='state' AND value=?",r.value);if(!changed(del))throw error('OAuth state sudah digunakan.',403);const t=await googleToken(e,{grant_type:'authorization_code',code:u.searchParams.get('code'),redirect_uri:origin(req,e)+'/api/oauth/callback',code_verifier:s.verifier});if(!t.refresh_token)throw error('Refresh token tidak diberikan.',502);await saveToken(e,{refresh:t.refresh_token});await audit(e,'youtube_connected');return Response.redirect(origin(req,e)+'/#accounts',303);}
async function accessToken(e){const t=await readToken(e);if(!t?.refresh)throw error('YouTube belum terhubung.',409);return (await googleToken(e,{grant_type:'refresh_token',refresh_token:t.refresh})).access_token;}
async function yt(e,p){const m=await one(e,'SELECT * FROM media WHERE id=?',p.media_id);if(!m||m.state==='deleted')throw error('Media hilang.');const token=await accessToken(e);const auth={authorization:`Bearer ${token}`};if(p.remote_id){const r=await fetch('https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails&id='+encodeURIComponent(p.remote_id),{headers:auth,redirect:'error'});if(!r.ok)throw error('Status YouTube gagal diperiksa.',502);const v=(await r.json()).items?.[0];if(v?.status?.uploadStatus==='processed'){await run(e,"UPDATE posts SET state='published',error=NULL,updated=? WHERE id=?",now(),p.id);return;}if(['failed','rejected','deleted'].includes(v?.status?.uploadStatus)||['failed','terminated'].includes(v?.processingDetails?.processingStatus)){await run(e,"UPDATE posts SET state='review',error='YouTube processing failed',updated=? WHERE id=?",now(),p.id);return;}await run(e,"UPDATE posts SET state='processing',next_try=?,updated=? WHERE id=?",now()+300,now(),p.id);return;}
  let session=p.session?await unseal(e,p.session):null;if(!session){const r=await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',{method:'POST',headers:{...auth,'content-type':'application/json','x-upload-content-length':String(m.size),'x-upload-content-type':'video/mp4'},body:JSON.stringify({snippet:{title:p.title,description:p.caption,categoryId:'22'},status:{privacyStatus:p.privacy,selfDeclaredMadeForKids:!!p.made_for_kids}}),redirect:'error'});if(!r.ok)throw error('Inisialisasi upload YouTube gagal: '+r.status,502);session=r.headers.get('location');if(!session)throw error('YouTube tidak memberikan upload URL.',502);const su=new URL(session);if(su.protocol!=='https:'||su.hostname!=='www.googleapis.com')throw error('Upload URL invalid.',502);await run(e,'UPDATE posts SET session=?,updated=? WHERE id=?',await seal(e,session),now(),p.id);}
  // Query server offset first: never create a fresh session after ambiguous upload.
  let r=await fetch(session,{method:'PUT',headers:{...auth,'content-length':'0','content-range':`bytes */${m.size}`},body:new Uint8Array(0),redirect:'manual'});
  const finish=async res=>{const j=await res.json();if(!j.id)throw error('YouTube response tanpa ID.',502);await run(e,"UPDATE posts SET remote_id=?,state='processing',offset=?,next_try=?,updated=? WHERE id=?",j.id,m.size,now()+300,now(),p.id);};
  if(r.ok){await finish(r);return;}if(r.status!==308)throw error('Upload session perlu diperiksa: '+r.status,502);const end=/^bytes=0-(\d+)$/.exec(r.headers.get('range')||'');const start=end?Number(end[1])+1:0;if(start>=m.size)throw error('Offset YouTube invalid.',502);const length=Math.min(4*1024*1024,m.size-start);const o=await e.MEDIA.get(m.id,{range:{offset:start,length}});if(!o)throw error('Media hilang.',502);r=await fetch(session,{method:'PUT',headers:{...auth,'content-type':'video/mp4','content-range':`bytes ${start}-${start+length-1}/${m.size}`},body:await o.arrayBuffer(),redirect:'manual'});if(r.ok){await finish(r);return;}if(r.status!==308)throw error('Upload chunk gagal: '+r.status,502);await run(e,"UPDATE posts SET state='uploading',offset=?,next_try=?,updated=? WHERE id=?",start+length,now(),now(),p.id);
}
async function tick(e){if(await setting(e,'paused')!=='0'||!e.MEDIA)return;const t=now();if(t%300<60){try{await runRules(e,{one,all,run,now,id,audit})}catch{console.warn('Draft rule execution failed')}}const p=await one(e,"SELECT * FROM posts WHERE platform='youtube' AND state IN ('scheduled','uploading','processing') AND due<=? AND next_try<=? AND lease<? ORDER BY due LIMIT 1",t,t,t);if(p){const l=await run(e,"UPDATE posts SET lease=?,state=CASE WHEN state='scheduled' THEN 'uploading' ELSE state END WHERE id=? AND lease<? AND state IN ('scheduled','uploading','processing')",t+600,p.id,t);if(changed(l)){try{await yt(e,p);await run(e,'UPDATE posts SET attempts=0 WHERE id=?',p.id);}catch(err){const attempts=p.attempts+1;await run(e,"UPDATE posts SET state=CASE WHEN ? >= 5 THEN 'review' ELSE state END,attempts=?,error=?,next_try=?,updated=? WHERE id=?",attempts,attempts,err.status?err.message:'Network / runtime error',now()+Math.min(3600,60*2**attempts),now(),p.id);}finally{await run(e,'UPDATE posts SET lease=0 WHERE id=?',p.id);}}}
  if(await setting(e,'cleanup')!=='1')return;
  const ready=await all(e,"SELECT m.id FROM media m WHERE m.state IN ('approved','rejected') AND EXISTS(SELECT 1 FROM posts p WHERE p.media_id=m.id AND p.state='published') AND NOT EXISTS(SELECT 1 FROM posts p WHERE p.media_id=m.id AND p.state NOT IN ('published','cancelled')) LIMIT 3");for(const m of ready){try{await clean(e,m.id);}catch{}}
}
async function handler(req,e){const u=new URL(req.url),p=u.pathname;const method=req.method;
  const sx={one,all,run,body,now,id,error,accessToken,random,b64,sha,equal,audit};
  if(p==='/api/v1/worker/heartbeat'&&method==='POST'){origin(req,e);if(!e.WORKER_TOKEN||e.WORKER_TOKEN.length<32||!await equal(req.headers.get('authorization'),'Bearer '+e.WORKER_TOKEN))throw error('Worker access denied.',401);return json(await heartbeat(req,e,sx));}
  if(['/api/v1/status','/api/v1/media','/api/v1/posts'].includes(p)){origin(req,e);return json(await external(req,e,sx));}
  if(p==='/api/v1/worker/upload'&&method==='POST'){origin(req,e);if(!e.WORKER_TOKEN||e.WORKER_TOKEN.length<32||!await equal(req.headers.get('authorization'),'Bearer '+e.WORKER_TOKEN))throw error('Worker access denied.',401);return upload(req,e,'openshorts');}
  origin(req,e);
  if(p==='/auth/google'&&method==='GET')return loginStart(req,e);
  if(p==='/auth/google/callback'&&method==='GET')return loginCallback(req,e,u);
  if(p==='/auth/logout'&&method==='POST'){if(req.headers.get('origin')!==e.APP_ORIGIN)throw error('Origin denied.',403);return loginResponse(null,303,[setCookie(SESSION,'',0),setCookie(TX,'',0)],e.APP_ORIGIN+'/');}
  let owner;try{owner=await verifyOwner(req,e);}catch(err){if((p==='/'||p==='/index.html')&&method==='GET')return loginPage(err.status===503?'Google login belum dikonfigurasi.':'',err.status===503?503:200,err.status!==503);throw err;}
  if(method==='POST'){if(req.headers.get('origin')!==origin(req,e))throw error('Origin denied.',403);}
  if(p==='/api/studio'||p.startsWith('/api/studio/'))return json(await studio(req,e,sx));
  if(p==='/api/state'&&method==='GET'){return json({owner,storageUsed:(await one(e,"SELECT COALESCE(SUM(size),0) AS total FROM media WHERE state!='deleted'")).total,storageEnabled:!!e.MEDIA,storageLimit:maxStorage(e),fileLimit:maxFile(e),paused:await setting(e,'paused')!=='0',youtubeConnected:!!await one(e,"SELECT key FROM oauth WHERE key='youtube'"),media:await all(e,'SELECT * FROM media ORDER BY created DESC LIMIT 500'),posts:await all(e,'SELECT id,media_id,platform,title,caption,privacy,due,state,remote_id,offset,error,updated,made_for_kids,attempts,next_try FROM posts ORDER BY due DESC LIMIT 500'),audit:await all(e,'SELECT * FROM audit ORDER BY id DESC LIMIT 30')});}
  if(p==='/api/upload'&&method==='POST')return upload(req,e,'browser');
  let match=/^\/api\/media\/([a-f0-9-]+)(\/download)?$/.exec(p);if(match&&method==='GET')return preview(req,e,match[1],!!match[2]);
  if(p==='/api/oauth/callback'&&method==='GET')return oauthCallback(e,req,u);
  if(p==='/api/oauth/start'&&method==='POST')return oauthStart(e,req);
  if(p==='/api/oauth/disconnect'&&method==='POST'){await run(e,"DELETE FROM oauth WHERE key IN ('youtube','state')");await run(e,"DELETE FROM settings WHERE key='studio:youtube'");await audit(e,'youtube_disconnected');return json({ok:true});}
  if(p==='/api/scheduler'&&method==='POST'){const d=await body(req);if(typeof d.paused!=='boolean')throw error('Invalid pause value.');await run(e,"UPDATE settings SET value=? WHERE key='paused'",d.paused?'1':'0');await audit(e,d.paused?'scheduler_paused':'scheduler_resumed');return json({ok:true});}
  if(p==='/api/review'&&method==='POST'){const d=await body(req);if(!['approved','rejected'].includes(d.state))throw error('Invalid state.');if(!changed(await run(e,"UPDATE media SET state=? WHERE id=? AND state='review'",d.state,d.id)))throw error('Review state changed.',409);await audit(e,'media_'+d.state,d.id);return json({ok:true});}
  if(p==='/api/delete'&&method==='POST'){const d=await body(req);if(d.confirm!==true)throw error('Konfirmasi wajib.');await clean(e,d.id,true);return json({ok:true});}
  if(p==='/api/draft'&&method==='POST')return json(await draftRoute(req,e,{body,validateSchedule,one,run,audit,changed,id,now,error}));
  if(p==='/api/schedule'&&method==='POST'){const raw=await body(req),d=validateSchedule(raw);if(d.platforms.includes('youtube')&&!await one(e,"SELECT key FROM oauth WHERE key='youtube'"))throw error('Hubungkan YouTube dahulu.',409);const media=await one(e,"SELECT id FROM media WHERE id=? AND state='approved'",raw.mediaId);if(!media)throw error('Approve video dahulu.',409);const existing=await all(e,"SELECT platform FROM posts WHERE media_id=? AND state!='cancelled'",raw.mediaId);if(existing.some(x=>d.platforms.includes(x.platform)))throw error('Platform ini sudah ada dalam antrean video.',409);const batch=d.platforms.map(platform=>e.DB.prepare(`INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated,made_for_kids) SELECT ?,?,?,?,?,?,?,?, ?,? WHERE EXISTS(SELECT 1 FROM media WHERE id=? AND state='approved')`).bind(id(),raw.mediaId,platform,d.title,d.caption,d.privacy,d.due,platform==='youtube'?'scheduled':'manual',now(),d.madeForKids?1:0,raw.mediaId));const results=await e.DB.batch(batch);if(results.some(x=>!changed(x)))throw error('Media tidak lagi tersedia.',409);await audit(e,'scheduled',raw.mediaId);return json({ok:true});}
  if(p==='/api/post/action'&&method==='POST'){const d=await body(req);let q;switch(d.action){case 'cancel':q="UPDATE posts SET state='cancelled',updated=? WHERE id=? AND state IN ('scheduled','manual') AND lease=0";break;case 'confirm':if(d.confirm!==true)throw error('Konfirmasi wajib.');q="UPDATE posts SET state='published',updated=? WHERE id=? AND state='manual'";break;case 'retry':q="UPDATE posts SET state=CASE WHEN remote_id IS NOT NULL THEN 'processing' ELSE 'uploading' END,attempts=0,next_try=0,error=NULL,updated=? WHERE id=? AND state='review' AND lease=0 ";break;default:throw error('Invalid action.');}if(!changed(await run(e,q,now(),d.id)))throw error('Tindakan tidak tersedia.',409);await audit(e,'post_'+d.action,d.id);return json({ok:true});}
  if(p.startsWith('/api/'))throw error('Not found.',404);if(method!=='GET'&&method!=='HEAD')throw error('Method not allowed.',405);
  const res=await e.ASSETS.fetch(req);const h=new Headers(res.headers);h.set('cache-control','private,no-store');h.set('content-security-policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");h.set('x-content-type-options','nosniff');h.set('referrer-policy','no-referrer');return new Response(res.body,{status:res.status,headers:h});
}
export default {async fetch(req,e){try{return await handler(req,e);}catch(err){return json({error:err.status?err.message:'Internal error. Periksa Worker logs.'},err.status||500);}},async scheduled(event,e,ctx){ctx.waitUntil(tick(e));}};
