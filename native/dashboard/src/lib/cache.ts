// What several pages share and keep while the page is open (the old page's S): shown at once when a
// page opens again, asked again where the page says so, forgotten when the browser pairs again
import { createSignal } from 'solid-js';
import { api, get, isPairing, reason } from './api';
import { t } from './i18n';
import { resource } from './resource';
import { onPairAgain } from './state';
import { toast } from '../ui/toast';

// Library › Audiobooks' speeds (the player's speed menu uses them too)
export const [bookSpeeds, setBookSpeeds] = createSignal<{ value: number; text: string }[] | null>(null);
// the theme (GET /api/theme): its accent colors the page
export const [theme, setTheme] = createSignal<any>(null);

// the Rondo's settings (General, and YouTube's video quality)
export type Settings = Record<string, any> & { language?: string; subChoices?: any };
export const settings = resource(() => get<Settings>('/api/settings'));
onPairAgain(settings.clear);
// a setting saved on the Rondo: shown at once, then its answer (the settings as they are now);
// quiet: no "Saved" toast (a slider while it moves)
export async function saveSetting(key: string, value: unknown, quiet = false) {
  const before = settings.data();
  if (before && key !== 'subReset') settings.set({ ...before, [key]: value });
  try {
    settings.set(await api<Settings>('PUT', '/api/settings', { [key]: value }));
    if (!quiet) toast(t('common.savedOnRondo'));
  } catch (e) {
    if (isPairing(e)) return;
    toast(t('common.notSaved', { reason: reason(e) }), 'err');
    if (before) settings.set(before);
  }
}

// the Rondo server connected, and where YouTube comes from (the Server and YouTube pages)
export type Server = { url?: string; tokenSet?: boolean; direct?: boolean };
export const server = resource(() => get<Server>('/api/server'));
onPairAgain(server.clear);
// a plain-http address (a server at home reached by IP) is fine on your own Wi-Fi only
export const insecure = (url: string | undefined) => /^http:\/\//i.test(url || '');
