// Wasserwage – Sensoren, Anzeige, Ton, Kalibrierung.
import { Settings } from './store.js';
import { tiltFromGravity, tiltFromOrientation, isCoarse, toMmPerM, REF, LevelFilter } from './level.js';
import { DOTS, vialSvg, upright } from './vial.js';

const $ = (id) => document.getElementById(id);
const KEY_CAL = 'techdoku_level_cal';
const fmt = (v, d) => {
  const s = v.toFixed(d);
  return (Number(s) === 0 ? (0).toFixed(d) : s).replace('.', ',').replace('-', '−');
};

let mode = null;            // null = wird geprüft, 'fine' | 'coarse'
let probe = [];             // erste Rohwerte zur Erkennung der Auflösung
let lastMotion = null, lastOri = null, lastEvent = 0, startedAt = 0;
let filter = new LevelFilter();
let cal = null;             // { x, y, at, mode }
let calRun = null;          // laufende Kalibrierung
let live = null;            // aktueller, korrigierter Messwert (für Anzeige + Ton)
let sound = true, audio = null;
// In der Android-App kommen ungerundete Sensorwerte direkt aus Java.
const NATIVE = new URLSearchParams(location.search).has('native');

/* ===================== Einstellungen ===================== */
const theme = Settings.get().theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
document.documentElement.setAttribute('data-theme', theme);
const saved = Settings.get().level || {};
if (saved.tol) $('tol').value = saved.tol;
if (saved.axis) $('axis').value = saved.axis;
if (saved.sound === false) sound = false;
const save = () => Settings.set({ level: { tol: $('tol').value, axis: $('axis').value, sound } });
$('tol').onchange = $('axis').onchange = save;
$('soundBtn').onclick = () => { sound = !sound; save(); showSound(); };
function showSound() {
  $('soundBtn').textContent = sound ? '🔊' : '🔇';
  $('soundBtn').setAttribute('aria-pressed', String(sound));
  if (!sound) stopAllSteady();
}
if (NATIVE) { $('backLink').classList.add('hidden'); $('coarseWarn').textContent = 'Der Sensor dieses Handys ist zu grob. Genauer als 0,1° (ca. 1,7 mm/m) geht hier nicht.'; }

/* ===================== Start + Sensoren ===================== */
$('startBtn').onclick = async () => {
  // Ton und Sensor-Freigabe müssen direkt aus dem Antippen heraus starten (iOS)
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    audio.resume();
  } catch { /* ohne Ton weiter */ }
  if (NATIVE) return begin();
  if (!window.isSecureContext || !('DeviceMotionEvent' in window)) return fail('Dieser Browser gibt den Neigungssensor nicht frei.');
  try {
    const asks = [window.DeviceMotionEvent, window.DeviceOrientationEvent]
      .filter((E) => E && typeof E.requestPermission === 'function')
      .map((E) => E.requestPermission());
    if ((await Promise.all(asks)).some((r) => r !== 'granted')) throw new Error('denied');
  } catch {
    return fail('Sensor nicht freigegeben. Nochmal starten und „Erlauben“ antippen. Kommt keine Abfrage: App schließen und neu öffnen.');
  }
  window.addEventListener('devicemotion', onMotion);
  window.addEventListener('deviceorientation', onOrientation);
  begin();
};
function begin() {
  startedAt = performance.now();
  $('startCard').classList.add('hidden');
  $('levelView').classList.remove('hidden');
  setInterval(tick, 100);
  keepAwake();
}
// Aufruf aus der Android-App: Mittelwert über 40 ms, Sensorauflösung (m/s²)
window.nativeLevel = (x, y, z, resolution) => {
  if (!startedAt) return;
  lastOri = null;
  onMotion({ accelerationIncludingGravity: { x, y, z } }, resolution > 0.02);
};
function fail(msg) { $('startError').textContent = msg; $('startError').classList.remove('hidden'); }

function onMotion(e, tooCoarse = false) {
  const a = e.accelerationIncludingGravity;
  if (!a || a.x == null || a.y == null || a.z == null) return;
  const t = tiltFromGravity(a.x, a.y, a.z);
  if (!t) return;
  lastMotion = t;
  if (!mode) {
    probe.push(a.x, a.y, a.z);
    if (probe.length >= 90) setMode(tooCoarse || isCoarse(probe) ? 'coarse' : 'fine');
  } else if (mode === 'fine') {
    lastEvent = performance.now();
    filter.push(lastEvent, t.x, t.y);
  }
}
function onOrientation(e) {
  if (e.beta == null || e.gamma == null) return;
  lastOri = tiltFromOrientation(e.beta, e.gamma);
}
function setMode(m) {
  mode = m;
  lastEvent = performance.now();
  filter = new LevelFilter(m === 'fine' ? {} : { windowMs: 2000, minMove: 0.15 });
  $('coarseWarn').classList.toggle('hidden', m === 'fine');
  for (const o of $('tol').options) o.disabled = m === 'coarse' && Number(o.value) < 0.1;
  if ($('tol').selectedOptions[0].disabled) $('tol').value = '0.1';
  try { cal = JSON.parse(localStorage.getItem(KEY_CAL)); } catch { cal = null; }
  if (!cal || cal.mode !== m || !Number.isFinite(cal.x) || !Number.isFinite(cal.y)) cal = null;
  $('calBtn').disabled = false;
  showCal();
}

