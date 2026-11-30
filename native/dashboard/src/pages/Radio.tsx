// FM Radio: the Rondo's radio, asked every 1.5 s while the page is open (station names and the signal
// change on their own). Only what changed updates, so a click or a field being typed in is never lost.
import { createSignal, For, Show } from 'solid-js';
import { api, get, isPairing, reason } from '../lib/api';
import { t } from '../lib/i18n';
import { poll, resource } from '../lib/resource';
import { onPairAgain } from '../lib/state';
import { Icon } from '../ui/icons';
import { Loaded, Note, Seg, Switch } from '../ui/kit';
import { toast } from '../ui/toast';

type Preset = { frequency: number; name: string };
type Radio = {
  headphones: boolean; error?: string; on: boolean; starting?: boolean; seeking?: boolean; scanning?: boolean; muted?: boolean; stereo?: boolean;
  frequency: number; min: number; max: number; band: 'world' | 'japan'; speaker?: boolean; signal: number; name?: string; text?: string;
  volume: number; maxVolume: number; presets: Preset[]; found: Preset[];
};

const radio = resource(() => get<Radio>('/api/radio'));
onPairAgain(radio.clear);
const fmName = (f: number) => `${Math.floor(f / 10)}.${f % 10}`;
const fill = (v: number, min: number, max: number) => `${max > min ? ((v - min) / (max - min)) * 100 : 0}%`;

async function put(path: string, body?: unknown, method = 'PUT') {
  try { radio.set(await api<Radio>(method, `/api/radio${path}`, body)); }
  catch (e) { if (!isPairing(e)) toast(t('common.didntWork', { reason: reason(e) }), 'err'); }
}
const savePresets = (presets: Preset[]) => put('/presets', { presets });

function stateText(r: Radio) {
  const busy = r.starting ? t('common.turningOn') : r.scanning ? t('radio.scanning') : r.seeking ? t('common.searching') : '';
  return !r.on ? (busy || t('radio.off')) : [busy || (r.muted ? t('radio.muted') : r.stereo ? t('radio.stereo') : t('radio.mono')), r.speaker ? t('radio.speaker') : t('radio.headphones')].join(' · ');
}

