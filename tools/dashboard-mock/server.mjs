// Mock of the Rondo dashboard API (docs/dev/dashboard-api.md) for working on the web UI without a Y1.
// Serves the dashboard as built (native/dashboard/dist: cd native/dashboard && npm run build; or use its
// npm run dev, which passes /api to this) at / and native/assets/fonts/ at /fonts/, keeps everything
// in memory, and prints the pairing code. Node 22, no dependencies.
//
//   node tools/dashboard-mock/server.mjs            port 8090, ~800 songs, something playing
//   node tools/dashboard-mock/server.mjs --empty    empty card, nothing playing, no Wi-Fi
//   node tools/dashboard-mock/server.mjs --slow     answers like a busy MT6572 (200-700 ms)
//   PORT=9000 node tools/dashboard-mock/server.mjs
//   SIGNED_IN=1 node tools/dashboard-mock/server.mjs  every visit paired (screenshots with headless Chrome)
//   node tools/dashboard-mock/server.mjs --lang es   the Rondo set to Spanish (lang/es.json, read on
//                                                    every load: edit it and reload; docs/translating.md)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pageStrings, pickLanguage } from '../lang/page.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// Rondo's version, as the real dashboard reports it (tools/set-version.sh)
const VERSION = fs.readFileSync(path.join(ROOT, 'native/core/version.h'), 'utf8').match(/kRondoVersion = "([^"]+)"/)[1];
const WEB = path.join(ROOT, 'native/dashboard/dist');
const FONTS = path.join(ROOT, 'native/assets/fonts');
const PORT = Number(process.env.PORT) || 8090;
const argv = new Set(process.argv.slice(2));
const EMPTY = argv.has('--empty');
const SLOW = argv.has('--slow');
const UPLOAD_BYTES_PER_SEC = 3_000_000; // about what the Y1's 2.4 GHz Wi-Fi manages

// ---------- deterministic fake data ----------
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(1979);
const pick = (a) => a[Math.floor(rand() * a.length)];
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

const ARTISTS = [
  'Nərgiz Əliyeva', 'Kaan Yıldız', 'Selin Aras', 'The Lantern Club', 'Mavi Deniz', 'Orhan Kılıç',
  'Paper Satellites', 'Lale Su', 'Northbound Choir', 'Elvin Qasımov', 'June Hollow', 'Rüzgar',
  'Odessa Rain', 'Tural & The Tide', 'Moss Arcade', 'Leyla Babayeva', 'Glass Harbour', 'Defne Koç',
  'Quiet Engines', 'Sabah Yolu', 'Ivory Coastline', 'Fidan Hüseynova', 'Low Orbit', 'Emre Tan',
  'Saltwater Radio', 'Aysel Məmmədova', 'Velvet Static', 'Cem Öztürk', 'Morning Bureau', 'Nilufar',
  'Copper Kites', 'Rauf Mirzə', 'Hazel & Pine', 'Beyaz Oda', 'Midnight Ferry', 'Zeynep Ak',
  'Echo Valley', 'Kamran Ağayev', 'Polar Garden', 'İpek Duman', 'Southern Lights', 'Günay',
  'Amber Room', 'Murat Aydın', 'Foxglove', 'Səbinə Rzayeva', 'Tin Palace', 'Deniz Ece',
  'Wild Atlas', 'Orkhan Novruz', 'Silver Thread', 'Kuzey', 'Second Avenue', 'Ulviyya',
];
const WORDS = [
  'Night', 'Sun', 'River', 'Glass', 'Home', 'Dream', 'Gold', 'Rain', 'Fire', 'Blue', 'Sea', 'Road',
  'Heart', 'City', 'Light', 'Winter', 'Summer', 'Echo', 'Paper', 'Silver', 'Morning', 'Shadow',
  'Garden', 'Window', 'Mountain', 'Ocean', 'Star', 'Moon', 'Wire', 'Velvet', 'Harbour', 'Signal',
  'Gecə', 'Yağış', 'Ürək', 'Deniz', 'Yol', 'Bahar', 'Rüya', 'Ayna', 'Sevda', 'Gönül', 'Işık',
];
const TITLE_SHAPES = [
  (a, b) => `${a} ${b}`, (a) => `The ${a}`, (a, b) => `${a} of ${b}`, (a, b) => `${a} and ${b}`,
  (a) => `${a}`, (a, b) => `Under the ${a} ${b}`, (a) => `${a} Again`, (a, b) => `${a}, ${b}`,
  (a) => `Last ${a}`, (a, b) => `${a} in the ${b}`, (a) => `Little ${a}`, (a) => `${a} (Live)`,
];
const title = () => pick(TITLE_SHAPES)(pick(WORDS), pick(WORDS));

