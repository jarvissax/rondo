// Photos (Library › Photos on the Rondo): every picture on the card by folder, thumbnails the Rondo makes
// (turned as the camera says), and a lightbox: arrow keys or the buttons go through them, Space starts a
// slideshow, Esc closes, a swipe on a touch screen moves on.
import { createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import { Portal } from '@solidjs/web';
import { get, isPairing, reason } from '../../lib/api';
import { dateLocale, fileName, fold } from '../../lib/format';
import { t } from '../../lib/i18n';
import { onPairAgain } from '../../lib/state';
import { ART_RETRY_MS, photoUrl, withTry } from '../../ui/art';
import { Icon } from '../../ui/icons';
import { query } from './state';

type Photo = { path: string; modified: number };
const [photos, setPhotos] = createSignal<Photo[] | null>(null);
const [photosError, setPhotosError] = createSignal<unknown>(null);
const [open, setOpen] = createSignal<number | null>(null);
onPairAgain(() => setPhotos(null));

export async function loadPhotos() {
  try { setPhotos((await get<{ photos: Photo[] }>('/api/photos', { timeout: 60000 })).photos); setPhotosError(null); }
  catch (e) { if (!isPairing(e)) setPhotosError(() => e); }
}
const shown = () => { const all = photos() || [], q = fold(query().trim()); return q ? all.filter((p) => fold(p.path).includes(q)) : all; };
export const photosSummary = () => { const all = photos(); return all ? (all.length ? t('photos.summary', { count: all.length }) : t('photos.none')) : ''; };
const relName = (p: string) => p.replace(/^\/storage\/sdcard0/, t('files.card')).replace(/^\/storage\/sdcard1/, t('files.internal'));

// a thumbnail: tried again after 1.5, 4 and 10 s when the Rondo was busy
function Thumb(props: { path: string }) {
  let tries = 0;
  return (
    <img alt="" loading="lazy" decoding="async" src={photoUrl(props.path, 320)}
      onLoad={(e) => e.currentTarget.classList.add('ok')}
      onError={(e) => {
        const img = e.currentTarget;
        if (++tries > ART_RETRY_MS.length) return img.remove();
        setTimeout(() => { if (img.isConnected) img.src = withTry(photoUrl(props.path, 320), tries); }, ART_RETRY_MS[tries - 1]);
      }} />
  );
}

export function PhotosView() {
  onSettled(() => void loadPhotos());
  const groups = createMemo(() => {
    const list = shown(), out: { dir: string; items: number[] }[] = [];
    list.forEach((p, i) => {
      const dir = p.path.slice(0, p.path.lastIndexOf('/'));
      let g = out.find((x) => x.dir === dir);
      if (!g) out.push((g = { dir, items: [] }));
      g.items.push(i);
    });
    return out;
  });
  return (
    <Show when={photos()} fallback={
      <Show when={photosError()} fallback={<For each={[1, 2, 3, 4]}>{() => <div class="lib-skel" />}</For>}>
        {(e) => <div class="lib-empty"><h3>{t('photos.couldntLook')}</h3><p>{reason(e())}</p></div>}
      </Show>
    }>
      {(all) => (
        <Show when={shown().length} fallback={
          <div class="lib-empty"><h3>{all().length ? t('common.noMatches') : t('photos.none')}</h3><p>{all().length ? t('photos.noMatchText') : t('photos.noneText')}</p></div>
        }>
          <For each={groups()} keyed={(g) => g.dir}>
            {(g) => (
              <>
                <div class="lhdr" role="heading" aria-level="3">{relName(g().dir)}<small>{t('common.photos', { count: g().items.length })}</small></div>
                <div class="ph-grid">
                  <For each={g().items}>
                    {(i) => <button class="ph-cell" type="button" aria-label={fileName(shown()[i]?.path)} onClick={() => setOpen(i)}><Thumb path={shown()[i]!.path} /></button>}
                  </For>
                </div>
              </>
            )}
          </For>
          <Show when={open() !== null}><Lightbox /></Show>
        </Show>
      )}
    </Show>
  );
}

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const viewUrl = (p: string) => `/api/files/view?path=${encodeURIComponent(p)}`;

function Lightbox() {
  let root!: HTMLDivElement, stage!: HTMLDivElement;
  const [at, setAt] = createSignal(() => open() ?? 0);
  const [playing, setPlaying] = createSignal(false);
  const cur = () => shown()[at()];
  let showTimer = 0;
  const close = () => { clearInterval(showTimer); setOpen(null); };
  // One photo after another: it slides in from the side gone toward (dir 1: the next, from the right),
  // the one before slides out the other way; the slideshow crossfades; the first opens with a little zoom.
  // from: where a swipe left the photo before (px).
  const go = (i: number, dir = 0, fade = false, from = 0) => {
    const all = shown();
    if (!all.length) return;
    i = (i + all.length) % all.length;
    const first = !stage.querySelector('img.lb-cur');
    if (!first && i === at()) return;
    setAt(i);
    const p = all[i]!, old = stage.querySelector<HTMLImageElement>('img.lb-cur');
    const img = document.createElement('img');
    img.alt = '';
    img.className = 'lb-cur';
    img.decoding = 'async';
    // the original, at its size (the browser turns it as its camera says); the Rondo's 1600 px one if it can't be shown
    img.onerror = () => { if (!img.src.includes('/api/photo?')) img.src = photoUrl(p.path, 1600); };
    img.src = viewUrl(p.path);
    stage.prepend(img);
    const still = reduceMotion(), ease = 'cubic-bezier(.2,.7,.2,1)', ms = 340;
    if (old) {
      old.classList.remove('lb-cur');
      if (still || (!dir && !fade)) old.remove();
      else if (fade) old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 600, easing: 'ease' }).onfinish = () => old.remove();
      else old.animate([{ transform: `translateX(${from}px)`, opacity: 1 }, { transform: `translateX(${-dir * 100}%)`, opacity: 0.35 }], { duration: ms, easing: ease }).onfinish = () => old.remove();
    }
    if (!still) {
      if (fade) img.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 600, easing: 'ease' });
      else if (dir && old) img.animate([{ transform: `translateX(${dir * 100}%)` }, { transform: 'none' }], { duration: ms, easing: ease });
      else img.animate([{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: ease });
    }
    // the neighbors fetched ahead: the next turn has its photo at once
    for (const k of [i + 1, i - 1]) { const n = all[(k + all.length) % all.length]; if (n && n !== p) { const pre = new Image(); pre.decoding = 'async'; pre.src = viewUrl(n.path); } }
  };
  const toggleShow = () => {
    if (playing()) { clearInterval(showTimer); setPlaying(false); return; }
    showTimer = window.setInterval(() => go(at() + 1, 1, true), 4000);
    setPlaying(true);
  };
  onSettled(() => {
    if (!reduceMotion()) root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
    go(at(), 0);
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowLeft') go(at() - 1, -1);
      else if (e.key === 'ArrowRight') go(at() + 1, 1);
      else if (e.key === ' ') { e.preventDefault(); toggleShow(); }
    };
    document.addEventListener('keydown', keys);
    // a swipe on a touch screen: the photo follows the finger, then goes on or springs back
    let swipe: { x: number; id: number } | null = null;
    const down = (e: PointerEvent) => { if (e.pointerType !== 'mouse' && !(e.target as Element).closest('button')) swipe = { x: e.clientX, id: e.pointerId }; };
    const moveP = (e: PointerEvent) => { if (!swipe || e.pointerId !== swipe.id) return; const c = stage.querySelector<HTMLImageElement>('img.lb-cur'); if (c) c.style.transform = `translateX(${e.clientX - swipe.x}px)`; };
    const end = (e: PointerEvent) => {
      if (!swipe || e.pointerId !== swipe.id) return;
      const dx = e.clientX - swipe.x, c = stage.querySelector<HTMLImageElement>('img.lb-cur');
      swipe = null;
      if (Math.abs(dx) > 60) return go(at() + (dx < 0 ? 1 : -1), dx < 0 ? 1 : -1, false, dx);
      if (c) c.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,.7,.2,1)' }).onfinish = () => { c.style.transform = ''; };
    };
    stage.addEventListener('pointerdown', down);
    stage.addEventListener('pointermove', moveP);
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    return () => { document.removeEventListener('keydown', keys); clearInterval(showTimer); };
  });
  return (
    <Portal mount={document.body}>
      <div class="lightbox" role="dialog" aria-label={t('photos.photo')} ref={(el) => { root = el; }}
        onClick={(e) => { if (e.target === e.currentTarget || (e.target as Element).classList.contains('lb-stage')) close(); }}>
        <div class="lb-stage" ref={(el) => { stage = el; }}>
          <button class="lb-nav prev" type="button" aria-label={t('photos.prev')} onClick={() => go(at() - 1, -1)}><Icon name="chevron" class="i flip" /></button>
          <button class="lb-nav next" type="button" aria-label={t('photos.next')} onClick={() => go(at() + 1, 1)}><Icon name="chevron" /></button>
        </div>
        <div class="lb-bar">
          <span class="lb-name">{fileName(cur()?.path)}</span>
          <span class="lb-meta">{cur() ? `${new Date(cur()!.modified).toLocaleDateString(dateLocale(), { dateStyle: 'medium' })} · ${t('common.nOfTotal', { n: String(at() + 1), total: String(shown().length) })}` : ''}</span>
          <button class="btn btn-sm" type="button" onClick={toggleShow}><Icon name="play" /><span>{playing() ? t('common.stop') : t('photos.slideshow')}</span></button>
          <a class="btn btn-sm" href={cur() ? `/api/files/download?path=${encodeURIComponent(cur()!.path)}` : undefined} download={fileName(cur()?.path)}>{t('common.download')}</a>
          <button class="btn btn-sm" type="button" onClick={close}><Icon name="close" /><span>{t('common.close')}</span></button>
        </div>
      </div>
    </Portal>
  );
}
