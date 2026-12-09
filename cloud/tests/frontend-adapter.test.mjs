import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const APP_ORIGIN = "https://fixture.test";
globalThis.window = { location: { origin: APP_ORIGIN } };
Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: () => null } });
function fixturePath(input) {
  const url = new URL(String(input), APP_ORIGIN);
  assert.equal(url.origin, APP_ORIGIN, "frontend requests must remain same-origin");
  return url.pathname + url.search;
}

async function loadAdapter() {
  const filename = path.resolve(HERE, "../frontend/cloud-adapter.ts");
  // Bundle the adapter's real managed-auth module; the old single-file
  // data-URI transpilation could not resolve its relative import.
  let output = (await build({ entryPoints: [filename], bundle: true, write: false,
    platform: "node", format: "esm", packages: "external" })).outputFiles[0].text;
  output = output.replace(/from ["'](@supabase\/supabase-js)["']/g, (_, name) => `from '${import.meta.resolve(name)}'`);
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

function response(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function publicUser(status = "ACTIVE") {
  return {
    id: "9c18aed0-9548-4fae-97fb-2e547fa34855",
    username: "same_account",
    displayName: "Same Account",
    palette: ["#ff765c", "#7148db", "#ffd85f"],
    status,
    completedCount: 0,
    consensusContributionCount: 0,
    calibrationScore: 0,
    createdAt: "2026-07-23T10:00:00.000Z",
  };
}

function legalAcceptance(overrides = {}) {
  return {
    termsVersion: "2026-07-21",
    privacyVersion: "2026-07-21",
    termsAccepted: true,
    privacyAccepted: true,
    acceptanceRequired: false,
    ...overrides,
  };
}

function context(overrides = {}) {
  return {
    authenticated: true,
    registrationRequired: false,
    accountState: "ACTIVE",
    identity: {
      provider: "CHATGPT_SITES",
      email: "s***@example.test",
      fullName: "Same Account",
    },
    suggestedUsername: "same_account",
    user: publicUser(),
    legalAcceptance: legalAcceptance(),
    legal: {
      termsVersion: "2026-07-21",
      privacyVersion: "2026-07-21",
    },
    csrfToken: "signed-csrf-token",
    ...overrides,
  };
}

function resultStats(overrides = {}) {
  return {
    completedCount: 0,
    consensusContributionCount: 0,
    calibrationScore: 0,
    rank: null,
    ...overrides,
  };
}

function communityResult(overrides = {}) {
  const postId = "1c18aed0-9548-4fae-97fb-2e547fa34855";
  const roundId = "2c18aed0-9548-4fae-97fb-2e547fa34855";
  return {
    id: postId,
    objectFingerprint: "f".repeat(64),
    foundingRoundId: roundId,
    currentRoundId: roundId,
    objectLabel: "ZTF26example",
    packetId: "agpkt_aaaaaaaaaaaaaaaa",
    foundingAnalysisInvalidated: false,
    reportSha256: "a".repeat(64),
    result: null,
    acceptedSubmissionCount: 1,
    requiredAgreement: 3,
    communityState: "COLLECTING",
    resultBreakdown: { WATCH: 1 },
    createdAt: "2026-07-23T10:00:00.000Z",
    updatedAt: "2026-07-23T10:00:00.000Z",
    author: {
      userId: "3c18aed0-9548-4fae-97fb-2e547fa34855",
      username: "same_account",
      displayName: "Same Account",
      palette: ["#ff765c", "#7148db", "#ffd85f"],
    },
    ...overrides,
  };
}

function communityAnalysis(overrides = {}) {
  return {
    id: "4c18aed0-9548-4fae-97fb-2e547fa34855",
    postId: "1c18aed0-9548-4fae-97fb-2e547fa34855",
    objectRoundId: "2c18aed0-9548-4fae-97fb-2e547fa34855",
    objectLabel: "ZTF26example",
    reportSha256: "a".repeat(64),
    result: "WATCH",
    acceptedAt: "2026-07-23T10:00:00.000Z",
    author: {
      userId: "9c18aed0-9548-4fae-97fb-2e547fa34855",
      username: "same_account",
      displayName: "Same Account",
      palette: ["#ff765c", "#7148db", "#ffd85f"],
    },
    ...overrides,
  };
}

function bootstrapFetch(authContext, fallback) {
  return async (input, init) => {
    const url = fixturePath(input);
    if (url === "/api/v1/auth/managed/config") return response({ enabled: false });
    if (url === "/api/v1/auth/context") return response(authContext);
    if (url === "/api/v1/community/ranking") return response({leaderboard: []});
    if (url === "/api/v1/me/results") return response({ results: [], stats: resultStats() });
    if (fallback) return fallback(input, init);
    throw new Error(`Unexpected frontend request: ${url}`);
  };
}

test("public profile lookup resolves zero-result usernames and treats missing profiles as absent", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = fixturePath(input);
    calls.push(url);
    if (url.endsWith("/missing_agent")) {
      return response({
        error: {
          code: "PUBLIC_PROFILE_NOT_FOUND",
          message: "This Astragents profile is unavailable",
        },
      }, 404);
    }
    return response({ user: publicUser(), results: [], stats: resultStats() });
  };

  const { CloudFrontendApi } = await loadAdapter();
  const api = new CloudFrontendApi(context());
  assert.deepEqual(await api.loadPublicProfile(" SAME_ACCOUNT "), {
    identity: {
      handle: "same_account",
      name: "Same Account",
      palette: ["#ff765c", "#7148db", "#ffd85f"],
      avatarSeed: "9c18aed0-9548-4fae-97fb-2e547fa34855",
    },
    stats: {
      completedCount: 0,
      consensusContributionCount: 0,
      calibrationScore: 0,
      rank: null,
    },
    results: [],
  });
  assert.equal(await api.loadPublicProfile("missing_agent"), null);
  assert.deepEqual(calls, [
    "/api/v1/community/profiles/same_account",
    "/api/v1/community/profiles/missing_agent",
  ]);
});

test("unregistered Cloud identity receives one explicit legal consent before profile creation", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = bootstrapFetch(context({
    registrationRequired: true,
    accountState: "UNREGISTERED",
    user: null,
    legalAcceptance: legalAcceptance({
      termsAccepted: false,
      privacyAccepted: false,
      acceptanceRequired: true,
    }),
  }));

  const { bootstrapCloudFrontend } = await loadAdapter();
  const bootstrap = await bootstrapCloudFrontend();
  assert.equal(bootstrap.initialAuthStep, "profile");
  assert.deepEqual(bootstrap.registrationLegalConsent, {
    termsVersion: "2026-07-21",
    privacyVersion: "2026-07-21",
  });
  assert.equal(bootstrap.initialAccessGate, undefined);
  assert.equal(bootstrap.initialSnapshot?.profile ?? null, null);
});

test("blocked, deleted, and revoked identities cannot fall through to the ordinary profile", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const { bootstrapCloudFrontend } = await loadAdapter();
  const cases = [
    ["BLOCKED", publicUser("BLOCKED")],
    ["DELETED", null],
    ["IDENTITY_REVOKED", publicUser("ACTIVE")],
  ];

  for (const [accountState, user] of cases) {
    globalThis.fetch = bootstrapFetch(context({ accountState, user }));
    const bootstrap = await bootstrapCloudFrontend();
    assert.deepEqual(bootstrap.initialAccessGate, { kind: accountState });
    assert.equal(bootstrap.initialSnapshot?.profile ?? null, null);
  }
});

