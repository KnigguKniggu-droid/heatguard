{
const H = window.Heat;
const $ = (id) => document.getElementById(id);
const API = 'https://api.open-meteo.com/v1/forecast';
const GEO = 'https://geocoding-api.open-meteo.com/v1/search';
const REV = 'https://api.bigdatacloud.net/data/reverse-geocode-client';
const AQ = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const CLIM = 'https://climate-api.open-meteo.com/v1/climate';
const VARS = 'temperature_2m,relative_humidity_2m,surface_pressure';
const BAND = { low: '#37a1b8', moderate: '#f0e07f', high: '#f39762', severe: '#f2594f', extreme: '#a31b41', lethal: '#4e1239' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f1 = (x) => x.toFixed(1);
const hhmm = (t) => t.slice(11, 16);
// Heat index is a regression fitted to the NWS chart (air >= 27 °C, up to ~58 °C); outside that it means nothing.
const fHI = (t, hi) => t < 27 ? 'n/a' : hi > 58 ? '> 58' : f1(hi);
// Shade WBGT cannot exceed air temperature; when the BoM approximation says it does, it is out of range.
const fWB = (t, wb) => wb > t ? 'off chart' : f1(wb);
const wday = (d) => new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });
const wdayLong = (d) => new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'long' });

// 50 cities across the world's hot and humid belts, both hemispheres.
const CITIES = window.HG_CITIES.map(([name, country, lat, lon]) => ({ name, country, lat, lon }));

// Continuous colour scale for wet-bulb, shared by map, legend and explorer. Set in OKLCH: blue when cool,
// sulphur and sand as humid heat builds, red from the severe band, oxblood past the limits.
const STOPS = [[-12, '#e3f1fb'], [4, '#a8d1ee'], [13, '#4b99d7'], [18, '#37a1b8'], [22, '#f0e07f'], [25, '#f7c56d'], [27, '#f39762'], [29.5, '#f2594f'], [31, '#f0574e'], [31.01, '#bd1f3d'], [32.5, '#a31b41'], [36, '#4e1239']];
// The sky's scale is quieter: clear blue when dry, milky haze when warm and humid, a rose flush as it nears severe.
// Both scales step at 31 °C, the limit measured in healthy adults, so neither ever rests at a mid tone no ink can read on.
const SKY = [[-12, '#ebf5fd'], [4, '#c7e2f6'], [13, '#93c4ea'], [18, '#b9deee'], [22, '#e0f3f4'], [25, '#f1f5ed'], [27, '#fddddf'], [29.5, '#f8a4a3'], [31, '#f58b88'], [31.01, '#b23645'], [32.5, '#a32f44'], [36, '#4a1937']];
const rgb = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
const scale = (S) => (tw) => {
  if (tw <= S[0][0]) return rgb(S[0][1]);
  for (let i = 1; i < S.length; i++) {
    if (tw <= S[i][0]) {
      const [a, ca] = S[i - 1], [b, cb] = S[i], f = (tw - a) / (b - a), A = rgb(ca), B = rgb(cb);
      return A.map((v, k) => Math.round(v + (B[k] - v) * f));
    }
  }
  return rgb(S[S.length - 1][1]);
};
const ramp = scale(STOPS), skyRamp = scale(SKY);
const rampCss = (tw) => `rgb(${ramp(tw).join(',')})`;
// Dark or white words, whichever reads better on a colour.
const lumOf = (c) => c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
const INK_L = lumOf([13, 36, 54]), PALE_L = lumOf([248, 247, 241]);
const inkOn = (c) => { const L = lumOf(c); return (L + 0.05) / (INK_L + 0.05) >= (PALE_L + 0.05) / (L + 0.05) ? '#0d2436' : '#f8f7f1'; };
const cssVar = (n) => document.documentElement.style.getPropertyValue(n).trim() || (n === '--ink' ? '#0d2436' : '#edf5f8');

// The Earth behind the page (earth.js) reads everything it shows from here.
const HG = (window.HG = { state: { ramp, sky: skyRamp, heat: {} } });
function stage(d) {
  const heat = { ...HG.state.heat, ...d.heat };
  Object.assign(HG.state, d, { heat });
  window.dispatchEvent(new CustomEvent('hg:stage', { detail: d }));
}

let city = null, hours = [], now = null, ranked = [];
// Personal planning limit: starts at the ~31 °C measured limit (Vecellio et al., 2022) and steps
// down for vulnerability and exertion, which both cut how much heat the body can shed.
// These steps are HeatGuard's planning rule, not clinical thresholds.
const plan = { who: 0, act: 0 };
try { Object.assign(plan, JSON.parse(localStorage.getItem('hg:plan')) || {}); } catch (e) {}
const limit = () => 31 - plan.who - plan.act;
const daylightUnder = (hs, lim) => hs.filter((h) => { const hr = +h.time.slice(11, 13); return hr >= 6 && hr < 20 && h.tw < lim; }).length;

function status(msg, err) { const s = $('status'); s.textContent = msg; s.classList.toggle('err', !!err); }

// Smooth scrolling (Lenis), off for readers who ask for less motion.
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const lenis = window.Lenis && !calm ? new Lenis({ autoRaf: true, lerp: 0.12 }) : null;
const goTo = (el) => (lenis ? lenis.scrollTo(el) : el.scrollIntoView());
HG.scrollTo = (y) => (lenis ? lenis.scrollTo(y) : scrollTo(0, y));

// Load line: eases toward 92% while live requests are in flight, then runs to 100% when the last one lands.
const bar = (() => {
  const el = $('boot'), fill = el.firstElementChild;
  let n = 0, v = 0, raf = 0, last = 0;
  const tick = (t) => {
    const dt = Math.min(0.05, (t - (last || t)) / 1000); last = t;
    v += n ? (92 - v) * 1.7 * dt : (100 - v) * 6 * dt;
    if (!n && v >= 99.4) { fill.style.transform = 'scaleX(1)'; el.classList.remove('on'); raf = 0; last = 0; return; }
    fill.style.transform = `scaleX(${(v / 100).toFixed(4)})`;
    raf = requestAnimationFrame(tick);
  };
  return {
    start() { if (!el.classList.contains('on')) v = 0; n++; el.classList.add('on'); if (!raf) raf = requestAnimationFrame(tick); },
    end() { n = Math.max(0, n - 1); }
  };
})();

// Responses are cached for 10 minutes so reloads don't spend the free API's rate limit.
let maxAge = 600000; // lowered briefly by the auto-refresh so it skips the cache
// Path of the shared cache for one place.
const near = (set, c) => `/api/world?set=${set}&lat=${(+c.lat).toFixed(2)}&lon=${(+c.lon).toFixed(2)}`;
async function getJSON(url, ttl = maxAge, proxy) {
  const key = 'hg:' + url;
  const read = () => { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } };
  getJSON.stale = false;
  if (ttl) { const c = read(); if (c && Date.now() - c.at < ttl) { getJSON.at = c.at; return c.data; } }
  bar.start();
  // One attempt with a 12 s timeout. Returns the parsed body or throws.
  const attempt = async (u) => {
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 12000);
    try {
      const r = await fetch(u, { signal: ac.signal });
      if (!r.ok) throw new Error(r.status === 429 ? 'the free weather API is busy, wait a minute' : `HTTP ${r.status}`);
      return await r.json();
    } catch (e) { throw e.name === 'AbortError' ? new Error('timed out after 12 s') : e; }
    finally { clearTimeout(timer); }
  };
  try {
    let data;
    // Cached edge function first for the fixed sets. Direct Open-Meteo if it is missing, failing or not JSON.
    if (proxy) { try { data = await attempt(proxy); } catch (e) { data = undefined; } }
    if (data === undefined) data = await attempt(url);
    getJSON.at = Date.now();
    if (ttl) try { localStorage.setItem(key, JSON.stringify({ at: getJSON.at, data })); } catch (e) {}
    return data;
  } catch (e) {
    const c = read();
    if (c && c.data) { getJSON.at = c.at; getJSON.stale = true; return c.data; }
    throw e;
  } finally { bar.end(); }
}
const ageText = (at) => { const m = Math.round((Date.now() - at) / 60000); return m < 60 ? `${m} min old` : `${Math.round(m / 60)} h old`; };
// Visible note when getJSON had to serve saved data.
const staleNote = () => (getJSON.stale ? ` Live update failed, showing saved data (${ageText(getJSON.at)}).` : '');

// ---------- Flat map ----------
// A street-level map for exact picking. It is built the first time somebody opens it.
let world = null, layer = null, sel = null;
function openFlat() {
  $('flat').showModal();
  if (lenis) lenis.stop();
  if (!window.L) { document.querySelector('.flat-say').textContent = 'The map library could not load. Use the search instead.'; return; }
  if (!world) {
    world = L.map('world', { zoomControl: false, zoomSnap: 0.25, worldCopyJump: true, minZoom: 1.5 });
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 16, attribution: 'Basemap © Esri, HERE, Garmin, © OpenStreetMap contributors'
    }).addTo(world);
    L.control.zoom({ position: 'topleft' }).addTo(world);
    world.setView([8, 60], innerWidth > 900 ? 3 : 2, { animate: false });
    world.on('click', (e) => leave(() => pickAt(+e.latlng.lat.toFixed(3), +(((e.latlng.lng + 540) % 360) - 180).toFixed(3))));
  }
  world.invalidateSize();
  mapCities();
  if (city) { world.setView([city.lat, city.lon], Math.max(4, world.getZoom()), { animate: false }); ringCity(); }
}
const leave = (fn) => { $('flat').close(); goTo($('cityTop')); fn(); };
function ringCity() {
  if (!world || !city) return;
  if (sel) sel.remove();
  sel = L.circleMarker([city.lat, city.lon], { radius: 18, color: '#fff', weight: 4, fill: false, interactive: false }).addTo(world);
}
function mapCities() {
  if (!world || !ranked.length) return;
  if (layer) layer.remove();
  layer = L.layerGroup().addTo(world);
  ranked.slice().reverse().forEach((c) => {
    const m = L.circleMarker([c.lat, c.lon], { radius: 8 + Math.max(0, c.tw - 14) * 0.7, color: '#fff', weight: 2, fillColor: rampCss(c.tw), fillOpacity: 1, bubblingMouseEvents: false }).addTo(layer);
    m.bindTooltip(`<b>${f1(c.tw)} °C</b> wet-bulb<br>${esc(c.name)}, ${esc(c.country)}<br>${f1(c.temp)} °C air · ${c.rh}% humidity · ${hhmm(c.local)} local`, { className: 'wb', direction: 'top', offset: [0, -6] });
    m.on('click', () => leave(() => pick(c)));
  });
}
$('flatOpen').addEventListener('click', openFlat);
$('flatClose').addEventListener('click', () => $('flat').close());
$('flat').addEventListener('close', () => { if (lenis) lenis.start(); });

