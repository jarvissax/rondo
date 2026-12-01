// Spotify playlists for the Rondo's Spotify import (docs/dev/server-api.md › Spotify), read the way
// Spotify's own web player at open.spotify.com reads them: no developer app and no API key, so a
// public playlist comes whole (not the first 100 songs Spotify's embed page gives), and with the
// account's cookies (spotify-cookies.txt, set on the admin page) its private playlists and Liked
// Songs too. Only reads: nothing in the account is ever changed.
//
// How: the web player's page names its script, and that script holds a secret (for a one-time code
// the token endpoint wants) and the hashes of the queries the player sends. Both are read again when
// Spotify ships a new player (its script's address changes) or a query is refused. These are
// Spotify's private interfaces, which can change without notice: a failure is a 502 `spotify` with a
// warning in the log saying what, and the Rondo falls back to the embed page.

import { createHmac, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from "fastify";
import { request } from "undici";
import { dispatcher } from "./upstream.js";

const OPEN = "https://open.spotify.com";
const TOKEN_URL = `${OPEN}/api/token`;
const CLIENT_TOKEN_URL = "https://clienttoken.spotify.com/v1/clienttoken";
const PATHFINDER = "https://api-partner.spotify.com/pathfinder/v2/query";
// a desktop browser's: Spotify gives a phone a different page
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 24 << 20; // the player's script is about 4.6 MB
// the page is read again at most this often when a token is made (a new player shows there)
const PAGE_MS = 30 * 60_000;
// a token is made again this long before it expires
const TOKEN_MARGIN_MS = 60_000;
const ACCOUNT_MS = 10 * 60_000;
const LIBRARY_PAGE = 50;
const LIBRARY_MAX = 1000;
// Liked Songs come at most this many a page (the web player asks 50 at a time)
const LIKED_PAGE = 100;
// the same warning at most every 10 minutes (a Rondo reading a long playlist would repeat it)
const WARN_MS = 10 * 60_000;

export const PLAYLIST_ID = /^[A-Za-z0-9]{22}$/;

// --- fetching ---

export interface SpotifyResponse {
  status: number;
  text: string;
}
export type SpotifyFetch = (url: string, init: { method?: "GET" | "POST"; headers: Record<string, string>; body?: string }) => Promise<SpotifyResponse>;

export const spotifyFetch: SpotifyFetch = async (url, init) => {
  const res = await request(url, {
    method: init.method ?? "GET",
    headers: { ...init.headers, "accept-encoding": "gzip, br" },
    body: init.body,
    dispatcher,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) {
      res.body.destroy();
      throw new Error(`${new URL(url).host} sent more than ${MAX_BYTES >> 20} MB`);
    }
    chunks.push(chunk as Buffer);
  }
  let body = Buffer.concat(chunks);
  const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();
  if (encoding === "gzip") body = gunzipSync(body);
  else if (encoding === "br") body = brotliDecompressSync(body);
  else if (encoding === "deflate") body = inflateSync(body);
  return { status: res.statusCode, text: body.toString("utf8") };
};

// --- what the web player's page and script hold ---

// The page: the player's version (the client token and every query name it) and its script's address.
export function readPlayerPage(html: string): { clientVersion: string; script: string } | null {
  const config = /<script id="appServerConfig" type="text\/plain">([^<]+)<\/script>/.exec(html)?.[1];
  let clientVersion = "";
  try {
    const json: unknown = config ? JSON.parse(Buffer.from(config, "base64").toString("utf8")) : null;
    if (json && typeof json === "object" && typeof (json as { clientVersion?: unknown }).clientVersion === "string") clientVersion = (json as { clientVersion: string }).clientVersion;
  } catch {
    // a page without it: the caller gives up
  }
  const script = [...html.matchAll(/["'](https?:\/\/[^"']+\.js(?:\?[^"']*)?)["']/gi)].map((m) => m[1]!).find((u) => u.includes("/web-player."));
  return clientVersion && script ? { clientVersion, script } : null;
}

// The newest of the secrets in the player's script (each with its version; the token endpoint is
// told which one made the code).
export function readSecret(js: string): { secret: string; version: number } | null {
  let best: { secret: string; version: number } | null = null;
  for (const m of js.matchAll(/secret\s*:\s*(["'])([\s\S]*?)\1\s*,?\s*version\s*:\s*(\d+)/g)) {
    const version = Number(m[3]);
    if (m[2] && (!best || version > best.version)) best = { secret: m[2], version };
  }
  return best;
}

// The queries the player can send, by name: the hash Spotify knows each one by.
export function readQueryHashes(js: string): Map<string, string> {
  const hashes = new Map<string, string>();
  for (const m of js.matchAll(/"([^"]+)",\s*"(?:query|mutation)",\s*"([^"]+)"/g)) hashes.set(m[1]!, m[2]!);
  return hashes;
}

// The secret as the key of the one-time code: each character's code, XORed with a value that cycles
// with its place, written out in decimal digits one after another.
export function secretKey(secret: string): Buffer {
  return Buffer.from([...secret].map((c, i) => String(c.codePointAt(0)! ^ ((i % 33) + 9))).join(""), "ascii");
}

// A time-based one-time password (RFC 6238 with SHA-1, as the web player makes it).
export function totp(key: Buffer, nowMs: number, digits = 6, stepSec = 30): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(nowMs / 1000 / stepSec)));
  const d = createHmac("sha1", key).update(counter).digest();
  const at = d[d.length - 1]! & 15;
  return String((d.readUInt32BE(at) & 0x7fffffff) % 10 ** digits).padStart(digits, "0");
}

// --- the account's cookies ---

// The Cookie header from a cookies.txt (Netscape, as browser extensions export it): every
// spotify.com cookie in it, or null without the sp_dc one that signs in.
export function spotifyCookieHeader(text: string): string | null {
  const cookies = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || (line.startsWith("#") && !line.startsWith("#HttpOnly_"))) continue;
    const f = line.split("\t");
    if (f.length < 7 || !/(^|\.)spotify\.com$/i.test(f[0]!.replace(/^#HttpOnly_/, ""))) continue;
    const name = f[5]!.trim(), value = f[6]!.trim();
    if (!name || /[;\s]/.test(name) || /[;\r\n]/.test(value)) continue;
    cookies.set(name, value);
  }
  if (!cookies.get("sp_dc")) return null;
  return [...cookies].map(([n, v]) => `${n}=${v}`).join("; ");
}

export const isSpotifyCookiesFile = (text: string): boolean => spotifyCookieHeader(text) !== null;

// --- what the Rondo gets ---

export interface SpotifySong {
  title: string;
  artists: string; // "A, B"
  album: string;
  durationMs: number; // 0 unknown
  id: string; // the track's Spotify id, "" none
}
export interface PlaylistPage {
  id: string;
  name?: string;
  owner?: string;
  cover?: string;
  total: number;
  songs: SpotifySong[];
  next: number | null;
}
export interface LibraryPlaylist {
  id: string;
  name: string;
  owner: string;
  cover: string;
  total: number | null;
}
export interface SpotifyLibrary {
  liked: { total: number | null };
  playlists: LibraryPlaylist[];
}
export type SpotifyAccount = { signedIn: true; name: string; id: string } | { signedIn: false; expired?: true };

// id: not a playlist id; not_found: no such playlist, or one this account can't see; signed_out: the
// account is needed and there is none (or its cookies are signed out); spotify: Spotify's web player
// couldn't be read, or answered something this doesn't know
export type SpotifyErrorCode = "id" | "not_found" | "signed_out" | "spotify";
export class SpotifyError extends Error {
  constructor(
    readonly code: SpotifyErrorCode,
    message: string = code,
  ) {
    super(message);
  }
}
const HTTP_STATUS: Record<SpotifyErrorCode, number> = { id: 400, not_found: 404, signed_out: 403, spotify: 502 };

// --- reading Spotify's answers ---

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const count = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);

// a picture's address: the widest of its sources (they come without widths too: then the first)
export function imageOf(images: unknown): string {
  const sources = arr(obj(arr(obj(images).items)[0]).sources).map(obj);
  const best = sources.reduce<Json | null>((a, s) => (!a || (count(s.width) ?? 0) > (count(a.width) ?? 0) ? s : a), null);
  return best ? text(best.url) : "";
}

// a song from a track's data (a playlist row's itemV2.data, a Liked Songs row's track.data); null for
// anything else (an episode, a local file, a row Spotify no longer has)
export function songOf(data: unknown, uri = ""): SpotifySong | null {
  const d = obj(data);
  if (d.__typename !== undefined && d.__typename !== "Track") return null;
  const title = text(d.name).trim();
  if (!title) return null;
  const artists = arr(obj(d.artists).items)
    .map((a) => text(obj(obj(a).profile).name).trim())
    .filter(Boolean)
    .join(", ");
  const ms = count(obj(d.trackDuration).totalMilliseconds) ?? count(obj(d.duration).totalMilliseconds) ?? 0;
  const id = /^spotify:track:([A-Za-z0-9]+)$/.exec(text(d.uri) || uri)?.[1] ?? "";
  return { title, artists, album: text(obj(d.albumOfTrack).name).trim(), durationMs: ms, id };
}

const nextOf = (offset: number, rows: number, total: number) => (rows > 0 && offset + rows < total ? offset + rows : null);

// A page of a playlist from fetchPlaylist (the first: with its name, owner and picture) or
// fetchPlaylistContents (the pages after it).
export function playlistPage(id: string, data: unknown, offset: number): PlaylistPage {
  const pl = obj(obj(data).playlistV2);
  const kind = text(pl.__typename);
  if (kind === "NotFound" || /forbidden|permission|private|restricted|notallowed|unavailable/i.test(kind)) throw new SpotifyError("not_found");
  if (kind && kind !== "Playlist") throw new SpotifyError("spotify", `Spotify answered a playlist with ${kind}`);
  const content = obj(pl.content);
  if (!Array.isArray(content.items)) throw new SpotifyError("spotify", "Spotify answered a playlist without its rows");
  const songs: SpotifySong[] = [];
  for (const row of content.items) {
    const s = songOf(obj(obj(row).itemV2).data);
    if (s) songs.push(s);
  }
  const total = count(content.totalCount) ?? offset + content.items.length;
  const page: PlaylistPage = { id, total, songs, next: nextOf(offset, content.items.length, total) };
  if (offset === 0) {
    page.name = text(pl.name);
    page.owner = text(obj(obj(pl.ownerV2).data).name);
    page.cover = imageOf(pl.images);
  }
  return page;
}

// A page of the account's Liked Songs (fetchLibraryTracks). Spotify names it; the Rondo names it in
// its own language, so its name is "".
export function likedPage(data: unknown, offset: number): PlaylistPage {
  const tracks = obj(obj(obj(obj(data).me).library).tracks);
  if (!Array.isArray(tracks.items)) throw new SpotifyError("spotify", "Spotify answered Liked Songs without its rows");
  const songs: SpotifySong[] = [];
  for (const row of tracks.items) {
    const t = obj(obj(row).track);
    const s = songOf(t.data, text(t._uri));
    if (s) songs.push(s);
  }
  const total = count(tracks.totalCount) ?? offset + tracks.items.length;
  const page: PlaylistPage = { id: "liked", total, songs, next: nextOf(offset, tracks.items.length, total) };
  if (offset === 0) Object.assign(page, { name: "", owner: "", cover: "" });
  return page;
}

// A page of the account's library (libraryV3, folders flattened): its playlists, and Liked Songs'
// count when Spotify lists them (a "PseudoPlaylist").
export function libraryPage(data: unknown): { playlists: LibraryPlaylist[]; liked: number | null | undefined; rows: number; total: number } {
  const page = obj(obj(obj(data).me).libraryV3);
  if (!Array.isArray(page.items)) throw new SpotifyError("spotify", `Spotify answered the library with ${text(page.__typename) || "no rows"}`);
  const playlists: LibraryPlaylist[] = [];
  let liked: number | null | undefined;
  for (const row of page.items) {
    const item = obj(obj(row).item);
    const d = obj(item.data);
    const uri = text(item._uri) || text(d.uri);
    if (uri === "spotify:collection:tracks" || (d.__typename === "PseudoPlaylist" && /:collection$|:collection:tracks$/.test(uri))) {
      liked = count(d.count);
      continue;
    }
    const id = /^spotify:playlist:([A-Za-z0-9]+)$/.exec(uri)?.[1];
    if (!id || (d.__typename !== undefined && d.__typename !== "Playlist")) continue;
    playlists.push({
      id,
      name: text(d.name),
      owner: text(obj(obj(d.ownerV2).data).name),
      cover: imageOf(d.images),
      total: count(obj(d.content).totalCount) ?? count(d.count),
    });
  }
  return { playlists, liked, rows: page.items.length, total: count(page.totalCount) ?? page.items.length };
}

// --- the session ---

interface Player {
  script: string;
  clientVersion: string;
  secret: string;
  version: number;
  hashes: Map<string, string>;
  readAt: number;
}
interface Token {
  access: string;
  clientId: string;
  expiresAt: number;
  cookie: string | null;
}
type Kind = "guest" | "account";

export interface SpotifyDeps {
  cookiesFile: string;
  log: FastifyBaseLogger;
  fetch?: SpotifyFetch;
  now?: () => number;
}

export class Spotify {
  private player: Player | null = null;
  private reading: Promise<Player> | null = null;
  private readonly tokens = new Map<Kind, Token>();
  private readonly issuing = new Map<Kind, Promise<Token>>();
  private readonly clientTokens = new Map<string, { token: string; expiresAt: number }>();
  private readonly deviceId = randomBytes(16).toString("hex");
  private cookies: { mtimeMs: number; size: number; header: string | null } | null = null;
  private accountCache: { at: number; value: SpotifyAccount } | null = null;
  // the last account check, for the admin page
  checked: { account: SpotifyAccount; at: number } | null = null;
  private lastWarn = { msg: "", at: 0 };
  private readonly fetch: SpotifyFetch;
  private readonly now: () => number;

  constructor(private readonly deps: SpotifyDeps) {
    this.fetch = deps.fetch ?? spotifyFetch;
    this.now = deps.now ?? Date.now;
  }

  // The cookies changed (the admin page): the account's token and answers belonged to the old ones.
  forget(): void {
    this.cookies = null;
    this.tokens.delete("account");
    this.accountCache = null;
    this.checked = null;
  }

  // The Cookie header from the file, read again when it changes; null when there's none to sign in with.
  cookieHeader(): string | null {
    let st: { mtimeMs: number; size: number };
    try {
      st = statSync(this.deps.cookiesFile);
    } catch {
      if (this.cookies?.header) this.forget();
      this.cookies = { mtimeMs: 0, size: 0, header: null };
      return null;
    }
    if (this.cookies && this.cookies.mtimeMs === st.mtimeMs && this.cookies.size === st.size) return this.cookies.header;
    let header: string | null = null;
    try {
      header = spotifyCookieHeader(readFileSync(this.deps.cookiesFile, "utf8"));
    } catch {
      header = null;
    }
    this.forget();
    this.cookies = { mtimeMs: st.mtimeMs, size: st.size, header };
    return header;
  }

  hasCookies(): boolean {
    return this.cookieHeader() !== null;
  }

  // A Spotify failure as a warning, the same one at most every 10 minutes.
  warn(err: unknown): void {
    const msg = String((err as Error)?.message ?? err).slice(0, 200);
    const now = this.now();
    if (msg === this.lastWarn.msg && now - this.lastWarn.at < WARN_MS) return;
    this.lastWarn = { msg, at: now };
    this.deps.log.warn(`Spotify couldn't be read: ${msg}`);
  }

  private async get(url: string, headers: Record<string, string>, method: "GET" | "POST" = "GET", body?: string): Promise<SpotifyResponse> {
    try {
      return await this.fetch(url, { method, headers: { "user-agent": USER_AGENT, ...headers }, body });
    } catch (err) {
      throw new SpotifyError("spotify", `${new URL(url).host} didn't answer (${String((err as Error)?.message ?? err).slice(0, 80)})`);
    }
  }

  // The web player: its page read again at most every 30 minutes (or now, `force`), its script only
  // when the page names another one.
  private readPlayer(force = false): Promise<Player> {
    const p = this.player;
    if (!force && p && this.now() - p.readAt < PAGE_MS) return Promise.resolve(p);
    if (this.reading) return this.reading;
    this.reading = (async () => {
      const page = await this.get(`${OPEN}/`, { accept: "text/html", "accept-language": "en" });
      if (page.status !== 200) throw new SpotifyError("spotify", `open.spotify.com answered ${page.status}`);
      const found = readPlayerPage(page.text);
      if (!found) throw new SpotifyError("spotify", "open.spotify.com's page names no web player");
      const old = this.player;
      if (old && old.script === found.script) {
        this.player = { ...old, clientVersion: found.clientVersion, readAt: this.now() };
        return this.player;
      }
      const js = await this.get(found.script, { accept: "*/*", referer: `${OPEN}/` });
      if (js.status !== 200) throw new SpotifyError("spotify", `the web player's script answered ${js.status}`);
      const secret = readSecret(js.text);
      if (!secret) throw new SpotifyError("spotify", "no secret in the web player's script");
      const hashes = readQueryHashes(js.text);
      if (!hashes.size) throw new SpotifyError("spotify", "no queries in the web player's script");
      this.player = { script: found.script, clientVersion: found.clientVersion, ...secret, hashes, readAt: this.now() };
      // a new player: tokens made with the old one's secret still work until they expire
      this.deps.log.info({ client: found.clientVersion, secret: secret.version, queries: hashes.size }, "Spotify's web player read");
      return this.player;
    })().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  // An access token, the guest's or the account's, made again a minute before it expires.
  private token(kind: Kind): Promise<Token> {
    const cookie = kind === "account" ? this.cookieHeader() : null;
    if (kind === "account" && !cookie) return Promise.reject(new SpotifyError("signed_out"));
    const t = this.tokens.get(kind);
    if (t && t.cookie === cookie && t.expiresAt - TOKEN_MARGIN_MS > this.now()) return Promise.resolve(t);
    const pending = this.issuing.get(kind);
    if (pending) return pending;
    const p = this.issue(kind, cookie).finally(() => this.issuing.delete(kind));
    this.issuing.set(kind, p);
    return p;
  }

  private async issue(kind: Kind, cookie: string | null, again = true): Promise<Token> {
    const player = await this.readPlayer();
    const code = totp(secretKey(player.secret), this.now());
    const q = new URLSearchParams({ reason: "init", productType: "web-player", totp: code, totpServer: code, totpVer: String(player.version) });
    const res = await this.get(`${TOKEN_URL}?${q}`, {
      accept: "application/json",
      referer: `${OPEN}/`,
      origin: OPEN,
      ...(cookie ? { cookie } : {}),
    });
    if (res.status !== 200) {
      // a secret Spotify no longer takes: the page again (a newer player), once
      if (again) {
        await this.readPlayer(true);
        return this.issue(kind, cookie, false);
      }
      if (cookie && (res.status === 401 || res.status === 403)) throw this.signedOut();
      throw new SpotifyError("spotify", `the token endpoint answered ${res.status}`);
    }
    const body = parse(res.text);
    const access = text(body.accessToken), clientId = text(body.clientId), expires = count(body.accessTokenExpirationTimestampMs);
    if (!access || !clientId || !expires) throw new SpotifyError("spotify", "the token endpoint answered without a token");
    if (cookie && body.isAnonymous === true) throw this.signedOut();
    const token = { access, clientId, expiresAt: expires, cookie };
    this.tokens.set(kind, token);
    return token;
  }

  // the cookies are there, but Spotify says they're signed out
  private signedOut(): SpotifyError {
    this.accountCache = { at: this.now(), value: { signedIn: false, expired: true } };
    this.checked = { account: { signedIn: false, expired: true }, at: this.now() };
    return new SpotifyError("signed_out", "the account's cookies are signed out");
  }

  // The client token every query carries, one for each client id, kept until it expires.
  private async clientToken(clientId: string, clientVersion: string): Promise<string> {
    const kept = this.clientTokens.get(clientId);
    if (kept && kept.expiresAt > this.now()) return kept.token;
    const res = await this.get(
      CLIENT_TOKEN_URL,
      { accept: "application/json", "content-type": "application/json" },
      "POST",
      JSON.stringify({
        client_data: {
          client_version: clientVersion,
          client_id: clientId,
          js_sdk_data: { device_brand: "unknown", device_model: "unknown", os: "windows", os_version: "NT 10.0", device_id: this.deviceId, device_type: "computer" },
        },
      }),
    );
    const granted = obj(parse(res.text).granted_token);
    const token = text(granted.token);
    if (res.status !== 200 || !token) throw new SpotifyError("spotify", `the client token endpoint answered ${res.status}`);
    const seconds = count(granted.expires_after_seconds) ?? 3600;
    this.clientTokens.set(clientId, { token, expiresAt: this.now() + Math.max(60, seconds - 60) * 1000 });
    return token;
  }

  // A query by its name, with the guest's or the account's token: `data` of its answer. A query
  // Spotify doesn't know (a newer player) reads the player again and is asked once more, and so is
  // one with a token Spotify refused.
  async query(op: string, variables: Json, kind: Kind): Promise<Json> {
    for (let attempt = 0; ; attempt++) {
      const player = await this.readPlayer();
      const hash = player.hashes.get(op);
      if (!hash) {
        if (attempt === 0) {
          await this.readPlayer(true);
          continue;
        }
        throw new SpotifyError("spotify", `no ${op} query in the web player`);
      }
      const t = await this.token(kind);
      const res = await this.get(
        PATHFINDER,
        {
          authorization: `Bearer ${t.access}`,
          "client-token": await this.clientToken(t.clientId, player.clientVersion),
          "spotify-app-version": player.clientVersion,
          "app-platform": "WebPlayer",
          origin: OPEN,
          referer: `${OPEN}/`,
          "accept-language": "en",
          "content-type": "application/json;charset=UTF-8",
          accept: "application/json",
        },
        "POST",
        JSON.stringify({ variables, operationName: op, extensions: { persistedQuery: { version: 1, sha256Hash: hash } } }),
      );
      if (res.status === 401 && attempt === 0) {
        this.tokens.delete(kind);
        continue;
      }
      if (/PersistedQueryNotFound/i.test(res.status === 200 ? JSON.stringify(parse(res.text).errors ?? "") : res.text) && attempt === 0) {
        await this.readPlayer(true);
        continue;
      }
      if (res.status === 429) throw new SpotifyError("spotify", `${op}: Spotify asked to slow down (429)`);
      const body = parse(res.text);
      if (res.status !== 200 || !body.data) {
        const why = text(obj(arr(body.errors)[0]).message).slice(0, 80);
        throw new SpotifyError("spotify", `${op} answered ${res.status}${why ? `: ${why}` : ""}`);
      }
      return obj(body.data);
    }
  }

  // --- what the routes ask ---

  // A page of a playlist (`liked`: the account's Liked Songs). With the account's cookies its token
  // asks, so the account's private playlists open too; cookies Spotify says are signed out leave the
  // guest's for a public one.
  async playlist(id: string, offset: number, limit: number): Promise<PlaylistPage> {
    if (id === "liked") {
      const data = await this.query("fetchLibraryTracks", { offset, limit: Math.min(limit, LIKED_PAGE) }, "account");
      return likedPage(data, offset);
    }
    if (!PLAYLIST_ID.test(id)) throw new SpotifyError("id");
    const uri = `spotify:playlist:${id}`;
    const ask = (kind: Kind) =>
      offset === 0
        ? this.query("fetchPlaylist", { uri, offset, limit, enableWatchFeedEntrypoint: false }, kind)
        : this.query("fetchPlaylistContents", { uri, offset, limit }, kind);
    let data: Json;
    // cookies Spotify just said are signed out aren't tried again for 10 minutes
    const out = this.accountCache && !this.accountCache.value.signedIn && this.now() - this.accountCache.at < ACCOUNT_MS;
    if (this.cookieHeader() && !out) {
      try {
        data = await ask("account");
      } catch (err) {
        if (!(err instanceof SpotifyError && err.code === "signed_out")) throw err;
        data = await ask("guest");
      }
    } else {
      data = await ask("guest");
    }
    return playlistPage(id, data, offset);
  }

  // Every playlist in the account's library (up to 1000), and how many Liked Songs it has.
  async library(): Promise<SpotifyLibrary> {
    const playlists: LibraryPlaylist[] = [];
    let liked: number | null | undefined;
    for (let offset = 0; offset < LIBRARY_MAX; offset += LIBRARY_PAGE) {
      const page = libraryPage(
        await this.query(
          "libraryV3",
          {
            filters: ["Playlists"],
            order: null,
            textFilter: "",
            features: ["LIKED_SONGS"],
            limit: LIBRARY_PAGE,
            offset,
            flatten: true,
            expandedFolders: [],
            folderUri: null,
            includeFoldersWhenFlattening: false,
          },
          "account",
        ),
      );
      const seen = new Set(playlists.map((p) => p.id));
      playlists.push(...page.playlists.filter((p) => !seen.has(p.id)));
      if (page.liked !== undefined) liked = page.liked;
      if (!page.rows || offset + page.rows >= page.total) break;
    }
    // Liked Songs not among the rows (or without a count): their own query's count
    if (liked == null) {
      try {
        liked = likedPage(await this.query("fetchLibraryTracks", { offset: 0, limit: 1 }, "account"), 0).total;
      } catch {
        liked = null;
      }
    }
    return { liked: { total: liked ?? null }, playlists: playlists.slice(0, LIBRARY_MAX) };
  }

  // Who the cookies sign in as, asked at most every 10 minutes (`force`: now).
  async account(force = false): Promise<SpotifyAccount> {
    if (!this.cookieHeader()) {
      this.checked = null;
      return { signedIn: false };
    }
    const kept = this.accountCache;
    if (!force && kept && this.now() - kept.at < ACCOUNT_MS) return kept.value;
    let value: SpotifyAccount;
    try {
      const data = await this.query("profileAttributes", {}, "account");
      const profile = obj(obj(data.me).profile);
      value = { signedIn: true, name: text(profile.name), id: text(profile.username) };
    } catch (err) {
      if (!(err instanceof SpotifyError) || err.code !== "signed_out") throw err;
      value = { signedIn: false, expired: true };
    }
    this.accountCache = { at: this.now(), value };
    this.checked = { account: value, at: this.now() };
    return value;
  }
}

function parse(body: string): Json {
  try {
    return obj(JSON.parse(body));
  } catch {
    return {};
  }
}

// --- routes ---

// a whole number query value, or `fallback` when it isn't one; clamped to min..max
function whole(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(Math.max(Math.floor(n), min), max) : fallback;
}

function failed(spotify: Spotify, reply: FastifyReply, err: unknown) {
  const e = err instanceof SpotifyError ? err : new SpotifyError("spotify", String((err as Error)?.message ?? err));
  if (e.code === "spotify") spotify.warn(e);
  return reply.code(HTTP_STATUS[e.code]).send({ error: e.code });
}

export function registerSpotifyRoutes(app: FastifyInstance, spotify: Spotify): void {
  // a page of a playlist: a 22-character id, or `liked` (the account's Liked Songs)
  app.get<{ Params: { id: string }; Querystring: { offset?: unknown; limit?: unknown } }>("/spotify/playlist/:id", async (req, reply) => {
    const id = req.params.id;
    if (id !== "liked" && !PLAYLIST_ID.test(id)) return reply.code(400).send({ error: "id" });
    try {
      return await spotify.playlist(id, whole(req.query.offset, 0, 0, 1_000_000), whole(req.query.limit, 200, 1, 500));
    } catch (err) {
      return failed(spotify, reply, err);
    }
  });
  // the account's playlists, its own and followed
  app.get("/spotify/library", async (_req, reply) => {
    try {
      return await spotify.library();
    } catch (err) {
      return failed(spotify, reply, err);
    }
  });
  // who the account's cookies sign in as
  app.get("/spotify/account", async (_req, reply) => {
    try {
      return await spotify.account();
    } catch (err) {
      return failed(spotify, reply, err);
    }
  });
}
