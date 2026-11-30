// Podcasts from their feeds (the Rondo's main menu › Podcasts: shell/rss.h): the shows subscribed to and
// the Rondo's lists (Continue listening, Episodes up next, New episodes, Save for later, Downloaded), a
// search of Apple's directory (and Podcast Index's with a key), Apple's charts, a show's page, a show
// added by its feed's address, OPML in and out.
import { createSignal, For, onSettled, Show } from 'solid-js';
import { api, get, isPairing, post, reason, type ApiError } from '../../lib/api';
import { dateLocale } from '../../lib/format';
import { html, L, t, th } from '../../lib/i18n';
import { needPair, onPairAgain, route, session } from '../../lib/state';
import { Art } from '../../ui/art';
import { Icon, Spinner } from '../../ui/icons';
import { chooseSheet, confirmSheet, Html, openSheet } from '../../ui/sheet';
import { toast } from '../../ui/toast';
import { Back, EpRow, podSpeedText, Sec, sheetButton, SheetButtons, ShowRow, speedOptions, thumbOf, tookPlayer } from './common';

export type RssEp = {
  id: string; guid: string; show: string; showTitle?: string; title: string; subtitle?: string; art?: string; duration?: number; positionMs?: number;
  played?: boolean; playing?: boolean; new?: boolean; onCard?: boolean; downloading?: number; later?: boolean; video?: boolean;
};
export type RssShow = {
  id: string; feed: string; title?: string; author?: string; genre?: string; thumb?: string; art?: string; apple?: number; private?: boolean; description?: string;
  subscribed?: boolean; newCount?: number; updated?: number; count?: number; speed?: number; serial?: boolean; auto?: { on: boolean; keep: number; deletePlayed: boolean };
};
type State = {
  country: string; countries?: string[]; shows: RssShow[]; inProgress: RssEp[]; upNext: RssEp[]; newEpisodes: RssEp[]; later: RssEp[]; downloaded: RssEp[];
  importing?: boolean; importProgress?: { done: number; total: number }; imported?: { added: number; already: number; failed: number }; checking?: boolean; server?: boolean; ownKey?: boolean;
};

const GENRES: [number, string][] = [[0, 'all'], [1301, 'arts'], [1321, 'business'], [1303, 'comedy'], [1304, 'education'], [1483, 'fiction'], [1511, 'government'],
  [1512, 'health'], [1487, 'history'], [1305, 'kids'], [1502, 'leisure'], [1310, 'music'], [1489, 'news'], [1314, 'religion'], [1533, 'science'],
  [1324, 'society'], [1545, 'sports'], [1318, 'technology'], [1488, 'trueCrime'], [1309, 'tv']];
const countryName = (code: string) => { try { return new Intl.DisplayNames([L.code], { type: 'region' }).of(code.toUpperCase()) || code.toUpperCase(); } catch { return code.toUpperCase(); } };
const rssDate = (s?: number) => (s ? new Date(s * 1000).toLocaleDateString(dateLocale(), new Date(s * 1000).getFullYear() === new Date().getFullYear() ? { month: 'short', day: 'numeric' } : { dateStyle: 'medium' }) : '');
const pctOf = (e: RssEp) => (e.duration && e.positionMs ? Math.min(100, (e.positionMs / (e.duration * 1000)) * 100) : 0);

export type RssView = 'home' | 'show' | 'search' | 'top';
export const [rssView, setRssView] = createSignal<RssView>('home');
const [state, setState] = createSignal<State | null>(null);
const [stateError, setStateError] = createSignal<unknown>(null);
const [show, setShow] = createSignal<{ loading?: boolean; error?: string; show?: RssShow; episodes?: RssEp[] } | null>(null);
const [search, setSearch] = createSignal<{ q: string; items: RssShow[]; loading?: boolean; error?: unknown } | null>(null);
// Apple's chart, 50 shows at a time: next is where the next 50 start (null: no more); more: those under way
const [top, setTop] = createSignal<{ items: RssShow[]; loading?: boolean; error?: unknown; next?: number | null; more?: 'loading' | 'failed' } | null>(null);
const [genre, setGenre] = createSignal(0);
const [shown, setShown] = createSignal(100);
const [importAsked, setImportAsked] = createSignal(false);
let prev: RssView | null = null;
const knownShows = new Map<string, RssShow>();
onPairAgain(() => { setState(null); setRssView('home'); });

