// Keep provider diagnostics categorical: never retain a response body, message or secret.
const PROVIDER_CODES=new Set(['insufficient_quota','credit_balance_exhausted','rate_limit_exceeded','invalid_api_key','model_not_found','invalid_request_error','server_error','unsupported_parameter','unsupported_value','invalid_response']);
// These failures cannot be repaired by asking the model for another decision
// against the same immutable job context. Retain only these categorical codes.
const PERMANENT_MODEL_REQUEST_CODES=new Set(['MODEL_REQUEST_REJECTED','MODEL_INPUT_TOO_LARGE','EXECUTION_CONTEXT_UNAVAILABLE','FUNDING_KEY_UNAVAILABLE','MODEL_PROVIDER_UNAVAILABLE','PLATFORM_MODEL_NOT_CONFIGURED','STAGING_MODEL_NOT_CONFIGURED']);
export const isPermanentModelRequestCode=value=>typeof value==='string'&&PERMANENT_MODEL_REQUEST_CODES.has(value);
export function permanentModelRequestReason(error){
 return error instanceof Error&&isPermanentModelRequestCode(error.message)?error.message:null;
}
export class ModelRequestError extends Error {
 constructor(code,diagnostic){super(code);this.diagnostic=Object.freeze(diagnostic);}
}
export async function checkProviderResponse(response,provider){
 if(response.ok&&!response.redirected)return;
 const status=response.status;
 let providerCode;
 try{const c=(await response.json())?.error?.code;if(PROVIDER_CODES.has(c))providerCode=c;}catch{}
 const diagnostic={provider,httpStatus:status,...(providerCode?{providerCode}:{})};
 let code='MODEL_REQUEST_FAILED';
 if(response.redirected||status>=300&&status<400)code='MODEL_REQUEST_REJECTED';
 else{
  if([401,402,403].includes(status)||status===429&&['insufficient_quota','credit_balance_exhausted'].includes(providerCode))code='MODEL_PROVIDER_DENIED';
  else if(status===429)code='MODEL_RATE_LIMITED';
  else if(status>=500)code='MODEL_UPSTREAM_UNAVAILABLE';
  else if(status>=400&&status<500&&![408,409,425].includes(status))code='MODEL_REQUEST_REJECTED';
 }
 throw new ModelRequestError(code,diagnostic);
}