// Colour scale under the planet map, from 14 to 36 °C like the bars.
(function legend() {
  const lo = 14, hi = 36, pos = (v) => ((v - lo) / (hi - lo)) * 100, at = [];
  for (let v = lo; v <= hi; v += 1) at.push(`${rampCss(v)} ${pos(v).toFixed(1)}%`);
  document.querySelector('.ramp').style.background = `linear-gradient(90deg, ${at.join(',')})`;
  document.querySelector('.ticks').innerHTML = [[20, '20°'], [24, '24°'], [28, '28°'], [31, '31° limit'], [35, '35°']].map(([v, l]) => `<b style="left:${pos(v)}%">${l}</b>`).join('');
})();

async function loadWorld() {
  $('rankSub').textContent = 'Sampling 50 cities live…';
  const url = `${API}?latitude=${CITIES.map((c) => c.lat).join(',')}&longitude=${CITIES.map((c) => c.lon).join(',')}&current=${VARS}&timezone=auto`;
  const data = await getJSON(url, maxAge, '/api/world?set=cities');
  ranked = CITIES.map((c, i) => {
    const cur = data[i].current;
    const tw = H.wetBulb(cur.temperature_2m, cur.relative_humidity_2m, cur.surface_pressure);
    return { ...c, temp: cur.temperature_2m, rh: cur.relative_humidity_2m, tw, band: H.band(tw), local: cur.time };
  }).sort((a, b) => b.tw - a.tw);

  lastAt = getJSON.at;
  mapCities();

  const top = ranked[0];
  const median = (ranked[24].tw + ranked[25].tw) / 2;
  stage({ ranked, heat: { rank: median, ...(city ? {} : { cover: top.tw, city: top.tw }) } });
  $('rankTitle').textContent = '50 cities, closest to the limit first';
  $('rankSub').textContent = `Live at ${new Date(lastAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} your time. Half of these 50 cities are above ${f1(median)} °C wet-bulb, the colour of this sky. Tap a city for its forecast.${staleNote()}`;
  // Bars share the map's 14 to 36 °C scale, with the 31° and 35° limits marked on every track.
  const pos = (v) => Math.max(2, Math.min(100, ((v - 14) / (36 - 14)) * 100));
  $('rank').innerHTML = ranked.map((c, i) => `
    <button class="bar${i < 3 ? ' big' : i < 12 ? ' mid' : ''}" type="button" data-name="${esc(c.name)}" aria-label="${i + 1}. ${esc(c.name)}, ${esc(c.country)}, ${f1(c.tw)} degrees wet-bulb, ${c.tw < 31 ? `${f1(31 - c.tw)} degrees under 31` : 'over 31'}">
      <span class="fill" style="width:${pos(c.tw)}%;--tip:${rampCss(c.tw)}"></span>${[0, 1].map((k) => `<span class="${k ? 'deep' : ''}" ${k ? `style="width:max(0px, calc(${pos(c.tw)}% - var(--end)))"` : ''}><span class="who"><b>${f1(c.tw)}°</b><span>${esc(c.name)}<small>${esc(c.country)}</small></span></span></span>`).join('')}
    </button>`).join('');
  document.querySelector('.rank-body').style.setProperty('--p31', pos(31) + '%');
  document.querySelector('.rank-body').style.setProperty('--p35', pos(35) + '%');
  $('rankScale').innerHTML = `<span style="left:${pos(31)}%">31°</span><span style="left:${pos(35)}%">35°</span>`;
  age();
  return top;
}

// ---------- Live age, pause and auto-refresh ----------
let lastAt = 0, paused = false;
function age() {
  if (!lastAt) return;
  const m = Math.floor((Date.now() - lastAt) / 60000);
  $('tkAge').textContent = m ? `Live, ${m} min ago` : 'Live, just now';
  $('tkAge').title = 'Refreshes every 10 minutes';
}
$('tkBtn').addEventListener('click', () => {
  paused = !paused;
  $('tkBtn').setAttribute('aria-pressed', paused); $('tkBtn').textContent = paused ? 'Play' : 'Pause';
  $('tkBtn').setAttribute('aria-label', paused ? 'Let the Earth move again' : 'Pause the moving Earth');
  stage({ paused });
  kickField(); kick();
});
setInterval(age, 30000);
setInterval(async () => {
  if (document.hidden) return;
  maxAge = 30000;
  try { await loadWorld(); await loadField(); if (city) await pick(city); } catch (e) {} finally { maxAge = 600000; }
}, 600000);

$('rank').addEventListener('click', (e) => {
  const b = e.target.closest('.bar');
  if (!b) return;
  const c = ranked.find((x) => x.name === b.dataset.name);
  if (c) { pick(c); goTo(document.querySelector('.city')); }
});
// The Earth turns to the city whose bar is at reading height, or under the pointer, or in focus.
let rankAt = null;
function faceBar(b) {
  if (!b || b === rankAt) return;
  if (rankAt) rankAt.classList.remove('at');
  rankAt = b; b.classList.add('at');
  stage({ rankCity: ranked.find((c) => c.name === b.dataset.name) || null });
}
addEventListener('scroll', () => {
  const r = $('rank').getBoundingClientRect();
  if (r.top > innerHeight || r.bottom < 0) return;
  const y = Math.max(r.top + 4, Math.min(r.bottom - 4, innerHeight * 0.5));
  faceBar([...$('rank').children].find((b) => { const q = b.getBoundingClientRect(); return y >= q.top && y < q.bottom; }));
}, { passive: true });
['pointerover', 'focusin'].forEach((ev) => $('rank').addEventListener(ev, (e) => faceBar(e.target.closest('.bar'))));

// ---------- The flag on the Earth: follows whichever city is selected ----------
const sameCity = (a, b) => a && b && a.name === b.name && Math.abs(a.lat - b.lat) < 0.01;
let hsShown = null, rollRaf = 0;
function heroStat(c) {
  const known = ranked.find((x) => sameCity(x, c)), tw = c.tw != null ? c.tw : known && known.tw;
  const a = { ...known, ...c, tw };
  stage({ active: a, heat: tw == null ? {} : { cover: tw } });
}
// ---------- The hero's live sentence: drag either number and the sky, the verdict and the thermometer follow ----------
const SAY = {
  low: 'Sweat cools you easily.',
  moderate: 'Sweat still works. Take breaks in the shade.',
  high: 'Sweat is struggling. Hard work outside is risky.',
  severe: 'Sweat is failing older people and children.',
  extreme: 'Past the limit measured in healthy adults.',
  lethal: 'No body can cool itself here, even at rest in shade.'
};
const DIAL = { dT: { k: 't', min: 20, max: 50, step: 0.5, per: 0.07, unit: '°', name: 'air' }, dRH: { k: 'rh', min: 5, max: 100, step: 1, per: 0.22, unit: '%', name: 'humidity' } };
const dial = { t: 32, rh: 68, p: undefined, touched: false };
let dialRaf = 0;
const snap = (v, d) => Math.max(d.min, Math.min(d.max, Math.round(v / d.step) * d.step));
const shown = (v) => (v % 1 ? v.toFixed(1) : String(v));
function dialPaint() {
  if (!$('dial')) return;
  const tw = !dial.touched && now ? now.tw : H.wetBulb(dial.t, dial.rh, dial.p), b = H.band(tw);
  for (const [id, d] of Object.entries(DIAL)) {
    const el = $(id), v = dial[d.k];
    el.textContent = shown(v) + d.unit;
    el.setAttribute('aria-valuenow', v); el.setAttribute('aria-valuetext', `${shown(v)}${d.unit === '°' ? ' °C' : ' percent'} ${d.name}`);
  }
  $('dTw').textContent = `${f1(tw)}°`;
  $('dSay').textContent = SAY[b.key];
  $('dWhere').textContent = dial.touched || !now || !city ? 'Try it:' : `${city.name}, right now:`;
  $('dReset').hidden = !dial.touched || !now;
  if (now) $('dReset').textContent = `Back to ${city.name} now`;
  stage({ heat: { cover: tw } });
  // Once the visitor has chosen numbers, the explorer further down starts from them.
  if (dial.touched && !dialRaf) dialRaf = requestAnimationFrame(() => { dialRaf = 0; $('t').value = dial.t; $('rh').value = dial.rh; explore(); });
}
function dialFrom(n) {
  dial.touched = false;
  if (n) { dial.t = snap(n.temp, DIAL.dT); dial.rh = snap(n.rh, DIAL.dRH); dial.p = n.p; }
  dialPaint();
}
function dialSet(d, v) {
  v = snap(v, d);
  if (v === dial[d.k] && dial.touched) return;
  dial[d.k] = v; dial.touched = true; dialPaint();
}
if ($('dial')) for (const [id, d] of Object.entries(DIAL)) {
  const el = $(id);
  // A sideways drag sets the number; a finger moving up or down still scrolls the page.
  let start = null;
  el.addEventListener('pointerdown', (e) => { start = { x: e.clientX, y: e.clientY, v: dial[d.k], id: e.pointerId, on: e.pointerType !== 'touch' }; if (start.on) { el.setPointerCapture(e.pointerId); el.classList.add('held'); } e.preventDefault(); });
  el.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!start.on) { if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return; if (Math.abs(dy) > Math.abs(dx)) { start = null; return; } start.on = true; el.setPointerCapture(e.pointerId); el.classList.add('held'); }
    dialSet(d, start.v + dx * d.per);
  });
  const end = () => { start = null; el.classList.remove('held'); };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  el.addEventListener('keydown', (e) => {
    const big = e.shiftKey ? 10 : 1, k = e.key;
    const to = k === 'ArrowRight' || k === 'ArrowUp' ? dial[d.k] + d.step * big : k === 'ArrowLeft' || k === 'ArrowDown' ? dial[d.k] - d.step * big
      : k === 'PageUp' ? dial[d.k] + d.step * 10 : k === 'PageDown' ? dial[d.k] - d.step * 10 : k === 'Home' ? d.min : k === 'End' ? d.max : null;
    if (to == null) return;
    e.preventDefault(); dialSet(d, to);
  });
}
if ($('dial')) { $('dReset').addEventListener('click', () => dialFrom(now)); dialPaint(); }

