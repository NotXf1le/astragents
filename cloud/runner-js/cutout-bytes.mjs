const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// Match Python base64.b64decode(validate=False), used by the pinned Babamul
// client: ignore nonalphabet ASCII and stop at a complete padded quartet.
export function decodeProviderBase64(value) {
  if (!value) return new Uint8Array();
  if (typeof value !== 'string' || /[^\x00-\x7f]/u.test(value)) throw new Error('string argument should contain only ASCII characters');
  const output = [];
  let bits = 0, count = 0, digits = 0, padding = 0;
  for (const char of value) {
    if (char === '=') {
      if (digits % 4 >= 2 && ++padding >= 4 - digits % 4) return Uint8Array.from(output);
      continue;
    }
    const digit = alphabet.indexOf(char);
    if (digit < 0) continue;
    padding = 0;
    bits = (bits << 6) | digit;
    count += 6;
    digits++;
    if (count >= 8) { count -= 8; output.push((bits >> count) & 255); }
  }
  if (digits % 4 === 1) throw new Error(`Invalid base64-encoded string: number of data characters (${digits}) cannot be 1 more than a multiple of 4`);
  if (digits % 4) throw new Error('Incorrect padding');
  return Uint8Array.from(output);
}

export async function unpackCutout(blob) {
  if (!blob.length) throw new Error('Empty cutout');
  if (blob.length > 16 * 1024 * 1024) throw new Error('Compressed cutout exceeds the safe size limit');
  if (blob[0] !== 0x1f || blob[1] !== 0x8b) return blob;
  const reader = new Blob([blob]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 64 * 1024 * 1024) {
        await reader.cancel();
        throw new Error('Decoded cutout exceeds the safe size limit');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}
