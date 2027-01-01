// Referenz-Kalibrierung mit echter Maschinenwasserwaage (RÖCKLE, 0,02 mm/m) in X
// und Y: Blase auf dem Display nachstellen – oder per Foto-Schablone ablesen.
import { REF, bubbleShift } from './level.js';
import { DOTS, vialSvg, upright } from './vial.js';

const $ = (id) => document.getElementById(id);
const START = { ...DOTS, bubA: DOTS.dotA, bubB: DOTS.dotB }; // Lage entlang der Libelle, 0…1
let axis = 'x', shift = 0, camOn = false, marks = null, stream = null, result = null, onDone = null, drag = null;

export function openRef(done) {
  onDone = done; result = {};
  $('refView').classList.remove('hidden');
  show('x');
}
function close() {
  stopCamera();
  $('refView').classList.add('hidden');
}
function show(k) {
  axis = k;
  $('refTitle').textContent = k === 'x' ? '1 von 2: Links / Rechts' : '2 von 2: Oben / Unten';
  $('refStage').classList.toggle('vertical', k === 'y');
  $('refSign').textContent = k === 'x' ? 'Plus = Blase rechts, Minus = links' : 'Plus = Blase oben, Minus = unten';
  handSet();
}
const write = (v) => { $('refVal').value = (Math.round(v * 10) / 10 || 0).toFixed(1).replace('.', ','); };
const sign = () => (axis === 'y' ? -1 : 1); // oben = plus, t läuft aber nach unten

// Standard: gezeichnete Libelle, Blase mit dem Finger nachstellen
function handSet(msg) {
  stopCamera();
  camOn = false; marks = null; shift = 0;
  write(0);
  $('refImg').classList.add('hidden');
  $('refStage').classList.add('hand');
  $('refShoot').textContent = 'Mit Foto ablesen';
  $('refShoot').disabled = false;
  $('refMsg').textContent = msg || (axis === 'x'
    ? 'Wasserwaage quer auf die Fläche legen. Wenn die Blase steht, hier die Blase genauso hinschieben.'
    : 'Wasserwaage an derselben Stelle um 90° drehen. Wenn die Blase steht, hier die Blase genauso hinschieben.');
  draw();
}
$('refVal').oninput = () => {
  if (camOn || marks) return;
  const v = Number($('refVal').value.trim().replace(',', '.').replace('−', '-'));
  if (Number.isFinite(v)) { shift = Math.max(-REF.max, Math.min(REF.max, v)) * sign(); draw(); }
};

/* ===================== Kamera ===================== */
async function camera() {
  camOn = true; marks = null; $('refVal').value = '';
  $('refStage').classList.remove('hand'); draw();
  $('refImg').classList.add('hidden');
  $('refShoot').textContent = 'Foto aufnehmen';
  $('refMsg').textContent = axis === 'x'
    ? 'Handy gerade von oben über die quer liegende Wasserwaage halten. Rote Punktstriche auf die Schablone bringen.'
    : 'Handy genauso halten wie bei Links / Rechts. Rote Punktstriche auf die Schablone bringen.';
  stopCamera();
  const want = axis;
  try {
    const s = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }
    });
    if ($('refView').classList.contains('hidden') || want !== axis || !camOn || marks || stream) { s.getTracks().forEach((t) => t.stop()); return; }
    stream = s;
    $('refVideo').srcObject = s;
    await $('refVideo').play();
    $('refShoot').disabled = false;
  } catch {
    if (camOn && !marks && want === axis) handSet('Kamera nicht verfügbar. Blase hier mit dem Finger hinschieben oder ein Foto aus der Galerie wählen.');
  }
}
function stopCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  $('refVideo').srcObject = null;
  $('refShoot').disabled = true;
}
// Gleicher Ausschnitt wie auf dem Display, damit die Schablone deckungsgleich bleibt
function freeze(src, w, h) {
  const c = $('refImg'), box = $('refStage').getBoundingClientRect();
  c.width = 1200; c.height = Math.round(1200 * box.height / box.width);
  const k = Math.max(c.width / w, c.height / h);
  c.getContext('2d').drawImage(src, (c.width - w * k) / 2, (c.height - h * k) / 2, w * k, h * k);
  c.classList.remove('hidden');
  stopCamera();
  $('refVal').value = '';
  $('refStage').classList.remove('hand');
  marks = { ...START };
  $('refShoot').textContent = 'Foto wiederholen';
  $('refShoot').disabled = false;
  $('refMsg').textContent = 'Rote Linien auf die zwei Striche mit Punkt schieben, blaue Linien auf die beiden Enden der Blase.';
  draw();
}
$('refShoot').onclick = () => {
  if (marks || !camOn) return camera();
  const v = $('refVideo');
  if (v.videoWidth) freeze(v, v.videoWidth, v.videoHeight);
};
$('refFile').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const img = new Image(), url = URL.createObjectURL(f);
  img.src = url;
  try { await img.decode(); freeze(img, img.naturalWidth, img.naturalHeight); }
  catch { $('refMsg').textContent = 'Dieses Bild lässt sich nicht öffnen.'; }
  URL.revokeObjectURL(url);
};

