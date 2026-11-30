// Everything the user browses: youtubei.js only (stream URLs come from yt-dlp, never from here).
// Every item is reduced to the fields the app renders; thumbnails go through /thumb so the Y1
// never contacts Google.

import { readFile, stat } from "node:fs/promises";
import type { FastifyInstance, FastifyReply } from "fastify";
import sharp from "sharp";
import { request } from "undici";
import { ClientType, Innertube } from "youtubei.js";
import type { Config } from "./config.js";
import type { LyricLine } from "./lyrics.js";
import { type Chunk, type Page, Pager } from "./paging.js";
import { DEFAULT_THUMB_PX, isThumbHost, sizedThumbUrl, thumbPx } from "./thumb.js";
import { currentLang, langFetch, say, withLang } from "./lang.js";
import { TtlCache } from "./ttl.js";
import { type TvAccount, type TvItem, tvChunk, tvItems, tvShorts } from "./tv.js";
import { dispatcher } from "./upstream.js";
import {
  EPISODE_TYPE,
  type Episode,
  type EpisodeInfo,
  PODCAST_PAGE,
  SEARCH_PARAMS,
  SHOW_ID,
  type Show,
  type ShowPage,
  chunkOf,
  episodeActions,
  episodeInfo,
  episodeList,
  episodeListMore,
  libraryPodcasts,
  libraryToken,
  podcastSearch,
  showMore,
  showPage,
} from "./podcasts.js";

export interface Item {
  kind: "song" | "video" | "album" | "artist" | "playlist" | "podcast" | "episode";
  id: string;
  title: string;
  subtitle: string;
  durationSec?: number;
  thumb?: string;
  /** A video: how much of it the account has watched, as YouTube's red bar shows (percent, 1–100) */
  watched?: number;
}

export interface Section {
  title: string;
  items: Item[];
}

// a playlist or album page
export interface Collection {
  title: string;
  subtitle: string;
  thumb?: string;
  items: Item[];
}

const MUSIC_TYPES = new Set(["song", "video", "album", "artist", "playlist"]);

// a home page gathers YouTube Music pages (~3 shelves each) until it has this many sections
const HOME_SECTIONS = 6;
const SECTION_ITEMS = 20;
// a list page gathers YouTube pages until it has this many items (a page of shorts reduces to few)
const PAGE_ITEMS = 10;
// lists that are not paged (album, up next)
const LIST_ITEMS = 100;
const CACHE_TTL_MS = 120_000;
const STALE_MS = 15 * 60_000;
// /thumb asks Google for twice the output size and downscales it (lanczos3): sharper than Google's
// own resize, and full-resolution color for the 4:4:4 JPEG
const THUMB_OVERSAMPLE = 2;
// YouTube Music's Android app gets lyrics with line timings. youtubei.js 18.3 ships ANDROID_MUSIC
// 5.34.51, which YouTube answers with 400 (and 6.x with no lyrics), so the lyrics session claims a
// newer app version (checked 2026-10-31: 7.21.50 and 8.40.54 both work).
const ANDROID_MUSIC_VERSION = "7.21.50";
// a timed line ending this long before the next one starts is followed by a pause
const LYRIC_GAP_MS = 1000;

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const PLAYLIST_ID = /^[A-Za-z0-9_-]{2,80}$/;
const ALBUM_ID = /^MPRE[A-Za-z0-9_-]{4,60}$/;
const ARTIST_ID = /^UC[A-Za-z0-9_-]{22}$/;

export const isVideoId = (id: unknown): id is string => typeof id === "string" && VIDEO_ID.test(id);

// browse ids of playlists carry a "VL" prefix; /music/playlist/:id takes the plain playlist id
export const playlistId = (id: string): string => (id.startsWith("VL") && id.length > 3 ? id.slice(2) : id);

// automatic radios ("RDAMVM…", "RD<videoId>") only exist as a watch queue; the curated
// "RDCLAK5uy_…" playlists are browseable like any other playlist
const isMix = (id: string): boolean => id.startsWith("RD") && !id.startsWith("RDCLAK");

// Netscape cookies.txt (as exported from a browser) -> Cookie header for youtube.com
export function cookiesToHeader(text: string, nowSec = Date.now() / 1000): string {
  const pairs: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.startsWith("#HttpOnly_") ? raw.slice("#HttpOnly_".length) : raw;
    if (!line || line.startsWith("#")) continue;
    const f = line.split("\t");
    if (f.length < 7) continue;
    const [domain, , , , expiry, name, value] = f as [string, string, string, string, string, string, string];
    if (!/(^|\.)youtube\.com$/.test(domain)) continue;
    const exp = Number(expiry);
    if (exp > 0 && exp < nowSec) continue;
    pairs.push(`${name}=${value}`);
  }
  return pairs.join("; ");
}

// only links /thumb will serve, so the app never gets a thumbnail that answers 400
export function thumbLink(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const abs = url.startsWith("//") ? `https:${url}` : url;
  try {
    if (!isThumbHost(new URL(abs))) return undefined;
  } catch {
    return undefined;
  }
  return `/thumb?u=${encodeURIComponent(abs)}`;
}

// youtubei.js node shapes, only the parts read here (they vary by renderer type)
type Node = Record<string, any>;

// youtubei.js Text renders an empty value as "N/A"; read .text so empty stays empty
const text = (v: any): string => (typeof v === "string" ? (v === "N/A" ? "" : v) : typeof v?.text === "string" ? v.text : "");

// "Album • 2013" -> "Album · 2013", the separator the app uses everywhere
const bullets = (s: string): string => s.replace(/\s*•\s*/g, " · ").trim();

const join = (parts: unknown[]): string => parts.filter((p) => typeof p === "string" && p).join(" · ");

// the largest thumbnail; /thumb sizes it for the screen (and asks Google's image server for more
// pixels when the URL carries a size token)
export function pickThumb(thumbs: any): string | undefined {
  const list: Array<{ url: string; width?: number }> = Array.isArray(thumbs) ? thumbs : (thumbs?.contents ?? []);
  let best: { url: string; width?: number } | undefined;
  for (const t of list) if (typeof t?.url === "string" && (!best || (t.width ?? 0) > (best.width ?? 0))) best = t;
  return best?.url;
}

// list items carry a MusicThumbnail (.contents), cards a bare array, older nodes .thumbnails
const nodeThumb = (n: Node | undefined): string | undefined =>
  thumbLink(pickThumb(n?.thumbnail?.contents ?? n?.thumbnails ?? n?.thumbnail));

const seconds = (d: any): number | undefined => {
  const s = typeof d === "number" ? d : d?.seconds;
  return typeof s === "number" && s > 0 ? s : undefined;
};

// artists on songs, authors on videos, a single author on album/playlist results
function people(n: Node): string {
  const list: Node[] = n.artists?.length ? n.artists : n.authors?.length ? n.authors : n.author ? [n.author] : [];
  return list.map((a) => text(a?.name ?? a)).filter(Boolean).join(", ");
}

function uniqueById(items: Array<Item | undefined>): Item[] {
  const seen = new Set<string>();
  return items.filter((i): i is Item => !!i && !seen.has(i.id) && !!seen.add(i.id));
}

// what a watch link plays, by YouTube Music's own mark (any language): ATV a song, the rest videos
const musicVideoType = (n: Node): string | undefined =>
  n.endpoint?.payload?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType;

export function musicItem(n: Node): Item | undefined {
  let kind = n.item_type === "non_music_track" ? "song" : n.item_type;
  // a card youtubei.js tells by its first word ("Song"), which is another word in another language
  if (n.type === "MusicTwoRowItem" && (kind === "song" || kind === "video") && musicVideoType(n))
    kind = musicVideoType(n) === "MUSIC_VIDEO_TYPE_ATV" ? "song" : "video";
  const rawId = n.id ?? n.endpoint?.payload?.videoId ?? n.endpoint?.payload?.browseId;
  if (!MUSIC_TYPES.has(kind) || typeof rawId !== "string" || !rawId) return undefined;
  const id = kind === "playlist" ? playlistId(rawId) : rawId;
  const by = people(n);
  const sub = bullets(text(n.subtitle));
  const parts =
    kind === "song" || kind === "video" ? [by || sub, n.album?.name] : kind === "album" && by ? [by, n.year] : [by || sub];
  return {
    kind,
    id,
    title: text(n.title) || text(n.name),
    subtitle: join(parts),
    durationSec: seconds(n.duration),
    thumb: nodeThumb(n),
  };
}

// a row of the YouTube Music queue (up next, radio, mix)
export function panelItem(raw: Node): Item | undefined {
  const n: Node | undefined = raw.primary ?? raw; // PlaylistPanelVideoWrapper wraps the real row
  const id = n?.video_id ?? n?.endpoint?.payload?.videoId;
  if (!n || !isVideoId(id)) return undefined;
  return {
    kind: "song",
    id,
    title: text(n.title),
    subtitle: join([people({ artists: n.artists }) || text(n.author), n.album?.name]),
    durationSec: seconds(n.duration),
    thumb: nodeThumb(n),
  };
}

