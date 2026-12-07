/** Only canonical server responses which explicitly precede admission. An HTTP
 * status alone, network failure, or scheduler failure is not proof of rejection. */
const beforeAdmission:Record<string,{status:number;message:string}>={
  RESEARCH_CLIENT_UPDATE_REQUIRED:{status:409,message:"Refresh Astragents before starting a new investigation. No credit was charged."},
  PUBLICATION_NOT_READY:{status:503,message:"Publication is temporarily unavailable. No credit was charged."},
  BACKGROUND_NOT_READY:{status:503,message:'Research funding is temporarily unavailable. No new investigation was started.'},
  TEMPORARY_PLATFORM_LIMIT:{status:409,message:'The temporary public model test has reached its limit.'},
  API_KEY_REQUIRED:{status:409,message:'Connect your personal API key before starting.'},
  BYOK_UNAVAILABLE:{status:503,message:'Personal API funding is temporarily unavailable.'},
  INSUFFICIENT_CREDITS:{status:409,message:'No research credits remain.'},
  NO_ELIGIBLE_CANDIDATE:{status:409,message:'No eligible candidate is ready. Try again later.'},
  CANDIDATE_QUEUE_BUSY:{status:409,message:'Candidate preparation is busy. Try again shortly.'},
  ROUND_BUSY:{status:409,message:'The candidate is already being investigated. Try again.'},
  ROUND_ALREADY_PARTICIPATED:{status:409,message:'This candidate has already been investigated by your account. Try again.'},
  ROUND_RESERVED:{status:409,message:'A candidate is temporarily reserved. Try again.'},
  BUNDLE_NOT_READY:{status:409,message:'The candidate data is not yet ready. Try again.'},
};
export class ResearchStartRejected extends Error {
  constructor(message:string){super(message);this.name='ResearchStartRejected';}
}
export function researchStartRejection(status:number,code:unknown):ResearchStartRejected|null {
  if(typeof code!=='string'||!Object.hasOwn(beforeAdmission,code))return null;
  const known=beforeAdmission[code]!;
  return known.status===status?new ResearchStartRejected(known.message):null;
}
