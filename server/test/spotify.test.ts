import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import {
  imageOf,
  isSpotifyCookiesFile,
  libraryPage,
  likedPage,
  playlistPage,
  readPlayerPage,
  readQueryHashes,
  readSecret,
  secretKey,
  songOf,
  type SpotifyFetch,
  spotifyCookieHeader,
  totp,
} from "../src/spotify.js";

const TOKEN = "t".repeat(64);
const auth = { authorization: `Bearer ${TOKEN}` };

describe("the one-time code", () => {
  // RFC 6238's SHA-1 vectors (8 digits, key "12345678901234567890")
  it.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
  ])("at %i s gives %s", (sec, code) => {
    expect(totp(Buffer.from("12345678901234567890"), sec * 1000, 8)).toBe(code);
  });

  it("is 6 digits by default, the same through a 30 s step", () => {
    const key = Buffer.from("12345678901234567890");
    expect(totp(key, 59_000)).toBe("287082");
    expect(totp(key, 31_000)).toBe(totp(key, 59_999));
  });

  it("decodes the web player's secret into its key", () => {
    // each character's code XORed with (place % 33) + 9, the results' digits in a row
    expect(secretKey("A").toString()).toBe(String(65 ^ 9));
    expect(secretKey("AB").toString()).toBe(`${65 ^ 9}${66 ^ 10}`);
    const long = "x".repeat(34);
    expect(secretKey(long).toString().endsWith(`${120 ^ 41}${120 ^ 9}`)).toBe(true);
  });
});

describe("the web player", () => {
  const config = Buffer.from(JSON.stringify({ clientVersion: "1.2.3.456.gabc", buildVersion: "x" })).toString("base64");
  const html = `<html><script src="https://open.spotifycdn.com/cdn/js/gtm.1.js"></script>
    <script id="appServerConfig" type="text/plain">${config}</script>
    <script src="https://open.spotifycdn.com/cdn/build/web-player/web-player.abc123.js"></script></html>`;

  it("finds the client version and the script on the page", () => {
    expect(readPlayerPage(html)).toEqual({ clientVersion: "1.2.3.456.gabc", script: "https://open.spotifycdn.com/cdn/build/web-player/web-player.abc123.js" });
    expect(readPlayerPage("<html></html>")).toBeNull();
  });

  it("takes the newest secret and every query's hash from the script", () => {
    const js = `a=[{secret:"old,secret",version:59},{secret:'newer"one',version:61},{secret:"mid",version:60}];
      b=new x.l("fetchPlaylist","query","aaa111",null);c=new x.l("addToPlaylist","mutation","bbb222",null);d=["notAQuery","thing","ccc"]`;
    expect(readSecret(js)).toEqual({ secret: 'newer"one', version: 61 });
    expect(readSecret("nothing here")).toBeNull();
    expect(Object.fromEntries(readQueryHashes(js))).toEqual({ fetchPlaylist: "aaa111", addToPlaylist: "bbb222" });
  });
});

describe("the account's cookies", () => {
  const line = (domain: string, name: string, value: string) => [domain, "TRUE", "/", "TRUE", "1999999999", name, value].join("\t");

  it("sends every spotify.com cookie, and needs sp_dc", () => {
    const file = ["# Netscape HTTP Cookie File", line(".spotify.com", "sp_t", "t1"), `#HttpOnly_${line(".spotify.com", "sp_dc", "dc1")}`, line(".youtube.com", "SID", "y"), line("open.spotify.com", "sp_key", "k1")].join("\n");
    expect(spotifyCookieHeader(file)).toBe("sp_t=t1; sp_dc=dc1; sp_key=k1");
    expect(isSpotifyCookiesFile(file)).toBe(true);
    expect(isSpotifyCookiesFile(line(".spotify.com", "sp_t", "t1"))).toBe(false);
    expect(isSpotifyCookiesFile(line(".notspotify.com", "sp_dc", "x"))).toBe(false);
    expect(isSpotifyCookiesFile(line(".youtube.com", "SID", "y"))).toBe(false);
  });
});

// trimmed from Spotify's own answers' shapes
const track = (name: string, id: string, ms = 180000, artists = ["Artist"]) => ({
  __typename: "Track",
  name,
  uri: `spotify:track:${id}`,
  artists: { items: artists.map((a) => ({ profile: { name: a }, uri: "spotify:artist:x" })) },
  albumOfTrack: { name: `${name} (Album)`, uri: "spotify:album:y" },
  trackDuration: { totalMilliseconds: ms },
});
const row = (data: unknown) => ({ addedAt: { isoString: "2026-11-06T05:02:41Z" }, itemV2: { __typename: "TrackResponseWrapper", data } });
const playlist = (offset: number, items: unknown[], total: number, extra: object = {}) => ({
  playlistV2: { __typename: "Playlist", content: { __typename: "PlaylistItemsPage", items, pagingInfo: { offset, limit: 2 }, totalCount: total }, ...extra },
});

