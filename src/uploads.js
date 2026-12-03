// Authenticated resumable browser uploads. One part at a time per session.
const prefix='studio:upload:',partSize=5*1024*1024,ttl=86400;
const valid=v=>typeof v==='string'&&/^[a-f0-9-]{36}$/.test(v);
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
const digest=async b=>hex(await crypto.subtle.digest('SHA-256',b));
const get=async(e,x,id)=>{const r=await x.one(e,'SELECT value FROM settings WHERE key=?',prefix+id);return r?{raw:r.value,v:JSON.parse(r.value)}:null};
const display=(m,s)=>({id:m.id,name:m.name,size:m.size,state:m.state,offset:s?.parts?.reduce((n,p)=>n+p.size,0)||0,partSize,expires:s?.expires||null,locked:!!s?.lock});
const update=(e,x,id,old,v)=>x.run(e,'UPDATE settings SET value=? WHERE key=? AND value=?',JSON.stringify(v),prefix+id,old);
async function lock(e,x,id){
 const s=await get(e,x,id);if(!s)throw x.error('Sesi upload tidak ditemukan.',404);
 if(s.v.lock&&s.v.lock.until>x.now())throw x.error('Upload sedang diproses. Coba lagi setelah request selesai.',409);
 const v={...s.v,lock:{id:x.id(),until:x.now()+600}};
 const r=await update(e,x,id,s.raw,v);if(!r.meta?.changes)throw x.error('Sesi upload berubah.',409);
 return {v,raw:JSON.stringify(v)};
}
async function release(e,x,id,s){const v={...s.v,lock:null};await update(e,x,id,s.raw,v)}
async function persist(e,x,id,s,v){const r=await update(e,x,id,s.raw,v);if(!r.meta?.changes)throw x.error('Sesi upload berubah.',409);s.v=v;s.raw=JSON.stringify(v)}
async function finish(e,x,m,s){
 const o=await e.MEDIA.head(m.id);
 if(!o||o.size!==m.size||o.customMetadata?.fingerprint!==s.v.fingerprint)return false;
 const res=await e.DB.batch([e.DB.prepare("UPDATE media SET state='review' WHERE id=? AND state='uploading' AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)").bind(m.id,prefix+m.id,s.raw),e.DB.prepare("DELETE FROM settings WHERE key=? AND changes()=1").bind(prefix+m.id)]);
 if(!res[0].meta?.changes)throw x.error('Sesi upload berubah.',409);
 try{await x.audit(e,'media_uploaded',m.id)}catch{}return true;
}
async function completed(e,x,m,fingerprint){
 if(!x.agentId)return {...display(m),duplicate:true,offset:m.size};
 if(!['review','approved'].includes(m.state)||await x.one(e,"SELECT key FROM settings WHERE key IN (?,?)",'studio:trash:'+m.id,'studio:deleting:'+m.id))throw x.error('Media memerlukan pemeriksaan owner.',409);
 const o=await e.MEDIA.head(m.id);if(!o||o.size!==m.size||o.customMetadata?.fingerprint!==fingerprint)throw x.error('Receipt tidak terverifikasi.',409);
 return {...display(m),duplicate:true,receipt:true,offset:m.size};
}
export async function uploadRoute(req,e,x,u){
 if(!e.MEDIA||typeof e.MEDIA.createMultipartUpload!=='function')throw x.error('R2 multipart belum aktif.',503);
 const p=u.pathname,method=req.method,agent=x.agentId||null,namespace=agent?'agent:'+agent+':':'browser:',source=agent?'openshorts':'browser';
 if(p==='/api/studio/uploads'&&method==='GET'){
  const rows=await x.all(e,"SELECT m.*,s.value AS session FROM media m JOIN settings s ON s.key='studio:upload:'||m.id WHERE m.state='uploading' ORDER BY m.created DESC LIMIT 100");
  return {rows:rows.map(m=>display(m,JSON.parse(m.session)))};
 }
 if(method!=='POST')throw x.error('Not found.',404);
 if(p==='/api/studio/uploads/cleanup'){
  const d=await x.body(req);if(d.confirm!==true)throw x.error('Konfirmasi wajib.');
  const rows=await x.all(e,"SELECT m.id FROM media m JOIN settings s ON s.key='studio:upload:'||m.id WHERE m.state='uploading' AND json_extract(s.value,'$.expires')<=? AND COALESCE(json_extract(s.value,'$.lock.until'),0)<=? ORDER BY m.created LIMIT 3",x.now(),x.now());
  const results=[];for(const row of rows){try{const url=new URL('/api/studio/uploads/cancel',u);const request=new Request(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:row.id,confirm:true,expiredOnly:true})});const v=await uploadRoute(request,e,x,url);results.push({id:row.id,state:v.state,ok:true})}catch{results.push({id:row.id,ok:false})}}return {results};
 }
 if(p==='/api/studio/uploads/start'){
  const d=await x.body(req);
  if(typeof d.name!=='string'||d.name.length>200||!d.name.toLowerCase().endsWith('.mp4')||!Number.isSafeInteger(d.size)||d.size<12||d.size>x.maxFile(e)||!Array.isArray(d.hashes)||d.hashes.length!==Math.ceil(d.size/partSize)||!d.hashes.every(h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h)))throw x.error('MP4 atau manifest upload invalid.',400);
  if(d.recoverExpired!==undefined&&(!agent||typeof d.recoverExpired!=='boolean'))throw x.error('Recovery manifest invalid.');
  const fingerprint=await digest(new TextEncoder().encode(JSON.stringify([d.size,d.hashes]))),ref=namespace+fingerprint;
  let m=await x.one(e,"SELECT * FROM media WHERE source_ref=? AND state!='deleted'",ref);
  if(m&&m.state!=='uploading')return completed(e,x,m,fingerprint);
  if(!m){
   await x.run(e,"UPDATE media SET source_ref=NULL WHERE source_ref=? AND state='deleted'",ref);
   const id=x.id(),v={fingerprint,hashes:d.hashes,parts:[],uploadId:null,expires:x.now()+ttl,lock:null};
   const result=await e.DB.batch([e.DB.prepare("INSERT OR IGNORE INTO media(id,name,size,state,created,source,source_ref) SELECT ?,?,?,'uploading',?,?,? WHERE (SELECT COALESCE(SUM(size),0) FROM media WHERE state!='deleted')+?<=? AND (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:upload:%')<100").bind(id,d.name,d.size,x.now(),source,ref,d.size,x.maxStorage(e)),e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE changes()=1").bind(prefix+id,JSON.stringify(v))]);
   if(!result[0].meta?.changes){m=await x.one(e,"SELECT * FROM media WHERE source_ref=? AND state!='deleted'",ref);if(!m)throw x.error('Storage atau batas sesi tercapai.',409)}
   else m=await x.one(e,'SELECT * FROM media WHERE id=?',id);
  }
  if(m.state!=='uploading')return completed(e,x,m,fingerprint);
  const s=await lock(e,x,m.id);try{
   // A completed object may have survived a lost response even after session expiry.
   if(await finish(e,x,m,s))return {...display(m),receipt:true,state:'review',offset:m.size,duplicate:true};
   if(s.v.expires<=x.now()){
    if(!agent||d.recoverExpired!==true)throw x.error('Sesi kedaluwarsa. Batalkan sesi lama sebelum mengulang.',409);
    // Only own expired manifest, locked. Never overwrite any existing object.
    if(await e.MEDIA.head(m.id))throw x.error('Objek tidak cocok; pemeriksaan owner diperlukan.',409);
    if(s.v.uploadId){
     try{await e.MEDIA.resumeMultipartUpload(m.id,s.v.uploadId).abort()}
     catch{if(await finish(e,x,m,s))return {...display(m),receipt:true,state:'review',offset:m.size,duplicate:true};throw x.error('Abort belum terkonfirmasi; pemeriksaan owner diperlukan.',409)}
    }
    if(await finish(e,x,m,s))return {...display(m),receipt:true,state:'review',offset:m.size,duplicate:true};
    if(await e.MEDIA.head(m.id))throw x.error('Objek tidak cocok; pemeriksaan owner diperlukan.',409);
    await persist(e,x,m.id,s,{...s.v,parts:[],uploadId:null,expires:x.now()+ttl});
   }
   if(!s.v.uploadId){const upload=await e.MEDIA.createMultipartUpload(m.id,{httpMetadata:{contentType:'video/mp4'},customMetadata:{fingerprint}});await persist(e,x,m.id,s,{...s.v,uploadId:upload.uploadId})}
   return {...display(m,s.v),locked:false};
  }finally{await release(e,x,m.id,s)}
 }
 const isPart=p==='/api/studio/uploads/part',d=isPart?{id:u.searchParams.get('id'),part:Number(u.searchParams.get('part'))}:await x.body(req);
 if(!valid(d.id))throw x.error('Upload ID invalid.');
 if(![ '/api/studio/uploads/part','/api/studio/uploads/complete','/api/studio/uploads/cancel'].includes(p))throw x.error('Not found.',404);
 if(p.endsWith('/cancel')&&d.confirm!==true)throw x.error('Konfirmasi batal wajib.');
 const m=await x.one(e,'SELECT * FROM media WHERE id=?',d.id);if(agent&&(!m||!m.source_ref?.startsWith(namespace)))throw x.error('Sesi agent tidak tersedia.',404);if(!m)throw x.error('Media tidak ditemukan.',404);
 if(m.state!=='uploading'){if(m.state==='review'||m.state==='approved'||m.state==='rejected')return completed(e,x,m,m.source_ref?.split(':').pop());throw x.error('Sesi tidak aktif.',409)}
 const s=await lock(e,x,m.id);try{
  if(await finish(e,x,m,s))return {...display(m),receipt:true,state:'review',offset:m.size};
  const upload=s.v.uploadId?e.MEDIA.resumeMultipartUpload(m.id,s.v.uploadId):null;
  if(p.endsWith('/cancel')){
   if(d.expiredOnly===true&&s.v.expires>x.now())throw x.error('Sesi sudah aktif kembali.',409);
   if(upload){try{await upload.abort()}catch(err){if(await finish(e,x,m,s))return {...display(m),receipt:true,state:'review',offset:m.size};throw x.error('Abort belum terkonfirmasi. Coba kembali.',502)}}
   const result=await e.DB.batch([e.DB.prepare("UPDATE media SET state='deleted',deleted=?,source_ref=NULL WHERE id=? AND state='uploading' AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)").bind(x.now(),m.id,prefix+m.id,s.raw),e.DB.prepare("DELETE FROM settings WHERE key=? AND changes()=1").bind(prefix+m.id)]);
   if(!result[0].meta?.changes)throw x.error('Sesi berubah.',409);return {id:m.id,state:'deleted',offset:0};
  }
  if(s.v.expires<=x.now()||!upload)throw x.error('Sesi kedaluwarsa atau belum siap.',409);
  if(isPart){
   const n=d.part;if(!Number.isInteger(n)||n<1||n>s.v.hashes.length)throw x.error('Part invalid.');
   const length=Math.min(partSize,m.size-(n-1)*partSize);
   if(Number(req.headers.get('content-length'))!==length||!req.body)throw x.error('Ukuran part berbeda.',400);
   // Bound body even if Content-Length is forged.
   const reader=req.body.getReader(),buf=new Uint8Array(length);let pos=0;
   try{while(true){const {done,value}=await reader.read();if(done)break;if(pos+value.byteLength>length){await reader.cancel();throw x.error('Part terlalu besar.',413)}buf.set(value,pos);pos+=value.byteLength}}finally{reader.releaseLock()}
   if(pos!==length||await digest(buf)!==s.v.hashes[n-1])throw x.error('Hash part tidak cocok.',409);
   if(n<=s.v.parts.length)return {...display(m,s.v),locked:false};
   if(n!==s.v.parts.length+1)throw x.error('Part harus berurutan.',409);
   const part=await upload.uploadPart(n,buf);
   await persist(e,x,m.id,s,{...s.v,parts:[...s.v.parts,{partNumber:n,etag:part.etag,size:length}],expires:x.now()+ttl});
   return {...display(m,s.v),locked:false};
  }
  if(s.v.parts.length!==s.v.hashes.length)throw x.error('Upload belum lengkap.',409);
  await upload.complete(s.v.parts.map(({partNumber,etag})=>({partNumber,etag})));
  if(!await finish(e,x,m,s))throw x.error('Finalisasi belum terverifikasi.',502);
  return {...display(m),receipt:true,state:'review',offset:m.size};
 }finally{await release(e,x,m.id,s)}
}
