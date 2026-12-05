import {noPostHistory} from './automation-guards.js';
import {workspaceZone} from './timezone.js';
import {bulkScheduleGuard,localCancelGuard} from './schedule-policy.js';
// Bounded owner operations. No automatic public publishing.
export const allowedIds=v=>Array.isArray(v)&&v.length>0&&v.length<=25&&new Set(v).size===v.length&&v.every(s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(s));
export async function bulk(req,e,x){
 const d=await x.body(req),t=x.now();
 if(!allowedIds(d.ids)||!['approve','reject','cancel','schedule'].includes(d.action)||d.confirm!==true)throw x.error('Pilih 1–25 record dan konfirmasi.');
 if(d.action==='schedule'&&(!Number.isSafeInteger(d.due)||d.due<=t||d.due>t+365*86400||!Number.isInteger(d.interval)||d.interval<0||d.interval>1440||d.due+(d.ids.length-1)*d.interval*60>t+365*86400||d.rights!==true))throw x.error('Jadwal atau hak konten tidak valid.');
 if(d.dates!==undefined&&(d.action!=='schedule'||!Array.isArray(d.dates)||d.dates.length!==d.ids.length||d.dates.some(v=>!Number.isSafeInteger(v)||v<=t||v>t+365*86400)))throw x.error('Tanggal per post invalid.');
 if(d.expected!==undefined&&(d.action!=='schedule'||!Array.isArray(d.expected)||d.expected.length!==d.ids.length||d.expected.some((v,i)=>!v||v.id!==d.ids[i]||!['draft','scheduled','manual'].includes(v.state)||!Number.isSafeInteger(v.due)||!Number.isSafeInteger(v.updated))))throw x.error('Snapshot jadwal invalid.');
 // One D1 transaction, conditional updates protect against concurrent review, cancellation, or lease acquisition.
 const tz=d.action==='schedule'?await workspaceZone(e,x):'Asia/Jakarta';
 const batch=d.ids.map((id,i)=>{
  if(d.action==='approve'||d.action==='reject')return e.DB.prepare("UPDATE media SET state=? WHERE id=? AND state='review' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id))").bind(d.action==='approve'?'approved':'rejected',id);
  if(d.action==='cancel')return e.DB.prepare("UPDATE posts SET state='cancelled',updated=? WHERE id=? AND state IN ('draft','scheduled','manual') AND "+localCancelGuard).bind(t,id);
  const expected=d.expected?.[i],due=d.dates?.[i]??(d.due+i*d.interval*60),guard=bulkScheduleGuard(due,tz);return e.DB.prepare("UPDATE posts SET due=?,state=CASE WHEN platform='youtube' THEN 'scheduled' ELSE 'manual' END,updated=?,made_for_kids=CASE WHEN state='draft' THEN ? ELSE made_for_kids END WHERE id=? AND state IN ('draft','scheduled','manual') AND "+localCancelGuard+" AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:tt-target:'||posts.id) AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:meta-target:'||posts.id) AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:preupload:'||posts.id AND value='1') AND (state!='draft' OR ?=1) AND platform IN ('youtube','tiktok','instagram','facebook') AND (platform!='youtube' OR EXISTS(SELECT 1 FROM oauth WHERE key=CASE WHEN COALESCE((SELECT value FROM settings WHERE key='studio:post-account:'||posts.id),'legacy')='legacy' THEN 'youtube' ELSE 'youtube:'||(SELECT value FROM settings WHERE key='studio:post-account:'||posts.id) END)) AND EXISTS(SELECT 1 FROM media WHERE media.id=posts.media_id AND media.state='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id)))"+(expected?" AND state=? AND due=? AND updated=?":"")+" AND "+guard.sql).bind(due,t,d.madeForKids===true?1:0,id,typeof d.madeForKids==='boolean'?1:0,...(expected?[expected.state,expected.due,expected.updated]:[]),...guard.args);
 });
 const changed=await e.DB.batch(batch);
 const results=d.ids.map((id,i)=>{const ok=!!changed[i]?.meta?.changes;return {id,ok,reason:ok?undefined:'Record berubah, media belum approved, akun belum terhubung, audience belum dikonfirmasi, atau batas jadwal workspace terlampaui.'}});
 // Audit is not part of the primary operation; don't report a failed transaction after it committed.
 try{await x.audit(e,'bulk_'+d.action,String(results.filter(r=>r.ok).length))}catch{console.warn('Bulk audit failed')}
 return {results};
}
const cleanText=(s,max)=>typeof s==='string'?s.trim().slice(0,max):'';
export const ruleMatches=(r,m,meta)=>m.state==='approved'&&(!r.tag||String(meta?.tags||'').toLowerCase().split(/[,;]+/).map(s=>s.trim()).includes(r.tag.toLowerCase()))&&(!r.minScore||(meta?.score!=null&&meta.score>=r.minScore));
export async function runRules(e,x,ruleId=null,automatic=false){
 const rules=(await x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:rule:%' ORDER BY key LIMIT 50")).flatMap(r=>{try{return [{...JSON.parse(r.value),id:r.key.split(':').pop(),raw:r.value}]}catch{return []}}).filter(r=>r.enabled===true&&!r.convertedTo&&(!ruleId||r.id===ruleId)&&['youtube','tiktok','instagram','facebook'].includes(r.platform));
 if(!rules.length)return {created:0,scanned:0};
 // Round-robin bounded scan. Cursor is per manual rule or shared cron; old/unmatched items cannot permanently starve.
 const cursorKey='studio:rulecursor:'+(ruleId||'all');
 const cursor=(await x.one(e,"SELECT value FROM settings WHERE key=?",cursorKey))?.value||'';
 const rows=await x.all(e,"SELECT m.id,m.name,m.state,s.value AS metadata,(SELECT group_concat(DISTINCT p.platform) FROM posts p WHERE p.media_id=m.id) AS existing FROM media m LEFT JOIN settings s ON s.key='studio:metadata:'||m.id WHERE m.state='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||m.id,'studio:deleting:'||m.id)) AND m.id>? ORDER BY m.id LIMIT 25",cursor);
 const pending=[];let next=cursor,scanned=0,full=false;
 for(const m of rows){
  scanned++;let meta={};try{meta=JSON.parse(m.metadata)||{}}catch{}
  const existing=new Set(String(m.existing||'').split(','));
  for(const rule of rules){
   if(existing.has(rule.platform)||!ruleMatches(rule,m,meta))continue;
   if(pending.length>=5){full=true;break}
   const title=cleanText(m.name.replace(/\.[^.]+$/,''),100)||'Untitled clip',caption=cleanText(rule.caption,4500);
   pending.push({media:m.id,platform:rule.platform,stmt:e.DB.prepare("INSERT OR IGNORE INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated,made_for_kids) SELECT ?,?,?,?,?, 'private',?,'draft',?,0 WHERE EXISTS(SELECT 1 FROM media WHERE id=? AND state='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id))) AND "+noPostHistory+" AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)"+(automatic?" AND EXISTS(SELECT 1 FROM settings WHERE key='paused' AND value='0')":"")).bind(x.id(),m.id,rule.platform,title,caption,x.now(),x.now(),m.id,m.id,rule.platform,'studio:rule:'+rule.id,rule.raw)});
   existing.add(rule.platform);
  }
  if(full)break;
  next=m.id;
 }
 // Revisit an unfinished media on the next pass; wrap when reaching the end.
 if(!full&&rows.length<25)next='';
 const statements=[...pending.map(p=>p.stmt),e.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(cursorKey,next)];
 const result=await e.DB.batch(statements);let created=0;
 for(let i=0;i<pending.length;i++)if(result[i]?.meta?.changes){created++;try{await x.audit(e,'rule_draft_created',pending[i].media)}catch{console.warn('Rule audit failed')}}
 return {created,scanned};
}
export async function backup(e,x,page){
 const limit=100;const offset=page*limit;
 return {format:'postforge-workspace-v1',page,limit,created:x.now(),posts:await x.all(e,"SELECT id,media_id,platform,title,caption,privacy,due,state,NULL AS remote_id,updated,made_for_kids FROM posts ORDER BY id LIMIT ? OFFSET ?",limit,offset),media:await x.all(e,"SELECT id,name,size,state,created,source FROM media ORDER BY id LIMIT ? OFFSET ?",limit,offset).then(rows=>rows.map(m=>({...m,name:m.name.split(/[\\/]/).pop(),source:['browser','openshorts','worker'].includes(m.source)?m.source:'other'}))),records:(await x.all(e,"SELECT key,CASE WHEN length(value)<=262144 THEN value ELSE NULL END AS value FROM settings WHERE key LIKE 'studio:idea:%' OR key LIKE 'studio:template:%' OR key LIKE 'studio:metadata:%' OR key LIKE 'studio:rule:%' ORDER BY key LIMIT ? OFFSET ?",limit,offset)).map(r=>{let v;try{v=JSON.parse(r.value)}catch{}if(!v||typeof v!=='object'||Array.isArray(v))return {key:r.key,omitted:'invalid_or_oversized_source'};const kind=r.key.split(':')[1],keys={idea:['title','notes','updated'],template:['title','caption','updated'],metadata:['tags','score','duration','updated'],rule:['title','tag','minScore','enabled','platform','caption','updated','convertedTo']}[kind];return {key:r.key,value:Object.fromEntries(keys.filter(k=>Object.hasOwn(v,k)&&(v[k]===null||['string','number','boolean'].includes(typeof v[k]))).map(k=>[k,v[k]]))}})};
}
export async function restore(req,e,x){
 const d=await x.body(req);if(d.confirm!==true||d.format!=='postforge-workspace-v1'||!Array.isArray(d.records)||d.records.length>25)throw x.error('Restore maksimal 25 ide/template per request.');
 const stmts=[],ids=new Set();
 for(const r of d.records){
  if(!r||typeof r.key!=='string'||!/^studio:(idea|template):[a-zA-Z0-9_-]{1,80}$/.test(r.key)||!r.value||typeof r.value!=='object')throw x.error('Hanya ide dan template dapat dipulihkan.');
  if(ids.has(r.key))throw x.error('ID duplikat.');ids.add(r.key);
  const title=cleanText(r.value.title,100);if(!title)throw x.error('Judul wajib.');
  const isIdea=r.key.startsWith('studio:idea:'),v=isIdea?{title,notes:cleanText(r.value.notes,4000),updated:x.now()}:{title,caption:cleanText(r.value.caption,4500),updated:x.now()};
  if(!isIdea&&!v.caption)throw x.error('Caption wajib.');stmts.push(e.DB.prepare("INSERT OR IGNORE INTO settings(key,value) SELECT ?,? WHERE (SELECT COUNT(*) FROM settings WHERE key LIKE ?)<?").bind(r.key,JSON.stringify(v),isIdea?'studio:idea:%':'studio:template:%',isIdea?200:100));
 }
 const restored=stmts.length?(await e.DB.batch(stmts)).reduce((n,r)=>n+(r.meta?.changes||0),0):0;
 try{await x.audit(e,'restore_records',String(restored))}catch{}return {restored,skipped:d.records.length-restored};
}
