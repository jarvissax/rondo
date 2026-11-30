// Bluetooth headphones and speakers from the wheel (BluetoothScreens.kt in 1.0.x), ported 1:1 over
// rondo-core's Bluetooth: on and off, My devices (connect, disconnect; hold center for a device's
// screen: Forget), and the devices found while the screen is shown (pair: connected once paired).
// Searching costs battery and disturbs Bluetooth audio, so it runs only while this screen is in front,
// again 20 s after the last one ended.
#include <algorithm>

#include "app.h"
#include "screens.h"

namespace rondo::shell {
namespace {
const bool kBtLog = getenv("RONDO_BT_LOG") != nullptr;  // development: every Bluetooth message
}  // namespace

namespace {

// BluetoothClass's major and device classes (Bt.kind in 1.0.x)
bool isAudio(uint32_t cod) { return (cod & 0x1f00) == 0x0400; }
std::string kind(uint32_t cod) {
  switch (cod & 0x1ffc) {
    case 0x0418:  // headphones
    case 0x0404: return tr("bluetooth.kind.headphones");  // a wearable headset
    case 0x0408: return tr("bluetooth.kind.headset");     // hands-free
    case 0x0414:                                          // loudspeaker
    case 0x041c: return tr("bluetooth.kind.speaker");     // portable audio
    case 0x0420: return tr("bluetooth.kind.carAudio");
    default: return isAudio(cod) ? tr("bluetooth.kind.audio") : tr("bluetooth.kind.other");
  }
}
std::string nameOf(const BtDevice& d) {
  std::string n = d.name;
  bool blank = n.find_first_not_of(" \t") == std::string::npos;
  return blank ? std::string(d.address) : n;
}
std::string lower(std::string s) {
  for (char& c : s) c = char(tolower((unsigned char)c));
  return s;
}
const BtDevice* deviceAt(const CoreState& s, const std::string& address) {
  for (int i = 0; i < s.btCount; i++)
    if (address == s.bt[i].address) return &s.bt[i];
  return nullptr;
}

// a list that follows rondo-core's Bluetooth state: drawn again whenever it changes
class BluetoothList : public ShellListScreen {
 public:
  using ShellListScreen::ShellListScreen;
  bool tick(int64_t now) override {
    CoreState s = g_core.state();
    bool changed = s.serial != serial_;
    if (changed) serial_ = s.serial, render(s);
    return poll(s, now) || changed;
  }

 protected:
  virtual void render(const CoreState& s) = 0;
  virtual bool poll(const CoreState& s, int64_t now) { return false; }
  uint32_t serial_ = 0;
};

// A paired device: connect / disconnect, forget.
class BluetoothDeviceScreen : public BluetoothList {
 public:
  BluetoothDeviceScreen(const std::string& address, const std::string& name) : BluetoothList(name), address_(address) {
    render(g_core.state());
  }

 protected:
  void render(const CoreState& s) override {
    const BtDevice* d = deviceAt(s, address_);
    bool connected = d && d->a2dp == 2;
    std::string a = address_;
    std::vector<Row> rows;
    Row info;
    info.title = kind(d ? d->cod : 0);
    info.trailing = address_;
    info.enabled = false;
    rows.push_back(info);
    Row c;
    c.title = connected ? tr("bluetooth.device.disconnect") : tr("bluetooth.device.connect");
    c.onSelect = [a, connected] {
      if (connected) g_core.btDisconnect(a);
      else g_core.btConnect(a);
      g_app->pop();
    };
    rows.push_back(c);
    Row f;
    f.title = tr("bluetooth.device.forget");
    f.subtitle = tr("bluetooth.device.forgetNote");
    f.onSelect = [a] {
      g_core.btForget(a);
      g_app->pop();
    };
    rows.push_back(f);
    list_.setRows(std::move(rows), true);
  }

