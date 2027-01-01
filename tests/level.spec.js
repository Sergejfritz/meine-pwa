const { test, expect } = require('@playwright/test');

// Simulierter Sensor: Flächenneigung + Gerätefehler + Rauschen, 60 Hz.
async function open(page, { step = 0, sign = 1 } = {}) {
  await page.context().grantPermissions(['accelerometer', 'gyroscope']);
  await page.clock.install();
  await page.goto('/wasserwage.html');
  await page.evaluate(({ step, sign }) => {
    const S = window.__s = { x: 0, y: 0, ox: 0.8, oy: -0.5, turned: false, alpha: 10 };
    let seed = 1;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
    const q = (v) => (step ? Math.round(v / step) * step : v);
    setInterval(() => {
      const k = S.turned ? -1 : 1, r = Math.PI / 180;
      const x = k * S.x + S.ox, y = k * S.y + S.oy, n = 0.012;
      const gx = 9.81 * Math.sin(x * r), gy = 9.81 * Math.sin(y * r), gz = Math.sqrt(9.81 ** 2 - gx ** 2 - gy ** 2);
      window.dispatchEvent(new DeviceMotionEvent('devicemotion', { accelerationIncludingGravity: {
        x: sign * q(gx + n * gauss()), y: sign * q(gy + n * gauss()), z: sign * q(gz + n * gauss()) } }));
      window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', {
        alpha: S.alpha, beta: q(y), gamma: q(-x) }));
    }, 1000 / 60);
  }, { step, sign });
  await page.click('#startBtn');
  await page.clock.runFor(5000);
}
async function calibrate(page, turn = true) {
  await page.click('#calBtn');
  await page.click('#calNext');
  await page.clock.runFor(14000);
  await expect(page.locator('#calNext')).toHaveText('Messung 2 starten');
  if (turn) await page.evaluate(() => { __s.turned = true; __s.alpha = 190; });
  await page.click('#calNext');
  await page.clock.runFor(14000);
}
const num = async (page, id) => parseFloat((await page.textContent(id)).replace('−', '-').replace(',', '.'));

for (const sign of [1, -1]) {
  test(`Umschlag-Kalibrierung trifft 0,01° (Vorzeichen ${sign})`, async ({ page }) => {
    await open(page, { sign });
    await page.evaluate(() => { __s.x = 0.13; __s.y = -0.07; });
    await calibrate(page);
    await expect(page.locator('#calResult')).toContainText('Kalibriert');
    await page.clock.runFor(11000);
    // Handy liegt gedreht → Vorzeichen in Gerätesicht umgekehrt
    expect(Math.abs(await num(page, '#xDeg') + 0.13)).toBeLessThan(0.0101);
    expect(Math.abs(await num(page, '#yDeg') - 0.07)).toBeLessThan(0.0101);
    await expect(page.locator('#xBox')).toHaveAttribute('data-ton', 'still');

    await page.evaluate(() => { __s.x = 0; __s.y = 0; });
    await page.clock.runFor(14000);
    await expect(page.locator('#status')).toHaveText('In Toleranz');
    await expect(page.locator('#xBox')).toHaveAttribute('data-ton', 'dauer');
    await expect(page.locator('#yBox')).toHaveAttribute('data-ton', 'dauer');
  });
}

test('Kalibrierung ohne 180°-Drehung wird abgelehnt', async ({ page }) => {
  await open(page);
  await calibrate(page, false);
  await expect(page.locator('#calResult')).toContainText('nicht um 180°');
  await expect(page.locator('#calInfo')).toHaveText('Noch nicht kalibriert.');
});

test('Gerundeter Sensor: Warnung, nur 0,1° Anzeige und Toleranz', async ({ page }) => {
  await open(page, { step: 0.1 });
  await expect(page.locator('#coarseWarn')).toBeVisible();
  await expect(page.locator('#tol')).toHaveValue('0.1');
  await expect(page.locator('#xDeg')).toHaveText('0,8°');
  await calibrate(page);
  await expect(page.locator('#xDeg')).toHaveText('0,0°');
});