export function Radio() {
  poll(() => radio.load(), 1500);
  return (
    <section class="view" aria-labelledby="h-radio">
      <header class="vh"><div class="vh-text"><h1 id="h-radio">{t('nav.fmRadio')}</h1><p>{t('radio.intro')}</p></div></header>
      <Loaded of={radio} error={(why) => t('radio.couldntLoad', { reason: why })}>
        {(r) => (
          <>
            <Show when={!r().headphones} fallback={<Show when={r().error === 'chip'}><Note icon="alert" class="err">{t('radio.chip')}</Note></Show>}>
              <Note icon="alert">{t('radio.plugHeadphones')}</Note>
            </Show>
            <Hero r={r()} />
            <h2 class="gh">{t('radio.savedStations')}</h2>
            <div class="group">
              <For each={r().presets || []} keyed={(p) => p.frequency} fallback={<div class="row-empty">{t('radio.noSaved')}</div>}>
                {(p, i) => (
                  <div class="row fm-preset">
                    <div class="row-main">
                      <button class="btn btn-sm btn-quiet fm-row-freq" type="button" onClick={() => void put('', r().on ? { frequency: p().frequency } : { frequency: p().frequency, on: true })}>{fmName(p().frequency)}</button>
                      <input type="text" class="fm-name-input" value={p().name} placeholder={t('common.name')} maxlength={40} aria-label={t('radio.nameFor', { frequency: fmName(p().frequency) })}
                        onChange={(e) => { const f = p().frequency, name = e.currentTarget.value.trim(); void savePresets(r().presets.map((x) => (x.frequency === f ? { ...x, name } : x))); }} />
                      <Show when={p().frequency === r().frequency && r().on}><span class="fm-playing">{t('common.playing')}</span></Show>
                    </div>
                    <div class="bt-actions">
                      <button class="ib ib-sm" type="button" aria-label={t('common.moveUp')} disabled={i() === 0} onClick={() => move(r().presets, i(), -1)}><Icon name="up" /></button>
                      <button class="ib ib-sm" type="button" aria-label={t('common.moveDown')} disabled={i() === r().presets.length - 1} onClick={() => move(r().presets, i(), 1)}><Icon name="down" /></button>
                      <button class="ib ib-sm danger" type="button" aria-label={t('radio.remove', { frequency: fmName(p().frequency) })}
                        onClick={() => { const at = i(); void savePresets(r().presets.filter((_, k) => k !== at)); }}><Icon name="trash" /></button>
                    </div>
                  </div>
                )}
              </For>
            </div>
            <h2 class="gh" style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between' }}>
              {t('radio.found')}{' '}
              <button class="btn btn-sm" type="button" disabled={!(r().on && !r().scanning)} onClick={() => void put('/scan', undefined, 'POST')}>{r().scanning ? t('radio.scanning') : t('radio.scan')}</button>
            </h2>
            <div class="group">
              <For each={r().found || []} keyed={(s) => s.frequency} fallback={<div class="row-empty">{r().scanning ? t('radio.scanningLong') : t('radio.scanHint')}</div>}>
                {(s) => (
                  <div class="row">
                    <div class="row-main">
                      <div class="row-title">{fmName(s().frequency)} MHz<Show when={s().frequency === r().frequency && r().on}>{' '}<span class="fm-playing">{t('common.playing')}</span></Show></div>
                      <Show when={s().name}><div class="row-sub">{s().name}</div></Show>
                    </div>
                    <div class="bt-actions">
                      <button class="btn btn-sm" type="button" disabled={!r().on} onClick={() => void put('', r().on ? { frequency: s().frequency } : { frequency: s().frequency, on: true })}>{t('common.play')}</button>
                      <button class="btn btn-sm btn-quiet" type="button" onClick={() => void savePresets([...r().presets, { frequency: s().frequency, name: s().name || '' }])}>{t('common.save')}</button>
                    </div>
                  </div>
                )}
              </For>
            </div>
            <h2 class="gh">{t('radio.outputRegion')}</h2>
            <div class="group">
              <div class="row row-wide set-row">
                <div class="row-main"><div class="row-title">{t('sound.output')}</div><div class="row-sub">{r().speaker ? t('radio.outputSubBoth') : t('radio.outputSub')}</div></div>
                <div class="row-control"><Seg wide={false} label={t('sound.output')} options={[['0', t('radio.headphones')], ['1', t('radio.speaker')]]} value={r().speaker ? '1' : '0'} onChange={(v) => void put('', { speaker: v === '1' })} /></div>
              </div>
              <div class="row row-wide set-row">
                <div class="row-main"><div class="row-title">{t('radio.region')}</div><div class="row-sub">{t('radio.regionSub')}</div></div>
                <div class="row-control"><Seg wide={false} label={t('radio.region')} options={[['world', t('radio.world')], ['japan', t('radio.japan')]]} value={r().band} onChange={(v) => void put('', { band: v })} /></div>
              </div>
            </div>
          </>
        )}
      </Loaded>
    </section>
  );
}

function move(presets: Preset[], i: number, d: number) {
  const list = [...presets], j = i + d;
  [list[i], list[j]] = [list[j]!, list[i]!];
  void savePresets(list);
}

