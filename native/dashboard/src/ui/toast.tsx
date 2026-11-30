// The toast: one line at the bottom, a check or an alert (an error stays longer)
import { createSignal, Show } from 'solid-js';
import { Icon } from './icons';

const [shown, setShown] = createSignal<{ msg: string; err: boolean; n: number } | null>(null);
const [visible, setVisible] = createSignal(false);
let timer = 0, n = 0;

export function toast(msg: string, kind: 'ok' | 'err' = 'ok') {
  setShown({ msg, err: kind === 'err', n: ++n });
  setVisible(false);
  // shown again from below (as the old page's restart of its transition)
  requestAnimationFrame(() => requestAnimationFrame(() => setVisible(true)));
  clearTimeout(timer);
  timer = window.setTimeout(() => setVisible(false), kind === 'err' ? 4200 : 2600);
}

export function Toast() {
  return (
    <div class={['toast', { err: !!shown()?.err, show: visible() }]} role="status" aria-live="polite">
      <Show when={shown()}>
        {(s) => (
          <>
            <Icon name={s().err ? 'alert' : 'check'} />
            <span>{s().msg}</span>
          </>
        )}
      </Show>
    </div>
  );
}
