// From Spotify: a public playlist's link (Spotify's embed page: its first 100 songs), or a file exported
// from Spotify read here (Exportify's .csv, other tools' .csv, or Playlist1.json / YourLibrary.json from
// Spotify's own data download). The Rondo looks for each song on YouTube Music (title, artists and length):
// the unsure ones come first, each with what was found and Skip; the sure ones are picked already. Then
// the songs picked go to the card as a playlist, or become a private playlist in the YouTube Music account.
import { createSignal, For, onSettled, Show } from 'solid-js';
import { del, get, isPairing, post, said } from '../../lib/api';
import { esc, fmtDur, fmtTime } from '../../lib/format';
import { html, t, th } from '../../lib/i18n';
import { resource } from '../../lib/resource';
import { onPairAgain, route } from '../../lib/state';
import { Icon } from '../../ui/icons';
import { Loaded } from '../../ui/kit';
import { Html, openSheet } from '../../ui/sheet';
import { toast } from '../../ui/toast';
import { showDownloads, type Downloads } from './Downloads';

type Found = { id: string; kind: 'song' | 'video'; title: string; subtitle: string; durationSec: number; art: string | null };
type Song = { title: string; artists: string; album: string; durationMs: number; state: 'waiting' | 'found' | 'unsure' | 'missing' | 'failed'; pick: number; found: Found[] };
type Import = { key: string; name: string; cover: string | null; limited: boolean; running: boolean; done: number; total: number; songs: Song[] };
type FileSong = { title: string; artists: string; album?: string; durationMs?: number; isrc?: string };

const imp = resource(() => get<Import>('/api/spotify'));
onPairAgain(imp.clear);
// the YouTube Music playlist made from it (its id), shown under the buttons
const [made, setMade] = createSignal<{ key: string; id: string } | null>(null);
const [sent, setSent] = createSignal<string | null>(null);  // the import whose download started (its progress: YouTube › Downloads)
let timer = 0;
async function loadImport() {
  clearTimeout(timer);
  const d = await imp.load();
  if (route() === 'youtube' && d?.running) timer = window.setTimeout(loadImport, 1500);
}

