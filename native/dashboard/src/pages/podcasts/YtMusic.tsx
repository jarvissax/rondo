// Podcasts from YouTube Music (YouTube Music › Podcasts on the Rondo: shell/podcasts.h): the Rondo's own
// (Continue listening, Episodes up next, on the card), then the account's (Episodes for Later, New
// episodes, its shows), a show's page, a search; every episode with where the Rondo has it
import { createSignal, For, Show } from 'solid-js';
import { api, get, isPairing, reason, type ApiError } from '../../lib/api';
import { t } from '../../lib/i18n';
import { onPairAgain } from '../../lib/state';
import { Art } from '../../ui/art';
import { Icon } from '../../ui/icons';
import { confirmSheet, openSheet } from '../../ui/sheet';
import { toast } from '../../ui/toast';
import { Back, EpRow, podSpeedText, Sec, sheetButton, SheetButtons, ShowRow, speedOptions, thumbOf, tookPlayer } from './common';

type Ep = {
  id: string; title: string; show?: string; showId?: string; subtitle?: string; thumb?: string; lengthMs?: number; positionMs?: number; progress?: number;
  played?: boolean; playing?: boolean; new?: boolean; onCard?: boolean; later?: boolean;
};
type PShow = { id: string; title: string; subtitle?: string; thumb?: string };
type State = { signedIn: boolean; inProgress: Ep[]; upNext: Ep[]; downloaded: Ep[] };
type Library = { shows?: PShow[]; later?: string; latest?: string };
type Page = { items: Ep[]; next?: string };

export type PodView = 'home' | 'show' | 'list' | 'search';
export const [podView, setPodView] = createSignal<PodView>('home');
const [state, setState] = createSignal<State | null>(null);
const [stateError, setStateError] = createSignal<unknown>(null);
const [library, setLibrary] = createSignal<Library | null>(null);
const [libError, setLibError] = createSignal<ApiError | null>(null);
const [show, setShow] = createSignal<(Page & { id: string; title: string; subtitle?: string; description?: string; thumb?: string; speed?: number; saved?: boolean; loading?: boolean }) | null>(null);
const [list, setList] = createSignal<(Page & { which: 'later' | 'new'; title: string; empty: string }) | null>(null);
const [search, setSearch] = createSignal<(Page & { q: string; shows: PShow[]; loading?: boolean }) | null>(null);
let prev: PodView | null = null;
onPairAgain(() => { setState(null); setLibrary(null); setPodView('home'); });

const pctOf = (e: Ep) => (e.lengthMs && e.positionMs ? Math.min(100, (e.positionMs / e.lengthMs) * 100) : e.progress && e.progress > 0 && e.progress < 100 ? e.progress : 0);
// "Auto playlist • 12 episodes": its last part, the count (YouTube's words)
const countWords = (s?: string) => (s || '').split('•').pop()!.trim();
const readFailed = (e: unknown) => ((e as ApiError).code === 'old_server' ? t('podcasts.needNewerServer') : `${t('podcasts.couldntRead')} ${reason(e)}`);

export async function podLoad() {
  try {
    const st = await get<State>('/api/podcasts/state');
    setState(st);
    setStateError(null);
    if (st.signedIn) {
      try { setLibrary(await get<Library>('/api/podcasts/library', { timeout: 45000 })); setLibError(null); }
      catch (e) { if (!isPairing(e)) setLibError(e as ApiError); }
    }
  } catch (e) { if (!isPairing(e)) setStateError(() => e); }
}

