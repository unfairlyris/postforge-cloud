import {runRules} from './operations.js';
import {postHistoryQuery,noPostHistory} from './automation-guards.js';
import {presetPrefix,presetRows,privatePresetMetadata} from './presets.js';
import {nextRecurringSlots} from './recurring.js';
import {collectionAssignment,collectionOptions,membershipIds,metadataRecord,metadataLimit,metadataPrefix,collectionPrefix,membershipPrefix,tagLimit} from './library.js';
import {metaConfigured} from './meta.js';
import {tiktokPullReady} from './tiktok.js';
// Bounded deterministic branching workflows; no arbitrary code, network actions, or publishing.
const prefix='studio:workflow:',history='studio:workflow-run:',historyArchive='studio:workflow-archive:';
const historyCapacity=2100,approvalTTL=86400,eventTTL=30*86400;
const historySpace="(SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:workflow-run:%' OR key LIKE 'studio:workflow-archive:%')<"+historyCapacity;
const unpaused="EXISTS(SELECT 1 FROM settings WHERE key='paused' AND value='0')";
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const platforms=['youtube','instagram','facebook','tiktok'];
const get=(e,x,id)=>x.one(e,'SELECT value FROM settings WHERE key=?',prefix+id);
const parse=v=>JSON.parse(v);
const accountTarget=v=>typeof v==='string'&&/^(?:youtube:[A-Za-z0-9_-]{1,80}|(?:instagram|facebook):[0-9]{1,32}|tiktok:[A-Za-z0-9_-]{1,128})$/.test(v);
const contextNode=n=>n.kind==='existing_post'||n.kind==='account';
const contextWorkflow=w=>w.nodes.some(contextNode);
const mutationNode=n=>n.kind==='set_metadata'||n.kind==='assign_collection';
const draftNode=n=>n.kind==='draft'||n.kind==='apply_preset';
const advancedNode=n=>['request_review','apply_preset','suggest_schedule'].includes(n.kind);
const actionNode=n=>draftNode(n)||mutationNode(n)||advancedNode(n);
const guardedWorkflow=w=>w.nodes.some(n=>mutationNode(n)||advancedNode(n));
const eventTrigger=t=>['media_uploaded','media_approved','agent_receipt'].includes(t);
const automaticTrigger=t=>t==='approved_scan'||eventTrigger(t);
const eventsReady=async(e,x)=>!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='table' AND name='workflow_events' AND EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='workflow_media_transition')");
const scheduleTarget=v=>typeof v==='string'&&/^(?:youtube:[A-Za-z0-9_-]{1,80}|(?:instagram|facebook|tiktok):manual)$/.test(v);
function validate(d,x){
 if(typeof d.name!=='string'||!d.name.trim()||d.name.length>100||typeof d.enabled!=='boolean'||!(['manual','approved_scan'].includes(d.trigger)||eventTrigger(d.trigger))||!Array.isArray(d.nodes)||d.nodes.length<1||d.nodes.length>8)throw x.error('Workflow invalid.');
 if(d.requireApproval!==undefined&&typeof d.requireApproval!=='boolean')throw x.error('Approval invalid.');
 if(d.durableCron!==undefined&&typeof d.durableCron!=='boolean')throw x.error('Durable cron invalid.');
 if(d.durableCron===true&&d.trigger!=='approved_scan')throw x.error('Durable cron memerlukan approved_scan.');
 if(d.requireApproval===true&&d.trigger!=='manual')throw x.error('Approval saat ini hanya mendukung trigger manual.');
 const graphMode=d.graph!=null;let action=false;const ids=new Set(),nodes=d.nodes.map(n=>{
  if(!n||!valid(n.id)||['__proto__','constructor','prototype'].includes(n.id)||ids.has(n.id))throw x.error('Node invalid.');ids.add(n.id);
  if(n.kind==='draft'){if((action&&!graphMode)||!platforms.includes(n.platform)||typeof n.caption!=='string'||n.caption.length>4500)throw x.error('Action draft invalid.');action=true;return {id:n.id,kind:n.kind,platform:n.platform,caption:n.caption}}
  if(mutationNode(n)){
   if(!graphMode||!(d.trigger==='manual'||eventTrigger(d.trigger)))throw x.error('Action library memerlukan branching dan trigger manual/event.');
   if(n.kind==='set_metadata'&&typeof n.value==='string'&&n.value.trim()&&n.value.length<=80&&!/[,;\x00-\x1f]/.test(n.value)){action=true;return {id:n.id,kind:n.kind,value:n.value.trim()}}
   if(n.kind==='assign_collection'&&valid(n.value)){action=true;return {id:n.id,kind:n.kind,value:n.value}}
   throw x.error('Action library invalid.');
  }
  if(advancedNode(n)){
   if(!graphMode||!(d.trigger==='manual'||eventTrigger(d.trigger)))throw x.error('Action lanjutan memerlukan branching dan trigger manual/event.');
   if(n.kind==='request_review'){action=true;return {id:n.id,kind:n.kind}}
   if(n.kind==='apply_preset'&&valid(n.value)&&platforms.includes(n.platform)){action=true;return {id:n.id,kind:n.kind,value:n.value,platform:n.platform}}
   if(n.kind==='suggest_schedule'&&scheduleTarget(n.value)){action=true;return {id:n.id,kind:n.kind,value:n.value}}
   throw x.error('Action lanjutan invalid.');
  }
  if(action&&!graphMode)throw x.error('Action draft harus menjadi node terakhir.');
  if(n.kind==='source'&&['browser','openshorts','worker'].includes(n.value))return {id:n.id,kind:n.kind,value:n.value};
  if(n.kind==='tag'&&typeof n.value==='string'&&n.value.trim()&&n.value.length<=80)return {id:n.id,kind:n.kind,value:n.value.trim().toLowerCase()};
  if(n.kind==='score'&&Number.isFinite(n.value)&&n.value>=0&&n.value<=100)return {id:n.id,kind:n.kind,value:n.value};
  if(n.kind==='size'&&Number.isSafeInteger(n.value)&&n.value>=12&&n.value<=80000000)return {id:n.id,kind:n.kind,value:n.value};
  if(n.kind==='filename'&&typeof n.value==='string'&&n.value.trim()&&n.value.length<=80)return {id:n.id,kind:n.kind,value:n.value.trim().toLowerCase()};
  if(n.kind==='duration'&&typeof n.value==='number'&&Number.isFinite(n.value)&&n.value>0&&n.value<=86400)return {id:n.id,kind:n.kind,value:n.value};
  if(n.kind==='orientation'&&['portrait','landscape','square'].includes(n.value))return {id:n.id,kind:n.kind,value:n.value};
  if(n.kind==='existing_post'&&platforms.includes(n.value))return {id:n.id,kind:n.kind,value:n.value};
  if(n.kind==='account'&&accountTarget(n.value))return {id:n.id,kind:n.kind,value:n.value};
  throw x.error('Condition invalid.');
 });
 if(!action)throw x.error('Satu action diperlukan.');
 const graph=graphMode?validateGraph(d.graph,nodes,x):null;
 return {name:d.name.trim(),enabled:d.enabled,trigger:d.trigger,nodes,...(graph?{graph}:{}),...(d.requireApproval===true?{requireApproval:true}:{}),...(d.durableCron===true?{durableCron:true}:{})};
}
function validateGraph(g,nodes,x){
 const byId=new Map(nodes.map(n=>[n.id,n])),ports=new Set(),out=new Map();
 if(!g||!byId.has(g.entry)||!Array.isArray(g.edges)||g.edges.length>16)throw x.error('Graph invalid.');
 const edges=g.edges.map(e=>{
  if(!e||!byId.has(e.from)||!byId.has(e.to)||e.from===e.to||!(actionNode(byId.get(e.from))?['next']:['true','false']).includes(e.port))throw x.error('Koneksi graph invalid.');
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
 // Every potential path must target a platform at most once, even if conditions later diverge.
 function checkPath(id,used){const n=byId.get(id),next=new Set(used);if(actionNode(n)){const k=draftNode(n)?n.platform:n.kind;if(next.has(k))throw x.error('Action duplikat pada satu jalur.');next.add(k)}for(const to of out.get(id)||[])checkPath(to,next)}
 checkPath(g.entry,new Set());
 const layout=Object.create(null);
 if(g.layout!==undefined){
  if(!g.layout||typeof g.layout!=='object'||Array.isArray(g.layout))throw x.error('Layout invalid.');
  for(const [id,p] of Object.entries(g.layout)){if(!byId.has(id)||!p||!Number.isSafeInteger(p.x)||!Number.isSafeInteger(p.y)||p.x<0||p.x>760||p.y<0||p.y>626)throw x.error('Posisi node invalid.');layout[id]={x:p.x,y:p.y};}
 }
 return {entry:g.entry,edges,...(g.layout!==undefined?{layout}:{})};
}
function condition(n,m,meta){
 if(contextNode(n)){try{return parse(m.context)?.[n.id]===1}catch{return false}}
 if(n.kind==='filename')return m.name.toLowerCase().includes(n.value);
 if(n.kind==='duration'||n.kind==='orientation'){
  let dimensions=[];try{dimensions=JSON.parse(m.technical)||[]}catch{}
  const [width,height,duration]=dimensions;
  if(n.kind==='duration')return typeof duration==='number'&&Number.isFinite(duration)&&duration>0&&duration<=n.value;
  if(typeof width!=='number'||typeof height!=='number'||!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)return false;
  return n.value===(width===height?'square':width<height?'portrait':'landscape');
 }
 return n.kind==='source'?m.source===n.value:n.kind==='tag'?String(meta.tags||'').toLowerCase().split(/[,;]+/).map(t=>t.trim()).includes(n.value):n.kind==='score'?typeof meta.score==='number'&&meta.score>=n.value:m.size<=n.value;
}
function traverse(w,m,meta){
 const steps=[],actions=[];
 if(!w.graph){
  for(const n of w.nodes.slice(0,-1)){const ok=condition(n,m,meta);steps.push({node:n.id,ok});if(!ok)return {steps,actions}}
  return {steps,actions:[{action:w.nodes.at(-1),steps:[...steps]}]};
 }
 const byId=new Map(w.nodes.map(n=>[n.id,n])),edges=new Map(w.graph.edges.map(e=>[e.from+':'+e.port,e.to])),used=new Set();
 let current=w.graph.entry;
 for(let i=0;current&&i<w.nodes.length;i++){
  const n=byId.get(current);if(!n)throw Error('Invalid stored workflow graph.');
  if(actionNode(n)){const k=draftNode(n)?n.platform:n.kind;if(used.has(k))throw Error('Duplicate stored action.');used.add(k);actions.push({action:n,steps:[...steps]});current=edges.get(n.id+':next');continue}
  const ok=condition(n,m,meta);steps.push({node:n.id,ok,branch:ok?'true':'false'});current=edges.get(n.id+':'+String(ok));
 }
 if(current)throw Error('Invalid stored workflow cycle.');
 return {steps,actions};
}
// Read only technical fields: never copy subtitles or cover contents into snapshots.
const technicalExpr=alias=>"(SELECT json_array(json_extract(value,'$.width'),json_extract(value,'$.height'),json_extract(value,'$.duration')) FROM settings WHERE key='studio:asset:'||"+alias+".id)";
const technicalWorkflow=w=>w.nodes.some(n=>n.kind==='duration'||n.kind==='orientation');
// Only bounded, validated keys/IDs are projected; no credential values are read or stored.
const literal=s=>"'"+String(s).replaceAll("'","''")+"'";
const postHistory=(alias,platform,exclude=[])=>"EXISTS(SELECT 1 FROM posts p WHERE p.media_id="+alias+".id AND p.platform="+literal(platform)+(exclude.length?" AND p.id NOT IN ("+exclude.map(literal).join(",")+")":"")+")";

// Local eligibility only. Never refresh tokens, contact providers, authorize publishing,
// change an action's target, or infer current provider permissions from this predicate.
function accountExpr(e,target,t){
 if(!accountTarget(target))return '0';
 const [platform,id]=target.split(':');
 const token=platform==='youtube'?(id==='legacy'?'youtube':'youtube:'+id):platform==='tiktok'?'tiktok:'+id:'meta:'+target;
 const key=platform==='youtube'?(id==='legacy'?'studio:youtube-binding':'studio:account:'+id):platform==='tiktok'?'studio:tt-account:'+id:'studio:meta-account:'+target;
 const ready=platform==='youtube'?!!(e.GOOGLE_CLIENT_ID&&e.GOOGLE_CLIENT_SECRET):platform==='tiktok'?tiktokPullReady(e):metaConfigured(e);
 if(!ready)return '0';
 const identity="CASE WHEN json_valid(value) THEN json_extract(value,'$.id') END";
 const checkId=platform==='youtube'&&id==='legacy'?"typeof("+identity+")='text' AND length("+identity+")>0":identity+"="+literal(id);
 const expiry=platform==='tiktok'?" AND (CASE WHEN json_valid(value) THEN MAX(CASE WHEN json_type(value,'$.expiresAt') IN ('integer','real') THEN json_extract(value,'$.expiresAt') ELSE 0 END,CASE WHEN json_type(value,'$.refreshExpiresAt') IN ('integer','real') THEN json_extract(value,'$.refreshExpiresAt') ELSE 0 END) END)>"+Math.floor(t):"";
 const kind=platform==='instagram'||platform==='facebook'?" AND (CASE WHEN json_valid(value) THEN json_extract(value,'$.platform') END)="+literal(platform):"";
 const pause=platform==='youtube'?" AND NOT EXISTS(SELECT 1 FROM settings WHERE key="+literal('studio:account-pause:'+id)+" AND value='1')":"";
 return "(EXISTS(SELECT 1 FROM settings WHERE key="+literal(key)+" AND "+checkId+expiry+kind+") AND EXISTS(SELECT 1 FROM oauth WHERE key="+literal(token)+")"+pause+")";
}
function contextExpr(w,e,t,alias,exclude=[]){
 const nodes=w.nodes.filter(contextNode);
 return nodes.length?"json_object("+nodes.flatMap(n=>[literal(n.id),n.kind==='existing_post'?postHistory(alias,n.value,exclude):accountExpr(e,n.value,t)]).join(",")+")":"NULL";
}
const collectionWorkflow=w=>w.nodes.some(n=>n.kind==='assign_collection');
const libraryExpr=(w,alias)=>collectionWorkflow(w)?"json_array((SELECT value FROM settings WHERE key="+literal(membershipPrefix)+"||"+alias+".id),"+w.nodes.filter(n=>n.kind==='assign_collection').map(n=>"(SELECT value FROM settings WHERE key="+literal(collectionPrefix+n.value)+")").join(",")+")":"NULL";
const presetWorkflow=w=>w.nodes.some(n=>n.kind==='apply_preset');
const presetExpr=w=>presetWorkflow(w)?"json_array("+w.nodes.filter(n=>n.kind==='apply_preset').map(n=>"(SELECT value FROM settings WHERE key="+literal(presetPrefix+n.value)+")").join(",")+")":"NULL";
const mediaSelect=(w,e,t)=>"SELECT m.id,m.name,m.source,m.size,s.value AS metadata,"+technicalExpr('m')+" AS technical,"+contextExpr(w,e,t,'m')+" AS context,"+libraryExpr(w,'m')+" AS library,"+presetExpr(w)+" AS presets FROM media m LEFT JOIN settings s ON s.key='studio:metadata:'||m.id WHERE m.state='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||m.id,'studio:deleting:'||m.id))";
const snapshotExtras=(m,w)=>[...(technicalWorkflow(w)?[m.technical]:[]),...(contextWorkflow(w)?[m.context]:[]),...(collectionWorkflow(w)?[m.library]:[]),...(presetWorkflow(w)?[m.presets]:[])];
const mediaSnapshot=(m,w)=>JSON.stringify([m.id,m.name,m.source,m.size,m.metadata,...snapshotExtras(m,w)]);
const mediaGuard=(w,e,t,exclude=[])=>"EXISTS(SELECT 1 FROM media WHERE id=? AND state='approved' AND name=? AND size=? AND source=? AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id)) AND (SELECT value FROM settings WHERE key='studio:metadata:'||media.id) IS ?"+(technicalWorkflow(w)?" AND "+technicalExpr('media')+" IS ?":"")+(contextWorkflow(w)?" AND "+contextExpr(w,e,t,'media',exclude)+" IS ?":"")+(collectionWorkflow(w)?" AND "+libraryExpr(w,'media')+" IS ?":"")+(presetWorkflow(w)?" AND "+presetExpr(w)+" IS ?":"")+")";
const mediaArgs=(m,w)=>[m.id,m.name,m.size,m.source,m.metadata,...snapshotExtras(m,w)];
// Additive, idempotent library actions. All graph conditions use pre-run state.
function planMutation(action,w,m,time){
 if(action.kind==='set_metadata'){
  let old;try{old=m.metadata===null?metadataRecord({},time):parse(m.metadata)}catch{return {blocked:'metadata_invalid'}}
  if(!old||typeof old!=='object'||Array.isArray(old)||typeof old.tags!=='string')return {blocked:'metadata_invalid'};
  const tags=old.tags.split(/[,;]+/).map(s=>s.trim()).filter(Boolean);
  if(tags.some(s=>s.toLowerCase()===action.value.toLowerCase()))return {unchanged:true,summary:{tag:action.value}};
  const next=old.tags.trim()?old.tags.trim()+', '+action.value:action.value;
  if(next.length>tagLimit)return {blocked:'tag_limit'};
  return {summary:{tag:action.value},raw:JSON.stringify({...old,tags:next,updated:time}),newMetadata:m.metadata===null};
 }
 let state;try{state=parse(m.library)}catch{return {blocked:'collection_unavailable'}}
 const index=w.nodes.filter(n=>n.kind==='assign_collection').findIndex(n=>n.id===action.id),raw=state?.[0],definition=state?.[index+1];
 let collection;try{collection=parse(definition)}catch{}
 if(!collection||typeof collection.name!=='string')return {blocked:'collection_unavailable'};
 const ids=membershipIds(raw),summary={collectionId:action.value,collectionName:collection.name};
 if(ids.includes(action.value))return {unchanged:true,summary};
 let actual;try{actual=parse(raw)}catch{}
 if((Array.isArray(actual)&&actual.length!==ids.length)||(raw&&(!Array.isArray(actual)&&!valid(raw))))return {blocked:'membership_invalid',summary};
 if(ids.length>=10)return {blocked:'membership_limit',summary};
 return {summary};
}
const reviewAction='workflow_review_requested';
const reviewQuery="SELECT id FROM audit WHERE action=? AND ref=? LIMIT 1";
function draftMetadata(action,w,m,meta,x){
 if(action.kind==='draft')return {title:m.name.replace(/\.[^.]+$/,'').slice(0,100)||'Untitled clip',caption:action.caption};
 const idx=w.nodes.filter(n=>n.kind==='apply_preset').findIndex(n=>n.id===action.id);
 try{return privatePresetMetadata(parse(m.presets)[idx],action.platform,m,meta,x)}catch{return {blocked:'preset_invalid_or_unavailable'}}
}
const archiveReady=async(e,x)=>!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='table' AND name='workflow_archives'");
const archiveSpec={jobs:{table:'workflow_jobs',terminal:"'succeeded','failed','cancelled'"},approvals:{table:'workflow_approvals',terminal:"'approved','rejected'"}};
function archiveFilter(kind,archived=false){const {table}=archiveSpec[kind];return (archived?'':'NOT ')+"EXISTS(SELECT 1 FROM workflow_archives a WHERE a.kind='"+kind+"' AND a.record_id="+table+".id)"}
async function capacityGuard(e,x,kind){
 const {table}=archiveSpec[kind];return "(SELECT COUNT(*) FROM "+table+(await archiveReady(e,x)?" WHERE "+archiveFilter(kind):"")+")<200";
}
async function archiveRecord(e,x,kind,id){
 if(!await archiveReady(e,x))throw x.error('Migration arsip belum diterapkan.',503);
 const {table,terminal}=archiveSpec[kind];
 const existing=()=>x.one(e,"SELECT archived_at FROM workflow_archives WHERE kind=? AND record_id=?",kind,id);
 let r=await existing();if(r)return {ok:true,archivedAt:r.archived_at};
 const out=await x.run(e,"INSERT OR IGNORE INTO workflow_archives(kind,record_id,archived_at) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM "+table+" WHERE id=? AND state IN ("+terminal+")) AND (SELECT COUNT(*) FROM workflow_archives WHERE kind=?)<2000",kind,id,x.now(),id,kind);
 r=await existing();if(!r)throw x.error('Record aktif, tidak ditemukan, atau arsip penuh.',409);
 return {ok:true,archivedAt:r.archived_at};
}
async function records(e,x,u,kind){
 const {table}=archiveSpec[kind],ready=await archiveReady(e,x),archived=u.searchParams.get('view')==='archive';
 if(!['live','archive'].includes(u.searchParams.get('view')||'live'))throw x.error('View invalid.');
 if(archived&&!ready)throw x.error('Migration arsip belum diterapkan.',503);
 const offset=recordOffset(u,x,archived?1950:150),where=ready?' WHERE '+archiveFilter(kind,archived):'';
 const state=kind==='jobs'?"state IN ('queued','running')":"state='pending'";
 const [rows,counts,archiveCount]=await Promise.all([
 x.all(e,"SELECT * FROM "+table+where+" ORDER BY CASE WHEN "+state+" THEN 0 ELSE 1 END,created DESC,id DESC LIMIT 51 OFFSET ?",offset),
 x.one(e,"SELECT COUNT(*) AS total,SUM(CASE WHEN "+state+" THEN 1 ELSE 0 END) AS active FROM "+table+where),
 ready?x.one(e,"SELECT COUNT(*) AS n FROM workflow_archives WHERE kind=?",kind):null
 ]);
 return {rows:rows.slice(0,50).map(kind==='jobs'?jobPublic:publicApproval),total:Number(counts.total),[kind==='jobs'?'active':'pending']:Number(counts.active||0),offset,hasMore:rows.length>50,capacity:archived?2000:200,archiveReady:ready,archived,archivedTotal:Number(archiveCount?.n||0)};
}
const approvalReady=async(e,x)=>!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='table' AND name='workflow_approvals'");
const publicApproval=r=>{const result=r.result_json?parse(r.result_json):null,expired=r.state==='rejected'&&result?.reason==='expired';return {id:r.id,workflowId:r.workflow_id,revision:r.revision,mediaId:r.media_id,state:expired?'expired':r.state,created:r.created,expiresAt:r.created+approvalTTL,resolved:r.resolved,runId:r.run_id,preview:parse(r.preview_json),result:expired?null:result,...(expired?{reason:'expired'}:{})}};
export async function expireApprovals(e,x){
 if(!await approvalReady(e,x))return;
 const t=x.now();await x.run(e,"UPDATE workflow_approvals SET state='rejected',resolved=?,result_json=? WHERE id IN (SELECT id FROM workflow_approvals WHERE state='pending' AND created<=? ORDER BY created,id LIMIT 30) AND state='pending'",t,JSON.stringify({reason:'expired'}),t-approvalTTL);
}
async function queueApproval(e,x,id,row,mediaId){
 if(!await approvalReady(e,x))throw x.error('Migration approval belum diterapkan.',503);
 await expireApprovals(e,x);
 const w=parse(row.value);if(!w.enabled||!w.requireApproval||w.trigger!=='manual'||!valid(mediaId))throw x.error('Workflow/approval tidak aktif.',409);
 const m=await x.one(e,mediaSelect(w,e,x.now())+" AND m.id=?",mediaId);if(!m)throw x.error('Media approved tidak ditemukan.',404);
 let meta={};try{meta=JSON.parse(m.metadata)||{}}catch{}
 const {steps,actions}=traverse(w,m,meta),proposed=[];
 for(const {action,steps} of actions){
  if(mutationNode(action)){const plan=planMutation(action,w,m,x.now());if(plan.blocked)throw x.error('Action diblokir: '+plan.blocked,409);if(plan.newMetadata&&(await x.one(e,"SELECT COUNT(*) n FROM settings WHERE key LIKE 'studio:metadata:%'")).n>=metadataLimit)throw x.error('Action diblokir: metadata_limit',409);if(!plan.unchanged)proposed.push({kind:action.kind,actionNode:action.id,steps,...plan.summary});}
  else if(action.kind==='request_review'){if(!await x.one(e,reviewQuery,reviewAction,m.id))proposed.push({kind:action.kind,actionNode:action.id,steps});}
  else if(action.kind==='suggest_schedule')proposed.push({kind:action.kind,actionNode:action.id,steps,target:action.value,advisory:true});
  else if(!await x.one(e,postHistoryQuery,m.id,action.platform)){
   const d=draftMetadata(action,w,m,meta,x);if(d.blocked)throw x.error('Action diblokir: '+d.blocked,409);
   proposed.push({platform:action.platform,caption:d.caption,actionNode:action.id,steps,...(action.kind==='apply_preset'?{kind:action.kind,presetName:d.presetName,title:d.title}:{})});
  }
 }
 if(!proposed.length)throw x.error('Tidak ada action baru yang dapat diajukan.',409);
 const snapshot=mediaSnapshot(m,w),pending=()=>x.one(e,"SELECT * FROM workflow_approvals WHERE workflow_id=? AND media_id=? AND state='pending'",id,m.id);
 const existing=await pending();
 if(existing){if(existing.workflow_json!==row.value||existing.media_json!==snapshot)throw x.error('Approval lama harus ditolak sebelum pengajuan ulang.',409);return {approval:publicApproval(existing)}}
 const approvalId=x.id(),preview={name:w.name,mediaName:m.name,...proposed[0],actions:proposed};
 const result=await x.run(e,"INSERT OR IGNORE INTO workflow_approvals(id,workflow_id,revision,media_id,workflow_json,media_json,preview_json,state,created) SELECT ?,?,?,?,?,?,?,'pending',? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND "+mediaGuard(w,e,x.now())+" AND "+await capacityGuard(e,x,'approvals')+" AND (SELECT COUNT(*) FROM workflow_approvals WHERE state='pending')<30",approvalId,id,w.revision,m.id,row.value,snapshot,JSON.stringify(preview),x.now(),prefix+id,row.value,...mediaArgs(m,w));
 const r=result.meta?.changes?await x.one(e,'SELECT * FROM workflow_approvals WHERE id=?',approvalId):await pending();
 if(!r||r.workflow_json!==row.value||r.media_json!==snapshot)throw x.error('Batas approval tercapai atau data berubah.',409);
 return {approval:publicApproval(r)};
}
function recordOffset(u,x,max=150){const n=Number(u.searchParams.get('offset')||0);if(!Number.isSafeInteger(n)||n<0||n>max||n%50!==0)throw x.error('Offset invalid.');return n}
function historyEvidence(r){if(r.evidence!=='atomic'){r.evidence='legacy';for(const item of r.results||[])if(item.status==='pending')item.status='unknown_legacy'}return r}
async function approvalRoute(req,e,x,u){
 if(!await approvalReady(e,x))throw x.error('Migration approval belum diterapkan.',503);
 await expireApprovals(e,x);
 if(req.method==='GET')return records(e,x,u,'approvals');
 if(req.method!=='POST')throw x.error('Not found.',404);
 const d=await x.body(req);if(!valid(d.id)||d.confirm!==true||!['approve','reject','archive'].includes(d.action))throw x.error('Konfirmasi approval wajib.');
 if(d.action==='archive')return archiveRecord(e,x,'approvals',d.id);
 const r=await x.one(e,'SELECT * FROM workflow_approvals WHERE id=?',d.id);if(!r)throw x.error('Approval tidak ditemukan.',404);
 if(d.action==='reject'){
  if(r.state==='rejected')return {approval:publicApproval(r)};
  const out=await x.run(e,"UPDATE workflow_approvals SET state='rejected',resolved=? WHERE id=? AND state='pending'",x.now(),r.id);
  if(!out.meta?.changes)throw x.error('Approval sudah diproses.',409);
  return {approval:publicApproval(await x.one(e,'SELECT * FROM workflow_approvals WHERE id=?',r.id))};
 }
 if(r.state==='approved')return {approval:publicApproval(r)};
 if(r.state!=='pending'||r.created<=x.now()-approvalTTL)throw x.error('Approval ditolak atau kedaluwarsa. Ajukan ulang.',409);
 const row=await get(e,x,r.workflow_id);
 if(!row||row.value!==r.workflow_json)throw x.error('Revisi workflow berubah. Tolak approval dan ajukan ulang.',409);
 await execute(e,x,r.workflow_id,row,false,r.media_id,false,r);
 return {approval:publicApproval(await x.one(e,'SELECT * FROM workflow_approvals WHERE id=?',r.id))};
}
const jobsReady=async(e,x)=>!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='table' AND name='workflow_jobs'");
const jobPublic=r=>({id:r.id,workflowId:r.workflow_id,revision:r.revision,mediaId:r.media_id,name:parse(r.workflow_json).name,automatic:automaticTrigger(parse(r.workflow_json).trigger),...(eventTrigger(parse(r.workflow_json).trigger)?{eventId:r.id.slice(4)}:{}),state:r.state,attempts:r.attempts,retries:r.retries,created:r.created,updated:r.updated,nextTry:r.next_try,leaseUntil:r.lease_until,error:r.error,runId:r.run_id,result:r.result_json?parse(r.result_json):null});
const jobClaimGuard="EXISTS(SELECT 1 FROM workflow_jobs WHERE id=? AND state='running' AND claim=? AND lease_until>?) AND EXISTS(SELECT 1 FROM settings WHERE key='paused' AND value='0')";
async function jobRoute(req,e,x,u){
 if(!await jobsReady(e,x))throw x.error('Migration antrean workflow belum diterapkan.',503);
 if(req.method==='GET'){const v=await records(e,x,u,'jobs');return {...v,events:await eventSummary(e,x)}}
 if(req.method!=='POST')throw x.error('Not found.',404);
 const d=await x.body(req);if(!valid(d.id)||d.confirm!==true||!['enqueue','cancel','retry','archive'].includes(d.action))throw x.error('Konfirmasi antrean wajib.');
 if(d.action==='archive')return archiveRecord(e,x,'jobs',d.id);
 let r=await x.one(e,'SELECT * FROM workflow_jobs WHERE id=?',d.id);
 if(d.action==='enqueue'){
  if(d.id.startsWith('evt-'))throw x.error('Request ID reserved.');
  if(!valid(d.workflowId)||!valid(d.mediaId)||!Number.isSafeInteger(d.revision)||d.revision<1)throw x.error('Request antrean invalid.');
  if(r){if(r.workflow_id!==d.workflowId||r.media_id!==d.mediaId||r.revision!==d.revision)throw x.error('Request ID sudah digunakan.',409);return {job:jobPublic(r)}}
  const row=await get(e,x,d.workflowId),w=row?parse(row.value):null;
  if(!w||!w.enabled||w.trigger!=='manual'||w.requireApproval||w.revision!==d.revision)throw x.error('Antrean hanya untuk workflow manual aktif tanpa approval, dengan revisi sesuai.',409);
  const m=await x.one(e,mediaSelect(w,e,x.now())+" AND m.id=?",d.mediaId);if(!m)throw x.error('Media approved tidak tersedia.',404);
  const t=x.now(),snapshot=mediaSnapshot(m,w);
  const result=await x.run(e,"INSERT OR IGNORE INTO workflow_jobs(id,workflow_id,revision,media_id,workflow_json,media_json,state,created,updated,next_try) SELECT ?,?,?,?,?,?,'queued',?,?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND "+mediaGuard(w,e,x.now())+" AND "+await capacityGuard(e,x,'jobs')+" AND (SELECT COUNT(*) FROM workflow_jobs WHERE state IN ('queued','running'))<30",d.id,d.workflowId,d.revision,m.id,row.value,snapshot,t,t,t,prefix+d.workflowId,row.value,...mediaArgs(m,w));
  r=await x.one(e,'SELECT * FROM workflow_jobs WHERE id=?',d.id);
  if(!r||r.workflow_id!==d.workflowId||r.media_id!==d.mediaId||r.revision!==d.revision)throw x.error('Antrean penuh atau data berubah.',409);
  return {job:jobPublic(r)};
 }
 if(!r)throw x.error('Job tidak ditemukan.',404);
 const t=x.now();
 if(d.action==='cancel'){
  if(r.state==='cancelled')return {job:jobPublic(r)};
  const changed=await x.run(e,"UPDATE workflow_jobs SET state='cancelled',updated=?,claim=NULL,lease_until=0 WHERE id=? AND (state='queued' OR (state='running' AND lease_until<=?))",t,r.id,t);
  if(!changed.meta?.changes)throw x.error('Job aktif atau sudah selesai.',409);
 }else{
  const archiveGuard=await archiveReady(e,x)?" AND "+archiveFilter('jobs'):"";
  if(r.state!=='failed'||r.error==='snapshot_changed'||r.retries>=2)throw x.error('Retry tidak tersedia; buat request baru jika snapshot berubah.',409);
  const row=await get(e,x,r.workflow_id),w=row?parse(row.value):null,m=w?await x.one(e,mediaSelect(w,e,t)+" AND m.id=?",r.media_id):null;
  if(!row||row.value!==r.workflow_json||!m||mediaSnapshot(m,w)!==r.media_json)throw x.error('Snapshot berubah. Buat request baru.',409);
  const changed=await x.run(e,"UPDATE workflow_jobs SET state='queued',attempts=0,retries=retries+1,next_try=?,updated=?,error=NULL,claim=NULL,lease_until=0 WHERE id=? AND state='failed' AND retries=? AND (SELECT COUNT(*) FROM workflow_jobs WHERE state IN ('queued','running'))<30"+archiveGuard,t,t,r.id,r.retries);
  if(!changed.meta?.changes)throw x.error('Antrean penuh atau job berubah.',409);
 }
 return {job:jobPublic(await x.one(e,'SELECT * FROM workflow_jobs WHERE id=?',r.id))};
}
export async function workflowJobTick(e,x){
 if(!e.MEDIA||!await x.one(e,"SELECT key FROM settings WHERE key='paused' AND value='0'")||!await jobsReady(e,x))return;
 const t=x.now();
 await x.run(e,"UPDATE workflow_jobs SET state='failed',error='attempts_exhausted',updated=?,claim=NULL,lease_until=0 WHERE state='running' AND lease_until<=? AND attempts>=3",t,t);
 const candidate=await x.one(e,"SELECT id FROM workflow_jobs WHERE attempts<3 AND ((state='queued' AND next_try<=?) OR (state='running' AND lease_until<=?)) ORDER BY created,id LIMIT 1",t,t);
 if(!candidate)return;
 const claim=x.id();
 const acquired=await x.run(e,"UPDATE workflow_jobs SET state='running',attempts=attempts+1,lease_until=?,claim=?,updated=? WHERE id=? AND attempts<3 AND ((state='queued' AND next_try<=?) OR (state='running' AND lease_until<=?)) AND EXISTS(SELECT 1 FROM settings WHERE key='paused' AND value='0')",t+120,claim,t,candidate.id,t,t);
 if(!acquired.meta?.changes)return;
 const j=await x.one(e,"SELECT * FROM workflow_jobs WHERE id=? AND claim=?",candidate.id,claim);if(!j)return;
 let category='execution_failed',permanent=false;
 try{
  const row=await get(e,x,j.workflow_id),w=row?parse(row.value):null,m=w?await x.one(e,mediaSelect(w,e,t)+" AND m.id=?",j.media_id):null;
  if(!row||row.value!==j.workflow_json||!m||mediaSnapshot(m,w)!==j.media_json){category='snapshot_changed';permanent=true;throw Error('stale snapshot')}
  await execute(e,x,j.workflow_id,row,false,j.media_id,automaticTrigger(w.trigger),null,j);
 }catch{
  const failed=permanent||j.attempts>=3,at=x.now();
  await x.run(e,"UPDATE workflow_jobs SET state=?,error=?,next_try=?,updated=?,lease_until=0,claim=NULL WHERE id=? AND state='running' AND claim=?",failed?'failed':'queued',category,at+60*j.attempts,at,j.id,claim);
 }
}
async function execute(e,x,id,row,dry,mediaId=null,automatic=false,approval=null,job=null){
 const w=parse(row.value),key=prefix+id;
 if(!dry&&!w.enabled)throw x.error('Workflow nonaktif.',409);
 if(!dry&&w.requireApproval&&!approval)throw x.error('Approval diperlukan.',409);
 if(approval&&(!w.requireApproval||automatic||dry))throw x.error('Approval invalid.',409);
 if(job&&(approval||w.requireApproval||dry||(automatic?!((w.trigger==='approved_scan'&&w.durableCron)||eventTrigger(w.trigger)):w.trigger!=='manual')||job.workflow_json!==row.value))throw x.error('Job invalid.',409);
 if(automatic&&!automaticTrigger(w.trigger))return {skipped:true};
 if(eventTrigger(w.trigger)&&!dry&&!job)throw x.error('Event workflow hanya dieksekusi dari antrean event.',409);
 if((w.trigger==='manual'||eventTrigger(w.trigger))&&!mediaId)throw x.error('Pilih media untuk trigger manual.');
 const cursorKey='studio:workflow-cursor:'+id;
 const cursor=(!mediaId&&!dry?(await x.one(e,'SELECT value FROM settings WHERE key=?',cursorKey))?.value:'')||'';
 const rows=await x.all(e,mediaSelect(w,e,x.now())+" AND "+(mediaId?'m.id=?':'m.id>?')+" ORDER BY m.id LIMIT 10",mediaId||cursor);
 if(approval&&(rows.length!==1||mediaSnapshot(rows[0],w)!==approval.media_json))throw x.error('Media berubah. Tolak approval dan ajukan ulang.',409);
 if(job&&(rows.length!==1||mediaSnapshot(rows[0],w)!==job.media_json))throw x.error('Snapshot job berubah.',409);
 const results=[],stmts=[],time=x.now(),runId=x.id(),mutations=guardedWorkflow(w);let needsMetadata=false;
 const approvalGuard=approval?" AND EXISTS(SELECT 1 FROM workflow_approvals WHERE id=? AND state='pending' AND workflow_json=? AND media_json=? AND created>?)":job?" AND "+jobClaimGuard:"";
 const approvalArgs=approval?[approval.id,row.value,approval.media_json,time-approvalTTL]:job?[job.id,job.claim,time]:[];
 for(const m of rows){
  let meta={};try{meta=JSON.parse(m.metadata)||{}}catch{}
  const trace=traverse(w,m,meta),ownPostIds=[];
  const approved=approval?parse(approval.preview_json):null,allowed=approved?new Set((approved.actions||[approved]).map(a=>a.actionNode)):null;
  const actions=trace.actions.filter(a=>!allowed||allowed.has(a.action.id));
  if(!actions.length){results.push({mediaId:m.id,name:m.name,steps:trace.steps,status:'filtered'});continue}
  for(const {steps,action} of actions){
  if(mutationNode(action)){
   const plan=planMutation(action,w,m,time);
   const full=plan.newMetadata&&(await x.one(e,"SELECT COUNT(*) n FROM settings WHERE key LIKE 'studio:metadata:%'")).n>=metadataLimit;
   const blocked=plan.blocked||(full?'metadata_limit':null);
   const item={mediaId:m.id,name:m.name,steps,actionNode:action.id,kind:action.kind,...plan.summary,status:blocked?'blocked':plan.unchanged?'unchanged':dry?'would_update':'pending',...(blocked?{reason:blocked}:{})};
   results.push(item);
   if(blocked&&!dry)throw x.error('Action diblokir: '+blocked,409);
   if(blocked||plan.unchanged||dry)continue;
   const gate=" AND EXISTS(SELECT 1 FROM settings WHERE key=?)",gateKey=history+runId;
   const stmt=action.kind==='set_metadata'?e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(metadataPrefix+m.id,plan.raw,gateKey):collectionAssignment(e,m.id,action.value,'add',gate,[gateKey]);
   needsMetadata||=!!plan.newMetadata;stmts.push({item,index:results.length-1,stmt,mutation:true});continue;
  }
  if(action.kind==='request_review'){
   const existing=!!await x.one(e,reviewQuery,reviewAction,m.id),item={mediaId:m.id,name:m.name,steps,actionNode:action.id,kind:action.kind,status:existing?'unchanged':dry?'would_request':'pending'};
   results.push(item);
   if(!existing&&!dry)stmts.push({item,index:results.length-1,mutation:true,successStatus:'requested',stmt:e.DB.prepare("INSERT INTO audit(at,action,ref) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=?) AND NOT EXISTS(SELECT 1 FROM audit WHERE action=? AND ref=?)").bind(time,reviewAction,m.id,history+runId,reviewAction,m.id)});
   continue;
  }
  if(action.kind==='suggest_schedule'){
   const [platform,accountId]=action.value.split(':');
   const advisory=await nextRecurringSlots(e,x,platform,accountId);
   const slot=advisory.slots[0]||null;
   results.push({mediaId:m.id,name:m.name,steps,actionNode:action.id,kind:action.kind,target:action.value,advisory:true,status:slot?'suggested':'unavailable',slot,timezone:advisory.timezone,reason:slot?undefined:advisory.reason});
   continue;
  }
  const existing=!!await x.one(e,postHistoryQuery,m.id,action.platform);
  const d=existing?{}:draftMetadata(action,w,m,meta,x);
  const item={mediaId:m.id,name:m.name,steps,actionNode:action.id,platform:action.platform,...(action.kind==='apply_preset'?{kind:action.kind,presetName:d.presetName,title:d.title,caption:d.caption}:{}),status:existing?'duplicate':d.blocked?'blocked':dry?'would_create':'pending',...(d.blocked?{reason:d.blocked}:{})};
  results.push(item);if(d.blocked&&!dry)throw x.error('Action diblokir: '+d.blocked,409);
  if(existing||d.blocked||dry)continue;
  const postId=x.id();item.postId=postId;
  stmts.push({item,index:results.length-1,stmt:e.DB.prepare("INSERT OR IGNORE INTO posts(id,media_id,platform,title,caption,privacy,due,state,updated,made_for_kids) SELECT ?,?,?,?,?,'private',?,'draft',?,0 WHERE "+(mutations?"EXISTS(SELECT 1 FROM settings WHERE key=?)":mediaGuard(w,e,x.now(),ownPostIds))+" AND "+noPostHistory+" AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)"+approvalGuard+" AND EXISTS(SELECT 1 FROM settings WHERE key=?)").bind(postId,m.id,action.platform,d.title,d.caption,time,time,...(mutations?[history+runId]:mediaArgs(m,w)),m.id,action.platform,key,row.value,...approvalArgs,history+runId)});
  ownPostIds.push(postId);
  }
 }
 if(dry)return {dryRun:true,results,created:0,definition:{trigger:w.trigger,nodes:w.nodes,...(w.graph?{graph:w.graph}:{})}};
 // Record the definition and each actual insert outcome atomically.
 const run={id:runId,workflowId:id,name:w.name,revision:w.revision,at:time,automatic,evidence:'atomic',definition:{trigger:w.trigger,nodes:w.nodes,...(w.graph?{graph:w.graph}:{}),...(w.requireApproval?{requireApproval:true}:{}),...(w.durableCron?{durableCron:true}:{})},...(approval?{approvalId:approval.id}:{}),...(job?{jobId:job.id,...(eventTrigger(w.trigger)?{eventId:job.id.slice(4)}:{})}:{}),created:0,results};
 const gateMedia=!!(approval||job||mutations);
 if(mutations&&rows.length!==1)throw x.error('Pilih satu media approved.',409);
 const statements=[e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)"+approvalGuard+" AND "+historySpace+(automatic?" AND "+unpaused:"")+(gateMedia?" AND "+mediaGuard(w,e,x.now()):"")+(needsMetadata?" AND (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:metadata:%')<"+metadataLimit:"")).bind(history+runId,JSON.stringify(run),key,row.value,...approvalArgs,...(gateMedia?mediaArgs(rows[0],w):[]))];
 for(const v of stmts){
  statements.push(v.stmt,e.DB.prepare(v.mutation?"UPDATE settings SET value=json_set(value,?,CASE WHEN changes()=1 THEN "+literal(v.successStatus||'updated')+" ELSE 'skipped' END) WHERE key=?":"UPDATE settings SET value=json_set(value,?,CASE WHEN changes()=1 THEN 'created' ELSE 'skipped' END,'$.created',json_extract(value,'$.created')+CASE WHEN changes()=1 THEN 1 ELSE 0 END) WHERE key=?").bind('$.results['+v.index+'].status',history+runId));
 }
 if(!mediaId)statements.push(e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND EXISTS(SELECT 1 FROM settings WHERE key=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(cursorKey,rows.length===10?rows.at(-1).id:'',key,row.value,history+runId));
 if(approval)statements.push(e.DB.prepare("UPDATE workflow_approvals SET state='approved',resolved=?,run_id=?,result_json=(SELECT value FROM settings WHERE key=?) WHERE id=? AND state='pending' AND EXISTS(SELECT 1 FROM settings WHERE key=?)").bind(time,runId,history+runId,approval.id,history+runId));
 if(job)statements.push(e.DB.prepare("UPDATE workflow_jobs SET state='succeeded',updated=?,run_id=?,result_json=(SELECT value FROM settings WHERE key=?),error=NULL,claim=NULL,lease_until=0 WHERE id=? AND state='running' AND claim=? AND EXISTS(SELECT 1 FROM settings WHERE key=?)").bind(time,runId,history+runId,job.id,job.claim,history+runId));
 // Preserve old evidence before removing the live copy; never silently prune.
 statements.push(e.DB.prepare("INSERT OR IGNORE INTO settings(key,value) SELECT 'studio:workflow-archive:'||substr(key,21),value FROM settings WHERE key LIKE 'studio:workflow-run:%' AND EXISTS(SELECT 1 FROM settings WHERE key=?) ORDER BY CAST(json_extract(value,'$.at') AS INTEGER) DESC,key DESC LIMIT 20 OFFSET 100").bind(history+runId));
 statements.push(e.DB.prepare("DELETE FROM settings WHERE key LIKE 'studio:workflow-run:%' AND EXISTS(SELECT 1 FROM settings a WHERE a.key='studio:workflow-archive:'||substr(settings.key,21) AND a.value=settings.value)").bind());
 const out=await e.DB.batch(statements);if(!out[0].meta?.changes)throw x.error('Workflow/snapshot berubah, scheduler dijeda, approval kedaluwarsa atau kapasitas history penuh. Periksa history.',409);
 let created=0;stmts.forEach((v,i)=>{if(out[1+i*2].meta?.changes){v.item.status=v.mutation?(v.successStatus||'updated'):'created';if(!v.mutation)created++}else v.item.status='skipped'});
 return {...run,created};
}
export async function workflowRoute(req,e,x,u){
 const p=u.pathname;
 if(p==='/api/studio/workflows/approvals')return approvalRoute(req,e,x,u);
 if(p==='/api/studio/workflows/jobs')return jobRoute(req,e,x,u);
 if(req.method==='GET'&&p==='/api/studio/workflows'){
  const rows=await x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:workflow:%' ORDER BY key LIMIT 30");return {rows:rows.map(r=>({id:r.key.slice(prefix.length),...parse(r.value)})),approvalReady:await approvalReady(e,x),jobsReady:await jobsReady(e,x),eventsReady:await eventsReady(e,x),collections:await collectionOptions(e,x),presets:(await presetRows(e,x)).filter(p=>p.kind==='publishing').map(({id,name,platforms})=>({id,name,platforms}))};
 }
 if(req.method==='GET'&&p==='/api/studio/workflows/history/detail'){
  const runId=u.searchParams.get('id');if(!valid(runId))throw x.error('Run ID invalid.');
  const row=await x.one(e,'SELECT value FROM settings WHERE key IN (?,?) ORDER BY key DESC LIMIT 1',history+runId,historyArchive+runId);if(!row)throw x.error('Riwayat tidak tersedia.',404);
  return {run:historyEvidence(parse(row.value))};
 }
 if(req.method==='GET'&&p==='/api/studio/workflows/history'){
  const view=u.searchParams.get('view')||'live',offset=Number(u.searchParams.get('offset')||0);if(!['live','archive'].includes(view)||!Number.isSafeInteger(offset)||offset<0||offset>=historyCapacity||offset%20!==0)throw x.error('History view/offset invalid.');
  const archived=view==='archive',pattern=(archived?historyArchive:history)+'%';
  const [rows,counts]=await Promise.all([x.all(e,"SELECT value FROM settings WHERE key LIKE ? ORDER BY CAST(json_extract(value,'$.at') AS INTEGER) DESC,key DESC LIMIT 21 OFFSET ?",pattern,offset),x.one(e,"SELECT SUM(CASE WHEN key LIKE 'studio:workflow-run:%' THEN 1 ELSE 0 END) AS live,SUM(CASE WHEN key LIKE 'studio:workflow-archive:%' THEN 1 ELSE 0 END) AS archived FROM settings WHERE key LIKE 'studio:workflow-run:%' OR key LIKE 'studio:workflow-archive:%'")]);
  return {rows:rows.slice(0,20).map(r=>historyEvidence(parse(r.value))),offset,hasMore:rows.length>20,archived,liveTotal:Number(counts.live||0),archivedTotal:Number(counts.archived||0),capacity:historyCapacity};
 }
 if(req.method==='GET'&&p==='/api/studio/workflows/events')return eventPage(e,x,u);
 if(req.method!=='POST')throw x.error('Not found.',404);
 const d=await x.body(req);
 if(p==='/api/studio/workflows/history/purge'){
  if(!valid(d.id)||d.confirm!==true||d.exported!==true)throw x.error('Konfirmasi dan ekspor bukti arsip wajib.');
  const out=await x.run(e,'DELETE FROM settings WHERE key=?',historyArchive+d.id);if(!out.meta?.changes)throw x.error('Arsip tidak ditemukan.',404);
  return {ok:true}; // explicit owner deletion only; job/approval evidence and replay IDs untouched
 }
 if(p==='/api/studio/workflows/convert-rule')return convertRule(e,x,d);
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
 if(eventTrigger(next.trigger)&&(!await jobsReady(e,x)||!await eventsReady(e,x)))throw x.error('Migration event/antrean belum diterapkan.',503);
 if(next.durableCron&&!await jobsReady(e,x))throw x.error('Migration antrean workflow belum diterapkan.',503);
 if(next.requireApproval&&!await approvalReady(e,x))throw x.error('Migration approval belum diterapkan.',503);
 const r=row?await x.run(e,'UPDATE settings SET value=? WHERE key=? AND value=?',raw,prefix+d.id,row.value):await x.run(e,"INSERT OR IGNORE INTO settings(key,value) SELECT ?,? WHERE (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:workflow:%')<30",prefix+d.id,raw);
 if(!r.meta?.changes)throw x.error('Konflik atau batas 30 workflow.',409);return {id:d.id,...next};
}
async function convertRule(e,x,d){
 if(!valid(d.id)||d.confirm!==true||!d.expected||typeof d.expected!=='object')throw x.error('Konfirmasi dan snapshot rule wajib.');
 const key='studio:rule:'+d.id,row=await x.one(e,'SELECT value FROM settings WHERE key=?',key);if(!row)throw x.error('Rule tidak ditemukan.',404);
 const r=parse(row.value);if(r.convertedTo)throw x.error('Rule sudah dikonversi.',409);
 const fields=['title','tag','minScore','enabled','platform','caption','updated'];
 if(fields.some(k=>r[k]!==d.expected[k]))throw x.error('Rule berubah. Muat ulang.',409);
 const nodes=[];if(r.tag)nodes.push({id:'tag',kind:'tag',value:r.tag});if(r.minScore)nodes.push({id:'score',kind:'score',value:r.minScore});
 nodes.push({id:'draft',kind:'draft',platform:r.platform,caption:r.caption||''});
 const w={...validate({name:r.title,enabled:r.enabled===true,trigger:'approved_scan',nodes},x),revision:1},id=x.id(),raw=JSON.stringify(w);
 const batch=await e.DB.batch([
  e.DB.prepare("INSERT OR IGNORE INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:workflow:%')<30").bind(prefix+id,raw,key,row.value),
  e.DB.prepare("UPDATE settings SET value=? WHERE key=? AND value=? AND changes()=1").bind(JSON.stringify({...r,enabled:false,convertedTo:id,updated:x.now()}),key,row.value)
 ]);
 if(!batch[0].meta?.changes||!batch[1].meta?.changes)throw x.error('Rule berubah atau kapasitas workflow penuh.',409);
 return {id,workflow:w};
}
async function eventPage(e,x,u){
 if(!await eventsReady(e,x))throw x.error('Migration event belum diterapkan.',503);
 const view=u.searchParams.get('view')||'live',offset=Number(u.searchParams.get('offset')||0);
 if(!['live','archive'].includes(view)||!Number.isSafeInteger(offset)||offset<0||offset>100000||offset%20!==0)throw x.error('Event view/offset invalid.');
 const cutoff=x.now()-eventTTL,archived=view==='archive',predicate=archived?"state!='pending' AND updated<=?":"(state='pending' OR updated>?)";
 const [rows,total]=await Promise.all([x.all(e,"SELECT id,event_type,media_id,workflow_id,workflow_json,state,created,updated,job_id,reason FROM workflow_events WHERE "+predicate+" ORDER BY id DESC LIMIT 21 OFFSET ?",cutoff,offset),x.one(e,"SELECT COUNT(*) n FROM workflow_events WHERE "+predicate,cutoff)]);
 return {rows:rows.slice(0,20),archived,offset,hasMore:rows.length>20,total:total.n,retentionDays:30};
}
async function eventSummary(e,x){
 if(!await eventsReady(e,x))return {ready:false};
 const counts=await x.all(e,"SELECT state,COUNT(*) AS total FROM workflow_events GROUP BY state");
 const rows=await x.all(e,"SELECT id,event_type,media_id,workflow_id,state,created,updated,job_id,reason FROM workflow_events ORDER BY id DESC LIMIT 20");
 return {ready:true,counts,rows};
}
// Atomic handoff: concurrent dispatchers contend on the same pending row. No
// second execution worker or lease; the existing job runner owns execution/retries.
export async function workflowEventTick(e,x){
 if(!e.MEDIA||!await jobsReady(e,x)||!await eventsReady(e,x)||!await x.one(e,"SELECT key FROM settings WHERE key='paused' AND value='0'"))return;
 const t=x.now();
 const event=await x.one(e,"SELECT v.*,m.state AS media_state FROM workflow_events v LEFT JOIN media m ON m.id=v.media_id WHERE v.state='pending' AND v.next_try<=? ORDER BY v.next_try,v.id LIMIT 1",t);
 if(!event)return;
 const finish=(state,reason)=>x.run(e,"UPDATE workflow_events SET state=?,reason=?,updated=? WHERE id=? AND state='pending' AND EXISTS(SELECT 1 FROM settings WHERE key='paused' AND value='0')",state,reason,t,event.id);
 if(event.created<=t-eventTTL){await finish('skipped','event_expired');return}
 // Bounded round-robin: waiting review rows yield for five minutes.
 if(['review','uploading'].includes(event.media_state)){await x.run(e,"UPDATE workflow_events SET next_try=?,reason='waiting_approval',updated=? WHERE id=? AND state='pending' AND next_try=? AND EXISTS(SELECT 1 FROM settings WHERE key='paused' AND value='0')",t+300,t,event.id,event.next_try);return}
 if(event.media_state!=='approved'){await finish('skipped','media_not_approved');return}
 const row=await get(e,x,event.workflow_id);
 if(!row||row.value!==event.workflow_json){await finish('skipped','workflow_changed');return}
 const w=parse(row.value);
 if(!w.enabled||w.trigger!==event.event_type||!eventTrigger(w.trigger)||w.requireApproval){await finish('skipped','workflow_ineligible');return}
 const m=await x.one(e,mediaSelect(w,e,t)+" AND m.id=?",event.media_id);
 if(!m){await finish('skipped','media_unavailable');return}
 const jobId='evt-'+event.id,snapshot=mediaSnapshot(m,w);
 if(await x.one(e,'SELECT id FROM workflow_jobs WHERE id=?',jobId)){await finish('failed','job_id_conflict');return}
 const pending="EXISTS(SELECT 1 FROM workflow_events WHERE id=? AND state='pending' AND workflow_json=?)";
 const batch=await e.DB.batch([
  e.DB.prepare("INSERT OR IGNORE INTO workflow_jobs(id,workflow_id,revision,media_id,workflow_json,media_json,state,created,updated,next_try) SELECT ?,?,?,?,?,?,'queued',?,?,? WHERE "+pending+" AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND "+mediaGuard(w,e,t)+" AND EXISTS(SELECT 1 FROM settings WHERE key='paused' AND value='0') AND "+await capacityGuard(e,x,'jobs')+" AND (SELECT COUNT(*) FROM workflow_jobs WHERE state IN ('queued','running'))<30").bind(jobId,event.workflow_id,w.revision,m.id,row.value,snapshot,t,t,t,event.id,row.value,prefix+event.workflow_id,row.value,...mediaArgs(m,w)),
  e.DB.prepare("UPDATE workflow_events SET state='dispatched',job_id=?,updated=?,reason=NULL WHERE id=? AND state='pending' AND changes()=1").bind(jobId,t,event.id)
 ]);
 if(!batch[0].meta?.changes)await x.run(e,"UPDATE workflow_events SET next_try=?,updated=?,reason='capacity_or_snapshot_changed' WHERE id=? AND state='pending' AND next_try=? AND EXISTS(SELECT 1 FROM settings WHERE key='paused' AND value='0')",t+60,t,event.id,event.next_try);
}
// One eligible media per scan, using the existing durable job queue. Deterministic
// ID binds the exact definition and media snapshot; replay and cancellation persist.
async function enqueueCron(e,x,row){
 if(!e.MEDIA||!await jobsReady(e,x)||!await x.one(e,"SELECT key FROM settings WHERE key='paused' AND value='0'"))return;
 const w=parse(row.value),id=row.key.slice(prefix.length),cursorKey='studio:workflow-cursor:'+id;
 const cur=(await x.one(e,'SELECT value FROM settings WHERE key=?',cursorKey))?.value||'';
 const rows=await x.all(e,mediaSelect(w,e,x.now())+" AND m.id>? ORDER BY m.id LIMIT 10",cur);
 let next=rows.length===10?rows.at(-1).id:'';
 for(const m of rows){
  let meta={};try{meta=parse(m.metadata)||{}}catch{}
  const trace=traverse(w,m,meta);
  let needed=false;
  for(const {action} of trace.actions){if(!await x.one(e,postHistoryQuery,m.id,action.platform)){needed=true;break}}
  if(!needed)continue;
  const snapshot=mediaSnapshot(m,w),bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([id,row.value,snapshot]))),jobId='cron-'+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  if(await x.one(e,'SELECT id FROM workflow_jobs WHERE id=?',jobId))continue;
  const t=x.now(),out=await x.run(e,"INSERT OR IGNORE INTO workflow_jobs(id,workflow_id,revision,media_id,workflow_json,media_json,state,created,updated,next_try) SELECT ?,?,?,?,?,?,'queued',?,?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND "+mediaGuard(w,e,x.now())+" AND EXISTS(SELECT 1 FROM settings WHERE key='paused' AND value='0') AND "+await capacityGuard(e,x,'jobs')+" AND (SELECT COUNT(*) FROM workflow_jobs WHERE state IN ('queued','running'))<30",jobId,id,w.revision,m.id,row.value,snapshot,t,t,t,row.key,row.value,...mediaArgs(m,w));
  if(!out.meta?.changes&&!await x.one(e,'SELECT id FROM workflow_jobs WHERE id=?',jobId))return; // capacity/stale: retain cursor
  next=m.id;break;
 }
 await x.run(e,"INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND EXISTS(SELECT 1 FROM settings WHERE key='paused' AND value='0') ON CONFLICT(key) DO UPDATE SET value=excluded.value",cursorKey,next,row.key,row.value);
}
export async function workflowTick(e,x){
 // Global minute lease: prevents overlapping cron invocations and caps work.
 if(!e.MEDIA||!await x.one(e,"SELECT key FROM settings WHERE key='paused' AND value='0'"))return;
 const t=x.now(),slot=String(Math.floor(t/300)),k='studio:workflow-tick';
 const claim=await x.run(e,"INSERT INTO settings(key,value) SELECT ?,? WHERE "+unpaused+" ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(settings.value AS INTEGER)<CAST(excluded.value AS INTEGER)",k,slot);
 if(!claim.meta?.changes)return;
 const rows=await x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:workflow:%' AND json_extract(value,'$.enabled')=1 AND json_extract(value,'$.trigger')='approved_scan' ORDER BY key LIMIT 30");
 try{if(rows.length){
 const cur=(await x.one(e,"SELECT value FROM settings WHERE key='studio:workflow-roundrobin'"))?.value||'',row=rows.find(r=>r.key>cur)||rows[0];
 if(parse(row.value).durableCron)await enqueueCron(e,x,row);
 else await execute(e,x,row.key.slice(prefix.length),row,false,null,true);
 await x.run(e,"INSERT INTO settings(key,value) VALUES('studio:workflow-roundrobin',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",row.key);
 }}catch{console.warn('Workflow scan failed')}
 try{await runRules(e,x,null,true)}catch{console.warn('Legacy rule scan failed')}
}
