const test = require('node:test');
const assert = require('node:assert');
const handler = require('../api/world.js');
async function call(query, status = 200, body = '{"ok":1}') {
  const real = global.fetch, seen = [], h = {}, out = {};
  global.fetch = async (u) => { seen.push(u); return { ok: status === 200, status, text: async () => body }; };
  const res = { setHeader: (k, v) => { h[k] = v; }, end: (b) => { out.body = b; } };
  try { await handler({ query }, res); } finally { global.fetch = real; }
  return { code: res.statusCode, cache: h['Cache-Control'], seen, body: out.body };
}
test('fixed and per-place sets reach only Open-Meteo and are cached', async () => {
  for (const q of [{ set: 'cities' }, { set: 'grid' }, ...['forecast', 'ensemble', 'climate'].map((set) => ({ set, lat: '1.29', lon: '103.85' }))]) {
    const r = await call(q);
    assert.equal(r.code, 200);
    assert.match(new URL(r.seen[0]).hostname, /\.open-meteo\.com$/);
    assert.match(r.cache, /s-maxage/);
  }
});
test('bad input is rejected before any upstream request', async () => {
  for (const q of [{}, { set: 'bogus' }, { set: 'constructor' }, { set: 'forecast' }, { set: 'forecast', lat: '91', lon: '0' }, { set: 'forecast', lat: '1&x=2', lon: '0' }, { set: 'forecast', lat: ['1', '2'], lon: '0' }]) {
    const r = await call(q);
    assert.equal(r.code, 400, JSON.stringify(q));
    assert.equal(r.seen.length, 0);
  }
});
test('upstream errors are never cached', async () => {
  for (const [s, want] of [[429, 429], [500, 502]]) { const r = await call({ set: 'grid' }, s); assert.equal(r.code, want); assert.equal(r.cache, 'no-store'); }
  const bad = await call({ set: 'grid' }, 200, '<html>'); assert.equal(bad.code, 504); assert.equal(bad.cache, 'no-store');
});
