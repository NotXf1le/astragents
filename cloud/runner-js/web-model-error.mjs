// Keep provider diagnostics categorical: never retain a response body, message or secret.
const PROVIDER_CODES=new Set(['insufficient_quota','credit_balance_exhausted','rate_limit_exceeded','invalid_api_key','model_not_found','invalid_request_error','server_error','unsupported_parameter','unsupported_value','invalid_response']);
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
 if(!response.redirected){
  if([401,402,403].includes(status)||status===429&&['insufficient_quota','credit_balance_exhausted'].includes(providerCode))code='MODEL_PROVIDER_DENIED';
  else if(status===429)code='MODEL_RATE_LIMITED';
  else if(status>=500)code='MODEL_UPSTREAM_UNAVAILABLE';
  else if(status>=400&&status<500&&![408,409,425].includes(status))code='MODEL_REQUEST_REJECTED';
 }
 throw new ModelRequestError(code,diagnostic);
}