describe("reading Spotify's answers", () => {
  it("reads a playlist's first page with its name, owner and picture", () => {
    const data = playlist(0, [row(track("One", "AAA", 1000, ["A", "B"])), row({ __typename: "Episode", name: "A show" }), row(null)], 5, {
      name: "Mix",
      ownerV2: { data: { name: "Someone" } },
      images: { items: [{ sources: [{ url: "https://i/small", width: 64 }, { url: "https://i/big", width: 640 }] }] },
    });
    expect(playlistPage("p".repeat(22), data, 0)).toEqual({
      id: "p".repeat(22),
      name: "Mix",
      owner: "Someone",
      cover: "https://i/big",
      total: 5,
      songs: [{ title: "One", artists: "A, B", album: "One (Album)", durationMs: 1000, id: "AAA" }],
      next: 3,
    });
  });

  it("reads a later page without the header, and the last one without a next", () => {
    const page = playlistPage("p".repeat(22), playlist(3, [row(track("Four", "D")), row(track("Five", "E"))], 5), 3);
    expect(page).toEqual({ id: "p".repeat(22), total: 5, songs: [expect.objectContaining({ title: "Four" }), expect.objectContaining({ title: "Five" })], next: null });
  });

  it("tells a missing playlist from an answer it doesn't know", () => {
    expect(() => playlistPage("x", { playlistV2: { __typename: "NotFound", message: "not found" } }, 0)).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(() => playlistPage("x", { playlistV2: { __typename: "Forbidden" } }, 0)).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(() => playlistPage("x", { playlistV2: { __typename: "Something" } }, 0)).toThrow(expect.objectContaining({ code: "spotify" }));
    expect(() => playlistPage("x", {}, 0)).toThrow(expect.objectContaining({ code: "spotify" }));
  });

  it("reads Liked Songs", () => {
    const data = {
      me: {
        library: {
          tracks: {
            items: [{ track: { _uri: "spotify:track:LLL", data: { ...track("Liked", "LLL"), uri: undefined, trackDuration: undefined, duration: { totalMilliseconds: 2000 } } } }],
            totalCount: 3,
          },
        },
      },
    };
    expect(likedPage(data, 0)).toEqual({ id: "liked", name: "", owner: "", cover: "", total: 3, songs: [{ title: "Liked", artists: "Artist", album: "Liked (Album)", durationMs: 2000, id: "LLL" }], next: 1 });
  });

  it("reads the library's playlists and Liked Songs' count", () => {
    const data = {
      me: {
        libraryV3: {
          __typename: "LibraryPage",
          totalCount: 4,
          items: [
            { item: { _uri: "spotify:collection:tracks", data: { __typename: "PseudoPlaylist", name: "Liked Songs", count: 812 } } },
            { item: { _uri: "spotify:playlist:" + "a".repeat(22), data: { __typename: "Playlist", name: "Mine", ownerV2: { data: { name: "Me" } }, images: { items: [{ sources: [{ url: "https://i/a" }] }] } } } },
            { item: { _uri: "spotify:folder:f", data: { __typename: "Folder", name: "A folder" } } },
            { item: { _uri: "spotify:playlist:" + "b".repeat(22), data: { __typename: "Playlist", name: "Followed", ownerV2: { data: { name: "Spotify" } }, content: { totalCount: 50 } } } },
          ],
        },
      },
    };
    expect(libraryPage(data)).toEqual({
      liked: 812,
      rows: 4,
      total: 4,
      playlists: [
        { id: "a".repeat(22), name: "Mine", owner: "Me", cover: "https://i/a", total: null },
        { id: "b".repeat(22), name: "Followed", owner: "Spotify", cover: "", total: 50 },
      ],
    });
  });

  it("keeps only tracks as songs", () => {
    expect(songOf({ __typename: "Episode", name: "x" })).toBeNull();
    expect(songOf({ __typename: "Track", name: "  " })).toBeNull();
    expect(songOf({ name: "No type", artists: { items: [] } })).toEqual({ title: "No type", artists: "", album: "", durationMs: 0, id: "" });
    expect(imageOf(undefined)).toBe("");
  });
});

// --- the routes, with a made-up Spotify ---

const apps: Array<{ close(): Promise<unknown> }> = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
});