let watch = 0;
export async function rssLoad() {
  try {
    const st = await get<State>('/api/rss/state', { timeout: 20000 });
    setState(st);
    setStateError(null);
    // an OPML file's shows being added, a check for new episodes: watched until they're done
    if ((st.importing || st.checking) && !watch) watch = window.setTimeout(() => { watch = 0; if (route() === 'podcasts') void rssLoad(); }, 2500);
  } catch (e) { if (!isPairing(e)) setStateError(() => e); }
}

const failed = (e: unknown) => {
  const er = e as ApiError;
  if (!isPairing(e)) toast(er.code === 'not_feed' ? t('rss.notFeed') : er.code === 'offline' ? t('rss.offline') : t('podcasts.couldntDo', { reason: reason(e) }), 'err');
};
// what's done, the page brought up to date (the Rondo's state, an episode's marks)
async function act(method: string, path: string, body?: unknown, done?: string): Promise<any> {
  try {
    const res = await api<any>(method, path, body, { timeout: 190000 });
    tookPlayer(res);
    if (res?.state) setState((s) => (s ? { ...s, ...res.state } : res.state));
    else if (res?.shows && res?.newEpisodes) setState((s) => (s ? { ...s, ...res } : res));
    if (res?.episode) setShow((p) => (p?.episodes ? { ...p, episodes: p.episodes.map((x) => (x.id === res.episode.id ? { ...x, ...res.episode } : x)) } : p));
    if (done) toast(done);
    return res;
  } catch (e) { failed(e); return null; }
}

