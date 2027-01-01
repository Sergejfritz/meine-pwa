// Zeichnung der RÖCKLE-Libelle (1000 breit, t = 0…1 entlang der Libelle).
import { REF } from './level.js';

export const DOTS = { dotA: 0.29, dotB: 0.71 };
const W = 1000;

// shift = Blasenverschiebung in Strichen, null = ohne Blase
export function vialSvg({ dotA, dotB } = DOTS, shift = null) {
  const div = (dotB - dotA) / REF.span;
  const line = (t, a, b) => `<line class="tpl" x1="${t * W}" x2="${t * W}" y1="${a}" y2="${b}"/>`;
  let s = `<rect class="tpl" x="${(dotA - 9 * div) * W}" y="195" width="${(dotB - dotA + 18 * div) * W}" height="170" rx="24"/>`;
  // Blase reicht in Nullstellung von Punkt zu Punkt
  if (shift != null) s += `<rect class="bubble" transform="translate(${shift * div * W} 0)" x="${dotA * W}" y="225" width="${(dotB - dotA) * W}" height="110" rx="55"/>`;
  for (const [dot, out] of [[dotA, -1], [dotB, 1]]) {
    for (let i = -3; i <= 6; i++) {
      const long = i === 0 || i === 5;
      s += line(dot + out * i * div, long ? 215 : 245, long ? 345 : 315);
    }
    s += `<circle class="tpl-dot" cx="${dot * W}" cy="215" r="9"/>`;
  }
  return s;
}
// Senkrecht: dieselbe Zeichnung gespiegelt gedreht, t = 0 ist oben
export const upright = (s) => `<g transform="matrix(0 1 1 0 0 0)">${s}</g>`;
