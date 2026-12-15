// The screen's power and the Power screen: what Android's PowerManagerService, PhoneWindowManager and
// BatteryService did for 1.0.x, and PowerScreen.kt.
//
// - The screen dims, then goes off, after Settings' "Screen off after" without input (Android's dim:
//   the last fifth, at most 7 s, at brightness 10); the video player and Shorts keep it on.
// - Black or asleep, any press (center, which is also the Y1's power button, any other button, the
//   wheel) only wakes the screen: that press and its release do nothing else (no lyrics opening, no song
//   skipped). The wheel, center and Menu are also swallowed for 300 ms after waking. Within 5 s of the
//   screen going dark by itself, a press wakes it and does what it does (it timed out while being
//   looked at: the press was meant). A swallowed key is let go after 3 s, even if its release is lost. Power (KEY_POWER, if it comes) turns the screen off; held, it opens the Power screen.
// - Off, the backlight goes first (a key brings it back at once); 10 s later early suspend. A wakelock
//   is held while anything plays or downloads.
// - The battery: shut down at 0 % unplugged and above 68 °C (BatteryService), "Battery low" at 15 %.
#include <map>
#include <set>

#include "../platform/power.h"
#include "app.h"
#include "downloads.h"
#include "fill_in.h"
#include "screens.h"

namespace rondo::shell {

void App::drawToast(Env& e, float W, float H) {
  Label l = label(e, toast_, 14, false, W - e.dp(48));
  int padX = e.dp(16), padY = e.dp(10);
  int bw = l.w + 2 * padX, bh = l.h + 2 * padY;
  float x = float((int(W) - bw) / 2), y = H - e.dp(64) - bh;
  e.c.layer(7);
  e.c.shape({x, y, float(bw), float(bh)}, e.dpf(4), 0xe6262626);
  drawLabel(e, l, x + padX, y + padY, 0xffffffff);
  e.c.layer(0);
}

std::function<void()> g_onSleep;

namespace {

enum Stage { kOn, kDim, kOff, kSuspended };
Stage g_stage = kOn;
int64_t g_activity = 0, g_offAt = 0, g_wokeAt = 0, g_powerDown = 0, g_lastBattery = 0;
bool g_powerLong = false, g_backlightPending = false;
std::map<Key, int64_t> g_swallowing;  // the keys whose release is swallowed, since when
int g_emptyReadings = 0, g_hotReadings = 0;
bool g_lowWarned = false;
int g_lastLevel = -1;
int g_unpinTries = -1;  // while dark: how often unpinClock() was asked (-1: done, or not dark)

constexpr int64_t kDimBrightness = 10;  // config_screenBrightnessDim

bool navigation(Key k) { return k == Key::WheelCw || k == Key::WheelCcw || k == Key::Center || k == Key::Menu; }

bool g_offByPower = false;  // dark because Power was pressed (not the timeout)

void goToSleep(int64_t now) {
  g_stage = kOff;
  g_offByPower = false;  // Power says otherwise after
  g_offAt = now;
  power::setBacklight(0);
  if (g_onSleep) g_onSleep();
  g_core.screen(false);  // Wi-Fi saves power (Android's suspend optimizations)
}

void wake(int64_t now) {
  if (g_stage == kSuspended) power::suspend(false);  // the panel comes back with late resume (0.54 s)
  if (g_stage >= kOff) g_core.screen(true);
  g_stage = kOn;
  g_wokeAt = g_activity = now;
  g_backlightPending = true;  // once a frame of what is there now has been drawn
}

class PowerScreen;
PowerScreen* g_powerScreen = nullptr;  // the one open (no RTTI to ask the stack)

// PowerScreen: shut down or restart. Cancel is first, so a stray center press does nothing.
class PowerScreen : public ShellListScreen {
 public:
  PowerScreen() : ShellListScreen(tr("power.title")) {
    g_powerScreen = this;
    render();
  }
  ~PowerScreen() override {
    if (g_powerScreen == this) g_powerScreen = nullptr;
  }
  bool tick(int64_t now) override {
    if (goAt_ && now >= goAt_) {
      goAt_ = 0;
      saveConfigNow();
      savePrefsNow();
      resumeSaveNow();  // the queue and the place in the song, for the next start
      booksSaveNow();   // and the audiobook's
      g_library.flush(1000);
      // the song's file closed, so unmounting the card stops nothing of Rondo's
      if (g_player.active()) g_player.release();
      if (restart_) power::reboot();
      else power::shutdown();
    }
    return false;
  }
  int64_t wakeAt() const override { return goAt_; }
  // the battery's or the heat's shutdown: the message, then off
  void go(const std::string& message, bool restart) {
    PlayerState s = g_player.state();
    if (s.playing) g_player.togglePlay();
    if (s.fmOn) g_player.fmStop();
    list_.setMessage(message);
    restart_ = restart;
    goAt_ = g_app->now() + 400 * kMs;  // the message is drawn first
  }

