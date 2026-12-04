// Explicit owner refresh only. Source-specific metrics; no revenue or inferred publication.
import {wallStamp} from './timezone.js';
import {dailySeries,precedingWindow,comparePeriods,rankKnownClips,snapshotCsv,rankSocialClips,socialMetricInfo} from './analytics-insights.js';
import {metaSnapshot,metaConfigured,metaTargetAccess} from './meta.js';
import {tiktokSnapshot,tiktokAnalyticsAccess} from './tiktok.js';
const retention=30*86400,cacheTTL=900,capacity=2000,dayCap=60;
const metrics=['views','estimatedMinutesWatched','averageViewDuration','averageViewPercentage','subscribersGained'];
const metricInfo=[{id:'views',unit:'count'},{id:'estimatedMinutesWatched',unit:'minutes'},{id:'averageViewDuration',unit:'seconds'},{id:'averageViewPercentage',unit:'percent'},{id:'subscribersGained',unit:'count'}];
const zone='America/Los_Angeles';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
const text=(v,n)=>typeof v==='string'?v.slice(0,n):null;
const count=v=>typeof v==='string'&&/^\d{1,24}$/.test(v)?v:typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?String(v):null;
const number=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
const oauthKey=(a,p='youtube')=>p==='facebook'?'meta:facebook:'+a:p==='tiktok'?'tiktok:'+a:a==='legacy'?'youtube':'youtube:'+a;
const numeric=v=>typeof v==='string'&&/^\d{1,32}$/.test(v);
const validAccount=(a,p)=>p==='facebook'?numeric(a):p==='tiktok'?typeof a==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(a):valid(a);
const ttMetrics=['view_count','like_count','comment_count','share_count'];
const ttConfigured=e=>e.ENABLE_TIKTOK_ANALYTICS==='1'&&!!(e.TIKTOK_CLIENT_KEY&&e.TIKTOK_CLIENT_SECRET);
const ttReady=async(e,x)=>await multiReady(e,x)&&!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='trigger' AND name='analytics_tiktok_reconnect'");
const fbScopes=['read_insights','pages_manage_engagement','pages_read_engagement'];
const fbMetrics=['blue_reels_play_count','fb_reels_total_plays'];
const fbConfigured=e=>e.ENABLE_FACEBOOK_ANALYTICS==='1'&&e.META_GRAPH_VERSION==='v27.0'&&metaConfigured(e);
const fbReady=async(e,x)=>await multiReady(e,x)&&!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='trigger' AND name='analytics_meta_reconnect'");
const accountExpr="COALESCE((SELECT value FROM settings WHERE key='studio:post-account:'||posts.id),'legacy')";
const ready=async(e,x)=>!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='table' AND name='analytics_snapshots'");
const multiReady=async(e,x)=>!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='index' AND name='analytics_platform_lookup'");
const platforms=['youtube','instagram','facebook','tiktok'];
async function requirePlatform(platform,e,x){
 if(!platforms.includes(platform))throw x.error('Platform analytics invalid.');
 if(platform==='youtube'||platform==='facebook'&&fbConfigured(e)&&await fbReady(e,x)||platform==='tiktok'&&ttConfigured(e)&&await ttReady(e,x))return;
 throw x.error('Analytics platform belum tersedia. Periksa capability dan scope.',503);
}
async function capabilities(e,x,accounts){
 const [meta,tt,fbSchema,ttSchema]=await Promise.all([metaSnapshot(e,x),tiktokSnapshot(e,x),fbReady(e,x),ttReady(e,x)]);
 return [
  {id:'youtube',status:'supported',accounts,requiredScopes:['youtube.readonly','yt-analytics.readonly'],scopesVerified:false},
  ...['instagram','facebook'].map(id=>({id,status:id==='facebook'&&fbSchema&&fbConfigured(e)?'supported':id==='facebook'?'disabled':'not_implemented',configured:meta.configured,accounts:meta.accounts.filter(a=>a.platform===id).map(a=>({accountId:a.id,title:a.title,connected:a.connected,target:a.target,analysisTask:a.analysisTask})),requiredScopes:id==='instagram'?['instagram_manage_insights','instagram_basic','pages_read_engagement']:fbScopes,scopesVerified:false,reason:id==='instagram'?'Instagram Insights belum tersedia: vault publishing menyimpan Page token, bukan credential Insights yang terverifikasi.':'Memerlukan migration 0010, ENABLE_FACEBOOK_ANALYTICS=1, Graph v27.0, izin dan tugas ANALYZE.'})),
  {id:'tiktok',status:ttSchema&&ttConfigured(e)?'supported':'disabled',configured:tt.configured,accounts:tt.accounts.map(a=>({accountId:a.id,title:a.title,connected:a.connected,analyticsScope:a.analyticsScope,analyticsTokenActive:a.analyticsTokenActive})),requiredScopes:['video.list','video.upload','user.info.basic'],scopesVerified:false,reason:'Memerlukan migration 0011, ENABLE_TIKTOK_ANALYTICS=1, izin video.list eksplisit dan ID video publik yang cocok dengan receipt.'}
 ];
}
export async function cleanupAnalytics(e,x){
 if(!await ready(e,x))return;
 await x.run(e,"DELETE FROM analytics_snapshots WHERE id IN (SELECT id FROM analytics_snapshots WHERE created<=? ORDER BY created LIMIT 100)",x.now()-retention);
}
function dates(t,days){const today=wallStamp(t*1000,zone).slice(0,10),end=Date.parse(today+'T00:00:00Z')-86400000;return {start:new Date(end-(days-1)*86400000).toISOString().slice(0,10),end:new Date(end).toISOString().slice(0,10)}}
function selection(d,t,x){
 if(d.platform==='tiktok'){
  if(!validAccount(d.accountId,'tiktok')||d.scope!=='video'||!numeric(d.remoteId)||!valid(d.postId))throw x.error('Pilih post lokal dan masukkan ID video publik TikTok.');
  return {platform:'tiktok',accountId:d.accountId,scope:'video',remoteId:d.remoteId,postId:d.postId,start:'',end:''};
 }
 if(d.platform==='facebook'){
  if(!numeric(d.accountId)||d.scope!=='video'||!numeric(d.remoteId))throw x.error('Pilih Page dan Reel terverifikasi.');
  return {platform:'facebook',accountId:d.accountId,scope:'video',remoteId:d.remoteId,start:'',end:''};
 }
 const accountId=d.accountId??'legacy',scope=d.scope??'channel';
 if(!valid(accountId)||!['lifetime','channel','video'].includes(scope))throw x.error('Akun/scope invalid.');
 const remoteId=scope==='video'?d.remoteId:'';
 if(scope==='video'&&!valid(remoteId))throw x.error('Video ID invalid.');
 const days=d.days??30;if(scope!=='lifetime'&&![7,30,90].includes(days))throw x.error('Periode invalid.');
 const range=scope==='lifetime'?{start:'',end:''}:dates(t,days);
 return {platform:'youtube',accountId,scope,remoteId,days,...range};
}
async function targets(e,x,a,platform='youtube'){
 if(platform==='tiktok'){
  const rows=await x.all(e,"SELECT p.id AS post_id,p.remote_id AS receipt,p.title FROM posts p JOIN settings s ON s.key='studio:tt-target:'||p.id JOIN settings ev ON ev.key='studio:remote:'||p.id WHERE p.platform='tiktok' AND p.state='published' AND s.value=? AND p.remote_id IS NOT NULL AND json_extract(CASE WHEN json_valid(ev.value) THEN ev.value ELSE '{}' END,'$.publishId')=p.remote_id AND json_extract(CASE WHEN json_valid(ev.value) THEN ev.value ELSE '{}' END,'$.accountId')=? AND json_extract(CASE WHEN json_valid(ev.value) THEN ev.value ELSE '{}' END,'$.status')='PUBLISH_COMPLETE' ORDER BY p.updated DESC,p.id LIMIT 50",a,a);
  return rows.filter(r=>valid(r.post_id)&&typeof r.receipt==='string'&&r.receipt.length>0&&r.receipt.length<=200).map(r=>({...r,remote_id:r.post_id}));
 }
 if(platform==='facebook'){
  const rows=await x.all(e,"SELECT p.remote_id,MIN(p.id) AS post_id,MAX(p.updated) AS updated FROM posts p JOIN settings s ON s.key='studio:meta-target:'||p.id JOIN settings ev ON ev.key='studio:remote:'||p.id WHERE p.platform='facebook' AND p.state='published' AND s.value=? AND p.remote_id IS NOT NULL AND json_extract(CASE WHEN json_valid(ev.value) THEN ev.value ELSE '{}' END,'$.remoteId')=p.remote_id AND json_extract(CASE WHEN json_valid(ev.value) THEN ev.value ELSE '{}' END,'$.accountId')=? AND json_extract(CASE WHEN json_valid(ev.value) THEN ev.value ELSE '{}' END,'$.state')='published' GROUP BY p.remote_id ORDER BY updated DESC,p.remote_id LIMIT 50",'facebook:'+a,a);
  return rows.filter(r=>numeric(r.remote_id));
 }
 return (await x.all(e,"SELECT remote_id,MIN(id) AS post_id,MAX(updated) AS updated FROM posts WHERE platform='youtube' AND remote_id IS NOT NULL AND "+accountExpr+"=? GROUP BY remote_id ORDER BY updated DESC,remote_id LIMIT 50",a)).filter(r=>valid(r.remote_id))}
