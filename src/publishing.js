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
const subtitleKey=id=>'studio:yt-subtitle:'+id;
const readJson=s=>{try{return JSON.parse(s)}catch{return null}};
const getSetting=async(e,x,key)=>(await x.one(e,'SELECT value FROM settings WHERE key=?',key))?.value;
const captionId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,150}$/.test(v);
async function subtitleRoute(req,e,x,u){
 if(e.ENABLE_YOUTUBE_CAPTIONS!=='1')throw x.error('Pengiriman subtitle YouTube belum diaktifkan.',503);
 const d=req.method==='POST'?await x.body(req):{id:u.searchParams.get('id')};
 if(typeof d.id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(d.id))throw x.error('Post ID invalid.');
 const p=await x.one(e,"SELECT * FROM posts WHERE id=? AND platform='youtube' AND state='published' AND lease=0",d.id);
 if(!p||!captionId(p.remote_id))throw x.error('Video YouTube terverifikasi diperlukan.',409);
 const evidenceRaw=await getSetting(e,x,'studio:remote:'+p.id),evidence=readJson(evidenceRaw);
 if(!evidence||evidence.remoteId!==p.remote_id||evidence.state!=='published'||!evidence.channelId)throw x.error('Bukti remote belum tersedia.',409);
 const key=subtitleKey(p.id),priorRaw=await getSetting(e,x,key),prior=readJson(priorRaw),assetRaw=await getSetting(e,x,'studio:asset:'+p.media_id),sub=readJson(assetRaw)?.subtitle;
 const validSub=!!sub&&['srt','vtt'].includes(sub.format)&&typeof sub.content==='string'&&sub.content.length<=32000&&sub.content.includes('-->');
 if(req.method==='GET')return {record:prior,available:validSub,subtitle:validSub?{name:sub.name,format:sub.format}:null};
 if(req.method!=='POST'||d.confirm!==true||!['deliver','check'].includes(d.action))throw x.error('Konfirmasi tindakan subtitle wajib.');
 if(d.action==='deliver'&&prior)return {record:prior,replay:true};
 if(d.action==='check'&&!prior)throw x.error('Belum ada pengiriman.',409);
 if(d.action==='deliver'&&(!validSub||typeof d.language!=='string'||!/^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(d.language)))throw x.error('Subtitle SRT/VTT dan kode bahasa diperlukan.');
 const accountId=await x.postAccount(e,p),{token,account}=await x.accountAccess(e,accountId,true);
 const v=await x.remoteVideo(e,token,p.remote_id);
 if(!v||v.snippet?.channelId!==account.id||account.id!==evidence.channelId||v.status?.uploadStatus!=='processed'||v.status?.privacyStatus!==p.privacy)throw x.error('Identitas atau status video remote berubah.',409);
 const auth={authorization:'Bearer '+token};
 const list=async()=>{const r=await (e.PF_FETCH||fetch)('https://www.googleapis.com/youtube/v3/captions?part=snippet&videoId='+encodeURIComponent(p.remote_id),{headers:auth,redirect:'error'});if(!r.ok)throw await providerError(r,'Akses subtitle YouTube gagal');const data=await r.json();if(!Array.isArray(data.items))throw x.error('Respons subtitle invalid.',502);return data.items};
 const matches=(t,record)=>captionId(t?.id)&&t.snippet?.videoId===record.videoId&&t.snippet?.language===record.language&&t.snippet?.name===record.name;
 if(d.action==='check'){
  if(prior.videoId!==p.remote_id||prior.channelId!==account.id)throw x.error('Bukti subtitle tidak cocok.',409);
  const items=await list(),found=items.filter(t=>matches(t,prior)&&(!prior.trackId||prior.trackId===t.id));
  if(found.length!==1)return {record:prior,remoteStatus:'not_confirmed'};
  const next={...prior,state:prior.state==='acknowledged'?'acknowledged':'found_unverified',trackId:found[0].id,remoteStatus:String(found[0].snippet.status||'unknown').slice(0,30),checkedAt:x.now()};
  const changed=await x.run(e,'UPDATE settings SET value=? WHERE key=? AND value=?',JSON.stringify(next),key,priorRaw);
  if(!changed.meta?.changes)throw x.error('Catatan subtitle berubah.',409);return {record:next};
 }
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(sub.content))),b=>b.toString(16).padStart(2,'0')).join('');
 const intent={state:'intent',at:x.now(),videoId:p.remote_id,channelId:account.id,language:d.language,name:'PostForge '+d.language+' '+hash.slice(0,16),sha256:hash};
 // Check scope and duplicate track before durable intent; never replace/delete tracks.
 if((await list()).some(t=>matches(t,intent)))throw x.error('Track dengan nama yang sama sudah ada. Periksa YouTube Studio.',409);
 const raw=JSON.stringify(intent);
 const claim=await x.run(e,"INSERT OR IGNORE INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM posts WHERE id=? AND state='published' AND platform='youtube' AND lease=0 AND remote_id=?) AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN (?,?)) AND (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:yt-subtitle:%')<500",key,raw,p.id,p.remote_id,'studio:remote:'+p.id,evidenceRaw,'studio:asset:'+p.media_id,assetRaw,'studio:trash:'+p.media_id,'studio:deleting:'+p.media_id);
 if(!claim.meta?.changes)throw x.error('Subtitle, post, atau kapasitas berubah. Muat ulang.',409);
 // Persist intent before external write; ambiguous network responses cannot trigger automatic retry.
 const boundary='pf_'+crypto.randomUUID(),metadata=JSON.stringify({snippet:{videoId:p.remote_id,language:d.language,name:intent.name,isDraft:false}});
 const body=['--'+boundary,'Content-Type: application/json; charset=UTF-8','',metadata,'--'+boundary,'Content-Type: application/octet-stream','',sub.content,'--'+boundary+'--',''].join('\r\n');
 let item;try{
  const res=await (e.PF_FETCH||fetch)('https://www.googleapis.com/upload/youtube/v3/captions?part=snippet&uploadType=multipart',{method:'POST',headers:{...auth,'content-type':'multipart/related; boundary='+boundary},body,redirect:'error'});
  if(!res.ok)throw await providerError(res,'Pengiriman subtitle gagal');
  item=await res.json();
  if(!matches(item,intent))throw Error('Caption receipt mismatch');
 }catch{throw x.error('Hasil pengiriman belum terkonfirmasi. Periksa status; tidak mengulang upload.',502)}
 const record={...intent,state:'acknowledged',trackId:item.id,remoteStatus:String(item.snippet.status||'unknown').slice(0,30),confirmedAt:x.now()};
 const result=await x.run(e,'UPDATE settings SET value=? WHERE key=? AND value=?',JSON.stringify(record),key,raw);
 if(!result.meta?.changes)throw x.error('Receipt belum tersimpan. Periksa status.',409);
 try{await x.audit(e,'job_subtitle_acknowledged',p.id)}catch{}
 return {record};
}
export async function publishingRoute(req,e,x,u){
 if(u.pathname==='/api/studio/job/subtitle')return subtitleRoute(req,e,x,u);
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
