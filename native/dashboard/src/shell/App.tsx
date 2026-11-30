// The app: the sidebar (a computer) or the top bar and tabs (a phone), the page shown, the mini player,
// the connection banner, the sheet and the toast. Pages are #hash routes.
import { createEffect, createMemo, For, Show } from 'solid-js';
import { Dynamic } from '@solidjs/web';
import type { JSX } from '@solidjs/web';
import { t } from '../lib/i18n';
import { badges, joining, online, pairing, route, screen, setRoute, status } from '../lib/state';
import { playerAction } from '../lib/player';
import { Art } from '../ui/art';
import { Battery, BrandTile, Icon, Signal, Tile, type Brand } from '../ui/icons';
import { Sheet } from '../ui/sheet';
import { Toast } from '../ui/toast';
import { PAGES as PAGE_VIEWS } from '../pages';
import { Offline, Pair } from './screens';
import { DropZone, UploadsWatcher } from '../pages/library/Uploads';

type NavItem = { id: string; label: () => string; short?: () => string; tile?: string; glyph?: string; brand?: Brand; tab?: boolean } | { group: () => string };
// the sidebar in groups, as on the Rondo: what's on it, how it connects, how it behaves
const NAV: NavItem[] = [
  { id: 'overview', label: () => t('nav.overview'), tile: 'rondo', tab: true },
  { id: 'library', label: () => t('common.library'), tile: 'device', glyph: 'library', tab: true },
  { id: 'radio', label: () => t('nav.fmRadio'), short: () => t('common.radio'), tile: 'radio', glyph: 'radio', tab: true },
  { id: 'youtube', label: () => 'YouTube', brand: 'video', tab: true },
  { id: 'spotify', label: () => 'Spotify', brand: 'spotify' },
  { id: 'podcasts', label: () => t('podcasts.title'), tile: 'podcasts', glyph: 'podcast', tab: true },
  { group: () => t('nav.connections') },
  { id: 'wifi', label: () => 'Wi-Fi', tile: 'wifi', glyph: 'wifi' },
  { id: 'bluetooth', label: () => 'Bluetooth', tile: 'bluetooth', glyph: 'bluetooth' },
  { id: 'server', label: () => t('nav.server'), tile: 'server', glyph: 'cloud' },
  { group: () => t('common.settings') },
  { id: 'sound', label: () => t('nav.sound'), tile: 'sound', glyph: 'sliders' },
  { id: 'theme', label: () => t('nav.theme'), tile: 'theme', glyph: 'theme' },
  { id: 'settings', label: () => t('nav.general'), tile: 'settings', glyph: 'gear' },
];
type Page = Extract<NavItem, { id: string }>;
// the phone's fifth tab: the pages without a tab of their own, in the sidebar's groups
const MORE: Page = { id: 'more', label: () => t('common.settings'), tile: 'settings', glyph: 'gear' };
const PAGES: Page[] = [...(NAV.filter((n) => 'id' in n) as Page[]), MORE];
const TABS: Page[] = [...PAGES.filter((n) => n.tab), MORE];
const inMore = (id: string) => !TABS.some((n) => n.id === id && n !== MORE);

const NavTile = (props: { page: Page }) =>
  props.page.brand ? <BrandTile brand={props.page.brand} /> : <Tile tile={props.page.tile!} glyph={props.page.glyph} />;

function Badge(props: { id: string }) {
  return (
    <span class="nav-badge">
      <Show when={badges()[props.id]}>{(n) => <span class="dot-badge" aria-label={t('upload.badge', { count: n() })}>{n()}</span>}</Show>
    </span>
  );
}

export function readHash() {
  const id = location.hash.slice(1);
  setRoute(PAGES.some((n) => n.id === id) ? id : 'overview');
}

export function StatusBits(props: { side?: boolean }) {
  return (
    <Show when={status()}>
      {(st) => (
        <>
          <Show when={st().wifi}>
            {(w) => (
              <span class="stat" title={`Wi-Fi: ${w().ssid}`}>
                <Signal level={w().signal ?? 0} class="i" />
                <Show when={props.side}><span class="side-only">{w().ssid}</span></Show>
              </span>
            )}
          </Show>
          <span class="stat" title={st().battery?.charging ? t('overview.batteryCharging') : t('overview.battery')}>
            <Battery level={st().battery?.level ?? 0} charging={st().battery?.charging} />
            <span>{st().battery?.level ?? '–'}%</span>
          </span>
        </>
      )}
    </Show>
  );
}

function Mini() {
  const p = createMemo(() => status()?.player);
  return (
    <div class="mini" hidden={!p()}>
      <Show when={p()}>
        {(pl) => (
          <>
            <Art url={pl().art} glyph="note" />
            <a class="s-main" href="#overview" style={{ color: 'inherit', 'text-decoration': 'none' }}>
              <div class="s-title">{pl().title}</div>
              <div class="s-sub">{pl().subtitle || ''}</div>
            </a>
            <button class="ib ib-sm" type="button" aria-label={pl().playing ? t('common.pause') : t('common.play')} onClick={() => void playerAction('toggle')}>
              <Icon name={pl().playing ? 'pause' : 'play'} />
            </button>
          </>
        )}
      </Show>
    </div>
  );
}

