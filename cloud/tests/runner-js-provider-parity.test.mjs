import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync,readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { dayWindows, retryApiCall, ProviderError, parseProviderJson } from '../runner-js/provider-boundaries.mjs';
import { createBabamulClient } from '../runner-js/babamul-client.mjs';
import { validateAlertIdentity } from '../runner-js/alert-identity.mjs';
import { decodeProviderBase64, unpackCutout } from '../runner-js/cutout-bytes.mjs';
import { buildCatalogKnowledge } from '../runner-js/catalog-knowledge.mjs';
import { lastUpperLimit, forcedContext } from '../runner-js/episode-context.mjs';
import { weightedFit, temporalModelComparison } from '../runner-js/episode-fit.mjs';
import { buildEpisodeSummary } from '../runner-js/episode.mjs';
import { validatePositiveDetection, detectionRow, deriveAlertPositionCovariance } from '../runner-js/detection-quality.mjs';
import { normalizeSsoContext } from '../runner-js/sso-context.mjs';
import { epochMetricRow } from '../runner-js/epoch-row.mjs';
import { canonicalizeDetectionRows, dedupePhotometryRows } from '../runner-js/timeline.mjs';
import { selectEvenly, selectCutoutEpochs } from '../runner-js/cutout-selection.mjs';
import { opaquePacketId,buildSha256Sums,verifyPacketMembers,packetContentHash } from '../runner-js/packet-integrity.mjs';
import {acquireTrigger} from '../runner-js/acquisition.mjs';
import {nativeLeastSquares,nativePseudoInverse} from '../runner-js/native-fit.mjs';
import {buildSkybotRequest,parseSkybotVotable,matchSsoCandidates,buildSkybotStatusRequest,parseSkybotStatus,buildSkybotEpochStatusRequest,parseSkybotEpochStatus,skybotProviderFence,normalizeSkybotResponse,fetchSkybotRequest} from '../runner-js/skybot.mjs';
import { acquireSsoEvidence, acquireSsoLogicalRequest, planSsoQueries, requiredSsoQuerySet } from '../runner-js/sso-acquisition.mjs';
import {assembleSsoArtifact,buildSsoSummary,finalizeSsoArtifact,replaySsoEvidence,replaySsoZip,verifySsoArtifactRegistry,verifySsoZip} from '../runner-js/sso-artifact.mjs';
import {readBoundedZip,writeStoredZip} from '../runner-js/zip.mjs';
import {encodeSanitizedFits} from '../runner-js/fits-image.mjs';
import {buildSsoDisplayOverlay} from '../runner-js/sso-display.mjs';
import {allwiseRequestValue,mastGalexRequestValue,normalizeAllwise,normalizeMastGalex,normalizeSwiftLsxps,swiftLsxpsRequestValue,validateMwRequest,mwTimeState,mwAvailabilityState,vlassForcedPhotometry} from '../runner-js/multiwavelength.mjs';
import { gzipSync } from 'node:zlib';
import {acquireMwProvider,acquireVlass} from '../runner-js/mw-acquisition.mjs';
import {assembleMwArtifact,replayMwArtifact} from '../runner-js/mw-artifact.mjs';
import {selectVlassObservations,vlassCutoutRedirectAllowed,vlassEpochKey,vlassSiaRedirectAllowed,vlassSiaRequestValue,vlassSodaDescriptor,vlassSodaSubset,vlassStorageRedirectAllowed} from '../runner-js/vlass.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('multiwavelength request, timing, Swift and GALEX normalization match Python',async()=>{
 const config=JSON.parse(readFileSync(path.join(root,'resources/pipeline/config/multiwavelength.json'),'utf8'));
 const request={domains:['X_RAY'],window_before_days:3,window_after_days:4};
 const swift={OK:true,Columns:['ObsID','StartTime','StopTime','Total_IsDetected','Total_Rate','Total_RateNeg','Total_RatePos','Total_UpperLimit','SourceExposure','Total_PileupWarning'],ULData:[['obs-1',59999.9,60000.1,true,0.02,0.003,0.004,null,1200,true],['obs-2',59990,59991,false,null,null,null,0.008,800,false]],DetData:[{Distance:1.2,SourceName:'src-a'}]};
 const galex={status:'COMPLETE',data:[{obs_collection:'GALEX',instrument_name:'GALEX',filters:'NUV',obs_id:'g1',t_min:59999,t_max:60000,dataRelease:59999.5,t_exptime:100,dataRights:'PUBLIC'},{obs_collection:'HST',obs_id:'ignored'}],paging:{page:1,pagesFiltered:2}};
 const wise='designation,ra,dec,ph_qual,w1mpro,w1sigmpro,w1mjdmin,w1mjdmax,sigra,sigdec,sigradec,cc_flags,ext_flg,var_flg\nmatch,150,20,AUUU,14,0.1,55000,56000,0.2,0.3,0,0000,0,1000\nbackground,150.002,20,AAAA,13,0.2,55000,56000,0.2,0.3,0,0000,0,2000\n';
 const common={trigger_mjd:60000,request,query_started_at_utc:'2023-03-01T00:00:00Z',retrieved_at_utc:'2023-03-01T00:00:01Z',raw_artifact_id:'raw/response',raw_sha256:'a'.repeat(64)};
 const expected=reference(`import json,sys\nfrom astragrid_ztf.multiwavelength.model import validate_request,time_state,availability_state,normalize_swift_lsxps,normalize_allwise,normalize_mast_galex\nfrom astragrid_ztf.multiwavelength.providers import swift_lsxps_request_value,allwise_request_value,mast_galex_request_value\nx=json.load(sys.stdin); c=x['common']; print(json.dumps({'request':validate_request(['X_RAY','X_RAY'],3,4),'time':time_state(start_mjd=59999,stop_mjd=60001,trigger_mjd=60000,before_days=3,after_days=4,query_mjd=60002),'availability':availability_state(release_mjd=60003,query_mjd=60002,observation_state='OBSERVED_BY_QUERY_TIME'),'requests':[swift_lsxps_request_value(ra_deg=150,dec_deg=20,config=x['config']),allwise_request_value(ra_deg=150,dec_deg=20,config=x['config']),mast_galex_request_value(ra_deg=150,dec_deg=20,config=x['config'],cachebreaker='fixed')],'swift':normalize_swift_lsxps(json.dumps(x['swift']).encode(),target_ra=150,target_dec=20,**c),'wise':normalize_allwise(x['wise'].encode(),target_ra=150,target_dec=20,search_radius_arcsec=10,match_radius_arcsec=1,max_records=2,release_mjd=58000,**c),'galex':normalize_mast_galex(json.dumps(x['galex']).encode(),**c)}))`,{swift,galex,wise,common,config});
 const options={triggerMjd:common.trigger_mjd,request,queryStartedAtUtc:common.query_started_at_utc,retrievedAtUtc:common.retrieved_at_utc,rawArtifactId:common.raw_artifact_id,rawSha256:common.raw_sha256};
 const actual={request:validateMwRequest(['X_RAY','X_RAY'],3,4),time:mwTimeState({startMjd:59999,stopMjd:60001,triggerMjd:60000,beforeDays:3,afterDays:4,queryMjd:60002}),availability:mwAvailabilityState({releaseMjd:60003,queryMjd:60002,observationState:'OBSERVED_BY_QUERY_TIME'}),requests:[swiftLsxpsRequestValue({raDeg:150,decDeg:20,config}),allwiseRequestValue({raDeg:150,decDeg:20,config}),mastGalexRequestValue({raDeg:150,decDeg:20,config,cachebreaker:'fixed'})],swift:await normalizeSwiftLsxps(Buffer.from(JSON.stringify(swift)),options),wise:await normalizeAllwise(Buffer.from(wise),{...options,targetRa:150,targetDec:20,searchRadiusArcsec:10,matchRadiusArcsec:1,maxRecords:2,releaseMjd:58000}),galex:await normalizeMastGalex(Buffer.from(JSON.stringify(galex)),options)};
 for(const result of [actual,expected])result.requests[2].form.request=JSON.parse(result.requests[2].form.request);
 assert.deepEqual(actual,expected);
});

test('VLASS forced photometry preserves Python detection, limit and confusion decisions',async()=>{
 const fixture=reference(`import base64,io,json,math,sys\nimport numpy as np\nfrom astropy.io import fits\nfrom astropy.wcs import WCS\nfrom astragrid_ztf.multiwavelength.investigation import _config\nfrom astragrid_ztf.multiwavelength.model import _vlass_forced_photometry\ndef make(amplitude=0.0,confusion=0.0):\n rng=np.random.default_rng(20260813); size=121; data=rng.normal(0.0,2e-4,size=(size,size)); yy,xx=np.indices(data.shape,dtype=float); beam=np.exp(-4*math.log(2)*(((yy-60)/3)**2+((xx-60)/2.5)**2)); data+=amplitude*beam\n if confusion: data+=confusion*np.exp(-4*math.log(2)*(((yy-60)/3)**2+((xx-70)/2.5)**2))\n w=WCS(naxis=2); w.wcs.crpix=[61,61]; w.wcs.crval=[10,20]; w.wcs.cdelt=[-1/3600,1/3600]; w.wcs.ctype=['RA---TAN','DEC--TAN']; h=w.to_header(); h['BUNIT']='Jy/beam'; h['BMAJ']=3/3600; h['BMIN']=2.5/3600; h['BPA']=0.; s=io.BytesIO(); fits.PrimaryHDU(data.astype(np.float32),header=h).writeto(s); return s.getvalue()\nc=_config(); bodies=[make(.02),make(),make(.01,.03)]; print(json.dumps({'config':c,'bodies':[base64.b64encode(x).decode() for x in bodies],'results':[_vlass_forced_photometry(x,target_ra=10,target_dec=20,config=c) for x in bodies]}))`,{});
 const actual=[];for(const body of fixture.bodies)actual.push(await vlassForcedPhotometry(Buffer.from(body,'base64'),{targetRa:10,targetDec:20,config:fixture.config}));
 assert.deepEqual(actual.map(item=>[item[0]?.state??null,item[1]]),fixture.results.map(item=>[item[0]?.state??null,item[1]]));
 for(const index of [0,1]){assert.ok(Math.abs(actual[index][0].value-fixture.results[index][0].value)<1e-10,JSON.stringify([actual[index][0],fixture.results[index][0]]));if(actual[index][0].uncertainty_lower!==null)assert.ok(Math.abs(actual[index][0].uncertainty_lower-fixture.results[index][0].uncertainty_lower)<1e-10,JSON.stringify([actual[index][0],fixture.results[index][0]]));}
});

test('VLASS epoch keys preserve SHA-256 output without Node crypto in the runtime module',async()=>{
 const publisherId='ivo://cadc.nrc.ca/VLASS?VLASS1.1.T00t00.J004000+200000/VLASS1.1.T00t00.J004000+200000.quicklook';
 assert.equal(await vlassEpochKey(publisherId),createHash('sha256').update(publisherId).digest('hex').slice(0,12));
});

