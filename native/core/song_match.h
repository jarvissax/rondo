// A song from elsewhere (a Spotify playlist: title, artists, length) matched with YouTube Music's search
// results: what to search for, and how sure a result is to be the same recording. Pure: the host tests
// run it (native/tests/host/song_match_test.cpp).
#pragma once
#include <string>

namespace rondo::match {

struct Wanted {
  std::string title;    // as Spotify has it: "Rio - 2009 Remaster", "Caribbean Queen (No More Love On the Run)"
  std::string artists;  // "A, B" (or "A; B")
  int durationMs = 0;   // 0 unknown
};

struct Candidate {
  std::string title;     // YouTube Music's: "Summer of 69 (Classic Version)", "Alone (Official Music Video)"
  std::string subtitle;  // its row: a song's "Artist, Artist · Album", a video's channel
  int durationSec = -1;  // -1 unknown
  bool video = false;    // a video (an official one is there when the song isn't): a little less sure
};

// what to search YouTube Music for: the title without what Spotify adds (" - 2009 Remaster", "(feat. X)")
// and the first artist
std::string query(const Wanted& w);

// 0 (not it) to 100: the title the same (what's in brackets and after " - " aside), an artist the same,
// the length close; a karaoke, cover, live, remix or instrumental copy the wanted one doesn't say it is
// counts against it, and so does another artist
int score(const Wanted& w, const Candidate& c);

constexpr int kSure = 90;  // the same title and artist, within 5 s (or no length to go by): picked
constexpr int kLike = 35;  // something like it: picked, but the person checks it

}  // namespace rondo::match
