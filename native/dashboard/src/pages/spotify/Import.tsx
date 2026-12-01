// From Spotify: any playlist from its link, or with the Spotify account (Account.tsx) its Liked Songs and
// the playlists in its library, read whole by the Rondo (through its server, or itself in direct mode).
// The Rondo looks for each song on YouTube Music (title, artists and length) as the pages come: the unsure
// ones come first, each with what was found and Skip; the sure ones are picked already. Then the songs
// picked go to the card as a playlist, or become a private playlist in the YouTube Music account.
import { createSignal, For, onSettled, Show } from 'solid-js';
import { del, get, isPairing, post, said } from '../../lib/api';
import { esc, fmtDur, fmtTime } from '../../lib/format';
import { html, t, th } from '../../lib/i18n';
import { server } from '../../lib/cache';
import { resource } from '../../lib/resource';
import { onPairAgain, route } from '../../lib/state';
import { Icon } from '../../ui/icons';
import { Loaded } from '../../ui/kit';
import { Html } from '../../ui/sheet';
import { toast } from '../../ui/toast';
import { showDownloads, type Downloads } from '../youtube/Downloads';
import { Account, spAccount } from './Account';

type Found = { id: string; kind: 'song' | 'video'; title: string; subtitle: string; durationSec: number; art: string | null };
type Song = { title: string; artists: string; album: string; durationMs: number; state: 'waiting' | 'found' | 'unsure' | 'missing' | 'failed'; pick: number; found: Found[] };
// total: the songs read so far; spotifyTotal: what Spotify says the playlist has; limited: why not all came
type Import = { key: string; name: string; cover: string | null; limited: 'old_server' | 'spotify' | 'stopped' | 'most' | null; reading: boolean; spotifyTotal: number; running: boolean; done: number; total: number; songs: Song[] };
type Listed = { id: string; name: string; owner: string; cover: string; total: number | null };
type Library = { liked: { total: number | null }; playlists: Listed[] };

const imp = resource(() => get<Import>('/api/spotify'));
onPairAgain(imp.clear);
// the YouTube Music playlist made from it (its id), shown under the buttons
const [made, setMade] = createSignal<{ key: string; id: string } | null>(null);
const [sent, setSent] = createSignal<string | null>(null);  // the import whose download started (its progress: YouTube › Downloads)
let timer = 0;
async function loadImport() {
  clearTimeout(timer);
  const d = await imp.load();
  if (route() === 'spotify' && d?.running) timer = window.setTimeout(loadImport, 1500);
}
// the account's Liked Songs and playlists (asked when it's signed in)
const lib = resource(() => get<Library>('/api/spotify/library', { timeout: 125000 }));
onPairAgain(lib.clear);
async function loadAccount() {
  const a = await spAccount.load();
  if (a?.signedIn) void lib.load();
  else lib.clear();
}

async function start(path: string, body: unknown) {
  try {
    imp.set(await post<Import>(path, body, { timeout: 60000 }));
    setMade(null);
    void loadImport();
  } catch (e) { if (!isPairing(e)) toast(said(e), 'err'); }
}

export function SpotifySection() {
  // (the server's address: the account row links to its admin page)
  onSettled(() => { void loadImport(); void loadAccount(); if (!server.data()) void server.load(); return () => clearTimeout(timer); });
  return (
    <>
      <div>
        <Loaded of={imp} rows={1} error={(why) => t('spotify.couldntLoad', { reason: why })}>
          {(d) => <Show when={d().total} fallback={<Start />}><Review d={d()} /></Show>}
        </Loaded>
      </div>
    </>
  );
}

