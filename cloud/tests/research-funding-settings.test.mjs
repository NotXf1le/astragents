import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
let output=(await build({entryPoints:[fileURLToPath(new URL('../../web-frontend/src/ResearchFundingSettings.tsx',import.meta.url))],bundle:true,write:false,platform:'node',format:'esm',packages:'external',jsx:'automatic'})).outputFiles[0].text;
output=output.replace(/from ["'](react(?:\/jsx-runtime)?)["']/g,(_,name)=>`from '${import.meta.resolve(name)}'`);
const {fundingSettingsStatus,ResearchFundingSettings}=await import(`data:text/javascript;base64,${Buffer.from(output).toString('base64')}`);
const state={balance:4,jobs:[],byokAvailable:true,byokConfigured:false};
test('funding settings distinguish loading, unconfigured, connected and unavailable credentials',()=>{
  assert.equal(fundingSettingsStatus(null).canConnect,false);
  assert.equal(fundingSettingsStatus(state).canConnect,true);
  assert.equal(fundingSettingsStatus({...state,byokAvailable:false}).canConnect,false);
  assert.equal(fundingSettingsStatus({...state,byokConfigured:true}).canRemove,true);
  assert.equal(fundingSettingsStatus({...state,byokAvailable:false,byokConfigured:true}).canRemove,true);
  assert.equal(fundingSettingsStatus({...state,byokConfigured:true,jobs:[{phase:'RUNNING',funding:'BYOK'}]}).activePersonal,true);
  assert.equal(fundingSettingsStatus({...state,jobs:[{phase:'COMPLETE',funding:'BYOK'}]}).activePersonal,false);
});
test('settings loading state renders no credential field or invented balance',()=>{
  const html=renderToStaticMarkup(React.createElement(ResearchFundingSettings,{port:{}}));
  assert.match(html,/Astragents credits/);assert.match(html,/Checking connection/);
  assert.match(html,/Personal OpenAI API key/);assert.doesNotMatch(html,/type="password"|value="sk-/);
});
test('refund policy is accessible in funding settings as a collapsed disclosure',()=>{
 const html=renderToStaticMarkup(React.createElement(ResearchFundingSettings,{port:{}}));
 assert.match(html,/<details class="settings-funding-policy"><summary>Cancellation and refunds<\/summary>/);
 assert.match(html,/before the first model call is reserved/);
 assert.match(html,/partial results do not guarantee a refund/);
 assert.match(html,/OpenAI may charge/);
 assert.match(html,/Past investigations/);
});

test('stored personal key is distinguished from execution readiness',()=>{
 const connected={...state,byokConfigured:true,personalReady:false};
 const status=fundingSettingsStatus(connected);
 assert.equal(status.canRemove,true);
 assert.match(status.description,/temporarily unavailable/);
 assert.match(fundingSettingsStatus({...state,personalReady:false}).description,/temporarily unavailable/);
});