test('Unkalibriert nie „In Toleranz“', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { __s.ox = 0; __s.oy = 0; });
  await page.clock.runFor(12000);
  await expect(page.locator('#status')).toContainText('Nicht kalibriert');
});

test('Link aus der Dokumentation öffnet die Wasserwaage', async ({ page }) => {
  await page.goto('/');
  await page.click('#levelLink');
  await expect(page.locator('h1')).toHaveText('Maschinenwasserwaage');
});

test('Bewegung klingt nur auf der bewegten Achse, Ruhe ist still', async ({ page }) => {
  await open(page);
  const ticks = (k) => page.getAttribute(`#${k}Box`, 'data-ticks').then(Number);
  await page.clock.runFor(12000);
  expect(await ticks('x')).toBe(0);
  expect(await ticks('y')).toBe(0);
  for (let i = 0; i < 10; i++) { await page.evaluate(() => { __s.x += 0.1; }); await page.clock.runFor(200); }
  expect(await ticks('x')).toBeGreaterThan(3);
  expect(await ticks('y')).toBe(0);
  await page.clock.runFor(3000);
  const x = await ticks('x');
  for (let i = 0; i < 10; i++) { await page.evaluate(() => { __s.y += 0.1; }); await page.clock.runFor(200); }
  expect(await ticks('y')).toBeGreaterThan(3);
  expect(await ticks('x')).toBe(x);
});

test('Android-App: direkte Sensorwerte ergeben 0,01°-Anzeige', async ({ page }) => {
  await page.clock.install();
  await page.goto('/wasserwage.html?native=1');
  await expect(page.locator('#backLink')).toBeHidden();
  await page.evaluate(() => {
    let i = 0;
    setInterval(() => nativeLevel(9.81 * Math.sin(0.25 * Math.PI / 180) + 0.002 * Math.sin(i++ * 1.7), 0.001, 9.8099, 0, 0.0024), 40);
  });
  await page.click('#startBtn');
  await page.clock.runFor(8000);
  await expect(page.locator('#xDeg')).toHaveText('0,25°');
  await expect(page.locator('#coarseWarn')).toBeHidden();
});

// Foto der Libelle: ziehen von Handle k um n Striche
async function dragBubble(page, divs, vertical) {
  const b = await page.locator('#refStage').boundingBox();
  const len = vertical ? b.height : b.width, px = (divs * 0.42 / 17) * len;
  for (const t of [0.29, 0.71]) {
    const at = (u) => (vertical ? [b.x + b.width * 0.875, b.y + u] : [b.x + u, b.y + b.height * 0.875]);
    await page.mouse.move(...at(t * len)); await page.mouse.down();
    await page.mouse.move(...at(t * len + px), { steps: 3 }); await page.mouse.up();
  }
}

test('Kalibrierung mit Maschinenwasserwaage: Foto X + Y, dann Handy-Messung', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { __s.x = 0.005; __s.y = -0.003; });
  await page.click('#refBtn');
  const png = { name: 'f.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') };
  await page.setInputFiles('#refFile', png);
  await expect(page.locator('#refSvg [data-k=bubA]')).toBeVisible();
  await page.click('#refOk');
  await expect(page.locator('#refMsg')).toContainText('blauen Linien'); // unberührt zählt nicht
  await dragBubble(page, 4, false); // rechts hoch
  expect(Math.abs(parseFloat((await page.inputValue('#refVal')).replace(',', '.')) - 4)).toBeLessThan(0.25);
  await page.click('#refOk');
  await expect(page.locator('#refTitle')).toContainText('Oben / Unten');
  await page.setInputFiles('#refFile', png);
  await expect(page.locator('#refSvg [data-k=bubA]')).toBeVisible();
  await dragBubble(page, 3, true); // Blase nach unten → unten hoch → negativ
  expect(Math.abs(parseFloat((await page.inputValue('#refVal')).replace(',', '.')) + 3)).toBeLessThan(0.25);
  await page.click('#refOk');
  await page.click('#calNext');
  await page.clock.runFor(14000);
  await expect(page.locator('#calInfo')).toContainText('Maschinenwasserwaage');
  const cal = await page.evaluate(() => JSON.parse(localStorage.getItem('techdoku_level_cal')));
  expect(Math.abs(cal.x - 0.8)).toBeLessThan(0.01);
  expect(Math.abs(cal.y + 0.5)).toBeLessThan(0.01);
});

