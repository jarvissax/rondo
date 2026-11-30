// The library on the card (GET /api/library): songs and videos, what's being watched, and the page's
// choices (the tab, the sort, the search), kept while the page is open
import { createMemo, createRoot, createSignal } from 'solid-js';
import { get, isPairing, post, reason } from '../../lib/api';
import { collator, fileName, fold, store } from '../../lib/format';
import { L, t } from '../../lib/i18n';
import { onPairAgain, setPlayer, status, type Player } from '../../lib/state';
import { toast } from '../../ui/toast';

export type Song = {
  path: string; title: string; artist?: string; album?: string; albumArtist?: string; genre?: string; year?: number; disc?: number; track?: number;
  durationSec?: number; size?: number; art?: boolean; modified?: number; plays?: number; lastPlayed?: number; rating?: number;
  video?: boolean; key?: string;
};
export type Watching = { path: string; atText?: string; leftText?: string; lastPlayed: number };
export type Library = { songs: Song[]; videos: Song[]; watching?: Watching[]; scanning?: boolean; [k: string]: unknown };

// the music Rondo plays (core/library.cpp kAudio): every common format, lossy and lossless
export const AUDIO = ['flac', 'mp3', 'm4a', 'm4b', 'aac', 'ogg', 'oga', 'opus', 'wav', 'w64', 'aif', 'aiff', 'aifc', 'wma',
  'ape', 'wv', 'ac3', 'eac3', 'ec3', 'dts', 'mka', 'dsf', 'dff', 'tta', 'tak', 'mpc', 'amr', 'awb', 'mp2', 'caf', 'au'];
export const VIDEO = ['mp4', 'm4v', 'mov', 'mkv', '3gp', 'webm'];
export const PHOTOS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'];
export const ALLOWED = [...AUDIO, ...VIDEO, ...PHOTOS, 'lrc'];
// what can go anywhere on the card from the Files tab: pictures, subtitles, playlists too
export const ALLOWED_FILES = [...ALLOWED, 'srt', 'ass', 'vtt', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'm3u8', 'm3u'];
export const extOf = (n: string) => (n.split('.').pop() || '').toLowerCase();

export type Kind = 'songs' | 'videos' | 'albums' | 'playlists' | 'books' | 'photos' | 'files';
export const [library, setLibrary] = createSignal<Library | null>(null);
export const [libError, setLibError] = createSignal<unknown>(null);
export const [kind, setKindSignal] = createSignal<Kind>('songs');
export const [musicKind, setMusicKind] = createSignal<'songs' | 'albums' | 'playlists'>('songs');
export const [sort, setSortSignal] = createSignal(store.get('rondo_sort') || 'title');
export const [query, setQuery] = createSignal('');
onPairAgain(() => { setLibrary(null); setLibError(null); });

export const setSort = (v: string) => { setSortSignal(v); store.set('rondo_sort', v); };

// each song's words for the search, a video marked as one
function prep(lib: Library): Library {
  for (const s of lib.songs) s.key = fold(`${s.title} ${s.artist} ${s.album} ${s.albumArtist || ''} ${s.genre || ''} ${s.year || ''} ${fileName(s.path)}`);
  for (const v of lib.videos) { v.video = true; v.key = fold(`${v.title} ${fileName(v.path)}`); }
  return lib;
}
export async function loadLibrary(): Promise<void> {
  try {
    const lib = prep(await get<Library>('/api/library', { timeout: 45000 }));
    setLibrary(lib);
    setLibError(null);
    if (lib.scanning) watchScan();
  } catch (e) { if (!isPairing(e)) setLibError(() => e); }
}

