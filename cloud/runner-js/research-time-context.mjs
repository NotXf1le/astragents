// Observation time (survey JD) and frozen evidence availability time are
// distinct. Calendar conversion is deterministic; it does not authenticate a
// historical provider time-scale or imply that a catalog was queried at JD.
const DAY_MS=86400000,UNIX_EPOCH_JD=2440587.5;
export function canonicalUtc(value){
 if(typeof value!=='string'||!Number.isFinite(Date.parse(value)))return null;
 return new Date(Date.parse(value)).toISOString();
}
export function julianCalendarUtc(jd){
 if(typeof jd!=='number'||!Number.isFinite(jd)||jd<=0)return null;
 const time=new Date((jd-UNIX_EPOCH_JD)*DAY_MS);
 return Number.isFinite(time.getTime())?time.toISOString():null;
}
export function normalizeObservationBoundary(boundary,availabilityCutoff){
 const observed=boundary?.observationCutoffJd,trigger=boundary?.triggerObservationJd;
 const observedUtc=julianCalendarUtc(observed),triggerUtc=trigger===null?null:julianCalendarUtc(trigger),available=canonicalUtc(availabilityCutoff);
 if(!observedUtc||!available||Date.parse(observedUtc)>Date.parse(available)||(trigger!==null&&(!triggerUtc||trigger>observed)))return null;
 return {observationCutoffJd:observed,triggerObservationJd:trigger};
}

// Older snapshots lack preflight observation metadata. Packet projections
// carry the exact frozen cutoff and, where available, the trigger observation
// JD. Use consistent packet-bound COMPLETE evidence only; never substitute
// the availability timestamp when the observation time is unknown.
function legacyObservationBoundary(state){
 const boundaries=state.evidence.filter(e=>e.status==='COMPLETE'&&e.data?.source==='PACKET_ARCHIVE'&&e.data.sourceSha256===state.packetHash&&e.data.packetAssessment?.sourceSha256===state.packetHash)
  .map(e=>normalizeObservationBoundary({observationCutoffJd:e.data.cutoffJd,triggerObservationJd:e.data.packetAssessment?.trigger?.jd??null},state.cutoff))
  .filter(Boolean);
 if(!boundaries.length)return null;
 const first=boundaries[0];
 if(boundaries.some(b=>b.observationCutoffJd!==first.observationCutoffJd||b.triggerObservationJd!==first.triggerObservationJd))return null;
 return first;
}

export function researchTimeContext(state){
 const frozenEvidenceAvailabilityCutoffUtc=canonicalUtc(state.cutoff);
 if(!frozenEvidenceAvailabilityCutoffUtc)return null;
 const preflight=state.toolApplicability;
 const verifiedBoundary=preflight?.schemaVersion==='web-research-tool-applicability-v2'&&preflight.objectId===state.objectId&&preflight.artifactHashes?.PACKET_ARCHIVE===state.packetHash
  ?normalizeObservationBoundary(preflight.observationBoundary,state.cutoff):null;
 const boundary=verifiedBoundary??legacyObservationBoundary(state);
 const timestamp=jd=>jd===null||jd===undefined?null:{julianDate:jd,calendarUtcFromJulianDate:julianCalendarUtc(jd)};
 return {frozenEvidenceAvailabilityCutoffUtc,
  observationCutoff:timestamp(boundary?.observationCutoffJd),triggerObservation:timestamp(boundary?.triggerObservationJd),
  observationSource:verifiedBoundary?'VERIFIED_PACKET_PREFLIGHT':boundary?'VERIFIED_PACKET_EVIDENCE':'UNAVAILABLE'};
}

// Validate the compact owner-facing projection independently of rendering.
export function validateProjectedResearchTimeContext(value,availabilityCutoff){
 const available=canonicalUtc(availabilityCutoff);
 if(!available||value?.frozenEvidenceAvailabilityCutoffUtc!==available||!['VERIFIED_PACKET_PREFLIGHT','VERIFIED_PACKET_EVIDENCE','UNAVAILABLE'].includes(value.observationSource))return undefined;
 const observed=value.observationCutoff,trigger=value.triggerObservation;
 if(observed===null){
  if(trigger!==null||value.observationSource!=='UNAVAILABLE')return undefined;
  return {frozenEvidenceAvailabilityCutoffUtc:available,observationCutoff:null,triggerObservation:null,observationSource:'UNAVAILABLE'};
 }
 if(value.observationSource==='UNAVAILABLE'||!observed||trigger===undefined)return undefined;
 const boundary=normalizeObservationBoundary({observationCutoffJd:observed.julianDate,triggerObservationJd:trigger===null?null:trigger?.julianDate},available);
 if(!boundary||observed.calendarUtcFromJulianDate!==julianCalendarUtc(boundary.observationCutoffJd)||(trigger!==null&&trigger.calendarUtcFromJulianDate!==julianCalendarUtc(boundary.triggerObservationJd)))return undefined;
 return {frozenEvidenceAvailabilityCutoffUtc:available,observationCutoff:{julianDate:boundary.observationCutoffJd,calendarUtcFromJulianDate:observed.calendarUtcFromJulianDate},triggerObservation:trigger===null?null:{julianDate:boundary.triggerObservationJd,calendarUtcFromJulianDate:trigger.calendarUtcFromJulianDate},observationSource:value.observationSource};
}
