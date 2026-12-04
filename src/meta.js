import {workspaceZone} from './timezone.js';
import {providerActivationGuard,localCancelGuard} from './schedule-policy.js';
// Meta Facebook Login for Business; opt-in Reel jobs only.
const numeric=v=>typeof v==='string'&&/^\d{1,32}$/.test(v);
const kind=v=>v==='instagram'||v==='facebook';
const validTarget=v=>typeof v==='string'&&/^(instagram|facebook):\d{1,32}$/.test(v);
const configured=e=>!!(e.META_APP_ID&&e.META_APP_SECRET&&e.META_LOGIN_CONFIG_ID&&/^v\d{1,2}\.0$/.test(e.META_GRAPH_VERSION||''));
const get=async(e,x,k)=>(await x.one(e,'SELECT value FROM settings WHERE key=?',k))?.value;
const put=(e,x,k,v)=>x.run(e,'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',k,v);
const read=v=>{try{return JSON.parse(v)}catch{return null}};
const safeId=(v,x)=>{if(!numeric(v))throw x.error('Meta ID invalid.',502);return v};
const tokenKey=a=>'meta:'+a;
const infoKey=a=>'studio:meta-account:'+a;
const targetKey=id=>'studio:meta-target:'+id;
const graph=(e,path)=>'https://graph.facebook.com/'+e.META_GRAPH_VERSION+'/'+path;
async function response(r,x){let v;try{v=await r.json()}catch{}if(!r.ok||!v||v.error)throw x.error('Meta API menolak permintaan ('+r.status+'). Periksa izin dan status di Meta.',502);return v;}
async function call(e,x,path,token,params=null){
 if(!configured(e))throw x.error('Meta belum dikonfigurasi.',503);
 const u=new URL(graph(e,path)),opts={headers:{Authorization:'Bearer '+token},redirect:'error'};
 if(params){opts.method='POST';opts.body=new URLSearchParams(params)}
 return response(await (e.PF_FETCH||fetch)(u,opts),x);
}
async function pageIdentity(e,x,token){
 const p=await call(e,x,'me?fields=id,name,instagram_business_account{id,username}',token);
 return {pageId:safeId(p.id,x),pageName:String(p.name||p.id).slice(0,150),igId:numeric(p.instagram_business_account?.id)?p.instagram_business_account.id:null,igName:String(p.instagram_business_account?.username||'').slice(0,150)};
}
export async function metaSnapshot(e,x){
 const [rows,keys]=await Promise.all([x.all(e,"SELECT key,value FROM settings WHERE key LIKE 'studio:meta-account:%' ORDER BY key LIMIT 60"),x.all(e,"SELECT key FROM oauth WHERE key LIKE 'meta:%'")]);
 const tokens=new Set(keys.map(k=>k.key));
 return {configured:configured(e),accounts:rows.flatMap(r=>{const v=read(r.value),target=r.key.slice('studio:meta-account:'.length);return v&&validTarget(target)?[{target,platform:v.platform,id:v.id,title:v.title,verifiedAt:v.verifiedAt,analysisTask:v.analysisTask===true,connected:tokens.has(tokenKey(target))}]:[]})};
}
export async function metaRoute(req,e,x,u){
 const p=u.pathname,method=req.method;
 if(p==='/api/studio/meta'&&method==='GET')return metaSnapshot(e,x);
 if(!configured(e))throw x.error('Set META_APP_ID, META_APP_SECRET, META_LOGIN_CONFIG_ID dan META_GRAPH_VERSION.',503);
 if(p==='/api/studio/meta/start'&&method==='POST'){
  await x.body(req);const state=x.random();
  await put(e,x,'studio:meta-oauth-state',await x.seal(e,{state,exp:x.now()+600}));
  const url=new URL('https://www.facebook.com/'+e.META_GRAPH_VERSION+'/dialog/oauth');
  url.search=new URLSearchParams({client_id:e.META_APP_ID,config_id:e.META_LOGIN_CONFIG_ID,redirect_uri:e.APP_ORIGIN+'/api/studio/meta/callback',response_type:'code',override_default_response_type:'true',state});
  return {url:url.href};
 }
 if(p==='/api/studio/meta/callback'&&method==='GET'){
  const raw=await get(e,x,'studio:meta-oauth-state');if(!raw)throw x.error('OAuth state invalid.',403);
  const s=await x.unseal(e,raw),code=u.searchParams.get('code');
  if(s.exp<x.now()||!code||!await x.equal(s.state,u.searchParams.get('state')))throw x.error('OAuth state invalid.',403);
  const consumed=await x.run(e,"DELETE FROM settings WHERE key='studio:meta-oauth-state' AND value=?",raw);if(!consumed.meta?.changes)throw x.error('OAuth state consumed.',403);
  const tokenUrl=new URL(graph(e,'oauth/access_token'));
  tokenUrl.search=new URLSearchParams({client_id:e.META_APP_ID,client_secret:e.META_APP_SECRET,redirect_uri:e.APP_ORIGIN+'/api/studio/meta/callback',code});
  const t=await response(await (e.PF_FETCH||fetch)(tokenUrl,{redirect:'error'}),x);
  if(typeof t.access_token!=='string')throw x.error('Meta token tidak tersedia.',502);
  const long=new URL(graph(e,'oauth/access_token'));long.search=new URLSearchParams({grant_type:'fb_exchange_token',client_id:e.META_APP_ID,client_secret:e.META_APP_SECRET,fb_exchange_token:t.access_token});
  const l=await response(await (e.PF_FETCH||fetch)(long,{redirect:'error'}),x);
  if(typeof l.access_token!=='string')throw x.error('Meta long-lived token tidak tersedia.',502);
  const list=await call(e,x,'me/accounts?fields=id,name,access_token,tasks,instagram_business_account{id,username}&limit=25',l.access_token);
  const pages=(Array.isArray(list.data)?list.data:[]).filter(v=>numeric(v.id)&&typeof v.access_token==='string').slice(0,25).map(v=>({id:v.id,name:String(v.name||v.id).slice(0,150),token:v.access_token,analysisTask:Array.isArray(v.tasks)&&v.tasks.includes('ANALYZE'),igId:numeric(v.instagram_business_account?.id)?v.instagram_business_account.id:null,igName:String(v.instagram_business_account?.username||'').slice(0,150)}));
  await put(e,x,'studio:meta-candidates',await x.seal(e,{exp:x.now()+600,pages}));
  return {redirect:e.APP_ORIGIN+'/#settings'};
 }
 if(p==='/api/studio/meta/candidates'&&method==='GET'){
  const raw=await get(e,x,'studio:meta-candidates'),v=raw?await x.unseal(e,raw):null;
  return {pages:v&&v.exp>=x.now()?v.pages.map(({token,...p})=>p):[]};
 }
 if(p==='/api/studio/meta/connect'&&method==='POST'){
  const d=await x.body(req);if(!numeric(d.pageId)||!kind(d.platform)||d.confirm!==true)throw x.error('Konfirmasi akun wajib.');
  const raw=await get(e,x,'studio:meta-candidates'),v=raw?await x.unseal(e,raw):null,page=v&&v.exp>=x.now()?v.pages.find(p=>p.id===d.pageId):null;
  if(!page)throw x.error('Login Meta kembali untuk memilih akun.',409);
  const identity=await pageIdentity(e,x,page.token);
  if(identity.pageId!==page.id)throw x.error('Page token mismatch.',409);
  const id=d.platform==='facebook'?identity.pageId:identity.igId;if(!numeric(id))throw x.error('Instagram profesional belum terhubung ke Page.',409);
  const target=d.platform+':'+id,account={platform:d.platform,id,pageId:identity.pageId,title:d.platform==='facebook'?identity.pageName:identity.igName||id,verifiedAt:x.now(),analysisTask:page.analysisTask===true};
  const prior=read(await get(e,x,infoKey(target)));if(prior&&prior.pageId!==identity.pageId)throw x.error('Page terikat berbeda.',409);
  const count=await x.one(e,"SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'studio:meta-account:%'");if(!prior&&count.n>=60)throw x.error('Batas akun Meta tercapai.',409);
  await e.DB.batch([e.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(infoKey(target),JSON.stringify(account)),e.DB.prepare('INSERT INTO oauth(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(tokenKey(target),await x.seal(e,{token:page.token,pageId:identity.pageId,id}))]);
  return {ok:true};
 }
 if(p==='/api/studio/meta/disconnect'&&method==='POST'){
  const d=await x.body(req);if(!validTarget(d.target)||d.confirm!==true)throw x.error('Konfirmasi wajib.');
  const result=await x.run(e,"DELETE FROM oauth WHERE key=? AND NOT EXISTS(SELECT 1 FROM posts WHERE state IN ('scheduled','uploading','processing','review') AND EXISTS(SELECT 1 FROM settings WHERE key='studio:meta-target:'||posts.id AND value=?))",tokenKey(d.target),d.target);
  if(!result.meta?.changes&&await x.one(e,'SELECT key FROM oauth WHERE key=?',tokenKey(d.target)))throw x.error('Akun masih memiliki job aktif.',409);return {ok:true};
 }
 if(p==='/api/studio/meta/enable'&&method==='POST'){
  const d=await x.body(req);if(typeof d.id!=='string'||!validTarget(d.target)||d.confirm!==true)throw x.error('Konfirmasi publikasi public wajib.');
  const platform=d.target.split(':')[0],a=read(await get(e,x,infoKey(d.target)));
  if(!a||!await x.one(e,'SELECT key FROM oauth WHERE key=?',tokenKey(d.target)))throw x.error('Akun target belum terhubung.',409);
  const guard="id=? AND platform=? AND state='manual' AND privacy='public' AND "+localCancelGuard+" AND EXISTS(SELECT 1 FROM media WHERE media.id=posts.media_id AND media.state='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:trash:'||media.id)) AND EXISTS(SELECT 1 FROM oauth WHERE key=?) AND NOT EXISTS(SELECT 1 FROM settings WHERE key='studio:meta-target:'||posts.id)";
  const scheduled=await x.one(e,"SELECT due FROM posts WHERE id=?",d.id);if(!scheduled)throw x.error('Post tidak ditemukan.',404);
  const policy=providerActivationGuard(d.target,scheduled.due,await workspaceZone(e,x));
  const rows=await e.DB.batch([e.DB.prepare("UPDATE posts SET state='scheduled',updated=? WHERE "+guard+" AND "+policy.sql).bind(x.now(),d.id,platform,tokenKey(d.target),...policy.args),e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE changes()=1").bind(targetKey(d.id),d.target)]);
  if(!rows[0].meta?.changes||!rows[1].meta?.changes)throw x.error('Pilih job manual public yang belum diunggah.',409);return {ok:true};
 }
 if(p==='/api/studio/meta/reconcile'&&method==='POST'){
  const d=await x.body(req);if(typeof d.id!=='string'||!d.id||d.confirm!==true)throw x.error('Konfirmasi pemeriksaan status wajib.');
  const post=await x.one(e,"SELECT * FROM posts WHERE id=? AND platform IN ('instagram','facebook') AND state='review' AND lease=0",d.id);
  if(!post||!post.session)throw x.error('Job tidak memiliki sesi untuk rekonsiliasi.',409);
  const s=await x.unseal(e,post.session),ig=post.platform==='instagram';
  if(!s||!['verify','publish_intent'].includes(s.phase)||!numeric(s.id))throw x.error('Tidak ada bukti publikasi yang dapat diperiksa. Periksa platform.',409);
  const {token,account}=await access(e,x,post),target=post.platform+':'+account.id;
  const remoteId=ig?s.remoteId:(s.remoteId||s.id);
  if(post.remote_id&&post.remote_id!==remoteId)throw x.error('Remote ID tidak cocok.',409);
  // Read-only provider operation; do not repeat create, upload or publish.
  const v=await call(e,x,safeId(ig?s.id:remoteId,x)+(ig?'?fields=status_code':'?fields=status'),token);
  const status=String(ig?v.status_code:v.status?.publishing_phase?.publish_status||'unknown').slice(0,50);
  const done=ig?status==='PUBLISHED':status==='published';
  if(!done||!numeric(remoteId))return {verified:false,status,reason:done?'remote_id_missing':'not_published'};
  const guard="id=? AND state='review' AND lease=0 AND session=? AND (remote_id IS NULL OR remote_id=?) AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND NOT EXISTS(SELECT 1 FROM posts q WHERE q.platform=posts.platform AND q.remote_id=? AND q.id!=posts.id)";
  const args=[post.id,post.session,remoteId,targetKey(post.id),target,remoteId];
  const evidence={at:x.now(),remoteId,accountId:account.id,state:'published',reconciled:true};
  const rows=await e.DB.batch([e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM posts WHERE "+guard+") ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind('studio:remote:'+post.id,JSON.stringify(evidence),...args),e.DB.prepare("UPDATE posts SET state='published',remote_id=?,error=NULL,next_try=0,updated=? WHERE "+guard+" AND changes()=1").bind(remoteId,x.now(),...args)]);
  if(!rows[0].meta?.changes||!rows[1].meta?.changes)throw x.error('Job atau identitas remote berubah.',409);
  await x.audit(e,'meta_reconciled',post.id);return {verified:true,status,remoteId};
 }
 throw x.error('Not found.',404);
}
export async function metaTargetAccess(e,x,target){
 if(!validTarget(target))throw x.error('Meta target invalid.',409);
 const account=read(await get(e,x,infoKey(target))),row=await x.one(e,'SELECT value FROM oauth WHERE key=?',tokenKey(target));
 if(!account||!row)throw x.error('Meta target disconnected.',409);
 const saved=await x.unseal(e,row.value);
 if(!saved||saved.id!==account.id||saved.pageId!==account.pageId||target!==account.platform+':'+account.id||!numeric(account.pageId)||typeof saved.token!=='string'||!saved.token)throw x.error('Meta identity mismatch.',409);
 return {token:saved.token,account,credential:row.value};
}
async function access(e,x,p){
 const target=await get(e,x,targetKey(p.id));if(!validTarget(target)||!target.startsWith(p.platform+':'))throw x.error('Meta target invalid.',409);
 const {token,account}=await metaTargetAccess(e,x,target);
 const identity=await pageIdentity(e,x,token);
 if(identity.pageId!==account.pageId||(p.platform==='instagram'&&identity.igId!==account.id))throw x.error('Meta identity mismatch.',409);
 return {token,account};
}
function uploadUrl(uri,x){let u;try{u=new URL(uri)}catch{throw x.error('Meta upload URL invalid.',502)}if(u.protocol!=='https:'||u.hostname!=='rupload.facebook.com'||u.port||u.username||u.password||u.search||u.hash||!/^\/(video-upload|ig-api-upload)\//.test(u.pathname))throw x.error('Meta upload URL invalid.',502);return u.href;}
export async function metaJob(e,x,p){
 const {token,account}=await access(e,x,p);
 const ig=p.platform==='instagram',edge=account.id+(ig?'/media':'/video_reels');
 const m=await x.one(e,"SELECT id,size FROM media WHERE id=? AND state='approved'",p.media_id);if(!m)throw x.error('Media tidak tersedia.',409);
 let s=p.session?await x.unseal(e,p.session):null;
 const save=async(v,state='uploading',offset=p.offset)=>{const res=await x.run(e,"UPDATE posts SET session=?,state=?,offset=?,next_try=?,updated=? WHERE id=? AND lease=?",await x.seal(e,v),state,offset,x.now()+60,x.now(),p.id,p.lease);if(!res.meta?.changes)throw x.error('Job lease berubah.',409);};
 const review=async(message)=>{await x.run(e,"UPDATE posts SET state='review',error=?,updated=? WHERE id=? AND lease=?",message,x.now(),p.id,p.lease);};
 if(s?.phase?.endsWith('_intent'))return review('Meta: hasil operasi tidak pasti. Periksa platform; tidak diulang otomatis.');
 if(!s){
  await save({phase:'create_intent'});
  const v=await call(e,x,edge,token,ig?{media_type:'REELS',upload_type:'resumable',caption:p.caption.slice(0,2200),share_to_feed:'true'}:{upload_phase:'start'});
  const id=safeId(ig?v.id:v.video_id,x),uri=uploadUrl(ig?v.uri:v.upload_url,x);
  await save({phase:'upload',id,uri});return;
 }
 if(s.phase==='upload'){
  const uri=uploadUrl(s.uri,x),object=await e.MEDIA.get(m.id);if(!object)throw x.error('Media tidak tersedia.',409);
  await save({...s,phase:'upload_intent'});
  const v=await response(await (e.PF_FETCH||fetch)(uri,{method:'POST',headers:{Authorization:'OAuth '+token,offset:'0',file_size:String(m.size),'content-type':'application/octet-stream'},body:object.body,redirect:'error'}),x);
  if(v.success!==true)throw x.error('Meta upload tidak terkonfirmasi.',502);
  await save({...s,phase:ig?'poll':'finish'},'processing',m.size);return;
 }
 if(s.phase==='poll'){
  const v=await call(e,x,safeId(s.id,x)+'?fields=status_code',token);
  if(v.status_code==='FINISHED'){await save({...s,phase:'finish'},'processing',m.size);return}
  if(v.status_code!=='IN_PROGRESS')return review('Instagram container: '+String(v.status_code||'unknown').slice(0,50));
  if((s.polls||0)>=9)return review('Instagram processing timeout.');
  await save({...s,polls:(s.polls||0)+1},'processing',m.size);return;
 }
 if(s.phase==='finish'){
  await save({...s,phase:'publish_intent'},'processing',m.size);
  const v=await call(e,x,ig?account.id+'/media_publish':edge,token,ig?{creation_id:s.id}:{upload_phase:'finish',video_id:s.id,video_state:'PUBLISHED',description:p.caption,title:p.title});
  const remoteId=ig?safeId(v.id,x):s.id;if(!ig&&v.success!==true)throw x.error('Facebook publish tidak terkonfirmasi.',502);
  await save({...s,phase:'verify',remoteId},'processing',m.size);return;
 }
 if(s.phase==='verify'){
  let done=false;
  if(ig){const v=await call(e,x,safeId(s.id,x)+'?fields=status_code',token);done=v.status_code==='PUBLISHED';if(['ERROR','EXPIRED'].includes(v.status_code))return review('Instagram container: '+v.status_code);}
  else{const v=await call(e,x,safeId(s.remoteId,x)+'?fields=status',token);done=v.status?.publishing_phase?.publish_status==='published';if(v.status?.publishing_phase?.publish_status==='error'||v.status?.video_status==='error')return review('Facebook publishing failed.');}
  if(!done){if((s.verifies||0)>=9)return review('Meta publication belum terverifikasi.');await save({...s,verifies:(s.verifies||0)+1},'processing',m.size);return;}
  const evidence={at:x.now(),remoteId:s.remoteId,accountId:account.id,state:'published'};
  await e.DB.batch([e.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM posts WHERE id=? AND lease=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind('studio:remote:'+p.id,JSON.stringify(evidence),p.id,p.lease),e.DB.prepare("UPDATE posts SET state='published',remote_id=?,error=NULL,next_try=0,updated=? WHERE id=? AND lease=?").bind(s.remoteId,x.now(),p.id,p.lease)]);return;
 }
 return review('Meta job phase invalid.');
}

export {configured as metaConfigured};
