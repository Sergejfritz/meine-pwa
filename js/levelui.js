// Wasserwage – Sensoren, Anzeige, Ton, Kalibrierung.
import { Settings } from './store.js';
import { tiltFromGravity, tiltFromOrientation, isCoarse, reversal, isHalfTurn, toMmPerM, divsToDeg, REF, LevelFilter } from './level.js';
import { DOTS, vialSvg, upright } from './vial.js';
import { openRef } from './levelref.js';

const $ = (id) => document.getElementById(id);
const KEY_CAL = 'techdoku_level_cal';
const fmt = (v, d) => {
  const s = v.toFixed(d);
  return (Number(s) === 0 ? (0).toFixed(d) : s).replace('.', ',').replace('-', '−');
};

let mode = null;            // null = wird geprüft, 'fine' | 'coarse'
let probe = [];             // erste Rohwerte zur Erkennung der Auflösung
let lastYaw = null, lastMotion = null, lastOri = null, lastEvent = 0, startedAt = 0;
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
// Aufruf aus der Android-App: Mittelwert über 40 ms, Drehwinkel, Sensorauflösung (m/s²)
window.nativeLevel = (x, y, z, yaw, resolution) => {
  if (!startedAt) return;
  lastOri = null;
  onMotion({ accelerationIncludingGravity: { x, y, z } }, resolution > 0.02);
  lastYaw = yaw;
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
  lastYaw = e.alpha;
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
  $('calBtn').disabled = $('refBtn').disabled = false;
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
    if (calRun) calAbort('Sensor ausgefallen – bitte neu starten.');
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
  axisSound('x', axis !== 'y', fast.x - s.x + x, fast.ex, x, settled, okX, now);
  axisSound('y', axis !== 'x', fast.y - s.y + y, fast.ey, y, settled, okY, now);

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

/* ===================== Kalibrierung (Umschlag 180°) ===================== */
function showCal() {
  $('calInfo').textContent = cal
    ? (cal.ref ? 'Kalibriert mit Maschinenwasserwaage am ' : 'Kalibriert am ') + new Date(cal.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })
    : 'Noch nicht kalibriert.';
}
const calText = (t) => { $('calText').textContent = t; };
function calOpen(step, button) {
  calRun = { step };
  stopAllSteady();
  $('calPanel').classList.remove('hidden');
  $('calStart').classList.add('hidden');
  $('calNext').classList.remove('hidden');
  $('calNext').textContent = button;
  $('calResult').textContent = '';
  $('calBar').value = 0;
  status('Kalibrierung', '');
}
$('refBtn').onclick = () => openRef((divs) => {
  calOpen('readyRef', 'Handy-Messung starten');
  calRun.ref = { x: divsToDeg(divs.x), y: divsToDeg(divs.y) };
  calText('Wasserwaage wegnehmen. Handy an dieselbe Stelle legen, oberes Ende dorthin, wo bei der Wasserwaage „oben“ war. Dann starten und loslassen.');
});
$('calBtn').onclick = () => {
  calOpen('ready1', 'Messung 1 starten');
  calText('Handy flach auf eine saubere, stabile Fläche legen und an einen Anschlag schieben. Dann starten und loslassen.');
};
$('calNext').onclick = () => {
  calRun.step = { ready1: 'run1', ready2: 'run2', readyRef: 'runRef' }[calRun.step];
  calRun.from = performance.now() + 2000; // Nachschwingen vom Antippen abwarten
  calRun.armed = false;
  $('calNext').classList.add('hidden');
  calText('Messe … Handy nicht berühren.');
};
$('calCancel').onclick = () => calAbort('');
function calAbort(msg) {
  calRun = null;
  filter.reset();
  $('calPanel').classList.add('hidden');
  $('calStart').classList.remove('hidden');
  $('calResult').textContent = msg;
}
function saveCal(c) {
  cal = { ...c, at: Date.now(), mode };
  try { localStorage.setItem(KEY_CAL, JSON.stringify(cal)); } catch { /* gilt dann nur bis zum Schließen */ }
}
function calTick(now, s) {
  if (!calRun.step.startsWith('run') || now < calRun.from) return;
  if (!calRun.armed) { calRun.armed = true; filter.reset(); return; }
  const need = mode === 'fine' ? 9800 : 1900;
  const done = Math.min(1, s.spanMs / need);
  if (done < $('calBar').value - 0.05) tone(VOICE.signal, 250, 180); // Bewegung: Messung beginnt neu
  $('calBar').value = done;
  if (s.spanMs < need) return;
  const m = { x: s.x, y: s.y, noise: s.noise, alpha: lastYaw };
  if (Math.max(Math.abs(m.x), Math.abs(m.y)) > 10) { chime(false); return calAbort('Abgebrochen: Handy lag nicht flach.'); }
  if (mode === 'fine' && m.noise > 0.01) return; // zu unruhig → weiter messen
  if (calRun.step === 'runRef') {
    const t = calRun.ref;
    saveCal({ x: m.x - t.x, y: m.y - t.y, ref: true });
    calAbort(`Kalibriert. Maschinenwasserwaage: links/rechts ${fmt(toMmPerM(t.x), 3)} mm/m, oben/unten ${fmt(toMmPerM(t.y), 3)} mm/m.`);
    showCal();
    chime(true);
    return;
  }
  if (calRun.step === 'run1') {
    calRun.first = m; calRun.step = 'ready2';
    $('calBar').value = 0;
    $('calNext').textContent = 'Messung 2 starten';
    $('calNext').classList.remove('hidden');
    calText('Jetzt das Handy auf der Fläche um 180° drehen und an denselben Anschlag, dieselbe Stelle legen. Dann starten.');
    chime(true);
    return;
  }
  if (isHalfTurn(calRun.first.alpha, m.alpha) === false) {
    chime(false);
    return calAbort('Abgebrochen: Handy wurde nicht um 180° gedreht. Bitte neu kalibrieren.');
  }
  const r = reversal(calRun.first, m);
  saveCal(r.offset);
  const d = mode === 'fine' ? 2 : 1;
  const tilted = Math.max(Math.abs(r.surface.x), Math.abs(r.surface.y)) > 1;
  calAbort(`Kalibriert. Fläche: links/rechts ${fmt(r.surface.x, d)}°, oben/unten ${fmt(r.surface.y, d)}°.` +
    (tilted ? ' Die Fläche ist über 1° schief – auf einer ebeneren Fläche wird die Kalibrierung genauer.' : ''));
  showCal();
  chime(true);
}

