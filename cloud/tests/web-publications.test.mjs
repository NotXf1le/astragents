import test from 'node:test';
import assert from 'node:assert/strict';
import {SqliteD1Database} from './support/sqlite-d1.mjs';
import {listWebPublications,listWebPublicationsPage,findWebPublication,countRankedPublications} from '../dist/services/web-publications.js';
import {webRanking} from '../dist/services/web-community-service.js';
import {createResearch,propose,recordTool,checkpoint} from '../runner-js/web-scientific-controller.mjs';
import {sha256Hex,stableJson} from '../runner-js/json.mjs';
import {readFileSync} from 'node:fs';
test('terminal consented reports publish immediately without personal or raw data; older drafts and invalid evidence stay private',async()=>{
 const db=new SqliteD1Database();
 try{
 db.database.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,status TEXT,username TEXT); CREATE TABLE user_profiles(user_id TEXT,palette_json TEXT,display_name TEXT); CREATE TABLE object_rounds(id TEXT,source_object_id TEXT); CREATE TABLE web_research_jobs(id TEXT,user_id TEXT,phase TEXT,snapshot TEXT,updated_at INT); CREATE TABLE web_research_admissions(id TEXT,user_id TEXT,request_key TEXT,packet_id TEXT,packet_hash TEXT,round_id TEXT,created_at INT);
 INSERT INTO users VALUES('u','ACTIVE','test_author'); INSERT INTO user_profiles VALUES('u','["#abcdef","#434344","#aaabab"]','Test Author'); INSERT INTO object_rounds VALUES('r','ZTF26abc');`);
 db.database.exec(readFileSync(new URL('../migrations/0033_web_publication_intent.sql',import.meta.url),'utf8'));
 db.database.exec(readFileSync(new URL('../migrations/0034_web_publication_existing_consent.sql',import.meta.url),'utf8'));
 const add=async(id,consent,phase='COMPLETE',corrupt=false,user='u')=>{
 const data={source:'PACKET_ARCHIVE',raw:'PRIVATE_TOKEN_NOT_FOR_PUBLIC',cutoffJd:2461378.5,epochs:[{jd:2461378.4,band:'g',magpsf:19.2,sigmapsf:0.1,isdiffpos:true},{jd:2461379,band:'g',magpsf:18,isdiffpos:true},{jd:2461378.3,band:'r',magpsf:18,isdiffpos:false}]};
 let s=createResearch({id,objectId:'packet',packetHash:'a'.repeat(64),cutoff:'2026-12-04T08:00:00Z'});
 s=propose(s,0,{kind:'tool',tool:'photometry',purpose:'epochs',question:'q',hypothesis:'h',expectedEvidence:'e'});
 s=recordTool(s,1,s.pending.id,{status:'COMPLETE',artifact:{id:'evidence1',sha256:await sha256Hex(stableJson(data)),objectId:'packet',packetHash:'a'.repeat(64),availableAt:'2026-12-04T07:00:00Z',verifiedFacts:['PACKET_POLICY_CHECKED'],data}});
 s=phase==='PARTIAL'?propose(s,2,{kind:'insufficient',limitation:'private model text'}):propose(s,2,{kind:'finish',action:'WATCH',rationale:'private model text',limitation:'fixture',revisitBy:'2026-12-05T08:00:00Z',flipCondition:'new observations',evidenceIds:['evidence1']});
 if(corrupt)s.evidence[0].data.raw='tampered';
 db.database.prepare('INSERT INTO web_research_jobs VALUES(?,?,?,?,?)').run(id,user,phase,JSON.stringify(await checkpoint(s)),200);
 db.database.prepare('INSERT INTO web_research_admissions VALUES(?,?,?,?,?,?,?)').run(id,user,'request_'+id,'packet','a'.repeat(64),'r',100);
 if(consent)db.database.prepare('INSERT INTO web_research_publication_intents(user_id,request_key,created_at) VALUES(?,?,?)').run(user,'request_'+id,99);
 };
 await add('public',true);await add('private',false);await add('invalid',true,'COMPLETE',true);await add('partial',true,'PARTIAL');await add('running',true,'RUNNING');
 const rows=await listWebPublications(db);assert.equal(rows.length,1);assert.equal(rows[0].author,'test_author');assert.equal(rows[0].outcome,'WATCH');
 assert.equal(rows[0].observationJd,2461378.5);assert.deepEqual(rows[0].epochs,[{jd:2461378.4,band:'g',mag:19.2,error:0.1}]);assert.deepEqual(rows[0].facts,[]);assert.equal(rows[0].phase,'COMPLETE');assert.deepEqual(rows[0].checks,[{test:'photometry:epochs',status:'COMPLETE'}]);assert.doesNotMatch(JSON.stringify(rows),/PRIVATE_TOKEN|private model text|request_public|packet/);
 assert.equal((await listWebPublications(db,'other_user')).length,0);assert.equal((await listWebPublications(db,'test_author','private')).length,0);
 db.database.prepare("INSERT INTO web_research_publication_intents(user_id,request_key,created_at,explicit_existing) VALUES(?,?,?,1)").run('u','request_private',201);
 assert.equal((await listWebPublications(db,'test_author','private')).length,1);
 // A terminal partial with no successful checks is an inconclusive publication, not a scientific claim.
 let empty=createResearch({id:'noevidence',objectId:'packet',packetHash:'a'.repeat(64),cutoff:'2026-12-04T08:00:00Z'});
 empty=propose(empty,0,{kind:'tool',tool:'photometry',purpose:'epochs',question:'q',hypothesis:'h',expectedEvidence:'e'});
 empty=recordTool(empty,1,empty.pending.id,{status:'UNAVAILABLE'});
 empty=propose(empty,2,{kind:'insufficient',limitation:'No verified evidence'});
 db.database.prepare('INSERT INTO web_research_jobs VALUES(?,?,?,?,?)').run('noevidence','u','PARTIAL',JSON.stringify(await checkpoint(empty)),200);
 db.database.prepare('INSERT INTO web_research_admissions VALUES(?,?,?,?,?,?,?)').run('noevidence','u','request_noevidence','packet','a'.repeat(64),'r',100);
 db.database.prepare('INSERT INTO web_research_publication_intents(user_id,request_key,created_at) VALUES(?,?,?)').run('u','request_noevidence',99);
 const incomplete=await listWebPublications(db,'test_author','noevidence');assert.equal(incomplete.length,0);assert.equal((await listWebPublications(db,'test_author','partial')).length,0);
 const oldId=await sha256Hex('public-web-research:public');
 for(let i=0;i<205;i++){const id='new'+String(i).padStart(3,'0');await add(id,true);db.database.prepare('UPDATE web_research_jobs SET updated_at=? WHERE id=?').run(i<100?400:300+i,id);}
 assert.equal((await listWebPublications(db)).some(row=>row.id===oldId),false);
 assert.equal((await findWebPublication(db,oldId)).id,oldId);
 assert.equal((await countRankedPublications(db)).get('test_author'),207);
 assert.deepEqual(await webRanking({DB:db}),[{userId:'u',username:'test_author',displayName:'Test Author',palette:['#abcdef','#434344','#aaabab'],completedCount:207,consensusContributionCount:0,calibrationScore:0,rank:1}]);
 // The second contributor's report of the same astronomical object lives
 // beyond the first page. Cursor pagination preserves each distinct report.
 db.database.exec(`INSERT INTO users VALUES('v','ACTIVE','other_author'); INSERT INTO user_profiles VALUES('v','["#abcdef","#434344","#aaabab"]','Other Author');`);
 await add('older-other',true,'COMPLETE',false,'v');
 db.database.prepare('UPDATE web_research_jobs SET updated_at=? WHERE id=?').run(201,'older-other');
 // A page of consented but invalid snapshots must not silently end pagination.
 for(let i=0;i<50;i++){const id='invalid-new'+String(i).padStart(3,'0');await add(id,true,'COMPLETE',true);db.database.prepare('UPDATE web_research_jobs SET updated_at=? WHERE id=?').run(999,id);}
 const firstPage=await listWebPublicationsPage(db);
 assert.equal(firstPage.publications.length,0);assert.ok(firstPage.nextCursor);
 assert.match(firstPage.nextCursor,/^999\.[a-f0-9]{64}$/);assert.doesNotMatch(firstPage.nextCursor,/invalid-new/);
 assert.equal((await listWebPublicationsPage(db,'other_author')).publications.length,1);
 await assert.rejects(listWebPublicationsPage(db,'other_author',firstPage.nextCursor),error=>error.code==='INVALID_CURSOR');
 await assert.rejects(listWebPublicationsPage(db,null,'invalid'),error=>error.code==='INVALID_CURSOR');
 const all=[];const cursors=new Set();let cursor=null;
 do{
  const page=await listWebPublicationsPage(db,null,cursor);
  assert.ok(page.publications.length<=50);all.push(...page.publications);cursor=page.nextCursor;
  if(cursor){assert.ok(!cursors.has(cursor));cursors.add(cursor);}
 }while(cursor);
 assert.equal(all.length,208);assert.equal(new Set(all.map(row=>row.id)).size,208);
 assert.equal(all.filter(row=>row.author==='other_author').length,1);assert.ok(all.every(row=>row.object==='ZTF26abc'));
 assert.deepEqual(all.map(x=>Date.parse(x.publishedAt)),all.map(x=>Date.parse(x.publishedAt)).sort((a,b)=>b-a));
 assert.ok(all.some(row=>row.id===oldId));assert.equal((await findWebPublication(db,oldId)).id,oldId);
 assert.equal(await findWebPublication(db,await sha256Hex('public-web-research:partial')),null);
 assert.equal(await findWebPublication(db,await sha256Hex('public-web-research:invalid')),null);
 assert.equal(await findWebPublication(db,'f'.repeat(64)),null);
 db.database.exec("UPDATE users SET status='DELETED'");assert.equal((await listWebPublications(db)).length,0);assert.equal(await findWebPublication(db,oldId),null);assert.equal((await countRankedPublications(db)).size,0);
 }finally{db.close();}
});

test('follow-up projection distinguishes cited qualified catalog evidence from unresolved checks, retaining each report ID',async()=>{
 const {publicWebPublication}=await import('../dist/services/web-publications.js');
 const hash='a'.repeat(64),availableAt='2026-12-04T07:00:00Z';
 async function make(id,catalogStatus,qualifies=false,action='FOLLOW_UP_CANDIDATE'){
  let s=createResearch({id,objectId:'packet',packetHash:hash,cutoff:'2026-12-04T08:00:00Z'});
  const check=async(tool,purpose,facts,data,status='COMPLETE')=>{
   s=propose(s,s.revision,{kind:'tool',tool,purpose,question:'q',hypothesis:'h',expectedEvidence:'e'});
   const artifact={id:tool+'-'+purpose,sha256:await sha256Hex(stableJson(data)),objectId:s.objectId,packetHash:hash,availableAt,verifiedFacts:facts,data};
   s=recordTool(s,s.revision,s.pending.id,status==='COMPLETE'?{status,artifact}:{status});
  };
  await check('photometry','epochs',['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL'],{source:'PACKET_ARCHIVE',cutoffJd:2461378.5,raw:'private-model-input'});
  await check('stamps','morphology',['TRIGGER_TRIPLET_PRESENT'],{source:'PACKET_ARCHIVE'});
  await check('solar_system','motion',['MOTION_STATIONARY_RELIABLE'],{source:'PACKET_ARCHIVE'});
  await check('solar_system','known_match',qualifies?['SSO_NO_ELIGIBLE_MATCH']:[],{source:'SSO_EVIDENCE',conclusion:qualifies?'NO_ELIGIBLE_MATCH':'INDETERMINATE',summary:{schema_version:'sso-investigation-summary-v1',conclusion:qualifies?'NO_ELIGIBLE_MATCH':'INDETERMINATE',diagnostic_conclusion:'NO_ELIGIBLE_MATCH',counts:{candidates_returned:0},query_selection:{resolved_compatible_trigger_identity_found:false}}},catalogStatus);
  s=propose(s,s.revision,{kind:'finish',action,rationale:'Private interpretation',limitation:'Private limitation',flipCondition:'A new independent observation',...(action==='WATCH'?{revisitBy:'2026-12-05T08:00:00Z'}:{}),evidenceIds:s.evidence.filter(e=>e.status==='COMPLETE').map(e=>e.id)});
  return s;
 }
 const db=new SqliteD1Database();
 try{
  async function publication(s){return publicWebPublication(db,{id:s.id,phase:s.phase,snapshot:JSON.stringify(await checkpoint(s)),packet_id:s.objectId,packet_hash:hash,source_object_id:'ZTF26abc',user_id:'u',username:'test_user',palette_json:'["#123456","#abcdef","#ffffff"]',updated_at:100});}
  const qualified=await make('qualified','COMPLETE',true),unresolved=await make('unresolved','COMPLETE'),missing=await make('missing','UNAVAILABLE');
  const rows=await Promise.all([qualified,unresolved,missing].map(publication));
  assert.deepEqual(rows.map(x=>x.catalogAssociation),[{assessment:'QUALIFIED_NO_MATCH',checkStatus:'COMPLETE'},{assessment:'UNRESOLVED',checkStatus:'COMPLETE'},{assessment:'UNRESOLVED',checkStatus:'UNAVAILABLE'}]);
  assert.equal(rows[0].facts.includes('SSO_NO_ELIGIBLE_MATCH'),true);assert.equal(rows[1].facts.includes('SSO_NO_ELIGIBLE_MATCH'),false);
  assert.equal(new Set(rows.map(r=>r.id)).size,3);assert.equal(rows[0].id,await sha256Hex('public-web-research:qualified'));
  assert.doesNotMatch(JSON.stringify(rows),/Private interpretation|Private limitation|private-model-input|resolved_compatible_trigger_identity_found/);
  // Old snapshots remain readable and cannot borrow a negative from an
  // uncited known-match result (even though that check is complete).
  qualified.report.evidenceIds=qualified.report.evidenceIds.filter(e=>e!=='solar_system-known_match');
  const old=await publication(qualified);assert.equal(old.id,rows[0].id);assert.deepEqual(old.catalogAssociation,{assessment:'UNRESOLVED',checkStatus:'NOT_CITED'});assert.equal(old.facts.includes('SSO_NO_ELIGIBLE_MATCH'),false);
  // Reassess historical Watch eligibility without changing the saved decision,
  // author, public ID, date, evidence, or ranking contribution.
  const watch=await make('watch','COMPLETE',false,'WATCH'),before=await checkpoint(watch);
  const reconsidered=await publication(watch);assert.equal(reconsidered.outcome,'WATCH');
  assert.equal(reconsidered.followUpEligible,true);assert.deepEqual(reconsidered.catalogAssociation,{assessment:'UNRESOLVED',checkStatus:'COMPLETE'});
  assert.equal(reconsidered.facts.includes('SSO_NO_ELIGIBLE_MATCH'),false);assert.equal(reconsidered.author,'test_user');assert.equal(reconsidered.id,await sha256Hex('public-web-research:watch'));assert.equal(reconsidered.publishedAt,new Date(100000).toISOString());
  assert.deepEqual(await checkpoint(watch),before);
  assert.equal(rows[0].followUpEligible,undefined);
  // The original Watch citations, not all collected evidence and not a
  // model-supplied optional field, determine current-policy review eligibility.
  const omitted=structuredClone(watch);omitted.report.evidenceIds=omitted.report.evidenceIds.filter(id=>id!=='solar_system-motion');omitted.report.followUpEligible=true;
  const omittedProjection=await publication(omitted);assert.equal(omittedProjection.id,reconsidered.id);assert.equal(omittedProjection.outcome,'WATCH');assert.equal(omittedProjection.followUpEligible,false);assert.equal(omittedProjection.catalogAssociation,undefined);
  const uncited=structuredClone(watch);uncited.report.evidenceIds=uncited.report.evidenceIds.filter(id=>id!=='solar_system-known_match');
  assert.equal((await publication(uncited)).followUpEligible,false);
  const qualifiedWatch=await make('watch-qualified','COMPLETE',true,'WATCH');
  const qualifiedReview=await publication(qualifiedWatch);assert.equal(qualifiedReview.followUpEligible,true);assert.equal(qualifiedReview.outcome,'WATCH');assert.deepEqual(qualifiedReview.catalogAssociation,{assessment:'QUALIFIED_NO_MATCH',checkStatus:'COMPLETE'});
  const unavailableWatch=await make('watch-unavailable','UNAVAILABLE',false,'WATCH');
  assert.deepEqual((await publication(unavailableWatch)).catalogAssociation,{assessment:'UNRESOLVED',checkStatus:'UNAVAILABLE'});
  const invalidWatch=await make('watch-invalid','INVALID',false,'WATCH');assert.equal((await publication(invalidWatch)).followUpEligible,false);
  const precedence=structuredClone(watch);precedence.evidence.at(-1).verifiedFacts.push('EXPLANATORY_ASSOCIATION');
  assert.equal((await publication(precedence)).followUpEligible,false);
  const corrupt=structuredClone(watch);corrupt.evidence[0].data.raw='tampered';assert.equal(await publication(corrupt),null);
  unresolved.evidence.at(-1).data.conclusion='NO_ELIGIBLE_MATCH';assert.equal(await publication(unresolved),null);
 }finally{db.close();}
});
