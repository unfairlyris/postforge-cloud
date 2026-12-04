// Derived only from validated local snapshots. No provider/network calls.
const defs={views:['count','Penayangan menurut definisi YouTube',true],estimatedMinutesWatched:['minutes','Estimasi menit ditonton dari YouTube',true],averageViewDuration:['seconds','Rata-rata durasi tonton per hari',false],averageViewPercentage:['percent','Rata-rata persentase tonton per hari',false],subscribersGained:['count','Subscriber yang diperoleh',true]};
const metricKeys=Object.keys(defs);
const dayMs=86400000;
const stamp=d=>new Date(d).toISOString().slice(0,10);
const date=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&stamp(Date.parse(d+'T00:00:00Z'))===d?Date.parse(d+'T00:00:00Z'):null;
const numeric=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
const integer=v=>typeof v==='string'&&/^\d{1,24}$/.test(v)?v:null;
export function dailySeries(s){
 const d=s?.data,a=date(s?.startDate),b=date(s?.endDate);
 if(s?.platform!=='youtube'||!['channel','video'].includes(s.scope)||d?.source!=='youtube_analytics'||d.timezone!=='America/Los_Angeles'||a===null||b===null||b<a)return null;
 const days=(b-a)/dayMs+1;
 if(![7,30,90].includes(days)||!Array.isArray(d.columns)||JSON.stringify(d.columns)!==JSON.stringify(['day',...metricKeys])||!Array.isArray(d.rows)||d.rows.length!==days)return null;
 if(d.rows.some((r,i)=>!Array.isArray(r)||r.length!==d.columns.length||r[0]!==stamp(a+i*dayMs)||r.slice(1).some(v=>v!==null&&!numeric(v))))return null;
 return {days,timezone:d.timezone,metrics:metricKeys.map((id,i)=>{
  const [unit,definition,additive]=defs[id],values=d.rows.map(r=>r[i+1]),coverage=values.filter(numeric).length;
  const sum=additive&&coverage?values.reduce((total,v)=>total+(v??0),0):null;
  return {id,unit,definition,additive,coverage,days,observedTotal:Number.isFinite(sum)?sum:null,complete:coverage===days};
 })};
}
export function precedingWindow(s){
 const v=dailySeries(s);if(!v)return null;
 const start=date(s.startDate);return {startDate:stamp(start-v.days*dayMs),endDate:stamp(start-dayMs)};
}
export function comparePeriods(current,prior){
 const a=dailySeries(current),b=dailySeries(prior),window=precedingWindow(current);
 const match=!!(a&&b&&window&&current.channelId&&current.platform===prior.platform&&current.accountId===prior.accountId&&current.channelId===prior.channelId&&current.scope===prior.scope&&current.remoteId===prior.remoteId&&current.data.source===prior.data.source&&a.timezone===b.timezone&&a.days===b.days&&prior.startDate===window.startDate&&prior.endDate===window.endDate);
 if(!match)return {status:'unavailable',reason:'Tidak ada snapshot periode sebelumnya yang identik dalam cakupan, sumber, akun, dan scope.',window};
 const metrics=a.metrics.map((m,i)=>{
  const p=b.metrics[i],ok=m.additive&&m.complete&&p.complete&&Number.isFinite(m.observedTotal)&&Number.isFinite(p.observedTotal),delta=ok?m.observedTotal-p.observedTotal:null,percent=ok&&p.observedTotal!==0?delta/p.observedTotal*100:null;
  return {id:m.id,unit:m.unit,currentCoverage:m.coverage,priorCoverage:p.coverage,days:m.days,current:ok?m.observedTotal:null,prior:ok?p.observedTotal:null,delta:Number.isFinite(delta)?delta:null,percent:Number.isFinite(percent)?percent:null,reason:ok?(p.observedTotal===0?'baseline_zero':null):!m.additive?'non_additive':'incomplete_coverage'};
 });
 return {status:metrics.some(m=>m.delta!==null)?'available':'unavailable',window,priorFetchedAt:prior.fetchedAt,metrics,reason:metrics.some(m=>m.delta!==null)?null:'Cakupan lengkap untuk metric aditif belum tersedia.'};
}
export function rankKnownClips(s,known){
 const d=s?.data;if(s?.platform!=='youtube'||s.scope!=='lifetime'||d?.source!=='youtube_data_api'||!Array.isArray(d.videos)||d.videos.length>50||!Array.isArray(known))return null;
 const eligible=new Map(known.map(v=>[v.remote_id,v.post_id])),seen=new Set(),rows=[];
 for(const v of d.videos){if(!v||v.status!=='available'||!eligible.has(v.id)||eligible.get(v.id)!==v.postId||seen.has(v.id)||integer(v.views)===null)continue;seen.add(v.id);rows.push({id:v.id,postId:v.postId,title:typeof v.title==='string'?v.title.slice(0,150):null,views:v.views})}
 rows.sort((a,b)=>{const x=BigInt(a.views),y=BigInt(b.views);return x>y?-1:x<y?1:a.id.localeCompare(b.id)});
 return {metric:'views',unit:'count',aggregation:'lifetime',sampleSize:d.videos.length,rankedSize:rows.length,knownLimit:50,rows:rows.slice(0,5)};
}
// Quote every cell, escape formula triggers even behind whitespace/control chars.
export function csvCell(v){
 let s=v==null?'':String(v);
 if(/^[\s\u0000-\u001f\u007f]*[=+\-@]|^[\t\r\n]/u.test(s))s="'"+s;
 return '"'+s.replaceAll('"','""')+'"';
}
export function snapshotCsv(s){
 if(s?.platform!=='youtube'||s.state!=='ready')return null;
 const data=s.data,series=dailySeries(s),rows=[],add=(kind,day,remote,post,metric,unit,value,coverage,days,title='')=>rows.push([s.platform,s.accountId,s.channelId,s.scope,s.id,data.source,data.timezone||'',s.startDate,s.endDate,s.fetchedAt,data.status,kind,day,remote,post,metric,unit,value,value==null?'missing':'available',coverage,days,title]);
 if(series){
  for(const row of data.rows)for(let i=0;i<series.metrics.length;i++){const m=series.metrics[i];add('daily',row[0],s.remoteId,'',m.id,m.unit,row[i+1],m.coverage,m.days)}
 }else if(s.scope==='lifetime'&&data?.source==='youtube_data_api'&&data.channel&&Array.isArray(data.videos)&&data.videos.length<=50){
  for(const id of ['views','subscribers'])add('channel','','','',id,'count',integer(data.channel[id]),'','',data.channel.title||'');
  for(const v of data.videos)for(const id of ['views','likes','comments'])add('video','',v.id,v.postId,id,'count',v.status==='available'?integer(v[id]):null,'','',v.title||'');
 }else return null;
 const header=['platform','account_id','provider_identity','scope','snapshot_id','source','timezone','period_start','period_end','fetched_at_unix','report_status','row_kind','day','remote_id','post_id','metric','unit','value','value_status','covered_days','period_days','title'];
 return [header,...rows].map(r=>r.map(csvCell).join(',')).join('\r\n')+'\r\n';
}