// a scan on the Rondo (Rescan, or after uploads): asked every 2 s until it's done, then how many came
let scanTimer = 0;
const afterScan: (() => void)[] = [];
export const onScanned = (f: () => void) => { afterScan.push(f); };
export function watchScan() {
  clearTimeout(scanTimer);
  const lib = library();
  if (lib && !lib.scanning) setLibrary({ ...lib, scanning: true });
  const before = lib ? lib.songs.length + lib.videos.length : 0;
  const check = async () => {
    if (document.hidden) { scanTimer = window.setTimeout(check, 2000); return; }
    try {
      const now = await get<Library>('/api/library', { timeout: 45000 });
      if (now.scanning) { scanTimer = window.setTimeout(check, 2000); return; }
      setLibrary(prep(now));
      for (const f of afterScan) f();
      const added = now.songs.length + now.videos.length - before;
      toast(added > 0 ? t('library.updated', { count: added }) : t('library.upToDate'));
    } catch (e) { if (!isPairing(e)) scanTimer = window.setTimeout(check, 4000); }
  };
  scanTimer = window.setTimeout(check, 1500);
}
export async function rescan() {
  try { await post('/api/library/rescan'); watchScan(); }
  catch (e) { if (!isPairing(e)) toast(t('library.couldntScan', { reason: reason(e) }), 'err'); }
}

const byPath = createRoot(() => createMemo(() => {
  const m = new Map<string, Song>();
  const lib = library();
  if (lib) { for (const s of lib.songs) m.set(s.path, s); for (const v of lib.videos) m.set(v.path, v); }
  return m;
}));
export const songByPath = (p: string) => byPath().get(p);
const watching = createRoot(() => createMemo(() => new Map((library()?.watching || []).map((w) => [w.path, w]))));
// where a card video was left on the Rondo, undefined: not started
export const watchingOf = (it: Song) => watching().get(it.path);

// sorts that only songs have (tags, listening); and one only videos have: Continue watching
export const SONG_SORTS = ['artist', 'album', 'albumArtist', 'genre', 'year', 'plays', 'played', 'rating'];
export const VIDEO_SORTS = ['watching'];
export const sortKey = () => (kind() === 'videos' ? (SONG_SORTS.includes(sort()) ? 'title' : sort()) : VIDEO_SORTS.includes(sort()) ? 'title' : sort());

const stars = (n: number) => '★'.repeat(n) + '☆'.repeat(5 - n);
export function dateGroup(ms?: number) {
  if (!ms) return t('library.group.earlier');
  const now = new Date(), d = new Date(ms);
  const day = 86400000, start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ms >= start) return t('library.group.today');
  if (ms >= start - day) return t('library.group.yesterday');
  if (ms >= start - 6 * day) return t('library.group.thisWeek');
  if (ms >= start - 29 * day) return t('library.group.thisMonth');
  return d.toLocaleDateString(L.code, { month: 'long', year: 'numeric' });
}

export type Header = { h: string; sub: string };
export type Row = Song | Header;
export const isHeader = (r: Row): r is Header => (r as Header).h !== undefined;

