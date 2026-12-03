import {policyKey,defaults} from './schedule-policy.js';
// Recurring suggestions are templates only; they never create posts.
// This slice uses explicitly fixed Asia/Jakarta (UTC+07:00), not browser timezone.
const key='studio:recurring-slots',tz='Asia/Jakarta',shift=7*3600,day=86400;
const platforms=['youtube','instagram','facebook','tiktok'];
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const dateKey=t=>new Date((t+shift)*1000).toISOString().slice(0,10);
const dayStart=t=>Math.floor((t+shift)/day)*day-shift;
const weekday=t=>new Date((t+shift)*1000).getUTCDay();
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
const dateValid=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&v>='2020-01-01'&&v<='2100-12-31'&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
function normalize(d,x){
 if(!Array.isArray(d.slots)||d.slots.length>100||!Array.isArray(d.exceptions)||d.exceptions.length>100||!d.exceptions.every(dateValid)||new Set(d.exceptions).size!==d.exceptions.length)throw x.error('Slot atau tanggal pengecualian invalid (maks. 100).');
 const ids=new Set(),positions=new Set(),slots=d.slots.map(s=>{
  if(!s||!validId(s.id)||ids.has(s.id)||!platforms.includes(s.platform)||!Number.isInteger(s.weekday)||s.weekday<0||s.weekday>6||!Number.isInteger(s.minute)||s.minute<0||s.minute>=1440||typeof s.enabled!=='boolean'||(s.platform==='youtube'&&!validId(s.accountId)))throw x.error('Slot invalid.');
  const accountId=s.platform==='youtube'?s.accountId:'manual',position=[s.platform,accountId,s.weekday,s.minute].join(':');
  if(positions.has(position))throw x.error('Slot duplikat untuk target dan waktu yang sama.');
  ids.add(s.id);positions.add(position);return {id:s.id,platform:s.platform,accountId,weekday:s.weekday,minute:s.minute,enabled:s.enabled};
 });
 return {slots,exceptions:[...d.exceptions].sort()};
}
async function config(e,x){const raw=(await x.one(e,'SELECT value FROM settings WHERE key=?',key))?.value;const v=parse(raw);return {raw,value:v||{revision:0,slots:[],exceptions:[]}}}
export async function recurringRoute(req,e,x,u){
 const p=u.pathname;
 if(p==='/api/studio/recurring'&&req.method==='GET'){const {value}=await config(e,x);return {...value,timezone:tz}}
 if(p==='/api/studio/recurring'&&req.method==='POST'){
  const d=await x.body(req);if(!Number.isSafeInteger(d.revision)||d.revision<0||d.revision>=2147483647)throw x.error('Revisi invalid.');
  const {raw,value}=await config(e,x);if(value.revision!==d.revision)throw x.error('Konfigurasi telah berubah. Muat ulang.',409);
  const next={revision:value.revision+1,...normalize(d,x)},v=JSON.stringify(next);
  const result=raw?await x.run(e,'UPDATE settings SET value=? WHERE key=? AND value=?',v,key,raw):await x.run(e,'INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)',key,v);
  if(!result.meta?.changes)throw x.error('Konflik revisi. Muat ulang.',409);return {...next,timezone:tz};
 }
 if(p==='/api/studio/recurring/next'&&req.method==='GET'){
  const platform=u.searchParams.get('platform'),accountId=platform==='youtube'?u.searchParams.get('accountId')||'legacy':'manual';
  if(!platforms.includes(platform)||!validId(accountId))throw x.error('Target invalid.');
  const {value}=await config(e,x),slots=value.slots.filter(s=>s.enabled&&s.platform===platform&&s.accountId===accountId),now=x.now(),first=dayStart(now),end=first+31*day;
  const prefs=parse((await x.one(e,"SELECT value FROM settings WHERE key='studio:prefs'"))?.value),target=Number.isInteger(prefs?.dailyTarget)&&prefs.dailyTarget>=1&&prefs.dailyTarget<=100?prefs.dailyTarget:3;
  if(!slots.length)return {slots:[],timezone:tz,dailyTarget:target,reason:'Tidak ada slot aktif untuk target ini.'};
  const policy=parse((await x.one(e,'SELECT value FROM settings WHERE key=?',policyKey))?.value)||defaults;
  const effectiveTarget=policy.enabled?Math.min(target,policy.dailyCap):target,gap=policy.enabled?Math.max(60,policy.gapMinutes*60):60;
  const [counts,occupied]=await Promise.all([
   x.all(e,"SELECT CAST((due+25200)/86400 AS INTEGER) AS d,COUNT(*) AS n FROM posts WHERE due>=? AND due<? AND state NOT IN ('draft','cancelled') GROUP BY d",first,end),
   x.all(e,"SELECT due FROM posts WHERE due>=? AND due<? AND state NOT IN ('draft','cancelled') AND platform=? AND (?!='youtube' OR COALESCE((SELECT value FROM settings WHERE key='studio:post-account:'||posts.id),'legacy')=?) LIMIT 5001",first-gap,end+gap,platform,platform,accountId)
  ]);
  if(occupied.length>5000)throw x.error('Terlalu banyak jadwal untuk saran slot.',409);
  const days=new Map(counts.map(v=>[Number(v.d),Number(v.n)])),used=occupied.map(v=>Number(v.due)),targetDays=new Map(),exceptions=new Set(value.exceptions),results=[];
  for(const due of used){const d=Math.floor((due+shift)/day);targetDays.set(d,(targetDays.get(d)||0)+1)}
  for(let i=0;i<31;i++){const t=first+i*day,date=dateKey(t),d=Math.floor((t+shift)/day);if(exceptions.has(date)||(days.get(d)||0)>=effectiveTarget||(policy.enabled&&(targetDays.get(d)||0)>=policy.accountCap))continue;
   for(const s of slots.filter(s=>s.weekday===weekday(t)).sort((a,b)=>a.minute-b.minute)){const due=t+s.minute*60;if(due<=now||used.some(v=>policy.enabled?Math.abs(v-due)<gap:Math.floor(v/60)===Math.floor(due/60)))continue;results.push({id:s.id,due,date,minute:s.minute,platform,accountId});if(results.length===10)return {slots:results,timezone:tz,dailyTarget:target,policyApplied:!!policy.enabled}}
  }
  return {slots:results,timezone:tz,dailyTarget:target,policyApplied:!!policy.enabled,reason:results.length?undefined:'Tidak ada slot tersedia dalam 31 hari.'};
 }
 throw x.error('Not found.',404);
}
