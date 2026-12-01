// spotify.h.
#include "spotify.h"

#include <curl/curl.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include <mutex>
#include <vector>

#include "../core/net.h"
#include "innertube.h"
#include "json.h"
#include "model.h"
#include "spotify_parse.h"

namespace rondo::direct::spotify {
namespace {

const char* kUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
const char* kOpen = "https://open.spotify.com";
const char* kPathfinder = "https://api-partner.spotify.com/pathfinder/v2/query";
const char* kClientToken = "https://clienttoken.spotify.com/v1/clienttoken";

// --- HTTP: Spotify's hosts, with Apple's roots as well (Android 4.2's lack DigiCert's G2) ---

struct Got {
  int status = 0;
  std::string body;
};
struct Sink {
  std::string* body;
  size_t max;
};
size_t collect(char* d, size_t s, size_t n, void* p) {
  Sink* k = static_cast<Sink*>(p);
  if (k->body->size() + s * n > k->max) return 0;
  k->body->append(d, s * n);
  return s * n;
}

Got http(const std::string& url, const std::string* post, const std::vector<std::string>& headers, size_t max = 4u << 20) {
  static thread_local CURL* c = nullptr;
  if (!c) c = curl_easy_init();
  else curl_easy_reset(c);
  Got g;
  if (!c) return g;
  curl_slist* hs = nullptr;
  for (const std::string& h : headers) hs = curl_slist_append(hs, h.c_str());
  Sink sink{&g.body, max};
  curl_easy_setopt(c, CURLOPT_URL, url.c_str());
  curl_easy_setopt(c, CURLOPT_NOSIGNAL, 1L);
  curl_easy_setopt(c, CURLOPT_USERAGENT, kUa);
  curl_easy_setopt(c, CURLOPT_CONNECTTIMEOUT_MS, 10000L);
  curl_easy_setopt(c, CURLOPT_TIMEOUT_MS, 60000L);
  curl_easy_setopt(c, CURLOPT_LOW_SPEED_LIMIT, 1L);
  curl_easy_setopt(c, CURLOPT_LOW_SPEED_TIME, 20L);
  curl_easy_setopt(c, CURLOPT_ACCEPT_ENCODING, "");
  curl_easy_setopt(c, CURLOPT_FOLLOWLOCATION, 1L);
  curl_easy_setopt(c, CURLOPT_MAXREDIRS, 3L);
  if (hs) curl_easy_setopt(c, CURLOPT_HTTPHEADER, hs);
  if (post) {
    curl_easy_setopt(c, CURLOPT_POST, 1L);
    curl_easy_setopt(c, CURLOPT_POSTFIELDS, post->c_str());
    curl_easy_setopt(c, CURLOPT_POSTFIELDSIZE, long(post->size()));
  }
  curl_easy_setopt(c, CURLOPT_WRITEFUNCTION, collect);
  curl_easy_setopt(c, CURLOPT_WRITEDATA, &sink);
#ifdef __ANDROID__
  net::trustPodcastHosts(c);
#endif
  CURLcode rc = curl_easy_perform(c);
  // a hotspot refusing a new connection: asked again at once (net.h)
  for (int i = 0; i < 8 && (rc == CURLE_COULDNT_CONNECT || rc == CURLE_SEND_ERROR || rc == CURLE_RECV_ERROR); i++) {
    usleep(250000);
    g.body.clear();
    rc = curl_easy_perform(c);
  }
  long status = 0;
  curl_easy_getinfo(c, CURLINFO_RESPONSE_CODE, &status);
  if (hs) curl_slist_free_all(hs);
  g.status = rc == CURLE_OK ? int(status) : 0;
  return g;
}

std::string readFile(const std::string& f) {
  std::string out;
  if (FILE* fp = fopen(f.c_str(), "rb")) {
    char buf[4096];
    size_t n;
    while ((n = fread(buf, 1, sizeof buf, fp)) > 0 && out.size() < (1u << 20)) out.append(buf, n);
    fclose(fp);
  }
  return out;
}

// --- the session: the web player's script, the tokens, the account ---

struct Token {
  std::string access, client;
  int64_t expiresMs = 0;
};

std::mutex g_mu;        // the state below
std::mutex g_refresh;   // one reading of the web player, or one token, at a time
WebPlayer g_wp;         // script "" until read
bool g_wpLoaded = false;
Token g_guest, g_user;
std::string g_deviceId;
// the account's cookies (<data>/spotify-cookies.txt), looked at again at most every 2 s
std::string g_cookie;
int64_t g_cookieStatMs = 0, g_cookieMtime = -2, g_cookieSize = -1;
int g_gen = 0;           // changes with the cookies
bool g_expired = false;  // Spotify said they're signed out (asked again after 10 minutes)
int64_t g_expiredAt = 0;
struct Kept {
  std::string body;
  int64_t at = 0;
  int gen = -1;
};
Kept g_account, g_library;

std::string dir() { return dataDir(); }

// the account's Cookie header ("" none)
std::string cookie() {
  std::lock_guard<std::mutex> l(g_mu);
  int64_t now = nowMs();
  if (g_expired && now - g_expiredAt > 10 * 60000) g_expired = false;
  if (now - g_cookieStatMs < 2000 && g_cookieMtime != -2) return g_expired ? "" : g_cookie;
  g_cookieStatMs = now;
  std::string d = dir();
  struct stat st;
  int64_t mtime = -1, size = -1;
  std::string file = d + "/spotify-cookies.txt";
  if (!d.empty() && stat(file.c_str(), &st) == 0) mtime = int64_t(st.st_mtime), size = int64_t(st.st_size);
  if (mtime != g_cookieMtime || size != g_cookieSize) {
    g_cookieMtime = mtime, g_cookieSize = size;
    g_cookie = mtime < 0 ? "" : cookieHeader(readFile(file));
    g_gen++;
    g_user = Token();
    g_expired = false;
    fprintf(stderr, "rondo-direct: Spotify account %s\n", g_cookie.empty() ? "signed out" : "cookies read");
  }
  return g_expired ? "" : g_cookie;
}
bool hasCookieFile() {
  cookie();
  std::lock_guard<std::mutex> l(g_mu);
  return !g_cookie.empty();
}

std::string deviceId() {
  std::lock_guard<std::mutex> l(g_mu);
  if (g_deviceId.empty()) {
    unsigned char b[16] = {};
    int fd = open("/dev/urandom", O_RDONLY | O_CLOEXEC);
    if (fd >= 0) {
      if (read(fd, b, sizeof b) != ssize_t(sizeof b)) memset(b, 7, sizeof b);
      close(fd);
    }
    static const char* hex = "0123456789abcdef";
    for (unsigned char x : b) g_deviceId += hex[x >> 4], g_deviceId += hex[x & 15];
  }
  return g_deviceId;
}

std::string cachePath() { return dir().empty() ? "" : dir() + "/spotify-web-player.json"; }

void loadKept() {  // under g_mu
  if (g_wpLoaded) return;
  g_wpLoaded = true;
  std::string f = cachePath();
  if (f.empty()) return;
  std::string text = readFile(f);
  yyjson_doc* d = yyjson_read(text.data(), text.size(), 0);
  if (!d) return;
  J root = yyjson_doc_get_root(d);
  WebPlayer w;
  w.script = str(key(root, "script")), w.clientVersion = str(key(root, "clientVersion")), w.secret = str(key(root, "secret"));
  w.version = int(num(key(root, "version")));
  J h = key(root, "hashes");
  size_t i, n;
  J k, v;
  yyjson_obj_foreach(h, i, n, k, v) if (yyjson_is_str(v)) w.hashes[str(k)] = str(v);
  if (!w.script.empty() && !w.secret.empty() && !w.hashes.empty()) g_wp = w;
  yyjson_doc_free(d);
}

void saveKept(const WebPlayer& w) {
  std::string f = cachePath();
  if (f.empty()) return;
  std::string o = "{\"script\":" + quote(w.script) + ",\"clientVersion\":" + quote(w.clientVersion) + ",\"secret\":" + quote(w.secret) +
                  ",\"version\":" + std::to_string(w.version) + ",\"hashes\":{";
  bool first = true;
  for (const auto& h : w.hashes) o += (first ? "" : ",") + quote(h.first) + ":" + quote(h.second), first = false;
  o += "}}";
  std::string tmp = f + ".part";
  if (FILE* fp = fopen(tmp.c_str(), "wb")) {
    bool ok = fwrite(o.data(), 1, o.size(), fp) == o.size();
    ok = fclose(fp) == 0 && ok;
    if (!ok || rename(tmp.c_str(), f.c_str()) != 0) unlink(tmp.c_str());
  }
}

// The web player's page (its client version), and its script when the page names a new one or `again`
// (what was kept didn't work: a secret or a query's hash refused). Under g_refresh.
bool readWebPlayer(bool again) {
  Got home = http(std::string(kOpen) + "/", nullptr, {"Accept-Language: en"}, 2u << 20);
  std::string version, script;
  if (home.status != 200 || !readHome(home.body, version, script)) {
    fprintf(stderr, "rondo-direct: Spotify's web player page didn't read (HTTP %d)\n", home.status);
    std::lock_guard<std::mutex> l(g_mu);
    return !g_wp.script.empty();  // the one kept may still do
  }
  {
    std::lock_guard<std::mutex> l(g_mu);
    loadKept();
    if (!again && g_wp.script == script) {
      g_wp.clientVersion = version;
      return true;
    }
  }
  Got js = http(script, nullptr, {}, 16u << 20);
  WebPlayer w;
  if (js.status != 200 || !readScript(js.body, w)) {
    fprintf(stderr, "rondo-direct: Spotify's web player script didn't read (HTTP %d, %zu bytes)\n", js.status, js.body.size());
    std::lock_guard<std::mutex> l(g_mu);
    return !g_wp.script.empty();
  }
  w.script = script, w.clientVersion = version;
  fprintf(stderr, "rondo-direct: Spotify's web player read: secret %d, %zu queries\n", w.version, w.hashes.size());
  saveKept(w);
  std::lock_guard<std::mutex> l(g_mu);
  g_wp = w;
  return true;
}

// a token (the account's when `account`): kept until a minute before it ends. err: "signed_out" (the
// cookies are), "spotify" (anything else)
bool token(bool account, Token& out, std::string& err) {
  std::string ck = account ? cookie() : "";
  if (account && ck.empty()) return err = "signed_out", false;
  std::lock_guard<std::mutex> r(g_refresh);
  {
    std::lock_guard<std::mutex> l(g_mu);
    Token& t = account ? g_user : g_guest;
    if (!t.access.empty() && t.expiresMs - 60000 > nowMs()) return out = t, true;
  }
  if (!readWebPlayer(false)) return err = "spotify", false;
  Token t;
  std::string clientId;
  bool anonymous = false;
  int lastStatus = 0;
  for (int attempt = 0; attempt < 2 && t.access.empty(); attempt++) {
    WebPlayer w;
    {
      std::lock_guard<std::mutex> l(g_mu);
      w = g_wp;
    }
    std::string code = totp(w.secret, int64_t(time(nullptr)));
    std::string url = std::string(kOpen) + "/api/token?reason=init&productType=web-player&totp=" + code + "&totpServer=" + code +
                      "&totpVer=" + std::to_string(w.version);
    std::vector<std::string> hs{"Referer: https://open.spotify.com/", "Origin: https://open.spotify.com", "Accept: application/json"};
    if (account) hs.push_back("Cookie: " + ck);
    Got g = http(url, nullptr, hs);
    lastStatus = g.status;
    if (g.status == 200)
      if (yyjson_doc* d = yyjson_read(g.body.data(), g.body.size(), 0)) {
        J root = yyjson_doc_get_root(d);
        t.access = str(key(root, "accessToken"));
        t.expiresMs = num(key(root, "accessTokenExpirationTimestampMs"));
        clientId = str(key(root, "clientId"));
        anonymous = yyjson_is_true(key(root, "isAnonymous"));
        yyjson_doc_free(d);
      }
    if (t.access.empty()) {
      // with the cookies, 401: they're signed out; anything else, maybe a new secret: the web player again
      if (account && g.status == 401) break;
      fprintf(stderr, "rondo-direct: Spotify's token refused (HTTP %d)%s\n", g.status, attempt ? "" : ": reading the web player again");
      if (!attempt && !readWebPlayer(true)) break;
    }
  }
  if (account && t.access.empty() && lastStatus == 401) anonymous = true;
  else if (t.access.empty() || clientId.empty()) return err = "spotify", false;
  if (account && anonymous) {
    fprintf(stderr, "rondo-direct: Spotify's cookies are signed out\n");
    std::lock_guard<std::mutex> l(g_mu);
    g_expired = true;
    g_expiredAt = nowMs();
    return err = "signed_out", false;
  }
  std::string clientVersion;
  {
    std::lock_guard<std::mutex> l(g_mu);
    clientVersion = g_wp.clientVersion;
  }
  std::string body = "{\"client_data\":{\"client_version\":" + quote(clientVersion) + ",\"client_id\":" + quote(clientId) +
                     ",\"js_sdk_data\":{\"device_brand\":\"unknown\",\"device_model\":\"unknown\",\"os\":\"windows\",\"os_version\":\"NT 10.0\","
                     "\"device_id\":" + quote(deviceId()) + ",\"device_type\":\"computer\"}}}";
  Got c = http(kClientToken, &body, {"Accept: application/json", "Content-Type: application/json"});
  if (c.status == 200)
    if (yyjson_doc* d = yyjson_read(c.body.data(), c.body.size(), 0)) {
      t.client = str(path(yyjson_doc_get_root(d), "granted_token", "token"));
      yyjson_doc_free(d);
    }
  if (t.client.empty()) {
    fprintf(stderr, "rondo-direct: Spotify's client token refused (HTTP %d)\n", c.status);
    return err = "spotify", false;
  }
  std::lock_guard<std::mutex> l(g_mu);
  (account ? g_user : g_guest) = t;
  out = t;
  return true;
}

void dropToken(bool account) {
  std::lock_guard<std::mutex> l(g_mu);
  (account ? g_user : g_guest) = Token();
}

// One of the web player's queries: its answer's root (null and err when it failed)
J query(bool account, const char* op, const std::string& variables, Doc& doc, std::string& err) {
  for (int attempt = 0; attempt < 2; attempt++) {
    Token t;
    if (!token(account, t, err)) return nullptr;
    std::string hash, clientVersion;
    {
      std::lock_guard<std::mutex> l(g_mu);
      auto it = g_wp.hashes.find(op);
      if (it != g_wp.hashes.end()) hash = it->second;
      clientVersion = g_wp.clientVersion;
    }
    if (hash.empty()) {
      fprintf(stderr, "rondo-direct: Spotify's web player has no %s\n", op);
      std::lock_guard<std::mutex> r(g_refresh);
      if (attempt || !readWebPlayer(true)) return err = "spotify", nullptr;
      continue;
    }
    std::string body = "{\"variables\":" + variables + ",\"operationName\":" + quote(op) +
                       ",\"extensions\":{\"persistedQuery\":{\"version\":1,\"sha256Hash\":" + quote(hash) + "}}}";
    Got g = http(kPathfinder, &body,
                 {"Authorization: Bearer " + t.access, "client-token: " + t.client, "spotify-app-version: " + clientVersion, "app-platform: WebPlayer",
                  "Origin: https://open.spotify.com", "Referer: https://open.spotify.com/", "Accept-Language: en",
                  "Content-Type: application/json;charset=UTF-8", "Accept: application/json"},
                 8u << 20);
    if (g.status == 401) {  // the token ended early: a new one, once
      dropToken(account);
      if (!attempt) continue;
    }
    bool persisted = g.body.find("PersistedQueryNotFound") != std::string::npos;
    if (persisted || g.status == 412) {  // a new web player: its hashes again, once
      fprintf(stderr, "rondo-direct: Spotify refused %s's hash: reading the web player again\n", op);
      std::lock_guard<std::mutex> r(g_refresh);
      if (attempt || !readWebPlayer(true)) return err = "spotify", nullptr;
      continue;
    }
    if (g.status == 200) doc.reset(yyjson_read(g.body.data(), g.body.size(), 0));
    J root = doc ? yyjson_doc_get_root(doc.get()) : nullptr;
    if (J data = key(root, "data")) return data;
    fprintf(stderr, "rondo-direct: Spotify's %s failed (HTTP %d)\n", op, g.status);
    return err = "spotify", nullptr;
  }
  return err = "spotify", nullptr;
}

std::string param(const Request& r, const char* k) {
  auto it = r.query.find(k);
  return it == r.query.end() ? "" : it->second;
}

void fail(Response& out, const std::string& err) {
  if (err == "signed_out") out.error(403, "signed_out");
  else out.error(502, "spotify");
}

// --- the routes ---

void account(Response& out) {
  if (!hasCookieFile()) return void(out.body = "{\"signedIn\":false}");
  {
    std::lock_guard<std::mutex> l(g_mu);
    if (g_account.gen == g_gen && nowMs() - g_account.at < 10 * 60000) return void(out.body = g_account.body);
  }
  Doc doc;
  std::string err;
  J data = query(true, "profileAttributes", "{}", doc, err);
  if (!data && err == "signed_out") {
    out.body = "{\"signedIn\":false,\"expired\":true}";
  } else if (!data) {
    return fail(out, err);
  } else {
    J profile = path(data, "me", "profile");
    out.body = "{\"signedIn\":true,\"name\":" + quote(str(key(profile, "name"))) + ",\"id\":" + quote(str(key(profile, "username"))) + "}";
  }
  std::lock_guard<std::mutex> l(g_mu);
  g_account = {out.body, nowMs(), g_gen};
}

void playlist(const Request& r, Response& out) {
  std::string id = uriDecode(r.path.substr(18));
  bool liked = id == "liked";
  if (!liked && !isPlaylistId(id)) return out.error(400, "id");
  int64_t offset = atoll(param(r, "offset").c_str());
  int limit = param(r, "limit").empty() ? 200 : atoi(param(r, "limit").c_str());
  if (offset < 0 || offset > 100000) offset = 0;
  if (limit < 1 || limit > 500) limit = 200;
  bool signedIn = !cookie().empty();
  if (liked && !signedIn) return out.error(403, "signed_out");
  if (liked && limit > 100) limit = 100;  // Liked Songs come 100 at a time at most
  Doc doc;
  std::string err;
  Page page;
  std::string at = "\"offset\":" + std::to_string(offset) + ",\"limit\":" + std::to_string(limit);
  if (liked) {
    J data = query(true, "fetchLibraryTracks", "{" + at + "}", doc, err);
    if (!data) return fail(out, err);
    J tracks = path(data, "me", "library", "tracks");
    if (!tracks) return out.error(502, "spotify");
    readLikedSongs(tracks, page);
  } else {
    std::string uri = "\"uri\":" + quote("spotify:playlist:" + id);
    const char* op = offset == 0 ? "fetchPlaylist" : "fetchPlaylistContents";
    std::string vars = "{" + uri + "," + at + (offset == 0 ? ",\"enableWatchFeedEntrypoint\":false}" : "}");
    // with the account its own private playlists too; a public one reads without it
    J data = query(signedIn, op, vars, doc, err);
    if (!data && signedIn && err == "signed_out") data = query(false, op, vars, doc, err);
    if (!data) return fail(out, err);
    J pl = key(data, "playlistV2");
    readPlaylist(pl, page);
    if (page.type != "Playlist") return out.error(404, "not_found");  // "NotFound", or one this account can't see
  }
  int64_t next = page.rows > 0 && page.total >= 0 && offset + page.rows < page.total ? offset + page.rows : -1;
  out.body = playlistJson(id, offset, page, next);
}

void library(Response& out) {
  if (cookie().empty()) return out.error(403, "signed_out");
  {
    std::lock_guard<std::mutex> l(g_mu);
    if (g_library.gen == g_gen && nowMs() - g_library.at < 60000) return void(out.body = g_library.body);
  }
  std::vector<Listed> all;
  int64_t liked = -1;
  for (int64_t offset = 0; offset < 1000;) {
    Doc doc;
    std::string err;
    J data = query(true, "libraryV3",
                   "{\"filters\":[\"Playlists\"],\"order\":null,\"textFilter\":\"\",\"features\":[\"LIKED_SONGS\"],\"limit\":50,\"offset\":" +
                       std::to_string(offset) + ",\"flatten\":true,\"expandedFolders\":[],\"folderUri\":null,\"includeFoldersWhenFlattening\":false}",
                   doc, err);
    if (!data) return fail(out, err);
    LibraryPage p;
    readLibrary(path(data, "me", "libraryV3"), p);
    if (p.likedTotal >= 0) liked = p.likedTotal;
    all.insert(all.end(), p.playlists.begin(), p.playlists.end());
    offset += p.rows;
    if (p.rows == 0 || (p.total >= 0 && offset >= p.total)) break;
  }
  if (liked < 0) {  // not in the library's list: Liked Songs' own count
    Doc doc;
    std::string err;
    if (J data = query(true, "fetchLibraryTracks", "{\"offset\":0,\"limit\":1}", doc, err)) liked = num(path(data, "me", "library", "tracks", "totalCount"), -1);
  }
  out.body = libraryJson(liked, all);
  std::lock_guard<std::mutex> l(g_mu);
  g_library = {out.body, nowMs(), g_gen};
}

}  // namespace

bool isCookiesText(const std::string& text) { return !cookieHeader(text).empty(); }

bool route(const Request& r, Response& out) {
  const std::string& p = r.path;
  if (p.compare(0, 9, "/spotify/") != 0) return false;
  if (r.method != "GET") return out.error(404, "not_found"), true;
  if (p == "/spotify/account") {
    if (!param(r, "reload").empty()) {  // the dashboard just changed the cookies: looked at now
      std::lock_guard<std::mutex> l(g_mu);
      g_cookieStatMs = 0, g_account.at = 0;
    }
    return account(out), true;
  }
  if (p == "/spotify/library") return library(out), true;
  if (p.compare(0, 18, "/spotify/playlist/") == 0) return playlist(r, out), true;
  out.error(404, "not_found");
  return true;
}

}  // namespace rondo::direct::spotify
