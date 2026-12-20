// HeatGuard's stage: one live Earth behind the whole page.
// The page is the timeline. Each section owns a pose (where the Earth stands, what faces us, the sky colour),
// and scrolling moves the camera between them. Land is coloured by the 240 live readings that app.js loads,
// each rod is one of the 50 sampled cities, and the sky takes the colour of the number on the screen.
// Renderer: three.js WebGPURenderer, which falls back to WebGL 2 by itself. With neither, a flat 2D Earth is drawn.
const $ = (id) => document.getElementById(id);
const root = document.documentElement, flag = $('hsCity');
let canvas = $('earth');
const calmQ = matchMedia('(prefers-reduced-motion: reduce)');
const stats = (window.__globe = { backend: 'none', frames: 0, fps: 0, ready: false, error: '' });
const D2R = Math.PI / 180, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), mix = (a, b, t) => a + (b - a) * t;
const f1 = (n) => (Math.round(n * 10) / 10).toFixed(1);
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * t * (t * (t * 6 - 15) + 10); };

// ---------- what the page knows ----------
let cities = [], ramp = null, skyRamp = null, land = null, grid = null, active = null, top3 = [], paused = false, rankCity = null;
const heat = { cover: 26, field: 9, rank: 22, city: 26, future: 28, explore: 31 };
const PAPER = [237, 245, 248], NIGHT = [13, 40, 64];
const rgbOf = (tw) => (ramp ? ramp(tw) : PAPER);
// The sky has its own, quieter scale: clear blue when cool and dry, milky haze when warm and humid, a flush when severe.
const skyOf = (tw) => (skyRamp ? skyRamp(tw) : PAPER);

// ---------- small vector and quaternion maths (the fallback needs it without three.js) ----------
const unit = (lat, lon) => [Math.cos(lat * D2R) * Math.sin(lon * D2R), Math.sin(lat * D2R), Math.cos(lat * D2R) * Math.cos(lon * D2R)];
const vdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
const toLL = (v) => ({ lat: Math.asin(clamp(v[1], -1, 1)) / D2R, lon: Math.atan2(v[0], v[2]) / D2R });
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qrot = (q, v) => { const u = [q[0], q[1], q[2]], t = cross(u, v).map((x) => x * 2), c = cross(u, t); return v.map((x, i) => x + q[3] * t[i] + c[i]); };
const qinv = (q) => [-q[0], -q[1], -q[2], q[3]];
const qaxis = (x, y, z, a) => { const s = Math.sin(a / 2); return [x * s, y * s, z * s, Math.cos(a / 2)]; };
function slerp(a, b, t) {
  let c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3], s = 1;
  if (c < 0) { c = -c; s = -1; }
  let k0 = 1 - t, k1 = t;
  if (c < 0.9995) { const w = Math.acos(c), d = Math.sin(w); k0 = Math.sin((1 - t) * w) / d; k1 = Math.sin(t * w) / d; }
  const o = a.map((v, i) => v * k0 + b[i] * k1 * s), l = Math.hypot(...o);
  return o.map((v) => v / l);
}
// Rotation that brings body direction `back` to the viewer with body direction `up` toward the top of the window.
function facing(back, upHint) {
  const z = norm(back), x = norm(cross(upHint, z)), y = cross(z, x);
  const [m00, m01, m02] = x, [m10, m11, m12] = y, [m20, m21, m22] = z, tr = m00 + m11 + m22;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; return [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4]; }
  if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; return [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]; }
  if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; return [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s]; }
  const s = Math.sqrt(1 + m22 - m00 - m11) * 2; return [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s];
}
const looking = (lat, lon) => facing(unit(clamp(lat, -88, 88), lon), [0, 1, 0]);
// Point at angular distance `a` degrees from the city, along a compass bearing.
function along(c, a, bearing) {
  const p = unit(c.lat, c.lon), e = norm(cross([0, 1, 0], p)), n = cross(p, e), s = Math.sin(a * D2R), k = Math.cos(a * D2R), b = bearing * D2R;
  return p.map((v, i) => v * k + (n[i] * Math.cos(b) + e[i] * Math.sin(b)) * s);
}
function landAt(lat, lon) {
  if (!land) return 0;
  const r = Math.floor(((land.north - lat) / (land.north - land.south)) * land.rows), c = Math.floor(((lon + 180) / 360) * land.cols);
  return r < 0 ? 0 : r >= land.rows ? (lat < -66 ? 1 : 0) : land.mask[r * land.cols + ((c % land.cols) + land.cols) % land.cols];
}
// On the horizon stops we look at a city from the side that has the best mix of land and sea in front of it.
const sideOf = new Map();
function bestSide(c) {
  const key = `${c.lat},${c.lon}`;
  if (sideOf.has(key)) return sideOf.get(key);
  let best = 180, bs = -9;
  for (let b = 0; b < 360; b += 15) {
    let n = 0, hit = 0;
    for (let a = 2; a <= 34; a += 2) for (const db of [-40, -20, 0, 20, 40]) { const ll = toLL(along(c, a, b + db)); n++; hit += landAt(ll.lat, ll.lon); }
    const s = -Math.abs(hit / n - 0.62);
    if (s > bs) { bs = s; best = b; }
  }
  if (land) sideOf.set(key, best);
  return best;
}
function onHorizon(c, d) {
  const th = Math.acos(1 / d) / D2R - 2.2, back = along(c, th, bestSide(c)), p = unit(c.lat, c.lon), k = vdot(p, back);
  return facing(back, p.map((v, i) => v - back[i] * k));
}

// Height of a rod, in Earth radii, for a wet-bulb reading.
const rise = (tw) => 0.012 + clamp((tw - 10) / 26, 0, 1) * 0.3;

