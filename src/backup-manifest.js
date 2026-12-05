// Owner-only, bounded recovery evidence. No executable state or credential restore.
const format='postforge-workspace-v2',limit=10,encoder=new TextEncoder();
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
const scalar=v=>v===null||typeof v==='boolean'||typeof v==='string'||typeof v==='number'&&Number.isFinite(v);
const pick=(v,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(v||{},k)&&scalar(v[k])).map(k=>[k,v[k]]));
const arr=(v,max,fn)=>Array.isArray(v)?v.slice(0,max).map(fn):[];
const platforms=['youtube','instagram','facebook','tiktok'];
const overrides=(v,keys)=>Object.fromEntries(platforms.filter(p=>v?.[p]).map(p=>[p,pick(v[p],keys)]));
const platformList=v=>arr(v,4,p=>platforms.includes(p)?p:null).filter(Boolean);
const snapshot=v=>({...pick(v,['mediaId','accountId','title','caption','privacy','mode','scheduled','madeForKids','postId']),platforms:platformList(v?.platforms),overrides:overrides(v?.overrides,['title','caption','privacy','scheduled']),...(v?.base?{base:pick(v.base,['title','caption','privacy','due','updated','state','made_for_kids'])}:{})});
const definition=v=>({...pick(v,['name','revision','enabled','trigger','requireApproval','durableCron','created','updated']),nodes:arr(v?.nodes,8,n=>pick(n,['id','kind','value','platform','caption'])),...(v?.graph?{graph:{...pick(v.graph,['entry']),edges:arr(v.graph.edges,16,n=>pick(n,['from','to','port'])),layout:Object.fromEntries(Object.entries(v.graph.layout||{}).filter(([k])=>valid(k)).slice(0,8).map(([k,n])=>[k,pick(n,['x','y'])]))}}:{})});
const config=v=>({...pick(v,['cleanup','timezone','dailyTarget','revision','enabled','dailyCap','accountCap','gapMinutes']),...(Array.isArray(v?.slots)?{slots:arr(v.slots,100,n=>pick(n,['id','platform','accountId','weekday','minute','enabled'])),exceptions:arr(v.exceptions,100,n=>typeof n==='string'?n:null).filter(Boolean)}:{})});
const table=(name,id,cols,extra='')=>({table:name,sql:"SELECT "+id+" AS id,json_object("+cols.map(k=>"'"+k+"',"+k).join(',')+extra+") AS raw FROM "+name,clean:v=>v});
const setting=(where,clean)=>({sql:"SELECT key AS id,CASE WHEN length(value)<=262144 THEN value ELSE NULL END AS raw FROM settings WHERE "+where,clean});
const prefix=(p,clean)=>setting("key LIKE 'studio:"+p+":%'",clean);
const fields=keys=>v=>pick(v,keys);
const categories={
 media:{...table('media','id',['name','size','state','created','deleted','source'],",'trashed',EXISTS(SELECT 1 FROM settings WHERE key='studio:trash:'||media.id),'incompleteTransfer',EXISTS(SELECT 1 FROM settings WHERE key='studio:upload:'||media.id),'deleting',EXISTS(SELECT 1 FROM settings WHERE key='studio:deleting:'||media.id)"),clean:v=>({...v,name:typeof v.name==='string'?v.name.split(/[\\/]/).pop().slice(0,250):'',source:['browser','openshorts','worker'].includes(v.source)?v.source:'other'})},
 posts:table('posts','id',['media_id','platform','title','caption','privacy','due','state','updated','made_for_kids','attempts','offset'],",'remoteEvidence',CASE WHEN remote_id IS NOT NULL OR session IS NOT NULL OR EXISTS(SELECT 1 FROM settings WHERE key='studio:remote:'||posts.id) THEN 1 ELSE 0 END,'leased',CASE WHEN lease>0 THEN 1 ELSE 0 END"),
 ideas:prefix('idea',fields(['title','notes','updated'])),
 templates:prefix('template',fields(['title','caption','updated'])),
 metadata:prefix('metadata',fields(['tags','score','duration','updated'])),
 rules:prefix('rule',fields(['title','enabled','platform','caption','tag','minScore','created','updated','convertedTo'])),
 collections:prefix('collection',fields(['name','parentId','depth'])),
 memberships:prefix('media-collection',v=>arr(v,20,k=>valid(k)?k:null).filter(Boolean)),
 presets:prefix('preset',v=>({...pick(v,['kind','name','favorite','category','hashtags','privacy','accountId','title','caption']),platforms:platformList(v?.platforms),overrides:overrides(v?.overrides,['title','caption'])})),
 cloudDrafts:prefix('cloud-draft',v=>({...pick(v,['revision','created','updated']),snapshot:snapshot(v?.snapshot),history:arr(v?.history,5,h=>({...pick(h,['revision','created','updated','at']),snapshot:snapshot(h?.snapshot)}))})),
 sidecars:prefix('asset',v=>({...pick(v,['group','width','height','duration','fps','codec','updated']),coverType:['image/png','image/jpeg','image/webp'].includes(v?.cover?.type)?v.cover.type:null,subtitleFormat:['srt','vtt'].includes(v?.subtitle?.format)?v.subtitle.format:null})),
 configuration:setting("key IN ('studio:prefs','studio:recurring-slots','studio:schedule-policy')",config),
 workflows:prefix('workflow',definition),
 workflowHistory:setting("key LIKE 'studio:workflow-run:%' OR key LIKE 'studio:workflow-archive:%'",v=>({...pick(v,['id','workflowId','name','revision','at','automatic','evidence','created','approvalId','jobId','eventId']),definition:definition(v?.definition),results:arr(v?.results,100,n=>pick(n,['id','mediaId','postId','status','platform']))})),
 workflowJobs:table('workflow_jobs','id',['workflow_id','revision','media_id','state','attempts','retries','created','updated','run_id']),
 workflowApprovals:table('workflow_approvals','id',['workflow_id','revision','media_id','state','created','resolved','run_id']),
 workflowEvents:table('workflow_events','CAST(id AS TEXT)',['event_type','media_id','workflow_id','state','created','updated','job_id']),
 workflowArchives:table('workflow_archives',"kind||':'||record_id",['kind','record_id','archived_at'])
};
function canonical(v,depth=0){
 if(depth>24)throw Error('Manifest nesting too deep.');
 if(scalar(v))return JSON.stringify(v);
 if(Array.isArray(v))return '['+v.map(n=>canonical(n,depth+1)).join(',')+']';
 if(v&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k],depth+1)).join(',')+'}';
 throw Error('Invalid manifest.');
}
const digest=async(x,v)=>x.b64(await x.sha(canonical(v)));
export async function backupManifest(e,x,u){
 const category=u.searchParams.get('category')||'media',cursor=u.searchParams.get('cursor')||'';
 if(!Object.hasOwn(categories,category)||cursor.length>200)throw x.error('Kategori/cursor invalid.');
 const c=categories[category],available=!c.table||!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='table' AND name=?",c.table);
 const raw=available?await x.all(e,"SELECT id,raw FROM ("+c.sql+") WHERE id>? ORDER BY id LIMIT ?",cursor,limit+1):[];
 const rows=raw.slice(0,limit).map(r=>{const v=parse(r.raw);if(v===null)return {id:r.id,omitted:'invalid_or_oversized_source'};const value=c.clean(v);return encoder.encode(JSON.stringify(value)).length>20000?{id:r.id,omitted:'oversized_projection'}:{id:r.id,value}});
 const m={format,category,available,created:x.now(),consistency:'single_statement_page_not_global_snapshot',cursor,nextCursor:raw.length>limit?rows.at(-1).id:null,rows};
 return {...m,checksum:await digest(x,m)};
}
async function validateManifest(x,m){
 if(!m||m.format!==format||!['ideas','templates'].includes(m.category)||m.available!==true||m.consistency!=='single_statement_page_not_global_snapshot'||typeof m.cursor!=='string'||m.cursor.length>200||!(m.nextCursor===null||typeof m.nextCursor==='string'&&m.nextCursor.length<=200)||!Number.isSafeInteger(m.created)||!Array.isArray(m.rows)||m.rows.length<1||m.rows.length>limit||typeof m.checksum!=='string'||Object.keys(m).some(k=>!['format','category','available','created','consistency','cursor','nextCursor','rows','checksum'].includes(k)))throw x.error('Manifest ide/template invalid.');
 const {checksum,...core}=m;let actual;try{actual=await digest(x,core)}catch{throw x.error('Manifest invalid.')}
 if(actual!==checksum)throw x.error('Checksum manifest tidak cocok.');
 const idea=m.category==='ideas',p=idea?'studio:idea:':'studio:template:',cap=idea?200:100,ids=new Set();
 const records=m.rows.map(r=>{if(!r||typeof r.id!=='string'||!r.id.startsWith(p)||!valid(r.id.slice(p.length))||ids.has(r.id))throw x.error('ID record invalid atau duplikat.');ids.add(r.id);
 const v=r.value,k=idea?'notes':'caption',ok=v&&typeof v==='object'&&!Array.isArray(v)&&typeof v.title==='string'&&v.title.trim().length>0&&v.title.length<=100&&typeof v[k]==='string'&&v[k].length<=(idea?4000:4500)&&(idea||v[k].trim().length>0);
 return {id:r.id,value:ok?{title:v.title.trim(),[k]:v[k].trim()}:null}});
 return {records,p,cap};
}
async function preview(e,x,m){
 const {records,p,cap}=await validateManifest(x,m);
 const existing=await x.all(e,"SELECT key FROM settings WHERE key IN ("+records.map(()=>'?').join(',')+")",...records.map(r=>r.id)),seen=new Set(existing.map(r=>r.key));
 const n=await x.one(e,'SELECT COUNT(*) AS n FROM settings WHERE key LIKE ?',p+'%'),remaining=Math.max(0,cap-Number(n.n));
 const rows=records.map(r=>({id:r.id,title:r.value?.title||'',status:!r.value?'invalid':seen.has(r.id)?'conflict':'new'}));
 const state={checksum:m.checksum,remaining,rows};
 return {records,p,cap,state:{...state,previewDigest:await digest(x,state)}};
}
export async function restoreManifest(req,e,x,apply=false){
 const d=await x.body(req),v=await preview(e,x,d.manifest);
 if(!apply)return v.state;
 if(d.confirm!==true||d.previewDigest!==v.state.previewDigest||!Array.isArray(d.ids)||!d.ids.length||d.ids.length>limit||new Set(d.ids).size!==d.ids.length||d.ids.some(id=>!v.state.rows.some(r=>r.id===id&&r.status==='new'))||d.ids.length>v.state.remaining)throw x.error('Preview berubah atau pilihan tidak valid.',409);
 const records=v.records.filter(r=>d.ids.includes(r.id)).map(r=>({id:r.id,raw:JSON.stringify({...r.value,updated:x.now()})})),raw=JSON.stringify(records);
 const result=await x.run(e,"INSERT INTO settings(key,value) SELECT json_extract(value,'$.id'),json_extract(value,'$.raw') FROM json_each(?) WHERE NOT EXISTS(SELECT 1 FROM settings WHERE key IN (SELECT json_extract(value,'$.id') FROM json_each(?))) AND (SELECT COUNT(*) FROM settings WHERE key LIKE ?)<=?",raw,raw,v.p+'%',v.cap-records.length);
 if(result.meta?.changes!==records.length)throw x.error('Record atau kapasitas berubah. Preview ulang.',409);
 try{await x.audit(e,'restore_manifest',String(records.length))}catch{}
 return {restored:records.length,rows:records.map(r=>({id:r.id,status:'restored'}))};
}