export function openRssShow(s: RssShow) {
  prev = rssView();
  setRssView('show');
  setShown(100);
  setShow({ loading: true });
  window.scrollTo({ top: 0 });
  const q = new URLSearchParams({ feed: s.feed });
  if (s.private) q.set('private', '1');
  if (s.art) q.set('art', s.art);
  if (s.genre) q.set('genre', s.genre);
  if (s.apple) q.set('apple', String(s.apple));
  get(`/api/rss/show?${q}`, { timeout: 190000 }).then(
    (res) => { if (rssView() === 'show') setShow(res); },
    (e: ApiError) => { if (!isPairing(e) && rssView() === 'show') setShow({ error: e.code === 'not_feed' ? t('rss.notFeed') : `${t('rss.couldntRead')} ${reason(e)}` }); },
  );
}
async function doSearch(q: string) {
  setRssView('search');
  setSearch({ q, items: [], loading: true });
  try { const res = await get<{ items?: RssShow[] }>(`/api/rss/search?q=${encodeURIComponent(q)}`, { timeout: 45000 }); setSearch({ q, items: res.items || [] }); }
  catch (e) { if (!isPairing(e)) setSearch({ q, items: [], error: e }); }
}
type TopPage = { items?: RssShow[]; next?: number | null };
let topAsked = 0;  // a newer chart (another category) drops the answers of the one before
let nearEnd = false;  // the list's end is near the screen (LoadMore)
async function loadTop(g = genre()) {  // g: the category just picked (genre() gives it only next tick)
  const mine = ++topAsked;
  setRssView('top');
  setTop({ items: [], loading: true });
  try {
    const res = await get<TopPage>(`/api/rss/top${g ? `?genre=${g}` : ''}`, { timeout: 45000 });
    if (mine === topAsked) setTop({ items: res.items || [], next: res.next ?? null });
  } catch (e) { if (mine === topAsked && !isPairing(e)) setTop({ items: [], error: e }); }
}
// the next 50 of the chart, as the end of the list nears the screen
async function loadMoreTop() {
  const tp = top(), mine = topAsked, g = genre();
  if (!tp || tp.loading || tp.next == null || tp.more === 'loading') return;
  setTop({ ...tp, more: 'loading' });
  try {
    const res = await get<TopPage>(`/api/rss/top?${g ? `genre=${g}&` : ''}from=${tp.next}`, { timeout: 45000 });
    if (mine !== topAsked) return;
    const have = new Set(tp.items.map((x) => x.id));
    setTop({ items: [...tp.items, ...(res.items || []).filter((x) => !have.has(x.id))], next: res.next ?? null });
    if (nearEnd) queueMicrotask(() => void loadMoreTop());  // still near the end (a tall window): on to the next 50
  } catch (e) { if (mine === topAsked && !isPairing(e)) setTop({ ...tp, more: 'failed' }); }
}
function LoadMore() {
  let el!: HTMLDivElement;
  onSettled(() => {
    const io = new IntersectionObserver((es) => { nearEnd = !!es[0]?.isIntersecting; if (nearEnd) void loadMoreTop(); }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => { io.disconnect(); nearEnd = false; };
  });
  return (
    <div class="lib-more" ref={(x) => { el = x; }}>
      <Show when={top()?.more === 'failed'} fallback={<Show when={top()?.more === 'loading'}><span class="scan-note"><Spinner />{t('rss.loadingMore')}</span></Show>}>
        <span>{t('rss.couldntCharts')}</span>
        <button class="btn btn-sm" type="button" onClick={() => void loadMoreTop()}>{t('common.tryAgain')}</button>
      </Show>
    </div>
  );
}
function back() {
  const to = rssView() === 'show' && prev && prev !== 'show' && prev !== 'home' ? prev : 'home';
  prev = null;
  setRssView(to);
  if (to === 'home') void rssLoad();
}

async function subscribe(s: RssShow) {
  const res = await act('POST', '/api/rss/subscribe', { feed: s.feed, art: s.art || '', genre: s.genre || '', apple: s.apple || 0, title: s.title || '' }, t('rss.subscribedTo', { name: s.title || s.feed }));
  if (res?.show) setShow((p) => (p && p.show?.id === res.show.id ? { ...p, show: { ...p.show, ...res.show } } : p));
}
async function unsubscribe(s: RssShow) {
  let deleteDownloads = false;
  if ((state()?.downloaded || []).some((e) => e.show === s.id)) {
    const choice = await chooseSheet({ title: t('rss.unsubscribeName', { name: s.title ?? '' }), text: t('rss.unsubscribeText'),
      choices: [{ value: 'keep' as const, label: t('rss.keepDownloads') }, { value: 'delete' as const, label: t('rss.deleteDownloads'), kind: 'danger' }] });
    if (!choice) return;
    deleteDownloads = choice === 'delete';
  }
  const res = await act('POST', '/api/rss/unsubscribe', { id: s.id, deleteDownloads }, t('rss.unsubscribedFrom', { name: s.title ?? '' }));
  if (res) setShow((p) => (p?.show?.id === s.id ? { ...p, show: { ...p.show!, subscribed: false } } : p));
}

// ---- an episode ----
async function epAction(a: string, e: RssEp) {
  const ep = { episode: e };
  if (a === 'play') return act('POST', '/api/rss/play', ep, e.video ? t('rss.watching', { name: e.title }) : t('podcasts.playing', { name: e.title }));
  if (a === 'listen') return act('POST', '/api/rss/play', { ...ep, from: 'listen' }, t('podcasts.playing', { name: e.title }));
  if (a === 'start') return act('POST', '/api/rss/play', { ...ep, from: 'start' }, t('podcasts.playing', { name: e.title }));
  if (a === 'next' || a === 'queue') return act('POST', '/api/rss/queue', { ...ep, next: a === 'next' }, t('podcasts.queued', { name: e.title }));
  if (a === 'download') return act('POST', '/api/rss/download', ep, t('podcasts.downloading', { name: e.title }));
  if (a === 'undownload') {
    if (!(await confirmSheet({ title: t('podcasts.deleteDownload'), text: t('podcasts.deleteText', { title: e.title }), action: t('common.delete') }))) return;
    return act('DELETE', `/api/rss/download?id=${encodeURIComponent(e.id)}`, undefined, t('podcasts.deletedFromCard'));
  }
  if (a === 'played') return act('POST', '/api/rss/played', { ...ep, played: !e.played }, e.played ? t('podcasts.markedUnplayed') : t('podcasts.markedPlayed'));
  if (a === 'later' || a === 'unlater') return act('POST', '/api/rss/later', { ...ep, later: a === 'later' }, a === 'later' ? t('rss.addedToLater') : t('rss.removedFromLater'));
  if (a === 'notes') return notes(e);
  if (a === 'show') {
    const s = (state()?.shows || []).find((x) => x.id === e.show) || knownShows.get(e.show);
    return s ? openRssShow(s) : toast(t('rss.showUnknown'), 'err');
  }
  if (a === 'unqueue') return act('DELETE', `/api/rss/upnext?id=${encodeURIComponent(e.id)}`);
}
function epSheet(e: RssEp) {
  const onShowPage = rssView() === 'show' && show()?.show?.id === e.show;
  openSheet((close) => (
    <>
      <div class="song-sheet">
        <Art url={thumbOf(e.art)} glyph="podcast" />
        <div><h2>{e.title}</h2><p>{[e.showTitle, e.subtitle].filter(Boolean).join(' · ')}</p></div>
      </div>
      <SheetButtons pick={(a) => { close(); void epAction(a, e); }} buttons={[
        sheetButton('play', 'play', e.video ? t('rss.watchOnRondo') : e.positionMs && !e.played ? t('podcasts.resume') : t('podcasts.play'), 'btn-primary'),
        e.video && sheetButton('listen', 'headphones', t('rss.listenOnly')),
        (!!e.positionMs || !!e.played) && sheetButton('start', 'refresh', t('podcasts.startAgain')),
        !e.video && sheetButton('next', 'queue', t('podcasts.playNext')),
        !e.video && sheetButton('queue', 'plus', t('podcasts.addToQueue')),
        e.onCard ? sheetButton('undownload', 'trash', t('podcasts.deleteDownload'), 'btn-red-text') : e.downloading === undefined && sheetButton('download', 'download', t('common.download')),
        sheetButton(e.later ? 'unlater' : 'later', 'clock', e.later ? t('rss.removeFromLater') : t('podcasts.saveForLater')),
        sheetButton('played', 'check', e.played ? t('podcasts.markUnplayed') : t('podcasts.markPlayed')),
        sheetButton('notes', 'info', t('rss.showNotes')),
        !onShowPage && sheetButton('show', 'podcast', t('rss.goToShow')),
      ]} />
    </>
  ));
}
function notes(e: RssEp) {
  const s = (state()?.shows || []).find((x) => x.id === e.show) || knownShows.get(e.show) || show()?.show;
  const [text, setText] = createSignal(t('podcasts.loading'));
  openSheet((close) => (
    <>
      <h2>{e.title}</h2>
      <p class="pod-notes">{text()}</p>
      <div class="sheet-actions"><button class="btn" type="button" onClick={close}>{t('common.close')}</button></div>
    </>
  ));
  get<{ notes?: string }>(`/api/rss/notes?feed=${encodeURIComponent(s?.feed || '')}&guid=${encodeURIComponent(e.guid)}`, { timeout: 25000 })
    .then((res) => setText(res.notes || t('rss.noNotes')), (err) => { if (!isPairing(err)) setText(`${t('rss.couldntRead')} ${reason(err)}`); });
}

function Ep(props: { e: RssEp; withShow: boolean; extra?: any }) {
  return (
    <EpRow title={props.e.title} sub={[props.withShow ? props.e.showTitle : '', props.e.subtitle].filter(Boolean).join(' · ')} thumb={props.e.art} withArt={props.withShow}
      playing={props.e.playing} isNew={props.e.new} pct={pctOf(props.e)} played={props.e.played} extra={props.extra}
      mark={props.e.downloading !== undefined ? t('rss.downloadingPct', { pct: props.e.downloading }) : props.e.onCard ? t('rss.onCard') : ''}
      onPlay={() => void epAction('play', props.e)} onMore={() => epSheet(props.e)} />
  );
}
function ShowItem(props: { s: RssShow; rank?: number }) {
  knownShows.set(props.s.id, props.s);
  const subscribed = () => props.s.subscribed || (state()?.shows || []).some((x) => x.id === props.s.id);
  const sub = () => {
    const s = props.s, parts: string[] = [];
    if (s.newCount) parts.push(t('rss.newCount', { count: s.newCount }));
    else if (s.author) parts.push(s.author);
    if (s.updated) parts.push(t('rss.updated', { date: rssDate(s.updated) }));
    if (!subscribed() && s.count) parts.push(t('podcasts.episodeCount', { count: s.count }));
    return parts.join(' · ');
  };
  return (
    <ShowRow title={props.s.title || props.s.feed} sub={sub()} thumb={props.s.thumb} rank={props.rank} onOpen={() => openRssShow(props.s)}
      acts={<Show when={subscribed()} fallback={<button class="btn btn-sm" type="button" onClick={() => void subscribe(props.s)}><Icon name="plus" /><span>{t('rss.subscribe')}</span></button>}>
        <span class="pod-mark">{t('rss.subscribed')}</span>
      </Show>} />
  );
}

function SearchForm() {
  return (
    <form class="pod-search" onSubmit={(e) => { e.preventDefault(); const q = (new FormData(e.currentTarget).get('q') || '').toString().trim(); if (q) void doSearch(q); }}>
      <label class="search"><Icon name="search" /><span class="sr-only">{t('rss.searchShows')}</span>
        <input type="search" name="q" placeholder={t('rss.searchPlaceholder')} autocomplete="off" enterkeyhint="search" value={search()?.q || ''} />
      </label>
      <button class="btn btn-primary" type="submit">{t('podcasts.searchButton')}</button>
    </form>
  );
}

export function RssPart() {
  return (
    <Show when={state()} fallback={
      <Show when={stateError()} fallback={<><div class="lib-skel" /><div class="lib-skel" /></>}>
        {(e) => <div class="group"><div class="row-empty">{t('rss.couldntRead')} {reason(e())}</div></div>}
      </Show>
    }>
      {(st) => (
        <>
          <Show when={rssView() === 'show'}><ShowPage /></Show>
          <Show when={rssView() === 'search' && search()}>
            {(s) => (
              <>
                <Back onClick={back} />
                <SearchForm />
                <Sec loading={s().loading} title={t('podcasts.shows')} count={s().items.length ? t('podcasts.showCount', { count: s().items.length }) : ''}
                  empty={s().items.length ? '' : s().error ? `${t('rss.couldntSearch')} ${reason(s().error)}` : t('podcasts.nothingFound', { query: s().q })}>
                  <For each={s().items} keyed={(x) => x.id}>{(x) => <ShowItem s={x()} />}</For>
                </Sec>
              </>
            )}
          </Show>
          <Show when={rssView() === 'top' && top()}>
            {(tp) => (
              <>
                <Back onClick={back} />
                <div class="pod-tools">
                  <h2 class="pod-h">{t('rss.topIn', { country: countryName(st().country) })}</h2>
                  <label class="select"><span class="sr-only">{t('rss.category')}</span>
                    <select aria-label={t('rss.category')} onChange={(e) => { const g = +e.currentTarget.value; setGenre(g); void loadTop(g); }}>
                      <For each={GENRES}>{([id, key]) => <option value={id} selected={id === genre()}>{t('rss.genre.' + key)}</option>}</For>
                    </select><Icon name="down" />
                  </label>
                </div>
                <Sec loading={tp().loading} empty={tp().items.length ? '' : tp().error ? `${t('rss.couldntCharts')} ${reason(tp().error)}` : t('rss.nothingCharts')}>
                  <For each={tp().items} keyed={(x) => x.id}>{(x, i) => <ShowItem s={x()} rank={i() + 1} />}</For>
                  <Show when={tp().next != null}><LoadMore /></Show>
                </Sec>
              </>
            )}
          </Show>
          <Show when={rssView() === 'home'}><Home st={st()} /></Show>
        </>
      )}
    </Show>
  );
}

function Home(props: { st: State }) {
  let opml!: HTMLInputElement;
  const countries = () => (props.st.countries || [props.st.country]).map((c): [string, string] => [c, countryName(c)]).sort((a, b) => a[1].localeCompare(b[1], L.code));
  const sendOpml = async (f: File) => {
    if (f.size > 2 * 1024 * 1024) return toast(t('rss.opmlTooBig'), 'err');
    const text = await f.text();
    try {
      const headers: Record<string, string> = { 'Content-Type': 'text/xml' };
      const s = session();
      if (s) headers['X-Rondo-Session'] = s;
      const res = await fetch('/api/rss/opml', { method: 'POST', headers, body: text, credentials: 'same-origin' });
      const data = await res.json().catch(() => null);
      if (res.status === 401) return needPair();
      if (!res.ok) return toast(data?.error === 'no_feeds' ? t('rss.opmlNone') : data?.error === 'importing' ? t('rss.opmlBusy') : t('podcasts.couldntDo', { reason: data?.error || res.status }), 'err');
      setImportAsked(true);
      if (data?.state) setState((st) => (st ? { ...st, ...data.state } : data.state));
      toast(t('rss.opmlStarted', { count: data?.feeds || 0 }));
      void rssLoad();
    } catch { toast(t('rss.offline'), 'err'); }
  };
  const exportOpml = async () => {
    try {
      const headers: Record<string, string> = {};
      const s = session();
      if (s) headers['X-Rondo-Session'] = s;
      const res = await fetch('/api/rss/opml', { headers, credentials: 'same-origin', cache: 'no-store' });
      if (res.status === 401) return needPair();
      if (!res.ok) throw new Error(String(res.status));
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href: url, download: 'rondo-podcasts.opml' });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) { toast(t('podcasts.couldntDo', { reason: reason(e) }), 'err'); }
  };
  const st = () => props.st;
  return (
    <>
      <SearchForm />
      <div class="pod-tools">
        <button class="btn" type="button" onClick={() => void loadTop()}><Icon name="flame" /><span>{t('rss.topIn', { country: countryName(st().country) })}</span></button>
        <button class="btn" type="button" onClick={addSheet}><Icon name="plus" /><span>{t('rss.addByAddress')}</span></button>
        <button class="btn" type="button" onClick={() => opml.click()}><Icon name="upload" /><span>{t('rss.importOpml')}</span></button>
        <button class="btn" type="button" disabled={!st().shows.length} onClick={() => void exportOpml()}><Icon name="download" /><span>{t('rss.exportOpml')}</span></button>
        <label class="select"><span class="sr-only">{t('rss.country')}</span>
          <select aria-label={t('rss.country')} onChange={(e) => { const c = e.currentTarget.value; void act('PUT', '/api/rss/country', { country: c }, t('rss.countrySet', { country: countryName(c) })); }}>
            <For each={countries()}>{([c, n]) => <option value={c} selected={c === st().country}>{n}</option>}</For>
          </select><Icon name="down" />
        </label>
        <input type="file" hidden accept=".opml,.xml,text/xml,text/x-opml,application/xml" ref={(el) => { opml = el; }}
          onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) void sendOpml(f); }} />
      </div>
      <Show when={st().importing && st().importProgress}><p class="pod-note">{t('rss.importing', { done: st().importProgress!.done, total: st().importProgress!.total })}</p></Show>
      <Show when={!st().importing && st().imported && importAsked()}><p class="pod-note">{t('rss.imported', { added: st().imported!.added, already: st().imported!.already, failed: st().imported!.failed })}</p></Show>
      <Show when={st().inProgress.length}><Sec title={t('podcasts.continue')}><For each={st().inProgress} keyed={(e) => e.id}>{(e) => <Ep e={e()} withShow />}</For></Sec></Show>
      <Show when={st().upNext.length}>
        <Sec title={t('podcasts.upNext')}>
          <For each={st().upNext} keyed={(e) => e.id}>
            {(e) => <Ep e={e()} withShow extra={<button class="ib ib-sm" type="button" aria-label={t('podcasts.takeOffName', { name: e().title })} onClick={() => void epAction('unqueue', e())}><Icon name="close" /></button>} />}
          </For>
        </Sec>
      </Show>
      <Sec title={t('podcasts.newEpisodes')} count={st().newEpisodes.length ? t('rss.newCount', { count: st().newEpisodes.length }) : ''}
        empty={st().newEpisodes.length ? '' : st().shows.length ? t('rss.newNone') : t('rss.newNoShows')}
        head={<button class="btn btn-sm btn-quiet" type="button" disabled={st().checking} onClick={async () => { await act('POST', '/api/rss/check'); void rssLoad(); }}>
          <Icon name="refresh" /><span>{st().checking ? t('rss.checking') : t('rss.checkNow')}</span></button>}>
        <For each={st().newEpisodes} keyed={(e) => e.id}>{(e) => <Ep e={e()} withShow />}</For>
      </Sec>
      <Sec title={t('podcasts.yourShows')} count={st().shows.length ? t('podcasts.showCount', { count: st().shows.length }) : ''} empty={st().shows.length ? '' : t('rss.noShows')}>
        <For each={st().shows} keyed={(s) => s.id}>{(s) => <ShowItem s={s()} />}</For>
      </Sec>
      <Show when={st().later.length}>
        <Sec title={t('podcasts.saveForLater')} count={t('podcasts.episodeCount', { count: st().later.length })}><For each={st().later} keyed={(e) => e.id}>{(e) => <Ep e={e()} withShow />}</For></Sec>
      </Show>
      <Sec title={t('podcasts.downloaded')} count={st().downloaded.length ? t('podcasts.episodeCount', { count: st().downloaded.length }) : ''} empty={st().downloaded.length ? '' : t('rss.downloadedNone')}>
        <For each={st().downloaded} keyed={(e) => e.id}>{(e) => <Ep e={e()} withShow />}</For>
      </Sec>
      <Show when={!st().server} fallback={<p class="pod-note">{t('rss.keyOnServer')}</p>}><KeyForm own={!!st().ownKey} /></Show>
    </>
  );
}

