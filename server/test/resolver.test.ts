import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { InvalidVideoId, parseCaptions, parseYtdlp, Resolver } from "../src/resolver.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/ytdlp-dQw4w9WgXcQ.json", import.meta.url), "utf8"));
const config = loadConfig({ API_TOKEN: "t".repeat(64), COOKIES_FILE: "/nonexistent" });

describe("parseYtdlp", () => {
  it("keeps 134, 135, 136, 140, 251 and the progressive 18 from the plain-https formats", () => {
    const v = parseYtdlp("dQw4w9WgXcQ", fixture);
    expect([...v.formats.keys()].sort((a, b) => a - b)).toEqual([18, 134, 135, 136, 140, 251]);
    expect(v.formats.get(18)).toMatchObject({ mimeType: "video/mp4", codecs: "avc1.42001E,mp4a.40.2" });
    expect(v.duration).toBe(213);
  });

  it("maps codecs, bitrate, size, length and expiry", () => {
    const v = parseYtdlp("dQw4w9WgXcQ", fixture);
    const f136 = v.formats.get(136)!;
    expect(f136).toMatchObject({ mimeType: "video/mp4", codecs: "avc1.4D401F", width: 1280, height: 720 });
    expect(f136.bitrate).toBe(993461);
    expect(f136.contentLength).toBe(26455880);
    expect(f136.expiresAt).toBe(1793370585 * 1000);
    expect(f136.httpHeaders["User-Agent"]).toMatch(/Mozilla/);
    expect(v.formats.get(140)).toMatchObject({ mimeType: "audio/mp4", codecs: "mp4a.40.2", audioSamplingRate: 44100 });
    expect(v.formats.get(251)).toMatchObject({ mimeType: "audio/webm", codecs: "opus", audioSamplingRate: 48000 });
  });

  it("falls back to 18 when no DASH formats exist", () => {
    const only18 = { ...fixture, formats: fixture.formats.filter((f: { format_id: string }) => f.format_id === "18") };
    expect([...parseYtdlp("dQw4w9WgXcQ", only18).formats.keys()]).toEqual([18]);
  });

  it("takes a dubbed video's original audio track, not a dub or the DRC copy", () => {
    const f140 = fixture.formats.find((f: { format_id: string }) => f.format_id === "140");
    const track = (format_id: string, language_preference: number, n: string) => ({ ...f140, format_id, language_preference, url: f140.url + "&n=" + n });
    const dubbed = { ...fixture, formats: [...fixture.formats.filter((f: { format_id: string }) => f.format_id !== "140"),
      track("140-drc", 10, "drc"), track("140-0", -1, "de"), track("140-9", 10, "original"), track("140-1", -1, "es")] };
    expect(parseYtdlp("dQw4w9WgXcQ", dubbed).formats.get(140)?.url).toMatch(/n=original$/);
    const onlyDrc = { ...fixture, formats: [...fixture.formats.filter((f: { format_id: string }) => f.format_id !== "140"), track("140-drc", 10, "drc")] };
    expect(parseYtdlp("dQw4w9WgXcQ", onlyDrc).formats.get(140)?.url).toMatch(/n=drc$/);
  });

  it("keeps Premium's 774 (Opus) and 141 (AAC) when a Premium account's cookies get them", () => {
    const f251 = fixture.formats.find((f: { format_id: string }) => f.format_id === "251");
    const f140 = fixture.formats.find((f: { format_id: string }) => f.format_id === "140");
    const premium = { ...fixture, formats: [...fixture.formats, { ...f251, format_id: "774", tbr: 256, url: f251.url + "&itag=774" }, { ...f140, format_id: "141", tbr: 256, url: f140.url + "&itag=141" }] };
    const v = parseYtdlp("dQw4w9WgXcQ", premium);
    expect(v.formats.get(774)).toMatchObject({ mimeType: "audio/webm", codecs: "opus", bitrate: 256000 });
    expect(v.formats.get(141)).toMatchObject({ mimeType: "audio/mp4", codecs: "mp4a.40.2" });
  });

  it("keeps 298, a 60 fps video's 720p (it has no 136), outside the MPD's list", () => {
    const f136 = fixture.formats.find((f: { format_id: string }) => f.format_id === "136");
    const hfr = { ...fixture, formats: [...fixture.formats.filter((f: { format_id: string }) => f.format_id !== "136"), { ...f136, format_id: "298", fps: 60, url: f136.url + "&itag=298" }] };
    const v = parseYtdlp("dQw4w9WgXcQ", hfr);
    expect(v.formats.has(136)).toBe(false);
    expect(v.formats.get(298)).toMatchObject({ mimeType: "video/mp4", width: 1280, height: 720 });
  });

  it("throws when nothing usable is there", () => {
    expect(() => parseYtdlp("dQw4w9WgXcQ", { formats: [] })).toThrow();
  });
});

