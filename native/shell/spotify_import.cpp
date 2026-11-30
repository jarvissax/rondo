#include "spotify_import.h"

#include <curl/curl.h>
#include <yyjson.h>

#include <algorithm>
#include <cstdlib>
#include <cstring>

#include "../core/fold.h"
#include "../core/lang.h"
#include "../core/net.h"
#include "../core/song_match.h"
#include "app.h"
#include "downloads.h"

namespace rondo::shell {
namespace {

SpotifyImport g_import;
uint32_t g_generation = 0;
int g_inFlight = 0;
size_t g_next = 0;  // the next song to look for

size_t collect(char* p, size_t s, size_t n, void* out) {
  std::string* b = static_cast<std::string*>(out);
  if (b->size() + s * n > (4u << 20)) return 0;  // Spotify's page is under 300 KB
  b->append(p, s * n);
  return s * n;
}

std::string str(yyjson_val* o, const char* k) {
  yyjson_val* v = yyjson_obj_get(o, k);
  return yyjson_is_str(v) ? std::string(yyjson_get_str(v), yyjson_get_len(v)) : std::string();
}

// the playlist's id in a link: open.spotify.com/(intl-xx/)playlist/<id>, spotify:playlist:<id>
std::string playlistId(const std::string& link) {
  size_t at = link.find("playlist/");
  size_t skip = 9;
  if (at == std::string::npos) at = link.find("playlist:"), skip = 9;
  if (at == std::string::npos) return "";
  std::string id;
  for (size_t i = at + skip; i < link.size() && isalnum((unsigned char)link[i]) && id.size() < 40; i++) id += link[i];
  return id.size() >= 16 ? id : "";
}

match::Wanted wanted(const ImportSong& s) { return {s.title, s.artists, s.durationMs}; }

void matchNext();

// a search's answer for song i: its songs (or, when none of them was sure, its videos: an official one
// is there when the song isn't) scored, the best 4 kept
void looked(uint32_t gen, size_t i, bool videos, int status, const std::string& body) {
  if (gen != g_generation || i >= g_import.songs.size()) return;
  ImportSong& s = g_import.songs[i];
  if (status == 200) {
    ItemsPage page;
    parseItems(body, page);
    for (const Item& it : page.items) {
      if (it.id.empty() || it.kind != (videos ? "video" : "song")) continue;
      bool had = false;
      for (const Item& f : s.found) had = had || f.id == it.id;
      if (!had) s.found.push_back(it);
    }
  }
  auto scoreOf = [&s](const Item& it) { return match::score(wanted(s), {it.title, it.subtitle, it.durationSec, it.kind == "video"}); };
  std::stable_sort(s.found.begin(), s.found.end(), [&](const Item& a, const Item& b) { return scoreOf(a) > scoreOf(b); });
  while (!s.found.empty() && (s.found.size() > 4 || scoreOf(s.found.back()) < match::kLike)) s.found.pop_back();
  int best = s.found.empty() ? 0 : scoreOf(s.found[0]);
  if (!videos && best < match::kSure && status != 0) {  // not sure yet: its videos too
    uint32_t g = g_generation;
    g_core.get("/music/search?type=video&q=" + Api::escape(match::query(wanted(s))), 600000,
               [g, i](int st, const std::string& b) { looked(g, i, true, st, b); });
    return;
  }
  g_inFlight--;
  s.state = best >= match::kSure ? ImportSong::Found : !s.found.empty() ? ImportSong::Unsure : status == 0 ? ImportSong::Failed : ImportSong::Missing;
  s.pick = s.found.empty() ? -1 : 0;
  g_import.done++;
  matchNext();
}

void matchNext() {
  while (g_inFlight < 3 && g_next < g_import.songs.size()) {
    size_t i = g_next++;
    uint32_t gen = g_generation;
    g_inFlight++;
    g_core.get("/music/search?type=song&q=" + Api::escape(match::query(wanted(g_import.songs[i]))), 600000,
               [gen, i](int status, const std::string& body) { looked(gen, i, false, status, body); });
  }
  if (g_inFlight == 0 && g_next >= g_import.songs.size()) g_import.running = false;
}

std::vector<Item> picked() {
  std::vector<Item> out;
  for (const ImportSong& s : g_import.songs)
    if (s.pick >= 0 && s.pick < int(s.found.size())) out.push_back(s.found[size_t(s.pick)]);
  return out;
}

std::string jq(const std::string& v) {
  std::string o = "\"";
  for (unsigned char c : v) {
    if (c == '"' || c == '\\') o += '\\', o += char(c);
    else if (c < 0x20) o += ' ';
    else o += char(c);
  }
  return o + "\"";
}

}  // namespace

bool readSpotifyLink(const std::string& link, SpotifyImport& out, std::string& why) {
  std::string id = playlistId(link);
  if (id.empty()) {
    why = tr("spotify.notALink");
    return false;
  }
  std::string body;
  CURL* c = curl_easy_init();
  long status = 0;
  if (c) {
    // the page a website embeds: a browser's, or Spotify gives a smaller one
    curl_easy_setopt(c, CURLOPT_URL, ("https://open.spotify.com/embed/playlist/" + id).c_str());
    curl_easy_setopt(c, CURLOPT_USERAGENT, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15");
    curl_easy_setopt(c, CURLOPT_ACCEPT_ENCODING, "");
    curl_easy_setopt(c, CURLOPT_FOLLOWLOCATION, 1L);
    curl_easy_setopt(c, CURLOPT_MAXREDIRS, 3L);
    curl_easy_setopt(c, CURLOPT_CONNECTTIMEOUT, 15L);
    curl_easy_setopt(c, CURLOPT_TIMEOUT, 30L);
    curl_easy_setopt(c, CURLOPT_NOSIGNAL, 1L);
    curl_easy_setopt(c, CURLOPT_WRITEFUNCTION, collect);
    curl_easy_setopt(c, CURLOPT_WRITEDATA, &body);
    net::trust(c, true);
    if (curl_easy_perform(c) == CURLE_OK) curl_easy_getinfo(c, CURLINFO_RESPONSE_CODE, &status);
    curl_easy_cleanup(c);
  }
  if (status == 0) {
    why = tr("spotify.noConnection");
    return false;
  }
  if (status != 200) {
    why = tr("spotify.notFound");
    return false;
  }
  const char* tag = "<script id=\"__NEXT_DATA__\"";
  size_t at = body.find(tag), open = at == std::string::npos ? at : body.find('>', at), close = open == std::string::npos ? open : body.find("</script>", open);
  yyjson_doc* d = close == std::string::npos ? nullptr : yyjson_read(body.data() + open + 1, close - open - 1, 0);
  yyjson_val* e = d ? yyjson_ptr_get(yyjson_doc_get_root(d), "/props/pageProps/state/data/entity") : nullptr;
  if (!e) {
    if (d) yyjson_doc_free(d);
    why = tr("spotify.unreadable");
    return false;
  }
  out = SpotifyImport();
  out.key = "spotify:" + id;
  out.name = str(e, "name");
  if (out.name.empty()) out.name = str(e, "title");
  if (out.name.empty()) out.name = "Spotify";
  if (yyjson_val* src = yyjson_ptr_get(e, "/coverArt/sources/0")) out.cover = str(src, "url");
  size_t i, n;
  yyjson_val* t;
  yyjson_arr_foreach(yyjson_obj_get(e, "trackList"), i, n, t) {
    ImportSong s;
    s.title = str(t, "title"), s.artists = str(t, "subtitle");
    yyjson_val* ms = yyjson_obj_get(t, "duration");
    s.durationMs = yyjson_is_num(ms) ? int(yyjson_get_num(ms)) : 0;
    if (!s.title.empty()) out.songs.push_back(std::move(s));
  }
  yyjson_doc_free(d);
  out.limited = out.songs.size() >= 100;  // Spotify's page stops at 100
  if (out.songs.empty()) {
    why = tr("spotify.empty");
    return false;
  }
  return true;
}

void startImportMatching(SpotifyImport list) {
  g_generation++;
  g_import = std::move(list);
  g_import.done = 0;
  g_import.running = true;
  g_inFlight = 0;
  g_next = 0;
  for (ImportSong& s : g_import.songs) s.state = ImportSong::Waiting, s.found.clear(), s.pick = -1;
  matchNext();
}

const SpotifyImport& spotifyImport() { return g_import; }

bool setImportPick(int song, int pick) {
  if (song < 0 || song >= int(g_import.songs.size())) return false;
  ImportSong& s = g_import.songs[size_t(song)];
  if (pick < -1 || pick >= int(s.found.size())) return false;
  s.pick = pick;
  return true;
}

void stopImport() {
  g_generation++;
  g_import = SpotifyImport();
  g_inFlight = 0;
  g_next = 0;
}

bool downloadImport(std::string& why) {
  std::vector<Item> songs = picked();
  if (songs.empty()) {
    why = tr("spotify.nonePicked");
    return false;
  }
  downloadSongList(g_import.key, g_import.name, songs);
  return true;
}

std::string importPlaylistBody() {
  std::vector<Item> songs = picked();
  if (songs.empty()) return "";
  std::string ids;
  for (const Item& s : songs) ids += (ids.empty() ? "" : ",") + jq(s.id);
  return "{\"title\":" + jq(g_import.name) + ",\"ids\":[" + ids + "]}";
}

std::string importFileKey(const std::string& name) { return "spotify-file:" + fold(name); }

}  // namespace rondo::shell
