// Files: the card as it is (the Y1's Library › Folders). Open folders, make one, rename, move and delete
// files and folders (several at once), upload into the folder you're in, download a file. Songs and
// videos keep their plays, ratings and playlists when they move; a folder takes everything along.
import { createEffect, createSignal, For, onSettled, Show } from 'solid-js';
import { get, isPairing, post, reason, type ApiError } from '../../lib/api';
import { collator, dateLocale, fmtBytes, fold } from '../../lib/format';
import { t, th } from '../../lib/i18n';
import { onPairAgain } from '../../lib/state';
import { Icon } from '../../ui/icons';
import { confirmSheet, Html, openSheet, promptSheet } from '../../ui/sheet';
import { toast } from '../../ui/toast';
import { openItem } from './ItemSheet';
import { loadLibrary, query, songByPath } from './state';
import { enqueue, lastUpload } from './Uploads';

type Entry = { name: string; kind: 'folder' | 'song' | 'video' | 'image' | 'text' | 'other'; title?: string; artist?: string; size?: number; modified: number };
type Dir = { path: string; parent?: string; roots: { path: string; name: string }[]; entries: Entry[] };
const FILE_ICON: Record<string, string> = { folder: 'folder', song: 'note', video: 'film', image: 'sun', text: 'lyrics', other: 'info' };

const [dir, setDir] = createSignal<Dir | null>(null);
const [dirError, setDirError] = createSignal<unknown>(null);
const [selected, setSelected] = createSignal<Set<string>>(new Set());
let where: string | null = null;  // the folder open (kept while the page is open)
onPairAgain(() => { setDir(null); where = null; });

export async function loadFiles(path: string | null = where, quiet = false) {
  try {
    const d = await get<Dir>(`/api/files${path ? `?path=${encodeURIComponent(path)}` : ''}`);
    setDir(d);
    setDirError(null);
    where = d.path;
    if (!quiet) setSelected(new Set<string>());
  } catch (e) {
    if ((e as ApiError).status === 404 && path) return loadFiles(null, quiet);  // a folder that went: the card's top
    if (!isPairing(e)) setDirError(() => e);
  }
}
const relName = (p: string) => {
  for (const r of dir()?.roots || [{ path: '/storage/sdcard0', name: t('files.card') }, { path: '/storage/sdcard1', name: t('files.internal') }]) {
    if (p === r.path) return r.name;
    if (p.startsWith(r.path + '/')) return `${r.name}/${p.slice(r.path.length + 1)}`;
  }
  return p;
};
export const filesSummary = () => { const d = dir(); return d ? t('files.summary', { count: d.entries.length, folder: relName(d.path) }) : ''; };
const said = (e: unknown) => { const c = (e as ApiError).code; return c && c !== 'pair' ? c : reason(e); };

export function FilesView() {
  // an upload into this folder: it shows
  createEffect(() => lastUpload(), (u) => { if (u && u.folder === where) void loadFiles(where, true); });
  onSettled(() => { if (!dir()) void loadFiles(); });
  return (
    <Show when={dir()} fallback={
      <Show when={dirError()} fallback={<For each={[1, 2, 3, 4, 5]}>{() => <div class="lib-skel" />}</For>}>
        {(e) => <div class="lib-empty"><h3>{t('files.couldntOpen')}</h3><p>{reason(e())}</p></div>}
      </Show>
    }>
      {(d) => <Folder d={d()} />}
    </Show>
  );
}

