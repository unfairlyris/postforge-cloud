// Cloud workspaces are scratch documents, never publishing jobs.
const prefix='studio:cloud-draft:';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const platforms=['youtube','instagram','facebook','tiktok'];
function str(v,max,x){if(typeof v!=='string'||v.length>max)throw x.error('Draft field invalid or too long.');return v}
function snapshot(v,x){
 if(!v||typeof v!=='object'||Array.isArray(v)||v.id)throw x.error('Workspace invalid.');
 const mediaId=str(v.mediaId||'',80,x),accountId=str(v.accountId||'legacy',80,x);
 if((mediaId&&!valid(mediaId))||!valid(accountId)||!Array.isArray(v.platforms)||v.platforms.length>4||new Set(v.platforms).size!==v.platforms.length||v.platforms.some(p=>!platforms.includes(p)))throw x.error('Draft target invalid.');
 if(!['private','unlisted','public'].includes(v.privacy)||!['draft','now','schedule'].includes(v.mode))throw x.error('Draft mode invalid.');
 const scheduled=str(v.scheduled||'',40,x),overrides={};
 for(const p of platforms){const o=v.overrides?.[p]||{};if(typeof o!=='object'||Array.isArray(o))throw x.error('Override invalid.');const privacy=str(o.privacy??'',12,x),scheduled=str(o.scheduled??'',40,x);if(privacy&&!['private','unlisted','public'].includes(privacy))throw x.error('Privasi override invalid.');overrides[p]={title:str(o.title||'',100,x),caption:str(o.caption||'',4500,x),...(privacy?{privacy}:{}),...(scheduled?{scheduled}:{})}}
 let edit={};
 if(v.postId!==undefined){
  const b=v.base;
  if(!valid(v.postId)||!mediaId||v.platforms.length!==1||!b||!['draft','scheduled','manual'].includes(b.state)||!['private','unlisted','public'].includes(b.privacy)||!Number.isSafeInteger(b.due)||!Number.isSafeInteger(b.updated)||![0,1].includes(b.made_for_kids))throw x.error('Edit workspace invalid.');
  edit={postId:v.postId,base:{title:str(b.title,100,x),caption:str(b.caption,4500,x),privacy:b.privacy,due:b.due,updated:b.updated,state:b.state,made_for_kids:b.made_for_kids}};
 }
 return {...edit,mediaId,accountId,platforms:v.platforms,title:str(v.title||'',100,x),caption:str(v.caption||'',4500,x),privacy:v.privacy,mode:v.mode,scheduled,madeForKids:v.madeForKids===true,overrides};
}
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
const get=(e,x,id)=>x.one(e,'SELECT value FROM settings WHERE key=?',prefix+id);
const summary=(id,v)=>({id,revision:v.revision,updated:v.updated,title:v.snapshot.title,mediaId:v.snapshot.mediaId,platforms:v.snapshot.platforms,postId:v.snapshot.postId||null});
export async function cloudDraftRoute(req,e,x,u){
 const p=u.pathname,method=req.method;
 if(p==='/api/studio/cloud-drafts'&&method==='GET'){
  const rows=await x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:cloud-draft:%' ORDER BY CAST(json_extract(value,'$.updated') AS INTEGER) DESC,key LIMIT 100");
  return {rows:rows.flatMap(row=>{const v=parse(row.value);return v?.snapshot?[summary(row.key.slice(prefix.length),v)]:[]})};
 }
 if(p==='/api/studio/cloud-drafts/detail'&&method==='GET'){
  const id=u.searchParams.get('id');if(!valid(id))throw x.error('Draft ID invalid.');
  const v=parse((await get(e,x,id))?.value);if(!v)throw x.error('Cloud draft tidak ditemukan.',404);
  return {id,...v};
 }
 if(p==='/api/studio/cloud-drafts'&&method==='POST'){
  const d=await x.body(req);
  if(!valid(d.id)||!Number.isSafeInteger(d.revision)||d.revision<0||d.revision>=2147483647)throw x.error('Draft revision invalid.');
  const raw=await get(e,x,d.id),old=parse(raw?.value),t=x.now();
  if(d.action==='delete'){
   if(d.confirm!==true||!old||old.revision!==d.revision)throw x.error('Konflik revisi draft. Muat ulang versi cloud.',409);
   const r=await x.run(e,'DELETE FROM settings WHERE key=? AND value=?',prefix+d.id,raw.value);
   if(!r.meta?.changes)throw x.error('Konflik revisi draft.',409);return {ok:true};
  }
  if(!['save','restore'].includes(d.action))throw x.error('Tindakan draft invalid.');
  if((old?.revision||0)!==d.revision||(!old&&d.action==='restore'))throw x.error('Konflik revisi draft. Muat ulang atau simpan salinan.',409);
  let next;
  if(d.action==='restore'){
   const previous=old.history.find(v=>v.revision===d.fromRevision);if(!previous||d.confirm!==true)throw x.error('Revisi tidak tersedia.');
   next=snapshot(previous.snapshot,x);
  }else next=snapshot(d.snapshot,x);
  if(old&&(old.snapshot.postId!==next.postId||next.postId&&JSON.stringify([old.snapshot.base,old.snapshot.mediaId,old.snapshot.platforms,old.snapshot.accountId])!==JSON.stringify([next.base,next.mediaId,next.platforms,next.accountId])))throw x.error('Identitas edit workspace tidak dapat diubah.',409);
  if(next.postId&&!old){
   const p=await x.one(e,"SELECT id,media_id,platform,title,caption,privacy,due,updated,state,made_for_kids,COALESCE((SELECT value FROM settings WHERE key='studio:post-account:'||posts.id),'legacy') AS accountId FROM posts WHERE id=?",next.postId);
   if(!p||p.media_id!==next.mediaId||p.platform!==next.platforms[0]||p.accountId!==next.accountId||Object.entries(next.base).some(([k,v])=>p[k]!==v))throw x.error('Post berubah atau tidak tersedia. Buka ulang post.',409);
  }
  if(old&&JSON.stringify(old.snapshot)===JSON.stringify(next))return {id:d.id,revision:old.revision,updated:old.updated};
  const v={revision:d.revision+1,updated:t,snapshot:next,history:old?[{revision:old.revision,updated:old.updated,snapshot:old.snapshot},...old.history].slice(0,5):[]};
  // CAS on the complete previous record, so same-second writes cannot overwrite each other.
  const r=old?await x.run(e,"UPDATE settings SET value=? WHERE key=? AND value=?",JSON.stringify(v),prefix+d.id,raw.value):await x.run(e,"INSERT OR IGNORE INTO settings(key,value) SELECT ?,? WHERE (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:cloud-draft:%')<100",prefix+d.id,JSON.stringify(v));
  if(!r.meta?.changes)throw x.error('Konflik revisi atau batas 100 cloud draft tercapai.',409);
  return {id:d.id,revision:v.revision,updated:v.updated};
 }
 throw x.error('Not found.',404);
}
