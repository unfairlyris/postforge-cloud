// Bounded owner-only calendar query. UTC epoch seconds; client chooses display timezone.
import {policyKey,defaults} from './schedule-policy.js';
export async function plannerRoute(req,e,x,u){
 if(req.method==='GET'&&u.pathname==='/api/studio/planner/backlog'){
  const page=Number(u.searchParams.get('page')||0),q=(u.searchParams.get('q')||'').trim().slice(0,120);
  if(!Number.isSafeInteger(page)||page<0||page>10000)throw x.error('Halaman invalid.');
  const where=" WHERE state='draft' AND instr(lower(title||' '||caption),lower(?))>0";
  const [count,rows,media]=await Promise.all([x.one(e,'SELECT COUNT(*) AS n FROM posts'+where,q),x.all(e,"SELECT id,media_id,platform,title,caption,privacy,due,state,updated,lease,made_for_kids,(SELECT value FROM settings WHERE key='studio:post-account:'||posts.id) AS accountId FROM posts"+where+' ORDER BY updated DESC,id LIMIT 24 OFFSET ?',q,page*24),x.all(e,"SELECT id,name,size,state FROM media WHERE state='approved' AND instr(lower(name),lower(?))>0 ORDER BY created DESC,id LIMIT 12",q)]);
  return {page,total:count.n,rows,media};
 }
 if(req.method!=='GET'||u.pathname!=='/api/studio/planner')throw x.error('Not found.',404);
 const from=Number(u.searchParams.get('from')),to=Number(u.searchParams.get('to')),platform=u.searchParams.get('platform')||'all',status=u.searchParams.get('status')||'all',q=(u.searchParams.get('q')||'').trim().slice(0,120);
 if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<=from||to-from>43*86400||to>4102444800)throw x.error('Rentang kalender invalid.');
 if(!['all','youtube','tiktok','instagram','facebook'].includes(platform)||!['all','scheduled','manual','uploading','processing','published','review'].includes(status))throw x.error('Filter kalender invalid.');
 const w=["due>=?","due<?","state NOT IN ('draft','cancelled')"],args=[from,to];
 if(platform!=='all'){w.push('platform=?');args.push(platform)}
 if(status!=='all'){w.push('state=?');args.push(status)}
 if(q){w.push("instr(lower(title||' '||caption),lower(?))>0");args.push(q)}
 const where=' WHERE '+w.join(' AND ');
 const start=Math.floor((from+25200)/86400)*86400-25200,end=Math.ceil((to+25200)/86400)*86400-25200;
 const [count,rows,globalCounts,policyRow]=await Promise.all([
 x.one(e,'SELECT COUNT(*) AS n FROM posts'+where,...args),
 x.all(e,"SELECT id,media_id,platform,title,caption,privacy,due,state,remote_id,offset,error,updated,made_for_kids,attempts,next_try,lease,(SELECT value FROM settings WHERE key='studio:remote:'||posts.id) AS remoteEvidence,(SELECT value FROM settings WHERE key='studio:post-account:'||posts.id) AS accountId,(SELECT value FROM settings WHERE key='studio:preupload:'||posts.id) AS preupload,(SELECT value FROM settings WHERE key='studio:meta-target:'||posts.id) AS metaTarget,(SELECT value FROM settings WHERE key='studio:tt-target:'||posts.id) AS ttTarget FROM posts"+where+' ORDER BY due,id LIMIT 500',...args),
 x.all(e,"SELECT CAST((due+25200)/86400 AS INTEGER) AS day,COUNT(*) AS n FROM posts WHERE due>=? AND due<? AND state NOT IN ('draft','cancelled') GROUP BY day",start,end),
 x.one(e,'SELECT value FROM settings WHERE key=?',policyKey)
 ]);
 const policy=policyRow?JSON.parse(policyRow.value):defaults,byDay=new Map(globalCounts.map(r=>[Number(r.day),Number(r.n)])),days=[];
 for(let t=start;t<end;t+=86400){const day=Math.floor((t+25200)/86400),used=byDay.get(day)||0;days.push({date:new Date(day*86400000).toISOString().slice(0,10),used,remaining:policy.enabled?Math.max(0,policy.dailyCap-used):null})}
 return {from,to,total:count.n,rows,truncated:count.n>rows.length,capacity:{timezone:'Asia/Jakarta',enabled:policy.enabled,dailyCap:policy.enabled?policy.dailyCap:null,days}};
}
