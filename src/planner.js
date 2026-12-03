// Bounded owner-only calendar query. UTC epoch seconds; client chooses display timezone.
export async function plannerRoute(req,e,x,u){
 if(req.method!=='GET'||u.pathname!=='/api/studio/planner')throw x.error('Not found.',404);
 const from=Number(u.searchParams.get('from')),to=Number(u.searchParams.get('to')),platform=u.searchParams.get('platform')||'all',status=u.searchParams.get('status')||'all',q=(u.searchParams.get('q')||'').trim().slice(0,120);
 if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<=from||to-from>43*86400||to>4102444800)throw x.error('Rentang kalender invalid.');
 if(!['all','youtube','tiktok','instagram','facebook'].includes(platform)||!['all','scheduled','manual','uploading','processing','published','review'].includes(status))throw x.error('Filter kalender invalid.');
 const w=["due>=?","due<?","state NOT IN ('draft','cancelled')"],args=[from,to];
 if(platform!=='all'){w.push('platform=?');args.push(platform)}
 if(status!=='all'){w.push('state=?');args.push(status)}
 if(q){w.push("instr(lower(title||' '||caption),lower(?))>0");args.push(q)}
 const where=' WHERE '+w.join(' AND ');
 const [count,rows]=await Promise.all([
 x.one(e,'SELECT COUNT(*) AS n FROM posts'+where,...args),
 x.all(e,"SELECT id,media_id,platform,title,caption,privacy,due,state,remote_id,offset,error,updated,made_for_kids,attempts,next_try,lease,(SELECT value FROM settings WHERE key='studio:remote:'||posts.id) AS remoteEvidence,(SELECT value FROM settings WHERE key='studio:post-account:'||posts.id) AS accountId,(SELECT value FROM settings WHERE key='studio:preupload:'||posts.id) AS preupload,(SELECT value FROM settings WHERE key='studio:meta-target:'||posts.id) AS metaTarget,(SELECT value FROM settings WHERE key='studio:tt-target:'||posts.id) AS ttTarget FROM posts"+where+' ORDER BY due,id LIMIT 500',...args)
 ]);
 return {from,to,total:count.n,rows,truncated:count.n>rows.length};
}
