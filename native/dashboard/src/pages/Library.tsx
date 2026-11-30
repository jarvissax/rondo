// Library: the card's music (songs, albums, playlists), videos, audiobooks, photos and files; search,
// sort, shuffle; uploads, Rescan, Organize and Fill in. Music and videos play without the internet.
import { createMemo, For, onSettled, Show } from 'solid-js';
import { reason } from '../lib/api';
import { fmtBytes } from '../lib/format';
import { html, t, th } from '../lib/i18n';
import { Icon, Spinner } from '../ui/icons';
import { aria } from '../ui/kit';
import { Html } from '../ui/sheet';
import { AlbumsView, albumsSummary } from './library/Albums';
import { BooksView, booksSummary, loadBooks, setOpenBook } from './library/Books';
import { FilesView, filesSummary, loadFiles } from './library/Files';
import { openFillIn } from './library/FillIn';
import { openOrganize } from './library/Organize';
import { PhotosView, photosSummary } from './library/Photos';
import { loadPlaylists, playlistsSummary, PlaylistsView, setOpenName, setOpenSmart } from './library/Playlists';
import { SongsView } from './library/Songs';
import { buildRows, kind, libError, library, loadLibrary, musicKind, query, rescan, setKindSignal, setMusicKind, setQuery, setSort, shufflePaths, SONG_SORTS, sortKey, VIDEO_SORTS, type Kind } from './library/state';
import { enqueue, UploadsPanel } from './library/Uploads';

const MUSIC_KINDS = ['songs', 'albums', 'playlists'];
const sectionOf = (k: Kind) => (MUSIC_KINDS.includes(k) ? 'music' : k);

function setKind(k: Kind) {
  setKindSignal(k);
  setOpenName(null);
  setOpenSmart(null);
  setOpenBook(null);
  if (k === 'files') void loadFiles();
  if (k === 'books') void loadBooks();
  if (k === 'playlists') void loadPlaylists();
}