let flagKey = '', flagCity = null;
HG.flag = (c) => {
  const key = c.name + c.tw;
  if (key === flagKey) return;
  flagKey = key; flagCity = c;
  const gap = 31 - c.tw;
  $('hsName').textContent = c.name;
  $('hsMeta').textContent = gap > 0 ? `${f1(gap)}° under the 31° limit` : `${f1(-gap)}° over the 31° limit`;
  rollTo(c.tw);
};
// The number rolls from the old reading to the new one, blurring at full speed like a spun dial.
function rollTo(v) {
  const el = $('hsVal'), from = hsShown;
  hsShown = v;
  cancelAnimationFrame(rollRaf);
  if (from == null || calm || Math.abs(from - v) < 0.05) { el.textContent = `${f1(v)}°`; el.style.filter = ''; return; }
  const t0 = performance.now(), D = 950;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / D), e = 1 - Math.pow(1 - k, 3);
    el.textContent = `${f1(from + (v - from) * e)}°`;
    el.style.filter = k < 1 ? `blur(${(Math.sin(Math.PI * k) * 5).toFixed(2)}px)` : '';
    if (k < 1) rollRaf = requestAnimationFrame(step);
  };
  rollRaf = requestAnimationFrame(step);
}
$('hsCity').addEventListener('click', () => { if (flagCity && !sameCity(flagCity, city)) pick(flagCity); goTo($('cityTop')); });

// ---------- Section nav ----------
const navLinks = [...document.querySelectorAll('#nav a, .brand')];
navLinks.forEach((a) => a.addEventListener('click', (e) => {
  const t = document.querySelector(a.getAttribute('href'));
  if (!t) return;
  e.preventDefault();
  goTo(t);
}));
const navIO = new IntersectionObserver((es) => es.forEach((e) => {
  if (!e.isIntersecting) return;
  document.querySelectorAll('#nav a').forEach((a) => (a.getAttribute('href') === '#' + e.target.id ? a.setAttribute('aria-current', 'location') : a.removeAttribute('aria-current')));
}), { rootMargin: '-45% 0px -50% 0px' });
document.querySelectorAll('#nav a').forEach((a) => navIO.observe(document.querySelector(a.getAttribute('href'))));
navIO.observe($('top'));

