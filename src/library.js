// Owner-only library. Virtual collections do not move R2 objects.
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const clean=v=>typeof v==='string'?v.trim().slice(0,80):'';
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
export const collectionPrefix='studio:collection:',membershipPrefix='studio:media-collection:',metadataPrefix='studio:metadata:',metadataLimit=1000,tagLimit=300;
const cp=collectionPrefix,mp=membershipPrefix;
const bounded=(v,n)=>typeof v==='string'?v.trim().slice(0,n):'';
const numeric=(v,low,high)=>typeof v==='number'&&Number.isFinite(v)?Math.max(low,Math.min(high,v)):null;
export const metadataRecord=(d,t)=>({tags:bounded(d.tags,tagLimit),source:bounded(d.source,500),transcript:bounded(d.transcript,6000),score:numeric(d.score,0,100),duration:numeric(d.duration,0,86400),updated:t});
const projection="m.id,m.name,m.size,m.state,m.created,m.source,s.value AS metadata,c.value AS collectionId,EXISTS(SELECT 1 FROM settings a WHERE a.key='studio:asset:'||m.id AND json_extract(a.value,'$.cover.type') IS NOT NULL) AS hasCover";
const joins=" FROM media m LEFT JOIN settings s ON s.key='studio:metadata:'||m.id LEFT JOIN settings c ON c.key='studio:media-collection:'||m.id ";
const active="m.state IN ('review','approved','rejected') AND NOT EXISTS(SELECT 1 FROM settings t WHERE t.key='studio:trash:'||m.id) AND NOT EXISTS(SELECT 1 FROM settings t WHERE t.key='studio:deleting:'||m.id)";
const safeMeta=v=>{const a=parse(v)||{};return {tags:a.tags||'',source:a.source||'',duration:a.duration??null,score:a.score??null,transcript:a.transcript||''}};
// Existing scalar setting values remain readable; new multiple memberships use a JSON array.
const membership=value=>"CASE WHEN "+value+" IS NULL THEN '[]' WHEN json_valid("+value+") THEN CASE WHEN json_type("+value+")='array' THEN "+value+" ELSE json_array("+value+") END ELSE json_array("+value+") END";
const normalize=m=>{const {metadata,collectionId,...rest}=m;const collectionIds=membershipIds(collectionId);return {...rest,collectionId:collectionIds[0]||null,collectionIds,metadata:safeMeta(metadata)}};
// Parent is immutable after creation: bounded depth, no move cycles.
function collectionRows(rows){
 const list=rows.map(v=>{const d=parse(v.value)||{};return {id:v.key.slice(cp.length),name:d.name||'Collection',parentId:d.parentId||null,depth:d.depth||0,count:v.count}});
 const byId=new Map(list.map(c=>[c.id,c]));
 for(const c of list){const parts=[c.name],seen=new Set([c.id]);let parent=byId.get(c.parentId);while(parent&&!seen.has(parent.id)&&parts.length<4){seen.add(parent.id);parts.unshift(parent.name);parent=byId.get(parent.parentId)}c.path=parts.join(' / ')}
 return list.sort((a,b)=>a.path.localeCompare(b.path)||a.id.localeCompare(b.id));
}
export async function collectionOptions(e,x){return collectionRows(await x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:collection:%' ORDER BY key LIMIT 100")).map(({id,name,path})=>({id,name,path}))}
export function membershipIds(raw){const v=parse(raw);return Array.isArray(v)?v.filter(valid):raw?[raw]:[]}
export function collectionAssignment(e,id,collectionId,mode='add',guard='',args=[]){
 const eligible="EXISTS(SELECT 1 FROM media WHERE id=? AND state IN ('review','approved','rejected') AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id)))"+guard;
 const current=membership('settings.value');
 if(mode==='remove')return e.DB.prepare("UPDATE settings SET value=(SELECT json_group_array(j.value) FROM json_each("+current+") j WHERE j.value!=?) WHERE key=? AND "+eligible+" AND EXISTS(SELECT 1 FROM settings WHERE key=?)").bind(collectionId,mp+id,id,...args,cp+collectionId);
 if(collectionId===null)return e.DB.prepare("DELETE FROM settings WHERE key=? AND "+eligible).bind(mp+id,id,...args);
 const update=mode==='replace'?"value=excluded.value":"value=CASE WHEN EXISTS(SELECT 1 FROM json_each("+current+") j WHERE j.value=excluded.value) THEN settings.value ELSE json_insert("+current+",'$[#]',excluded.value) END WHERE json_array_length("+current+")<10 OR EXISTS(SELECT 1 FROM json_each("+current+") j WHERE j.value=excluded.value)";
 return e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE "+eligible+" AND EXISTS(SELECT 1 FROM settings WHERE key=?) ON CONFLICT(key) DO UPDATE SET "+update).bind(mp+id,collectionId,id,...args,cp+collectionId);
}
export async function libraryRoute(req,e,x,u){
 const p=u.pathname,method=req.method;
 if(p==='/api/studio/library'&&method==='GET'){
  const q=(u.searchParams.get('q')||'').trim().slice(0,120),status=u.searchParams.get('status')||'all',sort=u.searchParams.get('sort')||'new',collection=u.searchParams.get('collection')||'all',platform=u.searchParams.get('platform')||'all';
  const page=Math.max(0,Math.min(10000,parseInt(u.searchParams.get('page')||'0',10)||0)),limit=24;
  if(!['all','review','approved','rejected'].includes(status)||!['new','old','size','name'].includes(sort)||!['all','youtube','instagram','facebook','tiktok','unused'].includes(platform)||!(collection==='all'||collection==='none'||valid(collection)))throw x.error('Filter library invalid.');
  const w=[active],args=[];
  if(status!=='all'){w.push('m.state=?');args.push(status)}
  if(q){w.push("instr(lower(m.name||' '||m.source||' '||COALESCE(CASE WHEN json_valid(s.value) THEN json_extract(s.value,'$.tags') END,'')||' '||COALESCE(CASE WHEN json_valid(s.value) THEN json_extract(s.value,'$.source') END,'')),lower(?))>0");args.push(q)}
  if(collection==='none')w.push("NOT EXISTS(SELECT 1 FROM json_each("+membership('c.value')+"))");else if(collection!=='all'){w.push("EXISTS(SELECT 1 FROM json_each("+membership('c.value')+") WHERE value=?)");args.push(collection)}
  if(platform==='unused')w.push("NOT EXISTS(SELECT 1 FROM posts p WHERE p.media_id=m.id AND p.state!='cancelled')");else if(platform!=='all'){w.push("EXISTS(SELECT 1 FROM posts p WHERE p.media_id=m.id AND p.platform=? AND p.state!='cancelled')");args.push(platform)}
  const where=' WHERE '+w.join(' AND '),order={new:'m.created DESC,m.id DESC',old:'m.created ASC,m.id ASC',size:'m.size DESC,m.id DESC',name:'m.name COLLATE NOCASE ASC,m.id ASC'}[sort];
  const [count,rows,collections]=await Promise.all([x.one(e,'SELECT COUNT(*) AS n'+joins+where,...args),x.all(e,'SELECT '+projection+",(SELECT group_concat(p.platform||':'||p.state) FROM posts p WHERE p.media_id=m.id AND p.state!='cancelled') AS distribution"+joins+where+' ORDER BY '+order+' LIMIT ? OFFSET ?',...args,limit,page*limit),x.all(e,"SELECT key,value,(SELECT COUNT(*) FROM settings a JOIN media m ON a.key='studio:media-collection:'||m.id WHERE EXISTS(SELECT 1 FROM json_each("+membership('a.value')+") WHERE value=substr(settings.key,19)) AND "+active+") AS count FROM settings WHERE key LIKE 'studio:collection:%' ORDER BY key LIMIT 100")]);
  return {page,limit,total:count.n,rows:rows.map(m=>{const n=normalize(m);delete n.metadata.transcript;return n}),collections:collectionRows(collections)};
 }
 if(p==='/api/studio/library/detail'&&method==='GET'){
  const id=u.searchParams.get('id');if(!valid(id))throw x.error('Media ID invalid.');
  const row=await x.one(e,'SELECT '+projection+joins+' WHERE '+active+' AND m.id=?',id);
  if(!row)throw x.error('Media tidak tersedia.',404);
  return {media:normalize(row),posts:await x.all(e,"SELECT id,platform,title,state,due,privacy FROM posts WHERE media_id=? AND state!='cancelled' ORDER BY updated DESC LIMIT 20",id)};
 }
 if(p==='/api/studio/library/collection'&&method==='POST'){
  const d=await x.body(req);
  if(d.action==='create'){
   const name=clean(d.name);if(!name)throw x.error('Nama collection wajib.');
   const parentId=d.parentId??null;if(parentId!==null&&!valid(parentId))throw x.error('Parent collection invalid.');
   const parent=parentId?await x.one(e,'SELECT value FROM settings WHERE key=?',cp+parentId):null;
   if(parentId&&!parent)throw x.error('Parent collection tidak ditemukan.',404);
   const depth=parent?Number(parse(parent.value)?.depth||0)+1:0;
   if(!Number.isSafeInteger(depth)||depth<0||depth>3)throw x.error('Maksimal empat tingkat collection.');
   const id=x.id(),r=await x.run(e,"INSERT INTO settings(key,value) SELECT ?,? WHERE (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:collection:%')<100"+(parent?" AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)":""),cp+id,JSON.stringify({name,parentId,depth}),...(parent?[cp+parentId,parent.value]:[]));
   if(!r.meta?.changes)throw x.error('Batas 100 collection atau parent berubah.',409);return {id,name,parentId,depth};
  }
  if(!valid(d.id))throw x.error('Collection invalid.');
  if(d.action==='rename'){const name=clean(d.name);if(!name)throw x.error('Nama collection wajib.');if(!(await x.run(e,"UPDATE settings SET value=json_set(value,'$.name',?) WHERE key=?",name,cp+d.id)).meta?.changes)throw x.error('Collection tidak ditemukan.',404);return {ok:true}}
  if(d.action==='delete'&&d.confirm===true){const out=await e.DB.batch([e.DB.prepare("DELETE FROM settings WHERE key=? AND NOT EXISTS(SELECT 1 FROM settings WHERE key LIKE 'studio:collection:%' AND json_extract(value,'$.parentId')=?)").bind(cp+d.id,d.id),e.DB.prepare("UPDATE settings SET value=(SELECT json_group_array(j.value) FROM json_each("+membership('settings.value')+") j WHERE j.value!=?) WHERE key LIKE 'studio:media-collection:%' AND changes()=1 AND EXISTS(SELECT 1 FROM json_each("+membership('settings.value')+") j WHERE j.value=?)").bind(d.id,d.id)]);if(!out[0].meta?.changes)throw x.error('Collection tidak ditemukan atau masih memiliki subcollection.',409);return {ok:true}}
  throw x.error('Tindakan collection invalid.');
 }
 if(p==='/api/studio/library/assign'&&method==='POST'){
  const d=await x.body(req);if(!Array.isArray(d.ids)||!d.ids.length||d.ids.length>25||!d.ids.every(valid)||new Set(d.ids).size!==d.ids.length||!(d.collectionId===null||valid(d.collectionId)))throw x.error('Pilih 1–25 media dan collection valid.');
  if(d.collectionId!==null&&!await x.one(e,'SELECT key FROM settings WHERE key=?',cp+d.collectionId))throw x.error('Collection tidak ditemukan.',404);
  const mode=d.mode??'replace';if(!['replace','add','remove'].includes(mode)||(mode!=='replace'&&d.collectionId===null))throw x.error('Mode membership invalid.');
  const batch=d.ids.map(id=>collectionAssignment(e,id,d.collectionId,mode));
  const results=await e.DB.batch(batch);return {results:d.ids.map((id,i)=>({id,ok:!!results[i].meta?.changes}))};
 }
 throw x.error('Not found.',404);
}