const MUSIC = '/storage/sdcard0/Music';
const MOVIES = '/storage/sdcard0/Movies';
const FOLDERS = [MUSIC, MOVIES];
const AUDIO = ['flac', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'wav'];
const VIDEO = ['mp4', 'm4v', 'mkv', '3gp', 'webm'];
const ALLOWED = [...AUDIO, ...VIDEO, 'lrc'];
const clean = (s) => s.replace(/[\\/:*?"<>|]/g, '');

const NOW = Date.now();
let songs = [];
let videos = [];
if (!EMPTY) {
  for (const artist of ARTISTS) {
    const albums = int(1, 3);
    for (let a = 0; a < albums && songs.length < 820; a++) {
      const album = rand() < 0.1 ? `${artist} (Deluxe)` : title();
      const tracks = int(6, 11);
      const ext = pick(['flac', 'flac', 'mp3', 'm4a']);
      const art = rand() < 0.86;
      const modified = NOW - int(2, 900) * 86400000 - int(0, 86399) * 1000; // copied to the card together
      for (let t = 1; t <= tracks && songs.length < 820; t++) {
        const name = title();
        const durationSec = int(118, 412);
        songs.push({
          path: `${MUSIC}/${clean(artist)}/${clean(album)}/${String(t).padStart(2, '0')} ${clean(name)}.${ext}`,
          title: name, artist, album, track: t, durationSec,
          size: Math.round(durationSec * (ext === 'flac' ? 112000 : 40000)), art, modified: modified + t * 1000,
        });
      }
    }
  }
  // tracks with tags missing, like real cards have
  songs.push({ path: `${MUSIC}/voice memo 2024-03-11.m4a`, title: 'voice memo 2024-03-11', artist: '', album: '', track: 0, durationSec: 47, size: 760000, art: false, modified: NOW - 3 * 3600000 });
  songs.push({ path: `${MUSIC}/Northbound (demo).mp3`, title: 'Northbound', artist: 'Glass Harbor', album: '', track: 0, durationSec: 210, size: 8400000, art: true, modified: NOW - 26 * 3600000 });
  videos = [
    { path: `${MOVIES}/Concert at the Harbour.mp4`, title: 'Concert at the Harbour', durationSec: 5412, size: 1_240_000_000, modified: NOW - 400 * 86400000 },
    { path: `${MOVIES}/Glass Harbour - Signal (Official Video).mp4`, title: 'Glass Harbour - Signal (Official Video)', durationSec: 244, size: 61_000_000, modified: NOW - 12 * 86400000 },
    { path: `${MOVIES}/Tiny Desk - Paper Satellites.mkv`, title: 'Tiny Desk - Paper Satellites', durationSec: 1083, size: 402_000_000, modified: NOW - 75 * 86400000 },
    { path: `${MOVIES}/Road trip 2025.3gp`, title: 'Road trip 2025', durationSec: 93, size: 18_000_000, modified: NOW - 160 * 86400000 },
    { path: `${MOVIES}/Velvet Static - Live in Lisbon.webm`, title: 'Velvet Static - Live in Lisbon', durationSec: 3620, size: 690_000_000, modified: NOW - 5 * 86400000 },
    { path: `${MOVIES}/Lessons/Guitar lesson 04.m4v`, title: 'Guitar lesson 04', durationSec: 812, size: 140_000_000, modified: NOW - 30 * 86400000 },
  ];
}
// two playlists to start with, one with a song that has left the card
let playlists = EMPTY ? [] : [
  { name: 'Road trip', paths: songs.filter((_, i) => i % 37 === 0).map((s) => s.path) },
  { name: 'Late night', paths: songs.filter((_, i) => i % 53 === 5).map((s) => s.path).concat(`${MUSIC}/Old/Gone song.flac`) },
];
// a downloaded YouTube Music playlist (Playlists/YouTube Music on a real Rondo: name "YouTube Music/<title>")
if (!EMPTY) playlists.push({ name: 'YouTube Music/Chill mornings', youtube: true, ytId: 'PLmockchill', cover: '/storage/sdcard0/Playlists/YouTube Music/Chill mornings.jpg', paths: songs.filter((_, i) => i % 61 === 3).map((s) => s.path) });
function playlistJson(p) {
  const by = new Map(songs.map((s) => [s.path, s]));
  return { name: p.name, title: p.name.replace(/^YouTube Music\//, ''), ...(p.youtube ? { youtube: true, ytId: p.ytId } : {}), ...(p.cover ? { cover: p.cover } : {}),
    paths: p.paths, missing: p.paths.filter((x) => !by.has(x)).length, durationSec: p.paths.reduce((n, x) => n + (by.get(x)?.durationSec || 0), 0) };
}

// ---------- YouTube Music's podcasts (shell/podcasts.h) ----------
const podThumb = (k) => '/thumb?u=' + encodeURIComponent('https://i.ytimg.com/vi/' + k + '/hq720.jpg');
const pod = {
  shows: [
    { kind: 'podcast', id: 'MPSPPLmockLex', title: 'Lex Fridman Podcast', subtitle: 'Lex Fridman', thumb: podThumb('lex') },
    { kind: 'podcast', id: 'MPSPPLmockHub', title: 'Huberman Lab', subtitle: 'Andrew Huberman', thumb: podThumb('hub') },
  ],
  episodes: [
    ['v1X9Fqs5a14', 'GTA 6, Crime, Heists, Mafia, Gangs, Prison, Corrupt Cops, Miami & Money | Lex Fridman Podcast #505', '6d ago', '3 hr 21 min', 12074000, 'MPSPPLmockLex', 'Lex Fridman Podcast', 4520000],
    ['2hJkprFnzhY', 'Russia-Ukraine War: Putin, Zelenskyy, Drones and the Future of Warfare | Lex Fridman Podcast #504', 'Nov 11', '2 hr 53 min', 10380000, 'MPSPPLmockLex', 'Lex Fridman Podcast', 0],
    ['ZAzWPE9CItg', 'AI Crisis in Math: Navier-Stokes, Riemann Hypothesis & Complexity Theory | Lex Fridman Podcast #503', 'Oct 27', '3 hr 34 min', 12840000, 'MPSPPLmockLex', 'Lex Fridman Podcast', 0],
    ['brzkTni-nTQ', 'Access the Power of Now to Experience Life More Fully | Eckhart Tolle', '1d ago', '2 hr 6 min', 7573000, 'MPSPPLmockHub', 'Huberman Lab', 0],
    ['8YHTMsy0bT8', "Essentials: Nicotine's Effects on the Brain & Body & How to Quit Smoking or Vaping", '5d ago', '35 min', 2100000, 'MPSPPLmockHub', 'Huberman Lab', 0],
  ].map(([id, title, date, length, lengthMs, showId, show, positionMs]) => ({ kind: 'episode', id, title, date, length, status: length, lengthMs, showId, show, thumb: podThumb(id), positionMs, played: false })),
  upNext: ['ZAzWPE9CItg'],
  onCard: ['8YHTMsy0bT8'],
  speeds: {},
  playing: '',
};

// ---------- YouTube › Download (shell/downloads.cpp): one queue, one at a time, pause and resume ----------
const dl = {
  held: '',
  jobs: EMPTY ? [] : [
    { id: 'aaaaaaaaaa1', kind: 'song', title: 'Northbound', channel: 'Glass Harbor · Tides', quality: 480, state: 'running', percent: 34, stage: 'Downloading', error: '', file: '' },
    { id: 'aaaaaaaaaa2', kind: 'song', title: 'Paper Satellites', channel: 'Velvet Static', quality: 480, state: 'waiting', percent: 0, stage: '', error: '', file: '' },
    { id: 'aaaaaaaaaa3', kind: 'video', title: 'Live at the Pier', channel: 'Velvet Static', quality: 720, state: 'paused', percent: 61, stage: '', error: '', file: '' },
    { id: 'aaaaaaaaaa4', kind: 'song', title: 'Sabah Yolu', channel: 'Gecə', quality: 480, state: 'failed', percent: 0, stage: '', error: 'The stream was refused (403)', file: '' },
  ],
  playlists: EMPTY ? [] : [
    { id: 'PLmockroad', title: 'Road songs', name: 'YouTube Music/Road songs', mix: false, loading: false, total: 40, onCard: 12, going: 28 },
    { id: 'PLmockchill', title: 'Chill mornings', name: 'YouTube Music/Chill mornings', cover: '/storage/sdcard0/Playlists/YouTube Music/Chill mornings.jpg', mix: false, loading: false, total: 14, onCard: 14, going: 0 },
  ],
  songs: EMPTY ? [] : [{ file: `${MUSIC}/YouTube Music/Glass Harbor/Tides (2024)/03 - Lanterns.m4a`, id: 'bbbbbbbbbb1', title: 'Lanterns', subtitle: 'Glass Harbor · Tides' }],
  files: [],
};
setInterval(() => {  // the one running moves on
  const j = dl.jobs.find((x) => x.state === 'running');
  if (!j) { const w = dl.jobs.find((x) => x.state === 'waiting'); if (w) w.state = 'running', w.stage = 'Downloading'; return; }
  j.percent = Math.min(100, j.percent + 7);
  if (j.percent >= 100) j.state = 'done';
}, 1500);
function downloadsJson() { return { dir: '/storage/sdcard0/Videos/YouTube', ...dl }; }
let pending = []; // uploaded files, picked up by the next scan
let scanning = false;

// ---------- player ----------
const YT_QUEUE = [
  { title: 'Northbound', subtitle: 'Glass Harbor', art: '/api/thumb?u=' + encodeURIComponent('https://i.ytimg.com/vi/aaa/hq.jpg'), durationMs: 210000 },
  { title: 'Sabah Yolu', subtitle: 'Sabah Yolu · Gecə', art: '/api/thumb?u=' + encodeURIComponent('https://i.ytimg.com/vi/bbb/hq.jpg'), durationMs: 187000 },
  { title: 'Northern Wire', subtitle: 'Low Orbit', art: null, durationMs: 243000 },
];
const player = {
  queue: EMPTY ? [] : YT_QUEUE.map((x) => ({ ...x, source: 'youtube' })),
  index: 0, playing: !EMPTY, positionMs: 41000, at: Date.now(), volume: 7, maxVolume: 15,
};
function position() {
  const item = player.queue[player.index];
  if (!item) return 0;
  let p = player.positionMs + (player.playing ? Date.now() - player.at : 0);
  while (p >= item.durationMs && player.playing) { // ran off the end: next song
    p -= item.durationMs;
    player.index = (player.index + 1) % player.queue.length;
    player.positionMs = 0; player.at = Date.now() - p;
    return position();
  }
  return Math.min(p, item.durationMs);
}
function playerJson() {
  const item = player.queue[player.index];
  if (!item) return null;
  const p = position();
  return {
    title: item.title, subtitle: item.subtitle, art: item.art, source: item.source, playing: player.playing,
    positionMs: Math.round(p), durationMs: item.durationMs, volume: player.volume, maxVolume: player.maxVolume,
  };
}
function setPosition(ms) { player.positionMs = ms; player.at = Date.now(); }
const songItem = (s) => ({
  title: s.title, subtitle: [s.artist, s.album].filter(Boolean).join(' · ') || 'Library',
  art: s.art ? `/api/art?path=${encodeURIComponent(s.path)}&size=300` : null, durationMs: s.durationSec * 1000, source: 'device',
});

// ---------- settings, theme, Wi-Fi, server ----------
const langArg = process.argv.indexOf('--lang');
let settings = { videoQuality: null, brightness: 60, screenTimeoutSec: 60, lyricsOnOpen: false, wheelAcceleration: 'normal', wheelVibration: 'normal', clickSound: true,
  language: langArg > 0 ? pickLanguage(process.argv[langArg + 1] || 'en') : 'en' };

// ---------- FM radio and Bluetooth (docs/dev/dashboard-api.md) ----------
const radio = {
  headphones: !EMPTY, on: !EMPTY, frequency: 1005, muted: false, volume: 6, speaker: false, band: 'world',
  seeking: false, scanning: false,
  presets: [{ frequency: 1005, name: 'City FM' }, { frequency: 1021, name: 'Jazz 102' }, { frequency: 945, name: '' }],
  found: [886, 912, 945, 978, 1005, 1021, 1043, 1067],
};
const STATIONS = { 886: 'Classic', 912: 'News 91', 978: 'Pop Hits', 1005: 'City FM', 1021: 'Jazz 102', 1043: 'Rock 104' };
const radioRange = () => (radio.band === 'japan' ? { min: 760, max: 950 } : { min: 875, max: 1080 });
function radioJson() {
  const on = radio.on && radio.headphones;
  const station = STATIONS[radio.frequency] ?? '';
  const saved = new Set(radio.presets.map((p) => p.frequency));
  return {
    headphones: radio.headphones, on, starting: false, frequency: radio.frequency,
    name: on ? station : '', text: on && station ? `Now on ${station}` : '',
    signal: on ? (station ? 3 + (radio.frequency % 2) : 1) : 0, stereo: on && !!station,
    muted: radio.muted, volume: radio.volume, maxVolume: 13, speaker: radio.speaker,
    seeking: radio.seeking, scanning: radio.scanning, ...(radio.headphones ? {} : { error: 'headphones' }),
    band: radio.band, ...radioRange(),
    presets: radio.presets.map((p) => ({ frequency: p.frequency, name: p.name || STATIONS[p.frequency] || '' })),
    found: radio.found.filter((f) => !saved.has(f)).map((f) => ({ frequency: f, name: STATIONS[f] ?? '' })),
  };
}

const bt = {
  state: 'on', searching: false,
  mine: [{ address: '00:1A:7D:DA:71:13', name: 'Studio Headphones', kind: 'headphones', audio: true, status: 'connected' },
    { address: '00:1A:7D:DA:71:22', name: 'Kitchen Speaker', kind: 'speaker', audio: true, status: 'disconnected' }],
  others: [{ address: '00:1A:7D:DA:71:35', name: 'Running Buds', kind: 'headphones', audio: true, pairing: false }],
};
const btJson = () => ({ available: true, state: bt.state, searching: bt.searching, ...(bt.state === 'on' ? { mine: bt.mine, others: bt.others } : {}) });
const PRESETS = [
  { name: 'iPod Blue', accent: '#1c5ccc' }, { name: 'Rondo Red', accent: '#ff3b4f' }, { name: 'Mint', accent: '#11a683' },
  { name: 'Violet', accent: '#7b4fe0' }, { name: 'Amber', accent: '#e8860c' }, { name: 'Graphite', accent: '#4a4f59' },
];
// key order is the default menu order, as on the device
const LABELS = { nowPlaying: 'Now Playing', device: 'Library', videos: 'YouTube', music: 'YouTube Music', whatsapp: 'WhatsApp', radio: 'FM Radio', settings: 'Settings' };
let theme = {
  accent: '#1c5ccc', appearance: 'light', textScale: 1.4,
  menu: Object.keys(LABELS).map((id) => ({ id, visible: true })),
};
const themeJson = () => ({
  ...theme,
  menu: theme.menu.map((m) => ({ id: m.id, label: LABELS[m.id], visible: m.visible, ...(m.id === 'settings' ? { locked: true } : {}) })),
  presets: PRESETS,
});

let wifi = {
  enabled: true,
  current: EMPTY ? null : { ssid: 'Home', signal: 3, ip: '192.168.1.118' },
  saved: EMPTY ? [] : [{ id: 2, ssid: 'Home' }, { id: 5, ssid: 'Corner Café' }, { id: 7, ssid: 'Office 2.4' }],
  nearby: [
    { ssid: 'Home', signal: 3, security: 'psk' }, { ssid: 'TP-Link_4F2A', signal: 4, security: 'psk' },
    { ssid: 'Corner Café', signal: 1, security: 'open' }, { ssid: 'Fibre_57', signal: 2, security: 'psk' },
    { ssid: 'Guest', signal: 2, security: 'open' }, { ssid: 'eduroam', signal: 1, security: 'eap' },
    { ssid: 'Old Router', signal: 0, security: 'wep' },
  ],
};
let nextWifiId = 9;
const wifiJson = () => ({
  enabled: wifi.enabled, current: wifi.current, saved: wifi.saved,
  nearby: wifi.nearby.map((n) => ({ ...n, saved: wifi.saved.some((s) => s.ssid === n.ssid) })),
});

let server = { url: 'https://music.example.com', token: EMPTY ? null : 'secret' };

// ---------- pairing ----------
const sessions = new Set();
let code = '';
let wrong = 0;
function newCode() {
  code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  wrong = 0;
  console.log(`\n  Pairing code: ${code}\n`);
}

// ---------- art (generated SVG, or 404) ----------
function hash(s) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 16777619); return h >>> 0; }
function artSvg(key, wide) {
  const h = hash(key);
  const hue = h % 360, hue2 = (hue + 40 + (h >> 9) % 80) % 360;
  const w = wide ? 160 : 100, H = wide ? 90 : 100;
  const shape = (h >> 4) % 3;
  const motif = shape === 0
    ? `<circle cx="${w * 0.62}" cy="${H * 0.42}" r="${H * 0.28}" fill="hsl(${hue2} 80% 70% / .85)"/>`
    : shape === 1
      ? `<path d="M0 ${H * 0.72} Q ${w * 0.3} ${H * 0.45} ${w * 0.55} ${H * 0.66} T ${w} ${H * 0.58} V ${H} H 0 Z" fill="hsl(${hue2} 70% 30% / .9)"/>`
      : `<rect x="${w * 0.18}" y="${H * 0.18}" width="${w * 0.4}" height="${H * 0.4}" rx="4" fill="hsl(${hue2} 75% 62% / .8)" transform="rotate(${h % 30} ${w / 2} ${H / 2})"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${H}" width="${w * 3}" height="${H * 3}">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 65% 52%)"/><stop offset="1" stop-color="hsl(${(hue + 30) % 360} 60% 22%)"/></linearGradient></defs>` +
    `<rect width="${w}" height="${H}" fill="url(#g)"/>${motif}</svg>`;
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const delay = () => sleep(SLOW ? 200 + Math.random() * 500 : 30 + Math.random() * 120);

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(data);
}
const err = (res, status, error) => send(res, status, { error });

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return null; }
}

