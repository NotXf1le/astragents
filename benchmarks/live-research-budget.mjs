// Local evaluation only. Reserve a conservative estimated cost before each
// provider request and retain the reservation when usage cannot be measured.
// A provider-side hard spending limit is still required for a guaranteed USD cap.
import {sha256Hex} from '../cloud/runner-js/json.mjs';

const check=(ok,code)=>{if(!ok)throw Error(code);};
const positiveRate=value=>typeof value==='number'&&Number.isFinite(value)&&value>0&&value<=1000;
const tokens=value=>Number.isSafeInteger(value)&&value>=0;
const dollars=microUsd=>microUsd/1e6;
const microCost=(input,output,cached,rates)=>Math.ceil((input-cached)*rates.inputUsdPerMillion+cached*rates.cachedInputUsdPerMillion+output*rates.outputUsdPerMillion);

export function validateBudget(config){
 check(Number.isSafeInteger(config?.maxRequests)&&config.maxRequests>0&&config.maxRequests<=444,'INVALID_REQUEST_BUDGET');
 check(typeof config.maxEstimatedUsd==='number'&&Number.isFinite(config.maxEstimatedUsd)&&config.maxEstimatedUsd>0&&config.maxEstimatedUsd<=1000,'INVALID_COST_BUDGET');
 const {inputUsdPerMillion,outputUsdPerMillion,pricingSource,pricingAsOf}=config.rates??{};
 const cachedInputUsdPerMillion=config.rates?.cachedInputUsdPerMillion??inputUsdPerMillion;
 const conservativeUncachedUsdPerMillion=config.rates?.conservativeUncachedUsdPerMillion??inputUsdPerMillion;
 check(positiveRate(inputUsdPerMillion)&&positiveRate(outputUsdPerMillion)&&typeof cachedInputUsdPerMillion==='number'&&cachedInputUsdPerMillion>=0&&cachedInputUsdPerMillion<=inputUsdPerMillion,'INVALID_PRICING');
 check(positiveRate(conservativeUncachedUsdPerMillion)&&conservativeUncachedUsdPerMillion>=inputUsdPerMillion,'INVALID_CONSERVATIVE_PRICING');
 check(typeof pricingSource==='string'&&pricingSource.startsWith('https://')&&typeof pricingAsOf==='string'&&Number.isFinite(Date.parse(pricingAsOf)),'MISSING_PRICING_PROVENANCE');
 return {maxRequests:config.maxRequests,maxMicroUsd:Math.floor(config.maxEstimatedUsd*1e6),rates:{inputUsdPerMillion,cachedInputUsdPerMillion,outputUsdPerMillion,conservativeUncachedUsdPerMillion,pricingSource,pricingAsOf}};
}

function readUsage(json){
 const usage=json?.usage,inputTokens=usage?.input_tokens,outputTokens=usage?.output_tokens,cachedInputTokens=usage?.input_tokens_details?.cached_tokens??0,reasoningTokens=usage?.output_tokens_details?.reasoning_tokens??null;
 if(!tokens(inputTokens)||!tokens(outputTokens)||!tokens(cachedInputTokens)||cachedInputTokens>inputTokens||(reasoningTokens!==null&&(!tokens(reasoningTokens)||reasoningTokens>outputTokens)))return null;
 return {inputTokens,cachedInputTokens,outputTokens,reasoningTokens};
}

