// Wi-Fi: the network joined, the saved ones (forget), and the ones nearby (join, with a password when it
// needs one). Joining takes the Rondo off the network for a moment: the page watches until it's back.
import { createSignal, For, onSettled, Show } from 'solid-js';
import { del, get, isPairing, post, reason } from '../lib/api';
import { collator } from '../lib/format';
import { t } from '../lib/i18n';
import { resource } from '../lib/resource';
import { joining, onPairAgain, poll, setJoining } from '../lib/state';
import { Icon, Signal, Spinner } from '../ui/icons';
import { aria, Loaded, Note } from '../ui/kit';
import { confirmSheet } from '../ui/sheet';
import { toast } from '../ui/toast';

type Net = { ssid: string; signal: number; security: 'open' | 'wep' | 'psk' | 'eap'; saved?: boolean };
type Wifi = { enabled: boolean; current?: { ssid: string; ip?: string; signal?: number } | null; saved: { id: number; ssid: string }[]; nearby: Net[]; lastError?: string; joining?: string };

const wifi = resource(() => get<Wifi>('/api/wifi'));
onPairAgain(wifi.clear);
const [open, setOpen] = createSignal<string | null>(null);  // the network whose join form shows
let joinUntil = 0, joinTimer = 0;

function watchJoin() {
  clearTimeout(joinTimer);
  joinTimer = window.setTimeout(async () => {
    const j = joining();
    if (!j) return;
    try {
      const w = await get<Wifi>('/api/wifi');
      wifi.set(w);
      if (w.current?.ssid === j.ssid) {
        setJoining(null);
        toast(t('wifi.connectedTo', { name: j.ssid }));
        void poll();
      } else if (w.lastError === 'auth' && w.joining === j.ssid) {
        // the network refused the password: say so at once and open the form again
        setJoining(null);
        setOpen(j.ssid);
        toast(t('wifi.wrongPassword', { name: j.ssid }), 'err');
      } else if (Date.now() > joinUntil) {
        setJoining(null);
        toast(t('wifi.couldntJoinName', { name: j.ssid }), 'err');
      }
    } catch { /* the banner explains a dropped connection */ }
    if (joining()) watchJoin();
  }, 2000);
}

export function Wifi() {
  onSettled(() => void wifi.load());
  return (
    <section class="view" aria-labelledby="h-wifi">
      <header class="vh">
        <div class="vh-text"><h1 id="h-wifi">Wi-Fi</h1></div>
        <div class="vh-actions">
          <button class={['btn', { 'is-busy': wifi.busy() }]} type="button" onClick={() => void wifi.load()}><Icon name="refresh" /><span>{t('wifi.refresh')}</span></button>
        </div>
      </header>
      <Loaded of={wifi} error={(why) => t('wifi.couldntLoad', { reason: why })}>
        {(w) => (
          <Show when={w().enabled} fallback={<Note icon="alert">{t('wifi.off')}</Note>}>
            <div class="group">
              <div class="row wifi-current">
                <span class="tile t-wifi"><Icon name="wifi" /></span>
                <div class="row-main">
                  <div class="row-title">{w().current?.ssid ?? t('common.notConnected')}</div>
                  <div class="row-sub">{w().current ? t('wifi.connectedIp', { ip: w().current!.ip || '' }) : t('wifi.pick')}</div>
                </div>
                <Show when={w().current}>{(c) => <span class="row-value" aria-label={t('common.signal', { signal: c().signal ?? 0 })}><Signal level={c().signal ?? 0} /></span>}</Show>
              </div>
            </div>
            <h2 class="gh">{t('wifi.saved')}</h2>
            <div class="group">
              <For each={w().saved} keyed={(s) => s.id} fallback={<div class="row-empty">{t('wifi.noSaved')}</div>}>
                {(s) => (
                  <div class="row row-flat">
                    <div class="row-main"><div class="row-title">{s().ssid}<Show when={w().current?.ssid === s().ssid}><span class="tag ok">{t('common.connected')}</span></Show></div></div>
                    <button class="btn btn-sm btn-red-text" type="button" onClick={() => void forget(w(), s().id)}>{t('common.forget')}</button>
                  </div>
                )}
              </For>
            </div>
            <h2 class="gh">{t('wifi.nearby')}</h2>
            <div class="group" id="nearby">
              <For each={[...w().nearby].sort((a, b) => Number(b.ssid === w().current?.ssid) - Number(a.ssid === w().current?.ssid) || b.signal - a.signal || collator.compare(a.ssid, b.ssid))}
                keyed={(n) => n.ssid} fallback={<div class="row-empty">{t('wifi.noneFound')}</div>}>
                {(n) => <NetRow net={n()} current={w().current?.ssid} />}
              </For>
            </div>
          </Show>
        )}
      </Loaded>
    </section>
  );
}

