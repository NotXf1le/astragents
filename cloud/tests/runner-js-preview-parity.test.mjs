import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { previewPixels } from '../runner-js/preview-pixels.mjs';
import { encodePreviewPng } from '../runner-js/png.mjs';

test('preview orientation, stretch, magnification and annotated mask match Python/Pillow', async () => {
  const python = process.env.ASTRAGENTS_PARITY_PYTHON ?? (process.platform === 'win32' ? path.join(process.env.APPDATA, 'Astragents/runtime/python/Scripts/python.exe') : 'python3');
  const program = `import json,tempfile\nfrom pathlib import Path\nimport numpy as np\nfrom astropy.io import fits\nfrom PIL import Image\nfrom astragrid_ztf.render import write_preview,write_annotated_preview\nout=[]\nwith tempfile.TemporaryDirectory() as folder:\n root=Path(folder)\n for kind in ['signal','zero','missing']:\n  a=(np.sin(np.arange(63)*1.7)*123.456).astype(np.float32).reshape(7,9)\n  if kind=='zero': a[:]=0\n  if kind=='missing': a[:]=np.nan\n  a.flat[3]=np.nan\n  fits.PrimaryHDU(a).writeto(root/'input.fits',overwrite=True)\n  for difference in [False,True]:\n   for annotated in [False,True]:\n    fn=write_annotated_preview if annotated else write_preview\n    fn(root/'input.fits',root/'image.png',difference=difference)\n    image=Image.open(root/'image.png')\n    out.append({'input':[float(x) if np.isfinite(x) else None for x in a.flat],'difference':difference,'annotated':annotated,'pixels':list(image.tobytes())})\nprint(json.dumps(out))`;
  const result = spawnSync(python, ['-c', program], { encoding:'utf8', timeout:20000, maxBuffer:1024*1024, env:{...process.env,PYTHONUTF8:'1',PYTHONPATH:fileURLToPath(new URL('../../resources/pipeline/src',import.meta.url))} });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const encoded = [];
  const expected = [];
  for (const fixture of JSON.parse(result.stdout)) {
    const actual = previewPixels({ width:9,height:7,pixels:fixture.input.map(x=>x===null?NaN:x) }, fixture);
    assert.deepEqual([...actual.pixels], fixture.pixels, JSON.stringify({difference:fixture.difference,annotated:fixture.annotated}));
    const png = await encodePreviewPng(actual);
    assert.deepEqual(await encodePreviewPng(actual), png);
    encoded.push(Buffer.from(png).toString('base64'));
    expected.push({ width:actual.width, height:actual.height, pixels:fixture.pixels });
  }
  const decoded = spawnSync(python, ['-c', `import io,json,sys,base64\nfrom PIL import Image\nout=[]\nfor value in json.load(sys.stdin):\n data=base64.b64decode(value)\n Image.open(io.BytesIO(data)).verify()\n image=Image.open(io.BytesIO(data));image.load()\n out.append({'width':image.width,'height':image.height,'pixels':list(image.tobytes())})\nprint(json.dumps(out))`], { input:JSON.stringify(encoded), encoding:'utf8', timeout:10000,maxBuffer:1024*1024,env:{...process.env,PYTHONUTF8:'1'} });
  assert.equal(decoded.status,0,decoded.stderr);
  assert.deepEqual(JSON.parse(decoded.stdout),expected);
});
