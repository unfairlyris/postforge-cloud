// Command center uses existing owner-only studio route and D1 schema.
import {analyticsSummary} from './analytics.js';
const JOB_STATES=['scheduled','uploading','processing','review','manual'];
const parse=s=>{try{return JSON.parse(s)}catch{return null}};
const idOK=s=>typeof s==='string'&&/^[a-zA-Z0-9:_-]{1,150}$/.test(s);
const readKey='studio:notification-read';
const select="p.id,p.media_id,p.platform,p.title,p.caption,p.privacy,p.state,p.due,p.updated,p.error,p.attempts,p.next_try,p.offset,p.remote_id,p.lease,p.made_for_kids,m.name AS media_name,m.size AS media_size,(SELECT value FROM settings WHERE key='studio:remote:'||p.id) AS remoteEvidence,(SELECT value FROM settings WHERE key='studio:post-account:'||p.id) AS accountId,(SELECT value FROM settings WHERE key='studio:preupload:'||p.id) AS preupload,(SELECT value FROM settings WHERE key='studio:meta-target:'||p.id) AS metaTarget,(SELECT value FROM settings WHERE key='studio:tt-target:'||p.id) AS ttTarget";
export function buildNotifications({events,failures,workers,storage,connected,now,reads}){
 const out=[],push=(id,severity,title,detail,at,target,postId)=>out.push({id,severity,title,detail,at,target,postId,read:reads.has(id)});
 for(const p of failures)push('post:'+p.id+':'+p.updated,'error','Publikasi perlu perhatian',p.title+(p.error?' · '+p.error:''),p.updated,'jobs',p.id);
 if(!storage.enabled)push('storage:missing','warning','Storage belum terhubung','Binding R2 diperlukan untuk upload.',now,'health');
 else if(storage.limit&&storage.used/storage.limit>=.8)push('storage:high','warning','Storage hampir penuh','Penggunaan mencapai 80% atau lebih.',now,'health');
 if(!connected)push('youtube:disconnected','warning','YouTube belum terhubung','Hubungkan akun sebelum menjadwalkan YouTube.',now,'settings');
 for(const w of workers)if(now-Number(w.at)>120)push('worker:'+w.id+':'+w.at,'warning','Worker offline',w.name||w.id,w.at,'workers');
 for(const a of events){
  if(a.action==='workflow_review_requested'){const id='audit:'+a.id;out.push({id,severity:'info',title:'Workflow meminta review media',detail:a.ref||'',at:a.at,target:'content',mediaId:a.ref,read:reads.has(id)});}
  else push('audit:'+a.id,'info',a.action,a.ref||'',a.at,'health');
 }
 return out.sort((a,b)=>(a.severity==='info')-(b.severity==='info')||b.at-a.at).slice(0,80);
}
export async function commandCenter(e,x){
 const t=x.now();
 const [counts,media,upcoming24,upcoming7,upcoming,failures,done,events,workerRows,settings,oauth,used,analytics]=await Promise.all([
 x.all(e,"SELECT platform,state,COUNT(*) AS total FROM posts GROUP BY platform,state"),
 x.all(e,"SELECT state,COUNT(*) AS total FROM media GROUP BY state"),
 x.one(e,"SELECT COUNT(*) AS total FROM posts WHERE state IN ('scheduled','manual') AND due>=? AND due<?",t,t+86400),
 x.one(e,"SELECT COUNT(*) AS total FROM posts WHERE state IN ('scheduled','manual') AND due>=? AND due<?",t,t+604800),
 x.all(e,"SELECT "+select+" FROM posts p LEFT JOIN media m ON m.id=p.media_id WHERE p.state IN ('scheduled','manual') AND p.due>=? ORDER BY p.due,p.id LIMIT 10",t),
 x.all(e,"SELECT "+select+" FROM posts p LEFT JOIN media m ON m.id=p.media_id WHERE p.state='review' OR (p.error IS NOT NULL AND p.error!='' AND p.state IN ('scheduled','uploading','processing')) ORDER BY p.updated DESC,p.id LIMIT 20"),
 x.one(e,"SELECT COUNT(*) AS total FROM posts WHERE state='published' AND updated>=?",t-86400),
 x.all(e,"SELECT id,at,action,ref FROM audit ORDER BY id DESC LIMIT 40"),
 x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:worker:%' ORDER BY key LIMIT 30"),
 x.all(e,"SELECT key,value FROM settings WHERE key IN ('paused','studio:prefs','studio:notification-read')"),
 x.one(e,"SELECT key FROM oauth WHERE key='youtube' OR key LIKE 'youtube:%' LIMIT 1"),
 x.one(e,"SELECT COALESCE(SUM(size),0) AS total FROM media WHERE state!='deleted'"),
 analyticsSummary(e,x)
 ]);
 const prefs=parse(settings.find(r=>r.key==='studio:prefs')?.value)||{};
 const savedRead=parse(settings.find(r=>r.key===readKey)?.value);const read=new Set(Array.isArray(savedRead)?savedRead.filter(idOK):[]);
 const workers=workerRows.flatMap(r=>{const v=parse(r.value);return v?[{...v,id:r.key.split(':').pop()}]:[]});
 const storage={enabled:!!e.MEDIA,used:Number(used?.total||0),limit:Math.min(8000000000,Math.max(1,Number(e.MAX_STORAGE_BYTES)||1000000000))};
 const notifications=buildNotifications({events,failures,workers,storage,connected:!!oauth,now:t,reads:read});
 return {at:t,analytics,counts,media,upcoming24:Number(upcoming24?.total||0),upcoming7:Number(upcoming7?.total||0),upcoming,failures,completed24:Number(done?.total||0),dailyTarget:Number(prefs.dailyTarget)||3,workers,storage,connected:!!oauth,paused:settings.find(r=>r.key==='paused')?.value!=='0',notifications,unread:notifications.filter(n=>!n.read).length};
}
export async function centerRoute(req,e,x,u){
 if(u.pathname==='/api/studio/center'&&req.method==='GET')return commandCenter(e,x);
 if(u.pathname==='/api/studio/notifications'&&req.method==='POST'){
  const d=await x.body(req);if(!Array.isArray(d.ids)||d.ids.length<1||d.ids.length>80||!d.ids.every(idOK)||typeof d.read!=='boolean')throw x.error('Notifikasi tidak valid.');
  // Single-owner preference, bounded read set. Last concurrent tab write wins.
  const old=parse((await x.one(e,"SELECT value FROM settings WHERE key=?",readKey))?.value)||[];
  const ids=new Set(Array.isArray(old)?old.filter(idOK):[]);
  for(const id of d.ids){ids.delete(id);if(d.read)ids.add(id)}
  await x.run(e,"INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",readKey,JSON.stringify([...ids].slice(-400)));
  return {ok:true};
 }
 if(u.pathname==='/api/studio/jobs'&&req.method==='GET'){
  const page=Math.max(0,Math.min(10000,parseInt(u.searchParams.get('page')||'0',10)||0));
  const status=u.searchParams.get('status')||'all',platform=u.searchParams.get('platform')||'all';
  if(!['all',...JOB_STATES].includes(status)||!['all','youtube','tiktok','instagram','facebook'].includes(platform))throw x.error('Filter invalid.');
  const query=(u.searchParams.get('q')||'').trim().slice(0,100);
  const where="p.state IN ('scheduled','uploading','processing','review','manual') AND (?='all' OR p.state=?) AND (?='all' OR p.platform=?) AND instr(lower(p.title),lower(?))>0";
  // SQLite instr(text,'') returns 1, so empty search matches all titles.
  const args=[status,status,platform,platform,query];
  const [rows,count]=await Promise.all([x.all(e,"SELECT "+select+" FROM posts p LEFT JOIN media m ON m.id=p.media_id WHERE "+where+" ORDER BY CASE WHEN p.state='review' THEN 0 ELSE 1 END,p.due,p.id LIMIT 25 OFFSET ?",...args,page*25),x.one(e,"SELECT COUNT(*) AS total FROM posts p WHERE "+where,...args)]);
  return {page,total:Number(count?.total||0),rows};
 }
 throw x.error('Not found.',404);
}
