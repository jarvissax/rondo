// The pieces every page shares, so loading, errors, empty lists and busy buttons look and act the same
import { createSignal, For, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { isPairing, reason } from '../lib/api';
import type { Resource } from '../lib/resource';
import { t } from '../lib/i18n';
import { Icon, Spinner } from './icons';
import { toast } from './toast';

// an ARIA state as its words: Solid 2 takes true/false on an attribute as there/not there
export const aria = (b: boolean | undefined | null) => (b ? 'true' : 'false');

// rows that stand for what is loading (the old page's .lib-skel)
export const Skeleton = (props: { rows?: number }) => (
  <div class="group"><For each={Array.from({ length: props.rows ?? 2 })}>{() => <div class="lib-skel" />}</For></div>
);

export const Empty = (props: { children: JSX.Element }) => <div class="group"><div class="row-empty">{props.children}</div></div>;

// what couldn't be loaded, why, and Try again
export function LoadError(props: { text: string; retry?: () => void }) {
  return (
    <div class="group">
      <div class="row-empty">
        {props.text}
        <Show when={props.retry}>{' '}<button class="link" type="button" onClick={() => props.retry!()}>{t('common.tryAgain')}</button></Show>
      </div>
    </div>
  );
}

// a resource's page: a skeleton the first time, the error with Try again, else the data (an accessor:
// read it in JSX, so the page updates in place)
export function Loaded<T>(props: { of: Resource<T>; error: (why: string) => string; rows?: number; children: (data: () => T) => JSX.Element; skeleton?: JSX.Element }) {
  return (
    <Show when={props.of.data()} fallback={
      <Show when={props.of.error()} fallback={props.skeleton ?? <Skeleton rows={props.rows} />}>
        {(e) => <LoadError text={props.error(reason(e()))} retry={() => void props.of.load()} />}
      </Show>
    }>
      {(d) => props.children(d)}
    </Show>
  );
}

// A button that runs async work: disabled with a turning mark while it runs; a failure is toasted
// (failed: its words from the reason), and pairing again needs no toast
export function AsyncButton(props: {
  class?: string; type?: 'button' | 'submit'; disabled?: boolean; title?: string; 'aria-label'?: string;
  run: () => Promise<unknown>; failed?: (why: string) => string; children: JSX.Element; busyText?: string;
}) {
  const [busy, setBusy] = createSignal(false);
  return (
    <button class={[props.class ?? 'btn', { 'is-busy': busy() }]} type={props.type ?? 'button'} title={props.title} aria-label={props['aria-label']}
      disabled={busy() || props.disabled} aria-busy={aria(busy())}
      onClick={async () => {
        if (busy()) return;
        setBusy(true);
        try { await props.run(); }
        catch (e) { if (!isPairing(e)) toast(props.failed ? props.failed(reason(e)) : reason(e), 'err'); }
        finally { setBusy(false); }
      }}>
      <Show when={busy()} fallback={props.children}>
        <Spinner class="spin" />
        <span>{props.busyText ?? (typeof props.children === 'string' ? props.children : '')}</span>
      </Show>
    </button>
  );
}

// a choice of a few (the old segHtml): radio buttons in one bar
export function Seg<T extends string | number | boolean | null>(props: { key?: string; options: [T, string][]; value: T; label: string; wide?: boolean; class?: string; onChange: (v: T) => void }) {
  return (
    <div class={['seg', { 'seg-wide': props.wide !== false }, props.class]} role="radiogroup" aria-label={props.label} data-key={props.key}>
      <For each={props.options} keyed={(o) => String(o[0])}>
        {(o) => <button type="button" role="radio" aria-checked={aria(o()[0] === props.value)} onClick={() => props.onChange(o()[0])}>{o()[1]}</button>}
      </For>
    </div>
  );
}

// an on/off switch
export function Switch(props: { on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return <button class="switch" type="button" role="switch" aria-checked={aria(props.on)} aria-label={props.label} disabled={props.disabled} onClick={() => props.onChange(!props.on)} />;
}

// a <select> in the page's style
export function Select<T extends string | number>(props: { value: T; options: [T, string][]; label: string; class?: string; disabled?: boolean; onChange: (v: T) => void }) {
  return (
    <label class={['select', props.class]}>
      <select aria-label={props.label} disabled={props.disabled} onChange={(e) => {
        const raw = e.currentTarget.value;
        const opt = props.options.find((o) => String(o[0]) === raw);
        if (opt) props.onChange(opt[0]);
      }}>
        <For each={props.options} keyed={(o) => String(o[0])}>{(o) => <option value={String(o()[0])} selected={o()[0] === props.value}>{o()[1]}</option>}</For>
      </select>
      <Icon name="down" />
    </label>
  );
}

// a note with an icon (info, alert)
export const Note = (props: { icon?: string; class?: string; children: JSX.Element }) => (
  <div class={['note', props.class]}><Icon name={props.icon ?? 'info'} /><span>{props.children}</span></div>
);
