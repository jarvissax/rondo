// What both podcast parts share: an episode's row and a show's row (Library's list style), a section,
// the back button, the speeds
import { For, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { L, t } from '../../lib/i18n';
import { setPlayer, type Player } from '../../lib/state';
import { Art, thumbUrl } from '../../ui/art';
import { Icon } from '../../ui/icons';

export const POD_SPEEDS = [75, 100, 125, 150, 175, 200, 250, 300];
export const podSpeedText = (v: number) => `${new Intl.NumberFormat(L.code, { maximumFractionDigits: 2 }).format(v / 100)}×`;
export const speedOptions = (): [number, string][] => POD_SPEEDS.map((v) => [v, v === 100 ? t('podcasts.speedNormal', { speed: podSpeedText(v) }) : podSpeedText(v)]);
// a picture through the Rondo (YouTube's, or a feed's)
export const thumbOf = (u: string | undefined | null) => (u ? thumbUrl(u) : null);

// an answer that carries the player: the page's player shows it at once
export function tookPlayer(res: { player?: Player | null } | null | undefined) {
  if (res && res.player !== undefined) setPlayer(res.player);
}

export function EpRow(props: {
  title: string; sub: string; thumb?: string | null; withArt: boolean; playing?: boolean; isNew?: boolean; pct: number; played?: boolean;
  mark?: string; extra?: JSX.Element; onPlay: () => void; onMore: () => void;
}) {
  return (
    <div class={['song', 'ep-row', { 'is-playing': !!props.playing, 'no-art': !props.withArt }]} role="listitem" onClick={(e) => { if (!(e.target as Element).closest('button')) props.onMore(); }}>
      <Show when={props.withArt}><Art url={thumbOf(props.thumb)} glyph="podcast" lazy /></Show>
      <span class="s-main">
        <span class="s-title">{props.title}<Show when={props.isNew}><span class="bk-dot" title={t('podcasts.notStarted')} /></Show></span>
        <span class="s-sub">{props.sub}</span>
        <Show when={props.pct && !props.played}><span class="bk-prog"><span style={{ '--p': `${props.pct.toFixed(1)}%` }} /></span></Show>
      </span>
      <span class="s-acts">
        <Show when={props.mark}><span class="pod-mark">{props.mark}</span></Show>
        {props.extra}
        <button class="ib ib-sm" type="button" aria-label={t('common.playNameOnRondo', { name: props.title })} onClick={() => props.onPlay()}><Icon name="play" /></button>
        <button class="ib ib-sm" type="button" aria-label={t('podcasts.optionsFor', { name: props.title })} onClick={() => props.onMore()}><Icon name="more" /></button>
      </span>
    </div>
  );
}

export function ShowRow(props: { title: string; sub: string; thumb?: string | null; rank?: number; acts?: JSX.Element; onOpen: () => void }) {
  return (
    <div class="song show-row" role="listitem" onClick={(e) => { if (!(e.target as Element).closest('button')) props.onOpen(); }}>
      <Art url={thumbOf(props.thumb)} glyph="podcast" lazy />
      <span class="s-main">
        <span class="s-title"><Show when={props.rank}><span class="pod-rank">{props.rank}</span></Show>{props.title}</span>
        <span class="s-sub">{props.sub}</span>
      </span>
      <span class="s-acts">
        {props.acts}
        <button class="ib ib-sm" type="button" aria-label={t('podcasts.openName', { name: props.title })} onClick={() => props.onOpen()}><Icon name="chevron" /></button>
      </span>
    </div>
  );
}

// a section: its heading and rows in one card, as Library's lists
export function Sec(props: { title?: string; count?: string; head?: JSX.Element; empty?: string; children?: JSX.Element; loading?: boolean }) {
  return (
    <div class="lib pod-sec">
      <Show when={props.title}>
        <div class="lhdr" role="heading" aria-level="3">{props.title}<Show when={props.count}><small>{props.count}</small></Show>{props.head}</div>
      </Show>
      <div class="lib-list" role="list">
        <Show when={!props.loading} fallback={<For each={[1, 2, 3]}>{() => <div class="lib-skel" />}</For>}>
          {props.children}
          <Show when={props.empty}><div class="lib-empty"><p>{props.empty}</p></div></Show>
        </Show>
      </div>
    </div>
  );
}

export const Back = (props: { onClick: () => void }) => (
  <button class="btn btn-sm btn-quiet" type="button" onClick={() => props.onClick()}><Icon name="chevron" class="i flip" /><span>{t('podcasts.title')}</span></button>
);

// an episode sheet's buttons
export type SheetButton = { act: string; icon: string; label: string; cls?: string };
export const sheetButton = (act: string, icon: string, label: string, cls = ''): SheetButton => ({ act, icon, label, cls });
export function SheetButtons(props: { buttons: (SheetButton | false | null | undefined)[]; pick: (act: string) => void }) {
  return (
    <div class="pod-acts">
      <For each={props.buttons.filter(Boolean) as SheetButton[]}>
        {(b) => <button class={['btn', b.cls]} type="button" onClick={() => props.pick(b.act)}><Icon name={b.icon} /><span>{b.label}</span></button>}
      </For>
    </div>
  );
}
