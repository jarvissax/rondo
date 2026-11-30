// YouTube › Download: a link or an id (a video at the height chosen, a YouTube Music song saved to Music/
// YouTube Music with its details and cover, or a YouTube Music playlist: all its songs, and a playlist of
// them in Library › Playlists); Pause all / Resume all; the downloaded playlists (update, delete); what's
// on its way (progress, pause, resume, cancel); the videos and songs on the card (save, delete). Asked
// again every 2 s while one is on its way. One queue on the Rondo: one at a time.
import { createSignal, For, onSettled, Show } from 'solid-js';
import { del, get, isPairing, post, reason } from '../../lib/api';
import { t } from '../../lib/i18n';
import { resource } from '../../lib/resource';
import { onPairAgain, route } from '../../lib/state';
import { photoUrl } from '../../ui/art';
import { Icon } from '../../ui/icons';
import { Loaded, Seg } from '../../ui/kit';
import { forgetPlaylists } from '../library/state';
import { confirmSheet, chooseSheet } from '../../ui/sheet';
import { toast } from '../../ui/toast';

export type Job = { id: string; kind: 'video' | 'song' | 'episode' | string; title: string; channel?: string; state: 'waiting' | 'running' | 'paused' | 'failed' | 'done'; percent: number; stage?: string; fetching?: boolean; error?: string; quality?: number };
export type ListDl = { id: string; title: string; name: string; cover?: string; mix?: boolean; loading?: boolean; total: number; onCard: number; going: number; paused: number };
export type Downloads = { dir?: string; held?: string; jobs: Job[]; playlists?: ListDl[]; songs?: { file: string; title: string; subtitle: string }[]; files: { file: string; title: string; subtitle: string }[] };

export const downloads = resource(() => get<Downloads>('/api/downloads'));
onPairAgain(downloads.clear);
const going = (j: Job) => j.state === 'waiting' || j.state === 'running';
// while one is on its way the list is asked again every 2 s (the YouTube page only)
let timer = 0;
export async function loadDownloads() {
  clearTimeout(timer);
  const d = await downloads.load();
  if (route() === 'youtube' && d && (d.jobs.some(going) || (d.playlists || []).some((p) => p.loading))) timer = window.setTimeout(loadDownloads, 2000);
}
// an answer that is the list again: shown, and the polling started if something is on its way
export function showDownloads(d: Downloads) {
  downloads.set(d);
  void loadDownloads();
}

const [kind, setKind] = createSignal<'video' | 'song' | 'playlist'>('video');
const [quality, setQuality] = createSignal(480);

function jobState(d: Downloads, j: Job, what: string) {
  const tail = what ? ` · ${what}` : '';
  // the percent only while a part comes in, as on the Y1
  const part = !j.stage || j.fetching;
  if (j.state === 'running') return `${j.stage || t('common.downloading')}${part ? ` · ${j.percent}%` : ''}${tail}`;
  if (j.state === 'waiting') return `${d.held || t('downloads.waiting')}${j.percent ? ` · ${j.percent}%` : ''}${tail}`;
  if (j.state === 'paused') return `${t('common.paused')}${j.percent ? ` · ${j.percent}%` : ''}${tail}`;
  return t('downloads.failed', { error: j.error ?? '' });
}
function listSub(p: ListDl) {
  const n = { count: p.total, done: String(p.onCard) };
  if (p.loading) return t('downloads.gettingSongs');
  if (p.going) return t('downloads.listProgress', { ...n, state: p.paused === p.going ? t('common.paused') : t('common.downloading') });
  if (p.onCard < p.total) return t('downloads.listPartial', n);
  return p.mix ? t('downloads.listDoneMix', n) : t('downloads.listDone', n);
}
// delete a downloaded playlist: its songs stay, or go too
export const deleteListSheet = (title: string) => chooseSheet({
  title: t('common.deleteName', { name: title }), text: t('downloads.deleteListText'),
  choices: [{ value: 'songs' as const, label: t('downloads.withSongs'), kind: 'danger' }, { value: 'keep' as const, label: t('downloads.keepSongs'), kind: 'primary' }],
});

async function act(run: () => Promise<Downloads>, done?: string) {
  try { showDownloads(await run()); if (done) toast(done); }
  catch (e) { if (!isPairing(e)) toast(reason(e), 'err'); }
}

export function DownloadsSection() {
  onSettled(() => { void loadDownloads(); return () => clearTimeout(timer); });
  return (
    <>
      <h2 class="gh">{t('downloads.title')}</h2>
      <p class="help">{t('downloads.help')}</p>
      <div>
        <div class="group"><Form /></div>
        <Loaded of={downloads} skeleton={<></>} error={(why) => t('downloads.couldntLoad', { reason: why })}>
          {(d) => <Rows d={d()} />}
        </Loaded>
      </div>
    </>
  );
}

