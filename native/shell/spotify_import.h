#pragma once
// A Spotify playlist on YouTube Music (the dashboard's Spotify page): any playlist whole, or the account's
// Liked Songs, read page by page through the Rondo server or direct mode (GET /spotify/playlist/<id>,
// docs/dev/server-api.md › Spotify; the account is the server's, or direct mode's on the dashboard).
// When neither can (an older server, Spotify changed something), Spotify's embed page gives a public
// playlist's first 100 songs. Each song is looked for on YouTube Music (title, artists and length) as it
// comes, the unsure ones left to the person, then downloaded to the card as a playlist (downloads.h)
// or made a playlist in the YouTube Music account. One import at a time; it lives until Rondo stops.

#include <stdint.h>

#include <string>
#include <vector>

#include "../core/api.h"

namespace rondo::shell {

struct ImportSong {
  std::string title, artists, album;  // artists: "A, B"
  int durationMs = 0;                 // 0 unknown
  enum State { Waiting, Found, Unsure, Missing, Failed } state = Waiting;  // Failed: couldn't look (connection)
  std::vector<Item> found;  // YouTube Music's songs (or videos), the best first (up to 4; core/song_match.h)
  int pick = -1;            // the one taken (-1: skipped)
};

struct SpotifyImport {
  std::string key;          // "spotify:<playlist id>", "spotify:liked": its downloaded playlist's
  std::string id;           // the playlist's id, "liked"
  std::string name, cover;  // the playlist's name, its picture's address
  std::vector<ImportSong> songs;
  int total = 0;            // the songs Spotify says it has (0 unknown)
  bool reading = false;     // its pages still coming
  // why not all of it came: "" all did; "old_server" or "spotify" (Spotify's embed page: the first 100);
  // "stopped" (a page after the first failed: the songs read before it); "most" (5000, a playlist's most)
  std::string limited;
  int done = 0;             // songs looked for so far
  bool running = false;
};

constexpr int kMostSongs = 5000;  // a YouTube Music playlist's most

// The playlist's id in what was pasted: open.spotify.com/(intl-xx/)playlist/<id>, spotify:playlist:<id>
// or the id; "liked" (Liked Songs) as it is; "" when it's none of them
std::string spotifyPlaylistId(const std::string& link);
// The first page's answer (GET /spotify/playlist/<id>?offset=0): 1 read (next: the next page's offset,
// -1 none), 0 not (why: words for the page), -1 the embed page instead (an older server, Spotify's
// web player unreadable: limited says which)
int readFirstPage(const std::string& id, int status, const std::string& body, SpotifyImport& out, int64_t& next, std::string& why);
// A public playlist's first 100 songs from Spotify's embed page. Blocking (the dashboard's thread).
bool readSpotifyEmbed(const std::string& id, SpotifyImport& out, std::string& why);

// On the UI thread:
// a new import, its songs looked for 3 at a time; next >= 0: its other pages read as it goes
void startImportMatching(SpotifyImport list, int64_t next = -1);
const SpotifyImport& spotifyImport();
bool setImportPick(int song, int pick);  // pick -1: skipped
void stopImport();
// the songs picked, downloaded to the card as a playlist of them (Playlists/YouTube Music/<name>.m3u8);
// false (why) with none picked
bool downloadImport(std::string& why);
// the songs picked as a private playlist in the YouTube Music account (the server's or direct mode's
// signed-in account): POST /music/playlists's body ("" none picked)
std::string importPlaylistBody();

}  // namespace rondo::shell
