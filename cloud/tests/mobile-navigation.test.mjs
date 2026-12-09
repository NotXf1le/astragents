import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
let code=(await build({entryPoints:[fileURLToPath(new URL('../../web-frontend/src/app-layout.tsx',import.meta.url))],bundle:true,write:false,platform:'node',format:'esm',packages:'external',jsx:'automatic',loader:{'.css':'empty'}})).outputFiles[0].text;
code=code.replace(/from ["'](react(?:\/jsx-runtime)?|agent-avatars)["']/g,(_,name)=>`from '${import.meta.resolve(name)}'`);
const {mobileNavigationTabTarget}=await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
test('mobile navigation keeps keyboard focus within the open drawer and its toggle',()=>{
 assert.equal(mobileNavigationTabTarget(0,6,false),1);
 assert.equal(mobileNavigationTabTarget(1,6,true),0);
 assert.equal(mobileNavigationTabTarget(5,6,false),0);
 assert.equal(mobileNavigationTabTarget(0,6,true),5);
 assert.equal(mobileNavigationTabTarget(-1,6,false),0);
 assert.equal(mobileNavigationTabTarget(-1,6,true),5);
 assert.equal(mobileNavigationTabTarget(2,6,false),null);
 assert.equal(mobileNavigationTabTarget(0,0,false),null);
});
