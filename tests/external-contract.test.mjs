import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readScopes,writeScopes} from '../src/external-keys.js';
const spec=JSON.parse(readFileSync(new URL('../docs/openapi-v1.json',import.meta.url)));
test('external OpenAPI documents exactly the scoped external routes and idempotency',()=>{
 assert.equal(spec.openapi,'3.1.0');
 assert.deepEqual(Object.keys(spec.paths),['/api/v1/status','/api/v1/media','/api/v1/posts','/api/v1/drafts','/api/v1/schedule-requests']);
 const scopes=new Set();
 for(const [path,methods] of Object.entries(spec.paths))for(const [method,op] of Object.entries(methods)){
  assert.deepEqual(op.security,[{pfBearer:[]}]);scopes.add(op['x-required-scope']);assert.ok(op.responses['429']);
  if(method==='post'){assert.ok(op.parameters.some(p=>p.name==='Idempotency-Key'&&p.required));assert.equal(op.requestBody.required,true)}
  assert.ok(!path.includes('/publish'));
 }
 assert.deepEqual([...scopes].sort(),[...readScopes,...writeScopes].sort());
 assert.equal(spec.components.schemas.DraftRequest.properties.privacy,undefined);
 assert.ok(spec.components.schemas.ScheduleRequest.required.includes('channelId'));
 assert.ok(!JSON.stringify(spec).match(/pf_[A-Za-z0-9_-]{43}/));
});
