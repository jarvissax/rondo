// The main menu (MainMenuScreen.kt in 1.0.x): the menu on the left, a preview of the selected entry on
// the right.
#include "app.h"
#include "rss.h"
#include "screens.h"
#include "whatsapp.h"

namespace rondo::shell {

// MainMenuScreen: the menu on the left (190 units), a preview of the selected entry on the right.
class MainMenuScreen : public Screen {
 public:
  // The pane changes in 180 ms: the backgrounds cross over the whole time, the old glyph and name fade
  // out in the first half and the new ones in over the second, so two glyphs are never seen at once
  // (until Nov 9 the new pane faded in over the old one, whose glyph and name, drawn on higher layers,
  // stayed whole on top of it until the end). A change in the middle carries on from what is seen:
  // back to the pane that was going is the same fade reversed; another one replaces the pane coming in
  // (first half) or makes the one coming in the one going (second half).
  MainMenuScreen() {
    list_.onSelectionChanged = [this] {
      const Row* r = list_.selectedRow();
      if (!r || r->tile == shown_) return;
      int64_t now = g_app->now();
      float u = fade_.running(now) ? fade_.progress(now) : 1;
      if (u < 1 && r->tile == from_) {
        std::swap(from_, shown_);
        restartAt(now, 1 - u);
      } else if (u < 0.5f) {
        shown_ = r->tile;
      } else if (u < 1) {
        from_ = shown_, shown_ = r->tile;
        restartAt(now, 1 - u);
      } else {
        from_ = shown_, shown_ = r->tile;
        restartAt(now, 0);
      }
    };
    build();
    from_ = shown_;
  }
  void restartAt(int64_t now, float u) {
    const int64_t d = 180 * kMs;
    fade_.begin(0, 1, now - int64_t(u * float(d)), d, [](float x) { return x; });
  }
  // Settings › Theme › Main menu reorders or hides entries: the menu is built again on the way back
  void onShow() override {
    if (menuSig() != builtSig_) build();
    g_library.rescanIfStale();  // the card scan preloaded (MainMenuScreen.kt), at most every 30 s
    // whether the server has an account (Accounts.kt): YouTube and YouTube Music open with the right tabs
    checkAccounts();
  }
  std::string menuSig() const {
    std::string s;
    for (const MenuEntry& m : g_config.theme.menu) s += m.id + (m.visible ? "+" : "-");
    return s;
  }
  void build() {
    builtSig_ = menuSig();
    struct E {
      const char* id;
      const Tile* tile;
    };
    // the labels: menuLabel() (core/config.h), in the language spoken
    static const E kEntries[] = {{"music", &tiles::music},   {"videos", &tiles::video},          {"whatsapp", &tiles::whatsapp},
                                 {"device", &tiles::device}, {"nowPlaying", &tiles::nowPlaying}, {"radio", &tiles::radio},
                                 {"settings", &tiles::settings}, {"podcasts", &tiles::podcasts},
                                 {"coverFlow", &tiles::coverFlow}};
    std::vector<Row> rows;
    for (const MenuEntry& m : g_config.theme.menu) {
      if (!m.visible) continue;
      for (const E& e : kEntries) {
        if (m.id != e.id) continue;
        Row r;
        r.title = menuLabel(m.id);
        r.tile = e.tile;
        r.chevron = true;
        if (m.id == "device") r.onSelect = [] { g_app->push(makeDevice()); };
        if (m.id == "podcasts") r.onSelect = [] { g_app->push(makeRssHome()); };
        if (m.id == "nowPlaying") r.onSelect = [] { openNowPlaying(); };
        if (m.id == "settings") r.onSelect = [] { g_app->push(makeSettings()); };
        if (m.id == "music") r.onSelect = [] { g_app->push(makeMusic()); };
        if (m.id == "videos") r.onSelect = [] { g_app->push(makeVideo()); };
        if (m.id == "radio") r.onSelect = [] { g_app->push(makeFm()); };
        if (m.id == "whatsapp") r.onSelect = [] { g_app->push(makeWhatsApp()); };
        if (m.id == "coverFlow") r.onSelect = [] { g_app->push(makeCoverFlow()); };
        rows.push_back(std::move(r));
      }
    }
    list_.setRows(std::move(rows), true);
  }
  std::string title() const override { return "Rondo"; }
  bool onAction(Action a, int steps) override {
    switch (a) {
      case Action::Down: endHold(); return list_.down(steps);
      case Action::Up: endHold(); return list_.up(steps);
      case Action::Select: return list_.select();
      // holding center here turns the Y1 off (issue #6: the Y1 has no power button of its own, center
      // only switches it on): the hold's 600 ms, then a bar that fills while it goes on, off at 2 s;
      // let go (or turn the wheel) sooner and nothing happens. Only here: elsewhere a hold is options.
      case Action::LongSelect: holdAt_ = g_app->now(); return true;
      case Action::LongSelectEnd: return endHold();
      case Action::Back: return true;  // the launcher: nothing below it
      default: return false;
    }
  }
  bool step(float dt) override {
    bool a = list_.step(dt);
    int64_t now = g_app->now();
    if (holdAt_ && now - holdAt_ >= kTurnOff) {
      holdAt_ = 0;
      powerAction(false);  // the Power screen's "Shutting down…", then off, as Settings › System › Shut down
      return true;
    }
    return a || fade_.running(now) || holdAt_;
  }
  bool endHold() {
    bool was = holdAt_ != 0;
    holdAt_ = 0;
    return was;
  }
  // the Now Playing pane follows the song and its progress (1.0.x's onTick)
  bool tick(int64_t) override {
    if (shown_ != &tiles::nowPlaying && shown_ != &tiles::radio) return false;
    PlayerState s = g_player.state();
    std::string sig = std::string(s.path) + "\n" + std::to_string(s.index) + "\n" +
                      std::to_string(s.durationMs > 0 ? s.positionMs * 120 / s.durationMs : 0) + "\n" +
                      std::to_string(s.fmOn ? s.fmFrequency : 0);
    if (sig == paneSig_) return false;
    paneSig_ = sig;
    return true;
  }
  void draw(Env& e, float w, float h) override {
    now_ = e.now;
    const Palette& p = e.p;
    e.c.layer(0);
    e.c.fill({0, 0, w, h}, p.shellBg);
    float lw = float(e.dp(190)), pad = float(e.dp(3));
    list_.layout(e, lw, h - pad);
    list_.draw(e, 0, pad);
    e.c.layer(0);
    e.c.fill({lw, 0, 1, h}, p.barLine);
    Rect pane{lw + 1, 0, w - lw - 1, h};
    float u = fade_.progress(e.now);
    if (from_ && from_ != shown_ && u < 1) {
      drawPane(e, pane, from_, 1, 1 - easeInOutCubic(clamp01(2 * u)));
      if (shown_) drawPane(e, pane, shown_, easeInOutCubic(u), easeInOutCubic(clamp01(2 * u - 1)));
    } else if (shown_) {
      drawPane(e, pane, shown_, 1, 1);
    }
    if (holdAt_) drawHold(e, w, h, e.now - holdAt_);
  }