function Form() {
  let input!: HTMLInputElement;
  const [busy, setBusy] = createSignal(false);
  return (
    <form class="dl-form" onSubmit={async (e) => {
      e.preventDefault();
      const video = input.value.trim(), k = kind();
      if (!video) return input.focus();
      setBusy(true);
      try {
        showDownloads(await post<Downloads>('/api/downloads', { video, quality: quality(), song: k === 'song', playlist: k === 'playlist' }, { timeout: 70000 }));
        input.value = '';
        toast(k === 'playlist' ? t('downloads.startedPlaylist') : t('downloads.started'));
      } catch (err) { if (!isPairing(err)) toast(reason(err), 'err'); }
      finally { setBusy(false); }
    }}>
      <input type="text" ref={(el) => { input = el; }} placeholder={t('downloads.placeholder')} aria-label={t('downloads.inputLabel')} autocomplete="off" spellcheck={false}
        onInput={(e) => {
          const v = e.currentTarget.value;
          // a playlist's link: the playlist; a YouTube Music link: a song
          if ((/[?&]list=/.test(v) && !/[?&]v=/.test(v)) || /\/browse\/VL/.test(v)) setKind('playlist');
          else if (/music\.youtube\.com/i.test(v)) setKind('song');
        }} />
      <Seg wide={false} key="dlKind" label={t('downloads.as')} value={kind()} onChange={setKind}
        options={[['video', t('downloads.kind.video')], ['song', t('downloads.kind.song')], ['playlist', t('downloads.kind.playlist')]]} />
      <Show when={kind() === 'video'}>
        <Seg wide={false} key="dlQuality" label={t('downloads.quality')} value={quality()} onChange={setQuality} options={[[720, '720p'], [480, '480p'], [360, '360p']]} />
      </Show>
      <button class={['btn', 'btn-primary', { 'is-busy': busy() }]} type="submit" disabled={busy()}><Icon name="download" /><span>{t('common.download')}</span></button>
    </form>
  );
}

