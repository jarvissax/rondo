// A song's or a video's details: its facts, its rating (the same star again takes it away), play it,
// add it to a playlist, start a video again, delete it from the card
import { createSignal, For, Show } from 'solid-js';
import { api, del, isPairing, post, reason } from '../../lib/api';
import { dateLocale, fileName, fmtBytes, fmtDur } from '../../lib/format';
import { t } from '../../lib/i18n';
import { Art, artUrl } from '../../ui/art';
import { Icon } from '../../ui/icons';
import { aria, Note } from '../../ui/kit';
import { openSheet } from '../../ui/sheet';
import { toast } from '../../ui/toast';
import { addToPlaylistSheet } from './Playlists';
import { library, playItem, removeFromLibrary, setLibrary, watchingOf, type Song } from './state';

export function openItem(it: Song) {
  const video = !!it.video, title = it.title || fileName(it.path);
  const [rating, setRating] = createSignal(it.rating || 0);
  const [confirming, setConfirming] = createSignal<{ err: string } | null>(null);
  const [busy, setBusy] = createSignal(false);
  const w = video ? watchingOf(it) : undefined;
  const facts = (): [string, string | number | undefined, string?][] => video
    ? [[t('library.details.length'), fmtDur(it.durationSec)], [t('library.details.place'), w ? [w.atText, w.leftText].filter(Boolean).join(' · ') : ''],
      [t('library.details.size'), fmtBytes(it.size)], [t('library.details.file'), it.path, 'path']]
    : [[t('library.sort.artist'), it.artist], [t('library.sort.albumArtist'), it.albumArtist && it.albumArtist !== it.artist ? it.albumArtist : ''], [t('library.sort.album'), it.album],
      [t('library.details.disc'), it.disc || ''], [t('library.details.track'), it.track || ''], [t('library.sort.year'), it.year || ''], [t('library.sort.genre'), it.genre || ''], [t('library.details.length'), fmtDur(it.durationSec)],
      [t('library.details.played'), it.plays ? t('library.details.playedTimes', { count: it.plays, date: new Date(it.lastPlayed || 0).toLocaleDateString(dateLocale(), { dateStyle: 'medium' }) }) : t('library.details.never')],
      [t('library.details.size'), fmtBytes(it.size)], [t('library.details.file'), it.path, 'path']];

  const rate = async (n: number) => {
    const next = n === rating() ? 0 : n;
    try {
      const res = await api<{ rating?: number }>('PUT', '/api/library/rating', { path: it.path, rating: next });
      const r = res.rating ?? next;
      setRating(r);
      const lib = library();
      if (lib) setLibrary({ ...lib, songs: lib.songs.map((s) => (s.path === it.path ? { ...s, rating: r } : s)) });
    } catch (e) { if (!isPairing(e)) toast(t('common.notSaved', { reason: reason(e) }), 'err'); }
  };

  openSheet((close) => (
    <Show when={!confirming()} fallback={
      <>
        <h2>{video ? t('library.deleteVideo') : t('library.deleteSong')}</h2>
        <p>{t('library.deleteText', { title })}</p>
        <Show when={confirming()?.err}><div style={{ 'margin-top': '14px' }}><Note icon="alert" class="err">{confirming()!.err}</Note></div></Show>
        <div class="sheet-actions">
          <button class="btn" type="button" data-autofocus onClick={() => setConfirming(null)}>{t('common.cancel')}</button>
          <button class="btn btn-danger" type="button" disabled={busy()} onClick={async () => {
            setBusy(true);
            try {
              await del(`/api/library?path=${encodeURIComponent(it.path)}`);
              removeFromLibrary(it);
              close();
              toast(t('common.deletedName', { name: title }));
            } catch (e) {
              setBusy(false);
              if (!isPairing(e)) setConfirming({ err: t('common.couldntDeleteIt', { reason: reason(e) }) });
            }
          }}>{busy() ? t('library.deleting') : t('common.delete')}</button>
        </div>
      </>
    }>
      <div class={['song-sheet', { 'is-video': video }]}>
        <Art url={video || it.art ? artUrl(it.path, 240) : null} glyph={video ? 'film' : 'note'} />
        <div><h2>{title}</h2><p>{video ? t('library.details.videoOnCard') : [it.artist, it.album].filter(Boolean).join(' · ') || t('common.onCard')}</p></div>
      </div>
      <Show when={!video}>
        <div class="rate" role="radiogroup" aria-label={t('library.sort.rating')}>
          <For each={[1, 2, 3, 4, 5]}>
            {(n) => <button type="button" role="radio" aria-checked={aria(n === rating())} aria-label={t('library.details.stars', { count: n })} class={{ on: n <= rating() }} onClick={() => void rate(n)}>★</button>}
          </For>
        </div>
      </Show>
      <dl class="facts">
        <For each={facts().filter((f) => f[1] !== '' && f[1] != null)}>{([k, v, c]) => <><dt>{k}</dt><dd class={c}>{String(v)}</dd></>}</For>
      </dl>
      <div class="sheet-actions">
        <button class="btn btn-red-text" type="button" data-autofocus={video ? '' : undefined} onClick={() => setConfirming({ err: '' })}><Icon name="trash" /><span>{t('common.delete')}</span></button>
        <Show when={w}>
          <button class="btn" type="button" disabled={busy()} onClick={async () => {
            // its place on the Rondo forgotten: it opens at its start there
            setBusy(true);
            try {
              await post('/api/videos/again', { path: it.path });
              const lib = library();
              if (lib) setLibrary({ ...lib, watching: (lib.watching || []).filter((x) => x.path !== it.path) });
              close();
              toast(t('library.details.startsAgain', { name: title }));
            } catch (e2) { setBusy(false); if (!isPairing(e2)) toast(t('common.didntWork', { reason: reason(e2) })); }
          }}><Icon name="refresh" /><span>{t('library.details.startAgain')}</span></button>
        </Show>
        <Show when={!video}>
          <button class="btn" type="button" onClick={() => void addToPlaylistSheet(it)}><Icon name="playlist" /><span>{t('library.details.addToPlaylist')}</span></button>
          <button class="btn btn-primary" type="button" data-autofocus disabled={busy()} onClick={async () => { setBusy(true); if (await playItem(it)) close(); else setBusy(false); }}>
            <Icon name="play" /><span>{t('common.playOnRondo')}</span>
          </button>
        </Show>
      </div>
    </Show>
  ));
}
