// Direct mode's YouTube account, as on the server's admin page: the code sign-in (the TV app's, like a
// smart TV) for the YouTube feeds and YouTube Music's playlists, and cookies.txt for YouTube Music's
// own home and history. Through a server, the server's own account counts (its admin page).
import { createSignal, For, onSettled, Show } from 'solid-js';
import { api, del, get, isPairing, post, reason, type ApiError } from '../../lib/api';
import { server } from '../../lib/cache';
import { esc } from '../../lib/format';
import { html, t, th } from '../../lib/i18n';
import { route } from '../../lib/state';
import { Icon } from '../../ui/icons';
import { Html } from '../../ui/sheet';
import { toast } from '../../ui/toast';

type Account = { signedIn?: boolean; name?: string; handle?: string; unchecked?: boolean; expired?: boolean; unreachable?: boolean };
type Tv = { signedIn?: boolean; name?: string; handle?: string; error?: string; pending?: { code: string; url: string; expiresAt: number } | null; unreachable?: boolean };

const [account, setAccount] = createSignal<Account | null>(null);
const [tv, setTv] = createSignal<Tv | null>(null);
const unreachable = (e: unknown) => ((e as ApiError).status === 401 ? null : { signedIn: false, unreachable: true });

export async function loadYtAccount() {
  const [a, v] = await Promise.all([
    get<Account>('/api/youtube/account', { timeout: 30000 }).catch(unreachable),
    get<Tv>('/api/youtube/tv', { timeout: 30000 }).catch(unreachable),
  ]);
  if (a) setAccount(a);
  if (v) setTv(v);
  watchTv();
}

const TV_ERRORS = (): Record<string, string> => ({ denied: t('youtube.tv.denied'), expired: t('youtube.tv.expired'), revoked: t('youtube.tv.revoked'), failed: t('youtube.tv.failed') });
// while a code waits for its approval: asked every 3 s
let tvTimer = 0;
function watchTv() {
  clearTimeout(tvTimer);
  if (!tv()?.pending) return;
  tvTimer = window.setTimeout(async () => {
    if (route() !== 'youtube') return;
    try {
      const was = tv(), now = await get<Tv>('/api/youtube/tv', { timeout: 30000 });
      setTv(now);
      if (!was?.signedIn && now.signedIn) toast(now.name ? t('common.signedInAs', { name: now.name }) : t('common.signedIn'));
      if (now.error && !now.pending && was?.pending) toast(TV_ERRORS()[now.error] || t('youtube.signInFailed'), 'err');
    } catch (e) { if (isPairing(e)) return; }
    watchTv();
  }, 3000);
}
async function tvAct(action: 'begin' | 'cancel' | 'signout') {
  try {
    setTv(await post<Tv>(`/api/youtube/tv/${action}`, {}, { timeout: 45000 }));
    watchTv();
    if (action === 'signout') toast(t('common.signedOutOnRondo'));
  } catch (e) { if (!isPairing(e)) toast(reason(e), 'err'); }
}

// a cookies.txt cut to its youtube.com lines (an export of every site is large, and none of the rest is needed)
function youtubeCookies(text: string) {
  return text.split(/\r?\n/).filter((l) => {
    if (!l.trim()) return false;
    if (l.startsWith('#') && !l.startsWith('#HttpOnly_')) return l.startsWith('# Netscape');
    const domain = l.replace(/^#HttpOnly_/, '').split('\t')[0] || '';
    return /(^|\.)youtube\.com$/.test(domain);
  }).join('\n') + '\n';
}
async function sendCookies(file: File) {
  if (file.size > 4 * 1024 * 1024) return toast(t('youtube.cookiesTooBig'), 'err');
  const text = youtubeCookies(await file.text());
  try {
    const a = await api<Account>('PUT', '/api/youtube/cookies', { cookies: text }, { timeout: 40000 });
    setAccount(a);
    toast(a.signedIn ? (a.name ? t('common.signedInAs', { name: a.name }) : t('common.signedIn')) : t('youtube.cookiesRefused'), a.signedIn ? 'ok' : 'err');
  } catch (e) { if (!isPairing(e)) toast(reason(e), 'err'); }
}

function TvRow() {
  // the code's countdown, every second
  const [now, setNow] = createSignal(Date.now());
  onSettled(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => { clearInterval(id); clearTimeout(tvTimer); }; });
  const left = () => { const p = tv()?.pending; return p ? Math.max(0, Math.ceil((p.expiresAt - now()) / 1000)) : 0; };
  return (
    <Show when={tv()} fallback={
      <div class="row set-row"><span class="tile t-account"><Icon name="key" /></span><div class="row-main"><div class="row-title">{t('youtube.signInCode')}</div><div class="row-sub">{t('common.checking')}</div></div></div>
    }>
      {(v) => (
        <Show when={v().pending} fallback={
          <Show when={v().signedIn} fallback={
            <div class="row row-wide set-row">
              <span class="tile t-account"><Icon name="key" /></span>
              <div class="row-main">
                <div class="row-title">{t('youtube.signInCode')}</div><div class="row-sub">{t('youtube.signInCodeSub')}</div>
                <Show when={v().error && TV_ERRORS()[v().error!]}><div class="row-sub tv-err">{TV_ERRORS()[v().error!]}</div></Show>
              </div>
              <div class="row-control acct-actions"><button class="btn btn-primary btn-sm" type="button" onClick={() => void tvAct('begin')}><Icon name="key" /><span>{t('youtube.getCode')}</span></button></div>
            </div>
          }>
            <div class="row row-wide set-row">
              <span class="tile t-account"><Icon name="key" /></span>
              <div class="row-main">
                <div class="row-title">{v().name ? t('common.signedInAs', { name: v().name! }) : t('common.signedIn')}</div>
                <div class="row-sub">{v().handle ? `${v().handle} · ` : ''}{t('youtube.signedInFeeds')}</div>
              </div>
              <div class="row-control acct-actions"><button class="btn btn-sm btn-red-text" type="button" onClick={() => void tvAct('signout')}>{t('common.signOut')}</button></div>
            </div>
          </Show>
        }>
          {(p) => (
            <div class="row row-wide set-row tv-pending">
              <span class="tile t-account"><Icon name="key" /></span>
              <div class="row-main">
                <div class="row-title">{t('youtube.enterCode')}</div>
                <div class="tv-code" aria-label={t('youtube.theCode')}>{p().code}</div>
                <ol class="steps tv-steps">
                  <li><Html html={th('youtube.step1', { link: html(`<a class="link" href="${esc(p().url)}" target="_blank" rel="noopener noreferrer"><b>${esc(p().url.replace(/^https?:\/\//, ''))}</b></a>`) })} /></li>
                  <li>{t('youtube.step2')}</li>
                  <li>{t('youtube.step3')}</li>
                </ol>
                <div class="row-sub">
                  <span>{left() ? t('youtube.expiresIn', { time: `${Math.floor(left() / 60)}:${String(left() % 60).padStart(2, '0')}` }) : t('youtube.codeExpired')}</span> · {t('youtube.waitingGoogle')}
                </div>
              </div>
              <div class="row-control acct-actions">
                <button class="btn btn-sm" type="button" onClick={async () => {
                  try { await navigator.clipboard.writeText(p().code); toast(t('youtube.codeCopied')); } catch { toast(t('youtube.couldntCopy'), 'err'); }
                }}>{t('youtube.copyCode')}</button>
                <button class="btn btn-sm" type="button" onClick={() => void tvAct('cancel')}>{t('common.cancel')}</button>
              </div>
            </div>
          )}
        </Show>
      )}
    </Show>
  );
}

