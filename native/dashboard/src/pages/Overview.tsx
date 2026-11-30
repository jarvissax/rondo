// Overview: what plays now (seek, volume, controls, the sleep timer, an audiobook's speed and bookmark)
// and the device (battery, storage, Wi-Fi, YouTube, Rondo's version and power, a newer Rondo)
import { createEffect, createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import { post, api, isPairing, reason } from '../lib/api';
import { bookSpeeds } from '../lib/cache';
import { artColor, darker } from '../lib/color';
import { fmtBytes, fmtTime, remainMs } from '../lib/format';
import { html, L, t, th } from '../lib/i18n';
import { bookLen, bookPos, playerAction } from '../lib/player';
import { poll, pollSoon, position, setPlayer, status, type Player } from '../lib/state';
import { installNewest, isNewer, needsFirmware, newest, sendUpdate, UPDATER_GUIDE } from '../lib/update';
import { ART_RETRY_MS, withTry } from '../ui/art';
import { Battery, BrandTile, Icon, MarkGlyph, Signal } from '../ui/icons';
import { confirmSheet, Html } from '../ui/sheet';
import { toast } from '../ui/toast';

export const speedText = (v: number) => `${(v / 100).toLocaleString(L.code, { maximumFractionDigits: 2 })}×`;
const fill = (value: number, min: number, max: number) => `${max > min ? ((value - min) / (max - min)) * 100 : 0}%`;

export function Overview() {
  onSettled(() => pollSoon());
  return (
    <section class="view" aria-labelledby="h-overview">
      <header class="vh"><h1 id="h-overview">{t('nav.overview')}</h1></header>
      <NowPlaying />
      <h2 class="gh">{t('overview.device')}</h2>
      <DeviceRows />
    </section>
  );
}

function NowPlaying() {
  const p = createMemo(() => status()?.player ?? null);
  // the cover, and the card's colors from it (as the Rondo's Now Playing)
  const [art, setArt] = createSignal<{ src: string; c: string } | null>(null);
  const artUrl = createMemo(() => p()?.art || '');  // a memo: the same address doesn't ask again
  createEffect(() => artUrl(), (url) => {
    if (!url) { setArt(null); return; }
    let live = true, tries = 0;
    const probe = new Image();
    probe.onload = () => { if (live) setArt({ src: probe.src, c: artColor(probe) || '#3a3f4a' }); };
    probe.onerror = () => {
      if (!live) return;
      if (++tries > ART_RETRY_MS.length) return setArt(null);
      setTimeout(() => { if (live) probe.src = withTry(url, tries); }, ART_RETRY_MS[tries - 1]);
    };
    probe.src = url;
    return () => { live = false; };
  });
  const c1 = () => art()?.c ?? '#3a3f4a';

  // the position: the player's, unless the slider is held
  const [seekAt, setSeekAt] = createSignal<number | null>(null);  // 0-1000 while dragging
  const shown = createMemo(() => {
    const pl = p();
    if (!pl) return { pos: 0, dur: 0, v: 0 };
    const dur = bookLen(pl), held = seekAt();
    const pos = held != null ? (held / 1000) * dur : bookPos(pl, position());
    return { pos, dur, v: held ?? (dur ? Math.round((pos / dur) * 1000) : 0) };
  });
  const seek = async (v: number) => {
    const pl = p();
    if (!pl) return setSeekAt(null);
    const pos = pl.book ? Math.round(pl.book.chapterStartMs + (v / 1000) * (pl.book.chapterEndMs - pl.book.chapterStartMs)) : Math.round((v / 1000) * pl.durationMs);
    setPlayer({ ...pl, positionMs: pos });
    await playerAction('seek', { positionMs: pos });
    setSeekAt(null);
  };

  // the volume: the player's, unless it is being dragged or was just sent (1.5 s)
  const [volDrag, setVolDrag] = createSignal<number | null>(null);
  let volTimer = 0, volHold = 0;
  const [heldVol, setHeldVol] = createSignal<number | null>(null);
  const vol = () => volDrag() ?? heldVol() ?? p()?.volume ?? 0;
  const sendVolume = async (v: number) => {
    volHold = Date.now() + 1500;
    setHeldVol(v);
    setTimeout(() => { if (Date.now() >= volHold) setHeldVol(null); }, 1600);
    try { const res = await post<Player>('/api/player', { action: 'volume', volume: v }); setPlayer(res); }
    catch (e) { if (!isPairing(e)) toast(t('overview.couldntVolume', { reason: reason(e) }), 'err'); }
  };

  return (
    <article class={['np', { 'is-empty': !p(), 'has-extras': !!p() }]} aria-label={t('overview.nowPlaying')}
      style={{ '--np1': c1(), '--np2': darker(c1(), 0.45) }}>
      <div class="np-field" aria-hidden="true" />
      <div class="np-art">
        <svg class="i np-art-glyph"><use href={p()?.book ? '#i-book' : '#i-note'} /></svg>
        <Show when={art()}>{(a) => <img alt="" src={a().src} />}</Show>
      </div>
      <div class="np-info">
        <p class="np-src">
          <Show when={p()}>
            {(pl) => (
              <Show when={pl().book} fallback={pl().source === 'youtube' ? <><Icon name="play" /><span>YouTube</span></> : <><Icon name="folder" /><span>{t('common.library')}</span></>}>
                {(bk) => (
                  <>
                    <Icon name="book" /><span>{t('books.audiobook')}</span>
                    <Show when={bk().speed !== 100}><span class="np-speed">{speedText(bk().speed)}</span></Show>
                  </>
                )}
              </Show>
            )}
          </Show>
        </p>
        <h2 class="np-title">{p() ? p()!.title || t('common.untitled') : t('overview.nothingPlaying')}</h2>
        <p class="np-sub">
          {(() => {
            const pl = p();
            if (!pl) return t('overview.empty');
            const bk = pl.book;
            return bk ? [bk.author, bk.chapters ? bk.chapterTitle : '', bk.leftText].filter(Boolean).join(' · ') : pl.subtitle || '';
          })()}
        </p>
        <a class="btn np-empty-btn" href="#library">{t('overview.openLibrary')}</a>
      </div>
      <div class="np-progress">
        <input type="range" class="seek" min="0" max="1000" step="1" aria-label={t('overview.position')}
          value={shown().v} style={{ '--p': fill(shown().v, 0, 1000) }}
          aria-valuetext={t('common.nOfTotal', { n: fmtTime(shown().pos), total: fmtTime(shown().dur) })}
          onInput={(e) => setSeekAt(+e.currentTarget.value)}
          onChange={(e) => void seek(+e.currentTarget.value)} />
        <div class="np-times">
          <span>{fmtTime(shown().pos)}</span>
          <span>{shown().dur ? `−${fmtTime(remainMs(shown().dur, shown().pos))}` : ''}</span>
        </div>
      </div>
      <div class="np-controls">
        <button class="ctl" type="button" aria-label={t('overview.previous')} onClick={() => void playerAction('previous')}><Icon name="prev" /></button>
        <button class={['ctl', 'ctl-main', { 'is-paused': !p()?.playing }]} type="button" aria-label={p()?.playing ? t('common.pause') : t('common.play')}
          onClick={() => void playerAction('toggle')}><Icon name={p()?.playing ? 'pause' : 'play'} /></button>
        <button class="ctl" type="button" aria-label={t('overview.next')} onClick={() => void playerAction('next')}><Icon name="next" /></button>
      </div>
      <div class="np-extras" hidden={!p()}>
        <Show when={p()}>{(pl) => <Extras player={pl()} />}</Show>
      </div>
      <div class="np-volume">
        <Icon name="volume" />
        <input type="range" class="vol" min="0" max={p()?.maxVolume || 15} step="1" aria-label={t('overview.volume')}
          value={vol()} style={{ '--p': fill(vol(), 0, p()?.maxVolume || 15) }}
          onInput={(e) => {
            const v = +e.currentTarget.value;
            setVolDrag(v);
            clearTimeout(volTimer);
            volTimer = window.setTimeout(() => void sendVolume(v), 160);
          }}
          onChange={() => setVolDrag(null)} />
        <output>{vol()}</output>
      </div>
    </article>
  );
}

// the sleep timer; an audiobook's speed, bookmark and the music it interrupted
function Extras(props: { player: Player }) {
  const sleepNow = () => (props.player.sleep ? (props.player.sleep.mode === 'minutes' ? 'running' : 'end') : 'off');
  const sleepOpts = () => {
    const pl = props.player;
    const opts: [string, string][] = [['off', t('sleep.off')], ['15', t('sleep.minutes', { count: 15 })], ['30', t('sleep.minutes', { count: 30 })], ['45', t('sleep.minutes', { count: 45 })], ['60', t('sleep.minutes', { count: 60 })], ['end', pl.endName || t('sleep.end')]];
    if (sleepNow() === 'running') opts.unshift(['running', t('sleep.left', { time: pl.sleep?.label ?? '' })]);
    return opts;
  };
  const speeds = () => bookSpeeds() ?? [75, 100, 125, 150, 175, 200, 250, 300].map((v) => ({ value: v, text: speedText(v) }));
  const failed = (e: unknown) => { if (!isPairing(e)) toast(t('books.couldntDo', { reason: reason(e) }), 'err'); };

  return (
    <>
      <Show when={props.player.book}>
        {(bk) => (
          <label class="select">
            <select aria-label={t('books.speed')} onChange={async (e) => {
              const sel = e.currentTarget;
              try { await api('PUT', '/api/books/speed', { key: bk().key, speed: +sel.value }); void poll(); } catch (err) { failed(err); }
              sel.blur();
            }}>
              <For each={speeds()} keyed={(o) => o.value}>{(o) => <option value={o().value} selected={o().value === bk().speed}>{t('books.speedIs', { speed: o().text })}</option>}</For>
            </select>
            <Icon name="down" />
          </label>
        )}
      </Show>
      <label class="select">
        <select aria-label={t('sleep.title')} onChange={async (e) => {
          const sel = e.currentTarget, v = sel.value;
          if (v === 'running') return;
          try {
            setPlayer(await api<Player>('PUT', '/api/sleep', v === 'off' || v === 'end' ? { mode: v } : { mode: 'minutes', minutes: +v }));
            toast(v === 'off' ? t('sleep.stopped') : t('sleep.set'));
          } catch (err) { failed(err); }
          sel.blur();
        }}>
          <For each={sleepOpts()} keyed={(o) => o[0]}>{(o) => <option value={o()[0]} selected={o()[0] === sleepNow()}>{o()[0] === 'off' ? t('sleep.label', { state: o()[1] }) : o()[1]}</option>}</For>
        </select>
        <Icon name="down" />
      </label>
      <Show when={props.player.book}>
        {(bk) => (
          <>
            <button class="btn btn-sm" type="button" onClick={async () => {
              try { await post('/api/books/bookmark', {}); toast(t('books.bookmarkAdded')); } catch (err) { failed(err); }
            }}><Icon name="bookmark" /><span>{t('books.addBookmark')}</span></button>
            <Show when={bk().musicWaits}>
              <button class="btn btn-sm" type="button" onClick={async () => {
                try { setPlayer(await post<Player>('/api/books/music')); } catch (err) { failed(err); }
              }}><Icon name="note" /><span>{t('books.backToMusic')}</span></button>
            </Show>
          </>
        )}
      </Show>
    </>
  );
}

function DeviceRows() {
  let file!: HTMLInputElement;
  const [installing, setInstalling] = createSignal<string | null>(null);
  const install = async () => {
    try { await installNewest(setInstalling); }
    catch (e) { setInstalling(null); toast(t('update.couldnt', { reason: (e as Error).message || '' }), 'err'); }
  };
  const power = async (action: 'restart' | 'shutdown') => {
    const off = action === 'shutdown';
    const ok = await confirmSheet({
      title: off ? t('power.shutDownTitle') : t('power.restartTitle'),
      text: off ? t('power.shutDownText') : t('power.restartText'),
      action: off ? t('power.shutDown') : t('power.restart'),
    });
    if (!ok) return;
    try { await post('/api/power', { action }); toast(off ? t('power.shuttingDown') : t('power.restarting')); }
    catch (e) { if (!isPairing(e)) toast(t('power.couldnt', { reason: reason(e) }), 'err'); }
  };

  return (
    <div class="group">
      <Show when={status()}>
        {(st) => {
          const b = () => st().battery || {}, s = () => st().storage || {}, d = () => st().device || {}, ab = () => st().about || {};
          const level = () => b().level ?? 0;
          const used = () => (s().totalBytes || 0) - (s().freeBytes || 0);
          const pct = () => (s().totalBytes ? (used() / s().totalBytes!) * 100 : 0);
          return (
            <>
              <div class="row">
                <span class={['tile', level() <= 15 && !b().charging ? 't-low' : 't-battery']}>
                  {b().charging ? <Icon name="bolt" /> : <Battery level={level()} colored={false} />}
                </span>
                <div class="row-main">
                  <div class="row-title">{t('overview.battery')}</div>
                  <Show when={b().charging || level() <= 15}><div class="row-sub">{b().charging ? t('overview.charging') : t('overview.low')}</div></Show>
                </div>
                <div class="row-value strong">{level()}%</div>
              </div>
              <div class="row">
                <span class="tile t-storage"><Icon name="folder" /></span>
                <div class="row-main">
                  <div class="row-title">{t('overview.storage')}</div>
                  <div class={['meter', { full: 100 - pct() < 3, low: 100 - pct() >= 3 && 100 - pct() < 10 }]} role="img" aria-label={t('overview.usedPct', { percent: Math.round(pct()) })}>
                    <span style={{ '--p': `${pct().toFixed(1)}%` }} />
                  </div>
                  <div class="row-sub">{t('overview.usedOf', { used: fmtBytes(used()), total: fmtBytes(s().totalBytes) })}</div>
                </div>
                <div class="row-value strong">{t('overview.free', { size: fmtBytes(s().freeBytes) })}</div>
              </div>
              <div class="row">
                <span class="tile t-wifi"><Icon name="wifi" /></span>
                <div class="row-main">
                  <div class="row-title">{st().wifi ? st().wifi!.ssid : 'Wi-Fi'}</div>
                  <div class="row-sub">{st().wifi ? `Wi-Fi · ${st().wifi!.ip || ''}` : t('common.notConnected')}{ab().mac ? ` · MAC ${ab().mac}` : ''}</div>
                </div>
                <Show when={st().wifi}>{(w) => <span class="row-value" aria-label={t('common.signal', { signal: w().signal ?? 0 })}><Signal level={w().signal ?? 0} /></span>}</Show>
              </div>
              <div class="row">
                <BrandTile brand="video" />
                <div class="row-main">
                  <div class="row-title">YouTube</div>
                  <div class="row-sub">{ab().connectTo || ''}{ab().timeZone ? ` · ${t('overview.timeZone', { zone: ab().timeZone! })}` : ''}</div>
                </div>
              </div>
              <div class="row">
                <span class="tile t-rondo"><MarkGlyph /></span>
                <div class="row-main">
                  <div class="row-title">{d().name || 'Rondo'} {d().version || ''}</div>
                  <div class="row-sub">
                    {d().model || 'Innioasis Y1'}
                    <Show when={d().canUpdate}> · <button class="link" type="button" onClick={() => file.click()}>{t('update.fromFile')}</button></Show>
                  </div>
                </div>
                <Show when={d().power}>
                  <div class="bt-actions">
                    <button class="btn btn-sm" type="button" onClick={() => void power('restart')}>{t('power.restart')}</button>
                    <button class="btn btn-sm btn-red-text" type="button" onClick={() => void power('shutdown')}><Icon name="power" /><span>{t('power.shutDown')}</span></button>
                  </div>
                </Show>
              </div>
              <Show when={newest() && isNewer(newest()!.version, d().version) ? newest() : null}>
                {(n) => (
                  <div class="row update-row">
                    <span class="tile t-rondo"><Icon name="upload" /></span>
                    <div class="row-main">
                      <div class="row-title">{t('update.isOut', { version: n().version })}</div>
                      <div class="row-sub">
                        <Show when={needsFirmware()} fallback={t('update.youHave', { version: d().version || '' })}>
                          <Html html={th('update.needsFirmware', { link: html(`<a href="${UPDATER_GUIDE}" target="_blank" rel="noopener">Innioasis Updater CE</a>`) })} />
                        </Show>{' '}
                        <a href={n().url} target="_blank" rel="noopener">{t('update.whatsNew')}</a>
                      </div>
                    </div>
                    <Show when={d().canUpdate && !needsFirmware()}>
                      <button class="btn btn-sm btn-primary" type="button" disabled={!!installing()} onClick={() => void install()}>{installing() ?? t('update.install')}</button>
                    </Show>
                  </div>
                )}
              </Show>
            </>
          );
        }}
      </Show>
      <input type="file" hidden accept=".apk,.rondo,application/vnd.android.package-archive" ref={(el) => { file = el; }}
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (f) sendUpdate(f).catch((err: Error) => toast(t('update.couldnt', { reason: err.message }), 'err'));
        }} />
    </div>
  );
}