// ---------- poses ----------
let W = 1, H = 1, tall = true, phone = false, F = 1;
const FOV = 16; // a long lens, so rods near the edge of the window keep their shape
const distOf = (r) => Math.sqrt(1 + (F / r) ** 2);
const home = () => active || top3[0] || { lat: 10, lon: 60 };
const box = (id) => $(id).getBoundingClientRect();

const POSE = {
  // On the cover the Earth is the o in "too": it sits in the headline's gap, and the scroll flies it out to the horizon.
  cover() {
    const c = home(), b = box('globeO');
    // It turns slowly on its own, once every 90 seconds; Pause and reduced motion stop it.
    const turn = clock * 4;
    return { x: b.left + b.width / 2, y: b.top + b.height / 2, r: Math.max(8, b.width / 2), q: looking(c.lat - 10, c.lon - turn), tw: heat.cover, rods: 0 };
  },
  horizon(c) {
    const r = tall ? Math.max(W * 1.15, H * 0.62) : H * 1.06, apex = tall ? H * (phone ? 0.74 : 0.75) : H * 0.71;
    return { x: tall ? W * 0.5 : W * 0.73, y: apex + r, r, q: onHorizon(c, distOf(r)), tw: c.tw == null ? heat.cover : c.tw, rods: 1, arcs: 1 };
  },
  field() {
    const b = box('ascii');
    return { x: b.left + b.width / 2, y: b.top + b.height / 2, r: Math.max(120, b.width * 0.22), q: [0, 0, 0, 1], tw: heat.field, rods: 0, open: 1, mapW: b.width, mapH: Math.max(60, b.height) };
  },
  rank() {
    const c = rankCity || home();
    return tall
      ? { x: W * (phone ? 1.12 : 1), y: H * (phone && H < 700 ? 0.92 : 0.64), r: W * 0.56, q: looking(c.lat - 6, c.lon + 22), tw: heat.rank, rods: 1, flag: c }
      : { x: W * 0.87, y: H * 0.6, r: H * 0.52, q: looking(c.lat - 6, c.lon + 14), tw: heat.rank, rods: 1, flag: c };
  },
  city() {
    const c = home();
    return tall
      ? { x: W * 0.5, y: H * (phone && H < 700 ? 1.3 : 1.1), r: W * (phone ? 1.02 : 0.92), q: looking(c.lat - 27, c.lon + 4), tw: heat.city, rods: 1, flag: c }
      : { x: W * 0.98, y: H * 0.82, r: H * 0.72, q: looking(c.lat - 14, c.lon + 18), tw: heat.city, rods: 1, flag: c };
  },
  tools() {
    const c = home();
    return { x: W * 0.5, y: H * 0.55, r: Math.max(W, H) * 0.62, q: looking(c.lat, c.lon), sky: PAPER, veil: 1 };
  },
  future() {
    const c = home(), r = Math.max(W * 0.95, H * 0.8);
    return { x: W * 0.5, y: H * 0.46 + r, r, q: looking(c.lat - 30, c.lon - 20), tw: heat.future, veil: 1 };
  },
  explore() {
    const c = home();
    return { x: W * 0.12, y: H * 0.3, r: Math.max(W, H) * 0.5, q: looking(c.lat + 10, c.lon + 60), tw: heat.explore, veil: 1 };
  },
  method() {
    const c = home();
    return { x: W * 0.9, y: H * 0.7, r: Math.max(W, H) * 0.55, q: looking(10, c.lon - 60), sky: NIGHT, veil: 1 };
  },
  last() {
    const c = home();
    return { x: W * 0.5, y: H * (tall ? 0.6 : 0.62), r: Math.min(W * 0.46, H * (tall ? 0.4 : 0.34)), q: looking(c.lat * 0.6, c.lon), sky: NIGHT, rods: 1, spin: 1 };
  }
};
// Which pose holds over which stretch of scroll. Between two stretches the camera flies.
let keys = [];
function measure() {
  W = root.clientWidth || innerWidth; H = innerHeight; tall = W < H * 0.95; phone = W < 640; F = H / 2 / Math.tan((FOV / 2) * D2R);
  const y0 = scrollY, at = (id) => { const b = box(id); return [b.top + y0, b.bottom + y0]; };
  const g = at('globe'), span = g[1] - g[0] - H, K = [];
  const add = (a, b, pose, mark) => K.push({ a, b: Math.max(a, b), pose, mark, calm: pose === POSE.rank || pose === POSE.city });
  add(0, H * 0.14, POSE.cover);
  for (let i = 0; i < 3; i++) add(g[0] + span * (i / 3) + (i ? span * 0.1 : -H * 0.06), g[0] + span * ((i + 1) / 3) - (i < 2 ? span * 0.1 : 0), () => POSE.horizon(top3[i] || home()), 'g' + i);
  let s = at('field'); add(s[0] - H * 0.1, s[1] - H * 0.72, POSE.field);
  s = at('ranking'); add(s[0] - H * 0.05, s[1] - H * 0.75, POSE.rank);
  s = at('cityTop'); add(s[0] - H * 0.06, s[0] + H * 0.1, POSE.city);
  s = at('tools'); add(s[0] - H * 0.42, s[1] - H * 0.7, POSE.tools);
  s = at('future'); add(s[0] - H * 0.1, s[1] - H * 0.75, POSE.future);
  s = at('explore'); add(s[0] - H * 0.1, s[1] - H * 0.75, POSE.explore);
  s = at('method'); add(s[0] - H * 0.1, s[1] - H * 0.75, POSE.method);
  s = at('last'); add(s[0] - H * 0.12, 1e9, POSE.last);
  keys = K;
}
const ZERO = { veil: 0, open: 0, arcs: 0, rods: 0, spin: 0 };
function where(y) {
  let i = 0;
  while (i < keys.length - 1 && y >= keys[i + 1].a) i++;
  const A = keys[i], B = keys[i + 1];
  if (!B || y <= A.b) return { i, j: i, t: 0 };
  const t = clamp((y - A.b) / (B.a - A.b), 0, 1);
  return { i, j: i + 1, t: calmQ.matches ? (t > 0.5 ? 1 : 0) : t };
}
const lin = (v) => Math.pow(v / 255, 2.2), gam = (v) => Math.pow(v, 1 / 2.2) * 255;
const posed = (i) => { const p = { ...ZERO, ...keys[i].pose(), key: i }; if (!p.sky) p.sky = skyOf(p.tw); return p; };
function current(y) {
  const w = where(y), a = posed(w.i);
  if (w.i === w.j || w.t === 0) return a;
  const b = posed(w.j);
  if (w.t === 1) return b;
  const t = smooth(0, 1, w.t), o = { key: w.t < 0.5 ? w.i : w.j };
  for (const k of ['x', 'y', 'veil', 'open', 'spin']) o[k] = mix(a[k], b[k], t);
  o.r = Math.exp(mix(Math.log(a.r), Math.log(b.r), t));
  o.q = slerp(a.q, b.q, t);
  // Between two readings the sky runs through the heat scale, so it stays a clean colour all the way.
  o.tw = a.tw != null && b.tw != null ? mix(a.tw, b.tw, smooth(0.1, 0.9, w.t)) : w.t < 0.5 ? a.tw : b.tw;
  o.sky = a.tw != null && b.tw != null ? skyOf(mix(a.tw, b.tw, smooth(0.1, 0.9, w.t))) : a.sky.map((v, i) => gam(mix(lin(v), lin(b.sky[i]), smooth(0.15, 0.85, w.t))));
  // The map opens late and closes early, so the Earth is round again before it travels.
  if (a.open !== b.open) { const m = a.open ? a : b; o.open = b.open ? smooth(0.45, 1, w.t) : 1 - smooth(0, 0.5, w.t); o.mapW = m.mapW; o.mapH = m.mapH; }
  if (a.veil !== b.veil) o.veil = b.veil ? smooth(0, 0.6, w.t) : 1 - smooth(0.68, 1, w.t);
  // New words climb over the Earth on the way into the ranking and the forecast, so it goes quiet until they are in place.
  if (keys[w.j].calm) o.veil = Math.min(smooth(0.02, 0.2, w.t), 1 - smooth(0.82, 1, w.t));
  const both = (k, out, inn) => (a[k] && b[k] ? 1 : a[k] ? 1 - smooth(0, out, w.t) : b[k] ? smooth(inn, 1, w.t) : 0);
  o.arcs = both('arcs', 0.3, 0.75); o.rods = both('rods', 0.4, 0.6);
  o.rods *= 1 - o.veil;
  const f = w.t < 0.3 ? a : w.t > 0.7 ? b : null; o.flag = f && f.flag;
  return o;
}

