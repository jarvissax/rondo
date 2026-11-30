// Podcasts: shows from their feeds (as on the Rondo's main menu), then YouTube Music's. A show's page, a
// search or the charts of one part take the whole page.
import { onSettled, Show } from 'solid-js';
import { t } from '../lib/i18n';
import { RssPart, rssLoad, rssView } from './podcasts/Rss';
import { podLoad, podView, YtPart } from './podcasts/YtMusic';

export function Podcasts() {
  onSettled(() => {
    if (rssView() === 'home') void rssLoad();
    if (podView() === 'home') void podLoad();
  });
  return (
    <section class="view" aria-labelledby="h-podcasts">
      <header class="vh"><div class="vh-text"><h1 id="h-podcasts">{t('podcasts.title')}</h1><p>{t('podcasts.intro')}</p></div></header>
      <Show when={podView() === 'home'}><div><RssPart /></div></Show>
      <Show when={rssView() === 'home' && podView() === 'home'}><h2 class="gh pod-yt-head">{t('podcasts.ytHeading')}</h2></Show>
      <Show when={rssView() === 'home'}><div><YtPart /></div></Show>
    </section>
  );
}
