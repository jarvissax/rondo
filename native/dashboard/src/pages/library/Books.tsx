// Audiobooks (Library › Audiobooks on the Rondo: shell/books.h): the books with where each is, a book's
// chapters and bookmarks, its speed; uploads into Audiobooks/ (files, or a folder as it is)
import { createEffect, createSignal, For, Show } from 'solid-js';
import { api, get, isPairing, reason } from '../../lib/api';
import { setBookSpeeds } from '../../lib/cache';
import { fileName, fmtTime, fold } from '../../lib/format';
import { L, t } from '../../lib/i18n';
import { playerAction } from '../../lib/player';
import { onPairAgain } from '../../lib/state';
import { Art, artUrl, photoUrl } from '../../ui/art';
import { Icon } from '../../ui/icons';
import { toast } from '../../ui/toast';
import { tookPlayer } from '../podcasts/common';
import { onScanned, query } from './state';
import { enqueue } from './Uploads';

type Book = {
  key: string; title: string; author?: string; narrator?: string; status?: string; cover: string; coverIsPhoto?: boolean;
  started?: boolean; finished?: boolean; playing?: boolean; paused?: boolean; positionMs: number; durationMs: number; lastPlayed: number;
};
type Detail = Book & {
  speed: number; lengthText: string; chapters?: number; current?: number;
  chapterList?: { title: string; startMs: number; lengthMs: number }[];
  bookmarkList?: { created: number; chapter?: string; inChapterMs: number; positionMs: number }[];
};
type Books = { books: Book[]; folder: string; speeds?: { value: number; text: string }[]; scanning?: boolean };

const [books, setBooks] = createSignal<Books | null>(null);
const [booksError, setBooksError] = createSignal<unknown>(null);
export const [openBook, setOpenBook] = createSignal<string | null>(null);
const [detail, setDetail] = createSignal<Detail | null>(null);
onPairAgain(() => { setBooks(null); setOpenBook(null); setDetail(null); });

export async function loadBooks() {
  try {
    const b = await get<Books>('/api/books');
    setBooks(b);
    setBookSpeeds(b.speeds || null);
    setBooksError(null);
    const k = openBook();
    if (k) setDetail(await get<Detail>(`/api/books/detail?key=${encodeURIComponent(k)}`));
  } catch (e) { if (!isPairing(e)) setBooksError(() => e); }
}
onScanned(() => { if (books()) void loadBooks(); });  // new books from the scan

const coverUrl = (b: Book, size: number) => (b.cover ? (b.coverIsPhoto ? photoUrl(b.cover, size) : artUrl(b.cover, size)) : null);
const Progress = (props: { b: Book }) => (
  <Show when={props.b.started && !props.b.finished && props.b.durationMs}>
    <span class="bk-prog"><span style={{ '--p': `${Math.min(100, (props.b.positionMs / props.b.durationMs) * 100).toFixed(1)}%` }} /></span>
  </Show>
);

async function act(method: string, path: string, body?: unknown, done?: string) {
  try {
    const res = await api<any>(method, path, body);
    tookPlayer(res);
    if (res?.book) setDetail(res.book);
    else if (res?.key) setDetail(res);
    if (done) toast(done);
    void loadBooks();
  } catch (e) { if (!isPairing(e)) toast(t('books.couldntDo', { reason: reason(e) }), 'err'); }
}

export function booksSummary() {
  if (openBook()) return t('books.onCard');
  const b = books();
  if (!b) return '';
  return b.scanning ? t('library.scanning') : b.books.length ? t('books.summary', { count: b.books.length }) : t('books.summaryNone');
}

export function BooksView() {
  createEffect(() => openBook(), (k) => { if (!books() || (k && detail()?.key !== k)) void loadBooks(); });
  return (
    <Show when={books()} fallback={
      <Show when={booksError()} fallback={<For each={[1, 2, 3]}>{() => <div class="lib-skel" />}</For>}>
        {(e) => <div class="lib-empty"><h3>{t('books.couldntRead')}</h3><p>{reason(e())}</p></div>}
      </Show>
    }>
      {(b) => <Show when={openBook()} fallback={<List b={b()} />}><Detail /></Show>}
    </Show>
  );
}

