// Fill in: what the songs' tags leave out (the dashboard only). A song's missing genre, year, album and
// track number, looked up album by album (the iTunes Store, then MusicBrainz), shown for review and then
// saved into the files; lyrics from LRCLIB for every song without any, saved into the file. It all runs
// on the Rondo: this page can close and come back.
import { createMemo, createSignal, For, Show } from 'solid-js';
import { get, isPairing, post, reason, type ApiError } from '../../lib/api';
import { sleep } from '../../lib/format';
import { t, th } from '../../lib/i18n';
import { Icon } from '../../ui/icons';
import { Note } from '../../ui/kit';
import { Html, openSheet } from '../../ui/sheet';
import { toast } from '../../ui/toast';
import { loadLibrary } from './state';

type Summary = { noGenre: number; noYear: number; noAlbum: number; noTrack: number; albums: number; songs: number; unsupported: number };
type Status = {
  running: boolean; kind: 'details' | 'lyrics' | 'save'; finished?: boolean; proposed: number; done: number; total: number; saved: number; synced?: number;
  beside?: number; had?: number; notFound?: number; instrumental?: number; failed?: number; canceled?: boolean; stopped?: string; errors: string[];
  proposals?: Proposal[];
};
type Proposal = { id: number; artist: string; album?: string; foundAlbum: string; foundArtist: string; genre?: string; year?: number; newAlbum?: string; tracks?: number; songs: number; source: string };

const said = (e: unknown) => { const c = (e as ApiError).code; return c && c !== 'pair' ? c : reason(e); };
// the iTunes Stores of this browser's languages' regions ("en-GB" -> "gb"), the songs' own and the US one besides
const storeCountries = () => [...new Set((navigator.languages || [navigator.language]).map((l) => (l.split('-')[1] || '').toLowerCase()).filter((c) => /^[a-z]{2}$/.test(c)))];

