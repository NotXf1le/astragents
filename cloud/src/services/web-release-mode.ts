import type {Env} from "../env.js";
// Existing production stays on 0.4 until an explicit release configuration is
// applied. The first production pilot is account-scoped, with no OpenRouter
// temporary staging credentials and no legacy Node issuance.
export function webResearchModeEnabled(env:Env):boolean {
 if(env.ASSIGNMENT_ISSUANCE_ENABLED!=="false")return false;
 if(env.ENVIRONMENT!=="production")return env.WEB_RESEARCH_STAGING_ENABLED==="true";
 return env.WEB_RESEARCH_RELEASE_ENABLED==="true"&&(env.WEB_RESEARCH_RELEASE_PUBLIC_ENABLED==="true"||(typeof env.WEB_RESEARCH_RELEASE_PILOT_USER_ID==="string"&&/^[0-9a-f-]{36}$/u.test(env.WEB_RESEARCH_RELEASE_PILOT_USER_ID)))&&env.WEB_RESEARCH_PLATFORM_PROVIDER!=="OPENROUTER_STAGING"&&(env.WEB_RESEARCH_PLATFORM_PROVIDER!=="OPENROUTER_PILOT"||env.WEB_RESEARCH_TEMP_PROVIDER_ENABLED==="true");
}
export function webResearchPilotAllows(env:Env,userId:string):boolean {
 return env.ENVIRONMENT!=="production"||env.WEB_RESEARCH_RELEASE_PUBLIC_ENABLED==="true"||env.WEB_RESEARCH_RELEASE_PILOT_USER_ID===userId;
}
