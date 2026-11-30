// A newer Rondo: asked by this browser of the update page's site (latest.json names the newest release
// and the firmware it needs, the same answer the Rondo and the update page get), and installed by
// sending its bundle to the Rondo (PUT /api/update), which installs it over itself and restarts with
// everything kept. A release that needs a newer firmware installs only with Innioasis Updater CE.
import { createSignal } from 'solid-js';
import { t, th } from './i18n';
import { session, status } from './state';
import { openSheet, Html } from '../ui/sheet';

export const UPDATE_SITE = 'https://jarvissax.github.io/rondo/';
export const UPDATER_GUIDE = 'https://github.com/jarvissax/rondo/blob/main/docs/install.md#updating-rondo';

export const [newest, setNewest] = createSignal<{ version: string; firmware: number; url: string } | null>(null);

export async function checkForUpdate() {
  try {
    const r = await fetch(UPDATE_SITE + 'latest.json', { cache: 'no-store' });
    if (!r.ok) return;
    const j = await r.json();
    if (!j.version) return;
    setNewest({ version: String(j.version), firmware: Number(j.firmware) || 1, url: j.notes || 'https://github.com/jarvissax/rondo/releases' });
  } catch { /* offline */ }
}

// "1.0.10" is newer than "1.0.9" (the server's updates.ts compares the same way)
export function isNewer(latest: string | undefined, current: string | undefined): boolean {
  if (!latest || !current) return false;
  const a = latest.split(/[.-]/), b = current.split(/[.-]/);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = Number(a[i] ?? 0), y = Number(b[i] ?? 0);
    if (Number.isNaN(x) || Number.isNaN(y)) return latest !== current;
    if (x !== y) return x > y;
  }
  return false;
}
export const needsFirmware = () => { const n = newest(); return !!n && n.firmware > (status()?.device?.firmware ?? 1); };

// the newest release's bundle, from the update page's site, to the Rondo; progress(words) says how far
export async function installNewest(progress: (words: string) => void): Promise<void> {
  progress(t('update.downloading'));
  const info = await (await fetch(UPDATE_SITE + 'latest.json', { cache: 'no-store' })).json();
  const n = newest();
  if (n && info.version !== n.version) throw new Error(t('update.pageBehind', { version: String(info.version) }));
  if ((Number(info.firmware) || 1) > (status()?.device?.firmware ?? 1)) throw new Error(t('update.needsUpdater', { version: String(info.version) }));
  const res = await fetch(UPDATE_SITE + (info.file || 'rondo.apk'), { cache: 'no-store' });
  if (!res.ok) throw new Error(t('update.downloadFailed', { status: String(res.status) }));
  await sendUpdate(await res.blob(), progress);
}

// a bundle (or a 1.0.x APK) to the Rondo, with its upload's percent
export function sendUpdate(blob: Blob, progress?: (words: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', '/api/update');
    const s = session();
    if (s) xhr.setRequestHeader('X-Rondo-Session', s);
    const name = (blob as File).name || '';
    xhr.setRequestHeader('Content-Type', /\.rondo$/.test(name) || (status()?.device?.firmware ?? 1) >= 2 ? 'application/octet-stream' : 'application/vnd.android.package-archive');
    xhr.upload.onprogress = (e) => { if (progress && e.lengthComputable) progress(t('update.sending', { percent: Math.round((e.loaded / e.total) * 100) })); };
    xhr.onload = () => {
      let data: { error?: string; version?: string } | null = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* empty */ }
      if (xhr.status !== 200) return reject(new Error(data?.error || t('update.answered', { status: String(xhr.status) })));
      progress?.(t('update.installing'));
      openSheet((close) => (
        <>
          <h2>{t('update.installingTitle', { version: data?.version || '' })}</h2>
          <p><Html html={th('update.installingText')} /></p>
          <div class="sheet-actions"><button class="btn btn-primary" type="button" data-autofocus onClick={close}>{t('common.ok')}</button></div>
        </>
      ));
      resolve();
    };
    xhr.onerror = () => reject(new Error(t('common.rondoNoAnswer')));
    xhr.send(blob);
  });
}
