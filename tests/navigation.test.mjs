import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
test('all sidebar links, standalone buttons, post detail and modal close',async()=>{
const events={},root={innerHTML:'',textContent:''},modal={open:false,innerHTML:'',showModal(){this.open=true},close(){this.open=false}},toast={};
let hash='';const location={get hash(){return hash},set hash(v){hash=v.startsWith('#')?v:'#'+v},assign(){}};
const document={querySelector:s=>({'#app':root,'#modal':modal,'#toast':toast}[s]||null),addEventListener:(n,f)=>events[n]=f};
const window={addEventListener:(n,f)=>events[n]=f,scrollTo(){}};
const fetch=async()=>({ok:true,headers:{get:()=> 'application/json'},json:async()=>({posts:[{id:'p1',state:'scheduled',platform:'youtube',title:'Example',due:Math.floor(Date.now()/1000)}],media:[],audit:[]})});
const click=(dataset,type='button',form=null)=>events.click({target:{closest:()=>({dataset,type,form,disabled:false})}});
vm.runInNewContext(source,{document,window,location,fetch,URLSearchParams,setInterval:()=>0,setTimeout:()=>0,clearTimeout:()=>{}});
await new Promise(resolve=>setImmediate(resolve));
for(const page of ['dashboard','compose','calendar','content','analytics','automation','settings','queue','ideas','templates','workers','integrations','health','ai','backup','notifications','jobs']){
 await click({go:page});events.hashchange();
 assert.ok(root.innerHTML.includes('data-go="'+page+'" aria-current="page"'),page);
}
await click({go:'dashboard'},'submit');assert.equal(location.hash,'#dashboard');events.hashchange();
await click({post:'p1'});assert.ok(modal.open&&modal.innerHTML.includes('Example'));
await click({close:''});assert.equal(modal.open,false);
await click({go:'settings'},'submit',{});assert.equal(location.hash,'#dashboard','actual form submit untouched');
assert.ok([...root.innerHTML.matchAll(/<button[^>]*data-go[^>]*>/g)].every(m=>m[0].includes('type="button"')));
});
