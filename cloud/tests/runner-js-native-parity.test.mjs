import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {decodeFitsImage} from '../runner-js/fits-image.mjs';
import {fitNativePsf,measureNativePositionCovariance} from '../runner-js/native-fit.mjs';
import {Matrix} from 'ml-matrix';
import {fetchNativeProduct,selectNativeMetadata,nativeProductBase,acquireNativeProducts,acquireNativeAstrometry,replayNativeAstrometry} from '../runner-js/irsa-fetch.mjs';
import {readFileSync} from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import {fitAstrometricMotion} from '../runner-js/motion.mjs';

test('motion H0/H1 preserves Python decisions, eligibility and fitted rates',()=>{
 const python=process.env.ASTRAGENTS_PARITY_PYTHON??(process.platform==='win32'?path.join(process.env.APPDATA,'Astragents/runtime/python/Scripts/python.exe'):'python3'),source=fileURLToPath(new URL('../../resources/pipeline/src',import.meta.url));
 const moving=[0,1,2].map((step,index)=>({epoch_id:`e${index}`,candid:String(100+index),jd:2460000+step,dra_arcsec:step,ddec_arcsec:step/2,ra_deg:10,dec_deg:20,isdiffpos:true,valid_alert_positive_detection:true,position_uncertainty_arcsec:0.1,position_uncertainty_origin:'DERIVED',position_uncertainty_provenance:'fixture',position_covariance_arcsec2:[[0.01,0],[0,0.01]]})),stationary=moving.map((row,index)=>({...row,dra_arcsec:[0.1,0.12,0.09][index],ddec_arcsec:[-0.05,-0.04,-0.06][index]})),excluded={...moving[0],epoch_id:'bad',candid:'x',valid_alert_positive_detection:false,isdiffpos:false};const cases=[moving,stationary,[...moving,excluded]];
 const result=spawnSync(python,['-c',`import json,sys\nfrom astragrid_ztf.measurements import fit_astrometric_motion\nx=json.load(sys.stdin); print(json.dumps([fit_astrometric_motion(rows,enforce_epoch_eligibility=(i==2)) for i,rows in enumerate(x)]))`],{input:JSON.stringify(cases),encoding:'utf8',timeout:10000,env:{...process.env,PYTHONUTF8:'1',PYTHONPATH:source}});assert.equal(result.status,0,result.stderr);const expected=JSON.parse(result.stdout),actual=cases.map((rows,index)=>fitAstrometricMotion(rows,{enforceEpochEligibility:index===2}));
 assert.deepEqual(actual.map(item=>({classification:item.classification,reason:item.reason,limitations:item.limitations,input_epochs:item.input_epochs,reliability:item.reliability,excluded:item.input_summary.excluded_epochs??[]})),expected.map(item=>({classification:item.classification,reason:item.reason,limitations:item.limitations,input_epochs:item.input_epochs,reliability:item.reliability,excluded:item.input_summary.excluded_epochs??[]})));
 for(let i=0;i<actual.length;i++)for(const field of ['mu_ra_arcsec_per_day','mu_dec_arcsec_per_day','speed_arcsec_per_day','mu_ra_uncertainty','mu_dec_uncertainty','speed_uncertainty'])assert.ok(Math.abs(actual[i].parameters[field]-expected[i].parameters[field])<=1e-9*Math.max(1,Math.abs(expected[i].parameters[field])),`${i}:${field}`);
});

test('IRSA exposure selection and product URL match Python metadata boundary',()=>{
 const python=process.env.ASTRAGENTS_PARITY_PYTHON??(process.platform==='win32'?path.join(process.env.APPDATA,'Astragents/runtime/python/Scripts/python.exe'):'python3');
 const candidate={pid:123,field:42,rcid:5,fid:2,jd:2460000};
 const good={pid:'123',filefracday:'20260914012345',field:'42',ccdid:'2',qid:'2',filtercode:'zr',imgtypecode:'o',obsjd:'2460000'};
 const cases=[[],[good],[good,good],[{...good,obsjd:'2460000.01'}],[{...good,qid:'3'}],[{...good,filefracday:'../bad'}]];
 const program=`import sys,json,csv,io\nfrom astragrid_ztf.native_astrometry import _metadata_row,_product_base,load_native_astrometry_policy,NativeProductUnavailable\ninput=json.load(sys.stdin);out=[];policy=load_native_astrometry_policy()\nfor rows in input['cases']:\n stream=io.StringIO();w=csv.DictWriter(stream,fieldnames=['pid','filefracday','field','ccdid','qid','filtercode','imgtypecode','obsjd']);w.writeheader();w.writerows(rows)\n try:\n  row,_=_metadata_row(stream.getvalue().encode(),candidate=input['candidate'],policy=policy);out.append({'row':row,'url':_product_base(row,policy)})\n except NativeProductUnavailable as e: out.append({'error':e.code})\nprint(json.dumps(out))`;
 const result=spawnSync(python,['-c',program],{input:JSON.stringify({candidate,cases}),encoding:'utf8',timeout:10000,env:{...process.env,PYTHONUTF8:'1',PYTHONPATH:fileURLToPath(new URL('../../resources/pipeline/src',import.meta.url))}});
 assert.equal(result.status,0,result.stderr);
 assert.deepEqual(cases.map(rows=>{try{const row=selectNativeMetadata(rows,candidate);return {row,url:nativeProductBase(row)};}catch(e){return {error:e.code};}}),JSON.parse(result.stdout));
});

