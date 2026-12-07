import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from '../node_modules/typescript/lib/typescript.js';

const code=ts.transpileModule(fs.readFileSync(new URL('../frontend/managed-auth.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({enabled=true,session=true,selected=true,origin='https://fixtureprojectref.supabase.co',key='sb_publishable_fixture'}={}){
 const calls=[],storage=new Map(selected?[['astragents.managed.selected.v1','1']]:[]),navigations=[];
 const fakeStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
 let currentSession=session?{access_token:'fixture.access.token'}:null;
 const client={auth:{
  async getSession(){return{data:{session:currentSession},error:null}},
  async signInWithOAuth(options){calls.push(['oauth',options]);return{error:null}},
  async signInWithOtp(options){calls.push(['otp',options]);return{error:null}},
  async verifyOtp(options){calls.push(['verify',options]);currentSession={access_token:'fixture.new.token'};return{data:{session:currentSession},error:null}},
  async signOut(options){calls.push(['signout',options]);currentSession=null;return{error:null}}
 }};
 const exports={};
 vm.runInNewContext(code,{exports,require:(name)=>{assert.equal(name,'@supabase/supabase-js');return{createClient:(origin,key,opts)=>{calls.push(['client',origin,key,opts]);return client}}},window:{location:{origin:'https://app.example',assign:p=>navigations.push(p)},sessionStorage:fakeStorage},sessionStorage:fakeStorage,URL,Headers,AbortSignal,fetch:async(path,init)=>{calls.push(['fetch',path,init]);return path==='/api/v1/auth/managed/config'?{ok:true,json:async()=>({enabled,origin,publishableKey:key,google:true,email:true})}:new Response('{}')},Error});
 return {api:exports,calls,storage,navigations};
}
test('managed frontend never attaches bearer to another origin or non-API path',async()=>{
 const f=fixture();await f.api.prepareManagedAuth();
 const clientCall=f.calls.find(x=>x[0]==='client');assert.equal(clientCall[3].auth.flowType,'pkce');assert.equal(clientCall[3].auth.storage.getItem('astragents.managed.selected.v1'),'1');
 await f.api.managedFetch('/api/v1/auth/context');const [,url,init]=f.calls.at(-1);assert.equal(url,'https://app.example/api/v1/auth/context');assert.equal(init.redirect,'error');assert.equal(init.headers.get('authorization'),'Bearer fixture.access.token');assert.equal(init.headers.get('x-astragents-auth-provider'),'managed');
 const before=f.calls.length;await assert.rejects(f.api.managedFetch('https://wrong.example/api/v1/auth/context'));await assert.rejects(f.api.managedFetch('/elsewhere'));assert.equal(f.calls.length,before);
});
test('expired explicit managed choice never falls back to native and native choice is explicit',async()=>{
 const f=fixture({session:false});await f.api.prepareManagedAuth();await f.api.managedFetch('/api/v1/auth/context');assert.equal(f.calls.at(-1)[2].headers.get('x-astragents-auth-provider'),'managed');assert.equal(f.calls.at(-1)[2].headers.get('authorization'),null);
 f.api.selectNative();await f.api.managedFetch('/api/v1/auth/context');assert.equal(f.calls.at(-1)[2].headers.get('x-astragents-auth-provider'),null);
});
test('disabled or malformed public config never provisions SDK client',async()=>{
 for(const options of [{enabled:false},{key:'sb_secret_fixture'},{origin:'https://not-supabase.example'}]){
  const f=fixture(options);assert.equal(await f.api.prepareManagedAuth(),null);assert.equal(f.calls.some(x=>x[0]==='client'),false);await f.api.managedFetch('/api/v1/auth/context');assert.equal(f.calls.at(-1)[2].headers.get('x-astragents-auth-provider'),'managed');assert.equal(f.calls.at(-1)[2].headers.get('authorization'),null);
 }
});
test('email code verifies through SDK and navigates without exposing token',async()=>{
 const f=fixture({selected:false,session:false});await f.api.prepareManagedAuth();await f.api.signInEmail('fixture@example.test','login');assert.equal(f.calls.at(-1)[1].email,'fixture@example.test');assert.equal(f.calls.at(-1)[1].options.shouldCreateUser,true);
 await assert.rejects(f.api.verifyEmailCode('fixture@example.test','not-a-code'));
 await f.api.verifyEmailCode('fixture@example.test','123456');assert.equal(f.calls.at(-1)[0],'verify');assert.deepEqual(f.navigations,['/']);assert.equal(f.api.readAuthIntent(),'email-login');
 await f.api.managedFetch('/api/v1/auth/context');assert.equal(f.calls.at(-1)[2].headers.get('authorization'),'Bearer fixture.new.token');
});