export function openFillIn() {
  type Stage = { s: 'loading' } | { s: 'error'; why: string } | { s: 'start'; sum: Summary; st: Status } | { s: 'progress' } | { s: 'review'; st: Status } | { s: 'done'; st: Status };
  const [stage, setStage] = createSignal<Stage>({ s: 'loading' });
  const [st, setSt] = createSignal<Status | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [skip, setSkip] = createSignal<Set<number>>(new Set());
  let open = true;

  const progress = async () => {
    setStage({ s: 'progress' });
    for (;;) {
      let s: Status;
      try { s = await get<Status>('/api/fill/status'); } catch { await sleep(1500); continue; }
      if (!open) return;  // the sheet was closed: the job goes on
      setSt(s);
      if (!s.running) return s.kind === 'details' && s.proposed ? review() : done(s);
      await sleep(1000);
    }
  };
  const review = async () => {
    let s: Status;
    try { s = await get<Status>('/api/fill/status?proposals=1', { timeout: 30000 }); }
    catch (e) { if (!isPairing(e)) toast(reason(e), 'err'); return; }
    setSkip(new Set<number>());
    setStage({ s: 'review', st: s });
  };
  const done = (s: Status) => {
    setStage({ s: 'done', st: s });
    if (s.saved) setTimeout(() => void loadLibrary(), 800);  // the new genres and years
  };
  const start = async (path: string, body?: unknown) => {
    setBusy(true);
    try { await post(path, body); void progress(); }
    catch (err) { if (!isPairing(err)) toast(t('common.didntStart', { reason: said(err) }), 'err'); }
    setBusy(false);
  };

  void (async () => {
    let r: { status: Status; summary: Summary };
    try { r = await get('/api/fill', { timeout: 30000 }); }
    catch (e) { if (!isPairing(e)) setStage({ s: 'error', why: reason(e) }); return; }
    if (r.status.running) return progress();
    setStage({ s: 'start', sum: r.summary, st: r.status });
  })();

  const doneText = (s: Status): [string, string] => {
    let title: string, text: string;
    if (s.kind === 'lyrics') {
      title = s.saved ? t('fill.lyricsFor', { count: s.saved }) : t('fill.noLyrics');
      text = [s.synced ? t('fill.timed', { count: String(s.synced) }) : '', s.beside ? t('fill.beside', { count: String(s.beside) }) : '', s.had ? t('fill.had', { count: s.had }) : '',
        s.notFound ? t('fill.lrclibMissing', { count: s.notFound }) : '', s.instrumental ? t('fill.instrumental', { count: s.instrumental }) : '',
        s.failed ? t('fill.songsFailed', { count: s.failed }) : ''].filter(Boolean).join('; ');
    } else if (s.kind === 'save') {
      title = t('fill.savedInto', { count: s.saved });
      text = s.errors.length ? t('fill.saveErrors', { count: s.errors.length }) : t('fill.newDetails');
    } else {
      title = t('fill.nothingFound');
      text = [s.notFound ? t('fill.albumsNotFound', { count: s.notFound }) : '', s.failed ? t('fill.albumsFailed', { count: s.failed }) : ''].filter(Boolean).join('; ');
    }
    if (s.canceled) text = t('fill.stopped', { text });
    return [title, text + (text && !/[.:]$/.test(text) ? '.' : '')];
  };
  const titles = (): Record<string, string> => ({ details: t('fill.lookingDetails'), lyrics: t('fill.lookingLyrics'), save: t('fill.saving') });

  openSheet((close) => {
    const view = createMemo(() => stage());
    return (
      <>
        <Show when={view().s === 'loading'}><h2>{t('fill.title')}</h2><p>{t('fill.looking')}</p></Show>
        <Show when={view().s === 'error' ? (view() as { why: string }) : null}>
          {(v) => <><h2>{t('fill.title')}</h2><p>{v().why}</p><div class="sheet-actions"><button class="btn" type="button" onClick={close}>{t('common.close')}</button></div></>}
        </Show>
        <Show when={view().s === 'start' ? (view() as { sum: Summary; st: Status }) : null}>
          {(v) => {
            const m = () => v().sum, s = () => v().st;
            const waiting = () => s().kind === 'details' && s().finished && s().proposed;  // found, not saved yet
            const lacking = () => ([[t('library.noGenre'), m().noGenre], [t('library.noYear'), m().noYear], [t('fill.noAlbum'), m().noAlbum], [t('fill.noTrack'), m().noTrack]] as [string, number][]).filter((x) => x[1]);
            const minutes = () => Math.max(1, Math.round((m().albums * 3) / 60));  // about 3 s an album on the Y1
            return (
              <>
                <h2>{t('fill.title')}</h2>
                <p>{t('fill.intro')}</p>
                <section class="fill-sec">
                  <h3><Icon name="tag" /><span>{t('fill.details')}</span></h3>
                  <Show when={lacking().length} fallback={<p class="row-sub">{t('fill.complete')}</p>}>
                    <dl class="facts"><For each={lacking()}>{([k, n]) => <><dt>{k}</dt><dd>{t('common.songs', { count: n })}</dd></>}</For></dl>
                    <Show when={waiting()} fallback={
                      <>
                        <p class="row-sub">{t('fill.asked', { albums: t('common.albums', { count: m().albums }), minutes: t('common.minutes', { count: minutes() }) })}</p>
                        <button class="btn btn-primary" type="button" disabled={busy()} onClick={() => void start('/api/fill/details', { countries: storeCountries() })}><Icon name="search" /><span>{t('fill.lookUpDetails')}</span></button>
                      </>
                    }>
                      <p class="row-sub">{t('fill.foundNotSaved', { count: s().proposed })}</p>
                      <div class="fill-acts">
                        <button class="btn btn-primary" type="button" onClick={() => void review()}><Icon name="check" /><span>{t('fill.review')}</span></button>
                        <button class="btn" type="button" disabled={busy()} onClick={() => void start('/api/fill/details', { countries: storeCountries() })}><Icon name="search" /><span>{t('fill.lookUpAgain')}</span></button>
                      </div>
                    </Show>
                  </Show>
                </section>
                <section class="fill-sec">
                  <h3><Icon name="lyrics" /><span>{t('fill.lyrics')}</span></h3>
                  <p class="row-sub">{t('fill.lyricsText')}</p>
                  <button class="btn" type="button" disabled={!m().songs || busy()} onClick={() => void start('/api/fill/lyrics')}><Icon name="search" /><span>{t('fill.lookUpLyrics')}</span></button>
                </section>
                <Show when={m().unsupported}><Note class="info">{t('fill.unsupported', { count: m().unsupported })}</Note></Show>
                <div class="sheet-actions"><button class="btn" type="button" onClick={close}>{t('common.close')}</button></div>
              </>
            );
          }}
        </Show>
        <Show when={view().s === 'progress'}>
          <h2>{st() ? titles()[st()!.kind] || t('fill.working') : t('fill.working')}</h2>
          <div class="meter"><span style={{ '--p': `${st()?.total ? (st()!.done / st()!.total) * 100 : 0}%` }} /></div>
          <p>{(() => {
            const s = st();
            if (!s) return t('common.starting');
            const at = String(Math.min(s.done + 1, s.total)), total = String(s.total);
            return s.kind === 'details' ? t('fill.progressDetails', { at, total, albums: t('common.albums', { count: s.proposed }) })
              : s.kind === 'lyrics' ? (s.synced ? t('fill.progressLyricsTimed', { at, total, songs: t('common.songs', { count: s.saved }), synced: String(s.synced) }) : t('fill.progressLyrics', { at, total, songs: t('common.songs', { count: s.saved }) }))
              : t('fill.progressSave', { at, total });
          })()}</p>
          <p class="row-sub">{t('fill.runs')}</p>
          <div class="sheet-actions">
            <button class="btn" type="button" onClick={close}>{t('common.hide')}</button>
            <button class="btn" type="button" disabled={busy()} onClick={async () => { setBusy(true); try { await post('/api/fill/cancel'); } catch { /* the next status says */ } }}>{t('common.stop')}</button>
          </div>
        </Show>
        <Show when={view().s === 'review' ? (view() as { st: Status }) : null}>
          {(v) => {
            const proposals = () => v().st.proposals || [];
            const songs = () => proposals().filter((p) => !skip().has(p.id)).reduce((n, p) => n + p.songs, 0);
            const left = () => [v().st.notFound ? t('fill.albumsNotFound', { count: v().st.notFound! }) : '', v().st.failed ? t('fill.albumsFailed', { count: v().st.failed! }) : '', v().st.canceled ? t('fill.lookupStopped') : ''].filter(Boolean);
            const same = (a: string, b: string) => a.toLowerCase().replace(/ - (single|ep)$/i, '') === b.toLowerCase();
            return (
              <>
                <h2>{t('fill.foundFor', { count: proposals().length })}</h2>
                <p>{left().length ? t('fill.reviewTextLeft', { left: left().join(', ') }) : t('fill.reviewText')}</p>
                <div class="org-list fill-list" role="list">
                  <For each={proposals().slice(0, 600)} keyed={(p) => p.id}>
                    {(p) => {
                      const what = () => [p().genre ? th('fill.genre', { genre: p().genre! }) : '', p().year ? th('fill.year', { year: String(p().year) }) : '', p().newAlbum ? th('fill.album', { album: p().newAlbum! }) : '',
                        p().tracks ? t('fill.trackNumbers', { count: p().tracks! }) : ''].filter(Boolean).join(' · ');
                      const from = () => !same(p().foundAlbum, p().album || p().foundAlbum) || !p().foundArtist.toLowerCase().includes(p().artist.toLowerCase().split(/[,&]/)[0]!.trim());
                      return (
                        <label class="org-move fill-row" role="listitem">
                          <input type="checkbox" checked={!skip().has(p().id)} onChange={(e) => { const id = p().id, on = e.currentTarget.checked; setSkip((s) => { const n = new Set(s); if (on) n.delete(id); else n.add(id); return n; }); }} />
                          <div>
                            <div class="org-to">{p().artist} — {p().album || p().foundAlbum}</div>
                            <div class="org-from"><Html html={what()} /></div>
                            <div class="org-from">{t('common.songs', { count: p().songs })} · {p().source}<Show when={from()}>{' '}<span class="org-sub">{t('fill.foundAs', { album: p().foundAlbum, artist: p().foundArtist })}</span></Show></div>
                          </div>
                        </label>
                      );
                    }}
                  </For>
                  <Show when={proposals().length > 600}><div class="row-empty">{t('fill.andMoreSaved', { count: proposals().length - 600 })}</div></Show>
                </div>
                <div class="sheet-actions">
                  <button class="btn" type="button" onClick={close}>{t('fill.notNow')}</button>
                  <button class="btn btn-primary" type="button" disabled={!songs() || busy()} onClick={async () => {
                    setBusy(true);
                    try { await post('/api/fill/save', { skip: [...skip()] }); setBusy(false); void progress(); }
                    catch (err) { setBusy(false); if (!isPairing(err)) toast(t('fill.didntSave', { reason: said(err) }), 'err'); }
                  }}>{t('fill.saveInto', { count: songs() })}</button>
                </div>
              </>
            );
          }}
        </Show>
        <Show when={view().s === 'done' ? (view() as { st: Status }) : null}>
          {(v) => (
            <>
              <h2>{doneText(v().st)[0]}</h2>
              <Show when={v().st.stopped}><Note icon="alert" class="err">{v().st.stopped}.</Note></Show>
              <p>{doneText(v().st)[1]}</p>
              <Show when={v().st.errors.length}><div class="org-list"><For each={v().st.errors.slice(0, 100)}>{(x) => <div class="org-move"><div class="org-from">{x}</div></div>}</For></div></Show>
              <div class="sheet-actions"><button class="btn btn-primary" type="button" onClick={close}>{t('common.done')}</button></div>
            </>
          )}
        </Show>
      </>
    );
  }, () => { open = false; });
}
