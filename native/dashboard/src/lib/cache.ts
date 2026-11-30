// What pages load and keep while the page is open (the old page's S): shown at once when a page opens
// again, asked again where the page says so. Each is cleared when the browser pairs again.
import { createSignal } from 'solid-js';

// Library › Audiobooks' speeds (the player's speed menu uses them too)
export const [bookSpeeds, setBookSpeeds] = createSignal<{ value: number; text: string }[] | null>(null);
// the theme (GET /api/theme): its accent colors the page
export const [theme, setTheme] = createSignal<any>(null);
