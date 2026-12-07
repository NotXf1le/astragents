import { createClient, type SupabaseClient } from '@supabase/supabase-js';

type Config = { origin: string; publishableKey: string; google: boolean; email: boolean };
export type AuthIntent = 'login' | 'signup';
type VerifiedAuthIntent=AuthIntent|'email-login';
const INTENT = 'astragents.auth.intent.v1';
const INTENT_AT = 'astragents.auth.intent.at.v1';
const INTENT_TTL_MS = 30 * 60_000;
const SELECTED = 'astragents.managed.selected.v1';
const LOGOUT_PENDING = 'astragents.managed.logout-pending.v1';
const OTP_RESEND_MS = 60_000;
const OTP_PENDING = 'astragents.managed.email-challenge.v1';
const OTP_COOLDOWN = 'astragents.managed.email-cooldown.v1';
const OTP_CHALLENGE_TTL_MS = 30 * 60_000;

function stored(key:string):string|null {try{return sessionStorage.getItem(key);}catch{return null;}}
function store(key:string,value:string):void {try{sessionStorage.setItem(key,value);}catch{/* in-page choice remains authoritative */}}
function erase(key:string):void {try{sessionStorage.removeItem(key);}catch{/* best effort */}}
export function saveAuthIntent(intent:VerifiedAuthIntent):void {store(INTENT,intent);store(INTENT_AT,String(Date.now()));}
export function readAuthIntent():VerifiedAuthIntent|null {
  const value=stored(INTENT),at=stored(INTENT_AT);
  if(at!==null&&(!Number.isFinite(Number(at))||Date.now()-Number(at)>INTENT_TTL_MS||Number(at)>Date.now())){
    clearAuthIntent();return null;
  }
  // Legacy tabs may have a bare intent. A successful login/registration clears it.
  return value==='login'||value==='signup'||value==='email-login'?value:null;
}
export function clearAuthIntent():void {erase(INTENT);erase(INTENT_AT);}
let client: SupabaseClient | undefined;
let selected = false;
let logoutPending=false;
let emailRequestInProgress=false;
let emailVerificationInProgress=false;
export type PendingEmailChallenge={email:string;intent:AuthIntent;expiresAt:number;resendAt:number};
let pendingEmail:PendingEmailChallenge|undefined;
let config:Config|null=null;

function normalizeEmail(value:string):string {
  const email=value.trim().toLowerCase();
  if(email.length>254||!/^\S+@[^\s@]+$/.test(email)||email.split('@').length!==2)throw new Error('Enter a valid email address.');
  return email;
}
function chooseManaged():void {selected=true;store(SELECTED,'1');}
// The challenge is tab-scoped like the managed session. Never persist the OTP
// itself. A refresh can resume the code form without re-sending the email.
export function readPendingEmailChallenge():PendingEmailChallenge|null {
  const now=Date.now();
  try{
    const saved=pendingEmail??JSON.parse(stored(OTP_PENDING)??'null');
    if(saved&&typeof saved.email==='string'&&normalizeEmail(saved.email)===saved.email
      &&(saved.intent==='signup'||saved.intent==='login')
      &&Number.isFinite(saved.expiresAt)&&saved.expiresAt>now&&saved.expiresAt<=now+OTP_CHALLENGE_TTL_MS
      &&Number.isFinite(saved.resendAt)&&saved.resendAt<=now+OTP_RESEND_MS){
      pendingEmail=saved;return {...pendingEmail!};
    }
  }catch{/* invalid or stale state is discarded */}
  clearPendingEmailChallenge();return null;
}
export function clearPendingEmailChallenge():void {
  pendingEmail=undefined;erase(OTP_PENDING);
}