export function App(props: { retry: () => void }): JSX.Element {
  // the window's title, and the top of a page that just opened
  createEffect(() => route(), (id) => {
    document.title = id === 'overview' ? 'Rondo' : `${PAGES.find((n) => n.id === id)?.label() ?? ''} · Rondo`;
    window.scrollTo(0, 0);
  });
  const current = (id: string) => (route() === id || (id === 'more' && inMore(route())) ? 'page' : undefined);

  return (
    <>
      <Show when={screen() === 'pair'}><Pair /></Show>
      <Show when={screen() === 'offline'}><Offline retry={props.retry} /></Show>
      <div class="app" hidden={screen() !== 'app'}>
        <aside class="side">
          <a class="brand" href="#overview" aria-label={t('nav.brand')}>
            <svg class="brand-mark" aria-hidden="true"><use href="#mark" /></svg>
            <svg class="brand-word" aria-hidden="true"><use href="#wordmark" /></svg>
          </a>
          <nav class="nav" aria-label={t('nav.sections')}>
            <For each={NAV}>
              {(n) =>
                'group' in n ? (
                  <div class="nav-group">{n.group()}</div>
                ) : (
                  <a href={`#${n.id}`} aria-current={route() === n.id ? 'page' : undefined}>
                    <NavTile page={n} />
                    <span>{n.label()}</span>
                    <Badge id={n.id} />
                    <Icon name="chevron" class="chev" />
                  </a>
                )
              }
            </For>
          </nav>
          <div class="side-foot">
            <Mini />
            <div class="side-status"><StatusBits side /></div>
          </div>
        </aside>

        <header class="top">
          <a class="brand" href="#overview" aria-label={t('nav.brand')}>
            <svg class="brand-mark" aria-hidden="true"><use href="#mark" /></svg>
            <svg class="brand-word" aria-hidden="true"><use href="#wordmark" /></svg>
          </a>
          <div class="top-status"><StatusBits /></div>
        </header>

        <div class="banner" role="status" hidden={online()}>
          <Icon name="alert" />
          <span>{joining() ? t('banner.joining', { name: joining()!.ssid }) : t('banner.lostOpen')}</span>
        </div>

        <main class="main">
          {/* a new pairing draws the page again, so it asks again for what it shows */}
          <Show when={pairing() + 1} keyed>{(_n) => <Pages />}</Show>
        </main>

        <nav class="tabs" aria-label={t('nav.sections')}>
          <For each={TABS}>
            {(n) => (
              <a class="tab" href={`#${n.id}`} aria-current={current(n.id)}>
                <span class="tab-wrap"><NavTile page={n} /><Badge id={n.id} /></span>
                <span>{n.short?.() ?? n.label()}</span>
              </a>
            )}
          </For>
        </nav>
      </div>
      <DropZone />
      <UploadsWatcher />
      <Sheet />
      <Toast />
    </>
  );
}

// the page the address names (More: the pages without a tab, on a phone)
function Pages() {
  return (
    <>
      <For each={PAGES}>
        {(n) => (
          <Show when={route() === n.id && n.id !== 'more'}>
            <Dynamic component={PAGE_VIEWS[n.id] ?? (() => <section class="view"><header class="vh"><h1>{n.label()}</h1></header></section>)} />
          </Show>
        )}
      </For>
      <Show when={route() === 'more'}>
        <section class="view" aria-labelledby="h-more">
          <header class="vh"><h1 id="h-more">{t('common.settings')}</h1></header>
          <MoreRows />
        </section>
      </Show>
    </>
  );
}

// the phone's Settings tab: the pages without a tab, in the sidebar's groups
function MoreRows() {
  const groups = () => {
    const out: { title?: string; rows: Page[] }[] = [{ rows: [] }];
    for (const n of NAV.filter((x) => !('tab' in x && x.tab))) {
      if ('group' in n) out.push({ title: n.group(), rows: [] });
      else out[out.length - 1]!.rows.push(n);
    }
    return out.filter((g) => g.rows.length);
  };
  return (
    <For each={groups()}>
      {(g) => (
        <>
          <Show when={g.title}><h2 class="gh">{g.title}</h2></Show>
          <div class="group">
            <For each={g.rows}>
              {(n) => (
                <a class="row more-row" href={`#${n.id}`}>
                  <NavTile page={n} />
                  <div class="row-main"><div class="row-title">{n.label()}</div></div>
                  <Icon name="chevron" class="chev" />
                </a>
              )}
            </For>
          </div>
        </>
      )}
    </For>
  );
}
