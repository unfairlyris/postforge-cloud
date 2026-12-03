import test from 'node:test';
import assert from 'node:assert/strict';
import {bulk,allowedIds,runRules,restore} from '../src/operations.js';
function mockDb(){const batches=[];return {batches,prepare:q=>({bind:(...args)=>({q,args})}),batch:async stmts=>{batches.push(stmts);return stmts.map(()=>({meta:{changes:1}}))}}}
test('bulk 25 posts uses one transaction; guard rights and draft audience in SQL',async()=>{
 const DB=mockDb();const x={body:async r=>r,now:()=>100,error:s=>Error(s),audit:async()=>{},one:async()=>({timezone:'Asia/Jakarta'})};
 const base={action:'schedule',ids:Array.from({length:25},(_,i)=>'p'+i),confirm:true,rights:true,due:200,interval:5,madeForKids:false};
 const result=await bulk(base,{DB},x);
 assert.equal(result.results.filter(r=>r.ok).length,25);assert.equal(DB.batches.length,1);assert.equal(DB.batches[0][1].args[0],500);assert.match(DB.batches[0][0].q,/lease=0/);assert.match(DB.batches[0][0].q,/state!='draft' OR \?=1/);
 await assert.rejects(()=>bulk({...base,rights:false},{DB},x));assert.equal(DB.batches.length,1);
 await bulk({...base,madeForKids:undefined},{DB},x);assert.equal(DB.batches[1][0].args[4],0);
 assert.equal(allowedIds(['a','a']),false);
});
test('rules create private drafts per platform, skip prior cancelled targets and advance scan',async()=>{
 const DB=mockDb(),platforms=['youtube','tiktok','instagram','facebook'];let id=0;
 const x={all:async(e,q)=>q.includes("key LIKE 'studio:rule:%'")?platforms.map(p=>({key:'studio:rule:'+p,value:JSON.stringify({enabled:true,platform:p,tag:'gaming',minScore:70})})):Array.from({length:25},(_,i)=>({id:'m'+String(i).padStart(2,'0'),name:'clip.mp4',state:'approved',existing:'youtube',metadata:JSON.stringify({tags:'gaming',score:90})})),one:async()=>({value:'m-old'}),id:()=>String(++id),now:()=>100,audit:async()=>{}};
 const result=await runRules({DB},x);assert.equal(result.created,5);assert.equal(DB.batches.length,1);assert.equal(DB.batches[0][0].args[2],'tiktok');assert.equal(DB.batches[0][2].args[2],'facebook');assert.match(DB.batches[0][0].q,/'private'.*'draft'/);assert.match(DB.batches[0][0].q,/media_id=\? AND platform=\?/);assert.equal(DB.batches[0][5].args[1],'m00');
});
test('restore refuses non-idea/template records before DB batch',async()=>{
 const x={body:async r=>r,error:s=>Error(s),now:()=>100};await assert.rejects(()=>restore({format:'postforge-workspace-v1',confirm:true,records:[{key:'studio:key:secret',value:{title:'bad'}}]}, {},x));
});
