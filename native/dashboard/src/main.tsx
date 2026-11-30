// Rondo dashboard: the page the Y1 serves while Settings › Dashboard is open, talking to its API
// (docs/dev/dashboard-api.md). The Y1 is slow, so: few requests, art loaded lazily and a few at a
// time, the status polled only while the tab shows.
import { render } from '@solidjs/web';
import { createSignal } from 'solid-js';
import './styles/app.css';
import { loadLang } from './lib/i18n';
import { boot, setScreen } from './lib/state';
import { App } from './shell/App';
import { Offline } from './shell/screens';
import { start } from './start';

const root = document.getElementById('root')!;
const splashGone = () => document.getElementById('splash')?.remove();

// the language first (the page's words); while the Rondo can't be reached, the offline screen in English
const [retry, setRetry] = createSignal<(() => void) | null>(null);
let offline = null as (() => void) | null;
async function main() {  // not top-level await: the build targets ES2020
  await loadLang(() => new Promise<void>((resolve) => {
    splashGone();
    if (!offline) offline = render(() => <Offline retry={() => retry()?.()} />, root);
    setRetry(() => resolve);
    setScreen('offline');
  }));
  offline?.();
  start();
  render(() => <App retry={() => void boot()} />, root);
  // the splash stays until the first answer decides between pairing, offline and the app
  void boot().finally(splashGone);
}
void main();