// Podcast Index's key (a search beyond Apple's directory), when no server has one
function KeyForm(props: { own: boolean }) {
  return (
    <form class="lib pod-sec pod-key" onSubmit={async (e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const key = (f.get('key') || '').toString().trim(), secret = (f.get('secret') || '').toString().trim();
      if (!key || !secret) return toast(t('rss.keyBoth'), 'err');
      try { await api('PUT', '/api/rss/key', { key, secret }); toast(t('rss.keySaved')); void rssLoad(); }
      catch (err) { if (!isPairing(err)) toast(t('podcasts.couldntDo', { reason: reason(err) }), 'err'); }
    }}>
      <div class="lhdr" role="heading" aria-level="3">{t('rss.keyTitle')}<Show when={props.own}><small>{t('rss.keySet')}</small></Show></div>
      <p><Html html={th('rss.keyText', { link: html('<a href="https://api.podcastindex.org/signup" target="_blank" rel="noopener">api.podcastindex.org</a>') })} /></p>
      <div class="pod-key-row">
        <input name="key" autocomplete="off" spellcheck={false} placeholder={t('rss.keyKey')} aria-label={t('rss.keyKey')} />
        <input name="secret" type="password" autocomplete="off" placeholder={t('rss.keySecret')} aria-label={t('rss.keySecret')} />
        <button class="btn btn-primary" type="submit">{t('common.save')}</button>
        <Show when={props.own}>
          <button class="btn btn-red-text" type="button" onClick={async () => {
            try { await api('PUT', '/api/rss/key', { key: '', secret: '' }); toast(t('rss.keyRemoved')); void rssLoad(); }
            catch (err) { if (!isPairing(err)) toast(t('podcasts.couldntDo', { reason: reason(err) }), 'err'); }
          }}>{t('rss.keyRemove')}</button>
        </Show>
      </div>
    </form>
  );
}