test('VLASS discovery, request fences and recorded acquisition match Python',async()=>{
 const config=JSON.parse(readFileSync(path.join(root,'resources/pipeline/config/multiwavelength.json'),'utf8')),fields=['obs_publisher_did','obs_collection','facility_name','obs_id','dataproduct_type','calib_level','obs_release_date','s_ra','s_dec','t_min','t_max','t_exptime','access_url','access_format'];let table='';for(let i=0;i<5;i++){const epoch=`${i+1}.1`,id=`VLASS${epoch}.T00t00.J004000+200000`,publisher=`ivo://cadc.nrc.ca/VLASS?${id}/${id}.quicklook`,values={obs_publisher_did:publisher,obs_collection:'VLASS',facility_name:'EVLA',obs_id:id,dataproduct_type:'image',calib_level:'2',obs_release_date:'',s_ra:'10',s_dec:'20',t_min:String(58000+i*500),t_max:String(58000.01+i*500),t_exptime:'300',access_url:`https://ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/caom2ops/datalink?ID=${encodeURIComponent(publisher)}`,access_format:'application/x-votable+xml;content=datalink'};table+=`<TR>${fields.map(field=>`<TD>${values[field].replaceAll('&','&amp;')}</TD>`).join('')}</TR>`;}const xml=`<?xml version="1.0"?><VOTABLE xmlns="http://www.ivoa.net/xml/VOTable/v1.3"><RESOURCE type="results"><INFO name="QUERY_STATUS" value="OK"/><TABLE>${fields.map(field=>`<FIELD name="${field}" datatype="char" arraysize="*"/>`).join('')}<DATA><TABLEDATA>${table}</TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>`;
 const observationId='VLASS1.1.T00t00.J004000+200000',datasetId='nrao:VLASS/VLASS1.1.ql.T00t00.J004000+200000.10.2048.v2.I.iter1.image.pbcor.tt0.subim.fits',subset='[0][100:220,100:220,*,*]',sia='https://ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/argus/sync/abcdefgh/run',cutout=`https://cadc-west-01.canfar.net/raven/files/${datasetId}?SUB=${encodeURIComponent(subset)}`,storage=`https://ws-cadc.canfar.net/minoc/files/${'a'.repeat(64)}/${datasetId}?SUB=${encodeURIComponent(subset)}`,descriptor=`<VOTABLE xmlns="http://www.ivoa.net/xml/VOTable/v1.3"><RESOURCE><PARAM name="standardID" value="ivo://ivoa.net/std/SODA#sync-1.0"/><PARAM name="accessURL" value="${config.providers.radio.soda_endpoint}"/><GROUP name="inputParams"><PARAM name="ID" value="${datasetId}"/></GROUP></RESOURCE></VOTABLE>`;
 const expected=reference(`import base64,json,sys\nfrom astragrid_ztf.multiwavelength.providers import selected_vlass_observations,vlass_sia_request_value,vlass_sia_redirect_is_allowed,vlass_cutout_redirect_is_allowed,vlass_storage_redirect_is_allowed,vlass_soda_subset,vlass_soda_descriptor\nx=json.load(sys.stdin); print(json.dumps({'request':vlass_sia_request_value(ra_deg=10,dec_deg=20,config=x['config']),'selected':selected_vlass_observations(base64.b64decode(x['raw']),target_ra=10,target_dec=20,trigger_mjd=61041,query_started_at_utc='2026-01-02T00:00:00Z',config=x['config']),'redirects':[vlass_sia_redirect_is_allowed(x['sia'],x['config']),vlass_cutout_redirect_is_allowed(x['cutout'],x['dataset'],x['config']),vlass_storage_redirect_is_allowed(x['storage'],x['dataset'],x['config'])],'subset':vlass_soda_subset(x['cutout'],x['dataset'],x['config']),'descriptor':vlass_soda_descriptor(base64.b64decode(x['descriptor']),observation_id=x['observation'],config=x['config'])}))`,{config,raw:Buffer.from(xml).toString('base64'),sia,cutout,storage,dataset:datasetId,observation:observationId,descriptor:Buffer.from(descriptor).toString('base64')});
 assert.deepEqual({request:vlassSiaRequestValue({raDeg:10,decDeg:20,config}),selected:selectVlassObservations(Buffer.from(xml),{targetRa:10,targetDec:20,triggerMjd:61041,queryStartedAtUtc:'2026-01-02T00:00:00Z',config}),redirects:[vlassSiaRedirectAllowed(sia,config),vlassCutoutRedirectAllowed(cutout,datasetId,config),vlassStorageRedirectAllowed(storage,datasetId,config)],subset:vlassSodaSubset(cutout,datasetId,config),descriptor:vlassSodaDescriptor(Buffer.from(descriptor),{observationId,config})},expected);
 const queue=[new Response(null,{status:303,headers:{location:sia}}),new Response(xml,{status:200,headers:{'content-type':'application/x-votable+xml'}}),new Response(descriptor,{status:200,headers:{'content-type':'application/x-votable+xml'}}),new Response(null,{status:303,headers:{location:cutout}}),new Response(null,{status:303,headers:{location:storage}}),new Response(new Uint8Array([1,2,3]),{status:200,headers:{'content-type':'application/fits'}})];
 const acquisitionConfig=structuredClone(config);acquisitionConfig.providers.radio.maximum_epochs=1;const acquired=await acquireVlass({target:{ra_deg:10,dec_deg:20,trigger_mjd:58000},config:acquisitionConfig,fetch:async()=>queue.shift(),now:()=> '2026-01-02T00:00:00Z',monotonic:()=>0});assert.deepEqual(acquired.entries.map(entry=>entry.request_id),['vlass_sia_query','vlass_sia_result',`vlass_datalink_${acquired.entries[2].request_id.slice(-12)}`,`vlass_soda_${acquired.entries[2].request_id.slice(-12)}`,`vlass_data_${acquired.entries[2].request_id.slice(-12)}`,`vlass_cutout_${acquired.entries[2].request_id.slice(-12)}`]);assert.equal(queue.length,0);
});

test('multiwavelength acquisition retries once and preserves bounded raw provenance',async()=>{
 const config=JSON.parse(readFileSync(path.join(root,'resources/pipeline/config/multiwavelength.json'),'utf8')),responses=[new Response('busy',{status:503}),new Response('{"OK":true,"ULData":[]}',{status:200,headers:{'content-type':'application/json'}})],seen=[];let tick=0,time=0;
 const result=await acquireMwProvider('SWIFT_LSXPS',{target:{ra_deg:150,dec_deg:20},config,fetch:async(url,init)=>{seen.push([url.href,init.method,init.redirect]);return responses.shift();},now:()=>`2026-01-01T00:00:0${tick++}Z`,monotonic:()=>time,pause:async milliseconds=>{time+=milliseconds/1000;}});
 assert.equal(result.entry.attempt_count,2);assert.deepEqual(result.entry.transient_error_codes,['HTTP_503']);assert.equal(result.entry.body_sha256,createHash('sha256').update(result.files.get(result.entry.body_file)).digest('hex'));assert.deepEqual(seen.map(item=>item.slice(1)),[['POST','manual'],['POST','manual']]);
});

test('multiwavelength raw response independently replays to PASS',async()=>{
 const config=JSON.parse(readFileSync(path.join(root,'resources/pipeline/config/multiwavelength.json'),'utf8')),times=['2026-01-01T00:00:01Z','2026-01-01T00:00:01Z','2026-01-01T00:00:02Z'];
 const acquisition=await acquireMwProvider('SWIFT_LSXPS',{target:{ra_deg:150,dec_deg:20},config,fetch:async()=>new Response('{"OK":true,"ULData":[{"ObsID":"x","StartTime":61040,"StopTime":61040.1,"Total_UpperLimit":0.01}]}',{status:200,headers:{'content-type':'application/json'}}),now:()=>times.shift(),monotonic:()=>0});
 const packet={packet_id:'agpkt_test'},binding={packet_id:'agpkt_test',decision_attempt_id:'11111111-1111-4111-8111-111111111111',created_at_utc:'2026-01-01T00:00:00Z'},bindingBytes=Buffer.from(JSON.stringify(binding)),target={ra_deg:150,dec_deg:20,trigger_mjd:61041,trigger_jd:2461041.5,trigger_candid:'1'},request={domains:['X_RAY'],window_before_days:3,window_after_days:4};
 const artifact=await assembleMwArtifact({packet,binding,bindingBytes,target,request,config,acquisitions:[acquisition],queryStartedAt:'2026-01-01T00:00:01Z',queryCompletedAt:'2026-01-01T00:00:02Z'}),replayed=await replayMwArtifact(artifact.zipBytes,{packet,binding,bindingBytes,target,trustedConfig:config});
 assert.equal(replayed.status,'PASS');assert.deepEqual(replayed.modelPayload,artifact.modelPayload);assert.equal(replayed.investigation.records[0].measurement.state,'UPPER_LIMIT');
});

test('Babamul transport retries recorded 503 then returns exact alert IDs', async () => {
  const requests = [], delays = [];
  const client = createBabamulClient({ token: 'fixture-only', sleep: async ms => delays.push(ms), fetch: async (url, options) => {
    requests.push([url.toString(), options]);
    return requests.length === 1 ? new Response('{"message":"busy"}', { status: 503 }) : new Response('{"data":[{"objectId":"ZTFtest","candid":9007199254740993,"candidate":{"candid":9007199254740993}}]}');
  } });
  assert.deepEqual(await client.getAlerts({ is_rock: false, start_jd: 2460000.5, object_id: null }), [{ objectId: 'ZTFtest', candid: '9007199254740993', candidate: { candid: '9007199254740993' } }]);
  assert.equal(requests[0][0], 'https://babamul.caltech.edu/api/babamul/surveys/ZTF/alerts?is_rock=false&start_jd=2460000.5');
  assert.equal(requests[0][1].redirect, 'manual');
  assert.equal(requests[0][1].headers.Authorization, 'Bearer fixture-only');
  assert.deepEqual(delays, [500]);
});

test('Babamul alerts require array data in HTTP 200 responses and accept an empty array', async () => {
  for (const response of [{}, { data: null }, { data: {} }, { data: '' }, { data: 0 }, { data: false }]) {
    const client = createBabamulClient({ token: 'fixture-only', fetch: async () => new Response(JSON.stringify(response), { status: 200 }) });
    await assert.rejects(client.getAlerts({}), /Babamul alerts data must be an array/, JSON.stringify(response));
  }
  const client = createBabamulClient({ token: 'fixture-only', fetch: async () => new Response('{"data":[]}', { status: 200 }) });
  assert.deepEqual(await client.getAlerts({}), []);
});

test('Babamul transport does not turn authentication failure or cancellation into empty evidence', async () => {
  let calls = 0;
  const client = createBabamulClient({ token: 'fixture-only', baseUrl: 'https://babamul.umn.edu/api/babamul', fetch: async () => { calls++; return new Response('', { status: 401 }); } });
  await assert.rejects(client.getAlerts({}), error => error.status === 401);
  assert.equal(calls, 1);
  const controller = new AbortController();
  controller.abort();
  const aborted = createBabamulClient({ token: 'fixture-only', signal: controller.signal, fetch: async () => { throw new Error('must not fetch'); } });
  await assert.rejects(aborted.getAlerts({}), error => error.name === 'AbortError');
  assert.throws(() => createBabamulClient({ token: 'fixture-only', baseUrl: 'https://other.example' }));
});

