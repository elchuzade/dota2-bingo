import { CSRF_HEADER, type ApiError } from '@dota-bingo/shared';

export class RequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly fields: Record<string, string> = {}) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: method === 'GET' ? undefined : { 'Content-Type': 'application/json', [CSRF_HEADER]: '1' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new RequestError(0, 'offline', 'Could not reach the server. Check your connection.');
  }
  const json = (await res.json().catch(() => null)) as { data?: T; error?: ApiError } | null;
  if (!res.ok || !json) {
    const e = json?.error;
    throw new RequestError(res.status, e?.code ?? 'error', e?.message ?? 'Something went wrong. Try again.', e?.fields);
  }
  return json.data as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
};

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.');
export const fieldErrors = (e: unknown): Record<string, string> => (e instanceof RequestError ? e.fields : {});
