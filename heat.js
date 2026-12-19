// HeatGuard science core. Pure functions, no DOM. Works in the browser (window.Heat) and Node (module.exports).
(function (root) {
  // Saturation vapour pressure over water, hPa (Bolton 1980).
  function satVap(tC) {
    return 6.112 * Math.exp((17.67 * tC) / (tC + 243.5));
  }

  // Actual vapour pressure, hPa.
  function vapPressure(tC, rh) {
    return (rh / 100) * satVap(tC);
  }

  // Dew point, °C (inverse of Bolton).
  function dewPoint(tC, rh) {
    const g = Math.log(Math.max(rh, 0.1) / 100) + (17.67 * tC) / (tC + 243.5);
    return (243.5 * g) / (17.67 - g);
  }

  // Station pressure from elevation, hPa (standard atmosphere).
  function pressureAt(elevM) {
    return 1013.25 * Math.pow(1 - 2.25577e-5 * (elevM || 0), 5.25588);
  }

  // Psychrometric wet-bulb temperature, °C.
  // Solves e = es(Tw) - A·P·(T - Tw) with A = 6.6e-4·(1 + 0.00115·Tw) by bisection.
  // Pressure-aware, so it is correct at altitude.
  function wetBulb(tC, rh, pHpa) {
    const p = pHpa || 1013.25;
    const e = vapPressure(tC, rh);
    const f = (tw) => satVap(tw) - 6.6e-4 * (1 + 0.00115 * tw) * p * (tC - tw) - e;
    let lo = dewPoint(tC, rh) - 1, hi = tC + 0.001;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (f(mid) > 0) hi = mid; else lo = mid;
    }
    return (lo + hi) / 2;
  }

  // Stull (2011) empirical wet-bulb at sea level, °C. Used as an independent cross-check.
  function wetBulbStull(tC, rh) {
    return tC * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
      Math.atan(tC + rh) - Math.atan(rh - 1.676331) +
      0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh) - 4.686035;
  }

  // NWS heat index (Rothfusz regression with NWS adjustments), °C in and out.
  function heatIndex(tC, rh) {
    const T = tC * 9 / 5 + 32;
    let hi = 0.5 * (T + 61 + (T - 68) * 1.2 + rh * 0.094);
    if ((hi + T) / 2 >= 80) {
      hi = -42.379 + 2.04901523 * T + 10.14333127 * rh - 0.22475541 * T * rh -
        0.00683783 * T * T - 0.05481717 * rh * rh + 0.00122874 * T * T * rh +
        0.00085282 * T * rh * rh - 0.00000199 * T * T * rh * rh;
      if (rh < 13 && T >= 80 && T <= 112) hi -= ((13 - rh) / 4) * Math.sqrt((17 - Math.abs(T - 95)) / 17);
      else if (rh > 85 && T >= 80 && T <= 87) hi += ((rh - 85) / 10) * ((87 - T) / 5);
    }
    return (hi - 32) * 5 / 9;
  }

  // Shade WBGT estimate, °C (Australian Bureau of Meteorology approximation; no sun or wind term).
  function wbgtShade(tC, rh) {
    return 0.567 * tC + 0.393 * vapPressure(tC, rh) + 3.94;
  }

  // Risk bands on wet-bulb temperature. Thresholds are HeatGuard's own, anchored on:
  //  ~31 °C: measured limit for young healthy adults in humid heat (Vecellio et al., 2022)
  //   35 °C: theoretical limit of human survivability (Sherwood & Huber, 2010)
  const BANDS = [
    { max: 24, key: 'low', label: 'Low', advice: 'Normal activity. Drink water.' },
    { max: 26, key: 'moderate', label: 'Moderate', advice: 'Take breaks in shade during hard work.' },
    { max: 28, key: 'high', label: 'High', advice: 'Older adults, kids and outdoor workers at risk. Limit exertion.' },
    { max: 31, key: 'severe', label: 'Severe', advice: 'Body cooling is failing for vulnerable people. Move strenuous work, check on neighbours.' },
    { max: 35, key: 'extreme', label: 'Extreme', advice: 'Beyond the measured limit for healthy adults. Stay in cooled spaces.' },
    { max: Infinity, key: 'lethal', label: 'Unsurvivable', advice: 'Above the theoretical limit of human survival, even at rest in shade.' }
  ];

  function band(tw) {
    return BANDS.find((b) => tw < b.max);
  }

  // Turn raw hourly arrays into enriched hours. Uses live surface pressure when given, else pressure from elevation. warming: °C added to temperature at constant RH.
  function enrich(hourly, elevM, warming) {
    const p0 = pressureAt(elevM);
    const w = warming || 0;
    const sp = hourly.surface_pressure;
    return hourly.time.map((t, i) => {
      const temp = hourly.temperature_2m[i] + w;
      const rh = hourly.relative_humidity_2m[i];
      const tw = wetBulb(temp, rh, (sp && sp[i]) || p0);
      return { time: t, temp, rh, tw, hi: heatIndex(temp, rh), wbgt: wbgtShade(temp, rh), band: band(tw) };
    });
  }

  // Per-day summary: peak hour and the coolest 2-hour daylight window (06:00 to 20:00 local).
  function daily(hours) {
    const days = {};
    hours.forEach((h) => { (days[h.time.slice(0, 10)] ||= []).push(h); });
    return Object.entries(days).map(([date, hs]) => {
      const peak = hs.reduce((a, b) => (b.tw > a.tw ? b : a));
      const day = hs.filter((h) => { const hr = +h.time.slice(11, 13); return hr >= 6 && hr < 20; });
      let best = null;
      for (let i = 0; i + 1 < day.length; i++) {
        const m = (day[i].tw + day[i + 1].tw) / 2;
        if (!best || m < best.mean) best = { start: day[i].time, mean: m };
      }
      const risky = hs.filter((h) => h.tw >= 28).length;
      return { date, peak, best, risky, band: band(peak.tw) };
    });
  }

  const api = { satVap, vapPressure, dewPoint, pressureAt, wetBulb, wetBulbStull, heatIndex, wbgtShade, BANDS, band, enrich, daily };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Heat = api;
})(this);
