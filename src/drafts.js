import {workspaceZone} from './timezone.js';
import {scheduleGuard,localCancelGuard} from './schedule-policy.js';
// Owner and Origin are verified by the caller before invoking this route.
export async function draftRoute(req,e,{body,validateSchedule,one,run,audit,changed,id,now,error,accountOK,accountTokenKey,postAccount}){
 const d=await body(req);
 if(d.action==='cancel'){
  if(typeof d.id!=='string')throw error('Post ID invalid.');
  if(!changed(await run(e,"UPDATE posts SET state='cancelled',updated=? WHERE id=? AND state IN ('draft','scheduled','manual') AND "+localCancelGuard,now(),d.id)))throw error('Post tidak bisa dibatalkan.',409);
  await audit(e,'post_cancel',d.id);return {ok:true};
 }
 if(d.action!=='save'||!['draft','now','schedule'].includes(d.mode))throw error('Tindakan draft invalid.');
 const tz=await workspaceZone(e,{one});const t=now();if(d.mode==='schedule'&&(!Number.isSafeInteger(d.due)||d.due<=t))throw error('Jadwal harus di masa depan.');
 const v=validateSchedule({...d,due:d.mode==='schedule'?d.due:t});
 const overrides=d.overrides??{};
 if(!overrides||typeof overrides!=='object'||Array.isArray(overrides))throw error('Override platform invalid.');
 const variants={};
 for(const p of v.platforms){
  const o=Object.hasOwn(overrides,p)?overrides[p]:{};
  if(!o||typeof o!=='object'||Array.isArray(o))throw error('Override platform invalid.');
  if((o.title!==undefined&&typeof o.title!=='string')||(o.caption!==undefined&&typeof o.caption!=='string'))throw error('Override platform invalid.');
  if(o.privacy!==undefined&&!['private','unlisted','public'].includes(o.privacy))throw error('Privasi override invalid.');
  if(o.due!==undefined&&(d.mode!=='schedule'||!Number.isSafeInteger(o.due)||o.due<=t))throw error('Jadwal override hanya untuk mode schedule dan harus di masa depan.');
  variants[p]=validateSchedule({...d,title:o.title?.trim()?o.title:v.title,caption:o.caption?.trim()?o.caption:v.caption,privacy:o.privacy??v.privacy,due:o.due??v.due,platforms:[p]});
 }
 const next=p=>d.mode==='draft'?'draft':p==='youtube'?'scheduled':'manual';
 const target=d.accountId||'legacy';if(!accountOK(target))throw error('Akun target invalid.');if(v.platforms.includes('youtube')&&target!=='legacy'&&!await one(e,'SELECT key FROM settings WHERE key=?','studio:account:'+target))throw error('Akun tidak terdaftar.',409);if(d.mode!=='draft'&&v.platforms.includes('youtube')&&!await one(e,'SELECT key FROM oauth WHERE key=?',accountTokenKey(target)))throw error('Hubungkan akun YouTube target dahulu.',409);
 if(d.id){
  const p=await one(e,'SELECT id,media_id,platform,state,lease,title,caption,privacy,due,updated,made_for_kids FROM posts WHERE id=?',d.id);
  if(!p||!['draft','scheduled','manual'].includes(p.state)||p.lease!==0||v.platforms.length!==1||v.platforms[0]!==p.platform||d.mediaId!==p.media_id)throw error('Post tidak bisa diedit.',409);
  if(p.platform==='youtube'&&await postAccount(e,p)!==target)throw error('Target akun post tidak boleh diubah. Buat post baru setelah pembatalan.',409);
  if(p.platform==='youtube'&&(await one(e,'SELECT value FROM settings WHERE key=?','studio:preupload:'+p.id))?.value==='1')throw error('Nonaktifkan pre-upload sebelum mengedit jadwal.',409);
  if(await one(e,'SELECT value FROM settings WHERE key=?','studio:meta-target:'+p.id))throw error('Job Meta sudah memiliki target tetap. Batalkan sebelum membuat jadwal baru.',409);
  if(await one(e,'SELECT value FROM settings WHERE key=?','studio:tt-target:'+p.id))throw error('Job TikTok sudah memiliki target tetap.',409);
  const fields=['title','caption','privacy','due','updated','state','made_for_kids'];
  if(d.expected!==undefined&&(!d.expected||fields.some(k=>d.expected[k]!==p[k])))throw error('Post telah berubah. Buka ulang post sebelum menerapkan workspace.',409);
  const guard=scheduleGuard(variants[p.platform].due,p.platform,target,p.id,tz);
  const result=await run(e,"UPDATE posts SET title=?,caption=?,privacy=?,due=?,state=?,made_for_kids=?,updated=? WHERE id=? AND state=? AND title=? AND caption=? AND privacy=? AND due=? AND updated=? AND made_for_kids=? AND "+localCancelGuard+" AND EXISTS(SELECT 1 FROM media WHERE id=? AND state='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id))) AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:tt-target:'||posts.id) AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:meta-target:'||posts.id) AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:preupload:'||posts.id AND value='1') AND (platform!='youtube' OR ?='draft' OR EXISTS(SELECT 1 FROM oauth WHERE key=?))"+(d.mode==='draft'?'':" AND "+guard.sql),variants[p.platform].title,variants[p.platform].caption,variants[p.platform].privacy,variants[p.platform].due,next(p.platform),v.madeForKids?1:0,t,p.id,p.state,p.title,p.caption,p.privacy,p.due,p.updated,p.made_for_kids,p.media_id,d.mode,accountTokenKey(target),...(d.mode==='draft'?[]:guard.args));
  if(!changed(result))throw error('Post berubah, media tidak tersedia, atau batas jadwal workspace terlampaui.',409);
  await audit(e,'post_edited',p.id);return {ok:true};
 }
 if(typeof d.mediaId!=='string'||!await one(e,"SELECT id FROM media WHERE id=? AND state='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id))",d.mediaId))throw error('Approve video dahulu.',409);
 const existing=await e.DB.prepare("SELECT platform FROM posts WHERE media_id=? AND state!='cancelled'").bind(d.mediaId).all();
 if(existing.results.some(x=>v.platforms.includes(x.platform)))throw error('Platform ini sudah ada dalam antrean video.',409);
 const stmts=v.platforms.flatMap(p=>{const postId=id(),guard=scheduleGuard(variants[p].due,p,target,'',tz);const insert=e.DB.prepare("INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated,made_for_kids) VALUES(?,(SELECT id FROM media WHERE id=? AND state='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id)) AND (?!='youtube' OR ?='draft' OR EXISTS(SELECT 1 FROM oauth WHERE key=?))"+(d.mode==='draft'?'':" AND "+guard.sql)+"),?,?,?,?,?,?,?,?)").bind(postId,d.mediaId,p,d.mode,accountTokenKey(target),...(d.mode==='draft'?[]:guard.args),p,variants[p].title,variants[p].caption,variants[p].privacy,variants[p].due,next(p),t,v.madeForKids?1:0);return p==='youtube'&&target!=='legacy'?[insert,e.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?)").bind('studio:post-account:'+postId,target)]:[insert]});
 try{await e.DB.batch(stmts);}catch{throw error('Gagal menyimpan post; periksa duplikat, batas jadwal workspace, atau database.',409);}
 await audit(e,'post_'+d.mode,d.mediaId);return {ok:true};
}
