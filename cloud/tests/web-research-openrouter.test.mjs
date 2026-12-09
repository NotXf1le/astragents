import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeFundedResearchModel} from '../runner-js/web-research-model.mjs';
import {createResearch} from '../runner-js/web-scientific-controller.mjs';
const state=createResearch({id:'fixture',objectId:'ZTFfixture',cutoff:'2026-01-02T00:00:00Z',packetHash:'a'.repeat(64)});
const decision={kind:'tool',tool:'photometry',purpose:'epochs',question:'Brightness?',hypothesis:'Transient',expectedEvidence:'Epochs'};
test('explicit temporary staging provider keeps fixed price, model, and credential isolation',async()=>{
 let funding='PLATFORM',calls=0;
 const model=makeFundedResearchModel({loader:{context:async()=>({funding,user_id:'u',credential_id:'c'}),authorize:async()=>true},vault:{getKey:async()=> 'sk-fixture-byok'},platformKey:'sk-or-fixture',platformProvider:'OPENROUTER_STAGING',fetcher:async(url,init)=>{
  const req=JSON.parse(init.body);calls++;assert.equal(init.redirect,'manual');
  if(funding==='PLATFORM'){
   assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');assert.equal(init.headers.authorization,'Bearer sk-or-fixture');assert.equal(req.model,'openai/gpt-oss-20b');assert.deepEqual(req.provider.max_price,{prompt:0.08,completion:0.4});assert.equal(req.provider.data_collection,'deny');assert.equal(req.max_tokens,2048);assert(JSON.parse(req.messages[1].content).availableTests.some(t=>t.tool==='solar_system'&&t.purpose==='known_match'));
   return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(decision)}}]});
  }
  assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(init.headers.authorization,'Bearer sk-fixture-byok');assert.equal(req.model,'gpt-6.1-terra');assert.deepEqual(req.input.map(m=>m.role),['developer','user']);assert.match(req.input[0].content,/JSON/);assert.equal(req.instructions,undefined);assert.equal(req.text.format.type,'json_object');return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(decision)}]}]});
 }});
 assert.deepEqual(await model.decide({state}),decision);funding='BYOK';assert.deepEqual(await model.decide({state}),decision);assert.equal(calls,2);
});

test('provider denial is distinguished from ambiguous transport failure',async()=>{
 for(const [status,body,expected] of [[401,{},'MODEL_PROVIDER_DENIED'],[429,{error:{code:'credit_balance_exhausted'}},'MODEL_PROVIDER_DENIED'],[429,{error:{code:'rate_limit_exceeded'}},'MODEL_RATE_LIMITED'],[503,{},'MODEL_UPSTREAM_UNAVAILABLE']]){
  const model=makeFundedResearchModel({loader:{context:async()=>({funding:'PLATFORM'}),authorize:async()=>true},platformKey:'sk-fixture',fetcher:async()=>Response.json(body,{status})});
  await assert.rejects(model.decide({state}),new RegExp(expected));
 }
});

test('optional history is omitted when admission cannot fit all required follow-up checks',async()=>{
 for(const funding of ['PLATFORM','BYOK']){
  let advertised;
  const model=makeFundedResearchModel({loader:{context:async()=>({funding,user_id:'u',credential_id:'c'}),authorize:async()=>true},vault:{getKey:async()=> 'sk-fixture'},platformKey:'sk-or-fixture',platformProvider:'OPENROUTER_STAGING',fetcher:async(_url,init)=>{
   const req=JSON.parse(init.body);
   const data=JSON.parse(funding==='PLATFORM'?req.messages[1].content:req.input[1].content);
   advertised=data.availableTests.some(t=>t.tool==='photometry'&&t.purpose==='onset');
   return Response.json(funding==='PLATFORM'?{choices:[{finish_reason:'stop',message:{content:JSON.stringify(decision)}}]}:{status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(decision)}]}]});
  }});
  await model.decide({state:{...state,maxSteps:4}});assert.equal(advertised,false);
  await model.decide({state:{...state,maxSteps:8}});assert.equal(advertised,true);
 }
});

test('both adapters advertise no tools on final inference and reject tool responses',async()=>{
 for(const funding of ['PLATFORM','BYOK']){
  const model=makeFundedResearchModel({loader:{context:async()=>({funding,user_id:'u',credential_id:'c'}),authorize:async()=>true},vault:{getKey:async()=> 'sk-fixture'},platformKey:'sk-or-fixture',platformProvider:'OPENROUTER_STAGING',fetcher:async(_url,init)=>{
   const req=JSON.parse(init.body);const input=JSON.parse(funding==='PLATFORM'?req.messages[1].content:req.input[1].content);
   assert.equal(input.finalizationOnly,true);assert.deepEqual(input.availableTests,[]);
   return Response.json(funding==='PLATFORM'?{choices:[{finish_reason:'stop',message:{content:JSON.stringify(decision)}}]}:{status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(decision)}]}]});
  }});
  await assert.rejects(model.decide({state,finalizationOnly:true}),/MODEL_TOOL_UNAVAILABLE/);
 }
});

test('OpenAI output budget adapts only to confirmed token truncation',async()=>{
 const {makeResponsesResearchModel}=await import('../runner-js/web-research-model.mjs');
 const {rejectModelDecision}=await import('../runner-js/web-scientific-controller.mjs');
 const limits=[];
 const model=makeResponsesResearchModel({apiKey:'sk-fixture',fetcher:async(_url,init)=>{
  limits.push(JSON.parse(init.body).max_output_tokens);
  return limits.length===1?Response.json({status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[]}):Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(decision)}]}]});
 }});
 let rejected;
 await assert.rejects(model.decide({state}),e=>{rejected=e;return e.message==='MODEL_OUTPUT_TOKEN_LIMIT'});
 const next=rejectModelDecision(state,state.revision,rejected);
 assert.deepEqual(await model.decide({state:next}),decision);
 assert.deepEqual(limits,[2048,8192]);
});

test('OpenAI permanent request rejection is distinct from retryable provider failure',async()=>{
 const {makeResponsesResearchModel}=await import('../runner-js/web-research-model.mjs');
 for(const status of [400,404,422,503]){
  const model=makeResponsesResearchModel({apiKey:'sk-fixture',fetcher:async()=>Response.json({error:{message:'not logged'}},{status})});
  await assert.rejects(model.decide({state}),new RegExp(status===503?'MODEL_UPSTREAM_UNAVAILABLE':'MODEL_REQUEST_REJECTED'));
 }
});

test('provider errors retain only safe categorical diagnostics',async()=>{
 const {makeResponsesResearchModel}=await import('../runner-js/web-research-model.mjs');
 for(const [status,code,expected] of [[429,'rate_limit_exceeded','MODEL_RATE_LIMITED'],[503,'server_error','MODEL_UPSTREAM_UNAVAILABLE'],[400,'unsupported_parameter','MODEL_REQUEST_REJECTED'],[429,'insufficient_quota','MODEL_PROVIDER_DENIED'],[401,'private value','MODEL_PROVIDER_DENIED']]){
  const model=makeResponsesResearchModel({apiKey:'sk-fixture',fetcher:async()=>Response.json({error:{code,message:'private message'}},{status})});
  await assert.rejects(model.decide({state}),e=>{
   assert.equal(e.message,expected);assert.equal(e.diagnostic.httpStatus,status);assert.equal(e.diagnostic.provider,'OPENAI');
   assert.equal(e.diagnostic.providerCode,code==='private value'?undefined:code);assert(!JSON.stringify(e).includes('private'));return true;
  });
 }
});
