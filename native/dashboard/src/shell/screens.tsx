// The screens before the app: pairing (the 6-digit code from the Rondo's Settings › Dashboard), and
// offline (the Rondo can't be reached at all; before its language came, in English)
import { createSignal, For } from 'solid-js';
import { L, t, th, tx } from '../lib/i18n';
import { offlineNote, paired, setOfflineNote } from '../lib/state';
import { Html } from '../ui/sheet';

const Mark = (props: { class: string }) => (
  <svg class={props.class} viewBox="-66 -66 132 132" aria-hidden="true">
    <g class="mark-ring" fill="none" stroke-width="13" stroke-linecap="round">
      <path d="M57.965 2.024A58 58 0 1 1 12.059-56.733" stroke="#f5f5f7" />
      <path d="M29-50.229A58 58 0 0 1 55.753-15.987" stroke="#ff3b4f" />
    </g>
    <path d="M-9-15v30L16 0z" fill="#ff3b4f" stroke="#ff3b4f" stroke-width="3" stroke-linejoin="round" />
  </svg>
);

export function Pair() {
  const [code, setCode] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal(false);
  const [msg, setMsg] = createSignal<{ text: string; quiet?: boolean } | null>(null);
  const [focused, setFocused] = createSignal(false);
  let input!: HTMLInputElement;

  async function submit(value: string) {
    if (busy()) return;
    setBusy(true);
    setMsg({ text: t('common.checking'), quiet: true });
    let res: Response | null = null, data: { session?: string; retryAfterSec?: number } | null = null;
    try {
      res = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: value }), credentials: 'same-origin' });
      try { data = await res.json(); } catch { /* none */ }
    } catch { res = null; }
    setBusy(false);
    if (res?.ok && data?.session) {
      setMsg(null);
      paired(data.session);
      return;
    }
    setCode('');
    input.value = '';
    setError(true);
    setMsg({ text: !res ? t('pair.cantReach') : res.status === 429 ? t('pair.tooMany', { seconds: data?.retryAfterSec ?? 30 }) : res.status === 403 ? t('pair.wrong') : t('pair.failed') });
    input.focus();
  }

  return (
    <main class="pair">
      <div class="pair-inner">
        <Mark class={busy() ? 'lockup-mark is-turning' : 'lockup-mark'} />
        <svg class="lockup-word" aria-label="rondo" role="img"><use href="#wordmark" /></svg>
        <h1 class="pair-title">{t('pair.title')}</h1>
        <p class="pair-text"><Html html={th('pair.text')} /></p>
        <form class={['code', { 'is-busy': busy(), 'is-error': error() }]} autocomplete="off" novalidate
          onSubmit={(e) => { e.preventDefault(); if (code().length === 6) void submit(code()); }}>
          <label for="codeInput" class="sr-only">{t('pair.codeLabel')}</label>
          <input id="codeInput" class="code-input" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" maxlength="6" spellcheck={false}
            aria-describedby="codeMsg" readonly={busy()}
            ref={(el) => { input = el; setTimeout(() => el.focus(), 60); }}
            onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
            onInput={(e) => {
              const v = e.currentTarget.value.replace(/\D/g, '').slice(0, 6);
              e.currentTarget.value = v;
              setCode(v);
              setError(false);
              if (msg() && !busy()) setMsg(null);
              if (v.length === 6) void submit(v);
            }} />
          <div class="code-boxes" aria-hidden="true">
            <For each={[0, 1, 2, 3, 4, 5]}>
              {(i) => <span class={{ 'is-filled': !!code()[i], 'is-active': focused() && i === Math.min(code().length, 5) }}>{code()[i] || ''}</span>}
            </For>
          </div>
        </form>
        <p class={['code-msg', { 'is-quiet': !!msg()?.quiet }]} id="codeMsg" role="alert">{msg()?.text ?? ''}</p>
        <p class="pair-foot">{t('pair.foot')}</p>
      </div>
    </main>
  );
}

export function Offline(props: { retry: () => void }) {
  return (
    <main class="pair">
      <div class="pair-inner">
        <Mark class="lockup-mark is-dim" />
        <h1 class="pair-title">{tx('offline.title', 'Can’t reach your Rondo')}</h1>
        <p class="pair-text"><Html html={'offline.text' in L.strings ? th('offline.text') : 'Open <b>Settings › Dashboard</b> on your Rondo and keep it open. This phone or computer has to be on the same Wi-Fi.'} /></p>
        <button class="btn btn-primary" type="button" onClick={() => { setOfflineNote(tx('offline.trying', 'Trying again…')); props.retry(); }}>{tx('common.tryAgain', 'Try again')}</button>
        <p class="pair-foot">{offlineNote() || tx('offline.note', 'Trying again every few seconds.')}</p>
      </div>
    </main>
  );
}
