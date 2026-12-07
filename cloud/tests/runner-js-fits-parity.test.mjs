import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { decodeFitsImage,encodeSanitizedFits } from '../runner-js/fits-image.mjs';
import { imageMetrics } from '../runner-js/image-metrics.mjs';
import {tanWcs} from '../runner-js/wcs.mjs';

test('primary FITS pixels match Python decode_cutout for integer/float and gzip fixtures', async () => {
  const managed = path.join(process.env.APPDATA ?? '', 'Astragents/runtime/python/Scripts/python.exe');
  const python = process.env.ASTRAGENTS_PARITY_PYTHON ?? (process.platform === 'win32' ? (existsSync(managed) ? managed : 'py') : 'python3');
  const program = `import io,json,base64,gzip\nimport numpy as np\nfrom astropy.io import fits\nfrom astragrid_ztf.render import decode_cutout\nout=[]\nfor dtype in ['uint8','int16','int32','int64','float32','float64']:\n for zipped in [False,True]:\n  a=np.array([[0,1,2],[3,4,5]],dtype=dtype)\n  if dtype.startswith('float'): a[0,0]=np.nan; a[1,0]=np.inf; a[1,1]=1.23456789\n  h=fits.PrimaryHDU(a)\n  h.header['OBJECT']="A/B's target"\n  b=io.BytesIO();h.writeto(b)\n  blob=gzip.compress(b.getvalue()) if zipped else b.getvalue()\n  data,header,raw=decode_cutout(blob)\n  out.append({'blob':base64.b64encode(blob).decode(),'shape':list(data.shape),'pixels':[float(x) if np.isfinite(x) else None for x in data.flat],'object':header['OBJECT']})\nprint(json.dumps(out))`;
  const scaled = `for dtype in ['int16','int32','float32','float64']:\n for scale,zero in [(0.123456789,1000.123456789),(1,0),(1,32768)]:\n  a=np.array([[-32768,-12,-1],[0,1,32767]],dtype=dtype)\n  h=fits.PrimaryHDU(a);h.header['BSCALE']=scale;h.header['BZERO']=zero;h.header['OBJECT']='scaled'\n  if dtype.startswith('int'): h.header['BLANK']=-12\n  b=io.BytesIO();h.writeto(b);blob=b.getvalue()\n  data,header,raw=decode_cutout(blob)\n  out.append({'blob':base64.b64encode(blob).decode(),'shape':list(data.shape),'pixels':[float(x) if np.isfinite(x) else None for x in data.flat],'object':header['OBJECT']})\nprint(json.dumps(out))`;
  const result = spawnSync(python, [...(python === 'py' ? ['-3.12'] : []), '-c', program.replace('print(json.dumps(out))', scaled)], { encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONPATH: fileURLToPath(new URL('../../resources/pipeline/src', import.meta.url)) } });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const precision=spawnSync(python,['-c',`import io,json,base64\nimport numpy as np\nfrom astropy.io import fits\na=np.array([[1.0000000001,1.23456789012345],[-2147483647,2147483647]],dtype=np.float64)\nb=io.BytesIO();fits.PrimaryHDU(a).writeto(b)\nprint(json.dumps({'bytes':base64.b64encode(b.getvalue()).decode(),'pixels':a.flatten().tolist()}))`],{encoding:'utf8',timeout:10000,env:{...process.env,PYTHONUTF8:'1'}});
  assert.equal(precision.status,0,precision.stderr);
  const precisionFixture=JSON.parse(precision.stdout);
  const native=await decodeFitsImage(Buffer.from(precisionFixture.bytes,'base64'),{preservePrecision:true});
  assert.deepEqual([...native.pixels],precisionFixture.pixels);
  assert.notDeepEqual([...(await decodeFitsImage(Buffer.from(precisionFixture.bytes,'base64'))).pixels],precisionFixture.pixels);
  const written=[];
  for (const fixture of JSON.parse(result.stdout)) {
    const image = await decodeFitsImage(Buffer.from(fixture.blob, 'base64'));
    assert.deepEqual([image.height, image.width], fixture.shape);
    assert.deepEqual([...image.pixels].map(x => Number.isFinite(x) ? x : null), fixture.pixels);
    assert.equal(image.header.OBJECT, fixture.object);
    for(const mask of [false,true])written.push({bytes:Buffer.from(encodeSanitizedFits(image,{epoch:1,plane:'difference',mask})).toString('base64'),mask,expected:fixture.pixels});
  }
  const verified=spawnSync(python,['-c',`import sys,json,base64,io\nimport numpy as np\nfrom astropy.io import fits\nfor item in json.load(sys.stdin):\n with fits.open(io.BytesIO(base64.b64decode(item['bytes']))) as h:\n  h.verify('exception')\n  assert h[0].verify_checksum()==1 and h[0].verify_datasum()==1\n  assert h[0].header['AGPLANE']=='difference' and h[0].header['AGEPOCH']==1\n  assert 'OBJECT' not in h[0].header\n  actual=[float(x) if np.isfinite(x) else None for x in h[0].data.flat]\n  expected=[int(x is None) for x in item['expected']] if item['mask'] else item['expected']\n  assert actual==expected\nprint('PASS')`],{input:JSON.stringify(written),encoding:'utf8',timeout:20000,maxBuffer:1024*1024,env:{...process.env,PYTHONUTF8:'1'}});
  assert.equal(verified.status,0,verified.stderr);
  const wcsProgram=`import json\nfrom astropy.wcs import WCS\nout=[]\nfor ra,dec in [(180,0),(359.999,45),(10,-70)]:\n for rotated in [False,True]:\n  w=WCS(naxis=2);w.wcs.ctype=['RA---TAN','DEC--TAN'];w.wcs.crpix=[32,32];w.wcs.crval=[ra,dec];w.wcs.cdelt=[-0.00028,0.00028]\n  if rotated: w.wcs.pc=[[0.8,-0.6],[0.6,0.8]]\n  points=[[0,0],[31,31],[62,62],[12.25,45.75]]\n  out.append({'header':dict(w.to_header()),'points':points,'world':w.all_pix2world(points,0).tolist()})\nprint(json.dumps(out))`;
  const coords=spawnSync(python,['-c',wcsProgram],{encoding:'utf8',timeout:10000,env:{...process.env,PYTHONUTF8:'1'}});
  assert.equal(coords.status,0,coords.stderr);
  const wcsOutputs=[];
  for(const fixture of JSON.parse(coords.stdout)){
    const w=tanWcs(fixture.header);
    fixture.points.forEach((point,i)=>{
      const sky=w.pixelToWorld(...point),expected=fixture.world[i];
      // 1e-10 deg = 0.36 microarcsec; inverse error stays far below the
      // existing 0.001-px finite-difference Jacobian step.
      assert.ok(Math.abs(((sky[0]-expected[0]+540)%360)-180)<1e-10);
      assert.ok(Math.abs(sky[1]-expected[1])<1e-10);
      w.worldToPixel(...expected).forEach((value,j)=>assert.ok(Math.abs(value-point[j])<1e-6));
    });
    const bytes=encodeSanitizedFits({width:63,height:63,pixels:new Float32Array(63*63),header:{...fixture.header,OBJECT:'private source name'}},{epoch:1,plane:'science',preserveCelestialWcs:true});
    wcsOutputs.push({bytes:Buffer.from(bytes).toString('base64'),points:fixture.points,world:fixture.world});
  }
  const writtenWcs=spawnSync(python,['-c',`import sys,json,base64,io\nimport numpy as np\nfrom astropy.io import fits\nfrom astropy.wcs import WCS\nfor item in json.load(sys.stdin):\n with fits.open(io.BytesIO(base64.b64decode(item['bytes']))) as h:\n  assert h[0].verify_checksum()==1 and h[0].verify_datasum()==1\n  assert 'OBJECT' not in h[0].header\n  actual=WCS(h[0].header).all_pix2world(item['points'],0)\n  np.testing.assert_allclose(actual,item['world'],rtol=0,atol=1e-10)\nprint('PASS')`],{input:JSON.stringify(wcsOutputs),encoding:'utf8',timeout:10000,env:{...process.env,PYTHONUTF8:'1'}});
  assert.equal(writtenWcs.status,0,writtenWcs.stderr);
  assert.throws(()=>tanWcs({CTYPE1:'RA---TAN-SIP',CTYPE2:'DEC--TAN-SIP'}),/Unsupported/);
  const metricProgram = `import json,numpy as np\nfrom astragrid_ztf.measurements import image_metrics\nout=[]\nfor shape in [(1,1),(4,6),(5,5),(20,20),(63,63)]:\n for kind in ['zero','nan','signal']:\n  a=np.zeros(shape,dtype=np.float32)\n  if kind=='nan': a[:]=np.nan\n  if kind=='signal':\n   a=(np.sin(np.arange(a.size)*1.7)*123.456).astype(np.float32).reshape(shape);a.flat[0]=np.nan\n  out.append({'width':shape[1],'height':shape[0],'pixels':[float(x) if np.isfinite(x) else None for x in a.flat],'metrics':image_metrics(a)})\nprint(json.dumps(out))`;
  const metrics = spawnSync(python, [...(python === 'py' ? ['-3.12'] : []), '-c', metricProgram], { encoding:'utf8', timeout:20000, maxBuffer:1024*1024, env:{...process.env,PYTHONUTF8:'1',PYTHONPATH:fileURLToPath(new URL('../../resources/pipeline/src',import.meta.url))} });
  assert.equal(metrics.status, 0, metrics.stderr);
  for (const fixture of JSON.parse(metrics.stdout)) {
    const actual = imageMetrics({ ...fixture, pixels: fixture.pixels.map(x => x === null ? NaN : x) });
    for (const [key, value] of Object.entries(fixture.metrics)) {
      if (key === 'centroid_offset_px' && value !== null) {
        // Python math.hypot and JS Math.hypot may differ by final binary64 ULPs.
        assert.ok(Math.abs(actual[key] - value) <= 2 * Number.EPSILON * Math.max(1, Math.abs(value)), key);
      } else assert.equal(actual[key], value, `${fixture.width}x${fixture.height}: ${key}`);
    }
  }
});