// ---------- sky and ink ----------
const INK = [13, 36, 54], PALE = '#f8f7f1';
const lum = (c) => c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
let skyWas = '', darkInk = true;
function paintSky(sky) {
  const s = sky.map((v) => Math.round(v)), str = s.join(',');
  if (str === skyWas) return;
  skyWas = str;
  const L = lum(s);
  darkInk = (L + 0.05) / (lum(INK) + 0.05) >= (lum([248, 247, 241]) + 0.05) / (L + 0.05);
  root.style.setProperty('--sky', `rgb(${str})`);
  root.style.setProperty('--ink', darkInk ? `rgb(${INK.join(',')})` : PALE);
  // Secondary words: as far toward the sky as they can go while staying at 4.5:1 or better.
  const inkL = darkInk ? lum(INK) : lum([248, 247, 241]), r = (Math.max(L, inkL) + 0.05) / (Math.min(L, inkL) + 0.05);
  root.style.setProperty('--soft', `color-mix(in oklab, var(--ink) ${r >= 11 ? 72 : r >= 8 ? 80 : r >= 6.2 ? 90 : 100}%, var(--sky))`);
  root.dataset.ink = darkInk ? 'dark' : 'light';
}

// ---------- the sky's reading, on a thermometer in the margin ----------
const thermEl = $('therm'), T_LO = 10, T_HI = 36, tPos = (v) => ((clamp(v, T_LO, T_HI) - T_LO) / (T_HI - T_LO)) * 100;
if (thermEl) {
  const tube = thermEl.querySelector('.tube');
  [15, 20, 25, 30].forEach((v) => tube.insertAdjacentHTML('beforeend', `<i style="bottom:${tPos(v)}%"></i>`));
  tube.append($('thermOut'));
  [31, 35].forEach((v) => tube.insertAdjacentHTML('beforeend', `<i class="lim" style="bottom:${tPos(v)}%"></i><span style="bottom:${tPos(v)}%">${v}°</span>`));
}
let thermWas = '';
function therm(tw) {
  if (!thermEl) return;
  const k = tw == null ? 'off' : tw.toFixed(1);
  if (k === thermWas) return; thermWas = k;
  thermEl.classList.toggle('off', tw == null);
  if (tw == null) return;
  thermEl.style.setProperty('--t', tPos(tw).toFixed(2) + '%');
  $('thermOut').textContent = `${f1(tw)}°`;
  thermEl.querySelectorAll('span').forEach((s) => { s.style.opacity = Math.abs(+s.textContent.slice(0, 2) - tw) < 2.6 ? 0 : ''; });
}

