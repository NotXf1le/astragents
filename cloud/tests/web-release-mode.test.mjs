import test from "node:test";
import assert from "node:assert/strict";
import {webResearchModeEnabled,webResearchPilotAllows} from "../dist/services/web-release-mode.js";
const owner="11111111-2222-4444-8888-555555555555";
test("production browser research remains off until explicitly enabled and scoped to owner",()=>{
 const env={ENVIRONMENT:"production",ASSIGNMENT_ISSUANCE_ENABLED:"false",WEB_RESEARCH_STAGING_ENABLED:"true"};
 assert.equal(webResearchModeEnabled(env),false);
 env.WEB_RESEARCH_RELEASE_ENABLED="true";assert.equal(webResearchModeEnabled(env),false);
 env.WEB_RESEARCH_RELEASE_PILOT_USER_ID=owner;assert.equal(webResearchModeEnabled(env),true);
 assert.equal(webResearchPilotAllows(env,owner),true);assert.equal(webResearchPilotAllows(env,"other"),false);
 env.WEB_RESEARCH_PLATFORM_PROVIDER="OPENROUTER_STAGING";assert.equal(webResearchModeEnabled(env),false);
 env.WEB_RESEARCH_PLATFORM_PROVIDER="OPENROUTER_PILOT";assert.equal(webResearchModeEnabled(env),false);env.WEB_RESEARCH_TEMP_PROVIDER_ENABLED="true";assert.equal(webResearchModeEnabled(env),true);env.WEB_RESEARCH_PLATFORM_PROVIDER="OPENAI";env.ASSIGNMENT_ISSUANCE_ENABLED="true";assert.equal(webResearchModeEnabled(env),false);
 env.ENVIRONMENT="test";env.ASSIGNMENT_ISSUANCE_ENABLED="false";assert.equal(webResearchModeEnabled(env),true);
});

import {SqliteD1Database,applyMigrations} from "./support/sqlite-d1.mjs";
import {fileURLToPath} from "node:url";
import {readFileSync} from "node:fs";
test("release migration preserves existing user and grants credits once without staging fixtures",()=>{
 const db=new SqliteD1Database();try{
 const path=fileURLToPath(new URL("../migrations/",import.meta.url));
 applyMigrations(db,path,18);
 db.database.exec("INSERT INTO users(id,status,username,username_normalized,created_at,updated_at) VALUES('existing','ACTIVE','existing','existing',0,0)");
 const fresh=new SqliteD1Database();const all=applyMigrations(fresh,path);fresh.close();
 for(const f of all.filter(x=>Number(x.split("_")[0])>18))db.database.exec(readFileSync(path+f,'utf8'));
 assert.equal(db.database.prepare("SELECT id FROM users").get().id,"existing");
 assert.equal(db.database.prepare("SELECT SUM(amount) AS n FROM web_research_credits").get().n,4);
 assert.equal(db.database.prepare("SELECT COUNT(*) AS n FROM node_sessions").get().n,0);
 assert.equal(db.database.prepare("PRAGMA foreign_key_check").all().length,0);
 assert.equal(all.some(x=>x.includes("stage_recorded")),false);
 }finally{db.close()}
});