/* ===================== Anzeige (10×/s) ===================== */
function tick() {
  const now = performance.now();
  if (!mode) {
    if (now - startedAt > 3000) {
      if (lastOri || lastMotion) setMode('coarse');
      else status('Kein Neigungssensor gefunden – bitte am Handy öffnen.', 'bad');
    }
    return;
  }
  if (mode === 'coarse') {
    // Gerundete Werte kommen teils nur bei Änderung → letzten Wert halten.
    const v = lastOri || lastMotion;
    lastEvent = now;
    filter.push(now, v.x, v.y);
  } else if (now - lastEvent > 1500) {
    filter.reset(); live = null; stopAllSteady();
    status('Sensor liefert keine Werte.', 'bad');
    if (calRun) calEnd('Sensor ausgefallen – bitte neu starten.');
    return;
  }
  const s = filter.stats();
  if (!s) return;
  if (calRun) { live = null; stopAllSteady(); calTick(now, s); return; }

  const x = s.x - (cal ? cal.x : 0), y = s.y - (cal ? cal.y : 0);
  const settled = mode === 'coarse' ? s.spanMs >= 1000 : s.spanMs >= 3000 && s.noise <= 0.01;
  const axis = $('axis').value;
  const steep = Math.max(Math.abs(s.x), Math.abs(s.y)) > 10;
  // Gleiche Rundung wie die Anzeige, damit „0,01“ bei Toleranz 0,01 auch gilt
  const inTol = (v) => !!cal && settled && !steep &&
    Number(Math.abs(v).toFixed(mode === 'fine' ? 2 : 1)) <= Number($('tol').value);
  const okX = inTol(x), okY = inTol(y);
  live = { ok: (axis === 'y' || okX) && (axis === 'x' || okY) };
  const fast = filter.recent(500);
  if (fast.n < 6) fast.ex = fast.ey = Infinity; // zu wenig Werte → noch kein Urteil
  axisSound('x', axis !== 'y', fast.x - s.x + x, fast.ex, x, settled, okX, live.ok, now);
  axisSound('y', axis !== 'x', fast.y - s.y + y, fast.ey, y, settled, okY, live.ok, now);

  const d = mode === 'fine' ? 2 : 1, dm = mode === 'fine' ? 1 : 0;
  for (const [k, v, hi, lo] of [['x', x, 'rechts hoch', 'links hoch'], ['y', y, 'oben hoch', 'unten hoch']]) {
    $(k + 'Deg').textContent = fmt(v, d) + '°';
    $(k + 'Mm').textContent = fmt(toMmPerM(v), dm) + ' mm/m';
    $(k + 'Dir').textContent = Number(v.toFixed(d)) === 0 ? 'eben' : v > 0 ? hi : lo;
  }
  drawVials(x, y, okX, okY);

  if (steep) status('Handy flach mit dem Display nach oben auflegen.', 'bad');
  else if (!settled) status('Messe … Handy nicht berühren.', '');
  else if (!cal) status('Nicht kalibriert – Werte enthalten den Gerätefehler.', 'bad');
  else status(live.ok ? 'In Toleranz' : 'Außer Toleranz', live.ok ? 'ok' : '');
  $('noise').textContent = mode === 'coarse' ? 'Auflösung 0,1°'
    : Number.isFinite(s.noise) ? `Messrauschen ± ${fmt(s.noise, 3)}°` : 'Messrauschen …';
}
// Zwei Libellen wie bei der Maschinenwasserwaage. Die Teilung schaltet um, damit
// die Blase auch bei grober Neigung sichtbar wandert; fein = Anzeigeauflösung.
$('xVial').innerHTML = vialSvg(DOTS, 0);
$('yVial').innerHTML = upright(vialSvg(DOTS, 0));
let scale = 1;
function drawVials(x, y, okX, okY) {
  const big = Math.max(Math.abs(x), Math.abs(y)), finest = mode === 'fine' ? 0.01 : 0.1;
  const want = [0.01, 0.1, 1].find((v) => v >= finest && big <= 6 * v) || 1;
  // Zurück auf fein erst mit etwas Abstand, sonst springt die Teilung hin und her
  if (want > scale || big <= 5 * want) scale = want;
  $('scale').textContent = `1 Strich = ${String(scale).replace('.', ',')}° (${fmt(toMmPerM(scale), scale < 0.1 ? 2 : 1)} mm/m)`;
  for (const [k, v, ok] of [['x', x, okX], ['y', -y, okY]]) { // Blase zur hohen Seite; Y zählt nach unten
    const n = Math.max(-REF.max, Math.min(REF.max, v / scale));
    const el = $(k + 'Vial').querySelector('.bubble');
    el.setAttribute('transform', `translate(${n * (DOTS.dotB - DOTS.dotA) / REF.span * 1000} 0)`);
    el.dataset.divs = n.toFixed(1);
    $(k + 'Vial').classList.toggle('ok', ok);
  }
}
function status(t, cls) {
  const el = $('status');
  if (el.textContent !== t) el.textContent = t;
  el.className = 'lv-status ' + cls;
}

