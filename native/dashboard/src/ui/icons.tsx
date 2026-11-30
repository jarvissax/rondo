// Icons from index.html's sprite, the Rondo mark, and the small SVGs drawn per value (battery, signal,
// YouTube's, YouTube Music's and WhatsApp's marks as on the Y1's menu)
import type { JSX } from '@solidjs/web';
import { clamp } from '../lib/format';

export function Icon(props: { name: string; class?: string }) {
  return <svg class={props.class ?? 'i'} aria-hidden="true"><use href={`#i-${props.name}`} /></svg>;
}

// the mark's ring and playhead: turns while something loads (the boot animation's circling playhead)
export function Spinner(props: { class?: string }) {
  return (
    <svg class={props.class ?? 'spin'} viewBox="-66 -66 132 132" aria-hidden="true">
      <g class="mark-ring" fill="none" stroke-width="13" stroke-linecap="round">
        <path d="M57.965 2.024A58 58 0 1 1 12.059-56.733" stroke="#f5f5f7" />
        <path d="M29-50.229A58 58 0 0 1 55.753-15.987" stroke="#ff3b4f" />
      </g>
      <path d="M-9-15v30L16 0z" fill="#ff3b4f" stroke="#ff3b4f" stroke-width="3" stroke-linejoin="round" />
    </svg>
  );
}

export const MarkGlyph = () => <svg class="i" aria-hidden="true"><use href="#mark" /></svg>;

// a colored tile with a glyph (no glyph: the Rondo mark), as the Y1's menu rows
export function Tile(props: { tile: string; glyph?: string; class?: string }) {
  return <span class={[props.class ?? 'tile', `t-${props.tile}`]}>{props.glyph ? <Icon name={props.glyph} /> : <MarkGlyph />}</span>;
}

// battery charge color by level, like the device: green from 50 %, amber from 20 %, red below
export const battColor = (level: number) => (level >= 50 ? '#34c759' : level >= 20 ? '#ff9f0a' : '#ff3b30');
export function Battery(props: { level: number; charging?: boolean; colored?: boolean; class?: string }) {
  const w = () => (16.6 * clamp(props.level / 100, 0, 1)).toFixed(2);
  const fill = () => (props.colored === false ? 'currentColor' : props.charging ? '#34c759' : battColor(props.level));
  return (
    <svg class={props.class ?? 'i'} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="0.9" y="6.6" width="19.4" height="10.8" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.5" />
      <rect x="21.4" y="9.6" width="2.1" height="4.8" rx=".8" fill="currentColor" />
      <rect x="2.6" y="8.3" width={w()} height="7.4" rx="1" fill={fill()} />
    </svg>
  );
}

export function Signal(props: { level: number; class?: string }) {
  const off = (n: number) => ({ off: props.level < n });
  return (
    <svg class={props.class ?? 'sig'} viewBox="0 0 24 24" aria-hidden="true">
      <g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
        <path class={off(4)} d="M4.22 8.22a11 11 0 0 1 15.56 0" />
        <path class={off(3)} d="M7.05 11.05a7 7 0 0 1 9.9 0" />
        <path class={off(2)} d="M9.88 13.88a3 3 0 0 1 4.24 0" />
      </g>
      <circle class={off(1)} cx="12" cy="18.5" r="1.7" fill="currentColor" />
    </svg>
  );
}

export type Brand = 'video' | 'music' | 'whatsapp' | 'spotify';
export function BrandMark(props: { brand: Brand; class?: string }): JSX.Element {
  const cls = () => props.class ?? 'brand-glyph';
  return (
    <>
      {props.brand === 'video' && (
        <svg class={[cls(), 'yt']} viewBox="0 0 28.57 20" aria-hidden="true">
          <path fill="currentColor" d="M27.9727 3.12324C27.6435 1.89323 26.6768 .926623 25.4468 .597366C23.2197 0 14.285 0 14.285 0C14.285 0 5.35042 0 3.12323 .597366C1.89323 .926623 .926623 1.89323 .597366 3.12324C0 5.35042 0 10 0 10C0 10 0 14.6496 .597366 16.8768C.926623 18.1068 1.89323 19.0734 3.12323 19.4026C5.35042 20 14.285 20 14.285 20C14.285 20 23.2197 20 25.4468 19.4026C26.6768 19.0734 27.6435 18.1068 27.9727 16.8768C28.5701 14.6496 28.5701 10 28.5701 10C28.5701 10 28.5677 5.35042 27.9727 3.12324Z" />
          <path class="cut" d="M11.4253 14.2854L18.8477 10.0004L11.4253 5.71533Z" />
        </svg>
      )}
      {props.brand === 'music' && (
        <svg class={cls()} viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="10.2" fill="none" stroke="currentColor" stroke-width="2.3" />
          <path fill="currentColor" d="M9.3 16.4L16.9 12L9.3 7.6Z" />
        </svg>
      )}
      {props.brand === 'spotify' && (  /* Simple Icons' mark (CC0): the waves cut out, the tile showing through */
        <svg class={cls()} viewBox="0 0 24 24" aria-hidden="true">
          <path fill="currentColor" d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z" />
        </svg>
      )}
      {props.brand === 'whatsapp' && (
        <svg class={cls()} viewBox="0 0 24 24" aria-hidden="true">
          <path fill="currentColor" d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
        </svg>
      )}
    </>
  );
}
const BRAND_CLASS: Record<Brand, string> = { video: 't-youtube', music: 't-ytmusic', whatsapp: 't-whatsapp', spotify: 't-spotify' };
export function BrandTile(props: { brand: Brand; class?: string }) {
  return <span class={[props.class ?? 'tile', BRAND_CLASS[props.brand]]}><BrandMark brand={props.brand} /></span>;
}
