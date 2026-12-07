// One-shot differential campaign for the private scientific packet path.
// The fixture is recorded once, then the same provider values are sent to the
// JavaScript port and to the Python reference. ZIP/container bytes may differ;
// scientific member content is compared semantically and with pixel checks.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildRecordedRunnerFixture, serializableRunnerFixture } from '../tests/support/runner-fixture.mjs';
import { decodeFitsImage } from '../runner-js/fits-image.mjs';
import { parseCsv, verifySciencePacket } from '../runner-js/verifier.mjs';
import { readBoundedZip } from '../runner-js/zip.mjs';
import { scientificResources } from '../runner-js/scientific-resources.generated.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PYTHON = process.env.ASTRAGENTS_PARITY_PYTHON
  ?? (process.platform === 'win32'
    ? (existsSync(path.join(process.env.APPDATA ?? '', 'Astragents/runtime/python/Scripts/python.exe'))
      ? path.join(process.env.APPDATA ?? '', 'Astragents/runtime/python/Scripts/python.exe')
      : 'py')
    : 'python3');

function pythonArgs(program, args = []) {
  return [
    ...(PYTHON === 'py' ? ['-3.11'] : []),
    '-c', program,
    ...args,
  ];
}

function pythonEnv(extra = {}) {
  return {
    ...process.env,
    ...extra,
    PYTHONUTF8: '1',
    PYTHONPATH: [
      path.join(ROOT, 'resources/pipeline/src'),
      path.join(ROOT, 'cloud/runner/src'),
      process.env.PYTHONPATH ?? '',
    ].filter(Boolean).join(path.delimiter),
  };
}

function runPython(program, args, input, { timeout = 120000, maxBuffer = 64 * 1024 * 1024 } = {}) {
  const result = spawnSync(PYTHON, pythonArgs(program, args), {
    input: JSON.stringify(input),
    encoding: 'utf8',
    timeout,
    maxBuffer,
    env: pythonEnv(),
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message || 'Python reference failed');
  return JSON.parse(result.stdout);
}

const PYTHON_BUILD = String.raw`
import base64,json,sys
from pathlib import Path
from astragrid_ztf.packet import build_packet
from astragrid_ztf.protocol import _safe_extract_packet,packet_content_sha256
from astragrid_ztf.verifier import verify_science_packet

data=json.load(sys.stdin)
params=data['packetParameters']
alerts=data['alerts']
full=data['full']
cutouts={candid:{name:base64.b64decode(value) for name,value in planes.items()} for candid,planes in data['cutouts'].items()}
root=Path(sys.argv[1])

def get_alerts(_survey,*_args,**_kwargs):
    return alerts
def get_cross_matches(*_args,**_kwargs):
    return {'available':False,'reason_code':'FIXTURE_NOT_REQUESTED'}
def get_cutouts(_survey,candid):
    return cutouts[str(candid)]
def get_object(_survey,_object_id):
    return full
def get_profile(*_args,**_kwargs):
    return None

result=build_packet(
    object_id=params['object_id'],
    output_dir=root/'packets',
    private_output_dir=root/'private',
    snapshot_jd=params['snapshot_jd'],
    trigger_candid=params['trigger_candid'],
    trigger_jd_tolerance_days=params['trigger_jd_tolerance_days'],
    max_cutout_epochs=params['max_cutout_epochs'],
    history_days=params['history_days'],
    include_broker_scores=params['include_broker_scores'],
    secret=sys.argv[2],
    decision_started_at_utc=params['decision_started_at_utc'],
    known_history_partial_reasons=tuple(params['known_history_partial_reasons']),
    native_astrometry_fetch=None,
    provider_client=(get_alerts,get_cross_matches,get_cutouts,get_object,get_profile),
)
packet=Path(result['public_zip'])
packet_root=root/'verified'
_safe_extract_packet(packet,packet_root)
quorum=json.loads((Path(sys.argv[3])).read_text(encoding='utf-8'))
verification=verify_science_packet(packet_root,quorum)
print(json.dumps({'result':result,'verification':verification,'packet_content_sha256':packet_content_sha256(packet)},ensure_ascii=False))
`;

function numberClose(left, right, tolerance = 1e-8) {
  return left === right || (typeof left === 'number' && typeof right === 'number'
    && Number.isFinite(left) && Number.isFinite(right)
    && Math.abs(left - right) <= Math.max(1e-12, tolerance * Math.max(1, Math.abs(left), Math.abs(right))));
}

function compareValues(left, right, location, differences, tolerance = 1e-8) {
  if (typeof left === 'number' && typeof right === 'number') {
    if (!numberClose(left, right, tolerance)) differences.push({ location, left, right });
    return;
  }
  if (left === null || right === null || typeof left !== typeof right) {
    if (left !== right) differences.push({ location, left, right });
    return;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      differences.push({ location, left, right });
      return;
    }
    left.forEach((value, index) => compareValues(value, right[index], location + '[' + index + ']', differences, tolerance));
    return;
  }
  if (typeof left === 'object') {
    const leftKeys = Object.keys(left).sort(), rightKeys = Object.keys(right).sort();
    if (leftKeys.join('\0') !== rightKeys.join('\0')) {
      differences.push({ location, leftKeys, rightKeys });
      return;
    }
    for (const key of leftKeys) compareValues(left[key], right[key], location + '.' + key, differences, tolerance);
    return;
  }
  if (left !== right) differences.push({ location, left, right });
}

