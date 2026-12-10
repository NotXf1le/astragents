// Tool applicability is a projection of an already replay-verified immutable
// scientific bundle. It describes what cannot be measured, not an observation.
import {normalizeObservationBoundary} from './research-time-context.mjs';
const schemaVersion='web-research-tool-applicability-v1',temporalSchemaVersion='web-research-tool-applicability-v2';
const artifactKinds=Object.freeze(['PACKET_ARCHIVE','PACKET_MANIFEST','SSO_EVIDENCE','SSO_SUMMARY','PROTOCOL_MANIFEST']);
const hash=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const count=value=>Number.isSafeInteger(value)&&value>=0;
const check=condition=>{if(!condition)throw new Error('TOOL_APPLICABILITY_INVALID');};

export function validateToolApplicability(state,applicability){
 check([schemaVersion,temporalSchemaVersion].includes(applicability?.schemaVersion)&&applicability.objectId===state.objectId&&typeof applicability.availableAt==='string'&&Number.isFinite(Date.parse(applicability.availableAt))&&Date.parse(applicability.availableAt)<=Date.parse(state.cutoff));
 const bindings=applicability.artifactHashes;
 check(bindings&&Object.keys(bindings).length===artifactKinds.length&&artifactKinds.every(kind=>hash(bindings[kind]))&&bindings.PACKET_ARCHIVE===state.packetHash);
 check(count(applicability.eligibleAstrometricEpochs)&&count(applicability.plannedSsoQueries));
 // Canonical allowlisted fields only, not arbitrary provider or archive data.
 const boundary=applicability.schemaVersion===temporalSchemaVersion?normalizeObservationBoundary(applicability.observationBoundary,state.cutoff):null;
 check(applicability.schemaVersion!==temporalSchemaVersion||boundary!==null);
 return {schemaVersion:applicability.schemaVersion,objectId:state.objectId,availableAt:applicability.availableAt,artifactHashes:Object.fromEntries(artifactKinds.map(kind=>[kind,bindings[kind]])),eligibleAstrometricEpochs:applicability.eligibleAstrometricEpochs,plannedSsoQueries:applicability.plannedSsoQueries,...(boundary?{observationBoundary:boundary}:{})};
}

export function deriveToolApplicability(state,verified){
 const deterministic=verified?.deterministic_verification,sso=verified?.sso_verification;
 check(verified?.packet_id===state.objectId&&deterministic?.status==='PASS'&&deterministic.packet_id===state.objectId&&sso?.status==='PASS'&&sso.base_packet_id===state.objectId);
 check(Array.isArray(verified.artifacts)&&verified.artifacts.length===artifactKinds.length&&new Set(verified.artifacts.map(a=>a.kind)).size===artifactKinds.length);
 const artifactHashes=Object.fromEntries(verified.artifacts.map(a=>[a.kind,a.sha256]));
 check(sso.artifact_sha256===artifactHashes.SSO_EVIDENCE);
 const fit=deterministic.computed?.motion_fit,eligibleAstrometricEpochs=fit?.input_summary?.epoch_count;
 check(count(eligibleAstrometricEpochs)&&Array.isArray(fit.input_epochs)&&fit.input_epochs.length===eligibleAstrometricEpochs);
 if(eligibleAstrometricEpochs<2)check(fit.reason==='fewer_than_two_astrometric_epochs'&&fit.classification==='unresolved'&&fit.parameters?.reference_jd===null&&fit.parameters?.speed_arcsec_per_day===null);
 const summary=sso.summary,counts=summary?.counts,plannedSsoQueries=counts?.planned_query_epochs;
 check(count(plannedSsoQueries)&&count(counts.queried_epochs)&&count(counts.complete_queries)&&counts.complete_queries<=counts.queried_epochs&&counts.queried_epochs<=plannedSsoQueries);
 if(plannedSsoQueries===0)check(sso.conclusion==='INDETERMINATE'&&summary.query_scope==='unavailable'&&summary.query_selection?.stop_reason==='TRIGGER_NOT_QUERYABLE');
 // Calendar metadata is supplementary to the applicability decision. If a
 // verified legacy packet lacks a compatible time boundary, retain v1 and
 // leave observation time unknown rather than fail an otherwise valid job.
 const boundary=normalizeObservationBoundary(verified.observation_boundary,state.cutoff);
 return validateToolApplicability(state,{schemaVersion:boundary?temporalSchemaVersion:schemaVersion,objectId:verified.packet_id,availableAt:verified.created_at_utc,artifactHashes,eligibleAstrometricEpochs,plannedSsoQueries,...(boundary?{observationBoundary:boundary}:{})});
}

// Derived rather than persisted separately so there is one source of truth.
export function unavailableResearchTests(state){
 if(!Object.hasOwn(state,'toolApplicability'))return [];
 const {eligibleAstrometricEpochs,plannedSsoQueries}=validateToolApplicability(state,state.toolApplicability);
 const result=[];
 if(eligibleAstrometricEpochs<2)result.push({tool:'solar_system',purpose:'motion',reason:'INSUFFICIENT_ASTROMETRIC_EPOCHS',eligibleAstrometricEpochs});
 if(plannedSsoQueries===0)result.push({tool:'solar_system',purpose:'known_match',reason:'TRIGGER_NOT_QUERYABLE',plannedSsoQueries});
 return result;
}
