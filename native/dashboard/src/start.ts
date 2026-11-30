// The app's own first steps: before it shows, the theme's accent (the page's color); once it shows,
// the address's page and a look for a newer Rondo
import { get } from './lib/api';
import { setTheme } from './lib/cache';
import { applyAccent } from './lib/color';
import { beforeApp, whenBooted } from './lib/state';
import { checkForUpdate } from './lib/update';
import { readHash } from './shell/App';

export function start() {
  readHash();
  window.addEventListener('hashchange', readHash);
  beforeApp(async () => {
    try {
      const th = await get('/api/theme');
      setTheme(th);
      applyAccent(th.accent);
    } catch { /* the Theme page shows the error */ }
  });
  whenBooted(() => void checkForUpdate());
}
