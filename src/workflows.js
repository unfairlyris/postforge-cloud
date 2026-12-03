// Bounded deterministic branching workflows; no arbitrary code, network actions, or publishing.
const prefix='studio:workflow:',history='studio:workflow-run:';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const platforms=['youtube','instagram','facebook','tiktok'];
const get=(e,x,id)=>x.one(e,'SELECT value FROM settings WHERE key=?',prefix+id);
const parse=v=>JSON.parse(v);
function validate(d,x){
 if(typeof d.name!=='string'||!d.name.trim()||d.name.length>100||typeof d.enabled!=='boolean'||!['manual','approved_scan'].includes(d.trigger)||!Array.isArray(d.nodes)||d.nodes.length<1||d.nodes.length>8)throw x.error('Workflow invalid.');
 if(d.requireApproval!==undefined&&typeof d.requireApproval!=='boolean')throw x.error('Approval invalid.');
 if(d.requireApproval===true&&d.trigger!=='manual')throw x.error('Approval saat ini hanya mendukung trigger manual.');
 const graphMode=d.graph!=null;let action=false;const ids=new Set(),nodes=d.nodes.map(n=>{
  if(!n||!valid(n.id)||['__proto__','constructor','prototype'].includes(n.id)||ids.has(n.id))throw x.error('Node invalid.');ids.add(n.id);
  if(n.kind==='draft'){if((action&&!graphMode)||!platforms.includes(n.platform)||typeof n.caption!=='string'||n.caption.length>4500)throw x.error('Action draft invalid.');action=true;return {id:n.id,kind:n.kind,platform:n.platform,caption:n.caption}}
  if(action&&!graphMode)throw x.error('Action draft harus menjadi node terakhir.');
  if(n.kind==='source'&&['browser','openshorts','worker'].includes(n.value))return {id:n.id,kind:n.kind,value:n.value};
  if(n.kind==='tag'&&typeof n.value==='string'&&n.value.trim()&&n.value.length<=80)return {id:n.id,kind:n.kind,value:n.value.trim().toLowerCase()};
  if(n.kind==='score'&&Number.isFinite(n.value)&&n.value>=0&&n.value<=100)return {id:n.id,kind:n.kind,value:n.value};
  if(n.kind==='size'&&Number.isSafeInteger(n.value)&&n.value>=12&&n.value<=80000000)return {id:n.id,kind:n.kind,value:n.value};
  throw x.error('Condition invalid.');
 });
 if(!action)throw x.error('Satu action draft diperlukan.');
 const graph=graphMode?validateGraph(d.graph,nodes,x):null;
 return {name:d.name.trim(),enabled:d.enabled,trigger:d.trigger,nodes,...(graph?{graph}:{}),...(d.requireApproval===true?{requireApproval:true}:{})};
}
function validateGraph(g,nodes,x){
 const byId=new Map(nodes.map(n=>[n.id,n])),ports=new Set(),out=new Map();
 if(!g||!byId.has(g.entry)||!Array.isArray(g.edges)||g.edges.length>16)throw x.error('Graph invalid.');
 const edges=g.edges.map(e=>{
  if(!e||!byId.has(e.from)||!byId.has(e.to)||e.from===e.to||byId.get(e.from).kind==='draft'||!['true','false'].includes(e.port))throw x.error('Koneksi graph invalid.');
  const k=e.from+':'+e.port;if(ports.has(k))throw x.error('Satu koneksi per port.');ports.add(k);
  if(!out.has(e.from))out.set(e.from,[]);out.get(e.from).push(e.to);
  return {from:e.from,port:e.port,to:e.to};
 });
 const visiting=new Set(),seen=new Set();
 function visit(id){
  if(visiting.has(id))throw x.error('Graph tidak boleh memiliki siklus.');
  if(seen.has(id))return;
  visiting.add(id);for(const to of out.get(id)||[])visit(to);visiting.delete(id);seen.add(id);
 }
 visit(g.entry);
 if(seen.size!==nodes.length)throw x.error('Semua node harus terhubung dari entry.');
 const layout=Object.create(null);
 if(g.layout!==undefined){
  if(!g.layout||typeof g.layout!=='object'||Array.isArray(g.layout))throw x.error('Layout invalid.');
  for(const [id,p] of Object.entries(g.layout)){if(!byId.has(id)||!p||!Number.isSafeInteger(p.x)||!Number.isSafeInteger(p.y)||p.x<0||p.x>760||p.y<0||p.y>626)throw x.error('Posisi node invalid.');layout[id]={x:p.x,y:p.y};}
 }
 return {entry:g.entry,edges,...(g.layout!==undefined?{layout}:{})};
}
function condition(n,m,meta){
 return n.kind==='source'?m.source===n.value:n.kind==='tag'?String(meta.tags||'').toLowerCase().split(/[,;]+/).map(t=>t.trim()).includes(n.value):n.kind==='score'?typeof meta.score==='number'&&meta.score>=n.value:m.size<=n.value;
}
function traverse(w,m,meta){
 const steps=[];
 if(!w.graph){
  for(const n of w.nodes.slice(0,-1)){const ok=condition(n,m,meta);steps.push({node:n.id,ok});if(!ok)return {steps,action:null}}
  return {steps,action:w.nodes.at(-1)};
 }
 const byId=new Map(w.nodes.map(n=>[n.id,n])),edges=new Map(w.graph.edges.map(e=>[e.from+':'+e.port,e.to]));
 let current=w.graph.entry;
 for(let i=0;current&&i<w.nodes.length;i++){
  const n=byId.get(current);if(!n)throw Error('Invalid stored workflow graph.');
  if(n.kind==='draft')return {steps,action:n};
  const ok=condition(n,m,meta);steps.push({node:n.id,ok,branch:ok?'true':'false'});current=edges.get(n.id+':'+String(ok));
 }
 if(current)throw Error('Invalid stored workflow cycle.');
 return {steps,action:null};
}
const mediaSelect="SELECT m.id,m.name,m.source,m.size,s.value AS metadata FROM media m LEFT JOIN settings s ON s.key='studio:metadata:'||m.id WHERE m.state='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||m.id,'studio:deleting:'||m.id))";
const mediaSnapshot=m=>JSON.stringify([m.id,m.name,m.source,m.size,m.metadata]);
const mediaGuard="EXISTS(SELECT 1 FROM media WHERE id=? AND state='approved' AND name=? AND size=? AND source=? AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id)) AND (SELECT value FROM settings WHERE key='studio:metadata:'||media.id) IS ?)";
const mediaArgs=m=>[m.id,m.name,m.size,m.source,m.metadata];
const approvalReady=async(e,x)=>!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='table' AND name='workflow_approvals'");
const publicApproval=r=>({id:r.id,workflowId:r.workflow_id,revision:r.revision,mediaId:r.media_id,state:r.state,created:r.created,resolved:r.resolved,runId:r.run_id,preview:parse(r.preview_json),result:r.result_json?parse(r.result_json):null});
async function queueApproval(e,x,id,row,mediaId){
 if(!await approvalReady(e,x))throw x.error('Migration approval belum diterapkan.',503);
 const w=parse(row.value);if(!w.enabled||!w.requireApproval||w.trigger!=='manual'||!valid(mediaId))throw x.error('Workflow/approval tidak aktif.',409);
 const m=await x.one(e,mediaSelect+" AND m.id=?",mediaId);if(!m)throw x.error('Media approved tidak ditemukan.',404);
 let meta={};try{meta=JSON.parse(m.metadata)||{}}catch{}
 const {steps,action}=traverse(w,m,meta);
 if(!action||await x.one(e,'SELECT id FROM posts WHERE media_id=? AND platform=? LIMIT 1',m.id,action.platform))throw x.error('Tidak ada draft baru yang dapat diajukan.',409);
 const snapshot=mediaSnapshot(m),pending=()=>x.one(e,"SELECT * FROM workflow_approvals WHERE workflow_id=? AND media_id=? AND state='pending'",id,m.id);
 const existing=await pending();
 if(existing){if(existing.workflow_json!==row.value||existing.media_json!==snapshot)throw x.error('Approval lama harus ditolak sebelum pengajuan ulang.',409);return {approval:publicApproval(existing)}}
 const approvalId=x.id(),preview={name:w.name,mediaName:m.name,platform:action.platform,caption:action.caption,actionNode:action.id,steps};
 const result=await x.run(e,"INSERT OR IGNORE INTO workflow_approvals(id,workflow_id,revision,media_id,workflow_json,media_json,preview_json,state,created) SELECT ?,?,?,?,?,?,?,'pending',? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND "+mediaGuard+" AND NOT EXISTS(SELECT 1 FROM posts WHERE media_id=? AND platform=?) AND (SELECT COUNT(*) FROM workflow_approvals)<200 AND (SELECT COUNT(*) FROM workflow_approvals WHERE state='pending')<30",approvalId,id,w.revision,m.id,row.value,snapshot,JSON.stringify(preview),x.now(),prefix+id,row.value,...mediaArgs(m),m.id,action.platform);
 const r=result.meta?.changes?await x.one(e,'SELECT * FROM workflow_approvals WHERE id=?',approvalId):await pending();
 if(!r||r.workflow_json!==row.value||r.media_json!==snapshot)throw x.error('Batas approval tercapai atau data berubah.',409);
 return {approval:publicApproval(r)};
}
async function approvalRoute(req,e,x,u){
 if(!await approvalReady(e,x))throw x.error('Migration approval belum diterapkan.',503);
 if(req.method==='GET'){
  const rows=await x.all(e,"SELECT * FROM workflow_approvals ORDER BY CASE WHEN state='pending' THEN 0 ELSE 1 END,created DESC,id DESC LIMIT 50");
  const counts=await x.one(e,"SELECT COUNT(*) AS total,SUM(CASE WHEN state='pending' THEN 1 ELSE 0 END) AS pending FROM workflow_approvals");
  return {rows:rows.map(publicApproval),total:Number(counts.total),pending:Number(counts.pending||0)};
 }
 if(req.method!=='POST')throw x.error('Not found.',404);
 const d=await x.body(req);if(!valid(d.id)||d.confirm!==true||!['approve','reject'].includes(d.action))throw x.error('Konfirmasi approval wajib.');
 const r=await x.one(e,'SELECT * FROM workflow_approvals WHERE id=?',d.id);if(!r)throw x.error('Approval tidak ditemukan.',404);
 if(d.action==='reject'){
  if(r.state==='rejected')return {approval:publicApproval(r)};
  const out=await x.run(e,"UPDATE workflow_approvals SET state='rejected',resolved=? WHERE id=? AND state='pending'",x.now(),r.id);
  if(!out.meta?.changes)throw x.error('Approval sudah diproses.',409);
  return {approval:publicApproval(await x.one(e,'SELECT * FROM workflow_approvals WHERE id=?',r.id))};
 }
 if(r.state==='approved')return {approval:publicApproval(r)};
 if(r.state!=='pending')throw x.error('Approval sudah ditolak.',409);
 const row=await get(e,x,r.workflow_id);
 if(!row||row.value!==r.workflow_json)throw x.error('Revisi workflow berubah. Tolak approval dan ajukan ulang.',409);
 await execute(e,x,r.workflow_id,row,false,r.media_id,false,r);
 return {approval:publicApproval(await x.one(e,'SELECT * FROM workflow_approvals WHERE id=?',r.id))};
}
async function execute(e,x,id,row,dry,mediaId=null,automatic=false,approval=null){
 const w=parse(row.value),key=prefix+id;
 if(!dry&&!w.enabled)throw x.error('Workflow nonaktif.',409);
 if(!dry&&w.requireApproval&&!approval)throw x.error('Approval diperlukan.',409);
 if(approval&&(!w.requireApproval||automatic||dry))throw x.error('Approval invalid.',409);
 if(automatic&&w.trigger!=='approved_scan')return {skipped:true};
 if(w.trigger==='manual'&&!mediaId)throw x.error('Pilih media untuk trigger manual.');
 const cursorKey='studio:workflow-cursor:'+id;
 const cursor=(!mediaId&&!dry?(await x.one(e,'SELECT value FROM settings WHERE key=?',cursorKey))?.value:'')||'';
 const rows=await x.all(e,mediaSelect+" AND "+(mediaId?'m.id=?':'m.id>?')+" ORDER BY m.id LIMIT 10",mediaId||cursor);
 if(approval&&(rows.length!==1||mediaSnapshot(rows[0])!==approval.media_json))throw x.error('Media berubah. Tolak approval dan ajukan ulang.',409);
 const results=[],stmts=[],time=x.now(),runId=x.id();
 const approvalGuard=approval?" AND EXISTS(SELECT 1 FROM workflow_approvals WHERE id=? AND state='pending' AND workflow_json=? AND media_json=?)":"";
 const approvalArgs=approval?[approval.id,row.value,approval.media_json]:[];
 for(const m of rows){
  let meta={};try{meta=JSON.parse(m.metadata)||{}}catch{}
  const {steps,action}=traverse(w,m,meta);
  const existing=action&&!!await x.one(e,'SELECT id FROM posts WHERE media_id=? AND platform=? LIMIT 1',m.id,action.platform);
  const item={mediaId:m.id,name:m.name,steps,...(action?{actionNode:action.id,platform:action.platform}:{}),status:!action?'filtered':existing?'duplicate':dry?'would_create':'pending'};
  results.push(item);if(!action||existing||dry)continue;
  const postId=x.id();item.postId=postId;
  stmts.push({item,index:results.length-1,stmt:e.DB.prepare("INSERT OR IGNORE INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated,made_for_kids) SELECT ?,?,?,?,?,'private',?,'draft',?,0 WHERE "+mediaGuard+" AND NOT EXISTS(SELECT 1 FROM posts WHERE media_id=? AND platform=?) AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)"+approvalGuard+(approval?" AND EXISTS(SELECT 1 FROM settings WHERE key=?)":"")).bind(postId,m.id,action.platform,m.name.replace(/\.[^.]+$/,'').slice(0,100)||'Untitled clip',action.caption,time,time,...mediaArgs(m),m.id,action.platform,key,row.value,...approvalArgs,...(approval?[history+runId]:[]))});
 }
 if(dry)return {dryRun:true,results,created:0};
 // Record the definition and each actual insert outcome atomically.
 const run={id:runId,workflowId:id,name:w.name,revision:w.revision,at:time,automatic,evidence:'atomic',definition:{trigger:w.trigger,nodes:w.nodes,...(w.graph?{graph:w.graph}:{}),...(w.requireApproval?{requireApproval:true}:{})},...(approval?{approvalId:approval.id}:{}),created:0,results};
 const statements=[e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)"+approvalGuard+(approval?" AND "+mediaGuard:"")).bind(history+runId,JSON.stringify(run),key,row.value,...approvalArgs,...(approval?mediaArgs(rows[0]):[]))];
 for(const v of stmts){
  statements.push(v.stmt,e.DB.prepare("UPDATE settings SET value=json_set(value,?,CASE WHEN changes()=1 THEN 'created' ELSE 'skipped' END,'$.created',json_extract(value,'$.created')+CASE WHEN changes()=1 THEN 1 ELSE 0 END) WHERE key=?").bind('$.results['+v.index+'].status',history+runId));
 }
 if(!mediaId)statements.push(e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(cursorKey,rows.length===10?rows.at(-1).id:'',key,row.value));
 if(approval)statements.push(e.DB.prepare("UPDATE workflow_approvals SET state='approved',resolved=?,run_id=?,result_json=(SELECT value FROM settings WHERE key=?) WHERE id=? AND state='pending' AND EXISTS(SELECT 1 FROM settings WHERE key=?)").bind(time,runId,history+runId,approval.id,history+runId));
 statements.push(e.DB.prepare("DELETE FROM settings WHERE key IN (SELECT key FROM settings WHERE key LIKE 'studio:workflow-run:%' ORDER BY CAST(json_extract(value,'$.at') AS INTEGER) DESC,key DESC LIMIT -1 OFFSET 100)").bind());
 const out=await e.DB.batch(statements);if(!out[0].meta?.changes)throw x.error('Workflow berubah. Muat ulang.',409);
 let created=0;stmts.forEach((v,i)=>{if(out[1+i*2].meta?.changes){v.item.status='created';created++}else v.item.status='skipped'});
 return {...run,created};
}
export async function workflowRoute(req,e,x,u){
 const p=u.pathname;
 if(p==='/api/studio/workflows/approvals')return approvalRoute(req,e,x,u);
 if(req.method==='GET'&&p==='/api/studio/workflows'){
  const rows=await x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:workflow:%' ORDER BY key LIMIT 30");return {rows:rows.map(r=>({id:r.key.slice(prefix.length),...parse(r.value)})),approvalReady:await approvalReady(e,x)};
 }
 if(req.method==='GET'&&p==='/api/studio/workflows/history'){
  const offset=Number(u.searchParams.get('offset')||0);if(!Number.isSafeInteger(offset)||offset<0||offset>80||offset%20!==0)throw x.error('History offset invalid.');
  const rows=await x.all(e,"SELECT value FROM settings WHERE key LIKE 'studio:workflow-run:%' ORDER BY CAST(json_extract(value,'$.at') AS INTEGER) DESC,key DESC LIMIT 21 OFFSET ?",offset);
  const runs=rows.slice(0,20).map(r=>parse(r.value)),legacy=runs.filter(r=>r.evidence!=='atomic');
  for(const r of legacy){r.evidence='legacy';for(const item of r.results)if(item.status==='pending')item.status='unknown_legacy';}
  return {rows:runs,offset,hasMore:rows.length>20};
 }
 if(req.method!=='POST')throw x.error('Not found.',404);
 const d=await x.body(req);
 if(p==='/api/studio/workflows/validate'){
  if(!d.workflow||typeof d.workflow!=='object'||Array.isArray(d.workflow))throw x.error('Workflow invalid.');
  return {workflow:validate({...d.workflow,enabled:false},x)};
 }
 if(!valid(d.id))throw x.error('Workflow ID invalid.');
 const row=await get(e,x,d.id),v=row?parse(row.value):null;
 if(p==='/api/studio/workflows/run'){
  if(!row||typeof d.dryRun!=='boolean'||(!d.dryRun&&d.confirm!==true)||(d.mediaId!=null&&!valid(d.mediaId)))throw x.error('Workflow/run invalid.');
  if(!d.dryRun&&v.requireApproval)return queueApproval(e,x,d.id,row,d.mediaId||null);
  return execute(e,x,d.id,row,d.dryRun,d.mediaId||null);
 }
 if(p!=='/api/studio/workflows'||d.confirm!==true||!Number.isInteger(d.revision)||d.revision!==(v?.revision||0))throw x.error('Konfirmasi atau revisi workflow invalid.',409);
 if(d.action==='delete'){if(!row)throw x.error('Workflow tidak ditemukan.',404);const r=await x.run(e,'DELETE FROM settings WHERE key=? AND value=?',prefix+d.id,row.value);if(!r.meta?.changes)throw x.error('Workflow berubah.',409);return {ok:true}}
 if(d.action!=='save')throw x.error('Action invalid.');
 const next={...validate(d.workflow,x),revision:d.revision+1},raw=JSON.stringify(next);
 if(next.requireApproval&&!await approvalReady(e,x))throw x.error('Migration approval belum diterapkan.',503);
 const r=row?await x.run(e,'UPDATE settings SET value=? WHERE key=? AND value=?',raw,prefix+d.id,row.value):await x.run(e,"INSERT OR IGNORE INTO settings(key,value) SELECT ?,? WHERE (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:workflow:%')<30",prefix+d.id,raw);
 if(!r.meta?.changes)throw x.error('Konflik atau batas 30 workflow.',409);return {id:d.id,...next};
}
export async function workflowTick(e,x){
 // Global minute lease: prevents overlapping cron invocations and caps work.
 const t=x.now(),slot=String(Math.floor(t/300)),k='studio:workflow-tick';
 const claim=await x.run(e,"INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(settings.value AS INTEGER)<CAST(excluded.value AS INTEGER)",k,slot);
 if(!claim.meta?.changes)return;
 const rows=await x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:workflow:%' AND json_extract(value,'$.enabled')=1 AND json_extract(value,'$.trigger')='approved_scan' ORDER BY key LIMIT 30");
 if(!rows.length)return;
 const cur=(await x.one(e,"SELECT value FROM settings WHERE key='studio:workflow-roundrobin'"))?.value||'',row=rows.find(r=>r.key>cur)||rows[0];
 await execute(e,x,row.key.slice(prefix.length),row,false,null,true);
 await x.run(e,"INSERT INTO settings(key,value) VALUES('studio:workflow-roundrobin',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",row.key);
}