async function receiptFingerprint(receipt){const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(receipt));return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('')}
function publicSnapshot(r,internal=false){const data=r.data_json?parse(r.data_json):null;if(data&&!internal)delete data.receiptFingerprint;return {id:r.id,platform:r.platform,accountId:r.account_id,channelId:r.channel_id,scope:r.scope,remoteId:r.remote_id,startDate:r.start_date,endDate:r.end_date,created:r.created,fetchedAt:r.fetched_at,state:r.state,reason:r.reason,data}}
async function snapshotView(e,x,row){
 const s=publicSnapshot(row);if(s.state!=='ready')return s;
 if(['facebook','tiktok'].includes(s.platform)){
  const known=await targets(e,x,s.accountId,s.platform);
  const mapped=await Promise.all(known.map(async k=>s.platform==='tiktok'?{post_id:k.post_id,title:k.title,receiptFingerprint:await receiptFingerprint(k.receipt)}:k));
  // Scope to currently known post IDs before selecting at most 50 distinct latest video snapshots.
  const candidates=known.length?await x.all(e,"WITH latest AS (SELECT *,ROW_NUMBER() OVER(PARTITION BY remote_id ORDER BY fetched_at DESC,created DESC,id DESC) AS rn FROM analytics_snapshots WHERE platform=? AND account_id=? AND channel_id=? AND scope='video' AND start_date='' AND end_date='' AND state='ready' AND fetched_at IS NOT NULL AND created>? AND json_extract(CASE WHEN json_valid(data_json) THEN data_json ELSE '{}' END,'$.postId') IN (SELECT value FROM json_each(?)) AND EXISTS(SELECT 1 FROM oauth WHERE key=?)) SELECT * FROM latest WHERE rn=1 ORDER BY fetched_at DESC,id DESC LIMIT 50",s.platform,s.accountId,s.channelId,x.now()-retention,JSON.stringify(known.map(k=>k.post_id)),oauthKey(s.accountId,s.platform)):[];
  s.insights={metricDefinitions:socialMetricInfo(s.platform),socialRank:rankSocialClips(s,candidates.map(r=>publicSnapshot(r,true)),mapped)};return s;
 }
 if(s.platform!=='youtube')return s;
 const series=dailySeries(s),window=precedingWindow(s);
 if(series&&window){
  const previous=await x.one(e,"SELECT * FROM analytics_snapshots WHERE platform=? AND account_id=? AND channel_id=? AND scope=? AND remote_id=? AND start_date=? AND end_date=? AND state='ready' AND created>? AND EXISTS(SELECT 1 FROM oauth WHERE key=?) ORDER BY fetched_at DESC,id DESC LIMIT 1",s.platform,s.accountId,s.channelId,s.scope,s.remoteId,window.startDate,window.endDate,x.now()-retention,oauthKey(s.accountId,s.platform));
  s.insights={series,comparison:comparePeriods(s,previous?publicSnapshot(previous):null)};
 }else if(s.scope==='lifetime')s.insights={topClips:rankKnownClips(s,await targets(e,x,s.accountId,s.platform))};
 return s;
}
// Bounded local-only command-center glimpse, never sum metrics across accounts/platforms.
export async function analyticsSummary(e,x){
 if(!await ready(e,x))return null;
 const facebook=fbConfigured(e)&&await fbReady(e,x),tiktok=ttConfigured(e)&&await ttReady(e,x);
 const row=await x.one(e,"SELECT id,platform,account_id,scope,remote_id,start_date,end_date,fetched_at,json_extract(CASE WHEN json_valid(data_json) THEN data_json ELSE '{}' END,'$.source') AS source,json_extract(CASE WHEN json_valid(data_json) THEN data_json ELSE '{}' END,'$.status') AS report_status FROM analytics_snapshots WHERE state='ready' AND fetched_at IS NOT NULL AND created>? AND (platform='youtube' OR (?=1 AND platform='facebook') OR (?=1 AND platform='tiktok')) AND EXISTS(SELECT 1 FROM oauth WHERE key=CASE WHEN platform='facebook' THEN 'meta:facebook:'||account_id WHEN platform='tiktok' THEN 'tiktok:'||account_id WHEN account_id='legacy' THEN 'youtube' ELSE 'youtube:'||account_id END) ORDER BY fetched_at DESC,id DESC LIMIT 1",x.now()-retention,facebook?1:0,tiktok?1:0);
 if(!row||!['youtube_analytics','youtube_data_api','facebook_video_insights','tiktok_display_api'].includes(row.source))return null;
 return {id:row.id,platform:row.platform,accountId:row.account_id,scope:row.scope,remoteId:row.remote_id,startDate:row.start_date,endDate:row.end_date,fetchedAt:row.fetched_at,source:row.source,status:row.report_status};
}
async function api(e,x,token,url,controller,body){
 const r=await(e.PF_FETCH||fetch)(url,{headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{}),redirect:'error',signal:controller.signal});
 if(!r.ok){try{await r.body?.cancel()}catch{}throw x.error('Provider API ('+r.status+'). Periksa scope, quota dan akun.',502)}
 const reader=r.body?.getReader();if(!reader)throw x.error('Response kosong.',502);
 let size=0,s='',decoder=new TextDecoder();
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>524288){await reader.cancel();throw x.error('Response terlalu besar.',502)}s+=decoder.decode(value,{stream:true})}s+=decoder.decode();const v=JSON.parse(s,(k,v,ctx)=>typeof v==='number'&&!Number.isSafeInteger(v)&&Number.isInteger(v)&&/^\d{1,24}$/.test(ctx?.source||'')?ctx.source:v);if(!v||typeof v!=='object')throw x.error('Response invalid.',502);return v}finally{reader.releaseLock()}
}
async function facebookReport(e,x,s,ctx,controller){
 const get=(path,token=ctx.token)=>api(e,x,token,'https://graph.facebook.com/v27.0/'+path,controller);
 const debug=(await get('debug_token?'+new URLSearchParams({input_token:ctx.token}),e.META_APP_ID+'|'+e.META_APP_SECRET)).data;
 if(debug?.is_valid!==true||String(debug.app_id)!==String(e.META_APP_ID)||!Array.isArray(debug.scopes)||!fbScopes.every(v=>debug.scopes.includes(v))||(debug.profile_id!=null&&debug.profile_id!==s.accountId)||[debug.expires_at,debug.data_access_expires_at].some(v=>v!=null&&(!Number.isSafeInteger(v)||v!==0&&v<=x.now())))throw x.error('Token atau izin Facebook tidak cocok.',409);
 if(debug.granular_scopes!==undefined&&(!Array.isArray(debug.granular_scopes)||debug.granular_scopes.some(v=>fbScopes.includes(v?.scope)&&v.target_ids!=null&&(!Array.isArray(v.target_ids)||!v.target_ids.map(String).includes(s.accountId)))))throw x.error('Scope tidak mencakup Page.',409);
 const me=await get('me?fields=id');if(me.id!==s.accountId)throw x.error('Page tidak cocok.',409);
 // No GET on /video_reels. Verify the individual object, fail closed if owner omitted.
 const video=await get(s.remoteId+'?fields=id,from,status');
 if(video.id!==s.remoteId||video.from?.id!==s.accountId||video.status?.publishing_phase?.publish_status!=='published')throw x.error('Kepemilikan/publikasi Reel tidak terverifikasi.',409);
 const raw=await get(s.remoteId+'/video_insights?'+new URLSearchParams({metric:fbMetrics.join(','),period:'lifetime'}));
 if(!Array.isArray(raw.data)||raw.data.length>fbMetrics.length||raw.paging?.next)throw x.error('Schema Facebook Insights invalid.',502);
 const by=new Map();
 for(const v of raw.data){
  if(!fbMetrics.includes(v?.name)||by.has(v.name)||v.period!=='lifetime'||!Array.isArray(v.values)||v.values.length>1)throw x.error('Metric Facebook invalid.',502);
  const n=v.values[0]?.value;if(n!=null&&count(n)===null)throw x.error('Nilai metric invalid.',502);by.set(v.name,count(n));
 }
 const values=fbMetrics.map(id=>({id,unit:'count',value:by.get(id)??null})),available=values.filter(v=>v.value!==null).length;
 return {source:'facebook_video_insights',aggregation:'lifetime',metrics:values,status:available===values.length?'complete':available?'partial':'unavailable'};
}
async function tiktokReport(e,x,s,ctx,receipt,controller){
 const get=async(path,body)=>{const raw=await api(e,x,ctx.token,'https://open.tiktokapis.com'+path,controller,body);if(raw.error?.code!=='ok'||!raw.data)throw x.error('TikTok API tidak tersedia atau scope ditolak.',502);return raw.data};
 const me=await get('/v2/user/info/?fields=open_id');if(me.user?.open_id!==s.accountId)throw x.error('Identitas TikTok tidak cocok.',409);
 const status=await get('/v2/post/publish/status/fetch/',{publish_id:receipt});
 const ids=status.publicaly_available_post_id;
 if(status.status!=='PUBLISH_COMPLETE'||!Array.isArray(ids)||ids.length>20||!ids.every(v=>numeric(count(v)))||!ids.map(count).includes(s.remoteId))throw x.error('ID video publik tidak cocok dengan receipt atau belum disetujui.',409);
 const raw=await get('/v2/video/query/?fields=id,'+ttMetrics.join(','),{filters:{video_ids:[s.remoteId]}});
 if(!Array.isArray(raw.videos)||raw.videos.length!==1||raw.videos[0]?.id!==s.remoteId)throw x.error('Video tidak terverifikasi milik akun TikTok.',409);
 const values=ttMetrics.map(id=>{const n=raw.videos[0][id];if(n!=null&&count(n)===null)throw x.error('Metric TikTok invalid.',502);return {id,unit:'count',value:count(n)}});
 const available=values.filter(v=>v.value!==null).length;
 return {source:'tiktok_display_api',aggregation:'lifetime',postId:s.postId,metrics:values,status:available===values.length?'complete':available?'partial':'unavailable'};
}
function dailyReport(raw,s,x){
 const columns=['day',...metrics],headers=raw.columnHeaders;
 if(!Array.isArray(headers)||headers.length!==columns.length||headers.some((h,i)=>h.name!==columns[i])||(!Array.isArray(raw.rows)&&raw.rows!==undefined))throw x.error('Schema report tidak cocok.',502);
 const rows=raw.rows||[],map=new Map();
 if(rows.length>s.days)throw x.error('Report melebihi periode.',502);
 for(const r of rows){if(!Array.isArray(r)||r.length!==columns.length||typeof r[0]!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(r[0])||r[0]<s.start||r[0]>s.end||map.has(r[0])||r.slice(1).some(v=>v!==null&&number(v)===null))throw x.error('Baris report invalid.',502);map.set(r[0],r)}
 const aligned=[];for(let t=Date.parse(s.start+'T00:00:00Z');t<=Date.parse(s.end+'T00:00:00Z');t+=86400000){const day=new Date(t).toISOString().slice(0,10);aligned.push(map.get(day)||[day,...metrics.map(()=>null)])}
 return {source:'youtube_analytics',timezone:zone,columns,metrics:metricInfo,rows:aligned,returnedDays:rows.length,availableThrough:[...map.keys()].sort().at(-1)||null,status:rows.length===s.days?'complete':rows.length?'partial':'unavailable'};
}
export async function analyticsRoute(req,e,x,u){
 const p=u.pathname,method=req.method,t=x.now();
 if(method==='GET'&&p==='/api/studio/analytics'){
  const enabled=e.ENABLE_YOUTUBE_ANALYTICS==='1',available=await ready(e,x),accounts=await x.accountList(e);
  return {ready:available,multiPlatformReady:await multiReady(e,x),enabled,accounts,platforms:await capabilities(e,x,accounts),retentionDays:30,cacheSeconds:cacheTTL,refreshLimit:dayCap,metrics:metricInfo};
 }
 const platform=u.searchParams.get('platform')??'youtube';
 if(method==='GET')await requirePlatform(platform,e,x);
 if(!await ready(e,x))throw x.error('Migration Analytics 0008 belum diterapkan.',503);
 if(method==='GET'&&p==='/api/studio/analytics/history'){
  const a=u.searchParams.get('accountId')||'legacy',offset=Number(u.searchParams.get('offset')||0);
  if(!validAccount(a,platform)||!Number.isSafeInteger(offset)||offset<0||offset>=capacity||offset%20!==0)throw x.error('Filter invalid.');
  if(!await x.one(e,'SELECT key FROM oauth WHERE key=?',oauthKey(a,platform)))return {rows:[],offset,hasMore:false,connected:false};
  const rows=await x.all(e,"SELECT id,platform,account_id,channel_id,scope,remote_id,start_date,end_date,created,fetched_at,state,reason,NULL AS data_json FROM analytics_snapshots WHERE platform=? AND account_id=? AND created>? AND COALESCE(reason,'')!='disconnected' ORDER BY created DESC,id DESC LIMIT 21 OFFSET ?",platform,a,t-retention,offset);
  return {rows:rows.slice(0,20).map(publicSnapshot),offset,hasMore:rows.length>20,connected:true};
 }
 if(method==='GET'&&['/api/studio/analytics/detail','/api/studio/analytics/export'].includes(p)){
  if(p.endsWith('/export')&&platform!=='youtube')throw x.error('Ekspor platform ini belum diizinkan.',403);
  const id=u.searchParams.get('id'),account=u.searchParams.get('accountId');if(!valid(id)||account!==null&&!validAccount(account,platform))throw x.error('ID/akun invalid.');
  const row=await x.one(e,"SELECT * FROM analytics_snapshots WHERE id=? AND platform=? AND (? IS NULL OR account_id=?) AND created>? AND COALESCE(reason,'')!='disconnected' AND EXISTS(SELECT 1 FROM oauth WHERE key=CASE WHEN analytics_snapshots.platform='facebook' THEN 'meta:facebook:'||analytics_snapshots.account_id WHEN analytics_snapshots.platform='tiktok' THEN 'tiktok:'||analytics_snapshots.account_id WHEN analytics_snapshots.account_id='legacy' THEN 'youtube' ELSE 'youtube:'||analytics_snapshots.account_id END)",id,platform,account,account,t-retention);
  if(!row)throw x.error('Snapshot tidak tersedia.',404);
  if(p.endsWith('/export')){const csv=snapshotCsv(publicSnapshot(row));if(csv===null)throw x.error('Snapshot tidak dapat diekspor.',409);return {csv,filename:'postforge-analytics-'+row.id+'.csv'};}
  return snapshotView(e,x,row);
 }
 if(method==='GET'&&p==='/api/studio/analytics/videos'){
  const a=u.searchParams.get('accountId')||'legacy';if(!validAccount(a,platform))throw x.error('Akun invalid.');
  const rows=await x.one(e,'SELECT key FROM oauth WHERE key=?',oauthKey(a,platform))?await targets(e,x,a,platform):[];
  return {rows:platform==='tiktok'?rows.map(({receipt,...row})=>row):rows};
 }
 if(method!=='POST'||!['/api/studio/analytics','/api/studio/youtube'].includes(p))throw x.error('Not found.',404);
 const d=await x.body(req);await requirePlatform(d.platform??'youtube',e,x);
 if(p==='/api/studio/youtube'&&(d.platform??'youtube')!=='youtube')throw x.error('Alias khusus YouTube.');
 const s=selection(p==='/api/studio/youtube'?{...d,scope:'lifetime'}:d,t,x);
 if(d.confirm!==true)throw x.error('Konfirmasi refresh wajib.');
 if(s.platform==='youtube'&&s.scope!=='lifetime'&&e.ENABLE_YOUTUBE_ANALYTICS!=='1')throw x.error('Analytics API/scope belum diaktifkan.',503);
 const key=oauthKey(s.accountId,s.platform),oauth=await x.one(e,'SELECT value FROM oauth WHERE key=?',key);
 if(!oauth)throw x.error('Akun tidak terhubung.',409);
 const local=await targets(e,x,s.accountId,s.platform);
 const ttLocal=s.platform==='tiktok'?local.find(r=>r.post_id===s.postId):null;
 if(s.scope==='video'&&!(s.platform==='tiktok'?ttLocal:local.some(r=>r.remote_id===s.remoteId)))throw x.error('Video bukan target akun terdaftar atau di luar 50 terbaru.',409);
 const fb=s.platform==='facebook'?await metaTargetAccess(e,x,'facebook:'+s.accountId):null,tt=s.platform==='tiktok'?await tiktokAnalyticsAccess(e,x,s.accountId):null;
 if(tt&&tt.credential!==oauth.value)throw x.error('Koneksi TikTok berubah.',409);
 if(fb&&(fb.credential!==oauth.value||fb.account.analysisTask!==true||fb.account.pageId!==s.accountId))throw x.error('Page/ANALYZE belum terverifikasi.',409);
 const prior=await x.one(e,"SELECT * FROM analytics_snapshots WHERE platform=? AND account_id=? AND scope=? AND remote_id=? AND start_date=? AND end_date=? AND state='ready' AND created>? AND fetched_at>? AND EXISTS(SELECT 1 FROM oauth WHERE key=? AND value=?) ORDER BY fetched_at DESC,id DESC LIMIT 1",s.platform,s.accountId,s.scope,s.remoteId,s.start,s.end,t-retention,t-cacheTTL,key,oauth.value);
 if(prior){const old=parse(prior.data_json);if(tt&&old?.postId!==s.postId)throw x.error('Snapshot video terikat ke post berbeda.',409);if(!tt||old?.receiptFingerprint===await receiptFingerprint(ttLocal.receipt))return {...await snapshotView(e,x,prior),cached:true};}
 await cleanupAnalytics(e,x);
 const id=x.id(),claim=await x.run(e,"INSERT INTO analytics_snapshots(id,platform,account_id,scope,remote_id,start_date,end_date,created,state) SELECT ?,?,?,?,?,?,?,?,'reserved' WHERE EXISTS(SELECT 1 FROM oauth WHERE key=? AND value=?) AND (SELECT COUNT(*) FROM analytics_snapshots)<2000 AND (SELECT COUNT(*) FROM analytics_snapshots WHERE created>?)<60 AND NOT EXISTS(SELECT 1 FROM analytics_snapshots WHERE platform=? AND account_id=? AND created>?)",id,s.platform,s.accountId,s.scope,s.remoteId,s.start,s.end,t,key,oauth.value,t-86400,s.platform,s.accountId,t-60);
 if(!claim.meta?.changes)throw x.error('Refresh dibatasi (60 detik per akun, 60/24 jam workspace) atau kapasitas penuh.',429);
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
 try{
  const timedEnv={...e,PF_FETCH:(url,opts={})=>(e.PF_FETCH||fetch)(url,{...opts,signal:controller.signal})};
  const {token,account}=fb||tt||await x.accountAccess(timedEnv,s.accountId,true);
  if(!validAccount(account?.id,s.platform)||!token)throw x.error('Identitas akun invalid.',502);
  if((await x.one(e,'SELECT value FROM oauth WHERE key=?',key))?.value!==oauth.value)throw x.error('Koneksi berubah; ulangi refresh.',409);
  const get=url=>api(e,x,token,url,controller),base='https://www.googleapis.com/youtube/v3/';
  let data;
  if(tt){data=await tiktokReport(e,x,s,tt,ttLocal.receipt,controller);data.receiptFingerprint=await receiptFingerprint(ttLocal.receipt);if(!(await targets(e,x,s.accountId,s.platform)).some(v=>v.post_id===s.postId&&v.receipt===ttLocal.receipt))throw x.error('Receipt berubah.',409);
  }else if(fb){data=await facebookReport(e,x,s,fb,controller);data.postId=local.find(v=>v.remote_id===s.remoteId).post_id;if(!(await targets(e,x,s.accountId,s.platform)).some(v=>v.remote_id===s.remoteId&&v.post_id===data.postId))throw x.error('Target Reel berubah.',409);
  }else if(s.scope==='lifetime'){
   const c=await get(base+'channels?part=snippet,statistics&mine=true'),channel=c.items?.length===1?c.items[0]:null;if(channel?.id!==account.id)throw x.error('Channel tidak cocok.',409);
   const ids=local.map(r=>r.remote_id),raw=ids.length?await get(base+'videos?part=snippet,statistics,status&id='+encodeURIComponent(ids.join(','))):{items:[]};
   if(!Array.isArray(raw.items)||raw.items.length>ids.length)throw x.error('Video response invalid.',502);
   const by=new Map();for(const v of raw.items){if(!ids.includes(v.id)||by.has(v.id))throw x.error('Video response tidak cocok.',502);if(v.snippet?.channelId===account.id)by.set(v.id,v)}
   data={source:'youtube_data_api',status:by.size===ids.length?'complete':'partial',channel:{id:account.id,title:text(channel.snippet?.title,150),subscribers:channel.statistics?.hiddenSubscriberCount?null:count(channel.statistics?.subscriberCount),views:count(channel.statistics?.viewCount)},videos:local.map(r=>{const v=by.get(r.remote_id);return {id:r.remote_id,postId:r.post_id,title:text(v?.snippet?.title,150),privacy:text(v?.status?.privacyStatus,30),views:count(v?.statistics?.viewCount),likes:count(v?.statistics?.likeCount),comments:count(v?.statistics?.commentCount),status:v?'available':'unavailable'}})};
  }else{
   if(s.scope==='video'){const raw=await get(base+'videos?part=snippet&id='+encodeURIComponent(s.remoteId));if(raw.items?.length!==1||raw.items[0].id!==s.remoteId||raw.items[0].snippet?.channelId!==account.id)throw x.error('Video tidak terverifikasi milik akun.',409)}
   const params=new URLSearchParams({ids:'channel==MINE',startDate:s.start,endDate:s.end,dimensions:'day',metrics:metrics.join(','),sort:'day',...(s.scope==='video'?{filters:'video=='+s.remoteId}:{})});
   data=dailyReport(await get('https://youtubeanalytics.googleapis.com/v2/reports?'+params),s,x);
  }
  const finish=await x.run(e,"UPDATE analytics_snapshots SET channel_id=?,fetched_at=?,state='ready',data_json=? WHERE id=? AND state='reserved' AND EXISTS(SELECT 1 FROM oauth WHERE key=? AND value=?)",account.id,x.now(),JSON.stringify(data),id,key,oauth.value);
  if(!finish.meta?.changes)throw x.error('Koneksi berubah selama refresh. Ambil ulang secara eksplisit.',409);
  return {...await snapshotView(e,x,await x.one(e,'SELECT * FROM analytics_snapshots WHERE id=?',id)),cached:false};
 }catch(err){await x.run(e,"UPDATE analytics_snapshots SET state='failed',reason=? WHERE id=? AND state='reserved'",controller.signal.aborted?'timeout':'refresh_failed',id);throw x.error(controller.signal.aborted?'Analytics refresh timeout.':err?.status===409?'Identitas/koneksi berubah. Periksa akun.':'Refresh analytics gagal. Periksa scope, quota dan koneksi.',err?.status===409?409:502)}finally{clearTimeout(timer)}
}