describe("Resolver", () => {
  it("rejects ids that are not 11 YouTube characters", async () => {
    const r = new Resolver(config, async () => JSON.stringify(fixture));
    await expect(r.resolve("../etc/passwd")).rejects.toBeInstanceOf(InvalidVideoId);
  });

  it("runs yt-dlp once for concurrent requests and caches the result", async () => {
    let calls = 0;
    const r = new Resolver(config, async (args) => {
      calls++;
      expect(args).toContain("-J");
      expect(args.at(-1)).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
      await new Promise((ok) => setTimeout(ok, 20));
      // URLs that expire in an hour, so the cache entry is fresh
      const expire = Math.floor(Date.now() / 1000) + 3600;
      return JSON.stringify(fixture).replace(/expire=\d+/g, `expire=${expire}`);
    });
    await Promise.all([r.resolve("dQw4w9WgXcQ"), r.resolve("dQw4w9WgXcQ")]);
    await r.resolve("dQw4w9WgXcQ");
    expect(calls).toBe(1);
    r.invalidate("dQw4w9WgXcQ");
    await r.resolve("dQw4w9WgXcQ");
    expect(calls).toBe(2);
  });

  it("re-resolves when the URLs are within 10 minutes of expiry", async () => {
    let calls = 0;
    const r = new Resolver(config, async () => {
      calls++;
      const expire = Math.floor(Date.now() / 1000) + 5 * 60;
      return JSON.stringify(fixture).replace(/expire=\d+/g, `expire=${expire}`);
    });
    await r.resolve("dQw4w9WgXcQ");
    await r.resolve("dQw4w9WgXcQ");
    expect(calls).toBe(2);
  });
});

describe("Resolver's clients", () => {
  const fresh = (j: object) => JSON.stringify(j).replace(/expire=\d+/g, `expire=${Math.floor(Date.now() / 1000) + 3600}`);
  const clientOf = (args: string[]) => /player_client=(\w+)/.exec(args.find((a) => a.startsWith("youtube:")) ?? "")?.[1] ?? "default";
  const noSound = { ...fixture, formats: fixture.formats.filter((f: { format_id: string }) => !/^(140|251)/.test(f.format_id)) };

  it("asks visionos first and keeps its answer when it has the sound and a picture", async () => {
    const asked: string[] = [];
    const r = new Resolver(config, async (args) => (asked.push(clientOf(args)), fresh(fixture)));
    expect((await r.resolve("dQw4w9WgXcQ")).formats.has(251)).toBe(true);
    expect(asked).toEqual(["visionos"]);
  });

  it("asks yt-dlp's own clients when visionos fails or misses the sound", async () => {
    for (const first of [async () => Promise.reject(new Error("ERROR: no formats")), async () => fresh(noSound)]) {
      const asked: string[] = [];
      const r = new Resolver(config, async (args) => (asked.push(clientOf(args)), clientOf(args) === "visionos" ? first() : fresh(fixture)));
      expect((await r.resolve("dQw4w9WgXcQ")).formats.has(140)).toBe(true);
      expect(asked).toEqual(["visionos", "default"]);
    }
  });

  it("leaves the choice to yt-dlp with YTDLP_PLAYER_CLIENT empty", async () => {
    const asked: string[] = [];
    const own = loadConfig({ API_TOKEN: "t".repeat(64), COOKIES_FILE: "/nonexistent", YTDLP_PLAYER_CLIENT: "" });
    await new Resolver(own, async (args) => (asked.push(clientOf(args)), fresh(fixture))).resolve("dQw4w9WgXcQ");
    expect(asked).toEqual(["default"]);
  });

  it("resolves ahead one video at a time, and not one it already has", async () => {
    let running = 0, most = 0;
    const done: string[] = [];
    const r = new Resolver(config, async (args) => {
      most = Math.max(most, ++running);
      await new Promise((ok) => setTimeout(ok, 10));
      running--;
      done.push(args.at(-1)!.slice(-11));
      return fresh(fixture);
    });
    await r.resolve("aaaaaaaaaaa");
    r.ahead("aaaaaaaaaaa");
    r.ahead("bbbbbbbbbbb");
    r.ahead("ccccccccccc");
    r.ahead("bbbbbbbbbbb");
    await new Promise((ok) => setTimeout(ok, 80));
    expect(done).toEqual(["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"]);
    expect(most).toBe(1);
  });
});

describe("parseCaptions", () => {
  it("keeps the video's own tracks and the speech recognition's original, not its translations", () => {
    const vtt = (q: string, name: string) => [{ ext: "json3", url: `j${q}`, name }, { ext: "vtt", url: `v${q}`, name }];
    const tracks = parseCaptions(
      { en: vtt("en", "English"), live_chat: vtt("chat", "Chat") },
      { "az-orig": vtt("az", "Azerbaijani (Original)"), az: vtt("az2", "Azerbaijani"), en: vtt("t", "English") },
    );
    expect(tracks).toEqual([
      { id: "en", lang: "en", name: "English", auto: false, url: "ven" },
      { id: "az.auto", lang: "az", name: "Azerbaijani (auto-generated)", auto: true, url: "vaz" },
    ]);
  });
  it("is empty without subtitles", () => {
    expect(parseCaptions(undefined, undefined)).toEqual([]);
  });
});
