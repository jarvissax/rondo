// Spotify: a Spotify playlist found on YouTube Music, then downloaded to the card or made a playlist in
// the YouTube Music account (youtube/Spotify.tsx has the import)
import { t } from '../lib/i18n';
import { SpotifySection } from './youtube/Spotify';

export function Spotify() {
  return (
    <section class="view" aria-labelledby="h-spotify">
      <header class="vh"><div class="vh-text"><h1 id="h-spotify">Spotify</h1><p>{t('spotify.help')}</p></div></header>
      <SpotifySection />
    </section>
  );
}
