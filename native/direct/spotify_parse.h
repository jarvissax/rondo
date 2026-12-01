// Reading Spotify's web player (spotify.h), the parts that need no network: host-tested in
// native/tests/host/spotify_test.cpp. The technique is SpotAPI's (github.com/Aran404/SpotAPI): the web
// player's page names its script, the script carries the secret its one-time codes come from and the
// hash of each query it asks, and a guest (or the account's) token from those reads what the web player
// reads. The server does the same in server/src/spotify.ts.
#pragma once
#include <yyjson.h>

#include <map>
#include <stdint.h>
#include <string>
#include <vector>

namespace rondo::direct::spotify {

// What the web player's script gives: its address (read again only when the page names another), the
// client version the page says, the newest one-time-code secret and every persisted query's hash
struct WebPlayer {
  std::string script, clientVersion, secret;
  int version = 0;
  std::map<std::string, std::string> hashes;  // "fetchPlaylist" -> sha256
};

// open.spotify.com's page: the client version (its appServerConfig) and the web player script's address
bool readHome(const std::string& html, std::string& clientVersion, std::string& script);
// The script: the newest secret (`secret: "…", version: 61`) and the queries' hashes
// (`"fetchPlaylist","query","<sha256>"`); false when it has no secret or no hashes
bool readScript(const std::string& js, WebPlayer& out);
// The one-time code Spotify's token asks for: RFC 6238 (SHA-1, 30 s, 6 digits) with the secret's key
// (each character's code XOR (its index % 33 + 9), the numbers written one after another)
std::string totpKey(const std::string& secret);
std::string hotp(const std::string& key, uint64_t counter);  // RFC 4226, 6 digits
std::string totp(const std::string& secret, int64_t unixSeconds);

// A cookies.txt's spotify.com cookies as a Cookie header ("sp_dc=…; sp_key=…"); "" without sp_dc
std::string cookieHeader(const std::string& text);

struct Song {
  std::string title, artists, album, id;  // artists "A, B"; id the track's ("" a local file)
  int64_t durationMs = 0;
};
// A page of a playlist (fetchPlaylist's playlistV2, fetchPlaylistContents's) or of Liked Songs
// (fetchLibraryTracks's me.library.tracks)
struct Page {
  std::string type;  // playlistV2's __typename: "Playlist", "NotFound", …
  std::string name, owner, cover;
  int64_t total = -1;
  int rows = 0;  // rows read, songs or not (episodes, local files): where the next page starts
  std::vector<Song> songs;
};
void readPlaylist(yyjson_val* playlistV2, Page& out);
void readLikedSongs(yyjson_val* tracks, Page& out);

// The account's library (libraryV3): its playlists, and Liked Songs' count when it's there
struct Listed {
  std::string id, name, owner, cover;
  int64_t total = -1;
};
struct LibraryPage {
  std::vector<Listed> playlists;
  int64_t likedTotal = -1, total = -1;
  int rows = 0;
};
void readLibrary(yyjson_val* libraryV3, LibraryPage& out);

// The routes' answers (docs/dev/server-api.md › Spotify)
std::string playlistJson(const std::string& id, int64_t offset, const Page& p, int64_t next);  // next -1: null
std::string libraryJson(int64_t likedTotal, const std::vector<Listed>& playlists);

// A playlist's id: 22 base62 characters
bool isPlaylistId(const std::string& id);

}  // namespace rondo::direct::spotify
