import {analyticsRoute} from './analytics.js';
import {webhookRoute} from './webhooks.js';
import {publicKey,keyMutation,externalRead,readQuotaReady} from './external-keys.js';
import {externalOwner,externalReady} from './external-requests.js';
import {aiRoute,aiConfigured} from './ai.js';
import {schedulePolicy} from './schedule-policy.js';
import {recurringRoute} from './recurring.js';
import {plannerRoute} from './planner.js';
import {presetRoute} from './presets.js';
import {cloudDraftRoute} from './cloud-drafts.js';
import {libraryRoute,metadataRecord,metadataLimit} from './library.js';
import {monitorRoute} from './monitor.js';
import {tiktokSnapshot} from './tiktok.js';
import {metaSnapshot} from './meta.js';
import {publishingRoute} from './publishing.js';
import {centerRoute} from './center.js';
import {bulk,runRules,backup,restore} from './operations.js';
import {backupManifest,restoreManifest} from './backup-manifest.js';
// Owner-only workspace extensions. Small bounded records use the existing settings table.
const kinds={idea:200,template:100,metadata:metadataLimit,rule:50,worker:30,key:30};
const safe=(v,n=200)=>typeof v==='string'?v.trim().slice(0,n):'';
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
const keyOK=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(v);
const prefix='studio:';
const list=async(e,x,kind)=> (await x.all(e,"SELECT key,value FROM settings WHERE key LIKE ? ORDER BY key LIMIT ?",prefix+kind+':%',kinds[kind])).map(r=>({...parse(r.value),id:r.key.split(':').pop()})).filter(r=>r.id);
const put=(e,x,k,v)=>x.run(e,"INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",k,JSON.stringify(v));
const boundedPut=(e,x,k,v,kind,id,extra='')=>x.run(e,"INSERT INTO settings(key,value) SELECT ?,? WHERE (EXISTS(SELECT 1 FROM settings WHERE key=?) OR (SELECT COUNT(*) FROM settings WHERE key LIKE ?)<?)"+(kind==='metadata'?" AND EXISTS(SELECT 1 FROM media WHERE id=? AND state!='deleted' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id)))":"")+" ON CONFLICT(key) DO UPDATE SET value=excluded.value"+extra,k,JSON.stringify(v),k,prefix+kind+':%',kinds[kind],...(kind==='metadata'?[id]:[]));
const get=async(e,x,k)=>parse((await x.one(e,"SELECT value FROM settings WHERE key=?",k))?.value);
const num=(v,low,high)=>typeof v==='number'&&Number.isFinite(v)?Math.max(low,Math.min(high,v)):null;
const metric=v=>v==null?null:String(v);
export {ruleMatches} from './operations.js';
export async function studio(req,e,x){
 const u=new URL(req.url),p=u.pathname,method=req.method;
 if(p==='/api/studio'&&method==='GET'){
  const [ideas,templates,metadata,rules,workers,keys,prefs,yt,counts,mediaCounts,account,accounts,meta,tiktok]=await Promise.all([...['idea','template','metadata','rule','worker','key'].map(k=>list(e,x,k)),get(e,x,prefix+'prefs'),get(e,x,prefix+'youtube'),x.all(e,"SELECT platform,state,COUNT(*) AS total FROM posts GROUP BY platform,state"),x.all(e,"SELECT state,COUNT(*) AS total FROM media GROUP BY state"),x.channelBinding(e),x.accountList(e),metaSnapshot(e,x),tiktokSnapshot(e,x)]);
  return {ideas,templates,metadata,rules,workers,keys:keys.map(k=>publicKey(k,x.now())),prefs:prefs||{cleanup:false,timezone:'Asia/Jakarta',dailyTarget:3},youtube:yt&&Number.isFinite(yt.at)&&yt.at>x.now()-30*86400&&accounts.find(a=>a.accountId==='legacy')?.connected?yt:null,account,accounts,meta,tiktok,counts,mediaCounts,storage:!!e.MEDIA,aiConfigured:aiConfigured(e),analyticsConfigured:e.ENABLE_YOUTUBE_ANALYTICS==='1',youtubeCaptionsConfigured:e.ENABLE_YOUTUBE_CAPTIONS==='1',externalWrites:e.ENABLE_EXTERNAL_WRITES==='1'&&await externalReady(e,x),externalReadQuota:await readQuotaReady(e,x),version:'0.7.63'};
 }
 if(p==='/api/studio/webhooks')return webhookRoute(req,e,x,u);
 if(p==='/api/studio/external-requests')return externalOwner(req,e,x,u);
 if(['/api/studio/schedule-policy','/api/studio/planner/missed','/api/studio/planner/import-preview'].includes(p))return schedulePolicy(req,e,x,u);
 if(p==='/api/studio/recurring'||p==='/api/studio/recurring/next')return recurringRoute(req,e,x,u);
 if(p==='/api/studio/planner'||p==='/api/studio/planner/backlog')return plannerRoute(req,e,x,u);
 if(p==='/api/studio/presets')return presetRoute(req,e,x,u);
 if(p==='/api/studio/cloud-drafts'||p.startsWith('/api/studio/cloud-drafts/'))return cloudDraftRoute(req,e,x,u);
 if(p==='/api/studio/library'||p.startsWith('/api/studio/library/'))return libraryRoute(req,e,x,u);
 if(['/api/studio/publishing-monitor','/api/studio/publishing-limit'].includes(p))return monitorRoute(req,e,{...x,metaSnapshot,tiktokSnapshot},u);
 if(['/api/studio/center','/api/studio/notifications','/api/studio/jobs'].includes(p))return centerRoute(req,e,x,u);
 if(['/api/studio/account/pause','/api/studio/job/preupload','/api/studio/job/history','/api/studio/job/subtitle'].includes(p))return publishingRoute(req,e,x,u);
 if(p==='/api/studio/account/verify'&&method==='POST'){const d=await x.body(req);const {account}=await x.accountAccess(e,d.accountId||'legacy',true);return account;}
 if(p==='/api/studio/ai'||p.startsWith('/api/studio/ai/'))return aiRoute(req,e,x,u);
 if(p==='/api/studio/analytics'||p.startsWith('/api/studio/analytics/')||p==='/api/studio/youtube')return analyticsRoute(req,e,x,u);
 if(p==='/api/studio/bulk'&&method==='POST')return bulk(req,e,x);
 if(p==='/api/studio/rules/run'&&method==='POST'){const d=await x.body(req);if(d.confirm!==true||!keyOK(d.id))throw x.error('Konfirmasi rule wajib.');return runRules(e,x,d.id);}
 if(p==='/api/studio/backup/v2'&&method==='GET')return backupManifest(e,x,u);
 if(p==='/api/studio/restore/preview'&&method==='POST')return restoreManifest(req,e,x);
 if(p==='/api/studio/restore/v2'&&method==='POST')return restoreManifest(req,e,x,true);
 if(p==='/api/studio/backup'&&method==='GET')return backup(e,x,Math.max(0,Math.min(10000,parseInt(u.searchParams.get('page')||'0',10)||0)));
 if(p==='/api/studio/restore'&&method==='POST')return restore(req,e,x);
 if(p==='/api/studio/history'&&method==='GET'){
  const page=Math.max(0,Math.min(10000,Number.parseInt(u.searchParams.get('page')||'0',10)||0)),limit=50;
  return {page,limit,posts:await x.all(e,"SELECT id,media_id,platform,title,caption,privacy,due,state,remote_id,offset,error,updated,attempts,next_try FROM posts ORDER BY updated DESC,id LIMIT ? OFFSET ?",limit,page*limit),media:await x.all(e,"SELECT id,name,size,state,created,source FROM media ORDER BY created DESC,id LIMIT ? OFFSET ?",limit,page*limit),audit:await x.all(e,"SELECT at,action,ref FROM audit ORDER BY id DESC LIMIT ? OFFSET ?",limit,page*limit)};
 }
 if(p!=='/api/studio' || method!=='POST')throw x.error('Not found.',404);
 const d=await x.body(req);
 if(d.kind==='prefs'){
  if(d.action!=='save'||typeof d.cleanup!=='boolean'||!Number.isInteger(d.dailyTarget)||d.dailyTarget<1||d.dailyTarget>100)throw x.error('Pengaturan tidak valid.');
  const timezone=safe(d.timezone,80);try{new Intl.DateTimeFormat('id-ID',{timeZone:timezone})}catch{throw x.error('Zona waktu tidak valid.')}
  await put(e,x,prefix+'prefs',{cleanup:d.cleanup,timezone,dailyTarget:d.dailyTarget});
  await x.run(e,"INSERT INTO settings(key,value) VALUES('cleanup',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",d.cleanup?'1':'0');
  return {ok:true};
 }
 if(d.kind==='key')return keyMutation(e,x,d);
 if(!['idea','template','metadata','rule'].includes(d.kind))throw x.error('Jenis record invalid.');
 const id=d.id||x.id();if(!keyOK(id))throw x.error('ID invalid.');const k=prefix+d.kind+':'+id;
 if(d.action==='delete'){await x.run(e,'DELETE FROM settings WHERE key=?',k);return {ok:true}}
 if(d.action!=='save')throw x.error('Tindakan invalid.');
 const old=await get(e,x,k);if(!old&&(await list(e,x,d.kind)).length>=kinds[d.kind])throw x.error('Batas record tercapai.',409);
 let v;
 if(d.kind==='idea'){v={title:safe(d.title,100),notes:safe(d.notes,4000),updated:x.now()};if(!v.title)throw x.error('Judul wajib.')}
 if(d.kind==='template'){v={title:safe(d.title,100),caption:safe(d.caption,4500),updated:x.now()};if(!v.title||!v.caption)throw x.error('Nama dan caption wajib.')}
 if(d.kind==='metadata'){if(!d.id||!await x.one(e,"SELECT id FROM media WHERE id=? AND state!='deleted'",id))throw x.error('Media tidak tersedia.',404);v=metadataRecord(d,x.now());}
 if(d.kind==='rule'){if(old?.convertedTo)throw x.error('Rule sudah dikonversi; edit workflow tujuan.',409);if(d.platform!==undefined&&!['youtube','tiktok','instagram','facebook'].includes(d.platform))throw x.error('Platform rule invalid.');v={title:safe(d.title,100),tag:safe(d.tag,80),minScore:num(d.minScore,0,100)||0,enabled:d.enabled===true,platform:['youtube','tiktok','instagram','facebook'].includes(d.platform)?d.platform:'youtube',caption:safe(d.caption,4500),updated:x.now()};if(!v.title)throw x.error('Nama rule wajib.')}
 if(d.kind==='rule'){
  const out=await boundedPut(e,x,k,v,d.kind,id," WHERE CASE WHEN json_valid(settings.value) THEN json_extract(settings.value,'$.convertedTo') IS NULL ELSE 0 END");
  if(!out.meta?.changes)throw x.error('Rule telah dikonversi atau berubah.',409);return {id,ok:true};
 }
 const out=await boundedPut(e,x,k,v,d.kind,id);if(!out.meta?.changes)throw x.error('Batas record tercapai atau media tidak tersedia.',409);return {id,ok:true};
}
export async function heartbeat(req,e,x){
 const d=await x.body(req);if(!keyOK(d.id))throw x.error('Worker ID invalid.');
 const k=prefix+'worker:'+d.id;if(!await get(e,x,k)&&(await list(e,x,'worker')).length>=kinds.worker)throw x.error('Batas worker tercapai.',409);
 const out=await boundedPut(e,x,k,{name:safe(d.name,100)||d.id,status:safe(d.status,60),job:safe(d.job,120),progress:num(d.progress,0,100),at:x.now()},'worker',d.id);if(!out.meta?.changes)throw x.error('Batas worker tercapai.',409);return {ok:true};
}
export async function external(req,e,x){return externalRead(req,e,x)}