function Folder(props: { d: Dir }) {
  const list = () => {
    const q = fold(query().trim());
    return props.d.entries.filter((e) => !q || fold(e.name + ' ' + (e.title || '') + ' ' + (e.artist || '')).includes(q))
      .sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || collator.compare(a.name, b.name));
  };
  const sel = () => [...selected()].filter((n) => props.d.entries.some((e) => e.name === n));
  const one = () => (sel().length === 1 ? props.d.entries.find((e) => e.name === sel()[0]) : undefined);
  const root = () => {
    let at = '';
    for (const r of props.d.roots) if (props.d.path === r.path || props.d.path.startsWith(r.path + '/')) at = r.path;
    return at;
  };
  // where we are: the card's top, then each folder down to this one
  const crumbs = () => {
    const out: { path: string; name: string }[] = [];
    const at = root();
    out.push({ path: at, name: props.d.roots.find((r) => r.path === at)?.name ?? t('files.card') });
    let acc = at;
    for (const part of props.d.path.slice(at.length).split('/').filter(Boolean)) { acc += '/' + part; out.push({ path: acc, name: part }); }
    return out;
  };
  const toggle = (name: string) => setSelected((s) => { const n = new Set(s); if (n.has(name)) n.delete(name); else n.add(name); return n; });
  const open = (e: Entry) => {
    if (e.kind === 'folder') return void loadFiles(`${props.d.path}/${e.name}`);
    if (e.kind === 'song') { const it = songByPath(`${props.d.path}/${e.name}`); if (it) return openItem(it); }
    toggle(e.name);  // anything else: selected
  };
  return (
    <>
      <div class="files-head">
        <div class="crumbs">
          <For each={crumbs()}>{(c, i) => <>{i() ? ' › ' : ''}<button class="link" type="button" onClick={() => void loadFiles(c.path)}>{c.name}</button></>}</For>
          <Show when={props.d.roots.length > 1}>
            <span class="crumb-roots"><For each={props.d.roots.filter((r) => r.path !== root())}>{(r) => <button class="btn btn-sm btn-quiet" type="button" onClick={() => void loadFiles(r.path)}>{r.name}</button>}</For></span>
          </Show>
        </div>
        <div class="files-acts">
          <Show when={sel().length} fallback={
            <>
              <button class="btn btn-sm" type="button" onClick={() => void newFolder(props.d)}><Icon name="plus" /><span>{t('files.newFolder')}</span></button>
              <button class="btn btn-sm" type="button" onClick={() => {
                const input = document.createElement('input');
                input.type = 'file'; input.multiple = true;
                input.onchange = () => enqueue([...(input.files || [])], props.d.path);
                input.click();
              }}><Icon name="upload" /><span>{t('files.uploadHere')}</span></button>
            </>
          }>
            <span class="sel-count">{t('files.selected', { count: String(sel().length) })}</span>
            <Show when={one()}><button class="btn btn-sm" type="button" onClick={() => void rename(props.d, sel()[0]!)}>{t('common.rename')}</button></Show>
            <Show when={one() && one()!.kind !== 'folder'}>
              <a class="btn btn-sm" href={`/api/files/download?path=${encodeURIComponent(`${props.d.path}/${sel()[0]}`)}`} download={sel()[0]}>{t('common.download')}</a>
            </Show>
            <button class="btn btn-sm" type="button" onClick={() => moveSheet(sel().map((n) => `${props.d.path}/${n}`))}>{t('files.move')}</button>
            <button class="btn btn-sm btn-red-text" type="button" onClick={() => void remove(props.d, sel())}><Icon name="trash" /><span>{t('common.delete')}</span></button>
            <button class="btn btn-sm btn-quiet" type="button" onClick={() => setSelected(new Set<string>())}>{t('files.clear')}</button>
          </Show>
        </div>
      </div>
      <Show when={props.d.parent}>
        <div class="song file-row" role="listitem" onClick={() => void loadFiles(props.d.parent!)}>
          <span class="fsel" /><span class="art"><Icon name="up" /></span><span class="s-main"><span class="s-title">{t('files.up')}</span></span>
        </div>
      </Show>
      <For each={list()} keyed={(e) => e.name} fallback={
        <div class="lib-empty"><h3>{query().trim() ? t('common.noMatches') : t('files.empty')}</h3><p>{query().trim() ? t('files.noMatchText') : t('files.emptyText')}</p></div>
      }>
        {(e) => (
          <div class={['song', 'file-row', { 'is-sel': selected().has(e().name) }]} role="listitem" onClick={(ev) => { if (!(ev.target as Element).closest('.fsel')) open(e()); }}>
            <label class="fsel"><input type="checkbox" checked={selected().has(e().name)} aria-label={t('files.selectName', { name: e().name })} onChange={() => toggle(e().name)} /></label>
            <span class="art"><Icon name={FILE_ICON[e().kind] || 'info'} /></span>
            <span class="s-main">
              <span class="s-title">{e().name}</span>
              <span class="s-sub">{e().kind === 'folder' ? t('files.folder') : [e().title && e().title !== e().name ? e().title : '', e().artist, fmtBytes(e().size)].filter(Boolean).join(' · ')}</span>
            </span>
            <span class="s-time">{new Date(e().modified).toLocaleDateString(dateLocale(), { dateStyle: 'medium' })}</span>
          </div>
        )}
      </For>
    </>
  );
}