test("current legal-version renewal is explicit and posts the exact advertised versions", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const calls = [];
  const authContext = context({
    legalAcceptance: legalAcceptance({
      termsAccepted: false,
      acceptanceRequired: true,
    }),
  });
  globalThis.fetch = bootstrapFetch(authContext, async (input, init) => {
    calls.push([fixturePath(input), init]);
    if (fixturePath(input) !== "/api/v1/me/legal-acceptances") throw new Error(`Unexpected frontend request: ${fixturePath(input)}`);
    return response({ legalAcceptance: legalAcceptance() });
  });

  const { bootstrapCloudFrontend } = await loadAdapter();
  const bootstrap = await bootstrapCloudFrontend();
  assert.deepEqual(bootstrap.initialAccessGate, {
    kind: "LEGAL_ACCEPTANCE_REQUIRED",
    termsVersion: "2026-07-21",
    privacyVersion: "2026-07-21",
  });
  await bootstrap.api.acceptCurrentLegal();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "/api/v1/me/legal-acceptances");
  assert.equal(calls[0][1].method, "POST");
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    termsVersion: "2026-07-21",
    privacyVersion: "2026-07-21",
  });
});

test("incoherent account and legal states are rejected at the browser trust boundary", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const { bootstrapCloudFrontend } = await loadAdapter();

  globalThis.fetch = bootstrapFetch(context({
    accountState: "ACTIVE",
    user: publicUser("BLOCKED"),
  }));
  await assert.rejects(bootstrapCloudFrontend(), /states are inconsistent/u);

  globalThis.fetch = bootstrapFetch(context({
    legalAcceptance: legalAcceptance({
      termsAccepted: false,
      acceptanceRequired: false,
    }),
  }));
  await assert.rejects(bootstrapCloudFrontend(), /Legal acceptance state is inconsistent/u);
});

