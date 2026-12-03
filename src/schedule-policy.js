import {dayBounds,workspaceZone,timezoneExpr} from './timezone.js';
// Opt-in scheduling limits, checked inside the write transaction.
// Workspace IANA day boundaries; no provider calls or automatic dispatch.
export const policyKey='studio:schedule-policy';
export const accountExpr=alias=>"COALESCE((SELECT value FROM settings WHERE key='studio:post-account:'||"+alias+".id),'legacy')";
export const providerTargetExpr=alias=>"(CASE WHEN "+alias+".platform='tiktok' THEN (SELECT value FROM settings WHERE key='studio:tt-target:'||"+alias+".id) ELSE (SELECT value FROM settings WHERE key='studio:meta-target:'||"+alias+".id) END)";
export const targetExpr=alias=>"(CASE WHEN "+alias+".platform='youtube' THEN "+accountExpr(alias)+" ELSE COALESCE("+providerTargetExpr(alias)+",'manual') END)";
const policyValue=k=>"(SELECT CAST(json_extract(value,'$."+k+"') AS INTEGER) FROM settings WHERE key='"+policyKey+"')";
export function scheduleGuard(due,platform,account,exclude='',tz='Asia/Jakarta'){
 const {start:day,end}=dayBounds(due,tz);
 const target="p.platform=? AND "+targetExpr('p')+"=?";
 const common="p.id!=? AND p.state NOT IN ('draft','cancelled')";
 const enabled=policyValue('enabled'),cap=policyValue('dailyCap'),per=policyValue('accountCap'),gap=policyValue('gapMinutes');
 return {sql:"("+timezoneExpr+"=? AND (COALESCE("+enabled+",0)=0 OR ((SELECT COUNT(*) FROM posts p WHERE "+common+" AND p.due>=? AND p.due<?)<"+cap+" AND (SELECT COUNT(*) FROM posts p WHERE "+common+" AND "+target+" AND p.due>=? AND p.due<?)<"+per+" AND NOT EXISTS(SELECT 1 FROM posts p WHERE "+common+" AND "+target+" AND ABS(p.due-?)<MAX(60,"+gap+"*60)))))",
 args:[tz,exclude,day,end,exclude,platform,platform==='youtube'?account:'manual',day,end,exclude,platform,platform==='youtube'?account:'manual',due]};
}
// For bulk, target and exclusion are correlated to the row, no extra round trips.
export function bulkScheduleGuard(due,tz='Asia/Jakarta'){
 const {start:day,end}=dayBounds(due,tz);
 const common="p.id!=posts.id AND p.state NOT IN ('draft','cancelled')";
 const target="p.platform=posts.platform AND "+targetExpr('p')+"="+targetExpr('posts');
 return {sql:"("+timezoneExpr+"=? AND (COALESCE("+policyValue('enabled')+",0)=0 OR ((SELECT COUNT(*) FROM posts p WHERE "+common+" AND p.due>=? AND p.due<?)<"+policyValue('dailyCap')+" AND (SELECT COUNT(*) FROM posts p WHERE "+common+" AND "+target+" AND p.due>=? AND p.due<?)<"+policyValue('accountCap')+" AND NOT EXISTS(SELECT 1 FROM posts p WHERE "+common+" AND "+target+" AND ABS(p.due-?)<MAX(60,"+policyValue('gapMinutes')+"*60)))))",args:[tz,day,end,day,end,due]};
}
// Before binding, non-YouTube posts occupy a manual platform pool. Activation
// moves one post into its pinned account pool, with the global cap unchanged.
export function providerActivationGuard(account,due,tz='Asia/Jakarta'){
 const {start,end}=dayBounds(due,tz),common="p.id!=posts.id AND p.state NOT IN ('draft','cancelled')",target="p.platform=posts.platform AND "+providerTargetExpr('p')+"=?";
 return {sql:"posts.due=? AND "+timezoneExpr+"=? AND (COALESCE("+policyValue('enabled')+",0)=0 OR ((SELECT COUNT(*) FROM posts p WHERE "+common+" AND p.due>=? AND p.due<?)<"+policyValue('dailyCap')+" AND (SELECT COUNT(*) FROM posts p WHERE "+common+" AND "+target+" AND p.due>=? AND p.due<?)<"+policyValue('accountCap')+" AND NOT EXISTS(SELECT 1 FROM posts p WHERE "+common+" AND "+target+" AND ABS(p.due-posts.due)<MAX(60,"+policyValue('gapMinutes')+"*60))))",args:[due,tz,start,end,account,start,end,account]};
}
export const localCancelGuard="lease=0 AND session IS NULL AND remote_id IS NULL AND offset=0 AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:remote:'||posts.id,'studio:deleting:'||posts.media_id))";
export const defaults={enabled:false,dailyCap:3,accountCap:3,gapMinutes:30};
export async function schedulePolicy(req,e,x,u){
 const p=u.pathname;
 if(p==='/api/studio/schedule-policy'){
  if(req.method==='GET'){const row=await x.one(e,'SELECT value FROM settings WHERE key=?',policyKey);return {policy:row?JSON.parse(row.value):defaults,timezone:await workspaceZone(e,x)}}
  if(req.method==='POST'){const d=await x.body(req);if(typeof d.enabled!=='boolean'||!Number.isInteger(d.dailyCap)||d.dailyCap<1||d.dailyCap>100||!Number.isInteger(d.accountCap)||d.accountCap<1||d.accountCap>100||!Number.isInteger(d.gapMinutes)||d.gapMinutes<0||d.gapMinutes>1440)throw x.error('Batas jadwal invalid.');const policy={enabled:d.enabled,dailyCap:d.dailyCap,accountCap:d.accountCap,gapMinutes:d.gapMinutes};await x.run(e,'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',policyKey,JSON.stringify(policy));return {policy,timezone:await workspaceZone(e,x)}}
 }
 if(p==='/api/studio/planner/missed'&&req.method==='GET'){
  const rows=await x.all(e,"SELECT id,media_id,platform,title,privacy,state,due,updated,lease,made_for_kids,"+accountExpr('posts')+" AS accountId,(SELECT value FROM settings WHERE key='studio:meta-target:'||posts.id) AS metaTarget,(SELECT value FROM settings WHERE key='studio:tt-target:'||posts.id) AS ttTarget,(SELECT value FROM settings WHERE key='studio:preupload:'||posts.id) AS preupload FROM posts WHERE state IN ('scheduled','manual') AND due<? ORDER BY due,id LIMIT 101",x.now());
  return {rows:rows.slice(0,100),truncated:rows.length>100};
 }
 if(p==='/api/studio/planner/import-preview'&&req.method==='POST'){
  const d=await x.body(req);if(!Array.isArray(d.rows)||!d.rows.length||d.rows.length>25||new Set(d.rows.map(v=>v?.id)).size!==d.rows.length||d.rows.some(v=>!v||typeof v.id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(v.id)||!Number.isSafeInteger(v.due)||v.due<=x.now()||v.due>x.now()+365*86400))throw x.error('CSV harus berisi 1–25 ID unik dan jadwal masa depan (maks. 1 tahun).');
  const rows=await x.all(e,"SELECT id,title,platform,state,due,updated,privacy,lease,remote_id,offset,session IS NOT NULL AS hasSession,EXISTS(SELECT 1 FROM settings WHERE key='studio:remote:'||posts.id) AS hasRemoteEvidence,"+accountExpr('posts')+" AS accountId,(SELECT value FROM settings WHERE key='studio:preupload:'||posts.id) AS preupload,(SELECT value FROM settings WHERE key='studio:meta-target:'||posts.id) AS metaTarget,(SELECT value FROM settings WHERE key='studio:tt-target:'||posts.id) AS ttTarget,EXISTS(SELECT 1 FROM media WHERE media.id=posts.media_id AND media.state='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id))) AS mediaReady,EXISTS(SELECT 1 FROM oauth WHERE key=CASE WHEN "+accountExpr('posts')+"='legacy' THEN 'youtube' ELSE 'youtube:'||"+accountExpr('posts')+" END) AS accountReady FROM posts WHERE id IN ("+d.rows.map(()=>'?').join(',')+")",...d.rows.map(v=>v.id));
  const policyRow=await x.one(e,'SELECT value FROM settings WHERE key=?',policyKey),policy=policyRow?JSON.parse(policyRow.value):defaults;
  const tz=await workspaceZone(e,x);
  const sameTarget=(a,b)=>a.platform===b.platform&&(a.platform!=='youtube'||a.accountId===b.accountId),day=t=>dayBounds(t,tz).date,active=p=>p&&!['draft','cancelled'].includes(p.state);
  const simulated=new Map(),out=[];
  for(const v of d.rows){
   const p=rows.find(p=>p.id===v.id),reasons=[];
   if(!p||!['draft','scheduled','manual'].includes(p.state)||p.lease||p.remote_id||p.offset||p.hasSession||p.hasRemoteEvidence||p.metaTarget||p.ttTarget||p.preupload==='1')reasons.push('locked_or_missing');
   else{
    if(!p.mediaReady)reasons.push('media_not_approved');
    if(p.platform==='youtube'&&!p.accountReady)reasons.push('account_disconnected');
    if(!['youtube','instagram','facebook','tiktok'].includes(p.platform))reasons.push('unsupported_platform');
    if(!reasons.length&&policy.enabled){
     const {start,end}=dayBounds(v.due,tz),gap=Math.max(60,policy.gapMinutes*60);
     const ids=[p.id,...simulated.keys()],where="p.state NOT IN ('draft','cancelled') AND p.id NOT IN ("+ids.map(()=>'?').join(',')+")",target="p.platform=? AND "+targetExpr('p')+"=?";
     const n=await x.one(e,"SELECT (SELECT COUNT(*) FROM posts p WHERE "+where+" AND p.due>=? AND p.due<?) AS daily,(SELECT COUNT(*) FROM posts p WHERE "+where+" AND "+target+" AND p.due>=? AND p.due<?) AS targetCount,(SELECT COUNT(*) FROM posts p WHERE "+where+" AND "+target+" AND ABS(p.due-?)<?) AS spacing",...ids,start,end,...ids,p.platform,p.platform==='youtube'?p.accountId:'manual',start,end,...ids,p.platform,p.platform==='youtube'?p.accountId:'manual',v.due,gap);
     const prior=[...simulated.values()].filter(active);
     if(Number(n.daily)+prior.filter(q=>day(q.due)===day(v.due)).length>=policy.dailyCap)reasons.push('daily_cap');
     if(Number(n.targetCount)+prior.filter(q=>sameTarget(p,q)&&day(q.due)===day(v.due)).length>=policy.accountCap)reasons.push('target_cap');
     if(Number(n.spacing)+prior.filter(q=>sameTarget(p,q)&&Math.abs(q.due-v.due)<gap).length>0)reasons.push('minimum_spacing');
    }
   }
   if(!reasons.length)simulated.set(p.id,{...p,due:v.due,state:p.platform==='youtube'?'scheduled':'manual'});
   out.push({id:v.id,due:v.due,post:p||null,ok:reasons.length===0,reasons});
  }
  return {rows:out,policyApplied:!!policy.enabled,advisory:true};
 }
 throw x.error('Not found.',404);
}
