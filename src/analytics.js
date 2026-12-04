// Explicit owner refresh only. Source-specific metrics; no revenue or inferred publication.
import {wallStamp} from './timezone.js';
import {metaSnapshot} from './meta.js';
import {tiktokSnapshot} from './tiktok.js';
const retention=30*86400,cacheTTL=900,capacity=2000,dayCap=60;
const metrics=['views','estimatedMinutesWatched','averageViewDuration','averageViewPercentage','subscribersGained'];
const metricInfo=[{id:'views',unit:'count'},{id:'estimatedMinutesWatched',unit:'minutes'},{id:'averageViewDuration',unit:'seconds'},{id:'averageViewPercentage',unit:'percent'},{id:'subscribersGained',unit:'count'}];
const zone='America/Los_Angeles';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
const text=(v,n)=>typeof v==='string'?v.slice(0,n):null;
const count=v=>typeof v==='string'&&/^\d{1,24}$/.test(v)?v:typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?String(v):null;
const number=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
const oauthKey=a=>a==='legacy'?'youtube':'youtube:'+a;
const accountExpr="COALESCE((SELECT value FROM settings WHERE key='studio:post-account:'||posts.id),'legacy')";
const ready=async(e,x)=>!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='table' AND name='analytics_snapshots'");
const multiReady=async(e,x)=>!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='index' AND name='analytics_platform_lookup'");
const platforms=['youtube','instagram','facebook','tiktok'];
function requirePlatform(platform,x){
 if(!platforms.includes(platform))throw x.error('Platform analytics invalid.');
 if(platform!=='youtube')throw x.error('Analytics platform belum tersedia. Periksa capability dan scope.',503);
}
async function capabilities(e,x,accounts){
 const [meta,tt]=await Promise.all([metaSnapshot(e,x),tiktokSnapshot(e,x)]);
 return [
  {id:'youtube',status:'supported',accounts,requiredScopes:['youtube.readonly','yt-analytics.readonly'],scopesVerified:false},
  ...['instagram','facebook'].map(id=>({id,status:'not_implemented',configured:meta.configured,accounts:meta.accounts.filter(a=>a.platform===id).map(a=>({accountId:a.id,title:a.title,connected:a.connected,target:a.target})),requiredScopes:id==='instagram'?['instagram_manage_insights','instagram_basic','pages_read_engagement']:['read_insights','pages_read_engagement'],scopesVerified:false,reason:id==='instagram'?'Scope Insights dan identitas media belum terverifikasi.':'Scope Insights, tugas ANALYZE dan identitas video belum terverifikasi.'})),
  {id:'tiktok',status:'not_implemented',configured:tt.configured,accounts:tt.accounts.map(a=>({accountId:a.id,title:a.title,connected:a.connected})),requiredScopes:['video.list'],scopesVerified:false,reason:'Login Inbox tidak meminta video.list; publish ID bukan ID video publik.'}
 ];
}
export async function cleanupAnalytics(e,x){
 if(!await ready(e,x))return;
 await x.run(e,"DELETE FROM analytics_snapshots WHERE id IN (SELECT id FROM analytics_snapshots WHERE created<=? ORDER BY created LIMIT 100)",x.now()-retention);
}
function dates(t,days){const today=wallStamp(t*1000,zone).slice(0,10),end=Date.parse(today+'T00:00:00Z')-86400000;return {start:new Date(end-(days-1)*86400000).toISOString().slice(0,10),end:new Date(end).toISOString().slice(0,10)}}
function selection(d,t,x){
 const accountId=d.accountId??'legacy',scope=d.scope??'channel';
 if(!valid(accountId)||!['lifetime','channel','video'].includes(scope))throw x.error('Akun/scope invalid.');
 const remoteId=scope==='video'?d.remoteId:'';
 if(scope==='video'&&!valid(remoteId))throw x.error('Video ID invalid.');
 const days=d.days??30;if(scope!=='lifetime'&&![7,30,90].includes(days))throw x.error('Periode invalid.');
 const range=scope==='lifetime'?{start:'',end:''}:dates(t,days);
 return {accountId,scope,remoteId,days,...range};
}
async function targets(e,x,a){return (await x.all(e,"SELECT remote_id,MIN(id) AS post_id,MAX(updated) AS updated FROM posts WHERE platform='youtube' AND remote_id IS NOT NULL AND "+accountExpr+"=? GROUP BY remote_id ORDER BY updated DESC,remote_id LIMIT 50",a)).filter(r=>valid(r.remote_id))}
function publicSnapshot(r){return {id:r.id,platform:r.platform,accountId:r.account_id,channelId:r.channel_id,scope:r.scope,remoteId:r.remote_id,startDate:r.start_date,endDate:r.end_date,created:r.created,fetchedAt:r.fetched_at,state:r.state,reason:r.reason,data:r.data_json?parse(r.data_json):null}}
async function api(e,x,token,url,controller){
 const r=await(e.PF_FETCH||fetch)(url,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:controller.signal});
 if(!r.ok){try{await r.body?.cancel()}catch{}throw x.error('YouTube API ('+r.status+'). Periksa scope, quota dan akun.',502)}
 const reader=r.body?.getReader();if(!reader)throw x.error('Response kosong.',502);
 let size=0,s='',decoder=new TextDecoder();
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>524288){await reader.cancel();throw x.error('Response terlalu besar.',502)}s+=decoder.decode(value,{stream:true})}s+=decoder.decode();const v=parse(s);if(!v||typeof v!=='object')throw x.error('Response invalid.',502);return v}finally{reader.releaseLock()}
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
 if(method==='GET')requirePlatform(u.searchParams.get('platform')??'youtube',x);
 if(!await ready(e,x))throw x.error('Migration Analytics 0008 belum diterapkan.',503);
 if(method==='GET'&&p==='/api/studio/analytics/history'){
  const a=u.searchParams.get('accountId')||'legacy',offset=Number(u.searchParams.get('offset')||0);
  if(!valid(a)||!Number.isSafeInteger(offset)||offset<0||offset>=capacity||offset%20!==0)throw x.error('Filter invalid.');
  if(!await x.one(e,'SELECT key FROM oauth WHERE key=?',oauthKey(a)))return {rows:[],offset,hasMore:false,connected:false};
  const rows=await x.all(e,"SELECT id,platform,account_id,channel_id,scope,remote_id,start_date,end_date,created,fetched_at,state,reason,NULL AS data_json FROM analytics_snapshots WHERE platform='youtube' AND account_id=? AND created>? AND COALESCE(reason,'')!='disconnected' ORDER BY created DESC,id DESC LIMIT 21 OFFSET ?",a,t-retention,offset);
  return {rows:rows.slice(0,20).map(publicSnapshot),offset,hasMore:rows.length>20,connected:true};
 }
 if(method==='GET'&&p==='/api/studio/analytics/detail'){
  const id=u.searchParams.get('id');if(!valid(id))throw x.error('ID invalid.');
  const row=await x.one(e,"SELECT * FROM analytics_snapshots WHERE id=? AND platform='youtube' AND created>? AND COALESCE(reason,'')!='disconnected' AND EXISTS(SELECT 1 FROM oauth WHERE key=CASE WHEN analytics_snapshots.account_id='legacy' THEN 'youtube' ELSE 'youtube:'||analytics_snapshots.account_id END)",id,t-retention);
  if(!row)throw x.error('Snapshot tidak tersedia.',404);return publicSnapshot(row);
 }
 if(method==='GET'&&p==='/api/studio/analytics/videos'){
  const a=u.searchParams.get('accountId')||'legacy';if(!valid(a))throw x.error('Akun invalid.');
  return {rows:await x.one(e,'SELECT key FROM oauth WHERE key=?',oauthKey(a))?await targets(e,x,a):[]};
 }
 if(method!=='POST'||!['/api/studio/analytics','/api/studio/youtube'].includes(p))throw x.error('Not found.',404);
 const d=await x.body(req);requirePlatform(d.platform??'youtube',x);
 const s=selection(p==='/api/studio/youtube'?{...d,scope:'lifetime'}:d,t,x);
 if(d.confirm!==true)throw x.error('Konfirmasi refresh YouTube wajib.');
 if(s.scope!=='lifetime'&&e.ENABLE_YOUTUBE_ANALYTICS!=='1')throw x.error('Analytics API/scope belum diaktifkan.',503);
 const key=oauthKey(s.accountId),oauth=await x.one(e,'SELECT value FROM oauth WHERE key=?',key);
 if(!oauth)throw x.error('Akun tidak terhubung.',409);
 const local=await targets(e,x,s.accountId);
 if(s.scope==='video'&&!local.some(r=>r.remote_id===s.remoteId))throw x.error('Video bukan target akun terdaftar atau di luar 50 terbaru.',409);
 const prior=await x.one(e,"SELECT * FROM analytics_snapshots WHERE platform='youtube' AND account_id=? AND scope=? AND remote_id=? AND start_date=? AND end_date=? AND state='ready' AND created>? AND fetched_at>? ORDER BY fetched_at DESC,id DESC LIMIT 1",s.accountId,s.scope,s.remoteId,s.start,s.end,t-retention,t-cacheTTL);
 if(prior)return {...publicSnapshot(prior),cached:true};
 await cleanupAnalytics(e,x);
 const id=x.id(),claim=await x.run(e,"INSERT INTO analytics_snapshots(id,platform,account_id,scope,remote_id,start_date,end_date,created,state) SELECT ?,'youtube',?,?,?,?,?,?,'reserved' WHERE EXISTS(SELECT 1 FROM oauth WHERE key=? AND value=?) AND (SELECT COUNT(*) FROM analytics_snapshots)<2000 AND (SELECT COUNT(*) FROM analytics_snapshots WHERE created>?)<60 AND NOT EXISTS(SELECT 1 FROM analytics_snapshots WHERE platform='youtube' AND account_id=? AND created>?)",id,s.accountId,s.scope,s.remoteId,s.start,s.end,t,key,oauth.value,t-86400,s.accountId,t-60);
 if(!claim.meta?.changes)throw x.error('Refresh dibatasi (60 detik per akun, 60/24 jam workspace) atau kapasitas penuh.',429);
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
 try{
  const timedEnv={...e,PF_FETCH:(url,opts={})=>(e.PF_FETCH||fetch)(url,{...opts,signal:controller.signal})};
  const {token,account}=await x.accountAccess(timedEnv,s.accountId,true);
  if(!valid(account?.id)||!token)throw x.error('Identitas akun invalid.',502);
  if((await x.one(e,'SELECT value FROM oauth WHERE key=?',key))?.value!==oauth.value)throw x.error('Koneksi berubah; ulangi refresh.',409);
  const get=url=>api(e,x,token,url,controller),base='https://www.googleapis.com/youtube/v3/';
  let data;
  if(s.scope==='lifetime'){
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
  return {...publicSnapshot(await x.one(e,'SELECT * FROM analytics_snapshots WHERE id=?',id)),cached:false};
 }catch(err){await x.run(e,"UPDATE analytics_snapshots SET state='failed',reason=? WHERE id=? AND state='reserved'",controller.signal.aborted?'timeout':'refresh_failed',id);throw x.error(controller.signal.aborted?'YouTube refresh timeout.':err?.status===409?'Identitas/koneksi berubah. Periksa akun.':'Refresh YouTube gagal. Periksa scope, quota dan koneksi.',err?.status===409?409:502)}finally{clearTimeout(timer)}
}