async function openShow(id: string, title: string) {
  prev = podView();
  setPodView('show');
  setShow({ id, title, loading: true, items: [] });
  window.scrollTo({ top: 0 });
  try { setShow({ id, ...(await get<any>(`/api/podcasts/show?id=${encodeURIComponent(id)}`, { timeout: 45000 })) }); }
  catch (e) { if (!isPairing(e)) setShow({ id, title, items: [], subtitle: readFailed(e) }); }
}
async function openList(which: 'later' | 'new') {
  const title = which === 'later' ? t('podcasts.later') : t('podcasts.newEpisodes');
  setPodView('list');
  setList({ which, title, items: [], empty: t('podcasts.loading') });
  try {
    const res = await get<Page>(`/api/podcasts/list?which=${which}`, { timeout: 45000 });
    setList({ which, title, items: res.items || [], next: res.next, empty: which === 'later' ? t('podcasts.laterNone') : t('podcasts.newNone') });
  } catch (e) { if (!isPairing(e)) setList((l) => (l ? { ...l, empty: `${t('podcasts.couldntRead')} ${reason(e)}` } : l)); }
}
async function doSearch(q: string) {
  setPodView('search');
  setSearch({ q, shows: [], items: [], loading: true });
  try {
    const [shows, eps] = await Promise.all([
      get<{ shows?: PShow[] }>(`/api/podcasts/search?type=podcast&q=${encodeURIComponent(q)}`, { timeout: 45000 }),
      get<Page>(`/api/podcasts/search?type=episode&q=${encodeURIComponent(q)}`, { timeout: 45000 }),
    ]);
    setSearch({ q, shows: shows.shows || [], items: eps.items || [], next: eps.next });
  } catch (e) {
    if (isPairing(e)) return;
    setSearch({ q, shows: [], items: [] });
    toast(readFailed(e), 'err');
  }
}
async function morePage() {
  const v = podView();
  const cur = v === 'show' ? show() : v === 'list' ? list() : search();
  if (!cur?.next) return;
  const path = v === 'show' ? `/api/podcasts/show?id=${encodeURIComponent((cur as { id: string }).id)}&next=${encodeURIComponent(cur.next)}`
    : v === 'list' ? `/api/podcasts/list?which=${(cur as { which: string }).which}&next=${encodeURIComponent(cur.next)}`
    : `/api/podcasts/search?type=episode&next=${encodeURIComponent(cur.next)}`;
  const grow = (res: Page | null) => <T extends Page>(x: T | null): T | null => (x ? { ...x, items: res ? [...x.items, ...(res.items || [])] : x.items, next: res ? res.next : '' } : x);
  try {
    const res = await get<Page>(path, { timeout: 45000 });
    if (v === 'show') setShow(grow(res)); else if (v === 'list') setList(grow(res)); else setSearch(grow(res));
  } catch (e) {
    if ((e as ApiError).status === 410) { if (v === 'show') setShow(grow(null)); else if (v === 'list') setList(grow(null)); else setSearch(grow(null)); }
    else if (!isPairing(e)) toast(`${t('podcasts.couldntRead')} ${reason(e)}`, 'err');
  }
}
function back() {
  const to = podView() === 'show' && search() && prev === 'search' ? 'search' : 'home';
  prev = null;
  setPodView(to);
  if (to === 'home') void podLoad();
}

