// Small owner-only sidecars in D1. No public object URL or provider publishing.
const ap='studio:asset:',tp='studio:trash:',dp='studio:deleting:';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
const active="state IN ('review','approved','rejected')";
const noJobs="NOT EXISTS(SELECT 1 FROM posts WHERE media_id=media.id AND state NOT IN ('published','cancelled'))";
const noAmbiguous="NOT EXISTS(SELECT 1 FROM posts WHERE media_id=media.id AND state='cancelled' AND session IS NOT NULL)";
const get=(e,x,k)=>x.one(e,'SELECT value FROM settings WHERE key=?',k);
const text=(v,n,x)=>{if(typeof v!=='string'||v.length>n)throw x.error('Field asset invalid.');return v.trim()};
const num=(v,max,x)=>{if(v==null||v==='')return null;if(typeof v!=='number'||!Number.isFinite(v)||v<=0||v>max)throw x.error('Metadata teknis invalid.');return v};
const publicAsset=v=>{const {cover,subtitle,...rest}=v||{};return {...rest,coverType:cover?.type||null,subtitleName:subtitle?.name||null,subtitleFormat:subtitle?.format||null}};
function coverValue(v,x){
 if(v===null)return null;
 if(!v||!['image/png','image/jpeg','image/webp'].includes(v.type)||typeof v.base64!=='string'||v.base64.length>65536||!/^[A-Za-z0-9+/]+={0,2}$/.test(v.base64))throw x.error('Cover PNG/JPEG/WebP maksimal 48 KiB.');
 let b;try{b=atob(v.base64)}catch{throw x.error('Cover invalid.')}
 const match=v.type==='image/png'?b.startsWith('\x89PNG\r\n\x1a\n'):v.type==='image/jpeg'?b.startsWith('\xff\xd8\xff'):b.startsWith('RIFF')&&b.slice(8,12)==='WEBP';
 if(!match||b.length>49152)throw x.error('Signature cover tidak cocok.');
 return {type:v.type,base64:v.base64};
}
function subtitleValue(v,x){
 if(v===null)return null;
 if(!v||!['srt','vtt'].includes(v.format))throw x.error('Subtitle harus SRT/VTT.');
 const name=text(v.name,150,x),content=text(v.content,32000,x);
 if(!name.toLowerCase().endsWith('.'+v.format)||!content.includes('-->')||(v.format==='vtt'&&!/^WEBVTT(?:\s|$)/.test(content)))throw x.error('Format subtitle invalid.');
 return {name,format:v.format,content};
}
// Scoped ingest may fill missing fields on its own verified review media only.
export async function agentSidecar(req,e,x,agent){
 const d=await x.body(req);
 if(!valid(d.id)||!d.metadata||typeof d.metadata!=='object'||Array.isArray(d.metadata))throw x.error('Sidecar invalid.');
 const m=await x.one(e,'SELECT * FROM media WHERE id=?',d.id),ns='agent:'+agent+':';
 if(!m||m.source!=='openshorts'||!m.source_ref?.startsWith(ns))throw x.error('Media agent tidak tersedia.',404);
 if(!e.MEDIA)throw x.error('R2 belum aktif.',503);
 const o=await e.MEDIA.head(m.id);
 if(!o||o.size!==m.size||o.customMetadata?.fingerprint!==m.source_ref.slice(ns.length))throw x.error('Receipt tidak terverifikasi.',409);
 const guard="EXISTS(SELECT 1 FROM media WHERE id=? AND state='review' AND source_ref=? AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id)))";
 if(m.state!=='review'||await x.one(e,"SELECT key FROM settings WHERE key IN (?,?)",tp+m.id,dp+m.id))throw x.error('Sidecar hanya untuk media review.',409);
 const old=await get(e,x,ap+m.id),v=parse(old?.value)||{},incoming={};
 for(const [k,max] of Object.entries({width:16384,height:16384,duration:86400,fps:1000})){const n=num(d.metadata[k],max,x);if(n!==null)incoming[k]=n}
 if(d.metadata.codec!=null){const codec=text(d.metadata.codec,40,x);if(!/^[A-Za-z0-9_]{1,40}$/.test(codec))throw x.error('Codec invalid.');incoming.codec=codec}
 if(d.subtitle!=null){const sub=subtitleValue(d.subtitle,x);if(!/^[A-Za-z0-9._-]+$/.test(sub.name))throw x.error('Nama subtitle invalid.');incoming.subtitle=sub}
 // Exact replay succeeds, but agent never replaces owner fields or removes assets.
 let changed=false;
 for(const [k,value] of Object.entries(incoming)){
  if(v[k]!=null&&v[k]!==''&&JSON.stringify(v[k])!==JSON.stringify(value))throw x.error('Sidecar berbeda; pemeriksaan owner diperlukan.',409);
  if(v[k]==null||v[k]===''){v[k]=value;changed=true}
 }
 if(!changed)return {id:m.id,sidecar:true,unchanged:true};
 v.updated=x.now();const raw=JSON.stringify(v);
 const result=old?await x.run(e,"UPDATE settings SET value=? WHERE key=? AND value=? AND "+guard,raw,ap+m.id,old.value,m.id,m.source_ref):await x.run(e,"INSERT OR IGNORE INTO settings(key,value) SELECT ?,? WHERE "+guard+" AND (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:asset:%')<200",ap+m.id,raw,m.id,m.source_ref);
 if(!result.meta?.changes)throw x.error('Asset berubah atau batas sidecar tercapai.',409);
 return {id:m.id,sidecar:true};
}
export async function assetRoute(req,e,x,u){
 const p=u.pathname,method=req.method;
 if(p==='/api/studio/assets/trash'&&method==='GET'){
  const rows=await x.all(e,"SELECT m.id,m.name,m.size,m.created,s.value AS trash FROM media m JOIN settings s ON s.key='studio:trash:'||m.id WHERE m.state='rejected' ORDER BY CAST(json_extract(s.value,'$.at') AS INTEGER) DESC LIMIT 100");
  return {rows:rows.map(({trash,...m})=>({...m,...parse(trash)}))};
 }
 if(method==='GET'){
  const id=u.searchParams.get('id');if(!valid(id))throw x.error('Media ID invalid.');
  const m=await x.one(e,"SELECT id FROM media WHERE id=? AND "+active+" AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id))",id);if(!m)throw x.error('Media tidak tersedia.',404);
  const a=parse((await get(e,x,ap+id))?.value)||{};
  if(p==='/api/studio/assets/cover'){if(!a.cover)throw x.error('Cover belum tersedia.',404);return new Response(Uint8Array.from(atob(a.cover.base64),c=>c.charCodeAt(0)),{headers:{'content-type':a.cover.type,'cache-control':'private,no-store','x-content-type-options':'nosniff'}})}
  if(p==='/api/studio/assets/subtitle'){if(!a.subtitle)throw x.error('Subtitle belum tersedia.',404);return new Response(a.subtitle.content,{headers:{'content-type':'text/plain; charset=utf-8','content-disposition':'attachment; filename="subtitle.'+a.subtitle.format+'"','cache-control':'private,no-store','x-content-type-options':'nosniff'}})}
  if(p!=='/api/studio/assets')throw x.error('Not found.',404);
  const variants=a.group?await x.all(e,"SELECT m.id,m.name,m.state FROM settings s JOIN media m ON s.key='studio:asset:'||m.id WHERE json_extract(s.value,'$.group')=? AND m.id!=? AND m.state IN ('approved','review','rejected') AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:trash:'||m.id) ORDER BY m.created DESC LIMIT 30",a.group,id):[];
  return {asset:publicAsset(a),variants};
 }
 if(method!=='POST')throw x.error('Not found.',404);
 const d=await x.body(req);if(!valid(d.id))throw x.error('Media ID invalid.');
 if(p==='/api/studio/assets'){
  const m=await x.one(e,"SELECT id FROM media WHERE id=? AND "+active+" AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id))",d.id);if(!m)throw x.error('Media tidak tersedia.',404);
  const old=await get(e,x,ap+d.id),v=parse(old?.value)||{};
  if(d.action==='metadata'){Object.assign(v,{group:text(d.group||'',80,x),sourceUrl:text(d.sourceUrl||'',500,x),width:num(d.width,16384,x),height:num(d.height,16384,x),duration:num(d.duration,86400,x),fps:num(d.fps,1000,x),codec:text(d.codec||'',40,x)});if(v.sourceUrl){let url;try{url=new URL(v.sourceUrl)}catch{throw x.error('Source URL invalid.')}if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw x.error('Source URL invalid.')}}
  else if(d.action==='cover')v.cover=coverValue(d.cover,x);
  else if(d.action==='subtitle')v.subtitle=subtitleValue(d.subtitle,x);
  else throw x.error('Tindakan asset invalid.');
  v.updated=x.now();const raw=JSON.stringify(v);
  const guard="EXISTS(SELECT 1 FROM media WHERE id=? AND "+active+" AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id)))";
  const res=old?await x.run(e,"UPDATE settings SET value=? WHERE key=? AND value=? AND "+guard,raw,ap+d.id,old.value,d.id):await x.run(e,"INSERT OR IGNORE INTO settings(key,value) SELECT ?,? WHERE "+guard+" AND (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:asset:%')<200",ap+d.id,raw,d.id);
  if(!res.meta?.changes)throw x.error('Asset berubah atau batas 200 sidecar tercapai.',409);
  return {asset:publicAsset(v)};
 }
 if(p!=='/api/studio/assets/trash'||d.confirm!==true)throw x.error('Konfirmasi wajib.');
 const id=d.id;
 if(d.action==='move'){
  const m=await x.one(e,"SELECT state FROM media WHERE id=? AND "+active,id);if(!m)throw x.error('Media tidak tersedia.',404);
  const batch=await e.DB.batch([e.DB.prepare("UPDATE media SET state='rejected' WHERE id=? AND state=? AND "+noJobs+" AND "+noAmbiguous+" AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN (?,?))").bind(id,m.state,tp+id,dp+id),e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE changes()=1").bind(tp+id,JSON.stringify({previous:m.state,at:x.now()}))]);
  if(!batch[0].meta?.changes)throw x.error('Media masih diperlukan, sudah di trash, atau sedang dihapus.',409);return {ok:true};
 }
 const old=await get(e,x,tp+id),v=parse(old?.value);if(!v)throw x.error('Media tidak ada di recycle bin.',404);
 if(d.action==='restore'){
  if(v.purging)throw x.error('Purge telah dimulai; restore diblokir.',409);
  const batch=await e.DB.batch([e.DB.prepare("UPDATE media SET state=? WHERE id=? AND state='rejected' AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)").bind(v.previous,id,tp+id,old.value),e.DB.prepare("DELETE FROM settings WHERE key=? AND changes()=1").bind(tp+id)]);
  if(!batch[0].meta?.changes)throw x.error('Media berubah.',409);return {ok:true};
 }
 if(d.action==='purge'){
  if(!e.MEDIA)throw x.error('R2 belum aktif.',503);
  const raw=JSON.stringify({...v,purging:true});
  const locked=await x.run(e,"UPDATE settings SET value=? WHERE key=? AND value=? AND EXISTS(SELECT 1 FROM media WHERE id=? AND state='rejected' AND "+noJobs+" AND "+noAmbiguous+")",raw,tp+id,old.value,id);
  if(!locked.meta?.changes)throw x.error('Media masih diperlukan atau berubah.',409);
  await e.MEDIA.delete(id);
  const result=await e.DB.batch([e.DB.prepare("UPDATE media SET state='deleted',deleted=?,source_ref=NULL WHERE id=? AND state='rejected' AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)").bind(x.now(),id,tp+id,raw),e.DB.prepare("DELETE FROM settings WHERE key IN (?,?,?,?) AND changes()=1").bind(tp+id,ap+id,'studio:metadata:'+id,'studio:media-collection:'+id)]);
  if(!result[0].meta?.changes)throw x.error('Finalisasi purge perlu diperiksa.',409);
  return {ok:true};
 }
 throw x.error('Tindakan recycle bin invalid.');
}