test('Babamul falls back to Caltech after transient UMN failures and keeps using it', async () => {
  for (const failure of [502, 'network']) {
    const requests = [];
    const client = createBabamulClient({ token: 'fixture-only', baseUrl: 'https://babamul.umn.edu/api/babamul', sleep: async () => {}, fetch: async (url, options) => {
      requests.push([url.hostname, url.pathname, url.search, options.headers.Authorization]);
      if (url.hostname === 'babamul.umn.edu') {
        if (failure === 'network') throw new TypeError('fetch failed');
        return new Response('Bad Gateway', { status: failure });
      }
      return new Response('{"data":[]}');
    } });
    assert.deepEqual(await client.getAlerts({ start_jd: 2460000.5 }), []);
    assert.deepEqual(await client.getAlerts({ start_jd: 2459999.5 }), []);
    assert.deepEqual(requests.map(row => row[0]), [
      ...Array(3).fill('babamul.umn.edu'), 'babamul.caltech.edu', 'babamul.caltech.edu',
    ]);
    assert.deepEqual(requests[3].slice(1), requests[0].slice(1));
    assert.equal(requests[4][2], '?start_jd=2459999.5');
  }
});

test('Babamul reports bounded unavailability when primary and Caltech both fail', async () => {
  const hosts = [];
  const client = createBabamulClient({ token: 'fixture-only', baseUrl: 'https://babamul.umn.edu/api/babamul', sleep: async () => {}, fetch: async url => {
    hosts.push(url.hostname);
    return new Response('private provider error body', { status: 503 });
  } });
  await assert.rejects(client.getAlerts({}), { message: 'BABAMUL_UNAVAILABLE' });
  assert.deepEqual(hosts, [...Array(3).fill('babamul.umn.edu'), ...Array(3).fill('babamul.caltech.edu')]);
});

test('Babamul does not switch hosts for empty data, invalid JSON or a permanent error', async () => {
  for (const [body, status, succeeds] of [['{"data":[]}', 200, true], ['invalid JSON', 200, false], ['', 403, false], ['', 404, false]]) {
    const hosts = [];
    const client = createBabamulClient({ token: 'fixture-only', baseUrl: 'https://babamul.umn.edu/api/babamul', fetch: async url => {
      hosts.push(url.hostname);
      return new Response(body, { status });
    } });
    if (succeeds) assert.deepEqual(await client.getAlerts({}), []);
    else await assert.rejects(client.getAlerts({}));
    assert.deepEqual(hosts, ['babamul.umn.edu']);
  }
});

