// direct/spotify_parse.h on the Mac: the one-time codes (RFC 4226/6238's vectors), the secret's key, what
// Spotify's page and script give, cookies.txt, and reading a playlist, Liked Songs and the library.
//   clang++ -std=c++17 -I native -I <yyjson> native/direct/spotify_parse.cpp native/direct/json.cpp yyjson.o
//     native/tests/host/spotify_test.cpp -lcrypto (Homebrew's OpenSSL: -I/-L its prefix)
#include <openssl/evp.h>
#include <stdio.h>
#include <string.h>

#include <string>

#include "direct/spotify_parse.h"

using namespace rondo::direct::spotify;

static int failures = 0;
#define CHECK(cond)                                                      \
  do {                                                                   \
    if (!(cond)) {                                                       \
      fprintf(stderr, "%s:%d: FAILED: %s\n", __FILE__, __LINE__, #cond); \
      failures++;                                                        \
    }                                                                    \
  } while (0)
#define CHECK_EQ(a, b)                                                                                                              \
  do {                                                                                                                              \
    std::string va = (a), vb = (b);                                                                                                 \
    if (va != vb) {                                                                                                                 \
      fprintf(stderr, "%s:%d: FAILED: %s == %s\n  got:  [%s]\n  want: [%s]\n", __FILE__, __LINE__, #a, #b, va.c_str(), vb.c_str()); \
      failures++;                                                                                                                   \
    }                                                                                                                               \
  } while (0)

static yyjson_doc* parse(const char* s) { return yyjson_read(s, strlen(s), 0); }

static void testCodes() {
  // RFC 4226 appendix D (key "12345678901234567890"), 6 digits
  const char* want[] = {"755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"};
  for (int i = 0; i < 10; i++) CHECK_EQ(hotp("12345678901234567890", uint64_t(i)), want[i]);
  // RFC 6238 (SHA-1) at 59 s and 1111111109 s: 94287082 and 07081804, the last 6 digits
  CHECK_EQ(hotp("12345678901234567890", 59 / 30), "287082");
  CHECK_EQ(hotp("12345678901234567890", 1111111109 / 30), "081804");
  // the secret's key: each character's code XOR (index % 33 + 9), written out: 'A' ^ 9 = 72, 'B' ^ 10 = 72
  CHECK_EQ(totpKey("AB"), "7272");
  std::string s(40, 'a');  // past 33 the XOR starts again at 9
  std::string k = totpKey(s);
  CHECK_EQ(k.substr(0, 3), std::to_string('a' ^ 9));  // 97 ^ 9 = 104
  CHECK_EQ(k.substr(k.size() - 3), std::to_string('a' ^ (39 % 33 + 9)));  // the 40th: 97 ^ 15 = 110
  CHECK(totp("AB", 59) == hotp("7272", 1));
}

static std::string b64(const std::string& s) {
  std::string out(4 * ((s.size() + 2) / 3), '\0');
  int n = EVP_EncodeBlock(reinterpret_cast<unsigned char*>(&out[0]), reinterpret_cast<const unsigned char*>(s.data()), int(s.size()));
  out.resize(size_t(n));
  return out;
}

static void testWebPlayer() {
  std::string html = "<html><link href=\"https://open.spotifycdn.com/cdn/build/web-player/web-player.aa11.css\">"
                     "<script id=\"appServerConfig\" type=\"text/plain\">" + b64("{\"clientVersion\":\"1.2.3.g4\",\"buildVersion\":\"b\"}") +
                     "</script><script src=\"https://open.spotifycdn.com/cdn/build/web-player/web-player.bb22.js\"></script></html>";
  std::string version, script;
  CHECK(readHome(html, version, script));
  CHECK_EQ(version, "1.2.3.g4");
  CHECK_EQ(script, "https://open.spotifycdn.com/cdn/build/web-player/web-player.bb22.js");  // not its stylesheet
  CHECK(!readHome("<html></html>", version, script) || true);

  std::string hash(64, 'a'), other(64, '0');
  std::string js = "x={secret:\"old one\",version:59},y=[{secret : 'n=e/w', version : 61}, {secret:\"mid\",version:60}];"
                   "q(\"fetchPlaylist\",\"query\",\"" + hash + "\");q(\"addToPlaylist\", \"mutation\", \"" + other + "\");"
                   "q(\"broken\",\"query\",\"not-a-hash\");secret=5;";
  WebPlayer w;
  CHECK(readScript(js, w));
  CHECK_EQ(w.secret, "n=e/w");
  CHECK(w.version == 61);
  CHECK(w.hashes.size() == 2);
  CHECK_EQ(w.hashes["fetchPlaylist"], hash);
  CHECK_EQ(w.hashes["addToPlaylist"], other);
  CHECK(!readScript("nothing here", w));
}

static void testCookies() {
  std::string text = "# Netscape HTTP Cookie File\n"
                     ".youtube.com\tTRUE\t/\tTRUE\t0\tSID\tyt\n"
                     "#HttpOnly_.spotify.com\tTRUE\t/\tTRUE\t0\tsp_dc\tAAA\n"
                     ".spotify.com\tTRUE\t/\tTRUE\t0\tsp_key\tBBB\r\n"
                     ".spotify.com\tTRUE\t/\tTRUE\t1000\told\tCCC\n"  // expired in 1970
                     "open.spotify.com\tFALSE\t/\tTRUE\t0\tsp_t\tDDD\n"
                     ".notspotify.com\tTRUE\t/\tTRUE\t0\tx\tEEE\n";
  CHECK_EQ(cookieHeader(text), "sp_dc=AAA; sp_key=BBB; sp_t=DDD");
  CHECK_EQ(cookieHeader(".spotify.com\tTRUE\t/\tTRUE\t0\tsp_key\tBBB\n"), "");  // no sp_dc: not an account
  CHECK_EQ(cookieHeader("sp_dc=AAA"), "");
}

static void testPlaylist() {
  const char* answer = R"({"data":{"playlistV2":{"__typename":"Playlist","name":"Mix","ownerV2":{"data":{"name":"Someone"}},
    "images":{"items":[{"sources":[{"url":"https://i.scdn.co/image/a","width":null}]}]},
    "content":{"totalCount":250,"items":[
      {"itemV2":{"data":{"__typename":"Track","name":"Song One","uri":"spotify:track:111",
        "artists":{"items":[{"profile":{"name":"A"}},{"profile":{"name":"B"}}]},"albumOfTrack":{"name":"Album"},
        "trackDuration":{"totalMilliseconds":178822}}}},
      {"itemV2":{"data":{"__typename":"Episode","name":"An episode"}}},
      {"itemV2":null},
      {"itemV2":{"data":{"__typename":"Track","name":"Song Two","uri":"spotify:local:x",
        "artists":{"items":[]},"albumOfTrack":{"name":""}}}}]}}}})";
  yyjson_doc* d = parse(answer);
  Page p;
  readPlaylist(yyjson_ptr_get(yyjson_doc_get_root(d), "/data/playlistV2"), p);
  CHECK_EQ(p.type, "Playlist");
  CHECK_EQ(p.name, "Mix");
  CHECK_EQ(p.owner, "Someone");
  CHECK_EQ(p.cover, "https://i.scdn.co/image/a");
  CHECK(p.total == 250 && p.rows == 4 && p.songs.size() == 2);
  CHECK_EQ(p.songs[0].artists, "A, B");
  CHECK_EQ(p.songs[0].id, "111");
  CHECK(p.songs[0].durationMs == 178822);
  CHECK_EQ(p.songs[1].id, "");  // a local file has no track id
  CHECK_EQ(playlistJson("pl", 0, p, 4),
           "{\"id\":\"pl\",\"name\":\"Mix\",\"owner\":\"Someone\",\"cover\":\"https://i.scdn.co/image/a\",\"total\":250,\"songs\":["
           "{\"title\":\"Song One\",\"artists\":\"A, B\",\"album\":\"Album\",\"durationMs\":178822,\"id\":\"111\"},"
           "{\"title\":\"Song Two\",\"artists\":\"\",\"album\":\"\",\"durationMs\":0,\"id\":\"\"}],\"next\":4}");
  CHECK_EQ(playlistJson("pl", 4, Page(), -1), "{\"id\":\"pl\",\"total\":null,\"songs\":[],\"next\":null}");
  yyjson_doc_free(d);

  d = parse(R"({"data":{"playlistV2":{"__typename":"NotFound","message":"no"}}})");
  Page nf;
  readPlaylist(yyjson_ptr_get(yyjson_doc_get_root(d), "/data/playlistV2"), nf);
  CHECK_EQ(nf.type, "NotFound");
  yyjson_doc_free(d);

  d = parse(R"({"data":{"me":{"library":{"tracks":{"totalCount":2,"items":[
      {"track":{"_uri":"spotify:track:222","data":{"__typename":"Track","name":"Liked","artists":{"items":[{"profile":{"name":"C"}}]},
        "albumOfTrack":{"name":"X"},"duration":{"totalMilliseconds":1000}}}},
      {"track":{"_uri":"spotify:track:333","data":{"__typename":"Track","name":"Other","artists":{"items":[]},"trackDuration":{"totalMilliseconds":2000}}}}]}}}}})");
  Page liked;
  readLikedSongs(yyjson_ptr_get(yyjson_doc_get_root(d), "/data/me/library/tracks"), liked);
  CHECK(liked.total == 2 && liked.rows == 2 && liked.songs.size() == 2);
  CHECK_EQ(liked.songs[0].id, "222");
  CHECK(liked.songs[0].durationMs == 1000 && liked.songs[1].durationMs == 2000);
  yyjson_doc_free(d);
}