function Row(props: { b: Book }) {
  const open = () => { setOpenBook(props.b.key); setDetail(null); };
  return (
    <div class={['song', 'bk-row', { 'is-playing': !!props.b.playing }]} role="listitem" onClick={(e) => { if (!(e.target as Element).closest('button')) open(); }}>
      <Art url={coverUrl(props.b, 96)} glyph="book" lazy />
      <span class="s-main">
        <span class="s-title">{props.b.title}<Show when={!props.b.started}><span class="bk-dot" title={t('books.notStarted')} /></Show></span>
        <span class="s-sub">{[props.b.author, props.b.status].filter(Boolean).join(' · ')}</span>
        <Progress b={props.b} />
      </span>
      <span class="s-acts">
        <button class="ib ib-sm" type="button" aria-label={t('common.playNameOnRondo', { name: props.b.title })} onClick={() => {
          if (props.b.playing) void playerAction('toggle').then(() => loadBooks());
          else void act('POST', '/api/books/play', { key: props.b.key, from: 'resume' }, t('books.playing', { name: props.b.title }));
        }}><Icon name={props.b.playing && !props.b.paused ? 'pause' : 'play'} /></button>
        <button class="ib ib-sm" type="button" aria-label={t('books.openName', { name: props.b.title })} onClick={open}><Icon name="chevron" /></button>
      </span>
    </div>
  );
}

function List(props: { b: Books }) {
  let files!: HTMLInputElement, folder!: HTMLInputElement;
  const shown = () => {
    const q = fold(query().trim());
    return q ? props.b.books.filter((b) => q.split(/\s+/).every((w) => fold(`${b.title} ${b.author} ${b.narrator}`).includes(w))) : props.b.books;
  };
  const going = () => shown().filter((b) => b.started && !b.finished).sort((a, b) => b.lastPlayed - a.lastPlayed);
  return (
    <>
      <div class="bk-upload">
        <button class="btn btn-sm" type="button" onClick={() => files.click()}><Icon name="upload" /><span>{t('books.uploadFiles')}</span></button>
        <button class="btn btn-sm" type="button" onClick={() => folder.click()}><Icon name="folder" /><span>{t('books.uploadFolder')}</span></button>
        {/* a book's files: right into Audiobooks (an .m4b is a book by itself); a folder: into Audiobooks as it is */}
        <input type="file" multiple hidden accept="audio/*,.m4b,.m4a,.mp3,.aac,.ogg,.opus,.flac,.wav,.jpg,.jpeg,.png" ref={(el) => { files = el; }}
          onChange={(e) => { enqueue([...(e.currentTarget.files || [])], props.b.folder); e.currentTarget.value = ''; }} />
        <input type="file" multiple hidden ref={(el) => { folder = el; el.setAttribute('webkitdirectory', ''); }}
          onChange={(e) => {
            const by = new Map<string, File[]>();
            for (const f of e.currentTarget.files || []) {
              const rel = ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).split('/').slice(0, -1).join('/');
              if (!by.has(rel)) by.set(rel, []);
              by.get(rel)!.push(f);
            }
            for (const [rel, list] of by) enqueue(list, rel ? `${props.b.folder}/${rel}` : props.b.folder);
            e.currentTarget.value = '';
          }} />
      </div>
      <Show when={props.b.books.length} fallback={<div class="lib-empty"><h3>{t('books.none')}</h3><p>{t('books.noneText', { folder: fileName(props.b.folder) })}</p></div>}>
        <Show when={shown().length} fallback={<div class="lib-empty"><h3>{t('common.noMatches')}</h3><p>{t('books.noMatch', { query: query().trim() })}</p></div>}>
          <Show when={going().length}>
            <div class="lhdr" role="heading" aria-level="3">{t('books.continue')}</div>
            <For each={going()} keyed={(b) => b.key}>{(b) => <Row b={b()} />}</For>
          </Show>
          <div class="lhdr" role="heading" aria-level="3">{t('books.all')}<small>{t('books.count', { count: shown().length })}</small></div>
          <For each={shown()} keyed={(b) => b.key}>{(b) => <Row b={b()} />}</For>
        </Show>
      </Show>
    </>
  );
}

