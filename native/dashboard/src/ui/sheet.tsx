// The sheet: one <dialog> for details, confirmations, prompts and choices. openSheet() shows what a
// function draws (it gets close()); confirmSheet/promptSheet/chooseSheet answer with a promise.
import { createSignal, flush, For, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { t } from '../lib/i18n';

type Draw = (close: () => void) => JSX.Element;
const [content, setContent] = createSignal<{ draw: Draw } | null>(null);
let dialog: HTMLDialogElement | undefined;
let onClosed: (() => void) | null = null;

export function closeSheet() {
  if (dialog?.open) dialog.close();
}

// shows a sheet; onClose runs once when it goes (closed by a button, Escape or a tap outside)
export function openSheet(draw: Draw, onClose?: () => void) {
  const before = onClosed;
  onClosed = null;
  before?.();
  onClosed = onClose ?? null;
  setContent({ draw });
  flush();
  if (dialog && !dialog.open) dialog.showModal();
  // the first button meant to be pressed (data-autofocus), else the first field
  queueMicrotask(() => (dialog?.querySelector<HTMLElement>('[data-autofocus]') ?? dialog?.querySelector<HTMLElement>('input, select, textarea'))?.focus());
}

export function Sheet() {
  return (
    <dialog
      class="sheet"
      ref={(el) => { dialog = el; }}
      onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
      onClose={() => {
        const f = onClosed;
        onClosed = null;
        setContent(null);
        f?.();
      }}
    >
      <Show when={content()}>
        {(c) => (
          <div class="sheet-body">
            <div class="sheet-grab" aria-hidden="true" />
            {c().draw(closeSheet)}
          </div>
        )}
      </Show>
    </dialog>
  );
}

// a text that carries its own <b> and the like (th())
export const Html = (props: { html: string; class?: string }) => <span class={props.class} innerHTML={props.html} />;

export function confirmSheet(o: { title: string; text?: JSX.Element; action: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    let answer = false;
    openSheet((close) => (
      <>
        <h2>{o.title}</h2>
        <Show when={o.text}><p>{o.text}</p></Show>
        <div class="sheet-actions">
          <button class="btn" type="button" onClick={close}>{t('common.cancel')}</button>
          <button class={['btn', o.danger === false ? 'btn-primary' : 'btn-danger']} type="button" data-autofocus onClick={() => { answer = true; close(); }}>{o.action}</button>
        </div>
      </>
    ), () => resolve(answer));
  });
}

export function promptSheet(o: { title: string; text?: JSX.Element; value?: string; action: string; placeholder?: string; maxLength?: number }): Promise<string | null> {
  return new Promise((resolve) => {
    let answer: string | null = null;
    const [invalid, setInvalid] = createSignal(false);
    openSheet((close) => (
      <>
      <h2>{o.title}</h2>
      <Show when={o.text}><p>{o.text}</p></Show>
      <form
        class="sheet-form"
        onSubmit={(e) => {
          e.preventDefault();
          const v = (e.currentTarget.elements[0] as HTMLInputElement).value.trim();
          if (!v) return setInvalid(true);
          answer = v;
          close();
        }}
      >
        <input type="text" maxlength={o.maxLength ?? 60} value={o.value ?? ''} placeholder={o.placeholder ?? ''} aria-label={o.title} autocomplete="off"
          class={{ 'is-invalid': invalid() }} ref={(el) => queueMicrotask(() => el.select())} onInput={() => setInvalid(false)} />
        <div class="sheet-actions">
          <button class="btn" type="button" onClick={close}>{t('common.cancel')}</button>
          <button class="btn btn-primary" type="submit">{o.action}</button>
        </div>
      </form>
      </>
    ), () => resolve(answer));
  });
}

// several answers as buttons (the last one primary unless danger names one): the value picked, or null
export function chooseSheet<T extends string>(o: { title: string; text?: JSX.Element; choices: { value: T; label: string; kind?: 'primary' | 'danger' }[]; cancel?: boolean }): Promise<T | null> {
  return new Promise((resolve) => {
    let answer: T | null = null;
    openSheet((close) => (
      <>
        <h2>{o.title}</h2>
        <Show when={o.text}><p>{o.text}</p></Show>
        <div class={['sheet-actions', { 'sheet-actions-3': o.choices.length + (o.cancel === false ? 0 : 1) >= 3 }]}>
          <Show when={o.cancel !== false}><button class="btn" type="button" onClick={close}>{t('common.cancel')}</button></Show>
          <For each={o.choices}>
            {(c) => (
              <button class={['btn', { 'btn-primary': c.kind === 'primary', 'btn-danger': c.kind === 'danger' }]} type="button" onClick={() => { answer = c.value; close(); }}>{c.label}</button>
            )}
          </For>
        </div>
      </>
    ), () => resolve(answer));
  });
}
