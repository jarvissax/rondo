// Uploads: files to the card one at a time (PUT /api/library/upload), each to its folder by its kind
// (Music, Videos, Pictures, made when missing) or to the folder given (the Files tab, Audiobooks); the
// queue with each file's progress and the time left, a rescan when they're done, drag and drop anywhere
// on the page, and the number on its way on the Library's tab.
import { createEffect, createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import { createStore } from 'solid-js';
import { post } from '../../lib/api';
import { fileName, fmtBytes } from '../../lib/format';
import { t } from '../../lib/i18n';
import { needPair, route, screen, session, setBadges, status } from '../../lib/state';
import { Icon } from '../../ui/icons';
import { Note } from '../../ui/kit';
import { toast } from '../../ui/toast';
import { ALLOWED, ALLOWED_FILES, extOf, library, PHOTOS, VIDEO, watchScan } from './state';

type Status = 'queued' | 'uploading' | 'done' | 'error' | 'canceled';
type Upload = { id: number; name: string; size: number; loaded: number; status: Status; folder: string; error: string; started: number; scanned?: boolean; path?: string };

const [uploads, setUploads] = createStore<Upload[]>([]);
const files = new Map<number, File>();
const xhrs = new Map<number, XMLHttpRequest>();
let upId = 0;
// the upload just done, for the Files tab (it reloads its folder)
export const [lastUpload, setLastUpload] = createSignal<{ folder: string; n: number } | null>(null);

const going = (u: Upload) => u.status === 'queued' || u.status === 'uploading';
const update = (id: number, change: Partial<Upload>) => setUploads((list) => { const u = list.find((x) => x.id === id); if (u) Object.assign(u, change); });

// where an upload goes by its kind: Music, Videos (Organize files them into Videos/Shows and Videos/
// Movies, as Jellyfin keeps them), Pictures (else an existing Photos or DCIM folder)
function folderFor(ext: string) {
  const folders = ((library() as { folders?: string[] } | null)?.folders) || [];
  const root = (folders[0] || '/storage/sdcard0/Music').split('/').slice(0, 3).join('/');
  const top = (re: RegExp) => folders.find((f) => f.split('/').length === 4 && re.test(f.split('/')[3]!));
  if (VIDEO.includes(ext)) return top(/^videos?$/i) || `${root}/Videos`;
  if (PHOTOS.includes(ext)) return top(/^pictures$/i) || top(/^photos$/i) || top(/^dcim$/i) || `${root}/Pictures`;
  return top(/^music$/i) || `${root}/Music`;
}

// folder: where they go (the Files tab's folder), else Music or a video folder by their kind
export function enqueue(list: File[], folder: string | null = null) {
  const bad: string[] = [];
  const added: Upload[] = [];
  for (const f of list) {
    const ext = extOf(f.name);
    if (!(folder ? ALLOWED_FILES : ALLOWED).includes(ext) || !f.size) { bad.push(f.name); continue; }
    const id = ++upId;
    files.set(id, f);
    added.push({ id, name: f.name, size: f.size, loaded: 0, status: 'queued', folder: folder || folderFor(ext), error: '', started: 0 });
  }
  if (bad.length) toast(bad.length === 1 ? t('upload.skippedOne', { name: bad[0]! }) : t('upload.skippedMany', { count: String(bad.length) }), 'err');
  if (!added.length) return;
  setUploads((l) => { l.push(...added); });
  queueMicrotask(pump);
}

function pump() {
  if (uploads.some((u) => u.status === 'uploading') || (!session() && !document.cookie.includes('rondo_session'))) return;
  const next = uploads.find((u) => u.status === 'queued');
  if (next) return start(next.id);
  // all done: what came is added to the library (a scan), lyrics alone need none
  const fresh = uploads.filter((u) => u.status === 'done' && !u.scanned);
  if (!fresh.length) return;
  for (const u of fresh) update(u.id, { scanned: true });
  if (fresh.some((u) => extOf(u.name) !== 'lrc')) post('/api/library/rescan').then(() => watchScan(), () => {});
}

function uploadError(st: number, code?: string) {
  if (st === 0) return t('upload.connectionLost');
  if (st === 415) return t('upload.cantPlay');
  if (st === 507) return t('upload.noSpace');
  if (st === 403) return t('upload.notAllowed');
  return code ? t('upload.failedCode', { code }) : t('upload.failedStatus', { status: String(st) });
}

function start(id: number) {
  const u = uploads.find((x) => x.id === id), file = files.get(id);
  if (!u || !file) return;
  const xhr = new XMLHttpRequest();
  xhrs.set(id, xhr);
  update(id, { status: 'uploading', started: performance.now(), loaded: 0, error: '' });
  xhr.open('PUT', `/api/library/upload?name=${encodeURIComponent(u.name)}&folder=${encodeURIComponent(u.folder)}`);
  const s = session();
  if (s) xhr.setRequestHeader('X-Rondo-Session', s);
  xhr.setRequestHeader('Content-Type', 'application/octet-stream');
  // progress at most once a frame (the page stays smooth while a big file goes)
  let frame = 0, loaded = 0;
  xhr.upload.onprogress = (e) => {
    loaded = e.loaded;
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(id, { loaded }); });
  };
  // the next file once this one's change is in (a store read in the same tick still sees "uploading")
  const finish = (change: Partial<Upload>) => { xhrs.delete(id); update(id, change); queueMicrotask(pump); };
  xhr.onload = () => {
    let data: { path?: string; error?: string } | null = null;
    try { data = JSON.parse(xhr.responseText); } catch { /* none */ }
    if (xhr.status === 200) { files.delete(id); setLastUpload({ folder: u.folder, n: id }); finish({ status: 'done', loaded: u.size, path: data?.path }); }
    else if (xhr.status === 401) { xhrs.delete(id); update(id, { status: 'queued' }); needPair(); }
    else finish({ status: 'error', error: uploadError(xhr.status, data?.error) });
  };
  xhr.onerror = () => finish({ status: 'error', error: uploadError(0) });
  xhr.onabort = () => finish({ status: 'canceled' });
  xhr.send(file);
}

