// Server-owned immutable bundle lookup. Every turn rechecks current account,
// legal state, admission binding, and live lease before model/provider I/O.
export function makeResearchBundleLoader({db,readArtifact,protocolVersion,manifestHash,termsVersion,privacyVersion,clock,requiredPlatformProvider=null}){
 const query=`SELECT ${requiredPlatformProvider?"a.model_provider,":""}a.id,a.user_id,a.round_id,a.packet_id,a.packet_hash,a.funding,a.credential_id,j.revision,j.generation,j.lease_owner,j.lease_until,
 b.packet_content_sha256,b.packet_archive_sha256,b.packet_manifest_sha256,b.sso_evidence_sha256,b.sso_summary_sha256,b.protocol_manifest_sha256,b.created_at,
 r.protocol_version,s.trigger_candid
 FROM web_research_admissions a JOIN web_research_jobs j ON j.id=a.id
 JOIN users u ON u.id=a.user_id JOIN scientific_bundles b ON b.object_round_id=a.round_id
 JOIN object_rounds r ON r.id=a.round_id JOIN source_receipts s ON s.id=r.source_receipt_id
 WHERE a.id=? AND j.user_id=a.user_id AND j.phase='RUNNING' AND j.lease_owner=? AND j.generation=? AND j.revision=? AND j.lease_until>?
 AND u.status='ACTIVE' AND EXISTS(SELECT 1 FROM auth_identities i WHERE i.user_id=u.id AND i.status='ACTIVE') AND (a.funding='PLATFORM' OR (a.funding='BYOK' AND EXISTS(SELECT 1 FROM web_research_credential_refs c JOIN web_research_vault v ON v.credential_id=c.id WHERE c.id=a.credential_id AND c.user_id=a.user_id AND c.state='ACTIVE'))) AND b.state='READY' AND r.state='ACTIVE'
 AND a.packet_id=b.packet_id AND a.packet_hash=b.packet_archive_sha256 AND r.protocol_version=? AND b.protocol_manifest_sha256=?
 AND EXISTS(SELECT 1 FROM legal_acceptances l WHERE l.user_id=u.id AND l.document_type='TERMS' AND l.document_version=?)
 AND EXISTS(SELECT 1 FROM legal_acceptances l WHERE l.user_id=u.id AND l.document_type='PRIVACY' AND l.document_version=?)`;
 async function context({lease,revision,state}){
  const row=await db.prepare(query).bind(lease.id,lease.owner,lease.generation,revision,clock(),protocolVersion,manifestHash,termsVersion,privacyVersion).first();
  if(!row||(requiredPlatformProvider&&row.funding==="PLATFORM"&&row.model_provider!==requiredPlatformProvider)||row.id!==state.id||row.packet_id!==state.objectId||row.packet_hash!==state.packetHash||row.created_at*1000>Date.parse(state.cutoff))return null;
  return row;
 }
 async function load({lease,revision,state}){
  const row=await context({lease,revision,state});if(!row)return null;
  const specs=[['PACKET_ARCHIVE','packet_archive_sha256'],['PACKET_MANIFEST','packet_manifest_sha256'],['SSO_EVIDENCE','sso_evidence_sha256'],['SSO_SUMMARY','sso_summary_sha256'],['PROTOCOL_MANIFEST','protocol_manifest_sha256']];
  const artifacts=new Map(),descriptors=[];let total=0;
  for(const [kind,field] of specs){
   const item=await readArtifact(row[field]);
   if(!item||item.row.artifact_kind!==kind||item.row.sha256!==row[field]||item.bytes.byteLength!==item.row.byte_length)throw new Error('BUNDLE_ARTIFACT_MISMATCH');
   total+=item.bytes.byteLength;if(total>24*1024*1024)throw new Error('BUNDLE_TOO_LARGE_FOR_STAGING');
   artifacts.set(kind,item.bytes);descriptors.push({kind,sha256:item.row.sha256,media_type:item.row.media_type,byte_length:item.row.byte_length});
  }
  if(!await context({lease,revision,state}))return null;
  return {bundle:{schema_version:'cloud-scientific-bundle-v2',object_round_id:row.round_id,packet_id:row.packet_id,packet_content_sha256:row.packet_content_sha256,protocol_version:row.protocol_version,trigger_candid:row.trigger_candid,created_at_utc:new Date(row.created_at*1000).toISOString(),artifacts:descriptors},artifacts};
 }
 return {authorize:async args=>!!await context(args),context,load};
}