const socialDefs={
 facebook:{source:'facebook_video_insights',metric:'fb_reels_total_plays',definitions:{blue_reels_play_count:'Pemutaran awal Reel (definisi Facebook)',fb_reels_total_plays:'Total pemutaran Reel termasuk replay (definisi Facebook)'}},
 tiktok:{source:'tiktok_display_api',metric:'view_count',definitions:{view_count:'Jumlah views menurut TikTok',like_count:'Jumlah likes',comment_count:'Jumlah komentar',share_count:'Jumlah shares'}}
};
export function socialMetricInfo(platform){const d=socialDefs[platform];return d?Object.entries(d.definitions).map(([id,definition])=>({id,unit:'count',definition})):[]}
export function rankSocialClips(s,latest,known){
 const def=socialDefs[s?.platform];if(!def||!s.accountId||s.channelId!==s.accountId||s.scope!=='video'||!Array.isArray(latest)||latest.length>50||!Array.isArray(known)||known.length>50)return null;
 const eligible=new Map(known.map(v=>[v.post_id,v])),seen=new Set(),rows=[];
 let sampleSize=0,unavailable=0,unverified=0;
 for(const candidate of latest){
  if(!candidate||candidate.platform!==s.platform||candidate.accountId!==s.accountId||candidate.channelId!==s.channelId||candidate.scope!=='video'||candidate.startDate!==''||candidate.endDate!==''||candidate.state!=='ready'||typeof candidate.remoteId!=='string'||!/^\d{1,32}$/.test(candidate.remoteId)||!Number.isSafeInteger(candidate.fetchedAt)||seen.has(candidate.remoteId))continue;
  seen.add(candidate.remoteId);const d=candidate.data,k=eligible.get(d?.postId);
  if(!k||(s.platform==='facebook'?k.remote_id!==candidate.remoteId:!k.receiptFingerprint||d.receiptFingerprint!==k.receiptFingerprint)){unverified++;continue}
  if(d.source!==def.source||d.aggregation!=='lifetime'||!['complete','partial','unavailable'].includes(d.status)||!Array.isArray(d.metrics)||d.metrics.length>Object.keys(def.definitions).length||new Set(d.metrics.map(m=>m?.id)).size!==d.metrics.length||d.metrics.some(m=>!m||!Object.hasOwn(def.definitions,m.id)||m.unit!=='count'||m.value!==null&&integer(m.value)===null)){unverified++;continue}
  sampleSize++;const value=integer(d.metrics.find(m=>m.id===def.metric)?.value);
  if(value===null){unavailable++;continue}
  rows.push({id:candidate.remoteId,postId:d.postId,title:typeof k.title==='string'?k.title.slice(0,150):null,value,fetchedAt:candidate.fetchedAt});
 }
 rows.sort((a,b)=>{const x=BigInt(a.value),y=BigInt(b.value);return x>y?-1:x<y?1:a.id.localeCompare(b.id)});
 return {source:def.source,metric:def.metric,unit:'count',aggregation:'lifetime',sampleSize,rankedSize:rows.length,unavailable,unverified,knownLimit:50,observations:'latest_retained_per_video',rows:rows.slice(0,5)};
}
