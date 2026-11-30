// The theme's accent: its shades as CSS variables (the Y1's selection gradient), and a cover's color
import { clamp } from './format';

export function hexToRgb(hex: string | undefined | null): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1]!, 16) : 0x1c5ccc;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export const rgbToHex = (r: number, g: number, b: number) =>
  '#' + [r, g, b].map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l * 100];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s * 100, l * 100];
}
export function hslToHex(h: number, s: number, l: number): string {
  h = ((h % 360) + 360) % 360; s = clamp(s, 0, 100) / 100; l = clamp(l, 0, 100) / 100;
  const k = (n: number) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return rgbToHex(f(0) * 255, f(8) * 255, f(4) * 255);
}
export function luminance([r, g, b]: [number, number, number]): number {
  const c = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}
// the selection gradient: a lighter top over the accent, like iPod blue #5aa8f6 -> #1c5ccc
export function accentTop(hex: string): string {
  const [h, s, l] = rgbToHsl(...hexToRgb(hex));
  return hslToHex(h - 8, s + 12, l + Math.min(20, Math.max(0, 90 - l) * 0.45));
}
export function applyAccent(hex: string | undefined | null) {
  const rgb = hexToRgb(hex);
  const [h, s, l] = rgbToHsl(...rgb);
  const root = document.documentElement.style;
  root.setProperty('--accent', rgbToHex(...rgb));
  root.setProperty('--accent-top', accentTop(hex || ''));
  root.setProperty('--sel-top', hslToHex(h - 4, s + 6, l + Math.min(9, Math.max(0, 80 - l) * 0.3)));
  root.setProperty('--accent-hi', hslToHex(h, s + 6, Math.max(l, 66)));
  root.setProperty('--on-accent', luminance(rgb) > 0.27 ? '#111' : '#fff');
  root.setProperty('--accent-sel', `rgb(${rgb.join(' ')} / .5)`);
}
export const darker = (hex: string, f: number) => rgbToHex(...(hexToRgb(hex).map((v) => v * f) as [number, number, number]));
// ArtColor.dominant: average of a 12x12 sample, saturated, value kept mid
export function artColor(img: HTMLImageElement): string | null {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 12;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0, 12, 12);
    const d = g.getImageData(0, 0, 12, 12).data;
    let r = 0, gr = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]!; gr += d[i + 1]!; b += d[i + 2]!; }
    const n = d.length / 4;
    r /= n * 255; gr /= n * 255; b /= n * 255;
    const max = Math.max(r, gr, b), min = Math.min(r, gr, b);
    let h = 0;
    if (max !== min) h = (max === r ? (gr - b) / (max - min) + (gr < b ? 6 : 0) : max === gr ? (b - r) / (max - min) + 2 : (r - gr) / (max - min) + 4) * 60;
    const s = max ? Math.min(((max - min) / max) * 1.4, 0.85) : 0;
    const v = clamp(max, 0.35, 0.6);
    const f = (k: number) => { const kk = (k + h / 60) % 6; return v - v * s * Math.max(0, Math.min(kk, 4 - kk, 1)); };
    return rgbToHex(f(5) * 255, f(3) * 255, f(1) * 255);
  } catch { return null; }
}