// ---------- three.js scene ----------
let T3 = null, renderer, scene, camera, globe, heatTex, U, rodMesh, headMesh, shadeMesh, arc31, arc35, halo, gl = false;
const SUN = norm([-0.62, 0.5, 0.6]);
async function init() {
  const THREE = (T3 = await import('three/webgpu')), N = await import('three/tsl');
  const { uniform, uv, texture, vec2, vec3, float, positionLocal, smoothstep, dot, normalize, cross: crossN, pow, length, attribute, abs, sin, Fn, mix: mx } = N;
  renderer = new THREE.WebGPURenderer({ canvas, antialias: true, alpha: true });
  await renderer.init();
  stats.backend = renderer.backend && renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2';
  root.dataset.backend = stats.backend;
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.NoToneMapping;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 1000);
  globe = new THREE.Group(); scene.add(globe);
  U = { sun: uniform(new THREE.Vector3(0, 0, 1)), eye: uniform(new THREE.Vector3(0, 0, 5)), veil: uniform(0), open: uniform(0), half: uniform(new THREE.Vector2(1, 0.5)), sky: uniform(new THREE.Color()), lift: uniform(new THREE.Color()), press: uniform(0.1), ink: uniform(new THREE.Color()), arcs: uniform(0), width: uniform(0.004), sil: uniform(1), air: uniform(1), reach: uniform(new THREE.Vector2(0.4, 0.01)) };

  const tex = await new THREE.TextureLoader().loadAsync('assets/earth.webp');
  tex.colorSpace = THREE.NoColorSpace; tex.wrapS = THREE.RepeatWrapping; tex.anisotropy = 8; tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter;
  heatTex = new THREE.DataTexture(new Uint8Array(360 * 180 * 4).fill(235), 360, 180); heatTex.colorSpace = THREE.SRGBColorSpace;
  heatTex.wrapS = THREE.RepeatWrapping; heatTex.magFilter = heatTex.minFilter = THREE.LinearFilter; heatTex.needsUpdate = true;

  // Sphere with longitude and latitude as its grid, so it can open into a flat map.
  const nx = 420, ny = 210, pos = new Float32Array((nx + 1) * (ny + 1) * 3), uvs = new Float32Array((nx + 1) * (ny + 1) * 2), idx = [];
  for (let j = 0, k = 0; j <= ny; j++) for (let i = 0; i <= nx; i++, k++) {
    pos.set(unit(-90 + (j / ny) * 180, -180 + (i / nx) * 360), k * 3); uvs.set([i / nx, j / ny], k * 2);
    if (i < nx && j < ny) idx.push(k, k + 1, k + nx + 2, k, k + nx + 2, k + nx + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2)); geo.setAttribute('normal', geo.attributes.position); geo.setIndex(idx);
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  const e = (p) => texture(tex, p);
  // Land height is stored as a square root, sea depth likewise. Heights are drawn far taller than real.
  m.positionNode = Fn(() => {
    const s = e(uv()), flat = vec3(uv().x.sub(0.5).mul(2).mul(U.half.x), uv().y.mul(180).sub(90).clamp(-56, 75).sub(9.5).div(65.5).mul(U.half.y), 0);
    return mx(positionLocal.mul(s.r.mul(s.r).mul(s.g).mul(0.05).add(1)), flat, U.open);
  })();
  m.colorNode = Fn(() => {
    const p = uv(), s = e(p), du = 1 / 2400, dv = 1 / 1200, la = p.y.sub(0.5).mul(Math.PI), lo = p.x.sub(0.5).mul(Math.PI * 2);
    const n = normalize(vec3(la.cos().mul(lo.sin()), la.sin(), la.cos().mul(lo.cos())));
    const east = normalize(crossN(vec3(0, 1, 0), n)), north = crossN(n, east);
    const hgt = (o) => { const q = e(p.add(o)); return q.r.mul(q.r).sub(q.b.mul(q.b).mul(0.35)); };
    const landK = smoothstep(0.42, 0.58, s.g), k = landK.mul(0.72).add(0.28).mul(7);
    const gx = hgt(vec2(du, 0)).sub(hgt(vec2(-du, 0))).mul(k), gy = hgt(vec2(0, dv)).sub(hgt(vec2(0, -dv))).mul(k);
    const round = normalize(n.sub(east.mul(gx)).sub(north.mul(gy))), plain = normalize(vec3(gx.negate(), gy.negate(), 1));
    const nn = normalize(mx(round, plain, U.open)), base = normalize(mx(n, vec3(0, 0, 1), U.open));
    const lit = smoothstep(-0.35, 0.95, dot(nn, U.sun)), bulk = smoothstep(-0.45, 0.75, dot(base, U.sun)), shut = float(1).sub(U.open);
    const view = normalize(mx(normalize(U.eye.sub(n)), vec3(0, 0, 1), U.open)), hv = normalize(U.sun.add(view));
    // Land: the live colour as painted relief. Shade goes to a deep saturated violet, never to grey.
    const hot = texture(heatTex, p).rgb;
    const landC = mx(hot.mul(vec3(0.17, 0.2, 0.3)), hot.mul(1.06).add(0.01), lit.mul(0.8).add(bulk.mul(0.2)));
    // Sea: deeper water is darker, shelves are bright, and the sun leaves a glint.
    const shelf = float(1).sub(smoothstep(0.1, 0.62, s.b));
    const seaC = mx(vec3(0.005, 0.026, 0.06), vec3(0.045, 0.155, 0.29), bulk).add(vec3(0.03, 0.1, 0.11).mul(shelf.mul(bulk))).mul(lit.mul(0.35).add(0.75));
    const g = dot(base, hv).clamp(0, 1), glint = pow(g, 90).mul(0.75).add(pow(g, 14).mul(0.16)).mul(shut);
    const c = mx(seaC.add(vec3(0.7, 0.82, 0.9).mul(glint.mul(0.8))), landC, landK);
    const rim = pow(float(1).sub(dot(base, view).clamp(0, 1)), 3.5).mul(shut);
    const full = mx(c, vec3(0.78, 0.87, 0.93), rim.mul(bulk.mul(0.75).add(0.1)));
    // Behind text the same Earth is pressed into the sky colour as a quiet relief.
    const tone = lit.mul(0.55).add(landK.mul(0.5)).add(bulk.mul(0.25)).clamp(0, 1.3).mul(U.press);
    return mx(full, mx(U.sky, U.lift, tone), U.veil);
  })();
  globe.add(new THREE.Mesh(geo, m));

  // Air: a soft pale ring just outside the limb, on one quad that always faces the camera.
  const hm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  const rho = length(uv().sub(0.5).mul(3.2)).div(U.sil);
  hm.colorNode = vec3(0.92, 0.96, 0.98);
  hm.opacityNode = rho.sub(1).mul(-30).exp().mul(0.42).add(rho.sub(1).mul(-12).exp().mul(0.05)).mul(U.air).clamp(0, 0.85).mul(float(1).sub(U.veil)).mul(float(1).sub(U.open)).mul(float(1).sub(smoothstep(1.2, 1.55, rho.mul(U.sil))));
  halo = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 3.2), hm); halo.renderOrder = -2; scene.add(halo);

  // The 31 and 35 degree heights, drawn as two lines over the horizon.
  const arc = (dash) => {
    const n = 720, p = new Float32Array((n + 1) * 2 * 3), sd = new Float32Array((n + 1) * 2), ix = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n - 0.5) * Math.PI * 1.1;
      for (let k = 0; k < 2; k++) { const o = i * 2 + k; p.set([Math.sin(a), Math.cos(a), 0], o * 3); sd[o] = k - 0.5; }
      if (i < n) ix.push(i * 2, i * 2 + 1, i * 2 + 3, i * 2, i * 2 + 3, i * 2 + 2);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('side', new THREE.BufferAttribute(sd, 1)); g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(p.length), 3)); g.setIndex(ix);
    const mt = new THREE.MeshBasicNodeMaterial({ transparent: true, side: THREE.DoubleSide, depthWrite: false }), R = uniform(1), x = attribute('position', 'vec3').x;
    mt.positionNode = positionLocal.mul(R.add(attribute('side', 'float').mul(U.width)));
    mt.colorNode = U.ink;
    const seen = U.arcs.mul(float(1).sub(smoothstep(U.reach.x.mul(0.97), U.reach.x, abs(x))));
    mt.opacityNode = dash ? seen.mul(smoothstep(-0.1, 0.1, sin(x.div(U.reach.y)))) : seen;
    const me = new THREE.Mesh(g, mt); me.frustumCulled = false; me.userData.R = R; scene.add(me); return me;
  };
  arc31 = arc(true); arc35 = arc(false);

  // Rods: one for each sampled city, plus one for a place that is not in the list.
  const rod = new THREE.CylinderGeometry(0.55, 1, 1, 14); rod.translate(0, 0.5, 0);
  rodMesh = new THREE.InstancedMesh(rod, new THREE.MeshLambertMaterial({ color: 0xffffff }), 51);
  headMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 28, 20), new THREE.MeshLambertMaterial({ color: 0xffffff }), 51);
  const quad = new THREE.PlaneGeometry(1, 1); quad.translate(0, 0.5, 0);
  shadeMesh = new THREE.InstancedMesh(quad, new THREE.MeshBasicMaterial({ color: 0x0d2436, transparent: true, opacity: 0.4, depthWrite: false, side: THREE.DoubleSide }), 51);
  for (let i = 0; i < 51; i++) headMesh.setColorAt(i, new THREE.Color(0xffffff));
  [rodMesh, headMesh, shadeMesh].forEach((x) => { x.frustumCulled = false; globe.add(x); });
  scene.add(new THREE.HemisphereLight(0xffffff, 0xcfe0ea, 1.9));
  const sun = new THREE.DirectionalLight(0xffffff, 2.6); sun.position.set(...SUN.map((v) => v * 10)); scene.add(sun);
  return true;
}