function Start() {
  const [busy, setBusy] = createSignal(false);
  const [opening, setOpening] = createSignal<string | null>(null);  // the library row being read
  let input!: HTMLInputElement;
  const open = async (id: string) => {
    if (opening()) return;
    setOpening(id);
    await start('/api/spotify/link', { link: id });
    setOpening(null);
  };
  const songs = (n: number | null) => (n == null ? '' : t('spotify.songCount', { count: n }));
  return (
    <>
      <div class="group">
        <form class="sp-form" onSubmit={async (e) => {
          e.preventDefault();
          const link = input.value.trim();
          if (!link) return input.focus();
          setBusy(true);
          await start('/api/spotify/link', { link });
          setBusy(false);
        }}>
          <input type="text" ref={(el) => { input = el; }} placeholder={t('spotify.placeholder')} aria-label={t('spotify.linkLabel')} autocomplete="off" spellcheck={false} />
          <button class={['btn', 'btn-primary', { 'is-busy': busy() }]} type="submit" disabled={busy()}><Icon name="search" /><span>{t('spotify.find')}</span></button>
        </form>
      </div>
      <Show when={spAccount.data()?.signedIn}>
        <h2 class="gh">{t('spotify.yours')}</h2>
        <Loaded of={lib} rows={4} error={(why) => t('spotify.couldntList', { reason: why })}>
          {(l) => (
            <div class="group sp-lib">
              <button class={['row', { 'is-busy': opening() === 'liked' }]} type="button" disabled={!!opening()} onClick={() => void open('liked')}>
                <span class="tile t-liked"><Icon name="heart" /></span>
                <div class="row-main"><div class="row-title">{t('spotify.likedSongs')}</div><div class="row-sub">{songs(l().liked.total)}</div></div>
                <Icon name="chevron" class="i row-chev" />
              </button>
              <For each={l().playlists} keyed={(p) => p.id}>
                {(p) => (
                  <button class={['row', { 'is-busy': opening() === p().id }]} type="button" disabled={!!opening()} onClick={() => void open(p().id)}>
                    <Show when={p().cover} fallback={<span class="tile t-playlists"><Icon name="playlist" /></span>}>{(c) => <span class="dl-cover"><img src={c()} alt="" loading="lazy" /></span>}</Show>
                    <div class="row-main"><div class="row-title">{p().name}</div><div class="row-sub">{[p().owner, songs(p().total)].filter(Boolean).join(' · ')}</div></div>
                    <Icon name="chevron" class="i row-chev" />
                  </button>
                )}
              </For>
            </div>
          )}
        </Loaded>
      </Show>
      <Account changed={() => void loadAccount()} />
    </>
  );
}

