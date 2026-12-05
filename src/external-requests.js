import {authorizeExternal,checkExternal,reserveExternalRead} from './external-keys.js';
import {accountExpr,localCancelGuard,scheduleGuard} from './schedule-policy.js';
import {workspaceZone} from './timezone.js';
// External clients create scratch work or propose a schedule; only owner review schedules.
const cap=2000,keyDay=20,workspaceDay=100;
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
const bounded=(v,n)=>typeof v==='string'&&v.length<=n;
const platforms=['youtube','facebook','instagram','tiktok'];
const mediaReady="EXISTS(SELECT 1 FROM media WHERE media.id=? AND media.state='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id)))";
const accountKey=a=>a==='legacy'?'studio:youtube-binding':'studio:account:'+a;
const oauthKey=a=>a==='legacy'?'youtube':'youtube:'+a;
const postGuard="id=? AND media_id=? AND platform='youtube' AND state='draft' AND title=? AND caption=? AND privacy=? AND due=? AND updated=? AND made_for_kids=? AND "+accountExpr('posts')+"=? AND "+localCancelGuard+" AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:preupload:'||posts.id,'studio:meta-target:'||posts.id,'studio:tt-target:'||posts.id))";
const postArgs=p=>[p.postId,p.mediaId,p.title,p.caption,p.privacy,p.oldDue,p.updated,p.madeForKids?1:0,p.accountId];
const flags=e=>e.ENABLE_EXTERNAL_WRITES==='1';
export async function externalReady(e,x){return !!await x.one(e,"SELECT name FROM sqlite_master WHERE type='table' AND name='external_requests'")&&(await x.one(e,"SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger' AND name IN ('external_request_identity_fence','external_request_no_delete')"))?.n===2}
async function binding(e,x,accountId){
 const row=await x.one(e,'SELECT value FROM settings WHERE key=?',accountKey(accountId)),id=parse(row?.value)?.id;
 if(!valid(id)||!await x.one(e,'SELECT key FROM oauth WHERE key=?',oauthKey(accountId)))throw x.error('Akun target belum diverifikasi atau terputus.',409);
 return {id,raw:row.value};
}
function normalize(kind,d,x){
 if(kind==='draft'){
  const p={title:d.title,caption:d.caption??'',platform:d.platform??'youtube',mediaId:d.mediaId??'',accountId:d.accountId??'legacy',madeForKids:d.madeForKids};
  if(Object.keys(d).some(k=>!Object.hasOwn(p,k))||!bounded(p.title,100)||!p.title.trim()||!bounded(p.caption,4500)||!platforms.includes(p.platform)||p.mediaId!==''&&!valid(p.mediaId)||!valid(p.accountId)||p.platform!=='youtube'&&p.accountId!=='legacy'||typeof p.madeForKids!=='boolean')throw x.error('Draft invalid.');
  return p;
 }
 const p={postId:d.postId,mediaId:d.mediaId,title:d.title,caption:d.caption,privacy:d.privacy,accountId:d.accountId,channelId:d.channelId,updated:d.updated,oldDue:d.oldDue,due:d.due,madeForKids:d.madeForKids};
 if(Object.keys(d).some(k=>!Object.hasOwn(p,k))||![p.postId,p.mediaId,p.accountId,p.channelId].every(valid)||!bounded(p.title,100)||!p.title.trim()||!bounded(p.caption,4500)||!['private','unlisted','public'].includes(p.privacy)||![p.updated,p.oldDue,p.due].every(Number.isSafeInteger)||p.updated<0||p.oldDue<0||p.due<0||typeof p.madeForKids!=='boolean')throw x.error('Permintaan jadwal invalid.');
 return p;
}
const receipt=r=>({id:r.id,kind:r.kind,accepted:true,...(r.draft_id?{draftId:r.draft_id}:{}),message:r.kind==='draft'?'Private scratch draft created; not a publishing job.':'Request recorded; only the owner may approve and schedule.'});
async function prior(e,x,a,key,digest,kind){
 const old=await x.one(e,'SELECT id,kind,digest,draft_id FROM external_requests WHERE key_identity=? AND request_key=?',a.k.identity,key);
 if(!old)return null;
 if(old.kind!==kind||old.digest!==digest)throw x.error('Idempotency key already used for different content.',409);
 await checkExternal(e,x,a);return receipt(old);
}
export async function externalScheduleContext(req,e,x,u){
 if(!flags(e)||!await externalReady(e,x))throw x.error('External writes disabled or migration 0013 required.',503);
 const a=await authorizeExternal(req,e,x,'schedule:request'),postId=u.searchParams.get('postId');
 if(!valid(postId))throw x.error('Post ID invalid.');
 await reserveExternalRead(e,x,a);
 const row=await x.one(e,"SELECT id,media_id,title,caption,privacy,due,updated,made_for_kids,"+accountExpr('posts')+" AS accountId FROM posts WHERE id=? AND platform='youtube' AND state='draft' AND "+localCancelGuard+" AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:preupload:'||posts.id,'studio:meta-target:'||posts.id,'studio:tt-target:'||posts.id))",postId);
 if(!row||!await x.one(e,'SELECT id FROM media WHERE id=? AND state=\'approved\' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN (\'studio:trash:\'||media.id,\'studio:deleting:\'||media.id))',row.media_id))throw x.error('Eligible draft not found.',404);
 const account=await binding(e,x,row.accountId);
 const p={postId:row.id,mediaId:row.media_id,title:row.title,caption:row.caption,privacy:row.privacy,accountId:row.accountId,channelId:account.id,updated:row.updated,oldDue:row.due,madeForKids:row.made_for_kids===1};
 if(!await x.one(e,"SELECT id FROM posts WHERE "+postGuard,...postArgs(p)))throw x.error('Draft changed.',409);
 await checkExternal(e,x,a);return {proposal:p,maxFutureDays:90,ownerApprovalRequired:true};
}
export async function externalWrite(req,e,x,u){
 if(req.method==='GET'&&u.pathname==='/api/v1/schedule-requests')return externalScheduleContext(req,e,x,u);
 if(req.method!=='POST')throw x.error('Method denied.',405);
 if(!flags(e)||!await externalReady(e,x))throw x.error('External writes disabled or migration 0013 required.',503);
 const kind=u.pathname.endsWith('/drafts')?'draft':'schedule',a=await authorizeExternal(req,e,x,kind==='draft'?'drafts:write':'schedule:request');
 if(!valid(a.k.identity))throw x.error('Key identity unavailable.',403);
 if(req.headers.has('origin')&&req.headers.get('origin')!==e.APP_ORIGIN)throw x.error('Origin denied.',403);
 const key=req.headers.get('idempotency-key');if(typeof key!=='string'||!/^[A-Za-z0-9_-]{8,80}$/.test(key))throw x.error('Idempotency-Key (8–80 safe characters) required.');
 const t=x.now(),p=normalize(kind,await x.body(req),x),digest=x.b64(await x.sha(JSON.stringify([kind,p]))),old=await prior(e,x,a,key,digest,kind);if(old)return old;
 let guard='',args=[],draftId=null,snapshot=null;
 if(kind==='draft'){
  if(p.mediaId){guard+=' AND '+mediaReady;args.push(p.mediaId)}
  if(p.platform==='youtube'&&p.accountId!=='legacy'){guard+=" AND EXISTS(SELECT 1 FROM settings WHERE key=?)";args.push(accountKey(p.accountId))}
  guard+=" AND (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:cloud-draft:%')<100";
 }else{
  if(p.due<=t||p.due>t+90*86400)throw x.error('Jadwal harus di masa depan, maks. 90 hari.');
  const account=await binding(e,x,p.accountId);if(account.id!==p.channelId)throw x.error('Channel target berubah.',409);
  guard+=" AND EXISTS(SELECT 1 FROM posts WHERE "+postGuard+") AND "+mediaReady+" AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND EXISTS(SELECT 1 FROM oauth WHERE key=?)";args.push(...postArgs(p),p.mediaId,accountKey(p.accountId),account.raw,oauthKey(p.accountId));
 }
 const id=x.id();if(kind==='draft'){draftId='ext-'+id;snapshot={revision:1,updated:t,snapshot:{mediaId:p.mediaId,title:p.title,caption:p.caption,platforms:[p.platform],privacy:'private',mode:'draft',scheduled:'',madeForKids:p.madeForKids,overrides:{},accountId:p.accountId},history:[]}}
 const q="INSERT OR IGNORE INTO external_requests(id,key_id,key_identity,request_key,digest,kind,state,created,draft_id,payload_json) SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND (SELECT COUNT(*) FROM external_requests)<? AND (SELECT COUNT(*) FROM external_requests WHERE created>?)<? AND (SELECT COUNT(*) FROM external_requests WHERE key_identity=? AND created>?)<?"+guard;
 const insert=e.DB.prepare(q).bind(id,a.key.slice('studio:key:'.length),a.k.identity,key,digest,kind,kind==='draft'?'created':'pending',t,draftId,kind==='schedule'?JSON.stringify(p):null,a.key,a.raw,cap,t-86400,workspaceDay,a.k.identity,t-86400,keyDay,...args);
 const ops=[insert];if(snapshot)ops.push(e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE changes()=1").bind('studio:cloud-draft:'+draftId,JSON.stringify(snapshot)));
 const result=await e.DB.batch(ops);
 if(!result[0].meta?.changes){const replay=await prior(e,x,a,key,digest,kind);if(replay)return replay;await checkExternal(e,x,a);const counts=await x.one(e,'SELECT COUNT(*) n,COALESCE(SUM(CASE WHEN created>? THEN 1 ELSE 0 END),0) daily,COALESCE(SUM(CASE WHEN created>? AND key_identity=? THEN 1 ELSE 0 END),0) keyDaily FROM external_requests',t-86400,t-86400,a.k.identity);if(counts.n>=cap||counts.daily>=workspaceDay||counts.keyDaily>=keyDay)throw x.error('External write quota or receipt capacity exhausted.',429);throw x.error('Capacity or target changed.',409)}
 return receipt({id,kind,draft_id:draftId});
}
export async function externalOwner(req,e,x,u){
 if(req.method==='GET'){
  const ready=await externalReady(e,x);if(!ready)return {ready:false,enabled:flags(e),rows:[]};
  const offset=Number(u.searchParams.get('offset')||0);if(!Number.isSafeInteger(offset)||offset<0||offset>=cap||offset%20)throw x.error('Offset invalid.');
  const rows=await x.all(e,"SELECT id,kind,state,created,reviewed_at,key_id,digest,draft_id,payload_json FROM external_requests ORDER BY created DESC,id DESC LIMIT 21 OFFSET ?",offset);
  return {ready:true,enabled:flags(e),offset,hasMore:rows.length>20,cap,keyDay,workspaceDay,rows:rows.slice(0,20).map(({payload_json,...r})=>({...r,proposal:parse(payload_json)}))};
 }
 if(req.method!=='POST'||!await externalReady(e,x))throw x.error('Migration 0013 required.',503);
 const d=await x.body(req);if(!valid(d.id)||d.confirm!==true||!['approve','reject'].includes(d.action)||typeof d.digest!=='string')throw x.error('Konfirmasi dan digest wajib.');
 const row=await x.one(e,"SELECT * FROM external_requests WHERE id=? AND kind='schedule' AND state='pending' AND digest=?",d.id,d.digest);if(!row)throw x.error('Request berubah atau sudah ditinjau.',409);
 const t=x.now(),p=parse(row.payload_json);
 if(d.action==='reject'){const v=await x.run(e,"UPDATE external_requests SET state='rejected',reviewed_at=? WHERE id=? AND state='pending' AND digest=?",t,d.id,d.digest);if(!v.meta?.changes)throw x.error('Request berubah.',409);return {ok:true,state:'rejected'}}
 if(!flags(e)||d.rights!==true||!p||p.due<=t||p.due>t+90*86400)throw x.error('Feature disabled, jadwal kedaluwarsa, atau hak konten belum disetujui.',409);
 const account=await binding(e,x,p.accountId);if(account.id!==p.channelId)throw x.error('Channel target berubah.',409);
 const key='studio:key:'+row.key_id,k=await x.one(e,'SELECT value FROM settings WHERE key=?',key),value=parse(k?.value);
 if(value?.identity!==row.key_identity||!Array.isArray(value?.scopes)||!value.scopes.includes('schedule:request')||!Number.isSafeInteger(value.expires)||value.expires<=t)throw x.error('Client key tidak aktif atau izin dicabut.',409);
 const tz=await workspaceZone(e,x),g=scheduleGuard(p.due,'youtube',p.accountId,p.postId,tz);
 const update=e.DB.prepare("UPDATE posts SET state='scheduled',due=?,updated=? WHERE "+postGuard+" AND "+mediaReady+" AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND EXISTS(SELECT 1 FROM oauth WHERE key=?) AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND EXISTS(SELECT 1 FROM external_requests WHERE id=? AND state='pending' AND digest=? AND payload_json=?) AND "+g.sql).bind(p.due,t,...postArgs(p),p.mediaId,accountKey(p.accountId),account.raw,oauthKey(p.accountId),key,k.value,row.id,row.digest,row.payload_json,...g.args);
 const settle=e.DB.prepare("UPDATE external_requests SET state='scheduled',reviewed_at=? WHERE id=? AND digest=? AND state='pending' AND changes()=1").bind(t,row.id,row.digest);
 const result=await e.DB.batch([update,settle]);if(!result[0].meta?.changes||!result[1].meta?.changes)throw x.error('Draft, akun, key, request atau policy jadwal berubah.',409);
 return {ok:true,state:'scheduled',postId:p.postId};
}
