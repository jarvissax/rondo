// The API the Rondo serves while Settings › Dashboard is open (docs/dev/dashboard-api.md). Every request
// carries the pairing's session; no answer at all means the connection is gone (the banner), a 401
// means pairing again.
import { t } from './i18n';

export class ApiError extends Error {
  status: number;
  code: string | undefined;
  constructor(status: number, code?: string) {
    super(code || `HTTP ${status}`);
    this.status = status;
    this.code = code;
  }
}

type Hooks = { session: () => string | null; lost: () => void; back: () => void; needPair: () => void };
let hooks: Hooks = { session: () => null, lost: () => {}, back: () => {}, needPair: () => {} };
export const apiHooks = (h: Hooks) => { hooks = h; };

export async function api<T = any>(method: string, path: string, body?: unknown, { timeout = 15000 } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const session = hooks.session();
  if (session) headers['X-Rondo-Session'] = session;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctl.signal, credentials: 'same-origin', cache: 'no-store' });
  } catch {
    clearTimeout(timer);
    hooks.lost();
    throw new ApiError(0, 'network');
  }
  clearTimeout(timer);
  hooks.back();
  let data: any = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (res.status === 401) { hooks.needPair(); throw new ApiError(401, 'pair'); }
  if (!res.ok) throw new ApiError(res.status, data?.error);
  return data as T;
}

export const get = <T = any>(path: string, opts?: { timeout?: number }) => api<T>('GET', path, undefined, opts);
export const post = <T = any>(path: string, body: unknown = {}, opts?: { timeout?: number }) => api<T>('POST', path, body, opts);
export const del = <T = any>(path: string, opts?: { timeout?: number }) => api<T>('DELETE', path, undefined, opts);

// why a request failed, in words: no answer, the Rondo's own words, or something went wrong
export const reason = (e: unknown) => {
  const err = e as ApiError | undefined;
  return err?.status === 0 ? t('common.rondoNoAnswer') : err?.code && err.code !== 'pair' ? t('common.itSaid', { code: err.code }) : t('common.somethingWrong');
};
// a sentence the Rondo answered with (spaces in it), else the usual reason
export const said = (e: unknown) => {
  const code = (e as ApiError | undefined)?.code;
  return code && / /.test(code) ? code : reason(e);
};
export const isPairing = (e: unknown) => (e as ApiError | undefined)?.status === 401;
