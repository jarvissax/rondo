// Organize the card (Library › Organize the card on the Rondo): every song into Music/Artist/Album (Year)/,
// every video into Videos/Shows/ or Videos/Movies/, as Jellyfin expects: first what would move, then the
// moves only when asked. Playlists, plays and ratings go along. A series' years and a movie's year, when
// the names don't say them, are looked up online (TVmaze, Wikidata) and picked here.
import { createSignal, For, Show } from 'solid-js';
import { get, isPairing, post, reason, type ApiError } from '../../lib/api';
import { t, th } from '../../lib/i18n';
import { sleep } from '../../lib/format';
import { Icon } from '../../ui/icons';
import { Html, openSheet } from '../../ui/sheet';
import { toast } from '../../ui/toast';
import { loadLibrary } from './state';

type Title = { key: string; name: string; years?: string; series?: boolean; files: number };
type Found = { name: string; years?: string; detail?: string };
type Lookup = { running?: boolean; done: number; total: number; matches: { title: Title; found: Found[]; pick: number; failed?: boolean }[] };
type Move = { kind: string; from: string; to: string };
type PlanCounts = { moves: Move[]; songs: number; videos: number; sidecars: number; covers: number; alreadyThere: number };
type Plan = PlanCounts & { titles?: Title[]; lookup?: Lookup; status: { running: boolean } };
type Status = { running: boolean; done: number; total: number; moved: number; errors: string[] };

const said = (e: unknown) => { const c = (e as ApiError).code; return c && c !== 'pair' ? c : reason(e); };
const titleWithYears = (name: string, years?: string) => (years ? `${name} (${years})` : name);

