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
