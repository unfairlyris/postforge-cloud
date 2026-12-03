const zoneFormats=new Map();
function wallStamp(ms,tz){
 let fmt=zoneFormats.get(tz);if(!fmt){fmt=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});if(zoneFormats.size>=16)zoneFormats.clear();zoneFormats.set(tz,fmt)}
 const p=Object.fromEntries(fmt.formatToParts(ms).map(v=>[v.type,v.value]));return p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute+':'+p.second;
}
function wallParse(s,tz){
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s))return NaN;
 const naive=Date.parse(s+':00Z');if(!Number.isFinite(naive))return NaN;
 const candidates=new Set();
 for(let h=-36;h<=36;h+=6){const sample=naive+h*3600000,offset=Date.parse(wallStamp(sample,tz)+'Z')-sample,ms=naive-offset;if(wallStamp(ms,tz).slice(0,16)===s)candidates.add(ms)}
 return candidates.size===1?[...candidates][0]:NaN;
}
function zoneDayStart(date,tz){
 const naive=Date.parse(date+'T00:00:00Z')/1000;let lo=naive-172800,hi=naive+172800;
 while(lo<hi){const mid=Math.floor((lo+hi)/2);if(wallStamp(mid*1000,tz).slice(0,10)<date)lo=mid+1;else hi=mid}
 return lo;
}
function nextDate(date){return new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10)}
function dayBounds(due,tz){const date=wallStamp(due*1000,tz).slice(0,10);return {date,start:zoneDayStart(date,tz),end:zoneDayStart(nextDate(date),tz)}}
function zoneDays(from,to,tz){const days=[];let date=dayBounds(from,tz).date;for(let i=0;i<45;i++){const start=zoneDayStart(date,tz),end=zoneDayStart(nextDate(date),tz);if(start>=to)break;if(end>start)days.push({date,start,end});date=nextDate(date)}return days}
export {wallStamp,wallParse,zoneDayStart,nextDate,dayBounds,zoneDays};
export const timezoneExpr="COALESCE(NULLIF((SELECT json_extract(value,'$.timezone') FROM settings WHERE key='studio:prefs'),''),'Asia/Jakarta')";
export async function workspaceZone(e,x){return (await x.one(e,"SELECT "+timezoneExpr+" AS timezone")).timezone}
export async function dailyCounts(e,x,days){if(!days.length)return new Map();const sql="SELECT "+days.map((_,i)=>"SUM(CASE WHEN due>=? AND due<? THEN 1 ELSE 0 END) AS d"+i).join(",")+" FROM posts WHERE due>=? AND due<? AND state NOT IN ('draft','cancelled')";const row=await x.one(e,sql,...days.flatMap(d=>[d.start,d.end]),days[0].start,days.at(-1).end);return new Map(days.map((d,i)=>[d.date,Number(row["d"+i]||0)]))}