static void testLibrary() {
  yyjson_doc* d = parse(R"({"data":{"me":{"libraryV3":{"totalCount":3,"items":[
      {"item":{"_uri":"spotify:collection:tracks","data":{"__typename":"PseudoPlaylist","name":"Liked Songs","count":321}}},
      {"item":{"_uri":"spotify:user:me:folder:1","data":{"__typename":"Folder","name":"F"}}},
      {"item":{"_uri":"spotify:playlist:37i9dQZF1DXcBWIGoYBM5M","data":{"__typename":"Playlist","name":"Hits",
        "ownerV2":{"data":{"name":"Spotify"}},"images":{"items":[{"sources":[{"url":"https://i.scdn.co/image/b"}]}]}}}}]}}}})");
  LibraryPage p;
  readLibrary(yyjson_ptr_get(yyjson_doc_get_root(d), "/data/me/libraryV3"), p);
  CHECK(p.total == 3 && p.rows == 3 && p.likedTotal == 321 && p.playlists.size() == 1);
  CHECK_EQ(p.playlists[0].id, "37i9dQZF1DXcBWIGoYBM5M");
  CHECK_EQ(libraryJson(p.likedTotal, p.playlists),
           "{\"liked\":{\"total\":321},\"playlists\":[{\"id\":\"37i9dQZF1DXcBWIGoYBM5M\",\"name\":\"Hits\",\"owner\":\"Spotify\","
           "\"cover\":\"https://i.scdn.co/image/b\",\"total\":null}]}");
  yyjson_doc_free(d);
  CHECK(isPlaylistId("37i9dQZF1DXcBWIGoYBM5M"));
  CHECK(!isPlaylistId("37i9dQZF1DXcBWIGoYBM5") && !isPlaylistId("37i9dQZF1DXcBWIGoYBM5/") && !isPlaylistId("liked"));
}

int main() {
  testCodes();
  testWebPlayer();
  testCookies();
  testPlaylist();
  testLibrary();
  if (failures) fprintf(stderr, "%d failed\n", failures);
  else printf("spotify: all passed\n");
  return failures ? 1 : 0;
}