test('Kalibrierung: Blase auf dem Display nachstellen (X rechts, Y oben)', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { __s.x = 0.0034; __s.y = 0.0023; });
  await page.click('#refBtn');
  const drag = async (divs, vertical) => {
    const b = await page.locator('#refStage').boundingBox();
    const px = divs * 0.42 / 17 * (vertical ? b.height : b.width), cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    await page.mouse.move(cx, cy); await page.mouse.down();
    await page.mouse.move(cx + (vertical ? 0 : px), cy + (vertical ? px : 0), { steps: 4 }); await page.mouse.up();
  };
  await drag(3, false);
  await expect(page.locator('#refVal')).toHaveValue('3,0');
  await page.click('#refOk');
  await expect(page.locator('#refVal')).toHaveValue('0,0');
  await drag(-2, true); // nach oben
  await expect(page.locator('#refVal')).toHaveValue('2,0');
  await page.click('#refOk');
  await page.click('#calNext');
  await page.clock.runFor(14000);
  await expect(page.locator('#calResult')).toContainText('links/rechts 0,060 mm/m, oben/unten 0,040 mm/m');
  await page.clock.runFor(11000);
  expect(Math.abs(await num(page, '#xDeg'))).toBeLessThan(0.0101);
});

test('Maschinenwasserwaage: Blase außerhalb der Skala wird abgelehnt', async ({ page }) => {
  await open(page);
  await page.click('#refBtn');
  await page.fill('#refVal', '9');
  await page.click('#refOk');
  await expect(page.locator('#refMsg')).toContainText('außerhalb der Skala');
  await page.click('#refCancel');
  await expect(page.locator('#refView')).toBeHidden();
});

test('Zwei Libellen: Blase geht zur hohen Seite, Teilung schaltet um', async ({ page }) => {
  await page.clock.install();
  await page.goto('/wasserwage.html?native=1');
  await page.evaluate(() => {
    localStorage.setItem('techdoku_level_cal', JSON.stringify({ x: 0.8, y: -0.5, at: 1, mode: 'fine' }));
    window.__t = { x: 0.3, y: 0.2 };
    const s = (d) => 9.81 * Math.sin(d * Math.PI / 180); let i = 0;
    setInterval(() => nativeLevel(s(__t.x + 0.8) + 0.001 * Math.sin(i++ * 1.7), s(__t.y - 0.5), 9.8091, 0, 0.0024), 40);
  });
  await page.click('#startBtn');
  await page.clock.runFor(8000);
  const divs = (k) => page.getAttribute(`#${k}Vial .bubble`, 'data-divs').then(Number);
  await expect(page.locator('#scale')).toContainText('= 0,1°');
  expect(await divs('x')).toBeCloseTo(3, 0); // rechts
  expect(await divs('y')).toBeCloseTo(-2, 0); // oben
  await page.evaluate(() => { __t.x = -0.04; __t.y = -0.02; });
  await page.clock.runFor(12000);
  await expect(page.locator('#scale')).toContainText('= 0,01°');
  expect(await divs('x')).toBeCloseTo(-4, 0);
  expect(await divs('y')).toBeCloseTo(2, 0);
});
