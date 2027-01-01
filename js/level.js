// Wasserwage – reine Messtechnik (ohne DOM, testbar).
// Winkel in Grad. +x = rechte Seite hoch, +y = obere Seite (Kamera) hoch.
const DEG = 180 / Math.PI;

// Beschleunigung inkl. Erdanziehung → Neigung. iOS liefert umgekehrte
// Vorzeichen; da das Display beim Messen oben liegt, entscheidet z.
export function tiltFromGravity(gx, gy, gz) {
  const g = Math.hypot(gx, gy, gz);
  if (!(g > 5 && g < 15)) return null; // kein brauchbarer Sensorwert
  const s = gz < 0 ? -1 : 1;
  return { x: Math.asin((s * gx) / g) * DEG, y: Math.asin((s * gy) / g) * DEG };
}

export function tiltFromOrientation(beta, gamma) {
  const b = beta / DEG, g = gamma / DEG;
  return { x: Math.asin(-Math.cos(b) * Math.sin(g)) * DEG, y: Math.asin(Math.sin(b)) * DEG };
}

// Chrome/Firefox runden Sensorwerte zum Schutz der Privatsphäre auf 0,1.
// Liegen ALLE Werte auf diesem Raster, ist 0,01° nicht erreichbar.
export function isCoarse(values) {
  return values.every((v) => Math.abs(v * 10 - Math.round(v * 10)) < 1e-3);
}

// Umschlagmessung: gleiche Stelle, Gerät um 180° gedreht. Der Gerätefehler
// bleibt gleich, die Neigung der Fläche wechselt das Vorzeichen.
export function reversal(a, b) {
  return {
    offset: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    surface: { x: (b.x - a.x) / 2, y: (b.y - a.y) / 2 } // in der jetzigen (gedrehten) Lage
  };
}

// RÖCKLE-Libelle: 1 Strich = 0,02 mm/m; rund 17 Striche zwischen den beiden
// Punktstrichen (aus Foto bestimmt); Skala reicht 6 Striche nach außen.
export const REF = { mmPerM: 0.02, span: 17, max: 6 };
// Verschiebung der Blasenmitte in Strichen – unabhängig von der Blasenlänge,
// die sich mit der Temperatur ändert. Plus = zur B-Seite.
export function bubbleShift({ dotA, dotB, bubA, bubB }) {
  return ((bubA + bubB) - (dotA + dotB)) / 2 / ((dotB - dotA) / REF.span);
}
export const divsToDeg = (n) => Math.atan((n * REF.mmPerM) / 1000) * DEG;

// true/false, null = Drehung nicht messbar
export function isHalfTurn(a, b) {
  if (a == null || b == null) return null;
  const d = Math.abs(((b - a) % 360 + 540) % 360 - 180);
  return d > 155;
}

export const toMmPerM = (deg) => Math.tan(deg / DEG) * 1000;

const mean = (list, k) => list.reduce((s, v) => s + v[k], 0) / list.length;
const sd = (list, k, m) => Math.sqrt(list.reduce((s, v) => s + (v[k] - m) ** 2, 0) / Math.max(1, list.length - 1));

// Gleitender Mittelwert, der bei Bewegung sofort neu beginnt.
export class LevelFilter {
  constructor({ windowMs = 10000, minMove = 0.03 } = {}) {
    this.windowMs = windowMs; this.minMove = minMove; this.s = [];
  }
  reset() { this.s = []; }
  push(t, x, y) {
    this.s.push({ t, x, y });
    while (this.s[0].t < t - this.windowMs) this.s.shift();
  }
  // Mittelwert nur der letzten ms – reagiert schnell, rauscht mehr
  recent(ms) {
    const end = this.s[this.s.length - 1].t;
    const r = this.s.filter((v) => v.t > end - ms);
    const x = mean(r, 'x'), y = mean(r, 'y'), n = Math.sqrt(r.length);
    return { x, y, n: r.length, ex: sd(r, 'x', x) / n, ey: sd(r, 'y', y) / n };
  }
  stats() {
    if (!this.s.length) return null;
    const end = this.s[this.s.length - 1].t;
    const recent = this.s.filter((v) => v.t > end - 400);
    const old = this.s.slice(0, this.s.length - recent.length);
    if (old.length >= 10) {
      for (const k of ['x', 'y']) {
        const m = mean(old, k);
        const limit = Math.max(this.minMove, 4 * sd(old, k, m) * Math.sqrt(1 / recent.length + 1 / old.length));
        if (Math.abs(mean(recent, k) - m) > limit) { this.s = recent; break; }
      }
    }
    const x = mean(this.s, 'x'), y = mean(this.s, 'y');
    const spanMs = end - this.s[0].t;
    // Streuung aus 0,5-s-Blöcken (Einzelwerte sind nicht unabhängig)
    const blocks = new Map();
    for (const v of this.s) {
      const b = Math.floor((v.t - this.s[0].t) / 500);
      if (!blocks.has(b)) blocks.set(b, []);
      blocks.get(b).push(v);
    }
    const means = [...blocks.values()].map((b) => ({ x: mean(b, 'x'), y: mean(b, 'y') }));
    let noise = Infinity;
    if (means.length >= 5) {
      noise = 2 * Math.max(...['x', 'y'].map((k) => sd(means, k, mean(means, k)))) / Math.sqrt(means.length);
    }
    return { x, y, spanMs, noise };
  }
}
