import {readFile,writeFile} from 'node:fs/promises';
import {makeResponsesResearchModel} from '../cloud/runner-js/web-research-model.mjs';
import {propose} from '../cloud/runner-js/web-scientific-controller.mjs';
import {createArchiveResearchFixture,replayAllArchiveTools} from './archive-research-fixture.mjs';
const input=JSON.parse(await readFile(process.argv[2],'utf8'));
const {packet,result,at,packetHash,tools,ssoVerification}=await createArchiveResearchFixture(input);
if(result.verification==='PASS'){
 const state=await replayAllArchiveTools({packet,at,packetHash,tools});
 let modelInputBytes=null,modelInputError=null;
 try{
  // No outbound request: the actual model adapter serializes into this local capture.
  const model=makeResponsesResearchModel({apiKey:'offline-fixture',fetcher:async(_url,init)=>{
   const request=JSON.parse(init.body);modelInputBytes=new TextEncoder().encode(request.input[1].content).length;
   return {ok:true,redirected:false,json:async()=>({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({kind:'insufficient',limitation:'Offline serialization check only'})}]}]})};
  }});await model.decide({state});
 }catch(e){modelInputError=e.message;}
 let followUp;
 try{propose(state,state.revision,{kind:'finish',action:'FOLLOW_UP_CANDIDATE',evidenceIds:state.evidence.map(x=>x.id),rationale:'Scripted policy gate check only.',limitation:'Only preselected archived alerts and their embedded history.',revisitBy:new Date(Date.parse(at)+86400000).toISOString(),flipCondition:'New observations'});followUp='ACCEPTED'}catch(e){followUp=e.message}
 result.web={modelInputBytes,modelInputError,ssoConclusion:ssoVerification.conclusion,toolOutcomes:state.evidence.map(e=>({test:e.test,status:e.status,facts:e.verifiedFacts,...(e.test.tool==='photometry'&&e.test.purpose==='onset'?{history:e.data?.history,relativeSignedDifference:e.data?.relativeSignedDifference,limitations:e.data?.limitations}: {}),...(e.test.tool==='stamps'&&e.test.purpose==='morphology'?{triggerStampContext:e.data?.triggerStampContext}: {})})),scriptedFollowUpGate:followUp};
}
await writeFile(process.argv[3],JSON.stringify(result,null,2));if(process.argv[4])await writeFile(process.argv[4],packet.zipBytes);
console.log(JSON.stringify(result));
