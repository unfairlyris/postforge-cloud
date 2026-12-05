// No user-supplied URLs. Egress must be a separately verified service binding.
const types=['draft.created','schedule.requested','schedule.approved','schedule.rejected'];
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const deliveryId=v=>typeof v==='string'&&/^[A-Za-z0-9_:-]{1,240}$/.test(v);
const parse=v=>{try{return JSON.parse(v)}catch{return null}};
const enc=new TextEncoder();
const dests=e=>{const a=parse(e.WEBHOOK_DESTINATIONS||'[]');return Array.isArray(a)&&a.length<=10&&a.every(valid)?[...new Set(a)]:[]};
const ready=async(e,x)=>!!await x.one(e,"SELECT name FROM sqlite_master WHERE type='table' AND name='webhook_deliveries'")&&(await x.one(e,"SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger' AND name IN ('webhook_external_insert','webhook_external_update')"))?.n===2;
const configured=e=>e.ENABLE_WEBHOOKS==='1'&&typeof e.WEBHOOK_EGRESS?.fetch==='function'&&dests(e).length>0;
const asHex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
async function hmac(secret){return crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify'])}
export async function signWebhook(secret,timestamp,id,body){return 'v1='+asHex(await crypto.subtle.sign('HMAC',await hmac(secret),enc.encode(timestamp+'.'+id+'.'+body)))}
export async function verifyWebhook(secret,timestamp,id,body,signature,now){
 if(!Number.isSafeInteger(timestamp)||Math.abs(now-timestamp)>300||!deliveryId(id)||typeof signature!=='string'||!/^v1=[a-f0-9]{64}$/.test(signature)||typeof body!=='string'||body.length>4096||parse(body)?.deliveryId!==id)return false;
 const bytes=Uint8Array.from(signature.slice(3).match(/../g),h=>parseInt(h,16));return crypto.subtle.verify('HMAC',await hmac(secret),bytes,enc.encode(timestamp+'.'+id+'.'+body));
}
const pub=s=>({id:s.id,destinationId:s.destination_id,events:parse(s.events_json),enabled:s.enabled===1,revision:s.revision,created:s.created,updated:s.updated});
export async function webhookRoute(req,e,x,u){
 const available=await ready(e,x),active=configured(e);
 if(req.method==='GET'){
  if(!available)return {ready:false,configured:false,types,destinations:[],subscriptions:[],deliveries:[],events:[]};
  const [subs,deliveries,events]=await Promise.all([x.all(e,'SELECT * FROM webhook_subscriptions ORDER BY created DESC,id LIMIT 20'),x.all(e,'SELECT id,event_id,subscription_id,revision,state,attempts,created,updated,next_try,reason FROM webhook_deliveries ORDER BY created DESC,id LIMIT 20'),x.all(e,'SELECT * FROM webhook_events ORDER BY occurred_at DESC,id LIMIT 20')]);
  return {ready:true,configured:active,types,destinations:active?dests(e):[],subscriptions:subs.map(pub),deliveries,events};
 }
 if(req.method!=='POST'||!available)throw x.error('Migration 0015 diperlukan.',503);
 const d=await x.body(req),t=x.now();
 if(d.confirm!==true)throw x.error('Konfirmasi wajib.');
 if(d.action==='create'){
  if(!active)throw x.error('Trusted webhook egress belum dikonfigurasi.',503);
  if(!dests(e).includes(d.destinationId)||!Array.isArray(d.events)||!d.events.length||d.events.length>types.length||new Set(d.events).size!==d.events.length||d.events.some(v=>!types.includes(v)))throw x.error('Destination ID atau event invalid.');
  const id=x.id(),secret=x.random(),sealed=await x.seal(e,{secret}),out=await x.run(e,"INSERT INTO webhook_subscriptions(id,destination_id,events_json,sealed_secret,enabled,revision,created,updated) SELECT ?,?,?,?,1,1,?,? WHERE (SELECT COUNT(*) FROM webhook_subscriptions)<20 AND (SELECT COUNT(*) FROM webhook_subscriptions WHERE enabled=1)<10",id,d.destinationId,JSON.stringify(d.events),sealed,t,t);
  if(!out.meta?.changes)throw x.error('Subscription capacity exhausted.',409);
  return {id,secret,revision:1};
 }
 if(['rotate','revoke'].includes(d.action)){
  if(!valid(d.id)||!Number.isSafeInteger(d.revision))throw x.error('Subscription/revision invalid.');
  const s=await x.one(e,'SELECT * FROM webhook_subscriptions WHERE id=? AND enabled=1 AND revision=?',d.id,d.revision);if(!s)throw x.error('Subscription changed.',409);
  if(d.action==='rotate'&&!active)throw x.error('Trusted egress unavailable.',503);
  const secret=d.action==='rotate'?x.random():null,sealed=secret?await x.seal(e,{secret}):'revoked';
  const ops=await e.DB.batch([e.DB.prepare('UPDATE webhook_subscriptions SET sealed_secret=?,enabled=?,revision=revision+1,updated=? WHERE id=? AND revision=? AND enabled=1').bind(sealed,secret?1:0,t,s.id,s.revision),e.DB.prepare("UPDATE webhook_deliveries SET state='cancelled',reason='subscription_changed',updated=? WHERE subscription_id=? AND revision=? AND state='pending' AND changes()=1").bind(t,s.id,s.revision)]);
  if(!ops[0].meta?.changes)throw x.error('Subscription changed.',409);return {id:s.id,revision:s.revision+1,...(secret?{secret}:{})};
 }
 if(!deliveryId(d.id))throw x.error('Delivery ID invalid.');
 if(d.action==='mark_unknown'){
  const row=await x.one(e,"SELECT attempts,lease FROM webhook_deliveries WHERE id=? AND state='sending' AND updated<=?",d.id,t-60);if(!row)throw x.error('Delivery not stale.',409);
  const r=await e.DB.batch([e.DB.prepare("UPDATE webhook_deliveries SET state='unknown',lease=NULL,reason='stale_claim',updated=? WHERE id=? AND state='sending' AND lease=? AND updated<=?").bind(t,d.id,row.lease,t-60),e.DB.prepare("UPDATE webhook_attempts SET state='unknown' WHERE delivery_id=? AND attempt=? AND changes()=1").bind(d.id,row.attempts)]);
  if(!r[0].meta?.changes)throw x.error('Delivery changed.',409);return {state:'unknown'};
 }
 if(d.action!=='dispatch')throw x.error('Action invalid.');
 if(!active)throw x.error('Trusted webhook egress belum dikonfigurasi.',503);
 const v=await x.one(e,"SELECT d.*,s.destination_id,s.sealed_secret,s.enabled,s.revision AS current_revision,w.kind,w.request_id,w.occurred_at FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id=d.subscription_id JOIN webhook_events w ON w.id=d.event_id WHERE d.id=?",d.id);
 if(!v||v.state!=='pending'||v.next_try>t||v.attempts>=3||v.enabled!==1||v.revision!==v.current_revision||!dests(e).includes(v.destination_id))throw x.error('Delivery unavailable.',409);
 const secret=(await x.unseal(e,v.sealed_secret))?.secret;if(typeof secret!=='string')throw x.error('Signing credential unavailable.',503);
 const attempt=v.attempts+1,lease=x.id(),claimed=await e.DB.batch([e.DB.prepare("UPDATE webhook_deliveries SET state='sending',attempts=attempts+1,lease=?,updated=? WHERE id=? AND state='pending' AND attempts=? AND next_try<=? AND EXISTS(SELECT 1 FROM webhook_subscriptions WHERE id=? AND revision=? AND enabled=1 AND sealed_secret=?) AND (SELECT COUNT(*) FROM webhook_attempts WHERE created>?)<100").bind(lease,t,v.id,v.attempts,t,v.subscription_id,v.revision,v.sealed_secret,t-86400),e.DB.prepare("INSERT INTO webhook_attempts(delivery_id,attempt,created,state) SELECT ?,?,?,'sending' WHERE changes()=1").bind(v.id,attempt,t)]);
 if(!claimed[0].meta?.changes)throw x.error('Delivery changed or attempt quota exhausted.',409);
 const body=JSON.stringify({eventId:v.event_id,deliveryId:v.id,type:v.kind,requestId:v.request_id,occurredAt:v.occurred_at}),signature=await signWebhook(secret,t,v.id,body),headers={'content-type':'application/json','x-postforge-event-id':v.event_id,'x-postforge-delivery-id':v.id,'x-postforge-timestamp':String(t),'x-postforge-signature':signature};
 let state='unknown',reason='egress_unknown',next=0;const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
 try{
  // A service binding dispatch, NOT global fetch; destination is an opaque operator ID.
  const response=await e.WEBHOOK_EGRESS.fetch(new Request('https://webhook-egress.invalid/v1/deliver',{method:'POST',redirect:'error',signal:controller.signal,headers:{'content-type':'application/json'},body:JSON.stringify({destinationId:v.destination_id,body,headers})}));
  if(response.status===200&&response.body){const reader=response.body.getReader();let raw='',size=0;const decoder=new TextDecoder();try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>4096){await reader.cancel();throw Error('limit')}raw+=decoder.decode(value,{stream:true})}raw+=decoder.decode()}finally{reader.releaseLock()}
   const result=parse(raw);if(result?.deliveryId===v.id){
    if(result.state==='delivered'){state='sent';reason=null}
    else if(result.state==='not_sent'){state=result.retryable===true&&attempt<3?'pending':'dead_letter';reason='egress_not_sent';next=state==='pending'?t+60*2**(attempt-1):0}
    else if(result.state==='rejected'){state='dead_letter';reason='egress_rejected'}
   }
  }
 }catch{}finally{clearTimeout(timer)}
 const settled=await e.DB.batch([e.DB.prepare("UPDATE webhook_deliveries SET state=CASE WHEN ?='pending' AND NOT EXISTS(SELECT 1 FROM webhook_subscriptions WHERE id=? AND revision=? AND enabled=1) THEN 'cancelled' ELSE ? END,reason=?,updated=?,next_try=?,lease=NULL WHERE id=? AND state='sending' AND lease=?").bind(state,v.subscription_id,v.revision,state,reason,x.now(),next,v.id,lease),e.DB.prepare("UPDATE webhook_attempts SET state=(SELECT state FROM webhook_deliveries WHERE id=?) WHERE delivery_id=? AND attempt=? AND changes()=1").bind(v.id,v.id,attempt)]);
 if(!settled[0].meta?.changes)throw x.error('Delivery settlement unknown; do not retry.',503);
 return {state:(await x.one(e,'SELECT state FROM webhook_deliveries WHERE id=?',v.id)).state};
}