function fakeSpotify(opts: { anonymousWithCookie?: boolean; refuseFirstHash?: boolean } = {}) {
  const config = Buffer.from(JSON.stringify({ clientVersion: "1.0.0.1.gtest" })).toString("base64");
  const asked: Array<{ url: string; op?: string; cookie?: string; auth?: string }> = [];
  let refused = false;
  const js = 'x={secret:"abc",version:7};q("fetchPlaylist","query","h1");q("fetchPlaylistContents","query","h2");q("fetchLibraryTracks","query","h3");q("libraryV3","query","h4");q("profileAttributes","query","h5")';
  const fetch: SpotifyFetch = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    asked.push({ url, op: body?.operationName, cookie: init.headers.cookie, auth: init.headers.authorization });
    if (url === "https://open.spotify.com/")
      return { status: 200, text: `<script id="appServerConfig" type="text/plain">${config}</script><script src="https://open.spotifycdn.com/cdn/build/web-player/web-player.1.js"></script>` };
    if (url.endsWith("web-player.1.js")) return { status: 200, text: js };
    if (url.startsWith("https://open.spotify.com/api/token")) {
      expect(new URL(url).searchParams.get("totpVer")).toBe("7");
      const anonymous = !init.headers.cookie || !!opts.anonymousWithCookie;
      return { status: 200, text: JSON.stringify({ clientId: "cid", accessToken: anonymous ? "guest" : "user", accessTokenExpirationTimestampMs: Date.now() + 3600_000, isAnonymous: anonymous }) };
    }
    if (url.startsWith("https://clienttoken.spotify.com")) return { status: 200, text: JSON.stringify({ granted_token: { token: "ct", expires_after_seconds: 1209600 } }) };
    if (url.startsWith("https://api-partner.spotify.com")) {
      expect(init.headers["client-token"]).toBe("ct");
      if (opts.refuseFirstHash && !refused) {
        refused = true;
        return { status: 412, text: JSON.stringify({ errors: [{ message: "PersistedQueryNotFound" }] }) };
      }
      const v = body.variables;
      if (body.operationName === "fetchPlaylist") {
        if (v.uri.endsWith("0".repeat(22))) return { status: 200, text: JSON.stringify({ data: { playlistV2: { __typename: "NotFound" } } }) };
        return { status: 200, text: JSON.stringify({ data: playlist(0, [row(track("One", "AAA")), row(track("Two", "BBB"))], 3, { name: "Mix" }) }) };
      }
      if (body.operationName === "fetchPlaylistContents") return { status: 200, text: JSON.stringify({ data: playlist(v.offset, [row(track("Three", "CCC"))], 3) }) };
      if (body.operationName === "profileAttributes") return { status: 200, text: JSON.stringify({ data: { me: { profile: { name: "Pat", username: "pat1" } } } }) };
      if (body.operationName === "fetchLibraryTracks") return { status: 200, text: JSON.stringify({ data: { me: { library: { tracks: { items: [{ track: { data: track("Liked", "LLL") } }], totalCount: 1 } } } } }) };
      if (body.operationName === "libraryV3") return { status: 200, text: JSON.stringify({ data: { me: { libraryV3: { totalCount: 1, items: [{ item: { _uri: "spotify:playlist:" + "a".repeat(22), data: { __typename: "Playlist", name: "Mine" } } }] } } } }) };
    }
    return { status: 404, text: "" };
  };
  return { fetch, asked };
}

async function server(fetch: SpotifyFetch, cookies?: string) {
  const dir = mkdtempSync(join(tmpdir(), "rondo-spotify-"));
  if (cookies) writeFileSync(join(dir, "spotify-cookies.txt"), cookies);
  const config = loadConfig({ API_TOKEN: TOKEN, YTDLP_BIN: "/nonexistent", LOG_LEVEL: "silent", COOKIES_FILE: join(dir, "cookies.txt"), CONFIG_FILE: join(dir, "config.json"), SPOTIFY_COOKIES_FILE: join(dir, "spotify-cookies.txt") });
  const { app } = await buildApp(config, { spotifyFetch: fetch });
  apps.push(app);
  return app;
}
const COOKIES = [".spotify.com", "TRUE", "/", "TRUE", "1999999999", "sp_dc", "dc"].join("\t");

