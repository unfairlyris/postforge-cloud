// Local operational telemetry; not provider billing/quota data.
export const accountExpr=(alias='posts')=>"(CASE "+alias+".platform WHEN 'youtube' THEN 'youtube:'||COALESCE((SELECT value FROM settings WHERE key='studio:post-account:'||"+alias+".id),'legacy') WHEN 'tiktok' THEN COALESCE('tiktok:'||(SELECT value FROM settings WHERE key='studio:tt-target:'||"+alias+".id),'tiktok:manual') ELSE COALESCE((SELECT value FROM settings WHERE key='studio:meta-target:'||"+alias+".id),"+alias+".platform||':manual') END)";
export const wibStart=t=>Math.floor((t+25200)/86400)*86400-25200;
const prefix='studio:daily-cap:';
export function limitGuard(alias='posts'){
 const a=accountExpr(alias),b=accountExpr('p2'),limit="COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key='"+prefix+"'||"+a+"),0)";
 return "("+alias+".state!='scheduled' OR "+limit+"<=0 OR (SELECT COUNT(*) FROM audit a JOIN posts p2 ON p2.id=a.ref WHERE a.action='job_started' AND a.at>=? AND "+b+"="+a+")<"+limit+")";
}
export async function monitoring(e,x){
 const t=x.now(),start=wibStart(t),a=accountExpr('p'),b=accountExpr('p2');
 const [rows,events,limits,errors,history]=await Promise.all([
  x.all(e,"SELECT "+a+" AS account,p.platform,COUNT(*) AS total,SUM(CASE WHEN p.state IN ('scheduled','uploading','processing') THEN 1 ELSE 0 END) AS active,SUM(CASE WHEN p.state='review' THEN 1 ELSE 0 END) AS review,SUM(CASE WHEN p.state='published' THEN 1 ELSE 0 END) AS completed,SUM(CASE WHEN p.state='published' AND EXISTS(SELECT 1 FROM settings WHERE key='studio:remote:'||p.id AND json_extract(value,'$.state')='published') THEN 1 ELSE 0 END) AS verified,SUM(CASE WHEN p.state IN ('scheduled','uploading','processing') AND p.due<? THEN 1 ELSE 0 END) AS overdue FROM posts p GROUP BY account,p.platform",t),
  x.all(e,"SELECT "+b+" AS account,SUM(CASE WHEN a.action='job_started' THEN 1 ELSE 0 END) AS started,SUM(CASE WHEN a.action LIKE 'job_api_attempts:%' THEN CAST(substr(a.action,18) AS INTEGER) ELSE 0 END) AS requests,SUM(CASE WHEN a.action LIKE 'job_retry_%' THEN 1 ELSE 0 END) AS retries,SUM(CASE WHEN a.action LIKE 'job_dead_letter_%' THEN 1 ELSE 0 END) AS deadLetters FROM audit a JOIN posts p2 ON p2.id=a.ref WHERE a.at>=? AND a.action LIKE 'job_%' GROUP BY account",start),
  x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:daily-cap:%'"),
  x.all(e,"SELECT p.platform,COALESCE(NULLIF(p.error,''),'Unknown') AS error,COUNT(*) AS total FROM posts p WHERE p.state='review' GROUP BY p.platform,error ORDER BY total DESC LIMIT 20"),
  x.all(e,"SELECT a.id,a.at,a.action,p.id AS postId,p.title,p.platform,"+a+" AS account FROM audit a JOIN posts p ON p.id=a.ref WHERE a.action LIKE 'job_%' OR a.action LIKE 'preupload_%' OR a.action LIKE 'post_%' ORDER BY a.id DESC LIMIT 50")
 ]);
 const caps=Object.fromEntries(limits.map(v=>[v.key.slice(prefix.length),Number(v.value)||0]));
 const usage=Object.fromEntries(events.map(v=>[v.account,v]));
 return {at:t,dayStart:start,dayEnd:start+86400,rows:rows.map(v=>({...v,...usage[v.account],limit:caps[v.account]||0})),limits:caps,errors,history,scope:'local_dispatcher'};
}
export async function monitorRoute(req,e,x,u){
 if(u.pathname==='/api/studio/publishing-monitor'&&req.method==='GET')return monitoring(e,x);
 if(u.pathname==='/api/studio/publishing-limit'&&req.method==='POST'){
  const d=await x.body(req);
  if(typeof d.account!=='string'||!Number.isInteger(d.limit)||d.limit<0||d.limit>1000)throw x.error('Batas job harus 0–1000.');
  const accounts=[...(await x.accountList(e)).map(a=>'youtube:'+a.accountId),...(await x.metaSnapshot(e,x)).accounts.map(a=>a.target),...(await x.tiktokSnapshot(e,x)).accounts.map(a=>'tiktok:'+a.id)];
  if(!accounts.includes(d.account))throw x.error('Akun tidak terdaftar.',404);
  await x.run(e,"INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",prefix+d.account,String(d.limit));return {ok:true};
 }
 throw x.error('Not found.',404);
}