/* ===================== Kalibrierung auf der 0-Platte ===================== */
function showCal() {
  $('calInfo').textContent = cal
    ? 'Kalibriert am ' + new Date(cal.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })
    : 'Noch nicht kalibriert.';
}
$('calBtn').onclick = () => {
  calRun = { from: performance.now() + 2500, armed: false, beat: 0 }; // Nachschwingen vom Antippen abwarten
  stopAllSteady();
  $('calPanel').classList.remove('hidden');
  $('calBtn').classList.add('hidden');
  $('calResult').textContent = '';
  $('calBar').value = 0;
  status('Kalibriere … loslassen, nicht berühren.', '');
};
$('calCancel').onclick = () => calEnd('');
function calEnd(msg) {
  calRun = null;
  filter.reset();
  $('calPanel').classList.add('hidden');
  $('calBtn').classList.remove('hidden');
  $('calResult').textContent = msg;
}
function calTick(now, s) {
  if (now < calRun.from) return;
  if (!calRun.armed) { calRun.armed = true; filter.reset(); return; }
  const need = mode === 'fine' ? 9800 : 1900;
  const done = Math.min(1, s.spanMs / need);
  if (done < $('calBar').value - 0.05) SOUNDS.bad(); // Bewegung: Messung beginnt neu
  else if (now - calRun.beat >= 1000) { calRun.beat = now; SOUNDS.count(); }
  $('calBar').value = done;
  if (s.spanMs < need) return;
  if (Math.max(Math.abs(s.x), Math.abs(s.y)) > 10) { SOUNDS.bad(); return calEnd('Abgebrochen: Handy lag nicht flach.'); }
  if (mode === 'fine' && s.noise > 0.01) return; // zu unruhig → weiter messen
  cal = { x: s.x, y: s.y, at: Date.now(), mode };
  try { localStorage.setItem(KEY_CAL, JSON.stringify(cal)); } catch { /* gilt dann nur bis zum Schließen */ }
  calEnd('Kalibriert: X und Y stehen auf 0.');
  showCal();
  SOUNDS.done();
}

/* ===================== Ton ===================== */
// Ausrichten ohne hinzusehen. Man hört:
//   welche Achse   – X tief und weich, Y hell
//   welche Seite   – Ton steigt: rechts bzw. oben hoch; Ton fällt: links bzw. unten hoch
//   wie nah        – Takt wie beim Einparken: je näher, desto schneller
//   wann es passt  – Achse fertig: Doppelton, dann leiser Puls; alles eben: Dauerklang
const VOICE = {
  x: { type: 'triangle', low: 420, high: 700, ok: 660, gain: 0.5 },
  y: { type: 'square', low: 1400, high: 2200, ok: 990, gain: 0.13 }
};
const voices = {
  x: { steady: null, fastRef: null, slowRef: null, until: 0, last: 0, ticks: 0, ok: false },
  y: { steady: null, fastRef: null, slowRef: null, until: 0, last: 0, ticks: 0, ok: false }
};
function tone({ type = 'sine', gain = 0.35, from, to = from, ms, delay = 0 }) {
  if (!sound || !audio || document.hidden) return;
  const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + delay, end = t + ms / 1000;
  o.type = type;
  o.frequency.setValueAtTime(from, t);
  o.frequency.exponentialRampToValueAtTime(to, end);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.006);
  g.gain.setValueAtTime(gain, end - 0.02);
  g.gain.linearRampToValueAtTime(0, end);
  o.connect(g).connect(audio.destination);
  o.start(t); o.stop(end + 0.02);
}
const SOUNDS = {
  move(k, dev, delay = 0) {
    const { type, gain, low, high } = VOICE[k];
    tone({ type, gain, from: dev > 0 ? low : high, to: dev > 0 ? high : low, ms: 80, delay });
  },
  ok(k) { const f = VOICE[k].ok; tone({ from: f, ms: 90 }); tone({ from: f * 1.5, ms: 160, delay: 0.11 }); },
  pulse(k) { tone({ from: VOICE[k].ok, ms: 60, gain: 0.15 }); },
  lost(k) { const f = VOICE[k].ok; tone({ from: f, to: f / 2, ms: 260 }); },
  count() { tone({ from: 880, ms: 35, gain: 0.15 }); },
  bad() { tone({ type: 'sawtooth', from: 260, to: 180, ms: 300, gain: 0.25 }); },
  done() { [660, 880, 1320].forEach((f, i) => tone({ from: f, ms: i === 2 ? 350 : 110, delay: i * 0.13 })); }
};
let lastTick = 0;

