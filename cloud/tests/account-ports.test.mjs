import test from "node:test";
import assert from "node:assert/strict";
import { AccountService } from "../dist/services/account-service.js";
import { RateLimitService } from "../dist/services/rate-limit-service.js";

const identity = {provider:"MANAGED_AUTH", email:"person@example.test", fullName:"Observer", subjectHash:"subject"};
const config = {CURRENT_TERMS_VERSION:"terms", CURRENT_PRIVACY_VERSION:"privacy", RECOVERY_CODE_PEPPER:"test"};
test("account access policy works with an independent in-memory persistence implementation", async () => {
  const touches = [];
  const row = {id:"identity",user_id:"user",status:"ACTIVE"};
  const user = {id:"user",status:"ACTIVE"};
  const service = new AccountService(config, {
    identities: {
      findIdentity: async (subject,provider) => {
        assert.equal(subject,identity.subjectHash);
        assert.equal(provider,identity.provider);
        return row;
      },
      findUser: async id => {assert.equal(id,user.id); return user;},
      touchIdentity: async (...args)=>touches.push(args),
    },
    legal: {getLegalAcceptanceState:async (...args)=>{
      assert.deepEqual(args,["user","terms","privacy"]);
      return {termsAccepted:true,privacyAccepted:false};
    }},
  }, {require:async()=>{}});
  const principal=await service.requireActive(identity,123);
  assert.equal(principal.user,user);
  assert.deepEqual(touches,[["identity",123]]);
  assert.equal((await service.getLegalAcceptanceState("user")).acceptanceRequired,true);
  await assert.rejects(service.requireCurrentLegalAcceptance("user"),{code:"LEGAL_ACCEPTANCE_REQUIRED"});
  user.status="BLOCKED";
  await assert.rejects(service.requireActive(identity,124),{code:"ACCOUNT_BLOCKED"});
  row.status="REVOKED";
  await assert.rejects(service.requireActive(identity,125),{code:"IDENTITY_REVOKED"});
});
test("rate limiter depends only on consumption and preserves retry timing", async () => {
  const seen=[];
  const limiter=new RateLimitService({RATE_LIMIT_PEPPER:"test"}, {
    consume:async (...args)=>{seen.push(args);return {request_count:3,expires_at:160};},
  });
  await assert.rejects(limiter.require({scope:"scope",subject:"user",limit:2,windowSeconds:60,now:110}),{code:"RATE_LIMITED",details:{retryAfterSeconds:50}});
  assert.equal(seen.length,1);
  assert.deepEqual(seen[0].slice(1),[110,60]);
});