 private:
  static constexpr int64_t kTurnOff = 1400 * kMs;  // after the hold's 600 ms: 2 s in all
  int64_t holdAt_ = 0;                             // when the hold to turn off began (0: none)

  // the hold to turn off: a dark card in the middle, its words and a bar that fills until the Y1 goes off
  void drawHold(Env& e, float w, float h, int64_t held) {
    float in = clamp01(float(held) / float(120 * kMs)), filled = clamp01(float(held) / float(kTurnOff));
    Label l = label(e, tr("power.holdToTurnOff"), 14, false, w - e.dp(64));
    int padX = e.dp(18), padY = e.dp(12), gap = e.dp(10), barH = e.dp(4);
    int bw = std::max(l.w + 2 * padX, e.dp(220)), bh = padY + l.h + gap + barH + padY;
    float x = float((int(w) - bw) / 2), y = float((int(h) - bh) / 2);
    e.c.layer(7);
    e.c.pushAlpha(in);
    e.c.shape({x, y, float(bw), float(bh)}, e.dpf(8), 0xe6262626);
    drawLabel(e, l, x + float((bw - l.w) / 2), y + float(padY), 0xffffffff);
    Rect bar{x + float(padX), y + float(padY + l.h + gap), float(bw - 2 * padX), float(barH)};
    e.c.shape(bar, float(barH) / 2, 0x40ffffff);
    if (filled > 0) e.c.shape({bar.x, bar.y, std::max(float(barH), bar.w * filled), bar.h}, float(barH) / 2, 0xffffffff);
    e.c.popAlpha();
    e.c.layer(0);
  }
  // renderPane() for an entry that isn't playing: its tile's colors corner to corner, its glyph on a
  // translucent rounded square (the logos alone), and its name
  // renderPane() for Now Playing with a song: the artwork on its own color (darker toward the bottom),
  // the title and the artist under it, centered, and a thin progress line
  // (bg and fg: the background's and the rest's opacity, for the change between panes)
  void drawPlaying(Env& e, Rect pane, const PlayerState& s, float bg, float fg) {
    auto darker = [](Color c, float f) {
      return rgb(uint32_t(((c >> 16) & 0xff) * f) << 16 | uint32_t(((c >> 8) & 0xff) * f) << 8 | uint32_t((c & 0xff) * f));
    };
    std::string path = s.path;
    Color base = rgb(0x3a3f4a);
    artColor(e, artOf(path, 300), e.dp(98), &base);
    e.c.layer(0);
    e.c.pushAlpha(bg);
    e.c.fillGradient(pane, darker(base, 1.0f), darker(base, 0.45f));
    e.c.popAlpha();
    if (fg <= 0) return;
    e.c.pushAlpha(fg);
    int padX = e.dp(10), padY = e.dp(8);
    float ix = pane.x + padX, iy = pane.y + padY, iw = pane.w - 2 * padX, ih = pane.h - 2 * padY;
    int box = e.dp(98);
    SongInfo song = songInfo(path);
    std::string artist = firstAndRest(song.subtitle).first;
    std::vector<Label> title = wrap(e, song.title, 14, true, iw, 2), text;
    if (!artist.empty()) text = wrap(e, artist, 11, false, iw, 2);
    int titleH = 0, textH = 0;
    for (auto& l : title) titleH += l.h;
    for (auto& l : text) textH += l.h;
    if (title.empty()) titleH = label(e, " ", 14, true).h;
    int barH = e.dp(8);
    int total = box + e.dp(9) + titleH + (text.empty() ? 0 : e.dp(2) + textH) + e.dp(6) + barH;
    float top = iy + float((int(ih) - total) / 2);
    float bx = ix + float((int(iw) - box) / 2);
    Rect ar{bx, top, float(box), float(box)};
    e.c.layer(2);
    e.c.shape(ar, e.dpf(6), 0x3cffffff);
    float a = 0;
    if (const Texture* t = e.covers.get(artOf(path, 300), box, box, 0, e.now, &a)) {
      e.c.layer(3);
      e.c.image(*t, ar, {0, 0, 1, 1}, e.dpf(6), withAlpha(0xffffffff, a));
    }
    e.c.layer(4);
    float y = top + box + e.dp(9);
    for (auto& l : title) drawLabel(e, l, centerText(ix, iw, l.w), y, rgb(0xffffff)), y += l.h;
    if (title.empty()) y += titleH;
    if (!text.empty()) {
      y += e.dp(2);
      for (auto& l : text) drawLabel(e, l, centerText(ix, iw, l.w), y, 0xd7ffffff), y += l.h;
    }
    y += e.dp(6);
    e.c.layer(2);
    progressBar(e, {bx, y, float(box), float(barH)}, 0x46ffffff, rgb(0xffffff),
                s.durationMs > 0 ? float(s.positionMs) / s.durationMs : 0, 0, 2);
    e.c.popAlpha();
  }

