// Browser-independent acquisition primitives; no live calls in parity tests.
export function* dayWindows(days, width = 0.99, now = Date.now() / 86400000 + 2440587.5) {
  if (days <= 0) throw new Error('days must be positive');
  if (!(width > 0 && width < 1)) throw new Error('width must be between 0 and 1 Julian day');
  const lower = now - days;
  let end = now;
  while (end > lower) {
    const start = Math.max(lower, end - width);
    yield [start, end];
    end = start;
  }
}

export class ProviderError extends Error {
  constructor(message, status = null) {
    super(message);
    this.status = status;
  }
}

export async function retryApiCall(operation, { attempts = 3, baseDelay = 500, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  if (attempts < 1) throw new Error('attempts must be positive');
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try { return await operation(); }
    catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      if (error.status !== null && ![408, 425, 429].includes(error.status) && error.status < 500) throw error;
      if (attempt === attempts) throw error;
      await sleep(baseDelay * 2 ** (attempt - 1));
    }
  }
}

export function canonicalCandid(value, { allowMissing = false } = {}) {
  if ((value === null || value === '') && allowMissing) return null;
  if (typeof value === 'bigint' && value >= 0n) return value.toString();
  if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/u.test(value) && !value.endsWith('\n')) return value;
  // Number cannot distinguish a Python integer from 1.0 or recover lost bits.
  throw new Error('candid must be a canonical non-negative decimal string');
}

export function parseProviderJson(text, {allowNullableCandid=false}={}) {
  return JSON.parse(text, (key, value, context) => {
    if (key !== 'candid') return value;
    // Previous/upper-limit measurements may legitimately have no alert ID.
    // Full alert identity is still validated separately at the API boundary.
    if (value === null && allowNullableCandid) return null;
    if (typeof value !== 'number') return canonicalCandid(value);
    if (!context?.source || !/^(0|[1-9][0-9]*)$/u.test(context.source)) {
      throw new Error('candid must be a canonical non-negative decimal string');
    }
    return canonicalCandid(context.source);
  });
}
