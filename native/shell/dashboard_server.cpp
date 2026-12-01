// The dashboard's server (dashboard.h), DashboardServer.kt ported route by route: the same paths, bodies
// and answers, so 1.0.x's page (index.html, app.js, app.css) runs unchanged.
#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <time.h>
#include <unistd.h>
#include <yyjson.h>

#include <algorithm>
#include <atomic>
#include <functional>
#include <list>
#include <map>
#include <memory>
#include <set>
#include <unordered_map>
#include <vector>

#include "../core/api.h"
#include "../core/bundle.h"
#include "../core/version.h"
#include "downloads.h"
#include "fill_in.h"
#include "spotify_import.h"
#include "subtitles.h"
#include "../core/clock.h"
#include "../core/cover.h"
#include "../platform/power.h"
#include "../platform/video_frame.h"
#include "../ui/image.h"
#include "../core/lang.h"
#include "app.h"
#include "books.h"
#include "dashboard.h"
#include "file_ops.h"
#include "../direct/innertube.h"
#include "../direct/spotify.h"
#include "main_queue.h"
#include "podcasts.h"
#include "rss.h"
#include "video_places.h"
#include "../core/video_place.h"
#include "screens.h"

namespace rondo::shell {
namespace {

int64_t monoNs() {
  timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return int64_t(ts.tv_sec) * 1000000000LL + ts.tv_nsec;
}

// --- JSON: values written as text, objects and arrays from them ---

std::string str(const std::string& s) {
  std::string o = "\"";
  for (unsigned char c : s) {
    switch (c) {
      case '"': o += "\\\""; break;
      case '\\': o += "\\\\"; break;
      case '\n': o += "\\n"; break;
      case '\r': o += "\\r"; break;
      case '\t': o += "\\t"; break;
      default:
        if (c < 0x20) {
          char b[8];
          snprintf(b, sizeof(b), "\\u%04x", c);
          o += b;
        } else {
          o += char(c);
        }
    }
  }
  return o + "\"";
}
std::string num(int64_t v) { return std::to_string(v); }
std::string num(double v) {
  char b[32];
  snprintf(b, sizeof(b), "%g", v);
  return b;
}
std::string boolean(bool b) { return b ? "true" : "false"; }
const std::string kNull = "null";
std::string obj(const std::vector<std::pair<std::string, std::string>>& fields) {
  std::string o = "{";
  for (size_t i = 0; i < fields.size(); i++) o += (i ? "," : "") + str(fields[i].first) + ":" + fields[i].second;
  return o + "}";
}
std::string arr(const std::vector<std::string>& items) {
  std::string o = "[";
  for (size_t i = 0; i < items.size(); i++) o += (i ? "," : "") + items[i];
  return o + "]";
}

// a request's JSON body, read with yyjson
struct Body {
  yyjson_doc* doc = nullptr;
  yyjson_val* root = nullptr;
  explicit Body(const std::string& text) {
    doc = yyjson_read(text.data(), text.size(), 0);
    root = doc ? yyjson_doc_get_root(doc) : nullptr;
    if (root && !yyjson_is_obj(root)) root = nullptr;
  }
  ~Body() { yyjson_doc_free(doc); }
  yyjson_val* get(const char* k) const { return root ? yyjson_obj_get(root, k) : nullptr; }
  bool has(const char* k) const { return get(k) != nullptr; }
  bool text(const char* k, std::string& out) const {
    yyjson_val* v = get(k);
    if (!yyjson_is_str(v)) return false;
    out.assign(yyjson_get_str(v), yyjson_get_len(v));
    return true;
  }
  bool integer(const char* k, int64_t& out) const {
    yyjson_val* v = get(k);
    if (yyjson_is_int(v)) return out = yyjson_get_sint(v), true;
    if (yyjson_is_real(v)) return out = int64_t(yyjson_get_real(v)), true;
    return false;
  }
  bool real(const char* k, double& out) const {
    yyjson_val* v = get(k);
    if (!yyjson_is_num(v)) return false;
    out = yyjson_get_num(v);
    return true;
  }
  bool flag(const char* k, bool& out) const {
    yyjson_val* v = get(k);
    if (!yyjson_is_bool(v)) return false;
    out = yyjson_get_bool(v);
    return true;
  }
  std::vector<std::string> strings(const char* k, bool& ok) const {
    std::vector<std::string> out;
    yyjson_val* a = get(k);
    ok = yyjson_is_arr(a);
    size_t i, n;
    yyjson_val* e;
    if (ok) yyjson_arr_foreach(a, i, n, e) {
        if (!yyjson_is_str(e)) return ok = false, std::vector<std::string>();
        out.emplace_back(yyjson_get_str(e), yyjson_get_len(e));
      }
    return out;
  }
};

// --- HTTP ---

struct Request {
  int fd = -1;
  std::string method, path;
  std::map<std::string, std::string> query, headers;  // header names in lower case
  std::string rest;  // what was read past the headers: the body's start
  int64_t bodyRead = 0;  // of the body, what the route took
  int64_t length() const {
    auto it = headers.find("content-length");
    return it == headers.end() ? -1 : atoll(it->second.c_str());
  }
  std::string param(const char* k) const {
    auto it = query.find(k);
    return it == query.end() ? "" : it->second;
  }
  bool hasParam(const char* k) const { return query.count(k) != 0; }
};

struct Response {
  int status = 200;
  std::string type = "application/json; charset=utf-8", body;
  std::vector<std::pair<std::string, std::string>> headers;
  bool close = false;
  std::string file;  // instead of body: this file, read as it's sent (fileBytes long)
  int64_t fileBytes = 0;
  // instead of either: written as it comes (server-sent events), then the connection closes
  std::function<void(int fd)> stream;
};

const char* reason(int s) {
  switch (s) {
    case 200: return "OK";
    case 400: return "Bad Request";
    case 401: return "Unauthorized";
    case 403: return "Forbidden";
    case 404: return "Not Found";
    case 409: return "Conflict";
    case 411: return "Length Required";
    case 415: return "Unsupported Media Type";
    case 422: return "Unprocessable Entity";
    case 429: return "Too Many Requests";
    case 500: return "Internal Server Error";
    case 502: return "Bad Gateway";
    case 504: return "Gateway Timeout";
    case 507: return "Insufficient Storage";
    default: return "";
  }
}

std::string decode(const std::string& s, bool plus) {
  std::string o;
  for (size_t i = 0; i < s.size(); i++) {
    if (s[i] == '%' && i + 2 < s.size() && isxdigit((unsigned char)s[i + 1]) && isxdigit((unsigned char)s[i + 2])) {
      o += char(strtol(s.substr(i + 1, 2).c_str(), nullptr, 16));
      i += 2;
    } else {
      o += plus && s[i] == '+' ? ' ' : s[i];
    }
  }
  return o;
}

std::string encode(const std::string& s) {  // URLEncoder.encode
  std::string o;
  for (unsigned char c : s) {
    if (isalnum(c) || c == '.' || c == '-' || c == '*' || c == '_') o += char(c);
    else if (c == ' ') o += '+';
    else {
      char b[4];
      snprintf(b, sizeof(b), "%%%02X", c);
      o += b;
    }
  }
  return o;
}

bool sendAll(int fd, const char* p, size_t n) {
  while (n) {
    ssize_t w = send(fd, p, n, MSG_NOSIGNAL);
    if (w <= 0) return false;
    p += w, n -= size_t(w);
  }
  return true;
}

// The request line and headers (at most 16 KB); false when the connection is done.
bool readRequest(int fd, std::string& carry, Request& r) {
  std::string buf = std::move(carry);
  carry.clear();
  size_t end;
  while ((end = buf.find("\r\n\r\n")) == std::string::npos) {
    if (buf.size() > 16384) return false;
    char b[4096];
    ssize_t n = recv(fd, b, sizeof(b), 0);
    if (n <= 0) return false;
    buf.append(b, size_t(n));
  }
  std::string head = buf.substr(0, end);
  r.rest = buf.substr(end + 4);
  size_t eol = head.find("\r\n");
  std::string line = head.substr(0, eol);
  size_t a = line.find(' '), b = line.find(' ', a + 1);
  if (a == std::string::npos || b == std::string::npos) return false;
  r.method = line.substr(0, a);
  std::string target = line.substr(a + 1, b - a - 1);
  size_t q = target.find('?');
  r.path = decode(target.substr(0, q), false);
  if (q != std::string::npos) {
    std::string qs = target.substr(q + 1);
    size_t at = 0;
    while (at <= qs.size()) {
      size_t amp = qs.find('&', at);
      std::string kv = qs.substr(at, amp == std::string::npos ? std::string::npos : amp - at);
      size_t eq = kv.find('=');
      if (!kv.empty()) r.query[decode(kv.substr(0, eq), true)] = eq == std::string::npos ? "" : decode(kv.substr(eq + 1), true);
      if (amp == std::string::npos) break;
      at = amp + 1;
    }
  }
  size_t at = eol == std::string::npos ? head.size() : eol + 2;
  while (at < head.size()) {
    size_t e = head.find("\r\n", at);
    std::string h = head.substr(at, e == std::string::npos ? std::string::npos : e - at);
    size_t colon = h.find(':');
    if (colon != std::string::npos) {
      std::string name = h.substr(0, colon), value = h.substr(colon + 1);
      for (char& c : name) c = char(tolower((unsigned char)c));
      while (!value.empty() && value[0] == ' ') value.erase(0, 1);
      r.headers[name] = value;
    }
    if (e == std::string::npos) break;
    at = e + 2;
  }
  r.fd = fd;
  return true;
}

// Streams the body's `length` bytes to sink (false from sink stops); what's left of it stays unread.
bool streamBody(Request& r, int64_t length, const std::function<bool(const char*, size_t)>& sink) {
  int64_t left = length;
  if (!r.rest.empty()) {
    size_t take = size_t(std::min<int64_t>(left, int64_t(r.rest.size())));
    r.bodyRead += int64_t(take);
    if (!sink(r.rest.data(), take)) return false;
    r.rest.erase(0, take);
    left -= int64_t(take);
  }
  std::vector<char> b(64 * 1024);
  while (left > 0) {
    ssize_t n = recv(r.fd, b.data(), size_t(std::min<int64_t>(left, int64_t(b.size()))), 0);
    if (n <= 0) return false;
    r.bodyRead += n;
    if (!sink(b.data(), size_t(n))) return false;
    left -= n;
  }
  return true;
}

// small JSON bodies only, as 1.0.x's body() (uploads stream separately)
std::string smallBody(Request& r) {
  int64_t length = r.length();
  if (length <= 0 || length > 64 * 1024) return "";
  std::string out;
  streamBody(r, length, [&](const char* p, size_t n) {
    out.append(p, n);
    return true;
  });
  return out;
}

Response json(const std::string& body) {
  Response res;
  res.body = body;
  res.headers.push_back({"Cache-Control", "no-store"});
  return res;
}
Response okBody() { return json(obj({{"ok", "true"}})); }
Response error(int status, const std::string& why) {
  Response res;
  res.status = status;
  res.headers.push_back({"Cache-Control", "no-store"});  // never kept: artwork that failed is asked again
  res.body = obj({{"error", str(why)}});
  return res;
}

// --- the UI thread, and rondo-core's answers from it ---

// Runs make() on the UI thread and returns what it wrote; "device busy" after 5 s, as onMain().
Response onUi(std::function<Response()> make) {
  auto out = std::make_shared<Response>();
  if (!onMain([out, make] { *out = make(); })) return error(500, "device busy");
  return *out;
}

// A GET or POST through rondo-core (its replies come on the UI thread), waited for here.
int coreCall(bool post, const std::string& path, const std::string& json, std::string& body, int timeoutMs = 40000) {
  struct Wait {
    pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
    pthread_cond_t cv = PTHREAD_COND_INITIALIZER;
    bool done = false;
    int status = 0;
    std::string body;
  };
  auto w = std::make_shared<Wait>();
  postToMain([w, post, path, json] {
    auto reply = [w](int status, const std::string& b) {
      pthread_mutex_lock(&w->mu);
      w->status = status, w->body = b, w->done = true;
      pthread_cond_signal(&w->cv);
      pthread_mutex_unlock(&w->mu);
    };
    if (post) g_core.post(path, json, reply);
    else g_core.get(path, 0, reply);
  });
  int64_t until = now_ns() + int64_t(timeoutMs) * kMs;
  pthread_mutex_lock(&w->mu);
  while (!w->done)
    if (waitUntil(&w->cv, &w->mu, until) == ETIMEDOUT) break;
  int status = w->done ? w->status : 0;
  body = w->body;
  pthread_mutex_unlock(&w->mu);
  return status;
}

// direct mode's account as the dashboard shows it: {"mode": "direct"|"server", "signedIn", "name",
// "handle", "expired"}; reload: the cookies file just changed
template <class T>
T onUiValue(std::function<T()> fn) {
  auto out = std::make_shared<T>();
  onMain([out, fn] { *out = fn(); });
  return *out;
}
// the answers kept for the other account go (memory and disk), and the tabs follow the new one: after a
// sign-in or out. UI thread.
void accountChanged() {
  unlink((g_prefsPath.substr(0, g_prefsPath.rfind('/') + 1) + "api-cache/server").c_str());
  if (g_onServerChanged) g_onServerChanged();
}
// direct mode's code sign-in (direct/tv_auth.h) through the local server: /tv, /tv/begin, /tv/cancel,
// /tv/signout; {"mode": "server"} with a server (its own admin page signs in)
Response youtubeTv(const std::string& action) {
  bool direct = onUiValue<bool>([] { return directMode(); });
  if (!direct) return json("{\"mode\":\"server\"}");
  std::string body;
  int st = coreCall(false, action.empty() ? "/tv" : "/tv/" + action, "", body, 40000);
  if (st != 200 || body.size() < 2 || body[0] != '{') return error(502, tr("api.youtube.noAnswer"));
  // signed in or out since the last look: what was cached for the other account goes
  static int lastIn = -1;
  int in = body.find("\"signedIn\":true") != std::string::npos;
  if (lastIn >= 0 && in != lastIn) onMain([] { accountChanged(); });
  lastIn = in;
  return json("{\"mode\":\"direct\"," + body.substr(1));
}

Response youtubeAccount(bool reload) {
  bool direct = onUiValue<bool>([] { return directMode(); });
  if (!direct) return json("{\"mode\":\"server\"}");
  std::string body;
  int st = coreCall(false, reload ? "/account?reload=1" : "/account", "", body, 25000);
  if (st != 200 || body.size() < 2 || body[0] != '{') return json("{\"mode\":\"direct\",\"signedIn\":false,\"unreachable\":true}");
  return json("{\"mode\":\"direct\"," + body.substr(1));
}

// The Spotify account the dashboard's Spotify page reads with: direct mode's (its cookies, uploaded
// here), or in server mode the server's (its admin page)
Response spotifyAccount(bool reload) {
  bool direct = onUiValue<bool>([] { return directMode(); });
  std::string mode = direct ? "{\"mode\":\"direct\"," : "{\"mode\":\"server\",";
  std::string body;
  int st = coreCall(false, reload ? "/spotify/account?reload=1" : "/spotify/account", "", body, 60000);
  if (st == 200 && body.size() > 2 && body[0] == '{') return json(mode + body.substr(1));
  if (st == 404 && !direct) return json(mode + "\"signedIn\":false,\"oldServer\":true}");
  return json(mode + "\"signedIn\":false,\"unreachable\":true}");
}

// --- the card ---

const char* const kRoots[] = {"/storage/sdcard0", "/storage/sdcard1"};
bool isDir(const std::string& p) {
  struct stat st;
  return stat(p.c_str(), &st) == 0 && S_ISDIR(st.st_mode);
}
std::string cardRoot() {
  for (const char* r : kRoots)
    if (isDir(r)) return r;
  return "";
}
bool inside(const std::string& path) {
  if (path.find("..") != std::string::npos) return false;
  for (const char* r : kRoots)
    if (path.compare(0, strlen(r) + 1, std::string(r) + "/") == 0) return true;
  return false;
}
std::string extOf(const std::string& name) {
  size_t dot = name.rfind('.'), slash = name.rfind('/');
  if (dot == std::string::npos || (slash != std::string::npos && dot < slash)) return "";
  std::string e = name.substr(dot + 1);
  for (char& c : e) c = char(tolower((unsigned char)c));
  return e;
}
// what may be copied to the card: music (Library's formats, isAudioExtension), videos, lyrics,
// subtitles, pictures, playlists
const std::set<std::string> kOtherMediaExt = {"mp4", "m4v", "mov", "mkv", "3gp", "webm", "lrc", "srt", "ass", "vtt",
                                              "jpg", "jpeg", "png", "gif", "webp", "bmp", "m3u8", "m3u"};
bool isMediaExt(const std::string& x) { return isAudioExtension(x) || kOtherMediaExt.count(x); }

// WifiManager.calculateSignalLevel(rssi, 5)
int signalLevel(int rssi) {
  if (rssi <= -100) return 0;
  if (rssi >= -55) return 4;
  return int(float(rssi + 100) * 4.f / 45.f);
}
std::string ipText(uint32_t ip) {
  char b[16];
  snprintf(b, sizeof(b), "%u.%u.%u.%u", ip & 0xff, ip >> 8 & 0xff, ip >> 16 & 0xff, ip >> 24);
  return b;
}

// --- the server ---

class Server {
 public:
  Server(int listenFd, std::string assets) : listen_(listenFd), assets_(std::move(assets)) {
    code_ = newCode();
    last_ = monoNs();
  }
  void run();
  void stop() {
    stopping_ = true;
    shutdown(listen_, SHUT_RDWR);
  }
  std::string code() {
    pthread_mutex_lock(&mu_);
    std::string c = code_;
    pthread_mutex_unlock(&mu_);
    return c;
  }
  int browsers() {
    pthread_mutex_lock(&mu_);
    int64_t now = monoNs();
    int n = 0;
    for (auto& s : seen_) n += now - s.second < 30 * 1000000000LL;
    pthread_mutex_unlock(&mu_);
    return n;
  }
  int64_t last() const { return last_.load(); }
  std::atomic<int> connections{0};
  bool stopping() const { return stopping_; }
  void connection(int fd);

 private:
  static std::string newCode() {
    uint32_t v = 0;
    int fd = open("/dev/urandom", O_RDONLY | O_CLOEXEC);
    if (fd >= 0) (void)!read(fd, &v, sizeof(v)), close(fd);
    char b[8];
    snprintf(b, sizeof(b), "%06u", v % 1000000u);
    return b;
  }
  static std::string newToken() {
    uint8_t v[24] = {0};
    int fd = open("/dev/urandom", O_RDONLY | O_CLOEXEC);
    if (fd >= 0) (void)!read(fd, v, sizeof(v)), close(fd);
    std::string t;
    char b[3];
    for (uint8_t c : v) snprintf(b, sizeof(b), "%02x", c), t += b;
    return t;
  }
  Response serve(Request& r);
  Response api(Request& r, const std::string& path);
  Response pair(Request& r);
  Response file(const std::string& path, bool gzip = false);
  Response index();

  // routes
  Response status();
  Response thumb(const std::string& path);
  Response art(const std::string& path, int size);
  Response upload(Request& r);
  Response update(Request& r);
  Response putServer(const Body& b);
  Response testServer();
  Response joinWifi(const Body& b);

