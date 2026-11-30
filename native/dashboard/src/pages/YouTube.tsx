// YouTube: where YouTube and YouTube Music come from (directly, or through the Rondo server), the
// account, playback, From Spotify and Downloads
import { onSettled, Show } from 'solid-js';
import { api, isPairing, reason } from '../lib/api';
import { saveSetting, server, settings, type Server as Srv } from '../lib/cache';
import { esc } from '../lib/format';
import { html, t, th } from '../lib/i18n';
import { BrandTile } from '../ui/icons';
import { aria, Loaded, Seg } from '../ui/kit';
import { Html } from '../ui/sheet';
import { toast } from '../ui/toast';
import { Account, loadYtAccount } from './youtube/Account';
import { DownloadsSection } from './youtube/Downloads';
import { SpotifySection } from './youtube/Spotify';
import { SetRow } from './Settings';

export function YouTube() {
  onSettled(() => {
    void server.load();
    void loadYtAccount();
    if (!settings.data()) void settings.load();
  });
  return (
    <section class="view" aria-labelledby="h-youtube">
      <header class="vh"><div class="vh-text"><h1 id="h-youtube">YouTube</h1><p>{t('youtube.intro')}</p></div></header>
      <div>
        <Loaded of={server} error={(why) => t('settings.couldntLoad', { reason: why })}>
          {(s) => (
            <>
              <Source s={s()} />
              <Account />
              <h2 class="gh">{t('youtube.playback')}</h2>
              <Show when={settings.data()}>
                {(st) => (
                  <div class="group">
                    <SetRow wide tile="quality" glyph="diamond" title={t('youtube.quality')} sub={t('youtube.qualitySub')}>
                      <div class="row-control">
                        <Seg<number | null> key="videoQuality" label={t('youtube.quality')} value={st().videoQuality ?? null}
                          options={[[null, t('youtube.qualityAuto')], [720, '720p'], [480, '480p'], [360, '360p']]} onChange={(v) => void saveSetting('videoQuality', v)} />
                      </div>
                    </SetRow>
                  </div>
                )}
              </Show>
            </>
          )}
        </Loaded>
      </div>
      <SpotifySection />
      <DownloadsSection />
    </section>
  );
}

function Source(props: { s: Srv }) {
  const pick = async (direct: boolean) => {
    if (!!props.s.direct === direct) return;
    try {
      server.set(await api<Srv>('PUT', '/api/server', { direct }));
      void loadYtAccount();
      toast(t('common.savedOnRondo'));
    } catch (e) { if (!isPairing(e)) toast(t('common.notSaved', { reason: reason(e) }), 'err'); }
  };
  return (
    <div class="group">
      <div class="row row-wide set-row">
        <BrandTile brand="video" />
        <div class="row-main">
          <div class="row-title">{t('youtube.connectTo')}</div>
          <div class="row-sub">
            <Show when={props.s.direct} fallback={t('youtube.viaServer')}>
              <Show when={props.s.url} fallback={<Html html={th('youtube.directNoServer', { link: html(`<a class="link" href="#server">${esc(t('nav.server'))}</a>`) })} />}>{t('youtube.direct')}</Show>
            </Show>
          </div>
        </div>
        <div class="row-control">
          <div class="seg seg-wide" role="radiogroup" aria-label={t('youtube.connectTo')}>
            <button type="button" role="radio" aria-checked={aria(!!props.s.direct)} onClick={() => void pick(true)}>{t('youtube.directly')}</button>
            <Show when={props.s.url}><button type="button" role="radio" aria-checked={aria(!props.s.direct)} onClick={() => void pick(false)}>{t('youtube.myServer')}</button></Show>
          </div>
        </div>
      </div>
    </div>
  );
}
