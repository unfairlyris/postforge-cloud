// Scoped diagnostics-only Windows agent enrollment. Legacy upload/heartbeat unchanged.
const prefix='studio:agent:';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v);
const states=['idle','scanning','paused','blocked_storage','ready','degraded'];
const get=(e,x,id)=>x.one(e,'SELECT value FROM settings WHERE key=?',prefix+id);
const publicRow=(id,v)=>({id,label:v.label,created:v.created,revoked:v.revoked,ingest:v.ingest===true,report:v.report||null});
const hash=async(x,t)=>x.b64(await x.sha(t));
export async function agentOwner(req,e,x,u){
 if(req.method==='GET'){
  const rows=await x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:agent:%' ORDER BY key LIMIT 30");
  return {rows:rows.map(r=>publicRow(r.key.slice(prefix.length),JSON.parse(r.value))),storageEnabled:!!e.MEDIA};
 }
 if(req.method!=='POST')throw x.error('Not found.',404);
 const d=await x.body(req);
 if(!valid(d.id))throw x.error('Agent ID invalid.');
 const old=await get(e,x,d.id),v=old?JSON.parse(old.value):null;
 if(d.action==='revoke'){
  if(d.confirm!==true||!v)throw x.error('Konfirmasi atau agent invalid.');
  const result=await x.run(e,'UPDATE settings SET value=? WHERE key=? AND value=?',JSON.stringify({...v,digest:null,revoked:true}),prefix+d.id,old.value);
  if(!result.meta?.changes)throw x.error('Agent berubah. Coba lagi.',409);return {ok:true};
 }
 if(d.action!=='enroll'||d.confirm!==true||typeof d.label!=='string'||!d.label.trim()||d.label.length>100)throw x.error('Konfirmasi dan nama agent wajib.');
 const token='pfa_'+x.random(),next={label:d.label.trim(),created:x.now(),revoked:false,ingest:d.ingest===true,digest:await hash(x,token),report:null};
 const result=old?await x.run(e,'UPDATE settings SET value=? WHERE key=? AND value=?',JSON.stringify(next),prefix+d.id,old.value):await x.run(e,"INSERT OR IGNORE INTO settings(key,value) SELECT ?,? WHERE (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:agent:%')<30",prefix+d.id,JSON.stringify(next));
 if(!result.meta?.changes)throw x.error('Konflik atau batas 30 agent.',409);
 return {id:d.id,token,scope:next.ingest?'worker:heartbeat,ingest':'worker:heartbeat'};
}
export async function agentHeartbeat(req,e,x){
 const auth=req.headers.get('authorization')||'';
 if(!/^Bearer pfa_[A-Za-z0-9_-]{43}$/.test(auth)||req.method!=='POST')throw x.error('Agent access denied.',401);
 const d=await x.body(req);if(!valid(d.id))throw x.error('Agent access denied.',401);
 const row=await get(e,x,d.id),v=row?JSON.parse(row.value):null;
 if(!v||v.revoked||!v.digest||!await x.equal(v.digest,await hash(x,auth.slice(7))))throw x.error('Agent access denied.',401);
 if(!states.includes(d.state)||typeof d.version!=='string'||!/^[0-9.]{1,20}$/.test(d.version)||!d.counts||typeof d.ffprobe!=='boolean')throw x.error('Agent report invalid.');
 const counts={};for(const k of ['stabilizing','ready','blocked_storage','oversize','needs_review','missing','paused','transferred','retrying','transfer_review']){const n=d.counts[k]??0;if(!Number.isSafeInteger(n)||n<0||n>1000000)throw x.error('Agent count invalid.');counts[k]=n}
 const report={state:d.state,version:d.version,counts,ffprobe:d.ffprobe,at:x.now()};
 if(d.progress!==undefined){
  const p=d.progress;
  if(!p||typeof p!=='object'||!Number.isSafeInteger(p.active)||p.active<0||p.active>1000000||!Number.isSafeInteger(p.confirmedBytes)||!Number.isSafeInteger(p.totalBytes)||p.confirmedBytes<0||p.totalBytes<p.confirmedBytes||p.totalBytes>p.active*80000000||(p.active===0&&p.totalBytes!==0)||(p.active>0&&p.totalBytes<p.active*12))throw x.error('Agent progress invalid.');
  report.progress={active:p.active,confirmedBytes:p.confirmedBytes,totalBytes:p.totalBytes};
 }
 const result=await x.run(e,'UPDATE settings SET value=? WHERE key=? AND value=?',JSON.stringify({...v,report}),prefix+d.id,row.value);
 if(!result.meta?.changes)throw x.error('Agent changed; retry.',409);
 return {ok:true,storageEnabled:!!e.MEDIA,maxFileBytes:Math.min(80000000,Math.max(1,Number(e.MAX_FILE_BYTES)||80000000)),ingestEnabled:v.ingest===true,scope:v.ingest?'worker:heartbeat,ingest':'worker:heartbeat'};
}

export async function ingestIdentity(req,e,x,u){
 const id=u.searchParams.get('agent'),auth=req.headers.get('authorization')||'';
 if(!valid(id)||!/^Bearer pfa_[A-Za-z0-9_-]{43}$/.test(auth)||req.method!=='POST')throw x.error('Agent access denied.',401);
 const row=await get(e,x,id),v=row?JSON.parse(row.value):null;
 if(!v||v.revoked||v.ingest!==true||!v.digest||!await x.equal(v.digest,await hash(x,auth.slice(7))))throw x.error('Ingest scope denied.',401);
 return id;
}
