// Port of cloud/runner/src/astragents_cloud_runner/object_identity.py.
const pythonWhitespace = /^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]|[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]$/u;

export async function objectFingerprint(key, { source, survey, sourceObjectId }) {
  if ([...key].length < 32) throw new Error('object fingerprint key is too short');
  const values = [source, survey, sourceObjectId];
  if (values.some(value => typeof value !== 'string' || !value || [...value].length > 256
    || pythonWhitespace.test(value) || /[\x00-\x1f\x7f]/u.test(value))) {
    throw new Error('object fingerprint identity is invalid');
  }
  const encoder = new TextEncoder();
  const signingKey = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = await crypto.subtle.sign('HMAC', signingKey, encoder.encode(values.join('\0')));
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

export function requireObjectFingerprint(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value) || value.length !== 64) {
    throw new Error('object fingerprint is invalid');
  }
  return value;
}
