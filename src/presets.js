// Reusable metadata only. No secrets, consent, scheduling, or post creation.
export const presetPrefix='studio:preset:';
const prefix=presetPrefix;
const platforms=['youtube','tiktok','instagram','facebook'];
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
function str(v,n,x){if(typeof v!=='string'||v.length>n)throw x.error('Preset field invalid or too long.');return v.trim()}
export function normalizePreset(d,x){
 if(!d||typeof d!=='object'||Array.isArray(d)||!['publishing','hashtags'].includes(d.kind))throw x.error('Jenis preset invalid.');
 const name=str(d.name,100,x);if(!name)throw x.error('Nama preset wajib.');
 const v={kind:d.kind,name,favorite:d.favorite===true,category:str(d.category??'',80,x)};
 if(d.kind==='hashtags'){v.hashtags=str(d.hashtags??'',2000,x);if(!v.hashtags)throw x.error('Isi hashtag.');return v}
 if(!Array.isArray(d.platforms)||!d.platforms.length||d.platforms.length>4||new Set(d.platforms).size!==d.platforms.length||d.platforms.some(p=>!platforms.includes(p)))throw x.error('Pilih platform yang valid.');
 if(!['private','unlisted','public'].includes(d.privacy)||!valid(d.accountId||'legacy'))throw x.error('Target preset invalid.');
 const overrides={};
 for(const p of d.platforms){const o=d.overrides?.[p]??{};if(typeof o!=='object'||Array.isArray(o))throw x.error('Override invalid.');overrides[p]={title:str(o.title??'',100,x),caption:str(o.caption??'',4500,x)}}
 return {...v,platforms:d.platforms,privacy:d.privacy,accountId:d.accountId||'legacy',title:str(d.title??'',100,x),caption:str(d.caption??'',4500,x),overrides};
}
export async function presetRows(e,x){
 const rows=await x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:preset:%' ORDER BY key LIMIT 100");
 return rows.flatMap(r=>{const v=parse(r.value);return v?[{...v,id:r.key.slice(prefix.length)}]:[]}).sort((a,b)=>Number(b.favorite)-Number(a.favorite)||a.name.localeCompare(b.name));
}
// Same four placeholders as the Composer. Only title/caption, never preset rights,
// privacy, account, platform additions, or schedule.
export function privatePresetMetadata(raw,platform,media,meta,x){
 const preset=normalizePreset(parse(raw),x);
 if(preset.kind!=='publishing'||!preset.platforms.includes(platform))throw x.error('Preset publishing tidak mendukung platform ini.');
 const title=media.name.replace(/\.[^.]+$/,'').slice(0,100)||'Untitled clip';
 const ctx={title,filename:media.name,source:meta.source||media.source||'',tags:meta.tags||''};
 const expand=v=>String(v||'').replace(/\{\{(title|filename|source|tags)\}\}/g,(_,k)=>ctx[k]||'');
 const o=preset.overrides[platform]||{},nextTitle=expand(o.title||preset.title)||title,caption=expand(o.caption||preset.caption);
 if(nextTitle.length>100||caption.length>4500)throw x.error('Hasil ekspansi preset melebihi batas metadata.');
 return {presetName:preset.name,title:nextTitle,caption};
}
export async function presetRoute(req,e,x,u){
 const p=u.pathname,method=req.method;
 if(p==='/api/studio/presets'&&method==='GET'){
  return {rows:await presetRows(e,x)};
 }
 if(p==='/api/studio/presets'&&method==='POST'){
  const d=await x.body(req);
  if(d.action==='import'){
   if(d.confirm!==true||!Array.isArray(d.rows)||!d.rows.length||d.rows.length>10)throw x.error('Impor 1–10 preset dengan konfirmasi.');
   const records=d.rows.map(v=>normalizePreset(v,x));
   const count=await x.one(e,"SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'studio:preset:%'");
   if(count.n+records.length>100)throw x.error('Batas 100 preset.',409);
   // Guard every row in one atomic statement; no partially imported file at capacity.
   const values=records.flatMap(v=>[prefix+x.id(),JSON.stringify(v)]);
   const placeholders=records.map(()=>'(?,?)').join(',');
   const result=await x.run(e,"INSERT INTO settings(key,value) SELECT column1,column2 FROM (VALUES "+placeholders+") WHERE (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:preset:%')<=?",...values,100-records.length);
   if(result.meta?.changes!==records.length)throw x.error('Kapasitas preset berubah. Coba kembali.',409);
   return {imported:records.length};
  }
  if(d.action==='delete'){
   if(!valid(d.id)||d.confirm!==true)throw x.error('Konfirmasi hapus wajib.');
   if(!(await x.run(e,'DELETE FROM settings WHERE key=?',prefix+d.id)).meta?.changes)throw x.error('Preset tidak ditemukan.',404);
   return {ok:true};
  }
  if(d.action!=='save')throw x.error('Tindakan preset invalid.');
  const v=normalizePreset(d.preset,x);
  if(d.id!=null&&d.id!==''){
   if(!valid(d.id))throw x.error('Preset ID invalid.');
   if(!(await x.run(e,'UPDATE settings SET value=? WHERE key=?',JSON.stringify(v),prefix+d.id)).meta?.changes)throw x.error('Preset tidak ditemukan.',404);
   return {id:d.id};
  }
  const id=x.id(),result=await x.run(e,"INSERT INTO settings(key,value) SELECT ?,? WHERE (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:preset:%')<100",prefix+id,JSON.stringify(v));
  if(!result.meta?.changes)throw x.error('Batas 100 preset tercapai.',409);return {id};
 }
 throw x.error('Not found.',404);
}