test('Babamul cancellation during primary retries never reaches Caltech', async () => {
  const controller = new AbortController(), hosts = [];
  const client = createBabamulClient({ token: 'fixture-only', baseUrl: 'https://babamul.umn.edu/api/babamul', signal: controller.signal, sleep: async () => controller.abort(), fetch: async url => {
    hosts.push(url.hostname);
    return new Response('', { status: 502 });
  } });
  await assert.rejects(client.getAlerts({}), error => error.name === 'AbortError');
  assert.deepEqual(hosts, ['babamul.umn.edu']);
});
function reference(program, input) {
  const managed = path.join(process.env.APPDATA ?? '', 'Astragents/runtime/python/Scripts/python.exe');
  const python = process.env.ASTRAGENTS_PARITY_PYTHON ?? (process.platform === 'win32' ? (existsSync(managed) ? managed : 'py') : 'python3');
  const result = spawnSync(python, [...(python === 'py' ? ['-3.12'] : []), '-c', program], {
    input: JSON.stringify(input), encoding: 'utf8', timeout: 10000,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONPATH: path.join(root, 'resources/pipeline/src') },
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return JSON.parse(result.stdout);
}

test('multi-epoch SSO conclusions preserve independent confirmation and ambiguity',async()=>{
 const epochs=[1,2].map(i=>({candid:String(i),midpoint_jd:2460000+i,ra_deg:150.1,dec_deg:20.1,position_uncertainty_arcsec:0.5,position_uncertainty_origin:'DERIVED'}));
 const row={canonical_identity:'mpc_number:12',number:'12',designation:'Test',object_class:'MBA',predicted_ra_deg:150.1,predicted_dec_deg:20.1,provider_uncertainty_arcsec:0.4,predicted_dra_cosdec_arcsec_per_hour:1,predicted_ddec_arcsec_per_hour:1};
 const searches=epochs.map(e=>({candid:e.candid,query_state:'COMPLETE',candidates:[row]}));
 const cases=[{epochs,searches},{epochs:epochs.slice(0,1),searches:searches.slice(0,1)},
 {epochs,searches:searches.map(s=>({...s,candidates:[]}))},
 {epochs,searches:searches.map(s=>({...s,candidates:[row,{...row,canonical_identity:'mpc_number:13',number:'13'}]}))},
 {epochs,searches:[searches[0],{...searches[1],query_state:'PARTIAL'}]},
 {epochs,searches:[searches[0],{...searches[1],candidates:[{...row,predicted_ra_deg:151.1}]}]}];
 const expected=reference(`import json,sys\nfrom astragrid_ztf.live.sso.provider import match_sso_candidates\nprint(json.dumps([match_sso_candidates(c['epochs'],c['searches']) for c in json.load(sys.stdin)]))`,cases);
 assert.deepEqual(await Promise.all(cases.map(c=>matchSsoCandidates(c.epochs,c.searches))),expected);
});

test('SkyBoT status request and normalized availability match Python',async()=>{
 const rows=[
  [{Status:'OK',Date_start:2400000,Date_end:2500000,obj_aster:1,obj_planet:2,obj_satel:3,obj_comet:4,Last_update:'2026-09-14T12:34:56Z'},'application/json; charset=utf-8',[2460001,2460002]],
  [{Status:'update in progress',Date_start:2460002,Date_end:2460003,obj_aster:0,obj_planet:0,obj_satel:0,obj_comet:0,Last_update:'2026-09-14 12:34:56+00:00'},'application/json',[2460001]],
 ];
 const expected=reference(`import json,sys\nfrom astragrid_ztf.live.sso.provider import build_skybot_status_request,parse_skybot_status\nrows=json.load(sys.stdin)\nprint(json.dumps({'request':build_skybot_status_request(),'statuses':[parse_skybot_status(json.dumps([r]).encode(),ct,epochs) for r,ct,epochs in rows]}))`,rows);
 const actual={request:buildSkybotStatusRequest(),statuses:[]};for(const [row,contentType,epochs] of rows)actual.statuses.push(await parseSkybotStatus(new TextEncoder().encode(JSON.stringify([row])),contentType,epochs));
 assert.deepEqual(actual,expected);
 const pairs=[[actual.statuses[0],actual.statuses[0]],[actual.statuses[0],actual.statuses[1]],[{available:false},actual.statuses[0]],[{available:true},actual.statuses[0]]];
 const fences=reference(`import json,sys\nfrom astragrid_ztf.live.sso.provider import _fence\nprint(json.dumps([_fence(a,b) for a,b in json.load(sys.stdin)]))`,pairs);
 assert.deepEqual(pairs.map(([before,after])=>skybotProviderFence(before,after)),fences);
});

test('SkyBoT epoch status observed Dec 2026 envelope and exact target request match Python, without negative eligibility',async()=>{
 const epoch=2461383.771412011,request=buildSkybotEpochStatusRequest(epoch),fixtures=['default','epoch'].map(name=>readFileSync(path.join(root,`resources/pipeline/tests/fixtures/skybot_status_dec2026_${name}.json`)));
 assert.equal(request.params['-ep'],'2026-12-09 06:30:49');assert(!Object.hasOwn(buildSkybotStatusRequest().params,'-ep'));
 // The generic receipt is a captured counterexample: even if the provider
 // returns this body to a target request, its reported partition is wrong.
 const rows=await Promise.all(fixtures.map(raw=>parseSkybotEpochStatus({request,statusCode:200,contentType:'application/json',raw})));
 const expected=reference(`import base64,json,sys\nfrom astragrid_ztf.live.sso.provider import build_skybot_epoch_status_request,parse_skybot_epoch_status\nx=json.load(sys.stdin); r=build_skybot_epoch_status_request(x['epoch']);print(json.dumps({'request':r,'rows':[parse_skybot_epoch_status(base64.b64decode(raw),'application/json',r,status_code=200) for raw in x['fixtures']]}))`,{epoch,fixtures:fixtures.map(raw=>raw.toString('base64'))});
 assert.deepEqual({request,rows},expected);
 assert.equal(rows[0].raw_response_sha256,'e65f72b13a2c0f002d0c3ac322ea18afa5d711ae9678e96166d31ee3ea6b1fa7');
 assert.equal(rows[1].raw_response_sha256,'8a4b46e8f523fcdb77ed47049e896ea880242e54879d7e38b77f74113bcf61a1');
 assert.deepEqual(rows.map(row=>row.epoch_covered_by_reported_period),[false,true]);assert.equal(rows[1].reported_state,'uptodate');assert.equal(rows[1].object_counts.obj_comet,0);
 for(const row of rows){assert.equal(row.negative_eligible,false);assert.equal(row.provider_snapshot_guarantee,false);assert(!Object.hasOwn(row,'available'));assert.equal(skybotProviderFence(row,row),'unavailable');}
 // Old artifact parser remains strict; it is not silently reinterpreted.
 await assert.rejects(parseSkybotStatus(fixtures[1],'application/json',[epoch]),/one-element array/);
});

test('SkyBoT epoch status invalid binding, date, unknown state and incomplete transport are rejected in both languages',async()=>{
 const epoch=2461383.771412011,request=buildSkybotEpochStatusRequest(epoch),base=JSON.parse(readFileSync(path.join(root,'resources/pipeline/tests/fixtures/skybot_status_dec2026_epoch.json'),'utf8')),
   bodies=[{...base,Date_start:'2026-02-30 12:00:00'},{...base,Date_start:'2020-02-20 24:00:00'},{...base,Date_end:'2019-01-01 00:00:00'},{...base,Status:'unknown'}, {...base,obj_aster:true},{...base,obj_comet:1.5},{...base,Last_update:'2026-10-11 14:33:11+02:00'},{...base,extra:1}];
 const cases=bodies.map(body=>({request,statusCode:200,contentType:'application/json',body}));
 cases.push({request:{...request,params:{...request.params,'-ep':'2026-12-10 00:00:00'}},statusCode:200,contentType:'application/json',body:base},{request,statusCode:204,contentType:'application/json',body:base},{request,statusCode:200,contentType:'text/html',body:base},{request,statusCode:200,contentType:'application/json',bodyTruncated:true,body:base});
 for(const {body,...options} of cases)await assert.rejects(parseSkybotEpochStatus({...options,raw:new TextEncoder().encode(JSON.stringify(body))}),/SkyBoT epoch status/);
 const outcomes=reference(`import json,sys\nfrom astragrid_ztf.live.sso.provider import parse_skybot_epoch_status\nrows=[]\nfor x in json.load(sys.stdin):\n try:\n  parse_skybot_epoch_status(json.dumps(x['body']).encode(),x['contentType'],x['request'],status_code=x['statusCode'],body_truncated=x.get('bodyTruncated',False));rows.append('accepted')\n except ValueError:\n  rows.append('rejected')\nprint(json.dumps(rows))`,cases);
 assert.deepEqual(outcomes,cases.map(()=> 'rejected'));
});

test('SkyBoT provider fence requires actual positive epoch coverage even with identical fingerprints',()=>{
 const covered={available:true,all_requested_epochs_covered:true,requested_epoch_count:1,observed_state_fingerprint:'a'.repeat(64)},noncovering={...covered,all_requested_epochs_covered:false};
 const pairs=[[covered,covered],[noncovering,noncovering],[covered,noncovering],[{...covered,requested_epoch_count:0},{...covered,requested_epoch_count:0}],[{...covered,all_requested_epochs_covered:undefined},{...covered,all_requested_epochs_covered:undefined}],[covered,{...covered,requested_epoch_count:2}]];
 const expected=['compatible','unavailable','unavailable','unavailable','unavailable','unavailable'];
 assert.deepEqual(pairs.map(([a,b])=>skybotProviderFence(a,b)),expected);
 assert.deepEqual(reference(`import json,sys\nfrom astragrid_ztf.live.sso.provider import _fence\nprint(json.dumps([_fence(a,b) for a,b in json.load(sys.stdin)]))`,pairs),expected);
});

test('SkyBoT HTTP outcomes normalize like Python before matching',()=>{
 const positive=readFileSync(path.join(root,'resources/pipeline/tests/fixtures/skybot_basic_numbered.vot')).toString('base64');
 const cases=[
  {status_code:null,content_type:null,raw:'',body_truncated:false,errors:[{type:'timeout'}]},
  {status_code:200,content_type:'text/xml',raw:'',body_truncated:true,errors:[]},
  {status_code:204,content_type:'',raw:'',body_truncated:false,errors:[]},
  {status_code:503,content_type:'text/plain',raw:'',body_truncated:false,errors:[]},
  {status_code:200,content_type:'text/plain',raw:'',body_truncated:false,errors:[]},
  {status_code:200,content_type:'application/x-votable+xml; charset=utf-8',raw:positive,body_truncated:false,errors:[]},
 ];
 const expected=reference(`import base64,json,sys\nfrom astragrid_ztf.live.sso.provider import _config,_normalize_provider_response\nout=[]\nfor c in json.load(sys.stdin): out.append(_normalize_provider_response(status_code=c['status_code'],content_type=c['content_type'],raw=base64.b64decode(c['raw']),body_truncated=c['body_truncated'],errors=c['errors'],config=_config()))\nprint(json.dumps(out))`,cases);
 const actual=cases.map(c=>normalizeSkybotResponse({statusCode:c.status_code,contentType:c.content_type??'',raw:Buffer.from(c.raw,'base64'),bodyTruncated:c.body_truncated,errors:c.errors}));
 assert.deepEqual(actual,expected);
});

test('SkyBoT transport pins the endpoint and captures only bounded response bytes',async()=>{
 const request=buildSkybotStatusRequest(),seen=[];
 const fetch=async(url,init)=>{seen.push({url:url.href,method:init.method,redirect:init.redirect,accept:init.headers.Accept});return new Response(new Uint8Array(65537).fill(65),{status:200,headers:{'content-type':'application/json'}});};
 const response=await fetchSkybotRequest(request,{fetch});
 assert.equal(response.body.length,65537);assert.equal(response.body_truncated,true);assert.deepEqual(seen,[{url:'https://ssp.imcce.fr/webservices/skybot/api/status.php?-mime=json&-project=sbot2&-from=Astragents',method:'GET',redirect:'manual',accept:'application/json'}]);
 await assert.rejects(()=>fetchSkybotRequest({...request,origin:'https://example.com'},{fetch}),/not pinned/);
 await assert.rejects(()=>fetchSkybotRequest(request,{fetch:async()=>new Response(null,{status:302})}),/redirect rejected/);
});

test('SSO retry ledger preserves terminal response and normalization like Python',async()=>{
 const epoch={candid:'1',coordinate_frame:'ztf_j2000',midpoint_jd:2460000.000173611,ra_deg:150,dec_deg:20,jd_start:2460000,exposure_seconds:30,time_scale:'UTC',time_scale_source:'fixture'};
 const request=buildSkybotRequest(epoch,{radiusArcsec:122.5}),attemptId='11111111-1111-4111-8111-111111111111';
 const expected=reference(`import json,sys,tempfile\nfrom pathlib import Path\nfrom astragrid_ztf.live.sso.artifact import _acquire_logical_request\nfrom astragrid_ztf.live.sso.provider import build_skybot_request\ndata=json.load(sys.stdin);req=build_skybot_request(data['epoch'],radius_arcsec=122.5);responses=[{'status_code':503,'content_type':'text/plain','body':b'retry','body_truncated':False},{'status_code':204,'content_type':'','body':b'','body_truncated':False}]\nwith tempfile.TemporaryDirectory() as d:\n root=Path(d);logical=root/'epochs'/'001_1';logical.mkdir(parents=True);attempts,normalized=_acquire_logical_request(root=root,logical_dir=logical,request=req,request_order=2,attempt_id=data['attempt_id'],kind='cone',requested_epochs=[],fetch=lambda _:responses.pop(0),cancelled=lambda:False)\nfor item in attempts['attempts']: item.pop('started_at_utc');item.pop('completed_at_utc');item.pop('latency_milliseconds')\nprint(json.dumps({'request':{**req,'attempt_id':data['attempt_id'],'request_order':2,'logical_request':'epoch:1'},'attempts':attempts,'normalized':normalized}))`,{epoch,attempt_id:attemptId});
 const responses=[{status_code:503,content_type:'text/plain',body:new TextEncoder().encode('retry'),body_truncated:false},{status_code:204,content_type:'',body:new Uint8Array(),body_truncated:false}];let clock=0;
 const actual=await acquireSsoLogicalRequest({request,requestOrder:2,attemptId,logicalPath:'epochs/001_1',fetch:async()=>responses.shift(),now:()=>new Date(0).toISOString(),monotonic:()=>clock,sleep:async milliseconds=>{clock+=milliseconds/1000;}});
 for(const item of actual.attemptsArtifact.attempts){delete item.started_at_utc;delete item.completed_at_utc;delete item.latency_milliseconds;}
 assert.deepEqual({request:actual.requestArtifact,attempts:actual.attemptsArtifact,normalized:actual.normalized},expected);
 assert.deepEqual([...actual.files.keys()],['epochs/001_1/responses/attempt_001.bin','epochs/001_1/responses/attempt_002.bin']);
});

test('SSO retry backoff obeys pipeline cancellation',async()=>{
 const controller=new AbortController(),request=buildSkybotStatusRequest();let calls=0;
 await assert.rejects(()=>acquireSsoLogicalRequest({request,requestOrder:1,attemptId:'22222222-2222-4222-8222-222222222222',logicalPath:'status/before',kind:'status',fetch:async()=>{calls++;return {status_code:503,content_type:'',body:new Uint8Array(),body_truncated:false};},signal:controller.signal,sleep:async()=>{controller.abort(new DOMException('stopped','AbortError'));controller.signal.throwIfAborted();}}),error=>error?.name==='AbortError');
 assert.equal(calls,1);
});

test('SSO query planning preserves trigger-first temporal leverage without a count cap',()=>{
 const base={association_epoch_eligible:true,time_state:'midpoint_available',time_source:'full_alert_candidate',exposure_seconds:30,coordinate_frame:'ztf_j2000',ztf_candidate_schema_version:'4.02',ra_deg:150,dec_deg:20};
 const epochs=[{...base,candid:'10',jd_start:2460000,midpoint_jd:2460000+15/86400},{...base,candid:'2',jd_start:2460010,midpoint_jd:2460010+15/86400},{...base,candid:'3',jd_start:2459990,midpoint_jd:2459990+15/86400},{...base,candid:'4',jd_start:2460001,midpoint_jd:2460001,coordinate_frame:'unknown'},{...base,candid:'5',association_epoch_eligible:false,jd_start:2460002,midpoint_jd:2460002+15/86400}];
 const expected=reference(`import json,sys\nfrom astragrid_ztf.live.sso.artifact import _query_plan,_required_query_set\nfrom astragrid_ztf.live.sso.provider import _config\ndata=json.load(sys.stdin);plan=_query_plan({'epochs':data['epochs']},'10',_config());print(json.dumps({'plan':plan,'required':_required_query_set(plan['planned'])}))`,{epochs});
 const plan=planSsoQueries({epochs},'10');assert.deepEqual({plan,required:requiredSsoQuerySet(plan.planned)},expected);assert.deepEqual(plan.planned.map(epoch=>epoch.candid),['10','3','2']);
});

test('SSO adaptive acquisition reaches the same scientific stop decision as Python',async()=>{
 const body=readFileSync(path.join(root,'resources/pipeline/tests/fixtures/skybot_basic_numbered.vot')),base={association_epoch_eligible:true,time_state:'midpoint_available',time_source:'full_alert_candidate',exposure_seconds:30,coordinate_frame:'ztf_j2000',ztf_candidate_schema_version:'4.02',ra_deg:150,dec_deg:20,position_uncertainty_arcsec:.5,position_uncertainty_origin:'DERIVED'};
 const epochs=[{...base,candid:'1',jd_start:2460000,midpoint_jd:2460000+15/86400},{...base,candid:'2',jd_start:2460001,midpoint_jd:2460001+15/86400},{...base,candid:'3',jd_start:2460002,midpoint_jd:2460002+15/86400}],attemptId='33333333-3333-4333-8333-333333333333';
 const alert={candid:'1',candidate:{ssnamenr:'12345',sso_context:{state:'VALID',limitation_codes:[]}}},expected=reference(`import json,sys,tempfile\nfrom pathlib import Path\nfrom astragrid_ztf.live.sso.artifact import _query_plan,_source_manifest_sha256,_trigger_identity_corroboration_for_candid\nfrom astragrid_ztf.live.sso.investigation import _acquire,_summary\nfrom astragrid_ztf.live.sso.provider import _config\ndata=json.load(sys.stdin);config=_config();index={'epochs':data['epochs'],'counts':{'eligible_epoch_count':3}};plan=_query_plan(index,'1',config);body=bytes.fromhex(data['body']);binding={'decision_attempt_id':data['attempt_id'],'trigger_candid':'1'};packet={'packet_id':'agpkt_1111111111111111','files':['observations/epoch_001/alert.json']}\nwith tempfile.TemporaryDirectory() as d:\n root=Path(d);p=root/'observations'/'epoch_001';p.mkdir(parents=True);(p/'alert.json').write_text(json.dumps(data['alert']),encoding='utf-8');out=_acquire(staging=root/'sso',attempt_id=data['attempt_id'],plan=plan,fetch=lambda _:{'status_code':200,'content_type':'text/xml','body':body,'body_truncated':False},cancelled=lambda:False,config=config);corroboration=_trigger_identity_corroboration_for_candid(root=root,packet=packet,trigger_candid='1',matcher=out['matcher'])\nm=out['matcher'];print(json.dumps({'selected':[str(x['candid']) for x in out['selected']],'records':[{k:r[k] for k in ('request_order','candid','query_state','response_completeness','candidate_count')} for r in out['records']],'provider_fence':out['provider_fence'],'required_hash':out['required_hash'],'selection':out['selection'],'matcher':{k:m[k] for k in ('conclusion','diagnostic_conclusion','compatible_identity_count','identities_evaluated','search_scope_complete')},'summary':_summary(binding=binding,packet=packet,index=index,plan=plan,acquisition=out),'source_manifest_sha256':_source_manifest_sha256(),'corroboration':corroboration}))`,{epochs,attempt_id:attemptId,body:body.toString('hex'),alert});
 const index={epochs,counts:{eligible_epoch_count:3},observation_evidence_cutoff_jd:2460003},binding={decision_attempt_id:attemptId,trigger_candid:'1',created_at_utc:'2026-09-14T00:00:00Z'},packet={packet_id:'agpkt_1111111111111111',files:['observations/epoch_001/alert.json']},packetFiles=new Map([['observations/epoch_001/alert.json',new TextEncoder().encode(JSON.stringify(alert))]]),plan=planSsoQueries(index,'1'),actual=await acquireSsoEvidence({plan,attemptId,fetch:async()=>({status_code:200,content_type:'text/xml',body:new Uint8Array(body),body_truncated:false}),pause:async()=>{}}),m=actual.matcher,summary=buildSsoSummary(binding,packet,index,plan,actual),bindingBytes=new TextEncoder().encode(JSON.stringify(binding,null,2)+'\n'),assembled=await assembleSsoArtifact({acquisition:actual,binding,bindingBytes,packet,index,basePacketSha256:'0'.repeat(64),associationEpochIndexSha256:'1'.repeat(64),queryStartedAt:'2026-09-14T00:00:01Z',queryCompletedAt:'2026-09-14T00:00:02Z'});
 assert.equal(actual.records.length,2);assert.ok(actual.files.has('matcher_report.json'));
 const replayContext={binding,packet,packetFiles,basePacketSha256:'0'.repeat(64),associationEpochIndexSha256:'1'.repeat(64)},replayed=await replaySsoZip(assembled.zipBytes,index,'1',attemptId,replayContext),verification=await verifySsoZip(assembled.zipBytes,index,'1',attemptId,replayContext);assert.deepEqual(replayed.matcher,actual.matcher);assert.deepEqual(replayed.summary,summary);assert.match(assembled.artifactSha256,/^[a-f0-9]{64}$/);assert.deepEqual(replayed.triggerIdentityCorroboration,expected.corroboration);assert.equal(verification.status,'PASS');assert.equal(verification.artifact_sha256,assembled.artifactSha256);assert.deepEqual(verification.trigger_identity_corroboration,expected.corroboration);
 assert.deepEqual({selected:actual.selected.map(x=>String(x.candid)),records:actual.records.map(r=>Object.fromEntries(['request_order','candid','query_state','response_completeness','candidate_count'].map(k=>[k,r[k]]))),provider_fence:actual.provider_fence,required_hash:actual.required_hash,selection:actual.selection,matcher:Object.fromEntries(['conclusion','diagnostic_conclusion','compatible_identity_count','identities_evaluated','search_scope_complete'].map(k=>[k,m[k]])),summary,source_manifest_sha256:assembled.manifest.source_manifest_sha256,corroboration:replayed.triggerIdentityCorroboration},expected);
 const forgedPayload=new Map(assembled.files);forgedPayload.delete('manifest.json');forgedPayload.delete('SHA256SUMS');const forgedPath='epochs/001_1/normalized_candidates.json',forged=JSON.parse(new TextDecoder().decode(forgedPayload.get(forgedPath)));forged.candidates=[];forged.row_count=0;forgedPayload.set(forgedPath,new TextEncoder().encode(JSON.stringify(forged,null,2)+'\n'));const forgedManifest={...assembled.manifest};delete forgedManifest.files;
 const forgedArtifact=await finalizeSsoArtifact(forgedPayload,forgedManifest);await assert.rejects(()=>replaySsoEvidence(forgedArtifact.files,index,'1',attemptId,replayContext),/NORMALIZED_MISMATCH/);
 const falseKnowledge=new Map(assembled.files);falseKnowledge.delete('manifest.json');falseKnowledge.delete('SHA256SUMS');const knowledge=JSON.parse(new TextDecoder().decode(falseKnowledge.get('knowledge_boundary.json')));knowledge.observation_evidence_cutoff_jd++;falseKnowledge.set('knowledge_boundary.json',new TextEncoder().encode(JSON.stringify(knowledge,null,2)+'\n'));const rehashedKnowledge=await finalizeSsoArtifact(falseKnowledge,forgedManifest);await assert.rejects(()=>replaySsoEvidence(rehashedKnowledge.files,index,'1',attemptId,replayContext),/KNOWLEDGE_BOUNDARY_MISMATCH/);
});

test('SSO artifact registry binds every payload and detects byte tampering',async()=>{
 const payload=new Map([['summary.json',new TextEncoder().encode('{"ok":true}\n')],['epochs/001_1/responses/attempt_001.bin',new Uint8Array([0,1,2,255])]]),manifestBase={schema_version:'fixture'};
 const expected=reference(`import base64,hashlib,json,sys\ndata=json.load(sys.stdin);out=[]\nfor path,value in sorted(data.items()):\n raw=base64.b64decode(value);out.append({'path':path,'media_type':'application/json' if path.endswith('.json') else 'application/octet-stream' if path.endswith('.bin') else 'text/plain','bytes':len(raw),'sha256':hashlib.sha256(raw).hexdigest()})\nprint(json.dumps(out))`,Object.fromEntries([...payload].map(([path,bytes])=>[path,Buffer.from(bytes).toString('base64')])));
 const built=await finalizeSsoArtifact(payload,manifestBase);assert.deepEqual(built.manifest.files,expected);assert.deepEqual(await verifySsoArtifactRegistry(built.files),built.manifest);
 const tampered=new Map([...built.files].map(([path,bytes])=>[path,bytes.slice()]));tampered.get('epochs/001_1/responses/attempt_001.bin')[0]^=255;await assert.rejects(()=>verifySsoArtifactRegistry(tampered),/CHECKSUM_MISMATCH/);
});

test('bounded JS ZIP exchanges SSO files with Python without changing payload bytes',async()=>{
 const payload=new Map([['manifest.json',new TextEncoder().encode('{"schema":"x"}\n')],['epochs/001_1/responses/attempt_001.bin',new Uint8Array([0,1,2,255])]]),zip=writeStoredZip(payload);
 const pythonRead=reference(`import base64,io,json,sys,zipfile\nraw=base64.b64decode(json.load(sys.stdin));z=zipfile.ZipFile(io.BytesIO(raw));print(json.dumps({n:base64.b64encode(z.read(n)).decode() for n in z.namelist()}))`,Buffer.from(zip).toString('base64'));assert.deepEqual(pythonRead,Object.fromEntries([...payload].sort(([a],[b])=>a.localeCompare(b)).map(([name,bytes])=>[name,Buffer.from(bytes).toString('base64')])));
 const pythonZip=reference(`import base64,io,json,sys,zipfile\ndata=json.load(sys.stdin);out=io.BytesIO()\nwith zipfile.ZipFile(out,'w',compression=zipfile.ZIP_DEFLATED) as z:\n for name,value in data.items(): z.writestr(name,base64.b64decode(value))\nprint(json.dumps(base64.b64encode(out.getvalue()).decode()))`,pythonRead),decoded=await readBoundedZip(new Uint8Array(Buffer.from(pythonZip,'base64')),{maxEntries:10,maxBytes:1024});assert.deepEqual(Object.fromEntries([...decoded].map(([name,bytes])=>[name,Buffer.from(bytes).toString('base64')])),pythonRead);
 const corrupt=zip.slice(),view=new DataView(corrupt.buffer),dataOffset=30+view.getUint16(26,true)+view.getUint16(28,true);corrupt[dataOffset]^=255;await assert.rejects(()=>readBoundedZip(corrupt,{maxEntries:10,maxBytes:1024}),/INTEGRITY_FAILED/);
});

test('bounded JS ZIP reader stops compressed output at entry and archive limits',async()=>{
 const payload={small:Buffer.from('x'.repeat(900)).toString('base64'),bomb:Buffer.from('A'.repeat(1024*1024)).toString('base64')},encoded=reference(`import base64,io,json,sys,zipfile\ndata=json.load(sys.stdin);out=io.BytesIO()\nwith zipfile.ZipFile(out,'w',compression=zipfile.ZIP_DEFLATED) as z:\n for name,value in data.items(): z.writestr(name,base64.b64decode(value))\nprint(json.dumps(base64.b64encode(out.getvalue()).decode()))`,payload),zip=new Uint8Array(Buffer.from(encoded,'base64')),view=new DataView(zip.buffer,zip.byteOffset,zip.byteLength),centralOffset=view.getUint32(zip.length-22+16,true),firstLength=46+view.getUint16(centralOffset+28,true)+view.getUint16(centralOffset+30,true)+view.getUint16(centralOffset+32,true);view.setUint32(centralOffset+firstLength+24,1,true);
 await assert.rejects(()=>readBoundedZip(zip,{maxEntries:2,maxBytes:1024,maxEntryBytes:1024}),/ZIP_TOTAL_BOUND_EXCEEDED/);
 await assert.rejects(()=>readBoundedZip(zip,{maxEntries:2,maxBytes:2*1024*1024,maxEntryBytes:1024}),/ZIP_ENTRY_UNSUPPORTED/);
});

test('SSO display projects verified sky positions onto the same cutout location as Astropy',async()=>{
 const header={CTYPE1:'RA---TAN',CTYPE2:'DEC--TAN',CUNIT1:'deg',CUNIT2:'deg',CRPIX1:32,CRPIX2:24,CRVAL1:150,CRVAL2:20,CD1_1:-0.0002,CD1_2:0.0001,CD2_1:0.00008,CD2_2:0.0003},fits=encodeSanitizedFits({width:63,height:47,pixels:new Float32Array(63*47),header},{epoch:'epoch_001',plane:'difference',preserveCelestialWcs:true}),alert={candid:'1'},packet={files:['observations/epoch_001/alert.json','observations/epoch_001/difference.fits']},matcher={identities:[{canonical_identity:'mpc_number:12345',designations:['Test'],epochs:[{candid:'1',measured_ra_deg:150,measured_dec_deg:20,predicted_ra_deg:150.0001,predicted_dec_deg:20.00005,radial_residual_arcsec:.4,measurement_uncertainty_arcsec:.5,provider_uncertainty_arcsec:.4,epoch_compatible:true}]}]},packetFiles=new Map([['observations/epoch_001/alert.json',new TextEncoder().encode(JSON.stringify(alert))],['observations/epoch_001/difference.fits',fits]]);
 const expected=reference(`import base64,json,sys,tempfile\nfrom pathlib import Path\nfrom astragrid_ztf.live.sso.display import build_sso_display_overlay\ndata=json.load(sys.stdin)\nwith tempfile.TemporaryDirectory() as d:\n root=Path(d);p=root/'observations'/'epoch_001';p.mkdir(parents=True);(p/'alert.json').write_text(json.dumps(data['alert']),encoding='utf-8');(p/'difference.fits').write_bytes(base64.b64decode(data['fits']));print(json.dumps(build_sso_display_overlay(root,data['matcher'])))`,{alert,fits:Buffer.from(fits).toString('base64'),matcher}),actual=await buildSsoDisplayOverlay(packetFiles,packet,matcher);assert.equal(actual.coordinate_owner,'javascript_tan_wcs');
 const left=actual.epochs[0].markers[0],right=expected.epochs[0].markers[0];for(const key of ['x_fraction','y_fraction','radial_residual_arcsec','uncertainty_arcsec','uncertainty_major_fraction','uncertainty_minor_fraction'])assert.ok(Math.abs(left[key]-right[key])<1e-9,`${key}: ${left[key]} != ${right[key]}`);assert.ok(Math.abs(((left.uncertainty_angle_degrees-right.uncertainty_angle_degrees+90)%180+180)%180-90)<1e-6,`${left.uncertainty_angle_degrees} != ${right.uncertainty_angle_degrees}`);assert.deepEqual({...actual,coordinate_owner:expected.coordinate_owner,epochs:actual.epochs.map(epoch=>({...epoch,markers:epoch.markers.map(marker=>({...marker,...Object.fromEntries(['x_fraction','y_fraction','radial_residual_arcsec','uncertainty_arcsec','uncertainty_major_fraction','uncertainty_minor_fraction','uncertainty_angle_degrees'].map(key=>[key,right[key]]))}))}))},expected);
});

test('SkyBoT positive VOTable fixtures retain identities and evidence like Python',()=>{
 const cases=['skybot_basic_numbered.vot','skybot_basic_unnumbered.vot'].map(name=>readFileSync(path.join(root,'resources/pipeline/tests/fixtures',name),'utf8'));
 const expected=reference(`import json,sys\nfrom astragrid_ztf.live.sso.provider import parse_skybot_votable\nprint(json.dumps([parse_skybot_votable(text.encode()) for text in json.load(sys.stdin)]))`,cases);
 assert.deepEqual(cases.map(text=>parseSkybotVotable(new TextEncoder().encode(text))),expected);
 assert.throws(()=>parseSkybotVotable(new TextEncoder().encode(cases[0].replace('unit="arcsec"','unit="deg"'))),/unit is invalid/);
 assert.throws(()=>parseSkybotVotable(new TextEncoder().encode('<!DOCTYPE x [<!ENTITY foo "bar">]><VOTABLE/>')),/declarations/);
});

test('SkyBoT complete-empty evidence is accepted only when bound to the issued request',()=>{
 const text=readFileSync(path.join(root,'resources/pipeline/examples/skybot_complete_empty.vot'),'utf8');
 const epoch={candid:'1',coordinate_frame:'ztf_j2000',midpoint_jd:2460000.000173611,ra_deg:150,dec_deg:20};
 const request=buildSkybotRequest(epoch,{radiusArcsec:122.5});
 const cases=[text,text.replace('150.0+20.0,rs=122.5','150.1+20.0,rs=122.5'),text.replace('12:00:15.00','12:00:16.00')];
 const expected=reference(`import json,sys\nfrom astragrid_ztf.live.sso.provider import _config,_normalize_provider_response,build_skybot_request,parse_skybot_votable\ndata=json.load(sys.stdin);epoch=data['epoch'];req=build_skybot_request(epoch,radius_arcsec=122.5);out=[]\nfor text in data['cases']:\n try: out.append(parse_skybot_votable(text.encode(),request=req))\n except ValueError as e: out.append(str(e))\ntry: parse_skybot_votable(data['cases'][0].encode())\nexcept ValueError as e: out.append(str(e))\nout.append(_normalize_provider_response(status_code=200,content_type='text/xml',raw=data['cases'][0].encode(),body_truncated=False,errors=[],config=_config(),request=req))\nprint(json.dumps(out))`,{epoch,cases});
 const actual=cases.map(value=>{try{return parseSkybotVotable(new TextEncoder().encode(value),{request});}catch(error){return error.message;}});
 try{parseSkybotVotable(new TextEncoder().encode(text));}catch(error){actual.push(error.message);}
 actual.push(normalizeSkybotResponse({statusCode:200,contentType:'text/xml',raw:new TextEncoder().encode(text),request}));
 assert.deepEqual(actual,expected);
});

test('SkyBoT request binding matches Python for coordinates, epochs and rejection',()=>{
 const base={coordinate_frame:'ztf_j2000',candid:'9007199254740993',midpoint_jd:2460000.123456789,ra_deg:150.1234567890123,dec_deg:-20.5,jd_start:2460000,exposure_seconds:30};
 const cases=[base,{...base,ra_deg:360},{...base,dec_deg:91},{...base,midpoint_jd:2400000},{...base,coordinate_frame:'icrs'},{...base,ra_deg:0,dec_deg:90}];
 const expected=reference(`import json,sys\nfrom astragrid_ztf.live.sso.provider import build_skybot_request\nout=[]\nfor epoch in json.load(sys.stdin):\n try: out.append(build_skybot_request(epoch))\n except ValueError as e: out.append(str(e))\nprint(json.dumps(out))`,cases);
 assert.deepEqual(cases.map(epoch=>{try{return buildSkybotRequest(epoch);}catch(e){return e.message;}}),expected);
});

test('native fit SVD uses NumPy rank and pseudoinverse cutoffs',()=>{
 const cases=[[[1,0],[1,1],[1,2]],[[1,1],[2,2],[3,3]],[[1,0],[0,1e-16]],[[1,0],[0,1e-12]]];
 const expected=reference(`import json,sys,numpy as np\nout=[]\nfor rows in json.load(sys.stdin):\n a=np.array(rows,dtype=float);b=np.arange(len(rows),dtype=float)\n x,_,rank,_=np.linalg.lstsq(a,b,rcond=None)\n out.append({'coefficients':x.tolist(),'rank':int(rank),'inverse':np.linalg.pinv(a).tolist()})\nprint(json.dumps(out))`,cases);
 cases.forEach((rows,index)=>{
  const result=nativeLeastSquares(rows,rows.map((_,i)=>i));assert.equal(result.rank,expected[index].rank);
  const values=[...result.coefficients,...nativePseudoInverse(rows).flat()],targets=[...expected[index].coefficients,...expected[index].inverse.flat()];
  values.forEach((value,i)=>assert.ok(Math.abs(value-targets[i])<=1e-12*Math.max(1,Math.abs(targets[i]))));
 });
});

test('acquisition composes windows, eligibility and source capture without losing scanned replies',async()=>{
 const alert=(id,jd)=>({objectId:'ZTFtest',candid:id,candidate:{candid:id,jd,magpsf:20,sigmapsf:0.1,isdiffpos:true,nbad:0,mindtoedge:20}});
 const responses=[[],[alert('9007199254740993',99.92),alert('9007199254740994',99.92),alert('9007199254740995',99.93)]];
 const requests=[];
 const result=await acquireTrigger({getAlerts:async params=>{requests.push(params);return responses[requests.length-1];}},{now:100,excludedTriggerCandids:['9007199254740995']});
 assert.equal(result.alert.candid,'9007199254740994');
 assert.deepEqual(result.scanWindows.map(x=>x.alerts),responses);
 assert.equal(requests.length,2);
 assert.equal(requests[0].start_jd,99.95);
 assert.equal(requests[1].end_jd,99.95);
 const cancelled=new AbortController();cancelled.abort();
 await assert.rejects(acquireTrigger({getAlerts:()=>{throw new Error('must not query');}},{signal:cancelled.signal}),e=>e.name==='AbortError');
});

test('acquisition searches up to seven days newest first and stops when an eligible alert is found',async()=>{
 for(const age of [2.5,6.5,7.5]){
  const now=100,jd=now-age,candid='9007199254740993';
  const alert={objectId:'ZTFtest',candid,candidate:{candid,jd,magpsf:20,sigmapsf:0.1,isdiffpos:true,nbad:0,mindtoedge:20}};
  const requests=[];
  const provider={getAlerts:async params=>{requests.push(params);return params.start_jd<=jd&&jd<=params.end_jd?[alert]:[];}};
  if(age<=7){
   const result=await acquireTrigger(provider,{now,lookbackDays:7});
   assert.equal(result.alert,alert);
   assert.equal(result.scanWindows.length,requests.length);
   assert.ok(result.queryStart<=jd&&jd<=result.queryEnd);
   assert.equal(requests.at(-1).start_jd,result.queryStart);
   assert.equal(requests.at(-1).end_jd,result.queryEnd);
  }else{
   await assert.rejects(acquireTrigger(provider,{now,lookbackDays:7}),/NO_ELIGIBLE_CANDIDATE/);
   assert.equal(requests.at(-1).start_jd,now-7);
  }
  assert.equal(requests[0].end_jd,now);
  for(const [index,request] of requests.entries()){
   assert.ok(request.start_jd>=now-7&&request.start_jd<request.end_jd);
   if(index>0)assert.equal(request.end_jd,requests[index-1].start_jd);
  }
 }
});

test('packet content hash requires valid member bytes and preserves registry line endings',async()=>{
 const files=new Map([['x',new TextEncoder().encode('payload')]]);
 const manifest=await buildSha256Sums(files);
 files.set('SHA256SUMS',new TextEncoder().encode(manifest));
 assert.deepEqual(await verifyPacketMembers(files),{valid:true,checked:1,errors:[]});
 const lf=await packetContentHash(files);
 files.set('SHA256SUMS',new TextEncoder().encode(manifest.replaceAll('\n','\r\n')));
 assert.notEqual(await packetContentHash(files),lf);
 files.set('x',new TextEncoder().encode('changed'));
 await assert.rejects(packetContentHash(files),/integrity/);
 files.set('SHA256SUMS',new TextEncoder().encode('bad  ../outside\nmalformed\n'));
 const rejected=await verifyPacketMembers(files);
 assert.deepEqual(rejected.errors.map(x=>x.error),['unsafe_path','malformed_checksum_line','unexpected_file']);
});

test('opaque packet identity matches Python fixed decimal representation',async()=>{
 const cases=[2461296.9697569,1.234567885,1.234567895,-1e-12,0.000000005];
 const expected=reference(`import json,sys\nfrom astragrid_ztf.util import opaque_packet_id\nprint(json.dumps([opaque_packet_id('fixture-secret','ZTFtest',x,'9007199254740993') for x in json.load(sys.stdin)]))`,cases);
 assert.deepEqual(await Promise.all(cases.map(x=>opaquePacketId('fixture-secret','ZTFtest',x,'9007199254740993'))),expected);
 const files=new Map([['b.txt',new TextEncoder().encode('b')],['a.txt',new TextEncoder().encode('a')],['SHA256SUMS',new Uint8Array()]]);
 const sums=reference(`import json,sys,hashlib\njson.load(sys.stdin)\nprint(json.dumps(''.join(hashlib.sha256(x.encode()).hexdigest()+'  '+x+'.txt\\n' for x in ['a','b'])))`,null);
 assert.equal(await buildSha256Sums(files),sums);
});

test('manifest sorting follows Python path components, not slash string order',async()=>{
 const names=['a.txt','a/z.txt','a/SHA256SUMS','z.txt','a/a.txt'];
 const expected=reference(`import json,sys,hashlib\nfrom pathlib import PurePosixPath\nnames=json.load(sys.stdin)\nprint(json.dumps(''.join(hashlib.sha256(b'x').hexdigest()+'  '+str(p)+'\\n' for p in sorted(map(PurePosixPath,names)) if p.name!='SHA256SUMS')))`,names);
 assert.equal(await buildSha256Sums(new Map(names.map(name=>[name,new TextEncoder().encode('x')]))),expected);
});

test('cutout sampling matches Python rounding and always retains the trigger',()=>{
 const cases=[];for(const length of [1,2,6,12,30])for(const maximum of [1,2,5,12])cases.push({items:Array.from({length},(_,i)=>i),maximum});
 const expected=reference(`import json,sys\nfrom astragrid_ztf.util import select_evenly\nprint(json.dumps([select_evenly(c['items'],c['maximum']) for c in json.load(sys.stdin)]))`,cases);
 assert.deepEqual(cases.map(c=>selectEvenly(c.items,c.maximum)),expected);
 const alerts=Array.from({length:20},(_,i)=>({candid:String(9007199254740993n+BigInt(i)),candidate:{jd:100+i}}));
 const selected=selectCutoutEpochs(alerts,{triggerCandid:alerts[10].candid,maxCutoutEpochs:3});
 assert.deepEqual(selected.chosen.map(a=>a.candidate.jd),[100,109,110]);
 assert.deepEqual(selected.roles[alerts[10].candid],['TIMELINE_SAMPLE','TRIGGER']);
 assert.deepEqual(selectCutoutEpochs(alerts,{triggerCandid:alerts[10].candid,maxCutoutEpochs:1}).chosen,[alerts[10]]);
 assert.throws(()=>selectCutoutEpochs(alerts,{triggerCandid:'1'}),/TRIGGER_CANDID_NOT_FOUND/);
 assert.throws(()=>selectCutoutEpochs(alerts,{triggerCandid:alerts[10].candid,snapshotJd:109}),/TRIGGER_JD_MISMATCH/);
});

test('photometry deduplication matches Python decimal rounding and missing normalization',()=>{
 const cases=[[],[{jd:100,band:'r',magpsf:'null'},{jd:100,band:'r',magpsf:null}],
 [{jd:100,band:'r',psfFlux:1},{jd:100,band:'r',psfFlux:-1},{jd:100,band:'r',diffmaglim:21}],
 [1.2345678905,1.2345678915,2460000.123456789,2460000.1234567895,0.0000000005,-0.0000000005].flatMap(jd=>[{jd,band:'r'},{time:jd,jd,band:'r'}])];
 const expected=reference(`import json,sys\nfrom astragrid_ztf.timeline import dedupe_photometry_rows\nprint(json.dumps([dedupe_photometry_rows(rows) for rows in json.load(sys.stdin)]))`,cases);
 assert.deepEqual(cases.map(dedupePhotometryRows),expected);
});

test('photometry nonfinite numeric values do not collapse into missing values',()=>{
 const rows=[{jd:100,band:'r',psfFlux:Infinity},{jd:100,band:'r',psfFlux:null},{jd:100,band:'r',psfFlux:-Infinity}];
 // JSON cannot transport infinity; construct identical numeric values inside
 // the Python oracle, then compare retained-row count rather than lossy JSON.
 const expected=reference(`import json,sys\nfrom astragrid_ztf.timeline import dedupe_photometry_rows\njson.load(sys.stdin)\nprint(json.dumps(len(dedupe_photometry_rows([{'jd':100,'band':'r','psfFlux':x} for x in [float('inf'),None,float('-inf')]]))))`,null);
 assert.equal(dedupePhotometryRows(rows).length,expected);
});

test('physical detection merging preserves distinct and ambiguous events like Python',()=>{
 const a={candid:'11',jd:100,band:'r',isdiffpos:true,magpsf:20,sigmapsf:0.1};
 const cases=[[],[a,a],[a,{...a,candid:null,magpsf:21}],[a,{...a,candid:'12'}],[a,{...a,candid:'12'},{...a,candid:null}],[a,{...a,jd:100.01,candid:null}]];
 const expected=reference(`import json,sys\nfrom astragrid_ztf.timeline import canonicalize_detection_rows\nprint(json.dumps([canonicalize_detection_rows(rows) for rows in json.load(sys.stdin)]))`,cases);
 assert.deepEqual(cases.map(canonicalizeDetectionRows),expected);
});

test('complete epoch metric row matches Python with embedded context and missing values',()=>{
  const cases=[{candid:'9007199254740993',candidate:{}},{candid:'12',candidate:{jd:100,ra:11,dec:21,fid:1,isdiffpos:'t',sigmapsf:0.1,ranr:11,decnr:21,distpsnr2:3,ssnamenr:'Ceres',ssdistnr:2}}];
  const expected=reference(`import json,sys\nfrom astragrid_ztf.measurements import epoch_metric_row\nout=[]\nfor alert in json.load(sys.stdin):\n row=epoch_metric_row(alert,epoch_id='epoch_001',first_ra_deg=10,first_dec_deg=0,render_metrics={'dipole_score':0.2})\n if row['candid'] is not None: row['candid']=str(row['candid'])\n out.append(row)\nprint(json.dumps(out))`,cases);
  assert.deepEqual(cases.map(alert=>epochMetricRow(alert,{epochId:'epoch_001',firstRaDeg:10,firstDecDeg:0,renderMetrics:{dipole_score:0.2}})),expected);
});

test('embedded SSO context matches Python without treating missing data as a negative match', () => {
  const cases=[];
  for(const designation of [null,'null','-999','  Ceres  ',123]) for(const distance of [null,-999,-1,0,30,30.000001,'bad'])cases.push([designation,distance,16.5]);
  const expected=reference(`import json,sys\nfrom astragrid_ztf.ztf_context import normalize_sso_context\nprint(json.dumps([normalize_sso_context(*row) for row in json.load(sys.stdin)]))`,cases);
  assert.deepEqual(cases.map(row=>normalizeSsoContext(...row)),expected);
});

test('derived alert covariance preserves uncertainty provenance and Python values', () => {
  const cases=[{}, {fwhm:2,snr:10},{aimage:1,bimage:2,snr:10,chipsf:4},{aimage:2,bimage:1,sigmapsf:0.1,chipsf:0.5},{fwhm:0,snr:10},{fwhm:2,snr:0},{fwhm:2,psfFlux:-10,psfFluxErr:2}];
  const expected=reference(`import json,sys\nfrom astragrid_ztf.measurements import derive_alert_position_covariance\nprint(json.dumps([derive_alert_position_covariance(row) for row in json.load(sys.stdin)]))`,cases);
  cases.forEach((row,i)=>{
    const actual=deriveAlertPositionCovariance(row),target=expected[i];
    if(target===null){assert.equal(actual,null);return;}
    // Only hypot-derived sigma and squared variance permit final binary64
    // rounding; origin, correlation, structure and null decisions stay exact.
    for(const key of ['position_uncertainty_arcsec','position_sigma_ra_cosdec_arcsec','position_sigma_dec_arcsec']) {
      assert.ok(Math.abs(actual[key]-target[key])<=2*Number.EPSILON*Math.abs(target[key]),key);
      actual[key]=target[key];
    }
    for(const j of [0,1]) {
      assert.ok(Math.abs(actual.position_covariance_arcsec2[j][j]-target.position_covariance_arcsec2[j][j])<=4*Number.EPSILON*Math.abs(target.position_covariance_arcsec2[j][j]));
      actual.position_covariance_arcsec2[j][j]=target.position_covariance_arcsec2[j][j];
    }
    assert.deepEqual(actual,target);
  });
});

test('complete detection rows match Python after lossless wire identity normalization', () => {
  const base={candid:'9007199254740993',jd:2460000,fid:2,magpsf:20,sigmapsf:0.1,isdiffpos:'t',nbad:0,mindtoedge:20};
  const cases=[{},base,{...base,snr_psf:-7,snr:99},{...base,sigmapsf:null,psfFlux:-12,psfFluxErr:2},{...base,band:'g',isdiffpos:'f',drbversion:'v1'},{...base,candid:null}];
  const expected=reference(`import json,sys\nfrom astragrid_ztf.measurements import detection_row\nout=[]\nfor value in json.load(sys.stdin):\n row=detection_row(value)\n if row['candid'] is not None: row['candid']=str(row['candid'])\n out.append(row)\nprint(json.dumps(out))`,cases);
  assert.deepEqual(cases.map(row=>detectionRow(row)),expected);
});

test('positive detection thresholds and ordered rejection reasons match Python', () => {
  const valid={candid:'9007199254740993',isdiffpos:true,magpsf:20,sigmapsf:0.1,snr_psf:5,nbad:0,mindtoedge_px:10,drb:0.5,masked_fraction_center_5x5:0};
  const cases=[{},valid];
  for(const [key,values] of Object.entries({snr_psf:[4.999999,5,5.000001,null],sigmapsf:[-1,0,0.000001],nbad:[null,0,1],mindtoedge_px:[9.99999,10,10.00001],drb:[0.499999,0.5,null],masked_fraction_center_5x5:[0,0.000001],isdiffpos:['t','f',null]})) for(const value of values)cases.push({...valid,[key]:value});
  const expected=reference(`import json,sys\nfrom astragrid_ztf.measurements import validate_positive_detection\nprint(json.dumps([validate_positive_detection(row) for row in json.load(sys.stdin)]))`,cases);
  assert.deepEqual(cases.map(row=>validatePositiveDetection(row)),expected);
});

test('complete episode JSON matches Python for absent, sparse and multi-band histories', () => {
  const row=(candid,jd,band,flux)=>({candid,jd,band,psfFlux:flux,psfFluxErr:4,magpsf:20-flux/10,sigmapsf:3,isdiffpos:true,valid_alert_positive_detection:true});
  const cases=[[],[row('5',105,'r',5)],[row('1',100,'r',1),row('2',101,'r',2),row('3',102,'r',3),row('4',104,'g',4),row('5',105,'r',5)]];
  const expected=reference(`import json,sys\nfrom astragrid_ztf.episode import build_episode_summary\nprint(json.dumps([build_episode_summary(rows,[{'jd':104,'band':'r','diffmaglim':22}],[],trigger_candid='5',trigger_jd=105) for rows in json.load(sys.stdin)]))`,cases);
  const actual=cases.map(rows=>buildEpisodeSummary(rows,[{jd:104,band:'r',diffmaglim:22}],[],{triggerCandid:'5',triggerJd:105}));
  // Only hypot outputs and their quotient propagation receive binary64
  // rounding tolerance; all model/state/threshold fields remain exact.
  for(let i=0;i<actual.length;i++) for(const [section,key] of [
    ['current_vs_previous','delta_mag_uncertainty'],['current_vs_previous','delta_flux_uncertainty'],
    ['current_vs_previous','nominal_delta_mag_z'],['current_vs_previous','nominal_delta_flux_z'],
    ['nearest_pretrigger_cross_band_color','color_uncertainty'],
  ]) {
    const value=expected[i][section]?.[key];
    if(typeof value!=='number')continue;
    assert.ok(Math.abs(actual[i][section][key]-value)<=4*Number.EPSILON*Math.max(1,Math.abs(value)),`${section}.${key}`);
    actual[i][section][key]=value;
  }
  assert.deepEqual(actual,expected);
});

test('temporal comparison model eligibility and broken-line grid match Python', () => {
  const cases=[[],[1],[1,2],[1,3,5],[1,3,5,6,7,8]].map(values=>values.map((flux,i)=>({candid:String(i+1),jd:100+i,psfFlux:flux,psfFluxErr:1})));
  cases.push(cases[4].map(row=>({...row,jd:100})));
  const expected=reference(`import json,sys\nfrom astragrid_ztf.episode import _temporal_model_comparison\nprint(json.dumps([_temporal_model_comparison(rows) for rows in json.load(sys.stdin)]))`,cases);
  assert.deepEqual(cases.map(temporalModelComparison),expected);
});

test('episode weighted fits match Python for constant, linear and singular designs', () => {
  const cases = [
    {ys:[2,2,2],sigmas:[1,1,1],design:[[1],[1],[1]]},
    {ys:[1,3,5,7],sigmas:[1,1,1,1],design:[[1,0],[1,1],[1,2],[1,3]]},
    {ys:[1,4,4,8],sigmas:[1,2,1,2],design:[[1,0],[1,1],[1,2],[1,3]]},
    {ys:[1,2],sigmas:[1,1],design:[[1,0],[1,0]]},
  ];
  const expected = reference(`import json,sys\nfrom astragrid_ztf.episode import _weighted_fit\nprint(json.dumps([_weighted_fit([],case['ys'],case['sigmas'],case['design'],model='fixture',parameter_count=len(case['design'][0])) for case in json.load(sys.stdin)]))`, cases);
  const actual = cases.map(c => weightedFit(c.ys,c.sigmas,c.design,{model:'fixture',parameterCount:c.design[0].length}));
  assert.deepEqual(actual,expected);
});

test('episode contextual measurements match Python at the trigger boundary', () => {
  const cases = [[], [
    {jd:99,band:'r',diffmaglim:20,psfFlux:-1},
    {jd:99,band:'r',diffmaglim:21,psfFlux:0,field:1,ccdid:2,qid:3,rfid:4,procstatus:0,infobitssci:0},
    {jd:100,band:'r',diffmaglim:22,isdiffpos:'positive'},
    {jd:101,band:'r',diffmaglim:23,psfFlux:9},
    {time:98,jd:99,band:'g',diffmaglim:24,psfFlux:9},
  ], [{jd:100,band:'r',psfFlux:1,field:1,ccdid:2,qid:3,rfid:4,procstatus:0,infobitssci:0}]];
  const expected = reference(`import json,sys\nfrom astragrid_ztf.episode import _last_upper_limit,_forced_context\nprint(json.dumps([{'limit':_last_upper_limit(rows,band='r',trigger_jd=100),'forced':_forced_context(rows,band='r',trigger_jd=100)} for rows in json.load(sys.stdin)]))`, cases);
  assert.deepEqual(cases.map(rows => ({ limit:lastUpperLimit(rows,{band:'r',triggerJd:100}),forced:forcedContext(rows,{band:'r',triggerJd:100}) })),expected);
});

test('catalog knowledge preserves trigger-only policy and UTC microseconds against Python', () => {
  const cases = ['2026-09-13T12:34:56Z', '2026-09-13T12:34:56.123456Z', '2026-09-13T12:34:56.123Z', '2026-09-13T12:34:56.000000Z', '2026-09-13T12:34:56+00:00', '2026-09-13T12:34:56+02:00', '2026-02-29T12:34:56Z', '2024-02-29T12:34:56Z', '2026-09-13T12:34:56', null];
  const expected = reference(`import json,sys\nfrom astragrid_ztf.catalog_knowledge import build_catalog_knowledge\nout=[]\nfor stamp in json.load(sys.stdin):\n try: out.append(build_catalog_knowledge(observation_evidence_cutoff_jd=2461297.5,decision_started_at_utc=stamp))\n except ValueError as e: out.append(str(e))\nprint(json.dumps(out))`, cases);
  const actual = cases.map(stamp => { try { return buildCatalogKnowledge({ observationEvidenceCutoffJd:2461297.5,decisionStartedAtUtc:stamp }); } catch(e) { return e.message; } });
  assert.deepEqual(actual, expected);
});

test('cutout base64 bytes and rejection messages agree with Python', () => {
  const cases = ['', null, 'YQ==', 'YWJj', 'YQ', 'Y', 'YQ===', 'Y W\nJj', 'Y!WJj', '=YWJj', 'Y=Q==', 'YQ==ignored', 'é'];
  const expected = reference(`import json,sys,base64\nout=[]\nfor value in json.load(sys.stdin):\n try: out.append({'bytes':list(base64.b64decode(value) if value else b'')})\n except (ValueError,TypeError) as e: out.append({'error':str(e)})\nprint(json.dumps(out))`, cases);
  assert.deepEqual(cases.map(value => { try { return { bytes: [...decodeProviderBase64(value)] }; } catch(e) { return { error: e.message }; } }), expected);
});

test('cutout transport decodes all planes and gzip without changing bytes', async () => {
  const original = Uint8Array.from({ length: 2880 }, (_, i) => i % 256);
  const compressed = gzipSync(original);
  const client = createBabamulClient({ token: 'fixture-only', fetch: async () => new Response(JSON.stringify({ data: { candid: '9007199254740993', cutoutScience: compressed.toString('base64'), cutoutTemplate: '', cutoutDifference: null } })) });
  const cutouts = await client.getCutouts('9007199254740993');
  assert.deepEqual(await unpackCutout(cutouts.cutoutScience), original);
  assert.equal(cutouts.cutoutTemplate.length, 0);
  assert.equal(cutouts.cutoutDifference.length, 0);
  await assert.rejects(unpackCutout(new Uint8Array()), /Empty cutout/);
  await assert.rejects(unpackCutout(new Uint8Array(16 * 1024 * 1024 + 1)), /Compressed cutout/);
});

test('full alert identity agrees with Python before scientific content is consumed', () => {
  const good = { objectId: 'ZTFtest', candid: '9007199254740993', candidate: { candid: '9007199254740993' } };
  const cases = [good, { ...good, objectId: 'other' }, { ...good, candidate: { candid: '9007199254740992' } }, { ...good, candid: '01' }, { ...good, candidate: {} }];
  const expected = reference(`import json,sys\nfrom astragrid_ztf.association_epochs import validate_alert_identity\nout=[]\nfor alert in json.load(sys.stdin):\n try: out.append({'value':validate_alert_identity(alert,requested_object_id='ZTFtest')})\n except ValueError as e: out.append({'error':str(e)})\nprint(json.dumps(out))`, cases);
  assert.deepEqual(cases.map(alert => { try { return { value: validateAlertIdentity(alert, 'ZTFtest') }; } catch(e) { return { error: e.message }; } }), expected);
});

test('object acquisition rejects wrong scope and nested identity before returning data', async () => {
  for (const data of [
    { objectId: 'other', candid: '12', candidate: { candid: '12' } },
    { objectId: 'ZTFtest', candid: '12', candidate: { candid: '13' } },
  ]) {
    const client = createBabamulClient({ token: 'fixture-only', fetch: async () => new Response(JSON.stringify({ data })) });
    await assert.rejects(client.getObject('ZTFtest'), /identity|scope/);
  }
});

test('acquisition windows exactly match Python at the same clock instant', () => {
  const cases = [[0.99, 0.05], [1, 0.99], [0.001, 0.05], [0, 0.05], [1, 1]];
  const expected = reference(`import json,sys\nimport astragrid_ztf.babamul_io as b\nb.current_jd=lambda:2461297.125\nout=[]\nfor days,width in json.load(sys.stdin):\n try: out.append(list(b.day_windows(days,width)))\n except ValueError as e: out.append(str(e))\nprint(json.dumps(out))`, cases);
  assert.deepEqual(cases.map(([days, width]) => { try { return [...dayWindows(days, width, 2461297.125)]; } catch (e) { return e.message; } }), expected);
});

test('wire candid preserves Python integers beyond 2^53 and rejects float syntax', () => {
  const cases = ['{"candid":9007199254740993}', '{"candidate":{"candid":18446744073709551615}}', '{"candid":"123"}', '{"candid":1.0}', '{"candid":1e3}', '{"candid":true}', '{"candid":"01"}', '{"candid":null}'];
  const expected = reference(`import json,sys\nfrom astragrid_ztf.identifiers import canonical_candid\ndef walk(v):\n if isinstance(v,dict): return {k:canonical_candid(x) if k=='candid' else walk(x) for k,x in v.items()}\n return v\nout=[]\nfor text in json.load(sys.stdin):\n try: out.append(walk(json.loads(text)))\n except ValueError as e: out.append(str(e))\nprint(json.dumps(out))`, cases);
  assert.deepEqual(cases.map(text => { try { return parseProviderJson(text); } catch (e) { return e.message; } }), expected);
});

test('retry only transient provider failures and preserve terminal error', async () => {
  for (const status of [null, 408, 425, 429, 500, 503, 400, 401, 404]) {
    const delays = [];
    let calls = 0;
    const error = new ProviderError('recorded failure', status);
    await assert.rejects(retryApiCall(() => { calls++; throw error; }, { sleep: async ms => { delays.push(ms); } }), e => e === error);
    const retry = status === null || [408, 425, 429].includes(status) || status >= 500;
    assert.equal(calls, retry ? 3 : 1);
    assert.deepEqual(delays, retry ? [500, 1000] : []);
  }
  const delays = [];
  let calls = 0;
  assert.equal(await retryApiCall(() => { if (++calls === 1) throw new ProviderError('timeout'); return 'ok'; }, { sleep: async ms => { delays.push(ms); } }), 'ok');
  assert.deepEqual(delays, [500]);
});

test('Babamul previous non-detections retain null candid without weakening full alert identity',async()=>{
 const wire='{"data":[{"objectId":"ZTFtest","candid":9007199254740993,"candidate":{"candid":9007199254740993},"prv_candidates":[{"candid":null,"jd":2460000.5,"diffmaglim":20.5}]}]}';
 const client=createBabamulClient({token:'fixture-only',fetch:async()=>new Response(wire)});
 const rows=await client.getAlerts({});
 assert.equal(rows[0].candid,'9007199254740993');
 assert.equal(rows[0].prv_candidates[0].candid,null);
 assert.equal(rows[0].prv_candidates[0].diffmaglim,20.5);
 const malformed=createBabamulClient({token:'fixture-only',fetch:async()=>new Response('{"data":[{"objectId":"ZTFtest","candid":null,"candidate":{"candid":null}}]}')});
 await assert.rejects(malformed.getAlerts({}),/not a canonical decimal value/);
});
