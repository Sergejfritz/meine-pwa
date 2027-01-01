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

// Strichbild wie RÖCKLE-Libelle: rund 17 Striche zwischen den beiden
// Punktstrichen, Skala reicht 6 Striche nach außen.
export const REF = { span: 17, max: 6 };

// Tonhöhe: 5° oder mehr = tief, zur Mitte hin immer höher. Logarithmisch, damit
// auch Hundertstel hörbar sind (0,02° → 0,01° sind gut 3 Halbtöne). In Toleranz
// springt der Ton auf die höchste Stufe.
export const PITCH = { low: 300, high: 1800, ok: 2400 };
export function pitch(deg, ok = false) {
  if (ok) return PITCH.ok;
  const far = Math.min(1, Math.max(0, Math.log(Math.max(Math.abs(deg), 0.01) / 0.01) / Math.log(500)));
  return Math.round(PITCH.high * (PITCH.low / PITCH.high) ** far);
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
    return { x: mean(r, 'x'), y: mean(r, 'y') };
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