// a feed's address (a private or paid feed has one of its own): read, then subscribed to
function addSheet() {
  const [busy, setBusy] = createSignal(false);
  const [invalid, setInvalid] = createSignal(false);
  openSheet((close) => (
    <>
      <h2>{t('rss.addByAddress')}</h2>
      <p>{t('rss.addText')}</p>
      <form class="sheet-form" onSubmit={async (ev) => {
        ev.preventDefault();
        const url = (ev.currentTarget.elements[0] as HTMLInputElement).value.trim();
        if (!/^https?:\/\/\S+$/i.test(url)) return setInvalid(true);
        setBusy(true);
        try {
          const res = await post<any>('/api/rss/add', { url }, { timeout: 190000 });
          close();
          if (res?.state) setState((s) => (s ? { ...s, ...res.state } : res.state));
          toast(t('rss.subscribedTo', { name: res?.show?.title || url }));
        } catch (e) {
          setBusy(false);
          const er = e as ApiError;
          if (!isPairing(e)) toast(er.code === 'not_feed' ? t('rss.notFeed') : er.code === 'offline' ? t('rss.offline') : `${t('rss.couldntRead')} ${reason(e)}`, 'err');
        }
      }}>
        <input type="url" maxlength={2000} placeholder="https://" aria-label={t('rss.feedAddress')} autocomplete="off" spellcheck={false} class={{ 'is-invalid': invalid() }} onInput={() => setInvalid(false)} />
        <div class="sheet-actions">
          <button class="btn" type="button" onClick={close}>{t('common.cancel')}</button>
          <button class="btn btn-primary" type="submit" disabled={busy()}>{busy() ? t('rss.reading') : t('rss.add')}</button>
        </div>
      </form>
    </>
  ));
}