// a playable row of a playlist/album: always a song to the app, whatever YouTube calls it
export function trackItem(n: Node, fallbackThumb?: string): Item | undefined {
  const item = n.type === "PlaylistPanelVideo" || n.primary ? panelItem(n) : musicItem(n);
  if (!item || (item.kind !== "song" && item.kind !== "video") || !isVideoId(item.id)) return undefined;
  return { ...item, kind: "song", thumb: item.thumb ?? fallbackThumb };
}

// YouTube's red bar under a video's picture (the account's progress), as a percent; undefined none
export function watchedPercent(n: Node): number | undefined {
  const bars: unknown[] = [];
  for (const o of n?.content_image?.overlays ?? []) if (o?.type === "ThumbnailBottomOverlayView") bars.push(o.progress_bar?.start_percent);
  for (const o of n?.thumbnail_overlays ?? []) if (o?.type === "ThumbnailOverlayResumePlayback") bars.push(o.percent_duration_watched);
  for (const v of bars) {
    const pct = typeof v === "string" ? Number(v) : v;
    if (typeof pct === "number" && Number.isFinite(pct) && pct > 0) return Math.min(100, Math.round(pct));
  }
  return undefined;
}

export function videoItem(n: Node): Item | undefined {
  const id = n.video_id ?? n.id;
  if (typeof id !== "string") return undefined;
  const watched = watchedPercent(n);
  return {
    kind: "video",
    id,
    title: text(n.title),
    subtitle: join([n.author?.name, text(n.short_view_count) || text(n.view_count)]),
    durationSec: seconds(n.duration),
    thumb: thumbLink(pickThumb(n.thumbnails)),
    ...(watched ? { watched } : {}),
  };
}

// LockupView: the view model YouTube now uses for home, subscriptions, history and related
export function lockupItem(n: Node): Item | undefined {
  if (n.content_type !== "VIDEO" || !isVideoId(n.content_id)) return undefined;
  const durationSec = seconds(n.duration);
  if (!durationSec) return undefined; // live streams, premieres and promos carry no duration badge
  const parts: string[] = (n.metadata?.metadata?.metadata_rows ?? [])
    .flatMap((row: Node) => row?.metadata_parts ?? [])
    .map((p: Node) => text(p?.text))
    .filter(Boolean);
  const image = n.content_image?.image ?? n.content_image?.primary_thumbnail?.image;
  const watched = watchedPercent(n);
  return {
    kind: "video",
    id: n.content_id,
    title: text(n.metadata?.title),
    // channel, views; related videos give a bare "1.6B"
    subtitle: join(parts.slice(0, 2).map((p, i) => (i === 1 && /^\d[\d.,]*\s?[KMB]?$/.test(p) ? say("feed.views", { views: p }) : p))),
    durationSec,
    thumb: thumbLink(pickThumb(image)),
    ...(watched ? { watched } : {}),
  };
}

// a playable regular video from a YouTube feed; shorts, ads, live and upcoming are dropped
export function feedVideo(n: Node): Item | undefined {
  if (n?.type === "LockupView") return lockupItem(n);
  if (n?.type !== "Video" && n?.type !== "CompactVideo" && n?.type !== "GridVideo") return undefined;
  if (n.is_live || n.is_upcoming) return undefined;
  const item = videoItem(n);
  return item && isVideoId(item.id) && item.durationSec ? item : undefined;
}

// A home shelf's show or episode (podcasts.ts's kinds), for a Rondo that asks for them (?podcasts=1).
// youtubei.js reads a show's card as a video (its first word isn't "Song"); this goes by the page
// type and the musicVideoType instead.
export function podcastNode(n: Node): Item | undefined {
  if (n?.type !== "MusicTwoRowItem" && n?.type !== "MusicResponsiveListItem" && n?.type !== "MusicMultiRowListItem") return undefined;
  const payload = (n.endpoint ?? n.on_tap)?.payload;
  const page = payload?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType;
  const title = text(n.title) || text(n.name);
  if (!title) return undefined;
  if (page === PODCAST_PAGE && typeof payload.browseId === "string" && SHOW_ID.test(payload.browseId))
    return { kind: "podcast", id: payload.browseId, title, subtitle: bullets(text(n.subtitle)).split(" · ").pop() ?? "", thumb: nodeThumb(n) };
  if (payload?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType === EPISODE_TYPE && isVideoId(payload.videoId))
    return { kind: "episode", id: payload.videoId, title, subtitle: bullets(text(n.subtitle)), thumb: nodeThumb(n) };
  return undefined;
}

// a card whose id isn't what its kind plays (a show's card read as a video): left out, not broken
const playable = (i: Item | undefined): Item | undefined => (i && (i.kind === "song" || i.kind === "video") && !isVideoId(i.id) ? undefined : i);

export function shelfSection(s: Node, maxItems = SECTION_ITEMS, podcasts = false): Section | undefined {
  const items = uniqueById((s.contents ?? []).map((n: Node) => (podcasts ? podcastNode(n) : undefined) ?? playable(musicItem(n)))).slice(0, maxItems);
  if (!items.length) return undefined;
  return { title: text(s.header?.title) || text(s.title), items };
}

// MusicResponsiveHeader (album, playlist), MusicDetailHeader (older), MusicImmersiveHeader /
// MusicVisualHeader (artist); own playlists wrap theirs in MusicEditablePlaylistDetailHeader
// who made an album or playlist, from its page header
function headerBy(h: Node | undefined): string {
  const hh: Node | undefined = h?.type === "MusicEditablePlaylistDetailHeader" ? h.header : h;
  return text(hh?.strapline_text_one) || text(hh?.author?.name);
}

export function headerInfo(h: Node | undefined): { title: string; subtitle: string; thumb?: string } {
  const hh: Node | undefined = h?.type === "MusicEditablePlaylistDetailHeader" ? h.header : h;
  const by = headerBy(h);
  const parts = text(hh?.second_subtitle)
    .split("•")
    .map((s) => s.trim())
    .filter(Boolean);
  // English's words; in another language the count, a number before the length ("49 canciones • 3 horas")
  const count =
    parts.find((s) => /\b(songs?|tracks?|episodes?|videos?)\b/.test(s)) ??
    (currentLang() === "en" ? undefined : [parts.length > 1 ? parts[parts.length - 2] : parts[0]].find((s) => s && /^\d/.test(s)));
  return {
    title: text(hh?.title),
    subtitle: join([by, bullets(text(hh?.subtitle)), count]),
    thumb: nodeThumb(hh),
  };
}

// What a download names and tags a song by (GET /music/song/:id; direct mode's music::song() too):
// its queue row (PlaylistPanelVideo: artists, album and its id, often a year) and its album's page
// (the album's artist, its year and cover, and where the song is in it: by id, else by title, as a
// song found as its video has another id than its album's track).
export type SongInfo = {
  id: string;
  title: string;
  artist: string;
  albumArtist: string;
  album: string;
  albumId: string;
  year: string;
  track: number;
  tracks: number;
  cover: string;
  durationSec: number;
};
const plainTitle = (t: string) => t.toLowerCase().replace(/[([][^)\]]*[)\]]/g, "").replace(/[^\p{L}\p{N}]/gu, "");
export function songInfo(videoId: string, row: Node | undefined, album?: Node): SongInfo | undefined {
  const n: Node | undefined = row?.type === "PlaylistPanelVideoWrapper" ? row.primary : row;
  const title = text(n?.title);
  if (!n || !title) return undefined;
  const artists = (n.artists ?? []).map((a: Node) => a.name).filter(Boolean);
  let year = /^\d{4}$/.test(n.album?.year ?? "") ? n.album.year : "";
  let albumName: string = n.album?.name ?? "";
  let albumArtist = "", cover = thumbLink(pickThumb(n.thumbnail)) ?? "", track = 0, tracks = 0;
  if (album) {
    const info = headerInfo(album.header);
    albumArtist = headerBy(album.header);
    if (info.title) albumName = info.title;
    const y = /(?:^|\D)(\d{4})(?:\D|$)/.exec(bullets(text((album.header?.type === "MusicEditablePlaylistDetailHeader" ? album.header.header : album.header)?.subtitle)));
    if (y) year = y[1];
    if (info.thumb) cover = info.thumb;
    const rows = (album.contents ?? []).map((r: Node) => trackItem(r)).filter((i: Item | undefined): i is Item => !!i);
    tracks = rows.length;
    const byId = rows.findIndex((i: Item) => i.id === videoId);
    const byTitle = rows.findIndex((i: Item) => plainTitle(i.title) === plainTitle(title));
    track = byId >= 0 ? byId + 1 : byTitle >= 0 ? byTitle + 1 : tracks === 1 ? 1 : 0;
  }
  return {
    id: videoId,
    title,
    artist: artists.length ? artists.join(", ") : text(n.author) || text(n.short_byline_text),
    albumArtist,
    album: albumName,
    albumId: n.album?.id ?? "",
    year,
    track,
    tracks,
    cover,
    durationSec: n.duration?.seconds ?? 0,
  };
}

