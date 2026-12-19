// HeatGuard 3D globe. Reads the 50 live cities that app.js publishes (window.HG, event "hg:cities").
// Renderer: three.js WebGPURenderer, which falls back to WebGL2 by itself. The page only says which
// backend really ran.
import * as THREE from 'three/webgpu';
import { uniform, float, dot, normalView, positionViewDirection, pow } from 'three/tsl';

const $ = (id) => document.getElementById(id);
const sec = $('globe'), stick = $('gStick'), canvas = $('gCanvas');
if (!sec || !canvas) throw new Error('globe markup missing');
const calmQuery = matchMedia('(prefers-reduced-motion: reduce)');
const stats = (window.__globe = { backend: 'none', frames: 0, fps: 0, ready: false, error: '' });
const D2R = Math.PI / 180;
const f1 = (n) => (Math.round(n * 10) / 10).toFixed(1);

// ---------- state ----------
let cities = [], top3 = [], ramp = null, pickFn = null, land = null;
let storyIdx = 0, active = null, selectedName = '';
let visible = false, running = false, gl = null;

function applyMode() {
  const noScroll = calmQuery.matches || !gl;
  sec.classList.toggle('g-static', noScroll);
  sec.classList.toggle('g-nogl', !gl);
  if (gl) resize();
}
calmQuery.addEventListener('change', applyMode);

// ---------- DOM text ----------
const cssRamp = (tw) => (ramp ? `rgb(${ramp(tw).join(',')})` : '#ec6a2a');
function fillList() {
  const ol = $('gList');
  ol.innerHTML = top3.map((c, i) => `<li><button type="button" data-i="${i}" aria-current="${i === storyIdx}"><span>${i + 1}. ${c.name}</span><b>${f1(c.tw)}°</b></button></li>`).join('');
}
function showText(c) {
  $('gNum').innerHTML = `${f1(c.tw)}<sup>°C</sup>`;
  $('gCity').textContent = `${c.name}, ${c.country}`;
  $('gSub').textContent = `Wet-bulb now, from ${f1(c.temp)} °C air at ${c.rh}% humidity. ${c.tw >= 31 ? 'Past the 31 °C limit for a healthy adult.' : `${f1(31 - c.tw)} °C under the 31 °C limit for a healthy adult.`}`;
  sec.style.setProperty('--g', cssRamp(c.tw));
  stick.querySelectorAll('#gList button').forEach((b, i) => b.setAttribute('aria-current', String(top3[i] && top3[i].name === c.name)));
}
$('gList').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const i = +b.dataset.i;
  if (!sec.classList.contains('g-static')) {
    const total = sec.offsetHeight - innerHeight, top = sec.getBoundingClientRect().top + scrollY;
    scrollTo({ top: top + total * ((i + 0.5) / 3), behavior: 'smooth' });
  } else setActive(top3[i], true);
});

// ---------- three.js scene ----------
let renderer, scene, camera, pitchG, yawG, dots, cols, glow, halo, ring, atmo, atmoColor;
const goal = { yaw: 0, pitch: 0 }, cur = { yaw: 0, pitch: 0 };
const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpV = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0), tmpC = new THREE.Color();
const unit = (lat, lon, r = 1) => new THREE.Vector3(Math.cos(lat * D2R) * Math.sin(lon * D2R), Math.sin(lat * D2R), Math.cos(lat * D2R) * Math.cos(lon * D2R)).multiplyScalar(r);
const COLH = 0.3, colH = (tw) => 0.05 + Math.max(0, Math.min(1, (tw - 12) / 24)) * COLH;
let dotPos = [], dotBase = null;

async function init() {
  try {
    renderer = new THREE.WebGPURenderer({ canvas, antialias: true, alpha: true });
    await renderer.init();
  } catch (e) { stats.error = String(e && e.message || e); return false; }
  stats.backend = renderer.backend && renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2';
  sec.dataset.backend = stats.backend;
  renderer.setClearColor(0x000000, 0);
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(28, 1, 0.1, 50);
  pitchG = new THREE.Group(); yawG = new THREE.Group(); pitchG.add(yawG); scene.add(pitchG);

  scene.add(new THREE.AmbientLight(0x8fa0c8, 0.55));
  const key = new THREE.DirectionalLight(0xfff0dc, 3.1); key.position.set(-2.4, 1.6, 3.2); scene.add(key);
  const fill = new THREE.DirectionalLight(0xff7a3a, 0.9); fill.position.set(3, -1, -1); scene.add(fill);

  // Ocean: a dark sphere. Land: instanced dots on a Fibonacci lattice, kept where the app's land mask says land.
  yawG.add(new THREE.Mesh(new THREE.SphereGeometry(0.992, 96, 64), new THREE.MeshLambertMaterial({ color: 0x0c1226 })));
  buildCities();
  buildAtmosphere();
  new ResizeObserver(resize).observe(stick);
  return true;
}