// the episode as the Rondo is told of it (what it keeps of it, else these)
const epBody = (e: Ep, more: Record<string, unknown> = {}) => ({ id: e.id, title: e.title, show: e.show, showId: e.showId, thumb: e.thumb, lengthMs: e.lengthMs || 0, progress: e.progress ?? -1, ...more });
async function act(method: string, path: string, body?: unknown, done?: string): Promise<any> {
  try {
    const res = await api<any>(method, path, body, { timeout: 45000 });
    tookPlayer(res);
    if (res?.state) setState(res.state);
    if (res?.episode) {
      const merge = <T extends Page>(x: T | null): T | null => (x ? { ...x, items: x.items.map((i) => (i.id === res.episode.id ? { ...i, ...res.episode } : i)) } : x);
      setShow(merge); setList(merge); setSearch(merge);
    }
    if (done) toast(done);
    if (!res?.state) setState(await get<State>('/api/podcasts/state'));
    return res;
  } catch (e) {
    const er = e as ApiError;
    if (!isPairing(e)) toast(er.code === 'no_cookies' ? t('podcasts.needCookies') : er.code === 'old_server' ? t('podcasts.needNewerServer') : t('podcasts.couldntDo', { reason: reason(e) }), 'err');
    return null;
  }
}
async function epAction(a: string, e: Ep) {
  if (a === 'play') return act('POST', '/api/podcasts/play', epBody(e), t('podcasts.playing', { name: e.title }));
  if (a === 'start') return act('POST', '/api/podcasts/play', epBody(e, { from: 'start' }), t('podcasts.playing', { name: e.title }));
  if (a === 'next' || a === 'queue') return act('POST', '/api/podcasts/queue', epBody(e, { next: a === 'next' }), t('podcasts.queued', { name: e.title }));
  if (a === 'download') return act('POST', '/api/podcasts/download', epBody(e), t('podcasts.downloading', { name: e.title }));
  if (a === 'undownload') {
    if (!(await confirmSheet({ title: t('podcasts.deleteDownload'), text: t('podcasts.deleteText', { title: e.title }), action: t('common.delete') }))) return;
    return act('DELETE', `/api/podcasts/download?id=${encodeURIComponent(e.id)}`, undefined, t('podcasts.deletedFromCard'));
  }
  if (a === 'played') return act('POST', '/api/podcasts/played', epBody(e, { played: !e.played }), e.played ? t('podcasts.markedUnplayed') : t('podcasts.markedPlayed'));
  if (a === 'later' || a === 'unlater') {
    const later = a === 'later';
    const res = await act('POST', '/api/podcasts/later', { id: e.id, later }, later ? t('podcasts.addedToLater') : t('podcasts.removedFromLater'));
    if (res) {
      const mark = <T extends Page>(x: T | null): T | null => (x ? { ...x, items: x.items.map((i) => (i.id === e.id ? { ...i, later } : i)) } : x);
      setShow(mark); setSearch(mark);
      setList((l) => (l ? (l.which === 'later' && !later ? { ...l, items: l.items.filter((x) => x.id !== e.id) } : mark(l)) : l));
    }
    return;
  }
  if (a === 'show' && e.showId) return openShow(e.showId, e.show || '');
  if (a === 'unqueue') return act('DELETE', `/api/podcasts/upnext?id=${encodeURIComponent(e.id)}`);
}
function epSheet(e: Ep) {
  const signed = state()?.signedIn;
  openSheet((close) => (
    <>
      <div class="song-sheet">
        <Art url={thumbOf(e.thumb)} glyph="podcast" />
        <div><h2>{e.title}</h2><p>{[e.show, e.subtitle].filter(Boolean).join(' · ')}</p></div>
      </div>
      <SheetButtons pick={(a) => { close(); void epAction(a, e); }} buttons={[
        sheetButton('play', 'play', e.positionMs && !e.played ? t('podcasts.resume') : t('podcasts.play'), 'btn-primary'),
        (!!e.positionMs || !!e.played) && sheetButton('start', 'refresh', t('podcasts.startAgain')),
        sheetButton('next', 'queue', t('podcasts.playNext')),
        sheetButton('queue', 'plus', t('podcasts.addToQueue')),
        e.onCard ? sheetButton('undownload', 'trash', t('podcasts.deleteDownload'), 'btn-red-text') : sheetButton('download', 'download', t('common.download')),
        sheetButton('played', 'check', e.played ? t('podcasts.markUnplayed') : t('podcasts.markPlayed')),
        !!signed && (!e.played || !!e.later) && sheetButton(e.later ? 'unlater' : 'later', 'clock', e.later ? t('podcasts.removeFromLater') : t('podcasts.saveForLater')),
        !!e.showId && !(podView() === 'show' && show()?.id === e.showId) && sheetButton('show', 'podcast', t('podcasts.goToPodcast')),
      ]} />
    </>
  ));
}

function EpItem(props: { e: Ep; withShow: boolean; extra?: any }) {
  return (
    <EpRow title={props.e.title} sub={[props.withShow ? props.e.show : '', props.e.subtitle].filter(Boolean).join(' · ')} thumb={props.e.thumb} withArt
      playing={props.e.playing} isNew={props.e.new} pct={pctOf(props.e)} played={props.e.played} extra={props.extra}
      onPlay={() => void epAction('play', props.e)} onMore={() => epSheet(props.e)} />
  );
}
const ShowItem = (props: { s: PShow }) => <ShowRow title={props.s.title} sub={props.s.subtitle || ''} thumb={props.s.thumb} onOpen={() => void openShow(props.s.id, props.s.title)} />;
const More = (props: { next?: string }) => (
  <Show when={props.next}><div class="pod-more"><button class="btn btn-sm" type="button" onClick={() => void morePage()}>{t('podcasts.showMore')}</button></div></Show>
);

