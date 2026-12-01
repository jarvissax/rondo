// spotify_parse.h.
#include "spotify_parse.h"

#include <ctype.h>
#include <openssl/evp.h>
#include <openssl/hmac.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "json.h"

namespace rondo::direct::spotify {
namespace {

size_t skipSpace(const std::string& s, size_t i) {
  while (i < s.size() && isspace((unsigned char)s[i])) i++;
  return i;
}

std::string base64(const std::string& in) {
  std::string clean;
  for (char c : in)
    if (!isspace((unsigned char)c)) clean += c;
  if (clean.empty() || clean.size() % 4) return "";
  std::string out(clean.size() / 4 * 3, '\0');
  int n = EVP_DecodeBlock(reinterpret_cast<unsigned char*>(&out[0]), reinterpret_cast<const unsigned char*>(clean.data()), int(clean.size()));
  if (n < 0) return "";
  size_t pad = clean.size() >= 2 && clean[clean.size() - 1] == '=' ? (clean[clean.size() - 2] == '=' ? 2 : 1) : 0;
  out.resize(size_t(n) - pad);
  return out;
}

std::string idOf(const std::string& uri, const char* kind) {  // "spotify:track:<id>" -> "<id>"
  std::string p = std::string("spotify:") + kind + ":";
  return uri.compare(0, p.size(), p) == 0 ? uri.substr(p.size()) : "";
}

std::string artistsOf(J artists) {
  std::string out;
  each(key(artists, "items"), [&](J a) {
    std::string n = str(path(a, "profile", "name"));
    if (!n.empty()) out += (out.empty() ? "" : ", ") + n;
  });
  return out;
}

// a track's own fields, from a playlist's row or a Liked Songs row
bool songOf(J d, const std::string& uri, Song& s) {
  if (str(key(d, "__typename")) != "Track") return false;
  s.title = str(key(d, "name"));
  if (s.title.empty()) return false;
  s.artists = artistsOf(key(d, "artists"));
  s.album = str(path(d, "albumOfTrack", "name"));
  J ms = path(d, "trackDuration", "totalMilliseconds");
  if (!ms) ms = path(d, "duration", "totalMilliseconds");
  s.durationMs = num(ms);
  s.id = idOf(uri.empty() ? str(key(d, "uri")) : uri, "track");
  return true;
}

std::string coverOf(J images) { return str(path(images, "items", 0, "sources", 0, "url")); }

}  // namespace

bool readHome(const std::string& html, std::string& clientVersion, std::string& script) {
  const char* tag = "<script id=\"appServerConfig\" type=\"text/plain\">";
  size_t at = html.find(tag);
  if (at != std::string::npos) {
    at += strlen(tag);
    size_t end = html.find("</script>", at);
    std::string cfg = base64(html.substr(at, end == std::string::npos ? 0 : end - at));
    if (yyjson_doc* d = yyjson_read(cfg.data(), cfg.size(), 0)) {
      clientVersion = str(key(yyjson_doc_get_root(d), "clientVersion"));
      yyjson_doc_free(d);
    }
  }
  // "https://open.spotifycdn.com/cdn/build/web-player/web-player.<hash>.js"
  // (its stylesheet has the same name: the first one ending in .js)
  for (size_t w = html.find("/web-player/web-player."); w != std::string::npos && script.empty(); w = html.find("/web-player/web-player.", w + 1)) {
    size_t a = html.find_last_of("\"'", w), b = html.find_first_of("\"'", w);
    if (a == std::string::npos || b == std::string::npos) break;
    std::string u = html.substr(a + 1, b - a - 1);
    if (u.compare(0, 8, "https://") == 0 && u.size() > 3 && u.compare(u.size() - 3, 3, ".js") == 0) script = u;
  }
  return !clientVersion.empty() && !script.empty();
}

bool readScript(const std::string& js, WebPlayer& out) {
  out.secret.clear(), out.version = 0, out.hashes.clear();
  // secret: "…", version: 61 (the newest wins)
  for (size_t at = js.find("secret"); at != std::string::npos; at = js.find("secret", at + 6)) {
    size_t i = skipSpace(js, at + 6);
    if (i >= js.size() || js[i] != ':') continue;
    i = skipSpace(js, i + 1);
    if (i >= js.size() || (js[i] != '"' && js[i] != '\'')) continue;
    char q = js[i];
    size_t end = js.find(q, i + 1);
    if (end == std::string::npos) break;
    std::string secret = js.substr(i + 1, end - i - 1);
    i = skipSpace(js, end + 1);
    if (i < js.size() && js[i] == ',') i = skipSpace(js, i + 1);
    if (js.compare(i, 7, "version") != 0) continue;
    i = skipSpace(js, i + 7);
    if (i >= js.size() || js[i] != ':') continue;
    i = skipSpace(js, i + 1);
    int v = 0;
    bool digits = false;
    while (i < js.size() && isdigit((unsigned char)js[i]) && v < 100000) v = v * 10 + (js[i++] - '0'), digits = true;
    if (digits && !secret.empty() && v > out.version) out.version = v, out.secret = secret;
  }
  // "name","query","<sha256>" (and "mutation")
  for (const char* kind : {"\"query\"", "\"mutation\""}) {
    size_t len = strlen(kind);
    for (size_t at = js.find(kind); at != std::string::npos; at = js.find(kind, at + len)) {
      size_t b = at;  // back over `"name",`
      while (b > 0 && isspace((unsigned char)js[b - 1])) b--;
      if (b == 0 || js[b - 1] != ',') continue;
      b--;
      while (b > 0 && isspace((unsigned char)js[b - 1])) b--;
      if (b < 2 || js[b - 1] != '"') continue;
      size_t open = js.rfind('"', b - 2);
      if (open == std::string::npos || b - 1 - open > 80) continue;
      std::string name = js.substr(open + 1, b - 2 - open);
      size_t i = skipSpace(js, at + len);
      if (i >= js.size() || js[i] != ',') continue;
      i = skipSpace(js, i + 1);
      if (i + 66 > js.size() || js[i] != '"' || js[i + 65] != '"') continue;
      std::string hash = js.substr(i + 1, 64);
      bool hex = !name.empty();
      for (char c : hash) hex = hex && isxdigit((unsigned char)c);
      if (hex) out.hashes[name] = hash;
    }
  }
  return !out.secret.empty() && !out.hashes.empty();
}

std::string totpKey(const std::string& secret) {
  std::string key;
  for (size_t i = 0; i < secret.size(); i++) key += std::to_string(int((unsigned char)secret[i]) ^ int(i % 33 + 9));
  return key;
}

std::string hotp(const std::string& key, uint64_t counter) {
  unsigned char msg[8];
  for (int i = 7; i >= 0; i--) msg[i] = (unsigned char)(counter & 0xff), counter >>= 8;
  unsigned char md[EVP_MAX_MD_SIZE];
  unsigned int len = 0;
  HMAC(EVP_sha1(), key.data(), int(key.size()), msg, sizeof msg, md, &len);
  if (len < 20) return "";
  int off = md[19] & 0x0f;
  uint32_t code = (uint32_t(md[off] & 0x7f) << 24) | (uint32_t(md[off + 1]) << 16) | (uint32_t(md[off + 2]) << 8) | uint32_t(md[off + 3]);
  char out[8];
  snprintf(out, sizeof out, "%06u", code % 1000000u);
  return out;
}

std::string totp(const std::string& secret, int64_t unixSeconds) { return hotp(totpKey(secret), uint64_t(unixSeconds / 30)); }

std::string cookieHeader(const std::string& text) {
  std::string header;
  bool dc = false;
  time_t now = time(nullptr);
  size_t at = 0;
  while (at < text.size()) {
    size_t nl = text.find('\n', at);
    std::string line = text.substr(at, nl == std::string::npos ? std::string::npos : nl - at);
    at = nl == std::string::npos ? text.size() : nl + 1;
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (line.compare(0, 10, "#HttpOnly_") == 0) line = line.substr(10);
    if (line.empty() || line[0] == '#') continue;
    std::vector<std::string> f;
    for (size_t a = 0;;) {
      size_t t = line.find('\t', a);
      f.push_back(line.substr(a, t == std::string::npos ? std::string::npos : t - a));
      if (t == std::string::npos) break;
      a = t + 1;
    }
    if (f.size() < 7) continue;
    const std::string& domain = f[0];
    bool ours = domain == "spotify.com" || domain == ".spotify.com" || (domain.size() > 12 && domain.compare(domain.size() - 12, 12, ".spotify.com") == 0);
    long long exp = atoll(f[4].c_str());
    if (!ours || (exp > 0 && exp < now) || f[5].empty()) continue;
    // a value with a ; or a line break would break the header
    if (f[6].find_first_of(";\r\n") != std::string::npos) continue;
    header += (header.empty() ? "" : "; ") + f[5] + "=" + f[6];
    dc = dc || (f[5] == "sp_dc" && !f[6].empty());
  }
  return dc ? header : "";
}

void readPlaylist(J pl, Page& out) {
  out.type = str(key(pl, "__typename"));
  out.name = str(key(pl, "name"));
  out.owner = str(path(pl, "ownerV2", "data", "name"));
  out.cover = coverOf(key(pl, "images"));
  J content = key(pl, "content");
  if (J t = key(content, "totalCount")) out.total = num(t, -1);
  each(key(content, "items"), [&](J row) {
    out.rows++;
    Song s;
    if (songOf(path(row, "itemV2", "data"), "", s)) out.songs.push_back(std::move(s));
  });
}

void readLikedSongs(J tracks, Page& out) {
  out.type = tracks ? "Playlist" : "";
  if (J t = key(tracks, "totalCount")) out.total = num(t, -1);
  each(key(tracks, "items"), [&](J row) {
    out.rows++;
    J t = key(row, "track");
    Song s;
    if (songOf(key(t, "data"), str(key(t, "_uri")), s)) out.songs.push_back(std::move(s));
  });
}

void readLibrary(J lib, LibraryPage& out) {
  if (J t = key(lib, "totalCount")) out.total = num(t, -1);
  each(key(lib, "items"), [&](J row) {
    out.rows++;
    J item = key(row, "item"), d = key(item, "data");
    std::string type = str(key(d, "__typename")), uri = str(key(item, "_uri"));
    if (uri.empty()) uri = str(key(d, "uri"));
    if (type == "PseudoPlaylist" && uri == "spotify:collection:tracks") {
      if (J c = key(d, "count")) out.likedTotal = num(c, -1);
      return;
    }
    if (type != "Playlist") return;  // folders, and anything new
    Listed p;
    p.id = idOf(uri, "playlist");
    p.name = str(key(d, "name"));
    p.owner = str(path(d, "ownerV2", "data", "name"));
    p.cover = coverOf(key(d, "images"));
    if (J c = path(d, "content", "totalCount")) p.total = num(c, -1);
    if (!p.id.empty()) out.playlists.push_back(std::move(p));
  });
}

std::string playlistJson(const std::string& id, int64_t offset, const Page& p, int64_t next) {
  std::string o = "{\"id\":" + quote(id);
  if (offset == 0) o += ",\"name\":" + quote(p.name) + ",\"owner\":" + quote(p.owner) + ",\"cover\":" + quote(p.cover);
  o += ",\"total\":" + (p.total >= 0 ? std::to_string(p.total) : std::string("null")) + ",\"songs\":[";
  for (size_t i = 0; i < p.songs.size(); i++) {
    const Song& s = p.songs[i];
    o += (i ? ",{" : "{") + std::string("\"title\":") + quote(s.title) + ",\"artists\":" + quote(s.artists) + ",\"album\":" + quote(s.album) +
         ",\"durationMs\":" + std::to_string(s.durationMs) + ",\"id\":" + quote(s.id) + "}";
  }
  return o + "],\"next\":" + (next >= 0 ? std::to_string(next) : std::string("null")) + "}";
}

std::string libraryJson(int64_t likedTotal, const std::vector<Listed>& playlists) {
  std::string o = "{\"liked\":{\"total\":" + (likedTotal >= 0 ? std::to_string(likedTotal) : std::string("null")) + "},\"playlists\":[";
  for (size_t i = 0; i < playlists.size(); i++) {
    const Listed& p = playlists[i];
    o += (i ? ",{" : "{") + std::string("\"id\":") + quote(p.id) + ",\"name\":" + quote(p.name) + ",\"owner\":" + quote(p.owner) +
         ",\"cover\":" + quote(p.cover) + ",\"total\":" + (p.total >= 0 ? std::to_string(p.total) : std::string("null")) + "}";
  }
  return o + "]}";
}

bool isPlaylistId(const std::string& id) {
  if (id.size() != 22) return false;
  for (char c : id)
    if (!isalnum((unsigned char)c)) return false;
  return true;
}

}  // namespace rondo::direct::spotify
