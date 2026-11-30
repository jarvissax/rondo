// Songs and Videos: the card's songs (or videos) as the search and sort have them, with a heading where a
// group starts; rows come 120 at a time as the list scrolls (a big library stays quick), their art
// when they near the screen
import { createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import { fileName, fmtBytes, fmtDur } from '../../lib/format';
import { t } from '../../lib/i18n';
import { Art, artUrl } from '../../ui/art';
import { Icon } from '../../ui/icons';
import { openItem } from './ItemSheet';
import { buildRows, isHeader, isPlaying, kind, library, playItem, query, sortKey, watchingOf, type Row, type Song } from './state';

// one row: a song (artist, album, time) or a video (its frame, where it was left, size)
export function LibRow(props: { r: Song }) {
  const title = () => props.r.title || fileName(props.r.path);
  const acts = (
    <span class="s-acts">
      {/* videos play from the device itself: opening its video player would close Settings › Dashboard */}
      <Show when={!props.r.video}>
        <button class="ib ib-sm" type="button" aria-label={t('common.playNameOnRondo', { name: title() })} onClick={() => void playItem(props.r)}><Icon name="play" /></button>
      </Show>
      <button class="ib ib-sm" type="button" aria-label={t('library.detailsFor', { name: title() })} onClick={() => openItem(props.r)}><Icon name="more" /></button>
    </span>
  );
  const open = (e: MouseEvent) => { if (!(e.target as Element).closest('button')) openItem(props.r); };
  return (
    <Show when={props.r.video} fallback={
      <div class={['song', { 'is-playing': isPlaying(props.r) }]} role="listitem" onClick={open}>
        <Art url={props.r.art ? artUrl(props.r.path, 96) : null} glyph="note" lazy />
        <span class="s-main"><span class="s-title">{title()}</span><span class="s-sub">{[props.r.artist, props.r.album].filter(Boolean).join(' · ') || fileName(props.r.path)}</span></span>
        <span class="s-artist">{props.r.artist}</span><span class="s-album">{props.r.album}</span>
        <span class="s-time">{fmtDur(props.r.durationSec)}</span>{acts}
      </div>
    }>
      <div class={['song', 'is-video', { 'is-playing': isPlaying(props.r) }]} role="listitem" onClick={open}>
        <Art url={artUrl(props.r.path, 160)} glyph="film" lazy />
        <span class="s-main"><span class="s-title">{title()}</span><span class="s-sub">{watchingOf(props.r)?.leftText || fmtBytes(props.r.size)}</span></span>
        <span class="s-size">{fmtBytes(props.r.size)}</span>
        <span class="s-time">{fmtDur(props.r.durationSec)}</span>{acts}
      </div>
    </Show>
  );
}

const CHUNK = 120;
export function SongsView(props: { onUpload: () => void }) {
  const built = createMemo(() => {
    const lib = library(), k = kind();
    return lib && (k === 'songs' || k === 'videos') ? buildRows(lib, k, sortKey(), query()) : { rows: [] as Row[], count: 0 };
  });
  // how many rows are drawn: CHUNK more each time the end nears the screen (back to CHUNK on a new list)
  const [shown, setShown] = createSignal(CHUNK);
  let lastRows: Row[] | null = null;
  const visible = createMemo(() => {
    const rows = built().rows;
    const n = rows === lastRows ? shown() : CHUNK;
    lastRows = rows;
    return rows.slice(0, n);
  });
  let sentinel: HTMLDivElement | undefined;
  onSettled(() => {
    const io = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && visible().length < built().rows.length) setShown(visible().length + CHUNK);
    }, { rootMargin: '900px 0px' });
    if (sentinel) io.observe(sentinel);
    return () => io.disconnect();
  });
  const total = () => { const lib = library(); return lib ? (kind() === 'videos' ? lib.videos : lib.songs).length : 0; };
  const videos = () => kind() === 'videos';
  // the listening sorts with nothing listened to (or rated) yet
  const listening = (): [string, string] | null => {
    const s = sortKey();
    const LISTENING: Record<string, [string, string]> = {
      plays: [t('library.nothingPlayed'), t('library.nothingPlayedText')], played: [t('library.nothingPlayed'), t('library.nothingPlayedText')],
      rating: [t('library.nothingRated'), t('library.nothingRatedText')], watching: [t('library.nothingWatching'), t('library.nothingWatchingText')],
    };
    return !built().count && total() && !query().trim() && LISTENING[s] && (!videos() || s === 'watching') ? LISTENING[s]! : null;
  };
  return (
    <>
      <Show when={!built().count}>
        <Show when={listening()} fallback={
          <Show when={query().trim() && total()} fallback={
            <div class="lib-empty">
              <h3>{videos() ? t('library.noVideos') : t('library.noMusic')}</h3>
              <p>{videos() ? t('library.noVideosText') : t('library.noMusicText')}</p>
              <button class="btn btn-primary" type="button" onClick={() => props.onUpload()}><Icon name="upload" /><span>{t('library.uploadFiles')}</span></button>
            </div>
          }>
            <div class="lib-empty"><h3>{t('common.noMatches')}</h3><p>{videos() ? t('library.noMatchVideos', { query: query().trim() }) : t('library.noMatchSongs', { query: query().trim() })}</p></div>
          </Show>
        }>
          {(l) => <div class="lib-empty"><h3>{l()[0]}</h3><p>{l()[1]}</p></div>}
        </Show>
      </Show>
      <For each={visible()}>
        {(r) => (isHeader(r)
          ? <div class="lhdr" role="heading" aria-level="3">{r.h}<Show when={r.sub}><small>{r.sub}</small></Show></div>
          : <LibRow r={r} />)}
      </For>
      <div class="lib-sentinel" aria-hidden="true" ref={(el) => { sentinel = el; }} />
    </>
  );
}
