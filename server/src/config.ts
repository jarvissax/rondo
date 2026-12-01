// Runtime configuration, read once from the environment.

export interface Config {
  // the device token from the environment: used until a Rondo is connected on the admin page ("" = none)
  apiToken: string;
  // absolute base for stream URLs in manifests; "" = relative URLs, so they follow whatever address
  // the device used (a home server by IP, a domain, http or https)
  publicBase: string;
  // admin password hash and the paired device token hash (docs/dev/server-api.md)
  configFile: string;
  // behind Caddy: trust X-Forwarded-For/-Proto (a home server reached directly should not)
  trustProxy: boolean;
  cookiesFile: string;
  // the Spotify account the Spotify import reads private playlists and Liked Songs with (spotify.ts)
  spotifyCookiesFile: string;
  tvTokensFile: string;
  // ask GitHub (every 6 hours) whether a newer Rondo or yt-dlp is out; UPDATE_CHECK=0 turns it off
  updateCheck: boolean;
  // the updater container beside this server (serverUpdate.ts): its address, and the token file
  // the two share through a small volume
  updaterUrl: string;
  updaterTokenFile: string;
  ytdlpBin: string;
  // WhatsApp (whatsapp.ts): its link, chats and media on the data volume
  whatsappDir: string;
  port: number;
  logLevel: string;
  healthVideo: string;
  ytdlpUseCookies: boolean;
  // the YouTube client yt-dlp asks first ("" = yt-dlp's own choice): visionos gives plain links, so
  // yt-dlp skips YouTube's player script and its challenges (about 2.5 s a video instead of 5); a
  // video it doesn't fully cover is asked again with yt-dlp's own choice
  ytdlpPlayerClient: string;
  debugTtlS?: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const apiToken = env.API_TOKEN ?? "";
  if (apiToken && apiToken.length < 32) {
    throw new Error("API_TOKEN is shorter than 32 characters (leave it unset to connect a Rondo on the admin page)");
  }
  return {
    apiToken,
    publicBase: (env.PUBLIC_BASE ?? "").replace(/\/+$/, ""),
    configFile: env.CONFIG_FILE ?? "/data/config.json",
    trustProxy: env.TRUST_PROXY !== "0",
    cookiesFile: env.COOKIES_FILE ?? "/data/secrets/cookies.txt",
    spotifyCookiesFile: env.SPOTIFY_COOKIES_FILE ?? "/data/secrets/spotify-cookies.txt",
    // the admin page's "Sign in with a code" (tv.ts)
    tvTokensFile: env.TV_TOKENS_FILE ?? "/data/secrets/tv-oauth.json",
    updateCheck: env.UPDATE_CHECK !== "0",
    updaterUrl: env.UPDATER_URL ?? "http://rondo-updater:8080",
    updaterTokenFile: env.UPDATER_TOKEN_FILE ?? "/run/updater/token",
    ytdlpBin: env.YTDLP_BIN ?? "yt-dlp",
    whatsappDir: env.WHATSAPP_DIR ?? "/data/whatsapp",
    port: Number(env.PORT ?? 3000),
    logLevel: env.LOG_LEVEL ?? "info",
    healthVideo: env.HEALTH_VIDEO ?? "dQw4w9WgXcQ",
    // yt-dlp resolves anonymously (verified working); account cookies switch it to clients that
    // may need PO tokens. Turn on only if YouTube starts challenging the VPS (plan, risk 2).
    ytdlpUseCookies: env.YTDLP_USE_COOKIES === "1",
    ytdlpPlayerClient: env.YTDLP_PLAYER_CLIENT ?? "visionos",
    debugTtlS: env.DEBUG_TTL_S ? Number(env.DEBUG_TTL_S) : undefined,
  };
}