export function Library() {
  onSettled(() => {
    void loadLibrary();
    if (kind() === 'playlists') void loadPlaylists();
  });
  let fileInput!: HTMLInputElement;
  const upload = () => fileInput.click();
  const songsOrVideos = () => kind() === 'songs' || kind() === 'videos';
  const total = () => { const lib = library(); return lib ? (kind() === 'videos' ? lib.videos : lib.songs).length : 0; };
  // the words under the title: what's on the card in this tab (a scan says so)
  const summary = createMemo(() => {
    const lib = library(), k = kind();
    if (!lib) return libError() ? '' : t('library.reading');
    if (lib.scanning && k !== 'books') return null;  // the scan note
    if (k === 'playlists') return playlistsSummary();
    if (k === 'books') return booksSummary();
    if (k === 'files') return filesSummary();
    if (k === 'albums') return albumsSummary();
    if (k === 'photos') return photosSummary();
    const list = k === 'songs' ? lib.songs : lib.videos;
    const sum = { count: list.length, size: fmtBytes(list.reduce((n, x) => n + (x.size || 0), 0)) };
    return list.length ? (k === 'songs' ? t('library.summarySongs', sum) : t('library.summaryVideos', sum)) : t('library.summary');
  });
  const placeholder = () => ({
    books: t('books.search'), photos: t('library.searchPhotos'), albums: t('library.searchAlbums'), files: t('library.searchFolder'), playlists: t('library.searchPlaylists'),
    videos: t('library.searchVideos'), songs: matchMedia('(min-width: 900px)').matches ? t('library.searchAll') : t('library.searchSongs'),
  } as Record<Kind, string>)[kind()];
  const listLabel = () => ({ books: t('books.title'), photos: t('library.photos'), albums: t('library.albums'), files: t('library.files'), playlists: t('common.playlists'), videos: t('library.videos'), songs: t('library.songs') } as Record<Kind, string>)[kind()];
  let searchTimer = 0;
  const SORTS = (): [string, string][] => [['title', t('library.sort.title')], ['artist', t('library.sort.artist')], ['album', t('library.sort.album')], ['albumArtist', t('library.sort.albumArtist')], ['genre', t('library.sort.genre')],
    ['year', t('library.sort.year')], ['added', t('library.sort.added')], ['watching', t('library.sort.watching')], ['plays', t('library.sort.plays')], ['played', t('library.sort.played')], ['rating', t('library.sort.rating')]];
  const sortShown = (v: string) => (kind() === 'videos' ? !SONG_SORTS.includes(v) : !VIDEO_SORTS.includes(v));

  return (
    <section class={['view', { 'is-empty': songsOrVideos() && !!library() && !total() }]} id="view-library" aria-labelledby="h-library">
      <header class="vh">
        <div class="vh-text">
          <h1 id="h-library">{t('common.library')}</h1>
          <p>
            <Show when={summary() !== null} fallback={<span class="scan-note"><Spinner />{t('library.scanning')}</span>}>{summary()}</Show>
          </p>
        </div>
        <div class="vh-actions">
          <button class="btn" type="button" disabled={!!library()?.scanning} onClick={() => void rescan()}><Icon name="refresh" /><span>{t('library.rescan')}</span></button>
          <button class="btn" type="button" onClick={openOrganize}><Icon name="folder" /><span>{t('library.organize')}</span></button>
          <button class="btn" type="button" onClick={openFillIn}><Icon name="wand" /><span>{t('library.fillIn')}</span></button>
          <button class="btn btn-primary" type="button" onClick={upload}><Icon name="upload" /><span>{t('library.upload')}</span></button>
          <input type="file" multiple hidden ref={(el) => { fileInput = el; }}
            accept="audio/*,.flac,.mp3,.m4a,.m4b,.aac,.ogg,.oga,.opus,.wav,.w64,.aif,.aiff,.aifc,.wma,.ape,.wv,.ac3,.eac3,.ec3,.dts,.mka,.dsf,.dff,.tta,.tak,.mpc,.amr,.awb,.mp2,.caf,.au,.mp4,.m4v,.mkv,.3gp,.webm,.jpg,.jpeg,.png,.webp,.gif,.bmp,.lrc"
            onChange={(e) => { enqueue([...(e.currentTarget.files || [])]); e.currentTarget.value = ''; }} />
        </div>
      </header>

      <UploadsPanel />

      <div class="lib-bar">
        <div class="seg seg-sections" role="radiogroup" aria-label={t('common.library')}>
          <For each={[['music', 'headphones', 'library.music'], ['videos', 'film', 'library.videos'], ['books', 'book', 'books.title'], ['photos', 'photo', 'library.photos'], ['files', 'file', 'library.files']] as [string, string, string][]}>
            {([sec, glyph, label]) => (
              <button type="button" role="radio" aria-checked={aria(sectionOf(kind()) === sec)} onClick={() => {
                const k = (sec === 'music' ? musicKind() : sec) as Kind;
                if (k !== kind()) setKind(k);
              }}><Icon name={glyph} /><span>{t(label)}</span></button>
            )}
          </For>
        </div>
        <div class="seg seg-sub" role="radiogroup" aria-label={t('library.music')} hidden={sectionOf(kind()) !== 'music'}>
          <For each={[['songs', 'note', 'library.songs'], ['albums', 'disc', 'library.albums'], ['playlists', 'playlist', 'common.playlists']] as ['songs' | 'albums' | 'playlists', string, string][]}>
            {([k, glyph, label]) => (
              <button type="button" role="radio" aria-checked={aria(kind() === k)} onClick={() => { setMusicKind(k); if (k !== kind()) setKind(k); }}><Icon name={glyph} /><span>{t(label)}</span></button>
            )}
          </For>
        </div>
        <label class="search">
          <Icon name="search" />
          <span class="sr-only">{t('library.searchLabel')}</span>
          <input type="search" placeholder={placeholder()} autocomplete="off" enterkeyhint="search" value={query()}
            onInput={(e) => { const v = e.currentTarget.value; clearTimeout(searchTimer); searchTimer = window.setTimeout(() => setQuery(v), 140); }}
            onKeyDown={(e) => { if (e.key === 'Escape' && e.currentTarget.value) { e.currentTarget.value = ''; setQuery(''); } }} />
        </label>
        <label class="select" hidden={!songsOrVideos()}>
          <span class="sr-only">{t('library.sortBy')}</span>
          <select onChange={(e) => setSort(e.currentTarget.value)}>
            <For each={SORTS()}>{([v, label]) => <option value={v} hidden={!sortShown(v)} selected={v === sortKey()}>{label}</option>}</For>
          </select>
          <Icon name="down" />
        </label>
        <button class="btn" type="button" id="shuffleBtn" hidden={kind() !== 'songs'} onClick={() => {
          const lib = library();
          if (lib) void shufflePaths(buildRows(lib, 'songs', sortKey(), query()).rows.flatMap((r) => ('path' in r ? [r.path] : [])), t('library.shufflingSongs'));
        }}><Icon name="shuffle" /><span>{t('library.shuffle')}</span></button>
      </div>

      <div class={['lib', { 'is-videos': kind() === 'videos', 'is-playlists': !songsOrVideos() }]}>
        <div class="lib-head" role="presentation">
          <span />
          <For each={[['title', 'library.sort.title'], ['artist', 'library.sort.artist'], ['album', 'library.sort.album']] as [string, string][]}>
            {([v, key]) => <button type="button" aria-sort={sortKey() === v ? 'ascending' : undefined} onClick={() => setSort(v)}>{t(key)}</button>}
          </For>
          <span class="t-time">{t('library.time')}</span>
          <span />
        </div>
        <div class="lib-list" role="list" aria-label={listLabel()}>
          <Show when={library() || !songsOrVideos()} fallback={
            <Show when={libError()} fallback={<For each={[1, 2, 3, 4, 5, 6]}>{() => <div class="lib-skel" />}</For>}>
              {(e) => (
                <div class="lib-empty">
                  <h3>{t('library.couldntRead')}</h3><p>{reason(e())}</p>
                  <button class="btn" type="button" onClick={() => void loadLibrary()}>{t('common.tryAgain')}</button>
                </div>
              )}
            </Show>
          }>
            <Show when={songsOrVideos()}><SongsView onUpload={upload} /></Show>
            <Show when={kind() === 'playlists'}><PlaylistsView /></Show>
            <Show when={kind() === 'books'}><BooksView /></Show>
            <Show when={kind() === 'files'}><FilesView /></Show>
            <Show when={kind() === 'albums'}><AlbumsView /></Show>
            <Show when={kind() === 'photos'}><PhotosView /></Show>
          </Show>
        </div>
      </div>
      <div class="drop-hint">
        <Icon name="upload" />
        <span><DropHint pick={upload} /></span>
      </div>
    </section>
  );
}

// "Drag music or video files here, or choose files": the "choose files" a button, in the page's language
function DropHint(props: { pick: () => void }) {
  const [before, after] = th('library.dropHint', { pick: html('\u0002') }).split('\u0002');
  return <><Html html={before ?? ''} /><button type="button" class="link" onClick={() => props.pick()}>{t('library.dropPick')}</button><Html html={after ?? ''} /></>;
}