 private:
  void render() {
    std::vector<Row> rows;
    Row cancel;
    cancel.title = tr("common.cancel");
    cancel.onSelect = [] { g_app->pop(); };
    rows.push_back(cancel);
    Row off;
    off.title = tr("power.shutDown");
    off.tile = &tiles::power;
    off.onSelect = [this] { go(tr("power.shuttingDown"), false); };
    rows.push_back(off);
    Row again;
    again.title = tr("power.restart");
    again.tile = &tiles::restart;
    again.onSelect = [this] { go(tr("power.restarting"), true); };
    rows.push_back(again);
    list_.setRows(std::move(rows));
  }
  int64_t goAt_ = 0;
  bool restart_ = false;
};

PowerScreen* powerScreenOnTop() { return g_powerScreen && g_app->top() == g_powerScreen ? g_powerScreen : nullptr; }

void shutDownFor(const char* why) {
  fprintf(stderr, "rondo: shutting down (%s)\n", why);
  if (g_stage >= kOff) wake(now_ns());
  PowerScreen* p = powerScreenOnTop();
  if (!p) {
    g_app->push(std::unique_ptr<Screen>(p = new PowerScreen()));
  }
  p->go(tr("power.shuttingDown"), false);
}

}  // namespace

std::unique_ptr<Screen> makePower() { return std::unique_ptr<Screen>(new PowerScreen()); }

void wakeScreen() {
  int64_t now = now_ns();
  if (g_stage >= kOff) wake(now);
  g_activity = now;
  if (g_stage == kDim) {
    g_stage = kOn;
    applyBrightness(g_prefs.brightness);
  }
}
void shutDownNow(const char* why) { shutDownFor(why); }

// the dashboard's Shut down and Restart: the Power screen with its message, then off
void powerAction(bool restart) {
  if (g_stage >= kOff) wake(now_ns());
  PowerScreen* p = powerScreenOnTop();
  if (!p) g_app->push(std::unique_ptr<Screen>(p = new PowerScreen()));
  p->go(restart ? tr("power.restarting") : tr("power.shuttingDown"), restart);
}

// A wired headset's buttons (PlayerService.onMediaButton): they act on what plays whether the screen
// is on or not, and never wake it (they aren't the Y1's own buttons); the volume shows its panel
// only while the screen is lit
void headsetButton(Key k) {
  switch (k) {
    case Key::HeadsetPlay: transportToggle(); break;
    case Key::HeadsetNext: transportNext(); break;
    case Key::HeadsetPrev: transportPrev(); break;
    case Key::HeadsetVolumeUp:
    case Key::HeadsetVolumeDown: {
      int dir = k == Key::HeadsetVolumeUp ? 1 : -1;
      if (g_stage <= kDim) g_app->changeVolume(dir);
      else g_player.changeVolume(dir);
      break;
    }
    default: break;
  }
}

bool powerFilter(const InputEvent& ev) {
  int64_t now = ev.time ? ev.time : now_ns();
  if (ev.key >= Key::HeadsetPlay) {
    if (ev.down) headsetButton(ev.key);
    return false;
  }
  if (ev.key == Key::Power) {
    if (ev.down) {
      if (g_stage >= kOff) {
        wake(now);
        g_powerDown = 0;
      } else {
        g_powerDown = now;
        g_powerLong = false;
      }
    } else {
      if (g_powerDown && !g_powerLong && g_stage < kOff) {
        goToSleep(now);
        g_offByPower = true;
      }
      g_powerDown = 0;
    }
    return false;
  }
  if (g_stage >= kOff) {
    // just gone dark by itself (the timeout, not Power): the press was meant for what's on the screen
    bool meant = g_stage == kOff && !g_offByPower && now - g_offAt < 5000 * kMs;
    if (ev.down) {
      wake(now);
      if (meant) {
        g_wokeAt = 0;  // no swallowing after this wake
      } else {
        // black or asleep: the press only wakes it; its release is swallowed too
        if (ev.key != Key::WheelCw && ev.key != Key::WheelCcw) g_swallowing[ev.key] = now;
        return false;
      }
    } else {
      return false;
    }
  }
  g_activity = now;  // user activity: the timeout starts again, a dimmed screen brightens
  if (g_stage == kDim) {
    g_stage = kOn;
    applyBrightness(g_prefs.brightness);
  }
  if (g_wokeAt && navigation(ev.key) && now - g_wokeAt < 300 * kMs) {
    if (ev.down && ev.key != Key::WheelCw && ev.key != Key::WheelCcw) g_swallowing[ev.key] = now;
    return false;
  }
  auto sw = g_swallowing.find(ev.key);
  if (sw != g_swallowing.end()) {
    if (now - sw->second > 3000 * kMs) {
      g_swallowing.erase(sw);  // its release never came: this is a new press
    } else {
      if (!ev.down) g_swallowing.erase(sw);  // the release ends it (a held key's repeats stay swallowed)
      return false;
    }
  }
  return true;
}

bool powerTick(int64_t now) {
  bool changed = false;
  if (!g_activity) g_activity = now;
  // Power held: the Power screen (Android's global actions after half a second)
  if (g_powerDown && !g_powerLong && now - g_powerDown >= 500 * kMs && g_stage < kOff) {
    g_powerLong = true;
    if (!powerScreenOnTop()) g_app->push(makePower()), changed = true;
  }
  // the CPU stays up while anything plays
  PlayerState s = g_player.state();
  // wired headphones pulled out: music pauses (Android's "becoming noisy"; the radio stops by itself)
  static int headset = -1;
  int jack = power::headset();
  if (headset > 0 && jack == 0 && s.playing) g_player.pause();
  // the audio policy is told, as Android's WiredAccessoryManager did: sound goes to the jack
  if (jack != headset) g_player.wired(jack);
  headset = jack;
  // and while a download or the dashboard's Fill in runs: unplugged with the screen off, the Y1
  // suspended mid-download
  power::hold(s.playing || s.fmOn || s.fmStarting || downloadsActive() || fillInActive());
  // the timeout (Settings › Screen off after); the video player and Shorts keep the screen on
  // (development: RONDO_SCREEN_ON=1 keeps it on, for the parity scripts)
  static const bool screenOn = g_development && getenv("RONDO_SCREEN_ON") != nullptr;
  if ((screenOn || g_app->topKeepsScreenOn()) && g_stage <= kDim) g_activity = now;
  int64_t timeout = int64_t(g_prefs.screenTimeoutMs) * kMs;
  if (timeout > 0) {
    int64_t dimFor = std::min<int64_t>(7000 * kMs, timeout / 5);
    if (g_stage == kOn && now - g_activity >= timeout - dimFor) {
      g_stage = kDim;
      power::setBacklight(std::min<int>(int(kDimBrightness), g_prefs.brightness));
    }
    if (g_stage == kDim && now - g_activity >= timeout) {
      goToSleep(now);
      g_offByPower = false;
    }
  }
  if (g_stage == kOff && now - g_offAt >= 10000 * kMs) {
    g_stage = kSuspended;
    g_unpinTries = 0;
    power::suspend(true);
  }
  // early suspend's cpufreq hook pins the clock at the top step: given back to the governor once the
  // hook has run (power.h unpinClock; with music playing, 598 MHz has room to spare). Asked on each tick
  // while dark until it's done, at most 40 times (a kernel that never pauses it).
  if (g_stage == kSuspended && !power::drawingAllowed() && g_unpinTries >= 0 && g_unpinTries < 40)
    g_unpinTries = power::unpinClock() ? -1 : g_unpinTries + 1;
  // the battery, every 2 s
  if (now - g_lastBattery >= 2000 * kMs) {
    g_lastBattery = now;
    power::Battery b = power::battery();
    g_emptyReadings = !b.plugged && b.level <= 0 ? g_emptyReadings + 1 : 0;
    g_hotReadings = b.tempTenths > 680 ? g_hotReadings + 1 : 0;
    if (g_emptyReadings >= 2) shutDownFor("the battery is empty"), changed = true;
    else if (g_hotReadings >= 2) shutDownFor("the battery is too hot"), changed = true;
    // ACTION_BATTERY_LOW: crossing 15 % unplugged
    if (!b.plugged && b.level <= 15 && g_lastLevel > 15 && !g_lowWarned) {
      g_lowWarned = true;
      g_app->toast(tr("power.batteryLow"));
      changed = true;
    }
    if (b.plugged || b.level > 15) g_lowWarned = false;
    g_lastLevel = b.plugged ? 100 : b.level;
  }
  return changed;
}

int64_t powerWakeAt() {
  int64_t timeout = int64_t(g_prefs.screenTimeoutMs) * kMs;
  int64_t t = 0;
  auto soonest = [&](int64_t v) {
    if (v && (!t || v < t)) t = v;
  };
  if (g_powerDown && !g_powerLong) soonest(g_powerDown + 500 * kMs);
  if (timeout > 0 && g_stage == kOn) soonest(g_activity + timeout - std::min<int64_t>(7000 * kMs, timeout / 5));
  if (timeout > 0 && g_stage == kDim) soonest(g_activity + timeout);
  if (g_stage == kOff) soonest(g_offAt + 10000 * kMs);
  return t;
}

bool screenDrawing() { return g_stage <= kDim && power::drawingAllowed(); }

bool powerWantsFrame() { return g_backlightPending && power::drawingAllowed(); }

void framePresented() {
  if (!g_backlightPending || g_stage > kDim) return;
  g_backlightPending = false;
  applyBrightness(g_prefs.brightness);
  g_wokeAt = now_ns();  // the 600 ms count from when the screen is lit (1.0.x: ACTION_SCREEN_ON)
}

void lockScreen() {
  if (g_stage >= kOff) return;
  goToSleep(now_ns());
  g_offByPower = true;  // as Power: the press that wakes it does nothing else
}

}  // namespace rondo::shell