  void drawPane(Env& e, Rect pane, const Tile* tile, float bg, float fg) {
    if (tile == &tiles::nowPlaying) {
      PlayerState s = g_player.state();
      if (s.index >= 0 && s.path[0]) return drawPlaying(e, pane, s, bg, fg);
    }
    auto darker = [](Color c, float f) {
      return rgb(uint32_t(((c >> 16) & 0xff) * f) << 16 | uint32_t(((c >> 8) & 0xff) * f) << 8 | uint32_t((c & 0xff) * f));
    };
    e.c.layer(0);
    e.c.pushAlpha(bg);
    fillDiagonal(e.c, pane, tile->top, tile->bottom, darker(tile->bottom, 0.7f));
    e.c.popAlpha();
    if (fg <= 0) return;
    e.c.pushAlpha(fg);
    int padX = e.dp(10), padY = e.dp(8);
    float ix = pane.x + padX, iy = pane.y + padY, iw = pane.w - 2 * padX, ih = pane.h - 2 * padY;
    int box = e.dp(98);
    PlayerState fm = g_player.state();
    std::string radioName = fm.fmOn ? "FM " + fmName(fm.fmFrequency) : "";
    std::string name = tile == &tiles::music       ? "YouTube Music"
                       : tile == &tiles::video      ? "YouTube"
                       : tile == &tiles::whatsapp   ? "WhatsApp"
                       : tile == &tiles::device     ? tr("common.library")
                       : tile == &tiles::podcasts   ? tr("menu.podcasts")
                       : tile == &tiles::nowPlaying ? (fm.fmOn ? radioName : tr("nowPlaying.nothingPlaying"))
                       : tile == &tiles::radio      ? (fm.fmOn ? radioName : tr("menu.fmRadio"))
                       : tile == &tiles::coverFlow  ? tr("menu.coverFlow")
                                                    : tr("common.settings");
    Label title = label(e, name, 14, true, iw);
    int total = box + e.dp(9) + title.h;
    float top = iy + float((int(ih) - total) / 2);
    float bx = ix + float((int(iw) - box) / 2);
    Rect vis{bx, top, float(box), float(box)};
    e.c.layer(2);
    e.c.shape(vis, e.dpf(22), 0x2dffffff);
    e.c.layer(4);
    if (!tile->brand) {
      int g = e.dp(70);
      e.icons.drawInTile(e.c, tile->kind, vis, float(g), rgb(0xffffff));
    } else {
      brandMark(e, *tile, vis, float(e.dp(61)));
    }
    e.c.layer(4);
    drawLabel(e, title, centerText(ix, iw, title.w), top + box + e.dp(9), rgb(0xffffff));
    e.c.popAlpha();
  }

  RowList list_;
  const Tile* shown_ = nullptr;
  const Tile* from_ = nullptr;
  Tween fade_;
  int64_t now_ = 0;
  std::string paneSig_, builtSig_;
};

std::unique_ptr<Screen> makeMainMenu() { return std::unique_ptr<Screen>(new MainMenuScreen()); }

}  // namespace rondo::shell
