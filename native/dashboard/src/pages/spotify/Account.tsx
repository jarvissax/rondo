// The Spotify account the import reads with (its Liked Songs and playlists, private ones too): in direct
// mode the Rondo's own, from a cookies.txt uploaded here (it stays on the Rondo); through a server, the
// server's own (its admin page). Public playlists need none.
import { createSignal, For, Show } from 'solid-js';
import { api, del, get, isPairing, reason, type ApiError } from '../../lib/api';
import { server } from '../../lib/cache';
import { esc } from '../../lib/format';
import { html, t, th } from '../../lib/i18n';
import { resource } from '../../lib/resource';
import { onPairAgain } from '../../lib/state';
import { Icon } from '../../ui/icons';
import { Html } from '../../ui/sheet';
import { toast } from '../../ui/toast';

export type SpAccount = { mode?: 'direct' | 'server'; signedIn?: boolean; name?: string; id?: string; expired?: boolean; unreachable?: boolean; oldServer?: boolean };

export const spAccount = resource(() => get<SpAccount>('/api/spotify/account', { timeout: 65000 }));
onPairAgain(spAccount.clear);

// a cookies.txt cut to its spotify.com lines (an export of every site is large, and none of the rest is needed)
function spotifyCookies(text: string) {
  return text.split(/\r?\n/).filter((l) => {
    if (!l.trim()) return false;
    if (l.startsWith('#') && !l.startsWith('#HttpOnly_')) return l.startsWith('# Netscape');
    const domain = l.replace(/^#HttpOnly_/, '').split('\t')[0] || '';
    return /(^|\.)spotify\.com$/.test(domain);
  }).join('\n') + '\n';
}

export function Account(props: { changed: () => void }) {
  let file: HTMLInputElement | undefined;
  const [busy, setBusy] = createSignal(false);
  const a = () => spAccount.data();
  const direct = () => (a()?.mode ?? (server.data()?.direct ? 'direct' : 'server')) === 'direct';
  const state = () => {
    const x = a();
    if (!x) return t('common.checking');
    if (x.signedIn) return null;
    if (x.oldServer) return t('spotify.account.oldServer');
    return x.expired ? t('spotify.account.expired') : x.unreachable ? t('spotify.account.couldntAsk') : t('spotify.account.signedOut');
  };
  async function send(f: File) {
    if (f.size > 4 * 1024 * 1024) return toast(t('youtube.cookiesTooBig'), 'err');
    setBusy(true);
    try {
      const r = await api<SpAccount>('PUT', '/api/spotify/cookies', { cookies: spotifyCookies(await f.text()) }, { timeout: 70000 });
      spAccount.set(r);
      toast(r.signedIn ? (r.name ? t('common.signedInAs', { name: r.name }) : t('common.signedIn')) : t('spotify.account.refused'), r.signedIn ? 'ok' : 'err');
      props.changed();
    } catch (e) { if (!isPairing(e)) toast(reason(e as ApiError), 'err'); }
    finally { setBusy(false); }
  }
  const signedInText = () => (
    <Show when={a()?.name} fallback={t('common.signedIn')}>{(n) => <Html html={th('youtube.cookiesSignedInAs', { name: n() })} />}</Show>
  );
  return (
    <>
      <h2 class="gh">{t('spotify.account.title')}</h2>
      <Show when={direct()} fallback={
        <div class="group">
          <div class="row set-row">
            <span class="tile t-spotify"><Icon name="key" /></span>
            <div class="row-main">
              <div class="row-title"><Show when={state() === null} fallback={state()}>{signedInText()}</Show></div>
              <div class="row-sub">
                <Show when={server.data()?.url} fallback={t('spotify.account.server')}>
                  {(u) => <Html html={th('spotify.account.serverLink', { link: html(`<a class="link" href="${esc(u().replace(/\/+$/, ''))}/admin#spotify" target="_blank" rel="noopener">${esc(t('common.openIt'))}</a>`) })} />}
                </Show>
              </div>
            </div>
          </div>
        </div>
      }>
        <div class="group">
          <div class="row row-wide set-row">
            <span class="tile t-spotify"><Icon name="key" /></span>
            <div class="row-main">
              <div class="row-title"><Show when={state() === null} fallback={state()}>{signedInText()}</Show></div>
              <div class="row-sub">{t('spotify.account.why')}</div>
            </div>
            <div class="row-control acct-actions">
              <button class={['btn', 'btn-primary', 'btn-sm', { 'is-busy': busy() }]} type="button" disabled={busy()} onClick={() => file?.click()}>
                <Icon name="upload" /><span>{a()?.signedIn || a()?.expired ? t('youtube.replaceCookies') : t('youtube.uploadCookies')}</span>
              </button>
              <Show when={a()?.signedIn || a()?.expired}>
                <button class="btn btn-sm" type="button" onClick={async () => {
                  try { spAccount.set(await del<SpAccount>('/api/spotify/cookies', { timeout: 70000 })); toast(t('common.signedOutOnRondo')); props.changed(); }
                  catch (err) { if (!isPairing(err)) toast(reason(err as ApiError), 'err'); }
                }}>{t('common.signOut')}</button>
              </Show>
              <input type="file" accept=".txt,text/plain" hidden ref={(el) => { file = el; }}
                onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) void send(f); }} />
            </div>
          </div>
        </div>
        <Show when={!a()?.signedIn}>
          <h2 class="gh">{t('youtube.exportTitle')}</h2>
          <div class="group">
            <ol class="steps"><For each={[th('spotify.account.export1'), th('spotify.account.export2'), th('youtube.export3'), th('spotify.account.export4')]}>{(h) => <li><Html html={h} /></li>}</For></ol>
            <p class="row-sub steps-note">{t('spotify.account.exportNote')}</p>
          </div>
        </Show>
      </Show>
    </>
  );
}
