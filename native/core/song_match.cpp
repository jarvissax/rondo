#include "song_match.h"

#include <ctype.h>
#include <stdlib.h>

#include <algorithm>
#include <vector>

#include "fold.h"

namespace rondo::match {
namespace {

// folded (case, accents), only letters and digits, single spaces: " - " and brackets kept out of it
// by the caller
std::string words(const std::string& s) {
  std::string out;
  for (char ch : fold(s)) {
    bool keep = isalnum((unsigned char)ch) || (unsigned char)ch >= 0x80;
    if (keep) out += ch;
    else if (!out.empty() && out.back() != ' ') out += ' ';
  }
  while (!out.empty() && out.back() == ' ') out.pop_back();
  return out;
}

// a title's own words: what's after " - " ("- 2009 Remaster", "- Live Aid") and in brackets dropped
std::string titleCore(const std::string& s) {
  std::string t = s;
  for (const char* dash : {" - ", " \xe2\x80\x93 ", " \xe2\x80\x94 "}) {  // -, en dash, em dash
    size_t at = t.find(dash);
    if (at != std::string::npos && at > 0) t.resize(at);
  }
  std::string out;
  int depth = 0;
  for (char ch : t) {
    if (ch == '(' || ch == '[') depth++;
    else if ((ch == ')' || ch == ']') && depth > 0) depth--;
    else if (depth == 0) out += ch;
  }
  return words(out);
}

std::string squash(std::string s) {
  if (s.compare(0, 4, "the ") == 0) s.erase(0, 4);
  s.erase(std::remove(s.begin(), s.end(), ' '), s.end());
  return s;
}

std::vector<std::string> artistsOf(const std::string& s) {
  std::vector<std::string> out;
  size_t from = 0;
  while (from <= s.size()) {
    size_t to = s.find_first_of(",;&", from);
    std::string a = squash(titleCore(s.substr(from, to == std::string::npos ? std::string::npos : to - from)));
    if (!a.empty()) out.push_back(a);
    if (to == std::string::npos) break;
    from = to + 1;
  }
  return out;
}

bool hasWord(const std::string& text, const char* w) { return (" " + text + " ").find(std::string(" ") + w + " ") != std::string::npos; }

// a copy, not the recording: unless the wanted title says so too
const char* const kCopies[] = {"karaoke",   "instrumental", "cover",         "covers",       "remix",     "live",   "acoustic",
                               "re recorded", "rerecorded", "sped up",       "slowed",       "reverb",    "nightcore", "lullaby",
                               "8 bit",     "in the style of", "originally performed", "made famous", "tribute", "piano version",
                               "demo",      "extended mix", "club mix",      "backing track"};

}  // namespace

std::string query(const Wanted& w) {
  std::string t = w.title;
  size_t dash = t.find(" - ");
  if (dash != std::string::npos && dash > 0) t.resize(dash);
  // "(feat. X)", "[with X]": not part of the title
  for (const char* open : {"(feat", "[feat", "(with ", "[with ", "(ft.", "[ft."}) {
    size_t at = t.find(open);
    if (at == std::string::npos) continue;
    size_t close = t.find(open[0] == '(' ? ')' : ']', at);
    t.erase(at, close == std::string::npos ? std::string::npos : close - at + 1);
  }
  while (!t.empty() && t.back() == ' ') t.pop_back();
  std::string first = w.artists.substr(0, w.artists.find_first_of(",;"));
  while (!first.empty() && first.back() == ' ') first.pop_back();
  return first.empty() ? t : t + " " + first;
}

int score(const Wanted& w, const Candidate& c) {
  std::string want = titleCore(w.title), got = titleCore(c.title);
  if (want.empty() || got.empty()) return 0;
  bool same = want == got;
  bool contains = !same && std::min(want.size(), got.size()) >= 4 && (got.find(want) != std::string::npos || want.find(got) != std::string::npos);
  if (!same && !contains) return 0;
  int score = same ? 50 : 25;
  // its artists: a song's row says "Artist, Artist · Album"; a video's is its channel ("Journey",
  // "DuranDuranVEVO", "Bryan Adams - Topic")
  std::string row = c.subtitle.substr(0, c.subtitle.find(" \xc2\xb7 "));
  std::vector<std::string> wanted = artistsOf(w.artists), theirs = artistsOf(row);
  std::string all = squash(titleCore(row));
  bool artist = false;
  for (const std::string& a : wanted) {
    artist = artist || all.find(a) != std::string::npos;
    for (const std::string& b : theirs) artist = artist || (b.size() >= 4 && a.find(b) != std::string::npos);
  }
  score += artist ? 30 : wanted.empty() ? 0 : -20;
  if (w.durationMs > 0 && c.durationSec > 0) {
    int off = abs(c.durationSec * 1000 - w.durationMs) / 1000;
    score += off <= 2 ? 20 : off <= 5 ? 12 : off <= 10 ? 5 : off <= 30 ? 0 : -25;
  } else {
    score += 10;  // no length to go by
  }
  // a karaoke, cover, live or remix copy (its title or its row says so) the wanted one isn't
  std::string wantAll = words(w.title), theirAll = words(c.title) + " " + words(c.subtitle);
  for (const char* copy : kCopies)
    if (hasWord(theirAll, copy) && !hasWord(wantAll, copy)) {
      score -= 40;
      break;
    }
  if (c.video) score -= 5;
  return std::max(0, std::min(100, score));
}

}  // namespace rondo::match
