// Albums: Cover Flow (Library › Cover Flow on the Rondo). The albums' covers in perspective, the one in
// the middle facing you; the wheel, the arrow keys, a drag or a click move through them, and the album's
// songs are listed below, to play on the Rondo.
import { createEffect, createMemo, createRoot, createSignal, For, onSettled, Show } from 'solid-js';
import { collator, fold } from '../../lib/format';
import { t } from '../../lib/i18n';
import { artUrl } from '../../ui/art';
import { Icon } from '../../ui/icons';
import { LibRow } from './Songs';
import { library, query, type Song } from './state';

type Album = { name: string; artist?: string; songs: Song[]; year: number; cover: string };
const [at, setAt] = createSignal(0);  // the album in the middle (kept while the page is open)

const albums = createRoot(() => createMemo(() => {
  const lib = library();
  if (!lib) return [] as Album[];
  const by = new Map<string, Album & { years: Record<number, number> }>();
  for (const s of lib.songs) {
    if (!s.album) continue;
    const key = fold(s.album) + '\u001f' + fold(s.albumArtist || '');
    let a = by.get(key);
    if (!a) by.set(key, (a = { name: s.album, artist: s.albumArtist || s.artist, songs: [], years: {}, year: 0, cover: '' }));
    a.songs.push(s);
    if (s.year) a.years[s.year] = (a.years[s.year] || 0) + 1;
  }
  const all = [...by.values()].sort((a, b) => collator.compare(a.name, b.name));
  for (const a of all) {
    a.songs.sort((x, y) => (x.disc || 0) - (y.disc || 0) || (x.track || 0) - (y.track || 0) || collator.compare(x.title, y.title));
    a.year = +(Object.entries(a.years).sort((x, y) => y[1] - x[1])[0]?.[0] ?? 0);
    a.cover = a.songs.find((x) => x.art)?.path || a.songs[0]!.path;
  }
  return all as Album[];
}));
const shownAlbums = createRoot(() => createMemo(() => { const q = fold(query().trim()); return albums().filter((a) => !q || fold(a.name + ' ' + a.artist).includes(q)); }));
export const albumsSummary = () => (shownAlbums().length ? t('albums.summary', { count: shownAlbums().length }) : t('albums.none'));

