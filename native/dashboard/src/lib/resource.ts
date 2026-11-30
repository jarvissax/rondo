// Data a page loads and keeps (the old page's S.wifi and the like): kept at module level, so a page
// that opens again shows it at once while it is asked again. Its states are explicit for the page's
// loading, error and empty views (ui/kit.tsx's <Loaded>): data, error (only while there is no data:
// a failed reload keeps what was shown), busy (a load in flight).
import { createSignal, onSettled } from 'solid-js';
import { isPairing } from './api';

export type Resource<T> = {
  data: () => T | null;
  error: () => unknown;
  busy: () => boolean;
  set: (v: T | null | ((prev: T | null) => T | null)) => void;
  // asks again; quiet: no skeleton (the data stays while it comes)
  load: () => Promise<T | null>;
  clear: () => void;
};

export function resource<T>(fetch: () => Promise<T>): Resource<T> {
  const [data, setData] = createSignal<T | null>(null);
  const [error, setError] = createSignal<unknown>(null);
  const [busy, setBusy] = createSignal(false);
  let seq = 0;
  return {
    data, error, busy,
    set: (v) => setData(v as any),
    clear: () => { seq++; setData(null); setError(null); setBusy(false); },
    async load() {
      const mine = ++seq;
      setBusy(true);
      try {
        const v = await fetch();
        if (mine === seq) { setData(() => v); setError(null); }
        return v;
      } catch (e) {
        if (mine === seq && !isPairing(e)) setError(() => e);
        return null;
      } finally {
        if (mine === seq) setBusy(false);
      }
    },
  };
}

// While the page that calls it is shown: run(), then again every ms after it answered, skipped while
// the tab is hidden (call it in a component body: it starts once the page settled, stops when it goes)
export function poll(run: () => Promise<unknown> | void, ms: number, opts: { now?: boolean } = {}) {
  onSettled(() => {
    let timer = 0, live = true;
    const tick = async () => {
      if (!live) return;
      if (!document.hidden) { try { await run(); } catch { /* the page shows it */ } }
      if (live) timer = window.setTimeout(tick, ms);
    };
    if (opts.now === false) timer = window.setTimeout(tick, ms); else void tick();
    return () => { live = false; clearTimeout(timer); };
  });
}
