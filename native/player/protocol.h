// The messages between the UI and rondo-player: a 32-bit length, a 32-bit type, then the payload.
#pragma once
#include <string>
#include <stdint.h>
#include <unistd.h>

namespace rondo {

enum PlayerCommand : uint32_t {
  kPlayQueue = 1,  // u32 start, then the paths, each ending in a zero byte
  kToggle,
  kPlay,
  kPause,
  kNext,
  kPrevious,
  kSeekTo,  // i64 ms
  kSeekBy,  // i64 ms
  kJumpTo,  // i64 queue index
  kInsertNext,  // the path
  kAppend,      // the path
  kShuffle,     // u8
  kRepeat,      // u8: 0 off, 1 all, 2 one
  kVolume,      // i64 steps
  kRelease,     // the card goes to a computer: close the song's file, keep the place (Play reopens it)
  kConfigure,   // the server streams come from: its base URL, a zero byte, the token
  kPlayVideo,   // a video: the sound's path, a zero byte, the picture's (a /s/ path on the server or a file)
  kVideoQuality,  // the picture's path at another quality, from where the sound is
  kStopVideo,   // the video ends: nothing plays
  kFmStart,     // i32 frequency (tenths of MHz), i32 the radio's volume (-1: music's), u8 speaker
  kFmStop,
  kFmTune,      // i32 frequency
  kFmSeek,      // u8 up, i32 min, i32 max
  kFmScan,      // i32 min, i32 max
  kFmMute,      // u8
  kFmSpeaker,   // u8
  kClick,       // the wheel's click (Settings › Click sound)
  kSound,       // Settings › Sound for the output in use: SoundSettings (dsp.h encodeSound)
  kLoudness,    // the measurements' file (Volume leveling)
  kAnalyzeList,  // the library's songs, a line each, to measure while allowed
  kAnalyzeAllowed,  // u8: measuring the library may run (leveling on, the Y1 charging)
  kAmplifier,   // u8 level 0..3, then the path the shipped volume table is kept at (NVRAM: amplifier.h)
  kWired,       // u8: the jack, 0 nothing, 1 a headset (with a microphone), 2 headphones
  kRestoreQueue,  // u32 start, i64 ms, u8 play, then the paths: the queue as it was before a restart
  kVolumeLimit,   // i32 the highest step the wheel and the dashboard may set (Settings › Sound › Volume limit)
  kRecordStart,   // the WAV file to record the microphone into (what plays pauses)
  kRecordStop,    // u8 keep: the file finished, or removed
  // an audiobook (core/books.h): as kRestoreQueue, at its speed: u32 start, i64 ms, u8 play, i32 speed
  // (percent), then the paths
  kPlayBook,
  kSpeed,  // i32 percent (100: as recorded): spoken word faster or slower, its pitch kept (Sonic)
  // Bluetooth headphones whose volume is synced (AVRCP 1.4 absolute volume, services/bluetooth.h): i32
  // 1 on (the music goes to them whole; the A2DP step is their own volume, which the UI sends them),
  // 0 off (the step back on the signal)
  kAbsoluteBt,
  kAbsoluteStep,  // i32 the step the headphones' own buttons set (synced)
  kFade,   // i32 ms: the sound fades out over that long and stays silent (the sleep timer pauses after); 0: back now
};

inline bool readFully(int fd, void* buf, size_t n) {
  uint8_t* p = static_cast<uint8_t*>(buf);
  while (n) {
    ssize_t r = read(fd, p, n);
    if (r <= 0) return false;
    p += r, n -= size_t(r);
  }
  return true;
}

inline bool writeFully(int fd, const void* buf, size_t n) {
  const uint8_t* p = static_cast<const uint8_t*>(buf);
  while (n) {
    ssize_t r = write(fd, p, n);
    if (r <= 0) return false;
    p += r, n -= size_t(r);
  }
  return true;
}

struct PlayerState;
// dataDir: where it keeps what it remembers (the volume of each output); development: a run on
// 1.0.x's firmware, whose Android set the volume ranges up already
[[noreturn]] void runPlayer(int sock, PlayerState* shm, const std::string& dataDir, bool development);

}  // namespace rondo