async function newFolder(d: Dir) {
  const name = await promptSheet({ title: t('files.newFolder'), text: t('files.newFolderIn', { folder: relName(d.path) }), action: t('files.make'), placeholder: t('common.name') });
  if (!name) return;
  try { setDir(await post<Dir>('/api/files/folder', { path: d.path, name })); toast(t('common.made', { name })); }
  catch (e) { if (!isPairing(e)) toast(t('files.notMade', { reason: said(e) }), 'err'); }
}
async function rename(d: Dir, old: string) {
  const name = await promptSheet({ title: t('common.rename'), value: old, action: t('common.rename') });
  if (!name || name === old) return;
  try { setDir(await post<Dir>('/api/files/rename', { path: `${d.path}/${old}`, name })); setSelected(new Set<string>()); toast(t('files.renamed')); }
  catch (e) { if (!isPairing(e)) toast(t('files.notRenamed', { reason: said(e) }), 'err'); }
}
async function remove(d: Dir, names: string[]) {
  const folders = names.filter((n) => d.entries.find((e) => e.name === n)?.kind === 'folder').length;
  const one = names.length === 1;
  if (!(await confirmSheet({ title: one ? t('common.deleteName', { name: names[0]! }) : t('files.deleteMany', { count: names.length }), text: folders ? t('files.deleteTextFolders') : t('files.deleteText'), action: t('common.delete') }))) return;
  try {
    const r = await post<{ errors: string[] }>('/api/files/delete', { paths: names.map((n) => `${d.path}/${n}`) }, { timeout: 120000 });
    if (r.errors.length) toast(t('files.couldntDelete', { count: r.errors.length }), 'err');
    else toast(one ? t('common.deletedName', { name: names[0]! }) : t('files.deletedMany', { count: names.length }));
    void loadFiles(d.path, true);
    void loadLibrary();
  } catch (e) { if (!isPairing(e)) toast(t('files.notDeleted', { reason: reason(e) }), 'err'); }
}

// a folder to move into: browse the folders, then Move here
function moveSheet(paths: string[]) {
  const from = where;
  const [to, setTo] = createSignal<Dir | null>(null);
  const go = (p: string) => get<Dir>(`/api/files?path=${encodeURIComponent(p)}`).then(setTo, () => {});
  void go(from || '');
  openSheet((close) => (
    <Show when={to()} fallback={<div class="lib-skel" />}>
      {(d) => (
        <>
          <h2>{t('files.moveTitle', { count: paths.length })}</h2>
          <p><Html html={th('files.into', { folder: relName(d().path) })} /></p>
          <div class="org-list mv-list">
            <Show when={d().parent}><button type="button" class="mv-dir" onClick={() => void go(d().parent!)}><Icon name="up" /><span>{t('files.up')}</span></button></Show>
            <For each={d().entries.filter((e) => e.kind === 'folder').sort((a, b) => collator.compare(a.name, b.name))} fallback={<div class="row-empty">{t('files.noFolders')}</div>}>
              {(e) => <button type="button" class="mv-dir" disabled={paths.includes(`${d().path}/${e.name}`)} onClick={() => void go(`${d().path}/${e.name}`)}><Icon name="folder" /><span>{e.name}</span></button>}
            </For>
          </div>
          <div class="sheet-actions">
            <button class="btn" type="button" onClick={close}>{t('common.cancel')}</button>
            <button class="btn btn-primary" type="button" disabled={d().path === from} onClick={async () => {
              try {
                const r = await post<{ errors: string[]; background?: boolean; moved: number }>('/api/files/move', { paths, to: d().path }, { timeout: 120000 });
                close();
                if (r.errors.length) toast(r.errors[0]!, 'err');
                else if (r.background) toast(t('files.movingBackground', { folder: relName(d().path) }));
                else toast(t('files.moved', { count: r.moved, folder: relName(d().path) }));
                if (r.background) setTimeout(() => { void loadFiles(where, true); void loadLibrary(); }, 8000);
                setSelected(new Set<string>());
                void loadFiles(where, true);
                void loadLibrary();
              } catch (e) { if (!isPairing(e)) toast(t('files.notMoved', { reason: reason(e) }), 'err'); }
            }}>{t('files.moveHere')}</button>
          </div>
        </>
      )}
    </Show>
  ));
}
