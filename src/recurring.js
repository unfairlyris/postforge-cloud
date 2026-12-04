import {workspaceZone,wallStamp,wallParse,dayBounds,zoneDays,zoneDayStart,dailyCounts,nextDate} from './timezone.js';
import {policyKey,defaults,targetExpr} from './schedule-policy.js';
// Recurring suggestions are templates only; they never create posts.
// Workspace IANA timezone; ambiguous/nonexistent recurring wall times are skipped.
const key='studio:recurring-slots';
const platforms=['youtube','instagram','facebook','tiktok'];
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const weekday=date=>new Date(date+'T00:00:00Z').getUTCDay();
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
 const p=u.pathname,tz=await workspaceZone(e,x);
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
  return nextRecurringSlots(e,x,platform,accountId,tz);
 }
 throw x.error('Not found.',404);
}

export async function nextRecurringSlots(e,x,platform,accountId,tz=null){
 tz??=await workspaceZone(e,x);
  if(!platforms.includes(platform)||!validId(accountId))throw x.error('Target invalid.');
  const {value}=await config(e,x),slots=value.slots.filter(s=>s.enabled&&s.platform===platform&&s.accountId===accountId),now=x.now(),first=dayBounds(now,tz).start;let endDate=dayBounds(now,tz).date;for(let i=0;i<31;i++)endDate=nextDate(endDate);const end=zoneDayStart(endDate,tz),period=zoneDays(first,end,tz);
  const prefs=parse((await x.one(e,"SELECT value FROM settings WHERE key='studio:prefs'"))?.value),target=Number.isInteger(prefs?.dailyTarget)&&prefs.dailyTarget>=1&&prefs.dailyTarget<=100?prefs.dailyTarget:3;
  if(!slots.length)return {slots:[],timezone:tz,dailyTarget:target,reason:'Tidak ada slot aktif untuk target ini.'};
  const policy=parse((await x.one(e,'SELECT value FROM settings WHERE key=?',policyKey))?.value)||defaults;
  const effectiveTarget=policy.enabled?Math.min(target,policy.dailyCap):target,gap=policy.enabled?Math.max(60,policy.gapMinutes*60):60;
  const [counts,occupied]=await Promise.all([
   dailyCounts(e,x,period),
   x.all(e,"SELECT due FROM posts WHERE due>=? AND due<? AND state NOT IN ('draft','cancelled') AND platform=? AND "+targetExpr('posts')+"=? LIMIT 5001",first-gap,end+gap,platform,accountId)
  ]);
  if(occupied.length>5000)throw x.error('Terlalu banyak jadwal untuk saran slot.',409);
  const days=counts,used=occupied.map(v=>Number(v.due)),targetDays=new Map(),exceptions=new Set(value.exceptions),results=[];
  for(const due of used){const d=wallStamp(due*1000,tz).slice(0,10);targetDays.set(d,(targetDays.get(d)||0)+1)}
  for(const {date} of period){const d=date;if(exceptions.has(date)||(days.get(d)||0)>=effectiveTarget||(policy.enabled&&(targetDays.get(d)||0)>=policy.accountCap))continue;
   for(const s of slots.filter(s=>s.weekday===weekday(date)).sort((a,b)=>a.minute-b.minute)){const due=wallParse(date+'T'+String(Math.floor(s.minute/60)).padStart(2,'0')+':'+String(s.minute%60).padStart(2,'0'),tz)/1000;if(!Number.isFinite(due)||due<=now||used.some(v=>policy.enabled?Math.abs(v-due)<gap:Math.floor(v/60)===Math.floor(due/60)))continue;results.push({id:s.id,due,date,minute:s.minute,platform,accountId});if(results.length===10)return {slots:results,timezone:tz,dailyTarget:target,policyApplied:!!policy.enabled}}
  }
  return {slots:results,timezone:tz,dailyTarget:target,policyApplied:!!policy.enabled,reason:results.length?undefined:'Tidak ada slot tersedia dalam 31 hari.'};
}
