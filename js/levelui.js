// Wasserwage – Sensoren, Anzeige, Ton, Kalibrierung.
import { Settings } from './store.js';
import { tiltFromGravity, tiltFromOrientation, isCoarse, reversal, isHalfTurn, toMmPerM, LevelFilter } from './level.js';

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
let sound = true, audio = null, steady = null, beepTimer = 0;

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
  if (!sound) stopSteady();
}
showSound();

/* ===================== Start + Sensoren ===================== */
$('startBtn').onclick = async () => {
  // Ton und Sensor-Freigabe müssen direkt aus dem Antippen heraus starten (iOS)
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    audio.resume();
  } catch { /* ohne Ton weiter */ }
  if (!window.isSecureContext || !('DeviceMotionEvent' in window)) return fail('Dieser Browser gibt den Neigungssensor nicht frei.');
  try {
    const asks = [window.DeviceMotionEvent, window.DeviceOrientationEvent]
      .filter((E) => E && typeof E.requestPermission === 'function')
      .map((E) => E.requestPermission());
    if ((await Promise.all(asks)).some((r) => r !== 'granted')) throw new Error('denied');
  } catch {
    return fail('Sensor nicht freigegeben. Nochmal starten und „Erlauben“ antippen. Kommt keine Abfrage: App schließen und neu öffnen.');
  }
  startedAt = performance.now();
  window.addEventListener('devicemotion', onMotion);
  window.addEventListener('deviceorientation', onOrientation);
  $('startCard').classList.add('hidden');
  $('levelView').classList.remove('hidden');
  setInterval(tick, 100);
  beepLoop();
  keepAwake();
};
function fail(msg) { $('startError').textContent = msg; $('startError').classList.remove('hidden'); }

function onMotion(e) {
  const a = e.accelerationIncludingGravity;
  if (!a || a.x == null || a.y == null || a.z == null) return;
  const t = tiltFromGravity(a.x, a.y, a.z);
  if (!t) return;
  lastMotion = t;
  if (!mode) {
    probe.push(a.x, a.y, a.z);
    if (probe.length >= 90) setMode(isCoarse(probe) ? 'coarse' : 'fine');
  } else if (mode === 'fine') {
    lastEvent = performance.now();
    filter.push(lastEvent, t.x, t.y);
  }
}
function onOrientation(e) {
  if (e.beta == null || e.gamma == null) return;
  lastOri = { ...tiltFromOrientation(e.beta, e.gamma), alpha: e.alpha };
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
    filter.reset(); live = null;
    status('Sensor liefert keine Werte.', 'bad');
    if (calRun) calAbort('Sensor ausgefallen – bitte neu starten.');
    return;
  }
  const s = filter.stats();
  if (!s) return;
  if (calRun) { live = null; calTick(now, s); return; }

  const x = s.x - (cal ? cal.x : 0), y = s.y - (cal ? cal.y : 0);
  const settled = mode === 'coarse' ? s.spanMs >= 1000 : s.spanMs >= 3000 && s.noise <= 0.01;
  const axis = $('axis').value;
  const dev = axis === 'x' ? Math.abs(x) : axis === 'y' ? Math.abs(y) : Math.max(Math.abs(x), Math.abs(y));
  const steep = Math.max(Math.abs(s.x), Math.abs(s.y)) > 10;
  // Gleiche Rundung wie die Anzeige, damit „0,01“ bei Toleranz 0,01 auch gilt
  const shown = Number(dev.toFixed(mode === 'fine' ? 2 : 1));
  live = { dev, ok: !!cal && settled && !steep && shown <= Number($('tol').value) };

  const d = mode === 'fine' ? 2 : 1, dm = mode === 'fine' ? 1 : 0;
  for (const [k, v, hi, lo] of [['x', x, 'rechts hoch', 'links hoch'], ['y', y, 'oben hoch', 'unten hoch']]) {
    $(k + 'Deg').textContent = fmt(v, d) + '°';
    $(k + 'Mm').textContent = fmt(toMmPerM(v), dm) + ' mm/m';
    $(k + 'Dir').textContent = Number(v.toFixed(d)) === 0 ? 'eben' : v > 0 ? hi : lo;
  }
  // Blase wandert zur hohen Seite; Wurzel-Skala zeigt auch Hundertstel sichtbar
  const mag = Math.hypot(x, y), r = 42 * Math.min(1, (mag / 5) ** 0.4);
  $('bubble').style.transform = `translate(-50%, -50%) translate(${mag ? (x / mag) * r : 0}cqw, ${mag ? (-y / mag) * r : 0}cqw)`;
  $('vial').classList.toggle('ok', live.ok);

  if (steep) status('Handy flach mit dem Display nach oben auflegen.', 'bad');
  else if (!settled) status('Messe … Handy nicht berühren.', '');
  else if (!cal) status('Nicht kalibriert – Werte enthalten den Gerätefehler.', 'bad');
  else status(live.ok ? 'In Toleranz' : 'Außer Toleranz', live.ok ? 'ok' : '');
  $('noise').textContent = mode === 'coarse' ? 'Auflösung 0,1°'
    : Number.isFinite(s.noise) ? `Messrauschen ± ${fmt(s.noise, 3)}°` : 'Messrauschen …';
}
function status(t, cls) {
  const el = $('status');
  if (el.textContent !== t) el.textContent = t;
  el.className = 'lv-status ' + cls;
}

