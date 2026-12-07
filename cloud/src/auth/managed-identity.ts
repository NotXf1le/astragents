import {createLocalJWKSet,jwtVerify,type JSONWebKeySet} from 'jose';
import {webResearchModeEnabled} from '../services/web-release-mode.js';
import type { Env } from '../env.js';
import type { SiteIdentity } from './sites-identity.js';
import { readSiteIdentity } from './sites-identity.js';
import { hmacSha256 } from './crypto.js';
import { normalizeEmail } from '../domain/validation.js';
import { ApiError } from '../http/errors.js';

export function managedIdentityEnabled(env:Env):boolean {
 return webResearchModeEnabled(env)&&env.WEB_MULTI_IDENTITY_STAGING_ENABLED==='true';
}
export async function readManagedIdentity(request:Request,env:Env,fetcher=globalThis.fetch):Promise<SiteIdentity|null>{
 if(!managedIdentityEnabled(env))return null;
 const ready=await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND name='auth_identities_one_active_per_provider'").first<{n:number}>();
 if(ready?.n!==1)throw new ApiError(503,'MANAGED_AUTH_SCHEMA_NOT_READY','Sign-in method unavailable');
 const token=/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(request.headers.get('authorization')??'')?.[1];
 if(!token||token.length>8192)return null;
 const origin=env.WEB_MANAGED_AUTH_ORIGIN,key=env.WEB_MANAGED_AUTH_PUBLISHABLE_KEY;
 if(!origin||!/^https:\/\/[a-z0-9]{10,40}\.supabase\.co$/.test(origin)||!key||!key.startsWith('sb_publishable_')||key.length>4096)throw new ApiError(503,'MANAGED_AUTH_NOT_CONFIGURED','Sign-in method unavailable');
 if(env.WEB_MANAGED_AUTH_JWKS)return readSignedManagedIdentity(token,origin,env);
 let response:Response;try{response=await fetcher(origin+'/auth/v1/user',{method:'GET',redirect:'manual',signal:AbortSignal.timeout(5000),headers:{apikey:key,authorization:'Bearer '+token}});}catch(error){console.warn('Managed auth upstream unavailable',{kind:error instanceof Error?error.name:'unknown'});throw new ApiError(503,'MANAGED_AUTH_UNAVAILABLE','Sign-in method unavailable');}
 if(response.redirected)throw new ApiError(503,'MANAGED_AUTH_UNAVAILABLE','Sign-in method unavailable');
 if(!response.ok){if(response.status===401||response.status===403)return null;console.warn('Managed auth upstream unavailable',{status:response.status});throw new ApiError(503,'MANAGED_AUTH_UNAVAILABLE','Sign-in method unavailable');}
 const text=await response.text();if(text.length>65536)return null;
 let user:any;try{user=JSON.parse(text);}catch{return null;}
 const id=user?.id,email=typeof user?.email==='string'?normalizeEmail(user.email):'';
 if(typeof id!=='string'||!/^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(id)||!email||email.length>320||!email.includes('@')||!Number.isFinite(Date.parse(user.email_confirmed_at))||user.is_anonymous===true||user.deleted_at)return null;
 if(user.banned_until&&Date.parse(user.banned_until)>Date.now())return null;
 const providers=user.app_metadata?.providers;
 if(!Array.isArray(providers)||!providers.some((p:unknown)=>p==='google'||p==='email'))return null;
 // The managed provider's authenticated endpoint verifies the access token.
 // Email is display-only; issuer and stable subject determine account ownership.
 return {provider:'MANAGED_AUTH',email,fullName:null,subjectHash:await hmacSha256(env.AUTH_SUBJECT_PEPPER,'managed-auth:'+origin+'/auth/v1:'+id.toLowerCase())};
}
// Supabase supports locally verifying its asymmetric access JWTs against public
// signing keys. In staging only, use an operator-provisioned public key set,
// never keys supplied by a browser and never unsigned or symmetric fallback.
async function readSignedManagedIdentity(token:string,origin:string,env:Env):Promise<SiteIdentity|null>{
 let jwks:JSONWebKeySet;
 try{
  if(!env.WEB_MANAGED_AUTH_JWKS||env.WEB_MANAGED_AUTH_JWKS.length>16384)throw new Error();
  jwks=JSON.parse(env.WEB_MANAGED_AUTH_JWKS);
  if(!Array.isArray(jwks.keys)||jwks.keys.length<1||jwks.keys.length>8||jwks.keys.some(k=>k.kty!=='EC'||k.crv!=='P-256'||k.alg!=='ES256'||typeof k.kid!=='string'||typeof k.x!=='string'||typeof k.y!=='string'||'d' in k))throw new Error();
 }catch{throw new ApiError(503,'MANAGED_AUTH_NOT_CONFIGURED','Sign-in method unavailable');}
 let claims;
 try{
  ({payload:claims}=await jwtVerify(token,createLocalJWKSet(jwks),{
   issuer:origin+'/auth/v1',audience:'authenticated',algorithms:['ES256'],
   requiredClaims:['iss','sub','aud','iat','exp','session_id','role','is_anonymous'],
   maxTokenAge:'1h',clockTolerance:10,
  }));
 }catch{return null;}
 const id=claims.sub,email=typeof claims.email==='string'?normalizeEmail(claims.email):'';
 const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
 if(typeof id!=='string'||!uuid.test(id)||typeof claims.session_id!=='string'||!uuid.test(claims.session_id)||claims.role!=='authenticated'||claims.is_anonymous!==false||!email||email.length>320||!email.includes('@'))return null;
 const metadata=claims.app_metadata as {providers?:unknown}|undefined;
 if(!metadata||!Array.isArray(metadata.providers)||!metadata.providers.some(p=>p==='google'||p==='email'))return null;
 if(typeof claims.iat!=='number'||typeof claims.exp!=='number'||claims.exp-claims.iat>3600+10)return null;
 // Email signup confirmation is enforced by the provider. Account revocation in
 // Astragents is checked independently in D1 every time. Provider-only changes
 // have the short access-token lifetime, so gate this mode to staging.
 return {provider:'MANAGED_AUTH',email,fullName:null,subjectHash:await hmacSha256(env.AUTH_SUBJECT_PEPPER,'managed-auth:'+origin+'/auth/v1:'+id.toLowerCase()),managedSessionHash:await hmacSha256(env.AUTH_SUBJECT_PEPPER,'managed-session:'+origin+':'+id.toLowerCase()+':'+claims.session_id.toLowerCase())};
}
export async function readBrowserIdentity(request:Request,env:Env):Promise<SiteIdentity|null>{
 if(request.headers.get('x-astragents-auth-provider')==='managed'){
  if(!managedIdentityEnabled(env))return null;
  return readManagedIdentity(request,env);
 }
 return readSiteIdentity(request,env);
}
