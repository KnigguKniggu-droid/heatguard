// Serves the two fixed Open-Meteo requests the app makes (50 cities, 240-point grid).
// Only ?set=cities|grid is accepted. No upstream URL is ever taken from the caller.
const CITIES = require('../cities.js');

const API = 'https://api.open-meteo.com/v1/forecast';
const VARS = 'temperature_2m,relative_humidity_2m,surface_pressure';

function gridQuery() {
  const GLON = 24, GLAT = 10, GN = 70, GS = -50, dy = (GN - GS) / (GLAT - 1), lats = [], lons = [];
  for (let j = 0; j < GLAT; j++) for (let i = 0; i < GLON; i++) { lats.push(+(GN - j * dy).toFixed(2)); lons.push(-180 + i * 15); }
  return `latitude=${lats.join(',')}&longitude=${lons.join(',')}&current=${VARS}`;
}

const SETS = {
  cities: { url: () => `${API}?latitude=${CITIES.map((c) => c[2]).join(',')}&longitude=${CITIES.map((c) => c[3]).join(',')}&current=${VARS}&timezone=auto`, ttl: 600 },
  grid: { url: () => `${API}?${gridQuery()}`, ttl: 1800 }
};

module.exports = async function handler(req, res) {
  const set = req.query && req.query.set;
  const def = Object.prototype.hasOwnProperty.call(SETS, set) ? SETS[set] : null;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (!def) { res.setHeader('Cache-Control', 'no-store'); res.statusCode = 400; return res.end(JSON.stringify({ error: 'set must be cities or grid' })); }
  try {
    const up = await fetch(def.url(), { signal: AbortSignal.timeout(12000), headers: { Accept: 'application/json' } });
    const body = await up.text();
    JSON.parse(body); // reject non-JSON upstream bodies
    if (!up.ok) { res.setHeader('Cache-Control', 'no-store'); res.statusCode = up.status === 429 ? 429 : 502; return res.end(body); }
    res.setHeader('Cache-Control', `public, s-maxage=${def.ttl}, stale-while-revalidate=3600`);
    res.statusCode = 200;
    return res.end(body);
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = 504;
    return res.end(JSON.stringify({ error: 'upstream failed' }));
  }
};
