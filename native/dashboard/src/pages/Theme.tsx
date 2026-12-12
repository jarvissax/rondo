// Theme: the accent, appearance, text size and the main menu's entries, with a preview of the Rondo's
// main menu; the Rondo redraws as they change (saved as they are picked, one request at a time).
import { createEffect, createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import { api, get, isPairing, reason } from '../lib/api';
import { setTheme, theme } from '../lib/cache';
import { accentTop, applyAccent, artColor, darker } from '../lib/color';
import { t } from '../lib/i18n';
import { bookLen, bookPos } from '../lib/player';
import { position, status } from '../lib/state';
import { ART_RETRY_MS, withTry } from '../ui/art';
import { Battery, BrandMark, BrandTile, Icon, Tile, type Brand } from '../ui/icons';
import { aria, Switch } from '../ui/kit';

type MenuEntry = { id: string; label: string; visible: boolean; locked?: boolean };
type ThemeData = { accent: string; appearance: 'light' | 'dark'; textScale: number; menu: MenuEntry[]; presets?: { name: string; accent: string }[] };

// each entry's tile on the Y1 (t: the preview's colors behind it, Tiles in Widgets.kt)
const MENU: Record<string, { tile: string; glyph: string; brand?: Brand; t: [string, string]; title: () => string }> = {
  music: { tile: 'music', glyph: 'note', brand: 'music', t: ['#ff5a72', '#c8102e'], title: () => 'YouTube Music' },
  videos: { tile: 'video', glyph: 'play', brand: 'video', t: ['#ff6a5c', '#d7001a'], title: () => 'YouTube' },
  whatsapp: { tile: 'whatsapp', glyph: 'chat', brand: 'whatsapp', t: ['#63f08e', '#17a74c'], title: () => 'WhatsApp' },
  device: { tile: 'device', glyph: 'library', t: ['#5fb7ff', '#1f73e0'], title: () => t('common.library') },
  podcasts: { tile: 'podcasts', glyph: 'podcast', t: ['#e07bff', '#9b30d9'], title: () => t('podcasts.title') },
  nowPlaying: { tile: 'now', glyph: 'bars', t: ['#7be07b', '#26a83b'], title: () => t('overview.nothingPlaying') },
  radio: { tile: 'radio', glyph: 'radio', t: ['#ffb04d', '#f07a12'], title: () => t('nav.fmRadio') },
  coverFlow: { tile: 'coverFlow', glyph: 'stack', t: ['#8fa3b8', '#52657a'], title: () => 'Cover Flow' },
  settings: { tile: 'settings', glyph: 'gear', t: ['#b8bcc4', '#6f747d'], title: () => t('common.settings') },
};
const entry = (id: string) => MENU[id] || MENU.settings!;
const textScaleName = (s: number) => (s < 1.3 ? t('theme.sizeSmall') : s > 1.5 ? t('theme.sizeLarge') : t('theme.sizeMedium'));

const [loadError, setLoadError] = createSignal<unknown>(null);
const [applied, setApplied] = createSignal<{ state: 'busy' | 'ok' | 'err' | ''; why?: string; fade?: boolean }>({ state: '' });
const [pvSel, setPvSel] = createSignal<string | null>(null);

async function loadTheme() {
  try {
    const th = await get<ThemeData>('/api/theme');
    setTheme(th);
    applyAccent(th.accent);
    setLoadError(null);
  } catch (e) { if (!isPairing(e)) setLoadError(() => e); }
}

// changes go out one request at a time; what changes meanwhile goes with the next
let pending: Record<string, unknown> = {}, timer = 0, busy = false, fadeTimer = 0;
function changeTheme(patch: Partial<ThemeData>, wait = 0) {
  const cur = theme() as ThemeData;
  setTheme({ ...cur, ...patch });
  if (patch.accent) applyAccent(patch.accent);
  const wire: Record<string, unknown> = { ...patch };
  if (patch.menu) wire.menu = patch.menu.map(({ id, visible }) => ({ id, visible }));
  Object.assign(pending, wire);
  clearTimeout(fadeTimer);
  setApplied({ state: 'busy' });
  clearTimeout(timer);
  timer = window.setTimeout(flush, wait);
}
async function flush() {
  if (busy || !Object.keys(pending).length) return;
  const body = pending;
  pending = {};
  busy = true;
  try {
    const res = await api<ThemeData>('PUT', '/api/theme', body);
    if (!Object.keys(pending).length) { setTheme(res); applyAccent(res.accent); }
    setApplied({ state: 'ok' });
    fadeTimer = window.setTimeout(() => setApplied({ state: 'ok', fade: true }), 2600);
  } catch (e) {
    if (!isPairing(e)) setApplied({ state: 'err', why: reason(e) });
  } finally {
    busy = false;
    if (Object.keys(pending).length) void flush();
  }
}
function resend() {
  const cur = theme() as ThemeData;
  pending = { accent: cur.accent, appearance: cur.appearance, textScale: cur.textScale, menu: cur.menu.map(({ id, visible }) => ({ id, visible })) };
  void flush();
}

export function Theme() {
  onSettled(() => void loadTheme());
  const th = () => theme() as ThemeData | null;
  return (
    <section class="view" aria-labelledby="h-theme">
      <header class="vh"><div class="vh-text"><h1 id="h-theme">{t('nav.theme')}</h1><p>{t('theme.intro')}</p></div></header>
      <div class="theme">
        <div class="theme-preview">
          <div class="bezel"><Show when={th() && !loadError()} fallback={<div class="screen" role="img" aria-label={t('theme.previewLabel')} />}>{(_) => <Preview th={th()!} />}</Show></div>
          <p class={['applied', { ok: applied().state === 'ok', err: applied().state === 'err' || !!loadError(), fade: !!applied().fade }]} role="status" aria-live="polite">
            <Show when={!loadError()} fallback={<><Icon name="alert" /><span>{t('theme.couldntLoad', { reason: reason(loadError()) })}</span>{' '}<button class="link" type="button" onClick={() => void loadTheme()}>{t('common.tryAgain')}</button></>}>
              <Show when={applied().state === 'busy'}><span>{t('theme.applying')}</span></Show>
              <Show when={applied().state === 'ok'}><Icon name="check" /><span>{t('theme.applied')}</span></Show>
              <Show when={applied().state === 'err'}><Icon name="alert" /><span>{t('theme.notApplied', { reason: applied().why ?? '' })}</span>{' '}<button class="link" type="button" onClick={resend}>{t('common.tryAgain')}</button></Show>
            </Show>
          </p>
        </div>
        <Show when={th()}>{(_) => <Controls th={th()!} />}</Show>
      </div>
    </section>
  );
}

function Preview(props: { th: ThemeData }) {
  const items = createMemo(() => props.th.menu.filter((m) => m.visible));
  const sel = () => (items().some((m) => m.id === pvSel()) ? pvSel() : items()[0]?.id ?? null);
  const level = () => status()?.battery?.level ?? 80;
  return (
    <div class="screen" role="img"
      aria-label={t('theme.previewLong', { items: items().map((m) => m.label).join(', '), appearance: props.th.appearance === 'dark' ? t('theme.dark') : t('theme.light'), size: textScaleName(props.th.textScale) })}>
      <div class={['pv', { dark: props.th.appearance === 'dark' }]} style={{ '--s': String(props.th.textScale) }}>
        <div class="pv-bar">
          <Show when={status()?.player?.playing}><svg class="pv-play" aria-hidden="true"><use href="#i-play" /></svg></Show>
          <b>Rondo</b>
          <span class="pv-right">
            <svg class="pv-wifi" style={{ opacity: status()?.wifi ? 1 : 0.25 }} aria-hidden="true"><use href="#i-wifi" /></svg>
            <span class="pv-pct">{level()}%</span>
            <Battery level={level()} class="pv-batt" />
          </span>
        </div>
        <div class="pv-body">
          <Show when={items().length} fallback={<div class="pv-empty">{t('theme.nothingInMenu')}</div>}>
            <div class="pv-list">
              <For each={items()} keyed={(m) => m.id}>
                {(m) => {
                  const d = () => entry(m().id);
                  return (
                    <div class={['pv-row', { sel: m().id === sel() }]} onClick={() => setPvSel(m().id)}>
                      <Show when={d().brand} fallback={<span class="pv-tile" style={{ '--t1': d().t[0], '--t2': d().t[1] }}><svg aria-hidden="true"><use href={`#i-${d().glyph}`} /></svg></span>}>
                        {(b) => <BrandTile brand={b()} class="pv-tile" />}
                      </Show>
                      <span class="pv-label">{m().label}</span>
                      <svg class="pv-chev" aria-hidden="true"><use href="#i-chevron" /></svg>
                    </div>
                  );
                }}
              </For>
            </div>
            <div class="pv-div" />
            <Pane id={sel() ?? ''} />
          </Show>
        </div>
      </div>
    </div>
  );
}

// the pane right of the menu: the entry's picture and title; Now Playing's the cover, title and progress,
// colored from the cover (as the device)
function Pane(props: { id: string }) {
  const p = () => status()?.player;
  const d = () => entry(props.id);
  const [tint, setTint] = createSignal<string | null>(null);
  const [cover, setCover] = createSignal<string | null>(null);
  const art = createMemo(() => (props.id === 'nowPlaying' ? p()?.art || '' : ''));
  createEffect(() => art(), (url) => {
    setCover(null);
    setTint(null);
    if (!url) return;
    let live = true, tries = 0;
    const img = new Image();
    img.onload = () => { if (live) { setCover(img.src); setTint(artColor(img)); } };
    img.onerror = () => { if (live && ++tries <= ART_RETRY_MS.length) setTimeout(() => { if (live) img.src = withTry(url, tries); }, ART_RETRY_MS[tries - 1]); };
    img.src = url;
    return () => { live = false; };
  });
  const progress = () => {
    const pl = p();
    if (!pl) return 0;
    const dur = bookLen(pl);
    return dur ? (bookPos(pl, position()) / dur) * 100 : 0;
  };
  return (
    <Show when={props.id === 'nowPlaying' && p()} fallback={
      <div class="pv-pane" style={{ '--p1': d().t[0], '--p2': d().t[1], '--p3': darker(d().t[1], 0.7) }}>
        <div class="pv-visual boxed">
          <Show when={d().brand} fallback={<svg class="pv-glyph" aria-hidden="true"><use href={`#i-${d().glyph}`} /></svg>}>
            {(b) => <BrandMark brand={b()} class={`pv-glyph pv-mark${b() === 'video' ? ' wide' : b() === 'whatsapp' ? ' wa' : ''}`} />}
          </Show>
        </div>
        <div class="pv-pt">{d().title()}</div>
      </div>
    }>
      {(pl) => (
        <div class="pv-pane" style={{ '--p1': tint() ?? '#4a505c', '--p2': tint() ? darker(tint()!, 0.7) : '#20232a', '--p3': tint() ? darker(tint()!, 0.45) : '#16181d' }}>
          <div class="pv-visual art"><Show when={cover()}>{(c) => <img alt="" class="ok" src={c()} />}</Show></div>
          <div class="pv-pt">{pl().title}</div>
          <Show when={(pl().subtitle || '').split(' · ')[0]}>{(sub) => <div class="pv-pd">{sub()}</div>}</Show>
          <div class="pv-prog"><span style={{ '--p': `${progress()}%` }} /></div>
        </div>
      )}
    </Show>
  );
}

function Controls(props: { th: ThemeData }) {
  const cur = () => (props.th.accent || '').toLowerCase();
  const presets = () => (props.th.presets?.length ? props.th.presets : [{ name: t('theme.ipodBlue'), accent: '#1c5ccc' }]);
  const isPreset = () => presets().some((p) => p.accent.toLowerCase() === cur());
  const move = (i: number, d: number) => {
    const menu = props.th.menu.map((m) => ({ ...m })), j = i + d;
    if (j < 0 || j >= menu.length) return;
    [menu[i], menu[j]] = [menu[j]!, menu[i]!];
    changeTheme({ menu });
  };
  return (
    <div class="theme-controls">
      <section class="ctl-block" aria-labelledby="h-accent">
        <h2 class="gh" id="h-accent">{t('theme.accent')}</h2>
        <p class="help">{t('theme.accentHelp')}</p>
        <div class="swatches" role="radiogroup" aria-labelledby="h-accent">
          <For each={presets()} keyed={(p) => p.accent}>
            {(p) => (
              <button class="sw" type="button" role="radio" aria-checked={aria(p().accent.toLowerCase() === cur())}
                style={{ '--c': p().accent, '--top': accentTop(p().accent) }} onClick={() => changeTheme({ accent: p().accent.toLowerCase() })}>
                <span class="sw-dot"><Icon name="check" /></span><span>{p().name}</span>
              </button>
            )}
          </For>
          <div class="sw sw-custom" role="radio" aria-checked={aria(!isPreset())} style={{ '--c': cur(), '--top': accentTop(cur()) }}>
            <span class="sw-dot"><Icon name="check" /></span>
            <span>{isPreset() ? t('theme.custom') : cur()}</span>
            <input type="color" value={cur()} aria-label={t('theme.customColor')}
              onInput={(e) => changeTheme({ accent: e.currentTarget.value.toLowerCase() }, 350)}
              onChange={(e) => changeTheme({ accent: e.currentTarget.value.toLowerCase() }, 0)} />
          </div>
        </div>
      </section>
      <section class="ctl-block" aria-labelledby="h-appearance">
        <h2 class="gh" id="h-appearance">{t('theme.appearance')}</h2>
        <div class="seg seg-wide" role="radiogroup" aria-labelledby="h-appearance">
          <button type="button" role="radio" aria-checked={aria(props.th.appearance === 'light')} onClick={() => changeTheme({ appearance: 'light' })}>{t('theme.light')}</button>
          <button type="button" role="radio" aria-checked={aria(props.th.appearance === 'dark')} onClick={() => changeTheme({ appearance: 'dark' })}>{t('theme.dark')}</button>
        </div>
      </section>
      <section class="ctl-block" aria-labelledby="h-text">
        <h2 class="gh" id="h-text">{t('theme.textSize')}</h2>
        <div class="seg seg-wide" role="radiogroup" aria-labelledby="h-text">
          <For each={[[1.25, 'aa-s', t('theme.small')], [1.4, 'aa-m', t('theme.medium')], [1.55, 'aa-l', t('theme.large')]] as [number, string, string][]}>
            {([v, cls, label]) => (
              <button type="button" role="radio" aria-checked={aria(Math.abs(v - props.th.textScale) < 0.01)} onClick={() => changeTheme({ textScale: v })}>
                <span class={['aa', cls]}>Aa</span> <span>{label}</span>
              </button>
            )}
          </For>
        </div>
      </section>
      <section class="ctl-block" aria-labelledby="h-menu">
        <h2 class="gh" id="h-menu">{t('theme.mainMenu')}</h2>
        <p class="help">{t('theme.menuHelp')}</p>
        <div class="group">
          <For each={props.th.menu} keyed={(m) => m.id}>
            {(m, i) => (
              <div class={['row', 'menu-row', { 'is-off': !m().visible }]}>
                <Show when={entry(m().id).brand} fallback={<Tile tile={entry(m().id).tile} glyph={entry(m().id).glyph} />}>{(b) => <BrandTile brand={b()} />}</Show>
                <div class="row-main"><div class="row-title">{m().label}</div><Show when={!m().visible}><div class="row-sub">{t('theme.hidden')}</div></Show></div>
                <div class="row-ctl">
                  <button class="ib ib-sm" type="button" aria-label={t('theme.moveUp', { name: m().label })} disabled={i() === 0} onClick={() => move(i(), -1)}><Icon name="up" /></button>
                  <button class="ib ib-sm" type="button" aria-label={t('theme.moveDown', { name: m().label })} disabled={i() === props.th.menu.length - 1} onClick={() => move(i(), 1)}><Icon name="down" /></button>
                  <Show when={!m().locked} fallback={<span class="locked" title={t('theme.locked')}><Icon name="lock" /><span class="sr-only">{t('theme.alwaysShown')}</span></span>}>
                    <Switch on={m().visible} label={t('theme.show', { name: m().label })} onChange={() => {
                      const id = m().id;
                      changeTheme({ menu: props.th.menu.map((x) => (x.id === id ? { ...x, visible: !x.visible } : { ...x })) });
                    }} />
                  </Show>
                </div>
              </div>
            )}
          </For>
        </div>
      </section>
    </div>
  );
}
