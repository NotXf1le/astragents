import {webResearchModeEnabled,webResearchPilotAllows} from "./web-release-mode.js";
import type { Env } from "../env.js";
import { ScientificRepository } from "../db/scientific-repository.js";
import { ScientificService } from "./scientific-service.js";
import { WebMwReceiptRepository } from "../db/web-mw-receipt-repository.js";
import { WebResearchRepository } from "../db/web-research-repository.js";
// @ts-ignore Portable Worker modules are JS by design.
import { runResearchTurn } from "../../runner-js/web-research-turn.mjs";
// @ts-ignore Portable Worker modules are JS by design.
import { makeResearchBundleLoader } from "../../runner-js/web-research-bundle-loader.mjs";
// @ts-ignore Portable Worker modules are JS by design.
import { buildVerifiedBundleTools } from "../../runner-js/web-verified-bundle-tools.mjs";
// @ts-ignore Portable Worker modules are JS by design.
import { makeFundedResearchModel } from "../../runner-js/web-research-model.mjs";

// @ts-ignore Portable Worker modules are JS by design.
import { WebResearchVault, validVaultMaster } from "../../runner-js/web-research-vault.mjs";

// @ts-ignore Portable Worker module.
import { makeWebMwContext,makeWebMwAcquisition,WEB_MW_TESTS } from "../../runner-js/web-mw-acquisition-context.mjs";
// @ts-ignore Portable Worker module.
import { makeWebMwReceiptTools } from "../../runner-js/web-mw-receipt-tools.mjs";

export async function runStagingWebResearch(env:Env):Promise<{status:string}>{
 if(!webResearchModeEnabled(env)||env.WEB_RESEARCH_EXECUTION_ENABLED!=="true")return {status:"DISABLED"};
 if(!env.WEB_RESEARCH_PLATFORM_API_KEY&&!validVaultMaster(env.WEB_RESEARCH_VAULT_KEY))throw new Error("MODEL_FUNDING_NOT_CONFIGURED");
 const clock=()=>Math.floor(Date.now()/1000);
 const scientific=new ScientificService(env,new ScientificRepository(env.DB));
 const loader=makeResearchBundleLoader({db:env.DB,readArtifact:(hash:string)=>scientific.readRunnerArtifact(hash),protocolVersion:env.CURRENT_ANALYSIS_PROTOCOL_VERSION,manifestHash:env.CURRENT_PROTOCOL_MANIFEST_SHA256,termsVersion:env.CURRENT_TERMS_VERSION,privacyVersion:env.CURRENT_PRIVACY_VERSION,clock,requiredPlatformProvider:env.ENVIRONMENT==="production"?(env.WEB_RESEARCH_PLATFORM_PROVIDER==="OPENROUTER_PILOT"?"OPENROUTER_PILOT":"OPENAI"):null});
 const packetTools=await buildVerifiedBundleTools((_id:string,args:unknown)=>loader.load(args));
 const vault=new WebResearchVault(env.DB,env.WEB_RESEARCH_VAULT_KEY);
 const authorize=async(args:any)=>{
  const ctx=await loader.context(args);
  return !!ctx&&webResearchPilotAllows(env,ctx.user_id)&&(ctx.funding==="PLATFORM"?!!env.WEB_RESEARCH_PLATFORM_API_KEY:validVaultMaster(env.WEB_RESEARCH_VAULT_KEY));
 };
 const mwEnabled=env.WEB_RESEARCH_MW_STAGING_ENABLED==="true";
 if(mwEnabled){
  const ready=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='web_mw_receipts') AS t,(SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name='web_mw_receipt_immutable') AS g").first<{t:number;g:number}>();
  if(ready?.t!==1||ready?.g!==1)throw new Error("WEB_MW_SCHEMA_NOT_READY");
 }
 const mwTools=mwEnabled?makeWebMwReceiptTools({repository:new WebMwReceiptRepository(env.DB),bucket:env.ARTIFACTS,clock,loadContext:makeWebMwContext(loader),acquire:makeWebMwAcquisition(),authorize}):null;
 const tools={inspectApplicability:(args:any)=>packetTools.inspectApplicability(args),execute:(args:any)=>args.pending.tool==="multiwavelength"&&mwTools?mwTools.execute(args):packetTools.execute(args)};
 const result=await runResearchTurn({repository:new WebResearchRepository(env.DB),owner:"web-stage:"+crypto.randomUUID(),clock,model:makeFundedResearchModel({loader,vault,platformKey:env.WEB_RESEARCH_PLATFORM_API_KEY,platformProvider:env.WEB_RESEARCH_PLATFORM_PROVIDER,enabledExtraTests:mwEnabled?WEB_MW_TESTS:[]}),tools,authorize,onDiagnostic:(event:{code:string;modelCalls:number;checks:number})=>console.info("Web research decision rejected",event)});
 return {status:result.status};
}