describe("Spotify routes", () => {
  it("pages through a public playlist with the guest's token", async () => {
    const f = fakeSpotify();
    const app = await server(f.fetch);
    const first = await app.inject({ url: "/spotify/playlist/" + "p".repeat(22) + "?limit=2", headers: auth });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ name: "Mix", total: 3, next: 2, songs: [{ title: "One", id: "AAA" }, { title: "Two" }] });
    const second = await app.inject({ url: "/spotify/playlist/" + "p".repeat(22) + "?offset=2&limit=2", headers: auth });
    expect(second.json()).toEqual({ id: "p".repeat(22), total: 3, next: null, songs: [{ title: "Three", artists: "Artist", album: "Three (Album)", durationMs: 180000, id: "CCC" }] });
    // the page and the script once, one token and one client token for both
    expect(f.asked.filter((a) => a.url.endsWith(".js"))).toHaveLength(1);
    expect(f.asked.filter((a) => a.url.includes("/api/token"))).toHaveLength(1);
    expect(f.asked.filter((a) => a.op).every((a) => a.auth === "Bearer guest" && !a.cookie)).toBe(true);
  });

  it("answers the contract's errors", async () => {
    const app = await server(fakeSpotify().fetch);
    const get = (url: string) => app.inject({ url, headers: auth });
    expect((await get("/spotify/playlist/abc")).json()).toEqual({ error: "id" });
    expect((await get("/spotify/playlist/" + "0".repeat(22))).statusCode).toBe(404);
    const liked = await get("/spotify/playlist/liked");
    expect([liked.statusCode, liked.json()]).toEqual([403, { error: "signed_out" }]);
    expect((await get("/spotify/library")).statusCode).toBe(403);
    expect((await get("/spotify/account")).json()).toEqual({ signedIn: false });
    expect((await app.inject({ url: "/spotify/account" })).statusCode).toBe(401); // the device token, like every route
  });

  it("reads the account's library and Liked Songs with its cookies", async () => {
    const f = fakeSpotify();
    const app = await server(f.fetch, COOKIES);
    expect((await app.inject({ url: "/spotify/account", headers: auth })).json()).toEqual({ signedIn: true, name: "Pat", id: "pat1" });
    expect((await app.inject({ url: "/spotify/library", headers: auth })).json()).toEqual({
      liked: { total: 1 },
      playlists: [{ id: "a".repeat(22), name: "Mine", owner: "", cover: "", total: null }],
    });
    expect((await app.inject({ url: "/spotify/playlist/liked", headers: auth })).json()).toMatchObject({ id: "liked", name: "", total: 1, next: null, songs: [{ title: "Liked" }] });
    // a public playlist with the account's token too (its private ones open the same way)
    await app.inject({ url: "/spotify/playlist/" + "p".repeat(22), headers: auth });
    expect(f.asked.filter((a) => a.op).every((a) => a.auth === "Bearer user")).toBe(true);
    expect(f.asked.find((a) => a.url.includes("/api/token"))?.cookie).toBe("sp_dc=dc");
  });

  it("says when the cookies are signed out, and reads public playlists as a guest then", async () => {
    const app = await server(fakeSpotify({ anonymousWithCookie: true }).fetch, COOKIES);
    expect((await app.inject({ url: "/spotify/account", headers: auth })).json()).toEqual({ signedIn: false, expired: true });
    expect((await app.inject({ url: "/spotify/playlist/liked", headers: auth })).statusCode).toBe(403);
    expect((await app.inject({ url: "/spotify/playlist/" + "p".repeat(22), headers: auth })).json()).toMatchObject({ name: "Mix" });
  });

  it("reads the web player again when Spotify refuses a query's hash", async () => {
    const f = fakeSpotify({ refuseFirstHash: true });
    const app = await server(f.fetch);
    expect((await app.inject({ url: "/spotify/playlist/" + "p".repeat(22), headers: auth })).statusCode).toBe(200);
    expect(f.asked.filter((a) => a.url === "https://open.spotify.com/")).toHaveLength(2);
  });

  it("is a 502 when Spotify's page has no web player", async () => {
    const app = await server(async () => ({ status: 200, text: "<html>maintenance</html>" }));
    const res = await app.inject({ url: "/spotify/playlist/" + "p".repeat(22), headers: auth });
    expect([res.statusCode, res.json()]).toEqual([502, { error: "spotify" }]);
  });
});

describe("the admin page's Spotify account", () => {
  it("takes a cookies.txt with sp_dc only, and checks it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rondo-spotify-admin-"));
    const config = loadConfig({ API_TOKEN: TOKEN, YTDLP_BIN: "/nonexistent", LOG_LEVEL: "silent", COOKIES_FILE: join(dir, "cookies.txt"), CONFIG_FILE: join(dir, "config.json"), SPOTIFY_COOKIES_FILE: join(dir, "secrets/spotify-cookies.txt") });
    const { app, admin } = await buildApp(config, { spotifyFetch: fakeSpotify().fetch, newCode: () => "482913" });
    apps.push(app);
    expect(await admin.saveSpotifyCookies("not a cookies file")).toBeNull();
    expect(await admin.saveSpotifyCookies(COOKIES)).toEqual({ signedIn: true, expired: false, account: { name: "Pat", id: "pat1" } });
    expect(admin.spotifyState()).toMatchObject({ present: true, signedIn: true, account: { name: "Pat", id: "pat1" } });
    await admin.removeSpotifyCookies();
    expect(admin.spotifyState()).toMatchObject({ present: false, signedIn: null, account: null });
  });
});