export function Account() {
  let file: HTMLInputElement | undefined;
  const state = () => {
    const a = account();
    if (!a) return t('common.checking');
    if (a.signedIn) return null;
    return a.expired ? t('youtube.cookiesExpired') : a.unreachable ? t('youtube.couldntAsk') : t('common.signedOut');
  };
  return (
    <Show when={server.data()?.direct} fallback={
      <div class="group">
        <div class="row set-row">
          <span class="tile t-account"><Icon name="key" /></span>
          <div class="row-main">
            <div class="row-title">{t('youtube.account')}</div>
            <div class="row-sub">
              <Show when={server.data()?.url} fallback={t('youtube.accountServer')}>
                {(u) => <Html html={th('youtube.accountServerLink', { link: html(`<a class="link" href="${esc(u().replace(/\/+$/, ''))}/admin" target="_blank" rel="noopener">${esc(t('common.openIt'))}</a>`) })} />}
              </Show>
            </div>
          </div>
        </div>
      </div>
    }>
      <h2 class="gh">{t('youtube.account')}</h2>
      <div class="group"><TvRow /></div>
      <h2 class="gh">{t('youtube.musicHome')}</h2>
      <div class="group">
        <div class="row row-wide set-row">
          <span class="tile t-cookies"><Icon name="file" /></span>
          <div class="row-main">
            <div class="row-title">cookies.txt</div>
            <div class="row-sub">
              <Show when={state() === null} fallback={state()}>
                <Show when={account()?.name} fallback={t('common.signedIn')}>{(n) => <Html html={th('youtube.cookiesSignedInAs', { name: n() })} />}</Show>
                {account()?.handle ? ` (${account()!.handle})` : ''}{account()?.unchecked ? ` ${t('youtube.notChecked')}` : ''}
              </Show>
            </div>
            <div class="row-sub">{t('youtube.cookiesOptional')}</div>
          </div>
          <div class="row-control acct-actions">
            <button class="btn btn-primary btn-sm" type="button" onClick={() => file?.click()}><Icon name="upload" /><span>{account()?.signedIn ? t('youtube.replaceCookies') : t('youtube.uploadCookies')}</span></button>
            <Show when={account()?.signedIn || account()?.expired}>
              <button class="btn btn-sm" type="button" onClick={async () => {
                try { setAccount(await del<Account>('/api/youtube/cookies', { timeout: 30000 })); toast(t('common.signedOutOnRondo')); }
                catch (err) { if (!isPairing(err)) toast(reason(err), 'err'); }
              }}>{t('common.signOut')}</button>
            </Show>
            <input type="file" accept=".txt,text/plain" hidden ref={(el) => { file = el; }}
              onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) void sendCookies(f); }} />
          </div>
        </div>
      </div>
      <h2 class="gh">{t('youtube.exportTitle')}</h2>
      <div class="group">
        <ol class="steps"><For each={[th('youtube.export1'), th('youtube.export2'), th('youtube.export3'), th('youtube.export4')]}>{(h) => <li><Html html={h} /></li>}</For></ol>
        <p class="row-sub steps-note">{t('youtube.exportNote')}</p>
      </div>
    </Show>
  );
}
