import type {D1Database} from '../db/d1.js';
import type {Env} from '../env.js';
import {ScientificRepository} from '../db/scientific-repository.js';
import {ArtifactService} from './artifact-service.js';
import {authoritativeTriggerEpoch,isPng} from './scientific-public-projection.js';
import {readBoundedZipEntry} from './zip-entry.js';
import {ApiError} from '../http/errors.js';
// @ts-ignore Runtime-neutral controller.
import {restore,assessFollowUpCatalog,assessResearchEligibility} from '../../runner-js/web-scientific-controller.mjs';
// @ts-ignore Runtime-neutral hashing.
import {sha256Hex,stableJson} from '../../runner-js/json.mjs';
export type PublicationRow={id:string;phase:string;snapshot:string;packet_id:string;packet_hash:string;source_object_id:string;user_id:string;username:string;palette_json:string;updated_at:number};
const statuses=new Set(['COMPLETE','UNAVAILABLE','INVALID','OUTSIDE_COVERAGE','INDETERMINATE']);
const actions=new Set(['LIKELY_ARTIFACT','KNOWN_OBJECT','WATCH','FOLLOW_UP_CANDIDATE']);
const reasons=new Set(['INSUFFICIENT_EVIDENCE','BUDGET_EXHAUSTED','MODEL_BUDGET_EXHAUSTED']);
const tests=new Set(['photometry:epochs','photometry:onset','photometry:color','stamps:subtraction','stamps:morphology','catalog:position','catalog:association','solar_system:motion','solar_system:known_match','multiwavelength:xray','multiwavelength:infrared','multiwavelength:ultraviolet','multiwavelength:radio']);
// Publish only deterministic catalog context for follow-up decisions. The
// optional projection must never hide an otherwise readable historical report.
export function projectFollowUpCatalog(state:any){
 if(state?.phase!=='COMPLETE'||state.report?.action!=='FOLLOW_UP_CANDIDATE')return undefined;
 try{const {assessment,checkStatus}=assessFollowUpCatalog(state,state.report.evidenceIds);return {assessment,checkStatus};}
 catch{return undefined;}
}
// Reassess only the cited evidence under the current policy. Eligibility is
// read-only metadata, not a new research decision or an amendment to a report.
function projectWatchFollowUpReview(state:any){
 if(state?.phase!=='COMPLETE'||state.report?.action!=='WATCH')return undefined;
 try{
  const eligibility=assessResearchEligibility(state,state.report.evidenceIds);
  if(!eligibility.eligibleActions.includes('FOLLOW_UP_CANDIDATE'))return {followUpEligible:false};
  const {assessment,checkStatus}=eligibility.followUp.catalog;
  return {followUpEligible:true,catalogAssociation:{assessment,checkStatus}};
 }catch{return undefined;}
}
export async function publicWebPublication(db:D1Database,row:PublicationRow){
 try{
  const state=await restore(JSON.parse(row.snapshot));
  if(state.id!==row.id||state.objectId!==row.packet_id||state.packetHash!==row.packet_hash||state.phase!==row.phase||!state.report||row.phase!=='COMPLETE')return null;
  if(!/^ZTF[0-9]{2}[a-z]+$/i.test(row.source_object_id)||!/^[a-z0-9_]{3,24}$/.test(row.username))return null;
  const outcome=row.phase==='COMPLETE'?state.report.action:state.report.reason;
  if(!(row.phase==='COMPLETE'?actions:reasons).has(outcome))return null;
  const evidence=new Set<string>();const facts=new Set<string>();let epochs:Array<{jd:number;band:string;mag:number;error:number|null}>=[];let observationJd:number|null=null;const checks:Array<{test:string;status:string}>=[];
  for(const e of state.evidence){
   const test=e.test?.tool+':'+e.test?.purpose;
   if(!tests.has(test)||!statuses.has(e.status))return null;
   if(e.status==='COMPLETE'){
    if(!e.data||typeof e.sha256!=='string'||await sha256Hex(stableJson(e.data))!==e.sha256)return null;
    if(e.liveReceipt){
     const r=e.liveReceipt;
     const receipt=await db.prepare("SELECT artifact_sha256,persisted_at FROM web_mw_receipts WHERE job_id=? AND domain=? AND call_id=? AND packet_hash=?").bind(row.id,r.domain,r.callId,row.packet_hash).first<{artifact_sha256:string;persisted_at:number}>();
     if(!receipt||receipt.artifact_sha256!==r.artifactSha256||r.jobId!==row.id||r.packetHash!==row.packet_hash||new Date(receipt.persisted_at).toISOString()!==e.availableAt||r.persistedAt!==e.availableAt||e.data.sourceSha256!==receipt.artifact_sha256)return null;
    }
    evidence.add(e.id);
    if(state.report.evidenceIds.includes(e.id)){
     for(const f of e.verifiedFacts??[])if(['TERMINAL_ARTIFACT','EXPLANATORY_ASSOCIATION','POSITIVE_SIGNAL','TRIGGER_TRIPLET_PRESENT','MOTION_STATIONARY_RELIABLE','SSO_NO_ELIGIBLE_MATCH'].includes(f))facts.add(f);
     const jd=e.data.cutoffJd;
     if(typeof jd==='number'&&Number.isFinite(jd)&&jd>2400000&&jd<2600000)observationJd=jd;
     if(test==='photometry:epochs'&&Array.isArray(e.data.epochs)){
      epochs=e.data.epochs.slice(0,100).filter((x:any)=>typeof x.jd==='number'&&Number.isFinite(x.jd)&&x.jd<=jd&&x.jd>2400000&&['g','r','i'].includes(x.band)&&typeof x.magpsf==='number'&&Number.isFinite(x.magpsf)&&x.magpsf>0&&x.magpsf<40&&[true,'t','1',1].includes(x.isdiffpos)).map((x:any)=>({jd:x.jd,band:x.band,mag:x.magpsf,error:typeof x.sigmapsf==='number'&&Number.isFinite(x.sigmapsf)&&x.sigmapsf>=0&&x.sigmapsf<10?x.sigmapsf:null}));
     }
    }
   }
   checks.push({test,status:e.status});
  }
  if(!Array.isArray(state.report.evidenceIds)||(row.phase==='COMPLETE'&&(!evidence.size||!state.report.evidenceIds.length))||state.report.evidenceIds.some((id:unknown)=>typeof id!=='string'||!evidence.has(id)))return null;
  const palette=JSON.parse(row.palette_json);
  if(!Array.isArray(palette)||palette.length!==3||palette.some(x=>typeof x!=='string'||!/^#[0-9a-f]{6}$/i.test(x)))return null;
  // Public projection is allowlisted: no model free text, raw evidence,
  // internal job identifiers, source archive URLs, financial or account data.
  // authorId is the same public user id the profile endpoint already returns; it seeds the avatar.
  const catalogAssociation=projectFollowUpCatalog(state);
  const watchReview=projectWatchFollowUpReview(state);
  return {id:await sha256Hex('public-web-research:'+row.id),...(catalogAssociation?{catalogAssociation}:{}),...watchReview,object:row.source_object_id,author:row.username,authorId:row.user_id,palette,phase:row.phase,outcome,publishedAt:new Date(row.updated_at*1000).toISOString(),observationJd,facts:[...facts],epochs,checks};
 }catch{return null;}
}
type PublicationCursor={updatedAt:number;jobId:string};
async function publicationRows(db:D1Database,author:string|null=null,jobId:string|null=null,after:string|null=null,pageAfter:PublicationCursor|null=null,limit=50){
 const ready=await db.prepare("SELECT 1 AS ready FROM sqlite_master WHERE type='table' AND name='web_research_publication_intents'").first();
 if(!ready)return [];
 const result=await db.prepare(`SELECT j.id,j.phase,j.snapshot,j.updated_at,a.packet_id,a.packet_hash,r.source_object_id,u.id AS user_id,u.username,p.palette_json
 FROM web_research_jobs j JOIN web_research_admissions a ON a.id=j.id
 JOIN web_research_publication_intents i ON i.user_id=a.user_id AND i.request_key=a.request_key
 JOIN users u ON u.id=a.user_id AND u.status='ACTIVE'
 JOIN user_profiles p ON p.user_id=u.id
 JOIN object_rounds r ON r.id=a.round_id
 WHERE j.phase='COMPLETE' AND j.user_id=a.user_id AND (? IS NULL OR u.username=?) AND (? IS NULL OR j.id=?) AND (i.created_at<=a.created_at OR i.explicit_existing=1)
 AND (? IS NULL OR j.id>?)
 AND (? IS NULL OR j.updated_at<? OR (j.updated_at=? AND j.id>?))
 ORDER BY CASE WHEN ? IS NULL THEN j.updated_at END DESC,j.id LIMIT ?`).bind(author,author,jobId,jobId,after,after,pageAfter?.updatedAt??null,pageAfter?.updatedAt??null,pageAfter?.updatedAt??null,pageAfter?.jobId??null,after,limit).all<PublicationRow>();
 if(!result.success)throw new Error('PUBLICATIONS_UNAVAILABLE');
 return result.results??[];
}
export async function listWebPublications(db:D1Database,author:string|null=null,jobId:string|null=null){
 const rows=await publicationRows(db,author,jobId);
 return (await Promise.all(rows.map(row=>publicWebPublication(db,row)))).filter(x=>x!==null);
}

// Public cursors contain only a timestamp and the opaque public hash, never an
// internal job identifier. The raw row boundary also advances past invalid
// or unavailable projections, so a short/empty page does not end the scan.
export async function listWebPublicationsPage(db:D1Database,author:string|null=null,cursor:string|null=null){
 let pageAfter:PublicationCursor|null=null;
 if(cursor!==null){
  const match=/^(0|[1-9][0-9]{0,14})\.([a-f0-9]{64})$/.exec(cursor);
  const updatedAt=Number(match?.[1]);
  const id=match?.[2];
  if(!id||!Number.isSafeInteger(updatedAt))throw new ApiError(400,'INVALID_CURSOR','Invalid publication cursor');
  const jobId=await findWebPublicationJobId(db,id,author,null,updatedAt);
  if(!jobId)throw new ApiError(400,'INVALID_CURSOR','Publication cursor is no longer available');
  pageAfter={updatedAt,jobId};
 }
 const fetched=await publicationRows(db,author,null,null,pageAfter,51);
 const rows=fetched.slice(0,50);
 const publications=(await Promise.all(rows.map(row=>publicWebPublication(db,row)))).filter(x=>x!==null);
 const last=fetched.length>50?rows[rows.length-1]:undefined;
 return {publications,nextCursor:last?last.updated_at+'.'+await sha256Hex('public-web-research:'+last.id):null};
}

export async function countRankedPublications(db:D1Database){
 const counts=new Map<string,number>();
 let after='';
 for(;;){
  const rows=await publicationRows(db,null,null,after);
  const publications=await Promise.all(rows.map(row=>publicWebPublication(db,row)));
  for(const publication of publications)if(publication)counts.set(publication.author,(counts.get(publication.author)??0)+1);
  if(rows.length<50)return counts;
  after=rows[rows.length-1]!.id;
 }
}

// Resolve legacy opaque share links independently of the paginated Feed.
export async function findWebPublicationJobId(db:D1Database,id:string,author:string|null=null,object:string|null=null,updatedAt:number|null=null):Promise<string|null>{
 if(!/^[a-f0-9]{64}$/.test(id))return null;
 const ready=await db.prepare("SELECT 1 AS ready FROM sqlite_master WHERE type='table' AND name='web_research_publication_intents'").first();
 if(!ready)return null;
 let after='';
 for(;;){
  const result=await db.prepare(`SELECT j.id FROM web_research_jobs j
   JOIN web_research_admissions a ON a.id=j.id AND j.user_id=a.user_id
   JOIN web_research_publication_intents i ON i.user_id=a.user_id AND i.request_key=a.request_key
   JOIN users u ON u.id=a.user_id AND u.status='ACTIVE'
   JOIN object_rounds r ON r.id=a.round_id
   WHERE j.phase='COMPLETE' AND (i.created_at<=a.created_at OR i.explicit_existing=1) AND j.id>? AND (? IS NULL OR u.username=?) AND (? IS NULL OR r.source_object_id=?) AND (? IS NULL OR j.updated_at=?)
   ORDER BY j.id LIMIT 200`).bind(after,author,author,object,object,updatedAt,updatedAt).all<{id:string}>();
  if(!result.success)throw new Error('PUBLICATIONS_UNAVAILABLE');
  const rows=result.results??[];
  for(const row of rows)if(await sha256Hex('public-web-research:'+row.id)===id)return row.id;
  if(rows.length<200)return null;
  after=rows[rows.length-1]!.id;
 }
}
export async function findWebPublication(db:D1Database,id:string){
 const jobId=await findWebPublicationJobId(db,id);
 return jobId?(await listWebPublications(db,null,jobId))[0]??null:null;
}

// A public image is accessible only through a currently eligible published
// report, using its public opaque ID and the authoritative trigger epoch.
export async function webPublicationImage(env:Env,id:string,author:string,object:string,plane:string){
 if(!/^[a-f0-9]{64}$/.test(id)||!/^[a-z0-9_]{3,24}$/.test(author)||!/^ZTF[0-9]{2}[a-z]+$/i.test(object)||!['science','template','difference'].includes(plane))throw new ApiError(404,'PUBLIC_IMAGE_NOT_FOUND','Published image is unavailable');
 const jobId=await findWebPublicationJobId(env.DB,id,author,object);
 if(!jobId)throw new ApiError(404,'PUBLIC_IMAGE_NOT_FOUND','Published image is unavailable');
 const rows=await env.DB.prepare(`SELECT j.id,j.phase,j.snapshot,j.updated_at,a.packet_id,a.packet_hash,r.source_object_id,u.id AS user_id,u.username,p.palette_json,receipt.trigger_candid
 FROM web_research_jobs j JOIN web_research_admissions a ON a.id=j.id AND j.user_id=a.user_id
 JOIN web_research_publication_intents i ON i.user_id=a.user_id AND i.request_key=a.request_key
 JOIN users u ON u.id=a.user_id AND u.status='ACTIVE'
 JOIN user_profiles p ON p.user_id=u.id
 JOIN object_rounds r ON r.id=a.round_id JOIN source_receipts receipt ON receipt.id=r.source_receipt_id
 WHERE j.phase='COMPLETE' AND j.id=? AND u.username=? AND r.source_object_id=? AND (i.created_at<=a.created_at OR i.explicit_existing=1)
 ORDER BY j.updated_at DESC,j.id LIMIT 1`).bind(jobId,author,object).all<PublicationRow&{trigger_candid:string}>();
 for(const row of rows.results??[]){
  if(await sha256Hex('public-web-research:'+row.id)!==id)continue;
  if(!await publicWebPublication(env.DB,row))break;
  const bytes=await packetPlaneImage(env,row.packet_hash,row.trigger_candid,plane);
  if(!bytes)break;
  return bytes;
 }
 throw new ApiError(404,'PUBLIC_IMAGE_NOT_FOUND','Published image is unavailable');
}
export async function packetPlaneImage(env:Env,packetHash:string,triggerCandid:string,plane:string):Promise<Uint8Array|null>{
 if(!['science','template','difference'].includes(plane))return null;
 const repository=new ScientificRepository(env.DB),artifact=await repository.findArtifact(packetHash);
 if(!artifact||artifact.artifact_kind!=='PACKET_ARCHIVE'||artifact.byte_length>32*1024*1024)return null;
 const packet=await new ArtifactService(env,repository).read(artifact);
 const epoch=await authoritativeTriggerEpoch(packet,triggerCandid);
 const bytes=await readBoundedZipEntry(packet,`observations/${epoch}/${plane}.png`,4*1024*1024);
 return isPng(bytes)?bytes:null;
}