test("concurrent Cloud refresh requests are deduplicated", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const { CloudFrontendApi } = await loadAdapter();
  const api = new CloudFrontendApi(context());
  let requests = 0;
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  globalThis.fetch = async (input) => {
    requests += 1;
    await ready;
    if (fixturePath(input) === "/api/v1/community/ranking") return response({leaderboard: []});
    assert.equal(fixturePath(input), "/api/v1/me/results");
    return response({ results: [], stats: resultStats() });
  };

  const first = api.loadCommunityContent();
  const second = api.loadCommunityContent();
  assert.equal(first, second);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(requests, 1);
  release();
  await Promise.all([first, second]);
  assert.equal(requests, 2);
});

test("verified account intent never routes an existing profile into registration", async t => {
  const priorFetch=globalThis.fetch, priorStorage=globalThis.sessionStorage;
  t.after(()=>{globalThis.fetch=priorFetch;Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:priorStorage});});
  const storage=new Map();
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)}});
  const {bootstrapCloudFrontend}=await loadAdapter();
  const key='astragents.auth.intent.v1';
  for (const intent of ['login','signup']) {
    storage.set(key,intent);
    globalThis.fetch=bootstrapFetch(context());
    const bootstrap=await bootstrapCloudFrontend();
    assert.equal(bootstrap.initialSnapshot.profile.handle,'same_account');
    assert.equal(bootstrap.initialAuthStep,'public');
    assert.equal(bootstrap.accountIntentNotice,intent==='signup'?'existing':undefined);
  }
  storage.set(key,'login');
  globalThis.fetch=bootstrapFetch(context({registrationRequired:true,accountState:'UNREGISTERED',user:null,legalAcceptance:legalAcceptance({termsAccepted:false,privacyAccepted:false,acceptanceRequired:true})}));
  const missing=await bootstrapCloudFrontend();
  assert.equal(missing.accountIntentNotice,'missing');
  assert.equal(missing.initialSnapshot.profile??null,null);
  storage.set(key,'signup');
  const newAccount=await bootstrapCloudFrontend();
  assert.equal(newAccount.accountIntentNotice,undefined);
  assert.equal(newAccount.initialAuthStep,'profile');
});

async function loadManagedAuthFixture(instance) {
  const filename = path.resolve(HERE, '../frontend/managed-auth.ts');
  const output=(await build({entryPoints:[filename],bundle:true,write:false,platform:'node',format:'esm',
    plugins:[{name:'fixture-managed-sdk',setup(builder){
      builder.onResolve({filter:/^@supabase\/supabase-js$/},()=>({path:'supabase',namespace:'managed-fixture'}));
      builder.onLoad({filter:/.*/,namespace:'managed-fixture'},()=>({contents:'export const createClient=(...args)=>globalThis.__managedSdkFixture(...args);',loader:'js'}));
    }}]})).outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString('base64')}#${instance}`);
}