function maskAt(lat, lon) {
  const { mask, cols: C, rows: R, north, south } = land;
  const x = ((lon + 180) / 360) * C - 0.5, y = ((north - lat) / (north - south)) * R - 0.5;
  if (y < -0.5 || y > R - 0.5) return 0;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const g = (xx, yy) => mask[Math.max(0, Math.min(R - 1, yy)) * C + (((xx % C) + C) % C)];
  return (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy) + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
}

function buildDots() {
  const N = 30000, ga = Math.PI * (3 - Math.sqrt(5));
  dotPos = [];
  for (let i = 0; i < N; i++) {
    const y = 1 - ((i + 0.5) / N) * 2, lat = Math.asin(y) / D2R, lon = ((i * ga) / D2R + 540) % 360 - 180;
    if (maskAt(lat, lon) >= 0.5) dotPos.push({ lat, lon });
  }
  const geo = new THREE.CircleGeometry(0.0072, 8);
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  dots = new THREE.InstancedMesh(geo, mat, dotPos.length);
  dotBase = new Float32Array(dotPos.length * 3);
  dotPos.forEach((d, i) => {
    const p = unit(d.lat, d.lon, 1.0);
    tmpQ.setFromUnitVectors(new THREE.Vector3(0, 0, 1), p.clone().normalize());
    tmpM.compose(p, tmpQ, new THREE.Vector3(1, 1, 1)); dots.setMatrixAt(i, tmpM);
    dotBase[i * 3] = p.x; dotBase[i * 3 + 1] = p.y; dotBase[i * 3 + 2] = p.z;
    dots.setColorAt(i, tmpC.set(0x7d8fb8));
  });
  yawG.add(dots);
}

function buildCities() {
  const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
  cols = new THREE.InstancedMesh(box, new THREE.MeshBasicMaterial({ color: 0xffffff }), 50);
  glow = new THREE.InstancedMesh(box, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.28, blending: THREE.AdditiveBlending, depthWrite: false }), 50);
  halo = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 28), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }), 50);
  ring = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.062, 40), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true }));
  ring.visible = false;
  for (let i = 0; i < 50; i++) { tmpC.set(0xec6a2a); cols.setColorAt(i, tmpC); glow.setColorAt(i, tmpC); halo.setColorAt(i, tmpC); }
  yawG.add(cols, glow, halo, ring);
}

function buildAtmosphere() {
  const geo = new THREE.SphereGeometry(1.14, 64, 48);
  try {
    atmoColor = uniform(new THREE.Color('#ec6a2a'));
    const fres = pow(float(1).sub(dot(normalView, positionViewDirection).clamp(0, 1)), 3.2);
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    m.colorNode = atmoColor; m.opacityNode = fres.mul(0.95);
    atmo = new THREE.Mesh(geo, m);
  } catch (e) {
    atmoColor = null;
    atmo = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xec6a2a, transparent: true, opacity: 0.12, side: THREE.BackSide, blending: THREE.AdditiveBlending, depthWrite: false }));
  }
  scene.add(atmo); // child of scene, not the rotating groups: the rim stays put
}

function refreshCities() {
  if (!cols) return;
  cities.forEach((c, i) => {
    const p = unit(c.lat, c.lon, 0.992), n = p.clone().normalize(), h = colH(c.tw), w = 0.016 + (c.tw > 28 ? 0.006 : 0);
    tmpQ.setFromUnitVectors(UP, n);
    tmpM.compose(p, tmpQ, tmpV.set(w, h, w)); cols.setMatrixAt(i, tmpM);
    tmpM.compose(p, tmpQ, tmpV.set(w * 2.6, h * 1.04, w * 2.6)); glow.setMatrixAt(i, tmpM);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n), hr = 0.03 + Math.max(0, c.tw - 14) * 0.0045;
    tmpM.compose(unit(c.lat, c.lon, 1.003), q, tmpV.set(hr, hr, 1)); halo.setMatrixAt(i, tmpM);
    tmpC.set(cssRamp(c.tw)); cols.setColorAt(i, tmpC); glow.setColorAt(i, tmpC); halo.setColorAt(i, tmpC);
  });
  [cols, glow, halo].forEach((m) => { m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; });
  // Land warms toward the nearest live readings.
  const arr = dots.instanceColor.array, cool = new THREE.Color(0x6f82b0);
  const cp = cities.map((c) => unit(c.lat, c.lon, 1)), cc = cities.map((c) => new THREE.Color(cssRamp(c.tw)));
  for (let i = 0; i < dotPos.length; i++) {
    let wsum = 0, r = 0, g = 0, b = 0;
    const x = dotBase[i * 3], y = dotBase[i * 3 + 1], z = dotBase[i * 3 + 2];
    for (let k = 0; k < cp.length; k++) {
      const d2 = (cp[k].x - x) ** 2 + (cp[k].y - y) ** 2 + (cp[k].z - z) ** 2;
      const w = Math.exp(-d2 / 0.018) * Math.max(0, Math.min(1, (cities[k].tw - 14) / 14));
      wsum += w; r += cc[k].r * w; g += cc[k].g * w; b += cc[k].b * w;
    }
    const m = Math.min(1, wsum * 1.15), s = wsum > 0 ? 1 / wsum : 0;
    arr[i * 3] = cool.r + (r * s - cool.r) * m; arr[i * 3 + 1] = cool.g + (g * s - cool.g) * m; arr[i * 3 + 2] = cool.b + (b * s - cool.b) * m;
  }
  dots.instanceColor.needsUpdate = true;
}

