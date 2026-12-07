import { isRecord } from './cloud-validation';

export class CloudResponseError extends Error {
  constructor(message:string,readonly status:number,readonly code:unknown){super(message);this.name='CloudResponseError';}
}

export async function readJsonResponse(response: Response): Promise<unknown> {
  if (response.ok && response.status === 204) return null;
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new Error(response.ok ? 'Astragents returned an unreadable response.' : `Astragents request failed (HTTP ${response.status}).`);
  }
  const body: unknown = await response.json();
  if (!response.ok) {
    const record = isRecord(body) ? body : {};
    const error = isRecord(record.error) ? record.error : {};
    const message = typeof error.message === 'string' ? error.message : `Astragents request failed (HTTP ${response.status}).`;
    throw new CloudResponseError(message.slice(0, 220),response.status,error.code);
  }
  return body;
}
