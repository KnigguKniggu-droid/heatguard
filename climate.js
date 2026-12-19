// Averages 90 years of daily climate model output into decades. Shared by the page, the snapshot builder and the tests.
(function (root) {
  function decades(daily, H) {
    const yrs = {}, out = [];
    daily.time.forEach((t, i) => {
      const T = daily.temperature_2m_max[i], R = daily.relative_humidity_2m_min[i];
      if (T == null || R == null) return;
      const y = (yrs[t.slice(0, 4)] ||= { hi: 0, sev: 0, max: -99 });
      const tw = H.wetBulb(T, R);
      if (tw >= 26) y.hi++;
      if (tw >= 28) y.sev++;
      if (tw > y.max) y.max = tw;
    });
    for (let s = 1960; s < 2050; s += 10) {
      const ys = Object.entries(yrs).filter(([y]) => +y >= s && +y < s + 10).map(([, v]) => v);
      if (!ys.length) continue;
      out.push({ s, hi: ys.reduce((a, v) => a + v.hi, 0) / ys.length, sev: ys.reduce((a, v) => a + v.sev, 0) / ys.length, max: Math.max(...ys.map((v) => v.max)) });
    }
    return out;
  }
  const api = { decades };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.HG_CLIMATE = api;
})(typeof self !== 'undefined' ? self : this);
