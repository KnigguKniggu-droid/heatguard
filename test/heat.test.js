const test = require('node:test');
const assert = require('node:assert');
const H = require('../heat.js');
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b} (tolerance ${tol})`);

test('Stull formula reproduces the 2011 worked example', () => near(H.wetBulbStull(20, 50), 13.7, 0.05));
test('psychrometric solver agrees with Stull within 1 C from 20 to 50 C', () => {
  for (let t = 20; t <= 50; t += 2) for (let rh = 10; rh <= 99; rh += 5) near(H.wetBulb(t, rh), H.wetBulbStull(t, rh), 1);
});
test('dew point <= wet-bulb <= air temperature', () => {
  for (let t = 0; t <= 50; t += 5) for (let rh = 5; rh <= 100; rh += 5) {
    const w = H.wetBulb(t, rh);
    assert.ok(w <= t + 0.01 && w >= H.dewPoint(t, rh) - 0.01);
  }
});
test('saturated air has wet-bulb equal to air temperature', () => near(H.wetBulb(30, 100), 30, 0.01));
test('NWS heat index chart: 90 F at 70% is 106 F', () => near(H.heatIndex((90 - 32) / 1.8, 70) * 1.8 + 32, 106, 1));
test('lower pressure lowers wet-bulb in dry air', () => assert.ok(H.wetBulb(30, 20, 750) < H.wetBulb(30, 20, 1013.25)));
test('risk bands change at the published limits', () => {
  assert.equal(H.band(30.9).key, 'severe');
  assert.equal(H.band(31).key, 'extreme');
  assert.equal(H.band(35).key, 'lethal');
});
test('daily picks the peak hour and the coolest daylight window', () => {
  const hours = Array.from({ length: 24 }, (_, i) => ({ time: `2026-07-01T${String(i).padStart(2, '0')}:00`, tw: i < 6 ? 5 : 20 + i / 10 }));
  const [d] = H.daily(hours);
  assert.equal(d.peak.time.slice(11, 13), '23');
  assert.equal(d.best.start.slice(11, 13), '06');
});
