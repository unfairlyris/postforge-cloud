import test from 'node:test';
import assert from 'node:assert/strict';
import {uploadStatus,remoteSchedule,retryPlan,providerError} from '../src/publishing.js';
test('opt-in preupload only public and future; exact remote schedule',()=>{
 const p={privacy:'public',due:1000,made_for_kids:0};const status=uploadStatus(p,true,100);
 assert.equal(status.privacyStatus,'private');assert.equal(status.publishAt,new Date(1000000).toISOString());
 assert.equal(uploadStatus(p,false,100).privacyStatus,'public');assert.throws(()=>uploadStatus(p,true,1000));
 assert.throws(()=>uploadStatus({...p,privacy:'private'},true,100));
 assert.equal(remoteSchedule({status},p,true,100).nextTry,1000);
 assert.equal(remoteSchedule({status:{privacyStatus:'public'}},p,true,100).state,'review');
 assert.equal(remoteSchedule({status:{privacyStatus:'private'}},p,true,100).state,'review');
 assert.equal(remoteSchedule({status},p,true,1000),null);
});
test('retry classification and retry-after',async()=>{
 const transient=await providerError(new Response('{}',{status:503,headers:{'retry-after':'600'}}),'Upload');
 assert.equal(retryPlan(transient,1,100).nextTry,700);assert.equal(retryPlan(transient,5,100).terminal,true);
 const quota=await providerError(new Response(JSON.stringify({error:{errors:[{reason:'quotaExceeded'}]}}),{status:403}),'Upload');
 assert.equal(retryPlan(quota,1,100).nextTry,3700);
 const auth=await providerError(new Response('{}',{status:401}),'Upload');
 assert.equal(retryPlan(auth,1,100).terminal,true);
});