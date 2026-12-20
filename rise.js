// Section headings rise into place letter by letter as their section scrolls in, and sink back out as it leaves.
// Each letter climbs half its height out of a slight vertical stretch, 25 ms after the one before, with an ease-out
// and no overshoot. Coming back, the letters catch up on a critically damped follow, so they never jump.
// Readers get an untouched copy of every heading; reduced motion shows the words with a short fade and no travel.
const TIMING = { duration: 1.1, stagger: 0.022, rise: 50, stretch: 1.3, fade: [0.03, 0.35], enter: [0.94, 0.5], leave: [0.7, 0.2], lands: 3 };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const ease = (t) => 1 - (1 - t) ** 3;
const out2 = (t) => 1 - (1 - t) ** 2;
const reduceQ = matchMedia('(prefers-reduced-motion: reduce)');

function rise(el) {
  // A copy for screen readers; the split letters are hidden from them.
  const sr = document.createElement('span');
  sr.setAttribute('role', 'heading'); sr.setAttribute('aria-level', el.tagName[1]);
  sr.className = 'rise-sr'; sr.textContent = el.textContent.replace(/\s+/g, ' ').trim();
  el.setAttribute('aria-hidden', 'true'); el.after(sr);
  const chars = [];
  for (const n of [...el.childNodes]) {
    if (n.nodeType !== 3) continue;
    const frag = document.createDocumentFragment();
    for (const part of n.data.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) { frag.append(document.createTextNode(' ')); continue; }
      const word = document.createElement('span'); word.className = 'rise-word';
      for (const ch of part) { const c = document.createElement('span'); c.className = 'rise-char'; c.textContent = ch; word.append(c); chars.push(c); }
      frag.append(word);
    }
    n.replaceWith(frag);
  }
  el.classList.add('rise-split');
  const items = chars.map((c, i) => ({ el: c, start: i * TIMING.stagger, u: 0, f: 0, turned: 0, base: 0, was: '' }));
  const total = Math.max(0.01, (chars.length - 1) * TIMING.stagger + TIMING.duration);
  let lastAt = 0, backward = false;
  function render(at) {
    const T = at * total, turn = backward ? at > lastAt + 0.02 : at < lastAt - 0.02;
    if (turn) { backward = !backward; for (const it of items) { it.turned = it.u; it.base = it.f; } }
    if (backward ? at < lastAt : at > lastAt) lastAt = at;
    for (const it of items) {
      const u = clamp((T - it.start) / TIMING.duration, 0, 1);
      let i, op, tf = '';
      if (reduceQ.matches) { i = 1; op = smooth(u / 0.3); }
      else {
        i = backward ? (it.turned > 0 ? it.base * out2(Math.min(1, u / it.turned)) : 0)
          : it.turned >= 1 ? it.base : it.base + (1 - it.base) * ease(Math.max(0, (u - it.turned) / (1 - it.turned)));
        op = smooth((u - TIMING.fade[0]) / (TIMING.fade[1] - TIMING.fade[0])) * smooth(i / 0.6);
        tf = i >= 1 ? '' : `translateY(${(TIMING.rise * (1 - i)).toFixed(2)}%) scaleY(${(1 + (TIMING.stretch - 1) * (1 - i)).toFixed(4)})`;
      }
      it.u = u; it.f = i;
      const key = tf + '|' + op.toFixed(3);
      if (key !== it.was) { it.was = key; it.el.style.transform = tf; it.el.style.opacity = Math.max(0.001, op).toFixed(3); }
    }
  }
  // How far the heading is through the window: in as its top climbs, out as its section's bottom leaves.
  function visible() {
    if (reduceQ.matches) return 1;
    const r = el.getBoundingClientRect(), s = (el.closest('section, header') || el).getBoundingClientRect(), vh = innerHeight || 1, y = r.top / vh, yb = s.bottom / vh;
    const enter = clamp((TIMING.enter[0] - y) / (TIMING.enter[0] - TIMING.enter[1]), 0, 1);
    const leave = clamp((yb - TIMING.leave[1]) / (TIMING.leave[0] - TIMING.leave[1]), 0, 1);
    return Math.min(enter, leave);
  }
  let raf = 0, lag = { x: 0, v: 0 }, target = visible(), shown = -1, last = 0;
  function tick(now) {
    raf = 0;
    const dt = Math.min(0.1, (now - (last || now)) / 1000); last = now;
    const t = visible();
    if (t > target && !reduceQ.matches) lag.x += t - target;
    target = t;
    const k = TIMING.lands, a = lag.x, vv = lag.v + k * a, e = Math.exp(-k * dt);
    lag = { x: (a + vv * dt) * e, v: (lag.v - k * vv * dt) * e };
    if (Math.abs(lag.x) < 1e-4 && Math.abs(lag.v) < 1e-3) lag = { x: 0, v: 0 };
    const at = clamp(target - lag.x, 0, 1);
    if (Math.abs(at - shown) > 1e-5) { render(at); shown = at; }
    if (lag.x !== 0) raf = requestAnimationFrame(tick); else last = 0;
  }
  const kick = () => { if (!raf) raf = requestAnimationFrame(tick); };
  render(0); shown = 0; lag.x = target; kick();
  addEventListener('scroll', kick, { passive: true }); addEventListener('resize', kick);
}

(async () => {
  await Promise.race([document.fonts && document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
  document.querySelectorAll('[data-rise="heading"]').forEach(rise);
})();