function SearchForm() {
  return (
    <form class="pod-search" onSubmit={(e) => { e.preventDefault(); const q = (new FormData(e.currentTarget).get('q') || '').toString().trim(); if (q) void doSearch(q); }}>
      <label class="search"><Icon name="search" /><span class="sr-only">{t('podcasts.search')}</span>
        <input type="search" name="q" placeholder={t('podcasts.searchPlaceholder')} autocomplete="off" enterkeyhint="search" value={search()?.q || ''} />
      </label>
      <button class="btn btn-primary" type="submit">{t('podcasts.searchButton')}</button>
    </form>
  );
}

export function YtPart() {
  return (
    <Show when={state()} fallback={
      <Show when={stateError()} fallback={<><div class="lib-skel" /><div class="lib-skel" /><div class="lib-skel" /></>}>
        {(e) => <div class="group"><div class="row-empty">{t('podcasts.couldntRead')} {reason(e())}</div></div>}
      </Show>
    }>
      {(st) => (
        <>
          <Show when={podView() === 'show'}><ShowPage /></Show>
          <Show when={podView() === 'list' && list()}>
            {(l) => (
              <>
                <Back onClick={back} />
                <h2 class="pod-h">{l().title}</h2>
                <Sec empty={l().items.length ? '' : l().empty}><For each={l().items} keyed={(e) => e.id}>{(e) => <EpItem e={e()} withShow />}</For></Sec>
                <More next={l().next} />
              </>
            )}
          </Show>
          <Show when={podView() === 'search' && search()}>
            {(s) => (
              <>
                <Back onClick={back} />
                <SearchForm />
                <Show when={s().loading}><Sec loading /></Show>
                <Show when={s().shows.length}><Sec title={t('podcasts.shows')}><For each={s().shows} keyed={(x) => x.id}>{(x) => <ShowItem s={x()} />}</For></Sec></Show>
                <Show when={s().items.length}><Sec title={t('podcasts.episodes')}><For each={s().items} keyed={(e) => e.id}>{(e) => <EpItem e={e()} withShow />}</For></Sec></Show>
                <Show when={!s().loading && !s().shows.length && !s().items.length}><Sec empty={t('podcasts.nothingFound', { query: s().q })} /></Show>
                <More next={s().next} />
              </>
            )}
          </Show>
          <Show when={podView() === 'home'}>
            <SearchForm />
            <Show when={st().inProgress.length}><Sec title={t('podcasts.continue')}><For each={st().inProgress} keyed={(e) => e.id}>{(e) => <EpItem e={e()} withShow />}</For></Sec></Show>
            <Show when={st().upNext.length}>
              <Sec title={t('podcasts.upNext')}>
                <For each={st().upNext} keyed={(e) => e.id}>
                  {(e) => <EpItem e={e()} withShow extra={<button class="ib ib-sm" type="button" aria-label={t('podcasts.takeOffName', { name: e().title })} onClick={() => void epAction('unqueue', e())}><Icon name="close" /></button>} />}
                </For>
              </Sec>
            </Show>
            <Show when={st().signedIn}>
              <div class="group pod-sec">
                <button class="row pod-list" type="button" onClick={() => void openList('later')}>
                  <span class="tile t-later"><Icon name="clock" /></span>
                  <div class="row-main"><div class="row-title">{t('podcasts.later')}</div><div class="row-sub">{countWords(library()?.later) || t('podcasts.laterRowHint')}</div></div>
                  <Icon name="chevron" class="chev" />
                </button>
                <button class="row pod-list" type="button" onClick={() => void openList('new')}>
                  <span class="tile t-newEpisodes"><Icon name="sparkle" /></span>
                  <div class="row-main"><div class="row-title">{t('podcasts.newEpisodes')}</div><div class="row-sub">{countWords(library()?.latest) || t('podcasts.newRowHint')}</div></div>
                  <Icon name="chevron" class="chev" />
                </button>
              </div>
            </Show>
            <Sec title={t('podcasts.downloaded')} count={st().downloaded.length ? t('podcasts.episodeCount', { count: st().downloaded.length }) : ''} empty={st().downloaded.length ? '' : t('podcasts.downloadedNone')}>
              <For each={st().downloaded} keyed={(e) => e.id}>{(e) => <EpItem e={e()} withShow />}</For>
            </Sec>
            <Sec title={t('podcasts.yourShows')} count={library()?.shows?.length ? t('podcasts.showCount', { count: library()!.shows!.length }) : ''}
              empty={!st().signedIn ? `${t('podcasts.signInForShows')}: ${t('podcasts.signInDashboard')}`
                : libError() ? (libError()!.code === 'no_cookies' ? t('podcasts.needCookies') : libError()!.code === 'old_server' ? t('podcasts.needNewerServer') : `${t('podcasts.couldntRead')} ${reason(libError())}`)
                : library() && !(library()!.shows || []).length ? `${t('podcasts.noShows')}: ${t('podcasts.noShowsHint')}` : ''}>
              <Show when={st().signedIn && !libError()}>
                <Show when={library()} fallback={<div class="lib-skel" />}>
                  {(lib) => <For each={lib().shows || []} keyed={(s) => s.id}>{(s) => <ShowItem s={s()} />}</For>}
                </Show>
              </Show>
            </Sec>
          </Show>
        </>
      )}
    </Show>
  );
}

