// D1-backed bounded dispatcher; no additional paid binding.
export const LEAD_SECONDS=3600;
export function uploadStatus(p,preupload,t){
 const status={privacyStatus:p.privacy,selfDeclaredMadeForKids:!!p.made_for_kids};
 if(!preupload)return status;
 if(p.privacy!=='public'||p.due<=t+60)throw Object.assign(new Error('Pre-upload melewati batas persiapan. Periksa jadwal sebelum retry.'),{status:409,jobCode:'deadline'});
 return {...status,privacyStatus:'private',publishAt:new Date(p.due*1000).toISOString()};
}
export function remoteSchedule(v,p,preupload,t){
 if(!preupload||t>=p.due)return null;
 const target=Date.parse(v?.status?.publishAt||'')/1000;
 if(v?.status?.privacyStatus!=='private'||!Number.isFinite(target)||Math.abs(target-p.due)>1)return {state:'review',error:'Jadwal remote tidak sesuai. Periksa YouTube Studio; pause lokal tidak membatalkan jadwal remote.'};
 return {state:'processing',error:null,nextTry:p.due};
}
export function retryPlan(err,attempt,t){
 const code=err.jobCode||(err.status===409||err.status===400?'validation':err.status===401||err.status===403?'authorization':'transient');
 const terminal=['authorization','validation','deadline','provider_rejected','upload_limit','expired'].includes(code)||attempt>=5;
 const delay=code==='quota'?3600:Math.min(3600,60*2**attempt);
 return {code,terminal,nextTry:terminal?0:t+Math.max(delay,Math.min(86400,Number(err.retryAfter)||0)),message:err.status?String(err.message).slice(0,250):'Network / runtime error'};
}
export async function providerError(r,label){
 let reason='';try{const data=await r.json();reason=data?.error?.errors?.[0]?.reason||''}catch{}
 let jobCode=r.status===401||r.status===403?'authorization':r.status===429||r.status>=500?'transient':'provider_rejected';
 if(['quotaExceeded','dailyLimitExceeded'].includes(reason))jobCode='quota';
 if(['rateLimitExceeded','userRateLimitExceeded'].includes(reason))jobCode='transient';
 if(reason==='uploadLimitExceeded')jobCode='upload_limit';
 const h=r.headers.get('retry-after');let retryAfter=0;if(h)retryAfter=/^\d+$/.test(h)?Number(h):Math.ceil((Date.parse(h)-Date.now())/1000);
 return Object.assign(new Error(label+' ('+r.status+')'),{status:502,jobCode,retryAfter});
}
export async function publishingRoute(req,e,x,u){
 if(u.pathname==='/api/studio/account/pause'&&req.method==='POST'){
  const d=await x.body(req);if(typeof d.paused!=='boolean'||!(await x.accountList(e)).some(a=>a.accountId===d.accountId))throw x.error('Akun atau pause invalid.');
  await x.run(e,"INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",'studio:account-pause:'+d.accountId,d.paused?'1':'0');return {ok:true};
 }
 if(u.pathname==='/api/studio/job/preupload'&&req.method==='POST'){
  const d=await x.body(req);if(typeof d.id!=='string'||typeof d.enabled!=='boolean'||d.confirm!==true)throw x.error('Konfirmasi wajib.');
  const result=await x.run(e,"INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM posts WHERE id=? AND platform='youtube' AND state='scheduled' AND lease=0 AND session IS NULL AND remote_id IS NULL AND privacy='public' AND (?=0 OR due>?)) ON CONFLICT(key) DO UPDATE SET value=excluded.value",'studio:preupload:'+d.id,d.enabled?'1':'0',d.id,d.enabled?1:0,x.now()+60);
  if(!result.meta?.changes)throw x.error('Hanya jadwal YouTube public yang belum memulai upload dapat diubah.',409);
  await x.audit(e,d.enabled?'preupload_enabled':'preupload_disabled',d.id);return {ok:true};
 }
 if(u.pathname==='/api/studio/job/history'&&req.method==='GET'){
  const id=u.searchParams.get('id');if(!id||!await x.one(e,"SELECT id FROM posts WHERE id=?",id))throw x.error('Post tidak ditemukan.',404);
  return {events:await x.all(e,"SELECT id,at,action FROM audit WHERE ref=? AND (action LIKE 'job_%' OR action LIKE 'post_%' OR action LIKE 'preupload_%') ORDER BY id DESC LIMIT 50",id)};
 }
 throw x.error('Not found.',404);
}
