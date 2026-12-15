// The shell's building blocks, ported 1:1 from 1.0.x (ui/Widgets.kt, ui/RowList.kt, ui/Theme.kt): the
// status bar, the SHELL row list with its headers, tiles and artwork, and text laid out as Android
// 4.2 lays out a one-line TextView. Sizes are 1.0.x's mockup units through dp(), as there.
#pragma once
#include <math.h>
#include <time.h>

#include <functional>
#include <string>
#include <vector>

#include "../ui/covers.h"
#include "../ui/gfx.h"
#include "../ui/icons.h"
#include "../ui/keyboard.h"
#include "../ui/motion.h"
#include "../ui/text.h"
#include "../ui/theme.h"
#include "../core/lang.h"
#include "dispatch.h"

namespace rondo::shell {
using namespace rondo::ui;

// What a screen draws with.
struct Env {
  Canvas& c;
  Text& text;
  Icons& icons;
  Covers& covers;
  const Palette& p;
  int64_t now = 0;
  // Kotlin's Context.dp(): (v * density * UI_SCALE).roundToInt(), density 1 on the Y1
  int dp(float v) const { return int(floorf(v * p.scale + 0.5f)); }
  float dpf(float v) const { return v * p.scale; }
  int font(float sp, bool bold = false) { return text.font(bold ? Weight::Bold : Weight::Regular, sp * p.scale); }
};

// A one-line TextView: no font padding, ellipsized at the end, as wide as its text (WRAP_CONTENT) up
// to maxW. Its top-left is where it is drawn; the baseline is ascentInt below.
struct Label {
  const TextRun* run = nullptr;
  int font = 0;
  int w = 0, h = 0;
};
Label label(Env& e, const std::string& s, float sp, bool bold, float maxW = 0);
void drawLabel(Env& e, const Label& l, float x, float top, Color c);
// Where a TextView with gravity CENTER starts its text: Android 4.2's Layout.drawText() evens the line
// width, so odd widths round to the right (a view centered by its parent rounds down instead).
inline float centerText(float left, float width, int textW) {
  return float((int(left) * 2 + int(width) - (textW & ~1)) >> 1);
}

// The on-screen keyboard takes every control (TvKeyboard.handle()): the wheel the next key (on the emoji,
// a fast spin a row at a time), Next/Prev right and left, held the next or previous emoji group, Play
// down, Menu up. False for Menu on its top row (the screen closes it) and what it doesn't use; what
// Center did is in *pressed.
bool keyboardAction(Keyboard& kb, Action a, int steps, Keyboard::Result* pressed);
// The keyboard drawn from `top` to the bottom of the screen, 5 units in from the sides, with the line
// under it: the highlighted emoji's name (in `strong`) and its group, or `hint` (how to move on the
// letters), in `muted`.
void drawKeyboard(Env& e, Keyboard& kb, float top, float w, float h, const std::string& hint, Color muted, Color strong);

// Word wrap as StaticLayout does it for plain text: the lines of up to maxLines (the last one takes the
// rest and is ellipsized), as text.
struct WrappedLine {
  std::string text;
  bool ellipsize = false;
};
std::vector<WrappedLine> wrapText(Env& e, const std::string& s, float sp, bool bold, float maxW, int maxLines);
// A TextView of up to maxLines lines (word wrap, the last line ellipsized): its lines, top to bottom.
std::vector<Label> wrap(Env& e, const std::string& s, float sp, bool bold, float maxW, int maxLines);

// A colored rounded tile with a white glyph (Tiles in Widgets.kt); the YouTube services show their
// logo on a white tile.
struct Tile {
  Icon kind;
  Color top, bottom;
  int brand = 0;  // 1 YouTube, 2 YouTube Music, 3 WhatsApp
  bool glyph = true;  // false: the color alone (the accent swatches)
};
namespace tiles {
// Each screen's rows have tiles of their own: no glyph and no color twice on one screen
extern const Tile music, video, whatsapp, device, nowPlaying, settings, wifi, bluetooth, quality, server, about, songs, artists,
    albums, dashboard, brightness, timer, radio, lyrics, sound, accel, wheel, videos, shuffle, power, restart, theme,
    playlists, add, search, recent, del, rescan, shorts, update, equalizer, clock,
    // 2.0: Settings' groups, Library's sections and the rows in them
    connections, display, controls, system, account, output, textSize, menuOrder, repeat, musicSection, photos, files,
    folders, organize, usb, albumArtists, genres, coverFlow, played, mostPlayed, topRated, smart, newFolder, copyTo, moveTo,
    renameTo, openFile, subtitles, downloads, pauseAll, resumeAll,
    // YouTube Music's song menu
    playNow, playNext, addToQueue, startRadio, onCard,
    // Settings › Sound
    eqPreset, eqEdit, match, boost, leveling, amplifier, limit,
    // Settings › Language
    language,
    // Library › Audiobooks and a book's screen
    audiobooks, resume, chapters, bookmarks, speed, finished, startAgain, sleep, continueWatching,
    // YouTube Music's Podcasts: a show, Episodes for Later, New episodes, Episodes up next, Save to library
    podcasts, later, newEpisodes, upNext, saveShow,
    // the main menu's Podcasts: Top shows (Apple's charts), an episode's Listen only and Show notes
    topShows, listenOnly, showNotes;
}
void drawTile(Env& e, const Tile& t, Rect r, float alpha = 1);
// a service's mark in white, size wide, centered in r (YouTube's play mark in its tile's red)
void brandMark(Env& e, const Tile& t, Rect r, float size);

// GradientDrawable TL_BR with three colors (the main menu's preview pane).
void fillDiagonal(Canvas& c, Rect r, Color c0, Color c1, Color c2);

// The iPod status bar (ShellStatusBar): brushed gradient, the play state, the title, Wi-Fi, battery
// percentage and battery, 22 units tall. title2/t: a second title cross-fading in (screen changes).
struct Status {
  bool playing = false, online = false;
  float battery = 1;
  std::string date, time;  // the status bar's clock: "Nov 10", "09:43" (or "9:43 AM"), in the device's time zone
  bool charging = false;   // on a charger or a computer (power::battery().plugged, the dashboard's too): a bolt
};
// the clock's two parts now (readClock), and the longer forms Settings › Date & time shows
void readClock(Status& s, bool clock24);
std::string clockTime(time_t t, bool clock24);       // "09:43" or "9:43 AM"
std::string clockDate(time_t t, bool weekdayAndYear);  // "Nov 10", or "Tue, Nov 10, 2026"
void statusBar(Env& e, float w, const Status& s, const std::string& title, const std::string& title2 = "", float t = 0);

// One row of a shell list (Row.Entry / Row.Header in RowList.kt).
struct Row {
  bool header = false;
  std::string title, subtitle, trailing;
  std::string thumb;  // a music file whose cover is the row's artwork
  bool chevron = false, enabled = true;
  const Tile* tile = nullptr;
  std::function<void()> onSelect, onLongSelect;
  bool dot = false;  // an accent dot before the trailing text: not started yet (an audiobook)
  std::string ahead;  // a song's or a video's id: resolved in the background once the wheel rests here
  // a video (video_places.h): its place key, length and YouTube's progress, for the red bar on its picture
  std::string place;
  int placeLen = -1, placePct = -1;
  // a song's path as the queue has it: an equalizer over its artwork while it is the one playing
  std::string song;
};
// The song playing (its queue path, "" none) and whether it plays: the rows of that song draw the
// equalizer (App::tick tells it each time round). rowsEqTick: true when rows must be drawn again (the
// song changed, or an equalizer shown moves: ten pictures a second while one is on screen);
// rowsEqWakeAt: when that is next (0: none).
void rowsNowPlaying(const std::string& path, bool playing);
bool rowsEqTick(int64_t now);
int64_t rowsEqWakeAt();

// the row or card selected now ("" none), from the lists on each move: its streams are resolved
// once the wheel rests there (streams.cpp; screens.h has the rest)
void restingOn(const std::string& id);

// RowList's styles: SHELL (the iPod lists, 36 units), MUSIC (YouTube Music, 42 units, a white focus
// card), VIDEO (YouTube, 66 units, comes with those screens).
enum class RowStyle { Shell, Music, Video };

// RowList. One selected row, moved by the wheel; at rest the list sits exactly where 1.0.x puts it (the
// selection re-centered when it reaches the first or last fully visible row; the top at the first
// row), and it glides there. The highlight glides between rows.
class RowList {
 public:
  RowStyle style = RowStyle::Shell;
  void setRows(std::vector<Row> rows, bool keepSelection = false);
  void setMessage(const std::string& m) {
    rows_.clear();
    message_ = m;
    selected_ = -1;
  }
  // The list's own area (RecyclerView size).
  void layout(Env& e, float w, float h);
  // 1.0.x's RowList.handle(): Down/Up by `steps`; true when used
  bool down(int steps);
  bool up(int steps);
  bool select();      // Select: the row's action
  bool longSelect();  // LongSelect
  void selectIndex(int i);
  int selected() const { return selected_; }
  const Row* selectedRow() const { return selected_ >= 0 ? &rows_[selected_] : nullptr; }
  const std::vector<Row>& rows() const { return rows_; }
  std::function<void()> onSelectionChanged;
  // Up on the first row (true: used, the tabs above take the wheel); 5 rows from the end (the next page)
  std::function<bool()> onTopReached;
  std::function<void()> onNearEnd;
  // false while something else on the screen (a tab bar) has the wheel: no row is highlighted
  bool active = true;
  void appendRows(std::vector<Row> more);
  // Long lists: rows hold only what selection needs (header, enabled); this fills in a row's text and
  // artwork when it is drawn, so opening 821 songs costs nothing up front.
  std::function<void(int, Row&)> fill;

  bool step(float dt);  // true while moving
  void draw(Env& e, float x, float y);

 private:
  bool selectable(int i) const { return i >= 0 && i < int(rows_.size()) && !rows_[i].header && rows_[i].enabled; }
  void drawMusic(Env& e, float x, float y);
  int firstSelectable() const;
  void ensureVisible();
  void move(int dir, int steps);
  float rowH(int i) const { return rows_[i].header ? headerH_ : entryH_; }

  std::vector<Row> rows_;
  std::vector<float> top_;  // each row's top in the list
  float total_ = 0, w_ = 0, h_ = 0, entryH_ = 50, headerH_ = 28;
  int selected_ = -1;
  float target_ = 0;
  Spring scroll_, bar_;
  bool placed_ = false;
  std::string message_ = tr("common.loading");
};

std::string formatTime(int seconds);  // 1.0.x formatTime(): m:ss or h:mm:ss

}  // namespace rondo::shell
