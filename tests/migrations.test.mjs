import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
const dir=new URL('../migrations/',import.meta.url);
const files=readdirSync(dir).filter(n=>/^\d{4}_.+\.sql$/.test(n)).sort();
const fresh=()=>{const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');return db};
const apply=(db,from=0,to=files.length)=>{for(const file of files.slice(from,to)){db.exec('BEGIN');try{db.exec(readFileSync(new URL(file,dir),'utf8'));db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw new Error(file+': '+e.message)}}};
const integrity=db=>{assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])};
const insertReceipt=(db,id)=>db.prepare("INSERT INTO external_requests(id,key_id,key_identity,request_key,digest,kind,state,created,draft_id) VALUES(?,?,?,?,?,'draft','created',?,?)").run(id,'key','identity',id,'digest',1000,'draft-'+id);
test('all ordered migrations install on fresh SQLite with integrity and no implicit jobs',()=>{
 assert.equal(files.length,15);
 assert.deepEqual(files.map(s=>Number(s.slice(0,4))),Array.from({length:15},(_,i)=>i+1));
 const db=fresh();try{apply(db);integrity(db);for(const t of ['media','posts','workflow_jobs','workflow_approvals','workflow_events','workflow_archives','ai_usage','ai_usage_reconciliation','analytics_snapshots','external_requests','external_read_quota','webhook_events','webhook_deliveries'])assert.equal(db.prepare('SELECT COUNT(*) n FROM '+t).get().n,0,t);
 assert.equal(db.prepare("SELECT value FROM settings WHERE key='paused'").get().value,'1');
 }finally{db.close()}
});
test('upgrade 0008 to current preserves posts, workflow history, analytics and accounting; disconnect scrubs only matching target',()=>{
 const db=fresh();try{apply(db,0,8);
 db.exec("INSERT INTO media(id,name,size,state,created) VALUES('m1','clip.mp4',10,'approved',1); INSERT INTO posts(id,media_id,platform,title,caption,privacy,due,state,session,offset,updated) VALUES('p1','m1','youtube','title','caption','private',1,'cancelled','uncertain-session',5,2); INSERT INTO settings VALUES('studio:workflow-run:w1','{\"state\":\"fixture\"}'); INSERT INTO oauth VALUES('youtube','sealed-fixture');");
 db.exec("INSERT INTO analytics_snapshots(id,platform,account_id,channel_id,scope,remote_id,created,state,data_json) VALUES('yt1','youtube','legacy','channel','video','video',1,'ready','{\"views\":0}'),('yt2','youtube','other','channel2','channel','',1,'failed',NULL); INSERT INTO ai_usage(id,fingerprint,provider,model,day,month,created,updated,state,reserved_tokens,reserved_micros,tokens,micros) VALUES('ai1','fingerprint','openai','fixture','2026-12-05','2026-12',1,2,'unknown',100,100,100,100);");
 apply(db,8);integrity(db);
 const yt=db.prepare("SELECT state,data_json FROM analytics_snapshots WHERE id='yt1'").get();assert.equal(yt.state,'ready');assert.equal(yt.data_json,'{"views":0}');assert.equal(db.prepare('SELECT COUNT(*) n FROM analytics_snapshots').get().n,2);
 assert.equal(db.prepare("SELECT session FROM posts WHERE id='p1'").get().session,'uncertain-session');assert.equal(db.prepare("SELECT value FROM settings WHERE key='studio:workflow-run:w1'").get().value,'{"state":"fixture"}');
 db.exec("INSERT INTO ai_usage_reconciliation(id,checked_at,previous_state,previous_updated,previous_tokens,previous_micros,observed_tokens,observed_micros,evidence_kind,evidence_ref) VALUES('ai1',1000,'unknown',2,100,100,50,200,'provider_record','receipt');");
 const ai=db.prepare("SELECT tokens,micros FROM ai_usage WHERE id='ai1'").get();assert.equal(ai.tokens,100);assert.equal(ai.micros,200);assert.throws(()=>db.exec("DELETE FROM ai_usage_reconciliation WHERE id='ai1'"));
 db.exec("DELETE FROM oauth WHERE key='youtube'");const disconnected=db.prepare("SELECT state,data_json,remote_id FROM analytics_snapshots WHERE id='yt1'").get();assert.equal(disconnected.state,'failed');assert.equal(disconnected.data_json,null);assert.equal(disconnected.remote_id,'');
 assert.equal(db.prepare("SELECT channel_id FROM analytics_snapshots WHERE id='yt2'").get().channel_id,'channel2');integrity(db);
 }finally{db.close()}
});
test('outbox and receipt transaction rollback, idempotency fence and quota constraints survive complete migration',()=>{
 const db=fresh();try{apply(db);db.exec("INSERT INTO webhook_subscriptions VALUES('s1','dest','[\"draft.created\"]','sealed',1,1,1,1)");
 db.exec('BEGIN');insertReceipt(db,'r1');assert.equal(db.prepare('SELECT COUNT(*) n FROM webhook_deliveries').get().n,1);db.exec('ROLLBACK');
 for(const t of ['external_requests','webhook_events','webhook_deliveries'])assert.equal(db.prepare('SELECT COUNT(*) n FROM '+t).get().n,0);
 insertReceipt(db,'r1');assert.throws(()=>insertReceipt(db,'r1'));assert.throws(()=>db.exec("UPDATE external_requests SET digest='changed' WHERE id='r1'"));assert.throws(()=>db.exec("DELETE FROM external_requests WHERE id='r1'"));
 assert.equal(db.prepare('SELECT COUNT(*) n FROM webhook_deliveries').get().n,1);assert.throws(()=>db.exec("INSERT INTO external_read_quota VALUES('identity','2026-12-05',501)"));integrity(db);
 }finally{db.close()}
});
test('offline bounded workload: keyset and due queues have indexed access plans (not Worker cost benchmark)',()=>{
 const db=fresh();try{apply(db);
 db.exec("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<3000) INSERT INTO media(id,name,size,state,created) SELECT printf('m%05d',i),'clip.mp4',10,'approved',i FROM n;");
 const page=db.prepare('SELECT id FROM media WHERE id>? ORDER BY id LIMIT 11').all('m01500');assert.equal(page.length,11);assert.equal(page[0].id,'m01501');
 const plan=(sql,...args)=>db.prepare('EXPLAIN QUERY PLAN '+sql).all(...args).map(r=>r.detail).join(' ');
 assert.match(plan('SELECT id FROM media WHERE id>? ORDER BY id LIMIT 11','m01500'),/SEARCH media USING.*INDEX/i);
 assert.match(plan("SELECT id FROM posts WHERE state='scheduled' AND next_try<=? AND due<=? ORDER BY next_try,due LIMIT 10",1000,1000),/post_due/i);
 assert.match(plan("SELECT id FROM webhook_deliveries WHERE state='pending' AND next_try<=? ORDER BY next_try LIMIT 10",1000),/webhook_deliveries_state/i);
 integrity(db);
 }finally{db.close()}
});