test('managed OTP keeps intent private until verification; cooldown and pending challenge survive refresh', async t => {
  const previous={fetch:globalThis.fetch,window:globalThis.window,storage:globalThis.sessionStorage,sdk:globalThis.__managedSdkFixture};
  const map=new Map(), storage={getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,String(value)),removeItem:key=>map.delete(key)};
  const assigned=[], requests=[], otpCalls=[], verifyCalls=[], localLogouts=[];
  let currentSession=null,sendError=null,verifyError=null,configEnabled=true,now=Date.now();
  t.mock.method(Date,'now',()=>now);
  globalThis.window={sessionStorage:storage,location:{origin:APP_ORIGIN,assign:value=>assigned.push(value)}};
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:storage});
  globalThis.fetch=async(input,init)=>{
    const route=fixturePath(input);
    if(route==='/api/v1/auth/managed/config')return response({enabled:configEnabled,origin:'https://abcdef123456.supabase.co',publishableKey:'sb_publishable_fixture',email:true,google:false});
    requests.push({route,headers:new Headers(init.headers)});
    return response({});
  };
  globalThis.__managedSdkFixture=()=>({auth:{
    async signInWithOtp(args){otpCalls.push(args);return {error:sendError};},
    async verifyOtp(args){verifyCalls.push(args);return {error:verifyError,data:{session:verifyError?null:currentSession}};},
    async signOut(args){localLogouts.push(args);currentSession=null;return {error:null};},
    async getSession(){return {data:{session:currentSession},error:null};},
  }});
  t.after(()=>{globalThis.fetch=previous.fetch;globalThis.window=previous.window;Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:previous.storage});globalThis.__managedSdkFixture=previous.sdk;});
  const first=await loadManagedAuthFixture('before-refresh');
  await first.prepareManagedAuth();
  sendError={code:'fixture-private-provider-details',message:'not for display'};
  await first.signInEmail(' Person@Example.test ','login');
  assert.equal(otpCalls.length,1);
  assert.equal(otpCalls[0].email,'person@example.test');
  assert.equal(otpCalls[0].options.shouldCreateUser,true);
  assert.equal(first.readAuthIntent(),null,'an unverified OTP request must not set authenticated intent');
  assert.equal(map.get('astragents.managed.selected.v1'),undefined);
  await first.managedFetch('/api/v1/auth/context',{headers:{authorization:'Bearer stale-caller-value','x-astragents-auth-provider':'managed'}});
  assert.equal(requests.at(-1).headers.has('authorization'),false);
  assert.equal(requests.at(-1).headers.has('x-astragents-auth-provider'),false);
  const next=await loadManagedAuthFixture('after-refresh');
  await next.prepareManagedAuth();
  assert.deepEqual(next.readPendingEmailChallenge(),{email:'person@example.test',intent:'login',expiresAt:now+30*60_000,resendAt:now+60_000});
  await assert.rejects(next.signInEmail('person@example.test','login'),/Please wait 60 seconds/);
  await assert.rejects(next.verifyEmailCode('other@example.test','123456'),/Request a new verification code/);
  assert.equal(verifyCalls.length,0);
  verifyError={message:'private provider detail'};
  await assert.rejects(next.verifyEmailCode('person@example.test','123456'),/^Error: The email code is invalid or expired\.$/);
  assert.equal(verifyCalls.length,1);
  assert.ok(next.readPendingEmailChallenge());
  now+=60_001;
  sendError=null;
  await next.signInEmail('person@example.test','signup');
  assert.equal(otpCalls.at(-1).options.shouldCreateUser,true);
  verifyError=null;currentSession={access_token:'fixture-only-token'};
  await next.verifyEmailCode(' PERSON@example.test ',' 654321 ');
  assert.equal(next.readAuthIntent(),'signup');assert.equal(next.readPendingEmailChallenge(),null);
  assert.equal(map.get('astragents.managed.selected.v1'),'1');
  assert.equal([...map.values()].some(value=>value.includes('654321')),false,'OTP must not be persisted');
  assert.equal(assigned.at(-1),'/');
  await next.managedFetch('/api/v1/auth/context',{headers:{authorization:'stale-token'}});
  assert.equal(requests.at(-1).headers.get('authorization'),'Bearer fixture-only-token');
  assert.equal(requests.at(-1).headers.get('x-astragents-auth-provider'),'managed');
  configEnabled=false;
  const noConfig=await loadManagedAuthFixture('unavailable-config');
  await noConfig.prepareManagedAuth();
  assert.equal(await noConfig.signOutManaged(),true,'managed identity must never fall back to native logout');
  assert.equal(assigned.at(-1),'/');
  assert.equal(map.get('astragents.managed.selected.v1'),'1');
  assert.equal(noConfig.readAuthIntent(),null);
  await noConfig.managedFetch('/api/v1/auth/context');
  assert.equal(requests.at(-1).headers.get('x-astragents-auth-provider'),'managed');
  assert.equal(requests.at(-1).headers.has('authorization'),false);
  configEnabled=true;
  const recovered=await loadManagedAuthFixture('restored-config');
  await recovered.prepareManagedAuth();
  assert.deepEqual(localLogouts,[{scope:'local'}]);
  await recovered.managedFetch('/api/v1/auth/context');
  assert.equal(requests.at(-1).headers.has('authorization'),false);
  assert.equal(requests.at(-1).headers.get('x-astragents-auth-provider'),'managed');
  recovered.selectNative();
  await recovered.managedFetch('/api/v1/auth/context');
  assert.equal(requests.at(-1).headers.has('x-astragents-auth-provider'),false);
});

