import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SqliteD1Database} from './support/sqlite-d1.mjs';
import {WebResearchVault} from '../runner-js/web-research-vault.mjs';
import {makeFundedResearchModel} from '../runner-js/web-research-model.mjs';
const master='aa'.repeat(32),fakeKey='sk-fixture_'+ 'x'.repeat(30),otherKey='sk-fixture_'+ 'y'.repeat(30);
test('credential vault encrypts, binds to account, revokes, and never falls back to platform',async()=>{
 const db=new SqliteD1Database();
 try{
  db.database.exec(readFileSync(new URL('../migrations/0001_identity_and_node_sessions.sql',import.meta.url),'utf8'));
  db.database.exec(readFileSync(new URL('../migrations/0002_scientific_workflow_foundation.sql',import.meta.url),'utf8'));
  db.database.exec(readFileSync(new URL('../migrations/0019_web_research.sql',import.meta.url),'utf8'));
  db.database.exec(readFileSync(new URL('../migrations/0020_web_research_admission.sql',import.meta.url),'utf8'));
  for(const id of ['owner','other'])db.database.prepare("INSERT INTO users(id,status,username,username_normalized,created_at,updated_at) VALUES(?,'ACTIVE',?,?,0,0)").run(id,id,id);
  const vault=new WebResearchVault(db,master);
  const first=await vault.add('owner',fakeKey,0),second=await vault.add('other',otherKey,0);
  assert.equal(await vault.getKey('owner',first),fakeKey);
  assert.equal(await vault.getKey('other',first),null);
  assert.equal(await new WebResearchVault(db,'bb'.repeat(32)).getKey('owner',first),null);
  assert(!JSON.stringify(db.database.prepare('SELECT * FROM web_research_vault').all()).includes(fakeKey));
  await assert.rejects(vault.add('owner',otherKey,1),/API_KEY_ALREADY_CONFIGURED/);
  const encrypted=db.database.prepare('SELECT nonce,ciphertext FROM web_research_vault WHERE credential_id=?').get(first);
  db.database.prepare('UPDATE web_research_vault SET nonce=?,ciphertext=? WHERE credential_id=?').run(encrypted.nonce,encrypted.ciphertext,second);
  assert.equal(await vault.getKey('other',second),null,'AAD binds ciphertext to owner and credential ID');
  let mode='BYOK',calls=0;
  const loader={context:async()=>({funding:mode,user_id:'owner',credential_id:first}),authorize:async()=>true};
  const model=makeFundedResearchModel({loader,vault,platformKey:'platform-fixture',fetcher:async(_url,init)=>{
   calls++;assert.equal(init.headers.authorization,'Bearer '+(mode==='BYOK'?fakeKey:'platform-fixture'));
   assert(!init.body.includes(fakeKey));return new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'{"kind":"insufficient","limitation":"fixture"}'}]}]}));
  }});
  const args={state:{cutoff:'2026-01-01T00:00:00Z',attempted:[],evidence:[],stepsUsed:0,maxSteps:8}};
  await model.decide(args);assert.equal(calls,1);
  await vault.revoke('owner');assert.equal(await vault.status('owner'),null);assert.equal(await vault.getKey('owner',first),null);
  assert.equal(db.database.prepare('SELECT COUNT(*) AS n FROM web_research_vault WHERE credential_id=?').get(first).n,0);
  await assert.rejects(model.decide(args),/FUNDING_KEY_UNAVAILABLE/);assert.equal(calls,1);
  mode='PLATFORM';await model.decide(args);assert.equal(calls,2);
 }finally{db.close()}
});