function NetRow(props: { net: Net; current?: string }) {
  const connected = () => props.current === props.net.ssid;
  const secured = () => props.net.security !== 'open';
  const isOpen = () => open() === props.net.ssid;
  return (
    <>
      <button class="row row-flat net" type="button" aria-expanded={aria(isOpen())} disabled={connected()}
        aria-label={secured() ? t('wifi.netLabelSecured', { name: props.net.ssid, signal: props.net.signal }) : t('wifi.netLabel', { name: props.net.ssid, signal: props.net.signal })}
        onClick={() => setOpen(isOpen() ? null : props.net.ssid)}>
        <span class="ico">{secured() ? <Icon name="lock" /> : null}</span>
        <span class="row-main">
          <span class="row-title" style={{ display: 'block' }}>
            {props.net.ssid}
            {connected() ? <span class="tag ok">{t('common.connected')}</span> : props.net.saved ? <span class="tag">{t('wifi.savedTag')}</span> : null}
          </span>
        </span>
        <Show when={joining()?.ssid === props.net.ssid}><span class="joining"><Spinner />{t('wifi.joining')}</span></Show>
        <Signal level={props.net.signal} />
      </button>
      <Show when={isOpen()}>
        <Show when={props.net.security !== 'eap'} fallback={<div class="join"><Note>{t('wifi.enterprise')}</Note></div>}>
          <JoinForm net={props.net} current={props.current} />
        </Show>
      </Show>
    </>
  );
}

function JoinForm(props: { net: Net; current?: string }) {
  const needPw = () => props.net.security !== 'open' && !props.net.saved;
  const min = () => (props.net.security === 'psk' ? 8 : 1);
  const [show, setShow] = createSignal(false);
  const [err, setErr] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  let pw: HTMLInputElement | undefined;

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const ssid = props.net.ssid;
    if (pw && pw.value.length < min()) {
      setErr(min() > 1 ? t('wifi.pwShort') : t('wifi.pwType'));
      return pw.focus();
    }
    setBusy(true);
    try {
      await post('/api/wifi/join', pw ? { ssid, password: pw.value } : { ssid });
    } catch (e2) {
      setBusy(false);
      if (!isPairing(e2)) setErr(t('wifi.couldntJoin', { reason: reason(e2) }));
      return;
    }
    joinUntil = Date.now() + 30000;
    setJoining({ ssid });
    setOpen(null);
    watchJoin();
  };

  return (
    <form class="join" onSubmit={submit}>
      <Show when={needPw()}>
        <div>
          <label class="field-label" for="wifiPw">{t('wifi.passwordFor', { name: props.net.ssid })}</label>
          <div class="pw">
            <input type={show() ? 'text' : 'password'} id="wifiPw" autocomplete="off" autocapitalize="off" spellcheck={false} minlength={min()} required
              class={{ 'is-invalid': !!err() && !!pw && pw.value.length < min() }} ref={(el) => { pw = el; queueMicrotask(() => el.focus()); }} onInput={() => setErr('')} />
            <button class="btn btn-sm btn-quiet" type="button" onClick={() => { setShow(!show()); pw?.focus(); }}>{show() ? t('common.hide') : t('wifi.show')}</button>
          </div>
        </div>
      </Show>
      <Show when={props.current && props.current !== props.net.ssid}>
        <Note icon="alert">{t('wifi.leaveWarn', { current: props.current!, name: props.net.ssid })}</Note>
      </Show>
      <p class="field-err" hidden={!err()}>{err()}</p>
      <div class="join-actions">
        <button class="btn" type="button" onClick={() => setOpen(null)}>{t('common.cancel')}</button>
        <button class="btn btn-primary" type="submit" disabled={busy()}>{busy() ? t('wifi.joining') : t('wifi.join')}</button>
      </div>
    </form>
  );
}

async function forget(w: Wifi, id: number) {
  const net = w.saved.find((s) => s.id === id);
  if (!net) return;
  const ok = await confirmSheet({
    title: t('common.forgetName', { name: net.ssid }),
    text: w.current?.ssid === net.ssid ? t('wifi.forgetTextCurrent') : t('wifi.forgetText'),
    action: t('common.forget'),
  });
  if (!ok) return;
  try {
    await del(`/api/wifi/saved?id=${encodeURIComponent(id)}`);
    toast(t('wifi.forgot', { name: net.ssid }));
    void wifi.load();
  } catch (e) { if (!isPairing(e)) toast(t('wifi.couldntForget', { reason: reason(e) }), 'err'); }
}