function ShowPage() {
  return (
    <Show when={show() && !show()!.loading ? show() : null} fallback={<><Back onClick={back} /><div class="lib-skel" /><div class="lib-skel" /></>}>
      {(p) => (
        <Show when={p().show} fallback={<><Back onClick={back} /><div class="group"><div class="row-empty">{p().error}</div></div></>}>
          {(s) => (
            <>
              <div class="lib pod-sec">
                <div class="pl-head bk-head">
                  <span style={{ 'grid-column': '1/-1', 'justify-self': 'start' }}><Back onClick={back} /></span>
                  <Art url={thumbOf(s().thumb)} glyph="podcast" class="art bk-cover" />
                  <div>
                    <h2>{s().title || s().feed}</h2>
                    <p>{[s().author, s().genre, t('podcasts.episodeCount', { count: p().episodes?.length ?? 0 })].filter(Boolean).join(' · ')}</p>
                    <Show when={s().description}><p class="pod-desc">{s().description}</p></Show>
                  </div>
                  <div class="pl-acts bk-acts">
                    <button class={['btn', 'btn-sm', { 'btn-primary': !s().subscribed }]} type="button" onClick={() => void (s().subscribed ? unsubscribe(s()) : subscribe(s()))}>
                      <Icon name={s().subscribed ? 'check' : 'plus'} /><span>{s().subscribed ? t('rss.subscribed') : t('rss.subscribe')}</span>
                    </button>
                    <label class="select"><span class="sr-only">{t('podcasts.speed')}</span>
                      <select aria-label={t('podcasts.speedFor', { name: s().title ?? '' })} onChange={async (e) => {
                        const speed = +e.currentTarget.value;
                        try {
                          const res = await api<{ speed: number }>('PUT', '/api/rss/speed', { id: s().id, speed });
                          setShow((x) => (x?.show ? { ...x, show: { ...x.show, speed: res.speed } } : x));
                          toast(t('podcasts.speedSet', { speed: podSpeedText(res.speed), name: s().title ?? '' }));
                        } catch (err) { if (!isPairing(err)) toast(t('podcasts.couldntDo', { reason: reason(err) }), 'err'); }
                      }}>
                        <For each={speedOptions()}>{([v, l]) => <option value={v} selected={v === s().speed}>{l}</option>}</For>
                      </select><Icon name="down" />
                    </label>
                  </div>
                </div>
                <Show when={s().subscribed && s().auto}><Auto s={s()} /></Show>
                <div class="lhdr" role="heading" aria-level="3">{s().serial ? t('rss.episodesInOrder') : t('podcasts.episodes')}</div>
                <div class="lib-list" role="list">
                  <For each={(p().episodes || []).slice(0, shown())} keyed={(e) => e.id} fallback={<div class="lib-empty"><p>{t('podcasts.noEpisodes')}</p></div>}>
                    {(e) => <Ep e={e()} withShow={false} />}
                  </For>
                </div>
              </div>
              <Show when={(p().episodes || []).length > shown()}>
                <div class="pod-more"><button class="btn btn-sm" type="button" onClick={() => setShown((n) => n + 200)}>{t('podcasts.showMore')}</button></div>
              </Show>
            </>
          )}
        </Show>
      )}
    </Show>
  );
}

