// Small helpers: text, times, sizes, sorting
import { L } from './i18n';

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function fmtTime(ms: number | undefined | null): string {
  const s = Math.max(0, Math.floor((ms || 0) / 1000));
  const m = Math.floor(s / 60) % 60, h = Math.floor(s / 3600), ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
export const fmtDur = (sec: number | undefined | null) => fmtTime((sec || 0) * 1000);
// whole seconds of length minus whole seconds played, so elapsed and remaining tick together (like the device)
export const remainMs = (dur: number, pos: number) => Math.max(0, Math.floor(dur / 1000) - Math.floor(pos / 1000)) * 1000;
export function fmtBytes(b: number | undefined | null): string {
  if (b == null || !Number.isFinite(b)) return '';
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
  if (b >= 1e6) return `${(b / 1e6).toFixed(b >= 1e8 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(b / 1e3))} KB`;
}
// dates in the page's language (English: the browser's own format)
export const dateLocale = () => (L.code === 'en' ? undefined : L.code);
export const fileName = (p: string | undefined | null) => (p || '').split('/').pop() || '';
export const fold = (s: string | undefined | null) =>
  (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ı/g, 'i').replace(/ə/g, 'e');
export const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

export const store = {
  get(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string | null | undefined) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode */ } },
};

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