// ---------- City forecast ----------
async function pick(c) {
  city = c;
  ringCity();
  heroStat(c);
  ensLoad(c);
  status(`Loading live forecast for ${c.name}…`);
  $('headline').classList.add('skeleton');
  document.querySelectorAll('.bar').forEach((b) => (b.dataset.name === c.name ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current')));
  try {
    const d = await getJSON(`${API}?latitude=${c.lat}&longitude=${c.lon}&hourly=${VARS}&current=${VARS}&forecast_days=7&timezone=auto`, maxAge, near('forecast', c));
    if (city !== c) return;
    city.data = d;
    const cur = d.current;
    now = { time: cur.time, temp: cur.temperature_2m, rh: cur.relative_humidity_2m, tw: H.wetBulb(cur.temperature_2m, cur.relative_humidity_2m, cur.surface_pressure) };
    now.band = H.band(now.tw);
    heroStat({ ...c, tw: now.tw, temp: now.temp, rh: now.rh });
    now.p = cur.surface_pressure; dialFrom(now);
    status(`Live forecast for ${c.name}, updated ${hhmm(cur.time)} local time.`);
    try { history.replaceState(null, '', `?city=${encodeURIComponent(c.name)}`); } catch (e) {}
    update();
    explore();
    kickField(); centreField();
    extras(c);
    projection(c);
  } catch (e) {
    status(`Couldn't reach the forecast service (${e.message}). Check your connection and try again.`, true);
    $('status').append(' ', retryBtn(() => pick(c)));
  } finally {
    $('headline').classList.remove('skeleton');
  }
}

// ---------- Ensemble: share of forecast runs over your planning limit ----------
const ENS_API = 'https://ensemble-api.open-meteo.com/v1/ensemble';
const ENS_VARS = 'temperature_2m,relative_humidity_2m,surface_pressure';
const PADL = () => (innerWidth < 640 ? 44 : 56);
let ens = { c: null, state: 'idle' }, hoursCity = null;
function ensLoad(c) {
  ens = { c, state: 'loading' };
  ensRender();
  getJSON(`${ENS_API}?latitude=${c.lat}&longitude=${c.lon}&hourly=${ENS_VARS}&models=gfs_seamless&forecast_days=7&timezone=auto`, maxAge, near('ensemble', c))
    .then((d) => { if (city !== c) return; ens = { c, state: 'ok', data: d }; ensRender(); })
    .catch((e) => { if (city !== c) return; ens = { c, state: 'error', msg: e.message }; ensRender(); });
}
function ensRender() {
  const box = $('ens'), svg = $('ensStrip'), read = $('ensRead');
  if (!box) return;
  box.dataset.state = ens.c === city ? ens.state : 'loading';
  svg.innerHTML = '';
  if (ens.c !== city || ens.state === 'loading' || ens.state === 'idle') { read.textContent = 'Loading the forecast runs…'; svg.removeAttribute('aria-label'); return; }
  if (ens.state === 'error') { read.innerHTML = `Couldn't load the forecast runs (${esc(ens.msg)}). <button type="button" id="ensRetry">Try again</button>`; svg.removeAttribute('aria-label'); return; }
  if (hoursCity !== city || !hours.length) return;
  const lim = limit(), d = ens.data;
  const series = Ensemble.exceedance(d.hourly, lim, city.data.elevation ?? d.elevation, +$('warming').value);
  const members = Ensemble.memberSuffixes(d.hourly).length;
  const top = Ensemble.peak(series, now && now.time);
  const W = svg.clientWidth || 600, Ht = svg.clientHeight || 120, l = PADL(), r = PADL(), t = 6, b = 4, inner = W - l - r, base = Ht - b, ph = base - t;
  const idx = new Map(hours.map((h, i) => [h.time, i]));
  const xi = (i) => l + (i / (hours.length - 1)) * inner, bw = Math.max(1, inner / hours.length - 0.6);
  let s = [100, 50, 0].map((v) => `<text x="${l - 8}" y="${base - ph * v / 100 + 4}" text-anchor="end" font-size="14" fill="currentColor">${v}%</text><line x1="${l}" x2="${W - r}" y1="${base - ph * v / 100}" y2="${base - ph * v / 100}" stroke="currentColor" opacity="${v === 50 ? .3 : .5}"/>`).join('');
  hours.forEach((h, i) => { if (h.time.endsWith('T00:00') && i) s += `<line x1="${xi(i)}" x2="${xi(i)}" y1="${t}" y2="${base}" stroke="currentColor" opacity=".1"/>`; });
  series.forEach((h) => {
    const i = idx.get(h.time);
    if (i === undefined || h.p === null || h.p === 0) return;
    const bh = Math.max(1.5, ph * h.p);
    s += `<rect class="ens-bar${now && h.time < now.time.slice(0, 13) ? ' past' : ''}" x="${(xi(i) - bw / 2).toFixed(1)}" y="${(base - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}"/>`;
  });
  svg.setAttribute('viewBox', `0 0 ${W} ${Ht}`);
  svg.innerHTML = s;
  const pct = top ? Math.round(top.p * 100) : 0;
  const text = !top ? `No forecast runs available for the ${lim} °C limit.`
    : top.over === 0 ? `No forecast run passes ${lim} °C this week (${top.n} runs checked).`
    : `Highest chance of passing ${lim} °C: ${pct}%, ${wdayLong(top.time.slice(0, 10))} ${hhmm(top.time)} (${top.over} of ${top.n} forecast runs)`;
  read.textContent = text;
  svg.setAttribute('aria-label', `Share of ${members} forecast runs at or above ${lim} °C wet-bulb, hour by hour for 7 days. ${text}`);
}
document.addEventListener('click', (e) => { if (e.target.id === 'ensRetry' && city) { ensLoad(city); } });
new ResizeObserver(() => { if (ens.state === 'ok') ensRender(); }).observe($('ensStrip'));

function update() {
  if (!city || !city.data) return;
  const w = +$('warming').value;
  $('warmOut').textContent = w ? `+${w} °C warmer, same humidity` : `Today's climate`;
  hours = H.enrich(city.data.hourly, city.data.elevation, w);
  // Summaries look ahead only, so "safest time today" never points at an hour that has passed.
  const ahead = hours.filter((h) => !now || h.time >= now.time.slice(0, 13));
  const days = H.daily(ahead);
  const peak = ahead.reduce((a, b) => (b.tw > a.tw ? b : a));
  const risky = ahead.filter((h) => h.tw >= 28).length;
  const tag = w ? ` with ${w} °C of warming` : '';
  $('place').textContent = `${city.name}${city.country ? ', ' + city.country : ''}`;
  $('headline').textContent = risky
    ? `${risky} hour${risky > 1 ? 's' : ''} of severe heat risk this week${tag}`
    : peak.tw >= 26 ? `High heat risk, but below severe, this week${tag}` : `No dangerous heat this week${tag}`;
  $('sub').textContent = `The worst hour is ${wdayLong(peak.time.slice(0, 10))} at ${hhmm(peak.time)}: ${f1(peak.temp)} °C air at ${peak.rh}% humidity makes a wet-bulb of ${f1(peak.tw)} °C. ${peak.band.advice}`;
  const today = days[0];
  const bestEnd = (b) => String(+b.start.slice(11, 13) + 2).padStart(2, '0') + ':00';
  $('figs').innerHTML = [
    [`${f1(peak.tw)}°`, `Peak wet-bulb this week · ${peak.band.label}`, BAND[peak.band.key]],
    [peak.temp < 27 ? '–' : `${fHI(peak.temp, peak.hi)}°`, peak.temp < 27 ? 'Heat index (only defined above 27 °C air)' : 'Heat index at the same hour'],
    [`${risky} h`, 'Severe risk or worse (wet-bulb ≥ 28 °C)', risky ? BAND.severe : null],
    today.peak.tw < 24 ? ['Any', 'Time outside today: no heat risk'] : [today.best ? hhmm(today.best.start) : '–', today.best ? `Coolest time outside today, until ${bestEnd(today.best)}` : 'No daytime hours left today']
  ].map(([v, l]) => `<div class="fig"><b>${v}</b><span>${l}</span></div>`).join('');
  // The sky takes the colour of the week's worst hour, and shifts as the warming slider moves.
  stage({ heat: { city: peak.tw } });
  const lim = limit(), over = ahead.filter((h) => h.tw >= lim);
  week(days, ahead, lim, bestEnd);
  $('planOut').innerHTML = `Your planning limit: <b>${lim} °C wet-bulb</b>. ${over.length
    ? `${over.length} of the next ${ahead.length} hours go over it, first on ${esc(wday(over[0].time.slice(0, 10)))} at ${hhmm(over[0].time)}.`
    : `No hour in the next 7 days goes over it.`}`;
  gauge();
  draw();
  hoursCity = city;
  ensRender();
}

// Week grid: 7 rows of 24 hours. The same hours as the chart, so pointing at a square reads it there.
function week(days, ahead, lim, bestEnd) {
  const nowKey = now ? now.time.slice(0, 13) : '';
  const byDay = {};
  hours.forEach((h, i) => { (byDay[h.time.slice(0, 10)] ||= []).push([h, i]); });
  const ticks = [0, 6, 12, 18].map((t) => `<span style="grid-column:${t + 1}">${String(t).padStart(2, '0')}:00</span>`).join('');
  let html = `<div class="wk-cells wk-ticks" aria-hidden="true">${ticks}</div>`;
  Object.entries(byDay).forEach(([date, hs]) => {
    const d = days.find((x) => x.date === date);
    const best = d && d.best && d.peak.tw >= 24 ? +d.best.start.slice(11, 13) : -9;
    const okH = daylightUnder(ahead.filter((h) => h.time.startsWith(date)), lim);
    const cells = hs.map(([h, i]) => {
      const hr = +h.time.slice(11, 13), past = nowKey && h.time.slice(0, 13) < nowKey;
      const cls = [past && 'past', h.tw >= lim && !past && 'over', (hr === best || hr === best + 1) && 'best', h.time.slice(0, 13) === nowKey && 'now', hr === best && 'b0', hr === best + 1 && 'b1'].filter(Boolean).join(' ');
      return `<i data-i="${i}" class="${cls}" style="background:${rampCss(h.tw)};color:${inkOn(ramp(h.tw))}">${Math.round(h.tw)}</i>`;
    }).join('');
    const sum = d
      ? `<b>${f1(d.peak.tw)}° peak</b> at ${hhmm(d.peak.time)}, ${best >= 0 ? `coolest ${hhmm(d.best.start)} to ${bestEnd(d.best)}` : d.peak.tw < 24 ? 'no heat risk' : 'no daytime hours left'}, ${okH} daytime h under your limit`
      : 'Passed';
    html += `<div class="wk-row"><p class="wk-line"><b class="wk-day">${esc(wdayLong(date))}</b><span class="wk-sum">${sum}</span></p><div class="wk-cells">${cells}</div></div>`;
  });
  $('week').innerHTML = html;
  const worst = days.reduce((a, b) => (b.peak.tw > a.peak.tw ? b : a));
  $('week').setAttribute('aria-label', `Wet-bulb for every hour of the next 7 days. Worst day ${wdayLong(worst.date)}, peaking at ${f1(worst.peak.tw)} °C at ${hhmm(worst.peak.time)}. ${ahead.filter((h) => h.tw >= lim).length} hours over your ${lim} °C planning limit.`);
}
$('week').addEventListener('pointerover', (e) => {
  const c = e.target.closest('i[data-i]');
  if (!c) return;
  $('week').querySelectorAll('i.on').forEach((x) => x.classList.remove('on'));
  c.classList.add('on');
  showHour(+c.dataset.i);
});

// The risk bands as one line across the window, from 10 to 36 °C, with the reading standing on it.
function gauge() {
  const lo = 10, hi = 36, pos = (v) => ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * 100;
  const segs = [[lo, 24, 'low'], [24, 26, 'moderate'], [26, 28, 'high'], [28, 31, 'severe'], [31, 35, 'extreme'], [35, hi, 'lethal']];
  $('nowNum').textContent = `${f1(now.tw)}°`;
  $('gauge').innerHTML = segs.map(([a, b, k]) => `<span class="g-seg${now.band.key === k ? ' on' : ''}" style="left:${pos(a)}%;width:${pos(b) - pos(a)}%;background:${BAND[k]};color:${inkOn(rgb(BAND[k]))}"><b>${k === 'lethal' ? '' : H.BANDS.find((x) => x.key === k).label}</b></span>${a > lo ? `<em style="left:${pos(a)}%">${a}°</em>` : ''}`).join('') + `<i style="left:clamp(11px, ${pos(now.tw)}%, calc(100% - 11px))"></i>`;
  $('gauge').setAttribute('aria-label', `Wet-bulb now ${f1(now.tw)} °C, ${now.band.label} risk, on a scale from 10 to 36 °C`);
  $('gaugeCap').innerHTML = `<strong>${now.band.label} risk now</strong> ${f1(now.temp)} °C air, ${now.rh}% humidity. Wet-bulb${+$('warming').value ? ', live now, before warming' : ' right now'}.`;
}

// ---------- Hourly chart ----------
const svg = $('chart');
const LIMC = 'currentColor', NOWC = 'currentColor';
let geom = null;
function draw() {
  if (!hours.length) return;
  const W = svg.clientWidth, Ht = svg.clientHeight, m = { l: PADL(), r: PADL(), t: 18, b: 38 };
  const maxT = Math.max(...hours.map((h) => h.temp)), minW = Math.min(...hours.map((h) => h.tw));
  const y0 = Math.floor(Math.min(16, minW - 1)), y1 = Math.ceil(Math.max(37, maxT + 1));
  const x = (i) => m.l + (i / (hours.length - 1)) * (W - m.l - m.r);
  const y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * (Ht - m.t - m.b);
  geom = { x, y, m, W, Ht };
  const narrow = W < 600, fs = narrow ? 13 : 17;
  let s = `<defs><linearGradient id="tw" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${y(y1)}" y2="${y(y0)}">${STOPS.slice().reverse().map(([v, c]) => `<stop offset="${Math.max(0, Math.min(100, ((y1 - v) / (y1 - y0)) * 100))}%" stop-color="${c}"/>`).join('')}</linearGradient>
    <linearGradient id="area" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".14"/><stop offset="1" stop-color="currentColor" stop-opacity=".02"/></linearGradient></defs>`;
  for (let v = Math.ceil(y0 / 4) * 4; v <= y1; v += 4) s += `<text x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end" font-size="${fs}" fill="currentColor" >${v}°</text>`;
  hours.forEach((h, i) => { if (h.time.endsWith('T00:00') && i) s += `<line x1="${x(i)}" x2="${x(i)}" y1="${m.t}" y2="${Ht - m.b}" stroke="currentColor" opacity=".25"/>`; });
  
  H.daily(hours).forEach((d) => {
    const i = hours.findIndex((h) => h.time === d.date + 'T12:00');
    const lab = narrow ? new Date(d.date + 'T12:00').toLocaleDateString(undefined, { weekday: 'short' }) : wday(d.date);
    if (i >= 0) s += `<text x="${x(i)}" y="${Ht - 8}" text-anchor="middle" font-size="${fs}" font-weight="700" fill="currentColor" >${esc(lab)}</text>`;
  });
  [[31, W < 600 ? '31° wet-bulb limit' : '31° wet-bulb limit, healthy adults', '6 5'], [35, W < 600 ? '35° survival limit' : '35° wet-bulb survival limit', '']].forEach(([v, l, dash]) => {
    if (v <= y1) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" stroke="${LIMC}" stroke-width="3" ${dash ? `stroke-dasharray="${dash}"` : ''}/><text x="${W - m.r - 4}" y="${y(v) - 6}" text-anchor="end" font-size="${fs}" font-weight="700" fill="${LIMC}">${l}</text>`;
  });
  const lim = limit();
  if (lim < 31 && lim >= y0) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(lim)}" y2="${y(lim)}" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2 4" /><text x="${m.l + 6}" y="${y(lim) - 6}" font-size="${fs}" font-weight="700" fill="currentColor">Your limit · ${lim}°</text>`;
  const twPts = hours.map((h, i) => `${x(i)},${y(h.tw)}`).join(' ');
  s += `<polygon points="${x(0)},${y(y0)} ${twPts} ${x(hours.length - 1)},${y(y0)}" fill="url(#area)"/>`;
  s += `<polyline fill="none" stroke="currentColor" stroke-width="2" opacity=".75" stroke-linejoin="round" points="${hours.map((h, i) => `${x(i)},${y(h.temp)}`).join(' ')}"/>`;
  s += `<polyline fill="none" stroke="url(#tw)" stroke-width="${narrow ? 5 : 9}" stroke-linejoin="round" stroke-linecap="round" points="${twPts}" style="stroke:url(#tw)"/>`;
  hours.forEach((h, i) => { if (h.tw >= 28) s += `<circle cx="${x(i)}" cy="${y(h.tw)}" r="${narrow ? 4 : 7}" fill="#fff" stroke="${BAND[h.band.key]}" stroke-width="3"/>`; });
  const ni = now ? hours.findIndex((h) => h.time.slice(0, 13) === now.time.slice(0, 13)) : -1;
  if (ni >= 0) s += `<line x1="${x(ni)}" x2="${x(ni)}" y1="${m.t}" y2="${Ht - m.b}" stroke="${NOWC}" stroke-width="3"/><text x="${x(ni) + 5}" y="${m.t + 14}" font-size="${fs}" font-weight="700" fill="${NOWC}">Now</text>`;
  s += `<line id="cur" y1="${m.t}" y2="${Ht - m.b}" stroke="currentColor" opacity="0"/><circle id="curDot" r="9" fill="#f8f7f1" stroke="#0d2436" stroke-width="3" opacity="0"/>`;
  svg.setAttribute('viewBox', `0 0 ${W} ${Ht}`);
  svg.innerHTML = s;
}
const chartObserver = new ResizeObserver(draw);
chartObserver.observe(svg);
let hi_ = 0;
svg.addEventListener('pointermove', (e) => {
  if (!geom || !hours.length) return;
  const r = svg.getBoundingClientRect();
  showHour(Math.round(((e.clientX - r.left - geom.m.l) / (geom.W - geom.m.l - geom.m.r)) * (hours.length - 1)));
});
svg.addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowLeft: -1, PageUp: 24, PageDown: -24 }[e.key];
  if (step == null || !hours.length) return;
  e.preventDefault();
  showHour(hi_ + (e.shiftKey ? step * 6 : step));
});
svg.addEventListener('focus', () => { if (hours.length) showHour(Math.max(0, hours.findIndex((h) => now && h.time.slice(0, 13) === now.time.slice(0, 13)))); });
function showHour(i) {
  if (!geom || !hours.length) return;
  i = hi_ = Math.max(0, Math.min(hours.length - 1, i));
  const h = hours[i];
  const cur = svg.querySelector('#cur'), dot = svg.querySelector('#curDot');
  cur.setAttribute('x1', geom.x(i)); cur.setAttribute('x2', geom.x(i)); cur.setAttribute('opacity', '1');
  dot.setAttribute('cx', geom.x(i)); dot.setAttribute('cy', geom.y(h.tw)); dot.setAttribute('opacity', '1');
  $('tip').innerHTML = `<b>${esc(wday(h.time.slice(0, 10)))} ${hhmm(h.time)}</b> · wet-bulb <i class="sw" style="background:${BAND[h.band.key]}"></i><b>${f1(h.tw)} °C ${h.band.label}</b> · air ${f1(h.temp)} °C · humidity ${h.rh}% · heat index ${fHI(h.temp, h.hi)}${h.temp < 27 || h.hi > 58 ? '' : ' °C'} · shade WBGT ${fWB(h.temp, h.wbgt)}${h.wbgt > h.temp ? '' : ' °C'}`;
}

// ---------- Explorer ----------
const INK = () => cssVar('--ink');
const cv = $('map'), ctx = cv.getContext('2d');
const T0 = 20, T1 = 50, R0 = 5, R1 = 100, pad = { l: 46, r: 12, t: 12, b: 40 };
let k = 1; // canvas px per CSS px, so labels stay about 14 CSS px however small the canvas is drawn
const fpx = (n) => Math.round(n * k);
function fit() {
  k = Math.max(1, Math.min(2.6, cv.width / (cv.clientWidth || cv.width)));
  Object.assign(pad, { l: Math.round(12 + 34 * k), r: 12, t: Math.round(10 * k), b: Math.round(8 + 32 * k) });
}
const cx = (t) => pad.l + ((t - T0) / (T1 - T0)) * (cv.width - pad.l - pad.r);
const cy = (rh) => pad.t + (1 - (rh - R0) / (R1 - R0)) * (cv.height - pad.t - pad.b);
let base = null, baseInk = '';
function paintBase() {
  fit(); baseInk = INK();
  const w = cv.width - pad.l - pad.r, h = cv.height - pad.t - pad.b, step = 4;
  ctx.clearRect(0, 0, cv.width, cv.height);
  for (let px = 0; px < w; px += step) for (let py = 0; py < h; py += step) {
    const t = T0 + (px / w) * (T1 - T0), rh = R1 - (py / h) * (R1 - R0);
    ctx.fillStyle = rampCss(H.wetBulb(t, rh));
    ctx.fillRect(pad.l + px, pad.t + py, step, step);
  }
  [[31, [7, 5]], [35, []]].forEach(([lim, dash]) => {
    ctx.beginPath();
    let started = false, lx = 0, ly = 0;
    for (let t = T0; t <= T1; t += 0.25) {
      if (H.wetBulb(t, 100) < lim || H.wetBulb(t, R0) > lim) continue;
      let lo = R0, hi = 100;
      for (let k = 0; k < 30; k++) { const mid = (lo + hi) / 2; if (H.wetBulb(t, mid) > lim) hi = mid; else lo = mid; }
      const X = cx(t), Y = cy(lo);
      started ? ctx.lineTo(X, Y) : (ctx.moveTo(X, Y), started = true);
      lx = X; ly = Y;
    }
    ctx.strokeStyle = '#f8f7f1'; ctx.lineWidth = 2.5; ctx.setLineDash(dash); ctx.stroke(); ctx.setLineDash([]);
    ctx.font = `600 ${fpx(15)}px "Host Grotesk", Arial, sans-serif`; ctx.fillStyle = '#f8f7f1'; ctx.textAlign = 'right';
    const tx = Math.min(lx - fpx(14), cv.width - pad.r - fpx(14)), ty = Math.max(ly - fpx(16), fpx(26));
    ctx.lineWidth = fpx(4); ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(13,36,54,.6)'; ctx.strokeText(`${lim} °C`, tx, ty); ctx.fillText(`${lim} °C`, tx, ty); ctx.textAlign = 'left';
  });
  ctx.fillStyle = INK(); ctx.font = `500 ${fpx(14)}px "Host Grotesk", Arial, sans-serif`; ctx.textAlign = 'center';
  for (let t = 20; t <= 50; t += 5) ctx.fillText(`${t}°`, cx(t), cv.height - fpx(20));
  ctx.fillText('Air temperature (°C)', pad.l + (cv.width - pad.l - pad.r) / 2, cv.height - 3);
  ctx.textAlign = 'right';
  for (let r = 20; r <= 100; r += 20) ctx.fillText(`${r}%`, pad.l - 8, cy(r) + fpx(5));
  ctx.textAlign = 'left';
  base = ctx.getImageData(0, 0, cv.width, cv.height);
}
function ring(t, rh, fill, label) {
  ctx.beginPath(); ctx.arc(cx(t), cy(rh), fpx(10), 0, 7); ctx.fillStyle = fill; ctx.fill();
  ctx.lineWidth = fpx(3); ctx.strokeStyle = '#0d2436'; ctx.stroke();
  if (label) {
    ctx.font = `600 ${fpx(14)}px "Host Grotesk", Arial, sans-serif`; ctx.fillStyle = '#f8f7f1';
    const X = cx(t) + 16, txt = label;
    ctx.textAlign = X + ctx.measureText(txt).width > cv.width - 6 ? 'right' : 'left';
    ctx.fillText(txt, ctx.textAlign === 'right' ? cx(t) - 16 : X, cy(rh) + 5);
    ctx.textAlign = 'left';
  }
}
function explore() {
  const t = +$('t').value, rh = +$('rh').value;
  $('tOut').textContent = `${t}°`; $('rhOut').textContent = `${rh}%`;
  if (baseInk !== INK()) base = null;
  if (!is3d()) { if (!base) paintBase(); else ctx.putImageData(base, 0, 0); }
  const onChart = now && now.temp >= T0 && now.temp <= T1;
  if (onChart) {
    const nrh = Math.max(R0, now.rh), X = cx(now.temp), Y = cy(nrh), lab = `${city.name} now`;
    ctx.beginPath(); ctx.arc(X, Y, fpx(14), 0, 7); ctx.lineWidth = fpx(3); ctx.strokeStyle = '#f8f7f1'; ctx.stroke();
    ctx.font = `600 ${fpx(14)}px "Host Grotesk", Arial, sans-serif`; ctx.fillStyle = '#f8f7f1';
    const below = Y + fpx(34) < cv.height - pad.b, LY = below ? Y + fpx(34) : Y - fpx(22);
    ctx.textAlign = 'center';
    const LX = Math.max(pad.l + ctx.measureText(lab).width / 2, Math.min(cv.width - 6 - ctx.measureText(lab).width / 2, X));
    ctx.lineWidth = fpx(4); ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(13,36,54,.72)'; ctx.strokeText(lab, LX, LY); ctx.fillText(lab, LX, LY); ctx.textAlign = 'left';
  }
  if (city && now) $('nowNote').textContent = onChart
    ? `The ringed dot is ${city.name} right now.`
    : `${city.name} is at ${f1(now.temp)} °C right now, off this chart's 20 to 50 °C range.`;
  ring(t, rh, '#f8f7f1');
  const tw = H.wetBulb(t, rh), hi = H.heatIndex(t, rh), wb = H.wbgtShade(t, rh), b = H.band(tw);
  $('read').innerHTML = [[f1(tw), 'Wet-bulb °C'], [fHI(t, hi), 'Heat index °C'], [fWB(t, wb), 'Shade WBGT °C']].map(([v, l]) => /\d/.test(v) && !/>/.test(v) ? `<div><b>${v}</b><span>${l}</span></div>` : `<div class="off"><b>${v === 'n/a' ? '–' : v === 'off chart' ? '–' : v}</b><span>${l}<br>${v === 'n/a' ? 'only above 27 °C air' : 'formula out of range'}</span></div>`).join('');
  $('verdict').innerHTML = `<strong>${b.label} risk.</strong> ${esc(b.advice)}`;
  [...$('scale').children].forEach((x) => x.classList.toggle('on', x.dataset.k === b.key));
  stage({ heat: { explore: tw } });
  const other = rh >= 35 ? rh - 30 : rh + 30;
  kick();
  $('compare').textContent = `Same ${t} °C at ${other}% humidity: wet-bulb ${other < rh ? 'drops' : 'rises'} to ${f1(H.wetBulb(t, other))} °C. Sweat only cools you when it can evaporate, which is why humid heat kills at temperatures dry heat does not.`;
}
$('scale').innerHTML = H.BANDS.map((b, i) => `<div data-k="${b.key}" style="background:${BAND[b.key]};color:${inkOn(rgb(BAND[b.key]))}"><b>${b.label}</b>${i ? '≥ ' + H.BANDS[i - 1].max : '< ' + b.max}°</div>`).join('');
cv.addEventListener('click', (e) => {
  const r = cv.getBoundingClientRect();
  const px = ((e.clientX - r.left) / r.width) * cv.width, py = ((e.clientY - r.top) / r.height) * cv.height;
  $('t').value = Math.max(T0, Math.min(T1, Math.round((T0 + ((px - pad.l) / (cv.width - pad.l - pad.r)) * (T1 - T0)) * 2) / 2));
  $('rh').value = Math.max(R0, Math.min(R1, Math.round(R1 - ((py - pad.t) / (cv.height - pad.t - pad.b)) * (R1 - R0))));
  explore();
});
['t', 'rh'].forEach((id) => $(id).addEventListener('input', explore));
// ---------- 3D wet-bulb surface ----------
// The flat map seen from the side: height is wet-bulb, so the 31 and 35 °C limits become contour lines on a slope.
const sv = $('surf'), sc = sv.getContext('2d');
const NT = 24, NR = 19, ZMIN = -0.95;
const gx = (t) => (t - 35) / 15, gy = (rh) => (rh - 52.5) / 47.5, gz = (tw) => ((tw - 27) / 23) * 0.95;
const pts = [];
for (let i = 0; i <= NT; i++) for (let j = 0; j <= NR; j++) {
  const t = T0 + (i / NT) * (T1 - T0), rh = R0 + (j / NR) * (R1 - R0), tw = H.wetBulb(t, rh);
  pts.push([gx(t), gy(rh), gz(tw), tw]);
}
const LIGHT = [-0.45, -0.55, 0.7].map((v, _, a) => v / Math.hypot(...a));
const quads = [];
for (let i = 0; i < NT; i++) for (let j = 0; j < NR; j++) {
  const k = [i * (NR + 1) + j, (i + 1) * (NR + 1) + j, (i + 1) * (NR + 1) + j + 1, i * (NR + 1) + j + 1];
  const [a, b, , d] = k.map((n) => pts[n]);
  // Patch normal from its edges along temperature (u) and humidity (v), lit from the upper left.
  const ux = b[0] - a[0], uz = b[2] - a[2], vy = d[1] - a[1], vz = d[2] - a[2];
  const n = [-uz * vy, -ux * vz, ux * vy], len = Math.hypot(...n);
  const lit = 0.5 + 0.5 * Math.max(0, (n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]) / len);
  const col = ramp(k.reduce((s, n) => s + pts[n][3], 0) / 4).map((v) => Math.round(v * lit));
  quads.push({ k, fill: `rgb(${col.join(',')})` });
}
let yaw = -0.62, elev = 0.5, spin = !matchMedia('(prefers-reduced-motion: reduce)').matches, drag = null;
function drawSurf() {
  const w = sv.clientWidth, h = sv.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(2, devicePixelRatio || 1), f = (n) => Math.round(n * dpr);
  if (sv.width !== Math.round(w * dpr) || sv.height !== Math.round(h * dpr)) { sv.width = Math.round(w * dpr); sv.height = Math.round(h * dpr); }
  const W = sv.width, Hh = sv.height, R = Math.min(W, Hh * 1.25) * 0.265, D = 5;
  const cyw = Math.cos(yaw), syw = Math.sin(yaw), ce = Math.cos(elev), se = Math.sin(elev);
  const pr = (X, Y, Z) => {
    const x1 = X * cyw - Y * syw, y1 = X * syw + Y * cyw, up = y1 * se + Z * ce, dep = y1 * ce - Z * se, s = D / (D + dep);
    return [W / 2 + x1 * s * R, Hh * 0.47 - up * s * R, dep];
  };
  const text = (txt, x, y, align, color = INK(), size = innerWidth < 640 ? 14 : 18) => {
    sc.font = `500 ${f(size)}px "Host Grotesk", Arial, sans-serif`; sc.textAlign = align;
    sc.lineWidth = f(4); sc.lineJoin = 'round'; sc.strokeStyle = cssVar('--sky'); sc.strokeText(txt, x, y);
    sc.fillStyle = color; sc.fillText(txt, x, y);
  };
  const line = (a, b) => { sc.beginPath(); sc.moveTo(a[0], a[1]); sc.lineTo(b[0], b[1]); sc.stroke(); };
  sc.clearRect(0, 0, W, Hh);
  sc.lineWidth = f(1); sc.globalAlpha = 0.4; sc.strokeStyle = INK();
  for (let t = 20; t <= 50; t += 5) line(pr(gx(t), -1, ZMIN), pr(gx(t), 1, ZMIN));
  for (let r = 20; r <= 100; r += 20) line(pr(-1, gy(r), ZMIN), pr(1, gy(r), ZMIN));
  sc.globalAlpha = 1;
  const pp = pts.map((p) => pr(p[0], p[1], p[2]));
  quads.map((q) => ({ q, d: q.k.reduce((s, n) => s + pp[n][2], 0) })).sort((a, b) => b.d - a.d).forEach(({ q }) => {
    sc.beginPath();
    q.k.forEach((n, i) => (i ? sc.lineTo(pp[n][0], pp[n][1]) : sc.moveTo(pp[n][0], pp[n][1])));
    sc.closePath(); sc.fillStyle = q.fill; sc.fill();
    sc.strokeStyle = 'rgba(14,2,24,.35)'; sc.lineWidth = 1; sc.stroke();
  });
  [[31, [f(6), f(5)]], [35, []]].forEach(([lim, dash]) => {
    sc.beginPath();
    let started = false, end = null;
    for (let t = T0; t <= T1; t += 0.5) {
      if (H.wetBulb(t, 100) < lim || H.wetBulb(t, R0) > lim) continue;
      let lo = R0, hi = 100;
      for (let k = 0; k < 24; k++) { const mid = (lo + hi) / 2; if (H.wetBulb(t, mid) > lim) hi = mid; else lo = mid; }
      const q = pr(gx(t), gy(lo), gz(lim) + 0.01);
      started ? sc.lineTo(q[0], q[1]) : (sc.moveTo(q[0], q[1]), started = true);
      if (!end || q[1] < end[1]) end = q;
    }
    sc.setLineDash(dash); sc.strokeStyle = '#f8f7f1'; sc.lineWidth = f(2.5); sc.stroke(); sc.setLineDash([]);
    if (end) text(`${lim} °C`, Math.min(W - f(40), end[0] + f(10)), end[1] - f(8), 'left');
  });
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const tA = mid(pr(-1, -1, ZMIN), pr(1, -1, ZMIN)), hA = mid(pr(1, -1, ZMIN), pr(1, 1, ZMIN));
  text('Air temperature', tA[0], tA[1] + f(22), 'center', INK());
  text('Humidity', hA[0] + f(10), hA[1] + f(22), 'left', INK());
  [[20, -1], [50, -1]].forEach(([t]) => { const q = pr(gx(t), -1, ZMIN); text(`${t}°`, q[0] - f(6), q[1] + f(24), 'right', INK()); });
  [[5], [100]].forEach(([r]) => { const q = pr(1, gy(r), ZMIN); text(`${r}%`, q[0] + f(12), q[1] - f(4), 'left', INK()); });
  if (now && now.temp >= T0 && now.temp <= T1) {
    const nrh = Math.max(R0, now.rh), q = pr(gx(now.temp), gy(nrh), gz(H.wetBulb(now.temp, nrh)));
    sc.beginPath(); sc.arc(q[0], q[1], f(11), 0, 7); sc.lineWidth = f(2); sc.strokeStyle = '#f8f7f1'; sc.stroke();
    text(`${city.name} now`, q[0], q[1] - f(18), 'center');
  }
  const t = +$('t').value, rh = +$('rh').value, tw = H.wetBulb(t, rh);
  const top = pr(gx(t), gy(rh), gz(tw)), foot = pr(gx(t), gy(rh), ZMIN);
  sc.setLineDash([f(3), f(4)]); sc.strokeStyle = 'rgba(255,255,255,.75)'; sc.lineWidth = f(1.5); line(foot, top); sc.setLineDash([]);
  sc.beginPath(); sc.arc(top[0], top[1], f(8), 0, 7); sc.fillStyle = '#f8f7f1'; sc.fill(); sc.lineWidth = f(3); sc.strokeStyle = '#0d2436'; sc.stroke();
  const flip = top[0] + f(innerWidth < 640 ? 130 : 170) > W;
  text(`${f1(tw)}°${innerWidth < 380 ? '' : ' wet-bulb'}`, top[0] + f(flip ? -14 : 14), top[1] + f(5), flip ? 'right' : 'left', INK(), 20);
}
let raf3 = 0, last3 = 0, seen3 = false;
const is3d = () => $('viz').classList.contains('is3d');
function frame(ts) {
  raf3 = 0;
  if (!seen3 || !is3d()) return;
  if (spin && !paused) { yaw += Math.min(50, ts - (last3 || ts)) * 0.00015; last3 = ts; raf3 = requestAnimationFrame(frame); } else last3 = 0;
  drawSurf();
}
function kick() { if (!raf3) raf3 = requestAnimationFrame(frame); }
new IntersectionObserver((es) => { seen3 = es[0].isIntersecting; if (seen3) kick(); }).observe($('viz'));
sv.tabIndex = 0;
sv.addEventListener('pointerdown', (e) => { drag = [e.clientX, e.clientY]; spin = false; sv.setPointerCapture(e.pointerId); });
sv.addEventListener('pointermove', (e) => {
  if (!drag) return;
  yaw += (e.clientX - drag[0]) * 0.01;
  elev = Math.max(0.12, Math.min(1.25, elev + (e.clientY - drag[1]) * 0.006));
  drag = [e.clientX, e.clientY]; kick();
});
['pointerup', 'pointercancel'].forEach((ev) => sv.addEventListener(ev, () => { drag = null; }));
sv.addEventListener('keydown', (e) => {
  const d = { ArrowLeft: [-0.15, 0], ArrowRight: [0.15, 0], ArrowUp: [0, 0.08], ArrowDown: [0, -0.08] }[e.key];
  if (!d) return;
  e.preventDefault(); spin = false;
  yaw += d[0]; elev = Math.max(0.12, Math.min(1.25, elev + d[1])); kick();
});
$('view').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const three = b.dataset.v === '3d';
  $('viz').classList.toggle('is3d', three);
  $('view').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b));
  $('vizHint').textContent = three ? 'Drag to turn it. Height is wet-bulb.' : 'Tap anywhere on the map to read that point.';
  if (three) kick(); else { base = null; explore(); }
});

