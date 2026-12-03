import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('legacy shell connectors keep fake credentials in curl stdin and reject control characters',{skip:process.platform==='win32'},()=>{
 const tmp=mkdtempSync(join(tmpdir(),'pf-curl-'));
 try{
  const curl=join(tmp,'curl'),video=join(tmp,'clip.mp4'),argv=join(tmp,'argv'),stdin=join(tmp,'stdin');
  writeFileSync(curl,'#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "$PF_ARGV"\ncat > "$PF_STDIN"\n');chmodSync(curl,0o700);
  writeFileSync(video,'fixture');
  const token='fake-token-with-quote"and-backslash\\end';
  const env={...process.env,PATH:tmp+':'+process.env.PATH,POSTFORGE_API_URL:'https://example.invalid',POSTFORGE_WORKER_TOKEN:token,CF_ACCESS_CLIENT_ID:'fake-client',CF_ACCESS_CLIENT_SECRET:'fake-access-secret',PF_ARGV:argv,PF_STDIN:stdin};
  for(const [script,args] of [['send-clip.sh',[video]],['heartbeat.sh',['worker','idle']]]){
   const path=fileURLToPath(new URL('../connectors/'+script,import.meta.url));
   const result=spawnSync('bash',[path,...args],{env,encoding:'utf8'});assert.equal(result.status,0,result.stderr);
   const flags=readFileSync(argv,'utf8'),config=readFileSync(stdin,'utf8');
   assert.ok(flags.startsWith('-q\n--config\n-\n'));
   assert.ok(!flags.includes('fake-token')&&!flags.includes('fake-client')&&!flags.includes('fake-access-secret'));
   assert.ok(config.includes('Authorization: Bearer '+token.replaceAll('\\','\\\\').replaceAll('"','\\"')));
   assert.ok(config.includes('CF-Access-Client-Secret: fake-access-secret'));
   assert.notEqual(spawnSync('bash',[path,...args],{env:{...env,POSTFORGE_WORKER_TOKEN:'fake\nheader = injected'},encoding:'utf8'}).status,0);
  }
 }finally{rmSync(tmp,{recursive:true,force:true})}
});