/* ===================== Ton ===================== */
// Jede Achse hat ihre eigene Stimme: Links/Rechts tief und einfach („tock“),
// Oben/Unten hell und doppelt („pi-pi“). Näher an der Waage = höher.
const VOICE = {
  x: { type: 'triangle', low: 330, high: 620, gain: 0.5, hits: 1, ms: 90 },
  y: { type: 'square', low: 1250, high: 2100, gain: 0.14, hits: 2, ms: 35 },
  signal: { type: 'sine', gain: 0.35 }
};
const voices = {
  x: { steady: null, fastRef: null, slowRef: null, last: 0, ticks: 0 },
  y: { steady: null, fastRef: null, slowRef: null, last: 0, ticks: 0 }
};
function tone(voice, freq, ms, delay = 0) {
  if (!sound || !audio || document.hidden) return;
  const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + delay;
  o.type = voice.type; o.frequency.value = freq;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(voice.gain, t + 0.005);
  g.gain.setValueAtTime(voice.gain, t + ms / 1000 - 0.01);
  g.gain.linearRampToValueAtTime(0, t + ms / 1000);
  o.connect(g).connect(audio.destination);
  o.start(t); o.stop(t + ms / 1000 + 0.02);
}
function moveSound(k, dev) {
  const v = VOICE[k];
  const near = 1 - Math.min(1, Math.max(0, Math.log10(Math.max(dev, 0.01) / 0.01) / 2.7)); // 5° … 0,01°
  for (let i = 0; i < v.hits; i++) tone(v, v.low + (v.high - v.low) * near, v.ms, i * 0.06);
}
function chime(good) { tone(VOICE.signal, good ? 880 : 300, 140); tone(VOICE.signal, good ? 1320 : 220, 220, 0.17); }

// Geräusch, sobald sich die Blase auf dieser Achse bewegt; in Toleranz Dauerton.
function axisSound(k, active, fast, err, slow, settled, ok, now) {
  const a = voices[k];
  if (active && ok && sound && !document.hidden) startSteady(k); else stopSteady(k);
  if (a.fastRef == null && err < Infinity) a.fastRef = fast;
  // Schwelle über dem Sensorrauschen, sonst piept es auch in Ruhe
  let moved = a.fastRef != null && Math.abs(fast - a.fastRef) >= Math.max(mode === 'fine' ? 0.06 : 0.15, 5 * err);
  if (moved) a.slowRef = null;
  else if (settled) {
    // Kleinste Verstellungen gehen im Rauschen unter und zeigen sich erst im Mittelwert
    a.fastRef = slow;
    if (a.slowRef == null) a.slowRef = slow;
    else if (mode === 'fine' && Math.abs(slow - a.slowRef) >= 0.02) { moved = true; a.slowRef = slow; }
  }
  if (moved && now - a.last >= 160) {
    a.fastRef = fast; a.last = now;
    if (active) { moveSound(k, Math.abs(fast)); a.ticks++; }
  }
  const el = $(k + 'Box');
  el.dataset.ton = !active || !sound ? 'aus' : a.steady ? 'dauer' : now - a.last < 400 && a.ticks ? 'bewegt' : 'still';
  el.dataset.ticks = a.ticks;
}
function startSteady(k) {
  const a = voices[k];
  if (a.steady || !audio) return;
  const o = audio.createOscillator(), g = audio.createGain();
  o.type = VOICE[k].type; o.frequency.value = VOICE[k].high;
  g.gain.value = 0;
  g.gain.linearRampToValueAtTime(VOICE[k].gain * 0.5, audio.currentTime + 0.03);
  o.connect(g).connect(audio.destination); o.start();
  a.steady = { o, g };
}
function stopSteady(k) {
  const a = voices[k];
  if (!a.steady) return;
  a.steady.g.gain.setTargetAtTime(0, audio.currentTime, 0.01);
  a.steady.o.stop(audio.currentTime + 0.08);
  a.steady = null;
}
function stopAllSteady() { stopSteady('x'); stopSteady('y'); }
$('xHear').onclick = () => { moveSound('x', 1); };
$('yHear').onclick = () => { moveSound('y', 1); };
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