function Detail() {
  return (
    <Show when={detail()?.key === openBook() ? detail() : null} fallback={<For each={[1, 2, 3]}>{() => <div class="lib-skel" />}</For>}>
      {(b) => {
        const facts = () => [b().author, b().narrator ? t('books.readBy', { name: b().narrator! }) : '', b().chapters ? t('books.lengthChapters', { length: b().lengthText, count: b().chapters! }) : b().lengthText].filter(Boolean).join(' · ');
        return (
          <>
            <div class="pl-head bk-head">
              <button class="btn btn-sm btn-quiet" type="button" style={{ 'grid-column': '1/-1', 'justify-self': 'start' }} onClick={() => { setOpenBook(null); setDetail(null); }}>
                <Icon name="chevron" class="i flip" /><span>{t('books.title')}</span>
              </button>
              <Art url={coverUrl(b(), 240)} glyph="book" class="art bk-cover" />
              <div><h2>{b().title}</h2><p>{facts()}</p><p>{b().status}</p><Progress b={b()} /></div>
              <div class="pl-acts bk-acts">
                <Show when={!(b().playing && !b().paused)}>
                  <button class="btn btn-primary btn-sm" type="button" onClick={() => void act('POST', '/api/books/play', { key: b().key, from: b().finished ? 'start' : 'resume' }, t('books.playing', { name: b().title }))}>
                    <Icon name="play" /><span>{(b().finished ? t('books.startAgain') : b().started ? t('books.resume') : t('books.start'))}</span>
                  </button>
                </Show>
                <Show when={b().started && !b().finished}>
                  <button class="btn btn-sm" type="button" onClick={() => void act('POST', '/api/books/play', { key: b().key, from: 'start' }, t('books.playing', { name: b().title }))}><Icon name="refresh" /><span>{t('books.startAgain')}</span></button>
                </Show>
                <Show when={b().playing}>
                  <button class="btn btn-sm" type="button" onClick={() => void act('POST', '/api/books/bookmark', {}, t('books.bookmarkAdded'))}><Icon name="bookmark" /><span>{t('books.addBookmark')}</span></button>
                </Show>
                <label class="select"><span class="sr-only">{t('books.speed')}</span>
                  <select aria-label={t('books.speed')} onChange={(e) => void act('PUT', '/api/books/speed', { key: b().key, speed: +e.currentTarget.value })}>
                    <For each={books()?.speeds || []}>{(o) => <option value={o.value} selected={o.value === b().speed}>{o.value === 100 ? t('books.speedNormal', { speed: o.text }) : o.text}</option>}</For>
                  </select><Icon name="down" />
                </label>
                <button class="btn btn-sm" type="button" onClick={() => void act('PUT', '/api/books/finished', { key: b().key, finished: !b().finished })}>
                  <Icon name="check" /><span>{(b().finished ? t('books.markUnfinished') : t('books.markFinished'))}</span>
                </button>
              </div>
            </div>
            <Show when={(b().chapterList || []).length}>
              <div class="lhdr" role="heading" aria-level="3">{t('books.chapters')}<small>{t('books.chapterCount', { count: b().chapterList!.length })}</small></div>
              <For each={b().chapterList!} keyed={false}>
                {(c, i) => (
                  <div class={['song', 'bk-ch', { 'is-current': i === b().current }]} role="listitem"
                    onClick={() => void act('POST', '/api/books/play', { key: b().key, from: 'chapter', index: i }, t('books.playing', { name: b().title }))}>
                    <span class="art">{i + 1}</span>
                    <span class="s-main"><span class="s-title">{c().title}</span><span class="s-sub">{fmtTime(c().startMs)}</span></span>
                    <span class="s-time">{fmtTime(c().lengthMs)}</span>
                    <span class="s-acts"><button class="ib ib-sm" type="button" aria-label={t('books.playChapter', { name: c().title })}><Icon name="play" /></button></span>
                  </div>
                )}
              </For>
            </Show>
            <div class="lhdr" role="heading" aria-level="3">{t('books.bookmarks')}</div>
            <For each={b().bookmarkList || []} keyed={(m) => m.created} fallback={<div class="lib-empty"><p>{(b().playing ? t('books.noBookmarksPlaying') : t('books.noBookmarks'))}</p></div>}>
              {(m) => (
                <div class="song bk-bm" role="listitem" onClick={(e) => {
                  if ((e.target as Element).closest('[data-del]')) return;
                  void act('POST', '/api/books/play', { key: b().key, from: 'bookmark', created: m().created }, t('books.playing', { name: b().title }));
                }}>
                  <span class="art"><Icon name="bookmark" /></span>
                  <span class="s-main">
                    <span class="s-title">{m().chapter ? t('books.bookmarkAt', { chapter: m().chapter!, time: fmtTime(m().inChapterMs) }) : fmtTime(m().positionMs)}</span>
                    <span class="s-sub">{new Date(m().created).toLocaleString(L.code, { dateStyle: 'medium', timeStyle: 'short' })}</span>
                  </span>
                  <span class="s-acts">
                    <button class="ib ib-sm" type="button" aria-label={t('books.playBookmark')}><Icon name="play" /></button>
                    <button class="ib ib-sm" type="button" data-del aria-label={t('books.deleteBookmark')}
                      onClick={() => void act('DELETE', `/api/books/bookmark?key=${encodeURIComponent(b().key)}&created=${m().created}`)}><Icon name="trash" /></button>
                  </span>
                </div>
              )}
            </For>
          </>
        );
      }}
    </Show>
  );
}