$('warming').addEventListener('input', update);
['who', 'act'].forEach((id) => {
  const g = $(id);
  g.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', +b.dataset.v === plan[id]));
  g.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    plan[id] = +b.dataset.v;
    g.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    try { localStorage.setItem('hg:plan', JSON.stringify(plan)); } catch (err) {}
    update();
  });
});
document.fonts?.ready.then(() => { base = null; explore(); });
let cvW = 0;
new ResizeObserver(() => { if (Math.abs(cv.clientWidth - cvW) > 40) { cvW = cv.clientWidth; base = null; explore(); } kick(); }).observe(cv);

$('share').addEventListener('click', async () => {
  const b = $('share');
  try { await navigator.clipboard.writeText(location.href); b.textContent = 'Link copied'; }
  catch (e) { b.textContent = location.href; }
  setTimeout(() => { b.textContent = 'Copy link to this city'; }, 2500);
});

// Tap anywhere on the Earth, the flat map or the dot map, for that spot's forecast.
async function pickAt(lat, lon) {
  status('Looking up that spot…');
  let name = `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`, country = '';
  try { const g = await getJSON(`${REV}?latitude=${lat}&longitude=${lon}&localityLanguage=en`); name = g.city || g.locality || name; country = g.countryName || ''; } catch (err) {}
  return pick({ name, country, lat, lon });
}
HG.pick = pick; HG.pickAt = pickAt;