// Live colours on the land, from the blended 240-point grid.
function paintHeat() {
  if (!heatTex || !grid || !ramp) return;
  const a = heatTex.image.data;
  for (let j = 0, k = 0; j < 180; j++) for (let i = 0; i < 360; i++, k += 4) { const c = ramp(grid(-89.5 + j, -179.5 + i)); a[k] = c[0]; a[k + 1] = c[1]; a[k + 2] = c[2]; a[k + 3] = 255; }
  heatTex.needsUpdate = true;
}

let rodList = [], rodKey = '';
function listRods() {
  rodList = cities.slice(0, 50);
  if (active && active.tw != null && !rodList.some((c) => c.name === active.name)) rodList.push(active);
}
function placeRods(P, sunB, px) {
  const focus = P.flag || (P.arcs > 0.2 ? top3[clamp(P.key - 1, 0, 2)] : null);
  const key = [P.rods.toFixed(3), px.toFixed(5), focus && focus.name, rodList.length, ...sunB.map((v) => v.toFixed(3)), active && active.tw].join();
  if (key === rodKey) return; rodKey = key;
  const M = new T3.Matrix4(), Q = new T3.Quaternion(), S = new T3.Vector3(), V = new T3.Vector3(), up = new T3.Vector3(0, 1, 0), col = new T3.Color(), v3 = (a) => new T3.Vector3(...a);
  for (let i = 0; i < 51; i++) {
    const c = rodList[i];
    if (!c || !(P.rods > 0.01)) { M.makeScale(0, 0, 0); [rodMesh, headMesh, shadeMesh].forEach((x) => x.setMatrixAt(i, M)); continue; }
    const n = unit(c.lat, c.lon), h = rise(c.tw) * P.rods, on = focus && focus.name === c.name, w = px * (on ? 5.5 : 2.6), hd = px * (on ? 17 : 8);
    Q.setFromUnitVectors(up, V.set(...n));
    M.compose(V.set(...n), Q, S.set(w, h, w)); rodMesh.setMatrixAt(i, M);
    M.compose(V.set(...n.map((v) => v * (1 + h))), Q, S.set(hd, hd, hd)); headMesh.setMatrixAt(i, M);
    const r = rgbOf(c.tw); headMesh.setColorAt(i, col.setRGB(r[0] / 255, r[1] / 255, r[2] / 255, T3.SRGBColorSpace));
    // Shadow on the ground, pointing away from the sun.
    const el = vdot(n, sunB), t = norm(sunB.map((v, k) => -(v - n[k] * el))), len = el > 0.05 ? Math.min(h * 2.2, (h * Math.sqrt(1 - el * el)) / el) : 0;
    const L = new T3.Matrix4().makeBasis(v3(cross(t, n)), v3(t), v3(n)); L.scale(S.set(w * 2, Math.max(len, 1e-5), 1)); L.setPosition(...n.map((v) => v * 1.0025)); shadeMesh.setMatrixAt(i, L);
  }
  [rodMesh, headMesh, shadeMesh].forEach((x) => { x.instanceMatrix.needsUpdate = true; }); headMesh.instanceColor.needsUpdate = true;
}