function ShowPage() {
  return (
    <Show when={show() && !show()!.loading ? show() : null} fallback={<><Back onClick={back} /><div class="lib-skel" /><div class="lib-skel" /></>}>
      {(p) => (
        <>
          <div class="lib pod-sec">
            <div class="pl-head bk-head">
              <span style={{ 'grid-column': '1/-1', 'justify-self': 'start' }}><Back onClick={back} /></span>
              <Art url={thumbOf(p().thumb)} glyph="podcast" class="art bk-cover" />
              <div>
                <h2>{p().title}</h2>
                <p>{p().subtitle || ''}</p>
                <Show when={p().description}><p class="pod-desc">{p().description}</p></Show>
              </div>
              <div class="pl-acts bk-acts">
                <Show when={p().saved !== undefined}>
                  <button class={['btn', 'btn-sm', { 'btn-primary': !p().saved }]} type="button" onClick={async () => {
                    const want = !p().saved;
                    const res = await act('POST', '/api/podcasts/save', { id: p().id, saved: want }, want ? t('podcasts.savedToast') : t('podcasts.removedToast'));
                    if (res) { setShow((x) => (x ? { ...x, saved: want } : x)); setLibrary(null); }
                  }}>
                    <Icon name={p().saved ? 'check' : 'plus'} /><span>{p().saved ? t('podcasts.savedToLibrary') : t('podcasts.saveToLibrary')}</span>
                  </button>
                </Show>
                <label class="select"><span class="sr-only">{t('podcasts.speed')}</span>
                  <select aria-label={t('podcasts.speedFor', { name: p().title })} onChange={async (e) => {
                    const speed = +e.currentTarget.value;
                    try {
                      const res = await api<{ speed: number }>('PUT', '/api/podcasts/speed', { showId: p().id, speed });
                      setShow((x) => (x ? { ...x, speed: res.speed } : x));
                      toast(t('podcasts.speedSet', { speed: podSpeedText(res.speed), name: p().title }));
                    } catch (err) { if (!isPairing(err)) toast(t('podcasts.couldntDo', { reason: reason(err) }), 'err'); }
                  }}>
                    <For each={speedOptions()}>{([v, l]) => <option value={v} selected={v === p().speed}>{l}</option>}</For>
                  </select><Icon name="down" />
                </label>
              </div>
            </div>
            <div class="lhdr" role="heading" aria-level="3">{t('podcasts.episodes')}</div>
            <div class="lib-list" role="list">
              <For each={p().items} keyed={(e) => e.id} fallback={<div class="lib-empty"><p>{t('podcasts.noEpisodes')}</p></div>}>{(e) => <EpItem e={e()} withShow={false} />}</For>
            </div>
          </div>
          <More next={p().next} />
        </>
      )}
    </Show>
  );
}
