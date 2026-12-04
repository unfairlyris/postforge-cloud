// Owner-only durable prompt versions and batch review. No provider calls.
const P='studio:ai-prompt:',B='studio:ai-batch:',activeCap=20,identityCap=200;
const live="COALESCE(json_extract(CASE WHEN json_valid(value) THEN value ELSE '{}' END,'$.retired'),0)!=1";
const idOK=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const clean=(v,n)=>typeof v==='string'&&v.trim().length<=n?v.trim():'';
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
const get=(e,x,k)=>x.one(e,'SELECT key,value FROM settings WHERE key=?',k);
const available="state IN ('review','approved') AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||media.id,'studio:deleting:'||media.id))";
async function source(e,x,id){
 const r=await x.one(e,"SELECT m.id,m.name,s.value AS raw FROM media m LEFT JOIN settings s ON s.key='studio:metadata:'||m.id WHERE m.id=? AND m.state IN ('review','approved') AND NOT EXISTS(SELECT 1 FROM settings WHERE key IN ('studio:trash:'||m.id,'studio:deleting:'||m.id))",id);
 const transcript=clean(parse(r?.raw)?.transcript,6000);
 if(!r||!transcript)throw x.error('Media/transkrip sumber tidak tersedia.',409);
 return {...r,transcript,digest:x.b64(await x.sha(transcript))};
}
export async function promptCatalog(e,x,builtins){
 const custom=(await x.all(e,"SELECT value FROM settings WHERE key LIKE 'studio:ai-prompt:%' AND "+live+" ORDER BY key LIMIT 20")).map(r=>parse(r.value)).filter(r=>r&&Array.isArray(r.versions)&&r.versions.length);
 const count=await x.one(e,"SELECT COUNT(*) n FROM settings WHERE key LIKE 'studio:ai-prompt:%'");
 return {promptIdentities:count.n,promptIdentityCapacity:identityCap,templates:[...builtins.map(({id,name,version,tone})=>({id,name,version,tone})),...custom.filter(r=>!r.archived).map(r=>({id:'custom-'+r.id+'-v'+r.revision,name:r.versions.at(-1).name,version:r.revision,tone:r.versions.at(-1).tone}))],customTemplates:custom,promptCapacity:20,versionCapacity:10};
}
export async function resolvePrompt(e,x,id,builtins){
 const builtin=builtins.find(t=>t.id===id);if(builtin)return builtin;
 const m=typeof id==='string'&&/^custom-([A-Za-z0-9_-]{1,80})-v([1-9]\d?)$/.exec(id);if(!m)throw x.error('Template invalid.');
 const row=await get(e,x,P+m[1]),r=parse(row?.value);
 if(!r||r.retired||r.archived||r.revision!==Number(m[2]))throw x.error('Revisi prompt berubah atau arsip. Preview ulang.',409);
 return {id,version:r.revision,...r.versions.at(-1),guardKey:row.key,guardRaw:row.value};
}
async function savePrompt(e,x,d,tones){
 if(d.confirm!==true||!['save','archive','retire'].includes(d.action)||!Number.isSafeInteger(d.revision)||d.revision<0||d.revision>10||!idOK(d.id))throw x.error('Konfirmasi, ID, revisi prompt wajib.');
 const k=P+d.id,row=await get(e,x,k),old=parse(row?.value);
 if((old?.revision||0)!==d.revision||old?.retired||(old?.archived&&d.action!=='retire')||(row&&!old))throw x.error('Revisi berubah atau arsip.',409);
 let next;
 if(d.action==='retire'){if(!old?.archived||!Array.isArray(old.versions)||!old.versions.length)throw x.error('Arsipkan prompt terlebih dahulu.',409);next={id:old.id,revision:old.revision,archived:true,retired:true,retiredAt:x.now()}}
 else if(d.action==='archive'){if(!old)throw x.error('Prompt tidak ditemukan.',404);next={...old,archived:true}}
 else{const name=clean(d.name,80),guidance=clean(d.guidance,1000);if(!name||!guidance||!tones.includes(d.tone))throw x.error('Nama, tone, guidance maks 1000 karakter wajib.');if(d.revision>=10)throw x.error('Batas revisi tercapai.',409);next={id:d.id,revision:d.revision+1,archived:false,versions:[...(old?.versions||[]),{version:d.revision+1,name,tone:d.tone,guidance,created:x.now()}]}}
 const raw=JSON.stringify(next),out=row?await x.run(e,'UPDATE settings SET value=? WHERE key=? AND value=?',raw,k,row.value):await x.run(e,"INSERT OR IGNORE INTO settings(key,value) SELECT ?,? WHERE (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:ai-prompt:%' AND "+live+")<? AND (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:ai-prompt:%')<?",k,raw,activeCap,identityCap);
 if(!out.meta?.changes)throw x.error('Revisi berubah atau kapasitas penuh.',409);return next;
}
async function usage(e,x,ids){const m=new Map();for(let i=0;i<ids.length;i+=50){const a=ids.slice(i,i+50);for(const r of await x.all(e,'SELECT id,state,reason,result_json IS NOT NULL AS has_result FROM ai_usage WHERE id IN ('+a.map(()=>'?').join(',')+')',...a))m.set(r.id,r)}return m}
function terminal(i,r){return r?['succeeded','failed'].includes(r.state):i.cancelled===true}
function publicBatch(b,m){return {id:b.id,revision:b.revision,created:b.created,retirable:b.items.every(i=>terminal(i,m.get(i.requestId))),items:b.items.map(i=>{const r=m.get(i.requestId);return {id:i.mediaId,name:i.name,requestId:i.requestId,state:r?r.state:i.cancelled?'cancelled':'pending',reason:r?.reason||null,hasResult:!!r?.has_result}})}}
export async function batchCatalog(e,x){
 const rows=(await x.all(e,"SELECT value FROM settings WHERE key LIKE 'studio:ai-batch:%' AND "+live+" ORDER BY CAST(json_extract(value,'$.created') AS INTEGER) DESC,key DESC LIMIT 20")).map(r=>parse(r.value)).filter(b=>b&&Array.isArray(b.items));
 const m=await usage(e,x,rows.flatMap(b=>b.items.map(i=>i.requestId)));return rows.map(b=>publicBatch(b,m));
}
async function getBatch(e,x,id){if(!idOK(id))throw x.error('Batch ID invalid.');const row=await get(e,x,B+id),b=parse(row?.value);if(!b||!Array.isArray(b.items))throw x.error('Batch tidak ditemukan.',404);if(b.retired)throw x.error('Batch telah dipensiunkan.',409);return {row,b}}
async function createBatch(e,x,d){
 if(d.confirm!==true||!idOK(d.id)||!Array.isArray(d.ids)||d.ids.length<1||d.ids.length>5||new Set(d.ids).size!==d.ids.length||!d.ids.every(idOK))throw x.error('Konfirmasi dan 1–5 media unik wajib.');
 const k=B+d.id,old=await get(e,x,k);
 if(old){const b=parse(old.value);if(!b||b.retired||!Array.isArray(b.items))throw x.error('Batch ID tidak dapat dipakai ulang.',409);if(JSON.stringify(b.items.map(i=>i.mediaId))!==JSON.stringify(d.ids))throw x.error('Batch ID digunakan.',409);return publicBatch(b,await usage(e,x,b.items.map(i=>i.requestId)))}
 const items=[],guards=[],args=[];
 for(const id of d.ids){const s=await source(e,x,id);items.push({mediaId:id,name:s.name,requestId:'aib-'+x.id(),digest:s.digest,cancelled:false});guards.push("EXISTS(SELECT 1 FROM media WHERE id=? AND "+available+") AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)");args.push(id,'studio:metadata:'+id,s.raw)}
 const b={id:d.id,revision:1,created:x.now(),items},out=await x.run(e,"INSERT OR IGNORE INTO settings(key,value) SELECT ?,? WHERE (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:ai-batch:%' AND "+live+")<? AND (SELECT COUNT(*) FROM settings WHERE key LIKE 'studio:ai-batch:%')<? AND "+guards.join(' AND '),k,JSON.stringify(b),activeCap,identityCap,...args);
 if(!out.meta?.changes)throw x.error('Kapasitas batch penuh atau sumber berubah.',409);return publicBatch(b,new Map());
}
async function cancelBatch(e,x,d){
 if(d.confirm!==true||!Number.isSafeInteger(d.revision))throw x.error('Konfirmasi dan revisi wajib.');
 const {row,b}=await getBatch(e,x,d.id);if(b.revision!==d.revision)throw x.error('Batch berubah.',409);
 const m=await usage(e,x,b.items.map(i=>i.requestId)),ids=b.items.filter(i=>!i.cancelled&&!m.has(i.requestId)).map(i=>i.requestId);
 if(!ids.length)return publicBatch(b,m);
 const next={...b,revision:b.revision+1,items:b.items.map(i=>ids.includes(i.requestId)?{...i,cancelled:true}:i)};
 const out=await x.run(e,'UPDATE settings SET value=? WHERE key=? AND value=? AND NOT EXISTS(SELECT 1 FROM ai_usage WHERE id IN ('+ids.map(()=>'?').join(',')+'))',JSON.stringify(next),row.key,row.value,...ids);
 if(!out.meta?.changes)throw x.error('Batch berubah atau request sudah direservasi.',409);return publicBatch(next,m);
}
async function retireBatch(e,x,d){
 if(d.confirm!==true||!Number.isSafeInteger(d.revision))throw x.error('Konfirmasi dan revisi wajib.');
 const {row,b}=await getBatch(e,x,d.id);if(b.revision!==d.revision)throw x.error('Batch berubah.',409);
 const m=await usage(e,x,b.items.map(i=>i.requestId));
 if(!b.items.every(i=>terminal(i,m.get(i.requestId))))throw x.error('Batch masih pending, reserved, atau unknown; tidak dapat dipensiunkan.',409);
 const next={id:b.id,revision:b.revision,created:b.created,retired:true,retiredAt:x.now(),items:b.items.map(i=>({requestId:i.requestId,cancelled:i.cancelled===true}))};
 // Exact settings CAS and terminal-state fence in the same UPDATE. No deletion of ledger or request IDs.
 const out=await x.run(e,"UPDATE settings SET value=? WHERE key=? AND value=? AND NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN ai_usage a ON a.id=json_extract(j.value,'$.requestId') WHERE (a.id IS NOT NULL AND a.state NOT IN ('succeeded','failed')) OR (a.id IS NULL AND COALESCE(json_extract(j.value,'$.cancelled'),0)!=1))",JSON.stringify(next),row.key,row.value,JSON.stringify(b.items));
 if(!out.meta?.changes)throw x.error('Batch berubah.',409);return {id:b.id,retired:true};
}
async function item(e,x,batchId,mediaId){
 const {row,b}=await getBatch(e,x,batchId),i=b.items.find(i=>i.mediaId===mediaId);
 if(!i||i.cancelled)throw x.error('Item batch tidak tersedia/dibatalkan.',409);
 const s=await source(e,x,i.mediaId);if(s.digest!==i.digest)throw x.error('Transkrip berubah. Buat batch baru.',409);
 return {row,b,i,s};
}
export async function bindBatch(e,x,d){
 if(d.batchId===undefined){if(typeof d.id==='string'&&d.id.startsWith('aib-'))throw x.error('Request ID batch reserved.');return null}
 if(d.mode!=='variants'||!idOK(d.sourceId))throw x.error('Batch memerlukan media dan mode variants.');
 const {row,b,i,s}=await item(e,x,d.batchId,d.sourceId);
 if(clean(d.transcript,10000)!==s.transcript||(d.id!==undefined&&d.id!==i.requestId))throw x.error('Snapshot transkrip atau request ID batch tidak cocok.',409);
 return {id:b.id,requestId:i.requestId,guardKey:row.key,guardRaw:row.value,sourceKey:'studio:metadata:'+s.id,sourceRaw:s.raw,mediaId:s.id};
}
export function workspacePath(p){return ['/api/studio/ai/templates','/api/studio/ai/batches','/api/studio/ai/batches/item'].includes(p)}
export async function workspaceRoute(req,e,x,u,d,tones){
 const p=u.pathname;
 if(p.endsWith('/templates')&&req.method==='POST')return savePrompt(e,x,d,tones);
 if(p.endsWith('/batches')&&req.method==='POST'){if(d.action==='create')return createBatch(e,x,d);if(d.action==='cancel')return cancelBatch(e,x,d);if(d.action==='retire')return retireBatch(e,x,d);throw x.error('Action batch invalid.')}
 if(p.endsWith('/batches/item')&&req.method==='GET'){const {i,s}=await item(e,x,u.searchParams.get('id'),u.searchParams.get('mediaId'));if(await x.one(e,'SELECT id FROM ai_usage WHERE id=?',i.requestId))throw x.error('Request sudah direservasi. Buka riwayat.',409);return {id:s.id,transcript:s.transcript,requestId:i.requestId}}
 throw x.error('Not found.',404);
}
