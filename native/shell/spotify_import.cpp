#include "spotify_import.h"

#include <curl/curl.h>
#include <yyjson.h>

#include <algorithm>
#include <cstdlib>
#include <cstring>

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
  if (g_inFlight == 0 && g_next >= g_import.songs.size() && !g_import.reading) g_import.running = false;
}

std::string text(yyjson_val* o, const char* k) { return str(o, k); }

// a page of GET /spotify/playlist/<id>: its songs added (up to a playlist's most); false when it isn't one
bool addPage(const std::string& body, SpotifyImport& to, int64_t& next, bool first) {
  next = -1;
  yyjson_doc* d = yyjson_read(body.data(), body.size(), 0);
  yyjson_val* root = d ? yyjson_doc_get_root(d) : nullptr;
  yyjson_val* songs = yyjson_obj_get(root, "songs");
  if (!yyjson_is_arr(songs)) {
    if (d) yyjson_doc_free(d);
    return false;
  }
  if (first) {
    to.name = text(root, "name"), to.cover = text(root, "cover");
    yyjson_val* t = yyjson_obj_get(root, "total");
    to.total = yyjson_is_num(t) ? int(yyjson_get_num(t)) : 0;
  }
  size_t i, n;
  yyjson_val* v;
  yyjson_arr_foreach(songs, i, n, v) {
    if (int(to.songs.size()) >= kMostSongs) break;
    ImportSong s;
    s.title = text(v, "title"), s.artists = text(v, "artists"), s.album = text(v, "album");
    yyjson_val* ms = yyjson_obj_get(v, "durationMs");
    s.durationMs = yyjson_is_num(ms) ? int(yyjson_get_num(ms)) : 0;
    if (!s.title.empty()) to.songs.push_back(std::move(s));
  }
  yyjson_val* nx = yyjson_obj_get(root, "next");
  if (yyjson_is_num(nx)) next = int64_t(yyjson_get_num(nx));
  yyjson_doc_free(d);
  if (next >= 0 && int(to.songs.size()) >= kMostSongs) next = -1, to.limited = "most";
  return true;
}

std::string pagePath(const std::string& id, int64_t offset) {
  return "/spotify/playlist/" + id + "?offset=" + std::to_string(offset) + "&limit=200";
}

// the playlist's next page, its songs looked for as they come
void readNext(uint32_t gen, std::string id, int64_t offset) {
  g_core.get(pagePath(id, offset), 0, [gen, id](int status, const std::string& body) {
    if (gen != g_generation) return;
    int64_t next = -1;
    size_t had = g_import.songs.size();
    if (status != 200 || !addPage(body, g_import, next, false)) {
      fprintf(stderr, "rondo: Spotify: a page of %s didn't come (HTTP %d): %zu songs\n", id.c_str(), status, had);
      g_import.limited = "stopped";
      next = -1;
    }
    for (size_t i = had; i < g_import.songs.size(); i++) g_import.songs[i].state = ImportSong::Waiting;
    if (next >= 0) readNext(gen, id, next);
    else g_import.reading = false;
    matchNext();
  });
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

std::string spotifyPlaylistId(const std::string& link) {
  std::string l = link;
  while (!l.empty() && isspace((unsigned char)l.back())) l.pop_back();
  while (!l.empty() && isspace((unsigned char)l[0])) l.erase(0, 1);
  if (l == "liked") return l;
  size_t at = l.find("playlist/");
  if (at == std::string::npos) at = l.find("playlist:");
  size_t from = at == std::string::npos ? 0 : at + 9;
  std::string id;
  for (size_t i = from; i < l.size() && isalnum((unsigned char)l[i]) && id.size() < 40; i++) id += l[i];
  if (at == std::string::npos && id.size() != l.size()) return "";  // not a link, and not an id alone
  return id.size() == 22 ? id : "";
}

int readFirstPage(const std::string& id, int status, const std::string& body, SpotifyImport& out, int64_t& next, std::string& why) {
  out = SpotifyImport();
  out.id = id;
  out.key = "spotify:" + id;
  bool liked = id == "liked";
  if (status == 200 && addPage(body, out, next, true)) {
    if (liked || out.name.empty()) out.name = liked ? tr("spotify.likedSongs") : "Spotify";
    if (out.songs.empty()) return why = tr("spotify.empty"), 0;
    return 1;
  }
  bool ours = body.find("\"error\":\"") != std::string::npos && body.find("\"error\":\"Not Found\"") == std::string::npos;
  if (status == 0) return why = tr("spotify.noConnection"), 0;
  if (status == 404 && ours) return why = tr("spotify.notFound"), 0;
  if (status == 403) return why = tr(liked ? "spotify.signInForLiked" : "spotify.notFound"), 0;
  if (status == 400) return why = tr("spotify.notALink"), 0;
  // an older server (no such route), or Spotify's web player unreadable: the embed page
  fprintf(stderr, "rondo: Spotify: %s didn't read (HTTP %d): its embed page instead\n", id.c_str(), status);
  if (liked) return why = tr(status == 404 ? "spotify.needsNewerServer" : "spotify.unreadable"), 0;
  out.limited = status == 404 ? "old_server" : "spotify";
  return -1;
}

bool readSpotifyEmbed(const std::string& id, SpotifyImport& out, std::string& why) {
  std::string limited = out.limited;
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
  out.id = id;
  out.key = "spotify:" + id;
  out.limited = limited.empty() ? "spotify" : limited;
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
  out.total = int(out.songs.size());
  if (out.songs.size() < 100) out.limited.clear();  // Spotify's page stops at 100: under it, that's all of them
  if (out.songs.empty()) {
    why = tr("spotify.empty");
    return false;
  }
  return true;
}

void startImportMatching(SpotifyImport list, int64_t next) {
  g_generation++;
  g_import = std::move(list);
  g_import.done = 0;
  g_import.running = true;
  g_import.reading = next >= 0;
  g_inFlight = 0;
  g_next = 0;
  for (ImportSong& s : g_import.songs) s.state = ImportSong::Waiting, s.found.clear(), s.pick = -1;
  if (next >= 0) readNext(g_generation, g_import.id, next);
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

}  // namespace rondo::shell