 private:
  std::string address_;
};

class BluetoothScreen : public BluetoothList {
 public:
  BluetoothScreen() : BluetoothList("Bluetooth") { render(g_core.state()); }
  void onShow() override {
    g_core.btSearch(true);  // BtSession.start(): searching while the screen is in front
    lastSearch_ = g_app->now();
    render(g_core.state());
  }
  void onHide() override { g_core.btSearch(false); }

 protected:
  void render(const CoreState& s) override {
    if (s.btPower < 0) return list_.setMessage(tr("bluetooth.none"));
    bool on = s.btPower == 2;
    std::vector<Row> rows;
    Row power;
    power.title = "Bluetooth";
    power.tile = &tiles::bluetooth;
    power.trailing = s.btPower == 1   ? tr("bluetooth.turningOn")
                     : s.btPower == 3 ? tr("bluetooth.turningOff")
                     : on             ? tr("common.on")
                                      : tr("common.off");
    int state = s.btPower;
    power.onSelect = [state, on] {
      // a press while it is still turning is ignored
      if (state != 0 && state != 2) return;
      g_core.btPower(!on);
      g_prefs.bluetoothOn = !on;
      savePrefsNow();
    };
    rows.push_back(power);
    if (on) {
      std::vector<const BtDevice*> bonded, others;
      for (int i = 0; i < s.btCount; i++) (s.bt[i].paired ? bonded : others).push_back(&s.bt[i]);
      // connected first (BluetoothProfile's state, highest first)
      std::stable_sort(bonded.begin(), bonded.end(), [](const BtDevice* a, const BtDevice* b) { return a->a2dp > b->a2dp; });
      std::stable_sort(others.begin(), others.end(), [](const BtDevice* a, const BtDevice* b) {
        if (isAudio(a->cod) != isAudio(b->cod)) return isAudio(a->cod);
        return lower(nameOf(*a)) < lower(nameOf(*b));
      });
      if (!bonded.empty()) rows.push_back(header(tr("bluetooth.myDevices")));
      for (const BtDevice* d : bonded) {
        Row r;
        r.title = nameOf(*d);
        r.subtitle = d->a2dp == 2      ? tr("bluetooth.status.playingHere")
                     : d->a2dp == 1    ? tr("bluetooth.status.connecting")
                     : isAudio(d->cod) ? tr("bluetooth.status.notConnected", {{"kind", kind(d->cod)}})
                                       : kind(d->cod);
        std::string a = d->address, name = nameOf(*d);
        bool connected = d->a2dp == 2;
        r.onSelect = [a, connected] {
          if (connected) g_core.btDisconnect(a);
          else g_core.btConnect(a);
        };
        r.onLongSelect = [a, name] { g_app->push(std::unique_ptr<Screen>(new BluetoothDeviceScreen(a, name))); };
        rows.push_back(std::move(r));
      }
      rows.push_back(header(s.btSearching ? tr("bluetooth.othersSearching") : tr("bluetooth.others")));
      if (others.empty()) {
        Row r;
        r.title = s.btSearching ? tr("bluetooth.looking") : tr("bluetooth.searchAgain");
        r.subtitle = tr("bluetooth.pairingHint");
        r.enabled = !s.btSearching;
        r.onSelect = [this] {
          g_core.btSearch(true);
          lastSearch_ = g_app->now();
        };
        rows.push_back(std::move(r));
      }
      for (const BtDevice* d : others) {
        Row r;
        r.title = nameOf(*d);
        r.subtitle = d->pairing ? tr("bluetooth.status.pairing") : kind(d->cod);
        std::string a = d->address;
        r.onSelect = [a] { g_core.btPair(a); };
        rows.push_back(std::move(r));
      }
    }
    list_.setRows(std::move(rows), true);
  }
  // a fresh search every 20 s while nothing is being paired or connected (a search stalls both:
  // rondo-core doesn't start one meanwhile either)
  bool poll(const CoreState& s, int64_t now) override {
    bool busy = false;
    for (int i = 0; i < s.btCount; i++) busy |= s.bt[i].pairing != 0 || s.bt[i].a2dp == 1;
    if (s.btPower == 2 && !s.btSearching && !busy && now - lastSearch_ > 20000 * kMs) {
      g_core.btSearch(true);
      lastSearch_ = now;
    }
    return false;
  }