// ---------- 2D Earth when there is no WebGL and no WebGPU ----------
let ctx2 = null, dpr = 1;
function draw2d(P) {
  if (!ctx2) return;
  const g = ctx2; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  if (P.open > 0.5) return; // the dot map paints its own ground
  const quiet = P.veil > 0.5 ? (darkInk ? 'rgba(255,255,255,.1)' : 'rgba(0,0,20,.14)') : '';
  g.fillStyle = quiet || '#1a4c6c'; g.beginPath(); g.arc(P.x, P.y, P.r, 0, 7); g.fill();
  if (!land) return;
  const s = ((P.r * 2 * Math.PI) / land.cols) * 0.75;
  for (let r = 0; r < land.rows; r++) for (let c = 0; c < land.cols; c++) {
    if (!land.mask[r * land.cols + c]) continue;
    const lat = land.north - ((r + 0.5) / land.rows) * (land.north - land.south), lon = -180 + ((c + 0.5) / land.cols) * 360, v = qrot(P.q, unit(lat, lon));
    if (v[2] < 0.04) continue;
    g.fillStyle = quiet || (grid ? `rgb(${rgbOf(grid(lat, lon)).join()})` : '#f0e9cf');
    g.beginPath(); g.arc(P.x + v[0] * P.r, P.y - v[1] * P.r, s, 0, 7); g.fill();
  }
  if (P.rods > 0.5) rodList.forEach((c) => {
    const a = qrot(P.q, unit(c.lat, c.lon)), b = a.map((v) => v * (1 + rise(c.tw)));
    if (a[2] < -0.05) return;
    g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.moveTo(P.x + a[0] * P.r, P.y - a[1] * P.r); g.lineTo(P.x + b[0] * P.r, P.y - b[1] * P.r); g.stroke();
    g.fillStyle = `rgb(${rgbOf(c.tw).join()})`; g.beginPath(); g.arc(P.x + b[0] * P.r, P.y - b[1] * P.r, 7, 0, 7); g.fill();
  });
}

