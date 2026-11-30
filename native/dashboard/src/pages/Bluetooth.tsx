// Bluetooth: on or off, the headphones and speakers paired with the Rondo (connect, disconnect,
// forget) and the others nearby (pair). The Rondo searches while this page is open: it is asked every
// 2 s, and 30 s without that stops the search.
import { For, Show } from 'solid-js';
import { api, get, isPairing, post, reason } from '../lib/api';
import { t } from '../lib/i18n';
import { poll, resource } from '../lib/resource';
import { onPairAgain } from '../lib/state';
import { Icon, Spinner } from '../ui/icons';
import { Loaded, Note, Switch } from '../ui/kit';
import { confirmSheet } from '../ui/sheet';
import { toast } from '../ui/toast';

type Device = { address: string; name: string; kind: string; status?: 'connected' | 'connecting' | ''; audio?: boolean; pairing?: boolean };
type Bt = { available: boolean; state: 'on' | 'off' | 'turning_on' | 'turning_off'; searching?: boolean; mine?: Device[]; others?: Device[] };

const bt = resource(() => get<Bt>('/api/bluetooth'));
onPairAgain(bt.clear);

async function act(run: () => Promise<Bt>) {
  try { bt.set(await run()); }
  catch (e) { if (!isPairing(e)) toast(t('common.didntWork', { reason: reason(e) }), 'err'); }
}

export function Bluetooth() {
  poll(() => bt.load(), 2000);
  const on = () => bt.data()?.state === 'on';
  return (
    <section class="view" aria-labelledby="h-bluetooth">
      <header class="vh">
        <div class="vh-text"><h1 id="h-bluetooth">Bluetooth</h1><p>{t('bluetooth.intro')}</p></div>
        <div class="vh-actions">
          <button class="btn" type="button" hidden={!(bt.data()?.available && on())} onClick={async () => {
            try { bt.set(await post<Bt>('/api/bluetooth/search')); }
            catch (e) { if (!isPairing(e)) toast(t('bluetooth.couldntSearch', { reason: reason(e) }), 'err'); }
          }}><Icon name="refresh" /><span>{t('bluetooth.searchAgain')}</span></button>
        </div>
      </header>
      <Loaded of={bt} error={(why) => t('bluetooth.couldntLoad', { reason: why })}>
        {(b) => (
          <Show when={b().available} fallback={<Note icon="alert">{t('bluetooth.none')}</Note>}>
            <div class="group">
              <div class="row wifi-current">
                <span class="tile t-bluetooth"><Icon name="bluetooth" /></span>
                <div class="row-main">
                  <div class="row-title">Bluetooth</div>
                  <div class="row-sub">{({ on: t('common.on'), off: t('common.off'), turning_on: t('common.turningOn'), turning_off: t('common.turningOff') } as Record<string, string>)[b().state] || ''}</div>
                </div>
                <Switch on={b().state === 'on' || b().state === 'turning_on'} label="Bluetooth" disabled={b().state.startsWith('turning')}
                  onChange={(v) => void act(() => api<Bt>('PUT', '/api/bluetooth', { enabled: v }))} />
              </div>
            </div>
            <Show when={b().state === 'on'}>
              <h2 class="gh">{t('bluetooth.mine')}</h2>
              <div class="group">
                <For each={b().mine || []} keyed={(d) => d.address} fallback={<div class="row-empty">{t('bluetooth.noPaired')}</div>}>
                  {(d) => <Mine device={d()} />}
                </For>
              </div>
              <h2 class="gh">
                {t('bluetooth.others')}
                <Show when={b().searching}>{' '}<span class="joining"><Spinner />{t('common.searching')}</span></Show>
              </h2>
              <div class="group">
                <For each={b().others || []} keyed={(d) => d.address} fallback={<div class="row-empty">{b().searching ? t('bluetooth.looking') : t('bluetooth.noneFound')}</div>}>
                  {(d) => (
                    <div class="row">
                      <div class="row-main"><div class="row-title">{d().name}</div><div class="row-sub">{d().kind}</div></div>
                      <div class="bt-actions">
                        <Show when={!d().pairing} fallback={<span class="joining"><Spinner />{t('bluetooth.pairing')}</span>}>
                          <button class="btn btn-sm" type="button" onClick={() => void act(() => post<Bt>('/api/bluetooth/connect', { address: d().address }))}>{t('bluetooth.pair')}</button>
                        </Show>
                      </div>
                    </div>
                  )}
                </For>
              </div>
              <Note class="info">{t('bluetooth.pinNote')}</Note>
            </Show>
          </Show>
        )}
      </Loaded>
    </section>
  );
}

function Mine(props: { device: Device }) {
  const d = () => props.device;
  const connected = () => d().status === 'connected', connecting = () => d().status === 'connecting';
  return (
    <div class="row">
      <div class="row-main">
        <div class="row-title">{d().name}<Show when={connected()}><span class="tag ok">{t('common.connected')}</span></Show></div>
        <div class="row-sub">{connected() ? t('bluetooth.musicHere') : connecting() ? t('common.connecting') : d().audio ? t('bluetooth.kindNotConnected', { kind: d().kind }) : d().kind}</div>
      </div>
      <div class="bt-actions">
        <Show when={!connecting()} fallback={<span class="joining"><Spinner />{t('common.connecting')}</span>}>
          <Show when={connected()} fallback={
            <button class="btn btn-sm btn-primary" type="button" onClick={() => void act(() => post<Bt>('/api/bluetooth/connect', { address: d().address }))}>{t('common.connect')}</button>
          }>
            <button class="btn btn-sm" type="button" onClick={() => void act(() => post<Bt>('/api/bluetooth/disconnect', { address: d().address }))}>{t('bluetooth.disconnect')}</button>
          </Show>
        </Show>
        <button class="btn btn-sm btn-red-text" type="button" onClick={async () => {
          if (!(await confirmSheet({ title: t('common.forgetName', { name: d().name }), text: t('bluetooth.forgetText'), action: t('common.forget') }))) return;
          await act(() => post<Bt>('/api/bluetooth/forget', { address: d().address }));
        }}>{t('common.forget')}</button>
      </div>
    </div>
  );
}
