#pragma once
// A Spotify playlist on YouTube Music (the dashboard's YouTube page): read from a public playlist's link
// (Spotify's embed page, no account: its first 100 songs) or from a file exported from Spotify (the page
// reads it), each song looked for on YouTube Music (title, artists and length), the unsure ones left to
// the person, then downloaded to the card as a playlist (downloads.h) or made a playlist in the YouTube
// Music account. One import at a time; it lives until Rondo stops.

#include <string>
#include <vector>

#include "../core/api.h"

namespace rondo::shell {

struct ImportSong {
  std::string title, artists, album, isrc;  // artists: "A, B"
  int durationMs = 0;                       // 0 unknown (Spotify's own data download has no lengths)
  enum State { Waiting, Found, Unsure, Missing, Failed } state = Waiting;  // Failed: couldn't look (connection)
  std::vector<Item> found;  // YouTube Music's songs (or videos), the best first (up to 4; core/song_match.h)
  int pick = -1;            // the one taken (-1: skipped)
};

struct SpotifyImport {
  std::string key;          // "spotify:<playlist id>" (a link), "spotify-file:<name>" (a file): its downloaded playlist's
  std::string name, cover;  // the playlist's name, its picture's address
  std::vector<ImportSong> songs;
  bool limited = false;     // a link's playlist had more than the 100 songs Spotify's page gives
  int done = 0;             // songs looked for so far
  bool running = false;
};

// A public playlist's link (open.spotify.com/playlist/<id>, spotify:playlist:<id>): its name, picture and
// songs. Blocking (the dashboard's thread). why: words for the page when it fails.
bool readSpotifyLink(const std::string& link, SpotifyImport& out, std::string& why);

// On the UI thread:
void startImportMatching(SpotifyImport list);  // a new import, its songs looked for 3 at a time
const SpotifyImport& spotifyImport();
bool setImportPick(int song, int pick);  // pick -1: skipped
void stopImport();
// the songs picked, downloaded to the card as a playlist of them (Playlists/YouTube Music/<name>.m3u8);
// false (why) with none picked
bool downloadImport(std::string& why);
// the songs picked as a private playlist in the YouTube Music account (the server's or direct mode's
// signed-in account): POST /music/playlists's body ("" none picked)
std::string importPlaylistBody();
// a file's playlist (the page read it): its key from its name
std::string importFileKey(const std::string& name);

}  // namespace rondo::shell