const BOOLEAN_FIELDS = new Set(['isdiffpos', 'valid_alert_positive_detection']);
const NUMERIC_FIELDS = new Set([
  'time', 'jd', 'magpsf', 'sigmapsf', 'diffmaglim', 'psfFlux', 'psfFluxErr', 'snr', 'snr_psf',
  'mindtoedge_px', 'drb', 'ra_deg', 'dec_deg', 'dra_arcsec', 'ddec_arcsec',
  'position_uncertainty_arcsec', 'position_sigma_ra_cosdec_arcsec', 'position_sigma_dec_arcsec', 'position_covariance_arcsec2',
  'position_correlation', 'fwhm_px', 'elong', 'chipsf', 'nneg', 'nbad', 'reference_source_ra_deg',
  'reference_source_dec_deg', 'reference_source_distance_px', 'reference_source_magnitude',
  'reference_source_magnitude_uncertainty', 'reference_source_chi', 'reference_source_sharpness',
  'nearest_ps1_source_distance_arcsec', 'nearest_ps1_source_star_galaxy_score', 'nearest_ps1_source_g_mag',
  'second_ps1_source_distance_arcsec', 'second_ps1_source_star_galaxy_score', 'second_ps1_source_g_mag',
  'third_ps1_source_distance_arcsec', 'third_ps1_source_star_galaxy_score', 'third_ps1_source_g_mag',
  'nearest_gaia_dr1_source_distance_arcsec', 'nearest_gaia_dr1_source_g_mag',
  'nearest_bright_gaia_source_distance_arcsec', 'nearest_bright_gaia_source_g_mag',
  'centroid_dx_px', 'centroid_dy_px', 'centroid_offset_px', 'psf_fit_chi2', 'dipole_score',
  'masked_fraction', 'masked_fraction_center_5x5', 'masked_fraction_stamp',
  'bad_pixel_count_center_5x5', 'bad_pixel_count_stamp',
]);
function normalizeCsvValue(field, value) {
  if (value === null) return null;
  if (BOOLEAN_FIELDS.has(field) && ['true', 'false'].includes(value.toLowerCase())) return value.toLowerCase() === 'true';
  if (NUMERIC_FIELDS.has(field)) {
    if (field === 'position_covariance_arcsec2' && value.startsWith('[')) {
      try { return JSON.parse(value); } catch { return value; }
    }
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return value;
}

function compareCsv(left, right, location, differences) {
  const a = parseCsv(left, location), b = parseCsv(right, location);
  if (a.length !== b.length) {
    differences.push({ location, leftRows: a.length, rightRows: b.length });
    return;
  }
  for (let row = 0; row < a.length; row += 1) {
    const fields = new Set([...Object.keys(a[row]), ...Object.keys(b[row])]);
    for (const field of fields) {
      compareValues(normalizeCsvValue(field, a[row][field]), normalizeCsvValue(field, b[row][field]), location + '[' + row + '].' + field, differences, 1e-7);
    }
  }
}

async function compareFits(left, right, location, differences) {
  const a = await decodeFitsImage(left), b = await decodeFitsImage(right);
  if (a.width !== b.width || a.height !== b.height) {
    differences.push({ location, leftShape: [a.height, a.width], rightShape: [b.height, b.width] });
    return;
  }
  for (let index = 0; index < a.pixels.length; index += 1) {
    const av = a.pixels[index], bv = b.pixels[index];
    if (Number.isNaN(av) && Number.isNaN(bv)) continue;
    if (!numberClose(av, bv, 2e-6)) {
      differences.push({ location: location + '.pixels[' + index + ']', left: av, right: bv });
      return;
    }
  }
}

const PYTHON_PNG_COMPARE = String.raw`
import base64,io,json,sys
from PIL import Image
items=json.load(sys.stdin)
out=[]
for item in items:
    left=Image.open(io.BytesIO(base64.b64decode(item['left']))).convert('RGBA')
    right=Image.open(io.BytesIO(base64.b64decode(item['right']))).convert('RGBA')
    out.append({'name':item['name'],'equal':left.size==right.size and left.tobytes()==right.tobytes(),'left_size':left.size,'right_size':right.size})
print(json.dumps(out))
`;

const temporary = await mkdtemp(path.join(os.tmpdir(), 'astragents-private-pipeline-'));
try {
  const fixture = await buildRecordedRunnerFixture();
  assert.equal(fixture.replayResult.packetId, fixture.packetResult.packetId);
  assert.deepEqual(fixture.replayResult.counts, fixture.packetResult.counts);
  assert.equal(fixture.replayResult.contentSha256, fixture.packetResult.contentSha256);

  const jsVerification = await verifySciencePacket(fixture.packetResult.files, scientificResources.quorum);
  assert.equal(jsVerification.status, 'PASS', JSON.stringify(jsVerification.discrepancies));

  const reference = runPython(
    PYTHON_BUILD,
    [path.join(temporary, 'python'), fixture.secret, path.join(ROOT, 'resources/pipeline/config/quorum.json')],
    serializableRunnerFixture(fixture),
  );
  const pythonResult = reference.result;
  assert.equal(pythonResult.packet_id, fixture.packetResult.packetId);
  assert.deepEqual(pythonResult.counts, fixture.packetResult.counts);
  assert.equal(reference.verification.status, 'PASS', JSON.stringify(reference.verification.discrepancies));

  const pythonZip = new Uint8Array(await readFile(pythonResult.public_zip));
  const pythonFiles = await readBoundedZip(pythonZip, { maxEntries: 1000, maxBytes: 64 * 1024 * 1024, maxEntryBytes: 16 * 1024 * 1024 });
  const jsFiles = fixture.packetResult.files;
  assert.deepEqual([...jsFiles.keys()].sort(), [...pythonFiles.keys()].sort(), 'packet member inventory');
  const differences = [];
  let byteIdentical = 0;
  const pngPairs = [];
  for (const name of jsFiles.keys()) {
    const left = jsFiles.get(name), right = pythonFiles.get(name);
    if (Buffer.from(left).equals(Buffer.from(right))) byteIdentical += 1;
    if (name === 'SHA256SUMS' || name === 'integrity/runtime_provenance.json') continue;
    if (name.endsWith('.fits')) await compareFits(left, right, name, differences);
    else if (name.endsWith('.png')) pngPairs.push({ name, left: Buffer.from(left).toString('base64'), right: Buffer.from(right).toString('base64') });
    else if (name.endsWith('.csv')) compareCsv(left, right, name, differences);
    else {
      try {
        const leftJson = JSON.parse(new TextDecoder().decode(left)), rightJson = JSON.parse(new TextDecoder().decode(right));
        if (name === 'timeline/epoch_metrics.json') {
          // Python preserves insertion order in this manifest list while the
          // JS row builder may expose the same fields in a different order.
          // The rows themselves remain compared field-by-field below.
          leftJson.fields = [...(leftJson.fields ?? [])].sort();
          rightJson.fields = [...(rightJson.fields ?? [])].sort();
        }
        compareValues(leftJson, rightJson, name, differences, 2e-7);
      }
      catch { if (new TextDecoder().decode(left) !== new TextDecoder().decode(right)) differences.push({ location: name, error: 'non-JSON member differs' }); }
    }
  }
  const pngResult = runPython(PYTHON_PNG_COMPARE, [], pngPairs, { timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
  for (const item of pngResult) if (!item.equal) differences.push(item);
  assert.deepEqual(differences, [], 'semantic packet differences: ' + JSON.stringify(differences.slice(0, 8)));

  const reportDifferences = [];
  for (const field of ['status', 'reproduction_pass', 'packet_id', 'hard_blocks']) {
    compareValues(jsVerification[field], reference.verification[field], 'verification.' + field, reportDifferences);
  }
  compareValues(jsVerification.computed?.counts, reference.verification.computed?.counts, 'verification.computed.counts', reportDifferences);
  compareValues(jsVerification.computed?.motion_fit?.classification, reference.verification.computed?.motion_fit?.classification, 'verification.computed.motion_fit.classification', reportDifferences);
  assert.deepEqual(reportDifferences, [], 'verification differences: ' + JSON.stringify(reportDifferences));

  console.log(JSON.stringify({
    status: 'PASS',
    recordedSourceReplay: 'PASS',
    packetId: fixture.packetResult.packetId,
    counts: fixture.packetResult.counts,
    javascriptVerification: jsVerification.status,
    pythonVerification: reference.verification.status,
    memberCount: jsFiles.size,
    byteIdenticalMembers: byteIdentical,
    semanticMemberParity: 'PASS',
    pngComparisons: pngPairs.length,
  }));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