function serveFile(res, file) {
  fs.readFile(file, (e, data) => {
    if (e) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

function authed(req) {
  if (process.env.SIGNED_IN) return true;  // SIGNED_IN=1: every visit paired (screenshots with headless Chrome)
  const header = req.headers['x-rondo-session'];
  const cookie = /(?:^|;\s*)rondo_session=([^;]+)/.exec(req.headers.cookie || '')?.[1];
  return sessions.has(header) || sessions.has(cookie);
}

const insideCard = (p) => typeof p === 'string' && !p.includes('..') && FOLDERS.some((f) => p.startsWith(f + '/'));
const extOf = (p) => (p.split('.').pop() || '').toLowerCase();

function uniquePath(folder, name) {
  const taken = new Set([...songs, ...videos, ...pending].map((x) => x.path));
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
  let p = `${folder}/${name}`;
  for (let n = 2; taken.has(p); n++) p = `${folder}/${base} (${n})${ext}`;
  return p;
}

async function upload(req, res, url) {
  const name = url.searchParams.get('name');
  const folder = url.searchParams.get('folder') || MUSIC;
  const length = Number(req.headers['content-length']);
  if (!name || name.includes('/') || name.includes('..')) return err(res, 400, 'name');
  if (!FOLDERS.includes(folder) && !insideCard(folder)) return err(res, 400, 'folder');
  if (!ALLOWED.includes(extOf(name))) return err(res, 415, 'type');
  if (!Number.isFinite(length) || req.headers['transfer-encoding']) return err(res, 411, 'length');
  const free = 62_500_000_000 - [...songs, ...videos, ...pending].reduce((n, x) => n + x.size, 0);
  if (length > free) return err(res, 507, 'full');
  if (name.toLowerCase().includes('fail')) { req.resume(); return err(res, 500, 'write failed'); } // to see an error row

  // read the body at about the Y1's Wi-Fi speed, so the page shows real progress
  const started = Date.now();
  let got = 0;
  await new Promise((resolve, reject) => {
    req.on('data', (chunk) => {
      got += chunk.length;
      const due = started + (got / UPLOAD_BYTES_PER_SEC) * 1000;
      const wait = due - Date.now();
      if (wait > 5) { req.pause(); setTimeout(() => req.resume(), wait); }
    });
    req.on('end', resolve);
    req.on('error', reject);
    req.on('aborted', () => reject(new Error('aborted')));
  }).catch(() => null);
  if (got !== length) return; // client gave up
  const p = uniquePath(folder, name);
  const ext = extOf(name);
  const stem = name.replace(/\.[^.]+$/, '');
  if (AUDIO.includes(ext)) pending.push({ kind: 'song', path: p, title: stem, artist: '', album: '', track: 0, durationSec: int(150, 300), size: length, art: false, modified: Date.now() });
  else if (VIDEO.includes(ext)) pending.push({ kind: 'video', path: p, title: stem, durationSec: int(60, 900), size: length, modified: Date.now() });
  console.log(`  upload: ${p} (${(length / 1e6).toFixed(1)} MB)`);
  send(res, 200, { path: p });
}

// ---------- Organize and Fill in, simulated ----------
const org = { lookupAt: 0, movingAt: 0 };
const ORG_TITLES = [
  { key: 'silo', series: true, name: 'Silo', years: '', files: 2 },
  { key: 'the walking dead', series: true, name: 'The Walking Dead', years: '', files: 3 },
  { key: '/storage/sdcard0/Videos/Arrival.mkv', series: false, name: 'Arrival', years: '', files: 1 },
];
const ORG_FOUND = {
  silo: [{ name: 'Silo', years: '2023-', detail: 'Apple TV · English · running' }, { name: 'Silo', years: '2017', detail: 'meWATCH · English · ended' }],
  'the walking dead': [{ name: 'The Walking Dead', years: '2010-2022', detail: 'AMC+ · English · ended' }, { name: 'Fear the Walking Dead', years: '2015-2023', detail: 'AMC+ · English · ended' }],
  '/storage/sdcard0/Videos/Arrival.mkv': [{ name: 'Arrival', years: '2016', detail: '2016 science fiction film by Denis Villeneuve' }, { name: 'The Arrival', years: '1996', detail: '1996 film directed by David Twohy' }],
};
function lookupState() {
  if (!org.lookupAt) return { running: false, finished: false, done: 0, total: 0, matches: [] };
  const done = Math.min(ORG_TITLES.length, Math.floor((Date.now() - org.lookupAt) / 900));
  return { running: done < ORG_TITLES.length, finished: done >= ORG_TITLES.length, done, total: ORG_TITLES.length,
    matches: ORG_TITLES.slice(0, done).map((t) => ({ title: t, found: ORG_FOUND[t.key], pick: 0, failed: false })) };
}
function orgPlan(names) {
  const dir = (t) => { const n = names[t.key]; return n ? `${n.name}${n.years ? ` (${n.years})` : ''}` : t.name; };
  const moves = [
    { kind: 'video', from: 'Shows/Silo/Season 03/Silo S03E07.mp4', to: `Videos/Shows/${dir(ORG_TITLES[0])}/Season 03/Silo S03E07.mp4` },
    { kind: 'video', from: 'Shows/Silo/Season 03/Silo S03E08.mp4', to: `Videos/Shows/${dir(ORG_TITLES[0])}/Season 03/Silo S03E08.mp4` },
    ...[1, 2, 3].map((e) => ({ kind: 'video', from: `Videos/The.Walking.Dead.S01E0${e}.720p.mkv`, to: `Videos/Shows/${dir(ORG_TITLES[1])}/Season 01/The Walking Dead S01E0${e}.mkv` })),
    { kind: 'video', from: 'Videos/Arrival.mkv', to: `Videos/Movies/${dir(ORG_TITLES[2])}/${dir(ORG_TITLES[2])}.mkv` },
    { kind: 'song', from: 'Music/Pink Floyd - Hey You.flac', to: 'Music/Pink Floyd/The Wall (1979)/Disc 2/01 - Hey You.flac' },
  ];
  return { songs: 1, videos: 6, sidecars: 0, covers: 0, alreadyThere: 120, moves, status: orgStatus(), titles: ORG_TITLES, lookup: lookupState() };
}
function orgStatus() {
  if (!org.movingAt) return { running: false, finished: false, done: 0, total: 0, moved: 0, errors: [] };
  const done = Math.min(7, Math.floor((Date.now() - org.movingAt) / 400));
  if (done >= 7) org.movingAt = 0;
  return { running: done < 7, finished: done >= 7, done, total: 7, moved: done, errors: [] };
}
const fill = { kind: '', at: 0, canceled: false, saveSongs: 0 };
const GENRES = ['Rock', 'Turkish Pop', 'Alternative', 'Indie Rock', 'Pop', 'Electronic', 'Worldwide', 'Hard Rock'];
function fillProposals() {
  return songs.slice(0, 34).map((x, i) => ({ id: i + 1, artist: x.artist || 'Unknown', album: x.album || '', foundArtist: x.artist || 'Unknown',
    foundAlbum: x.album || x.title, source: i % 7 === 3 ? 'MusicBrainz' : 'iTunes', genre: GENRES[i % GENRES.length], year: x.album ? 0 : 2019,
    newAlbum: x.album ? '' : x.title, songs: 1 + (i % 3), tracks: x.album ? 0 : 1 }));
}
function fillState(withProposals) {
  const totals = { details: 40, lyrics: songs.length, save: fill.saveSongs || 1 };
  const speed = { details: 220, lyrics: 120, save: 60 };
  if (!fill.kind) return { kind: '', running: false, finished: false, canceled: false, done: 0, total: 0, stopped: '', proposals: null, proposed: 0, notFound: 0, failed: 0, saved: 0, found: 0, synced: 0, had: 0, instrumental: 0, beside: 0, errors: [] };
  const total = totals[fill.kind];
  let done = Math.min(total, Math.floor((Date.now() - fill.at) / speed[fill.kind]));
  if (fill.canceled && !fill.stoppedAt) fill.stoppedAt = done;
  if (fill.canceled) done = fill.stoppedAt;
  const running = done < total && !fill.canceled;
  const props = fill.kind === 'details' ? fillProposals().slice(0, Math.round((done / total) * 34)) : [];
  const saved = fill.kind === 'lyrics' ? Math.round(done * 0.7) : fill.kind === 'save' ? done : 0;
  if (!running) fill.stoppedAt = fill.stoppedAt || done;
  return { kind: fill.kind, running, finished: !running, canceled: fill.canceled, done, total, stopped: '', proposals: withProposals ? props : null, proposed: props.length,
    notFound: fill.kind === 'details' ? Math.round(done * 0.12) : fill.kind === 'lyrics' ? Math.round(done * 0.2) : 0, failed: 0, saved,
    found: saved, synced: Math.round(saved * 0.8), had: fill.kind === 'lyrics' ? Math.round(done * 0.05) : 0, instrumental: fill.kind === 'lyrics' ? Math.round(done * 0.05) : 0,
    beside: 0, errors: fill.kind === 'save' && !running ? ['Gölge.ogg: Rondo can’t save tags into .ogg files yet'] : [] };
}

async function api(req, res, url) {
  const { pathname } = url;
  const method = req.method;

  if (pathname === '/api/pair' && method === 'POST') {
    const body = await readJson(req);
    if (body?.code === code) {
      const token = crypto.randomBytes(18).toString('base64url');
      sessions.add(token);
      return send(res, 200, { session: token }, { 'Set-Cookie': `rondo_session=${token}; Path=/` });
    }
    wrong++;
    if (wrong >= 5) newCode();
    return err(res, 403, 'code');
  }
  if (!authed(req)) return err(res, 401, 'pair');

  if (pathname === '/api/photo') {  // a picture on the card: here, a playlist's cover (made up)
    const key = url.searchParams.get('path') || '';
    if (!key) return err(res, 404, 'not found');
    return send(res, 200, artSvg(key, false), { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'max-age=86400' });
  }
  if (pathname === '/api/art' || pathname === '/api/thumb') {
    const key = url.searchParams.get('path') || url.searchParams.get('u') || '';
    const song = songs.find((s) => s.path === key);
    const video = videos.find((v) => v.path === key);
    if (pathname === '/api/art' && !(song?.art || video)) return err(res, 404, 'none');
    if (pathname === '/api/thumb' && !key) return err(res, 400, 'u');
    return send(res, 200, artSvg(song ? song.album + song.artist : key, !!video), { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'max-age=86400' });
  }

  if (pathname === '/api/status' && method === 'GET') {
    const used = [...songs, ...videos].reduce((n, x) => n + x.size, 0) + 3_100_000_000;
    return send(res, 200, {
      device: { name: 'Rondo', version: VERSION, model: 'Innioasis Y1', power: true, canUpdate: true, firmware: 1 },
      battery: { level: Math.max(4, 87 - Math.floor((Date.now() - BOOT) / 120000)), charging: false },
      storage: { freeBytes: 62_500_000_000 - used, totalBytes: 62_500_000_000 },
      wifi: wifi.current ? { ssid: wifi.current.ssid, signal: wifi.current.signal, ip: wifi.current.ip } : null,
      player: playerJson(),
    });
  }

  if (pathname === '/api/player' && method === 'POST') {
    const body = await readJson(req);
    if (!body) return err(res, 400, 'json');
    if (!player.queue.length) return err(res, 409, 'nothing playing');
    const p = position();
    switch (body.action) {
      case 'toggle': setPosition(p); player.playing = !player.playing; break;
      case 'next': player.index = (player.index + 1) % player.queue.length; setPosition(0); break;
      case 'previous':
        if (p > 3000) setPosition(0);
        else { player.index = (player.index - 1 + player.queue.length) % player.queue.length; setPosition(0); }
        break;
      case 'seek': if (!Number.isFinite(body.positionMs)) return err(res, 400, 'positionMs'); setPosition(Math.max(0, Math.min(body.positionMs, player.queue[player.index].durationMs))); break;
      case 'volume': if (!Number.isFinite(body.volume)) return err(res, 400, 'volume'); player.volume = Math.max(0, Math.min(player.maxVolume, Math.round(body.volume))); break;
      default: return err(res, 400, 'action');
    }
    return send(res, 200, playerJson());
  }
  if (pathname === '/api/player/play' && method === 'POST') {
    const body = await readJson(req);
    // `queue`: a playlist's songs to play around this one
    const list = Array.isArray(body?.queue) ? body.queue.map((p) => songs.find((s) => s.path === p)).filter(Boolean) : songs;
    const i = list.findIndex((s) => s.path === body?.path);
    const v = videos.find((x) => x.path === body?.path);
    if (i < 0 && !v) return err(res, 404, 'not found');
    if (v) player.queue = [{ title: v.title, subtitle: 'Library', art: `/api/art?path=${encodeURIComponent(v.path)}&size=300`, durationMs: v.durationSec * 1000, source: 'device' }];
    else player.queue = list.map(songItem);
    player.index = v ? 0 : i; player.playing = true; setPosition(0);
    return send(res, 200, playerJson());
  }

  if (pathname === '/api/library' && method === 'GET') {
    return send(res, 200, { songs, videos, scanning, folders: FOLDERS });
  }
  if (pathname === '/api/library/upload' && method === 'PUT') return upload(req, res, url);
  if (pathname === '/api/library' && method === 'DELETE') {
    const p = url.searchParams.get('path');
    if (!insideCard(p) || !ALLOWED.includes(extOf(p))) return err(res, 403, 'path');
    const before = songs.length + videos.length;
    songs = songs.filter((s) => s.path !== p);
    videos = videos.filter((v) => v.path !== p);
    for (const pl of playlists) pl.paths = pl.paths.filter((x) => x !== p);
    if (songs.length + videos.length === before) return err(res, 404, 'not found');
    return send(res, 200, { ok: true });
  }
  // playlists: kept in memory here; .m3u8 files on the card on a real Rondo (local/Playlists.kt)
  if (pathname === '/api/playlists') {
    const name = url.searchParams.get('name') || '';
    const find = (n) => playlists.find((p) => p.name.toLowerCase() === String(n).trim().toLowerCase());
    const clean = (n) => String(n || '').replace(/[\\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    const songPaths = (b) => (Array.isArray(b?.paths) ? [...new Set(b.paths)].filter((p) => insideCard(p) && AUDIO.includes(extOf(p))) : null);
    if (method === 'GET') return send(res, 200, { playlists: playlists.map(playlistJson) });
    if (method === 'DELETE') { playlists = playlists.filter((p) => p !== find(name)); return send(res, 200, { ok: true }); }
    const body = await readJson(req);
    if (method === 'PUT' && find(name)?.youtube) return err(res, 409, 'It follows the playlist on YouTube Music: update its download instead');
    if (method === 'POST') {
      const n = clean(body?.name);
      if (!n) return err(res, 400, 'Give it a name');
      if (find(n)) return err(res, 409, `There's already a playlist called “${n}”`);
      const p = { name: n, paths: songPaths(body) || [] };
      playlists.push(p);
      return send(res, 200, playlistJson(p));
    }
    if (method === 'PUT') {
      const p = find(name);
      if (!p) return err(res, 400, 'That playlist is gone');
      if (body?.name != null) {
        const n = clean(body.name);
        if (!n) return err(res, 400, 'Give it a name');
        if (find(n) && find(n) !== p) return err(res, 409, `There's already a playlist called “${n}”`);
        p.name = n;
      }
      const paths = songPaths(body);
      if (paths) p.paths = paths;
      return send(res, 200, playlistJson(p));
    }
  }
  // YouTube Music's podcasts (shell/podcasts.h): made-up shows and episodes, the Rondo's places kept here
  if (pathname.startsWith('/api/podcasts/')) {
    const body = method === 'GET' ? {} : await readJson(req).catch(() => ({}));
    const ep = (id) => pod.episodes.find((e) => e.id === id);
    const left = (e) => Math.round((e.lengthMs - e.positionMs) / 60000) + ' min left';
    const decorate = (e) => ({ ...e, subtitle: [e.date, e.played ? 'Played' : e.positionMs ? left(e) : e.length].join(' · '), new: !e.played && !e.positionMs, playing: pod.playing === e.id, onCard: pod.onCard.includes(e.id) });
    const state = () => ({ signedIn: true, inProgress: pod.episodes.filter((e) => e.positionMs && !e.played).map(decorate), upNext: pod.upNext.map(ep).map(decorate), downloaded: pod.onCard.map(ep).map(decorate) });
    if (pathname === '/api/podcasts/state') return send(res, 200, state());
    if (pathname === '/api/podcasts/library') return send(res, 200, { later: 'Auto playlist • 1 episode', latest: 'Auto playlist • 12 episodes', shows: pod.shows, items: [] });
    if (pathname === '/api/podcasts/show') {
      const show = pod.shows.find((x) => x.id === url.searchParams.get('id')) || pod.shows[0];
      const page = url.searchParams.get('next') ? 1 : 0;
      const items = pod.episodes.filter((e) => e.showId === show.id).slice(page * 2, page * 2 + 2).map(decorate);
      return send(res, 200, { title: show.title, subtitle: show.subtitle, thumb: show.thumb, description: 'Conversations about science, technology, history, philosophy and the nature of intelligence, consciousness, love, and power.', saved: true, speed: pod.speeds[show.id] || 100, shows: [], items, ...(page ? {} : { next: 'p2' }) });
    }
    if (pathname === '/api/podcasts/list') return send(res, 200, { shows: [], items: (url.searchParams.get('which') === 'later' ? pod.episodes.slice(3, 4) : pod.episodes).map(decorate) });
    if (pathname === '/api/podcasts/search') return send(res, 200, url.searchParams.get('type') === 'podcast' ? { shows: pod.shows, items: [] } : { shows: [], items: pod.episodes.map(decorate) });
    const answer = () => send(res, 200, { player: playerJson(), episode: decorate(ep(body.id)), state: state() });
    if (pathname === '/api/podcasts/play') { pod.playing = body.id; return answer(); }
    if (pathname === '/api/podcasts/queue') { pod.upNext = pod.upNext.filter((x) => x !== body.id); if (body.next) pod.upNext.unshift(body.id); else pod.upNext.push(body.id); return answer(); }
    if (pathname === '/api/podcasts/played') { ep(body.id).played = body.played; return answer(); }
    if (pathname === '/api/podcasts/download' && method === 'POST') { if (!pod.onCard.includes(body.id)) pod.onCard.push(body.id); return answer(); }
    if (pathname === '/api/podcasts/download' && method === 'DELETE') { pod.onCard = pod.onCard.filter((x) => x !== url.searchParams.get('id')); return send(res, 200, state()); }
    if (pathname === '/api/podcasts/upnext') { pod.upNext = pod.upNext.filter((x) => x !== url.searchParams.get('id')); return send(res, 200, state()); }
    if (pathname === '/api/podcasts/later') return send(res, 200, { later: body.later });
    if (pathname === '/api/podcasts/save') return send(res, 200, { saved: body.saved });
    if (pathname === '/api/podcasts/speed') { pod.speeds[body.showId] = body.speed; return send(res, 200, { speed: body.speed }); }
    return err(res, 404, 'not found');
  }
  if (pathname === '/api/downloads' && method === 'GET') return send(res, 200, downloadsJson());
  if (pathname === '/api/downloads' && method === 'POST') {
    const body = await readJson(req);
    const v = String(body?.video || '');
    const list = (/[?&]list=([\w-]+)/.exec(v) || [])[1];
    if (body?.playlist && !list) return err(res, 400, "That isn't a playlist's link or id");
    if (list) dl.playlists.unshift({ id: list, title: 'New playlist', name: 'YouTube Music/New playlist', mix: list.startsWith('RD'), loading: true, total: 0, onCard: 0, going: 0 });
    else dl.jobs.push({ id: v.slice(-11), kind: body?.song ? 'song' : 'video', title: 'A download', channel: '', quality: body?.quality || 480, state: 'waiting', percent: 0, stage: '', error: '', file: '' });
    return send(res, 200, downloadsJson());
  }
  if (/^\/api\/downloads\/(pause|resume|retry|cancel)$/.test(pathname) && method === 'POST') {
    const body = await readJson(req), act = pathname.split('/').pop(), id = body?.id;
    for (const j of dl.jobs) {
      if (id && j.id !== id) continue;
      if (act === 'pause' && (j.state === 'waiting' || j.state === 'running')) j.state = 'paused', j.stage = '';
      else if (act === 'resume' && j.state === 'paused') j.state = 'waiting';
      else if (act === 'retry' && j.state === 'failed') j.state = 'waiting', j.error = '';
      else if (act === 'cancel' && j.state === 'failed') j.state = 'gone';  // off the list
      else if (act === 'cancel' && j.state !== 'done') j.state = 'failed', j.error = 'Cancelled';
    }
    dl.jobs = dl.jobs.filter((j) => j.state !== 'gone');
    return send(res, 200, downloadsJson());
  }
  if (pathname === '/api/downloads/playlist') {
    const id = url.searchParams.get('id');
    const p = dl.playlists.find((x) => x.id === id);
    if (!p) return err(res, 404, 'not found');
    if (method === 'DELETE') {
      dl.playlists = dl.playlists.filter((x) => x !== p);
      playlists = playlists.filter((x) => x.name !== p.name);
    }
    return send(res, 200, downloadsJson());
  }
  if (pathname === '/api/downloads' && method === 'DELETE') {
    const f = url.searchParams.get('file');
    dl.songs = dl.songs.filter((x) => x.file !== f);
    dl.files = dl.files.filter((x) => x.file !== f);
    return send(res, 200, downloadsJson());
  }
  // an update APK from the page (SoftwareUpdate.kt installs it on a real Rondo, which then restarts)
  if (pathname === '/api/update' && method === 'PUT') {
    let size = 0;
    for await (const chunk of req) size += chunk.length;
    if (size < 1000) return err(res, 400, 'That isn’t an update for Rondo');
    console.log(`  update: ${size} bytes (a real Rondo installs it and restarts)`);
    return send(res, 200, { version: '1.0.1' });
  }
  if (pathname === '/api/power' && method === 'POST') {
    const body = await readJson(req);
    if (!['shutdown', 'restart'].includes(body?.action)) return err(res, 400, 'action');
    console.log(`  power: ${body.action} (the mock keeps running)`);
    return send(res, 200, { ok: true });
  }
  if (pathname === '/api/library/rescan' && method === 'POST') {
    if (!scanning) {
      scanning = true;
      setTimeout(() => {
        for (const f of pending) (f.kind === 'video' ? videos : songs).push(Object.fromEntries(Object.entries(f).filter(([k]) => k !== 'kind')));
        pending = [];
        scanning = false;
      }, 3500);
    }
    return send(res, 200, { ok: true });
  }

  if (pathname === '/api/settings') {
    if (method === 'GET') return send(res, 200, settings);
    if (method === 'PUT') {
      const b = await readJson(req);
      if (!b) return err(res, 400, 'json');
      const next = { ...settings };
      if ('videoQuality' in b) { if (![null, 360, 480, 720].includes(b.videoQuality)) return err(res, 400, 'videoQuality'); next.videoQuality = b.videoQuality; }
      if ('brightness' in b) { if (!(b.brightness >= 10 && b.brightness <= 100)) return err(res, 400, 'brightness'); next.brightness = Math.round(b.brightness); }
      if ('screenTimeoutSec' in b) { if (![15, 30, 60, 120, 300, 600].includes(b.screenTimeoutSec)) return err(res, 400, 'screenTimeoutSec'); next.screenTimeoutSec = b.screenTimeoutSec; }
      if ('lyricsOnOpen' in b) next.lyricsOnOpen = !!b.lyricsOnOpen;
      if ('wheelAcceleration' in b) { if (!['off', 'normal', 'fast'].includes(b.wheelAcceleration)) return err(res, 400, 'wheelAcceleration'); next.wheelAcceleration = b.wheelAcceleration; }
      if ('wheelVibration' in b) { if (!['off', 'light', 'normal', 'strong'].includes(b.wheelVibration)) return err(res, 400, 'wheelVibration'); next.wheelVibration = b.wheelVibration; }
      if ('clickSound' in b) next.clickSound = !!b.clickSound;
      if ('language' in b) { if (pickLanguage(b.language) !== b.language) return err(res, 400, 'language'); next.language = b.language; }
      settings = next;
      return send(res, 200, settings);
    }
  }

  if (pathname === '/api/theme') {
    if (method === 'GET') return send(res, 200, themeJson());
    if (method === 'PUT') {
      const b = await readJson(req);
      if (!b) return err(res, 400, 'json');
      if ('accent' in b) { if (!/^#[0-9a-f]{6}$/i.test(b.accent)) return err(res, 400, 'accent'); theme.accent = b.accent.toLowerCase(); }
      if ('appearance' in b) theme.appearance = b.appearance === 'dark' ? 'dark' : 'light';
      if ('textScale' in b) theme.textScale = [1.25, 1.4, 1.55].reduce((best, s) => (Math.abs(s - b.textScale) < Math.abs(best - b.textScale) ? s : best), 1.4);
      if (Array.isArray(b.menu)) {
        const seen = b.menu.filter((m) => LABELS[m?.id]).filter((m, i, a) => a.findIndex((x) => x.id === m.id) === i);
        const menu = [...seen.map((m) => ({ id: m.id, visible: m.visible !== false })), ...Object.keys(LABELS).filter((id) => !seen.some((m) => m.id === id)).map((id) => ({ id, visible: true }))];
        theme.menu = menu.map((m) => (m.id === 'settings' ? { ...m, visible: true } : m));
      }
      console.log(`  theme: ${theme.accent} ${theme.appearance} ${theme.textScale} [${theme.menu.map((m) => (m.visible ? m.id : `(${m.id})`)).join(' ')}]`);
      return send(res, 200, themeJson());
    }
  }

  if (pathname === '/api/radio') {
    if (method === 'GET') return send(res, 200, radioJson());
    if (method === 'PUT') {
      const b = await readJson(req);
      if (!b) return err(res, 400, 'json');
      if ('on' in b) radio.on = !!b.on;
      if ('band' in b) { radio.band = b.band === 'japan' ? 'japan' : 'world'; const { min, max } = radioRange(); radio.frequency = Math.min(max, Math.max(min, radio.frequency)); }
      if ('frequency' in b) { const { min, max } = radioRange(); radio.frequency = Math.min(max, Math.max(min, Math.round(b.frequency))); }
      if ('muted' in b) radio.muted = !!b.muted;
      if ('volume' in b) radio.volume = Math.min(13, Math.max(0, Math.round(b.volume)));
      if ('speaker' in b) radio.speaker = !!b.speaker;
      return send(res, 200, radioJson());
    }
  }
  if (pathname === '/api/radio/seek' && method === 'POST') {
    const b = await readJson(req);
    const list = Object.keys(STATIONS).map(Number).sort((x, y) => x - y);
    const next = b?.up ? list.find((f) => f > radio.frequency) ?? list[0] : [...list].reverse().find((f) => f < radio.frequency) ?? list.at(-1);
    radio.seeking = true;
    setTimeout(() => { radio.frequency = next; radio.seeking = false; }, 1200);
    return send(res, 200, radioJson());
  }
  if (pathname === '/api/radio/scan' && method === 'POST') {
    radio.scanning = true;
    setTimeout(() => { radio.found = Object.keys(STATIONS).map(Number).concat([945]).sort((x, y) => x - y); radio.scanning = false; }, 6000);
    return send(res, 200, radioJson());
  }
  if (pathname === '/api/radio/presets' && method === 'PUT') {
    const b = await readJson(req);
    if (!Array.isArray(b?.presets)) return err(res, 400, 'presets');
    radio.presets = b.presets.map((p) => ({ frequency: Math.round(p.frequency), name: String(p.name ?? '').slice(0, 40) }));
    return send(res, 200, radioJson());
  }

  if (pathname === '/api/bluetooth') {
    if (method === 'GET') return send(res, 200, btJson());
    if (method === 'PUT') {
      const b = await readJson(req);
      bt.state = b?.enabled ? 'turning_on' : 'turning_off';
      setTimeout(() => { bt.state = b?.enabled ? 'on' : 'off'; }, 1500);
      return send(res, 200, btJson());
    }
  }
  if (pathname === '/api/bluetooth/search' && method === 'POST') {
    bt.searching = true;
    setTimeout(() => { bt.searching = false; }, 8000);
    return send(res, 200, btJson());
  }
  const btAction = pathname.match(/^\/api\/bluetooth\/(connect|disconnect|forget)$/);
  if (btAction && method === 'POST') {
    const b = await readJson(req);
    const mine = bt.mine.find((d) => d.address === b?.address);
    const other = bt.others.find((d) => d.address === b?.address);
    if (btAction[1] === 'forget' && mine) bt.mine = bt.mine.filter((d) => d !== mine);
    if (btAction[1] === 'disconnect' && mine) mine.status = 'disconnected';
    if (btAction[1] === 'connect') {
      const d = mine ?? (other && { ...other, status: 'connecting' });
      if (!d) return err(res, 404, 'not found');
      if (other) { bt.others = bt.others.filter((x) => x !== other); delete d.pairing; bt.mine.push(d); }
      d.status = 'connecting';
      setTimeout(() => { bt.mine.forEach((x) => { if (x !== d && x.status === 'connected') x.status = 'disconnected'; }); d.status = 'connected'; }, 2000);
    }
    return send(res, 200, btJson());
  }

  if (pathname === '/api/wifi' && method === 'GET') return send(res, 200, wifiJson());
  if (pathname === '/api/wifi/join' && method === 'POST') {
    const b = await readJson(req);
    const net = wifi.nearby.find((n) => n.ssid === b?.ssid);
    if (!net) return err(res, 404, 'not found');
    if (net.security === 'eap') return err(res, 400, 'eap not supported');
    const saved = wifi.saved.some((s) => s.ssid === net.ssid);
    const ok = net.security === 'open' || saved || (typeof b.password === 'string' && b.password.length >= 8);
    setTimeout(() => {
      if (!ok) return; // wrong password: stays where it was
      wifi.current = { ssid: net.ssid, signal: net.signal, ip: '192.168.1.' + int(20, 200) };
      if (!saved) wifi.saved.push({ id: nextWifiId++, ssid: net.ssid });
    }, 3000);
    return send(res, 200, { ok: true });
  }
  if (pathname === '/api/wifi/saved' && method === 'DELETE') {
    const id = Number(url.searchParams.get('id'));
    const net = wifi.saved.find((s) => s.id === id);
    if (!net) return err(res, 404, 'not found');
    wifi.saved = wifi.saved.filter((s) => s.id !== id);
    if (wifi.current?.ssid === net.ssid) wifi.current = null;
    return send(res, 200, { ok: true });
  }

  // the Rondo server, apart from YouTube's source (Directly, or My server once one is connected)
  const serverJson = () => ({ url: server.url || '', tokenSet: !!server.token, connected: !!(server.url && server.token),
    direct: !!server.directChosen || !server.url, directChosen: !!server.directChosen });
  if (pathname === '/api/server') {
    if (method === 'GET') return send(res, 200, serverJson());
    if (method === 'PUT') {
      const b = await readJson(req);
      if (!b) return err(res, 400, 'json');
      if ('url' in b) { if (typeof b.url !== 'string' || !/^https?:\/\/[^\s/]+/.test(b.url)) return err(res, 400, 'url'); server.url = b.url.replace(/\/+$/, ''); }
      if ('code' in b) { if (String(b.code).replace(/\D/g, '') !== '123456') return err(res, 403, 'code'); server.token = 'paired'; }
      if ('token' in b) server.token = b.token || null;
      if ('direct' in b && !('url' in b) && !('token' in b) && (b.direct || server.url)) server.directChosen = !!b.direct;
      return send(res, 200, serverJson());
    }
  }
  if (pathname === '/api/server/test' && method === 'POST') {
    await sleep(500 + Math.random() * 900);
    if (/bad|invalid|localhost/.test(server.url)) return send(res, 200, { ok: false, error: 'unreachable' });
    if (!server.token) return send(res, 200, { ok: false, error: 'unauthorized' });
    return send(res, 200, { ok: true, latencyMs: 120 + Math.floor(Math.random() * 140), ytdlp: '2026.10.29.233517', version: '3.1.0', versionNeeded: '3.1.0', versionOk: true, cookies: true });
  }

  // Organize, with the shows and movies looked up (fill_in.h on the Rondo)
  if (pathname === '/api/organize' && method === 'GET') return send(res, 200, orgPlan({}));
  if (pathname === '/api/organize/plan' && method === 'POST') return send(res, 200, orgPlan((await readJson(req))?.names || {}));
  if (pathname === '/api/organize/lookup' && method === 'GET') return send(res, 200, lookupState());
  if (pathname === '/api/organize/lookup' && method === 'POST') { org.lookupAt = Date.now(); return send(res, 200, lookupState()); }
  if (pathname === '/api/organize/status' && method === 'GET') return send(res, 200, orgStatus());
  if (pathname === '/api/organize' && method === 'POST') { await readJson(req); org.movingAt = Date.now(); return send(res, 200, orgStatus()); }
  // Fill in
  if (pathname === '/api/fill' && method === 'GET') return send(res, 200, { summary: { songs: songs.length, noGenre: 784, noYear: 7, noAlbum: 7, noTrack: 7, albums: 40, unsupported: 2 }, status: fillState(false) });
  if (pathname === '/api/fill/status' && method === 'GET') return send(res, 200, fillState(url.searchParams.get('proposals') === '1'));
  if (pathname.startsWith('/api/fill/') && method === 'POST') {
    const what = pathname.slice(10), b = await readJson(req);
    if (what === 'cancel') { fill.canceled = true; return send(res, 200, fillState(false)); }
    if (fillState(false).running) return err(res, 409, 'Rondo is busy with the last one: wait for it, or cancel it');
    if (what === 'save') fill.saveSongs = fillProposals().filter((p) => !(b?.skip || []).includes(p.id)).reduce((n, p) => n + p.songs, 0);
    Object.assign(fill, { kind: what, at: Date.now(), canceled: false, stoppedAt: 0 });
    return send(res, 200, fillState(false));
  }

  return err(res, 404, 'not found');
}

const BOOT = Date.now();
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) {
      await delay();
      return await api(req, res, url);
    }
    if (url.pathname.startsWith('/fonts/')) return serveFile(res, path.join(FONTS, path.basename(url.pathname)));
    // the page's texts (lang/*.json's "dashboard"), and the page in the Rondo's language, as the Y1 serves them
    const lm = /^\/lang\/([\w-]+)\.json$/.exec(url.pathname);
    if (lm) return send(res, 200, pageStrings('dashboard', lm[1]));
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8').replace('<html lang="en">', `<html lang="${settings.language}">`);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(html);
    }
    const rel = url.pathname === '/' ? 'index.html' : path.normalize(url.pathname).replace(/^[/\\]+/, '');
    if (rel.includes('..')) return send(res, 400, 'Bad path', { 'Content-Type': 'text/plain' });
    return serveFile(res, path.join(WEB, rel));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) err(res, 500, 'mock error');
  }
}).listen(PORT, () => {
  console.log(`Rondo dashboard mock on http://localhost:${PORT}${EMPTY ? ' (empty)' : ''}${SLOW ? ' (slow)' : ''}`);
  console.log(`  ${songs.length} songs, ${videos.length} videos. Upload a file with "fail" in its name to see an error.`);
  newCode();
});