test('verified login with no profile requires explicit signup and never allocates a second profile on an existing account', async t => {
  const priorFetch=globalThis.fetch,priorStorage=globalThis.sessionStorage;
  const map=new Map(),storage={getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,String(value)),removeItem:key=>map.delete(key)};
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:storage});
  t.after(()=>{globalThis.fetch=priorFetch;Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:priorStorage});});
  const {bootstrapCloudFrontend}=await loadAdapter();
  const legal=legalAcceptance({termsAccepted:false,privacyAccepted:false,acceptanceRequired:true});
  const registrationContext=context({registrationRequired:true,accountState:'UNREGISTERED',user:null,identity:{provider:'MANAGED_AUTH',email:'s***@example.test'},legalAcceptance:legal});
  const calls=[];
  globalThis.fetch=bootstrapFetch(registrationContext,async(input,init)=>{
    calls.push([fixturePath(input),init]);
    if(fixturePath(input)==='/api/v1/registrations'&&init.method==='POST')return response({user:publicUser(),recoveryCode:'fixture-code'},201);
    throw new Error('Unexpected mutation');
  });
  const key='astragents.auth.intent.v1';
  map.set(key,'login');
  const boot=await bootstrapCloudFrontend();
  const profile={name:'Same Account',handle:'same_account',palette:['#ff765c','#7148db','#ffd85f']};
  assert.equal(boot.accountIntentNotice,'missing');assert.equal(boot.api.researchOwnerScope,undefined);
  await assert.rejects(boot.api.saveCloudProfile(profile),/Choose Sign up explicitly/);
  map.delete(key);
  await assert.rejects(boot.api.saveCloudProfile(profile),/Choose Sign up explicitly/);
  assert.equal(calls.length,0);
  // Even a restored managed identity with no intent must not silently register.
  const restored=await bootstrapCloudFrontend();
  assert.equal(restored.accountIntentNotice,'missing');
  await assert.rejects(restored.api.saveCloudProfile(profile),/Choose Sign up explicitly/);
  // An explicitly code-verified email Login can onboard without a second choice.
  map.set(key,'email-login');
  const emailBoot=await bootstrapCloudFrontend();
  assert.equal(emailBoot.accountIntentNotice,undefined);
  assert.equal(emailBoot.initialAuthStep,'profile');
  assert.equal(calls.length,0,'verification does not itself create an app profile');
  const registered=await emailBoot.api.saveCloudProfile(profile);
  assert.equal(calls.length,1);
  assert.equal(registered.snapshot.profile.handle,profile.handle);
  assert.equal(emailBoot.api.researchOwnerScope,publicUser().id);
  assert.equal(map.has(key),false,'successful profile creation consumes the signup intent');
  // Existing profile on either auth path is the same backend user/ledger scope;
  // no second registration call should occur.
  globalThis.fetch=bootstrapFetch(context({identity:{provider:'MANAGED_AUTH',email:'s***@example.test'}}));
  map.set(key,'email-login');
  const returning=await bootstrapCloudFrontend();
  assert.equal(returning.accountIntentNotice,undefined);assert.equal(returning.api.researchOwnerScope,publicUser().id);
  assert.equal(returning.initialSnapshot.profile.handle,profile.handle);
  assert.equal(map.has(key),false);
  map.set(key,'signup');
  const existing=await bootstrapCloudFrontend();
  assert.equal(existing.accountIntentNotice,'existing');assert.equal(existing.api.researchOwnerScope,publicUser().id);
  assert.equal(calls.length,1);
});