// ---- reading a file ----
// a .csv's rows (quoted cells, "" inside them, a line break inside quotes)
export function csvRows(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
// a length as a file has it: milliseconds ("Duration (ms)"), m:ss, or seconds
export function spMs(v: string | undefined, header: string): number {
  const s = String(v || '').trim();
  if (/^\d+(:\d\d)+$/.test(s)) return s.split(':').reduce((a, x) => a * 60 + Number(x), 0) * 1000;
  const n = Number(s);
  if (!n || n < 0) return 0;
  return /ms|milli/.test(header) || n > 30000 ? Math.round(n) : Math.round(n * 1000);
}
// a file's playlists
export function spotifyFile(fileName: string, text: string): { name: string; songs: FileSong[] }[] {
  text = text.replace(/^﻿/, '');
  const base = fileName.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim() || 'Spotify';
  const lists: { name: string; songs: FileSong[] }[] = [];
  if (/^\s*[{[]/.test(text)) {
    const j = JSON.parse(text);
    for (const p of j.playlists || []) {  // Playlist1.json
      const songs = (p.items || []).map((x: any) => x && x.track).filter((x: any) => x && x.trackName)
        .map((x: any) => ({ title: x.trackName, artists: x.artistName || '', album: x.albumName || '' }));
      if (songs.length) lists.push({ name: p.name || base, songs });
    }
    const liked = (j.tracks || []).filter((x: any) => x && x.track).map((x: any) => ({ title: x.track, artists: x.artist || '', album: x.album || '' }));  // YourLibrary.json
    if (liked.length) lists.push({ name: t('spotify.likedSongs'), songs: liked });
    return lists;
  }
  const first = text.split(/\r?\n/, 1)[0] || '';
  const count = (c: string) => first.split(c).length;
  const sep = count(';') > count(',') ? ';' : count('\t') > count(',') ? '\t' : ',';
  const rows = csvRows(text, sep);
  const head = (rows.shift() || []).map((h) => h.trim().toLowerCase());
  const col = (...res: RegExp[]) => head.findIndex((h) => res.some((r) => r.test(h)));
  const ti = col(/^track ?name$/, /^title$/, /^song( ?name)?$/, /^track$/, /^name$/);
  const ai = col(/^artist ?name/, /^artists?$/);
  const al = col(/^album( ?name)?$/);
  const di = col(/duration/, /^length$/, /^time$/);
  const ii = col(/^isrc$/);
  const pi = col(/^playlist( ?name)?$/);
  if (ti < 0) return lists;
  const by = new Map<string, FileSong[]>();
  for (const r of rows) {
    const title = (r[ti] || '').trim();
    if (!title) continue;
    const name = (pi >= 0 && (r[pi] || '').trim()) || base;
    if (!by.has(name)) by.set(name, []);
    by.get(name)!.push({ title, artists: ai >= 0 ? (r[ai] || '').trim() : '', album: al >= 0 ? (r[al] || '').trim() : '', durationMs: di >= 0 ? spMs(r[di], head[di]!) : 0, isrc: ii >= 0 ? (r[ii] || '').trim() : '' });
  }
  for (const [name, songs] of by) lists.push({ name, songs });
  return lists;
}
// a file with several playlists: which one
function chooseList(lists: { name: string; songs: FileSong[] }[]): Promise<{ name: string; songs: FileSong[] } | null> {
  return new Promise((resolve) => {
    let answer: { name: string; songs: FileSong[] } | null = null;
    openSheet((close) => (
      <>
        <h2>{t('spotify.choose')}</h2>
        <p>{t('spotify.chooseText', { count: lists.length })}</p>
        <div class="group sp-choose">
          <For each={lists}>
            {(l) => (
              <button class="row" type="button" onClick={() => { answer = l; close(); }}>
                <span class="tile t-playlists"><Icon name="playlist" /></span>
                <div class="row-main"><div class="row-title">{l.name}</div><div class="row-sub">{t('spotify.songCount', { count: l.songs.length })}</div></div>
              </button>
            )}
          </For>
        </div>
        <div class="sheet-actions"><button class="btn" type="button" onClick={close}>{t('common.cancel')}</button></div>
      </>
    ), () => resolve(answer));
  });
}

async function start(path: string, body: unknown) {
  try {
    imp.set(await post<Import>(path, body, { timeout: 60000 }));
    setMade(null);
    void loadImport();
  } catch (e) { if (!isPairing(e)) toast(said(e), 'err'); }
}

export function SpotifySection() {
  onSettled(() => { void loadImport(); return () => clearTimeout(timer); });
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
  let input!: HTMLInputElement;
  return (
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
        <label class="btn sp-file">
          <Icon name="file" /><span>{t('spotify.openFile')}</span>
          <input type="file" accept=".csv,.json,.txt,text/csv,application/json" hidden onChange={async (e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (!file) return;
            let lists;
            try { lists = spotifyFile(file.name, await file.text()); } catch { return toast(t('spotify.couldntRead'), 'err'); }
            if (!lists.length) return toast(t('spotify.noSongs'), 'err');
            const list = lists.length > 1 ? await chooseList(lists) : lists[0]!;
            if (list) await start('/api/spotify/file', { name: list.name, songs: list.songs.slice(0, 5000) });
          }} />
        </label>
      </form>
    </div>
  );
}

function Review(props: { d: Import }) {
  const picked = () => props.d.songs.filter((s) => s.pick >= 0);
  const firstArt = () => { const p = picked()[0]; return p ? p.found[p.pick]?.art ?? null : null; };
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
            <div class="row-sub">{props.d.running ? t('spotify.looking', { done: String(props.d.done), total: String(props.d.total) }) : t('spotify.picked', { picked: String(picked().length), count: props.d.total })}</div>
            <Show when={props.d.running}><div class="dl-bar"><span style={{ width: `${Math.round((100 * props.d.done) / Math.max(1, props.d.total))}%` }} /></div></Show>
          </div>
          <button class="btn btn-sm btn-quiet" type="button" aria-label={t('spotify.startOver')} onClick={async () => {
            try { imp.set(await del<Import>('/api/spotify')); setMade(null); } catch (e) { if (!isPairing(e)) toast(said(e), 'err'); }
          }}><Icon name="close" /></button>
        </div>
        <Show when={props.d.limited}><div class="row-empty sp-limited">{t('spotify.limited')}</div></Show>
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