function Hero(props: { r: Radio }) {
  const r = () => props.r;
  const [dial, setDial] = createSignal<number | null>(null);  // the frequency while the dial is dragged
  const [vol, setVol] = createSignal<number | null>(null);    // the volume while dragged
  let volTimer = 0;
  const freq = () => dial() ?? r().frequency;
  const volume = () => vol() ?? r().volume;
  const saved = () => (r().presets || []).some((p) => p.frequency === r().frequency);
  const labels = () => {
    const out: number[] = [];
    for (let f = Math.ceil(r().min / 40) * 40; f <= r().max; f += r().band === 'japan' ? 20 : 40) out.push(f);
    return out;
  };
  const step = (d: number) => (
    <button class="btn btn-sm" type="button" disabled={!r().on} onClick={() => void put('', { frequency: Math.min(r().max, Math.max(r().min, r().frequency + d)) })}>{d > 0 ? '+' : '−'}0.1</button>
  );
  return (
    <div class={['fm-hero', { 'is-off': !r().on }]}>
      <div class="fm-top">
        <span class="fm-state">
          <Show when={r().on}>
            <span class="fm-bars" aria-hidden="true">
              <For each={[1, 2, 3, 4]}>{(i) => <i class={{ on: i <= r().signal }} style={{ height: `${i * 3}px` }} />}</For>
            </span>
          </Show>
          <span>{stateText(r())}</span>
        </span>
        <Switch on={r().on || !!r().starting} label={t('common.radio')} disabled={r().starting} onChange={() => void put('', { on: !(r().on || r().starting) })} />
      </div>
      <div class="fm-freq">{fmName(freq())}<small>MHz</small></div>
      <div class="fm-name">{r().name || ''}</div>
      <div class="fm-text">{r().text || ''}</div>
      <input class="fm-dial" type="range" min={r().min} max={r().max} step="1" value={freq()} aria-label={t('radio.frequency')} disabled={!r().on}
        style={{ '--p': fill(freq(), r().min, r().max) }}
        onInput={(e) => setDial(+e.currentTarget.value)}
        onChange={async (e) => { await put('', { frequency: +e.currentTarget.value }); setDial(null); }} />
      <div class="fm-scale"><For each={labels()}>{(f) => <span>{f / 10}</span>}</For></div>
      <div class="fm-controls">
        <button class="ib" type="button" aria-label={t('radio.prevStation')} disabled={!r().on} onClick={() => void put('/seek', { up: false }, 'POST')}><Icon name="prev" /></button>
        {step(-1)}
        <form class="fm-tune" onSubmit={(e) => {
          e.preventDefault();
          const input = e.currentTarget.elements[0] as HTMLInputElement;
          const f = Math.round(parseFloat(input.value.replace(',', '.')) * 10);
          if (!(f >= r().min && f <= r().max)) return toast(t('radio.pickFrequency', { min: fmName(r().min), max: fmName(r().max) }), 'err');
          input.blur();
          void put('', { frequency: f });
        }}>
          <input type="text" inputmode="decimal" value={fmName(r().frequency)} aria-label={t('radio.frequencyMhz')} disabled={!r().on} />
          <button class="btn btn-sm" type="submit" disabled={!r().on}>{t('radio.tune')}</button>
        </form>
        {step(1)}
        <button class="ib" type="button" aria-label={t('radio.nextStation')} disabled={!r().on} onClick={() => void put('/seek', { up: true }, 'POST')}><Icon name="next" /></button>
      </div>
      <div class="fm-volume">
        <Icon name="volume" />
        <input type="range" min="0" max={r().maxVolume} step="1" value={volume()} aria-label={t('radio.volume')} style={{ '--p': fill(volume(), 0, r().maxVolume) }}
          onInput={(e) => {
            const v = +e.currentTarget.value;
            setVol(v);
            clearTimeout(volTimer);
            volTimer = window.setTimeout(() => { api('PUT', '/api/radio', { volume: v }).catch(() => {}); }, 150);
          }}
          onChange={async (e) => { clearTimeout(volTimer); await put('', { volume: +e.currentTarget.value }); setVol(null); }} />
        <output>{volume()}</output>
      </div>
      <div class="fm-controls">
        <button class="btn btn-sm" type="button" disabled={!r().on} onClick={() => void put('', { muted: !r().muted })}>{r().muted ? t('radio.unmute') : t('radio.mute')}</button>
        <button class="btn btn-sm" type="button" disabled={saved()} onClick={() => void savePresets([...r().presets, { frequency: r().frequency, name: r().name || '' }].sort((a, x) => a.frequency - x.frequency))}>
          {saved() ? t('radio.saved') : t('radio.saveStation')}
        </button>
      </div>
    </div>
  );
}
