// Shared cache for the Open-Meteo requests the app makes.
// Fixed sets: cities (50 cities) and grid (240 points). Per-place sets: forecast, ensemble and climate, with lat and lon.
// No upstream URL is ever taken from the caller: only a set name and two validated numbers.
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
  grid: { url: () => `${API}?${gridQuery()}`, ttl: 1800 },
  forecast: { place: true, url: (ll) => `${API}?${ll}&hourly=${VARS}&current=${VARS}&forecast_days=7&timezone=auto`, ttl: 600 },
  ensemble: { place: true, url: (ll) => `https://ensemble-api.open-meteo.com/v1/ensemble?${ll}&hourly=${VARS}&models=gfs_seamless&forecast_days=7&timezone=auto`, ttl: 3600 },
  climate: { place: true, url: (ll) => `https://climate-api.open-meteo.com/v1/climate?${ll}&start_date=1960-01-01&end_date=2049-12-31&models=EC_Earth3P_HR&daily=temperature_2m_max,relative_humidity_2m_min`, ttl: 86400 }
};

// Two decimals is about 1 km, finer than the forecast grid, and lets nearby requests share a cache entry.
function place(q) {
  if (!/^-?\d{1,3}(\.\d{1,6})?$/.test(q.lat) || !/^-?\d{1,3}(\.\d{1,6})?$/.test(q.lon)) return null;
  const lat = Number(q.lat), lon = Number(q.lon);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return `latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}`;
}

module.exports = async function handler(req, res) {
  const set = req.query && req.query.set;
  const def = Object.prototype.hasOwnProperty.call(SETS, set) ? SETS[set] : null;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (!def) { res.setHeader('Cache-Control', 'no-store'); res.statusCode = 400; return res.end(JSON.stringify({ error: 'unknown set' })); }
  const ll = def.place ? place(req.query) : '';
  if (ll === null) { res.setHeader('Cache-Control', 'no-store'); res.statusCode = 400; return res.end(JSON.stringify({ error: 'lat and lon must be valid coordinates' })); }
  try {
    const up = await fetch(def.url(ll), { signal: AbortSignal.timeout(12000), headers: { Accept: 'application/json' } });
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
