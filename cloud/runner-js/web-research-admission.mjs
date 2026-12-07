// Server-only admission service. The route must supply an authenticated active
// account and a round selected by the existing scientific eligibility policy.
import {createResearch,checkpoint} from './web-scientific-controller.mjs';
const validKey=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{16,96}$/.test(x);
export class WebResearchAdmission {
 constructor(db){this.db=db;}
 async balance(userId){
  const row=await this.db.prepare('SELECT COALESCE(SUM(amount),0) AS balance FROM web_research_credits WHERE user_id=?').bind(userId).first();
  return row?.balance??0;
 }
 async get(userId,requestKey){
  return this.db.prepare(`SELECT a.id,a.user_id,a.request_key,a.round_id,a.packet_id,a.packet_hash,a.funding,a.credential_id,j.phase,j.model_calls
   FROM web_research_admissions a JOIN web_research_jobs j ON j.id=a.id WHERE a.user_id=? AND a.request_key=?`).bind(userId,requestKey).first();
 }
 async start({userId,requestKey,roundId,funding,credentialId=null,now,maxSteps=8,maxModelCalls=12,admissionId=null,modelProvider=null}){
  if(!Number.isInteger(maxSteps)||maxSteps<1||maxSteps>32||!Number.isInteger(maxModelCalls)||maxModelCalls<1||maxModelCalls>32||!validKey(requestKey)||!Number.isSafeInteger(now)||now<0||!['PLATFORM','BYOK'].includes(funding)||(funding==='PLATFORM'&&credentialId!==null)||(funding==='BYOK'&&typeof credentialId!=='string')||(modelProvider!==null&&(modelProvider!=='OPENROUTER_PILOT'||funding!=='PLATFORM'||maxModelCalls>5)))throw new Error('INVALID_ADMISSION');
  const verifyReplay=row=>{
   if(row.round_id!==roundId||row.funding!==funding||row.credential_id!==credentialId)throw new Error('IDEMPOTENCY_CONFLICT');
   return row;
  };
  const existing=await this.get(userId,requestKey);
  if(existing)return verifyReplay(existing);
  const bundle=await this.db.prepare(`SELECT b.packet_id,b.packet_archive_sha256 FROM scientific_bundles b JOIN object_rounds r ON r.id=b.object_round_id WHERE b.object_round_id=? AND b.state='READY' AND r.state='ACTIVE' AND b.created_at<=?`).bind(roundId,now).first();
  if(!bundle)throw new Error('BUNDLE_NOT_READY');
  const id=admissionId??crypto.randomUUID();
  const snapshot=await checkpoint(createResearch({id,objectId:bundle.packet_id,packetHash:bundle.packet_archive_sha256,cutoff:new Date(now*1000).toISOString(),maxSteps}));
  // A single statement triggers both durable job creation and the debit.
  // Avoid firing BEFORE INSERT checks on a duplicate retry after depletion.
  const result=await this.db.prepare(`INSERT INTO web_research_admissions(id,user_id,request_key,round_id,packet_id,packet_hash,funding,credential_id,initial_snapshot,max_model_calls,created_at${modelProvider?",model_provider":""})
   SELECT ?,?,?,?,?,?,?,?,?,?,?${modelProvider?",?":""} WHERE NOT EXISTS(SELECT 1 FROM web_research_admissions WHERE user_id=? AND request_key=?)`)
   .bind(id,userId,requestKey,roundId,bundle.packet_id,bundle.packet_archive_sha256,funding,credentialId,JSON.stringify(snapshot),maxModelCalls,now,...(modelProvider?[modelProvider]:[]),userId,requestKey).run();
  if(!result.success)throw new Error('ADMISSION_FAILED');
  const row=await this.get(userId,requestKey);
  if(!row)throw new Error('ADMISSION_NOT_PERSISTED');
  return verifyReplay(row);
 }
}