export async function prepareManagedAuth(): Promise<Config | null> {
  selected = stored(SELECTED)==='1';
  logoutPending = stored(LOGOUT_PENDING)==='1';
  client=undefined;config=null;
  try{
    const response = await fetch('/api/v1/auth/managed/config', {credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});
    if (!response.ok) return null;
    const c = await response.json();
    if (!c.enabled || typeof c.origin !== 'string' || !/^https:\/\/[a-z0-9]{10,40}\.supabase\.co$/.test(c.origin)
      || typeof c.publishableKey !== 'string' || !c.publishableKey.startsWith('sb_publishable_') || c.publishableKey.length > 4096
      || (!c.google && !c.email)) return null;
    config = {origin:c.origin,publishableKey:c.publishableKey,google:c.google===true,email:c.email===true};
    client = createClient(config.origin,config.publishableKey,{auth:{flowType:'pkce',persistSession:true,storage:window.sessionStorage,autoRefreshToken:true,detectSessionInUrl:true}});
    if(logoutPending){
      const {error}=await client.auth.signOut({scope:'local'});
      if(!error){logoutPending=false;erase(LOGOUT_PENDING);}
    }
    // Keep explicit account selection even if its session expired or config fails.
    // Never silently fall back to another account's native identity.
    return config;
  }catch{return null;}
}
export async function managedFetch(path:string,options:RequestInit={}):Promise<Response> {
  const target=new URL(path,window.location.origin);
  if (target.origin!==window.location.origin || !target.pathname.startsWith('/api/v1/') || target.username || target.password) throw new Error('Untrusted API destination.');
  const headers=new Headers(options.headers);
  headers.delete('authorization');headers.delete('x-astragents-auth-provider');
  if(selected) {
    headers.set('x-astragents-auth-provider','managed');
    if(client&&!logoutPending){
      try{
        const {data,error}=await client.auth.getSession();
        if(!error && data.session) headers.set('authorization','Bearer '+data.session.access_token);
      }catch{/* keep managed identity selected but unauthenticated */}
    }
  }
  return fetch(target.href,{...options,headers,redirect:'error'});
}
export async function signInGoogle(intent:AuthIntent):Promise<void> {
  if(!client||!config?.google) throw new Error('Google sign-in is unavailable.');
  const wasSelected=selected, previousIntent=readAuthIntent();
  clearPendingEmailChallenge();
  // A previous unselected managed session must not become the account of a
  // new OAuth attempt if the provider redirect is cancelled.
  if(!selected||logoutPending){
    try{const {error}=await client.auth.signOut({scope:'local'});if(error)throw error;}
    catch{throw new Error('Google sign-in could not be started.');}
  }
  logoutPending=false;erase(LOGOUT_PENDING);
  saveAuthIntent(intent);chooseManaged();
  try{
    const {error}=await client.auth.signInWithOAuth({provider:'google',options:{redirectTo:window.location.origin+'/'}});
    if(error)throw error;
  }catch{
    selected=wasSelected;if(!wasSelected)erase(SELECTED);
    if(previousIntent)saveAuthIntent(previousIntent);else clearAuthIntent();
    throw new Error('Google sign-in could not be started.');
  }
}
export async function signInEmail(emailValue:string,intent:AuthIntent):Promise<void> {
  if(!client||!config?.email) throw new Error('Email sign-in is unavailable.');
  const email=normalizeEmail(emailValue),now=Date.now();
  const savedCooldown=Number(stored(OTP_COOLDOWN)??0);
  const until=Math.max(pendingEmail?.resendAt??0,Number.isFinite(savedCooldown)&&savedCooldown<=now+OTP_RESEND_MS?savedCooldown:0);
  if(until>now)throw new Error('Please wait '+Math.ceil((until-now)/1000)+' seconds before requesting another code.');
  if(emailRequestInProgress||emailVerificationInProgress)throw new Error('A code request is already in progress.');
  emailRequestInProgress=true;
  pendingEmail={email,intent,expiresAt:now+OTP_CHALLENGE_TTL_MS,resendAt:now+OTP_RESEND_MS};
  store(OTP_PENDING,JSON.stringify(pendingEmail));store(OTP_COOLDOWN,String(pendingEmail.resendAt));
  try {
    // Email uses a unified passwordless flow. Supabase can prepare an identity
    // for a new mailbox; application profile creation still requires verified
    // ownership and an explicit profile submission. All provider responses
    // before proof of mailbox ownership produce the same UI step.
    // Never relay provider-specific hints about whether an account exists.
    await client.auth.signInWithOtp({email,options:{emailRedirectTo:window.location.origin+'/',shouldCreateUser:true}});
  }catch{/* generic code-entry step; provider still owns delivery and rate limits */}
  finally{emailRequestInProgress=false;}
}
export async function verifyEmailCode(emailValue:string, codeValue:string):Promise<void> {
  if(!client||!config?.email) throw new Error('Email sign-in is unavailable.');
  const email=normalizeEmail(emailValue),code=codeValue.trim();
  if(!/^\d{6,10}$/.test(code)) throw new Error('Enter the email verification code.');
  const challenge=readPendingEmailChallenge();
  if(!challenge||challenge.email!==email||emailRequestInProgress||emailVerificationInProgress)
    throw new Error('Request a new verification code for this email address.');
  emailVerificationInProgress=true;
  let verified=false;
  try {
    const {data,error}=await client.auth.verifyOtp({email,token:code,type:'email'});
    verified=!error&&!!data.session;
  }catch{/* provider failure remains generic */}
  finally{emailVerificationInProgress=false;}
  if(!verified)throw new Error('The email code is invalid or expired.');
  saveAuthIntent(challenge.intent==='login'?'email-login':'signup');clearPendingEmailChallenge();
  logoutPending=false;erase(LOGOUT_PENDING);chooseManaged();
  window.location.assign('/');
}
export function selectNative():void {
  selected=false;erase(SELECTED);clearPendingEmailChallenge();
}
export async function signOutManaged():Promise<boolean> {
  clearAuthIntent();clearPendingEmailChallenge();
  if(!selected)return false;
  // Suppress token attachment while the account is being logged out, even if
  // provider configuration is temporarily unavailable.
  logoutPending=true;store(LOGOUT_PENDING,'1');
  if(client){
    try{
      const {error}=await client.auth.signOut({scope:'local'});
      if(error)throw error;
      logoutPending=false;erase(LOGOUT_PENDING);
    }catch{throw new Error('Unable to sign out. Please try again.');}
  }
  window.location.assign('/');
  return true;
}