function setActive(c, spin) {
  if (!c) return;
  const changed = !active || active.name !== c.name;
  active = c; selectedName = c.name;
  showText(c);
  const targetYaw = -c.lon * D2R;
  if (changed && spin) {
    // Quick spin: land on the city after one extra turn in the shorter direction.
    let d = targetYaw - goal.yaw; d = ((d + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    goal.yaw += d + (d >= 0 ? 1 : -1) * Math.PI * 2;
    pulse = 1;
  } else if (changed) goal.yaw = targetYaw;
  goal.pitch = Math.max(-0.2, Math.min(0.9, c.lat * D2R * 0.9));
  const base = cur.yaw; // keep goal near the current turn count when not spinning
  if (!spin) { const k = Math.round((base - targetYaw) / (2 * Math.PI)); goal.yaw = targetYaw + k * 2 * Math.PI; }
  if (atmoColor) atmoColor.value.set(cssRamp(c.tw));
  ring.userData.target = c;
  placeRing(c);
}
let pulse = 0;
function placeRing(c) {
  const p = unit(c.lat, c.lon, 1.006), q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), p.clone().normalize());
  ring.position.copy(p); ring.quaternion.copy(q); ring.visible = true;
}

// ---------- layout ----------
let W = 0, H = 0;
function resize() {
  if (!renderer) return;
  const r = stick.getBoundingClientRect();
  const cw = Math.max(1, Math.round(canvas.clientWidth || r.width)), ch = Math.max(1, Math.round(canvas.clientHeight || r.height));
  W = cw; H = ch;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(cw, ch, false);
  camera.aspect = cw / ch;
  const tall = cw < ch * 0.9, fov = camera.fov * D2R, half = Math.tan(fov / 2);
  // Fit the globe (radius ~1.25 with columns and rim) to 92% of the short side, then slide it into the open side.
  const fit = tall ? 1.3 / (0.5 * (cw > 760 ? 0.84 : 0.96) * (cw / ch)) : 1.3 / (0.5 * 0.78);
  const dist = fit / (2 * half) * (tall ? 0.95 : 1) * 1; camera.position.set(0, 0, Math.max(2.6, dist * (tall ? 1 : 1)));
  camera.near = 0.1; camera.far = 50;
  camera.updateProjectionMatrix();
  const halfH = camera.position.z * half, halfW = halfH * camera.aspect;
  pitchG.position.x = tall ? 0 : halfW * 0.4;
  pitchG.position.y = tall ? -halfH * (cw > 760 ? 0.33 : 0.26) : 0;
  atmo.position.copy(pitchG.position);
  draw();
}

// ---------- story from scroll ----------
function progress() {
  if (sec.classList.contains('g-static')) return null;
  const total = sec.offsetHeight - innerHeight, t = -sec.getBoundingClientRect().top;
  return total > 0 ? Math.max(0, Math.min(0.9999, t / total)) : 0;
}
function story() {
  const p = progress(); if (p === null || !top3.length) return;
  const i = Math.min(2, Math.floor(p * 3));
  if (i !== storyIdx || (active && !top3.some((c) => c.name === active.name) && selectedName === '')) { storyIdx = i; setActive(top3[i], true); }
}

