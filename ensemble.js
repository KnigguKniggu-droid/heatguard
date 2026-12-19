// HeatGuard ensemble core. Pure functions, no DOM. Works in the browser (window.Ensemble) and Node (module.exports).
// Raw share of forecast members at or above a wet-bulb limit. Not calibrated.
(function (root) {
  const Heat = typeof module !== 'undefined' && module.exports ? require('./heat.js') : root.Heat;

  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  // Member keys look like "temperature_2m" (control run) and "temperature_2m_member01".
  // Returns the shared suffixes, e.g. ['', '_member01', ...], for temperature_2m.
  function memberSuffixes(hourly) {
    const out = [];
    Object.keys(hourly || {}).forEach((k) => {
      const m = /^temperature_2m(_member\d+)?$/.exec(k);
      if (m) out.push(m[1] || '');
    });
    return out.sort();
  }

  // Per hour: members with a usable temperature and humidity (n), members at or above limit (over), share p (0 to 1).
  // A member with a null temperature or humidity is skipped for that hour. A null surface pressure falls back to the elevation pressure.
  // warming (°C) is added to temperature at constant RH, the same as Heat.enrich.
  function exceedance(hourly, limit, elevM, warming) {
    if (!hourly || !Array.isArray(hourly.time)) return [];
    const suf = memberSuffixes(hourly), w = warming || 0, p0 = Heat.pressureAt(elevM);
    return hourly.time.map((time, i) => {
      let n = 0, over = 0;
      suf.forEach((s) => {
        const t = num((hourly['temperature_2m' + s] || [])[i]);
        const rh = num((hourly['relative_humidity_2m' + s] || [])[i]);
        if (t === null || rh === null) return;
        const sp = num((hourly['surface_pressure' + s] || [])[i]);
        n++;
        if (Heat.wetBulb(t + w, rh, sp && sp > 0 ? sp : p0) >= limit) over++;
      });
      return { time, n, over, p: n ? over / n : null };
    });
  }

  // Highest share at or after fromTime (ISO local, compared as text to the hour). Earliest hour wins a tie. Null if none has data.
  function peak(series, fromTime) {
    const from = fromTime ? fromTime.slice(0, 13) : '';
    let best = null;
    series.forEach((h) => {
      if (h.p === null || h.time.slice(0, 13) < from) return;
      if (!best || h.p > best.p) best = h;
    });
    return best;
  }

  const api = { memberSuffixes, exceedance, peak };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Ensemble = api;
})(this);
