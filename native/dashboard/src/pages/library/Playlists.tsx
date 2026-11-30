// Playlists (.m3u8 files in the card's Playlists folder) and smart playlists (songs picked by rules,
// worked out by the Rondo whenever they're opened: core/smart.h). A downloaded YouTube Music playlist
// follows YouTube's and isn't edited here.
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { api, del, get, isPairing, post, reason, type ApiError } from '../../lib/api';
import { collator, fileName, fmtDur, fold } from '../../lib/format';
import { html, L, t, th } from '../../lib/i18n';
import { onPairAgain, setPlayer, type Player } from '../../lib/state';
import { Art, artUrl, photoUrl } from '../../ui/art';
import { Icon } from '../../ui/icons';
import { confirmSheet, Html, openSheet, promptSheet } from '../../ui/sheet';
import { toast } from '../../ui/toast';
import { deleteListSheet } from '../youtube/Downloads';
import { isPlaying, library, loadLibrary, onForgetPlaylists, query, shufflePaths, songByPath, type Song } from './state';

export type Playlist = { name: string; title?: string; paths: string[]; missing: number; durationSec?: number; cover?: string; youtube?: boolean; ytId?: string };
type Rule = { field: string; op: string; value: string | number };
export type Smart = { name: string; title?: string; match: 'all' | 'any'; rules: Rule[]; sort: string; limit: number; count: number; durationSec?: number };

export const [playlists, setPlaylists] = createSignal<Playlist[] | null>(null);
const [smart, setSmart] = createSignal<Smart[]>([]);
export const [openName, setOpenName] = createSignal<string | null>(null);
export const [openSmart, setOpenSmart] = createSignal<string | null>(null);
onPairAgain(() => { setPlaylists(null); setOpenName(null); setOpenSmart(null); });
onForgetPlaylists(() => setPlaylists(null));