function Rows(props: { d: Downloads }) {
  const jobs = () => props.d.jobs.filter((j) => j.state !== 'done').reverse();
  const lists = () => props.d.playlists || [];
  const anyGoing = () => jobs().some(going), anyPaused = () => jobs().some((j) => j.state === 'paused');
  const empty = () => !anyGoing() && !anyPaused() && !lists().length && !jobs().length && !(props.d.songs || []).length && !props.d.files.length;
  return (
    <div id="dlRows">
      <Show when={empty()}><div class="group"><div class="row-empty">{t('downloads.nothing')}</div></div></Show>
      <Show when={anyGoing() || anyPaused()}>
        <div class="group">
          <div class="row dl-row dl-all">
            <span class={['tile', anyGoing() ? 't-pause' : 't-resume']}><Icon name={anyGoing() ? 'pause' : 'play'} /></span>
            <div class="row-main">
              <div class="row-title">{anyGoing() ? t('common.downloading') : t('common.paused')}</div>
              <div class="row-sub">{props.d.held || (anyGoing() ? t('downloads.oneAtATime') : t('downloads.eachGoesOn'))}</div>
            </div>
            <button class={['btn', 'btn-sm', { 'btn-primary': !anyGoing() }]} type="button" onClick={() => void act(() => post<Downloads>(`/api/downloads/${anyGoing() ? 'pause' : 'resume'}`, {}))}>
              {anyGoing() ? t('downloads.pauseAll') : t('downloads.resumeAll')}
            </button>
          </div>
        </div>
      </Show>
      <Show when={lists().length}>
        <h3 class="dl-h">{t('common.playlists')}</h3>
        <div class="group">
          <For each={lists()} keyed={(p) => p.id}>
            {(p) => (
              <div class="row dl-row">
                <Show when={p().cover} fallback={<span class="tile t-playlists"><Icon name="playlist" /></span>}>
                  {(c) => <span class="dl-cover"><img src={photoUrl(c(), 96)} alt="" loading="lazy" /></span>}
                </Show>
                <div class="row-main">
                  <div class="row-title">{p().title}</div>
                  <div class="row-sub">{listSub(p())}</div>
                  <Show when={p().going && p().total}><div class="dl-bar"><span style={{ width: `${Math.round((100 * p().onCard) / p().total)}%` }} /></div></Show>
                </div>
                <Show when={!p().loading && !p().id.startsWith('spotify')}>
                  <button class="btn btn-sm" type="button" aria-label={t('downloads.updateName', { name: p().title })}
                    onClick={() => void act(() => post<Downloads>(`/api/downloads/playlist?id=${encodeURIComponent(p().id)}`, {}), t('downloads.updating'))}>
                    <Icon name="refresh" /><span class="dl-lbl">{t('downloads.update')}</span>
                  </button>
                </Show>
                <button class="btn btn-sm btn-red-text" type="button" aria-label={t('downloads.deleteName', { name: p().title })} onClick={async () => {
                  const how = await deleteListSheet(p().title);
                  if (!how) return;
                  await act(() => del<Downloads>(`/api/downloads/playlist?id=${encodeURIComponent(p().id)}${how === 'songs' ? '&songs=1' : ''}`), how === 'songs' ? t('downloads.deletedWithSongs') : t('downloads.deletedKeepSongs'));
                  forgetPlaylists();  // Library's playlists changed
                }}><Icon name="trash" /></button>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={jobs().length}>
        <h3 class="dl-h">{t('downloads.onTheWay')}</h3>
        <div class="group">
          <For each={jobs()} keyed={(j) => j.id}>
            {(j) => {
              const what = () => (j().kind === 'song' ? t('downloads.kind.song') : j().kind === 'episode' ? t('downloads.kind.episode') : `${j().quality}p`);
              return (
                <div class="row dl-row">
                  <span class="tile t-downloads"><Icon name="download" /></span>
                  <div class="row-main">
                    <div class="row-title">{j().title}</div>
                    <div class="row-sub">{jobState(props.d, j(), what())}</div>
                    <Show when={j().state === 'running' || (j().state !== 'failed' && j().percent)}>
                      <div class={['dl-bar', { 'is-still': j().state !== 'running' }]}><span style={{ width: `${j().percent}%` }} /></div>
                    </Show>
                  </div>
                  <Show when={j().state === 'failed'} fallback={
                    <>
                      <button class="btn btn-sm" type="button" onClick={() => void act(() => post<Downloads>(`/api/downloads/${j().state === 'paused' ? 'resume' : 'pause'}`, { id: j().id }))}>
                        {j().state === 'paused' ? t('downloads.resume') : t('common.pause')}
                      </button>
                      <button class="btn btn-sm btn-quiet" type="button" aria-label={t('common.cancelName', { name: j().title })} onClick={() => void act(() => post<Downloads>('/api/downloads/cancel', { id: j().id }))}><Icon name="close" /></button>
                    </>
                  }>
                    <button class="btn btn-sm" type="button" onClick={() => void act(() => post<Downloads>('/api/downloads/retry', { id: j().id }))}>{t('common.tryAgain')}</button>
                    <button class="btn btn-sm btn-quiet" type="button" aria-label={t('downloads.takeOff', { name: j().title })} onClick={() => void act(() => post<Downloads>('/api/downloads/cancel', { id: j().id }))}><Icon name="close" /></button>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
      <Show when={(props.d.songs || []).length || props.d.files.length}>
        <h3 class="dl-h">{t('common.onCard')}</h3>
        <div class="group">
          <For each={props.d.songs || []} keyed={(x) => x.file}>{(x) => <CardRow item={x()} song />}</For>
          <For each={props.d.files} keyed={(x) => x.file}>{(x) => <CardRow item={x()} />}</For>
        </div>
      </Show>
    </div>
  );
}

function CardRow(props: { item: { file: string; title: string; subtitle: string }; song?: boolean }) {
  return (
    <div class="row dl-row">
      <span class={['tile', props.song ? 't-music' : 't-videos']}><Icon name={props.song ? 'note' : 'film'} /></span>
      <div class="row-main"><div class="row-title">{props.item.title}</div><div class="row-sub">{props.item.subtitle}</div></div>
      <a class="btn btn-sm" href={`/api/files/download?path=${encodeURIComponent(props.item.file)}`} download>{t('common.save')}</a>
      <button class="btn btn-sm btn-red-text" type="button" aria-label={t('downloads.deleteName', { name: props.item.title })} onClick={async () => {
        if (!(await confirmSheet({ title: t('common.deleteName', { name: props.item.title }), text: props.song ? t('downloads.deleteSongText') : t('downloads.deleteVideoText'), action: t('common.delete') }))) return;
        await act(() => del<Downloads>(`/api/downloads?file=${encodeURIComponent(props.item.file)}`), t('downloads.deleted'));
      }}><Icon name="trash" /></button>
    </div>
  );
}
