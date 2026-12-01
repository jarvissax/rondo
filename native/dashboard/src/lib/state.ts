// What the whole page shares: the pairing's session, which screen shows (splash, pairing, offline, the
// app), the connection, the page shown, and the Rondo's status (/api/status), polled every 2 s on the
// overview, 10 s elsewhere, 4 s while the connection is gone, never while the tab is hidden.
import { createSignal } from 'solid-js';
import { api, apiHooks, ApiError } from './api';
import { store } from './format';
import { t } from './i18n';

export type Player = {
  title?: string; subtitle?: string; art?: string; source?: string;
  playing: boolean; positionMs: number; durationMs: number; speed?: number;
  volume?: number; maxVolume?: number;
  sleep?: { mode: string; label?: string } | null; endName?: string;
  book?: { key: string; author?: string; chapters?: number; chapterTitle?: string; leftText?: string; speed: number; chapterStartMs: number; chapterEndMs: number; musicWaits?: boolean } | null;
  path?: string; videoId?: string; [k: string]: unknown;
};
export type Status = {
  player?: Player | null;
  battery?: { level?: number; charging?: boolean };
  storage?: { totalBytes?: number; freeBytes?: number };
  wifi?: { ssid: string; ip?: string; signal?: number } | null;
  device?: { name?: string; version?: string; model?: string; firmware?: number; canUpdate?: boolean; power?: boolean };
  about?: { mac?: string; connectTo?: string; timeZone?: string };
  [k: string]: unknown;
};

// the pairing's session: a plain value (every request reads it, in effects too; nothing redraws by it)
let sessionNow: string | null = store.get('rondo_session');
export const session = () => sessionNow;
const setSession = (v: string | null) => { sessionNow = v; };
export type Screen = 'splash' | 'pair' | 'offline' | 'app';
export const [screen, setScreen] = createSignal<Screen>('splash');
export const [offlineNote, setOfflineNote] = createSignal('');
export const [online, setOnline] = createSignal(true);
// Wi-Fi: joining another network takes the Rondo away for a while (the banner says so)
export const [joining, setJoining] = createSignal<{ ssid: string } | null>(null);
export const [route, setRoute] = createSignal('overview');
// one more each time the page pairs again (the Rondo, or its dashboard, restarted): what pages loaded
// before is asked again
export const [pairing, setPairing] = createSignal(0);
// a number on a page's tab (Library: the uploads on their way)
export const [badges, setBadges] = createSignal<Record<string, number>>({});

// the status and when it came (performance.now()), so the position moves on between polls
export const [status, setStatusSignal] = createSignal<(Status & { at: number }) | null>(null);
export const setStatus = (st: Status) => setStatusSignal({ ...st, at: performance.now() });
export const setPlayer = (p: Player | null) => { const st = status(); if (st) setStatusSignal({ ...st, player: p, at: performance.now() }); };

// a clock for the playing position: moves every 500 ms while something plays and the tab shows
export const [clock, setClock] = createSignal(performance.now());
export function position(): number {
  const st = status(), p = st?.player;
  if (!p || !st) return 0;
  const extra = p.playing ? (Math.max(clock(), st.at) - st.at) * (p.speed || 100) / 100 : 0;
  return Math.min(p.positionMs + extra, p.durationMs || Infinity);
}

let booted = false;
export const isBooted = () => booted;
let offlineTimer = 0;

apiHooks({
  session,
  lost() {
    if (!booted) {
      if (screen() === 'pair') return;
      setScreen('offline');
      clearTimeout(offlineTimer);
      offlineTimer = window.setTimeout(() => { if (!document.hidden) void boot(); }, 5000);
      return;
    }
    setOnline(false);
  },
  back() { setOnline(true); },
  needPair,
});

export function needPair() {
  setSession(null);
  store.set('rondo_session', null);
  stopPolling();
  setScreen('pair');
}

// the page's first steps: the status (it says whether this browser is paired), the theme's accent,
// then the app; onBooted runs the app's own first steps (navigation, the update check)
let onBooted: (() => void) | null = null;
export const whenBooted = (f: () => void) => { onBooted = f; };
let onStart: (() => Promise<void>) | null = null;
export const beforeApp = (f: () => Promise<void>) => { onStart = f; };

export async function boot(): Promise<void> {
  clearTimeout(offlineTimer);
  try {
    setStatus(await api<Status>('GET', '/api/status'));
  } catch (e) {
    const err = e as ApiError;
    if (err.status && err.status !== 401) {
      setScreen('offline');
      setOfflineNote(t('offline.error', { code: String(err.code || err.status) }));
      offlineTimer = window.setTimeout(() => { if (!document.hidden) void boot(); }, 5000);
    }
    return;
  }
  await onStart?.();
  booted = true;
  setScreen('app');
  startPolling();
  onBooted?.();
}

// what pages kept, forgotten when the browser pairs again (registered by each page module)
const forgetters: (() => void)[] = [];
export const onPairAgain = (f: () => void) => { forgetters.push(f); };

// a new pairing: a booted page asks again for what it had (the Rondo or its dashboard restarted)
export function paired(newSession: string) {
  setSession(newSession);
  store.set('rondo_session', newSession);
  if (booted) {
    for (const f of forgetters) f();
    setPairing((n) => n + 1);
    setScreen('app');
    startPolling();
  } else {
    // the page under the pairing screen asked before it was paired (refused): drawn again once booted
    void boot().then(() => {
      if (!booted) return;
      for (const f of forgetters) f();
      setPairing((n) => n + 1);
    });
  }
}

// ---- polling ----
let pollTimer = 0, tickTimer = 0, polling = false;
const pollEvery = () => (!online() ? 4000 : route() === 'overview' ? 2000 : 10000);
export function startPolling() { schedulePoll(); startTick(); }
export function stopPolling() { clearTimeout(pollTimer); clearInterval(tickTimer); tickTimer = 0; }
function schedulePoll(ms = pollEvery()) {
  clearTimeout(pollTimer);
  if (document.hidden || !booted) return;
  pollTimer = window.setTimeout(poll, ms);
}
export async function poll(): Promise<void> {
  if (polling) return;
  polling = true;
  try { setStatus(await api<Status>('GET', '/api/status')); } catch { /* the banner or the pairing screen */ }
  polling = false;
  if (booted && screen() !== 'pair') schedulePoll();
}
// the overview polls sooner: called when it opens
export function pollSoon() {
  const st = status();
  if (!st || performance.now() - st.at > 1800) void poll();
  else schedulePoll();
}
function startTick() {
  clearInterval(tickTimer);
  tickTimer = window.setInterval(() => { if (status()?.player?.playing) setClock(performance.now()); }, 500);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { clearTimeout(pollTimer); clearInterval(tickTimer); tickTimer = 0; return; }
  if (booted && screen() !== 'pair') { void poll(); startTick(); }
  else if (!booted && screen() === 'offline') void boot();
});
