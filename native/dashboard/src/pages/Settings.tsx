// General: the Rondo's language (and so this page's), the display, subtitles, the wheel, and the date
// and time. Each change is saved on the Rondo at once.
import { createSignal, For, onSettled, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { api, get, isPairing, reason } from '../lib/api';
import { saveSetting, settings, type Settings as S } from '../lib/cache';
import { dateLocale } from '../lib/format';
import { html, L, t, th } from '../lib/i18n';
import { resource } from '../lib/resource';
import { onPairAgain } from '../lib/state';
import { Icon } from '../ui/icons';
import { LoadError, Seg, Select, Switch } from '../ui/kit';
import { Html } from '../ui/sheet';
import { toast } from '../ui/toast';

const fill = (v: number, min: number, max: number) => `${max > min ? ((v - min) / (max - min)) * 100 : 0}%`;

// a settings row: its tile, title and words, and its control (wide: under them on a phone)
export function SetRow(props: { tile?: string; glyph?: string; title: string; sub?: JSX.Element; wide?: boolean; children?: JSX.Element; class?: string }) {
  return (
    <div class={['row', 'set-row', { 'row-wide': !!props.wide }, props.class]}>
      <Show when={props.tile}><span class={['tile', `t-${props.tile}`]}><Icon name={props.glyph!} /></span></Show>
      <div class="row-main">
        <div class="row-title">{props.title}</div>
        <Show when={props.sub}><div class="row-sub">{props.sub}</div></Show>
      </div>
      {props.children}
    </div>
  );
}
const Control = (props: { children: JSX.Element; class?: string }) => <div class={['row-control', props.class]}>{props.children}</div>;

export function Settings() {
  onSettled(() => { void settings.load(); void dateTime.load(); });
  return (
    <section class="view" aria-labelledby="h-settings">
      <header class="vh"><div class="vh-text"><h1 id="h-settings">{t('nav.general')}</h1><p>{t('settings.intro')}</p></div></header>
      <Show when={settings.data()} fallback={
        <Show when={settings.error()} fallback={<div class="group"><For each={[1, 2, 3, 4, 5]}>{() => <div class="lib-skel" />}</For></div>}>
          {(e) => <LoadError text={t('settings.couldntLoad', { reason: reason(e()) })} retry={() => void settings.load()} />}
        </Show>
      }>
        {(s) => (
          <>
            <div class="group"><Language s={s()} /></div>
            <h2 class="gh">{t('settings.display')}</h2>
            <div class="group"><Display s={s()} /></div>
            <h2 class="gh">{t('settings.subtitles')}</h2>
            <p class="help">{t('settings.subtitlesHelp')}</p>
            <div class="group"><Show when={s().subChoices}><Subtitles s={s()} /></Show></div>
            <h2 class="gh">{t('settings.controls')}</h2>
            <div class="group"><Controls s={s()} /></div>
          </>
        )}
      </Show>
      <h2 class="gh">{t('settings.dateTime')}</h2>
      <div class="group"><DateTime /></div>
    </section>
  );
}

// the Rondo's language, and so this page's, each language in its own name: saved there, then the
// page loads again in it
function Language(props: { s: S }) {
  const [busy, setBusy] = createSignal(false);
  const langs = () => (L.languages.length ? L.languages : [{ code: L.code, name: L.name }]);
  return (
    <SetRow tile="language" glyph="globe" title={t('settings.language')} sub={t('settings.languageSub')}>
      <Control>
        <Select label={t('settings.language')} disabled={busy()} value={props.s.language || L.code} options={langs().map((l) => [l.code, l.name])}
          onChange={async (code) => {
            setBusy(true);
            try { await api('PUT', '/api/settings', { language: code }); location.reload(); }
            catch (e) { setBusy(false); if (!isPairing(e)) toast(t('common.notSaved', { reason: reason(e) }), 'err'); }
          }} />
      </Control>
    </SetRow>
  );
}

const TIMEOUTS: [number, string][] = [[15, '15 s'], [30, '30 s'], [60, '1 min'], [120, '2 min'], [300, '5 min'], [600, '10 min']];
function Display(props: { s: S }) {
  const [bright, setBright] = createSignal<number | null>(null);  // while the slider moves
  let timer = 0;
  const b = () => bright() ?? props.s.brightness;
  return (
    <>
      <SetRow wide tile="brightness" glyph="sun" title={t('settings.brightness')} sub={t('settings.brightnessSub')}>
        <Control>
          <div class="range-row">
            <Icon name="sun" />
            <input type="range" min="10" max="100" step="5" value={b()} aria-label={t('settings.brightness')} style={{ '--p': fill(b(), 10, 100) }}
              onInput={(e) => {
                const v = +e.currentTarget.value;
                setBright(v);
                clearTimeout(timer);
                timer = window.setTimeout(() => void saveSetting('brightness', v, true), 250);
              }}
              onChange={async (e) => { clearTimeout(timer); await saveSetting('brightness', +e.currentTarget.value); setBright(null); }} />
            <output>{b()}%</output>
          </div>
        </Control>
      </SetRow>
      <SetRow wide tile="timer" glyph="timer" title={t('settings.screenOff')} sub={t('settings.screenOffSub')}>
        <Control><Seg key="screenTimeoutSec" label={t('settings.screenOff')} options={TIMEOUTS} value={props.s.screenTimeoutSec} onChange={(v) => void saveSetting('screenTimeoutSec', v)} /></Control>
      </SetRow>
      <SetRow tile="lyrics" glyph="mic" title={t('settings.lyrics')} sub={t('settings.lyricsSub')}>
        <Switch on={!!props.s.lyricsOnOpen} label={t('settings.lyrics')} onChange={(v) => void saveSetting('lyricsOnOpen', v)} />
      </SetRow>
    </>
  );
}

function Controls(props: { s: S }) {
  const WHEEL: [string, string][] = [['off', t('common.off')], ['normal', t('settings.wheel.normal')], ['fast', t('settings.wheel.fast')]];
  const BUZZ: [string, string][] = [['off', t('common.off')], ['light', t('settings.buzz.light')], ['normal', t('settings.buzz.normal')], ['strong', t('settings.buzz.strong')]];
  return (
    <>
      <SetRow wide tile="accel" glyph="gauge" title={t('settings.wheelAccel')} sub={t('settings.wheelAccelSub')}>
        <Control><Seg key="wheelAcceleration" label={t('settings.wheelAccel')} options={WHEEL} value={props.s.wheelAcceleration} onChange={(v) => void saveSetting('wheelAcceleration', v)} /></Control>
      </SetRow>
      <SetRow wide tile="vibrate" glyph="vibrate" title={t('settings.wheelVibration')} sub={t('settings.wheelVibrationSub')}>
        <Control><Seg key="wheelVibration" label={t('settings.wheelVibration')} options={BUZZ} value={props.s.wheelVibration ?? 'normal'} onChange={(v) => void saveSetting('wheelVibration', v)} /></Control>
      </SetRow>
      <SetRow tile="click" glyph="volume" title={t('settings.clickSound')} sub={t('settings.clickSoundSub')}>
        <Switch on={props.s.clickSound !== false} label={t('settings.clickSound')} onChange={(v) => void saveSetting('clickSound', v)} />
      </SetRow>
    </>
  );
}

// Subtitles: the same choices as Settings › Display › Subtitles on the Y1, by index; the sample line
// shows them as they are picked
function subLineStyle(s: S): JSX.CSSProperties {
  const C = s.subChoices.colors as { hex: string }[];
  const rgba = (hex: string, pct: number) => { const n = parseInt(hex.slice(1), 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${pct / 100})`; };
  const fg = C[s.subColor]!.hex, bg = C[s.subBack]!.hex;
  const edge = fg === '#000000' ? '255,255,255' : '0,0,0', light = edge === '0,0,0' ? '255,255,255' : '0,0,0';
  const a = Math.min(1, s.subOpacity / 100 + 0.1), la = s.subOpacity / 200;
  const ring: string[] = [];
  for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) if (x || y) ring.push(`${x}px ${y}px 0 rgba(${edge},${a})`);
  const shadow = ['none', `2px 2px 3px rgba(${edge},${a})`, `-1px -1px 0 rgba(${light},${la}), 1px 1px 0 rgba(${edge},${a})`,
    `-1px -1px 0 rgba(${edge},${a}), 1px 1px 0 rgba(${light},${la})`, ring.join(', ')][s.subEdge] || 'none';
  return { color: rgba(fg, s.subOpacity), background: s.subBackOpacity ? rgba(bg, s.subBackOpacity) : 'transparent', 'font-size': `${[14, 17, 21, 27][s.subSize]}px`, 'text-shadow': shadow };
}
function Subtitles(props: { s: S }) {
  const ch = () => props.s.subChoices;
  const colors = () => (ch().colors as { name: string }[]).map((c, i): [number, string] => [i, c.name]);
  const OPACITY: [number, string][] = [[25, '25%'], [50, '50%'], [75, '75%'], [100, '100%']];
  const BACK: [number, string][] = [[0, t('settings.subtitles.none')], [25, '25%'], [50, '50%'], [75, '75%'], [100, '100%']];
  return (
    <>
      <div class="sub-preview" aria-hidden="true"><span class="sub-line" style={subLineStyle(props.s)}>{t('settings.subtitles.sample')}</span></div>
      <SetRow tile="subtitles" glyph="captions" title={t('settings.subtitles.show')} sub={t('settings.subtitles.showSub')}>
        <Switch on={!!props.s.subtitles} label={t('settings.subtitles.show')} onChange={(v) => void saveSetting('subtitles', v)} />
      </SetRow>
      <SetRow title={t('settings.subtitles.language')} sub={t('settings.subtitles.languageSub')}>
        <Control><Select label={t('settings.subtitles.language')} value={props.s.subLang || ''} options={(ch().languages as { code: string; name: string }[]).map((l) => [l.code, l.name])} onChange={(v) => void saveSetting('subLang', v)} /></Control>
      </SetRow>
      <SetRow wide title={t('settings.subtitles.size')}>
        <Control><Seg key="subSize" label={t('settings.subtitles.size')} options={(ch().sizes as string[]).map((n, i): [number, string] => [i, n])} value={props.s.subSize} onChange={(v) => void saveSetting('subSize', v)} /></Control>
      </SetRow>
      <SetRow title={t('settings.subtitles.textColor')}>
        <Control><Select label={t('settings.subtitles.textColor')} value={props.s.subColor} options={colors()} onChange={(v) => void saveSetting('subColor', v)} /></Control>
      </SetRow>
      <SetRow wide title={t('settings.subtitles.textOpacity')}>
        <Control><Seg key="subOpacity" label={t('settings.subtitles.textOpacity')} options={OPACITY} value={props.s.subOpacity} onChange={(v) => void saveSetting('subOpacity', v)} /></Control>
      </SetRow>
      <SetRow title={t('settings.subtitles.background')}>
        <Control><Select label={t('settings.subtitles.background')} value={props.s.subBack} options={colors()} onChange={(v) => void saveSetting('subBack', v)} /></Control>
      </SetRow>
      <SetRow wide title={t('settings.subtitles.backgroundOpacity')}>
        <Control><Seg key="subBackOpacity" label={t('settings.subtitles.backgroundOpacity')} options={BACK} value={props.s.subBackOpacity} onChange={(v) => void saveSetting('subBackOpacity', v)} /></Control>
      </SetRow>
      <SetRow title={t('settings.subtitles.edges')}>
        <Control><Select label={t('settings.subtitles.edges')} value={props.s.subEdge} options={(ch().edges as string[]).map((n, i): [number, string] => [i, n])} onChange={(v) => void saveSetting('subEdge', v)} /></Control>
      </SetRow>
      <div class="sub-actions"><button class="btn btn-sm" type="button" onClick={() => void saveSetting('subReset', true)}>{t('settings.subtitles.youtubeLook')}</button></div>
    </>
  );
}

// ---- Date & time (Settings › Date & time on the Rondo) ----
type DT = { now: number; offsetSec: number; zone: string; city: string; zones: { id: string; gmt: string; city: string }[]; autoTime: boolean; autoZone: boolean; clock24: boolean };
const dateTime = resource(async () => ({ ...(await get<DT>('/api/datetime')), at: Date.now() }));
onPairAgain(dateTime.clear);
// the Rondo's clock now (its zone), as words and as a datetime-local value
const rondoNow = (d: DT & { at: number }) => new Date((d.now + d.offsetSec) * 1000 + (Date.now() - d.at));
const rondoClock = (d: DT & { at: number }) => rondoNow(d).toLocaleString(dateLocale(), { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short', hour12: !d.clock24 });

async function putDateTime(body: Record<string, unknown>) {
  try {
    dateTime.set({ ...(await api<DT>('PUT', '/api/datetime', body)), at: Date.now() });
    toast(t('common.savedOnRondo'));
  } catch (e) { if (!isPairing(e)) toast(t('common.notSaved', { reason: reason(e) }), 'err'); }
}

function DateTime() {
  // the clock in the words moves on every 15 s
  const [tick, setTick] = createSignal(0);
  onSettled(() => { const id = setInterval(() => setTick((n) => n + 1), 15000); return () => clearInterval(id); });
  let value: HTMLInputElement | undefined;
  return (
    <Show when={dateTime.data()} fallback={<Show when={dateTime.error()}>{(e) => <div class="row-empty">{t('settings.date.couldntLoad', { reason: reason(e()) })}</div>}</Show>}>
      {(d) => (
        <>
          <SetRow tile="sync" glyph="sync" title={t('settings.date.auto')} sub={<Html html={(tick(), th('settings.date.autoSub', { now: html(`<b>${rondoClock(d()).replace(/[&<>]/g, '')}</b>`) }))} />}>
            <Switch on={d().autoTime} label={t('settings.date.autoLabel')} onChange={(v) => void putDateTime({ autoTime: v })} />
          </SetRow>
          <Show when={!d().autoTime}>
            <SetRow wide tile="clock" glyph="clock" title={t('settings.date.dateTime')} sub={t('settings.date.dateTimeSub')}>
              <Control class="date-set">
                <input type="datetime-local" value={rondoNow(d()).toISOString().slice(0, 16)} aria-label={t('settings.date.dateTime')} ref={(el) => { value = el; }} />
                <button class="btn btn-sm" type="button" onClick={() => {
                  // this computer's moment, shown in the Rondo's zone
                  if (value) value.value = new Date(Date.now() + d().offsetSec * 1000).toISOString().slice(0, 16);
                }}>{t('settings.date.fromHere')}</button>
                <button class="btn btn-sm btn-primary" type="button" onClick={() => {
                  const v = value?.value;
                  if (!v) return;
                  // the value is the Rondo's local time: back to UTC by its offset
                  void putDateTime({ now: Math.round(Date.parse(v + ':00Z') / 1000) - d().offsetSec });
                }}>{t('settings.date.set')}</button>
              </Control>
            </SetRow>
          </Show>
          <SetRow tile="zone" glyph="podcast" title={t('settings.date.autoZone')} sub={t('settings.date.autoZoneSub', { city: d().city, zone: d().zone })}>
            <Switch on={d().autoZone} label={t('settings.date.autoZoneLabel')} onChange={(v) => void putDateTime({ autoZone: v })} />
          </SetRow>
          <Show when={!d().autoZone}>
            <SetRow wide tile="globe" glyph="globe" title={t('settings.date.zone')}>
              <Control><Select label={t('settings.date.zone')} value={d().zone} options={d().zones.map((z) => [z.id, `${z.gmt} · ${z.city}`])} onChange={(v) => void putDateTime({ zone: v })} /></Control>
            </SetRow>
          </Show>
          <SetRow tile="timer" glyph="timer" title={t('settings.date.clock24')} sub={t('settings.date.clock24Sub')}>
            <Switch on={d().clock24} label={t('settings.date.clock24')} onChange={(v) => void putDateTime({ clock24: v })} />
          </SetRow>
        </>
      )}
    </Show>
  );
}
