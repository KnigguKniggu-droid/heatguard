// The air: faint streams of moving air behind the cover, in the manner of a wind map.
// They drift east like the trade winds, part around the planet in the headline,
// and carry on, thinner, down the page as you scroll. Pause and reduced motion stop them.
const cv = document.getElementById('air');
const ctx = cv && cv.getContext('2d');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const root = document.documentElement;
const pauseBtn = document.getElementById('tkBtn');

if (ctx) {
  let W = 0, H = 0, dpr = 1, P = [], ink = '13,36,54', t = 0, frame = 0, raf = 0, lastY = scrollY, push = 0, last = 0;

  const size = () => {
    dpr = Math.min(1.5, devicePixelRatio || 1);
    W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.min(600, Math.round((W * H) / (W < 640 ? 2200 : 3400)));
    P = Array.from({ length: n }, () => spawn({}, true));
  };
  function spawn(p, anywhere) {
    p.x = anywhere ? Math.random() * W : -20 + Math.random() * W * 0.3;
    p.y = Math.random() * H;
    p.age = 0; p.life = 90 + Math.random() * 160;
    return p;
  }

  // A smooth field of directions: a few slow waves added together.
  const flow = (x, y) => {
    const a = Math.sin(x * 0.0021 + t * 0.07) * 1.1 + Math.cos(y * 0.0029 - t * 0.05) * 1.0 + Math.sin((x - y) * 0.0012 + t * 0.03) * 0.7;
    return [0.85 + Math.cos(a) * 0.75, Math.sin(a) * 0.75];
  };

  const readInk = () => {
    const c = getComputedStyle(root).getPropertyValue('--ink').trim();
    const m = c.match(/^#([0-9a-f]{6})$/i);
    if (m) { const v = parseInt(m[1], 16); ink = `${v >> 16},${(v >> 8) & 255},${v & 255}`; }
  };

  // How strongly the air shows: full on the cover, thinner through the planet chapters, gone by the dot map.
  const strength = () => {
    const y = scrollY, g = document.getElementById('globe'), f = document.getElementById('field');
    const gEnd = g ? g.offsetTop + g.offsetHeight : H * 4, fTop = f ? f.offsetTop : gEnd + H;
    if (y < H * 0.4) return 1;
    if (y < H * 1.2) return 1 - ((y - H * 0.4) / (H * 0.8)) * 0.55;
    if (y < fTop - H) return 0.45;
    return Math.max(0, 0.45 * (1 - (y - (fTop - H)) / (H * 0.6)));
  };

  function step(now) {
    raf = 0;
    const k = strength();
    cv.style.opacity = k.toFixed(3);
    const stopped = calm.matches || document.hidden || (pauseBtn && pauseBtn.getAttribute('aria-pressed') === 'true');
    if (k <= 0 || stopped) { if (k <= 0 || calm.matches) ctx.clearRect(0, 0, W, H); last = 0; return; }
    const dt = last ? Math.min(3, (now - last) / 16.7) : 1; last = now;
    t += dt / 60;
    if (frame++ % 20 === 0) readInk();

    // Scrolling moves the air with the page, and stirs it a little.
    const dy = scrollY - lastY; lastY = scrollY;
    push = push * 0.92 + Math.min(6, Math.abs(dy) * 0.04);

    // The planet in the headline: the air parts around it like flow around a cylinder.
    const o = document.getElementById('globeO');
    let cx = -1e4, cy = -1e4, R = 0;
    if (o) { const b = o.getBoundingClientRect(); if (b.bottom > 0 && b.top < H) { cx = b.left + b.width / 2; cy = b.top + b.height / 2; R = b.width * 0.62; } }

    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,0.04)';
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = `rgba(${ink},${W < 640 ? 0.2 : 0.26})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const sp = 1.1 + push;
    for (const p of P) {
      let [vx, vy] = flow(p.x, p.y);
      if (R) {
        const rx = p.x - cx, ry = p.y - cy, d2 = rx * rx + ry * ry, d = Math.sqrt(d2);
        if (d < R) { spawn(p); continue; }
        if (d < R * 4) {
          const nx = rx / d, ny = ry / d, q = (R * R) / d2, vn = vx * nx + vy * ny, vt = -vx * ny + vy * nx;
          const n2 = vn * (1 - q), t2 = vt * (1 + q);
          vx = n2 * nx - t2 * ny; vy = n2 * ny + t2 * nx;
        }
      }
      const x0 = p.x, y0 = p.y;
      p.x += vx * sp * dt; p.y += vy * sp * dt - dy * 0.35;
      p.age += dt;
      if (p.age > p.life || p.x > W + 20 || p.x < -40 || p.y < -40 || p.y > H + 40) { spawn(p, p.age > p.life); continue; }
      if (Math.abs(dy) < 60) { ctx.moveTo(x0, y0); ctx.lineTo(p.x, p.y); }
    }
    ctx.stroke();
    raf = requestAnimationFrame(step);
  }
  const kick = () => { if (!raf) raf = requestAnimationFrame(step); };

  size(); readInk();
  addEventListener('resize', () => { size(); kick(); });
  addEventListener('scroll', kick, { passive: true });
  document.addEventListener('visibilitychange', kick);
  calm.addEventListener?.('change', kick);
  if (pauseBtn) pauseBtn.addEventListener('click', () => setTimeout(kick, 0));
  kick();
}