// a subscribed show's automatic downloads: on, how many to keep, played ones deleted
function Auto(props: { s: RssShow }) {
  const put = async (patch: Partial<{ on: boolean; keep: number; deletePlayed: boolean }>, done?: string) => {
    const a = props.s.auto!;
    try {
      const res = await api<Partial<RssShow>>('PUT', '/api/rss/auto', { id: props.s.id, on: a.on, keep: a.keep, deletePlayed: a.deletePlayed, ...patch });
      setShow((x) => (x?.show ? { ...x, show: { ...x.show, ...res } } : x));
      if (done) toast(done);
    } catch (err) { if (!isPairing(err)) toast(t('podcasts.couldntDo', { reason: reason(err) }), 'err'); }
  };
  return (
    <div class="pod-auto">
      <label class="check"><input type="checkbox" checked={props.s.auto!.on} onChange={(e) => {
        const on = e.currentTarget.checked;
        void put({ on }, on ? t('rss.autoOn', { name: props.s.title ?? '' }) : t('rss.autoOff', { name: props.s.title ?? '' }));
      }} /><span>{t('rss.autoDownload')}</span></label>
      <Show when={props.s.auto!.on} fallback={<small>{t('rss.autoHint')}</small>}>
        <label class="select"><span class="sr-only">{t('rss.keep')}</span>
          <select aria-label={t('rss.keep')} onChange={(e) => void put({ keep: +e.currentTarget.value })}>
            <For each={[1, 2, 3, 5, 10]}>{(k) => <option value={k} selected={k === props.s.auto!.keep}>{t('rss.keepLatest', { count: k })}</option>}</For>
          </select><Icon name="down" />
        </label>
        <label class="check"><input type="checkbox" checked={props.s.auto!.deletePlayed} onChange={(e) => void put({ deletePlayed: e.currentTarget.checked })} /><span>{t('rss.deletePlayed')}</span></label>
      </Show>
    </div>
  );
}