// ---------- frame ----------
let last = 0, clock = 0, spun = 0, shown = -1, qNow = null, keyNow = -1, sig = '', fN = 0, fA = 0, live = null;
const hand = { on: false, moved: false, x: 0, y: 0, q: [0, 0, 0, 1], id: -1 };
function size() {
  measure();
  dpr = Math.min(devicePixelRatio || 1, W * H > 1.6e6 ? 1.5 : 2);
  if (gl) { renderer.setPixelRatio(dpr); renderer.setSize(W, H, false); }
  else if (ctx2) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
  sig = '';
}
// Window position of a body direction at height h above the ground.
function project(P, n, h = 0) {
  const d = distOf(P.r), v = qrot(P.q, n).map((x) => x * (1 + h)), s = F / (d - v[2]);
  return { x: P.x + v[0] * s, y: P.y - v[1] * s, near: v[2] * d > 1 - h * 1.5 };
}
function frame(t) {
  requestAnimationFrame(frame);
  if (document.hidden || !keys.length) { last = 0; return; }
  const dt = Math.min(0.05, (t - (last || t)) / 1000); last = t;
  if (!paused && !calmQ.matches) clock += dt;
  const P = current(scrollY);
  if (P.key !== keyNow) { hand.q = [0, 0, 0, 1]; keyNow = P.key; if (P.key === keys.length - 1) spun = clock; }
  // A city change swings the Earth round slowly. While the page scrolls, the Earth keeps up with it.
  const rest = Math.abs(shown - scrollY) < 0.5; shown = scrollY;
  qNow = !qNow || calmQ.matches ? P.q : slerp(qNow, P.q, 1 - Math.exp(-dt / (rest ? 0.28 : 0.07)));
  let q = qNow;
  if (P.open < 0.01) {
    const sway = P.spin ? (clock - spun) * 0.1 * P.spin : Math.sin(clock * 0.22) * 0.05 * (1 - P.arcs);
    q = qmul(hand.q, qmul(q, qaxis(0, 1, 0, sway)));
  }
  P.q = q; live = P;
  if (gl) { const s = P.open > 0.98 ? '' : smooth(0.75, 1, P.open).toFixed(2), a = $('ascii').style; if (a.opacity !== s) a.opacity = s; } // the dot map arrives when the map lies flat
  // The big number stands still in the window and only shows while its horizon does.
  const w = where(scrollY), gA = keys[w.i].mark, gB = keys[w.j].mark;
  root.classList.toggle('g-off', !(((gA && (gB || w.t < 0.1)) || (gB && w.t > 0.8)) && $('status').getBoundingClientRect().bottom < 70));
  paintSky(P.sky);
  // The margin thermometer only speaks where nothing else on screen already gives the number or the limits.
  therm(P.flag || P.arcs > 0.1 || (keys[P.key] && keys[P.key].pose === POSE.rank) ? null : P.tw);
  const s = [P.x, P.y, P.r, ...q, P.veil, P.open, P.rods, P.arcs, P.mapH || 0].map((v) => v.toFixed(4)).join() + skyWas + rodList.length + (P.flag ? P.flag.name + P.flag.tw : '');
  if (s !== sig) {
    sig = s;
    if (gl) drawGL(P); else draw2d(P);
    marks(P);
    stats.frames++;
  }
  fN++; fA += dt; if (fA >= 1) { stats.fps = Math.round((fN / fA) * 10) / 10; fN = 0; fA = 0; }
}
// The quiet relief behind text. On pale skies it is pressed a little toward the ink, only as far as the words'
// contrast can spare (it fades out as the sky nears mid tone); on dark skies it lifts away from the pale ink.
function setRelief(sky) {
  const L = lum(sky), spare = clamp(((L + 0.05) / (lum(INK) + 0.05) - 8) / 5, 0, 1);
  const to = darkInk ? sky.map((v, i) => mix(v, INK[i], 0.4)) : L < 0.03 ? [36, 74, 104] : [8, 22, 38];
  U.lift.value.setRGB(to[0] / 255, to[1] / 255, to[2] / 255, T3.SRGBColorSpace); U.press.value = darkInk ? 0.32 * spare : 0.34;
}
function drawGL(P) {
  const d = distOf(P.r), px = d / F; // px: size of one CSS pixel at the Earth's centre
  camera.position.set(0, 0, d); camera.aspect = W / H;
  camera.setViewOffset(W, H, W / 2 - P.x, H / 2 - P.y, W, H);
  globe.quaternion.set(...P.q);
  const inv = qinv(P.q), sunB = qrot(inv, SUN);
  U.sun.value.set(...(P.open ? norm(sunB.map((v, i) => mix(v, SUN[i], P.open))) : sunB));
  U.eye.value.set(...qrot(inv, [0, 0, d]));
  U.veil.value = P.veil; U.open.value = P.open; setRelief(P.sky);
  U.sky.value.setRGB(P.sky[0] / 255, P.sky[1] / 255, P.sky[2] / 255, T3.SRGBColorSpace);
  if (P.mapW) U.half.value.set((P.mapW / 2) * px, (P.mapH / 2) * px);
  halo.position.z = 1 / d; U.sil.value = Math.sqrt(1 - 1 / (d * d));
  U.ink.value.set(darkInk ? 0x0d2436 : 0xf8f7f1); U.air.value = darkInk ? clamp(P.r / 320, 0.3, 1) : 0.18; U.arcs.value = P.arcs; U.width.value = px * (phone ? 2.5 : 3.5); // halo only on a pale sky: no glow on a dark one
  [[arc31, 31], [arc35, 35]].forEach(([a, v]) => { const R = 1 + rise(v); a.userData.R.value = (R * d) / Math.sqrt(d * d - R * R); a.visible = P.arcs > 0.01; });
  U.reach.value.set(tall ? 1 : 0.2, (phone ? 4 : 6) / P.r);
  placeRods(P, sunB, px);
  renderer.render(scene, camera);
  if (!arrived) { arrived = true; requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('earth-in'))); }
}
let arrived = false;
// Words that stand on the Earth: the flag on the chosen rod and the names of the two limit lines.
function marks(P) {
  const d = distOf(P.r);
  [['arc31', 31], ['arc35', 35]].forEach(([id, v]) => {
    const el = $(id); el.style.opacity = P.arcs > 0.9 && gl ? 1 : 0;
    if (P.arcs < 0.5) return;
    const R = 1 + rise(v), rad = (F * R) / Math.sqrt(d * d - R * R), x = phone && v === 31 ? 14 + el.offsetWidth : !tall && v === 31 ? Math.min(W - 20, P.x + 44 + el.offsetWidth) : Math.min(W - (phone ? 16 : 40), P.x + rad * (tall ? 1 : 0.19)), dy = Math.sqrt(Math.max(0, rad * rad - Math.max(0, x - el.offsetWidth - P.x) ** 2));
    el.style.transform = `translate(${(x - el.offsetWidth).toFixed(1)}px, ${(v === 31 ? P.y - Math.sqrt(Math.max(0, rad * rad - ((phone ? 14 : x) - P.x) ** 2)) + 6 : P.y - dy - el.offsetHeight - 4).toFixed(1)}px)`;
  });
  const c = P.flag, inRank = keys[P.key] && keys[P.key].pose === POSE.rank;
  if (!c || (phone && inRank) || c.tw == null || P.rods < 0.9 || P.veil > 0.1) { flag.hidden = true; return; }
  const p = project(P, unit(c.lat, c.lon), rise(c.tw));
  flag.hidden = !(p.near && p.x > 0 && p.x < W && p.y > 60 && p.y < H - (phone ? 120 : 40));
  if (flag.hidden) return;
  if (window.HG && window.HG.flag) window.HG.flag(c);
  const w = flag.offsetWidth, h = flag.offsetHeight, x = clamp(phone ? p.x - w / 2 : p.x + w + 28 < W ? p.x + 22 : p.x - w - 22, 8, W - w - 8);
  let y = phone ? p.y + 24 : p.y - h / 2;
  if (inRank) { const s = box('rankScale'); if (y < s.top + 40 && y + h > s.top) y = s.top + 44; } // keep the 31 and 35 labels clear
  flag.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
}

