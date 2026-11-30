// Each page by its #hash (the shell shows the one the address names)
import type { Component } from 'solid-js';
import { Bluetooth } from './Bluetooth';
import { Library } from './Library';
import { Overview } from './Overview';
import { Podcasts } from './Podcasts';
import { Radio } from './Radio';
import { Server } from './Server';
import { Settings } from './Settings';
import { Sound } from './Sound';
import { Spotify } from './Spotify';
import { Theme } from './Theme';
import { Wifi } from './Wifi';
import { YouTube } from './YouTube';

export const PAGES: Record<string, Component> = {
  overview: Overview,
  library: Library,
  wifi: Wifi,
  bluetooth: Bluetooth,
  radio: Radio,
  settings: Settings,
  sound: Sound,
  theme: Theme,
  server: Server,
  youtube: YouTube,
  spotify: Spotify,
  podcasts: Podcasts,
};