 private:
  static Row header(const std::string& title) {
    Row h;
    h.header = true;
    h.title = title;
    return h;
  }
  int64_t lastSearch_ = 0;
};

}  // namespace

std::unique_ptr<Screen> makeBluetooth() { return std::unique_ptr<Screen>(new BluetoothScreen()); }

// for the dashboard: Bt.name, Bt.kind (in the language spoken) and Bt.isAudio
std::string btName(const BtDevice& d) { return nameOf(d); }
std::string btKind(uint32_t cod) { return kind(cod); }
bool btIsAudio(uint32_t cod) { return isAudio(cod); }

// Settings' row: the headphones music plays on, else on or off
std::string bluetoothState() {
  CoreState s = g_core.state();
  if (s.btPower < 0) return "\xe2\x80\x94";
  if (s.btPower != 2) return tr("common.off");
  for (int i = 0; i < s.btCount; i++)
    if (s.bt[i].a2dp == 2) return nameOf(s.bt[i]);
  return tr("common.on");
}

// Synced volume (AVRCP 1.4 absolute volume, rondo-core asks the headphones): their own volume is the
// Y1's Bluetooth step. The player sends them the music whole and keeps the step (shown, saved, limited
// as ever); here a step it takes (the wheel, the dashboard) goes to the headphones, and a volume their
// buttons set comes back as a step. 13 steps on the Y1, 0-127 on the headphones.
int stepToAbs(int step) { return (step * 127 + 6) / 13; }
int absToStep(int v) { return (v * 13 + 63) / 127; }
void syncVolume(const CoreState& s) {
  static bool synced = false;
  static uint32_t heard = 0;
  static int sent = -1;
  PlayerState p = g_player.state();
  bool now = s.btSynced && !p.fmOn;
  if (now != synced) {
    synced = now;
    g_player.absoluteBt(now);
    heard = s.btAbsSerial;
    sent = -1;
    return;  // the step the player keeps for them is sent on the next pass (its state has it by then)
  }
  if (!synced) return;
  if (s.btAbsSerial != heard) {  // the headphones said their volume (their buttons, or ours taken)
    heard = s.btAbsSerial;
    int step = absToStep(s.btAbsVolume);
    if (sent >= 0 && step != sent && step != p.volume) {
      sent = step;
      g_player.absoluteStep(step);
    }
    return;
  }
  if (p.volume != sent) {  // just synced (they take the Y1's level), or the wheel or the dashboard moved it
    sent = p.volume;
    g_core.btVolume(stepToAbs(p.volume));
  }
}

// From the loop: a headset's buttons (AVRCP, as 1.0.x's media session took them) and, as Android's
// "becoming noisy", a pause when the headphones music played on go away.
void bluetoothTick() {
  static uint32_t keySerial = 0;
  static bool wasConnected = false;
  CoreState s = g_core.state();
  if (s.btKeySerial != keySerial) {
    keySerial = s.btKeySerial;
    PlayerState p = g_player.state();
    switch (s.btKey) {
      case 0x44: if (!p.playing) transportPlay(); break;  // play
      case 0x46:                                                 // pause
      case 0x45: if (p.playing) g_player.pause(); break;         // stop
      case 0x4b: transportNext(); break;
      case 0x4c: transportPrev(); break;
      default: break;
    }
  }
  syncVolume(s);
  bool connected = false;
  for (int i = 0; i < s.btCount; i++) connected |= s.bt[i].a2dp == 2;
  if (connected != wasConnected && kBtLog)
    printf("bt: the UI sees the headphones %s (playing %d)\n", connected ? "connected" : "gone", g_player.state().playing);
  if (wasConnected && !connected && g_player.state().playing) g_player.pause();
  wasConnected = connected;
}

}  // namespace rondo::shell