// ---------- loop ----------
let last = 0, fAcc = 0, fN = 0, fT = 0;
function draw() { if (renderer && camera) renderer.render(scene, camera); }
function frame(t) {
  if (!running) return;
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (t - (last || t)) / 1000); last = t;
  story();
  const k = 1 - Math.exp(-dt / (drag.on ? 0.03 : 0.16));
  cur.yaw += (goal.yaw - cur.yaw) * k; cur.pitch += (goal.pitch - cur.pitch) * k;
  if (!drag.on && Math.abs(drag.vx) > 0.0001) { goal.yaw += drag.vx; drag.vx *= Math.exp(-dt / 0.4); }
  yawG.rotation.y = cur.yaw; pitchG.rotation.x = cur.pitch;
  pulse = Math.max(0, pulse - dt * 1.6);
  const s = 1 + 0.35 * Math.sin(t / 260) * 0.5 + pulse * 0.8;
  ring.scale.setScalar(s); ring.material.opacity = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(t / 260));
  draw();
  stats.frames++; fN++; fAcc += dt;
  if (fAcc >= 1) { stats.fps = Math.round(fN / fAcc * 10) / 10; fN = 0; fAcc = 0; }
}
function setRunning() {
  const want = visible && !document.hidden && gl;
  if (want && !running) { running = true; last = 0; requestAnimationFrame(frame); }
  else if (!want) running = false;
}
new IntersectionObserver((e) => { visible = e[0].isIntersecting; setRunning(); }, { rootMargin: '120px' }).observe(sec);
document.addEventListener('visibilitychange', setRunning);

// ---------- drag and pick ----------
const drag = { on: false, x: 0, y: 0, sx: 0, sy: 0, vx: 0, id: -1 };
canvas.addEventListener('pointerdown', (e) => { drag.on = true; drag.x = drag.sx = e.clientX; drag.y = drag.sy = e.clientY; drag.vx = 0; drag.id = e.pointerId; canvas.setPointerCapture(e.pointerId); canvas.classList.add('drag'); });
canvas.addEventListener('pointermove', (e) => {
  if (!drag.on) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY;
  const sc = (2.2 / Math.max(1, H)) ; // radians per pixel
  goal.yaw += dx * sc; drag.vx = dx * sc * 0.5;
  goal.pitch = Math.max(-0.9, Math.min(1.1, goal.pitch + dy * sc));
});
const endDrag = (e) => {
  if (!drag.on) return; drag.on = false; canvas.classList.remove('drag');
  if (e.type === 'pointerup' && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 6) clickAt(e.clientX, e.clientY);
};
canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag);

function clickAt(cx, cy) {
  if (!cols) return;
  const r = canvas.getBoundingClientRect(), ndc = new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -(((cy - r.top) / r.height) * 2 - 1));
  const rc = new THREE.Raycaster(); rc.setFromCamera(ndc, camera);
  // Pick the nearest column in screen space among those on the near side, so thin columns are easy to hit.
  scene.updateMatrixWorld(true);
  let best = -1, bd = 26 * 26;
  cities.forEach((c, i) => {
    const p = unit(c.lat, c.lon, 0.992 + colH(c.tw) * 0.6); yawG.localToWorld(p);
    const n = p.clone().sub(pitchG.position).normalize();
    if (n.dot(camera.position.clone().sub(p).normalize()) < 0.12) return; // far side
    const v = p.clone().project(camera), sx = (v.x * 0.5 + 0.5) * r.width, sy = (-v.y * 0.5 + 0.5) * r.height;
    const d = (sx - (cx - r.left)) ** 2 + (sy - (cy - r.top)) ** 2; if (d < bd) { bd = d; best = i; }
  });
  if (best < 0) return;
  const c = cities[best];
  setActive(c, true);
  if (pickFn) pickFn(c);
}

// ---------- data ----------
function onData(d) {
  if (!d || !d.ranked || !d.ranked.length) return;
  cities = d.ranked.slice(0, 50); top3 = cities.slice(0, 3); ramp = d.ramp; pickFn = d.pick; land = land || d.land;
  fillList();
  const keep = selectedName && cities.find((c) => c.name === selectedName);
  if (!gl) { showText(keep || top3[storyIdx]); return; }
  if (!dots) return;
  refreshCities();
  setActive(keep || top3[storyIdx], false);
  stats.ready = true; setTimeout(draw, 0);
}
window.addEventListener('hg:cities', (e) => { land = e.detail.land; if (gl && !dots) { buildDots(); } onData(e.detail); });

(async function boot() {
  const hg = window.HG;
  if (hg) land = hg.land;
  let ok = false;
  try { if (hg || true) { ok = await init(); } } catch (e) { stats.error = String(e); }
  if (ok && land) { try { buildDots(); } catch (e) { stats.error = String(e); ok = false; } }
  gl = ok;
  if (!gl) { $('gFallback').hidden = false; $('gNote').hidden = true; }
  else {
    $('gNote').textContent = `Drag to turn the globe. Tap a column to open that city. Drawn with ${stats.backend === 'WebGPU' ? 'WebGPU' : 'WebGL 2'}.`;
  }
  applyMode();
  if (window.HG) onData(window.HG);
  setRunning();
})();
