// Sound (Settings › Sound on the Rondo): each output's own equalizer (a preset, or ten bands of your
// own), headphone match and loudness boost; for every output: volume leveling, the amplifier and the
// volume limit.
import { createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import { api, get, isPairing, post, reason } from '../lib/api';
import { t } from '../lib/i18n';
import { resource } from '../lib/resource';
import { onPairAgain } from '../lib/state';
import { Icon } from '../ui/icons';
import { aria, Loaded, Seg, Select, Switch } from '../ui/kit';
import { confirmSheet, openSheet, promptSheet } from '../ui/sheet';
import { toast } from '../ui/toast';
import { SetRow } from './Settings';

type Output = { key: string; label: string; preset: string; gains: number[]; boostDb: number; match?: { name: string; source: string } | null };
type Sound = {
  current: string; outputs: Output[]; freqs: number[]; presets: { id: string; name: string; note?: string }[]; userPresets: { name: string }[];
  leveling: boolean; levelingNote: string; amplifier: number; maxVolume: number; volumeLimit: number;
};

const sound = resource(() => get<Sound>('/api/sound'));
onPairAgain(sound.clear);
const [picked, setPicked] = createSignal<string | null>(null);  // the output shown (the one playing until one is picked)
const freqName = (f: number) => (f >= 1000 ? `${f / 1000}k` : String(f));
const gainName = (g: number) => (g > 0 ? `+${g.toFixed(1)}` : g.toFixed(1)).replace('.0', '');
const fill = (v: number, min: number, max: number) => `${max > min ? ((v - min) / (max - min)) * 100 : 0}%`;

function outputOf(s: Sound): Output {
  const key = picked() && s.outputs.some((o) => o.key === picked()) ? picked() : s.current;
  return s.outputs.find((o) => o.key === key) || s.outputs[0]!;
}

async function putSound(body: Record<string, unknown>, quiet = false): Promise<boolean> {
  const s = sound.data();
  if (!s) return false;
  try {
    sound.set(await api<Sound>('PUT', '/api/sound', { output: outputOf(s).key, ...body }));
    if (!quiet) toast(t('common.savedOnRondo'));
    return true;
  } catch (e) {
    if (!isPairing(e)) toast(t('common.notSaved', { reason: reason(e) }), 'err');
    void sound.load();
    return false;
  }
}

export function Sound() {
  onSettled(() => void sound.load());
  return (
    <section class="view" aria-labelledby="h-sound">
      <header class="vh"><div class="vh-text"><h1 id="h-sound">{t('nav.sound')}</h1><p>{t('sound.intro')}</p></div></header>
      <Loaded of={sound} rows={3} error={(why) => t('sound.couldntLoad', { reason: why })}>
        {(s) => <Body s={s()} />}
      </Loaded>
    </section>
  );
}

function Body(props: { s: Sound }) {
  const o = createMemo(() => outputOf(props.s));
  const presets = (): [string, string][] => [
    ...props.s.presets.map((p): [string, string] => [p.id, p.name + (p.note ? ` (${p.note})` : '')]),
    ...props.s.userPresets.map((u): [string, string] => ['user:' + u.name, u.name]),
    ...(o().match ? [['autoeq', t('sound.matchPreset', { name: o().match!.name })] as [string, string]] : []),
    ['custom', t('sound.custom')],
  ];
  const user = () => (o().preset.startsWith('user:') ? o().preset.slice(5) : '');
  // the bands while dragged (the sound follows as you drag; saved as your own bands)
  const [gains, setGains] = createSignal<number[] | null>(null);
  let eqTimer = 0;
  const shownGains = () => gains() ?? o().gains;
  const [limit, setLimit] = createSignal<number | null>(null);
  const lim = () => limit() ?? props.s.volumeLimit;
  const limitName = (v: number) => (v >= props.s.maxVolume ? t('sound.noLimit') : t('common.nOfTotal', { n: v, total: props.s.maxVolume }));

  return (
    <>
      <div class="group">
        <SetRow wide tile="output" glyph="headphones" title={t('sound.output')} sub={t('sound.outputSub')}>
          <div class="row-control">
            <div class="seg seg-wide sound-out" role="radiogroup" aria-label={t('sound.output')}>
              <For each={props.s.outputs} keyed={(x) => x.key}>
                {(x) => (
                  <button type="button" role="radio" aria-checked={aria(x().key === o().key)} onClick={() => setPicked(x().key)}>
                    {x().key === props.s.current ? t('sound.outputPlaying', { name: x().label }) : x().label}
                  </button>
                )}
              </For>
            </div>
          </div>
        </SetRow>
      </div>
      <h2 class="gh">{o().label}</h2>
      <div class="group">
        <SetRow wide tile="eq" glyph="sliders" title={t('sound.equalizer')} sub={t('sound.equalizerSub')}>
          <div class="row-control"><Select label={t('sound.presetLabel')} value={o().preset} options={presets()} onChange={(v) => void putSound({ preset: v })} /></div>
        </SetRow>
        <div class="eq">
          <For each={props.s.freqs}>
            {(fr, i) => (
              <label class="eq-band">
                <output>{gainName(shownGains()[i()] ?? 0)}</output>
                <input type="range" min="-12" max="12" step="0.5" value={shownGains()[i()]} aria-label={`${freqName(fr)} Hz`}
                  onInput={(e) => {
                    const next = [...shownGains()];
                    next[i()] = +e.currentTarget.value;
                    setGains(next);
                    clearTimeout(eqTimer);
                    eqTimer = window.setTimeout(async () => { await putSound({ custom: next }, true); setGains(null); }, 200);
                  }} />
                <span>{freqName(fr)}</span>
              </label>
            )}
          </For>
        </div>
        <div class="eq-actions">
          <button class="btn btn-sm" type="button" onClick={() => void putSound({ preset: 'flat' })}>{t('sound.flat')}</button>
          <button class="btn btn-sm" type="button" onClick={async () => {
            const name = await promptSheet({ title: t('sound.presetName'), text: t('sound.presetNameText'), action: t('common.save'), placeholder: t('common.name') });
            if (name) void putSound({ savePreset: name, custom: o().gains });
          }}><Icon name="plus" /><span>{t('sound.saveAs')}</span></button>
          <Show when={user()}>
            <button class="btn btn-sm btn-red-text" type="button" onClick={async () => {
              const name = user();
              if (await confirmSheet({ title: t('common.deleteName', { name }), text: t('sound.deleteText'), action: t('common.delete') })) void putSound({ deletePreset: name });
            }}><Icon name="trash" /><span>{t('sound.deletePreset', { name: user() })}</span></button>
          </Show>
        </div>
        <Show when={o().key !== 'speaker'}>
          <SetRow tile="search" glyph="search" title={t('sound.match')}
            sub={o().match ? (o().preset === 'autoeq' ? t('sound.matchInUse', { name: o().match!.name, source: o().match!.source }) : t('sound.matchSub', { name: o().match!.name, source: o().match!.source })) : t('sound.matchNone')}>
            <button class="btn btn-sm" type="button" onClick={() => findMatch(o())}>{o().match ? t('sound.changeModel') : t('sound.findModel')}</button>
          </SetRow>
        </Show>
        <SetRow wide tile="now" glyph="volume" title={t('sound.boost')} sub={t('sound.boostSub')}>
          <div class="row-control">
            <Seg key="boostDb" label={t('sound.boost')} options={[[0, t('common.off')], [3, '+3 dB'], [6, '+6 dB'], [9, '+9 dB'], [12, '+12 dB']]} value={o().boostDb} onChange={(v) => void putSound({ boostDb: v })} />
          </div>
        </SetRow>
      </div>
      <h2 class="gh">{t('sound.every')}</h2>
      <div class="group">
        <SetRow tile="level" glyph="gauge" title={t('sound.leveling')} sub={props.s.levelingNote}>
          <Switch on={props.s.leveling} label={t('sound.leveling')} onChange={(v) => void putSound({ leveling: v })} />
        </SetRow>
        <Show when={props.s.amplifier >= 0}>
          <SetRow wide tile="amp" glyph="bolt" title={t('sound.amplifier')} sub={t('sound.amplifierSub')}>
            <div class="row-control">
              <Seg key="amplifier" label={t('sound.amplifier')} options={[[0, t('sound.standard')], [1, '+2 dB'], [2, '+4 dB'], [3, '+6 dB']]} value={props.s.amplifier} onChange={(v) => void putSound({ amplifier: v })} />
            </div>
          </SetRow>
        </Show>
        <SetRow wide tile="limit" glyph="lock" title={t('sound.limit')} sub={t('sound.limitSub')}>
          <div class="row-control">
            <div class="range-row">
              <Icon name="volume" />
              <input type="range" min="1" max={props.s.maxVolume} step="1" value={lim()} aria-label={t('sound.limit')} style={{ '--p': fill(lim(), 1, props.s.maxVolume) }}
                onInput={(e) => setLimit(+e.currentTarget.value)}
                onChange={async (e) => { await putSound({ volumeLimit: +e.currentTarget.value }); setLimit(null); }} />
              <output>{limitName(lim())}</output>
            </div>
          </div>
        </SetRow>
      </div>
    </>
  );
}

// Headphone match: a model looked up on the server's AutoEq index, its correction kept with the output
function findMatch(o: Output) {
  type Item = { id: string; name: string; source: string };
  const [list, setList] = createSignal<{ items?: Item[]; text?: string } | null>(null);
  let asked = 0;
  const search = async (q: string) => {
    q = q.trim();
    if (!q) return;
    const mine = ++asked;
    setList({ text: t('sound.looking') });
    try {
      const r = await get<{ items?: Item[] }>(`/api/sound/match?q=${encodeURIComponent(q)}`, { timeout: 60000 });
      if (mine === asked) setList((r.items || []).length ? { items: r.items } : { text: t('sound.noModel') });
    } catch (e) {
      if (mine === asked) setList({ text: (e as { status?: number }).status === 404 ? t('sound.serverOld') : reason(e) });
    }
  };
  const first = o.key.startsWith('bt:') ? o.label : '';
  openSheet((close) => (
    <>
      <h2>{t('sound.match')}</h2>
      <p>{t('sound.matchFor', { name: o.label })}</p>
      <form class="sheet-form" onSubmit={(e) => { e.preventDefault(); void search((e.currentTarget.elements[0] as HTMLInputElement).value); }}>
        <label class="search pick-search"><Icon name="search" /><input type="search" placeholder={t('sound.matchPlaceholder')} value={first} autocomplete="off" aria-label={t('sound.model')} /></label>
      </form>
      <div class="match-list">
        <Show when={list()}>
          {(l) => (
            <Show when={l().items} fallback={<div class="row-empty">{l().text}</div>}>
              {(items) => (
                <For each={items()} keyed={(it) => it.id}>
                  {(it) => (
                    <button type="button" onClick={async () => {
                      setList({ text: t('sound.getting', { name: it().name }) });
                      try {
                        sound.set(await post<Sound>('/api/sound/match', { output: o.key, id: it().id, name: it().name, source: it().source }, { timeout: 60000 }));
                        close();
                        toast(t('sound.inUse', { name: it().name, output: o.label }));
                      } catch (err) { setList({ text: reason(err) }); }
                    }}>
                      <div class="row-title">{it().name}</div>
                      <div class="row-sub">{t('sound.measuredBy', { source: it().source })}</div>
                    </button>
                  )}
                </For>
              )}
            </Show>
          )}
        </Show>
      </div>
      <div class="sheet-actions"><button class="btn" type="button" onClick={close}>{t('common.close')}</button></div>
    </>
  ));
  if (first) void search(first);
}
