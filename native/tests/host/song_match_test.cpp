// core/song_match.h, with what YouTube Music's search gave for songs of a Spotify playlist (All Out 80s,
// 2026-11-30): the recording first, karaoke, covers, live and instrumental copies after it.
//   tools/native/host-tests.sh
#include <stdio.h>

#include <string>
#include <vector>

#include "core/song_match.h"

using namespace rondo::match;

static int failures = 0;
static void check(bool ok, const std::string& what) {
  printf("%s %s\n", ok ? "ok  " : "FAIL", what.c_str());
  if (!ok) failures++;
}

// the best of these is the one at `want` (-1: none is like it)
static void best(const Wanted& w, const std::vector<Candidate>& cs, int want, const char* what) {
  int top = -1, at = -1;
  for (size_t i = 0; i < cs.size(); i++) {
    int s = score(w, cs[i]);
    if (s >= kLike && s > top) top = s, at = int(i);
  }
  check(at == want, std::string(what) + " (best " + std::to_string(at) + ", " + std::to_string(top) + ")");
}

int main() {
  check(query({"Rio - 2009 Remaster", "Duran Duran", 0}) == "Rio Duran Duran", "the remaster note is left out of the search");
  check(query({"Stay (feat. Justin Bieber)", "The Kid LAROI, Justin Bieber", 0}) == "Stay The Kid LAROI", "feat. and the other artists too");
  check(query({"Take on Me", "", 0}) == "Take on Me", "no artist");

  check(score({"Take on Me", "a-ha", 225000}, {"Take on Me", "a-ha \xc2\xb7 Hunting High and Low", 226}) >= kSure, "the same song is sure");
  check(score({"Eyes Without A Face - Remastered 1999", "Billy Idol", 297000}, {"Eyes Without A Face (Remastered 1999)", "Billy Idol \xc2\xb7 Greatest Hits", 298}) >= kSure,
        "Spotify's - note and YouTube's (note) alike");
  check(score({"Africa", "TOTO", 295000}, {"Africa", "Toto \xc2\xb7 Toto IV", 296}) >= kSure, "case aside");
  check(score({"Like a Prayer", "Madonna", 0}, {"Like a Prayer", "Madonna \xc2\xb7 Like a Prayer", 341}) >= kSure, "no length (a data download's file): title and artist are enough");
  check(score({"Rio", "Duran Duran", 337000}, {"Save a Prayer", "Duran Duran \xc2\xb7 Decade", 330}) == 0, "another song of the artist is not it");

  best({"Summer Of '69", "Bryan Adams", 216000},
       {{"Summer of 69 (Extended Mix)", "Ultimate Dance Hits \xc2\xb7 50 Dance EDM Anthems", 306},
        {"Summer of '69", "Under Cover", 229},
        {"Summer Of '69", "Interlaken", 218},
        {"Summer of 69 (Classic Version)", "Bryan Adams \xc2\xb7 Classic", 249}},
       3, "the artist's own (re-recorded) over a cover the same length");
  best({"Total Eclipse of the Heart", "Bonnie Tyler", 267000},
       {{"Total Eclipse Of The Heart (Re-Recorded - Instrumental Version)", "Bonnie Tyler \xc2\xb7 Total Eclipse of the Heart", 277},
        {"Total Eclipse of the Heart (Instrumental Version)", "Bonnie Tyler \xc2\xb7 Monster Instrumental DJ Anthems", 277},
        {"Total Eclipse of the Heart", "Bonnie Tyler \xc2\xb7 Faster Than the Speed of Night", 418},
        {"Total Eclipse of the Heart", "Laura Van Den Elzen \xc2\xb7 Total Eclipse of the Heart", 280}},
       2, "the album version over instrumentals of the same length");
  best({"Don't Stop Believin'", "Journey", 249000},
       {{"Don't Stop Believin' ((Originally Performed by Journey) [Karaoke Version])", "MIDIFine Systems \xc2\xb7 Best of Journey (Karaoke Version)", 266},
        {"Don't Stop Believin' (In the Style of 'Journey')", "Boggle Karaoke \xc2\xb7 Boggle Karaoke Collection - Volume 40", 269},
        {"Don't Stop Believin' (Live at The Summit, Houston, Texas, November 6, 1981)", "Journey", 249, true},
        {"Don't Stop Believin' (Official Audio)", "Journey", 251, true}},
       3, "the official video when the song isn't there; not karaoke, not live");
  best({"Forever Young", "Alphaville", 227000},
       {{"Forever Young (Rezidential Remix)", "Becky Hill \xc2\xb7 Forever Young (Rezidential Remix)", 229},
        {"Forever Young", "Laura Branigan \xc2\xb7 Hold Me", 238},
        {"Alphaville - Forever Young (Lyrics)", "Pizza Music", 228, true},
        {"Forever Young", "Alphaville", 223, true}},
       3, "the artist's channel over a lyrics upload and another singer");
  best({"Black Velvet", "Alannah Myles", 287000},
       {{"Black Velvet (Karaoke Version) [Originally Performed By Alannah Myles]", "Zoom Karaoke \xc2\xb7 Zoom Karaoke Party, Vol. 213", 269},
        {"Black Velvet", "Black Mary \xc2\xb7 Covers", 245},
        {"Black Velvet (Originally Performed By Alannah Myles) (Karaoke Version)", "Ameritz Karaoke Band \xc2\xb7 Karaoke - Pop Perfection", 287}},
       -1, "only karaoke and covers: none is it");
  best({"Holding Back the Years - 2008 Remaster", "Simply Red", 270000},
       {{"Holding Back the Years", "Precious Lounge Express \xc2\xb7 Precious Lounge Moments: Simply Red", 270},
        {"Holding Back the Years", "Simply Red \xc2\xb7 Picture Book", 268}},
       1, "the artist over a lounge cover");
  best({"Bohemian Rhapsody - Live Aid", "Queen", 360000},
       {{"Bohemian Rhapsody", "Queen \xc2\xb7 A Night at the Opera", 355}, {"Bohemian Rhapsody (Live Aid)", "Queen \xc2\xb7 Live Aid", 361}}, 1,
       "a live one wanted: live is no copy then");
  check(score({"Hungry Like the Wolf - 2009 Remaster", "Duran Duran", 220626}, {"Hungry Like the Wolf", "Duran Duran \xc2\xb7 Decade", 206}) >= kLike,
        "another cut of it: like it, to check");
  check(score({"Alone", "Heart", 219000}, {"Alone (Official Music Video)", "Heart", 218, true}) >= kSure, "an official video can be sure");
  check(score({"Your Love", "The Outfield", 222000}, {"Your Love", "Outfield", 222, true}) >= kSure, "The aside");
  check(score({"Rio", "Duran Duran", 337000}, {"Rio", "DuranDuranVEVO", 337, true}) >= kSure, "a VEVO channel");
  check(score({"Run To You", "Bryan Adams", 233000}, {"Run To You", "Bryan Adams - Topic", 233, true}) >= kSure, "a Topic channel");

  printf("%s\n", failures ? "FAILED" : "all passed");
  return failures ? 1 : 0;
}
