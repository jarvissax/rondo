// Direct mode's YouTube Music: what server/src/browse.ts answers, from WEB_REMIX's own JSON, read the
// way youtubei.js 18.3 reads it (MusicTwoRowItem, MusicResponsiveListItem, PlaylistPanelVideo, the
// page headers). Each returns the route's JSON, or "" when YouTube couldn't be asked.
#pragma once
#include <string>
#include <vector>

#include "model.h"

namespace rondo::direct::music {

// /music/home: {sections, next}; podcasts: shows and episodes on its shelves as such (?podcasts=1)
std::string home(bool podcasts = false);
std::string search(const std::string& q, const std::string& type);  // /music/search: {items, next}
std::string playlist(const std::string& id);                   // /music/playlist/:id: {title, subtitle, thumb, items, next}
std::string album(const std::string& id);                      // /music/album/:id
std::string artist(const std::string& id);                     // /music/artist/:id: {title, thumb, sections}
std::string next(const std::string& videoId);                  // /music/next/:id: {items}
// /music/song/:id: what a download names and tags a song by: {id, title, artist, albumArtist, album,
// albumId, year, track, tracks, cover, durationSec} (album, year, track: "" or 0 when YouTube doesn't say)
std::string song(const std::string& videoId);
std::string library();  // /music/library, signed in: the account's playlists, Liked music first: {playlists}
// POST /music/playlists, signed in: a new private playlist of these songs (the first 100, the rest added
// 100 at a time, as browse.ts's playlistCreate): its id, "" when YouTube couldn't make it
std::string createPlaylist(const std::string& title, const std::vector<std::string>& ids);

// A song's lyrics as YouTube Music has them (timed when it can): {synced, plain} JSON members, or ""
struct Lyrics {
  std::string plain;
  std::vector<std::pair<int, std::string>> synced;  // ms, line ("" a pause); empty: not timed
  bool partial = false;
};
bool lyrics(const std::string& videoId, Lyrics& out);

}  // namespace rondo::direct::music