export function openOrganize() {
  const [stage, setStage] = createSignal<'loading' | 'error' | 'plan' | 'progress' | 'done'>('loading');
  const [error, setError] = createSignal('');
  const [plan, setPlan] = createSignal<Plan | null>(null);
  const [lookup, setLookup] = createSignal<Lookup | null>(null);
  const [pick, setPick] = createSignal<Record<string, number>>({});
  const [progress, setProgress] = createSignal<Status | null>(null);
  const [busy, setBusy] = createSignal(false);
  let open = true;

  // what's been picked, as POST /api/organize takes it (the lookup and picks just set are passed in:
  // a signal read in the same tick as its write still gives the old value)
  const names = (lk = lookup(), pk = pick()) => {
    const out: Record<string, { name: string; years?: string }> = {};
    for (const m of lk?.matches || []) { const f = m.found[pk[m.title.key] ?? -1]; if (f) out[m.title.key] = { name: f.name, years: f.years }; }
    return out;
  };
  const takePicks = (lk: Lookup | null | undefined) => { const p: Record<string, number> = {}; for (const m of lk?.matches || []) p[m.title.key] = m.pick; setPick(p); return p; };
  // the plan again with the names picked (what moves where changes with them)
  let replanning = 0;
  const replan = async (n = names()) => {
    const mine = ++replanning;
    try {
      const p = await post<PlanCounts>('/api/organize/plan', { names: n }, { timeout: 60000 });
      if (mine === replanning && open) setPlan((cur) => (cur ? { ...cur, ...p } : cur));
    } catch (e) { if (!isPairing(e)) toast(t('organize.couldntReplan', { reason: reason(e) }), 'err'); }
  };
  const followLookup = async () => {
    for (;;) {
      await sleep(700);
      if (!open) return;
      let lk: Lookup;
      try { lk = await get<Lookup>('/api/organize/lookup'); } catch { continue; }
      setLookup(lk);
      if (!lk.running) return replan(names(lk, takePicks(lk)));
    }
  };
  const follow = async () => {
    setStage('progress');
    for (;;) {
      let st: Status;
      try { st = await get<Status>('/api/organize/status'); } catch { await sleep(1500); continue; }
      if (!open) return;
      setProgress(st);
      if (!st.running) { setStage('done'); setTimeout(() => void loadLibrary(), 1500); return; }  // the new paths
      await sleep(700);
    }
  };

  void (async () => {
    let p: Plan;
    try { p = await get<Plan>('/api/organize', { timeout: 60000 }); }
    catch (e) { if (!isPairing(e)) { setError(reason(e)); setStage('error'); } return; }
    if (p.status.running) return follow();
    setPlan(p);
    setLookup(p.lookup ?? null);
    const earlier = names(p.lookup, takePicks(p.lookup));
    setStage('plan');
    if (p.lookup?.running) void followLookup();
    else if (Object.keys(earlier).length) void replan(earlier);  // a lookup made earlier: its picks in the plan
  })();

  const kindName = (k: string) => ({ song: t('organize.kind.song'), video: t('organize.kind.video'), lyrics: t('organize.kind.lyrics'), subtitles: t('organize.kind.subtitles'), cover: t('organize.kind.cover') } as Record<string, string>)[k] || k;

  openSheet((close) => (
    <>
      <Show when={stage() === 'loading'}><h2>{t('organize.title')}</h2><p>{t('organize.working')}</p></Show>
      <Show when={stage() === 'error'}>
        <h2>{t('organize.title')}</h2><p>{error()}</p>
        <div class="sheet-actions"><button class="btn" type="button" onClick={close}>{t('common.close')}</button></div>
      </Show>
      <Show when={stage() === 'plan' && plan()}>
        {(p) => (
          <>
            <h2>{t('organize.title')}</h2>
            <p>{p().moves.length ? t('organize.intro') : t('organize.inPlace')}</p>
            <div><Titles p={p()} /></div>
            <div>
              <dl class="facts">
                <For each={([[t('library.songs'), p().songs, 'Music/Artist/Album (Year)/01 - Title'],
                  [t('library.videos'), p().videos, t('organize.videoFolders', { shows: 'Videos/Shows/Series (Years)/Season 01', movies: 'Videos/Movies/Title (Year)' })],
                  [t('organize.sidecars'), p().sidecars, t('organize.sidecarsWhere')], [t('organize.covers'), p().covers, t('organize.coversWhere')], [t('organize.already'), p().alreadyThere, '']] as [string, number, string][]).filter((x) => x[1])}>
                  {([k, v, sub]) => <><dt>{k}</dt><dd>{v}<Show when={sub}>{' '}<span class="org-sub">{sub}</span></Show></dd></>}
                </For>
              </dl>
              <Show when={p().moves.length}>
                <div class="org-list" role="list" aria-label={t('organize.moves')}>
                  <For each={p().moves.slice(0, 400)}>
                    {(m) => (
                      <div class="org-move" role="listitem"><span class="tag">{kindName(m.kind)}</span>
                        <div><div class="org-to">{m.to}</div><div class="org-from">{t('organize.from', { path: m.from })}</div></div>
                      </div>
                    )}
                  </For>
                  <Show when={p().moves.length > 400}><div class="row-empty">{t('organize.andMore', { count: p().moves.length - 400 })}</div></Show>
                </div>
              </Show>
            </div>
            <div class="sheet-actions">
              <button class="btn" type="button" onClick={close}>{p().moves.length ? t('common.cancel') : t('common.close')}</button>
              <Show when={p().moves.length}>
                <button class="btn btn-primary" type="button" disabled={busy()} onClick={async () => {
                  setBusy(true);
                  try { await post('/api/organize', { names: names() }); void follow(); }
                  catch (err) { setBusy(false); if (!isPairing(err)) toast(t('common.didntStart', { reason: said(err) }), 'err'); }
                }}>{t('organize.go', { count: p().moves.length })}</button>
              </Show>
            </div>
          </>
        )}
      </Show>
      <Show when={stage() === 'progress'}>
        <h2>{t('organize.organizing')}</h2>
        <div class="meter"><span style={{ '--p': `${progress()?.total ? (progress()!.done / progress()!.total) * 100 : 0}%` }} /></div>
        <p>{progress() ? (progress()!.running ? t('organize.moving', { n: String(progress()!.done), total: String(progress()!.total) }) : '') : t('common.starting')}</p>
      </Show>
      <Show when={stage() === 'done' && progress()}>
        {(st) => (
          <>
            <h2>{t('organize.done')}</h2>
            <p><Html html={st().errors.length ? th('organize.resultFailed', { moved: t('organize.filesMoved', { count: st().moved }), failed: t('organize.filesFailed', { count: st().errors.length }) }) : th('organize.result', { count: st().moved })} /></p>
            <Show when={st().errors.length}><div class="org-list"><For each={st().errors.slice(0, 100)}>{(x) => <div class="org-move"><div class="org-from">{x}</div></div>}</For></div></Show>
            <div class="sheet-actions"><button class="btn btn-primary" type="button" onClick={close}>{t('common.done')}</button></div>
          </>
        )}
      </Show>
    </>
  ), () => { open = false; });

  // the shows and movies: their years looked up, the name picked for each
  function Titles(props: { p: Plan }) {
    const titles = () => props.p.titles || [];
    const matches = () => { const keys = new Set(titles().map((x) => x.key)); return (lookup()?.matches || []).filter((m) => keys.has(m.title.key)); };
    const what = () => {
      const shows = titles().filter((x) => x.series).length, movies = titles().length - shows;
      const parts = [shows ? t('organize.shows', { count: shows }) : '', movies ? t('organize.movies', { count: movies }) : ''].filter(Boolean);
      return parts.length > 1 ? t('organize.and', { a: parts[0]!, b: parts[1]! }) : parts[0] || '';
    };
    const [asking, setAsking] = createSignal(false);
    return (
      <Show when={titles().length}>
        <h3 class="org-h">{t('organize.showsMovies')}</h3>
        <Show when={!lookup()?.running} fallback={
          <>
            <div class="meter"><span style={{ '--p': `${lookup()!.total ? (lookup()!.done / lookup()!.total) * 100 : 0}%` }} /></div>
            <p class="row-sub">{t('organize.lookingUp', { n: String(Math.min(lookup()!.done + 1, lookup()!.total)), total: String(lookup()!.total) })}</p>
          </>
        }>
          <Show when={matches().length} fallback={
            <>
              <p class="row-sub">{t('organize.yearsFor', { what: what() })}</p>
              <button class="btn" type="button" disabled={asking()} onClick={async () => {
                setAsking(true);
                try { setLookup(await post<Lookup>('/api/organize/lookup')); void followLookup(); }
                catch (err) { if (!isPairing(err)) toast(t('organize.didntLookUp', { reason: said(err) }), 'err'); }
                setAsking(false);
              }}><Icon name="globe" /><span>{titles().length === 1 ? t('organize.lookUpIts') : t('organize.lookUpTheir')}</span></button>
              <p class="row-sub org-src">{t('organize.source')}</p>
            </>
          }>
            <div class="org-list org-titles">
              <For each={matches()} keyed={(m) => m.title.key}>
                {(m) => (
                  <div class="org-move">
                    <span class="tag">{m().title.series ? t('organize.show') : t('organize.movie')}</span>
                    <div class="org-pick">
                      <div class="org-to">{titleWithYears(m().title.name, m().title.years)}<Show when={m().title.series}>{' '}<span class="org-sub">{t('organize.episodes', { count: m().title.files })}</span></Show></div>
                      <label class="select"><span class="sr-only">{t('organize.nameIt')}</span>
                        <select onChange={(e) => { const v = Number(e.currentTarget.value), k = m().title.key; const next = { ...pick(), [k]: v }; setPick(next); void replan(names(lookup(), next)); }}>
                          <For each={m().found} keyed={false}>{(f, i) => <option value={i} selected={i === (pick()[m().title.key] ?? -1)}>{titleWithYears(f().name, f().years)}{f().detail ? ` · ${f().detail}` : ''}</option>}</For>
                          <option value="-1" selected={(pick()[m().title.key] ?? -1) < 0}>{m().failed ? t('organize.couldntLookUp') : m().found.length ? t('organize.leave') : t('organize.notFound')}</option>
                        </select><Icon name="down" />
                      </label>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </Show>
    );
  }
}
