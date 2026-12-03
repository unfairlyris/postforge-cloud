import test from 'node:test';
import assert from 'node:assert/strict';
import {bulk,allowedIds,runRules,backup,restore} from '../src/operations.js';
test('bulk schedules with spacing, checks rights and requires draft audience',async()=>{
 let writes=[];
 const x={body:async r=>r,now:()=>100,error:s=>Error(s),one:async(e,q,id)=>q.includes('oauth')?{key:'youtube'}:{id,platform:'youtube',state:'draft',media_id:'m'},run:async(e,q,...args)=>{writes.push(args);return {meta:{changes:1}}},audit:async()=>{}};
 const base={action:'schedule',ids:['a','b'],confirm:true,rights:true,due:200,interval:5,madeForKids:false};
 assert.equal((await bulk(base,{},x)).results.filter(r=>r.ok).length,2);
 assert.equal(writes[1][0],500);
 await assert.rejects(()=>bulk({...base,rights:false},{},x));
 assert.equal((await bulk({...base,madeForKids:undefined},{},x)).results[0].ok,false);
 assert.equal(allowedIds(['a','a']),false);
});
test('enabled matching rule creates private draft, never scheduled post',async()=>{
 const calls=[];
 const x={all:async(e,q)=>q.includes('studio:rule:')?[{key:'studio:rule:one',value:JSON.stringify({enabled:true,platform:'youtube',tag:'gaming',minScore:70,caption:'test'})}]:[{id:'m',name:'clip.mp4',state:'approved',metadata:JSON.stringify({tags:'gaming',score:90})}],run:async(e,q,...args)=>{calls.push({q,args});return {meta:{changes:1}}},id:()=> 'p',now:()=>100,audit:async()=>{}};
 assert.equal((await runRules({},x)).created,1);
 assert.match(calls[0].q,/'private'.*'draft'/);
 assert.match(calls[0].q,/NOT EXISTS/);
});
test('restore refuses non-idea/template records before DB batch',async()=>{
 const x={body:async r=>r,error:s=>Error(s),now:()=>100};
 await assert.rejects(()=>restore({format:'postforge-workspace-v1',confirm:true,records:[{key:'studio:key:secret',value:{title:'bad'}}]}, {},x));
});
