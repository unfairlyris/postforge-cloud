// Owner-only library. Virtual collections do not move R2 objects.
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const clean=v=>typeof v==='string'?v.trim().slice(0,80):'';
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
const cp='studio:collection:',mp='studio:media-collection:';
const projection="m.id,m.name,m.size,m.state,m.created,m.source,s.value AS metadata,c.value AS collectionId,EXISTS(SELECT 1 FROM settings a WHERE a.key='studio:asset:'||m.id AND json_extract(a.value,'$.cover.type') IS NOT NULL) AS hasCover";
const joins=" FROM media m LEFT JOIN settings s ON s.key='studio:metadata:'||m.id LEFT JOIN settings c ON c.key='studio:media-collection:'||m.id ";
const active="m.state IN ('review','approved','rejected') AND NOT EXISTS(SELECT 1 FROM settings t WHERE t.key='studio:trash:'||m.id) AND NOT EXISTS(SELECT 1 FROM settings t WHERE t.key='studio:deleting:'||m.id)";
const safeMeta=v=>{const a=parse(v)||{};return {tags:a.tags||'',source:a.source||'',duration:a.duration??null,score:a.score??null,transcript:a.transcript||''}};
const normalize=m=>{const {metadata,...rest}=m;return {...rest,metadata:safeMeta(metadata)}};
export async function libraryRoute(req,e,x,u){
 const p=u.pathname,method=req.method;
 if(p==='/api/studio/library'&&method==='GET'){
  const q=(u.searchParams.get('q')||'').trim().slice(0,120),status=u.searchParams.get('status')||'all',sort=u.searchParams.get('sort')||'new',collection=u.searchParams.get('collection')||'all',platform=u.searchParams.get('platform')||'all';
  const page=Math.max(0,Math.min(10000,parseInt(u.searchParams.get('page')||'0',10)||0)),limit=24;
  if(!['all','review','approved','rejected'].includes(status)||!['new','old','size','name'].includes(sort)||!['all','youtube','instagram','facebook','tiktok','unused'].includes(platform)||!(collection==='all'||collection==='none'||valid(collection)))throw x.error('Filter library invalid.');
  const w=[active],args=[];
  if(status!=='all'){w.push('m.state=?');args.push(status)}
  if(q){w.push("instr(lower(m.name||' '||m.source||' '||COALESCE(CASE WHEN json_valid(s.value) THEN json_extract(s.value,'$.tags') END,'')||' '||COALESCE(CASE WHEN json_valid(s.value) THEN json_extract(s.value,'$.source') END,'')),lower(?))>0");args.push(q)}
  if(collection==='none')w.push('c.value IS NULL');else if(collection!=='all'){w.push('c.value=?');args.push(collection)}
  if(platform==='unused')w.push("NOT EXISTS(SELECT 1 FROM posts p WHERE p.media_id=m.id AND p.state!='cancelled')");else if(platform!=='all'){w.push("EXISTS(SELECT 1 FROM posts p WHERE p.media_id=m.id AND p.platform=? AND p.state!='cancelled')");args.push(platform)}
  const where=' WHERE '+w.join(' AND '),order={new:'m.created DESC,m.id DESC',old:'m.created ASC,m.id ASC',size:'m.size DESC,m.id DESC',name:'m.name COLLATE NOCASE ASC,m.id ASC'}[sort];
  const [count,rows,collections]=await Promise.all([x.one(e,'SELECT COUNT(*) AS n'+joins+where,...args),x.all(e,'SELECT '+projection+",(SELECT group_concat(p.platform||':'||p.state) FROM posts p WHERE p.media_id=m.id AND p.state!='cancelled') AS distribution"+joins+where+' ORDER BY '+order+' LIMIT ? OFFSET ?',...args,limit,page*limit),x.all(e,"SELECT key,value,(SELECT COUNT(*) FROM settings a JOIN media m ON a.key='studio:media-collection:'||m.id WHERE a.value=substr(settings.key,19) AND "+active+") AS count FROM settings WHERE key LIKE 'studio:collection:%' ORDER BY key LIMIT 100")]);
  return {page,limit,total:count.n,rows:rows.map(m=>{const n=normalize(m);delete n.metadata.transcript;return n}),collections:collections.map(v=>({id:v.key.slice(cp.length),name:parse(v.value)?.name||'Collection',count:v.count})).sort((a,b)=>a.name.localeCompare(b.name))};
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
   const id=x.id(),r=await x.run(e,"INSERT INTO settings(key,value) SELECT ?,? WHERE (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:collection:%')<100",cp+id,JSON.stringify({name}));
   if(!r.meta?.changes)throw x.error('Batas 100 collection tercapai.',409);return {id,name};
  }
  if(!valid(d.id))throw x.error('Collection invalid.');
  if(d.action==='rename'){const name=clean(d.name);if(!name)throw x.error('Nama collection wajib.');if(!(await x.run(e,"UPDATE settings SET value=? WHERE key=?",JSON.stringify({name}),cp+d.id)).meta?.changes)throw x.error('Collection tidak ditemukan.',404);return {ok:true}}
  if(d.action==='delete'&&d.confirm===true){await e.DB.batch([e.DB.prepare("DELETE FROM settings WHERE key LIKE 'studio:media-collection:%' AND value=?").bind(d.id),e.DB.prepare("DELETE FROM settings WHERE key=?").bind(cp+d.id)]);return {ok:true}}
  throw x.error('Tindakan collection invalid.');
 }
 if(p==='/api/studio/library/assign'&&method==='POST'){
  const d=await x.body(req);if(!Array.isArray(d.ids)||!d.ids.length||d.ids.length>25||!d.ids.every(valid)||new Set(d.ids).size!==d.ids.length||!(d.collectionId===null||valid(d.collectionId)))throw x.error('Pilih 1–25 media dan collection valid.');
  if(d.collectionId!==null&&!await x.one(e,'SELECT key FROM settings WHERE key=?',cp+d.collectionId))throw x.error('Collection tidak ditemukan.',404);
  const batch=d.ids.map(id=>d.collectionId===null?e.DB.prepare("DELETE FROM settings WHERE key=? AND EXISTS(SELECT 1 FROM media WHERE id=? AND state IN ('review','approved','rejected') AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:trash:'||media.id))").bind(mp+id,id):e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM media WHERE id=? AND state IN ('review','approved','rejected') AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:trash:'||media.id)) AND EXISTS(SELECT 1 FROM settings WHERE key=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(mp+id,d.collectionId,id,cp+d.collectionId));
  const results=await e.DB.batch(batch);return {results:d.ids.map((id,i)=>({id,ok:!!results[i].meta?.changes}))};
 }
 throw x.error('Not found.',404);
}