/* ===================== Kalibrierung (Umschlag 180°) ===================== */
function showCal() {
  $('calInfo').textContent = cal
    ? 'Kalibriert am ' + new Date(cal.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })
    : 'Noch nicht kalibriert.';
}
const calText = (t) => { $('calText').textContent = t; };
$('calBtn').onclick = () => {
  calRun = { step: 'ready1' };
  stopSteady();
  $('calPanel').classList.remove('hidden');
  $('calBtn').classList.add('hidden');
  $('calNext').classList.remove('hidden');
  $('calNext').textContent = 'Messung 1 starten';
  $('calBar').value = 0;
  calText('Handy flach auf eine saubere, stabile Fläche legen und an einen Anschlag schieben. Dann starten und loslassen.');
  status('Kalibrierung', '');
};
$('calNext').onclick = () => {
  calRun.step = calRun.step === 'ready1' ? 'run1' : 'run2';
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
  $('calBtn').classList.remove('hidden');
  $('calResult').textContent = msg;
}
function calTick(now, s) {
  if (!calRun.step.startsWith('run') || now < calRun.from) return;
  if (!calRun.armed) { calRun.armed = true; filter.reset(); return; }
  const need = mode === 'fine' ? 9800 : 1900;
  $('calBar').value = Math.min(1, s.spanMs / need); // Bewegung setzt den Filter zurück
  if (s.spanMs < need) return;
  const m = { x: s.x, y: s.y, noise: s.noise, alpha: lastOri ? lastOri.alpha : null };
  if (Math.max(Math.abs(m.x), Math.abs(m.y)) > 10) { chime(false); return calAbort('Abgebrochen: Handy lag nicht flach.'); }
  if (mode === 'fine' && m.noise > 0.01) return; // zu unruhig → weiter messen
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
  cal = { ...r.offset, at: Date.now(), mode };
  try { localStorage.setItem(KEY_CAL, JSON.stringify(cal)); } catch { /* gilt dann nur bis zum Schließen */ }
  const d = mode === 'fine' ? 2 : 1;
  const tilted = Math.max(Math.abs(r.surface.x), Math.abs(r.surface.y)) > 1;
  calAbort(`Kalibriert. Fläche: links/rechts ${fmt(r.surface.x, d)}°, oben/unten ${fmt(r.surface.y, d)}°.` +
    (tilted ? ' Die Fläche ist über 1° schief – auf einer ebeneren Fläche wird die Kalibrierung genauer.' : ''));
  showCal();
  chime(true);
}

/* ===================== Ton ===================== */
function tone(freq, ms, delay = 0) {
  if (!sound || !audio) return;
  const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + delay;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.35, t + 0.008);
  g.gain.setValueAtTime(0.35, t + ms / 1000 - 0.015);
  g.gain.linearRampToValueAtTime(0, t + ms / 1000);
  o.connect(g).connect(audio.destination);
  o.start(t); o.stop(t + ms / 1000 + 0.02);
}
function chime(good) { tone(good ? 880 : 300, 140); tone(good ? 1320 : 220, 220, 0.17); }
function startSteady() {
  if (steady || !audio) return;
  const o = audio.createOscillator(), g = audio.createGain();
  o.frequency.value = 1200; g.gain.value = 0;
  g.gain.linearRampToValueAtTime(0.25, audio.currentTime + 0.03);
  o.connect(g).connect(audio.destination); o.start();
  steady = { o, g };
}
function stopSteady() {
  if (!steady) return;
  steady.g.gain.setTargetAtTime(0, audio.currentTime, 0.01);
  steady.o.stop(audio.currentTime + 0.08);
  steady = null;
}
// Je näher an der Waage, desto schneller und höher; in Toleranz Dauerton.
function beepLoop() {
  clearTimeout(beepTimer);
  let wait = 150;
  if (live && live.ok && sound && !document.hidden) startSteady();
  else {
    stopSteady();
    if (live && !document.hidden) {
      const n = Math.min(1, Math.max(0, Math.log10(Math.max(live.dev, 0.01) / 0.01) / 2.7)); // 0,01°…5°
      tone(1000 - 600 * n, 70);
      wait = 140 + 860 * n;
    }
  }
  $('levelView').dataset.tone = !sound ? 'aus' : steady ? 'dauer' : live ? 'piep' : 'still';
  beepTimer = setTimeout(beepLoop, wait);
}

/* ===================== Display anlassen ===================== */
async function keepAwake() {
  try { await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
}
document.addEventListener('visibilitychange', () => {
  if (!startedAt) return;
  if (document.hidden) { stopSteady(); return; }
  filter.reset(); lastEvent = performance.now();
  audio?.resume(); keepAwake();
});