// ---------- Live dot field ----------
// 240 live readings on a 15° grid, interpolated onto a 160 x 35 dot map. Land comes from
// Natural Earth 110m (world-atlas), run-length encoded in base 36: alternating sea and land runs.
const LAND_RLE = 'o,7,1,1,2,2,1,1,1,7,8,g,w,3,5,1,1,o,5,4,e,1,6,r,2,e,6,d,i,a,6,1,1,1n,2,12,3,5,4,9,5,4,b,23,6,x,6,5,8,3,l,6,1,1y,9,4,6,m,5,8,o,2,4,5,2,1k,4,3,f,1,c,n,1,a,l,4,3,1n,7,3,v,w,n,1u,15,s,1,2,m,1s,1,1,15,p,q,h,4,17,2,2,15,m,t,4,6,2,1,18,1,3,5,1,17,k,v,8,8,15,2,2,1,4,19,g,w,c,1,19,4,1,1e,9,5,1,u,1o,1k,7,10,1p,1n,4,3,1,4,1,2,1,n,y,5,9,1,9,1s,8,5,1,2,1,l,q,1,6,7,5,5,6,5,1,1t,4,t,u,b,3,7,6,21,2,2,7,l,t,b,2,8,1,1,2,6,2,1x,c,i,r,m,2,5,2,20,d,q,h,m,3,3,3,2,1,1x,i,m,f,p,3,2,3,1,1,4,2,1,2,1p,k,l,d,s,2,5,2,5,5,2,1,1l,j,m,c,v,2,b,2,1,1,1o,h,m,d,3,1,10,3,2,1,1r,g,m,d,2,2,x,a,e,1,1c,e,o,a,3,3,t,f,1q,d,p,a,3,2,t,i,1o,a,t,8,z,i,1o,9,v,5,12,h,1o,8,23,2,8,6,a,1,1d,7,2h,2,c,2,1c,4,2l,2,9,2,1d,5,2v,2,1e,4,3,1,49,3,32';
const AC = 160, AR = 35, AN = 75, AS = -56, GLON = 24, GLAT = 10, GN = 70, GS = -50;
const landMask = new Uint8Array(AC * AR);
LAND_RLE.split(',').reduce(([i, on], t) => { const n = parseInt(t, 36); if (on) landMask.fill(1, i, i + n); return [i + n, !on]; }, [0, false]);
const av = new Float32Array(AC * AR), fieldCol = [];
let fieldOK = false, fieldPending = false, fieldStart = 0, fieldHover = -1, fieldRaf = 0, fieldSeen = false;
const cellLat = (r) => AN - ((r + 0.5) / AR) * (AN - AS), cellLon = (c) => -180 + ((c + 0.5) / AC) * 360;
const fmtLL = (lat, lon) => `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`;
async function loadField() {
  const lats = [], lons = [], dy = (GN - GS) / (GLAT - 1);
  for (let j = 0; j < GLAT; j++) for (let i = 0; i < GLON; i++) { lats.push(+(GN - j * dy).toFixed(2)); lons.push(-180 + i * 15); }
  const data = await getJSON(`${API}?latitude=${lats.join(',')}&longitude=${lons.join(',')}&current=${VARS}`, maxAge, '/api/world?set=grid');
  const at = getJSON.at, stale = staleNote();
  const g = data.map((d) => H.wetBulb(d.current.temperature_2m, d.current.relative_humidity_2m, d.current.surface_pressure));
  // Bilinear between the four nearest readings, wrapping round the date line.
  const val = (lat, lon) => {
    const y = Math.max(0, Math.min(GLAT - 1.001, (GN - lat) / dy)), x = ((lon + 180) / 15 + GLON) % GLON;
    const j = Math.floor(y), i = Math.floor(x), fy = y - j, fx = x - i, i2 = (i + 1) % GLON, v = (jj, ii) => g[jj * GLON + ii];
    return (v(j, i) * (1 - fx) + v(j, i2) * fx) * (1 - fy) + (v(j + 1, i) * (1 - fx) + v(j + 1, i2) * fx) * fy;
  };
  let landN = 0, warm = 0;
  for (let r = 0; r < AR; r++) for (let c = 0; c < AC; c++) {
    const k = r * AC + c, tw = val(cellLat(r), cellLon(c));
    av[k] = tw;
    fieldCol[k] = landMask[k] ? rampCss(tw) : '#1a4c6c';
    if (landMask[k]) { landN++; if (tw >= 24) warm++; }
  }
  const hi = g.reduce((b, v, i) => (v > g[b] ? i : b), 0);
  $('fieldNum').textContent = `${f1(g[hi])}°`;
  stage({ grid: val, heat: { field: g.reduce((a, v) => a + v, 0) / g.length } });
  $('fieldSub').textContent = `The highest of ${g.length} live wet-bulb readings from Open-Meteo at ${new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} your time, is at ${fmtLL(lats[hi], lons[hi])}. Colours are blended between points. ${Math.round((warm / landN) * 100)}% of land is at moderate heat risk or above.${stale}`;
  fieldOK = true; fieldPending = true;
  kickField();
}
const ac = $('ascii'), ax = ac.getContext('2d');
function drawField(ts) {
  const w = ac.clientWidth;
  if (!w) return;
  // A halftone of the readings lies on the opened Earth: the hotter the air, the bigger the dot. On tall windows the rows stand further apart.
  const dpr = Math.min(2, devicePixelRatio || 1), cw = w / AC, ch = (cw / 0.6) * (innerWidth < innerHeight ? 1.3 : 1), h = Math.round(ch * AR);
  if (ac.style.height !== h + 'px') ac.style.height = h + 'px';
  if (ac.width !== Math.round(w * dpr) || ac.height !== Math.round(h * dpr)) { ac.width = Math.round(w * dpr); ac.height = Math.round(h * dpr); }
  ax.setTransform(dpr, 0, 0, dpr, 0, 0);
  ax.clearRect(0, 0, w, h);
  const noGL = document.documentElement.classList.contains('no-gl');
  if (noGL) for (let k = 0; k < AC * AR; k++) { ax.fillStyle = fieldCol[k]; ax.fillRect((k % AC) * cw, Math.floor(k / AC) * ch, cw + 0.6, ch + 0.6); }
  // Rows arrive from the top when fresh data lands, then the map holds still.
  const rows = calm ? AR : Math.min(AR, Math.floor(((ts - fieldStart) / 1100) * AR)), R = Math.min(cw, ch) * 0.5;
  ax.fillStyle = '#0d2436'; ax.globalAlpha = 0.82; ax.beginPath();
  for (let r = 0; r < rows; r++) for (let c = 0; c < AC; c++) {
    const k = r * AC + c;
    if (!landMask[k]) continue;
    const d = R * (0.18 + 0.78 * Math.max(0, Math.min(1, (av[k] - 4) / 28)));
    ax.moveTo(c * cw + cw / 2 + d, (r + 0.5) * ch); ax.arc(c * cw + cw / 2, (r + 0.5) * ch, d, 0, 7);
  }
  ax.fill();
  ax.fillStyle = '#f8f7f1'; ax.globalAlpha = 0.5; ax.beginPath();
  for (let r = 0; r < rows; r++) for (let c = 0; c < AC; c++) {
    const k = r * AC + c;
    if (landMask[k] || av[k] < 14) continue;
    const d = R * (av[k] >= 24 ? 0.24 : 0.14);
    ax.moveTo(c * cw + cw / 2 + d, (r + 0.5) * ch); ax.arc(c * cw + cw / 2, (r + 0.5) * ch, d, 0, 7);
  }
  ax.fill();
  ax.globalAlpha = 1;
  if (city && rows === AR) {
    const r = ((AN - city.lat) / (AN - AS)) * AR, c = ((((city.lon + 540) % 360) - 180 + 180) / 360) * AC;
    if (r >= 0 && r < AR) {
      const x = c * cw, y = r * ch, q = w < 900 ? 16 : Math.max(18, w * 0.014), lab = `${city.name}${now ? ' ' + f1(now.tw) + '°' : ''}`;
      ax.font = `600 ${q}px "Host Grotesk", Arial, sans-serif`; ax.textBaseline = 'middle'; ax.textAlign = 'left';
      const lw = ax.measureText(lab).width + q * 1.2, right = x + q + lw < w, lx = right ? x + q * 0.9 : x - q * 0.9 - lw, ly = Math.max(0, Math.min(h - q * 2, y - q));
      ax.fillStyle = '#0d2436'; ax.fillRect(lx, ly, lw, q * 2);
      ax.fillStyle = '#f8f7f1'; ax.fillText(lab, lx + q * 0.6, ly + q * 1.02);
      ax.beginPath(); ax.arc(x, y, q * 0.4, 0, 7); ax.fillStyle = '#f8f7f1'; ax.fill(); ax.lineWidth = q * 0.16; ax.strokeStyle = '#0d2436'; ax.stroke();
    }
  }
  if (fieldHover >= 0) {
    ax.strokeStyle = '#0d2436'; ax.lineWidth = 2;
    ax.strokeRect((fieldHover % AC) * cw - 2, Math.floor(fieldHover / AC) * ch - 2, cw + 4, ch + 4);
  }
}
function fieldFrame(ts) {
  fieldRaf = 0;
  if (!fieldOK || !fieldSeen) return;
  if (fieldPending) { fieldStart = ts; fieldPending = false; }
  drawField(ts);
  if (!calm && ts - fieldStart < 1200) fieldRaf = requestAnimationFrame(fieldFrame);
}
function kickField() { if (!fieldRaf) fieldRaf = requestAnimationFrame(fieldFrame); }
new IntersectionObserver((es) => { fieldSeen = es[0].isIntersecting; if (fieldSeen) kickField(); }).observe(ac);
new ResizeObserver(kickField).observe(ac);
window.addEventListener('hg:nogl', kickField);
// On a phone the map is wider than the window; it starts at the selected city and can be pushed sideways.
function centreField() { const b = ac.parentElement; if (city && b.scrollWidth > b.clientWidth + 4) b.scrollLeft = ((city.lon + 180) / 360) * b.scrollWidth - b.clientWidth / 2; }
const cellAt = (e) => {
  const b = ac.getBoundingClientRect(), c = Math.floor(((e.clientX - b.left) / b.width) * AC), r = Math.floor(((e.clientY - b.top) / b.height) * AR);
  return c >= 0 && c < AC && r >= 0 && r < AR ? r * AC + c : -1;
};
ac.addEventListener('pointermove', (e) => {
  const k = cellAt(e);
  if (!fieldOK || k === fieldHover) return;
  fieldHover = k;
  if (k >= 0) {
    const r = Math.floor(k / AC), c = k % AC;
    $('fieldRead').textContent = `${fmtLL(cellLat(r), cellLon(c))} · about ${f1(av[k])} °C wet-bulb · ${H.band(av[k]).label} · ${landMask[k] ? 'land' : 'sea'}`;
  }
  kickField();
});
ac.addEventListener('pointerleave', () => { fieldHover = -1; kickField(); });
ac.addEventListener('click', (e) => {
  const k = cellAt(e);
  if (k < 0) return;
  goTo(document.querySelector('.city'));
  pickAt(+cellLat(Math.floor(k / AC)).toFixed(2), +cellLon(k % AC).toFixed(2));
});

