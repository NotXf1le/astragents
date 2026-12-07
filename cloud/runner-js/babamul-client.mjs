import { canonicalCandid, parseProviderJson, ProviderError, retryApiCall } from './provider-boundaries.mjs';
import { validateAlertIdentity } from './alert-identity.mjs';
import { decodeProviderBase64 } from './cutout-bytes.mjs';

const origins = new Set(['https://babamul.caltech.edu/api/babamul', 'https://babamul.umn.edu/api/babamul']);
const dataOrResponse = response => Object.hasOwn(response, 'data') ? response.data : response;

// Returns lossless wire records. Provider model validation belongs to the
// acquisition layer; do not treat these records as verified packet evidence.
export function createBabamulClient({ token, baseUrl = 'https://babamul.caltech.edu/api/babamul', fetch: requestFetch = globalThis.fetch, sleep, signal }) {
  if (!token) throw new Error('BABAMUL_API_TOKEN is not set');
  let origin = baseUrl.trim().replace(/\/+$/u, '');
  if (!origins.has(origin)) throw new Error('BABAMUL_API_BASE_URL must identify an official Babamul API endpoint');

  async function requestWithRetries(endpoint, params) {
    const url = new URL(origin + endpoint);
    for (const [key, value] of Object.entries(params)) {
      if (value !== null && value !== undefined) url.searchParams.set(key, String(value));
    }
    return retryApiCall(async () => {
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(30000);
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      try {
        const response = await requestFetch(url, { method: 'GET', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, redirect: 'manual', signal: requestSignal });
        if (response.status === 401) throw new ProviderError('Authentication failed. Check your credentials.', 401);
        if (response.status === 404) throw new ProviderError(`Resource not found: ${endpoint}`, 404);
        const text = await response.text();
        if (response.status >= 400) {
          let message = text;
          try { message = JSON.parse(text).message ?? text; } catch { /* Keep provider error text, never evidence. */ }
          throw new ProviderError(`API error (${response.status}): ${message}`, response.status);
        }
        return parseProviderJson(text,{allowNullableCandid:true});
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof ProviderError || error instanceof SyntaxError) throw error;
        if (timeout.aborted || error instanceof TypeError) throw new ProviderError('Request failed: transport error');
        throw error;
      }
    }, { ...(sleep ? { sleep } : {}) });
  }

  async function request(endpoint, params = {}) {
    for (;;) {
      try {
        return await requestWithRetries(endpoint, params);
      } catch (error) {
        signal?.throwIfAborted();
        if (!(error instanceof ProviderError)
          || (error.status !== null && ![408, 425, 429].includes(error.status) && error.status < 500)) throw error;
        if (origin === 'https://babamul.caltech.edu/api/babamul') throw new Error('BABAMUL_UNAVAILABLE');
        // Keep the fallback for the remaining requests in this acquisition.
        origin = 'https://babamul.caltech.edu/api/babamul';
      }
    }
  }

  return {
    getAlerts: async params => {
      const response = await request('/surveys/ZTF/alerts', params);
      const data = response.data;
      if (!Array.isArray(data)) throw new Error('Babamul alerts data must be an array');
      for (const alert of data) validateAlertIdentity(alert, params?.object_id ?? alert.objectId);
      return data;
    },
    getCutouts: async candid => {
      const data = dataOrResponse(await request('/surveys/ZTF/cutouts', { candid: canonicalCandid(candid) }));
      return { candid: canonicalCandid(data.candid), ...Object.fromEntries(
        ['cutoutScience', 'cutoutTemplate', 'cutoutDifference'].map(key => [key, decodeProviderBase64(data[key])]),
      ) };
    },
    getObject: async objectId => {
      const alert = dataOrResponse(await request(`/surveys/ZTF/objects/${encodeURIComponent(objectId)}`));
      validateAlertIdentity(alert, objectId);
      return alert;
    },
    getCrossMatches: async objectId => dataOrResponse(await request(`/surveys/ZTF/objects/${encodeURIComponent(objectId)}/cross-matches`)),
    getProfile: async () => dataOrResponse(await request('/profile')),
  };
}