// slow = ruhiger Mittelwert, fast = letzte halbe Sekunde, err = deren Rauschen
function axisSound(k, active, fast, err, slow, settled, ok, allOk, now) {
  const a = voices[k];
  if (a.fastRef == null && err < Infinity) a.fastRef = fast;
  // Schwelle über dem Sensorrauschen, sonst piept es auch in Ruhe
  let moved = a.fastRef != null && Math.abs(fast - a.fastRef) >= Math.max(mode === 'fine' ? 0.06 : 0.15, 5 * err);
  if (moved) { a.slowRef = null; a.fastRef = fast; }
  else if (settled) {
    // Kleinste Verstellungen gehen im Rauschen unter und zeigen sich erst im Mittelwert
    a.fastRef = slow;
    if (a.slowRef == null) a.slowRef = slow;
    else if (mode === 'fine' && Math.abs(slow - a.slowRef) >= 0.02) { moved = true; a.slowRef = slow; }
  }
  if (moved) a.until = now + 500;
  const moving = now < a.until;

  if (active && allOk && sound && !document.hidden) startSteady(k); else stopSteady(k);
  if (active) {
    if (ok && !a.ok) { SOUNDS.ok(k); a.ok = true; a.last = now; }
    else if (!ok && settled && a.ok) { SOUNDS.lost(k); a.ok = false; a.last = now; }
    else if (ok && !allOk && now - a.last >= 1500) { SOUNDS.pulse(k); a.last = now; }
    else if (moving && !ok) {
      a.ok = false;
      const far = Math.min(1, Math.max(0, Math.log10(Math.max(Math.abs(fast), 0.01) / 0.01) / 2.7)); // 0,01° … 5°
      // X und Y nie gleichzeitig, sonst sind sie nicht zu unterscheiden
      if (now - a.last >= 100 + 450 * far && now - lastTick >= 90) {
        SOUNDS.move(k, fast);
        a.last = lastTick = now; a.ticks++;
      }
    }
  }
  const el = $(k + 'Box');
  el.dataset.ton = !active || !sound ? 'aus' : a.steady ? 'dauer' : ok ? 'puls' : moving ? 'bewegt' : 'still';
  el.dataset.ticks = a.ticks;
}
function startSteady(k) {
  const a = voices[k];
  if (a.steady || !audio) return;
  const o = audio.createOscillator(), g = audio.createGain();
  o.frequency.value = VOICE[k].ok; // X + Y zusammen ergeben eine Quinte
  g.gain.setValueAtTime(0, audio.currentTime + 0.3); // erst den Doppelton ausklingen lassen
  g.gain.linearRampToValueAtTime(0.16, audio.currentTime + 0.5);
  o.connect(g).connect(audio.destination); o.start();
  a.steady = { o, g };
}
function stopSteady(k) {
  const a = voices[k];
  if (!a.steady) return;
  a.steady.g.gain.cancelScheduledValues(audio.currentTime);
  a.steady.g.gain.setTargetAtTime(0, audio.currentTime, 0.01);
  a.steady.o.stop(audio.currentTime + 0.08);
  a.steady = null;
}
function stopAllSteady() { stopSteady('x'); stopSteady('y'); }
for (const k of ['x', 'y']) {
  $(k + 'Hear').onclick = () => { for (let i = 0; i < 3; i++) { SOUNDS.move(k, 1, i * 0.25); SOUNDS.move(k, -1, 1.1 + i * 0.25); } };
}
$('okHear').onclick = () => { SOUNDS.ok('x'); for (const k of ['x', 'y']) tone({ from: VOICE[k].ok, ms: 1500, gain: 0.16, delay: 0.3 }); };
showSound();

/* ===================== Display anlassen ===================== */
async function keepAwake() {
  try { await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
}
document.addEventListener('visibilitychange', () => {
  if (!startedAt) return;
  if (document.hidden) { stopAllSteady(); return; }
  filter.reset(); lastEvent = performance.now();
  audio?.resume(); keepAwake();
});