// An album's rows leave the artist out (it's the album's) and the album too, so its songs had no
// subtitle on Now Playing and in Up next; they get "Artist · Album" like songs anywhere else. Rows
// that name their own artists (features) keep them.
export function fillAlbumRows(items: Item[], artist: string, album: string): Item[] {
  const subtitle = join([artist, album]);
  return subtitle ? items.map((i) => (i.subtitle ? i : { ...i, subtitle })) : items;
}

// headerless pages (album playlists "OLAK5uy_…", mixes) get a header from their first rows
function derivedHeader(nodes: Node[], items: Item[], fallbackTitle: string): { title: string; subtitle: string; thumb?: string } {
  const albums = new Set(nodes.map((n) => n.album?.name).filter(Boolean));
  const first = nodes[0];
  const names = nodes.slice(0, 10).flatMap((n) => people(n.primary ?? n).split(", "));
  const artists = [...new Set(names.filter(Boolean))].slice(0, 3);
  return {
    title: albums.size === 1 ? String([...albums][0]) : fallbackTitle,
    subtitle: join([artists.join(", "), items.length ? say("feed.songCount", { count: items.length }) : undefined]),
    thumb: first ? nodeThumb(first.primary ?? first) : undefined,
  };
}

// Pages of a list. Each youtubei.js response is reduced to a Chunk; Pager turns chunks into pages
// with `next` tokens. Continuation pages go through the same reducers as first pages.

// Feed (home, subscriptions, history, search) and the YouTube Music HomeFeed, Search and Playlist
// all page with has_continuation / getContinuation()
function continued<T>(src: any, chunk: (page: any) => Chunk<T>): (() => Promise<Chunk<T>>) | undefined {
  return src?.has_continuation ? async () => chunk(await src.getContinuation()) : undefined;
}

// Feed.videos lists every video node of a response, first page or continuation
export const feedChunk = (feed: any): Chunk<Item> => ({ items: (feed.videos ?? []).map(feedVideo), more: continued(feed, feedChunk) });

// history comes in day sections; the shorts sit in ReelShelf rows, which feedVideo skips
export const historyChunk = (feed: any): Chunk<Item> => ({
  items: (feed.sections ?? []).flatMap((s: Node) => s.contents ?? []).map(feedVideo),
  more: continued(feed, historyChunk),
});

// a first search page holds shelves (MusicShelf, ItemSection); a continuation one MusicShelfContinuation
export const musicSearchChunk = (res: any): Chunk<Item> => {
  const shelves: Node[] = Array.isArray(res?.contents) ? res.contents : res?.contents ? [res.contents] : [];
  return { items: shelves.flatMap((s) => s?.contents ?? []).map(musicItem), more: continued(res, musicSearchChunk) };
};

const searchVideo = (n: Node): Item | undefined => {
  const item = videoItem(n);
  return item && isVideoId(item.id) ? item : undefined;
};

export const videoSearchChunk = (res: any): Chunk<Item> => ({ items: (res.videos ?? []).map(searchVideo), more: continued(res, videoSearchChunk) });

// A short from a search or home shelf (ShortsLockupView, or an older ReelItem), or from the Shorts
// "watch next" chain, which names only the video and its first frame: no title until /video/short/:id.
export function shortItem(n: Node): Item | undefined {
  let item: Item | undefined;
  if (n?.type === "ShortsLockupView") {
    const id = n.on_tap_endpoint?.payload?.videoId;
    item = { kind: "video", id, title: text(n.overlay_metadata?.primary_text), subtitle: text(n.overlay_metadata?.secondary_text), thumb: thumbLink(pickThumb(n.thumbnail)) ?? firstFrame(id) };
  } else if (n?.type === "ReelItem") {
    item = { kind: "video", id: n.id, title: text(n.title), subtitle: text(n.views), thumb: thumbLink(pickThumb(n.thumbnails)) };
  } else if (n?.payload?.videoId) {
    item = { kind: "video", id: n.payload.videoId, title: "", subtitle: "", thumb: thumbLink(pickThumb(n.payload.thumbnail?.thumbnails)) };
  }
  return item && isVideoId(item.id) ? item : undefined;
}

// a short's first frame, full size and upright: what the Rondo shows while the short loads
const firstFrame = (id: unknown): string | undefined => (isVideoId(id) ? thumbLink(`https://i.ytimg.com/vi/${id}/frame0.jpg`) : undefined);

// the shorts anywhere in a parsed response (search puts them in shelves inside sections)
export function findShorts(n: unknown, depth = 0, out: Node[] = []): Node[] {
  if (!n || typeof n !== "object" || depth > 8) return out;
  if (Array.isArray(n)) {
    for (const x of n) findShorts(x, depth + 1, out);
    return out;
  }
  const node = n as Node;
  if (node.type === "ShortsLockupView" || node.type === "ReelItem") out.push(node);
  else for (const key of ["contents", "items", "content", "results"]) findShorts(node[key], depth + 1, out);
  return out;
}

// the Shorts chain: each response names the next few shorts and how to get more
export const sequenceChunk = (info: any): Chunk<Item> => ({
  items: (info.watch_next_feed ?? []).map(shortItem),
  more: info.wn_has_continuation ? async () => sequenceChunk(await info.getWatchNextContinuation()) : undefined,
});

// a page of the chain from each seed in turn, then the last seed's chain on and on
export function chainFrom(yt: { getShortsVideoInfo(id: string): Promise<unknown> }, seeds: Item[], i: number): (() => Promise<Chunk<Item>>) | undefined {
  const seed = seeds[i];
  if (!seed) return undefined;
  return async () => {
    const chunk = sequenceChunk(await yt.getShortsVideoInfo(seed.id));
    return { items: chunk.items, more: i + 1 < seeds.length ? chainFrom(yt, seeds, i + 1) : chunk.more };
  };
}