// the songs (or videos) as the search and sort have them, with a heading where a group starts
export function buildRows(lib: Library, k: 'songs' | 'videos', s: string, q: string): { rows: Row[]; count: number } {
  const src = k === 'songs' ? lib.songs : lib.videos;
  const words = fold(q.trim());
  let items = words ? src.filter((x) => words.split(/\s+/).every((w) => (x.key || '').includes(w))) : src.slice();
  // the listening sorts show only what has been listened to (rated)
  if (s === 'plays' || s === 'played') items = items.filter((x) => (x.plays || 0) > 0);
  if (s === 'rating') items = items.filter((x) => (x.rating || 0) > 0);
  if (s === 'watching') items = items.filter((x) => watchingOf(x));
  const byTitle = (a: Song, b: Song) => collator.compare(a.title || fileName(a.path), b.title || fileName(b.path));
  const emptyLast = (a?: string, b?: string) => Number(!a) - Number(!b) || collator.compare(a || '', b || '');
  const n = (v?: number) => v || 0;
  const cmp: Record<string, (a: Song, b: Song) => number> = {
    title: byTitle,
    artist: (a, b) => emptyLast(a.artist, b.artist) || emptyLast(a.album, b.album) || n(a.track) - n(b.track) || byTitle(a, b),
    album: (a, b) => emptyLast(a.album, b.album) || n(a.disc) - n(b.disc) || n(a.track) - n(b.track) || byTitle(a, b),
    albumArtist: (a, b) => emptyLast(a.albumArtist || a.artist, b.albumArtist || b.artist) || emptyLast(a.album, b.album) || n(a.disc) - n(b.disc) || n(a.track) - n(b.track) || byTitle(a, b),
    genre: (a, b) => emptyLast(a.genre, b.genre) || emptyLast(a.artist, b.artist) || byTitle(a, b),
    year: (a, b) => n(b.year) - n(a.year) || emptyLast(a.album, b.album) || n(a.track) - n(b.track) || byTitle(a, b),
    added: (a, b) => n(b.modified) - n(a.modified) || byTitle(a, b),
    plays: (a, b) => n(b.plays) - n(a.plays) || n(b.lastPlayed) - n(a.lastPlayed) || byTitle(a, b),
    played: (a, b) => n(b.lastPlayed) - n(a.lastPlayed) || byTitle(a, b),
    rating: (a, b) => n(b.rating) - n(a.rating) || n(b.plays) - n(a.plays) || byTitle(a, b),
    watching: (a, b) => (watchingOf(b)?.lastPlayed ?? 0) - (watchingOf(a)?.lastPlayed ?? 0) || byTitle(a, b),
  };
  items.sort(cmp[s] || byTitle);
  const rows: Row[] = [];
  let last: string | null = null;
  for (const it of items) {
    let label: string | null = null, sub = '';
    if (s === 'added') label = dateGroup(it.modified);
    else if (k === 'songs' && s === 'title') { const c = fold(it.title || fileName(it.path)).charAt(0).toUpperCase(); label = /[A-Z]/.test(c) ? c : '#'; }
    else if (s === 'artist') label = it.artist || t('common.unknownArtist');
    else if (s === 'album') { label = it.album || t('common.unknownAlbum'); sub = it.album ? [it.albumArtist || it.artist, it.year || ''].filter(Boolean).join(' · ') : ''; }
    else if (s === 'albumArtist') label = it.albumArtist || it.artist || t('common.unknownArtist');
    else if (s === 'genre') label = it.genre || t('library.noGenre');
    else if (s === 'year') label = it.year ? String(it.year) : t('library.noYear');
    else if (s === 'played') label = dateGroup(it.lastPlayed);
    else if (s === 'rating') label = stars(it.rating || 0);
    if (label !== null && label !== last) { rows.push({ h: label, sub }); last = label; }
    rows.push(it);
  }
  return { rows, count: items.length };
}

// what plays now on the card, as a key a row compares with (changes only when the song does)
export const playingKey = createRoot(() => createMemo(() => {
  const p = status()?.player;
  if (!p || p.source !== 'device') return '';
  return p.path ? `p:${p.path}` : `t:${p.title}|${p.subtitle || ''}`;
}));
export function isPlaying(it: Song) {
  const k = playingKey();
  if (!k) return false;
  if (k.startsWith('p:')) return k === `p:${it.path}`;
  const [title, sub] = k.slice(2).split('|');
  return title === (it.title || fileName(it.path)) && (!it.artist || (sub || '').startsWith(it.artist));
}

export async function playItem(it: Song): Promise<boolean> {
  try {
    setPlayer(await post<Player>('/api/player/play', { path: it.path }));
    toast(t('common.playingOnRondo', { name: it.title || fileName(it.path) }));
    return true;
  } catch (e) {
    if (!isPairing(e)) toast(t('common.couldntPlayIt', { reason: reason(e) }), 'err');
    return false;
  }
}
// these songs in a random order on the Rondo; done: what the toast says once they play
export async function shufflePaths(paths: string[], done: string) {
  const q = paths.filter((p) => byPath().has(p));
  if (!q.length) return toast(t('library.noSongsToShuffle'), 'err');
  for (let i = q.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [q[i], q[j]] = [q[j]!, q[i]!]; }
  try {
    setPlayer(await post<Player>('/api/player/play', { path: q[0], queue: q }));
    toast(done);
  } catch (e) { if (!isPairing(e)) toast(t('library.couldntPlayThem', { reason: reason(e) }), 'err'); }
}
// a song or video gone from the card (and from every playlist: the playlists are asked again)
export function removeFromLibrary(it: Song) {
  const lib = library();
  if (!lib) return;
  setLibrary({ ...lib, songs: lib.songs.filter((s) => s.path !== it.path), videos: lib.videos.filter((v) => v.path !== it.path) });
  forgetPlaylists();
}
// set by playlists.tsx: its cache dropped (a song left the card, a downloaded playlist went)
let forgetter: () => void = () => {};
export const onForgetPlaylists = (f: () => void) => { forgetter = f; };
export const forgetPlaylists = () => forgetter();