test('IRSA transport bounds streamed bytes and preserves provider failure codes',async()=>{
 const url='https://irsa.ipac.caltech.edu/ibe/data/ztf/products/sci/fixture.fits';
 const fetch=async(target,options)=>{
   assert.equal(options.redirect,'manual');assert.equal(target.searchParams.get('size'),'63');
   return new Response(Uint8Array.of(1,2,3));
 };
 assert.deepEqual(await fetchNativeProduct(url,{size:'63'},{maximumBytes:3,fetch}),Uint8Array.of(1,2,3));
 for(const [response,code] of [[new Response('',{status:404}),'NATIVE_PRODUCT_NOT_FOUND'],[new Response('',{status:302}),'NATIVE_PRODUCT_REQUEST_FAILED'],[new Response(Uint8Array.of(1,2,3,4)),'NATIVE_PRODUCT_TOO_LARGE'],[new Response('',{headers:{'content-length':'4'}}),'NATIVE_PRODUCT_TOO_LARGE']]){
   await assert.rejects(fetchNativeProduct(url,null,{maximumBytes:3,fetch:async()=>response}),e=>e.code===code);
 }
 await assert.rejects(fetchNativeProduct('https://other.example/product',null,{maximumBytes:3,fetch:()=>{throw new Error('must not request');}}),e=>e.code==='UNPINNED_NATIVE_PRODUCT_HOST');
});
test('native PSF search matches the existing Python native-product fixture',async()=>{
 const python=process.env.ASTRAGENTS_PARITY_PYTHON??(process.platform==='win32'?path.join(process.env.APPDATA,'Astragents/runtime/python/Scripts/python.exe'):'python3');
 const source=fileURLToPath(new URL('../../resources/pipeline/src',import.meta.url)),tests=fileURLToPath(new URL('../../resources/pipeline/tests',import.meta.url));
 const result=spawnSync(python,['-c',`import json,base64\nfrom test_native_astrometry import _native_products\nfrom astragrid_ztf.native_astrometry import measure_native_position_covariance\np=_native_products()\nr=measure_native_position_covariance(*p,alert_ra_deg=10,alert_dec_deg=20)\nprint(json.dumps({'fits':[base64.b64encode(x).decode() for x in p],'diagnostics':r['diagnostics']}))`],{encoding:'utf8',timeout:60000,maxBuffer:2*1024*1024,env:{...process.env,PYTHONUTF8:'1',PYTHONPATH:[source,tests].join(path.delimiter)}});
 assert.equal(result.status,0,result.stderr);
 const fixture=JSON.parse(result.stdout),images=await Promise.all(fixture.fits.map(x=>decodeFitsImage(Buffer.from(x,'base64'))));
 const responses=[new TextEncoder().encode('pid,filefracday,field,ccdid,qid,filtercode,imgtypecode,obsjd,seeing\n123,20260914012345,42,2,2,zr,o,2460000,2\n'),...fixture.fits.map(x=>Buffer.from(x,'base64'))];
 const requests=[];
 const candidate={pid:'123',field:42,rcid:5,fid:2,jd:2460000,ra:10,dec:20,isdiffpos:true};
 const acquired=await acquireNativeProducts(candidate,{fetch:async(url,options)=>{requests.push(url.toString());assert.equal(options.redirect,'manual');return new Response(responses[requests.length-1]);}});
 assert.equal(requests.length,4);
 assert.ok(requests[1].includes('scimrefdiffimg.fits.fz?center=10%2C20'));
 assert.ok(requests[2].endsWith('diffimgpsf.fits'));
 assert.equal(acquired.files.size,4);
 assert.equal(acquired.result.status,'AVAILABLE');
 let artifactCalls=0;
 const assembled=await acquireNativeAstrometry(candidate,{epochId:'epoch_001',candid:'123456789012345678',fetch:async()=>new Response(responses[artifactCalls++])});
 const schema=JSON.parse(readFileSync(fileURLToPath(new URL('../../resources/pipeline/schemas/native_astrometry.schema.json',import.meta.url)),'utf8'));
 const validate=new Ajv({strict:false}).compile(schema);
 assert.ok(validate(assembled.artifact),JSON.stringify(validate.errors));
 assert.equal(assembled.files.size,5);
 assert.deepEqual(await replayNativeAstrometry(assembled.files),assembled.artifact);
 const tampered=new Map(assembled.files);
 const changed=Uint8Array.from(tampered.get('native_difference.fits'));changed[changed.length-1]^=1;
 tampered.set('native_difference.fits',changed);
 await assert.rejects(replayNativeAstrometry(tampered),/PRODUCT_HASH_MISMATCH/);
 const altered={...assembled.artifact,measurement:{...assembled.artifact.measurement,position_uncertainty_arcsec:1}};
 const alteredFiles=new Map(assembled.files);alteredFiles.set('native_astrometry.json',new TextEncoder().encode(JSON.stringify(altered)));
 await assert.rejects(replayNativeAstrometry(alteredFiles),/ARTIFACT_MISMATCH/);
 for(const product of assembled.artifact.products){
   const hash=Buffer.from(await crypto.subtle.digest('SHA-256',assembled.files.get(product.path))).toString('hex');
   assert.equal(hash,product.sha256);
 }
 const notApplicable=await acquireNativeProducts(candidate,{eligible:false,fetch:()=>{throw new Error('must not fetch');}});
 assert.equal(notApplicable.result.status,'NOT_APPLICABLE');
 const unavailable=await acquireNativeProducts(candidate,{fetch:async()=>new Response('',{status:404})});
 assert.equal(unavailable.result.status,'UNAVAILABLE');
 assert.deepEqual(unavailable.result.limitation_codes,['NATIVE_PRODUCT_NOT_FOUND']);
 let rejectedCalls=0;
 const rejected=await acquireNativeProducts(candidate,{fetch:async()=>new Response(responses[rejectedCalls++===0?0:1])});
 assert.equal(rejected.result.status,'REJECTED');
 assert.deepEqual(rejected.result.limitation_codes,['NATIVE_MASK_TYPE_INVALID']);
 assert.equal(rejected.files.size,4);
 const actual=fitNativePsf(...images,{ra:10,dec:20}),expected=fixture.diagnostics;
 assert.ok(Math.abs(actual.x-expected.fit_x_px)<1e-6);
 assert.ok(Math.abs(actual.y-expected.fit_y_px)<1e-6);
 assert.ok(Math.abs(actual.parameters[0]-expected.amplitude_dn)<1e-8*Math.abs(expected.amplitude_dn));
 assert.equal(actual.validPixels,expected.valid_fit_pixels);
 const complete=await measureNativePositionCovariance(...fixture.fits.map(x=>Buffer.from(x,'base64')),{ra:10,dec:20});
 assert.equal(complete.status,'AVAILABLE');
 assert.deepEqual(complete.limitation_codes,[]);
 assert.deepEqual(Object.keys(complete.diagnostics).sort(),Object.keys(expected).sort());
 for(const key of ['degrees_of_freedom','valid_fit_pixels','fatal_masked_fraction_fit'])assert.equal(complete.diagnostics[key],expected[key]);
 for(const key of ['chi2','fitted_ra_deg','fitted_dec_deg','frame_astrometric_sigma_ra_cosdec_arcsec','frame_astrometric_sigma_dec_arcsec'])assert.ok(Math.abs(complete.diagnostics[key]-expected[key])<=1e-8*Math.max(1,Math.abs(expected[key])),key);
 actual.skyJacobian.flat().forEach((value,i)=>assert.ok(Math.abs(value-expected.pixel_to_sky_jacobian_arcsec_per_px.flat()[i])<1e-5));
 assert.equal(actual.measurement.position_uncertainty_origin,'MEASURED');
 const expectedSky=new Matrix(expected.pixel_to_sky_jacobian_arcsec_per_px).mmul(new Matrix(expected.pixel_covariance_px2)).mmul(new Matrix(expected.pixel_to_sky_jacobian_arcsec_per_px).transpose()).to2DArray();
 expectedSky[0][0]+=expected.frame_astrometric_sigma_ra_cosdec_arcsec**2;
 expectedSky[1][1]+=expected.frame_astrometric_sigma_dec_arcsec**2;
 actual.measurement.position_covariance_arcsec2.flat().forEach((value,i)=>assert.ok(Math.abs(value-expectedSky.flat()[i])<1e-9));
 assert.throws(()=>fitNativePsf({...images[0],header:{...images[0].header,ASTRRMS1:undefined}},images[1],images[2],{ra:10,dec:20}),/NATIVE_FRAME_ASTROMETRIC_RMS_MISSING/);
 for(const [actualValue,expectedValue] of [[actual.residualSigma,expected.residual_sigma_dn],[actual.fitSnr,expected.fit_snr],...actual.pixelCovariance.flat().map((x,i)=>[x,expected.pixel_covariance_px2.flat()[i]])]){
   assert.ok(Math.abs(actualValue-expectedValue)<=1e-6*Math.max(Math.abs(expectedValue),1e-12),`${actualValue} vs ${expectedValue}`);
 }
});
