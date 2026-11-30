// Artwork: a song's or video's (GET /api/art), a picture on the card (GET /api/photo), or YouTube's
// through the Rondo (GET /api/thumb). The Y1 is slow, so a list's art loads when it nears the screen,
// four at a time, a failed one tried again after 1.5, 4 and 10 s; it fades in over its glyph.
import { createEffect, createMemo, createSignal, onSettled, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Icon } from './icons';

export const ART_RETRY_MS = [1500, 4000, 10000];
export const withTry = (url: string, tries: number) => (tries ? url + (url.includes('?') ? '&' : '?') + 'r=' + tries : url);
export const artUrl = (path: string, size: number) => `/api/art?path=${encodeURIComponent(path)}&size=${size}`;
export const photoUrl = (path: string, size: number) => `/api/photo?path=${encodeURIComponent(path)}&size=${size}`;
export const thumbUrl = (path: string) => `/api/thumb?path=${encodeURIComponent(path)}`;

// the shared line: elements near the screen, loaded four at a time
type Waiting = { el: Element; visible: boolean; start: () => void };
const waiting = new Map<Element, Waiting>();
let active = 0;
const io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
  for (const e of entries) {
    const w = waiting.get(e.target);
    if (w) w.visible = e.isIntersecting;
  }
  pump();
}, { rootMargin: '300px 0px' });
function pump() {
  for (const w of [...waiting.values()]) {
    if (active >= 4) return;
    if (!w.visible || !w.el.isConnected) continue;
    waiting.delete(w.el);
    io?.unobserve(w.el);
    active++;
    w.start();
  }
}
const finished = () => { active--; pump(); };

// <span class="art">: its glyph, then the picture once it came. lazy: when near the screen (lists);
// else at once (a sheet, the player).
export function Art(props: { url: string | null | undefined; glyph?: string; class?: string; lazy?: boolean; style?: JSX.CSSProperties; onColor?: (img: HTMLImageElement) => void; children?: JSX.Element }) {
  const [src, setSrc] = createSignal<string | null>(null);
  let el: HTMLSpanElement | undefined;
  let tries = 0, url = '';

  const load = (counted: boolean) => {
    const want = url;
    const img = new Image();
    img.decoding = 'async';
    let settled = false;
    const done = () => { if (!settled) { settled = true; if (counted) finished(); } };
    img.onload = () => {
      done();
      if (want !== url) return;
      setSrc(img.src);
      if (props.onColor) props.onColor(img);
    };
    img.onerror = () => {
      done();
      if (want !== url || ++tries > ART_RETRY_MS.length) return;
      setTimeout(() => { if (want === url && el?.isConnected) queue(); }, ART_RETRY_MS[tries - 1]);
    };
    img.src = withTry(want, tries);
  };
  const queue = () => {
    if (!props.lazy || !io || !el) return load(false);
    waiting.set(el, { el, visible: false, start: () => load(true) });
    io.observe(el);
  };
  const start = (next: string | null | undefined) => {
    if ((next || '') === url) return;
    url = next || '';
    tries = 0;
    setSrc(null);
    if (el) { waiting.delete(el); io?.unobserve(el); }
    if (url) queue();
  };

  // the address can change while the element stays: the new picture then
  // (a memo: Solid 2 effects run again on every change upstream, even to the same address)
  const want = createMemo(() => props.url || '');
  createEffect(() => want(), (u) => start(u));
  onSettled(() => () => { if (el) { waiting.delete(el); io?.unobserve(el); } });

  return (
    <span class={props.class ?? 'art'} style={props.style} ref={(node) => { el = node; }}>
      {props.glyph && <Icon name={props.glyph} />}
      <Show when={src()}>{(s) => <img alt="" src={s()} ref={(img) => requestAnimationFrame(() => img.classList.add('ok'))} />}</Show>
      {props.children}
    </span>
  );
}
