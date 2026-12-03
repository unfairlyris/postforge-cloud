// Opt-in scheduling limits, checked inside the write transaction.
// Fixed WIB day boundaries; no provider calls or automatic dispatch.
export const policyKey='studio:schedule-policy';
export const accountExpr=alias=>"COALESCE((SELECT value FROM settings WHERE key='studio:post-account:'||"+alias+".id),'legacy')";
const policyValue=k=>"(SELECT CAST(json_extract(value,'$."+k+"') AS INTEGER) FROM settings WHERE key='"+policyKey+"')";
export function scheduleGuard(due,platform,account,exclude=''){
 const day=Math.floor((due+25200)/86400)*86400-25200;
 const target="p.platform=? AND (?!='youtube' OR "+accountExpr('p')+"=?)";
 const common="p.id!=? AND p.state NOT IN ('draft','cancelled')";
 const enabled=policyValue('enabled'),cap=policyValue('dailyCap'),per=policyValue('accountCap'),gap=policyValue('gapMinutes');
 return {sql:"(COALESCE("+enabled+",0)=0 OR ((SELECT COUNT(*) FROM posts p WHERE "+common+" AND p.due>=? AND p.due<?)<"+cap+" AND (SELECT COUNT(*) FROM posts p WHERE "+common+" AND "+target+" AND p.due>=? AND p.due<?)<"+per+" AND NOT EXISTS(SELECT 1 FROM posts p WHERE "+common+" AND "+target+" AND ABS(p.due-?)<MAX(60,"+gap+"*60))))",
 args:[exclude,day,day+86400,exclude,platform,platform,account,day,day+86400,exclude,platform,platform,account,due]};
}
// For bulk, target and exclusion are correlated to the row, no extra round trips.
export function bulkScheduleGuard(due){
 const day=Math.floor((due+25200)/86400)*86400-25200;
 const common="p.id!=posts.id AND p.state NOT IN ('draft','cancelled')";
 const target="p.platform=posts.platform AND (posts.platform!='youtube' OR "+accountExpr('p')+"="+accountExpr('posts')+")";
 return {sql:"(COALESCE("+policyValue('enabled')+",0)=0 OR ((SELECT COUNT(*) FROM posts p WHERE "+common+" AND p.due>=? AND p.due<?)<"+policyValue('dailyCap')+" AND (SELECT COUNT(*) FROM posts p WHERE "+common+" AND "+target+" AND p.due>=? AND p.due<?)<"+policyValue('accountCap')+" AND NOT EXISTS(SELECT 1 FROM posts p WHERE "+common+" AND "+target+" AND ABS(p.due-?)<MAX(60,"+policyValue('gapMinutes')+"*60))))",args:[day,day+86400,day,day+86400,due]};
}
// Meta/TikTok manual-to-provider transition uses the same conservative platform-wide
// limits as initial scheduling. Existing manual jobs count, except the job itself.
export function providerActivationGuard(){
 const start="(CAST((posts.due+25200)/86400 AS INTEGER)*86400-25200)",common="p.id!=posts.id AND p.state NOT IN ('draft','cancelled')",target="p.platform=posts.platform";
 return "(COALESCE("+policyValue('enabled')+",0)=0 OR ((SELECT COUNT(*) FROM posts p WHERE "+common+" AND p.due>="+start+" AND p.due<"+start+"+86400)<"+policyValue('dailyCap')+" AND (SELECT COUNT(*) FROM posts p WHERE "+common+" AND "+target+" AND p.due>="+start+" AND p.due<"+start+"+86400)<"+policyValue('accountCap')+" AND NOT EXISTS(SELECT 1 FROM posts p WHERE "+common+" AND "+target+" AND ABS(p.due-posts.due)<MAX(60,"+policyValue('gapMinutes')+"*60))))";
}
export const defaults={enabled:false,dailyCap:3,accountCap:3,gapMinutes:30};
export async function schedulePolicy(req,e,x,u){
 const p=u.pathname;
 if(p==='/api/studio/schedule-policy'){
  if(req.method==='GET'){const row=await x.one(e,'SELECT value FROM settings WHERE key=?',policyKey);return {policy:row?JSON.parse(row.value):defaults,timezone:'Asia/Jakarta'}}
  if(req.method==='POST'){const d=await x.body(req);if(typeof d.enabled!=='boolean'||!Number.isInteger(d.dailyCap)||d.dailyCap<1||d.dailyCap>100||!Number.isInteger(d.accountCap)||d.accountCap<1||d.accountCap>100||!Number.isInteger(d.gapMinutes)||d.gapMinutes<0||d.gapMinutes>1440)throw x.error('Batas jadwal invalid.');const policy={enabled:d.enabled,dailyCap:d.dailyCap,accountCap:d.accountCap,gapMinutes:d.gapMinutes};await x.run(e,'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',policyKey,JSON.stringify(policy));return {policy,timezone:'Asia/Jakarta'}}
 }
 if(p==='/api/studio/planner/missed'&&req.method==='GET'){
  const rows=await x.all(e,"SELECT id,media_id,platform,title,privacy,state,due,updated,lease,made_for_kids,"+accountExpr('posts')+" AS accountId,(SELECT value FROM settings WHERE key='studio:meta-target:'||posts.id) AS metaTarget,(SELECT value FROM settings WHERE key='studio:tt-target:'||posts.id) AS ttTarget,(SELECT value FROM settings WHERE key='studio:preupload:'||posts.id) AS preupload FROM posts WHERE state IN ('scheduled','manual') AND due<? ORDER BY due,id LIMIT 101",x.now());
  return {rows:rows.slice(0,100),truncated:rows.length>100};
 }
 if(p==='/api/studio/planner/import-preview'&&req.method==='POST'){
  const d=await x.body(req);if(!Array.isArray(d.rows)||!d.rows.length||d.rows.length>25||new Set(d.rows.map(v=>v?.id)).size!==d.rows.length||d.rows.some(v=>!v||typeof v.id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(v.id)||!Number.isSafeInteger(v.due)||v.due<=x.now()||v.due>x.now()+365*86400))throw x.error('CSV harus berisi 1–25 ID unik dan jadwal masa depan (maks. 1 tahun).');
  const rows=await x.all(e,"SELECT id,title,platform,state,due,updated,privacy,lease,(SELECT value FROM settings WHERE key='studio:preupload:'||posts.id) AS preupload,(SELECT value FROM settings WHERE key='studio:meta-target:'||posts.id) AS metaTarget,(SELECT value FROM settings WHERE key='studio:tt-target:'||posts.id) AS ttTarget FROM posts WHERE id IN ("+d.rows.map(()=>'?').join(',')+")",...d.rows.map(v=>v.id));
  return {rows:d.rows.map(v=>{const p=rows.find(p=>p.id===v.id);return {id:v.id,due:v.due,post:p||null,ok:!!p&&['draft','scheduled','manual'].includes(p.state)&&!p.lease&&!p.metaTarget&&!p.ttTarget&&p.preupload!=='1'}})};
 }
 throw x.error('Not found.',404);
}
