// The page's texts: lang/*.json's "dashboard" section (docs/translating.md), served by the Rondo as
// /lang/<code>.json in its own language with English where it has none.
//   t(key, {name: …, count: n})  a text with its blanks filled ("count" also picks the plural form)
//   th(key, …)                  the same as HTML: escaped, its own <b>, <i>, <code>, <br> kept, and a
//                               blank given as html(…) put in as it is (for innerHTML)
import { esc } from './format';

type Plural = { zero?: string; one?: string; two?: string; few?: string; many?: string; other: string };
type Lang = { code: string; name: string; languages: { code: string; name: string }[]; strings: Record<string, string | Plural> };

export const L: Lang = { code: 'en', name: 'English', languages: [], strings: {} };

let rules: { code: string; rules: Intl.PluralRules } | null = null;
let numbers: { code: string; format: (n: number) => string } | null = null;
const pluralOf = (n: number) => (rules && rules.code === L.code ? rules : (rules = { code: L.code, rules: new Intl.PluralRules(L.code) })).rules.select(n);
const number = (n: number) => (numbers && numbers.code === L.code ? numbers : (numbers = { code: L.code, format: new Intl.NumberFormat(L.code).format })).format(n);

export type Params = Record<string, string | number | { html: string } | undefined>;

export function t(key: string, params?: Params): string {
  let v = L.strings[key];
  if (v == null) return key;
  if (typeof v === 'object') {
    const n = params?.count;
    const form = typeof n === 'number' ? (n === 0 && v.zero != null ? 'zero' : pluralOf(n)) : 'other';
    v = (v as Record<string, string | undefined>)[form] ?? v.other;
  }
  const s = v as string;
  return params ? s.replace(/\{(\w+)\}/g, (m, k: string) => {
    const p = params[k];
    if (p === undefined) return m;
    return typeof p === 'number' ? number(p) : typeof p === 'object' ? p.html : String(p);
  }) : s;
}

// a text that may be needed before the language came (the offline screen): its English then
export const tx = (key: string, english: string, params?: Params) => (key in L.strings ? t(key, params) : english);

export const html = (s: string) => ({ html: String(s) });

export function th(key: string, params?: Params): string {
  const marks: string[] = [];
  const safe = params && Object.fromEntries(Object.entries(params).map(([k, v]) => [k, v && typeof v === 'object' && 'html' in v ? (marks.push(v.html), `\u0001${marks.length - 1}\u0001`) : v]));
  return esc(t(key, safe as Params)).replace(/&lt;(\/?)(b|i|em|strong|code|br)&gt;/g, '<$1$2>').replace(/\u0001(\d+)\u0001/g, (_, i: string) => marks[+i]!);
}

// the Rondo's language (its page says it: <html lang>); while the Rondo can't be reached, wait() (the
// offline screen: Try again, or a few seconds) and again
export async function loadLang(wait: () => Promise<void>): Promise<void> {
  for (;;) {
    try {
      const want = document.documentElement.lang || 'en';
      const res = await fetch(`/lang/${encodeURIComponent(want)}.json`, { cache: 'no-cache' });
      if (res.ok) {
        Object.assign(L, await res.json());
        document.documentElement.lang = L.code;
        return;
      }
    } catch { /* not reachable now */ }
    await wait();
  }
}
