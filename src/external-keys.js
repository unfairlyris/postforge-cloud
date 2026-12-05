// Separate owner key lifecycle and external bearer authorization. No provider calls.
const prefix='studio:key:',cap=30;
export const readScopes=['status:read','media:read','posts:read'];
export const writeScopes=['drafts:write','schedule:request'];
const allowed=new Set([...readScopes,...writeScopes]);
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const validScopes=v=>Array.isArray(v)&&v.length>0&&v.length<=allowed.size&&new Set(v).size===v.length&&v.every(s=>allowed.has(s));
const scopeOf=k=>k&&k.scopes===undefined?readScopes:validScopes(k?.scopes)?k.scopes:[];
const generation=k=>k?.generation===undefined?0:k.generation;
const usable=(k,t)=>!!k&&typeof k.digest==='string'&&scopeOf(k).length>0&&(k.expires===undefined||Number.isSafeInteger(k.expires)&&k.expires>t);
export function publicKey(k,t){return {id:k.id,label:k.label,created:k.created,scopes:scopeOf(k),generation:generation(k),expires:k.expires??null,active:usable(k,t),legacy:k.scopes===undefined}}
export async function keyMutation(e,x,d){
 if(d.id!==undefined&&!validId(d.id))throw x.error('ID invalid.');
 const id=d.id||x.id(),key=prefix+id,row=await x.one(e,'SELECT value FROM settings WHERE key=?',key),old=parse(row?.value);
 if(d.action==='delete'){
  if(!d.id)throw x.error('ID wajib.');
  if(!row)return {ok:true};
  const out=await x.run(e,'DELETE FROM settings WHERE key=? AND value=?',key,row.value);
  if(!out.meta?.changes)throw x.error('Key berubah.',409);
  try{await x.audit(e,'external_key_revoked',id)}catch{}return {ok:true};
 }
 const rotate=d.action==='rotate';
 if(!rotate&&d.action!=='save')throw x.error('Tindakan invalid.');
 if(rotate&&(!d.id||!old||d.confirm!==true||d.generation!==generation(old)))throw x.error('Konfirmasi/revisi key wajib.',409);
 if(!rotate&&row)throw x.error('Buat key baru atau rotasi eksplisit.',409);
 const scopes=d.scopes===undefined?(rotate?scopeOf(old):['status:read']):d.scopes;
 if(Array.isArray(scopes)&&scopes.some(s=>writeScopes.includes(s))&&(e.ENABLE_EXTERNAL_WRITES!=='1'||d.confirm!==true))throw x.error('Izin tulis memerlukan feature flag dan konfirmasi.',403);
 if(!validScopes(scopes)||rotate&&scopes.some(s=>!scopeOf(old).includes(s)))throw x.error('Scope invalid; rotasi tidak dapat menambah izin.');
 const days=d.days??30;if(!Number.isSafeInteger(days)||days<1||days>90)throw x.error('Masa berlaku 1–90 hari.');
 const token='pf_'+x.random(),t=x.now(),v={label:typeof d.label==='string'&&d.label.trim()?d.label.trim().slice(0,100):old?.label||'External client',digest:x.b64(await x.sha(token)),created:rotate?old.created:t,identity:rotate&&validId(old.identity)?old.identity:x.id(),scopes,generation:rotate?generation(old)+1:1,expires:t+days*86400};
 const out=rotate?await x.run(e,'UPDATE settings SET value=? WHERE key=? AND value=?',JSON.stringify(v),key,row.value):await x.run(e,"INSERT OR IGNORE INTO settings(key,value) SELECT ?,? WHERE (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:key:%')<?",key,JSON.stringify(v),cap);
 if(!out.meta?.changes)throw x.error('Key berubah atau kapasitas penuh.',409);
 try{await x.audit(e,rotate?'external_key_rotated':'external_key_created',id)}catch{}
 return {id,token,scopes:v.scopes,expires:v.expires,generation:v.generation};
}
export async function authorizeExternal(req,e,x,scope){
 const h=req.headers.get('authorization')||'';
 if(!/^Bearer pf_[A-Za-z0-9_-]{43}$/.test(h))throw x.error('API access denied.',401);
 const digest=x.b64(await x.sha(h.slice(7))),rows=await x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:key:%' ORDER BY key LIMIT 30");
 let selected=null;
 for(const row of rows){const k=parse(row.value);if(k&&typeof k.digest==='string'&&await x.equal(k.digest,digest))selected={key:row.key,raw:row.value,k}}
 if(!selected||!usable(selected.k,x.now()))throw x.error('API access denied.',401);
 if(!scopeOf(selected.k).includes(scope))throw x.error('API scope denied.',403);
 return selected;
}
export async function checkExternal(e,x,a){
 if(!usable(a.k,x.now())||!await x.one(e,'SELECT key FROM settings WHERE key=? AND value=?',a.key,a.raw))throw x.error('API access denied.',401);
}
export const readQuotaReady=async(e,x)=>!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='table' AND name='external_read_quota'");
export async function reserveExternalRead(e,x,a){
 // Preserve old read contract until the owner applies 0014; explicitly report readiness.
 if(!await readQuotaReady(e,x))return false;
 const day=new Date(x.now()*1000).toISOString().slice(0,10),identity=validId(a.k.identity)?a.k.identity:a.k.digest;
 const result=await x.run(e,"INSERT INTO external_read_quota(identity,day,n) SELECT ?,?,1 WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND COALESCE((SELECT SUM(n) FROM external_read_quota WHERE day=?),0)<2000 AND COALESCE((SELECT n FROM external_read_quota WHERE identity=? AND day=?),0)<500 AND ((SELECT COUNT(*) FROM external_read_quota)<3000 OR EXISTS(SELECT 1 FROM external_read_quota WHERE identity=? AND day=?)) ON CONFLICT(identity,day) DO UPDATE SET n=n+1",identity,day,a.key,a.raw,day,identity,day,identity,day);
 if(!result.meta?.changes){await checkExternal(e,x,a);throw x.error('External read quota or counter capacity exhausted.',429)}
 return true;
}
export async function cleanupExternalReads(e,x){
 if(!await readQuotaReady(e,x))return;
 const cutoff=new Date((x.now()-7*86400)*1000).toISOString().slice(0,10);
 await x.run(e,"DELETE FROM external_read_quota WHERE (identity,day) IN (SELECT identity,day FROM external_read_quota WHERE day<? ORDER BY day,identity LIMIT 100)",cutoff);
}
export async function externalRead(req,e,x){
 const u=new URL(req.url),scopes={'/api/v1/status':'status:read','/api/v1/media':'media:read','/api/v1/posts':'posts:read'};
 if(req.method!=='GET'||!Object.hasOwn(scopes,u.pathname))throw x.error('API access denied.',401);
 const a=await authorizeExternal(req,e,x,scopes[u.pathname]);
 const raw=u.searchParams.get('page')??'0';if(!/^(0|[1-9]\d{0,4})$/.test(raw)||Number(raw)>10000)throw x.error('Page invalid.');
 const page=Number(raw),limit=50;await reserveExternalRead(e,x,a);let result;
 if(u.pathname==='/api/v1/status')result={storage:!!e.MEDIA,paused:(await x.one(e,"SELECT value FROM settings WHERE key='paused'"))?.value!=='0'};
 else{
  // Preserve legacy fields as null; do not expose provider identifiers or raw error text.
  const columns=u.pathname==='/api/v1/media'?'id,name,size,state,created':'id,media_id,platform,title,privacy,due,state'+(a.k.scopes===undefined?',NULL AS remote_id,NULL AS error':'');
  const table=u.pathname==='/api/v1/media'?'media':'posts',order=table==='media'?'created':'updated';
  const rows=await x.all(e,'SELECT '+columns+' FROM '+table+' ORDER BY '+order+' DESC,id LIMIT 51 OFFSET ?',page*limit);
  result={page,limit,hasMore:rows.length>limit,items:rows.slice(0,limit)};
 }
 await checkExternal(e,x,a);return result;
}
