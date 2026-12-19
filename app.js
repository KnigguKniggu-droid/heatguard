{
const H = window.Heat;
const $ = (id) => document.getElementById(id);
const API = 'https://api.open-meteo.com/v1/forecast';
const GEO = 'https://geocoding-api.open-meteo.com/v1/search';
const REV = 'https://api.bigdatacloud.net/data/reverse-geocode-client';
const AQ = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const CLIM = 'https://climate-api.open-meteo.com/v1/climate';
const VARS = 'temperature_2m,relative_humidity_2m,surface_pressure';
const BAND = { low: '#f2d66b', moderate: '#f6a23a', high: '#ec6a2a', severe: '#d12f1c', extreme: '#8e1430', lethal: '#3b0a1c' };
const DARK_TEXT = { low: 1, moderate: 1, high: 1 };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f1 = (x) => x.toFixed(1);
const hhmm = (t) => t.slice(11, 16);
// Heat index is a regression fitted to the NWS chart (air >= 27 °C, up to ~58 °C); outside that it means nothing.
const fHI = (t, hi) => t < 27 ? 'n/a' : hi > 58 ? '> 58' : f1(hi);
// Shade WBGT cannot exceed air temperature; when the BoM approximation says it does, it is out of range.
const fWB = (t, wb) => wb > t ? 'off chart' : f1(wb);
const wday = (d) => new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });
const wdayLong = (d) => new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'long' });

// 50 cities across the world's hot and humid belts, both hemispheres.
const CITIES = window.HG_CITIES.map(([name, country, lat, lon]) => ({ name, country, lat, lon }));

// Continuous colour scale for wet-bulb, shared by map, legend and explorer.
const STOPS = [[14, '#2c3e66'], [18, '#4f8aa8'], [22, '#f2d66b'], [25, '#f6a23a'], [27, '#ec6a2a'], [29.5, '#d12f1c'], [32.5, '#8e1430'], [36, '#3b0a1c']];
const rgb = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
function ramp(tw) {
  if (tw <= STOPS[0][0]) return rgb(STOPS[0][1]);
  for (let i = 1; i < STOPS.length; i++) {
    if (tw <= STOPS[i][0]) {
      const [a, ca] = STOPS[i - 1], [b, cb] = STOPS[i], f = (tw - a) / (b - a), A = rgb(ca), B = rgb(cb);
      return A.map((v, k) => Math.round(v + (B[k] - v) * f));
    }
  }
  return rgb(STOPS[STOPS.length - 1][1]);
}
const rampCss = (tw) => `rgb(${ramp(tw).join(',')})`;

let city = null, hours = [], now = null, ranked = [], markers = {};
// Personal planning limit: starts at the ~31 °C measured limit (Vecellio et al., 2022) and steps
// down for vulnerability and exertion, which both cut how much heat the body can shed.
// These steps are HeatGuard's planning rule, not clinical thresholds.
const plan = { who: 0, act: 0 };
try { Object.assign(plan, JSON.parse(localStorage.getItem('hg:plan')) || {}); } catch (e) {}
const limit = () => 31 - plan.who - plan.act;
const daylightUnder = (hs, lim) => hs.filter((h) => { const hr = +h.time.slice(11, 13); return hr >= 6 && hr < 20 && h.tw < lim; }).length;

function status(msg, err) { const s = $('status'); s.textContent = msg; s.classList.toggle('err', !!err); }

// Smooth scrolling (Lenis), off for readers who ask for less motion.
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const lenis = window.Lenis && !calm ? new Lenis({ autoRaf: true, lerp: 0.09 }) : null;
const goTo = (el) => (lenis ? lenis.scrollTo(el, { offset: -56 }) : el.scrollIntoView());
// The cover text drifts up a little faster than the page, so the map seems to sit further back.
const panel = document.querySelector('.hero-panel');
if (lenis) lenis.on('scroll', ({ scroll }) => {
  panel.style.transform = innerWidth > 640 && scroll < innerHeight ? `translate3d(0, ${(-scroll * 0.18).toFixed(1)}px, 0)` : '';
});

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

// Every request, cached or live, is written to the feed under the character field.
const SRC = { 'api.open-meteo.com': 'forecast', 'geocoding-api.open-meteo.com': 'geocode', 'air-quality-api.open-meteo.com': 'air', 'climate-api.open-meteo.com': 'climate', 'api.bigdatacloud.net': 'revgeo', 'ensemble-api.open-meteo.com': 'ensemble' };
const feedLog = [];
function logFetch(url, res) {
  const u = new URL(url), n = (u.searchParams.get('latitude') || '').split(',').length;
  const t = new Date().toLocaleTimeString('en-GB', { hour12: false });
  feedLog.unshift(`${t} ${(SRC[u.hostname] || u.hostname).padEnd(8)} ${String(n).padStart(3)} pt  ${res}`);
  feedLog.length = Math.min(feedLog.length, 4);
  $('feed').innerHTML = feedLog.map((l, i) => (i ? esc(l) : `<b>${esc(l)}</b>`)).join('\n');
}

// Responses are cached for 10 minutes so reloads don't spend the free API's rate limit.
let maxAge = 600000; // lowered briefly by the auto-refresh so it skips the cache
// Path of the shared cache for one place.
const near = (set, c) => `/api/world?set=${set}&lat=${(+c.lat).toFixed(2)}&lon=${(+c.lon).toFixed(2)}`;
async function getJSON(url, ttl = maxAge, proxy) {
  const key = 'hg:' + url;
  const read = () => { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } };
  getJSON.stale = false;
  if (ttl) { const c = read(); if (c && Date.now() - c.at < ttl) { getJSON.at = c.at; logFetch(url, `cache ${Math.round((Date.now() - c.at) / 60000)}m`); return c.data; } }
  bar.start();
  const t0 = performance.now();
  // One attempt with a 12 s timeout. Returns the parsed body or throws.
  const attempt = async (u) => {
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 12000);
    try {
      const r = await fetch(u, { signal: ac.signal });
      logFetch(url, `${r.status} ${Math.round(performance.now() - t0)}ms`);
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
    if (c && c.data) { getJSON.at = c.at; getJSON.stale = true; logFetch(url, `stale ${ageText(c.at)}`); return c.data; }
    throw e;
  } finally { bar.end(); }
}
const ageText = (at) => { const m = Math.round((Date.now() - at) / 60000); return m < 60 ? `${m} min old` : `${Math.round(m / 60)} h old`; };
// Visible note when getJSON had to serve saved data.
const staleNote = () => (getJSON.stale ? ` Live update failed, showing saved data (${ageText(getJSON.at)}).` : '');

// ---------- Live world map ----------
const world = L.map('world', { zoomControl: false, scrollWheelZoom: false, zoomSnap: 0.25, wheelPxPerZoomLevel: 90, worldCopyJump: true, attributionControl: true, minZoom: 2 });
L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 16, attribution: 'Basemap © Esri, HERE, Garmin, © OpenStreetMap contributors'
}).addTo(world);
L.control.zoom({ position: 'topright' }).addTo(world);
// Wheel zoom turns on once you grab the map, so the page still scrolls past the hero.
// While it is on, the map keeps the wheel to itself instead of passing it to the smooth scroller.
world.on('mousedown focus', () => { world.scrollWheelZoom.enable(); world.getContainer().setAttribute('data-lenis-prevent', ''); });
world.getContainer().addEventListener('mouseleave', () => { world.scrollWheelZoom.disable(); world.getContainer().removeAttribute('data-lenis-prevent'); });
function frameWorld() {
  const wide = innerWidth > 900;
  world.setView(wide ? [-24, 40] : [5, 80], wide ? 2.4 : 1.4, { animate: false });
}
frameWorld();
addEventListener('resize', () => world.invalidateSize());

