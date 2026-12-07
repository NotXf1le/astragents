import { readJsonResponse } from './cloud-response';
import { managedFetch } from './managed-auth';

export class CloudTransport {
  constructor(private readonly csrfToken: () => string) {}
  async mutate(path: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body: Record<string, unknown>): Promise<unknown> {
    const response = await managedFetch(path, {
      method,
      credentials: 'same-origin',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-csrf-token': this.csrfToken(),
      },
      body: JSON.stringify(body),
    });
    return readJsonResponse(response);
  }

  async read(path: string, signal?: AbortSignal): Promise<unknown> {
    const response = await managedFetch(path, {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal,AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    });
    return readJsonResponse(response);
  }
}
