import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createResearch,propose,recordTool,cancel,checkpoint,restore} from '../runner-js/web-scientific-controller.mjs';
const packetHash='a'.repeat(64);
const initial=(maxSteps=2)=>createResearch({id:'job-1',objectId:'obj-1',cutoff:'2026-01-02T00:00:00Z',packetHash,maxSteps});
const tool=(purpose='epochs')=>({kind:'tool',tool:'photometry',purpose,question:'Is onset constrained?',hypothesis:'real transient vs artifact',expectedEvidence:'epochs'});
const artifact=(id='ev-1',facts=['OTHER'])=>({status:'COMPLETE',artifact:{id,objectId:'obj-1',packetHash,sha256:'b'.repeat(64),availableAt:'2026-01-01T00:00:00Z',verifiedFacts:facts}});
const finish=(action='WATCH')=>({kind:'finish',action,rationale:'One detection only',limitation:'No repeat',evidenceIds:['ev-1'],revisitBy:'2026-01-03T00:00:00Z',flipCondition:'repeat detection'});
const withEvidence=(facts)=>{const a=propose(initial(),0,tool());return recordTool(a,a.revision,a.pending.id,artifact('ev-1',facts));};
test('restart restores pending tool and exact evidence lineage',async()=>{
 const a=propose(initial(),0,tool());
 const b=await restore(JSON.parse(JSON.stringify(await checkpoint(a))));
 const c=recordTool(b,b.revision,b.pending.id,artifact());
 const d=propose(c,c.revision,finish());
 assert.equal(d.phase,'COMPLETE');assert.equal(d.report.evidenceIds[0],'ev-1');assert.equal(d.stepsUsed,1);
 assert.equal(a.phase,'WAITING_TOOL');assert.equal(d.events.length,3);
});
test('stale result and wrong call cannot update',()=>{
 const s=propose(initial(),0,tool());
 assert.throws(()=>recordTool(s,0,s.pending.id,artifact()),/STALE_REVISION/);
 assert.throws(()=>recordTool(s,s.revision,'unknown',artifact()),/UNKNOWN_CALL/);
});
test('arbitrary tool and duplicate test blocked',()=>{
 const s=initial();assert.throws(()=>propose(s,0,{...tool(),tool:'unknown'}),/TOOL_NOT_ALLOWED/);
 const a=withEvidence();assert.throws(()=>propose(a,a.revision,tool()),/DUPLICATE_TEST/);
});
test('unavailable result never supports report',()=>{
 const a=propose(initial(),0,tool());const b=recordTool(a,a.revision,a.pending.id,{status:'UNAVAILABLE'});
 assert.throws(()=>propose(b,b.revision,finish()),/UNVERIFIED_EVIDENCE/);
 assert.throws(()=>recordTool(a,a.revision,a.pending.id,{...artifact(),status:'UNAVAILABLE'}),/FAILED_RESULT/);
});
test('future and mismatched evidence refused',()=>{
 const a=propose(initial(),0,tool());const x=artifact();x.artifact.availableAt='2026-01-03T00:00:00Z';
 assert.throws(()=>recordTool(a,a.revision,a.pending.id,x),/FUTURE_EVIDENCE/);
 const y=artifact();y.artifact.objectId='other';assert.throws(()=>recordTool(a,a.revision,a.pending.id,y),/BINDING_MISMATCH/);
});
test('strong labels need verified facts, WATCH requires plan',()=>{
 const a=withEvidence();
 assert.throws(()=>propose(a,a.revision,finish('KNOWN_OBJECT')),/ASSOCIATION_NOT_VERIFIED/);
 assert.throws(()=>propose(a,a.revision,finish('LIKELY_ARTIFACT')),/ARTIFACT_NOT_VERIFIED/);
 assert.throws(()=>propose(a,a.revision,{...finish(),revisitBy:'invalid'}),/WATCH_PLAN_REQUIRED/);
 const b=withEvidence(['TERMINAL_ARTIFACT']);assert.equal(propose(b,b.revision,finish('LIKELY_ARTIFACT')).phase,'COMPLETE');
});
test('finite budget preserves evidence as partial',()=>{
 const a=propose(initial(1),0,tool());const b=recordTool(a,a.revision,a.pending.id,artifact());const c=propose(b,b.revision,tool('color'));
 assert.equal(c.phase,'PARTIAL');assert.deepEqual(c.report.evidenceIds,['ev-1']);
});
test('cancel and corrupt checkpoint reject late results',async()=>{
 const a=propose(initial(),0,tool());const b=cancel(a,a.revision);
 assert.throws(()=>recordTool(b,b.revision,a.pending.id,artifact()),/TERMINAL/);
 const bad=await checkpoint(a);bad.state.stepsUsed=100;await assert.rejects(restore(bad),/CORRUPT/);
});