function Review(props: { d: Import }) {
  const picked = () => props.d.songs.filter((s) => s.pick >= 0);
  const firstArt = () => { const p = picked()[0]; return props.d.cover ?? (p ? p.found[p.pick]?.art ?? null : null); };
  const rows = () => props.d.songs.map((s, i) => ({ s, i }));
  const unsure = () => rows().filter((r) => r.s.state === 'unsure');
  const missing = () => rows().filter((r) => r.s.state === 'missing' || r.s.state === 'failed');
  const found = () => rows().filter((r) => r.s.state === 'found');
  const [adding, setAdding] = createSignal(false);
  const group = (title: string, help: string, list: { s: Song; i: number }[], open: boolean) => (
    <Show when={list.length}>
      <details class="sp-group" open={open}>
        <summary class="dl-h"><Icon name="chevron" />{title} · {list.length}</summary>
        <Show when={help}><p class="help">{help}</p></Show>
        <div class="group"><For each={list} keyed={(r) => r.i}>{(r) => <SongRow song={r().s} index={r().i} />}</For></div>
      </details>
    </Show>
  );
  return (
    <>
      <div class="group">
        <div class="row dl-row">
          <Show when={firstArt()} fallback={<span class="tile t-playlists"><Icon name="playlist" /></span>}>{(a) => <span class="dl-cover"><img src={a()} alt="" loading="lazy" /></span>}</Show>
          <div class="row-main">
            <div class="row-title">{props.d.name}</div>
            <div class="row-sub">{props.d.reading ? t('spotify.reading', { count: String(props.d.total), total: String(props.d.spotifyTotal || '…') })
              : props.d.running ? t('spotify.looking', { done: String(props.d.done), total: String(props.d.total) }) : t('spotify.picked', { picked: String(picked().length), count: props.d.total })}</div>
            <Show when={props.d.running}><div class="dl-bar"><span style={{ width: `${Math.round((100 * props.d.done) / Math.max(1, props.d.reading ? props.d.spotifyTotal || props.d.total : props.d.total))}%` }} /></div></Show>
          </div>
          <button class="btn btn-sm btn-quiet" type="button" aria-label={t('spotify.startOver')} onClick={async () => {
            try { imp.set(await del<Import>('/api/spotify')); setMade(null); } catch (e) { if (!isPairing(e)) toast(said(e), 'err'); }
          }}><Icon name="close" /></button>
        </div>
        <Show when={props.d.limited && !props.d.reading ? props.d.limited : null}>
          {(why) => <div class="row-empty sp-limited">{t(`spotify.limited.${why()}`, { count: props.d.total })}</div>}
        </Show>
      </div>
      {/* only the progress while it looks: a long list's rows come once, at the end */}
      <Show when={!props.d.running}>
        <div class="sp-actions">
          <button class="btn btn-primary" type="button" onClick={async () => {
            try { showDownloads(await post<Downloads>('/api/spotify/download', {})); setSent(props.d.key); toast(t('spotify.downloading', { name: props.d.name })); }
            catch (e) { if (!isPairing(e)) toast(said(e), 'err'); }
          }}><Icon name="download" /><span>{t('spotify.download')}</span></button>
          <button class={['btn', { 'is-busy': adding() }]} type="button" disabled={adding()} onClick={async () => {
            setAdding(true);
            try {
              const r = await post<{ id: string }>('/api/spotify/youtube', {}, { timeout: 130000 });
              setMade({ key: props.d.key, id: r.id });
              toast(t('spotify.added', { name: props.d.name }));
            } catch (e) { if (!isPairing(e)) toast(said(e), 'err'); }
            finally { setAdding(false); }
          }}><Icon name="playlist" /><span>{t('spotify.addToYouTube')}</span></button>
          <span class="sp-made">
            <Show when={!adding()} fallback={t('spotify.adding')}>
              <Show when={made()?.key === props.d.key ? made() : null}>
                {(m) => <a href={`https://music.youtube.com/playlist?list=${encodeURIComponent(m().id)}`} target="_blank" rel="noopener">{t('spotify.openIt')}</a>}
              </Show>
            </Show>
          </span>
        </div>
        <Show when={sent() === props.d.key}>
          <p class="help"><Html html={th('spotify.downloadsWhere', { link: html(`<a class="link" href="#youtube">${esc(`YouTube › ${t('downloads.title')}`)}</a>`) })} /></p>
        </Show>
        {group(t('spotify.check'), t('spotify.checkHelp'), unsure(), true)}
        {group(t('spotify.missing'), '', missing(), true)}
        {group(t('spotify.found'), '', found(), !unsure().length && !missing().length)}
      </Show>
    </>
  );
}

function SongRow(props: { song: Song; index: number }) {
  const art = () => (props.song.pick >= 0 ? props.song.found[props.song.pick]?.art ?? null : null);
  return (
    <div class="row dl-row sp-row">
      <Show when={art()} fallback={<span class="tile t-music"><Icon name="note" /></span>}>{(a) => <span class="dl-cover"><img src={a()} alt="" loading="lazy" /></span>}</Show>
      <div class="row-main">
        <div class="row-title">{props.song.title}</div>
        <div class="row-sub">{props.song.artists}{props.song.durationMs ? ` · ${fmtTime(props.song.durationMs)}` : ''}</div>
        <Show when={props.song.found.length} fallback={<div class="row-sub sp-none">{props.song.state === 'failed' ? t('spotify.couldntLook') : t('spotify.notOnYouTube')}</div>}>
          <label class="select sp-select">
            <select aria-label={t('spotify.pickFor', { name: props.song.title })} onChange={async (e) => {
              const pick = Number(e.currentTarget.value), i = props.index;
              try {
                await post('/api/spotify/pick', { song: i, pick });
                const d = imp.data();
                if (d) imp.set({ ...d, songs: d.songs.map((s, k) => (k === i ? { ...s, pick } : s)) });
              } catch (err) { if (!isPairing(err)) toast(said(err), 'err'); }
            }}>
              <For each={props.song.found} keyed={(c) => c.id}>
                {(c, k) => <option value={k()} selected={props.song.pick === k()}>{c().title} · {c().subtitle}{c().durationSec > 0 ? ` · ${fmtDur(c().durationSec)}` : ''}{c().kind === 'video' ? ` · ${t('spotify.video')}` : ''}</option>}
              </For>
              <option value="-1" selected={props.song.pick < 0}>{t('spotify.skip')}</option>
            </select>
            <Icon name="down" />
          </label>
        </Show>
      </div>
    </div>
  );
}
