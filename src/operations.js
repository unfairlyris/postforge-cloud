// Bounded owner operations. No automatic public publishing.
export const allowedIds=v=>Array.isArray(v)&&v.length>0&&v.length<=25&&new Set(v).size===v.length&&v.every(s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(s));
export async function bulk(req,e,x){
 const d=await x.body(req),t=x.now();
 if(!allowedIds(d.ids)||!['approve','reject','cancel','schedule'].includes(d.action)||d.confirm!==true)throw x.error('Pilih 1–25 record dan konfirmasi.');
 if(d.action==='schedule'&&(!Number.isSafeInteger(d.due)||d.due<=t||d.due>t+365*86400||!Number.isInteger(d.interval)||d.interval<0||d.interval>1440||d.due+(d.ids.length-1)*d.interval*60>t+365*86400||d.rights!==true))throw x.error('Jadwal atau hak konten tidak valid.');
 const results=[];
 for(let i=0;i<d.ids.length;i++){
  const id=d.ids[i];let r;
  if(d.action==='approve'||d.action==='reject')r=await x.run(e,"UPDATE media SET state=? WHERE id=? AND state='review'",d.action==='approve'?'approved':'rejected',id);
  else if(d.action==='cancel')r=await x.run(e,"UPDATE posts SET state='cancelled',updated=? WHERE id=? AND state IN ('draft','scheduled','manual') AND lease=0",t,id);
  else {
   const p=await x.one(e,"SELECT id,platform,state,media_id FROM posts WHERE id=?",id);
   if(!p||!['draft','scheduled','manual'].includes(p.state)){results.push({id,ok:false,reason:'Post tidak bisa dijadwalkan'});continue}
   if(p.state==='draft'&&typeof d.madeForKids!=='boolean'){results.push({id,ok:false,reason:'Konfirmasi audience wajib untuk draft'});continue}
   if(p.platform==='youtube'&&!await x.one(e,"SELECT key FROM oauth WHERE key='youtube'")){results.push({id,ok:false,reason:'YouTube belum terhubung'});continue}
   r=await x.run(e,"UPDATE posts SET due=?,state=?,updated=?,made_for_kids=CASE WHEN state='draft' THEN ? ELSE made_for_kids END WHERE id=? AND state=? AND lease=0 AND EXISTS(SELECT 1 FROM media WHERE id=? AND state='approved')",d.due+i*d.interval*60,p.platform==='youtube'?'scheduled':'manual',t,d.madeForKids===true?1:0,id,p.state,p.media_id);
  }
  const ok=!!r?.meta?.changes;results.push({id,ok,reason:ok?undefined:'Record berubah atau tidak memenuhi syarat'});
 }
 await x.audit(e,'bulk_'+d.action,String(results.filter(r=>r.ok).length));return {results};
}
const cleanText=(s,max)=>typeof s==='string'?s.trim().slice(0,max):'';
const match=(r,m,meta)=>m.state==='approved'&&(!r.tag||String(meta?.tags||'').toLowerCase().split(/[,;]+/).map(s=>s.trim()).includes(r.tag.toLowerCase()))&&(!r.minScore||(meta?.score!=null&&meta.score>=r.minScore));
export async function runRules(e,x,ruleId=null){
 const rules=(await x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:rule:%' ORDER BY key LIMIT 50")).map(r=>({...JSON.parse(r.value),id:r.key.split(':').pop()})).filter(r=>r.enabled===true&&(!ruleId||r.id===ruleId));
 if(!rules.length)return {created:0};
 const rows=await x.all(e,"SELECT m.id,m.name,m.state,s.value AS metadata FROM media m LEFT JOIN settings s ON s.key='studio:metadata:'||m.id WHERE m.state='approved' AND NOT EXISTS(SELECT 1 FROM posts p WHERE p.media_id=m.id AND p.state!='cancelled') ORDER BY m.created DESC LIMIT 25");
 let created=0;
 for(const m of rows){
  let meta={};try{meta=JSON.parse(m.metadata)||{}}catch{}
  for(const rule of rules){
   if(!match(rule,m,meta)||!['youtube','tiktok','instagram','facebook'].includes(rule.platform))continue;
   const title=cleanText(m.name.replace(/\.[^.]+$/,''),100)||'Untitled clip',caption=cleanText(rule.caption,4500);
   // A rule only creates reviewable drafts; rights and audience require owner review.
   const r=await x.run(e,"INSERT OR IGNORE INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated,made_for_kids) SELECT ?,?,?,?,?, 'private',?,'draft',?,0 WHERE EXISTS(SELECT 1 FROM media WHERE id=? AND state='approved') AND NOT EXISTS(SELECT 1 FROM posts WHERE media_id=? AND state!='cancelled')",x.id(),m.id,rule.platform,title,caption,x.now(),x.now(),m.id,m.id);
   if(r?.meta?.changes){created++;await x.audit(e,'rule_draft_created',m.id)}
   break;
  }
  if(created>=5)break;
 }
 return {created};
}
export async function backup(e,x,page){
 const limit=100;const offset=page*limit;
 return {format:'postforge-workspace-v1',page,limit,created:x.now(),posts:await x.all(e,"SELECT id,media_id,platform,title,caption,privacy,due,state,remote_id,updated,made_for_kids FROM posts ORDER BY id LIMIT ? OFFSET ?",limit,offset),media:await x.all(e,"SELECT id,name,size,state,created,source FROM media ORDER BY id LIMIT ? OFFSET ?",limit,offset),records:(await x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:idea:%' OR key LIKE 'studio:template:%' OR key LIKE 'studio:metadata:%' OR key LIKE 'studio:rule:%' ORDER BY key LIMIT ? OFFSET ?",limit,offset)).map(r=>({key:r.key,value:JSON.parse(r.value)}))};
}
export async function restore(req,e,x){
 const d=await x.body(req);if(d.confirm!==true||d.format!=='postforge-workspace-v1'||!Array.isArray(d.records)||d.records.length>25)throw x.error('Restore maksimal 25 ide/template per request.');
 const stmts=[];
 for(const r of d.records){
  if(!r||typeof r.key!=='string'||!/^studio:(idea|template):[a-zA-Z0-9_-]{1,80}$/.test(r.key)||!r.value||typeof r.value!=='object')throw x.error('Hanya ide dan template dapat dipulihkan.');
  const title=cleanText(r.value.title,100);if(!title)throw x.error('Judul wajib.');
  const isIdea=r.key.startsWith('studio:idea:'),v=isIdea?{title,notes:cleanText(r.value.notes,4000),updated:x.now()}:{title,caption:cleanText(r.value.caption,4500),updated:x.now()};
  if(!isIdea&&!v.caption)throw x.error('Caption wajib.');stmts.push(e.DB.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(r.key,JSON.stringify(v)));
 }
 const restored=stmts.length?(await e.DB.batch(stmts)).reduce((n,r)=>n+(r.meta?.changes||0),0):0;
 await x.audit(e,'restore_records',String(restored));return {restored};
}
