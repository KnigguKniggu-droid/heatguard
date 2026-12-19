const test = require('node:test');
const assert = require('node:assert');
const H = require('../heat.js');
const E = require('../ensemble.js');

const mk = (members) => {
  const h = { time: ['2026-07-01T12:00', '2026-07-01T13:00'] };
  ['temperature_2m', 'relative_humidity_2m', 'surface_pressure'].forEach((v) => { h[v] = null; });
  const keys = ['', '_member01', '_member02', '_member03'];
  members.forEach((m, k) => {
    h['temperature_2m' + keys[k]] = m.t; h['relative_humidity_2m' + keys[k]] = m.rh; if (m.p) h['surface_pressure' + keys[k]] = m.p;
  });
  return h;
};

test('memberSuffixes finds control and numbered members', () => {
  assert.deepStrictEqual(E.memberSuffixes(mk([{ t: [1], rh: [1] }, { t: [1], rh: [1] }])), ['', '_member01']);
  assert.deepStrictEqual(E.memberSuffixes(null), []);
});

test('exceedance counts members at or above the limit', () => {
  const hot = { t: [40, 40], rh: [60, 60], p: [1000, 1000] }, cool = { t: [20, 20], rh: [40, 40], p: [1000, 1000] };
  const s = E.exceedance(mk([hot, hot, cool, cool]), 31, 0, 0);
  assert.strictEqual(s[0].n, 4);
  assert.strictEqual(s[0].over, 2);
  assert.strictEqual(s[0].p, 0.5);
});

test('limit is inclusive and matches Heat.wetBulb', () => {
  const tw = H.wetBulb(33, 70, 1000);
  const s = E.exceedance(mk([{ t: [33, 33], rh: [70, 70], p: [1000, 1000] }]), tw, 0, 0);
  assert.strictEqual(s[0].p, 1);
});

test('null members are skipped, not counted as zero', () => {
  const hot = { t: [40, 40], rh: [60, 60] };
  const gap = { t: [null, 40], rh: [60, null] };
  const s = E.exceedance(mk([hot, gap, gap]), 31, 100, 0);
  assert.strictEqual(s[0].n, 1);
  assert.strictEqual(s[0].p, 1);
  assert.strictEqual(s[1].n, 1);
});

test('missing surface pressure falls back to elevation pressure', () => {
  const m = { t: [34, 34], rh: [60, 60] };
  const tw = H.wetBulb(34, 60, H.pressureAt(1500));
  const s = E.exceedance(mk([m]), tw - 0.001, 1500, 0);
  assert.strictEqual(s[0].p, 1);
  const s2 = E.exceedance(mk([{ ...m, p: [null, null] }]), tw - 0.001, 1500, 0);
  assert.strictEqual(s2[0].p, 1);
});

test('warming raises the share', () => {
  const m = { t: [29, 29], rh: [70, 70], p: [1000, 1000] };
  const base = E.exceedance(mk([m]), 28, 0, 0)[0].p, warm = E.exceedance(mk([m]), 28, 0, 4)[0].p;
  assert.ok(warm >= base);
  assert.strictEqual(warm, 1);
});

test('hour with no data gives p null; empty input gives empty list', () => {
  const s = E.exceedance(mk([{ t: [null, 30], rh: [50, 50] }]), 31, 0, 0);
  assert.strictEqual(s[0].p, null);
  assert.deepStrictEqual(E.exceedance({}, 31, 0, 0), []);
});

test('peak picks the highest share, earliest on a tie, and skips past hours', () => {
  const series = [
    { time: '2026-07-01T09:00', n: 4, over: 4, p: 1 },
    { time: '2026-07-01T12:00', n: 4, over: 2, p: 0.5 },
    { time: '2026-07-01T13:00', n: 4, over: 2, p: 0.5 },
    { time: '2026-07-01T14:00', n: 0, over: 0, p: null }
  ];
  assert.strictEqual(E.peak(series, '2026-07-01T11:30').time, '2026-07-01T12:00');
  assert.strictEqual(E.peak(series).time, '2026-07-01T09:00');
  assert.strictEqual(E.peak([{ time: 'x', p: null }]), null);
});
