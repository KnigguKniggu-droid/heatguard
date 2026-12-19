const test = require('node:test'), assert = require('node:assert');
const H = require('../heat.js'), { decades } = require('../climate.js'), CITIES = require('../cities.js'), saved = require('../climate.json');

test('decades counts high-risk and severe days per year', () => {
  const hot = { t: 40, r: 60 }, cool = { t: 20, r: 50 };
  const d = { time: ['1960-01-01', '1960-01-02', '1961-01-01', '1970-01-01'], temperature_2m_max: [hot.t, cool.t, cool.t, null], relative_humidity_2m_min: [hot.r, cool.r, cool.r, 50] };
  const out = decades(d, H);
  assert.equal(out.length, 1);
  assert.equal(out[0].hi, 0.5);
  assert.equal(out[0].sev, 0.5);
  assert.equal(out[0].max, H.wetBulb(hot.t, hot.r));
});

test('saved projections use listed cities and cover nine decades', () => {
  const keys = new Set(CITIES.map((c) => `${c[2].toFixed(2)},${c[3].toFixed(2)}`));
  for (const [k, v] of Object.entries(saved)) {
    assert.ok(keys.has(k), k);
    assert.equal(v.length, 9);
    for (const x of v) assert.ok(x.sev <= x.hi && x.hi <= 366 && x.max < 45);
  }
});