  int listen_;
  std::string assets_;
  std::atomic<bool> stopping_{false};
  pthread_mutex_t mu_ = PTHREAD_MUTEX_INITIALIZER;
  std::string code_;
  std::set<std::string> sessions_;
  std::map<std::string, int64_t> seen_;
  int wrongCodes_ = 0;
  int64_t pairBlockedUntil_ = 0;
  std::atomic<int64_t> last_{0};
  // the artwork the page asked for, 8 MB of JPEGs, oldest out first
  std::list<std::pair<std::string, std::vector<uint8_t>>> art_;
  size_t artBytes_ = 0;
  bool cachedArt(const std::string& key, std::vector<uint8_t>& out) {
    pthread_mutex_lock(&mu_);
    bool hit = false;
    for (auto it = art_.begin(); it != art_.end(); ++it)
      if (it->first == key) {
        out = it->second;
        art_.splice(art_.begin(), art_, it);
        hit = true;
        break;
      }
    pthread_mutex_unlock(&mu_);
    return hit;
  }
  void keepArt(const std::string& key, const std::vector<uint8_t>& bytes) {
    pthread_mutex_lock(&mu_);
    art_.push_front({key, bytes});
    artBytes_ += bytes.size();
    while (artBytes_ > 8u * 1024 * 1024 && !art_.empty()) artBytes_ -= art_.back().second.size(), art_.pop_back();
    pthread_mutex_unlock(&mu_);
  }
};

Server* g_server = nullptr;  // the one running (UI thread)
std::shared_ptr<Server> g_running;

// A join started from the page, and whether the network refused its password (GET /api/wifi passes
// both on); a rescan a few seconds after the last upload or delete. UI thread.
std::string g_joining, g_joinError;
uint64_t g_rescanToken = 0;
// Bluetooth searches while the page polls: every GET keeps it going, 30 s without one stops it
int64_t g_btPolledAt = 0, g_btSearchedAt = 0;
bool g_btSession = false;

void rescan() { g_library.scanAsync(); }  // on the library's thread; the page sees "scanning"
void scheduleRescan() {  // several files usually arrive in a row: scan once they stop
  uint64_t token = ++g_rescanToken;
  postToMain([token] {
    if (token == g_rescanToken) rescan();
  }, 3000);
}

// --- the page ---

std::string readFile(const std::string& path, bool& ok) {
  std::string out;
  ok = false;
  FILE* f = fopen(path.c_str(), "rb");
  if (!f) return out;
  char b[16384];
  size_t n;
  while ((n = fread(b, 1, sizeof(b), f)) > 0) out.append(b, n);
  fclose(f);
  ok = true;
  return out;
}

Response Server::index() {
  bool ok;
  std::string html = readFile(assets_ + "/dashboard/index.html", ok);
  if (!ok) return error(404, "not found");
  // the script and styles stamped with this build: a browser that cached an older app.js fetches the new one
  struct stat st;
  std::string stamp = kVersion;
  time_t newest = 0;  // the later of the two: either can change alone
  for (const char* f : {"/dashboard/app.js", "/dashboard/app.css"})
    if (stat((assets_ + f).c_str(), &st) == 0 && st.st_mtime > newest) newest = st.st_mtime;
  if (newest) {
    char b[24];
    snprintf(b, sizeof(b), "%llx", (unsigned long long)newest);
    stamp = b;
  }
  auto stampIn = [&](const std::string& from, const std::string& to) {
    size_t at = html.find(from);
    if (at != std::string::npos) html.replace(at, from.size(), to);
  };
  stampIn("href=\"app.css\"", "href=\"app.css?v=" + stamp + "\"");
  // the page speaks the Rondo's language (app.js loads /lang/<it>.json)
  stampIn("<html lang=\"en\">", "<html lang=\"" + lang::current() + "\">");
  stampIn("src=\"app.js\"", "src=\"app.js?v=" + stamp + "\"");
  Response res;
  res.type = "text/html; charset=utf-8";
  res.body = std::move(html);
  res.headers.push_back({"Cache-Control", "no-cache"});
  return res;
}

// gzip: the browser takes it compressed, and the page's script and styles have a .gz beside them (built
// with native/dashboard: a third of the bytes over the Y1's Wi-Fi)
Response Server::file(const std::string& path, bool gzip) {
  if (path.find("..") != std::string::npos) return error(404, "not found");
  bool ok, zipped = false;
  std::string body;
  if (gzip) body = readFile(assets_ + "/" + path + ".gz", zipped);
  if (!zipped) body = readFile(assets_ + "/" + path, ok);
  else ok = true;
  if (!ok) return error(404, "not found");
  std::string e = extOf(path);
  Response res;
  if (zipped) res.headers.push_back({"Content-Encoding", "gzip"}), res.headers.push_back({"Vary", "Accept-Encoding"});
  res.type = e == "html" ? "text/html; charset=utf-8"
             : e == "css" ? "text/css; charset=utf-8"
             : e == "js" || e == "mjs" ? "application/javascript; charset=utf-8"
             : e == "svg" ? "image/svg+xml"
             : e == "ttf" ? "font/ttf"
             : e == "png" ? "image/png"
             : e == "json" ? "application/json"
                           : "application/octet-stream";
  res.body = std::move(body);
  res.headers.push_back({"Cache-Control", e == "html" ? "no-cache" : "max-age=3600"});
  return res;
}

Response Server::serve(Request& r) {
  const std::string& u = r.path;
  if (u.compare(0, 5, "/api/") == 0) return api(r, u.substr(4));
  if (u.compare(0, 7, "/fonts/") == 0) return file("fonts/" + u.substr(7));
  // the page's texts in a language, English's where it has none (lang/*.json's "dashboard")
  if (u.compare(0, 6, "/lang/") == 0 && u.size() > 11 && u.compare(u.size() - 5, 5, ".json") == 0) {
    Response res;
    res.type = "application/json; charset=utf-8";
    res.body = lang::pageStrings("dashboard", u.substr(6, u.size() - 11));
    res.headers.push_back({"Cache-Control", "no-cache"});
    return res;
  }
  if (u == "/" || u.empty() || u == "/index.html") return index();
  auto ae = r.headers.find("accept-encoding");
  bool gzip = ae != r.headers.end() && ae->second.find("gzip") != std::string::npos;
  return file("dashboard" + u, gzip);
}

void Server::connection(int fd) {
  timeval tv = {5, 0};  // NanoHTTPD's 5 s socket timeout
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
  int one = 1;
  setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
  std::string carry;
  while (!stopping_) {
    Request r;
    if (!readRequest(fd, carry, r)) break;
    Response res = serve(r);
    // what's left of a body the route didn't read would be taken for the next request: skipped when it
    // has all arrived, else the connection closes
    int64_t unread = std::max<int64_t>(0, r.length()) - r.bodyRead;
    if (unread > 0 && int64_t(r.rest.size()) >= unread) r.rest.erase(0, size_t(unread)), unread = 0;
    if (unread > 0) res.close = true;
    carry = r.rest;
    auto conn = r.headers.find("connection");
    if (conn != r.headers.end() && strcasecmp(conn->second.c_str(), "close") == 0) res.close = true;
    if (res.stream) {  // no length: it goes on until the stream or the browser stops
      std::string h = "HTTP/1.1 200 OK\r\nContent-Type: " + res.type + "\r\n";
      for (auto& kv : res.headers) h += kv.first + ": " + kv.second + "\r\n";
      h += "Connection: close\r\n\r\n";
      if (sendAll(fd, h.data(), h.size())) res.stream(fd);
      break;
    }
    char head[256];
    snprintf(head, sizeof(head), "HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %lld\r\n", res.status, reason(res.status),
             res.type.c_str(), (long long)(res.file.empty() ? int64_t(res.body.size()) : res.fileBytes));
    std::string h = head;
    for (auto& kv : res.headers) h += kv.first + ": " + kv.second + "\r\n";
    h += res.close ? "Connection: close\r\n\r\n" : "Connection: keep-alive\r\n\r\n";
    if (!sendAll(fd, h.data(), h.size())) break;
    if (!res.file.empty() && r.method != "HEAD") {
      int in = open(res.file.c_str(), O_RDONLY | O_CLOEXEC);
      int64_t left = res.fileBytes;
      std::vector<char> chunk(64 * 1024);
      while (in >= 0 && left > 0) {
        ssize_t n = read(in, chunk.data(), size_t(std::min<int64_t>(left, int64_t(chunk.size()))));
        if (n <= 0 || !sendAll(fd, chunk.data(), size_t(n))) break;
        left -= n;
      }
      if (in >= 0) close(in);
      if (left > 0) break;  // cut short: the connection goes
    } else if (r.method != "HEAD" && !sendAll(fd, res.body.data(), res.body.size())) {
      break;
    }
    if (res.close) break;
  }
  close(fd);
}

void Server::run() {
  for (;;) {
    sockaddr_in from;
    socklen_t len = sizeof(from);
    int fd = accept(listen_, reinterpret_cast<sockaddr*>(&from), &len);
    if (fd < 0) {
      if (stopping_) break;
      if (errno == EINTR || errno == ECONNABORTED) continue;
      usleep(100000);
      continue;
    }
    if (connections.load() >= 16) {  // a browser opens six at most
      close(fd);
      continue;
    }
    struct Job {
      std::shared_ptr<Server> self;
      int fd;
    };
    Job* j = new Job{g_running, fd};
    connections++;
    pthread_t t;
    if (pthread_create(&t, nullptr, [](void* p) -> void* {
          Job* job = static_cast<Job*>(p);
          job->self->connection(job->fd);
          job->self->connections--;
          delete job;
          return nullptr;
        }, j) == 0) {
      pthread_detach(t);
    } else {
      connections--;
      close(fd);
      delete j;
    }
  }
  close(listen_);
}

// --- API ---

std::string cookie(const std::string& header, const std::string& name) {
  size_t at = 0;
  while (at < header.size()) {
    size_t semi = header.find(';', at);
    std::string part = header.substr(at, semi == std::string::npos ? std::string::npos : semi - at);
    while (!part.empty() && part[0] == ' ') part.erase(0, 1);
    if (part.compare(0, name.size() + 1, name + "=") == 0) return part.substr(name.size() + 1);
    if (semi == std::string::npos) break;
    at = semi + 1;
  }
  return "";
}

Response pauseFor(int64_t ms) {
  Response res;
  res.status = 429;
  res.body = obj({{"error", str("wait")}, {"retryAfterSec", num((ms + 999) / 1000)}});
  return res;
}

// five wrong guesses: a new code on the device and a 30 s pause for everyone (at most 10 guesses a
// minute against a code of a million)
Response Server::pair(Request& r) {
  Body b(smallBody(r));
  std::string sent;
  b.text("code", sent);
  while (!sent.empty() && sent.back() == ' ') sent.pop_back();
  while (!sent.empty() && sent[0] == ' ') sent.erase(0, 1);
  pthread_mutex_lock(&mu_);
  int64_t now = monoNs(), pause = pairBlockedUntil_ - now;
  if (pause > 0) {
    pthread_mutex_unlock(&mu_);
    return pauseFor(pause / 1000000);
  }
  // compared in constant time, as MessageDigest.isEqual
  bool same = sent.size() == code_.size();
  unsigned diff = 0;
  for (size_t i = 0; i < code_.size(); i++) diff |= unsigned(uint8_t(i < sent.size() ? sent[i] : 0) ^ uint8_t(code_[i]));
  if (!same || diff) {
    if (++wrongCodes_ >= 5) {
      code_ = newCode();
      wrongCodes_ = 0;
      pairBlockedUntil_ = now + 30 * 1000000000LL;
      pthread_mutex_unlock(&mu_);
      fprintf(stderr, "rondo: dashboard: five wrong codes, new code and a pause\n");
      return pauseFor(30000);
    }
    pthread_mutex_unlock(&mu_);
    return error(403, "code");
  }
  wrongCodes_ = 0;
  std::string token = newToken();
  sessions_.insert(token);
  seen_[token] = now;
  pthread_mutex_unlock(&mu_);
  last_ = now;
  Response res = json(obj({{"session", str(token)}}));
  res.headers.push_back({"Set-Cookie", "rondo_session=" + token + "; Path=/; SameSite=Strict"});
  return res;
}

// rondo-player publishes a command's effect a moment later, where 1.0.x's in-process player had it at
// once: the answer to a command says what it asked for. queued: a song just handed to the player, as the
// one playing from its start; playing, positionMs, volume: >= 0 when just asked for.
struct Asked {
  int playing = -1, volume = -1;
  int64_t positionMs = -1;
};
std::string playerJson(const std::string& queued = "", Asked asked = {}) {  // UI thread
  PlayerState s = g_player.state();
  if (asked.playing >= 0) s.playing = asked.playing;
  if (asked.positionMs >= 0) s.positionMs = asked.positionMs, s.publishedNs = 0;
  if (asked.volume >= 0) s.volume = asked.volume;
  std::string path = queued.empty() ? std::string(s.path) : queued;
  if (queued.empty() && (s.index < 0 || path.empty())) return kNull;
  if (!queued.empty()) {
    const Track* t = g_library.find(queued);
    s.playing = 1, s.positionMs = 0, s.publishedNs = 0;
    s.durationMs = t && t->durationSec > 0 ? int64_t(t->durationSec) * 1000 : 0;
  }
  bool local = !isStream(path);  // streams are /s/<id>/<itag> in both modes: not a card file
  // a card file's picture; an audiobook's is the book's (it may be a picture in its folder)
  std::string art = local ? artOf(path, 0) : std::string();
  std::string localArt = ui::isPhotoName(art) ? "/api/photo?path=" + encode(art) + "&size=300" : "/api/art?path=" + encode(art) + "&size=300";
  std::string title, subtitle, thumb;
  if (local) {
    SongInfo i = songInfo(path);
    title = i.title, subtitle = i.subtitle;
  } else if (const Item* it = streamItem(path)) {
    title = it->title, subtitle = it->subtitle, thumb = it->thumb;
  }
  int64_t position = s.positionMs;
  if (s.playing && s.publishedNs) position += (monoNs() - s.publishedNs) / 1000000 * (s.speed > 0 ? s.speed : 100) / 100;
  if (s.durationMs > 0) position = std::min(position, s.durationMs);
  // an audiobook: its chapter (what the bar covers), its time left and speed (shell/books.h)
  std::string book = kNull;
  if (const BookPlay* b = queued.empty() ? bookNow() : nullptr) {
    Place at{s.index, position};
    int c = chapterAt(b->chapters, at);
    int64_t lo = 0, hi = s.durationMs;
    if (!b->skips && c >= 0 && b->chapters[size_t(c)].file == s.index) lo = b->chapters[size_t(c)].startMs, hi = b->chapters[size_t(c)].endMs;
    int64_t bookAt = bookMsOf(b->fileMs, at);
    book = obj({{"key", str(b->key)},
                {"title", str(b->title)},
                {"author", str(b->author)},
                {"chapter", num(int64_t(c))},
                {"chapters", num(int64_t(b->skips ? 0 : b->chapters.size()))},
                {"chapterTitle", str(b->skips ? "" : chapterName(*b, c))},
                {"chapterStartMs", num(lo)},
                {"chapterEndMs", num(hi)},
                {"positionMs", num(bookAt)},
                {"durationMs", num(b->lengthMs)},
                {"leftText", str(tr("book.left", {{"time", listenTime(std::max<int64_t>(0, b->lengthMs - bookAt), s.speed > 0 ? s.speed : 100)}}))},
                {"speed", num(int64_t(s.speed > 0 ? s.speed : 100))},
                {"musicWaits", boolean(musicLent())}});
  }
  SleepMode sm = sleepMode();
  std::string sleep = sm == SleepMode::Off ? kNull
                                           : obj({{"mode", str(sm == SleepMode::Minutes ? "minutes" : "end")},
                                                  {"leftMs", num(sleepLeftMs())},
                                                  {"label", str(sm == SleepMode::Minutes ? sleepMark() : sleepEndName())}});
  return obj({{"book", book},
              {"sleep", sleep},
              {"endName", str(sleepEndName())},
              {"speed", num(int64_t(s.speed > 0 ? s.speed : 100))},
              {"title", str(title)},
              {"subtitle", str(subtitle)},
              {"path", local ? str(path) : kNull},
              {"art", local ? str(localArt) : !thumb.empty() ? str("/api/thumb?path=" + encode(thumb)) : kNull},
              {"source", str(local ? "device" : "youtube")},
              {"playing", boolean(s.playing)},
              {"positionMs", num(position)},
              {"durationMs", num(s.durationMs)},
              {"volume", num(int64_t(s.volume))},
              {"maxVolume", num(int64_t(s.volumeMax > 0 ? s.volumeMax : 13))},
              {"volumeLimit", num(int64_t(s.volumeLimit))}});
}

std::string wifiCurrent(const CoreState& cs) {
  if (cs.wifiState != 4 || !cs.ip) return kNull;
  return obj({{"ssid", str(cs.ssid)}, {"signal", num(int64_t(signalLevel(cs.rssi)))}, {"ip", str(ipText(cs.ip))}});
}

Response Server::status() {
  power::Battery bat = power::battery();
  std::string storage = kNull, card = cardRoot();
  struct statfs fs;
  if (!card.empty() && statfs(card.c_str(), &fs) == 0)
    storage = obj({{"freeBytes", num(int64_t(fs.f_bavail) * int64_t(fs.f_bsize))}, {"totalBytes", num(int64_t(fs.f_blocks) * int64_t(fs.f_bsize))}});
  std::string device = obj({{"name", str("Rondo")},
                            {"version", str(kVersion)},
                            {"model", str("Innioasis Y1")},
                            {"power", "true"},
                            {"canUpdate", boolean(updatesAvailable())},  // the firmware's Rondo takes a bundle from the page
                            {"firmware", num(int64_t(firmwareLevel()))}});
  std::string battery = obj({{"level", num(int64_t(bat.level))}, {"charging", boolean(bat.plugged)}});
  auto player = std::make_shared<std::string>(kNull);
  auto wifi = std::make_shared<std::string>(kNull);
  auto about = std::make_shared<std::string>(kNull);
  if (!onMain([player, wifi, about] {
        *player = playerJson();
        *wifi = wifiCurrent(g_core.state());
        std::string mac = aboutMac();
        *about = obj({{"mac", mac.empty() ? kNull : str(mac)},
                      {"timeZone", str(aboutTimeZone())},
                      {"connectTo", str(directMode() ? tr("api.about.direct") : g_config.server.url.empty() ? tr("api.about.notSetUp") : g_config.server.url)}});
      }))
    return error(500, "device busy");
  return json(obj({{"device", device}, {"battery", battery}, {"storage", storage}, {"wifi", *wifi}, {"about", *about}, {"player", *player}}));
}

// Connections to the Rondo server (or direct mode's local one) for artwork, lent to one page request
// at a time: the page asks for many at once, and through rondo-core they waited behind its two workers
// and the UI thread (Nov 10: covers that never came while a list was loading).
struct ArtApi {
  rondo::Api api;
  std::string base, token;
};
pthread_mutex_t g_artApiMu = PTHREAD_MUTEX_INITIALIZER;
std::vector<std::unique_ptr<ArtApi>> g_artApis;  // idle ones
std::unique_ptr<ArtApi> borrowArtApi(const std::string& base, const std::string& token) {
  std::unique_ptr<ArtApi> a;
  pthread_mutex_lock(&g_artApiMu);
  if (!g_artApis.empty()) a = std::move(g_artApis.back()), g_artApis.pop_back();
  pthread_mutex_unlock(&g_artApiMu);
  if (!a) a.reset(new ArtApi);
  if (a->base != base || a->token != token) a->base = base, a->token = token, a->api.configure(base, token);
  return a;
}
void returnArtApi(std::unique_ptr<ArtApi> a) {
  pthread_mutex_lock(&g_artApiMu);
  if (g_artApis.size() < 4) g_artApis.push_back(std::move(a));
  pthread_mutex_unlock(&g_artApiMu);
}

// The podcast directory's shows (a search, the top shows) with a "thumb" beside each picture's "art":
// the picture through this Rondo, as its own lists and a show's page load it (a directory picture's
// own link isn't one /api/thumb takes)
static std::string withThumbs(const std::string& body) {
  yyjson_doc* d = yyjson_read(body.data(), body.size(), 0);
  yyjson_mut_doc* m = d ? yyjson_doc_mut_copy(d, nullptr) : nullptr;
  if (d) yyjson_doc_free(d);
  if (!m) return body;
  yyjson_mut_val* items = yyjson_mut_obj_get(yyjson_mut_doc_get_root(m), "items");
  if (yyjson_mut_is_arr(items)) {
    size_t i, n;
    yyjson_mut_val* it;
    yyjson_mut_arr_foreach(items, i, n, it) {
      yyjson_mut_val* art = yyjson_mut_obj_get(it, "art");
      if (!yyjson_mut_is_str(art) || yyjson_mut_obj_get(it, "thumb")) continue;
      std::string t = rssArt(std::string(yyjson_mut_get_str(art), yyjson_mut_get_len(art)));
      if (!t.empty()) yyjson_mut_obj_add_strncpy(m, it, "thumb", t.data(), t.size());
    }
  }
  size_t len = 0;
  char* out = yyjson_mut_write(m, 0, &len);
  yyjson_mut_doc_free(m);
  if (!out) return body;
  std::string s(out, len);
  free(out);
  return s;
}

// YouTube Music and YouTube artwork through the Rondo server, or direct mode's local one
Response Server::thumb(const std::string& path) {
  // the server's (or direct mode's) /thumb, or an RSS podcast's picture through the Y1's local server
  bool rss = path.compare(0, 30, "http://127.0.0.1:47811/rss/art") == 0;
  if (path.compare(0, 7, "/thumb?") != 0 && !rss) return error(404, "not found");
  std::vector<uint8_t> bytes;
  if (!cachedArt(path, bytes)) {
    auto where = std::make_shared<std::pair<std::string, std::string>>();  // safe if it runs after 5 s
    if (!onMain([where] { where->first = apiBase(), where->second = apiToken(); }) || where->first.empty())
      return error(404, "no art");
    const std::string base = where->first, token = where->second;
    std::unique_ptr<ArtApi> a = borrowArtApi(base, token);
    std::string body;
    int status = 0;
    for (int attempt = 0; attempt < 2 && status != 200; attempt++) {  // a dropped connection: once more
      if (attempt) usleep(400 * 1000);
      body.clear();
      status = a->api.get(path + "&w=300", body);
      if (status == 404) break;
    }
    returnArtApi(std::move(a));
    if (status != 200 || body.empty()) return error(404, "no art");
    bytes.assign(body.begin(), body.end());
    keepArt(path, bytes);
  }
  Response res;
  res.type = bytes.size() > 4 && bytes[0] == 0x89 && bytes[1] == 'P' ? "image/png" : "image/jpeg";
  res.body.assign(bytes.begin(), bytes.end());
  res.headers.push_back({"Cache-Control", "max-age=86400"});
  return res;
}

// A video's frame for the page, kept on disk beside the Y1's own thumbnails: a frame takes mediaserver a
// second or two, one at a time, so each video's is taken once. Named by the file, its time and size
// (a changed file gets a new one) and the width asked.
std::string webFramePath(const std::string& path, const struct stat& st, int size) {
  uint64_t h = 1469598103934665603ULL;
  for (char c : path) h = (h ^ uint8_t(c)) * 1099511628211ULL;
  char name[96];
  snprintf(name, sizeof(name), "/web-%016llx-%lld-%lld-%d.jpg", (unsigned long long)h, (long long)st.st_mtime,
           (long long)st.st_size, size);
  return g_prefsPath.substr(0, g_prefsPath.rfind('/')) + "/thumbs" + name;
}
bool readWhole(const std::string& file, std::vector<uint8_t>& out) {
  FILE* fp = fopen(file.c_str(), "rb");
  if (!fp) return false;
  fseek(fp, 0, SEEK_END);
  long n = ftell(fp);
  fseek(fp, 0, SEEK_SET);
  out.resize(n > 0 && n < (4 << 20) ? size_t(n) : 0);
  bool ok = !out.empty() && fread(out.data(), 1, out.size(), fp) == out.size();
  fclose(fp);
  return ok;
}
void writeWhole(const std::string& file, const std::vector<uint8_t>& bytes) {
  std::string tmp = file + ".part";
  FILE* fp = fopen(tmp.c_str(), "wb");
  if (!fp) return;
  bool ok = fwrite(bytes.data(), 1, bytes.size(), fp) == bytes.size();
  ok = fclose(fp) == 0 && ok;
  if (ok) rename(tmp.c_str(), file.c_str());
  else unlink(tmp.c_str());
}

// the embedded cover (or a video's frame at 10 s), `size` px wide, JPEG at 85
Response Server::art(const std::string& path, int size) {
  if (!inside(path)) return error(404, "not found");
  size = std::max(16, std::min(size, 1024));
  std::string key = path + "#" + std::to_string(size);
  std::vector<uint8_t> bytes;
  if (!cachedArt(key, bytes)) {
    ui::Pixels px;
    std::vector<uint8_t> cover;
    rondo::readCover(path.c_str(), cover);
    bool ok = false;
    if (!cover.empty()) {
      int w, h;
      if (ui::imageSize(cover.data(), cover.size(), w, h) && w > 0) {
        int tw = std::min(w, size), th = std::max(1, h * tw / w);
        ok = ui::decodeImage(cover.data(), cover.size(), tw, th, px);
      }
    } else {
      static const std::set<std::string> video = {"mp4", "m4v", "mov", "mkv", "3gp", "webm"};
      ui::Pixels frame;
      struct stat st;
      bool isVideo = video.count(extOf(path)) && stat(path.c_str(), &st) == 0;
      std::string kept = isVideo ? webFramePath(path, st, size) : "";
      if (isVideo && readWhole(kept, bytes)) {
        keepArt(key, bytes);
        Response res;
        res.type = "image/jpeg";
        res.body.assign(bytes.begin(), bytes.end());
        res.headers.push_back({"Cache-Control", "max-age=86400"});
        return res;
      }
      if (isVideo && ui::grabVideoFrameWithin(path, frame) && frame.w > 0) {
        int tw = std::min(frame.w, size), th = std::max(1, frame.h * tw / frame.w);
        ok = true;
        px.w = tw, px.h = th;
        px.rgba.resize(size_t(tw) * th * 4);
        for (int y = 0; y < th; y++)  // bilinear, as createScaledBitmap(…, true)
          for (int x = 0; x < tw; x++) {
            float sx = (x + 0.5f) * frame.w / tw - 0.5f, sy = (y + 0.5f) * frame.h / th - 0.5f;
            int x0 = std::max(0, int(sx)), y0 = std::max(0, int(sy));
            int x1 = std::min(frame.w - 1, x0 + 1), y1 = std::min(frame.h - 1, y0 + 1);
            float fx = std::max(0.f, sx - x0), fy = std::max(0.f, sy - y0);
            for (int c = 0; c < 4; c++) {
              auto at = [&](int qx, int qy) { return float(frame.rgba[(size_t(qy) * frame.w + qx) * 4 + c]); };
              float v = (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy) + (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy;
              px.rgba[(size_t(y) * tw + x) * 4 + c] = uint8_t(std::min(255.f, v + 0.5f));
            }
          }
      }
    }
    if (!ok || !ui::encodeJpeg(px, 85, bytes)) return error(404, "no art");
    keepArt(key, bytes);
    if (cover.empty()) {  // a video's frame: on disk too
      struct stat st;
      if (stat(path.c_str(), &st) == 0) writeWhole(webFramePath(path, st, size), bytes);
    }
  }
  Response res;
  res.type = "image/jpeg";
  res.body.assign(bytes.begin(), bytes.end());
  res.headers.push_back({"Cache-Control", "max-age=86400"});
  return res;
}

// the raw file as the body: streamed straight to the card, no temporary copy
Response Server::upload(Request& r) {
  std::string name = r.param("name");
  size_t slash = name.rfind('/');
  if (slash != std::string::npos) name = name.substr(slash + 1);
  while (!name.empty() && name.back() == ' ') name.pop_back();
  while (!name.empty() && name[0] == ' ') name.erase(0, 1);
  if (name.empty() || name[0] == '.') return error(400, "name");
  std::string ext = extOf(name);
  if (!isMediaExt(ext)) return error(415, "type");
  std::string root = cardRoot().empty() ? kRoots[0] : cardRoot();
  std::string folder = r.hasParam("folder") ? r.param("folder") : root + "/Music";
  while (folder.size() > 1 && folder.back() == '/') folder.pop_back();
  if (!inside(folder + "/x")) return error(403, "folder");
  int64_t length = r.length();
  if (length < 0) return error(411, "length");
  struct statfs fs;
  if (statfs(root.c_str(), &fs) == 0 && int64_t(fs.f_bavail) * int64_t(fs.f_bsize) < length + 16LL * 1024 * 1024)
    return error(507, "full");
  // mkdirs
  for (size_t at = 1; at <= folder.size(); at++)
    if (at == folder.size() || folder[at] == '/') mkdir(folder.substr(0, at).c_str(), 0775);
  std::string stem = name.substr(0, name.rfind('.')), target = folder + "/" + name;
  struct stat st;
  for (int n = 2; stat(target.c_str(), &st) == 0; n++) target = folder + "/" + stem + " (" + std::to_string(n) + ")." + ext;
  std::string partial = folder + "/." + target.substr(target.rfind('/') + 1) + ".part";
  int fd = open(partial.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0664);
  if (fd < 0) return error(500, "cannot save");
  bool ok = streamBody(r, length, [fd](const char* p, size_t n) {
    while (n) {
      ssize_t w = write(fd, p, n);
      if (w <= 0) return false;
      p += w, n -= size_t(w);
    }
    return true;
  });
  ok = fsync(fd) == 0 && ok;
  close(fd);
  if (!ok || rename(partial.c_str(), target.c_str()) != 0) {
    unlink(partial.c_str());
    return error(500, ok ? "cannot save" : "upload cut short");
  }
  fprintf(stderr, "rondo: dashboard: uploaded %s (%lld KB)\n", target.substr(target.rfind('/') + 1).c_str(), (long long)(length / 1024));
  postToMain([] { scheduleRescan(); });
  return json(obj({{"path", str(target)}}));
}

// an update from the page: the native firmware's update bundle comes with N6; until then, as 1.0.x on
// a firmware without its installer
// PUT /api/update: a Rondo bundle (rondo-<version>.rondo, core/bundle.h) from the page, checked and put in
// place as Settings › Software update does; Rondo restarts into it once the answer is out
Response Server::update(Request& r) {
  if (!updatesAvailable()) return error(409, "firmware");
  int64_t length = r.length();
  if (length < 0) return error(411, "length");
  std::string dir = g_prefsPath.substr(0, g_prefsPath.rfind('/')), file = dir + "/update.rondo";
  struct statfs fs;
  if (statfs(dir.c_str(), &fs) == 0 && int64_t(fs.f_bavail) * int64_t(fs.f_bsize) < length * 3 + 16LL * 1024 * 1024)
    return error(507, "full");  // the file, then what it unpacks to
  int fd = open(file.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
  if (fd < 0) return error(500, "cannot save");
  bool ok = streamBody(r, length, [fd](const char* p, size_t n) {
    while (n) {
      ssize_t w = write(fd, p, n);
      if (w <= 0) return false;
      p += w, n -= size_t(w);
    }
    return true;
  });
  ok = fsync(fd) == 0 && ok;
  close(fd);
  if (!ok) {
    unlink(file.c_str());
    return error(500, "upload cut short");
  }
  std::string version, why;
  if (!bundle::install(file, dir, version, why)) {
    unlink(file.c_str());
    return error(400, why);
  }
  fprintf(stderr, "rondo: dashboard: installed %s: restarting\n", version.c_str());
  postToMain([] {
    if (g_player.state().playing) g_player.pause();
    resumeSaveNow();
    booksSaveNow();
    g_library.flush(1000);
    requestRestart();
  }, 1500);  // the answer reaches the page first
  return json(obj({{"version", str(version)}}));
}

// the address, and either a connect code from the server's admin page or a token typed in
std::string serverInfoJson();  // below, with the routes' bodies

Response Server::putServer(const Body& b) {
  std::string url, code, token;
  bool hasUrl = b.text("url", url), hasToken = b.text("token", token);
  if (hasUrl) {
    while (!url.empty() && (url.back() == '/' || url.back() == ' ')) url.pop_back();
    while (!url.empty() && url[0] == ' ') url.erase(0, 1);
    if (!(url.compare(0, 8, "https://") == 0 || url.compare(0, 7, "http://") == 0)) return error(400, "url");
  }
  std::string typed;
  if (b.text("code", typed))
    for (char c : typed)
      if (c >= '0' && c <= '9') code += c;
  auto serverJson = [] {
    auto out = std::make_shared<std::string>();
    onMain([out] { *out = serverInfoJson(); });
    return json(*out);
  };
  if (!code.empty()) {
    if (code.size() != 6) return error(400, "code");
    std::string target = url;
    if (target.empty()) onMain([&target] { target = g_config.server.url; });
    std::string body;
    int st = coreCall(true, target + "/device/pair", "{\"code\":\"" + code + "\",\"name\":\"Rondo\"}", body);
    if (st == 403) return error(403, "code");
    if (st == 0) return error(400, "unreachable");
    if (st < 200 || st >= 300) return error(400, "HTTP " + std::to_string(st));
    Body reply(body);
    std::string paired;
    if (!reply.text("token", paired) || paired.empty()) return error(403, "code");
    onMain([target, paired] {
      g_config.server.url = target, g_config.server.token = paired;  // YouTube's Connect to stays as chosen
      saveConfigNow();
      if (g_onServerChanged) g_onServerChanged();
    });
    fprintf(stderr, "rondo: dashboard: connected to a server with a connect code\n");
    return serverJson();
  }
  bool direct;
  if (b.flag("direct", direct) && !hasUrl && !hasToken)
    onMain([direct] {
      if (g_config.server.direct == direct) return;
      if (!direct && g_config.server.url.empty()) return;  // no server to use: direct it stays
      g_config.server.direct = direct;
      saveConfigNow();
      if (g_onServerChanged) g_onServerChanged();
    });
  if (hasUrl || hasToken) {
    while (!token.empty() && token.back() == ' ') token.pop_back();
    while (!token.empty() && token[0] == ' ') token.erase(0, 1);
    onMain([hasUrl, url, token] {
      if (hasUrl && !url.empty()) g_config.server.url = url;
      if (!token.empty()) g_config.server.token = token;
      saveConfigNow();
      if (g_onServerChanged) g_onServerChanged();
    });
  }
  return serverJson();
}

// reachability from /healthz (no token), then an authenticated call to check the token: the Rondo
// server's own, whatever YouTube's source (/@server/, Api::urlFor)
Response Server::testServer() {
  bool none = false;
  onMain([&none] { none = g_config.server.url.empty(); });
  if (none) return json(obj({{"ok", "false"}, {"error", str("none")}}));
  int64_t started = monoNs();
  std::string body;
  int st = coreCall(false, "/@server/healthz", "", body);
  int64_t latency = (monoNs() - started) / 1000000;
  Health h;
  if (st == 200 && !parseHealth(body, h)) st = 0;
  if (st == 200) {
    std::string ignored;
    st = coreCall(false, "/@server/time", "", ignored);
  }
  if (st == 200)
    return json(obj({{"ok", "true"},
                     {"latencyMs", num(latency)},
                     {"ytdlp", h.ytdlp.empty() ? kNull : str(h.ytdlp)},
                     {"version", h.version.empty() ? kNull : str(h.version)},
                     {"versionNeeded", str(kServerVersionNeeded)},
                     {"versionOk", boolean(!serverTooOld(h.version))},
                     {"playbackOk", h.lastResolveOk < 0 ? kNull : boolean(h.lastResolveOk == 1)},
                     {"signedIn", boolean(h.music || h.videos)}}));
  if (st > 0) return json(obj({{"ok", "false"}, {"error", str(st == 401 || st == 403 ? "unauthorized" : "HTTP " + std::to_string(st))}}));
  return json(obj({{"ok", "false"}, {"error", str("unreachable")}}));
}

// UI thread from here on: the routes' bodies

// Settings › Server: where YouTube comes from. direct: Rondo talks to YouTube itself (chosen, or no
// server set up); directChosen: the choice as made
std::string serverInfoJson() {
  return obj({{"url", str(g_config.server.url)},
              {"tokenSet", boolean(!g_config.server.token.empty())},
              {"connected", boolean(serverConnected())},
              {"direct", boolean(directMode())},
              {"directChosen", boolean(g_config.server.direct)}});
}

// Settings › Sound: the player's part (the amplifier, the volume limit) beside the outputs' sound
std::string soundPageJson(int askedAmp = -9, int askedLimit = -1) {
  PlayerState s = g_player.state();
  std::string j = soundJson();
  j.pop_back();
  int maxVol = s.volumeMax > 0 ? s.volumeMax : 13;
  int amp = askedAmp != -9 ? askedAmp : s.amplifier;
  int limit = askedLimit >= 0 ? askedLimit : std::min(maxVol, std::max(0, int(s.volumeLimit)));
  return j + ",\"amplifier\":" + std::to_string(amp) + ",\"volumeLimit\":" + std::to_string(limit) +
         ",\"maxVolume\":" + std::to_string(maxVol) + "}";
}

Response putSound(const Body& b) {
  std::string out, v;
  b.text("output", out);
  int64_t n;
  bool f;
  int askedAmp = -9, askedLimit = -1;
  std::array<float, 10> gains{};
  bool hasGains = false;
  if (yyjson_val* g = b.get("custom"))
    if (yyjson_is_arr(g) && yyjson_arr_size(g) == 10) {
      hasGains = true;
      size_t i, max;
      yyjson_val* e;
      yyjson_arr_foreach(g, i, max, e) gains[i] = yyjson_is_num(e) ? float(yyjson_get_num(e)) : 0.f;
    }
  if (b.text("savePreset", v)) {
    if (!hasGains) return error(400, "custom");
    std::string problem = soundSaveUserPreset(out, v, gains);
    if (!problem.empty()) return error(400, problem);
  } else if (hasGains && !soundSetCustom(out, gains)) {
    return error(400, "output");
  }
  if (b.text("preset", v) && !soundSetPreset(out, v)) return error(400, "preset");
  if (b.integer("boostDb", n) && !soundSetBoost(out, int(n))) return error(400, "boostDb");
  if (b.flag("leveling", f)) soundSetLeveling(f);
  if (b.text("deletePreset", v) && !soundDeleteUserPreset(v)) return error(404, "preset");
  if (b.integer("amplifier", n)) {
    if (n < 0 || n > 3 || g_player.state().amplifier < 0) return error(400, "amplifier");
    g_player.amplifier(int(n), g_prefsPath.substr(0, g_prefsPath.rfind('/') + 1) + "amplifier-shipped.bin");
    askedAmp = int(n);
  }
  if (b.integer("volumeLimit", n)) {
    PlayerState s = g_player.state();
    askedLimit = int(std::max<int64_t>(0, std::min<int64_t>(s.volumeMax > 0 ? s.volumeMax : 13, n)));
    g_player.setVolumeLimit(askedLimit);
  }
  return json(soundPageJson(askedAmp, askedLimit));
}

Response putDateTime(const Body& b) {
  bool f;
  int autoTime = -1, autoZone = -1, clock24 = -1;
  if (b.flag("autoTime", f)) autoTime = f;
  if (b.flag("autoZone", f)) autoZone = f;
  if (b.flag("clock24", f)) clock24 = f;
  if (autoTime >= 0 || autoZone >= 0 || clock24 >= 0) dateTimeSetAuto(autoTime, autoZone, clock24);
  std::string zone, problem;
  if (b.text("zone", zone)) problem = dateTimeSetZone(zone);
  int64_t epoch;
  if (problem.empty() && b.integer("now", epoch)) problem = dateTimeSetClock(epoch);
  if (!problem.empty()) return error(400, problem);
  return json(dateTimeJson());
}

// a YouTube link (watch?v=, youtu.be/, /shorts/, /live/, /embed/) or an id itself: the 11-character id, or ""
std::string videoIdIn(const std::string& text) {
  std::string t = text;
  while (!t.empty() && isspace((unsigned char)t.back())) t.pop_back();
  while (!t.empty() && isspace((unsigned char)t[0])) t.erase(0, 1);
  auto valid = [](const std::string& id) {
    if (id.size() != 11) return false;
    for (char c : id)
      if (!isalnum((unsigned char)c) && c != '-' && c != '_') return false;
    return true;
  };
  if (valid(t)) return t;
  for (const char* key : {"v=", "youtu.be/", "/shorts/", "/live/", "/embed/"}) {
    size_t at = t.find(key);
    if (at == std::string::npos) continue;
    std::string id = t.substr(at + strlen(key), 11);
    if (valid(id)) return id;
  }
  return "";
}

// A YouTube Music playlist in a link ("…/playlist?list=PL…", "…/browse/VLPL…") or as its id ("PL…",
// "OLAK5uy_…", "RD…", "LM"); "" none. A watch link with a list in it is its song, not the list.
std::string playlistIdIn(const std::string& text) {
  std::string t = text;
  while (!t.empty() && isspace((unsigned char)t.back())) t.pop_back();
  while (!t.empty() && isspace((unsigned char)t[0])) t.erase(0, 1);
  auto valid = [](const std::string& id) {
    if (id.size() < 2 || id.size() > 80) return false;
    for (char c : id)
      if (!isalnum((unsigned char)c) && c != '-' && c != '_') return false;
    return true;
  };
  std::string id;
  size_t at;
  if ((at = t.find("list=")) != std::string::npos && t.find("v=") == std::string::npos) {
    id = t.substr(at + 5);
    id = id.substr(0, id.find_first_of("&#?/"));
  } else if ((at = t.find("/browse/VL")) != std::string::npos) {
    id = t.substr(at + 10);
    id = id.substr(0, id.find_first_of("&#?/"));
  } else if (t.find('/') == std::string::npos && t.find('.') == std::string::npos) {
    id = t.compare(0, 2, "VL") == 0 && t.size() > 4 ? t.substr(2) : t;
    bool known = false;
    for (const char* k : {"PL", "OLAK5uy_", "RD", "LM", "UU", "FL", "LL"}) known = known || id.compare(0, strlen(k), k) == 0;
    if (!known || id.size() == 11) id.clear();  // 11 characters: a video's id
  }
  return valid(id) ? id : "";
}

std::string subtitleChoicesJson() {
  std::vector<std::string> sizes, colors, edges, langs;
  // the names in the Rondo's language (subtitles.h holds their keys)
  for (const char* n : kSubSizes) sizes.push_back(str(tr(n)));
  for (const SubColor& c : kSubColors) {
    char hex[8];
    snprintf(hex, sizeof(hex), "#%06x", unsigned(c.rgb));
    colors.push_back(obj({{"name", str(tr(c.name))}, {"hex", str(hex)}}));
  }
  for (const char* n : kSubEdges) edges.push_back(str(tr(n)));
  for (const char* l : {"", "en", "az", "tr", "ru", "de", "fr", "es", "it", "pt", "ar", "fa", "uk", "ja", "ko", "zh", "hi"})
    langs.push_back(obj({{"code", str(l)}, {"name", str(*l ? languageName(l) : tr("subtitles.videosOwn"))}}));
  return obj({{"sizes", arr(sizes)}, {"colors", arr(colors)}, {"edges", arr(edges)}, {"languages", arr(langs)}});
}

std::string settingsJson() {
  static const int timeouts[] = {15, 30, 60, 120, 300, 600};
  int sec = g_prefs.screenTimeoutMs / 1000, best = 60;
  for (int t : timeouts)
    if (abs(t - sec) < abs(best - sec)) best = t;
  return obj({{"videoQuality", g_prefs.videoQuality ? num(int64_t(g_prefs.videoQuality)) : kNull},
              {"brightness", num(int64_t((g_prefs.brightness * 100 + 127) / 255))},
              {"screenTimeoutSec", num(int64_t(best))},
              {"lyricsOnOpen", boolean(g_config.behavior.lyricsOnOpen)},
              {"wheelAcceleration", str(g_config.behavior.wheelAcceleration)},
              {"wheelVibration", str(g_config.behavior.wheelVibration)},
              {"clickSound", boolean(g_prefs.clickSound)},
              // Settings › Display › Subtitles: the same choices, by index, as on the Rondo
              {"subtitles", boolean(g_prefs.subtitles)},
              {"subLang", str(g_prefs.subLang)},
              {"subSize", num(int64_t(g_prefs.subSize))},
              {"subColor", num(int64_t(g_prefs.subColor))},
              {"subOpacity", num(int64_t(g_prefs.subOpacity))},
              {"subBack", num(int64_t(g_prefs.subBack))},
              {"subBackOpacity", num(int64_t(g_prefs.subBackOpacity))},
              {"subEdge", num(int64_t(g_prefs.subEdge))},
              {"subChoices", subtitleChoicesJson()},
              // Settings › Language (the page's own list of them comes with its texts)
              {"language", str(lang::current())}});
}

std::string putSettings(const Body& b) {
  int64_t v;
  if (b.has("videoQuality")) {
    g_prefs.videoQuality = b.integer("videoQuality", v) && (v == 360 || v == 480 || v == 720) ? int(v) : 0;
  }
  if (b.integer("brightness", v)) {
    g_prefs.brightness = int(std::max<int64_t>(10, std::min<int64_t>(100, v)) * 255 / 100);
    applyBrightness(g_prefs.brightness);
  }
  if (b.integer("screenTimeoutSec", v)) {
    static const int timeouts[] = {15, 30, 60, 120, 300, 600};
    int best = 60;
    for (int t : timeouts)
      if (abs(t - int(v)) < abs(best - int(v))) best = t;
    g_prefs.screenTimeoutMs = best * 1000;
  }
  bool f;
  if (b.flag("clickSound", f)) g_prefs.clickSound = f;
  // subtitles: on or off, the language, the look (each in its range), or YouTube's look again
  if (b.flag("subtitles", f)) g_prefs.subtitles = f;
  std::string code;
  if (b.text("subLang", code)) g_prefs.subLang = cleanLang(code);
  auto pick = [&](const char* k, int& out, int lo, int hi) {
    if (b.integer(k, v)) out = int(std::max<int64_t>(lo, std::min<int64_t>(hi, v)));
  };
  pick("subSize", g_prefs.subSize, 0, 3);
  pick("subColor", g_prefs.subColor, 0, 7);
  pick("subOpacity", g_prefs.subOpacity, 25, 100);
  pick("subBack", g_prefs.subBack, 0, 7);
  pick("subBackOpacity", g_prefs.subBackOpacity, 0, 100);
  pick("subEdge", g_prefs.subEdge, 0, 4);
  if (b.flag("subReset", f) && f) resetSubtitleStyle();
  // the language: the Rondo's, and so this page's (it loads again)
  if (b.text("language", code) && code != lang::current() && !lang::nameOf(cleanLang(code)).empty())
    setLanguage(cleanLang(code), LanguageFrom::Dashboard);
  savePrefsNow();
  bool changed = false;
  if (b.flag("lyricsOnOpen", f)) g_config.behavior.lyricsOnOpen = f, changed = true;
  std::string s;
  if (b.text("wheelAcceleration", s) && (s == "off" || s == "normal" || s == "fast")) {
    g_config.behavior.wheelAcceleration = s, changed = true;
    if (g_app->onAccelerationChanged) g_app->onAccelerationChanged();
  }
  if (b.text("wheelVibration", s) && (s == "off" || s == "light" || s == "normal" || s == "strong"))
    g_config.behavior.wheelVibration = s, changed = true;
  if (changed) saveConfigNow();
  return settingsJson();
}

std::string themeJson() {
  const Theme& t = g_config.theme;
  std::vector<std::string> menu, presets;
  for (const MenuEntry& m : t.menu) {
    std::vector<std::pair<std::string, std::string>> f = {{"id", str(m.id)}, {"label", str(menuLabel(m.id))}, {"visible", boolean(m.visible)}};
    if (m.id == "settings") f.push_back({"locked", "true"});
    menu.push_back(obj(f));
  }
  for (const AccentPreset& p : kAccentPresets) presets.push_back(obj({{"name", str(accentName(p))}, {"accent", str(p.color)}}));
  return obj({{"accent", str(t.accent)},
              {"appearance", str(t.appearance)},
              {"textScale", num(double(t.textScale))},
              {"menu", arr(menu)},
              {"presets", arr(presets)}});
}

std::string putTheme(const Body& b) {
  Theme t = g_config.theme;
  std::string s;
  if (b.text("accent", s)) t.accent = s;
  if (b.text("appearance", s)) t.appearance = s;
  double d;
  if (b.real("textScale", d)) t.textScale = float(d);
  yyjson_val* menu = b.get("menu");
  if (yyjson_is_arr(menu)) {
    std::vector<MenuEntry> entries;
    bool ok = true;
    size_t i, n;
    yyjson_val* e;
    yyjson_arr_foreach(menu, i, n, e) {
      yyjson_val* id = yyjson_obj_get(e, "id");
      if (!yyjson_is_str(id)) {
        ok = false;
        break;
      }
      yyjson_val* vis = yyjson_obj_get(e, "visible");
      entries.push_back({yyjson_get_str(id), yyjson_is_bool(vis) ? yyjson_get_bool(vis) : true});
    }
    if (ok) t.menu = entries;
  }
  sanitize(t);
  g_config.theme = t;
  saveConfigNow();
  themeChanged();
  return themeJson();
}

std::string librarySongJson(const Track& t) {
  return obj({{"path", str(t.path)},
              {"title", str(t.title)},
              {"artist", str(t.artist)},
              {"album", str(t.album)},
              {"track", num(int64_t(t.track))},
              {"disc", num(int64_t(t.disc))},
              {"year", num(int64_t(t.year))},
              {"albumArtist", str(t.albumArtist)},
              {"genre", str(t.genre)},
              {"plays", num(int64_t(t.plays))},
              {"lastPlayed", num(t.lastPlayed)},
              {"rating", num(int64_t(t.rating))},
              {"durationSec", t.durationSec < 0 ? kNull : num(int64_t(t.durationSec))},
              {"size", num(t.size)},
              {"modified", num(t.modified)},
              {"art", "true"}});
}

// ---- audiobooks (shell/books.h) ----

// where the dashboard puts a book: the card's Audiobooks folder, in whatever case it is, else a new one
std::string audiobooksFolder() {
  std::string root = cardRoot().empty() ? kRoots[0] : cardRoot();
  if (DIR* d = opendir(root.c_str())) {
    std::string found;
    while (dirent* e = readdir(d))
      if (e->d_name[0] != '.' && inBookFolder(root + "/" + e->d_name + "/x") && isDir(root + "/" + e->d_name)) found = e->d_name;
    closedir(d);
    if (!found.empty()) return root + "/" + found;
  }
  return root + "/Audiobooks";
}

std::string bookSummaryJson(const Book& b) {
  BookPlay d = bookDetails(b);
  BookProgress p = bookProgress(b, d);
  const BookPlay* now = bookNow();
  PlayerState s = g_player.state();
  bool playing = now && now->key == b.key;
  std::string left = p.finished ? tr("book.finished")
                     : p.started ? tr("book.left", {{"time", listenTime(std::max<int64_t>(0, d.lengthMs - p.ms), p.speed)}})
                                 : listenTime(d.lengthMs, 100);
  return obj({{"key", str(b.key)},
              {"title", str(b.title)},
              {"author", str(b.author)},
              {"narrator", str(d.narrator)},
              // its artwork: a file's picture (GET /api/art), or a picture in the book's folder (/api/photo)
              {"cover", str(b.cover)},
              {"coverIsPhoto", boolean(ui::isPhotoName(b.cover))},
              {"durationMs", num(d.lengthMs)},
              {"positionMs", num(p.ms)},
              {"started", boolean(p.started)},
              {"finished", boolean(p.finished)},
              {"lastPlayed", num(p.lastPlayed)},
              {"speed", num(int64_t(p.speed))},
              {"speedText", str(speedLabel(p.speed))},
              {"status", str(left)},
              {"lengthText", str(listenTime(d.lengthMs, 100))},
              {"chapters", num(int64_t(d.skips ? 0 : d.chapters.size()))},
              {"bookmarks", num(int64_t(g_library.bookmarks(b.key).size()))},
              {"files", num(int64_t(b.files.size()))},
              {"playing", boolean(playing)},
              {"paused", boolean(playing && !s.playing)}});
}

std::string booksJson() {
  std::vector<std::string> books;
  for (const Book& b : g_library.books()) books.push_back(bookSummaryJson(b));
  std::vector<std::string> speeds;
  for (int v : kSpeeds) speeds.push_back(obj({{"value", num(int64_t(v))}, {"text", str(speedLabel(v))}}));
  return obj({{"books", arr(books)}, {"scanning", boolean(g_library.scanning())}, {"folder", str(audiobooksFolder())}, {"speeds", arr(speeds)}});
}

std::string bookDetailJson(const std::string& key) {
  const Book* b = g_library.bookByKey(key);
  if (!b) return kNull;
  BookPlay d = bookDetails(*b);
  BookProgress p = bookProgress(*b, d);
  int current = chapterAt(d.chapters, p.place);
  std::vector<std::string> chapters;
  if (!d.skips)
    for (size_t i = 0; i < d.chapters.size(); i++) {
      const Chapter& c = d.chapters[i];
      chapters.push_back(obj({{"title", str(chapterName(d, int(i)))}, {"startMs", num(c.bookStartMs)}, {"lengthMs", num(c.endMs - c.startMs)}}));
    }
  std::vector<Bookmark> marks = g_library.bookmarks(key);
  std::sort(marks.begin(), marks.end(), [](const Bookmark& a, const Bookmark& b) { return a.created > b.created; });
  std::vector<std::string> bm;
  for (const Bookmark& m : marks) {
    Place at{0, m.positionMs};
    for (size_t i = 0; i < d.paths.size(); i++)
      if (d.paths[i] == m.file) at.file = int(i);
    int c = chapterAt(d.chapters, at);
    int64_t inChapter = c >= 0 ? at.ms - d.chapters[size_t(c)].startMs : at.ms;
    bm.push_back(obj({{"created", num(m.created)},
                      {"positionMs", num(bookMsOf(d.fileMs, at))},
                      {"chapter", str(d.skips ? "" : chapterName(d, c))},
                      {"inChapterMs", num(std::max<int64_t>(0, inChapter))}}));
  }
  std::string summary = bookSummaryJson(*b);
  summary.pop_back();  // the summary's fields, then these
  return summary + ",\"chapterList\":" + arr(chapters) + ",\"current\":" + num(int64_t(p.started ? current : -1)) +
         ",\"bookmarkList\":" + arr(bm) + "}";
}

// --- YouTube Music's podcasts (podcasts.h) ---

// a list from the source through rondo-core, each episode with the Y1's place and marks (UI thread);
// the source's status when it couldn't (503: no cookies.txt, 404: a server before podcasts)
Response podcastSource(const std::string& path, const std::string& showId = "") {
  std::string body;
  int st = coreCall(false, path, "", body, 40000);
  if (st != 200) {
    // a server before podcasts: its routes answer 404, and its search takes no podcast type (400)
    bool old = st == 404 || (st == 400 && path.compare(0, 19, "/music/search?type=") == 0);
    return error(st == 503 || st == 404 || st == 410 || st == 400 ? st : 502, st == 503 ? "no_cookies" : old ? "old_server" : st == 410 ? "expired" : "source");
  }
  return onUi([body, showId] { return json(podcastListJson(body, showId)); });
}

// the episode a page names: {id, title, show, showId, thumb, lengthMs, progress}
bool episodeIn(const Body& b, Episode& out) {
  std::string id, title, show, showId, thumb;
  int64_t len = 0, progress = -1;
  if (!b.text("id", id) || id.size() != 11) return false;
  b.text("title", title), b.text("show", show), b.text("showId", showId), b.text("thumb", thumb);
  b.integer("lengthMs", len), b.integer("progress", progress);
  out = episodeFromFields(id, title, show, showId, thumb, len, int(progress));
  return true;
}

// --- the main menu's Podcasts (rss.h): RSS feeds ---

// a feed through the local server, waited for while it's still being read (202): its body, or the status
int rssFeedCall(const std::string& path, std::string& body) {
  int st = 0;
  for (int tries = 0; tries < 6; tries++) {  // the local server answers within 20 s each time
    st = coreCall(false, path, "", body, 30000);
    if (st != 202) break;
  }
  return st;
}
Response rssFeedError(int st) {
  return error(st == 422 ? 422 : st == 0 || st == 504 ? 504 : 502, st == 422 ? "not_feed" : st == 0 || st == 504 ? "offline" : st == 202 ? "slow" : "upstream");
}
// a show's page: what it is and its episodes (newest first, a story's first first), each with the Y1's marks
std::string rssShowPageJson(const std::string& body, const RssShow& asked) {
  RssShow got;
  std::vector<RssEpisode> eps;
  if (!parseRssFeed(body, got, eps)) return "";
  got.id = asked.id.empty() ? got.id : asked.id;
  got.priv = asked.priv;
  if (asked.art.find("mzstatic.com/") != std::string::npos) got.art = asked.art;
  if (got.genre.empty()) got.genre = asked.genre;
  if (!got.apple) got.apple = asked.apple;
  if (const RssShow* k = rssShow(got.id))
    if (k->art.find("mzstatic.com/") != std::string::npos) got.art = k->art;
  sortRssEpisodes(eps, got.serial);
  for (RssEpisode& e : eps) e.show = got.id, e.showTitle = got.title;
  rssNoteFeed(got, eps);
  std::string out = "{\"show\":" + rssShowJson(got) + ",\"episodes\":[";
  for (size_t k = 0; k < eps.size(); k++) out += (k ? "," : "") + rssEpisodeJson(eps[k]);
  return out + "]}";
}

// POST /api/books/play {key, from: "resume" | "start" | "chapter" | "bookmark" | "at", index, created, positionMs}
Response playBookRequest(const Body& body) {
  std::string key, from = "resume";
  const Book* b = body.text("key", key) ? g_library.bookByKey(key) : nullptr;
  if (!b) return error(404, "not found");
  body.text("from", from);
  BookPlay d = bookDetails(*b);
  int64_t v = 0;
  if (from == "start") playBookFrom(*b, {0, 0});
  else if (from == "chapter" && body.integer("index", v) && v >= 0 && v < int64_t(d.chapters.size()))
    playBookFrom(*b, {d.chapters[size_t(v)].file, d.chapters[size_t(v)].startMs});
  else if (from == "bookmark" && body.integer("created", v)) {
    for (const Bookmark& m : g_library.bookmarks(key))
      if (m.created == v)
        for (size_t i = 0; i < d.paths.size(); i++)
          if (d.paths[i] == m.file) playBookFrom(*b, {int(i), m.positionMs});
  } else if (from == "at" && body.integer("positionMs", v)) {
    playBookFrom(*b, placeAt(d.fileMs, std::max<int64_t>(0, v)));
  } else {
    playBook(*b);
  }
  return json(obj({{"player", playerJson()}, {"book", bookDetailJson(key)}}));
}

std::string libraryJson() {
  if (g_library.songs().empty() && !g_library.scanning()) rescan();
  // the songs' and videos' part is built again only when the library changed (800+ songs)
  static uint64_t builtFor = 0;
  static std::string songsPart, videosPart;
  if (builtFor != g_library.generation()) {
    builtFor = g_library.generation();
    std::vector<std::string> songs, videos;
    for (const Track* t : g_library.songs()) songs.push_back(librarySongJson(*t));
    for (const Track* t : g_library.videos())
      videos.push_back(obj({{"path", str(t->path)},
                            {"title", str(t->title)},
                            {"durationSec", t->durationSec < 0 ? kNull : num(int64_t(t->durationSec))},
                            {"size", num(t->size)},
                            {"modified", num(t->modified)}}));
    songsPart = arr(songs), videosPart = arr(videos);
  }
  // the storages' top folders (the card's first): where the page puts an upload by its kind (Music,
  // Movies or Videos, Pictures), and the card's own Music when there is none yet
  std::vector<std::string> folders;
  for (const char* r : kRoots) {
    if (!isDir(r)) continue;
    std::vector<std::string> names;
    if (DIR* d = opendir(r)) {
      while (dirent* e = readdir(d))
        if (e->d_name[0] != '.' && isDir(std::string(r) + "/" + e->d_name)) names.push_back(e->d_name);
      closedir(d);
    }
    std::sort(names.begin(), names.end());
    if (std::find(names.begin(), names.end(), "Music") == names.end()) folders.push_back(str(std::string(r) + "/Music"));
    for (const std::string& n : names) folders.push_back(str(std::string(r) + "/" + n));
  }
  // Continue watching (video_places.h): the card's videos started on the Rondo, the last watched first
  std::vector<std::string> watching;
  for (const Item& v : continueWatchingCard()) {
    std::string key = videoPlaceKey(v);
    const BookState* st = g_library.bookState(key);
    if (!st) continue;
    watching.push_back(obj({{"path", str(v.id)},
                            {"positionMs", num(st->positionMs)},
                            {"atText", str(formatTime(int(st->positionMs / 1000)))},
                            {"leftText", str(videoLeftText(key, v.durationSec))},
                            {"lastPlayed", num(st->lastPlayed)}}));
  }
  return obj({{"songs", songsPart}, {"videos", videosPart}, {"watching", arr(watching)}, {"scanning", boolean(g_library.scanning())},
              {"folders", arr(folders)}});
}

std::string playlistJson(const Playlist& p) {
  std::vector<std::string> paths;
  int missing = 0, duration = 0;
  for (const std::string& path : p.paths) {
    paths.push_back(str(path));
    const Track* t = g_library.find(path);
    if (!t || t->gone) missing++;
    else if (t->durationSec > 0) duration += t->durationSec;
  }
  std::vector<std::pair<std::string, std::string>> o = {{"name", str(p.name)},           {"title", str(p.title())},
                                                        {"paths", arr(paths)},          {"missing", num(int64_t(missing))},
                                                        {"durationSec", num(int64_t(duration))}};
  if (p.youtube) {  // a downloaded YouTube Music playlist: it follows YouTube's (downloads.h)
    o.push_back({"youtube", "true"});
    o.push_back({"ytId", str(playlistDownloadOf(p.name))});
  }
  if (!p.cover.empty()) o.push_back({"cover", str(p.cover)});  // its picture (GET /api/photo)
  return obj(o);
}

// A Spotify import (spotify_import.h): the playlist, how far the looking is, each song with what was
// found for it (its picture through /api/thumb) and the one picked (-1 skipped)
std::string spotifyJson() {
  const SpotifyImport& im = spotifyImport();
  static const char* kStates[] = {"waiting", "found", "unsure", "missing", "failed"};
  std::vector<std::string> songs;
  for (const ImportSong& x : im.songs) {
    std::vector<std::string> found;
    for (const Item& c : x.found)
      found.push_back(obj({{"id", str(c.id)}, {"kind", str(c.kind)}, {"title", str(c.title)}, {"subtitle", str(c.subtitle)}, {"durationSec", num(int64_t(c.durationSec))},
                           {"art", c.thumb.empty() ? kNull : str("/api/thumb?path=" + encode(c.thumb))}}));
    songs.push_back(obj({{"title", str(x.title)}, {"artists", str(x.artists)}, {"album", str(x.album)}, {"durationMs", num(int64_t(x.durationMs))},
                         {"state", str(kStates[x.state])}, {"pick", num(int64_t(x.pick))}, {"found", arr(found)}}));
  }
  // total: the songs read so far (all of them once reading is over); spotifyTotal: what Spotify says it has
  return obj({{"key", str(im.key)}, {"name", str(im.name)}, {"cover", im.cover.empty() ? kNull : str(im.cover)},
              {"limited", im.limited.empty() ? kNull : str(im.limited)}, {"reading", boolean(im.reading)}, {"spotifyTotal", num(int64_t(im.total))},
              {"running", boolean(im.running)}, {"done", num(int64_t(im.done))}, {"total", num(int64_t(im.songs.size()))}, {"songs", arr(songs)}});
}

// Smart playlists (core/smart.h): each with its rules and what they pick now
std::string smartJson(const SmartPlaylist& p, size_t paths = 0) {
  std::vector<const Track*> songs = SmartPlaylists::songs(p, g_library);
  int duration = 0;
  std::vector<std::string> list;
  for (const Track* t : songs) {
    if (t->durationSec > 0) duration += t->durationSec;
    if (list.size() < paths) list.push_back(str(t->path));
  }
  std::string j = SmartPlaylists::toJson(p);
  while (!j.empty() && (j.back() == '\n' || j.back() == '}')) j.pop_back();
  return j + ",\"name\":" + str(p.name) + ",\"count\":" + std::to_string(songs.size()) + ",\"durationSec\":" +
         std::to_string(duration) + (paths ? ",\"paths\":" + arr(list) : std::string()) + "}";
}

std::string smartListJson() {
  std::vector<std::string> all;
  for (const SmartPlaylist& p : g_smart.all()) all.push_back(smartJson(p));
  return obj({{"playlists", arr(all)}});
}

// the "playlist" object of a body, as a smart playlist
bool smartFrom(const Body& b, SmartPlaylist& p) {
  yyjson_val* v = b.get("playlist");
  if (!yyjson_is_obj(v)) return false;
  size_t len = 0;
  char* text = yyjson_val_write(v, 0, &len);
  bool ok = text && SmartPlaylists::fromJson(std::string(text, len), p);
  free(text);
  return ok;
}

// --- Files: the card as it is, for the dashboard's file manager ---

std::string kindOfFile(const std::string& name, bool dir) {
  if (dir) return "folder";
  std::string x = extOf(name);
  if (isAudioExtension(x)) return "song";
  static const std::set<std::string> video = {"mp4", "m4v", "mov", "mkv", "3gp", "webm"}, image = {"jpg", "jpeg", "png", "gif", "webp", "bmp"},
                                      text = {"lrc", "srt", "ass", "vtt", "txt", "m3u8", "m3u", "json"};
  if (video.count(x)) return "video";
  if (image.count(x)) return "image";
  if (text.count(x)) return "text";
  return "other";
}
bool isDirPath(const std::string& p) {
  struct stat st;
  return stat(p.c_str(), &st) == 0 && S_ISDIR(st.st_mode);
}
std::string filesJson(const std::string& dir) {
  std::vector<std::string> entries;
  if (DIR* d = opendir(dir.c_str())) {
    while (dirent* e = readdir(d)) {
      if (e->d_name[0] == '.') continue;  // hidden, and the .part of an upload
      std::string p = dir + "/" + e->d_name;
      struct stat st;
      if (stat(p.c_str(), &st) != 0) continue;
      bool folder = S_ISDIR(st.st_mode);
      const Track* t = folder ? nullptr : g_library.find(p);
      std::vector<std::pair<std::string, std::string>> fields = {
          {"name", str(e->d_name)}, {"kind", str(kindOfFile(e->d_name, folder))}, {"size", num(int64_t(folder ? 0 : st.st_size))},
          {"modified", num(int64_t(st.st_mtime) * 1000)}};
      if (t) fields.push_back({"title", str(t->title)}), fields.push_back({"artist", str(t->artist)});
      entries.push_back(obj(fields));
    }
    closedir(d);
  }
  std::string parent;
  for (const char* r : kRoots)
    if (dir != r && inside(dir)) parent = dir.substr(0, dir.rfind('/'));
  std::vector<std::string> roots;
  for (const char* r : kRoots)
    if (isDirPath(r)) roots.push_back(obj({{"path", str(r)}, {"name", str(files::rootName(r))}}));  // as Library › Files names them
  return obj({{"path", str(dir)}, {"parent", parent.empty() ? kNull : str(parent)}, {"entries", arr(entries)}, {"roots", arr(roots)}});
}
bool isRoot(const std::string& p) {
  for (const char* r : kRoots)
    if (p == r) return true;
  return false;
}
// what's in a folder, files and folders, deepest first (a delete's order)
void walkDeep(const std::string& dir, std::vector<std::string>& out, int depth = 0) {
  if (depth > 16) return;
  if (DIR* d = opendir(dir.c_str())) {
    std::vector<std::string> names;
    while (dirent* e = readdir(d))
      if (strcmp(e->d_name, ".") && strcmp(e->d_name, "..")) names.push_back(e->d_name);
    closedir(d);
    for (const std::string& n : names) {
      std::string p = dir + "/" + n;
      if (isDirPath(p)) walkDeep(p, out, depth + 1);
      out.push_back(p);
    }
  }
}

// Library › Organize the card: where everything would go, and how far the moves are
std::string organizeStatusJson() {
  OrganizeStatus s = organizeStatus();
  std::vector<std::string> errors;
  for (const std::string& e : s.errors) errors.push_back(str(e));
  return obj({{"running", boolean(s.running)}, {"finished", boolean(s.finished)}, {"done", num(int64_t(s.done))},
              {"total", num(int64_t(s.total))}, {"moved", num(int64_t(s.moved))}, {"errors", arr(errors)}});
}
// the shows and movies whose years a lookup can find (fill_in.h), and what it found
std::string videoTitleJson(const VideoTitle& t) {
  return obj({{"key", str(t.key)}, {"series", boolean(t.series)}, {"name", str(t.name)}, {"years", str(t.years)},
              {"files", num(int64_t(t.files.size()))}});
}
std::string titlesStatusJson() {
  TitlesStatus s = titlesStatus();
  std::vector<std::string> matches;
  for (const TitleMatch& m : s.matches) {
    std::vector<std::string> found;
    for (const lookup::Title& t : m.found)
      found.push_back(obj({{"name", str(t.name)}, {"years", str(t.years)}, {"detail", str(t.detail)}}));
    matches.push_back(obj({{"title", videoTitleJson(m.title)}, {"found", arr(found)}, {"pick", num(int64_t(m.pick))}, {"failed", boolean(m.failed)}}));
  }
  return obj({{"running", boolean(s.running)}, {"finished", boolean(s.finished)}, {"done", num(int64_t(s.done))},
              {"total", num(int64_t(s.total))}, {"matches", arr(matches)}});
}
// {"names": {"<key>": {"name": "Silo", "years": "2023-"}}}: what the user took from the lookup
OrganizeNames namesFrom(const Body& b) {
  OrganizeNames names;
  yyjson_val* o = b.get("names");
  if (!yyjson_is_obj(o)) return names;
  size_t i, n;
  yyjson_val *k, *v;
  yyjson_obj_foreach(o, i, n, k, v) {
    yyjson_val* name = yyjson_obj_get(v, "name");
    yyjson_val* years = yyjson_obj_get(v, "years");
    if (!yyjson_is_str(name) || !yyjson_is_str(years)) continue;
    names.titles[std::string(yyjson_get_str(k), yyjson_get_len(k))] = {yyjson_get_str(name), yyjson_get_str(years)};
  }
  return names;
}

std::string organizePlanJson(const OrganizeNames& names = {}) {
  static const char* const kinds[] = {"song", "video", "lyrics", "subtitles", "cover"};
  int songs = 0, videos = 0, sidecars = 0, covers = 0, there = 0;
  std::vector<std::string> moves;
  for (auto& p : organizePlans(names)) {
    const OrganizePlan& plan = p.second;
    songs += plan.songs, videos += plan.videos, sidecars += plan.sidecars, covers += plan.covers, there += plan.alreadyThere;
    size_t n = p.first.size() + 1;
    for (const OrganizeMove& m : plan.moves)
      moves.push_back(obj({{"kind", str(kinds[m.kind])}, {"from", str(m.from.substr(n))}, {"to", str(m.to.substr(n))}}));
  }
  std::vector<std::string> titles;
  for (const VideoTitle& t : titlesToLookUp()) titles.push_back(videoTitleJson(t));
  return obj({{"songs", num(int64_t(songs))}, {"videos", num(int64_t(videos))}, {"sidecars", num(int64_t(sidecars))},
              {"covers", num(int64_t(covers))}, {"alreadyThere", num(int64_t(there))}, {"moves", arr(moves)},
              {"status", organizeStatusJson()}, {"titles", arr(titles)}, {"lookup", titlesStatusJson()}});
}

// Library › Fill in (fill_in.h): what the songs lack, and the job's state (its proposals when asked)
std::string fillSummaryJson() {
  FillSummary s = fillInSummary();
  return obj({{"songs", num(int64_t(s.songs))}, {"noGenre", num(int64_t(s.noGenre))}, {"noYear", num(int64_t(s.noYear))},
              {"noAlbum", num(int64_t(s.noAlbum))}, {"noTrack", num(int64_t(s.noTrack))}, {"albums", num(int64_t(s.groups))},
              {"unsupported", num(int64_t(s.unsupported))}});
}
std::string fillStatusJson(bool proposals) {
  FillStatus s = fillInStatus();
  std::vector<std::string> props, errors;
  if (proposals)
    for (const FillProposal& p : s.proposals)
      props.push_back(obj({{"id", num(int64_t(p.id))}, {"artist", str(p.artist)}, {"album", str(p.album)},
                           {"foundArtist", str(p.foundArtist)}, {"foundAlbum", str(p.foundAlbum)}, {"source", str(p.source)},
                           {"genre", str(p.genre)}, {"year", num(int64_t(p.year))}, {"newAlbum", str(p.newAlbum)},
                           {"songs", num(int64_t(p.songs))}, {"tracks", num(int64_t(p.tracks))}}));
  for (const std::string& e : s.errors) errors.push_back(str(e));
  return obj({{"kind", str(s.kind)}, {"running", boolean(s.running)}, {"finished", boolean(s.finished)}, {"canceled", boolean(s.canceled)},
              {"done", num(int64_t(s.done))}, {"total", num(int64_t(s.total))}, {"stopped", str(s.stopped)},
              {"proposals", proposals ? arr(props) : kNull}, {"proposed", num(int64_t(s.proposals.size()))},
              {"notFound", num(int64_t(s.notFound))}, {"failed", num(int64_t(s.failed))}, {"saved", num(int64_t(s.saved))},
              {"found", num(int64_t(s.found))}, {"synced", num(int64_t(s.synced))}, {"had", num(int64_t(s.had))},
              {"instrumental", num(int64_t(s.instrumental))}, {"beside", num(int64_t(s.beside))}, {"errors", arr(errors)}});
}

std::string playlistsJson() {
  std::vector<std::string> all;
  for (const Playlist& p : g_playlists.all()) all.push_back(playlistJson(p));
  return obj({{"playlists", arr(all)}});
}

// songs on the card only, in the order sent, once each
std::vector<std::string> songPaths(const Body& b, bool& ok) {
  std::vector<std::string> in = b.strings("paths", ok), out;
  std::set<std::string> seen;
  for (const std::string& p : in)
    if (inside(p) && isAudioExtension(extOf(p)) && seen.insert(p).second) out.push_back(p);
  return out;
}

// whether `wanted` is another playlist's name than `self`'s ("": a new one), as create() and update()
// find it: told from the playlists, not from the problem's words (those are in the Rondo's language)
bool nameTaken(const std::string& wanted, const std::string& self) {
  std::string c = Playlists::clean(wanted);
  Playlist other, mine;
  if (c.empty() || !g_playlists.get(c, other)) return false;
  return self.empty() || (g_playlists.get(self, mine) && mine.name != other.name);
}

// a Playlists problem: 409 for a name in use (taken), else 400
Response playlistResult(const std::string& problem, const std::string& name, bool taken = false) {
  if (!problem.empty()) return error(taken ? 409 : 400, problem);
  Playlist p;
  if (!name.empty() && g_playlists.get(name, p)) return json(playlistJson(p));
  return okBody();
}

std::string wifiJson() {
  CoreState cs = g_core.state();
  if (!g_joining.empty()) {
    if (cs.wifiState == 4 && g_joining == cs.ssid) g_joining.clear(), g_joinError.clear();
    else if (g_joining == cs.failedSsid) g_joinError = "auth";
  }
  std::set<std::string> savedNames;
  std::vector<std::string> saved, nearby;
  for (int i = 0; i < cs.savedCount; i++) {
    savedNames.insert(cs.saved[i].ssid);
    saved.push_back(obj({{"id", num(int64_t(cs.saved[i].id))}, {"ssid", str(cs.saved[i].ssid)}}));
  }
  static const char* const kSecurity[] = {"open", "wep", "psk", "eap"};
  for (int i = 0; i < cs.networkCount; i++) {  // strongest first, one per name
    const WifiNetwork& n = cs.networks[i];
    if (!n.ssid[0] || !strncmp(n.ssid, "NVRAM WARNING", 13)) continue;
    nearby.push_back(obj({{"ssid", str(n.ssid)},
                          {"signal", num(int64_t(signalLevel(n.rssi)))},
                          {"security", str(kSecurity[std::min<int>(n.security, 3)])},
                          {"saved", boolean(savedNames.count(n.ssid) != 0)}}));
  }
  g_core.wifiScan();  // fresher next time
  return obj({{"enabled", boolean(cs.wifiEnabled == 2)},
              {"current", wifiCurrent(cs)},
              {"joining", g_joining.empty() ? kNull : str(g_joining)},
              {"lastError", g_joinError.empty() ? kNull : str(g_joinError)},
              {"saved", arr(saved)},
              {"nearby", arr(nearby)}});
}

Response Server::joinWifi(const Body& b) {
  std::string ssid, password;
  if (!b.text("ssid", ssid) || ssid.find_first_not_of(' ') == std::string::npos) return error(400, "ssid");
  b.text("password", password);
  return onUi([ssid, password] {
    CoreState cs = g_core.state();
    int security = -1;
    for (int i = 0; i < cs.networkCount; i++)
      if (ssid == cs.networks[i].ssid) security = cs.networks[i].security;
    if (security < 0) security = int(password.empty() ? WifiSecurity::Open : WifiSecurity::Psk);
    if (security == int(WifiSecurity::Eap)) return error(400, "enterprise");
    if (security == int(WifiSecurity::Psk) && password.size() < 8) return error(400, "password");
    g_joining = ssid, g_joinError.clear();
    int savedId = -1;
    for (int i = 0; i < cs.savedCount; i++)
      if (ssid == cs.saved[i].ssid) savedId = cs.saved[i].id;
    // answer first: joining may cut this very connection
    postToMain([ssid, password, security, savedId] {
      if (savedId >= 0 && password.empty()) g_core.wifiConnect(savedId);
      else g_core.wifiJoin(ssid, WifiSecurity(security), password);
    }, 300);
    return okBody();
  });
}

std::string stationJson(int f, const std::string& name) {
  return obj({{"frequency", num(int64_t(f))}, {"name", str(name.empty() ? radioHeardName(f) : name)}});
}

std::string radioJson() {
  PlayerState s = g_player.state();
  const Radio& r = g_config.radio;
  int f = s.fmOn || s.fmStarting ? s.fmFrequency : r.frequency;
  std::string name = s.fmName;
  if (name.empty())
    for (const Preset& p : r.presets)
      if (p.frequency == f && !p.name.empty()) name = p.name;
  if (name.empty()) name = radioHeardName(f);
  std::vector<std::string> presets, found;
  for (const Preset& p : r.presets) presets.push_back(stationJson(p.frequency, p.name));
  for (int x : r.found)
    if (std::none_of(r.presets.begin(), r.presets.end(), [x](const Preset& p) { return p.frequency == x; })) found.push_back(stationJson(x, ""));
  std::vector<std::pair<std::string, std::string>> fields = {
      {"headphones", boolean(power::headset() != 0)},
      {"on", boolean(s.fmOn)},
      {"starting", boolean(s.fmStarting)},
      {"frequency", num(int64_t(f))},
      {"name", str(name)},
      {"text", str(s.fmText)},
      {"signal", num(int64_t(s.fmSignal))},
      {"stereo", boolean(s.fmStereo)},
      {"muted", boolean(s.fmMuted)},
      // the radio's own volume, not the music volume
      {"volume", num(int64_t(s.fmOn ? s.volume : std::max(0, r.speaker && g_prefs.fmSpeakerVolume >= 0 ? g_prefs.fmSpeakerVolume : g_prefs.fmVolume)))},
      {"maxVolume", num(int64_t(s.volumeMax > 0 ? s.volumeMax : 13))},  // the step count the player measured
      {"speaker", boolean(r.speaker)},
      {"seeking", boolean(s.fmSeeking)},
      {"scanning", boolean(s.fmScanning)}};
  if (s.fmError) fields.push_back({"error", str(s.fmError == 1 ? "headphones" : "chip")});
  fields.push_back({"band", str(r.band)});
  fields.push_back({"min", num(int64_t(radioMin()))});
  fields.push_back({"max", num(int64_t(radioMax()))});
  fields.push_back({"presets", arr(presets)});
  fields.push_back({"found", arr(found)});
  return obj(fields);
}

// {"on": bool, "frequency": 1005, "muted": bool, "speaker": bool, "band": "world" | "japan", "volume": n}
std::string putRadio(const Body& b) {
  std::string band;
  if (b.text("band", band) && (band == "world" || band == "japan")) radioSetBand(band);
  bool f;
  if (b.flag("speaker", f)) radioSetSpeaker(f);
  int64_t v;
  if (b.integer("frequency", v)) radioTune(int(v));
  if (b.flag("muted", f) && g_player.state().fmOn) g_player.fmMute(f);
  if (b.integer("volume", v)) {
    int target = int(std::max<int64_t>(0, std::min<int64_t>(13, v)));
    PlayerState s = g_player.state();
    if (s.fmOn) g_player.changeVolume(target - s.volume);
    (g_config.radio.speaker ? g_prefs.fmSpeakerVolume : g_prefs.fmVolume) = target;  // the output's own step
    savePrefsNow();
  }
  if (b.flag("on", f)) {
    if (f) radioStart();  // music pauses for the radio, as on the radio screen
    else g_player.fmStop();
  }
  return radioJson();
}

// the saved stations in the page's order and names
std::string putPresets(const Body& b) {
  yyjson_val* list = b.get("presets");
  if (!yyjson_is_arr(list)) return radioJson();
  std::vector<Preset> presets;
  size_t i, n;
  yyjson_val* e;
  yyjson_arr_foreach(list, i, n, e) {
    if (!yyjson_is_obj(e)) continue;
    yyjson_val* fv = yyjson_obj_get(e, "frequency");
    if (!yyjson_is_int(fv)) continue;
    int f = int(yyjson_get_sint(fv));
    if (f < 760 || f > 1080) continue;
    if (std::any_of(presets.begin(), presets.end(), [f](const Preset& p) { return p.frequency == f; })) continue;
    yyjson_val* nv = yyjson_obj_get(e, "name");
    std::string name = yyjson_is_str(nv) ? yyjson_get_str(nv) : "";
    while (!name.empty() && name.back() == ' ') name.pop_back();
    while (!name.empty() && name[0] == ' ') name.erase(0, 1);
    {  // take(40): forty characters
      size_t at = 0, count = 0;
      while (at < name.size() && count < 40) {
        at++;
        while (at < name.size() && (uint8_t(name[at]) & 0xc0) == 0x80) at++;
        count++;
      }
      name.resize(at);
    }
    presets.push_back({f, name});
  }
  g_config.radio.presets = presets;
  radioSaved();
  return radioJson();
}

std::string bluetoothJson() {
  CoreState s = g_core.state();
  if (s.btPower < 0) return obj({{"available", "false"}});
  // the page polls: searching while it does, and again every 20 s (DashboardServer.kt)
  if (!g_btSession || (!s.btSearching && monoNs() - g_btSearchedAt > 20 * 1000000000LL)) {
    g_btSession = true;
    g_btSearchedAt = monoNs();
    g_core.btSearch(true);
  }
  g_btPolledAt = monoNs();
  std::vector<std::pair<std::string, std::string>> f = {
      {"available", "true"},
      {"state", str(s.btPower == 1 ? "turning_on" : s.btPower == 3 ? "turning_off" : s.btPower == 2 ? "on" : "off")},
      {"searching", boolean(s.btSearching)}};
  if (s.btPower == 2) {
    std::vector<std::string> mine, others;
    for (int i = 0; i < s.btCount; i++) {
      const BtDevice& d = s.bt[i];
      if (d.paired)
        mine.push_back(obj({{"address", str(d.address)},
                            {"name", str(btName(d))},
                            {"kind", str(btKind(d.cod))},
                            {"audio", boolean(btIsAudio(d.cod))},
                            {"status", str(d.a2dp == 2 ? "connected" : d.a2dp == 1 ? "connecting" : "disconnected")}}));
      else
        others.push_back(obj({{"address", str(d.address)},
                              {"name", str(btName(d))},
                              {"kind", str(btKind(d.cod))},
                              {"audio", boolean(btIsAudio(d.cod))},
                              {"pairing", boolean(d.pairing)}}));
    }
    f.push_back({"mine", arr(mine)});
    f.push_back({"others", arr(others)});
  }
  return obj(f);
}

bool validAddress(const std::string& a) {  // BluetoothAdapter.checkBluetoothAddress
  if (a.size() != 17) return false;
  for (size_t i = 0; i < 17; i++) {
    if (i % 3 == 2) {
      if (a[i] != ':') return false;
    } else if (!isdigit((unsigned char)a[i]) && !(a[i] >= 'A' && a[i] <= 'F')) {
      return false;
    }
  }
  return true;
}

Response Server::api(Request& r, const std::string& path) {
  const std::string& m = r.method;
  if (path == "/pair" && m == "POST") return pair(r);
  std::string token = r.headers.count("x-rondo-session") ? r.headers["x-rondo-session"] : cookie(r.headers["cookie"], "rondo_session");
  pthread_mutex_lock(&mu_);
  bool known = !token.empty() && sessions_.count(token);
  if (known) seen_[token] = monoNs();
  pthread_mutex_unlock(&mu_);
  if (!known) {
    Response res = error(401, "pair");
    res.close = true;
    return res;
  }
  last_ = monoNs();
  // every body read now (except uploads): an unread body would be taken for the next request
  std::string text = (m == "POST" || m == "PUT") && path != "/library/upload" && path != "/update" && path != "/rss/opml" ? smallBody(r) : "";
  auto b = std::make_shared<Body>(text);
  auto ui = [&](std::function<std::string()> make) {
    return onUi([make] { return json(make()); });
  };
  if (path == "/status" && m == "GET") return status();
  if (path == "/player" && m == "POST")
    return ui([b] {
      PlayerState s = g_player.state();
      std::string action;
      b->text("action", action);
      int64_t v;
      Asked asked;
      if (action == "toggle") {  // an audiobook's resume, chapters (shell/books.h)
        transportToggle();
        if (s.index >= 0) asked.playing = !s.playing;
      } else if (action == "next") {
        transportNext();
      } else if (action == "previous") {
        transportPrev();
      } else if (action == "seek" && b->integer("positionMs", v)) {
        g_player.seekTo(v);
        asked.positionMs = std::max<int64_t>(0, v);
      } else if (action == "volume" && b->integer("volume", v)) {
        int target = int(std::max<int64_t>(0, std::min<int64_t>(std::min(s.volumeMax > 0 ? s.volumeMax : 13, s.volumeLimit), v)));
        g_player.changeVolume(target - s.volume);
        asked.volume = target;
      }
      return playerJson("", asked);
    });
  if (path == "/player/play" && m == "POST")
    return ui([b] {
      std::string path;
      if (!b->text("path", path)) return kNull;
      bool hasQueue;
      std::vector<std::string> queue = b->strings("queue", hasQueue), songs;
      if (hasQueue) {
        for (const std::string& p : queue)
          if (const Track* t = g_library.find(p))
            if (!t->video && !t->gone) songs.push_back(p);
      } else {
        for (const Track* t : g_library.songs()) songs.push_back(t->path);
      }
      auto it = std::find(songs.begin(), songs.end(), path);
      // songs only: a video would open the video player over Settings › Dashboard and stop it
      if (it == songs.end()) return kNull;
      g_player.playQueue(songs, int(it - songs.begin()));
      return playerJson(path);
    });
  if (path == "/thumb" && m == "GET") return thumb(r.param("path"));
  if (path == "/art" && m == "GET") return art(r.param("path"), r.hasParam("size") ? atoi(r.param("size").c_str()) : 96);
  if (path == "/library" && m == "GET") return ui([] { return libraryJson(); });
  if (path == "/library/upload" && m == "PUT") {
    Response res = upload(r);
    if (res.status != 200) res.close = true;  // the body may be unread
    return res;
  }
  if (path == "/library" && m == "DELETE") {
    std::string p = r.param("path");
    if (!inside(p) || !isMediaExt(extOf(p))) return error(400, "path");
    struct stat st;
    if (stat(p.c_str(), &st) != 0 || !S_ISREG(st.st_mode)) return error(404, "not found");
    if (unlink(p.c_str()) != 0) return error(500, "cannot delete");
    fprintf(stderr, "rondo: dashboard: deleted %s\n", p.substr(p.rfind('/') + 1).c_str());
    postToMain([p] {
      g_playlists.forget(p);
      scheduleRescan();
    });
    return okBody();
  }
  if (path == "/library/rating" && m == "PUT")  // a song's stars, 0 to 5 (Now Playing's options on the Y1)
    return onUi([b] {
      std::string p;
      int64_t stars;
      if (!b->text("path", p) || !b->integer("rating", stars)) return error(400, "path, rating");
      if (!g_library.setRating(p, int(stars))) return error(404, "not found");
      const Track* t = g_library.find(p);
      return json(t ? librarySongJson(*t) : "{}");
    });
  if (path == "/books" && m == "GET") return ui([] { return booksJson(); });
  // POST /api/videos/again {path}: a card video's place forgotten (Start again), so it opens at its start
  if (path == "/videos/again" && m == "POST")
    return onUi([b] {
      std::string p;
      if (!b->text("path", p) || p.empty()) return error(400, "path");
      videoStartAgain(videoKeyFor(p));
      return json("{\"ok\":true}");
    });
  if (path == "/books/detail" && m == "GET") {
    std::string key = r.param("key");
    return ui([key] { return bookDetailJson(key); });
  }
  if (path == "/books/play" && m == "POST") return onUi([b] { return playBookRequest(*b); });
  if (path == "/books/speed" && m == "PUT")
    return onUi([b] {
      std::string key;
      int64_t v;
      const Book* book = b->text("key", key) ? g_library.bookByKey(key) : nullptr;
      BookPlay d;  // or an episode's (podcasts.h): its show's speed
      if ((!book && !spokenDetails(key, d)) || !b->integer("speed", v)) return error(400, "key, speed");
      setSpokenSpeed(key, int(v));
      return json(book ? bookDetailJson(key) : obj({{"speed", num(int64_t(spokenSpeed(key)))}}));
    });
  if (path == "/books/finished" && m == "PUT")
    return onUi([b] {
      std::string key;
      bool f;
      const Book* book = b->text("key", key) ? g_library.bookByKey(key) : nullptr;
      if (!book || !b->flag("finished", f)) return error(400, "key, finished");
      markBookFinished(*book, f);
      return json(bookDetailJson(key));
    });
  if (path == "/books/bookmark" && m == "POST")  // where the book playing is
    return onUi([] {
      const BookPlay* now = bookNow();
      if (!now || !addBookmarkNow()) return error(409, "not playing");
      return json(bookDetailJson(now->key));
    });
  if (path == "/books/bookmark" && m == "DELETE") {
    std::string key = r.param("key");
    int64_t created = atoll(r.param("created").c_str());
    return onUi([key, created] {
      if (!g_library.bookByKey(key)) return error(404, "not found");
      g_library.removeBookmark(key, created);
      return json(bookDetailJson(key));
    });
  }
  if (path == "/books/music" && m == "POST")  // Back to your music
    return onUi([] {
      backToMusic();
      return json(playerJson());
    });
  // YouTube Music's podcasts: the Y1's own (Continue listening, Episodes up next, on the card), the
  // source's lists with the Y1's places, and what the Y1 does with an episode
  if (path == "/podcasts/state" && m == "GET") return ui([] { return podcastsStateJson(); });
  if (path == "/podcasts/library" && m == "GET") return podcastSource("/music/podcasts");
  if (path == "/podcasts/show" && m == "GET") {
    std::string id = r.param("id");
    if (id.compare(0, 4, "MPSP") != 0 || id.size() > 90) return error(400, "id");
    std::string next = r.param("next");
    return podcastSource("/music/podcast/" + Api::escape(id) + (next.empty() ? "" : "?next=" + Api::escape(next)), id);
  }
  if (path == "/podcasts/list" && m == "GET") {
    std::string which = r.param("which"), next = r.param("next");
    if (which != "later" && which != "new") return error(400, "which");
    return podcastSource("/music/podcasts/" + which + (next.empty() ? "" : "?next=" + Api::escape(next)));
  }
  if (path == "/podcasts/search" && m == "GET") {
    std::string q = r.param("q"), type = r.param("type"), next = r.param("next");
    if (type != "podcast" && type != "episode") return error(400, "type");
    if (!next.empty()) return podcastSource("/music/search?next=" + Api::escape(next));
    if (q.empty() || q.size() > 200) return error(400, "query");
    return podcastSource("/music/search?type=" + type + "&q=" + Api::escape(q));
  }
  if ((path == "/podcasts/play" || path == "/podcasts/queue" || path == "/podcasts/played" || path == "/podcasts/download") && m == "POST")
    return onUi([b, path] {
      Episode e;
      if (!episodeIn(*b, e)) return error(400, "id");
      bool flag = false;
      if (path == "/podcasts/play") {
        std::string from;
        if (b->text("from", from) && from == "start") playEpisodeFrom(e, 0);
        else playEpisode(e);
      } else if (path == "/podcasts/queue") {
        b->flag("next", flag);
        queueEpisode(e, flag);
      } else if (path == "/podcasts/played") {
        if (!b->flag("played", flag)) return error(400, "played");
        markEpisodePlayed(e, flag);
      } else {
        downloadEpisode(e);
      }
      return json(obj({{"player", playerJson()}, {"episode", episodeJson(e)}, {"state", podcastsStateJson()}}));
    });
  if (path == "/podcasts/download" && m == "DELETE") {
    std::string id = r.param("id");
    return onUi([id] {
      if (!deleteEpisodeDownload(id)) return error(404, "not found");
      return json(podcastsStateJson());
    });
  }
  if (path == "/podcasts/upnext" && m == "DELETE") {
    std::string id = r.param("id");
    return ui([id] {
      removeFromUpNext(id);
      return podcastsStateJson();
    });
  }
  // the account's: through the source, as the Y1 does it
  if ((path == "/podcasts/later" || path == "/podcasts/save") && m == "POST") {
    std::string id;
    bool on = false;
    if (!b->text("id", id) || !b->flag(path == "/podcasts/later" ? "later" : "saved", on)) return error(400, "body");
    std::string route = path == "/podcasts/later" ? "/music/episode/" + Api::escape(id) + "/later" : "/music/podcast/" + Api::escape(id) + "/save";
    std::string body;
    int st = coreCall(true, route, path == "/podcasts/later" ? (on ? "{\"later\":true}" : "{\"later\":false}") : (on ? "{\"saved\":true}" : "{\"saved\":false}"), body, 40000);
    if (st != 200) return error(st == 503 ? 503 : st == 404 ? 404 : 502, st == 503 ? "no_cookies" : st == 404 ? "old_server" : "source");
    return json(body);
  }
  if (path == "/podcasts/speed" && m == "PUT")
    return ui([b] {
      std::string showId;
      int64_t v = 100;
      if (b->text("showId", showId) && b->integer("speed", v)) setSpokenSpeed(showSpeedKey(showId), int(v));
      return obj({{"speed", num(int64_t(spokenSpeed(showSpeedKey(showId))))}});
    });
  // the main menu's Podcasts (RSS): the Y1's own (subscriptions, its lists), the directory and the
  // feeds through the local server, and what the Y1 does with a show or an episode
  if (path == "/rss/state" && m == "GET") {
    std::string key;
    int st = coreCall(false, std::string(Api::kLocal) + "rss/key", "", key, 10000);
    bool own = st == 200 && key.find("\"own\":true") != std::string::npos;
    return ui([own] {
      std::string s = rssStateJson(), countries;
      s.pop_back();
      for (int i = 0; i < kRssCountryCount; i++) countries += std::string(i ? "," : "") + str(kRssCountries[i]);
      return s + ",\"server\":" + (serverConnected() ? "true" : "false") + ",\"ownKey\":" + (own ? "true" : "false") + ",\"countries\":[" + countries + "]}";
    });
  }
  if ((path == "/rss/search" || path == "/rss/top") && m == "GET") {
    std::string q = r.param("q"), genre = r.param("genre"), from = r.param("from");  // from: the top shows' next 50
    if (path == "/rss/search" && (q.empty() || q.size() > 200)) return error(400, "query");
    if (!genre.empty() && genre.find_first_not_of("0123456789") != std::string::npos) return error(400, "genre");
    if (from.size() > 3 || from.find_first_not_of("0123456789") != std::string::npos) return error(400, "from");
    std::string country;
    onUi([&country] { return country = rssCountry(), json("{}"); });
    std::string p = std::string(Api::kLocal) +
                    (path == "/rss/search" ? "rss/search?q=" + Api::escape(q) + "&"
                                           : "rss/top?" + (genre.empty() ? "" : "genre=" + genre + "&") + (from.empty() ? "" : "from=" + from + "&")) +
                    "country=" + country;
    std::string body;
    int st = coreCall(false, p, "", body, 40000);
    if (st != 200) return error(st == 429 ? 429 : st == 0 ? 504 : 502, st == 429 ? "busy" : st == 0 ? "offline" : "upstream");
    return json(withThumbs(body));
  }
  if (path == "/rss/show" && m == "GET") {
    RssShow s;
    s.feed = r.param("feed");
    if (s.feed.compare(0, 7, "http://") != 0 && s.feed.compare(0, 8, "https://") != 0) return error(400, "feed");
    s.priv = r.param("private") == "1";
    s.art = r.param("art"), s.genre = r.param("genre");
    s.apple = atoll(r.param("apple").c_str());
    {
      // its id: the address it was found by
      std::string probe = "{\"feed\":" + str(s.feed) + "}";
      onUi([&s, probe] {
        RssShow k = rssShowFromJson(probe);
        s.id = k.id;
        if (k.priv) s.priv = true;
        if (s.art.empty()) s.art = k.art;
        return json("{}");
      });
    }
    std::string body;
    RssShow asked = s;
    int st = rssFeedCall(rssFeedPath(asked, false, 0, false), body);
    if (st != 200) return rssFeedError(st);
    return onUi([body, asked] {
      std::string page = rssShowPageJson(body, asked);
      return page.empty() ? error(502, "upstream") : json(page);
    });
  }
  if ((path == "/rss/subscribe" || path == "/rss/add") && m == "POST") {
    // subscribed from a show the page found (its picture and name as the directory had them), or by a
    // feed's address (a private or paid feed: only ever read by the Y1)
    std::string feed;
    if (!b->text(path == "/rss/add" ? "url" : "feed", feed)) return error(400, "feed");
    while (!feed.empty() && (feed.back() == ' ' || feed.back() == '\n')) feed.pop_back();
    while (!feed.empty() && feed[0] == ' ') feed.erase(0, 1);
    if (feed.compare(0, 7, "http://") != 0 && feed.compare(0, 8, "https://") != 0) return error(400, "feed");
    RssShow asked;
    asked.feed = feed;
    asked.priv = path == "/rss/add";
    b->text("art", asked.art), b->text("genre", asked.genre), b->text("title", asked.title);
    int64_t apple = 0;
    if (b->integer("apple", apple)) asked.apple = apple;
    {
      std::string probe = "{\"feed\":" + str(feed) + "}";
      onUi([&asked, probe] {
        RssShow k = rssShowFromJson(probe);
        asked.id = k.id;
        if (k.priv) asked.priv = true;
        return json("{}");
      });
    }
    std::string body;
    int st = rssFeedCall(rssFeedPath(asked, true), body);
    if (st != 200) return rssFeedError(st);
    return onUi([body, asked] {
      RssShow got;
      std::vector<RssEpisode> eps;
      if (!parseRssFeed(body, got, eps)) return error(422, "not_feed");
      got.id = asked.id, got.priv = asked.priv;
      if (asked.art.find("mzstatic.com/") != std::string::npos) got.art = asked.art;
      if (got.genre.empty()) got.genre = asked.genre;
      if (!got.apple) got.apple = asked.apple;
      for (RssEpisode& e : eps) e.show = got.id, e.showTitle = got.title;
      rssSubscribe(got, eps);
      return json(obj({{"show", rssShowJson(got)}, {"state", rssStateJson()}}));
    });
  }
  if (path == "/rss/unsubscribe" && m == "POST")
    return onUi([b] {
      std::string id;
      bool del = false;
      if (!b->text("id", id)) return error(400, "id");
      b->flag("deleteDownloads", del);
      rssUnsubscribe(id, del);
      return json(rssStateJson());
    });
  if (path == "/rss/auto" && m == "PUT")
    return onUi([b] {
      std::string id;
      if (!b->text("id", id) || !rssSubscribed(id)) return error(404, "not subscribed");
      RssAuto a = rssAuto(id);
      int64_t keep = a.keep;
      b->flag("on", a.on), b->flag("deletePlayed", a.deletePlayed);
      if (b->integer("keep", keep)) a.keep = int(keep);
      setRssAuto(id, a);
      return json(rssShowJson(*rssShow(id)));
    });
  if (path == "/rss/speed" && m == "PUT")
    return ui([b] {
      std::string id;
      int64_t v = 100;
      if (b->text("id", id) && b->integer("speed", v)) setSpokenSpeed(rssShowSpeedKey(id), int(v));
      return obj({{"speed", num(int64_t(spokenSpeed(rssShowSpeedKey(id))))}});
    });
  if (path == "/rss/country" && m == "PUT")
    return onUi([b] {
      std::string c;
      if (!b->text("country", c)) return error(400, "country");
      bool known = false;
      for (int i = 0; i < kRssCountryCount; i++) known = known || c == kRssCountries[i];
      if (!known) return error(400, "country");
      setRssCountry(c);
      return json(rssStateJson());
    });
  if (path == "/rss/check" && m == "POST")
    return ui([] {
      rssCheckNow();
      return rssStateJson();
    });
  if ((path == "/rss/play" || path == "/rss/queue" || path == "/rss/played" || path == "/rss/later" || path == "/rss/download") && m == "POST") {
    std::string ep;
    if (yyjson_val* v = b->get("episode")) {
      size_t len = 0;
      char* s = yyjson_val_write(v, 0, &len);
      if (s) ep.assign(s, len), free(s);
    }
    return onUi([b, path, ep] {
      RssEpisode e = rssEpisodeFromJson(ep);
      if (e.id.size() != 16 || (e.url.empty() && e.show.empty())) return error(400, "episode");
      bool flag = false;
      if (path == "/rss/play") {
        std::string from;
        b->text("from", from);
        if (from == "start") playRssFrom(e, 0);
        else if (from == "listen") listenRss(e);
        else playRss(e);
      } else if (path == "/rss/queue") {
        b->flag("next", flag);
        queueRss(e, flag);
      } else if (path == "/rss/played") {
        if (!b->flag("played", flag)) return error(400, "played");
        markRssPlayed(e, flag);
      } else if (path == "/rss/later") {
        if (!b->flag("later", flag)) return error(400, "later");
        setRssLater(e, flag);
      } else {
        downloadRss(e);
      }
      return json(obj({{"player", playerJson()}, {"episode", rssEpisodeJson(e)}, {"state", rssStateJson()}}));
    });
  }
  if (path == "/rss/download" && m == "DELETE") {
    std::string id = r.param("id");
    return onUi([id] {
      if (!deleteRssDownload(id)) return error(404, "not found");
      return json(rssStateJson());
    });
  }
  if (path == "/rss/upnext" && m == "DELETE") {
    std::string id = r.param("id");
    return ui([id] {
      rssRemoveFromUpNext(id);
      return rssStateJson();
    });
  }
  if (path == "/rss/notes" && m == "GET") {
    std::string feed = r.param("feed"), guid = r.param("guid"), body;
    if (feed.empty() || guid.empty()) return error(400, "episode");
    int st = coreCall(false, std::string(Api::kLocal) + "rss/notes?url=" + Api::escape(feed) + "&guid=" + Api::escape(guid), "", body, 20000);
    if (st != 200) return error(502, "upstream");
    return json(body);
  }
  if (path == "/rss/key" && m == "PUT") {
    std::string k, s;
    b->text("key", k), b->text("secret", s);
    std::string body;
    int st = coreCall(true, std::string(Api::kLocal) + "rss/key", obj({{"key", str(k)}, {"secret", str(s)}}), body, 10000);
    if (st != 200) return error(st == 400 ? 400 : 502, st == 400 ? "key" : "failed");
    return json(body);
  }
  if (path == "/rss/opml" && m == "GET")
    return onUi([] {
      Response res;
      res.type = "text/x-opml; charset=utf-8";
      res.body = rssOpml();
      res.headers.push_back({"Content-Disposition", "attachment; filename=\"rondo-podcasts.opml\""});
      res.headers.push_back({"Cache-Control", "no-store"});
      return res;
    });
  if (path == "/rss/opml" && m == "POST") {
    // an OPML file from another podcast app: its shows subscribed to one by one, the page watching
    int64_t length = r.length();
    if (length <= 0 || length > (2 << 20)) return error(400, "size");
    std::string opml;
    streamBody(r, length, [&](const char* p, size_t n) {
      opml.append(p, n);
      return true;
    });
    return onUi([opml] {
      int n = rssImportOpml(opml, [](int, int, int) {});
      if (n == 0) return error(422, "no_feeds");
      if (n < 0) return error(409, "importing");
      return json(obj({{"feeds", num(int64_t(n))}, {"state", rssStateJson()}}));
    });
  }
  if (path == "/sleep" && m == "PUT")
    return onUi([b] {
      std::string mode;
      int64_t minutes = 0;
      b->text("mode", mode);
      b->integer("minutes", minutes);
      if (mode == "minutes" && minutes > 0 && minutes <= 600) sleepStart(SleepMode::Minutes, int(minutes));
      else if (mode == "end") sleepStart(SleepMode::EndOfItem);
      else if (mode == "off") sleepStart(SleepMode::Off);
      else return error(400, "mode");
      return json(playerJson());
    });
  if (path == "/library/rescan" && m == "POST") {
    postToMain([] { rescan(); });
    return okBody();
  }
  if (path == "/settings" && m == "GET") return ui([] { return settingsJson(); });
  // A Spotify playlist on YouTube Music (spotify_import.h): GET how it goes; POST /spotify/link {link}
  // (a playlist's link, or "liked") starts one; /spotify/pick {song, pick}; /spotify/download;
  // /spotify/youtube (a playlist in the account: {id}); DELETE ends it. GET /spotify/library (the
  // account's playlists) and /spotify/account ask the server or direct mode; PUT and DELETE
  // /spotify/cookies sign direct mode in and out
  if (path == "/spotify" && m == "GET") return ui([] { return spotifyJson(); });
  if (path == "/spotify" && m == "DELETE") return ui([] { return stopImport(), spotifyJson(); });
  if (path == "/spotify/link" && m == "POST") {
    std::string link, why;
    if (!b->text("link", link)) return error(400, "link");
    std::string id = spotifyPlaylistId(link);
    if (id.empty()) return error(422, tr("spotify.notALink"));
    std::string body;
    int status = coreCall(false, "/spotify/playlist/" + id + "?offset=0&limit=200", "", body, 90000);
    SpotifyImport list;
    int64_t next = -1;
    int read = readFirstPage(id, status, body, list, next, why);
    if (read == 0 || (read < 0 && !readSpotifyEmbed(id, list, why))) return error(422, why);
    return onUi([list, next] { return startImportMatching(list, next), json(spotifyJson()); });
  }
  if (path == "/spotify/library" && m == "GET") {
    std::string body;
    int status = coreCall(false, "/spotify/library", "", body, 120000);
    if (status == 200) return json(body);
    if (status == 403) return error(403, tr("spotify.signedOut"));
    if (status == 404) return error(404, tr("spotify.needsNewerServer"));
    return error(status == 0 ? 504 : 502, status == 0 ? tr("spotify.noConnection") : tr("spotify.unreadable"));
  }
  if (path == "/spotify/account" && m == "GET") return spotifyAccount(false);
  if (path == "/spotify/cookies" && (m == "PUT" || m == "DELETE")) {
    std::string text;
    if (m == "PUT") {
      b->text("cookies", text);
      if (!direct::spotify::isCookiesText(text)) return error(400, tr("api.spotify.notCookies"));
    }
    std::string ok = onUiValue<std::string>([text, m] {
      if (!directMode()) return tr("api.spotify.serverAccount");  // the server's own: its admin page
      std::string file = g_prefsPath.substr(0, g_prefsPath.rfind('/') + 1) + "spotify-cookies.txt";
      if (m == "DELETE") {
        unlink(file.c_str());
      } else {
        std::string tmp = file + ".part";
        int fd = open(tmp.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);  // the account: nobody else's to read
        bool w = fd >= 0 && write(fd, text.data(), text.size()) == ssize_t(text.size());
        if (fd >= 0) w = close(fd) == 0 && w;
        if (!w || rename(tmp.c_str(), file.c_str()) != 0) {
          unlink(tmp.c_str());
          return tr("api.youtube.cookiesNotSaved");
        }
      }
      return std::string();
    });
    if (!ok.empty()) return error(m == "PUT" && ok == tr("api.spotify.serverAccount") ? 409 : 500, ok);
    return spotifyAccount(true);
  }
  if (path == "/spotify/pick" && m == "POST") {
    int64_t song = -1, pick = -2;
    if (!b->integer("song", song) || !b->integer("pick", pick)) return error(400, "song, pick");
    return onUi([song, pick] { return setImportPick(int(song), int(pick)) ? okBody() : error(400, "song, pick"); });
  }
  if (path == "/spotify/download" && m == "POST")
    return onUi([] {
      std::string why;
      if (!downloadImport(why)) return error(400, why);
      return json(downloadsJson());
    });
  if (path == "/spotify/youtube" && m == "POST") {
    auto made = std::make_shared<std::string>();  // (shared: a busy UI thread may run it after this gave up)
    onUi([made] { return *made = importPlaylistBody(), okBody(); });
    std::string body = *made;
    if (body.empty()) return error(400, tr("spotify.nonePicked"));
    std::string reply;
    int status = coreCall(true, "/music/playlists", body, reply, 120000);
    std::string id;
    if (status == 200)
      if (yyjson_doc* d = yyjson_read(reply.data(), reply.size(), 0)) {
        yyjson_val* v = yyjson_obj_get(yyjson_doc_get_root(d), "id");
        if (yyjson_is_str(v)) id = yyjson_get_str(v);
        yyjson_doc_free(d);
      }
    if (status == 200 && !id.empty()) return json(obj({{"id", str(id)}}));
    return error(status == 0 ? 504 : 502, status == 0 ? tr("spotify.noConnection") : status == 404 ? tr("spotify.needsNewerServer")
                                         : status == 503 ? tr("spotify.needsCookies") : tr("spotify.couldntAdd", {{"status", status}}));
  }
  // YouTube › Download: the queue and the videos on the card; a link or id to download at a height
  if (path == "/downloads" && m == "GET") return ui([] { return downloadsJson(); });
  if (path == "/downloads" && m == "POST") {
    std::string video, id;
    int64_t q = 480;
    bool song = false, wantList = false;
    b->text("video", video), b->integer("quality", q), b->flag("song", song), b->flag("playlist", wantList);
    // a YouTube Music playlist: all its songs, and a playlist of them in Library (downloads.h)
    std::string list = playlistIdIn(video);
    if (wantList && list.empty()) return error(400, tr("api.download.notPlaylist"));
    if (!list.empty()) {
      std::string title, body;
      if (coreCall(false, "/music/playlist/" + rondo::Api::escape(list), "", body, 60000) == 200)
        if (yyjson_doc* d = yyjson_read(body.data(), body.size(), 0)) {
          yyjson_val* t = yyjson_obj_get(yyjson_doc_get_root(d), "title");
          if (yyjson_is_str(t)) title = yyjson_get_str(t);
          yyjson_doc_free(d);
        }
      return onUi([list, title] {
        PlaylistDownload had;
        if (playlistDownload(list, had) && had.loading) return error(409, tr("api.download.listLoading"));
        downloadPlaylist(list, title.empty() ? (had.title.empty() ? "Playlist" : had.title) : title);
        return json(downloadsJson());
      });
    }
    id = videoIdIn(video);
    if (id.empty()) return error(400, tr("api.download.notLink"));
    if (song) {  // a YouTube Music song: its details for the list (the download asks again for its tags)
      Item item;
      item.kind = "song", item.id = id;
      std::string body;
      if (coreCall(false, "/music/song/" + rondo::Api::escape(id), "", body, 30000) == 200)
        if (yyjson_doc* d = yyjson_read(body.data(), body.size(), 0)) {
          yyjson_val* r = yyjson_doc_get_root(d);
          auto s = [&](const char* k) {
            yyjson_val* v = yyjson_obj_get(r, k);
            return yyjson_is_str(v) ? std::string(yyjson_get_str(v)) : std::string();
          };
          item.title = s("title"), item.thumb = s("cover");
          item.subtitle = s("artist") + (s("album").empty() ? "" : " \xc2\xb7 " + s("album"));
          yyjson_doc_free(d);
        }
      return onUi([item] {
        if (!downloadedSong(item.id).empty()) return error(409, tr("api.download.onCard"));
        for (const DownloadJob& j : downloadJobs())
          if (j.id == item.id && (j.state == DownloadJob::Waiting || j.state == DownloadJob::Running)) return error(409, tr("api.download.already"));
        downloadSong(item);
        return json(downloadsJson());
      });
    }
    int quality = q >= 720 ? 720 : q >= 480 ? 480 : 360;
    // its title and channel for the list (the Y1 shows them; the file is named by them)
    Item item;
    item.kind = "video", item.id = id;
    std::string body;
    if (coreCall(false, "/video/short/" + rondo::Api::escape(id), "", body, 20000) == 200) {
      ShortInfo info;
      if (parseShortInfo(body, info)) item.title = info.title, item.subtitle = info.channel;
    }
    item.thumb = "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg";
    return onUi([item, quality] {
      if (!downloadedFile(item.id).empty()) return error(409, tr("api.download.onCard"));
      for (const DownloadJob& j : downloadJobs())
        if (j.id == item.id && (j.state == DownloadJob::Waiting || j.state == DownloadJob::Running)) return error(409, tr("api.download.already"));
      downloadVideo(item, quality);
      return json(downloadsJson());
    });
  }
  // pause, resume (an id: that one; none: all of them), try a failed one again
  if ((path == "/downloads/pause" || path == "/downloads/resume" || path == "/downloads/retry") && m == "POST") {
    std::string id;
    b->text("id", id);
    if (path == "/downloads/retry" && id.empty()) return error(400, "id");
    return onUi([path, id] {
      if (path == "/downloads/retry") retryDownload(id);
      else if (path == "/downloads/pause") id.empty() ? pauseDownloads() : pauseDownload(id);
      else id.empty() ? resumeDownloads() : resumeDownload(id);
      return json(downloadsJson());
    });
  }
  // a downloaded playlist: brought up to date (POST), or deleted (DELETE; songs=1: its songs too)
  if (path == "/downloads/playlist" && (m == "POST" || m == "DELETE")) {
    std::string id = r.param("id");
    if (id.empty()) b->text("id", id);
    bool songsToo = r.param("songs") == "1";
    if (id.empty()) return error(400, "id");
    return onUi([m, id, songsToo] {
      PlaylistDownload p;
      if (!playlistDownload(id, p)) return error(404, "not found");
      if (m == "POST") downloadPlaylist(id, p.title);
      else deletePlaylistDownload(id, songsToo);
      return json(downloadsJson());
    });
  }
  if (path == "/downloads/cancel" && m == "POST") {
    std::string id;
    if (!b->text("id", id)) return error(400, "id");
    return onUi([id] {
      cancelDownload(id);
      return json(downloadsJson());
    });
  }
  if (path == "/downloads" && m == "DELETE") {
    std::string file = r.param("file");
    return onUi([file] {
      if (!deleteDownload(file) && !deleteSong(file)) return error(404, "not found");
      return json(downloadsJson());
    });
  }
  if (path == "/settings" && m == "PUT") return ui([b] { return putSettings(*b); });
  if (path == "/sound" && m == "GET") return ui([] { return soundPageJson(); });
  if (path == "/sound" && m == "PUT") return onUi([b] { return putSound(*b); });
  if (path == "/sound/match" && m == "GET") {  // headphone models, from the server's AutoEq index
    std::string q = r.param("q"), body;
    if (q.empty()) return error(400, "q");
    int st = coreCall(false, "/eq/search?q=" + rondo::Api::escape(q), "", body, 60000);
    if (st == 404) return error(404, tr("api.sound.matchOld"));
    if (st != 200) return error(502, st ? "HTTP " + std::to_string(st) : tr("common.serverNoAnswer"));
    return json(body);
  }
  if (path == "/sound/match" && m == "POST") {  // one model's correction, for an output
    std::string output, id, name, source, body;
    b->text("output", output), b->text("id", id), b->text("name", name), b->text("source", source);
    if (id.empty() || output.empty()) return error(400, "id");
    int st = coreCall(false, "/eq/preset?id=" + rondo::Api::escape(id), "", body, 60000);
    if (st != 200) return error(502, st ? "HTTP " + std::to_string(st) : tr("common.serverNoAnswer"));
    return onUi([output, body, name, source] {
      if (!soundSetMatch(output, body, name, source)) return error(502, tr("api.sound.matchFailed"));
      return json(soundPageJson());
    });
  }
  if (path == "/datetime" && m == "GET") return ui([] { return dateTimeJson(); });
  if (path == "/datetime" && m == "PUT") return onUi([b] { return putDateTime(*b); });
  if (path == "/theme" && m == "GET") return ui([] { return themeJson(); });
  if (path == "/theme" && m == "PUT") return ui([b] { return putTheme(*b); });
  if (path == "/wifi" && m == "GET") return ui([] { return wifiJson(); });
  if (path == "/wifi/join" && m == "POST") return joinWifi(*b);
  if (path == "/wifi/saved" && m == "DELETE") {
    if (!r.hasParam("id")) return error(400, "id");
    int id = atoi(r.param("id").c_str());
    return onUi([id] {
      g_core.wifiForget(id);
      return okBody();
    });
  }
  if (path == "/radio" && m == "GET") return ui([] { return radioJson(); });
  if (path == "/radio" && m == "PUT") return ui([b] { return putRadio(*b); });
  if (path == "/radio/seek" && m == "POST")
    return ui([b] {
      bool up = true;
      b->flag("up", up);
      radioSeek(up);
      return radioJson();
    });
  if (path == "/radio/scan" && m == "POST")
    return ui([] {
      radioScan();
      return radioJson();
    });
  if (path == "/radio/presets" && m == "PUT") return ui([b] { return putPresets(*b); });
  if (path == "/bluetooth" && m == "GET") return ui([] { return bluetoothJson(); });
  if (path == "/bluetooth" && m == "PUT")
    return ui([b] {
      bool on;
      if (b->flag("enabled", on)) {
        g_core.btPower(on);
        g_prefs.bluetoothOn = on;
        savePrefsNow();
      }
      return bluetoothJson();
    });
  if (path == "/bluetooth/search" && m == "POST")
    return ui([] {
      std::string j = bluetoothJson();
      g_core.btSearch(true);
      return j;
    });
  if (path.compare(0, 11, "/bluetooth/") == 0 && m == "POST") {
    std::string action = path.substr(11), address;
    b->text("address", address);
    if (g_core.state().btPower < 0) return error(404, "no bluetooth");
    if (!validAddress(address)) return error(400, "address");
    if (action != "connect" && action != "disconnect" && action != "forget") return error(404, "not found");
    return onUi([action, address] {
      CoreState s = g_core.state();
      bool paired = false;
      for (int i = 0; i < s.btCount; i++)
        if (address == s.bt[i].address) paired = s.bt[i].paired;
      if (action == "connect") paired ? g_core.btConnect(address) : g_core.btPair(address);  // pairs first when needed
      else if (action == "disconnect") g_core.btDisconnect(address);
      else g_core.btForget(address);
      return json(bluetoothJson());
    });
  }
  // direct mode's YouTube account: who the cookies.txt uploaded here signs in as; in server mode the
  // server has its own (its admin page)
  if (path == "/youtube/account" && m == "GET") return youtubeAccount(false);
  if (path == "/youtube/tv" && m == "GET") return youtubeTv("");
  if (path == "/youtube/tv/begin" && m == "POST") return youtubeTv("begin");
  if (path == "/youtube/tv/cancel" && m == "POST") return youtubeTv("cancel");
  if (path == "/youtube/tv/signout" && m == "POST") return youtubeTv("signout");
  if (path == "/youtube/cookies" && (m == "PUT" || m == "DELETE")) {
    std::string text;
    if (m == "PUT") {
      b->text("cookies", text);
      if (!direct::isCookiesText(text)) return error(400, tr("api.youtube.notCookies"));
    }
    std::string ok = onUiValue<std::string>([text, m] {
      std::string file = g_prefsPath.substr(0, g_prefsPath.rfind('/') + 1) + "youtube-cookies.txt";
      if (m == "DELETE") {
        unlink(file.c_str());
      } else {
        std::string tmp = file + ".part";
        int fd = open(tmp.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);  // the account: nobody else's to read
        bool w = fd >= 0 && write(fd, text.data(), text.size()) == ssize_t(text.size());
        if (fd >= 0) w = close(fd) == 0 && w;
        if (!w || rename(tmp.c_str(), file.c_str()) != 0) {
          unlink(tmp.c_str());
          return tr("api.youtube.cookiesNotSaved");
        }
      }
      accountChanged();  // the cached answers were the other account's
      return std::string();
    });
    if (!ok.empty()) return error(500, ok);
    return youtubeAccount(true);
  }
  if (path == "/server" && m == "GET")
    return ui([] { return serverInfoJson(); });
  if (path == "/server" && m == "PUT") return putServer(*b);
  if (path == "/server/test" && m == "POST") return testServer();
  if (path == "/power" && m == "POST") {
    std::string action;
    b->text("action", action);
    if (action != "shutdown" && action != "restart") return error(400, "action");
    fprintf(stderr, "rondo: dashboard: power %s\n", action.c_str());
    bool restart = action == "restart";
    postToMain([restart] { powerAction(restart); }, 800);  // the answer goes out first
    return okBody();
  }
  if (path == "/update" && m == "GET")
    return json(obj({{"version", str(kVersion)}, {"canInstall", boolean(updatesAvailable())}, {"firmware", num(int64_t(firmwareLevel()))},
                     {"problem", updatesAvailable() ? kNull : str(tr("api.update.needsFirmware"))}}));
  if (path == "/update" && m == "PUT") {
    Response res = update(r);
    if (res.status != 200) res.close = true;
    return res;
  }
  if (path == "/playlists" && m == "GET") return ui([] { return playlistsJson(); });
  if (path == "/smart" && m == "GET") return ui([] { return smartListJson(); });
  if (path == "/organize" && m == "GET") return ui([] { return organizePlanJson(); });
  if (path == "/photos" && m == "GET") {  // every photo, the newest first (read again at most every 20 s)
    static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
    static std::string cached;
    static int64_t at = 0;
    pthread_mutex_lock(&mu);
    if (cached.empty() || monoNs() - at > 20000000000LL) {
      std::vector<std::pair<std::string, int64_t>> all;
      findPhotos(all);
      std::vector<std::string> items;
      for (auto& p : all) items.push_back(obj({{"path", str(p.first)}, {"modified", num(p.second * 1000)}}));
      cached = obj({{"photos", arr(items)}});
      at = monoNs();
    }
    std::string body = cached;
    pthread_mutex_unlock(&mu);
    return json(body);
  }
  if (path == "/photo" && m == "GET") {  // a photo at most size x size, turned as its camera says, JPEG
    std::string p = r.param("path");
    int size = std::max(64, std::min(r.hasParam("size") ? atoi(r.param("size").c_str()) : 320, 1600));
    if (!inside(p) || !ui::isPhotoName(p)) return error(404, "not found");
    std::string key = "photo:" + p + "#" + std::to_string(size);
    std::vector<uint8_t> bytes;
    if (!cachedArt(key, bytes)) {
      std::vector<uint8_t> file;
      bool ok;
      std::string body = readFile(p, ok);
      file.assign(body.begin(), body.end());
      int pw, ph;
      ui::Pixels px;
      if (!ok || !ui::photoSize(file.data(), file.size(), pw, ph) || pw <= 0 || ph <= 0) return error(404, "not a picture");
      float scale = std::min(1.f, float(size) / float(std::max(pw, ph)));
      int tw = std::max(1, int(pw * scale + 0.5f)), th = std::max(1, int(ph * scale + 0.5f));
      if (!ui::decodePhoto(file.data(), file.size(), tw, th, px) || !ui::encodeJpeg(px, 85, bytes)) return error(404, "not a picture");
      keepArt(key, bytes);
    }
    Response res;
    res.type = "image/jpeg";
    res.body.assign(bytes.begin(), bytes.end());
    res.headers.push_back({"Cache-Control", "max-age=86400"});
    return res;
  }
  if (path == "/files/view" && m == "GET") {  // a picture as it is, to look at in the browser
    std::string p = r.param("path");
    struct stat st;
    if (!inside(p) || !ui::isPhotoName(p) || stat(p.c_str(), &st) != 0 || !S_ISREG(st.st_mode)) return error(404, "not found");
    Response res;
    std::string x = extOf(p);
    res.type = x == "png" ? "image/png" : "image/jpeg";
    res.file = p, res.fileBytes = st.st_size;
    res.headers.push_back({"Cache-Control", "max-age=3600"});
    return res;
  }
  if (path == "/files" && m == "GET") {
    std::string dir = r.hasParam("path") ? r.param("path") : cardRoot().empty() ? std::string(kRoots[0]) : cardRoot();
    while (dir.size() > 1 && dir.back() == '/') dir.pop_back();
    if (!(isRoot(dir) || inside(dir)) || !isDirPath(dir)) return error(404, "not found");
    return onUi([dir] { return json(filesJson(dir)); });  // the library's titles: UI thread
  }
  if (path == "/files/download" && m == "GET") {  // a file as it is, to save on the computer
    std::string p = r.param("path");
    struct stat st;
    if (!inside(p) || stat(p.c_str(), &st) != 0 || !S_ISREG(st.st_mode)) return error(404, "not found");
    Response res;
    res.type = "application/octet-stream";
    res.file = p, res.fileBytes = st.st_size;
    std::string name = p.substr(p.rfind('/') + 1), ascii;
    for (unsigned char c : name) ascii += c < 0x20 || c >= 0x7f || c == '"' || c == '\\' ? '_' : char(c);
    res.headers.push_back({"Content-Disposition", "attachment; filename=\"" + ascii + "\"; filename*=UTF-8''" + Api::escape(name)});
    return res;
  }
  if (path == "/files/folder" && m == "POST")  // a new folder in one
    return onUi([b] {
      std::string dir, name;
      b->text("path", dir), b->text("name", name);
      // 404 when the folder isn't there, as makeFolder finds it (its words are in the Rondo's language)
      bool gone = !files::entryName(name).empty() && !((files::isRoot(dir) || files::inside(dir)) && files::isDir(dir));
      std::string why = files::makeFolder(dir, name);
      if (!why.empty()) return error(gone ? 404 : 409, why);
      return json(filesJson(dir));
    });
  if (path == "/files/rename" && m == "POST")  // a file or folder, in its folder
    return onUi([b] {
      std::string from, name;
      b->text("path", from), b->text("name", name);
      // 404 when it isn't there any more, as renameEntry finds it (its words are in the Rondo's language)
      struct stat st;
      bool gone = !files::entryName(name).empty() && !(files::inside(from) && lstat(from.c_str(), &st) == 0);
      std::string why = files::renameEntry(from, name);
      if (!why.empty()) return error(gone ? 404 : 409, why);
      return json(filesJson(from.substr(0, from.rfind('/'))));
    });
  // files and folders into another folder: at once on one storage; between the card and the internal
  // storage they're copied, then deleted, in the background (background: how many)
  if (path == "/files/move" && m == "POST")
    return onUi([b] {
      bool has;
      std::vector<std::string> paths = b->strings("paths", has);
      std::string to;
      b->text("to", to);
      bool copy = false;
      b->flag("copy", copy);
      auto answer = std::make_shared<files::Result>();
      auto finished = std::make_shared<bool>(false);
      bool started = files::transfer(paths, to, copy, [answer, finished](const files::Result& r) { *answer = r, *finished = true; });
      if (!started) return error(409, tr("api.files.busy"));
      std::vector<std::string> errs;
      for (const std::string& e : answer->errors) errs.push_back(str(e));
      bool background = !*finished;  // a copy on its thread: done later
      return json(obj({{"moved", num(int64_t(answer->done))}, {"errors", arr(errs)}, {"background", boolean(background)},
                       {"status", str(files::transferStatus())}}));
    });
  if (path == "/files/delete" && m == "POST")  // files, and folders with all they hold
    return onUi([b] {
      bool has;
      std::vector<std::string> paths = b->strings("paths", has);
      files::Result r = files::remove(paths);
      std::vector<std::string> errs;
      for (const std::string& e : r.errors) errs.push_back(str(e));
      return json(obj({{"deleted", num(int64_t(r.done))}, {"errors", arr(errs)}}));
    });
  if (path == "/organize/status" && m == "GET") return ui([] { return organizeStatusJson(); });
  if (path == "/organize" && m == "POST")
    return onUi([b] {
      std::string why = organizeStart(namesFrom(*b));
      if (!why.empty()) return error(409, why);
      return json(organizeStatusJson());
    });
  if (path == "/organize/plan" && m == "POST") return ui([b] { return organizePlanJson(namesFrom(*b)); });
  if (path == "/organize/lookup" && m == "GET") return json(titlesStatusJson());
  if (path == "/organize/lookup" && m == "POST")
    return onUi([] {
      std::string why = titlesLookupStart();
      if (!why.empty()) return error(409, why);
      return json(titlesStatusJson());
    });
  if (path == "/fill" && m == "GET") return ui([] { return obj({{"summary", fillSummaryJson()}, {"status", fillStatusJson(false)}}); });
  if (path == "/fill/status" && m == "GET") return json(fillStatusJson(r.param("proposals") == "1"));
  if (path == "/fill/details" && m == "POST")
    return onUi([b] {
      bool has;
      std::vector<std::string> countries;
      for (std::string c : b->strings("countries", has))  // two-letter store codes only
        if (c.size() == 2 && isalpha((unsigned char)c[0]) && isalpha((unsigned char)c[1]))
          countries.push_back({char(tolower((unsigned char)c[0])), char(tolower((unsigned char)c[1]))});
      std::string why = fillInDetails(countries);
      if (!why.empty()) return error(409, why);
      return json(fillStatusJson(false));
    });
  if (path == "/fill/lyrics" && m == "POST")
    return onUi([] {
      std::string why = fillInLyrics();
      if (!why.empty()) return error(409, why);
      return json(fillStatusJson(false));
    });
  if (path == "/fill/save" && m == "POST")
    return onUi([b] {
      std::set<int> skip;
      yyjson_val* a = b->get("skip");
      size_t i, n;
      yyjson_val* e;
      if (yyjson_is_arr(a)) yyjson_arr_foreach(a, i, n, e) if (yyjson_is_int(e)) skip.insert(int(yyjson_get_sint(e)));
      std::string why = fillInSave(skip);
      if (!why.empty()) return error(409, why);
      return json(fillStatusJson(false));
    });
  if (path == "/fill/cancel" && m == "POST") {
    fillInCancel();
    return json(fillStatusJson(false));
  }
  if (path == "/smart/songs" && m == "GET") {  // one smart playlist's songs now, every path
    std::string name = r.param("name");
    return onUi([name] {
      SmartPlaylist p;
      if (!g_smart.get(name, p)) return error(404, "not found");
      return json(smartJson(p, 5000));
    });
  }
  if (path == "/smart/preview" && m == "POST")  // what rules not saved yet pick
    return onUi([b] {
      SmartPlaylist p;
      if (!smartFrom(*b, p)) return error(400, "playlist");
      std::string why = SmartPlaylists::problem(p);
      if (!why.empty()) return error(400, why);
      return json(smartJson(p, 50));
    });
  if (path == "/smart" && m == "PUT")  // saved (oldName: renamed from it)
    return onUi([b] {
      SmartPlaylist p;
      if (!smartFrom(*b, p)) return error(400, "playlist");
      std::string old;
      b->text("oldName", old);
      std::string why = g_smart.save(p, old);
      if (!why.empty()) return error(400, why);
      return json(smartListJson());
    });
  if (path == "/smart" && m == "DELETE") {
    std::string name = r.param("name");
    return onUi([name] {
      std::string why = g_smart.remove(name);
      if (!why.empty()) return error(404, why);
      return json(smartListJson());
    });
  }
  if (path == "/playlists" && (m == "POST" || m == "PUT" || m == "DELETE")) {
    std::string name = r.param("name");
    bool songsToo = r.param("songs") == "1";
    return onUi([b, m, name, songsToo] {
      std::string newName, problem;
      bool hasPaths;
      std::vector<std::string> paths = songPaths(*b, hasPaths);
      if (m == "POST") {
        b->text("name", newName);
        problem = g_playlists.create(newName, hasPaths ? paths : std::vector<std::string>());
        return playlistResult(problem, Playlists::clean(newName), !problem.empty() && nameTaken(newName, ""));
      }
      bool youtube = name.compare(0, strlen(Playlists::kYouTube) + 1, std::string(Playlists::kYouTube) + "/") == 0;
      if (m == "PUT") {
        if (youtube) return error(409, tr("api.playlists.followsYouTube"));
        bool renamed = b->text("name", newName);
        problem = g_playlists.update(name, renamed ? &newName : nullptr, hasPaths ? &paths : nullptr);
        return playlistResult(problem, renamed ? Playlists::clean(newName) : name, !problem.empty() && renamed && nameTaken(newName, name));
      }
      if (youtube) {  // songs=1: its songs go too (those nothing else keeps)
        Playlist had;
        if (!g_playlists.get(name, had)) return playlistResult(tr("api.playlists.gone"), "");
        return playlistResult(deleteLibraryPlaylist(name, songsToo) ? "" : tr("api.playlists.notDeleted"), "");
      }
      problem = g_playlists.remove(name);
      return playlistResult(problem, "");
    });
  }
  return error(404, "not found");
}

}  // namespace

bool dashboardStart(const std::string& assetsDir) {
  if (g_running) return true;
  int fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (fd < 0) return false;
  int one = 1;
  setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
  sockaddr_in a = {};
  a.sin_family = AF_INET;
  a.sin_port = htons(kDashboardPort);
  a.sin_addr.s_addr = htonl(INADDR_ANY);
  if (bind(fd, reinterpret_cast<sockaddr*>(&a), sizeof(a)) != 0 || listen(fd, 16) != 0) {
    fprintf(stderr, "rondo: dashboard: cannot listen on %d: %s\n", kDashboardPort, strerror(errno));
    close(fd);
    return false;
  }
  g_running = std::make_shared<Server>(fd, assetsDir);
  g_server = g_running.get();
  g_btSession = false;
  pthread_t t;
  auto* keep = new std::shared_ptr<Server>(g_running);
  if (pthread_create(&t, nullptr, [](void* p) -> void* {
        auto* s = static_cast<std::shared_ptr<Server>*>(p);
        (*s)->run();
        delete s;
        return nullptr;
      }, keep) != 0) {
    delete keep;
    g_running.reset();
    g_server = nullptr;
    close(fd);
    return false;
  }
  pthread_detach(t);
  fprintf(stderr, "rondo: dashboard: listening on %d\n", kDashboardPort);
  return true;
}

void dashboardStop() {
  if (!g_running) return;
  g_running->stop();
  g_running.reset();  // the threads keep it until they end
  g_server = nullptr;
  if (g_btSession) {
    g_btSession = false;
    g_core.btSearch(false);
  }
  g_joining.clear(), g_joinError.clear();
  fprintf(stderr, "rondo: dashboard: stopped\n");
}

bool dashboardRunning() { return g_running != nullptr; }
std::string dashboardCode() { return g_running ? g_running->code() : ""; }
int dashboardBrowsers() { return g_running ? g_running->browsers() : 0; }
int64_t dashboardLastRequest() { return g_running ? g_running->last() : 0; }

// the Bluetooth search the page keeps going: 30 s without a GET stops it (from the Dashboard screen's tick)
void dashboardTick() {
  if (g_btSession && monoNs() - g_btPolledAt > 30 * 1000000000LL) {
    g_btSession = false;
    g_core.btSearch(false);
  }
}

}  // namespace rondo::shell