(function legend() {
  const lo = STOPS[0][0], hi = STOPS[STOPS.length - 1][0], pos = (v) => ((v - lo) / (hi - lo)) * 100;
  document.querySelector('.ramp').style.background = `linear-gradient(90deg, ${STOPS.map(([v, c]) => `${c} ${pos(v)}%`).join(',')})`;
  const t = document.querySelector('.ticks');
  t.style.position = 'relative'; t.style.height = '18px';
  t.innerHTML = [20, 24, 28, 31, 35].map((v) => `<b style="position:absolute;left:${pos(v)}%;transform:translateX(-50%)">${v}°</b>`).join('');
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
  if (layer) layer.remove();
  layer = L.layerGroup().addTo(world);
  ranked.forEach((c) => {
    if (c.tw >= 20) L.circleMarker([c.lat, c.lon], { radius: 10 + (c.tw - 20) * 3.2, stroke: false, fillColor: rampCss(c.tw), fillOpacity: 0.22, interactive: false, className: 'halo' }).addTo(layer);
  });
  ranked.forEach((c, i) => {
    const m = L.circleMarker([c.lat, c.lon], {
      radius: 5 + Math.max(0, c.tw - 14) * 0.55, color: c.tw >= 28 ? '#fff' : rampCss(c.tw), weight: c.tw >= 28 ? 2 : 1,
      fillColor: rampCss(c.tw), fillOpacity: 0.9, className: 'glow', bubblingMouseEvents: false
    }).addTo(layer);
    m.bindTooltip(`<b>${f1(c.tw)} °C</b> wet-bulb<br>${esc(c.name)}, ${esc(c.country)}<br>${f1(c.temp)} °C air · ${c.rh}% humidity · ${hhmm(c.local)} local`, { className: 'wb', direction: 'top', offset: [0, -6] });
    m.on('click', () => { pick(c, { fly: true }); });
    const el = m.getElement && m.getElement(); if (el) { el.style.animationDelay = `${(49 - i) * 25}ms`; el.setAttribute('tabindex', '-1'); }
    markers[c.name] = m;
  });

  const top = ranked[0];
  // Hand the live cities to the 3D globe module (globe.js), which may load before or after this point.
  window.HG = { ranked, ramp, pick, land: { mask: landMask, cols: AC, rows: AR, north: AN, south: AS } };
  window.dispatchEvent(new CustomEvent('hg:cities', { detail: window.HG }));
  $('rankTitle').textContent = `50 cities, ranked by how close they are to the limit`;
  if (!city) heroStat(top); else heroCards();
  $('rankSub').textContent = `${f1(top.tw)} °C wet-bulb · live from 50 cities · ${new Date(lastAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} your time · tap a city for its forecast${staleNote()}`;
  // Bars share the map's 14 to 36 °C scale, with the 31° and 35° limits marked on every track.
  const pos = (v) => Math.max(2, Math.min(100, ((v - 14) / (36 - 14)) * 100));
  $('rank').innerHTML = ranked.slice(0, 12).map((c, i) => `
    <button class="bar" type="button" data-name="${esc(c.name)}">
      <i>${i + 1}</i><span>${esc(c.name)}<small>${esc(c.country)}</small></span>
      <div class="track"><div class="fill" style="width:${pos(c.tw)}%;background-size:${(10000 / pos(c.tw)).toFixed(1)}% 100%;animation-delay:${i * 50}ms"></div><em style="left:${pos(31)}%"></em><em class="l35" style="left:${pos(35)}%"></em></div>
      <b>${f1(c.tw)}°<small>${c.tw < 31 ? `${f1(31 - c.tw)}° to 31°` : 'over 31°'}</small></b>
    </button>`).join('');
  $('rankScale').innerHTML = `<span style="left:${pos(31)}%">31° healthy-adult limit</span><span style="left:${pos(35)}%">35°</span>`;
  ticker();
  return top;
}

// ---------- Live ticker and auto-refresh ----------
let layer = null, lastAt = 0;
function ticker() {
  const items = ranked.map((c) => `<span><i class="sw" style="background:${rampCss(c.tw)}"></i>${esc(c.name)} <b>${f1(c.tw)}°</b>${f1(c.temp)} °C · ${c.rh}%</span>`).join('');
  $('tkTrack').innerHTML = items + items; // two copies so the loop is seamless
  $('ticker').hidden = false;
  age();
}
function age() {
  if (!lastAt) return;
  const m = Math.floor((Date.now() - lastAt) / 60000);
  $('tkAge').textContent = `${m ? `Updated ${m} min ago` : 'Updated just now'} · refreshes every 10 min`;
}
$('tkBtn').addEventListener('click', () => {
  const on = $('ticker').classList.toggle('paused');
  $('tkBtn').setAttribute('aria-pressed', on); $('tkBtn').textContent = on ? 'Play' : 'Pause';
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

// ---------- Cover readout: follows whichever city is selected ----------
const posW = (v) => Math.max(0, Math.min(100, ((v - 14) / (36 - 14)) * 100));
$('hs31').style.left = posW(31) + '%'; $('hs35').style.left = posW(35) + '%';
const sameCity = (a, b) => a && b && a.name === b.name && Math.abs(a.lat - b.lat) < 0.01;
let hsShown = null, rollRaf = 0;
function heroStat(c) {
  const i = ranked.findIndex((x) => sameCity(x, c));
  $('hsK').textContent = i === 0 ? 'Closest to the limit right now' : i > 0 ? `Selected · #${i + 1} of ${ranked.length} cities right now` : 'Selected spot, right now';
  $('hsName').textContent = c.country ? `${c.name}, ${c.country}` : c.name;
  $('heroStat').hidden = false;
  if (i >= 0) hsPage = Math.floor(i / 3);
  heroCards();
  if (c.tw == null) { $('heroStat').classList.add('wait'); $('hsMeta').textContent = 'Fetching the live reading…'; return; }
  $('heroStat').classList.remove('wait');
  const gap = 31 - c.tw;
  $('hsMeta').textContent = `${f1(c.temp)} °C air · ${c.rh}% humidity · ${gap > 0 ? `${f1(gap)}° below` : `${f1(-gap)}° over`} the 31° limit`;
  $('hsDot').style.left = posW(c.tw) + '%';
  $('hsDot').style.background = rampCss(c.tw);
  rollTo(c.tw);
  setHeat(c.tw);
}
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
// The page accent is the selected city's wet-bulb colour: nav, glow, live dot and sparks all follow it.
function setHeat(tw) {
  const [r, g, b] = ramp(tw), lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  document.documentElement.style.setProperty('--heat', `rgb(${r},${g},${b})`);
  document.documentElement.style.setProperty('--heat-ink', lum > 0.42 ? '#1a0905' : '#ffffff');
  embers.tint(tw);
}
$('hsCity').addEventListener('click', () => goTo(document.querySelector('.city')));

// Three ranked cities at a time, paged with the arrows. Picking one swaps the whole cover to it.
let hsPage = 0;
function heroCards(dir = 0) {
  if (!ranked.length) return;
  const pages = Math.ceil(ranked.length / 3);
  hsPage = (hsPage + pages) % pages;
  const list = ranked.slice(hsPage * 3, hsPage * 3 + 3);
  $('hsPage').textContent = `Ranked live · ${hsPage * 3 + 1} to ${hsPage * 3 + list.length} of ${ranked.length}`;
  $('hsCards').style.setProperty('--dir', dir || 1);
  $('hsCards').innerHTML = list.map((c, j) => `<button type="button" class="hs-card" data-name="${esc(c.name)}" aria-pressed="${!!sameCity(c, city)}" style="--c:${rampCss(c.tw)};--j:${dir ? j : 0}"><i>#${hsPage * 3 + j + 1}</i><b>${f1(c.tw)}°</b><span>${esc(c.name)}</span></button>`).join('');
  $('hsPick').hidden = false;
}
$('hsPrev').addEventListener('click', () => { hsPage--; heroCards(-1); });
$('hsNext').addEventListener('click', () => { hsPage++; heroCards(1); });
$('hsCards').addEventListener('click', (e) => {
  const b = e.target.closest('.hs-card');
  const c = b && ranked.find((x) => x.name === b.dataset.name);
  if (c && !sameCity(c, city)) pick(c, { fly: true });
});

// ---------- Heat sparks over the cover ----------
// Sparks rise off the map in the selected city's wet-bulb colour: hotter air sends up more of them, faster.
// They shy away from the pointer. On a city switch they are drawn into the city, change colour, and burst back out.
const embers = (() => {
  const cvs = $('embers'), g = cvs.getContext('2d'), hero = document.querySelector('.hero'), side = $('heroSide');
  const P = [];
  let W = 0, Hh = 0, dpr = 1, raf = 0, seen = true, last = 0, tw = 24, next = null, col = [255, 140, 90];
  let mx = -1e4, my = -1e4, pull = null, tx = 0, ty = 0, cx = 0, cy = 0;
  const count = () => Math.round(Math.max(26, Math.min(150, 26 + (tw - 14) * 6)));
  const lit = (v) => ramp(v).map((c) => Math.round(c + (255 - c) * 0.3));
  const spawn = (p, anywhere) => Object.assign(p, { x: Math.random() * W, y: anywhere ? Math.random() * Hh : Hh + 8, vx: 0, vy: 0, r: 0.6 + Math.random() * 1.8, life: 0, max: 5 + Math.random() * 7, ph: Math.random() * 6.3 });
  function size() { dpr = Math.min(2, devicePixelRatio || 1); W = hero.clientWidth; Hh = hero.clientHeight; cvs.width = Math.round(W * dpr); cvs.height = Math.round(Hh * dpr); }
  function frame(t) {
    raf = 0;
    if (!seen || document.hidden) { last = 0; return; }
    const dt = Math.min(0.05, (t - (last || t)) / 1000); last = t;
    const n = count();
    while (P.length < n) P.push(spawn({}, true));
    P.length = Math.min(P.length, n);
    const rise = 16 + Math.max(0, tw - 14) * 3.4, pulling = pull && t < pull.until;
    if (pull && !pulling) {
      // Burst: every spark is flung away from the city, now in the new colour.
      P.forEach((p) => { const a = Math.atan2(p.y - pull.y, p.x - pull.x) + (Math.random() - 0.5) * 1.2, v = 160 + Math.random() * 460; p.vx = Math.cos(a) * v; p.vy = Math.sin(a) * v; });
      pull = null;
      if (next != null) { tw = next; col = lit(tw); next = null; }
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, Hh);
    g.globalCompositeOperation = 'lighter';
    for (const p of P) {
      p.life += dt;
      if (pulling) { p.vx += (pull.x - p.x) * 14 * dt; p.vy += (pull.y - p.y) * 14 * dt; p.vx *= 0.9; p.vy *= 0.9; }
      else {
        p.vx *= 0.95; p.vy *= 0.95;
        const dx = p.x - mx, dy = p.y - my, d = Math.hypot(dx, dy);
        if (d < 150 && d > 0.1) { const f = (150 - d) / 150; p.vx += (dx / d) * f * 1100 * dt; p.vy += (dy / d) * f * 1100 * dt; }
      }
      p.x += (p.vx + (pulling ? 0 : Math.sin(p.life * 1.3 + p.ph) * 14)) * dt;
      p.y += (p.vy - (pulling ? 0 : rise * (0.6 + p.r * 0.3))) * dt;
      if (!pulling && (p.y < -12 || p.life > p.max || p.x < -30 || p.x > W + 30)) { spawn(p); continue; }
      const a = Math.max(0, Math.min(1, p.life / 0.8, (p.max - p.life) / 1.2)) * 0.8;
      g.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${(a * 0.22).toFixed(3)})`;
      g.beginPath(); g.arc(p.x, p.y, p.r * 3.4, 0, 7); g.fill();
      g.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${a.toFixed(3)})`;
      g.beginPath(); g.arc(p.x, p.y, p.r, 0, 7); g.fill();
    }
    g.globalCompositeOperation = 'source-over';
    // The readout panel leans a few degrees toward the pointer.
    if (innerWidth > 900) {
      cx += (tx - cx) * 0.08; cy += (ty - cy) * 0.08;
      side.style.transform = `perspective(900px) rotateY(${(cx * 7).toFixed(2)}deg) rotateX(${(-cy * 5).toFixed(2)}deg)`;
    } else side.style.transform = '';
    raf = requestAnimationFrame(frame);
  }
  const kick = () => { if (!calm && !raf) raf = requestAnimationFrame(frame); };
  if (!calm) {
    size();
    new ResizeObserver(size).observe(hero);
    new IntersectionObserver((es) => { seen = es[0].isIntersecting; kick(); }).observe(hero);
    document.addEventListener('visibilitychange', kick);
    hero.addEventListener('pointermove', (e) => {
      const b = hero.getBoundingClientRect();
      mx = e.clientX - b.left; my = e.clientY - b.top;
      tx = mx / b.width - 0.5; ty = my / b.height - 0.5;
    });
    hero.addEventListener('pointerleave', () => { mx = my = -1e4; tx = ty = 0; });
    kick();
  }
  return {
    tint(v) { if (pull) next = v; else { tw = v; col = lit(v); } },
    pull(x, y) { if (calm || !seen) return; pull = { x, y, until: performance.now() + 620 }; kick(); }
  };
})();

// ---------- Section nav ----------
const navLinks = [...document.querySelectorAll('#nav a, .brand')];
navLinks.forEach((a) => a.addEventListener('click', (e) => {
  const t = document.querySelector(a.getAttribute('href'));
  if (!t) return;
  e.preventDefault();
  if (lenis && t.id === 'top') lenis.scrollTo(0); else goTo(t);
}));
const navIO = new IntersectionObserver((es) => es.forEach((e) => {
  if (!e.isIntersecting) return;
  document.querySelectorAll('#nav a').forEach((a) => (a.getAttribute('href') === '#' + e.target.id ? a.setAttribute('aria-current', 'location') : a.removeAttribute('aria-current')));
}), { rootMargin: '-45% 0px -50% 0px' });
document.querySelectorAll('#nav a').forEach((a) => navIO.observe(document.querySelector(a.getAttribute('href'))));
navIO.observe(document.querySelector('.hero'));
const topbar = $('topbar');
addEventListener('scroll', () => topbar.classList.toggle('scrolled', scrollY > 40), { passive: true });

// ---------- City forecast ----------
let sel = null;
async function pick(c, opt = {}) {
  city = c;
  if (sel) sel.remove();
  sel = L.circleMarker([c.lat, c.lon], { radius: 16, color: '#fff', weight: 2, fill: false, className: 'sel-ring', interactive: false }).addTo(world);
  if (opt.fly) {
    // On wide screens the text panel covers the lower half, so the city is flown into the open upper half.
    const z = Math.max(Math.ceil(world.getZoom()), 5), dy = innerWidth > 640 ? world.getSize().y * 0.2 : 0;
    world.flyTo(world.unproject(world.project([c.lat, c.lon], z).add([0, dy]), z), z, { duration: 1.1 });
    // The sparks converge where the city will land once the map has flown there.
    const m = world.getContainer().getBoundingClientRect(), h = document.querySelector('.hero').getBoundingClientRect(), sz = world.getSize();
    embers.pull(m.left - h.left + sz.x / 2, m.top - h.top + sz.y / 2 - dy);
  }
  heroStat(c);
  ensLoad(c);
  status(`Loading live forecast for ${c.name}…`);
  $('headline').classList.add('skeleton');
  document.querySelectorAll('.bar').forEach((b) => b.setAttribute('aria-pressed', b.dataset.name === c.name));
  try {
    const d = await getJSON(`${API}?latitude=${c.lat}&longitude=${c.lon}&hourly=${VARS}&current=${VARS}&forecast_days=7&timezone=auto`, maxAge, near('forecast', c));
    if (city !== c) return;
    city.data = d;
    const cur = d.current;
    now = { time: cur.time, temp: cur.temperature_2m, rh: cur.relative_humidity_2m, tw: H.wetBulb(cur.temperature_2m, cur.relative_humidity_2m, cur.surface_pressure) };
    now.band = H.band(now.tw);
    heroStat({ ...c, tw: now.tw, temp: now.temp, rh: now.rh });
    status(`Live forecast for ${c.name}, updated ${hhmm(cur.time)} local time.`);
    try { history.replaceState(null, '', `?city=${encodeURIComponent(c.name)}`); } catch (e) {}
    if (opt.fly && markers[c.name] && sameCity(c, ranked.find((x) => x.name === c.name)) && innerWidth > 900) markers[c.name].openTooltip();
    update();
    explore();
    kickField();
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
  const W = svg.clientWidth || 600, Ht = 64, l = 38, r = 8, t = 6, b = 4, inner = W - l - r, base = Ht - b, ph = base - t;
  const idx = new Map(hours.map((h, i) => [h.time, i]));
  const xi = (i) => l + (i / (hours.length - 1)) * inner, bw = Math.max(1, inner / hours.length - 0.6);
  let s = [100, 50, 0].map((v) => `<text x="${l - 8}" y="${base - ph * v / 100 + 4}" text-anchor="end" font-size="11" fill="currentColor" opacity=".7">${v}%</text><line x1="${l}" x2="${W - r}" y1="${base - ph * v / 100}" y2="${base - ph * v / 100}" stroke="currentColor" opacity="${v === 50 ? .14 : .08}"/>`).join('');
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
  const text = !top ? `No forecast runs available for the ${lim} °C limit.`
    : top.over === 0 ? `No forecast run passes ${lim} °C this week (${top.n} runs checked).`
    : `Highest chance of passing ${lim} °C: ${pct}%, ${wdayLong(top.time.slice(0, 10))} ${hhmm(top.time)} (${top.over} of ${top.n} forecast runs)`;
  read.textContent = text;
  svg.setAttribute('aria-label', `Share of ${members} forecast runs at or above ${lim} °C wet-bulb, hour by hour for 7 days. ${text}`);
}
document.addEventListener('click', (e) => { if (e.target.id === 'ensRetry' && city) { ensLoad(city); } });
new ResizeObserver(() => { if (ens.state === 'ok') ensRender(); }).observe($('ensStrip'));

function update() {
  if (!city || !city.data) return;
  const w = +$('warming').value;
  $('warmOut').textContent = w ? `+${w} °C warmer, same humidity` : `Today's climate`;
  hours = H.enrich(city.data.hourly, city.data.elevation, w);
  // Summaries look ahead only, so "safest time today" never points at an hour that has passed.
  const ahead = hours.filter((h) => !now || h.time >= now.time.slice(0, 13));
  const days = H.daily(ahead);
  const peak = ahead.reduce((a, b) => (b.tw > a.tw ? b : a));
  const risky = ahead.filter((h) => h.tw >= 28).length;
  const tag = w ? ` with ${w} °C of warming` : '';
  $('place').textContent = `${city.name}${city.country ? ', ' + city.country : ''}`;
  $('headline').textContent = risky
    ? `${risky} hour${risky > 1 ? 's' : ''} of severe heat risk this week${tag}`
    : peak.tw >= 26 ? `High heat risk, but below severe, this week${tag}` : `No dangerous heat this week${tag}`;
  $('sub').textContent = `The worst hour is ${wdayLong(peak.time.slice(0, 10))} at ${hhmm(peak.time)}: ${f1(peak.temp)} °C air at ${peak.rh}% humidity makes a wet-bulb of ${f1(peak.tw)} °C. ${peak.band.advice}`;
  const today = days[0];
  const bestEnd = (b) => String(+b.start.slice(11, 13) + 2).padStart(2, '0') + ':00';
  $('figs').innerHTML = [
    [`${f1(peak.tw)}°`, `Peak wet-bulb this week · ${peak.band.label}`, BAND[peak.band.key]],
    [peak.temp < 27 ? '–' : `${fHI(peak.temp, peak.hi)}°`, peak.temp < 27 ? 'Heat index (only defined above 27 °C air)' : 'Heat index at the same hour'],
    [`${risky} h`, 'Severe risk or worse (wet-bulb ≥ 28 °C)', risky ? BAND.severe : null],
    today.peak.tw < 24 ? ['Any', 'Time outside today: no heat risk'] : [today.best ? hhmm(today.best.start) : '–', today.best ? `Coolest time outside today, until ${bestEnd(today.best)}` : 'No daytime hours left today']
  ].map(([v, l, c]) => `<div class="fig"><b${c ? ` style="color:${c}"` : ''}>${v}</b><span>${l}</span></div>`).join('');
  // The section takes on the colour of the week's worst hour, and shifts as the warming slider moves.
  $('cityTop').style.setProperty('--glow', BAND[peak.band.key] + '40');
  const lim = limit(), over = ahead.filter((h) => h.tw >= lim);
  week(days, ahead, lim, bestEnd);
  $('planOut').innerHTML = `Your planning limit: <b>${lim} °C wet-bulb</b>. ${over.length
    ? `${over.length} of the next ${ahead.length} hours go over it, first on ${esc(wday(over[0].time.slice(0, 10)))} at ${hhmm(over[0].time)}.`
    : `No hour in the next 7 days goes over it.`}`;
  gauge();
  draw();
  hoursCity = city;
  ensRender();
}

// Week grid: 7 rows of 24 hours. The same hours as the chart, so pointing at a square reads it there.
let weekRenders = 0;
function week(days, ahead, lim, bestEnd) {
  const nowKey = now ? now.time.slice(0, 13) : '';
  const byDay = {};
  hours.forEach((h, i) => { (byDay[h.time.slice(0, 10)] ||= []).push([h, i]); });
  const ticks = [0, 6, 12, 18].map((t) => `<span style="grid-column:${t + 1}">${String(t).padStart(2, '0')}:00</span>`).join('');
  let html = `<div class="wk-row wk-top"><span></span><div class="wk-cells wk-ticks">${ticks}</div><span></span></div>`;
  Object.entries(byDay).forEach(([date, hs], di) => {
    const d = days.find((x) => x.date === date);
    const best = d && d.best && d.peak.tw >= 24 ? +d.best.start.slice(11, 13) : -9;
    const okH = daylightUnder(ahead.filter((h) => h.time.startsWith(date)), lim);
    const cells = hs.map(([h, i]) => {
      const hr = +h.time.slice(11, 13), past = nowKey && h.time.slice(0, 13) < nowKey;
      const cls = [past && 'past', h.tw >= lim && !past && 'over', (hr === best || hr === best + 1) && 'best', h.time.slice(0, 13) === nowKey && 'now', hr === best && 'b0', hr === best + 1 && 'b1'].filter(Boolean).join(' ');
      return `<i data-i="${i}" class="${cls}" style="background:${rampCss(h.tw)};animation-delay:${(hr + di * 3) * 16}ms"></i>`;
    }).join('');
    const sum = d
      ? `<i class="sw" style="background:${BAND[d.band.key]}"></i><b>${f1(d.peak.tw)}°</b> peak at ${hhmm(d.peak.time)}<br>${best >= 0 ? `coolest ${hhmm(d.best.start)}–${bestEnd(d.best)}` : 'no heat risk'} · ${okH} h OK`
      : '<span class="mute">passed</span>';
    html += `<div class="wk-row"><b class="wk-day">${esc(wday(date))}</b><div class="wk-cells">${cells}</div><span class="wk-sum">${sum}</span></div>`;
  });
  $('week').innerHTML = html;
  if (weekRenders++ && document.querySelector('.week-card.in')) $('week').classList.add('settled');
  const worst = days.reduce((a, b) => (b.peak.tw > a.peak.tw ? b : a));
  $('week').setAttribute('aria-label', `Wet-bulb for every hour of the next 7 days. Worst day ${wdayLong(worst.date)}, peaking at ${f1(worst.peak.tw)} °C at ${hhmm(worst.peak.time)}. ${ahead.filter((h) => h.tw >= lim).length} hours over your ${lim} °C planning limit.`);
}
$('week').addEventListener('pointerover', (e) => {
  const c = e.target.closest('i[data-i]');
  if (!c) return;
  $('week').querySelectorAll('i.on').forEach((x) => x.classList.remove('on'));
  c.classList.add('on');
  showHour(+c.dataset.i);
});

function gauge() {
  const lo = 10, hi = 36, cx = 120, cy = 124, r = 96;
  const ang = (v) => Math.PI * (1 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo));
  const pt = (v, rr) => [cx + rr * Math.cos(ang(v)), cy - rr * Math.sin(ang(v))];
  const arc = (a, b, col) => { const [x1, y1] = pt(a, r), [x2, y2] = pt(b, r); return `<path d="M${x1} ${y1} A${r} ${r} 0 0 1 ${x2} ${y2}" stroke="${col}" stroke-width="16" fill="none"/>`; };
  const segs = [[lo, 24, 'low'], [24, 26, 'moderate'], [26, 28, 'high'], [28, 31, 'severe'], [31, 35, 'extreme'], [35, hi, 'lethal']];
  let s = segs.map(([a, b, k]) => arc(a, b, BAND[k])).join('');
  const [nx, ny] = pt(now.tw, r);
  s += `<circle cx="${nx}" cy="${ny}" r="13" fill="#fff" stroke="#0d0709" stroke-width="4"/>`;
  s += `<text x="${cx}" y="${cy - 8}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-weight="700" font-size="42" fill="currentColor">${f1(now.tw)}°</text>`;
  s += `<text x="${cx}" y="${cy + 16}" text-anchor="middle" font-size="13" fill="currentColor" opacity=".78">wet-bulb now</text>`;
  [[lo, '10'], [31, '31'], [35, '35']].filter(([v]) => Math.abs(Math.min(hi, Math.max(lo, now.tw)) - v) > 2.5).forEach(([v, l]) => { const [x, y] = pt(v, r + 16); s += `<text x="${x}" y="${y + 4}" text-anchor="middle" font-size="11" fill="currentColor" opacity=".78">${l}</text>`; });
  $('gauge').innerHTML = s;
  $('gaugeCap').innerHTML = `<i class="sw" style="background:${BAND[now.band.key]}"></i><b>${now.band.label} risk</b> · ${f1(now.temp)} °C air, ${now.rh}% humidity${+$('warming').value ? ' · measured today, before warming' : ''}`;
}

// ---------- Hourly chart ----------
const svg = $('chart');
// Limit and now lines are drawn in lighter reds than the band colours so they read on the dark page.
const LIMC = '#ff8a7a', NOWC = '#ff9a6b';
let geom = null;
function draw() {
  if (!hours.length) return;
  const W = svg.clientWidth, Ht = svg.clientHeight, m = { l: 38, r: 8, t: 14, b: 30 };
  const maxT = Math.max(...hours.map((h) => h.temp)), minW = Math.min(...hours.map((h) => h.tw));
  const y0 = Math.floor(Math.min(16, minW - 1)), y1 = Math.ceil(Math.max(37, maxT + 1));
  const x = (i) => m.l + (i / (hours.length - 1)) * (W - m.l - m.r);
  const y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * (Ht - m.t - m.b);
  geom = { x, y, m, W, Ht };
  const bands = [[24, 26, 'moderate'], [26, 28, 'high'], [28, 31, 'severe'], [31, 35, 'extreme'], [35, y1, 'lethal']];
  let s = `<defs><linearGradient id="tw" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${y(y1)}" y2="${y(y0)}">${STOPS.slice().reverse().map(([v, c]) => `<stop offset="${Math.max(0, Math.min(100, ((y1 - v) / (y1 - y0)) * 100))}%" stop-color="${c}"/>`).join('')}</linearGradient>
    <linearGradient id="area" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#ec6a2a" stop-opacity=".28"/><stop offset="1" stop-color="#ec6a2a" stop-opacity="0"/></linearGradient></defs>`;
  s += bands.map(([a, b, k]) => `<rect x="${m.l}" width="${W - m.l - m.r}" y="${y(Math.min(b, y1))}" height="${y(a) - y(Math.min(b, y1))}" fill="${BAND[k]}" opacity=".12"/>`).join('');
  for (let v = Math.ceil(y0 / 4) * 4; v <= y1; v += 4) s += `<text x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end" font-size="12" fill="currentColor" opacity=".78">${v}°</text>`;
  hours.forEach((h, i) => { if (h.time.endsWith('T00:00') && i) s += `<line x1="${x(i)}" x2="${x(i)}" y1="${m.t}" y2="${Ht - m.b}" stroke="currentColor" opacity=".1"/>`; });
  const narrow = W < 600;
  H.daily(hours).forEach((d) => {
    const i = hours.findIndex((h) => h.time === d.date + 'T12:00');
    const lab = narrow ? new Date(d.date + 'T12:00').toLocaleDateString(undefined, { weekday: 'short' }) : wday(d.date);
    if (i >= 0) s += `<text x="${x(i)}" y="${Ht - 8}" text-anchor="middle" font-size="12" font-weight="600" fill="currentColor" opacity=".85">${esc(lab)}</text>`;
  });
  [[31, W < 600 ? '31° wet-bulb limit' : '31° wet-bulb limit, healthy adults', '6 5'], [35, W < 600 ? '35° survival limit' : '35° wet-bulb survival limit', '']].forEach(([v, l, dash]) => {
    if (v <= y1) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" stroke="${LIMC}" stroke-width="1.5" ${dash ? `stroke-dasharray="${dash}"` : ''}/><text x="${W - m.r - 4}" y="${y(v) - 6}" text-anchor="end" font-size="12" font-weight="600" fill="${LIMC}">${l}</text>`;
  });
  const lim = limit();
  if (lim < 31 && lim >= y0) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(lim)}" y2="${y(lim)}" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2 4" opacity=".75"/><text x="${m.l + 6}" y="${y(lim) - 6}" font-size="12" font-weight="700" fill="currentColor" opacity=".8">Your limit · ${lim}°</text>`;
  const twPts = hours.map((h, i) => `${x(i)},${y(h.tw)}`).join(' ');
  s += `<polygon points="${x(0)},${y(y0)} ${twPts} ${x(hours.length - 1)},${y(y0)}" fill="url(#area)"/>`;
  s += `<polyline fill="none" stroke="currentColor" stroke-width="1.5" opacity=".3" stroke-linejoin="round" points="${hours.map((h, i) => `${x(i)},${y(h.temp)}`).join(' ')}"/>`;
  s += `<polyline fill="none" stroke="url(#tw)" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round" points="${twPts}" style="stroke:url(#tw)"/>`;
  hours.forEach((h, i) => { if (h.tw >= 28) s += `<circle cx="${x(i)}" cy="${y(h.tw)}" r="3.5" fill="${BAND[h.band.key]}"/>`; });
  const ni = now ? hours.findIndex((h) => h.time.slice(0, 13) === now.time.slice(0, 13)) : -1;
  if (ni >= 0) s += `<line x1="${x(ni)}" x2="${x(ni)}" y1="${m.t}" y2="${Ht - m.b}" stroke="${NOWC}" stroke-width="1.5"/><text x="${x(ni) + 5}" y="${m.t + 10}" font-size="12" font-weight="700" fill="${NOWC}">Now</text>`;
  s += `<line id="cur" y1="${m.t}" y2="${Ht - m.b}" stroke="currentColor" opacity="0"/><circle id="curDot" r="6" fill="#fff" stroke="currentColor" stroke-width="2.5" opacity="0"/>`;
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
  cur.setAttribute('x1', geom.x(i)); cur.setAttribute('x2', geom.x(i)); cur.setAttribute('opacity', '.35');
  dot.setAttribute('cx', geom.x(i)); dot.setAttribute('cy', geom.y(h.tw)); dot.setAttribute('opacity', '1');
  $('tip').innerHTML = `<b>${esc(wday(h.time.slice(0, 10)))} ${hhmm(h.time)}</b> · wet-bulb <b style="color:${BAND[h.band.key]}">${f1(h.tw)} °C ${h.band.label}</b> · air ${f1(h.temp)} °C · humidity ${h.rh}% · heat index ${fHI(h.temp, h.hi)}${h.temp < 27 || h.hi > 58 ? '' : ' °C'} · shade WBGT ${fWB(h.temp, h.wbgt)}${h.wbgt > h.temp ? '' : ' °C'}`;
}

// ---------- Explorer ----------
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
let base = null;
function paintBase() {
  fit();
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
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.setLineDash(dash); ctx.stroke(); ctx.setLineDash([]);
    ctx.font = `700 ${fpx(15)}px "JetBrains Mono", monospace`; ctx.fillStyle = '#fff'; ctx.textAlign = 'right';
    const tx = Math.min(lx - fpx(14), cv.width - pad.r - fpx(14)), ty = Math.max(ly - fpx(16), fpx(26));
    ctx.lineWidth = fpx(4); ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(18,8,11,.55)'; ctx.strokeText(`${lim} °C`, tx, ty); ctx.fillText(`${lim} °C`, tx, ty); ctx.textAlign = 'left';
  });
  ctx.fillStyle = '#b9a29a'; ctx.font = `${fpx(14)}px "JetBrains Mono", monospace`; ctx.textAlign = 'center';
  for (let t = 20; t <= 50; t += 5) ctx.fillText(`${t}°`, cx(t), cv.height - fpx(20));
  ctx.fillText('Air temperature (°C)', pad.l + (cv.width - pad.l - pad.r) / 2, cv.height - 3);
  ctx.textAlign = 'right';
  for (let r = 20; r <= 100; r += 20) ctx.fillText(`${r}%`, pad.l - 8, cy(r) + fpx(5));
  ctx.textAlign = 'left';
  base = ctx.getImageData(0, 0, cv.width, cv.height);
}
function ring(t, rh, fill, label) {
  ctx.beginPath(); ctx.arc(cx(t), cy(rh), fpx(10), 0, 7); ctx.fillStyle = fill; ctx.fill();
  ctx.lineWidth = fpx(3); ctx.strokeStyle = '#12080b'; ctx.stroke();
  if (label) {
    ctx.font = `700 ${fpx(14)}px "JetBrains Mono", monospace`; ctx.fillStyle = '#fff';
    const X = cx(t) + 16, txt = label;
    ctx.textAlign = X + ctx.measureText(txt).width > cv.width - 6 ? 'right' : 'left';
    ctx.fillText(txt, ctx.textAlign === 'right' ? cx(t) - 16 : X, cy(rh) + 5);
    ctx.textAlign = 'left';
  }
}
function explore() {
  const t = +$('t').value, rh = +$('rh').value;
  $('tOut').textContent = `${t} °C`; $('rhOut').textContent = `${rh}%`;
  if (!base) paintBase(); else ctx.putImageData(base, 0, 0);
  const onChart = now && now.temp >= T0 && now.temp <= T1;
  if (onChart) {
    const nrh = Math.max(R0, now.rh), X = cx(now.temp), Y = cy(nrh), lab = `${city.name} now`;
    ctx.beginPath(); ctx.arc(X, Y, fpx(14), 0, 7); ctx.lineWidth = fpx(2); ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.font = `700 ${fpx(14)}px "JetBrains Mono", monospace`; ctx.fillStyle = '#fff';
    const below = Y + fpx(34) < cv.height - pad.b, LY = below ? Y + fpx(34) : Y - fpx(22);
    ctx.textAlign = 'center';
    const LX = Math.max(pad.l + ctx.measureText(lab).width / 2, Math.min(cv.width - 6 - ctx.measureText(lab).width / 2, X));
    ctx.lineWidth = fpx(4); ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(18,8,11,.7)'; ctx.strokeText(lab, LX, LY); ctx.fillText(lab, LX, LY); ctx.textAlign = 'left';
  }
  if (city && now) $('nowNote').textContent = onChart
    ? `The ringed dot is ${city.name} right now.`
    : `${city.name} is at ${f1(now.temp)} °C right now, off this chart's 20 to 50 °C range.`;
  ring(t, rh, '#fff');
  const tw = H.wetBulb(t, rh), hi = H.heatIndex(t, rh), wb = H.wbgtShade(t, rh), b = H.band(tw);
  $('read').innerHTML = [[f1(tw), 'Wet-bulb °C'], [fHI(t, hi), 'Heat index °C'], [fWB(t, wb), 'Shade WBGT °C']].map(([v, l]) => /\d/.test(v) && !/>/.test(v) ? `<div><b>${v}</b><span>${l}</span></div>` : `<div class="off"><b>${v === 'n/a' ? '–' : v === 'off chart' ? '–' : v}</b><span>${l}<br>${v === 'n/a' ? 'only above 27 °C air' : 'formula out of range'}</span></div>`).join('');
  const v = $('verdict');
  v.style.background = BAND[b.key]; v.style.color = DARK_TEXT[b.key] ? '#1c1311' : '#fff';
  v.innerHTML = `<strong>${b.label} risk.</strong> ${esc(b.advice)}`;
  const other = rh >= 35 ? rh - 30 : rh + 30;
  kick();
  $('compare').textContent = `Same ${t} °C at ${other}% humidity: wet-bulb ${other < rh ? 'drops' : 'rises'} to ${f1(H.wetBulb(t, other))} °C. Sweat only cools you when it can evaporate, which is why humid heat kills at temperatures dry heat does not.`;
}
$('scale').innerHTML = H.BANDS.map((b, i) => `<div style="border-color:${BAND[b.key]}">${b.label}<br>${i ? '≥ ' + H.BANDS[i - 1].max : '< ' + b.max}°</div>`).join('');
cv.addEventListener('click', (e) => {
  const r = cv.getBoundingClientRect();
  const px = ((e.clientX - r.left) / r.width) * cv.width, py = ((e.clientY - r.top) / r.height) * cv.height;
  $('t').value = Math.max(T0, Math.min(T1, Math.round((T0 + ((px - pad.l) / (cv.width - pad.l - pad.r)) * (T1 - T0)) * 2) / 2));
  $('rh').value = Math.max(R0, Math.min(R1, Math.round(R1 - ((py - pad.t) / (cv.height - pad.t - pad.b)) * (R1 - R0))));
  explore();
});
['t', 'rh'].forEach((id) => $(id).addEventListener('input', explore));
// ---------- 3D wet-bulb surface ----------
// The flat map seen from the side: height is wet-bulb, so the 31 and 35 °C limits become contour lines on a slope.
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
  const W = sv.width, Hh = sv.height, R = Math.min(W, Hh * 1.25) * 0.215, D = 5;
  const cyw = Math.cos(yaw), syw = Math.sin(yaw), ce = Math.cos(elev), se = Math.sin(elev);
  const pr = (X, Y, Z) => {
    const x1 = X * cyw - Y * syw, y1 = X * syw + Y * cyw, up = y1 * se + Z * ce, dep = y1 * ce - Z * se, s = D / (D + dep);
    return [W / 2 + x1 * s * R, Hh * 0.47 - up * s * R, dep];
  };
  const text = (txt, x, y, align, color = '#fff', size = 13) => {
    sc.font = `600 ${f(size)}px "JetBrains Mono", monospace`; sc.textAlign = align;
    sc.lineWidth = f(4); sc.lineJoin = 'round'; sc.strokeStyle = 'rgba(13,7,9,.85)'; sc.strokeText(txt, x, y);
    sc.fillStyle = color; sc.fillText(txt, x, y);
  };
  const line = (a, b) => { sc.beginPath(); sc.moveTo(a[0], a[1]); sc.lineTo(b[0], b[1]); sc.stroke(); };
  sc.clearRect(0, 0, W, Hh);
  sc.lineWidth = 1; sc.strokeStyle = 'rgba(244,235,229,.13)';
  for (let t = 20; t <= 50; t += 5) line(pr(gx(t), -1, ZMIN), pr(gx(t), 1, ZMIN));
  for (let r = 20; r <= 100; r += 20) line(pr(-1, gy(r), ZMIN), pr(1, gy(r), ZMIN));
  const pp = pts.map((p) => pr(p[0], p[1], p[2]));
  quads.map((q) => ({ q, d: q.k.reduce((s, n) => s + pp[n][2], 0) })).sort((a, b) => b.d - a.d).forEach(({ q }) => {
    sc.beginPath();
    q.k.forEach((n, i) => (i ? sc.lineTo(pp[n][0], pp[n][1]) : sc.moveTo(pp[n][0], pp[n][1])));
    sc.closePath(); sc.fillStyle = q.fill; sc.fill();
    sc.strokeStyle = 'rgba(13,7,9,.3)'; sc.lineWidth = 1; sc.stroke();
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
    sc.setLineDash(dash); sc.strokeStyle = '#fff'; sc.lineWidth = f(2.5); sc.stroke(); sc.setLineDash([]);
    if (end) text(`${lim} °C`, Math.min(W - f(40), end[0] + f(10)), end[1] - f(8), 'left');
  });
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const tA = mid(pr(-1, -1, ZMIN), pr(1, -1, ZMIN)), hA = mid(pr(1, -1, ZMIN), pr(1, 1, ZMIN));
  text('Air temperature', tA[0], tA[1] + f(22), 'center', '#b9a29a');
  text('Humidity', hA[0] + f(10), hA[1] + f(22), 'left', '#b9a29a');
  [[20, -1], [50, -1]].forEach(([t]) => { const q = pr(gx(t), -1, ZMIN); text(`${t}°`, q[0], q[1] + f(20), 'center', '#b9a29a', 12); });
  [[5], [100]].forEach(([r]) => { const q = pr(1, gy(r), ZMIN); text(`${r}%`, q[0] + f(8), q[1] + f(4), 'left', '#b9a29a', 12); });
  if (now && now.temp >= T0 && now.temp <= T1) {
    const nrh = Math.max(R0, now.rh), q = pr(gx(now.temp), gy(nrh), gz(H.wetBulb(now.temp, nrh)));
    sc.beginPath(); sc.arc(q[0], q[1], f(11), 0, 7); sc.lineWidth = f(2); sc.strokeStyle = '#fff'; sc.stroke();
    text(`${city.name} now`, q[0], q[1] - f(18), 'center');
  }
  const t = +$('t').value, rh = +$('rh').value, tw = H.wetBulb(t, rh);
  const top = pr(gx(t), gy(rh), gz(tw)), foot = pr(gx(t), gy(rh), ZMIN);
  sc.setLineDash([f(3), f(4)]); sc.strokeStyle = 'rgba(255,255,255,.75)'; sc.lineWidth = f(1.5); line(foot, top); sc.setLineDash([]);
  sc.beginPath(); sc.arc(top[0], top[1], f(8), 0, 7); sc.fillStyle = '#fff'; sc.fill(); sc.lineWidth = f(3); sc.strokeStyle = '#0d0709'; sc.stroke();
  text(`${f1(tw)}° wet-bulb`, top[0] + f(14), top[1] + f(5), 'left', '#fff', 14);
}
let raf3 = 0, last3 = 0, seen3 = false;
const is3d = () => $('viz').classList.contains('is3d');
function frame(ts) {
  raf3 = 0;
  if (!seen3 || !is3d()) return;
  if (spin) { yaw += Math.min(50, ts - (last3 || ts)) * 0.00015; last3 = ts; raf3 = requestAnimationFrame(frame); } else last3 = 0;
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

// Tap anywhere on the map, or on the character field, for that spot's forecast.
async function pickAt(lat, lon) {
  status('Looking up that spot…');
  let name = `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`, country = '';
  try { const g = await getJSON(`${REV}?latitude=${lat}&longitude=${lon}&localityLanguage=en`); name = g.city || g.locality || name; country = g.countryName || ''; } catch (err) {}
  return pick({ name, country, lat, lon }, { fly: true });
}
world.on('click', (e) => pickAt(+e.latlng.lat.toFixed(3), +(((e.latlng.lng + 540) % 360) - 180).toFixed(3)));

// ---------- Live character field ----------
// 240 live readings on a 15° grid, interpolated onto a 160 x 35 character map. Land comes from
// Natural Earth 110m (world-atlas), run-length encoded in base 36: alternating sea and land runs.
const LAND_RLE = 'o,7,1,1,2,2,1,1,1,7,8,g,w,3,5,1,1,o,5,4,e,1,6,r,2,e,6,d,i,a,6,1,1,1n,2,12,3,5,4,9,5,4,b,23,6,x,6,5,8,3,l,6,1,1y,9,4,6,m,5,8,o,2,4,5,2,1k,4,3,f,1,c,n,1,a,l,4,3,1n,7,3,v,w,n,1u,15,s,1,2,m,1s,1,1,15,p,q,h,4,17,2,2,15,m,t,4,6,2,1,18,1,3,5,1,17,k,v,8,8,15,2,2,1,4,19,g,w,c,1,19,4,1,1e,9,5,1,u,1o,1k,7,10,1p,1n,4,3,1,4,1,2,1,n,y,5,9,1,9,1s,8,5,1,2,1,l,q,1,6,7,5,5,6,5,1,1t,4,t,u,b,3,7,6,21,2,2,7,l,t,b,2,8,1,1,2,6,2,1x,c,i,r,m,2,5,2,20,d,q,h,m,3,3,3,2,1,1x,i,m,f,p,3,2,3,1,1,4,2,1,2,1p,k,l,d,s,2,5,2,5,5,2,1,1l,j,m,c,v,2,b,2,1,1,1o,h,m,d,3,1,10,3,2,1,1r,g,m,d,2,2,x,a,e,1,1c,e,o,a,3,3,t,f,1q,d,p,a,3,2,t,i,1o,a,t,8,z,i,1o,9,v,5,12,h,1o,8,23,2,8,6,a,1,1d,7,2h,2,c,2,1c,4,2l,2,9,2,1d,5,2v,2,1e,4,3,1,49,3,32';
const AC = 160, AR = 35, AN = 75, AS = -56, GLON = 24, GLAT = 10, GN = 70, GS = -50;
const landMask = new Uint8Array(AC * AR);
LAND_RLE.split(',').reduce(([i, on], t) => { const n = parseInt(t, 36); if (on) landMask.fill(1, i, i + n); return [i + n, !on]; }, [0, false]);
const GLYPH = ' .:-=+*#%@';
const av = new Float32Array(AC * AR), fieldCol = [];
let fieldOK = false, fieldPending = false, fieldStart = 0, fieldHover = -1, fieldRaf = 0, fieldSeen = false, fieldLast = 0;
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
    fieldCol[k] = landMask[k] && tw < 14 ? 'rgb(92,112,160)' : rampCss(tw);
    if (landMask[k]) { landN++; if (tw >= 24) warm++; }
  }
  const hi = g.reduce((b, v, i) => (v > g[b] ? i : b), 0);
  $('fieldSub').textContent = `${g.length} live readings from Open-Meteo at ${new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} your time, blended between points. Highest: ${f1(g[hi])} °C wet-bulb at ${fmtLL(lats[hi], lons[hi])}. ${Math.round((warm / landN) * 100)}% of land is at moderate heat risk or above.${stale}`;
  fieldOK = true; fieldPending = true;
  kickField();
}
const ac = $('ascii'), ax = ac.getContext('2d');
function drawField(ts) {
  const w = ac.clientWidth;
  if (!w) return;
  const dpr = Math.min(2, devicePixelRatio || 1), cw = w / AC, ch = cw / 0.6, h = Math.round(ch * AR);
  if (ac.style.height !== h + 'px') ac.style.height = h + 'px';
  if (ac.width !== Math.round(w * dpr) || ac.height !== Math.round(h * dpr)) { ac.width = Math.round(w * dpr); ac.height = Math.round(h * dpr); }
  ax.setTransform(dpr, 0, 0, dpr, 0, 0);
  ax.clearRect(0, 0, w, h);
  ax.font = `500 ${ch}px "JetBrains Mono", monospace`; ax.textBaseline = 'top'; ax.textAlign = 'left';
  // Rows sweep in from the top when fresh data lands; hot land keeps flickering, like air over a road.
  const rows = calm ? AR : Math.min(AR, Math.floor(((ts - fieldStart) / 1100) * AR));
  for (let r = 0; r < rows; r++) for (let c = 0; c < AC; c++) {
    const k = r * AC + c, tw = av[k];
    let g;
    if (landMask[k]) {
      let lv = Math.max(1, Math.min(9, Math.round((tw - 4) / 3)));
      if (!calm && tw >= 20 && Math.random() < (tw - 18) * 0.012) lv = Math.max(1, Math.min(9, lv + (Math.random() < 0.5 ? -1 : 1)));
      g = GLYPH[lv]; ax.globalAlpha = 1;
    } else {
      if (tw < 14) continue;
      g = tw >= 24 ? ':' : '·'; ax.globalAlpha = 0.4;
    }
    ax.fillStyle = fieldCol[k];
    ax.fillText(g, c * cw, r * ch);
  }
  ax.globalAlpha = 1;
  if (rows < AR) { ax.fillStyle = '#ff8a63'; for (let c = 0; c < AC; c++) if (Math.random() < 0.55) ax.fillText(GLYPH[1 + Math.floor(Math.random() * 9)], c * cw, rows * ch); }
  if (city && rows === AR) {
    const r = Math.floor(((AN - city.lat) / (AN - AS)) * AR), c = Math.floor(((((city.lon + 540) % 360) - 180 + 180) / 360) * AC);
    if (r >= 0 && r < AR) {
      const x = c * cw, y = r * ch, fs = Math.max(11, ch), lab = `${city.name}${now ? ' ' + f1(now.tw) + '°' : ''}`;
      ax.fillStyle = '#0d0709'; ax.fillRect(x - cw * 0.3, y, cw * 1.6, ch);
      if (calm || Math.floor(ts / 450) % 2) { ax.fillStyle = '#fff'; ax.font = `700 ${ch}px "JetBrains Mono", monospace`; ax.fillText('@', x, y); }
      ax.font = `700 ${fs}px "JetBrains Mono", monospace`;
      const lw = ax.measureText(lab).width, right = x + cw * 2 + lw + 8 < w, lx = right ? x + cw * 2 : x - cw - lw - 8, ly = Math.min(h - fs - 4, Math.max(0, y + ch / 2 - fs / 2 - 2));
      ax.fillStyle = 'rgba(13,7,9,.85)'; ax.fillRect(lx, ly, lw + 8, fs + 4);
      ax.fillStyle = '#fff'; ax.fillText(lab, lx + 4, ly + 2);
    }
  }
  if (fieldHover >= 0) {
    ax.strokeStyle = '#fff'; ax.lineWidth = 1.5;
    ax.strokeRect((fieldHover % AC) * cw - 1, Math.floor(fieldHover / AC) * ch - 1, cw + 2, ch + 2);
  }
}
function fieldFrame(ts) {
  fieldRaf = 0;
  if (!fieldOK || !fieldSeen) return;
  if (fieldPending) { fieldStart = ts; fieldPending = false; }
  if (calm || ts - fieldLast > 80 || ts - fieldStart < 1200) { fieldLast = ts; drawField(ts); }
  if (!calm) fieldRaf = requestAnimationFrame(fieldFrame);
}
function kickField() { if (!fieldRaf) fieldRaf = requestAnimationFrame(fieldFrame); }
new IntersectionObserver((es) => { fieldSeen = es[0].isIntersecting; if (fieldSeen) kickField(); }).observe(ac);
new ResizeObserver(kickField).observe(ac);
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
    $('fieldRead').textContent = `${fmtLL(cellLat(r), cellLon(c))} · about ${f1(av[k])} °C wet-bulb · ${H.band(av[k]).label} · ${landMask[k] ? 'land' : 'sea'}`;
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
    box.innerHTML = [[uv == null ? '–' : f1(uv), `UV · ${uvL}`], [aqi == null ? '–' : Math.round(aqi), `AQI · ${aqL}`], [a.pm2_5 == null ? '–' : Math.round(a.pm2_5), 'PM2.5 µg']]
      .map(([v, l]) => `<div><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  } catch (e) { box.innerHTML = ''; }
}

// ---------- Climate projection (CMIP6 via Open-Meteo Climate API) ----------
async function projection(c) {
  $('futTitle').textContent = 'Loading 90 years of climate model data…';
  $('futSub').textContent = ''; $('cols').innerHTML = ''; $('futNote').textContent = '';
  const key = `hgp:${c.lat.toFixed(2)},${c.lon.toFixed(2)}`;
  let dec = null;
  try { dec = JSON.parse(localStorage.getItem(key)); } catch (e) {}
  if (!dec) {
    try {
      const d = (await getJSON(`${CLIM}?latitude=${c.lat}&longitude=${c.lon}&start_date=1960-01-01&end_date=2049-12-31&models=EC_Earth3P_HR&daily=temperature_2m_max,relative_humidity_2m_min`, 0, near('climate', c))).daily;
      const yrs = {};
      d.time.forEach((t, i) => {
        const T = d.temperature_2m_max[i], R = d.relative_humidity_2m_min[i];
        if (T == null || R == null) return;
        const y = (yrs[t.slice(0, 4)] ||= { hi: 0, sev: 0, max: -99 });
        const tw = H.wetBulb(T, R);
        if (tw >= 26) y.hi++;
        if (tw >= 28) y.sev++;
        if (tw > y.max) y.max = tw;
      });
      dec = [];
      for (let s = 1960; s < 2050; s += 10) {
        const ys = Object.entries(yrs).filter(([y]) => +y >= s && +y < s + 10).map(([, v]) => v);
        if (!ys.length) continue;
        dec.push({ s, hi: ys.reduce((a, v) => a + v.hi, 0) / ys.length, sev: ys.reduce((a, v) => a + v.sev, 0) / ys.length, max: Math.max(...ys.map((v) => v.max)) });
      }
      try { localStorage.setItem(key, JSON.stringify(dec)); } catch (e) {}
    } catch (e) {
      if (city === c) $('futTitle').textContent = `Climate projection unavailable right now (${e.message}).`;
      return;
    }
  }
  if (city !== c || !dec.length) return;
  const a = dec[0], b = dec[dec.length - 1], top = Math.max(10, ...dec.map((x) => x.hi));
  const r = (x) => Math.round(x);
  const none = dec.every((x) => x.hi < 0.05);
  document.querySelector('.future').classList.toggle('empty', none);
  if (none) {
    $('futTitle').textContent = `${c.name}: no high-risk heat days in the model, 1960s to 2040s`;
    $('futSub').textContent = `The daily peak wet-bulb never reaches 26 °C in any decade. Hottest modelled wet-bulb: ${f1(a.max)} °C in the ${a.s}s, ${f1(b.max)} °C in the ${b.s}s. Try a humid city such as Bangkok, Dhaka or Jakarta to see the trend.`;
    $('futNote').textContent = 'Source: EC-Earth3P-HR global climate model (CMIP6 HighResMIP), downscaled by the Open-Meteo Climate API.';
    return;
  }
  const mult = a.hi >= 1 ? b.hi / a.hi : 0;
  $('futTitle').textContent = r(b.hi) > r(a.hi)
    ? `${c.name}: ${r(a.hi)} → ${r(b.hi)} high-risk heat days a year${mult >= 1.5 ? `, ${mult.toFixed(1)}× the 1960s` : ''}`
    : `${c.name}: about ${r(b.hi)} high-risk heat days a year, little change since the 1960s`;
  $('futSub').textContent = `Days when the daily peak wet-bulb reaches 26 °C or more, averaged per decade from the ${a.s}s to the ${b.s}s. Severe days (28 °C or more): ${f1(a.sev)} → ${f1(b.sev)} a year. Hottest modelled wet-bulb: ${f1(a.max)} °C in the ${a.s}s, ${f1(b.max)} °C in the ${b.s}s.`;
  $('cols').innerHTML = dec.map((x, i) => `<div class="col${i === 0 || i === dec.length - 1 ? ' end' : ''}" style="--o:${0.45 + 0.55 * (i / (dec.length - 1))}"><div class="v">${r(x.hi)}</div>
    <div class="bar-hi" style="height:${(x.hi / top) * 82}%;animation-delay:${i * 60}ms"><div class="bar-sev" style="height:${x.hi ? (x.sev / x.hi) * 100 : 0}%"></div></div>
    <div class="yr">${x.s}s</div></div>`).join('');
  $('futNote').textContent = `Source: EC-Earth3P-HR global climate model (CMIP6 HighResMIP), downscaled by the Open-Meteo Climate API. Each day's peak wet-bulb pairs the day's maximum temperature with its minimum humidity, which is a conservative estimate: the true peak can be higher. One model run, so read the trend rather than any single decade.`;
}

// ---------- Search and location ----------
async function searchCity(q, fly) {
  status(`Searching for ${q}…`);
  const j = await getJSON(`${GEO}?name=${encodeURIComponent(q)}&count=1`);
  const g = j.results && j.results[0];
  if (!g) { status(`No city called “${q}” found. Try another spelling.`, true); return false; }
  await pick({ name: g.name, country: g.country || '', lat: g.latitude, lon: g.longitude }, { fly });
  return true;
}
$('find').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('q').value.trim();
  if (!q) return;
  try { if (await searchCity(q, true)) goTo(document.querySelector('.city')); }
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

// Sections settle into place as they scroll into view. Skipped when the reader asks for less motion.
if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }), { rootMargin: '0px 0px -8% 0px' });
  const SEL = '.rank-head, .bars, .city-top, .figs, .week-card, .chart-card, .plan, .future .place, .future h2, .future .lede, .cols, .explore-grid > *, .method-grid > *';
  document.querySelectorAll('main > section').forEach((sec) => sec.querySelectorAll(SEL).forEach((el, i) => {
    el.classList.add('rv'); el.style.setProperty('--d', `${Math.min(i, 4) * 90}ms`); io.observe(el);
  }));
}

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
// ---------- Boot ----------
(async () => {
  explore();
  const want = new URLSearchParams(location.search).get('city');
  let top = null;
  try { top = await loadWorld(); }
  catch (e) { worldFail(e); }
  // Planet map loads only when #field is near the viewport. Failures get a visible Retry.
  const fieldTry = () => loadField().catch((e) => { $('fieldSub').textContent = `The live field could not load (${e.message}). `; $('fieldSub').append(retryBtn(fieldTry)); });
  if ('IntersectionObserver' in window) {
    const fo = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) { fo.disconnect(); fieldTry(); } }, { rootMargin: '800px 0px' });
    fo.observe($('field'));
  } else fieldTry();
  try {
    if (want && await searchCity(want)) return;
  } catch (e) {}
  await pick(top || CITIES.find((c) => c.name === 'Rio de Janeiro'));
})();
}

/* ---------- UI layer: phone tab bar, live headline numbers, week ripple, springy needle ---------- */
(function uiLayer() {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  // 1. Phone section bar built from the existing nav links.
  const nav = document.getElementById('nav');
  if (nav) {
    const bar = document.createElement('nav');
    bar.className = 'tabbar'; bar.setAttribute('aria-label', 'Sections');
    bar.innerHTML = nav.innerHTML;
    document.body.appendChild(bar);
    const sync = () => {
      const cur = nav.querySelector('a[aria-current]'), h = cur && cur.getAttribute('href');
      bar.querySelectorAll('a').forEach((a) => { if (a.getAttribute('href') === h) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
      const on = bar.querySelector('a[aria-current]'); if (on && bar.scrollWidth > bar.clientWidth) bar.scrollTo({ left: on.offsetLeft - 24, behavior: reduce.matches ? 'auto' : 'smooth' });
    };
    new MutationObserver(sync).observe(nav, { attributes: true, subtree: true, attributeFilter: ['aria-current'] });
    sync();
  }
  // 2. One oversized live number per section, read from values the page already shows.
  const num = (t, re) => { const m = (t || '').match(re || /-?\d+(?:\.\d+)?/); return m ? m[0] : ''; };
  const specs = [
    ['field', '#fieldSub', (t) => num(t, /Highest: (-?\d+(?:\.\d+)?)/) && num(t, /Highest: (-?\d+(?:\.\d+)?)/).replace('Highest: ', ''), 'highest of 240 live wet-bulb readings'],
    ['ranking', '#rankSub', (t) => num(t), 'wet-bulb at the top of the ranking'],
  ];
  specs.forEach(([id, sel, fn, cap]) => {
    const sec = document.getElementById(id); if (!sec) return;
    const box = document.createElement('div'); box.className = 'bignum'; box.setAttribute('aria-hidden', 'true');
    box.innerHTML = '<b></b><span></span>'; box.lastChild.textContent = cap;
    const host = sec.querySelector('.wrap'); (host || sec).prepend(box);
    const b = box.firstChild;
    const read = () => {
      const el = document.querySelector(sel); let v = el ? fn(el.textContent) : '';
      if (id === 'field' && el) { const m = el.textContent.match(/Highest: (-?\d+(?:\.\d+)?)/); v = m ? m[1] : ''; }
      const vv = v + (id === 'future' ? '' : '°'); if (v && b.textContent !== vv) { b.textContent = vv; box.classList.remove('tick'); void box.offsetWidth; box.classList.add('tick'); }
      box.hidden = !v;
    };
    read();
    const src = document.querySelector(sel);
    if (src) new MutationObserver(read).observe(src.parentNode || src, { childList: true, characterData: true, subtree: true });
    setInterval(read, 2500);
  });
  // 3. Week ripple: distance from the current hour sets each cell's delay.
  const week = document.getElementById('week');
  if (week) {
    const ripple = () => {
      const rows = [...week.querySelectorAll('.wk-row')].filter((r) => r.querySelector('.wk-cells i[data-i]'));
      let nr = 0, nc = 0;
      rows.forEach((r, ri) => [...r.querySelectorAll('.wk-cells i')].forEach((c, ci) => { if (c.classList.contains('now')) { nr = ri; nc = ci; } }));
      rows.forEach((r, ri) => [...r.querySelectorAll('.wk-cells i')].forEach((c, ci) => { c.style.setProperty('--rd', Math.hypot(ci - nc, (ri - nr) * 2.4).toFixed(2)); }));
    };
    new MutationObserver(ripple).observe(week, { childList: true });
    ripple();
  }
  // 4. Springy gauge needle (the existing marker dot rides on it).
  const g = document.getElementById('gauge');
  if (g) {
    let last = null, busy = false;
    const spring = 'linear(0, .32 6%, .82 13%, 1.14 21%, 1.2 27%, 1.08 38%, .97 50%, .99 62%, 1.01 76%, 1)';
    const place = () => {
      if (busy) return; const dot = g.querySelector('circle[r="13"]'); if (!dot) return;
      busy = true;
      const cx = 120, cy = 124, x = +dot.getAttribute('cx'), y = +dot.getAttribute('cy');
      const a = Math.atan2(cy - y, x - cx) * 180 / Math.PI; // degrees, 180 = left end
      const ns = 'http://www.w3.org/2000/svg', n = document.createElementNS(ns, 'line');
      n.setAttribute('class', 'needle'); n.setAttribute('x1', cx + (x - cx) * .62); n.setAttribute('y1', cy + (y - cy) * .62); n.setAttribute('x2', x); n.setAttribute('y2', y);
      g.insertBefore(n, dot);
      
      const from = last == null ? 180 : last;
      if (!reduce.matches && Math.abs(from - a) > 0.2) {
        const kf = [{ transform: `rotate(${from - a}deg)` }, { transform: 'rotate(0deg)' }];
        const o = { duration: 1300, easing: spring, fill: 'none' };
        [n, dot].forEach((el) => { el.style.transformOrigin = `${cx}px ${cy}px`; el.animate(kf, o); });
      }
      last = a; setTimeout(() => { busy = false; }, 0);
    };
    new MutationObserver(() => { if (!busy) place(); }).observe(g, { childList: true });
    place();
  }
})();
