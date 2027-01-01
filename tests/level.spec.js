const { test, expect } = require('@playwright/test');

// Simulierter Sensor: Flächenneigung + Gerätefehler + Rauschen, 60 Hz.
async function open(page, { step = 0, sign = 1 } = {}) {
  await page.context().grantPermissions(['accelerometer', 'gyroscope']);
  await page.clock.install();
  await page.goto('/wasserwage.html');
  await page.evaluate(({ step, sign }) => {
    const S = window.__s = { x: 0, y: 0, ox: 0.8, oy: -0.5 };
    let seed = 1;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
    const q = (v) => (step ? Math.round(v / step) * step : v);
    setInterval(() => {
      const r = Math.PI / 180;
      const x = S.x + S.ox, y = S.y + S.oy, n = 0.012;
      const gx = 9.81 * Math.sin(x * r), gy = 9.81 * Math.sin(y * r), gz = Math.sqrt(9.81 ** 2 - gx ** 2 - gy ** 2);
      window.dispatchEvent(new DeviceMotionEvent('devicemotion', { accelerationIncludingGravity: {
        x: sign * q(gx + n * gauss()), y: sign * q(gy + n * gauss()), z: sign * q(gz + n * gauss()) } }));
      window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', {
        alpha: 0, beta: q(y), gamma: q(-x) }));
    }, 1000 / 60);
  }, { step, sign });
  await page.click('#startBtn');
  await page.clock.runFor(5000);
}
async function calibrate(page) { // 0-Platte
  await page.click('#calBtn');
  await page.clock.runFor(14500);
}
const num = async (page, id) => parseFloat((await page.textContent(id)).replace('−', '-').replace(',', '.'));

for (const sign of [1, -1]) {
  test(`0-Platte: danach stimmt die Anzeige auf 0,01° (Vorzeichen ${sign})`, async ({ page }) => {
    await open(page, { sign });
    await calibrate(page);
    await expect(page.locator('#calResult')).toContainText('auf 0');
    await page.clock.runFor(11000);
    await expect(page.locator('#status')).toHaveText('In Toleranz');
    await expect(page.locator('#xBox')).toHaveAttribute('data-hz', '2400');
    await expect(page.locator('#yBox')).toHaveAttribute('data-hz', '2400');

    await page.evaluate(() => { __s.x = 0.13; }); // nur X schief → X tiefer, Y bleibt oben
    await page.clock.runFor(14000);
    expect(Math.abs(await num(page, '#xDeg') - 0.13)).toBeLessThan(0.0101);
    expect(Number(await page.getAttribute('#xBox', 'data-hz'))).toBeLessThan(1200);
    await expect(page.locator('#yBox')).toHaveAttribute('data-hz', '2400');
  });
}

test('Kalibrierung: Bewegung startet die Messung neu', async ({ page }) => {
  await open(page);
  await page.click('#calBtn');
  await page.clock.runFor(9000);
  await page.evaluate(() => { __s.x = 0.5; });
  await page.clock.runFor(5000);
  await expect(page.locator('#calPanel')).toBeVisible();
  await page.clock.runFor(7000);
  await expect(page.locator('#calPanel')).toBeHidden();
  const cal = await page.evaluate(() => JSON.parse(localStorage.getItem('techdoku_level_cal')));
  expect(Math.abs(cal.x - 1.3)).toBeLessThan(0.01);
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

test('Ton läuft dauernd im Wechsel X – Y und wird zur Mitte hin höher', async ({ page }) => {
  await open(page);
  const get = (k, a) => page.getAttribute(`#${k}Box`, `data-${a}`).then(Number);
  await page.evaluate(() => { __s.ox = 0; __s.oy = 0; __s.y = 1; });
  let last = 0;
  for (const deg of [4, 2, 1, 0.3, 0.1, 0.03]) {
    await page.evaluate((d) => { __s.x = -d; }, deg);
    await page.clock.runFor(6000);
    const hz = await get('x', 'hz');
    expect(hz).toBeGreaterThan(last * 1.1);
    last = hz;
  }
  const [x, y] = [await get('x', 'count'), await get('y', 'count')];
  await page.clock.runFor(8000); // in Ruhe klingt es weiter, beide gleich oft
  const [dx, dy] = [await get('x', 'count') - x, await get('y', 'count') - y];
  expect(dx).toBeGreaterThan(3);
  expect(Math.abs(dx - dy)).toBeLessThan(2);
});

test('Android-App: direkte Sensorwerte ergeben 0,01°-Anzeige', async ({ page }) => {
  await page.clock.install();
  await page.goto('/wasserwage.html?native=1');
  await expect(page.locator('#backLink')).toBeHidden();
  await page.evaluate(() => {
    let i = 0;
    setInterval(() => nativeLevel(9.81 * Math.sin(0.25 * Math.PI / 180) + 0.002 * Math.sin(i++ * 1.7), 0.001, 9.8099, 0.0024), 40);
  });
  await page.click('#startBtn');
  await page.clock.runFor(8000);
  await expect(page.locator('#xDeg')).toHaveText('0,25°');
  await expect(page.locator('#coarseWarn')).toBeHidden();
});

test('Zwei Libellen: Blase geht zur hohen Seite, Teilung schaltet um', async ({ page }) => {
  await page.clock.install();
  await page.goto('/wasserwage.html?native=1');
  await page.evaluate(() => {
    localStorage.setItem('techdoku_level_cal', JSON.stringify({ x: 0.8, y: -0.5, at: 1, mode: 'fine' }));
    window.__t = { x: 0.3, y: 0.2 };
    const s = (d) => 9.81 * Math.sin(d * Math.PI / 180); let i = 0;
    setInterval(() => nativeLevel(s(__t.x + 0.8) + 0.001 * Math.sin(i++ * 1.7), s(__t.y - 0.5), 9.8091, 0.0024), 40);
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