export function AlbumsView() {
  const list = shownAlbums;
  const cur = () => Math.max(0, Math.min(list().length - 1, at()));
  const move = (by: number) => { const next = Math.max(0, Math.min(list().length - 1, cur() + by)); if (next !== cur()) setAt(next); };
  // the covers near the middle (made only for those), each turned and set back by how far it is
  const near = () => { const out: number[] = []; for (let i = Math.max(0, cur() - 8); i <= Math.min(list().length - 1, cur() + 8); i++) out.push(i); return out; };
  const [width, setWidth] = createSignal(800);
  let box: HTMLDivElement | undefined, wheel = 0;
  onSettled(() => {
    const measure = () => { if (box?.parentElement) setWidth(box.parentElement.clientWidth); };
    measure();
    window.addEventListener('resize', measure);
    // a drag moves through them, a step each 70 px
    let drag: { x: number } | null = null;
    const moveP = (e: PointerEvent) => { if (!drag) return; const dx = e.clientX - drag.x; if (Math.abs(dx) >= 70) { move(dx < 0 ? 1 : -1); drag.x = e.clientX; } };
    const up = () => { drag = null; };
    const down = (e: PointerEvent) => { if (!(e.target as Element).closest('button')) drag = { x: e.clientX }; };
    box?.parentElement?.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', moveP);
    window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('pointermove', moveP); window.removeEventListener('pointerup', up); };
  });
  // the songs once the glide stops (260 ms)
  const [songsOf, setSongsOf] = createSignal<Album | null>(null);
  const middle = createMemo(() => list()[cur()] ?? null);
  createEffect(() => middle(), (a) => {
    const id = setTimeout(() => setSongsOf(a), songsOf() ? 260 : 0);
    return () => clearTimeout(id);
  });
  const style = (i: number) => {
    const W = width(), size = W < 480 ? 150 : W < 760 ? 190 : 240, k = size / 240;
    const d = i - cur(), ad = Math.abs(d), side = Math.sign(d);
    // the middle one forward, its neighbors well clear of it and turned, each further one a step back
    const x = ad === 0 ? 0 : side * (210 + (ad - 1) * 66) * k;
    const turn = ad === 0 ? 0 : -side * 62, z = (ad === 0 ? 90 : -120 - ad * 10) * k;
    return { width: `${size}px`, height: `${size}px`, 'margin-left': `${-size / 2}px`, transform: `translateX(${x}px) translateZ(${z}px) rotateY(${turn}deg)`, 'z-index': String(1000 - ad), opacity: ad > 7 ? '0' : String(Math.max(0.55, 1 - ad * 0.06)) };
  };
  return (
    <Show when={library()} fallback={<For each={[1, 2, 3, 4]}>{() => <div class="lib-skel" />}</For>}>
      <Show when={list().length} fallback={<div class="lib-empty"><h3>{t('albums.none')}</h3><p>{t('albums.noneText')}</p></div>}>
        <div class="cf" tabindex="0" aria-label={t('albums.coverFlow')}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1); }
            if (e.key === 'ArrowRight') { e.preventDefault(); move(1); }
            if (e.key === 'Home') { e.preventDefault(); move(-1e9); }
            if (e.key === 'End') { e.preventDefault(); move(1e9); }
          }}
          ref={(el) => el.addEventListener('wheel', (e) => {
            e.preventDefault();
            wheel += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
            while (Math.abs(wheel) >= 60) { move(Math.sign(wheel)); wheel -= Math.sign(wheel) * 60; }
          }, { passive: false })}>
          <button class="cf-nav prev" type="button" aria-label={t('albums.prev')} onClick={() => move(-1)}><Icon name="chevron" class="i flip" /></button>
          <button class="cf-nav next" type="button" aria-label={t('albums.next')} onClick={() => move(1)}><Icon name="chevron" /></button>
          <div id="cfItems" ref={(el) => { box = el; }}>
            <For each={near()} keyed={(i) => list()[i]?.name + '\u001f' + list()[i]?.artist}>
              {(i) => <Cover album={list()[i()]!} style={style(i())} onClick={() => setAt(i())} />}
            </For>
          </div>
          <div class="cf-caption">
            <h3>{middle()?.name}</h3>
            <p>{[middle()?.artist, middle()?.year || '', t('common.nOfTotal', { n: String(cur() + 1), total: String(list().length) })].filter(Boolean).join(' · ')}</p>
          </div>
        </div>
        <div class="cf-songs">
          <Show when={songsOf() === middle() ? songsOf() : null}>
            {(a) => (
              <>
                <div class="lhdr" role="heading" aria-level="3">{a().name}<small>{t('common.songs', { count: a().songs.length })}</small></div>
                <For each={a().songs}>{(s) => <LibRow r={s} />}</For>
              </>
            )}
          </Show>
        </div>
      </Show>
    </Show>
  );
}

// a cover: its note until the picture came
function Cover(props: { album: Album; style: Record<string, string>; onClick: () => void }) {
  const [img, setImg] = createSignal<string | null>(null);
  const url = createMemo(() => artUrl(props.album.cover, 300));
  createEffect(() => url(), (u) => { const i = new Image(); i.onload = () => setImg(i.src); i.src = u; });
  return (
    <div class="cf-item" style={props.style} onClick={() => props.onClick()}>
      <div class="cf-cover" style={img() ? { 'background-image': `url("${img()}")` } : {}}>
        <Show when={!img()}><Icon name="note" /></Show>
      </div>
    </div>
  );
}