// English as YouTube writes it (2.3B); another language as it writes numbers (2300 M)
const compact = (n: number): string =>
  currentLang() !== "en" ? new Intl.NumberFormat(currentLang(), { notation: "compact", maximumFractionDigits: 1 }).format(n) : n >= 1e9 ? `${(n / 1e9).toFixed(1).replace(/\.0$/, "")}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);

export const homeChunk = (page: any, podcasts = false): Chunk<Section> => ({
  items: (page.sections ?? []).map((s: Node) => shelfSection(s, SECTION_ITEMS, podcasts)),
  more: continued(page, (p) => homeChunk(p, podcasts)),
});

const playlistRows = (page: any): Node[] => (page.items ?? page.contents ?? []).filter((n: Node) => n?.type === "MusicResponsiveListItem");

export const playlistChunk = (page: any): Chunk<Item> => ({ items: playlistRows(page).map((n) => trackItem(n)), more: continued(page, playlistChunk) });

// TV pages (tv.ts) in the app's shape; songs when they come from a YouTube Music list
export const tvItem = (t: TvItem, kind: Item["kind"] = t.kind): Item => ({
  kind,
  id: t.id,
  title: t.title,
  subtitle: t.subtitle,
  ...(t.durationSec ? { durationSec: t.durationSec } : {}),
  ...(thumbLink(t.thumbUrl) ? { thumb: thumbLink(t.thumbUrl) } : {}),
  ...(t.watched ? { watched: t.watched } : {}),
});

const asItems = (c: Chunk<TvItem>, kind?: Item["kind"]): Chunk<Item> => ({
  items: c.items.map((t) => (t ? tvItem(t, kind) : undefined)),
  more: c.more ? async () => asItems(await c.more!(), kind) : undefined,
});

// YouTube without an account: its home is empty when signed out and Trending is gone, so the
// signed-out home mixes the TV app's topic pages (about 100 videos together, no paging)
const TOPICS = ["FEtopics_music", "FEtopics_gaming", "FEtopics_news", "FEtopics_sports"];

export function interleave<T>(lists: T[][]): T[] {
  const out: T[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]!);
  return out;
}

// the related column ends in a ContinuationItem; its /next response appends more videos and the
// next ContinuationItem
export function relatedChunk(actions: unknown, nodes: Node[]): Chunk<Item> {
  const cont = nodes.find((n) => n?.type === "ContinuationItem");
  return {
    items: nodes.map(feedVideo),
    more: cont?.endpoint
      ? async () => {
          const res: any = await cont.endpoint.call(actions, { parse: true });
          return relatedChunk(actions, (res.on_response_received_endpoints ?? []).flatMap((a: Node) => a?.contents ?? []));
        }
      : undefined,
  };
}

// a radio's queue: PlaylistPanel and PlaylistPanelContinuation both carry { contents, continuation }.
// A short radio (a Replay Mix of 2 songs) answers empty continuations forever: no rows ends it.
type Execute = { execute: (endpoint: string, args: Record<string, unknown>) => Promise<unknown> };
export function mixChunk(actions: Execute, id: string, panel: Node | undefined): Chunk<Item> {
  const token: unknown = panel?.continuation;
  const rows: Node[] = panel?.contents ?? [];
  return {
    items: rows.map((n: Node) => trackItem(n)),
    more:
      typeof token === "string" && token && rows.length
        ? async () => {
            const res: any = await actions.execute("/next", { playlistId: id, continuation: token, client: "YTMUSIC", parse: true });
            return mixChunk(actions, id, res?.continuation_contents);
          }
        : undefined,
  };
}

const byId = { key: (i: Item) => i.id, min: PAGE_ITEMS };
const byIdOf = <T extends { id: string }>() => ({ key: (i: T) => i.id, min: PAGE_ITEMS });

const withNext = (p: Page<unknown>): { next?: string } => (p.next ? { next: p.next } : {});

// continuation pages of the routes whose first page is not a bare { items, next }
export const homePage = (p: Page<unknown>) => ({ sections: p.items as Section[], ...withNext(p) });
export const playlistPage = (p: Page<unknown>) => ({ title: "", subtitle: "", items: p.items as Item[], ...withNext(p) });

// lyrics as YouTube Music has them; partial: the timed version failed and this is the plain one
export interface MusicLyrics {
  synced: LyricLine[] | null;
  plain: string;
  partial?: boolean;
}

// the first object under `key`, depth-first (the lyrics model sits ~8 levels down)
function findKey(o: unknown, key: string, depth = 0): Node | undefined {
  if (!o || typeof o !== "object" || depth > 16) return undefined;
  const n = o as Node;
  if (n[key] && typeof n[key] === "object") return n[key];
  for (const v of Object.values(n)) {
    const hit = findKey(v, key, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

// The Android app's lyrics page (a ~650 KB response) reduced to its lines. Songs carry a cue range
// per line; music videos get the same lines without timings ("staticLayout"), which become plain
// text. "♪" lines mark instrumental stretches and become pauses (""), as do gaps between lines
// and the end of the last line.
export function timedLyrics(data: unknown): MusicLyrics | undefined {
  const rows: Node[] = findKey(data, "timedLyricsModel")?.lyricsData?.timedLyricsData ?? [];
  const lines = rows.map((r) => {
    const words = typeof r?.lyricLine === "string" ? r.lyricLine.replace(/\s+/g, " ").trim() : "";
    const ms = (v: unknown): number => (typeof v === "string" || typeof v === "number") && v !== "" ? Number(v) : NaN;
    return { text: /^[♪♫\s]*$/.test(words) ? "" : words, start: ms(r?.cueRange?.startTimeMilliseconds), end: ms(r?.cueRange?.endTimeMilliseconds) };
  });
  const plain = lines.map((l) => l.text).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!plain) return undefined;
  if (!lines.every((l) => Number.isFinite(l.start) && l.start >= 0)) return { synced: null, plain };
  const synced: LyricLine[] = [];
  lines.forEach((l, i) => {
    synced.push({ t: Math.round(l.start), text: l.text });
    const next = lines[i + 1];
    const pause = l.text && Number.isFinite(l.end) && l.end > l.start && (!next || next.start - l.end >= LYRIC_GAP_MS);
    if (pause) synced.push({ t: Math.round(l.end), text: "" });
  });
  return { synced: synced.sort((a, b) => a.t - b.t), plain };
}

const isLyricsTab = (t: Node): boolean =>
  t?.endpoint?.payload?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType === "MUSIC_PAGE_TYPE_TRACK_LYRICS";

function tvTitle(data: unknown): string | undefined {
  let found: string | undefined;
  const walk = (o: unknown): void => {
    if (found || !o || typeof o !== "object") return;
    const r = o as Node;
    if (r.tileRenderer || r.lockupViewModel) return;
    const t = r.entityMetadataRenderer?.title ?? r.playlistHeaderRenderer?.title;
    const value = typeof t?.simpleText === "string" ? t.simpleText : Array.isArray(t?.runs) ? t.runs.map((x: Node) => x?.text ?? "").join("") : undefined;
    if (value?.trim()) {
      found = value.trim();
      return;
    }
    for (const v of Object.values(r)) walk(v);
  };
  walk(data);
  return found;
}

export class Browse {
  private client: Promise<Innertube> | undefined;
  private android: Promise<Innertube> | undefined;
  private anonTv: Promise<Innertube> | undefined; // the TV topic pages, never signed in
  private cookieMtime = -1;
  private readonly cache = new TtlCache<unknown>(CACHE_TTL_MS);
  private readonly pager = new Pager();
  // videos about to be played (the first shorts): the stream routes start resolving them
  prepare: (ids: string[]) => void = () => undefined;

  constructor(
    private readonly config: Config,
    private readonly log?: { warn: (obj: object, msg: string) => void },
    private readonly tv?: TvAccount,
  ) {}

  // a code sign-in came or went: feeds and continuations of the old state are dropped
  forget(): void {
    this.cache.clear();
    this.pager.clear();
  }

  // the account feeds (library, subscriptions, history) need cookies.txt or the code sign-in
  async hasAccount(): Promise<boolean> {
    return !!this.tv?.signedIn || (await this.hasCookies());
  }

  private tvBrowse = (args: Record<string, unknown>) => this.tv!.browse(args);

  private async tvFeed(args: Record<string, unknown>, kind?: Item["kind"]): Promise<Chunk<Item>> {
    return asItems(tvChunk(this.tvBrowse, await this.tvBrowse(args)), kind);
  }

  private async popularChunk(): Promise<Chunk<Item>> {
    if (!this.anonTv) {
      const created = Innertube.create({ retrieve_player: false, generate_session_locally: true, lang: "en", fetch: langFetch });
      this.anonTv = created;
      created.catch(() => {
        if (this.anonTv === created) this.anonTv = undefined;
      });
    }
    const yt = await this.anonTv;
    const pages = await Promise.all(
      TOPICS.map((browseId) =>
        yt.actions.execute("/browse", { browseId, client: "TV" }).then(
          (r) => tvItems(r.data).filter((i) => i.kind === "video"),
          () => [] as TvItem[],
        ),
      ),
    );
    return { items: interleave(pages).map((t) => tvItem(t)) };
  }

  // the account's playlists from the TV app, Liked Music first (YouTube Music without cookies)
  private async tvLibrary(): Promise<{ playlists: Item[] }> {
    const data = await this.tvBrowse({ browseId: "FEplaylist_aggregation" });
    const own = tvItems(data)
      .filter((t) => t.kind === "playlist" && !["LM", "LL", "WL"].includes(t.id))
      .map((t) => tvItem(t));
    return { playlists: uniqueById([{ kind: "playlist", id: "LM", title: say("feed.likedMusic"), subtitle: say("feed.autoPlaylist") }, ...own]) };
  }

  // a playlist through the TV app (Liked Music, or a private one without cookies); every row a song
  private async tvPlaylist(id: string, title?: string): Promise<Collection & { next?: string }> {
    const first = await this.tvBrowse({ browseId: `VL${id}` });
    const page = await this.pager.page(`music/playlist/${id}`, async () => asItems(tvChunk(this.tvBrowse, first), "song"), byId);
    const named = title ?? tvTitle(first) ?? say("feed.playlist");
    return { title: named, subtitle: page.items.length ? say(page.next ? "feed.songCountMore" : "feed.songCount", { count: page.items.length }) : "", items: page.items, ...withNext(page) };
  }

  // YouTube answers a signed-out session with sign-in promos instead of an error
  private emptyAccountFeed(feed: string): void {
    this.log?.warn({ feed }, "account feed is empty: cookies.txt may be signed out (export a new one; docs/server.md)");
  }

  async hasCookies(): Promise<boolean> {
    return stat(this.config.cookiesFile).then((s) => s.size > 0, () => false);
  }

  // who cookies.txt signs in as (the admin page); null when signed out or no cookies. youtubei.js
  // throws when YouTube treats the session as signed out.
  async accountInfo(): Promise<{ name: string; handle: string | null } | null> {
    if (!(await this.hasCookies())) return null;
    const info = await (await this.yt()).account.getInfo();
    const item = info.contents?.contents.find((c) => "account_name" in c) as { account_name?: { toString(): string }; channel_handle?: { toString(): string } } | undefined;
    const name = item?.account_name?.toString().trim();
    if (!name) return null;
    return { name, handle: item?.channel_handle?.toString().trim() || null };
  }

  // one Innertube session, rebuilt when cookies.txt is replaced
  private async yt(): Promise<Innertube> {
    return (await this.session()).client;
  }

  // the current session (not awaited); a replaced cookies.txt starts a new one and drops what the
  // old one produced
  private async session(): Promise<{ client: Promise<Innertube> }> {
    const mtime = await stat(this.config.cookiesFile).then((s) => s.mtimeMs, () => 0);
    if (!this.client || mtime !== this.cookieMtime) {
      // assigned before any await, so concurrent first requests share one session
      this.cookieMtime = mtime;
      this.cache.clear(); // feeds of the previous cookies
      this.pager.clear(); // and their continuations
      const client = this.createClient(mtime);
      this.client = client;
      client.catch(() => {
        if (this.client === client) this.client = undefined;
      });
    }
    return { client: this.client };
  }

  private async createClient(mtime: number): Promise<Innertube> {
    const cookie = mtime ? cookiesToHeader(await readFile(this.config.cookiesFile, "utf8")) : undefined;
    return Innertube.create({
      cookie: cookie || undefined,
      retrieve_player: false,
      generate_session_locally: true,
      lang: "en",
      fetch: langFetch, // each request in its Rondo's language (lang.ts)
    });
  }

  // Check cookies.txt first, so a session rebuild clears the cache before this entry goes in.
  // A cached first page keeps its `next` token: tokens live 30 min, the cache 2 min, so a page
  // served from here always carries a token with at least 28 min left.
  async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    await this.yt();
    return (await this.cache.get(`${key}|${currentLang()}`, load)) as T;
  }

  // As cached(), but a page past its 2 minutes is still served (for up to 15 more) while a fresh one
  // loads in the background, so a home screen opens at once. Its `next` token still has 13 min left.
  async cachedStale<T>(key: string, load: () => Promise<T>): Promise<T> {
    await this.yt();
    return (await this.cache.getStale(`${key}|${currentLang()}`, load, STALE_MS)) as T;
  }

  // the loader of a later page; undefined when the token is unknown, expired or from another list
  async more(scope: string, token: string): Promise<(() => Promise<Page<unknown>>) | undefined> {
    await this.session(); // replaced cookies drop the old session's tokens
    return this.pager.resume(scope, token);
  }

  async musicSearch(q: string, type: string): Promise<Page<Item>> {
    const yt = await this.yt();
    return this.pager.page("music/search", async () => musicSearchChunk(await yt.music.search(q, { type: type as any })), byId);
  }

  async videoSearch(q: string): Promise<Page<Item>> {
    const yt = await this.yt();
    return this.pager.page("video/search", async () => videoSearchChunk(await yt.search(q, { type: "video" })), byId);
  }

  // the first page holds ~3 shelves; each continuation (~0.2–0.6 s) adds ~3 more
  // podcasts: shows and episodes on its shelves as such (a Rondo that knows them asks)
  async musicHome(podcasts = false): Promise<{ sections: Section[]; next?: string }> {
    const yt = await this.yt();
    const scope = podcasts ? "music/home+podcasts" : "music/home";
    return homePage(await this.pager.page(scope, async () => homeChunk(await yt.music.getHomeFeed(), podcasts), { min: HOME_SECTIONS }));
  }

  // ---- podcasts (podcasts.ts): YouTube Music's raw answers, as direct mode reads them ----

  // WEB_REMIX (YouTube Music), or WEB for a video's chapter markers
  private async raw(endpoint: string, args: Record<string, unknown>, web = false): Promise<any> {
    const yt = await this.yt();
    return (await yt.actions.execute(endpoint, { ...args, ...(web ? {} : { client: "YTMUSIC" }), parse: false })).data;
  }

  // the account's saved shows (a few pages of its grid), and what YouTube says of Episodes for Later
  // and New Episodes (how many: its words)
  async podcastLibrary(): Promise<{ items: Show[]; later?: string; latest?: string }> {
    let data = await this.raw("/browse", { browseId: "FEmusic_library_non_music_audio_list" });
    const lib = libraryPodcasts(data);
    let token = libraryToken(data);
    for (let i = 0; i < 5 && token; i++) {
      data = await this.raw("/browse", { continuation: token }).catch(() => undefined);
      if (!data) break;
      for (const s of libraryPodcasts(data).shows) if (!lib.shows.some((x) => x.id === s.id)) lib.shows.push(s);
      token = libraryToken(data);
    }
    return { items: lib.shows, ...(lib.later !== undefined ? { later: lib.later } : {}), ...(lib.latest !== undefined ? { latest: lib.latest } : {}) };
  }

  // a show's page: its header, then its episodes newest first, 20 a page as YouTube pages them
  async podcastShow(id: string): Promise<Omit<ShowPage, "items"> & { items: Episode[]; next?: string }> {
    const sp = showPage(await this.raw("/browse", { browseId: id }), id);
    const onShow = { title: sp.title, id };
    const more = async (t: string) => showMore(await this.raw("/browse", { continuation: t }), onShow);
    const page = await this.pager.page(`music/podcast/${id}`, async () => chunkOf<Episode>({ items: sp.items, ...(sp.token ? { token: sp.token } : {}) }, more), byIdOf<Episode>());
    const { token: _token, items: _items, ...head } = sp;
    return { ...head, items: page.items, ...withNext(page) };
  }

  // Episodes for Later (SE) or New Episodes (RDPN), paged
  async podcastList(which: "SE" | "RDPN"): Promise<Page<Episode>> {
    const first = episodeList(await this.raw("/browse", { browseId: `VL${which}` }));
    const more = async (t: string) => episodeListMore(await this.raw("/browse", { continuation: t }));
    return this.pager.page(`music/podcasts/${which}`, async () => chunkOf<Episode>(first, more), byIdOf<Episode>());
  }

  // an episode: its page, its length (the queue YouTube Music plays it in) and its chapters (WEB)
  async episode(id: string): Promise<EpisodeInfo> {
    const [page, next, web] = await Promise.all([
      this.raw("/browse", { browseId: `MPED${id}` }),
      this.raw("/next", { videoId: id }).catch(() => undefined),
      this.raw("/next", { videoId: id }, true).catch(() => undefined),
    ]);
    const info = episodeInfo(id, page, next, web);
    if (!info) throw new Error(`no episode ${id}`);
    return info;
  }

  async podcastSearch(q: string, type: "podcast" | "episode"): Promise<Page<Show | Episode>> {
    const first = podcastSearch(await this.raw("/search", { query: q, params: SEARCH_PARAMS[type] }), type);
    const more = async (t: string) => podcastSearch(await this.raw("/search", { continuation: t }), type);
    return this.pager.page("music/search", async () => chunkOf<Show | Episode>(first, more), byIdOf<Show | Episode>());
  }

  // Save to library / Remove from library: a like of the show's playlist, as YouTube Music's button
  async podcastSave(id: string, saved: boolean): Promise<void> {
    await this.raw(saved ? "/like/like" : "/like/removelike", { target: { playlistId: id.replace(/^MPSP/, "") } });
    this.changed((k) => k.startsWith("music/podcasts|") || k.startsWith(`music/podcast/${id}|`));
  }

  // into or out of Episodes for Later
  async episodeLater(id: string, later: boolean): Promise<void> {
    const action = later
      ? { action: "ACTION_ADD_VIDEO", addedVideoId: id, dedupeOption: "DEDUPE_OPTION_CHECK" }
      : { action: "ACTION_REMOVE_VIDEO_BY_VIDEO_ID", removedVideoId: id };
    await this.raw("/browse/edit_playlist", { playlistId: "SE", actions: [action] });
    this.changed((k) => k.startsWith("music/podcasts") || k.startsWith(`music/episode/${id}|`));
  }

  // Mark as played / unplayed: YouTube Music's toggle, its token from the episode's page as it is now
  // (a token is good for one page load). Sent even when the page says it's that already: YouTube shows a
  // change some seconds late, so a page right after one can still show the state before it.
  async episodePlayed(id: string, played: boolean): Promise<void> {
    const a = episodeActions(await this.raw("/browse", { browseId: `MPED${id}` }));
    const token = played ? a.played : a.unplayed;
    if (!token) throw new Error("no played toggle");
    await this.raw("/feedback", { feedbackTokens: [token] });
    this.changed((k) => k.startsWith("music/podcast") || k.startsWith(`music/episode/${id}|`));
  }

  // A new private playlist of these songs in the account (the dashboard's Spotify import): its id. Made
  // with the first 100, the rest added 100 at a time (YouTube takes up to 5000).
  async playlistCreate(title: string, ids: string[]): Promise<string> {
    const data = await this.raw("/playlist/create", { title, description: "", privacyStatus: "PRIVATE", videoIds: ids.slice(0, 100) });
    const id = typeof data?.playlistId === "string" ? data.playlistId : "";
    if (!id) throw new Error("no playlist id");
    for (let at = 100; at < ids.length; at += 100) {
      const actions = ids.slice(at, at + 100).map((v) => ({ action: "ACTION_ADD_VIDEO", addedVideoId: v, dedupeOption: "DEDUPE_OPTION_SKIP" }));
      await this.raw("/browse/edit_playlist", { playlistId: id, actions });
    }
    this.changed((k) => k.startsWith("music/library"));
    return id;
  }

  // YouTube shows an account's change some seconds late: what was cached goes now, and what was cached
  // meanwhile (the state before the change) goes again a little later
  private changed(match: (key: string) => boolean): void {
    this.cache.forget(match);
    setTimeout(() => this.cache.forget(match), 15_000).unref?.();
  }

  // yt.music.getLibrary() throws on the current library page (ItemSection where it expects a
  // Grid), so read the playlists grid directly.
  async musicLibrary(): Promise<{ playlists: Item[] }> {
    if (this.tv?.signedIn && !(await this.hasCookies())) return this.tvLibrary();
    const yt = await this.yt();
    let res: any = await yt.actions.execute("/browse", { browseId: "FEmusic_liked_playlists", client: "YTMUSIC", parse: true });
    const cards: Node[] = [...(res.contents_memo?.get("MusicTwoRowItem") ?? [])];
    let continuation: unknown = res.contents_memo?.get("Grid")?.[0]?.continuation;
    for (let i = 0; i < 3 && typeof continuation === "string"; i++) {
      try {
        res = await yt.actions.execute("/browse", { continuation, client: "YTMUSIC", parse: true });
      } catch {
        break;
      }
      cards.push(...(res.continuation_contents_memo?.get("MusicTwoRowItem") ?? []));
      continuation = res.continuation_contents?.continuation;
    }
    if (!cards.length && this.tv?.signedIn) return this.tvLibrary(); // cookies signed out
    if (!cards.length) this.emptyAccountFeed("music/library"); // signed in, the grid always has Liked Music
    const liked = cards.map(musicItem).find((i) => i?.id === "LM");
    const own = cards
      .map(musicItem)
      // "New playlist" is a create button (item_type "endpoint", dropped by musicItem);
      // "Episodes for Later" (SE) holds podcast episodes, which the app cannot list
      .filter((i): i is Item => i?.kind === "playlist" && i.id !== "LM" && i.id !== "SE");
    return {
      playlists: uniqueById([
        { kind: "playlist", id: "LM", title: say("feed.likedMusic"), subtitle: say("feed.autoPlaylist"), ...(liked?.thumb ? { thumb: liked.thumb } : {}) },
        ...own,
      ]),
    };
  }

  // YouTube's own page size (100 rows); continuation pages carry rows only, no header
  async musicPlaylist(id: string): Promise<Collection & { next?: string }> {
    if (isMix(id)) return this.musicMix(id);
    const viaTv = !!this.tv?.signedIn && !(await this.hasCookies());
    if (viaTv && id === "LM") return this.tvPlaylist(id, say("feed.likedMusic"));
    const first: any = await (await this.yt()).music.getPlaylist(id).catch((err) => {
      if (viaTv) return null; // private: only the signed-in TV app can list it
      throw err;
    });
    if (!first) return this.tvPlaylist(id);
    const page = await this.pager.page(`music/playlist/${id}`, async () => playlistChunk(first), byId);
    const head = headerInfo(first.header);
    const info = head.title ? head : derivedHeader(playlistRows(first), page.items, say("feed.playlist"));
    return { title: info.title, subtitle: info.subtitle, ...(info.thumb ? { thumb: info.thumb } : {}), items: page.items, ...withNext(page) };
  }

  // a radio's queue (~50 rows a page) continues for as long as the app keeps scrolling
  private async musicMix(id: string): Promise<Collection & { next?: string }> {
    const yt = await this.yt();
    const res: any = await yt.actions.execute("/next", { playlistId: id, client: "YTMUSIC", parse: true });
    const panel: Node | undefined = res.contents_memo?.get("PlaylistPanel")?.[0];
    const nodes: Node[] = panel?.contents ?? [];
    const page = await this.pager.page(`music/playlist/${id}`, async () => mixChunk(yt.actions, id, panel), byId);
    const info = derivedHeader(nodes, page.items, text(panel?.title) || say("feed.mix"));
    return { title: text(panel?.title) || say("feed.mix"), subtitle: info.subtitle, ...(info.thumb ? { thumb: info.thumb } : {}), items: page.items, ...withNext(page) };
  }

  async musicAlbum(id: string): Promise<Collection> {
    const album: any = await (await this.yt()).music.getAlbum(id);
    const info = headerInfo(album.header);
    // album rows have no artwork of their own; give them the cover
    const rows = uniqueById((album.contents ?? []).map((n: Node) => trackItem(n, info.thumb))).slice(0, LIST_ITEMS);
    const items = fillAlbumRows(rows, headerBy(album.header), info.title);
    return { title: info.title, subtitle: info.subtitle, ...(info.thumb ? { thumb: info.thumb } : {}), items };
  }

  async musicArtist(id: string): Promise<{ title: string; thumb?: string; sections: Section[] }> {
    const artist: any = await (await this.yt()).music.getArtist(id);
    const info = headerInfo(artist.header);
    const sections = (artist.sections ?? []).map((s: Node) => shelfSection(s)).filter((s: Section | undefined): s is Section => !!s);
    return { title: info.title, ...(info.thumb ? { thumb: info.thumb } : {}), sections };
  }

  async musicSong(videoId: string): Promise<SongInfo> {
    const yt = await this.yt();
    const panel: any = await yt.music.getUpNext(videoId, false);
    const row = (panel.contents ?? []).find((c: Node) => (c?.type === "PlaylistPanelVideoWrapper" ? c.primary : c)?.video_id === videoId);
    const albumId: string | undefined = (row?.type === "PlaylistPanelVideoWrapper" ? row.primary : row)?.album?.id;
    const album: any = albumId ? await yt.music.getAlbum(albumId).catch(() => undefined) : undefined;
    const info = songInfo(videoId, row, album);
    if (!info) throw new Error(`no song ${videoId}`);
    return info;
  }

  async musicNext(videoId: string): Promise<{ items: Item[] }> {
    const panel: any = await (await this.yt()).music.getUpNext(videoId, true);
    const items = uniqueById((panel.contents ?? []).map((n: Node) => trackItem(n)));
    return { items: items.filter((i) => i.id !== videoId).slice(0, LIST_ITEMS) };
  }

  // An anonymous session that talks as the YouTube Music Android app, for timed lyrics only: the
  // context is youtubei.js's own ANDROID_MUSIC one with a newer app version (see
  // ANDROID_MUSIC_VERSION). Built locally, no request.
  private androidMusic(): Promise<Innertube> {
    if (!this.android) {
      const client = Innertube.create({
        client_type: ClientType.ANDROID_MUSIC,
        user_agent: `com.google.android.apps.youtube.music/${ANDROID_MUSIC_VERSION} (Linux; U; Android 14) gzip`,
        retrieve_player: false,
        generate_session_locally: true,
        enable_session_cache: false,
        lang: "en",
      }).then((yt) => {
        Object.assign(yt.session.context.client, {
          clientVersion: ANDROID_MUSIC_VERSION,
          androidSdkVersion: 34,
          osName: "Android",
          osVersion: "14",
          platform: "MOBILE",
          clientFormFactor: "SMALL_FORM_FACTOR",
        });
        return yt;
      });
      this.android = client;
      client.catch(() => {
        if (this.android === client) this.android = undefined;
      });
    }
    return this.android;
  }

  // The song's lyrics tab: timed lines from the Android app's page when it has them, else the web
  // page's plain text (what yt.music.getLyrics reads). undefined when the song has no lyrics.
  async musicLyrics(videoId: string): Promise<MusicLyrics | undefined> {
    const yt = await this.yt();
    const next: any = await yt.actions.execute("/next", { videoId, client: "YTMUSIC", parse: true });
    const tab: Node | undefined = next.contents_memo?.get("Tab")?.find(isLyricsTab);
    const browseId: unknown = tab?.endpoint?.payload?.browseId;
    if (!tab || typeof browseId !== "string") return undefined; // not a song, or no lyrics tab
    let partial = false;
    try {
      const res: any = await (await this.androidMusic()).actions.execute("/browse", { browseId, parse: false });
      const found = timedLyrics(res?.data); // the raw response is dropped here
      if (found) return found;
    } catch (err) {
      partial = true;
      this.log?.warn({ err: String((err as Error)?.message ?? err).slice(0, 200) }, "timed lyrics request failed, trying plain lyrics");
    }
    // "Lyrics not available" comes back as a Message page with no shelf
    const page: any = await tab.endpoint.call(yt.actions, { client: "YTMUSIC", parse: true });
    const plain = text(page?.contents_memo?.get("MusicDescriptionShelf")?.[0]?.description).trim();
    return plain ? { synced: null, plain, ...(partial ? { partial } : {}) } : undefined;
  }

  // the code sign-in's home, else the cookies' home, else (signed out, or an empty feed) the mix of
  // topic pages
  async videoHome(): Promise<Page<Item>> {
    if (this.tv?.signedIn) return this.pager.page("video/home", () => this.tvFeed({ browseId: "FEwhat_to_watch" }), byId);
    if (await this.hasCookies()) {
      const yt = await this.yt();
      const page = await this.pager.page("video/home", async () => feedChunk(await yt.getHomeFeed()), byId);
      if (page.items.length) return page;
    }
    return this.pager.page("video/home", () => this.popularChunk(), byId);
  }

  // Shorts, like the app's Shorts tab. With the code sign-in, the account's own: the Shorts shelf of
  // its TV home. Without one, popular shorts from a Shorts search. Then YouTube's "watch next" chain
  // from each of those in turn, a page each, so the account's interests all come up; the last chain
  // goes on for as long as anyone scrolls. (The TV client can't fetch that chain itself, but a
  // chain only follows the short it starts from.)
  async videoShorts(): Promise<Page<Item>> {
    const yt = await this.yt();
    return this.pager.page("video/shorts", async () => {
      let seeds: Item[] = [];
      if (this.tv?.signedIn) {
        seeds = uniqueById(tvShorts(await this.tvBrowse({ browseId: "FEwhat_to_watch" })).map((t) => {
          const item = tvItem(t);
          return item.thumb ? item : { ...item, thumb: firstFrame(item.id) };
        }));
      }
      if (!seeds.length) seeds = uniqueById(findShorts((await yt.search("shorts", { type: "shorts" })).results).map(shortItem));
      const chains = this.tv?.signedIn ? seeds.slice(0, 8) : seeds.slice(0, 5).sort(() => Math.random() - 0.5).slice(0, 1);
      this.prepare(seeds.slice(0, 4).map((s) => s.id)); // yt-dlp takes 5-8 s a short: start now
      return { items: seeds, more: chainFrom(yt, chains, 0) };
    }, byId);
  }

  // what a short's page shows: title, channel, views
  async shortInfo(id: string): Promise<{ id: string; title: string; channel: string; subtitle: string; durationSec?: number }> {
    const yt = await this.yt();
    const b = (await yt.getShortsVideoInfo(id)).basic_info;
    const channel = b.author ?? b.channel?.name ?? "";
    const views = typeof b.view_count === "number" ? say("feed.views", { views: compact(b.view_count) }) : "";
    return { id, title: b.title ?? "", channel, subtitle: join([channel, views]), durationSec: seconds(b.duration) };
  }

  async videoSubscriptions(): Promise<Page<Item>> {
    if (this.tv?.signedIn) return this.pager.page("video/subscriptions", () => this.tvFeed({ browseId: "FEsubscriptions" }), byId);
    const yt = await this.yt();
    const page = await this.pager.page("video/subscriptions", async () => feedChunk(await yt.getSubscriptionsFeed()), byId);
    if (!page.items.length) this.emptyAccountFeed("video/subscriptions");
    return page;
  }

  async videoHistory(): Promise<Page<Item>> {
    if (this.tv?.signedIn) return this.pager.page("video/history", () => this.tvFeed({ browseId: "FEhistory" }), byId);
    const yt = await this.yt();
    const page = await this.pager.page("video/history", async () => historyChunk(await yt.getHistory()), byId);
    if (!page.items.length) this.emptyAccountFeed("video/history");
    return page;
  }

  // the watch page's "up next" column, without the /player request getInfo() would add
  async videoRelated(videoId: string): Promise<Page<Item>> {
    const yt = await this.yt();
    const load = async (): Promise<Chunk<Item>> => {
      const res: any = await yt.actions.execute("/next", { videoId, parse: true });
      const secondary: Node[] = res.contents?.item?.()?.secondary_results ?? [];
      const nodes = secondary.flatMap((n) => (n?.type === "ItemSection" ? (n.contents ?? []) : [n]));
      if (nodes.some((n) => n?.type === "LockupView" || n?.type === "CompactVideo")) return relatedChunk(yt.actions, nodes);
      // another layout: any video of the response, without paging
      return { items: [...(res.contents_memo?.get("LockupView") ?? []), ...(res.contents_memo?.get("CompactVideo") ?? [])].map(feedVideo) };
    };
    return this.pager.page(`video/related/${videoId}`, load, byId, new Set([videoId]));
  }
}

// returns the Browse instance so /lyrics can share its Innertube session
export function registerBrowseRoutes(
  app: FastifyInstance,
  deps: { config: Config; tv?: TvAccount; prepare?: (ids: string[]) => void; ahead?: (id: string) => void },
): Browse {
  const browse = new Browse(deps.config, app.log, deps.tv);
  if (deps.prepare) browse.prepare = deps.prepare;

  // one retry: a lone "fetch failed" between the VPS and YouTube is common (seen 2026-10-30)
  const run = async (reply: FastifyReply, load: () => Promise<unknown>) => {
    try {
      return await load().catch(async () => {
        await new Promise((ok) => setTimeout(ok, 300));
        return load();
      });
    } catch (err) {
      app.log.warn({ err: String((err as Error)?.message ?? err).slice(0, 300) }, "youtubei.js request failed");
      return reply.code(502).send({ error: "browse" });
    }
  };

  // feeds that only exist for a signed-in account
  const account = async (reply: FastifyReply, key: string, load: () => Promise<unknown>) => {
    if (!(await browse.hasAccount())) return reply.code(503).send({ error: "no_cookies" });
    return run(reply, () => browse.cached(key, load));
  };

  // a later page of a list: the token stands for the youtubei.js object that continues it
  const later = async (reply: FastifyReply, scope: string, token: string, shape: (p: Page<unknown>) => unknown = (p) => p) => {
    const load = await browse.more(scope, token);
    if (!load) return reply.code(410).send({ error: "expired" });
    return run(reply, async () => shape(await load()));
  };

  const nextOf = (q: { next?: unknown }): string | undefined => (typeof q.next === "string" && q.next ? q.next : undefined);

  // a list route: page one (cached for 2 minutes with `cache`, signed-in only with `account`), or
  // the page a `next` token points to
  const list = (
    path: string,
    scope: string,
    first: () => Promise<unknown>,
    opts: { cache?: boolean; stale?: boolean; account?: boolean; shape?: (p: Page<unknown>) => unknown } = {},
  ) =>
    app.get<{ Querystring: { next?: string } }>(path, async (req, reply) => {
      if (opts.account && !(await browse.hasAccount())) return reply.code(503).send({ error: "no_cookies" });
      const next = nextOf(req.query);
      if (next) return later(reply, scope, next, opts.shape);
      return run(reply, () => (opts.stale ? browse.cachedStale(scope, first) : opts.cache ? browse.cached(scope, first) : first()));
    });

  // Search stays in English whatever the Rondo speaks: YouTube ranks results by the language it's asked
  // in, and a search should find what it always found
  app.get<{ Querystring: { q?: string; type?: string; next?: string } }>("/music/search", async (req, reply) =>
    withLang("en", async () => {
      const next = nextOf(req.query);
      if (next) return later(reply, "music/search", next);
      const q = (req.query.q ?? "").trim();
      const type = req.query.type ?? "song";
      if (q && (type === "podcast" || type === "episode"))  // shows or episodes (podcasts.ts)
        return run(reply, () => browse.cached(`music/search/${type}/${q.toLowerCase()}`, () => browse.podcastSearch(q, type)));
      if (!q || !MUSIC_TYPES.has(type)) return reply.code(400).send({ error: "query" });
      return run(reply, () => browse.cached(`music/search/${type}/${q.toLowerCase()}`, () => browse.musicSearch(q, type)));
    }),
  );

  app.get<{ Querystring: { q?: string; next?: string } }>("/video/search", async (req, reply) =>
    withLang("en", async () => {
      const next = nextOf(req.query);
      if (next) return later(reply, "video/search", next);
      const q = (req.query.q ?? "").trim();
      if (!q) return reply.code(400).send({ error: "query" });
      return run(reply, () => browse.cached(`video/search/${q.toLowerCase()}`, () => browse.videoSearch(q)));
    }),
  );

  // ?podcasts=1: shows and episodes on the shelves as such (a Rondo with podcasts asks; older ones
  // get the shelves as before)
  app.get<{ Querystring: { next?: string; podcasts?: string } }>("/music/home", async (req, reply) => {
    const podcasts = req.query.podcasts === "1";
    const scope = podcasts ? "music/home+podcasts" : "music/home";
    const next = nextOf(req.query);
    if (next) return later(reply, scope, next, homePage);
    return run(reply, () => browse.cachedStale(scope, () => browse.musicHome(podcasts)));
  });

  // ---- podcasts (podcasts.ts). The account's need cookies.txt: the code sign-in's TV app has no podcasts.
  const podcastAccount = async (reply: FastifyReply): Promise<boolean> => {
    if (await browse.hasCookies()) return true;
    reply.code(503).send({ error: "no_cookies" });
    return false;
  };
  app.get("/music/podcasts", async (_req, reply) => {
    if (!(await podcastAccount(reply))) return reply;
    return run(reply, () => browse.cached("music/podcasts", () => browse.podcastLibrary()));
  });
  for (const [path, which] of [["/music/podcasts/later", "SE"], ["/music/podcasts/new", "RDPN"]] as const)
    app.get<{ Querystring: { next?: string } }>(path, async (req, reply) => {
      if (!(await podcastAccount(reply))) return reply;
      const next = nextOf(req.query);
      if (next) return later(reply, `music/podcasts/${which}`, next);
      return run(reply, () => browse.cached(`music/podcasts/${which}`, () => browse.podcastList(which)));
    });
  app.get<{ Params: { id: string }; Querystring: { next?: string } }>("/music/podcast/:id", async (req, reply) => {
    const id = req.params.id.startsWith("MPSP") ? req.params.id : `MPSP${req.params.id}`;
    if (!SHOW_ID.test(id)) return reply.code(400).send({ error: "id" });
    const next = nextOf(req.query);
    if (next) return later(reply, `music/podcast/${id}`, next);
    return run(reply, () => browse.cached(`music/podcast/${id}`, () => browse.podcastShow(id)));
  });
  app.get<{ Params: { id: string } }>("/music/episode/:id", async (req, reply) => {
    const id = req.params.id;
    if (!isVideoId(id)) return reply.code(400).send({ error: "id" });
    return run(reply, () => browse.cached(`music/episode/${id}`, () => browse.episode(id)));
  });
  // what the account does: {"saved": bool}, {"later": bool}, {"played": bool}; answers the new state
  const flag = (body: unknown, key: string): boolean | undefined => {
    const v = (body as Record<string, unknown> | undefined)?.[key];
    return typeof v === "boolean" ? v : undefined;
  };
  app.post<{ Params: { id: string } }>("/music/podcast/:id/save", async (req, reply) => {
    const id = req.params.id.startsWith("MPSP") ? req.params.id : `MPSP${req.params.id}`;
    const saved = flag(req.body, "saved");
    if (!SHOW_ID.test(id) || saved === undefined) return reply.code(400).send({ error: "body" });
    if (!(await podcastAccount(reply))) return reply;
    return run(reply, async () => (await browse.podcastSave(id, saved), { saved }));
  });
  for (const key of ["later", "played"] as const)
    app.post<{ Params: { id: string } }>(`/music/episode/:id/${key}`, async (req, reply) => {
      const id = req.params.id;
      const on = flag(req.body, key);
      if (!isVideoId(id) || on === undefined) return reply.code(400).send({ error: "body" });
      if (!(await podcastAccount(reply))) return reply;
      return run(reply, async () => (await (key === "later" ? browse.episodeLater(id, on) : browse.episodePlayed(id, on)), { [key]: on }));
    });

  // a new private playlist of these songs in the account (the dashboard's Spotify import): {"id"}. Needs
  // cookies.txt (the code sign-in's TV app can't make one); not retried, so one call makes one playlist.
  app.post("/music/playlists", async (req, reply) => {
    const b = req.body as { title?: unknown; ids?: unknown } | undefined;
    const title = typeof b?.title === "string" ? b.title.trim().slice(0, 150) : "";
    const ids: unknown[] = Array.isArray(b?.ids) ? b.ids : [];
    if (!title || !ids.length || ids.length > 5000 || !ids.every(isVideoId)) return reply.code(400).send({ error: "body" });
    if (!(await podcastAccount(reply))) return reply;
    try {
      return { id: await browse.playlistCreate(title, ids as string[]) };
    } catch (err) {
      app.log.warn({ err: String((err as Error)?.message ?? err).slice(0, 300) }, "playlist create failed");
      return reply.code(502).send({ error: "browse" });
    }
  });

  app.get("/music/library", async (_req, reply) => account(reply, "music/library", () => browse.musicLibrary()));

  app.get<{ Params: { id: string }; Querystring: { next?: string } }>("/music/playlist/:id", async (req, reply) => {
    const id = playlistId(req.params.id);
    if (!PLAYLIST_ID.test(id)) return reply.code(400).send({ error: "id" });
    const next = nextOf(req.query);
    if (next) return later(reply, `music/playlist/${id}`, next, playlistPage);
    return run(reply, () => browse.cached(`music/playlist/${id}`, () => browse.musicPlaylist(id)));
  });

  app.get<{ Params: { id: string } }>("/music/album/:id", async (req, reply) => {
    const id = req.params.id;
    if (!ALBUM_ID.test(id)) return reply.code(400).send({ error: "id" });
    return run(reply, () => browse.cached(`music/album/${id}`, () => browse.musicAlbum(id)));
  });

  app.get<{ Params: { id: string } }>("/music/artist/:id", async (req, reply) => {
    const id = req.params.id;
    if (!ARTIST_ID.test(id)) return reply.code(400).send({ error: "id" });
    return run(reply, () => browse.cached(`music/artist/${id}`, () => browse.musicArtist(id)));
  });

  app.get<{ Params: { id: string } }>("/music/song/:id", async (req, reply) => {
    const id = req.params.id;
    if (!isVideoId(id)) return reply.code(400).send({ error: "id" });
    return run(reply, () => browse.cached(`music/song/${id}`, () => browse.musicSong(id)));
  });

  app.get<{ Params: { id: string } }>("/music/next/:id", async (req, reply) => {
    const id = req.params.id;
    if (!isVideoId(id)) return reply.code(400).send({ error: "id" });
    return run(reply, async () => {
      const page = await browse.cached(`music/next/${id}`, () => browse.musicNext(id));
      // the song after this one: its streams ready by the time it plays (yt-dlp takes seconds)
      const next = (page as { items?: { id?: string }[] }).items?.find((i) => i.id && i.id !== id)?.id;
      if (next) deps.ahead?.(next);
      return page;
    });
  });

  list("/video/home", "video/home", () => browse.videoHome(), { stale: true });
  list("/video/subscriptions", "video/subscriptions", () => browse.videoSubscriptions(), { cache: true, account: true });
  list("/video/history", "video/history", () => browse.videoHistory(), { cache: true, account: true });
  list("/video/shorts", "video/shorts", () => browse.videoShorts(), { cache: true });

  app.get<{ Params: { id: string } }>("/video/short/:id", async (req, reply) => {
    const id = req.params.id;
    if (!isVideoId(id)) return reply.code(400).send({ error: "id" });
    return run(reply, () => browse.cached(`video/short/${id}`, () => browse.shortInfo(id)));
  });

  app.get<{ Params: { id: string }; Querystring: { next?: string } }>("/video/related/:id", async (req, reply) => {
    const id = req.params.id;
    if (!isVideoId(id)) return reply.code(400).send({ error: "id" });
    const next = nextOf(req.query);
    if (next) return later(reply, `video/related/${id}`, next);
    return run(reply, () => browse.cached(`video/related/${id}`, () => browse.videoRelated(id)));
  });

  // GET /thumb?u=<Google image URL>&w=<px>[&h=<px>]: w wide (aspect kept), or w×h cropped to fill
  app.get<{ Querystring: { u?: string; w?: string; h?: string } }>("/thumb", async (req, reply) => {
    let url: URL;
    try {
      url = new URL(req.query.u ?? "");
    } catch {
      return reply.code(400).send({ error: "url" });
    }
    // only Google's image hosts: anything else would make this an open proxy
    if (!isThumbHost(url)) {
      return reply.code(400).send({ error: "host" });
    }
    const width = thumbPx(req.query.w) ?? DEFAULT_THUMB_PX;
    const height = thumbPx(req.query.h);
    const sized = sizedThumbUrl(url, Math.max(width, height ?? 0) * THUMB_OVERSAMPLE);
    const fetchImage = async (src: URL): Promise<Buffer | undefined> => {
      const res = await request(src, { dispatcher, headersTimeout: 10_000, bodyTimeout: 10_000 });
      if (res.statusCode === 200) return Buffer.from(await res.body.arrayBuffer());
      await res.body.dump();
      return undefined;
    };
    return run(reply, async () => {
      // a size the image server refuses falls back to the URL as YouTube gave it
      const image = (await fetchImage(sized)) ?? (sized !== url ? await fetchImage(url) : undefined);
      if (!image) return reply.code(502).send({ error: "upstream" });
      const jpeg = await sharp(image)
        .resize(height ? { width, height, fit: "cover", kernel: "lanczos3" } : { width, kernel: "lanczos3" })
        .jpeg({ quality: 88, chromaSubsampling: "4:4:4" })
        .toBuffer();
      return reply.type("image/jpeg").header("cache-control", "public, max-age=604800").send(jpeg);
    });
  });

  return browse;
}