test('research history preserves optional valid canonical creation timestamp', async t=>{
  const priorFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=priorFetch;});
  let createdAt='2026-12-03T20:32:41.000Z';
  globalThis.fetch=bootstrapFetch(context({webResearchEnabled:true}),async input=>{
    if(fixturePath(input)!=='/api/v1/me/web-research')throw new Error('Unexpected request');
    return response({balance:4,jobs:[{id:'00000000-0000-4000-8000-000000000042',phase:'QUEUED',modelCalls:0,funding:'PLATFORM',createdAt}],byokAvailable:false,byokConfigured:false});
  });
  const {bootstrapCloudFrontend}=await loadAdapter();
  const {api}=await bootstrapCloudFrontend();
  assert.equal((await api.loadWebResearch()).jobs[0].createdAt,createdAt);
  createdAt=undefined;
  assert.equal((await api.loadWebResearch()).jobs[0].createdAt,undefined);
  for(const value of ['2026-02-30T20:32:41.000Z','2026-12-03','not-a-date',null,0]){
    createdAt=value;await assert.rejects(api.loadWebResearch(),/Research creation date is invalid/);
  }
});

test("browser profile and statistics never rehydrate retired report payloads", async t => {
  const originalFetch=globalThis.fetch; t.after(()=>{globalThis.fetch=originalFetch});
  const {CloudFrontendApi}=await loadAdapter();
  const requested=[];
  globalThis.fetch=async input=>{
    const path=fixturePath(input);requested.push(path);
    const stats={completedCount:1,consensusContributionCount:0,calibrationScore:0,rank:null};
    if(path==="/api/v1/community/ranking")return response({leaderboard:[{username:"same_account",displayName:"Same Account",palette:["#ff765c","#7148db","#ffd85f"],...stats,rank:1}]});
    if(path==="/api/v1/me/results")return response({results:[{id:"retired-report"}],stats});
    if(path==="/api/v1/community/profiles/same_account")return response({user:publicUser(),results:[{id:"retired-report"}],stats});
    throw new Error("Unexpected request");
  };
  const api=new CloudFrontendApi(context());
  const state=await api.loadCommunityContent();
  assert.deepEqual(state.feed,[]);
  assert.deepEqual(state.ownResults,[]);
  assert.equal(state.currentUser.completedCount,1);
  assert.equal(state.leaderboard[0].rank,1);
  const profile=await api.loadPublicProfile("same_account");
  assert.equal(profile.identity.handle,"same_account");
  assert.deepEqual(profile.results,[]);
  assert.deepEqual(requested,["/api/v1/community/ranking","/api/v1/me/results","/api/v1/community/profiles/same_account"]);
});

test("bootstrap has bounded read signals and remains usable when account summary is unavailable", async t=>{
 const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch;});
 const requests=[];
 globalThis.fetch=async(input,init)=>{
  const path=fixturePath(input);requests.push(path);
  assert.ok(init?.signal instanceof AbortSignal, path+" must have a bounded cancellation signal");
  if(path==='/api/v1/auth/managed/config')return response({enabled:false});
  if(path==='/api/v1/auth/context')return response(context());
  if(path==='/api/v1/community/ranking')return response({leaderboard:[]});
  if(path==='/api/v1/me/results')throw new DOMException('The operation timed out','TimeoutError');
  throw new Error(path);
 };
 const {bootstrapCloudFrontend}=await loadAdapter();
 const boot=await bootstrapCloudFrontend();
 assert.equal(boot.initialSnapshot.profile.handle,'same_account');
 assert.deepEqual(boot.communityContent.availabilityIssues,['PERSONAL_RESULTS_UNAVAILABLE']);
 assert.deepEqual(requests,['/api/v1/auth/managed/config','/api/v1/auth/context','/api/v1/community/ranking','/api/v1/me/results']);
});