const plTime = (sec: number) => (sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min` : `${Math.round(sec / 60)} min`);
export const plSub = (p: Playlist) => [t('common.songs', { count: p.paths.length - p.missing }), p.durationSec ? plTime(p.durationSec) : '', p.missing ? t('playlists.missing', { count: p.missing }) : ''].filter(Boolean).join(' · ');

export async function loadPlaylists(): Promise<Playlist[]> {
  try {
    const [pl, sm] = await Promise.all([get<{ playlists: Playlist[] }>('/api/playlists'), get<{ playlists?: Smart[] }>('/api/smart').catch(() => ({ playlists: [] }))]);
    setPlaylists(pl.playlists);
    setSmart(sm.playlists || []);
    return pl.playlists;
  } catch (e) {
    if (!isPairing(e)) toast(t('playlists.couldntRead', { reason: reason(e) }), 'err');
    const now = playlists() || [];
    setPlaylists(now);
    return now;
  }
}
function keep(p: Playlist, oldName = p.name) {
  const all = (playlists() || []).filter((x) => x.name !== oldName);
  setPlaylists([...all, p].sort((a, b) => collator.compare(a.name, b.name)));
}
export async function savePlaylist(name: string, change: Record<string, unknown>): Promise<Playlist | null> {
  try {
    const p = await api<Playlist>('PUT', `/api/playlists?name=${encodeURIComponent(name)}`, change);
    keep(p, name);
    return p;
  } catch (e) {
    if (!isPairing(e)) toast(t('playlists.couldntSave', { reason: reason(e) }), 'err');
    return null;
  }
}
export async function newPlaylist(paths: string[] = []): Promise<Playlist | null> {
  const name = await promptSheet({ title: t('playlists.new'), action: t('playlists.create'), placeholder: t('common.name') });
  if (!name) return null;
  try {
    const p = await post<Playlist>('/api/playlists', { name, paths });
    keep(p);
    toast(paths.length ? t('playlists.addedTo', { name: p.name }) : t('common.made', { name: p.name }));
    return p;
  } catch (e) {
    if (!isPairing(e)) toast(t('playlists.couldntMake', { reason: reason(e) }), 'err');
    return null;
  }
}
async function playList(name: string, paths: string[], from?: string) {
  const onCard = paths.filter((x) => songByPath(x));
  if (!onCard.length) return;
  try {
    setPlayer(await post<Player>('/api/player/play', { path: from || onCard[0], queue: onCard }));
    toast(t('common.playingOnRondo', { name }));
  } catch (e) { if (!isPairing(e)) toast(t('common.couldntPlayIt', { reason: reason(e) }), 'err'); }
}
const matches = (q: string, s: string) => { const w = fold(q.trim()); return !w || w.split(/\s+/).every((x) => fold(s).includes(x)); };

// a song row in a playlist (or a smart one)
function SongRow(props: { path: string; acts?: any; onPlay: () => void; class?: string }) {
  const s = () => songByPath(props.path);
  return (
    <Show when={s()} fallback={
      <div class="song pl-song is-missing" role="listitem">
        <span class="art"><Icon name="note" /></span>
        <span class="s-main"><span class="s-title">{fileName(props.path)}</span><span class="s-sub">{t('playlists.notOnCard')}</span></span>
        <span class="s-acts">{props.acts}</span>
      </div>
    }>
      {(song) => (
        <div class={['song', props.class, { 'is-playing': isPlaying(song()) }]} role="listitem" onClick={(e) => { if (!(e.target as Element).closest('button')) props.onPlay(); }}>
          <Art url={song().art ? artUrl(props.path, 96) : null} glyph="note" lazy />
          <span class="s-main"><span class="s-title">{song().title || fileName(props.path)}</span><span class="s-sub">{[song().artist, song().album].filter(Boolean).join(' · ')}</span></span>
          <span class="s-time">{fmtDur(song().durationSec)}</span>
          <Show when={props.acts}><span class="s-acts">{props.acts}</span></Show>
        </div>
      )}
    </Show>
  );
}

// the Playlists tab: a playlist open, a smart one open, or the list of both
export function PlaylistsView() {
  return (
    <Show when={playlists()} fallback={<For each={[1, 2, 3]}>{() => <div class="lib-skel" />}</For>}>
      {(all) => (
        <Show when={!openSmart()} fallback={<SmartView />}>
          <Show when={openName() ? all().find((x) => x.name === openName()) : undefined} fallback={<List all={all()} />}>
            {(p) => <PlaylistView p={p()} />}
          </Show>
        </Show>
      )}
    </Show>
  );
}

function List(props: { all: Playlist[] }) {
  const shown = createMemo(() => props.all.filter((p) => matches(query(), p.title || p.name)));
  const shownSmart = createMemo(() => smart().filter((p) => matches(query(), p.title || p.name)));
  return (
    <>
      <div class="song pl-row pl-new" role="listitem" onClick={async () => { const made = await newPlaylist(); if (made) setOpenName(made.name); }}>
        <span class="art art-add"><Icon name="plus" /></span>
        <span class="s-main"><span class="s-title">{t('playlists.new')}</span></span>
      </div>
      <For each={shown()} keyed={(p) => p.name} fallback={
        <Show when={props.all.length}><div class="lib-empty"><h3>{t('common.noMatches')}</h3><p>{t('playlists.noMatch', { query: query().trim() })}</p></div></Show>
      }>
        {(p) => (
          <div class="song pl-row" role="listitem" onClick={(e) => { if (!(e.target as Element).closest('button')) setOpenName(p().name); }}>
            <Art url={p().cover ? photoUrl(p().cover!, 96) : null} glyph="playlist" lazy />
            <span class="s-main"><span class="s-title">{p().title || p().name}</span><span class="s-sub">{(p().youtube ? 'YouTube Music · ' : '') + plSub(p())}</span></span>
            <span class="s-acts">
              <Show when={p().paths.length > p().missing}>
                <button class="ib ib-sm" type="button" aria-label={t('common.playNameOnRondo', { name: p().title || p().name })} onClick={() => void playList(p().title || p().name, p().paths)}><Icon name="play" /></button>
              </Show>
              <button class="ib ib-sm" type="button" aria-label={t('playlists.openName', { name: p().title || p().name })} onClick={() => setOpenName(p().name)}><Icon name="chevron" /></button>
            </span>
          </div>
        )}
      </For>
      <div class="lhdr" role="heading" aria-level="3">{t('smart.title')}</div>
      <div class="song pl-row pl-new" role="listitem" onClick={() => editSmart(null)}>
        <span class="art art-add"><Icon name="plus" /></span>
        <span class="s-main"><span class="s-title">{t('smart.new')}</span><span class="s-sub">{t('smart.newSub')}</span></span>
      </div>
      <For each={shownSmart()} keyed={(p) => p.name}>
        {(p) => (
          <div class="song pl-row" role="listitem" onClick={(e) => { if (!(e.target as Element).closest('button')) { setOpenSmart(p().name); setOpenName(null); } }}>
            <span class="art"><Icon name="bolt" /></span>
            <span class="s-main"><span class="s-title">{p().name}</span><span class="s-sub">{smSub(p())}</span></span>
            <span class="s-acts">
              <Show when={p().count}><button class="ib ib-sm" type="button" aria-label={t('common.playNameOnRondo', { name: p().name })} onClick={() => void playSmart(p())}><Icon name="play" /></button></Show>
              <button class="ib ib-sm" type="button" aria-label={t('smart.editName', { name: p().name })} onClick={() => editSmart(p())}><Icon name="gear" /></button>
            </span>
          </div>
        )}
      </For>
    </>
  );
}

function PlaylistView(props: { p: Playlist }) {
  const p = () => props.p;
  const yt = () => !!p().youtube;  // a downloaded YouTube Music playlist: it follows YouTube's, not edited here
  const playable = () => p().paths.length > p().missing;
  const name = () => p().title || p().name;
  const move = async (i: number, d: number) => {
    const paths = p().paths.slice(), j = i + d;
    if (j < 0 || j >= paths.length) return;
    [paths[i], paths[j]] = [paths[j]!, paths[i]!];
    await savePlaylist(p().name, { paths });
  };
  return (
    <>
      <div class="pl-head">
        <button class="btn btn-sm btn-quiet" type="button" onClick={() => setOpenName(null)}><Icon name="chevron" class="i flip" /><span>{t('common.playlists')}</span></button>
        <h2>{name()}</h2>
        <p>{(yt() ? 'YouTube Music · ' : '') + plSub(p())}</p>
        <div class="pl-acts">
          <button class="btn btn-primary btn-sm" type="button" disabled={!playable()} onClick={() => void playList(name(), p().paths)}><Icon name="play" /><span>{t('common.playOnRondo')}</span></button>
          <button class="btn btn-sm" type="button" disabled={!playable()} onClick={() => void shufflePaths(p().paths, t('library.shufflingName', { name: name() }))}><Icon name="shuffle" /><span>{t('library.shuffle')}</span></button>
          <Show when={yt()} fallback={
            <>
              <button class="btn btn-sm" type="button" onClick={() => addSongsSheet(p().name)}><Icon name="plus" /><span>{t('playlists.addSongs')}</span></button>
              <button class="btn btn-sm" type="button" onClick={async () => {
                const next = await promptSheet({ title: t('playlists.renameTitle'), value: p().name, action: t('common.rename') });
                if (!next || next === p().name) return;
                const saved = await savePlaylist(p().name, { name: next });
                if (saved) setOpenName(saved.name);
              }}>{t('common.rename')}</button>
            </>
          }>
            <Show when={p().ytId && !p().ytId!.startsWith('spotify')}>
              <button class="btn btn-sm" type="button" onClick={async () => {
                try { await post(`/api/downloads/playlist?id=${encodeURIComponent(p().ytId!)}`, {}); toast(t('playlists.updating', { name: p().title ?? '' })); }
                catch (e2) { if (!isPairing(e2)) toast(t('common.couldntUpdateIt', { reason: reason(e2) }), 'err'); }
              }}><Icon name="refresh" /><span>{t('playlists.updateDownload')}</span></button>
            </Show>
          </Show>
          <button class="btn btn-sm btn-red-text" type="button" onClick={async () => {
            const title = name();
            // a downloaded one: its songs can go too
            const how = p().youtube ? await deleteListSheet(title) : (await confirmSheet({ title: t('common.deleteName', { name: title }), text: t('playlists.deleteText'), action: t('common.delete') })) ? 'keep' : null;
            if (!how) return;
            try {
              await del(`/api/playlists?name=${encodeURIComponent(p().name)}${how === 'songs' ? '&songs=1' : ''}`);
              const gone = p().name;
              setPlaylists((all) => (all || []).filter((x) => x.name !== gone));
              setOpenName(null);
              if (how === 'songs') void loadLibrary();
              toast(how === 'songs' ? t('playlists.deletedWithSongs', { name: title }) : t('common.deletedName', { name: title }));
            } catch (e2) { if (!isPairing(e2)) toast(t('common.couldntDeleteIt', { reason: reason(e2) }), 'err'); }
          }}><Icon name="trash" /><span>{t('common.delete')}</span></button>
        </div>
      </div>
      <For each={p().paths} keyed={false} fallback={
        yt() ? <div class="lib-empty"><h3>{t('playlists.noSongsYetYt')}</h3><p>{t('playlists.noSongsYetYtText')}</p></div>
          : <div class="lib-empty"><h3>{t('playlists.noSongsYet')}</h3><p>{t('playlists.noSongsYetText')}</p></div>
      }>
        {(path, i) => (
          <SongRow path={path()} class="pl-song" onPlay={() => void playList(name(), p().paths, path())} acts={
            <Show when={!yt()}>
              <button class="ib ib-sm" type="button" aria-label={t('common.moveUp')} disabled={i === 0} onClick={() => void move(i, -1)}><Icon name="up" /></button>
              <button class="ib ib-sm" type="button" aria-label={t('common.moveDown')} disabled={i === p().paths.length - 1} onClick={() => void move(i, 1)}><Icon name="down" /></button>
              <button class="ib ib-sm" type="button" aria-label={t('playlists.removeFrom')} onClick={() => { const paths = p().paths.slice(); paths.splice(i, 1); void savePlaylist(p().name, { paths }); }}><Icon name="close" /></button>
            </Show>
          } />
        )}
      </For>
    </>
  );
}

// pick songs for a playlist: search the card's songs, Add puts one at the end
export function addSongsSheet(name: string) {
  const [q, setQ] = createSignal('');
  const [adding, setAdding] = createSignal<string | null>(null);
  const p = () => (playlists() || []).find((x) => x.name === name);
  const songs = () => {
    const words = fold(q().trim()).split(/\s+/).filter(Boolean);
    return (library()?.songs || []).filter((s) => words.every((w) => (s.key || '').includes(w))).slice(0, 60);
  };
  openSheet((close) => (
    <>
      <h2>{t('playlists.addToName', { name })}</h2>
      <label class="search pick-search"><Icon name="search" /><input type="search" placeholder={t('library.searchAll')} autocomplete="off" aria-label={t('library.searchSongs')} onInput={(e) => setQ(e.currentTarget.value)} /></label>
      <div class="pick-list">
        <For each={songs()} keyed={(s) => s.path} fallback={<p class="pick-none">{q().trim() ? t('playlists.noSongsMatch') : t('playlists.noSongsOnCard')}</p>}>
          {(s) => {
            const has = () => !!p()?.paths.includes(s().path);
            return (
              <div class="pick">
                <span class="s-main"><span class="s-title">{s().title || fileName(s().path)}</span><span class="s-sub">{[s().artist, s().album].filter(Boolean).join(' · ')}</span></span>
                <button class={['btn', 'btn-sm', { 'btn-primary': !has() }]} type="button" disabled={has() || adding() === s().path} onClick={async () => {
                  const pl = p();
                  if (!pl) return close();
                  setAdding(s().path);
                  await savePlaylist(name, { paths: [...pl.paths, s().path] });
                  setAdding(null);
                }}>{has() ? t('common.added') : adding() === s().path ? t('common.adding') : t('common.add')}</button>
              </div>
            );
          }}
        </For>
      </div>
      <div class="sheet-actions"><button class="btn" type="button" onClick={close}>{t('common.done')}</button></div>
    </>
  ));
}

// from a song's details: pick a playlist, or start a new one with it
export async function addToPlaylistSheet(it: Song) {
  await loadPlaylists();
  openSheet((close) => (
    <>
      <h2>{t('playlists.addToA')}</h2>
      <p>“{it.title || fileName(it.path)}”</p>
      <div class="pick-list">
        <For each={(playlists() || []).filter((p) => !p.youtube)} keyed={(p) => p.name}>
          {(p) => {
            const has = () => p().paths.includes(it.path);
            const [busy, setBusy] = createSignal(false);
            return (
              <div class="pick">
                <span class="s-main"><span class="s-title">{p().name}</span><span class="s-sub">{plSub(p())}</span></span>
                <button class={['btn', 'btn-sm', { 'btn-primary': !has() }]} type="button" disabled={has() || busy()} onClick={async () => {
                  setBusy(true);
                  if (await savePlaylist(p().name, { paths: [...p().paths, it.path] })) toast(t('playlists.addedTo', { name: p().name }));
                  setBusy(false);
                }}>{has() ? t('common.added') : t('common.add')}</button>
              </div>
            );
          }}
        </For>
      </div>
      <div class="sheet-actions">
        <button class="btn" type="button" onClick={close}>{t('common.done')}</button>
        <button class="btn btn-primary" type="button" onClick={() => void newPlaylist([it.path])}><Icon name="plus" /><span>{t('playlists.new')}</span></button>
      </div>
    </>
  ));
}

// ---- smart playlists ----
const SM_FIELDS = (): [string, string, 'text' | 'number' | 'date'][] => [
  ['title', t('library.sort.title'), 'text'], ['artist', t('library.sort.artist'), 'text'], ['album', t('library.sort.album'), 'text'], ['albumArtist', t('library.sort.albumArtist'), 'text'],
  ['genre', t('library.sort.genre'), 'text'], ['folder', t('smart.field.folder'), 'text'], ['year', t('library.sort.year'), 'number'], ['rating', t('smart.field.rating'), 'number'],
  ['plays', t('smart.field.plays'), 'number'], ['length', t('smart.field.length'), 'number'], ['added', t('smart.field.added'), 'date'], ['lastPlayed', t('smart.field.lastPlayed'), 'date'],
];
const SM_OPS = (): Record<string, [string, string][]> => ({
  text: [['contains', t('smart.op.contains')], ['is', t('smart.op.is')], ['isNot', t('smart.op.isNot')], ['notContains', t('smart.op.notContains')], ['startsWith', t('smart.op.startsWith')]],
  number: [['atLeast', t('smart.op.atLeast')], ['atMost', t('smart.op.atMost')], ['is', t('smart.op.is')], ['isNot', t('smart.op.isNot')]],
  date: [['inLast', t('smart.op.inLast')], ['notInLast', t('smart.op.notInLast')]],
});
const SM_SORTS = (): [string, string][] => [['artist', t('library.sort.artist')], ['album', t('library.sort.album')], ['title', t('library.sort.title')], ['random', t('smart.sort.random')], ['added', t('library.sort.added')],
  ['lastPlayed', t('library.sort.played')], ['plays', t('library.sort.plays')], ['rating', t('smart.sort.rating')], ['year', t('smart.sort.year')]];
const smKind = (field: string) => (SM_FIELDS().find((x) => x[0] === field) || SM_FIELDS()[0]!)[2];
// "genre contains “Pop”": the field's name without its unit, in lower case
function smRuleText(r: Rule) {
  const field = (SM_FIELDS().find((x) => x[0] === r.field) || [r.field, r.field])[1].replace(/ \(.*\)/, '').toLocaleLowerCase(L.code);
  const op = ((SM_OPS()[smKind(r.field)] || []).find((x) => x[0] === r.op) || [r.op, r.op])[1];
  const value = smKind(r.field) === 'date' ? t('smart.days', { count: Number(r.value) }) : smKind(r.field) === 'text' ? `“${r.value}”` : String(r.value);
  return t('smart.rule', { field, op, value });
}
const smSub = (p: { count: number; durationSec?: number; rules: Rule[]; match: string }) =>
  `${t('common.songs', { count: p.count })}${p.durationSec ? ` · ${fmtDur(p.durationSec)}` : ''} · ${p.rules.map(smRuleText).join(p.match === 'any' ? t('smart.or') : ', ')}`;

async function playSmart(p: Smart, from?: string, paths?: string[]) {
  try {
    const songs = paths ? { paths } : await get<{ paths: string[] }>(`/api/smart/songs?name=${encodeURIComponent(p.name)}`);
    if (!songs.paths.length) return;
    setPlayer(await post<Player>('/api/player/play', { path: from || songs.paths[0], queue: songs.paths }));
    toast(t('common.playingOnRondo', { name: p.title || p.name }));
  } catch (e) { if (!isPairing(e)) toast(t('common.couldntPlayIt', { reason: reason(e) }), 'err'); }
}

function SmartView() {
  const p = () => smart().find((x) => x.name === openSmart());
  const [songs, setSongs] = createSignal<{ paths: string[]; count: number; durationSec?: number; rules: Rule[]; match: string } | null>(null);
  const [error, setError] = createSignal<unknown>(null);
  const load = async (name: string) => {
    setSongs(null);
    try { const s = await get<any>(`/api/smart/songs?name=${encodeURIComponent(name)}`); if (openSmart() === name) setSongs(s); }
    catch (e) { if (!isPairing(e)) setError(() => e); }
  };
  createEffect(() => openSmart(), (n) => { if (n) void load(n); });
  return (
    <Show when={p()}>
      {(pl) => (
        <Show when={songs()} fallback={
          <Show when={error()} fallback={<For each={[1, 2, 3, 4]}>{() => <div class="lib-skel" />}</For>}>
            {(e) => <div class="lib-empty"><h3>{t('smart.couldntRead')}</h3><p>{reason(e())}</p></div>}
          </Show>
        }>
          {(s) => (
            <>
              <div class="pl-head">
                <button class="btn btn-sm" type="button" onClick={() => setOpenSmart(null)}><Icon name="chevron" class="i flip" /><span>{t('common.playlists')}</span></button>
                <h2>{pl().name}</h2>
                <p>{smSub(s())}</p>
                <div class="pl-acts">
                  <Show when={s().count}><button class="btn btn-primary btn-sm" type="button" onClick={() => void playSmart(pl(), undefined, s().paths)}><Icon name="play" /><span>{t('common.playOnRondo')}</span></button></Show>
                  <button class="btn btn-sm" type="button" onClick={() => editSmart(pl())}><Icon name="gear" /><span>{t('smart.editRules')}</span></button>
                  <button class="btn btn-sm btn-red-text" type="button" onClick={async () => {
                    if (!(await confirmSheet({ title: t('common.deleteName', { name: pl().name }), text: t('smart.deleteText'), action: t('common.delete') }))) return;
                    try {
                      setSmart((await del<{ playlists: Smart[] }>(`/api/smart?name=${encodeURIComponent(pl().name)}`)).playlists);
                      setOpenSmart(null);
                      toast(t('common.deletedName', { name: pl().name }));
                    } catch (e2) { if (!isPairing(e2)) toast(t('common.couldntDeleteIt', { reason: reason(e2) }), 'err'); }
                  }}><Icon name="trash" /><span>{t('common.delete')}</span></button>
                </div>
              </div>
              <For each={s().paths.filter((x) => songByPath(x))} fallback={<div class="lib-empty"><h3>{t('smart.noMatch')}</h3><p>{t('smart.noMatchText')}</p></div>}>
                {(path) => <SongRow path={path} onPlay={() => void playSmart(pl(), path, s().paths)} />}
              </For>
            </>
          )}
        </Show>
      )}
    </Show>
  );
}

// The editor: a name, all or any of the rules, the order and a limit; what they pick shows as you go
function editSmart(p: Smart | null) {
  const start = p ? JSON.parse(JSON.stringify({ name: p.name, match: p.match, rules: p.rules, sort: p.sort, limit: p.limit }))
    : { name: '', match: 'all', rules: [{ field: 'genre', op: 'contains', value: '' }], sort: 'artist', limit: 0 };
  const [name, setName] = createSignal<string>(start.name);
  const [match, setMatch] = createSignal<string>(start.match);
  const [rules, setRules] = createSignal<Rule[]>(start.rules);
  const [sortBy, setSortBy] = createSignal<string>(start.sort);
  const [limit, setLimit] = createSignal<number>(start.limit || 0);
  const [previewText, setPreviewText] = createSignal('');
  const [err, setErr] = createSignal('');
  const draft = () => ({ name: name().trim(), match: match(), rules: rules(), sort: sortBy(), limit: limit() });
  let timer = 0, asked = 0;
  const preview = () => {
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
      const mine = ++asked;
      try {
        const r = await post<{ count: number; durationSec?: number }>('/api/smart/preview', { playlist: draft() });
        if (mine === asked) setPreviewText(r.count ? (r.durationSec ? t('smart.previewLength', { count: r.count, length: fmtDur(r.durationSec) }) : t('smart.preview', { count: r.count })) : t('smart.previewNone'));
      } catch (e) { const c = (e as ApiError).code; if (mine === asked) setPreviewText(c && c !== 'pair' ? c : ''); }
    }, 300);
  };
  const setRule = (i: number, change: Partial<Rule>) => { setRules((rs) => rs.map((r, k) => (k === i ? { ...r, ...change } : r))); preview(); };
  const select = (value: string, options: [string, string][], label: string, onChange: (v: string) => void) => (
    <div class="select"><select aria-label={label} onChange={(e) => onChange(e.currentTarget.value)}>
      <For each={options}>{([v, l]) => <option value={v} selected={v === value}>{l}</option>}</For>
    </select><Icon name="down" /></div>
  );
  preview();
  openSheet((close) => (
    <>
      <h2>{p ? t('smart.edit') : t('smart.new')}</h2>
      <form class="sheet-form sm-form" novalidate onSubmit={async (e) => {
        e.preventDefault();
        const d = draft();
        if (!d.name) return setErr(t('smart.typeName'));
        try {
          setSmart((await api<{ playlists: Smart[] }>('PUT', '/api/smart', { playlist: d, oldName: p ? p.name : undefined })).playlists);
          close();
          // the name as the card keeps it (FAT: no : / \ * ? " < > |)
          if (openSmart()) setOpenSmart(d.name.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim());
          toast(t('smart.saved', { name: d.name }));
        } catch (e2) { const c = (e2 as ApiError).code; if (!isPairing(e2)) setErr(c && c !== 'pair' ? c : reason(e2)); }
      }}>
        <label class="field-label" for="smName">{t('common.name')}</label>
        <div class="field-row"><input type="text" id="smName" maxlength={60} value={name()} placeholder={t('smart.namePlaceholder')} autocomplete="off" onInput={(e) => { setName(e.currentTarget.value); setErr(''); preview(); }} /></div>
        <div class="sm-match">
          {/* "Songs that match [all/any] of these rules": the select in the sentence's place */}
          <MatchLine html={th('smart.matchLine', { select: html('\u0002') })}>
            {select(match(), [['all', t('smart.all')], ['any', t('smart.any')]], t('smart.matchLabel'), (v) => { setMatch(v); preview(); })}
          </MatchLine>
        </div>
        <div>
          <For each={rules()} keyed={false}>
            {(r, i) => {
              const kind = () => smKind(r().field);
              return (
                <div class="sm-rule">
                  {select(r().field, SM_FIELDS().map((x) => [x[0], x[1]]), t('smart.field'), (v) => {
                    // a field of another kind takes that kind's first condition and no value
                    const k = smKind(v);
                    if (k !== kind()) setRule(i, { field: v, op: SM_OPS()[k]![0]![0], value: k === 'date' ? 30 : k === 'number' ? (v === 'rating' ? 4 : 0) : '' });
                    else setRule(i, { field: v });
                  })}
                  {select(r().op, SM_OPS()[kind()]!, t('smart.condition'), (v) => setRule(i, { op: v }))}
                  <Show when={kind() === 'text'} fallback={
                    <>
                      <input type="number" value={String(r().value ?? '')} min={kind() === 'date' ? 1 : 0} step="1" aria-label={kind() === 'date' ? t('smart.daysLabel') : t('smart.number')}
                        onInput={(e) => setRule(i, { value: Number(e.currentTarget.value) })} />
                      <Show when={kind() === 'date'}><span class="sm-unit">{t('smart.daysUnit')}</span></Show>
                    </>
                  }>
                    <input type="text" value={String(r().value ?? '')} placeholder={r().field === 'genre' ? 'Pop' : r().field === 'folder' ? 'Music/Jazz' : ''} aria-label={t('smart.value')}
                      onInput={(e) => setRule(i, { value: e.currentTarget.value })} />
                  </Show>
                  <button class="ib ib-sm" type="button" aria-label={t('smart.removeRule')} disabled={rules().length <= 1} onClick={() => { setRules((rs) => rs.filter((_, k) => k !== i)); preview(); }}><Icon name="close" /></button>
                </div>
              );
            }}
          </For>
        </div>
        <button class="btn btn-sm" type="button" disabled={rules().length >= 12} onClick={() => { setRules((rs) => [...rs, { field: 'rating', op: 'atLeast', value: 4 }]); preview(); }}><Icon name="plus" /><span>{t('smart.addRule')}</span></button>
        <div class="sm-match">
          <MatchLine html={th('smart.orderLine', { sort: html('\u0002'), limit: html('\u0003') })}>
            {select(sortBy(), SM_SORTS(), t('smart.order'), (v) => { setSortBy(v); preview(); })}
            <input type="number" min="0" max="5000" step="1" value={limit() || ''} placeholder={t('smart.anyNumber')} aria-label={t('smart.limitLabel')}
              onInput={(e) => { setLimit(Math.max(0, Math.min(5000, parseInt(e.currentTarget.value, 10) || 0))); preview(); }} />
          </MatchLine>
        </div>
        <p class="sm-preview" aria-live="polite">{previewText()}</p>
        <p class="field-err" hidden={!err()}>{err()}</p>
        <div class="sheet-actions">
          <button class="btn" type="button" onClick={close}>{t('common.cancel')}</button>
          <button class="btn btn-primary" type="submit">{t('common.save')}</button>
        </div>
      </form>
    </>
  ));
}

// a sentence with controls in it: its HTML split at \u0002 (and \u0003), each control put in its place
function MatchLine(props: { html: string; children: any }) {
  const parts = () => props.html.split(/(\u0002|\u0003)/);
  const kids = () => (Array.isArray(props.children) ? props.children : [props.children]);
  return (
    <For each={parts()} keyed={false}>
      {(part) => (part() === '\u0002' ? kids()[0] : part() === '\u0003' ? kids()[1] : <Html html={part()} />)}
    </For>
  );
}

// the Library's words over the Playlists tab
export function playlistsSummary(): string {
  if (openSmart()) return t('smart.summary');
  const all = playlists();
  const p = openName() && all?.find((x) => x.name === openName());
  if (p) return p.youtube ? t('playlists.ytSummary') : t('playlists.onCard');
  return all?.length ? t('playlists.summary', { count: all.length }) : t('playlists.summaryNone');
}
