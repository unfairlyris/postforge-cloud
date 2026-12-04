import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {analyticsRoute} from '../src/analytics.js';
const migrate=(db,n)=>db.exec(readFileSync(new URL('../migrations/'+n+'.sql',import.meta.url),'utf8'));
function fixture(){
 const db=new DatabaseSync(':memory:');migrate(db,'0001_init');migrate(db,'0008_analytics_snapshots');
 let network=0;const e={PF_FETCH:async()=>{network++;throw Error('Unexpected provider fetch')}};
 const x={one:async(e,q,...a)=>db.prepare(q).get(...a)||null,all:async(e,q,...a)=>db.prepare(q).all(...a),now:()=>2000000000,body:r=>r.json(),error:(msg,status=400)=>Object.assign(new Error(msg),{status}),accountList:async()=>[{accountId:'legacy',connected:true}]};
 const call=(suffix='',body)=>{const u=new URL('https://postforge.test/api/studio/analytics'+suffix);return analyticsRoute(new Request(u,body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),e,x,u)};
 return {db,call,network:()=>network};
}
test('analytics v9 upgrade preserves snapshots and tombstones, isolates disconnect by platform',()=>{
 const {db}=fixture();const insert=(id,platform,account,reason=null)=>db.prepare("INSERT INTO analytics_snapshots(id,platform,account_id,channel_id,scope,remote_id,created,state,data_json,reason) VALUES(?,?,?,'channel','lifetime','remote',123,?,?,?)").run(id,platform,account,reason?'failed':'ready',reason?null:'{}',reason);
 insert('old','youtube','123');insert('tomb','youtube','legacy','disconnected');
 const before=db.prepare('SELECT * FROM analytics_snapshots ORDER BY id').all();
 migrate(db,'0009_analytics_platforms');
 assert.deepEqual(db.prepare('SELECT * FROM analytics_snapshots ORDER BY id').all(),before);
 for(const p of ['facebook','instagram','tiktok'])insert(p,p,'123');
 for(const k of ['youtube:123','meta:facebook:123','meta:instagram:123','tiktok:123','youtube'])db.prepare('INSERT INTO oauth VALUES(?,?)').run(k,'sealed');
 db.prepare('DELETE FROM oauth WHERE key=?').run('meta:facebook:123');
 assert.equal(db.prepare("SELECT reason FROM analytics_snapshots WHERE id='facebook'").get().reason,'disconnected');
 assert.equal(db.prepare("SELECT data_json FROM analytics_snapshots WHERE id='facebook'").get().data_json,null);
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM analytics_snapshots WHERE state='ready'").get().n,3);
 db.prepare('DELETE FROM oauth WHERE key=?').run('youtube:123');
 assert.equal(db.prepare("SELECT reason FROM analytics_snapshots WHERE id='old'").get().reason,'disconnected');
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM analytics_snapshots WHERE state='ready'").get().n,2);
 assert.throws(()=>insert('invalid','unknown','123'));
 db.close();
});
test('analytics capabilities and unsupported platform are fail-closed without provider calls on old and new schema',async()=>{
 const {db,call,network}=fixture();
 db.prepare('INSERT INTO settings VALUES(?,?)').run('studio:meta-account:instagram:123',JSON.stringify({platform:'instagram',id:'123',title:'Fixture',verifiedAt:1}));
 db.prepare('INSERT INTO oauth VALUES(?,?)').run('meta:instagram:123','never expose this token');
 let v=await call();assert.equal(v.ready,true);assert.equal(v.multiPlatformReady,false);
 assert.equal(v.platforms.find(p=>p.id==='instagram').accounts[0].connected,true);
 assert.equal(v.platforms.find(p=>p.id==='instagram').scopesVerified,false);
 assert.doesNotMatch(JSON.stringify(v),/never expose/);
 for(const platform of ['instagram','facebook','tiktok','wrong']){
  const status=platform==='wrong'?400:503;
  await assert.rejects(call('',{platform,confirm:true}),e=>e.status===status);
  await assert.rejects(call('/history?platform='+platform),e=>e.status===status);
 }
 migrate(db,'0009_analytics_platforms');v=await call();assert.equal(v.multiPlatformReady,true);
 db.prepare("INSERT INTO oauth VALUES('youtube','sealed')").run();
 db.prepare("INSERT INTO analytics_snapshots(id,platform,account_id,scope,created,state,data_json) VALUES('foreign','instagram','legacy','lifetime',2000000000,'ready','{}')").run();
 assert.equal((await call('/history')).rows.length,0);
 await assert.rejects(call('/detail?id=foreign'),e=>e.status===404);
 assert.equal(network(),0);db.close();
});