// ---------- turn it by hand, tap it to read any place ----------
const onStage = (e) => e.target.closest && e.target.closest('[data-stage]') && (e.target.id === 'globeO' || !e.target.closest('button, a, input, form, label, h1, h2, h3, p, ol')) && live && live.veil < 0.3 && live.open < 0.1;
const hit = (e) => live && Math.hypot(e.clientX - live.x, e.clientY - live.y) < live.r * 1.03;
addEventListener('pointerdown', (e) => { if (onStage(e) && hit(e)) Object.assign(hand, { on: true, moved: false, x: e.clientX, y: e.clientY, id: e.pointerId, touch: e.pointerType === 'touch' }); });
addEventListener('pointermove', (e) => {
  if (!hand.on) { if (e.pointerType === 'mouse') root.classList.toggle('grab', !!(onStage(e) && hit(e))); return; }
  if (e.pointerId !== hand.id) return;
  const dx = e.clientX - hand.x, dy = e.clientY - hand.y;
  if (!hand.moved && Math.hypot(dx, dy) < 6) return;
  hand.moved = true; hand.x = e.clientX; hand.y = e.clientY;
  // Touch keeps vertical moves for the page, so a finger turns the Earth sideways only.
  hand.q = qmul(qmul(qaxis(0, 1, 0, dx / live.r), qaxis(1, 0, 0, hand.touch ? 0 : dy / live.r)), hand.q);
});
addEventListener('pointercancel', () => { hand.on = false; });
addEventListener('pointerup', (e) => {
  if (!hand.on) return;
  hand.on = false;
  if (hand.moved || !window.HG) return;
  // A rod within 24 px wins. Otherwise the ray meets the ground and that point is read.
  let best = null, bd = 24;
  cities.forEach((c) => { for (const k of [1, 0.5, 0]) { const p = project(live, unit(c.lat, c.lon), rise(c.tw) * k), dd = Math.hypot(p.x - e.clientX, p.y - e.clientY); if (p.near && dd < bd) { bd = dd; best = c; } } });
  const P = live, d = distOf(P.r), dir = norm([e.clientX - P.x, P.y - e.clientY, -F]), b = d * dir[2], disc = b * b - (d * d - 1);
  const ll = disc < 0 ? null : (() => { const s = -b - Math.sqrt(disc); return toLL(qrot(qinv(P.q), [dir[0] * s, dir[1] * s, d + dir[2] * s])); })();
  hand.q = [0, 0, 0, 1]; qNow = P.q;
  if (best) window.HG.pick(best); else if (ll) window.HG.pickAt(+ll.lat.toFixed(3), +ll.lon.toFixed(3));
});

// ---------- the top three ----------
let gShown = '';
function story() {
  if (!top3.length || !keys.length) return;
  const w = where(scrollY), mark = keys[w.t > 0.5 ? w.j : w.i].mark, i = mark ? +mark[1] : w.i > 3 ? 2 : 0, c = top3[i];
  const tag = `${i}${c.name}${c.tw}`; if (tag === gShown) return; gShown = tag;
  $('gTitle').textContent = `${['Closest to the limit right now', 'Second closest right now', 'Third closest right now'][i]}, of 50 sampled cities`;
  $('gNum').textContent = `${f1(c.tw)}°`;
  $('gCity').textContent = `${c.name}, ${c.country}`;
  $('gSub').textContent = `Wet-bulb now, from ${f1(c.temp)} °C air at ${c.rh}% humidity. ${c.tw >= 31 ? 'Past the 31 °C limit for a healthy adult.' : `${f1(31 - c.tw)} °C under the 31 °C limit for a healthy adult.`}`;
  $('gList').querySelectorAll('button').forEach((b, k) => b.setAttribute('aria-current', String(k === i)));
}
$('gList').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const k = keys.find((x) => x.mark === 'g' + b.dataset.i), y = (k.a + k.b) / 2;
  if (window.HG && window.HG.scrollTo) window.HG.scrollTo(y); else scrollTo(0, y);
});
addEventListener('scroll', story, { passive: true });

// ---------- data from app.js ----------
function take(d) {
  if (!d) return;
  if (d.ramp) ramp = d.ramp;
  if (d.sky) skyRamp = d.sky;
  if (d.land) land = d.land;
  if (d.heat) Object.assign(heat, d.heat);
  if (d.active !== undefined) active = d.active;
  if (d.rankCity !== undefined) rankCity = d.rankCity;
  if (d.paused !== undefined) paused = d.paused;
  if (d.grid) { grid = d.grid; paintHeat(); }
  if (d.ranked && d.ranked.length) {
    cities = d.ranked; top3 = cities.slice(0, 3);
    $('gList').innerHTML = top3.map((c, i) => `<li><button type="button" data-i="${i}"><b>${f1(c.tw)}°</b><span>${c.name}</span></button></li>`).join('');
    gShown = ''; stats.ready = true;
  }
  listRods(); rodKey = ''; sig = ''; story();
}
addEventListener('hg:stage', (e) => take(e.detail));

(async () => {
  root.classList.add('staged');
  size();
  if (window.HG) take(window.HG.state);
  requestAnimationFrame(frame); // the sky works before, and without, three.js
  let ok = false;
  try { ok = await init(); } catch (e) { stats.error = String((e && e.message) || e); }
  gl = ok;
  root.classList.add(gl ? 'has-gl' : 'no-gl');
  // A canvas that has tried a GPU context cannot give a 2D one, so the fallback gets a fresh canvas.
  if (!gl) { const c2 = canvas.cloneNode(); canvas.replaceWith(c2); canvas = c2; ctx2 = c2.getContext('2d'); dispatchEvent(new Event('hg:nogl')); }
  size(); paintHeat(); rodKey = '';
})();
addEventListener('resize', size);
let wait = 0;
new ResizeObserver(() => { clearTimeout(wait); wait = setTimeout(() => { measure(); sig = ''; }, 30); }).observe(document.querySelector('main'));