function cancel(u: Upload) {
  const x = xhrs.get(u.id);
  if (x) x.abort(); else update(u.id, { status: 'canceled' });
}

function meta(u: Upload): { text: string; cls: string } {
  if (u.status === 'queued') return { text: t('upload.waiting', { size: fmtBytes(u.size) }), cls: '' };
  if (u.status === 'uploading') return { text: t('upload.progress', { percent: Math.floor((u.loaded / u.size) * 100), loaded: fmtBytes(u.loaded), size: fmtBytes(u.size) }), cls: '' };
  if (u.status === 'done') return { text: t('upload.copiedTo', { folder: fileName(u.folder), size: fmtBytes(u.size) }), cls: 'ok' };
  if (u.status === 'canceled') return { text: t('upload.canceled'), cls: '' };
  return { text: u.error || t('upload.failed'), cls: 'err' };
}

// the Library's tab says how many are on their way; leaving the page asks first while they are
export function UploadsWatcher() {
  const n = createMemo(() => uploads.filter(going).length);
  createEffect(() => n(), (count) => { setBadges((b) => ({ ...b, library: count })); });
  onSettled(() => {
    const warn = (e: BeforeUnloadEvent) => { if (uploads.some(going)) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });
  return null;
}

export function UploadsPanel() {
  const head = createMemo(() => {
    const list = uploads;
    const active = list.filter(going);
    const done = list.filter((u) => u.status === 'done').length;
    const failed = list.filter((u) => u.status === 'error').length;
    const counted = list.filter((u) => u.status !== 'canceled');
    const totalBytes = counted.reduce((n, u) => n + u.size, 0);
    const sent = list.reduce((n, u) => n + (u.status === 'done' ? u.size : u.status === 'uploading' ? u.loaded : 0), 0);
    const cur = list.find((u) => u.status === 'uploading');
    let title: string, sub: string;
    if (active.length) {
      title = t('upload.uploadingNth', { n: String(counted.indexOf(cur || active[0]!) + 1), total: String(counted.length) });
      const elapsed = cur ? (performance.now() - cur.started) / 1000 : 0;
      const speed = cur && elapsed > 1.5 ? cur.loaded / elapsed : 0;
      const left = active.reduce((n, u) => n + u.size - u.loaded, 0);
      const eta = speed ? left / speed : 0;
      const sizes = { sent: fmtBytes(sent), total: fmtBytes(totalBytes) };
      sub = eta > 5 ? t('upload.sentEta', { ...sizes, time: eta > 90 ? `${Math.round(eta / 60)} min` : `${Math.round(eta)} s` }) : t('upload.sent', sizes);
    } else {
      title = failed ? t('upload.copiedFailed', { count: done, failed: String(failed) }) : t('upload.copied', { count: done });
      sub = library()?.scanning ? t('upload.adding') : done ? t('upload.inLibrary') : t('upload.nothing');
    }
    const pending = active.reduce((n, u) => n + u.size - u.loaded, 0);
    return { title, sub, pct: totalBytes ? (sent / totalBytes) * 100 : 0, active: active.length > 0, pending };
  });
  return (
    <div class="uploads" hidden={!uploads.length}>
      <Show when={uploads.length}>
        <div class="up-head">
          <span class="tile t-music"><Icon name="upload" /></span>
          <div class="row-main">
            <div class="row-title">{head().title}</div>
            <div class="row-sub">{head().sub}</div>
            <Show when={head().active}><div class="meter"><span style={{ '--p': `${head().pct.toFixed(1)}%` }} /></div></Show>
          </div>
          <Show when={head().active} fallback={
            <button class="btn btn-sm" type="button" onClick={() => setUploads((l) => l.filter(going))}>{t('common.done')}</button>
          }>
            <button class="btn btn-sm btn-quiet" type="button" onClick={() => {
              setUploads((l) => { for (const u of l) if (u.status === 'queued') u.status = 'canceled'; });
              const cur = uploads.find((u) => u.status === 'uploading');
              if (cur) xhrs.get(cur.id)?.abort();
            }}>{t('upload.cancelAll')}</button>
          </Show>
        </div>
        <Show when={status()?.storage?.freeBytes != null && head().pending > (status()?.storage?.freeBytes ?? Infinity)}>
          <div style={{ margin: '0 16px 14px' }}><Note icon="alert" class="err">{t('upload.tooBig', { need: fmtBytes(head().pending), free: fmtBytes(status()?.storage?.freeBytes) })}</Note></div>
        </Show>
        <div class="up-list">
          <For each={uploads} keyed={(u) => u.id}>
            {(u) => (
              <div class="up-row">
                <span class="up-name">{u().name}</span>
                <Show when={u().status === 'error'} fallback={
                  <button class="ib ib-sm" type="button" aria-label={going(u()) ? t('common.cancelName', { name: u().name }) : t('upload.removeName', { name: u().name })}
                    onClick={() => (going(u()) ? cancel(u()) : setUploads((l) => l.filter((x) => x.id !== u().id)))}><Icon name="close" /></button>
                }>
                  <button class="ib ib-sm" type="button" aria-label={t('upload.retryName', { name: u().name })} onClick={() => { update(u().id, { status: 'queued', loaded: 0 }); queueMicrotask(pump); }}><Icon name="refresh" /></button>
                </Show>
                <span class={['up-meta', meta(u()).cls]}>{meta(u()).text}</span>
                <Show when={u().status === 'uploading'}><div class="meter"><span style={{ '--p': `${((u().loaded / u().size) * 100).toFixed(1)}%` }} /></div></Show>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

// drag and drop anywhere on the page: the files go to the Library
export function DropZone() {
  const [shown, setShown] = createSignal(false);
  onSettled(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types || [])].includes('Files');
    const canDrop = () => screen() === 'app' && !document.querySelector('dialog.sheet[open]');
    const enter = (e: DragEvent) => { if (!hasFiles(e) || !canDrop()) return; e.preventDefault(); depth++; setShown(true); };
    const over = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer!.dropEffect = canDrop() ? 'copy' : 'none'; };
    const leave = (e: DragEvent) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) setShown(false); };
    const dropped = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setShown(false);
      if (!canDrop()) return;
      if (route() !== 'library') location.hash = '#library';
      enqueue([...(e.dataTransfer?.files || [])]);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', dropped);
    return () => { window.removeEventListener('dragenter', enter); window.removeEventListener('dragover', over); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', dropped); };
  });
  return (
    <div class="drop" hidden={!shown()}>
      <div class="drop-card"><Icon name="upload" /><p>{t('library.dropCard')}</p></div>
    </div>
  );
}