export function makeBudgetedResponsesFetch(config,{fetchImpl=globalThis.fetch,append,caseId=()=>null,now=()=>Date.now()}={}){
 const limits=validateBudget(config);check(typeof append==='function','BUDGET_JOURNAL_REQUIRED');
 const conservativeRates={...limits.rates,inputUsdPerMillion:limits.rates.conservativeUncachedUsdPerMillion};
 let requests=0,accountedMicroUsd=0,measuredRequests=0,uncertainRequests=0,stopReason=null;
 const totals={inputTokens:0,cachedInputTokens:0,outputTokens:0,reasoningTokens:0};
 const fetcher=async(url,init)=>{
  check(url==='https://api.openai.com/v1/responses'&&init.method==='POST'&&init.redirect==='manual','BENCHMARK_UNEXPECTED_DESTINATION');
  const request=JSON.parse(init.body);
  check(request.model==='gpt-6.1-terra'&&request.reasoning?.effort==='medium'&&request.store===false&&Array.isArray(request.input)&&tokens(request.max_output_tokens)&&request.max_output_tokens>0&&request.max_output_tokens<=8192,'BENCHMARK_UNEXPECTED_MODEL_REQUEST');
  const encoded=new TextEncoder().encode(JSON.stringify(request.input));
  // UTF-8 bytes plus framing headroom, intentionally pessimistic. Usage from
  // the response settles the reserve; cached discounts apply only if observed.
  const inputTokenCeiling=encoded.length+2048,maxOutputTokens=request.max_output_tokens;
  const reservedMicroUsd=microCost(inputTokenCeiling,maxOutputTokens,0,conservativeRates);
  const refusal=stopReason??(requests>=limits.maxRequests?'BENCHMARK_REQUEST_BUDGET_REACHED':accountedMicroUsd+reservedMicroUsd>limits.maxMicroUsd?'BENCHMARK_COST_BUDGET_REACHED':null);
  if(refusal){stopReason=refusal;await append({event:'BUDGET_REFUSED',caseId:caseId(),reason:refusal,requests,estimatedAccountedUsd:dollars(accountedMicroUsd)});throw Error(refusal);}
  const n=++requests,identity=caseId(),startedAt=now(),inputSha256=await sha256Hex(new TextEncoder().encode(init.body));
  accountedMicroUsd+=reservedMicroUsd;
  await append({event:'REQUEST_RESERVED',request:n,caseId:identity,model:request.model,reasoningEffort:request.reasoning.effort,inputSha256,inputTokenCeiling,maxOutputTokens,reservedUsd:dollars(reservedMicroUsd),startedAt:new Date(startedAt).toISOString()});
  let response;
  try{response=await fetchImpl(url,init);}catch(error){
   uncertainRequests++;
   await append({event:'REQUEST_SETTLED',request:n,caseId:identity,status:'TRANSPORT_UNCERTAIN',usage:null,estimatedUsd:dollars(reservedMicroUsd),reserveRetained:true,elapsedMs:Math.max(0,now()-startedAt)});
   throw error;
  }
  let usage=null,responseSha256=null,responseStatus=null,providerModel=null;
  try{const body=await response.clone().text();responseSha256=await sha256Hex(new TextEncoder().encode(body));const json=JSON.parse(body);usage=readUsage(json);responseStatus=['completed','incomplete','failed','cancelled','in_progress','queued'].includes(json.status)?json.status:null;providerModel=typeof json.model==='string'&&/^gpt-6\.1-terra(?:[-.\da-z]+)?$/.test(json.model)?json.model:null;}catch{}
  let actualMicroUsd=reservedMicroUsd;
  if(usage){
   actualMicroUsd=microCost(usage.inputTokens,usage.outputTokens,usage.cachedInputTokens,conservativeRates);accountedMicroUsd+=actualMicroUsd-reservedMicroUsd;measuredRequests++;
   for(const key of Object.keys(totals))totals[key]+=usage[key]??0;
   if(actualMicroUsd>reservedMicroUsd||accountedMicroUsd>limits.maxMicroUsd||usage.inputTokens>inputTokenCeiling||usage.outputTokens>maxOutputTokens)stopReason='BENCHMARK_ESTIMATE_UNDERBOUNDED';
  }else{uncertainRequests++;if(response.ok)stopReason='BENCHMARK_USAGE_NOT_REPORTED';}
  // Do not attribute another or unidentifiable provider model's answer to Terra.
  if(response.ok&&providerModel===null)stopReason='BENCHMARK_PROVIDER_MODEL_UNVERIFIED';
  await append({event:'REQUEST_SETTLED',request:n,caseId:identity,httpStatus:response.status,status:responseStatus,providerModel,responseSha256,usage,estimatedUsd:dollars(actualMicroUsd),standardTokenPriceEstimateUsd:usage?dollars(microCost(usage.inputTokens,usage.outputTokens,usage.cachedInputTokens,limits.rates)):null,reserveRetained:!usage,elapsedMs:Math.max(0,now()-startedAt),...(stopReason?{stopReason}:{})});
  return response;
 };
 return {fetcher,summary:()=>({maxRequests:limits.maxRequests,maxEstimatedUsd:dollars(limits.maxMicroUsd),requests,measuredRequests,uncertainRequests,estimatedAccountedUsd:dollars(accountedMicroUsd),rates:structuredClone(limits.rates),totals:{...totals},stopReason})};
}
