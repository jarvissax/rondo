// Each page by its #hash (the shell shows the one the address names)
import type { Component } from 'solid-js';
import { Overview } from './Overview';

export const PAGES: Record<string, Component> = {
  overview: Overview,
};
