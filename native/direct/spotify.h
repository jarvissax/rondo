// Spotify in direct mode, as the Rondo server answers it (server/src/spotify.ts, docs/dev/server-api.md
// › Spotify): any playlist whole, the account's Liked Songs and library, who the account is. Read
// through Spotify's web player (spotify_parse.h): a guest token for public playlists, the account's
// (its cookies.txt, uploaded on the dashboard to <data>/spotify-cookies.txt, 0600, never leaving the
// Y1) for the rest. What the web player's script gives is kept in <data>/spotify-web-player.json, so
// its 4.6 MB is read again only when Spotify ships a new one.
#pragma once
#include <string>

#include "routes.h"

namespace rondo::direct::spotify {

// GET /spotify/playlist/<id|liked>?offset&limit, /spotify/library, /spotify/account: true when the
// path was one of them (out answered)
bool route(const Request& r, Response& out);

// a cookies.txt with a spotify.com sp_dc cookie (what the dashboard accepts)
bool isCookiesText(const std::string& text);

}  // namespace rondo::direct::spotify
