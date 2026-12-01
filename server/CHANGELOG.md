# What's new in the Rondo server

The server's releases, newest first (tags `server-v<version>`, on the
[releases page](https://github.com/jarvissax/rondo/releases)). Until 3.0.1 the server shared Rondo's
version, and its changes are in Rondo's [CHANGELOG.md](../CHANGELOG.md).

## 3.11.0 (December 1, 2026)

New routes only: nothing an older Rondo asks changes.

- **Whole Spotify playlists** for the Rondo's Spotify import: `GET /spotify/playlist/<id>` reads a
  public playlist page by page, every song of it, rather than the first 100 that Spotify's embed page
  gives. The server reads Spotify the way its own web player at open.spotify.com does, with no
  developer app or API key. These are Spotify's private interfaces, so they can change without
  notice: when they do, the admin page's Activity says so and the Rondo falls back to the first 100.
- **Your Spotify account:** the admin page has a new **Spotify** section to upload a cookies.txt
  exported from a browser signed in to open.spotify.com, check it, replace it or remove it. With it the
  Rondo also imports your private playlists and your Liked Songs (`GET /spotify/playlist/liked`), and
  lists every playlist in your library (`GET /spotify/library`) and who you're signed in as
  (`GET /spotify/account`). The server only reads; it never changes anything in the account. The
  cookies are saved in `/data/secrets/spotify-cookies.txt` (`SPOTIFY_COOKIES_FILE`) and never logged or
  shown. Using Spotify this way isn't allowed by Spotify's terms for developers, and Spotify may block
  it.

## 3.10.0 (November 30, 2026)

- **720p for 60 fps videos:** `/s/<id>/298`, the 720p a video made at 60 frames a second has instead
  of 136 (H.264, 60 fps). Not in the MPD. Rondo doesn't ask for it after all: the Y1 shows about 3 of
  its pictures a second, so a 60 fps video plays its 480p (30 fps) there.

## 3.9.0 (November 30, 2026)

- **A new playlist in the YouTube Music account:** `POST /music/playlists {title, ids}` makes a private
  playlist of those songs (up to 5000) and answers its `id`, for Rondo 4.4's Spotify import. Needs
  cookies.txt (503 `no_cookies` without it; the code sign-in can't make one).
- **YouTube Music Premium's streams:** `/resolve` and `/s/` give Premium's Opus (774) and AAC (141),
  about 256 kb/s, when yt-dlp finds them (a Premium account's cookies, `YTDLP_USE_COOKIES=1`), for
  Rondo 4.4, which plays and downloads them first. New formats only: an older Rondo never asks.

## 3.8.1 (November 25, 2026)

- **How far a video was watched, with the code sign-in too:** home, subscriptions and history come
  from YouTube's TV app when the server is signed in with a code, and 3.8.0 left their red bar out;
  their videos now carry `watched` as well.

## 3.8.0 (November 25, 2026)

For Rondo 4.3.0, whose videos pick up where you left off. A new field only: nothing an older Rondo
asks changes.

- **How far a video was watched:** a YouTube video in YouTube's lists (home, subscriptions, history,
  search, related) carries `watched`, the account's progress as YouTube's red bar under its picture
  shows it (1–100), for Rondo 4.3.0, which opens a video it has no place for at about that point and
  draws the bar. A new field only: an older Rondo ignores it.

## 3.7.0 (November 25, 2026)

Podcasts, for Rondo 4.2.0. All new routes: nothing an older Rondo asks changes, and a Rondo older
than 4.2.0 works with it as before.

- **YouTube Music's podcasts**, for the Rondo that has them (all new routes; nothing an older Rondo
  asks changes): `GET /music/podcasts` (the account's saved shows, and how many episodes Episodes for
  Later and New Episodes hold), `/music/podcasts/later` and `/music/podcasts/new` (those two lists,
  paged), `/music/podcast/<id>` (a show: its header, whether it's saved, its episodes newest first,
  paged), `/music/episode/<id>` (an episode: its length, YouTube's chapters, how much of it the account
  has heard, whether it's in Episodes for Later) and `/music/search?type=podcast` or `type=episode`.
  `POST /music/podcast/<id>/save`, `/music/episode/<id>/later` and `/music/episode/<id>/played` save a
  show, put an episode in or out of Episodes for Later and mark it played or unplayed on the account,
  as YouTube Music's own buttons do, so the phone agrees. The account's need cookies.txt (the code
  sign-in's TV app has no podcasts). Episodes play through the same `/s/` streams as songs.
- **Home with podcasts:** `GET /music/home?podcasts=1` gives a show on a home shelf as a show and an
  episode as an episode. Without it nothing changes, except that a show's card (which YouTube Music's
  home can have) is left out instead of coming as a video that can't play.
- **RSS podcasts**, for the Rondo that has them (new routes only; nothing an older Rondo asks
  changes). The Rondo plays episodes straight from each podcast's own host; the server helps it read
  feeds: `GET /podcasts/feed?url=` reads a podcast's RSS feed and answers it compact (the show, and
  each episode's title, date, length, audio address and notes as plain text), a page at a time
  (`offset`, `limit`, `next`), or with `since=` only the episodes newer than the Rondo already has.
  A feed is kept in memory for 10 minutes, then asked again only if it changed (ETag,
  Last-Modified); nothing is written to disk. The server reads feeds only from addresses on the
  internet, never from its own network (redirects and changing DNS answers included), follows up to
  5 redirects, gives up after 30 s and refuses a feed over 60 MB.
- **Podcast search in Podcast Index:** `GET /podcasts/index/search?q=` finds shows in
  [Podcast Index](https://podcastindex.org) with the server's own free key, so podcast search on the
  Rondo finds shows there as well as in Apple's directory. The admin page has a new **Podcasts** page
  to paste the key and its secret, check that it works, replace it or remove it; the secret stays on
  the server and is never shown again or logged.

## 3.6.1 (November 24, 2026)

- **WhatsApp's words in the Rondo's language:** what the server writes itself for a WhatsApp chat
  comes in the language the Rondo speaks: a chat's last message ("Foto", "Mensaje de voz 0:12"),
  what a reply quotes, "Tú", "Alguien" and "Grupo", a contact or a poll without a name, and why a
  message wasn't sent. Quotes received before keep their English words.

## 3.6.0 (November 22, 2026)

- **The admin page speaks Spanish**, and any language in `lang/`: it starts in the browser's
  language when Rondo has it (English otherwise), and a language picker on the sign-in screen and
  under Admin account changes it for that browser. Its texts come from the same files as the Y1's
  and the dashboard's ([Translating Rondo](../docs/translating.md)); `GET /admin/lang/<code>` serves
  them.
- **YouTube in the Rondo's language:** a Rondo that speaks Spanish (Rondo 4.1.0's Settings ›
  Language) says so with each request, and the server asks YouTube in it: home and shelf names, view
  counts, dates and playlist names come in Spanish, and so do the server's own words ("49 canciones",
  "Música que te gusta"). Search stays in English, so it finds what it always found. A Rondo that
  says no language gets English, exactly as before. Song cards are told from videos by YouTube
  Music's own mark rather than the English word "Song".

## 3.5.1 (November 16, 2026)

- **Fixed: a chat with two new messages showed one unread.** WhatsApp's chat updates give the unread
  count as a step (one more), which the server took as the whole count; now each message counts once,
  a chat read on the phone goes to 0, and one marked unread there shows 1.
- **Mentions show names:** "@" and a number in a group message (more and more a private id rather
  than a phone number) shows the person's name when the server knows them, in the message, in a reply's
  quote and in the chat list.

## 3.5.0 (November 16, 2026)

- **Finding a video's streams takes half as long:** about 2 s instead of 4-5 s on a VPS, so a song
  or video the Rondo hasn't played before starts and downloads that much sooner. yt-dlp asks YouTube's
  visionos client first, which gives plain links (no player script to download and run), and asks
  again with its own choice of clients when that fails or misses the sound or the picture
  (`YTDLP_PLAYER_CLIENT=` in the server's environment leaves it to yt-dlp from the start). Each
  lookup's time is in the log.
- **yt-dlp's unpacked build:** it starts in about 0.65 s instead of 1.3 s (the one-file build unpacks
  itself on every run). The container installs it on the data volume and updates it from yt-dlp's
  nightly builds once a day, and the admin page's **Update yt-dlp** does the same
  (`infra/ytdlp-install.sh`); a server moves to it on its next start.
- **The next song is found ahead of time:** when the Rondo asks for a song's Up next, the server
  finds the streams of the song after it in the background. `/resolve/<id>?ahead=1` does that for
  any song or video and answers at once (Rondo 3.1.0 asks for the next song while one plays, and for
  the one you rest on in a list).
- **Home opens at once:** a home page older than 2 minutes is shown (for up to 15 more) while a fresh
  one loads; the same search within 2 minutes comes from memory.
- **The admin page's icons sit centered in their tiles** by how they look (as on the Rondo), and
  WhatsApp's logo is the size of the others.

## 3.4.0 (November 16, 2026)

- **Reacting from the Rondo** (Rondo 3.0.5): `POST /wa/chats/:jid/react` reacts to a message with
  any emoji, or takes your reaction back, and every message says your own reaction (`mine`).
- **Fixed: a reaction counted twice.** WhatsApp tells of a reaction twice, once without saying who
  sent it; the server now counts each person once, also for reactions it kept before.
- **The admin page's Overview is about your Rondo and this server:** "Everything works" means your
  Rondo is connected, and the picture shows the two of them. YouTube (which the Rondo may use
  directly) and WhatsApp keep their rows under Status, which say when they need something.
- **Update on the admin page works on a server first set up from a local build:** it moves the
  server to the published image.

## 3.3.0 (November 15, 2026)

- **WhatsApp** (Rondo 3.0.4). The server becomes one of your WhatsApp's linked devices, like
  WhatsApp Web, and keeps your chats, contacts and the photos, videos and voice messages they hold
  for the Y1, in `/data/whatsapp` on its volume. Link it on the admin page's new **WhatsApp**
  section: your number, then the code it shows typed on your phone (Linked devices › Link with
  phone number instead); it says whose WhatsApp it is and how many chats came over, and **Unlink**
  ends it and deletes what it kept. The server never shows you online and sends no notifications.
  Rondo reads and sends through new `/wa/` routes (chats, messages, contacts with their about,
  pictures, media, sending text, voice messages and photos or videos, and a feed of changes); see
  [docs/dev/server-api.md](../docs/dev/server-api.md). Your WhatsApp number never goes to the logs.
  WhatsApp's terms don't allow unofficial apps like this one, and WhatsApp may close accounts that
  use them.
- **The admin page:** **YouTube account** is now **YouTube**, and YouTube and WhatsApp show their own
  logos on their tiles; the Overview has a WhatsApp row; the seven sections fit the phone's tab bar.

## 3.2.0 (November 14, 2026)

- **YouTube Music downloads get their full details** (Rondo 3.0.3): `GET /music/song/:id` gives a
  song's artist, album, year, track number and cover, from its queue row and its album's page.
  Rondo works without it, but a song downloaded through an older server is named from its row,
  without its year and track number.

## 3.1.1 (November 12, 2026)

- **`/healthz` no longer sends the `api` number** that 3.1.0 added. Nothing reads it: Rondo tells
  whether a server is new enough from the server's version, against the oldest server it works with.
  Nothing else changes, so this update is optional.

## 3.1.0 (November 12, 2026)

- **A version of its own.** The server is released apart from Rondo on the Y1 from now on, so a
  Rondo release no longer asks you to update the server. The admin page's Overview says when a
  newer server is out.
- **`/healthz` says the server's version,** which Rondo checks against the oldest server it works
  with. (It also sends an `api` number, which nothing reads; 3.1.1 drops it.)