/* ===================== Schablone + Markierungen ===================== */
// In y-Richtung wird dieselbe Zeichnung gedreht: t = 0 ist dann oben.
function draw() {
  const m = marks || START, W = 1000, H = 560;
  const line = (t, a, b, cls) => `<line class="${cls}" x1="${t * W}" x2="${t * W}" y1="${a}" y2="${b}"/>`;
  let s = vialSvg(m, !marks && !camOn ? shift : null);
  if (marks) {
    for (const k of ['dotA', 'dotB']) s += line(m[k], 70, 345, 'm-dot') + `<circle class="h-dot" data-k="${k}" cx="${m[k] * W}" cy="70" r="38"/>`;
    for (const k of ['bubA', 'bubB']) s += line(m[k], 215, 490, 'm-bub') + `<circle class="h-bub" data-k="${k}" cx="${m[k] * W}" cy="490" r="38"/>`;
  }
  const v = axis === 'y';
  $('refSvg').setAttribute('viewBox', v ? `0 0 ${H} ${W}` : `0 0 ${W} ${H}`);
  $('refSvg').innerHTML = v ? upright(s) : s;
}
function pos(e) {
  const r = $('refStage').getBoundingClientRect();
  const u = (e.clientX - r.left) / r.width, v = (e.clientY - r.top) / r.height;
  return axis === 'x' ? { t: u, c: v } : { t: v, c: u };
}
$('refStage').onpointerdown = (e) => {
  $('refStage').setPointerCapture(e.pointerId);
  e.preventDefault();
  if (!marks) { if (!camOn) drag = { from: pos(e).t, shift }; return; }
  const p = pos(e), pair = p.c < 0.5 ? ['dotA', 'dotB'] : ['bubA', 'bubB'];
  const k = Math.abs(p.t - marks[pair[0]]) <= Math.abs(p.t - marks[pair[1]]) ? pair[0] : pair[1];
  drag = { k, d: marks[k] - p.t };
};
$('refStage').onpointermove = (e) => {
  if (!drag) return;
  if (!drag.k) { // halbe Striche – genauer lässt sich die Libelle kaum ablesen
    const n = drag.shift + (pos(e).t - drag.from) / ((START.dotB - START.dotA) / REF.span);
    shift = Math.max(-REF.max, Math.min(REF.max, Math.round(n * 2) / 2));
    write(shift * sign());
    draw();
    return;
  }
  let t = Math.min(0.99, Math.max(0.01, pos(e).t + drag.d));
  const other = { dotA: 'dotB', dotB: 'dotA', bubA: 'bubB', bubB: 'bubA' }[drag.k];
  t = drag.k.endsWith('A') ? Math.min(t, marks[other] - 0.1) : Math.max(t, marks[other] + 0.1);
  marks[drag.k] = t;
  write(bubbleShift(marks) * sign());
  draw();
};
$('refStage').onpointerup = $('refStage').onpointercancel = () => { drag = null; };

/* ===================== Übernehmen ===================== */
$('refOk').onclick = () => {
  const raw = $('refVal').value.trim().replace(',', '.').replace('−', '-');
  const v = raw === '' ? NaN : Number(raw);
  if (!Number.isFinite(v)) {
    $('refMsg').textContent = marks ? 'Bitte zuerst die blauen Linien auf die Blasenenden schieben.' : 'Bitte zuerst das Foto machen oder den Wert eintippen.';
    return;
  }
  if (Math.abs(v) > REF.max) {
    $('refMsg').textContent = `Die Blase steht außerhalb der Skala (höchstens ${REF.max} Striche). Fläche zuerst besser ausrichten.`;
    return;
  }
  result[axis] = v;
  if (axis === 'x') return show('y');
  close();
  onDone(result);
};
$('refCancel').onclick = close;
document.addEventListener('visibilitychange', () => {
  if ($('refView').classList.contains('hidden') || marks || !camOn) return;
  if (document.hidden) stopCamera(); else camera();
});
