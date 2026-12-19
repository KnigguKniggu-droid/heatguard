// HeatGuard forecast-error model. Pure functions, no DOM. Works in the browser (window.HeatModel) and Node (module.exports).
// Predicts (reference wet-bulb minus forecast wet-bulb) in °C from the forecast hour. Trained by ml/train.py.
(function (root) {
  const Heat = typeof module !== 'undefined' && module.exports ? require('../heat.js') : root.Heat;
  let M = null;
  function load(model) { M = model; return M; }

  // Feature vector, same order as model.features. solarHour: local solar hour (UTC hour + lon/15). doy: day of year.
  function features(i) {
    const tw = Heat.wetBulb(i.t, i.rh, i.p);
    const a = (2 * Math.PI * i.solarHour) / 24, b = (2 * Math.PI * i.doy) / 365.25;
    return [i.t, i.rh, i.p, tw, i.lead, Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b), i.lat, i.elev];
  }

  function predictFeatures(x) {
    if (M.type === 'ridge') {
      let s = M.init;
      for (let k = 0; k < x.length; k++) s += ((x[k] - M.mu[k]) / M.sd[k]) * M.coef[k];
      return s;
    }
    let s = M.init;
    for (const root of M.roots) {
      let n = root;
      while (M.feat[n] >= 0) n = x[M.feat[n]] <= M.thr[n] ? M.left[n] : M.right[n];
      s += M.thr[n];
    }
    return s;
  }

  // Predicted error, °C. i = { t, rh, p, lead, lat, elev, solarHour, doy }.
  function predictError(i) { return predictFeatures(features(i)); }

  const api = { load, features, predictError, isLoaded: () => !!M };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HeatModel = api;
})(this);