// ---------- Live UV and air quality ----------
async function extras(c) {
  const box = $('nowExtra');
  box.innerHTML = '';
  try {
    const a = (await getJSON(`${AQ}?latitude=${c.lat}&longitude=${c.lon}&current=uv_index,pm2_5,us_aqi&timezone=auto`)).current;
    if (city !== c) return;
    const uv = a.uv_index, aqi = a.us_aqi;
    const uvL = uv == null ? '' : uv < 3 ? 'Low' : uv < 6 ? 'Moderate' : uv < 8 ? 'High' : uv < 11 ? 'Very high' : 'Extreme';
    const aqL = aqi == null ? '' : aqi <= 50 ? 'Good' : aqi <= 100 ? 'Moderate' : aqi <= 150 ? 'Sensitive' : 'Unhealthy';
    box.innerHTML = [[uv == null ? '–' : f1(uv), `UV index, ${uvL.toLowerCase()}`], [aqi == null ? '–' : Math.round(aqi), `US air quality index, ${aqL === 'Sensitive' ? 'unhealthy for sensitive groups' : aqL.toLowerCase()}`], [a.pm2_5 == null ? '–' : Math.round(a.pm2_5), 'PM2.5, µg/m³']]
      .map(([v, l]) => `<div class="fig"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  } catch (e) { box.innerHTML = ''; }
}

// ---------- Climate projection (CMIP6 via Open-Meteo Climate API) ----------
let savedClimate;
async function projection(c) {
  $('futTitle').textContent = 'Loading 90 years of climate model data…';
  $('futSub').textContent = ''; $('cols').innerHTML = ''; $('futNote').textContent = '';
  const key = `hgp:${c.lat.toFixed(2)},${c.lon.toFixed(2)}`;
  let dec = null;
  try { dec = JSON.parse(localStorage.getItem(key)); } catch (e) {}
  // The model run never changes, so the 50 cities ship as a saved file. Any other place asks the climate service.
  if (!dec) dec = (await (savedClimate ||= fetch('climate.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({}))))[key.slice(4)] || null;
  if (!dec) {
    try {
      const d = (await getJSON(`${CLIM}?latitude=${c.lat}&longitude=${c.lon}&start_date=1960-01-01&end_date=2049-12-31&models=EC_Earth3P_HR&daily=temperature_2m_max,relative_humidity_2m_min`, 0, near('climate', c))).daily;
      dec = HG_CLIMATE.decades(d, H);
      try { localStorage.setItem(key, JSON.stringify(dec)); } catch (e) {}
    } catch (e) {
      if (city === c) $('futTitle').textContent = `Climate projection unavailable right now (${e.message}).`;
      return;
    }
  }
  if (city !== c || !dec.length) return;
  stage({ heat: { future: dec[dec.length - 1].max } });
  const a = dec[0], b = dec[dec.length - 1], top = Math.max(10, ...dec.map((x) => x.hi));
  const r = (x) => Math.round(x);
  const none = dec.every((x) => x.hi < 0.05);
  document.querySelector('.future').classList.toggle('empty', none);
  if (none) {
    $('futTitle').textContent = `${c.name}: no high-risk heat days in the model, 1960s to 2040s`;
    $('futSub').textContent = `The daily peak wet-bulb never reaches 26 °C in any decade. Hottest modelled wet-bulb: ${f1(a.max)} °C in the ${a.s}s, ${f1(b.max)} °C in the ${b.s}s. Try a humid city such as Bangkok, Dhaka or Jakarta to see the trend.`;
    $('futNote').textContent = 'Source: EC-Earth3P-HR global climate model (CMIP6 HighResMIP), downscaled by the Open-Meteo Climate API.';
    return;
  }
  const mult = a.hi >= 1 ? b.hi / a.hi : 0;
  $('futTitle').textContent = r(b.hi) > r(a.hi)
    ? `${c.name}: ${r(a.hi)} → ${r(b.hi)} high-risk heat days a year${mult >= 1.5 ? `, ${mult.toFixed(1)}× the 1960s` : ''}`
    : `${c.name}: about ${r(b.hi)} high-risk heat days a year, little change since the 1960s`;
  $('futSub').textContent = `Days when the daily peak wet-bulb reaches 26 °C or more, averaged per decade from the ${a.s}s to the ${b.s}s. Severe days (28 °C or more): ${f1(a.sev)} → ${f1(b.sev)} a year. Hottest modelled wet-bulb: ${f1(a.max)} °C in the ${a.s}s, ${f1(b.max)} °C in the ${b.s}s.`;
  $('cols').innerHTML = dec.map((x, i) => `<div class="col${i === 0 || i === dec.length - 1 ? ' end' : ''}"><div class="bar-hi" style="height:${(x.hi / top) * 100}%"><div class="v">${r(x.hi)}</div><div class="bar-sev" style="height:${x.hi ? (x.sev / x.hi) * 100 : 0}%"></div></div>
    <div class="yr">${x.s}s</div></div>`).join('');
  $('futNote').textContent = `Source: EC-Earth3P-HR global climate model (CMIP6 HighResMIP), downscaled by the Open-Meteo Climate API. Each day's peak wet-bulb pairs the day's maximum temperature with its minimum humidity, which is a conservative estimate: the true peak can be higher. One model run, so read the trend rather than any single decade.`;
}

// ---------- Search and location ----------
// Compares names without case or accents, so "bogota" matches "Bogotá".
const plain = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
async function searchCity(q) {
  // A sampled city keeps the same coordinates everywhere: ranking, link, search and saved projection.
  const known = CITIES.find((c) => plain(c.name) === plain(q));
  if (known) { await pick(known); return true; }
  status(`Searching for ${q}…`);
  const j = await getJSON(`${GEO}?name=${encodeURIComponent(q)}&count=1`);
  const g = j.results && j.results[0];
  if (!g) { status(`No city called “${q}” found. Try another spelling.`, true); return false; }
  await pick({ name: g.name, country: g.country || '', lat: g.latitude, lon: g.longitude });
  return true;
}
$('find').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('q').value.trim();
  if (!q) return;
  try { if (await searchCity(q)) goTo(document.querySelector('.city')); }
  catch (err) { status(`Search failed (${err.message}). Check your connection and try again.`, true); }
});
$('locate').addEventListener('click', () => {
  if (!navigator.geolocation) { status('This browser cannot share location. Search for your city instead.', true); return; }
  status('Finding you…');
  navigator.geolocation.getCurrentPosition(async (p) => {
    const lat = +p.coords.latitude.toFixed(3), lon = +p.coords.longitude.toFixed(3);
    let name = 'Your location', country = '';
    try { const g = await getJSON(`${REV}?latitude=${lat}&longitude=${lon}&localityLanguage=en`); name = g.city || g.locality || name; country = g.countryName || ''; } catch (e) {}
    await pick({ name, country, lat, lon });
    goTo(document.querySelector('.city'));
  }, () => status('Location permission was declined. Search for your city instead.', true), { timeout: 10000 });
});

// Visible Retry button for sections that failed to load.
function retryBtn(fn) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'retry'; b.textContent = 'Retry';
  b.addEventListener('click', () => { b.disabled = true; b.textContent = 'Retrying…'; fn(); });
  return b;
}
function worldFail(e) {
  $('rankSub').textContent = `Live sampling failed (${e.message}). `;
  $('rankSub').append(retryBtn(() => loadWorld().catch(worldFail)));
}
$('again').addEventListener('click', () => { HG.scrollTo(0); $('q').focus({ preventScroll: true }); });
stage({ land: { mask: landMask, cols: AC, rows: AR, north: AN, south: AS } });
// ---------- Boot ----------
(async () => {
  explore();
  const want = new URLSearchParams(location.search).get('city');
  let top = null;
  try { top = await loadWorld(); }
  catch (e) { worldFail(e); }
  // The same 240 readings colour the Earth and the planet map. Failures get a visible Retry.
  const fieldTry = () => loadField().catch((e) => { $('fieldSub').textContent = `The live field could not load (${e.message}). `; $('fieldSub').append(retryBtn(fieldTry)); });
  fieldTry();
  try {
    if (want && await searchCity(want)) return;
  } catch (e) {}
  await pick(top || CITIES.find((c) => c.name === 'Rio de Janeiro'));
})();
}
