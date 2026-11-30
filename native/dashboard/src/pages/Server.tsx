// Server: the Rondo server connected, connecting to one (its address and a code from its admin page,
// or a token), the connection test, and what uses it
import { createSignal, onSettled, Show } from 'solid-js';
import { api, isPairing, post, reason, type ApiError } from '../lib/api';
import { insecure, server, type Server as Srv } from '../lib/cache';
import { esc } from '../lib/format';
import { html, t, th } from '../lib/i18n';
import { BrandTile, Icon } from '../ui/icons';
import { Loaded } from '../ui/kit';
import { Html } from '../ui/sheet';
import { toast } from '../ui/toast';

export function Server() {
  onSettled(() => void server.load());
  return (
    <section class="view" aria-labelledby="h-server">
      <header class="vh"><div class="vh-text"><h1 id="h-server">{t('nav.server')}</h1><p>{t('server.intro')}</p></div></header>
      <Loaded of={server} error={(why) => t('settings.couldntLoad', { reason: why })}>
        {(s) => <Body s={s()} />}
      </Loaded>
    </section>
  );
}

const adminOf = (s: Srv) => (s.url ? `${s.url.replace(/\/+$/, '')}/admin` : '');

function Body(props: { s: Srv }) {
  return (
    <>
      <div class="group">
        <div class="srv-field">
          <div class="row-title">{t('server.yours')}</div>
          <div class="row-sub srv-now">
            <span class="srv-url">{props.s.url || t('server.none')}</span>
            <Show when={props.s.url}><span class={['tag', insecure(props.s.url) ? 'warn' : 'ok']}>{insecure(props.s.url) ? t('server.notEncrypted') : t('server.encrypted')}</span></Show>
            <span class={['tag', props.s.tokenSet ? 'ok' : 'warn']}>{props.s.tokenSet ? t('common.connected') : t('common.notConnected')}</span>
          </div>
          <Show when={insecure(props.s.url)}><p class="row-sub srv-warn">{t('server.plainHttp')}</p></Show>
          <Show when={adminOf(props.s)}><p class="row-sub"><a class="link" href={adminOf(props.s)} target="_blank" rel="noopener">{t('server.openAdmin')}</a></p></Show>
        </div>
      </div>
      <div class="group"><Connect s={props.s} /></div>
      <div class="group"><Token s={props.s} /></div>
      <Test />
      <h2 class="gh">{t('server.usedFor')}</h2>
      <div class="group">
        <a class="row more-row" href="#youtube">
          <BrandTile brand="video" />
          <div class="row-main"><div class="row-title">YouTube</div><div class="row-sub">{!props.s.url ? t('server.ytDirect') : props.s.direct ? t('server.ytDirectSwitch') : t('server.ytVia')}</div></div>
          <Icon name="chevron" class="chev" />
        </a>
        <div class="row set-row">
          <BrandTile brand="whatsapp" />
          <div class="row-main"><div class="row-title">WhatsApp</div>
            <div class="row-sub">
              <Show when={props.s.url} fallback={t('server.waNone')}>
                <Html html={th('server.waLinkOpen', { link: html(`<a class="link" href="${esc(adminOf(props.s))}#whatsapp" target="_blank" rel="noopener">${esc(t('common.openIt'))}</a>`) })} />
              </Show>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

function Connect(props: { s: Srv }) {
  const [url, setUrl] = createSignal(props.s.url || '');
  const [code, setCode] = createSignal('');
  const [err, setErr] = createSignal<{ text: string; field?: 'url' | 'code' } | null>(null);
  const [busy, setBusy] = createSignal(false);
  let urlInput: HTMLInputElement | undefined, codeInput: HTMLInputElement | undefined;
  // the address typed in, or null after showing why it isn't one
  const checked = () => {
    const v = url().trim().replace(/\/+$/, '');
    let ok = false;
    try { ok = ['http:', 'https:'].includes(new URL(v).protocol); } catch { /* invalid */ }
    if (ok) return v;
    setErr({ text: t('server.badUrl'), field: 'url' });
    urlInput?.focus();
    return null;
  };
  return (
    <form class="srv-field" onSubmit={async (e) => {
      e.preventDefault();
      const u = checked();
      if (!u) return;
      const c = code().replace(/\D/g, '');
      if (c.length !== 6) { setErr({ text: t('server.codeNeeded'), field: 'code' }); return codeInput?.focus(); }
      setBusy(true);
      try {
        server.set(await api<Srv>('PUT', '/api/server', { url: u, code: c }));
        toast(t('server.connected'));
      } catch (e2) {
        if (isPairing(e2)) return;
        const er = e2 as ApiError;
        setErr({ text: er.status === 403 ? t('server.wrongCode') : er.code === 'unreachable' ? t('server.unreachable') : t('server.couldntConnect', { reason: reason(e2) }) });
      } finally { setBusy(false); }
    }}>
      <div class="row-title">{t('server.connectTo')}</div>
      <p class="row-sub">{t('server.connectHelp')}</p>
      <label class="field-label" for="srvUrl" style={{ 'margin-top': '12px' }}>{t('server.address')}</label>
      <div class="field-row">
        <input type="url" id="srvUrl" value={url()} placeholder={t('server.addressPlaceholder')} inputmode="url" autocapitalize="off" autocomplete="url" spellcheck={false}
          class={{ 'is-invalid': err()?.field === 'url' }} ref={(el) => { urlInput = el; }} onInput={(e) => { setUrl(e.currentTarget.value); setErr(null); }} />
      </div>
      <p class="row-sub srv-warn" hidden={!insecure(url().trim())}>{t('server.plainHttpWarn')}</p>
      <label class="field-label" for="srvCode" style={{ 'margin-top': '12px' }}>{t('server.code')}</label>
      <div class="field-row">
        <input type="text" id="srvCode" inputmode="numeric" autocomplete="one-time-code" placeholder="123 456" spellcheck={false}
          class={{ 'is-invalid': err()?.field === 'code' }} ref={(el) => { codeInput = el; }}
          onInput={(e) => {
            // a code as 123 456, the way the admin page shows it, however it was typed or pasted
            const el = e.currentTarget, digits = el.value.replace(/\D/g, '').slice(0, 6);
            const shown = digits.length > 3 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : digits;
            if (el.value !== shown) { const atEnd = el.selectionStart === el.value.length; el.value = shown; if (atEnd) el.setSelectionRange(shown.length, shown.length); }
            setCode(shown);
            setErr(null);
          }} />
      </div>
      <p class="field-err" hidden={!err()}>{err()?.text}</p>
      <div class="join-actions" style={{ 'margin-top': '12px' }}>
        <button class="btn" type="button" onClick={async () => {
          const u = checked();
          if (!u) return;
          try { server.set(await api<Srv>('PUT', '/api/server', { url: u })); toast(t('server.addressSaved')); }
          catch (e2) { if (!isPairing(e2)) setErr({ text: t('common.notSaved', { reason: reason(e2) }) }); }
        }}>{t('server.saveAddress')}</button>
        <button class="btn btn-primary" type="submit" disabled={busy()}>{busy() ? t('common.connecting') : t('common.connect')}</button>
      </div>
    </form>
  );
}

function Token(props: { s: Srv }) {
  const [open, setOpen] = createSignal(false);
  const [err, setErr] = createSignal('');
  let input: HTMLInputElement | undefined;
  return (
    <div class="srv-field">
      <div class="srv-token">
        <div class="row-main">
          <div class="row-title">{t('server.token')} <span class={['tag', props.s.tokenSet ? 'ok' : 'warn']}>{props.s.tokenSet ? t('server.set') : t('server.notSet')}</span></div>
          <div class="row-sub">{t('server.tokenHelp')}</div>
        </div>
        <button class="btn btn-sm" type="button" hidden={open()} onClick={() => { setOpen(true); queueMicrotask(() => input?.focus()); }}>{props.s.tokenSet ? t('server.replaceToken') : t('server.addToken')}</button>
      </div>
      <form hidden={!open()} style={{ 'margin-top': '14px' }} onSubmit={async (e) => {
        e.preventDefault();
        const v = input?.value.trim() || '';
        if (!v) { setErr(t('server.pasteFirst')); return input?.focus(); }
        try { server.set(await api<Srv>('PUT', '/api/server', { token: v })); toast(t('server.tokenSaved')); setOpen(false); if (input) input.value = ''; }
        catch (e2) { if (!isPairing(e2)) setErr(t('common.notSaved', { reason: reason(e2) })); }
      }}>
        <label class="field-label" for="srvToken">{t('server.newToken')}</label>
        <div class="field-row"><input type="password" id="srvToken" autocomplete="off" autocapitalize="off" spellcheck={false} placeholder={t('server.tokenPlaceholder')} ref={(el) => { input = el; }} onInput={() => setErr('')} /></div>
        <p class="field-err" hidden={!err()}>{err()}</p>
        <div class="join-actions" style={{ 'margin-top': '12px' }}>
          <button class="btn" type="button" onClick={() => { setOpen(false); if (input) input.value = ''; }}>{t('common.cancel')}</button>
          <button class="btn btn-primary" type="submit">{t('server.saveToken')}</button>
        </div>
      </form>
    </div>
  );
}

type TestResult = { ok: boolean; error?: string; latencyMs?: number; version?: string; versionOk?: boolean; versionNeeded?: string; playbackOk?: boolean; ytdlp?: string; signedIn?: boolean };
// one fact of the connection test: a check (or an alert when not ok), title, note, value
function TestRow(props: { ok: boolean; title: string; sub?: string; value: string; detail?: string; muted?: boolean }) {
  return (
    <div class="row">
      {props.ok ? (props.muted ? <svg class="i" aria-hidden="true"><use href="#i-info" /></svg> : <svg class="i ok-ico" aria-hidden="true"><use href="#i-check" /></svg>)
        : <svg class="i" aria-hidden="true" style={{ color: 'var(--amber)' }}><use href="#i-alert" /></svg>}
      <div class="row-main">
        <div class="row-title">{props.title}</div>
        <Show when={props.sub}><div class="row-sub">{props.sub}</div></Show>
        <Show when={props.detail}><div class="row-sub">{props.detail}</div></Show>
      </div>
      <div class="row-value">{props.value}</div>
    </div>
  );
}
function Test() {
  const [busy, setBusy] = createSignal(false);
  const [res, setRes] = createSignal<TestResult | null>(null);
  const run = async () => {
    setBusy(true);
    let r: TestResult;
    try { r = await post<TestResult>('/api/server/test', undefined, { timeout: 30000 }); }
    catch (e) {
      if (isPairing(e)) return setBusy(false);
      const er = e as ApiError;
      r = { ok: false, error: er.status === 0 ? 'rondo' : er.code || t('server.errorStatus', { status: String(er.status) }) };
    }
    setBusy(false);
    setRes(r);
  };
  const failure = (r: TestResult): [string, string] => ({
    unreachable: [t('server.cantReach'), t('server.cantReachText')],
    unauthorized: [t('server.refused'), t('server.refusedText')],
    rondo: [t('server.rondoNoAnswer'), t('server.rondoNoAnswerText')],
    none: [t('server.noServer'), t('server.noServerText')],
  } as Record<string, [string, string]>)[r.error || ''] || [t('server.testFailed'), r.error || t('server.noDetails')];
  return (
    <div class="group test">
      <div class="test-head">
        <div class="row-main"><div class="row-title">{t('server.test')}</div><div class="row-sub">{t('server.testSub')}</div></div>
        <button class={['btn', 'btn-primary', { 'is-busy': busy() }]} type="button" disabled={busy()} onClick={() => void run()}>
          <Icon name="refresh" /><span>{busy() ? t('server.testing') : res() ? t('server.testAgain') : t('server.testButton')}</span>
        </button>
      </div>
      <div class="test-res" hidden={!res()}>
        <Show when={res()}>
          {(r) => (
            <Show when={r().ok} fallback={
              <div class="row"><svg class="i err-ico" aria-hidden="true"><use href="#i-alert" /></svg><div class="row-main"><div class="row-title">{failure(r())[0]}</div><div class="row-sub">{failure(r())[1]}</div></div></div>
            }>
              <div class="row"><svg class="i ok-ico" aria-hidden="true"><use href="#i-check" /></svg><div class="row-main"><div class="row-title">{t('common.connected')}</div></div><div class="row-value strong">{r().latencyMs} ms</div></div>
              <Show when={r().versionOk === false} fallback={<TestRow ok title={t('nav.server')} value={r().version ? t('server.version', { version: String(r().version) }) : ''} />}>
                <TestRow ok={false} title={t('server.needsUpdate')} sub={t('server.needsUpdateText', { version: String(r().versionNeeded) })} value={r().version || t('server.olderThan', { version: '3.1.0' })} />
              </Show>
              <TestRow ok={r().playbackOk !== false} title={t('youtube.playback')} sub={r().playbackOk === false ? t('server.playbackFailed') : ''}
                value={r().playbackOk === false ? t('server.failing') : r().playbackOk ? t('server.working') : t('server.notChecked')} detail={r().ytdlp ? `yt-dlp ${r().ytdlp}` : ''} />
              <TestRow ok title={t('youtube.account')} sub={r().signedIn ? '' : t('server.noAccount')} value={r().signedIn ? t('common.signedIn') : t('common.signedOut')} muted={!r().signedIn} />
            </Show>
          )}
        </Show>
      </div>
    </div>
  );
}
