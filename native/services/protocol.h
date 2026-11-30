// The messages between the UI and rondo-core: a 32-bit length, a 32-bit type, then the payload (as
// rondo-player's, player/protocol.h).
#pragma once
#include <stdint.h>

namespace rondo {

enum CoreCommand : uint32_t {
  kWifiEnable = 1,  // u8
  kWifiScan,
  kWifiConnect,  // i32 network id
  kWifiJoin,     // u8 security, the name, a zero byte, the password
  kWifiForget,   // i32 network id
  kBtConfigure = 10,  // the state file's path
  kBtPower,           // u8
  kBtSearch,          // u8
  kBtPair,            // the address
  kBtConnect,         // the address
  kBtDisconnect,      // the address
  kBtForget,          // the address
  kBtVolume,          // u8: the synced headphones' volume, 0-127 (AVRCP SetAbsoluteVolume)
  kApiConfigure = 20,  // the server's base URL, the token, the cache's folder, the Rondo server, its token, the language, lang/ (zero bytes between)
  kApiGet,             // u32 request id, u32 cache ms, the path
  kApiPost,            // u32 request id, the full URL, a zero byte, the JSON body (no token: pairing)
  kDownload,           // the server's path, a zero byte, the file to write, a zero byte, where to go on from (-1: anew)
  kDownloadCancel,     // the download running stops (its file is not written)
  kApiUpload,          // u32 request id, the server's path, a zero byte, the file, a zero byte, its content type
  kApiSave,            // u32 request id, the server's path, a zero byte, the file to save it in
  kScreen = 30,        // u8: the screen is on (Wi-Fi saves power while it is off, as Android had it)
  kClock,              // u8 the time from the network, u8 the time zone from the network (Settings › Date & time)
  kApiReply = 100,     // rondo-core to the UI: u32 request id, i32 HTTP status (0: no connection), the body
};

struct CoreState;
// rondo-core's main: never returns.
[[noreturn]] void runCore(int sock, CoreState* shm);

}  // namespace rondo
