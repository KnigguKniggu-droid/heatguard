"""Train a small model that predicts forecast error = reference wet-bulb - forecast wet-bulb.

Reads cached raw responses from ml/cache (see fetch.py). Writes ml/model.json, test/fixtures and ml/metrics.json.
Run: python ml/train.py
"""
import json, os, sys
import numpy as np
from sklearn.ensemble import GradientBoostingRegressor
from sklearn.linear_model import Ridge

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from fetch_config import CITIES, LEADS, START, END  # noqa: E402

HOLDOUT = ["Riyadh", "Darwin", "Lima", "Houston"]  # whole cities never used for fitting or model choice
STEP = 3  # keep every 3rd hour (UTC 00,03,...) to cut rows and autocorrelation
# Time split (UTC dates). Each gap is 7 days, equal to the longest lead.
TRAIN_END, VAL_START, VAL_END, TEST_START = "2026-06-15", "2026-06-23", "2026-08-15", "2026-08-23"
HOT = 24.0
FEATURES = ["t", "rh", "p", "tw", "lead", "sin_h", "cos_h", "sin_d", "cos_d", "lat", "elev"]


def sat_vap(t): return 6.112 * np.exp(17.67 * t / (t + 243.5))
def dew_point(t, rh):
    g = np.log(np.maximum(rh, 0.1) / 100) + 17.67 * t / (t + 243.5)
    return 243.5 * g / (17.67 - g)


def wet_bulb(t, rh, p):
    """Same equation and 60-step bisection as heat.js wetBulb."""
    t, rh, p = (np.asarray(a, float) for a in (t, rh, p))
    e = rh / 100 * sat_vap(t)
    lo, hi = dew_point(t, rh) - 1, t + 0.001
    for _ in range(60):
        mid = (lo + hi) / 2
        f = sat_vap(mid) - 6.6e-4 * (1 + 0.00115 * mid) * p * (t - mid) - e
        pos = f > 0
        hi = np.where(pos, mid, hi)
        lo = np.where(pos, lo, mid)
    return (lo + hi) / 2


def feats(t, rh, p, lead, lat, elev, solar_hour, doy):
    tw = wet_bulb(t, rh, p)
    a, b = 2 * np.pi * np.asarray(solar_hour, float) / 24, 2 * np.pi * np.asarray(doy, float) / 365.25
    lat, elev = (np.broadcast_to(np.asarray(v, float), np.shape(t)) for v in (lat, elev))
    return np.column_stack([t, rh, p, tw, lead, np.sin(a), np.cos(a), np.sin(b), np.cos(b), lat, elev]), tw


def load():
    rows = []
    for name, lat, lon in CITIES:
        s = name.replace(" ", "_")
        if not (os.path.exists(f"{HERE}/cache/{s}_fc.json") and os.path.exists(f"{HERE}/cache/{s}_era.json")): print("missing", name); continue
        fc = json.load(open(f"{HERE}/cache/{s}_fc.json"))
        era = json.load(open(f"{HERE}/cache/{s}_era.json"))
        times = np.array(fc["hourly"]["time"], dtype="datetime64[h]")
        assert list(fc["hourly"]["time"]) == list(era["hourly"]["time"]), name
        idx = np.arange(0, len(times), STEP)
        g = lambda d, k: np.array([np.nan if v is None else v for v in d["hourly"][k]], float)[idx]
        ref_tw = wet_bulb(g(era, "temperature_2m"), g(era, "relative_humidity_2m"), g(era, "surface_pressure"))
        tt = times[idx]
        day = tt.astype("datetime64[D]")
        hour = (tt - day).astype(float)
        doy = (day - day.astype("datetime64[Y]")).astype(float) + 1
        solar = (hour + lon / 15) % 24
        for d in LEADS:
            t, rh, p = (g(fc, f"{v}_previous_day{d}") for v in ("temperature_2m", "relative_humidity_2m", "surface_pressure"))
            X, tw = feats(t, rh, p, np.full(len(t), d), lat, fc["elevation"], solar, doy)
            ok = np.isfinite(X).all(1) & np.isfinite(ref_tw)
            rows.append(dict(city=np.full(ok.sum(), name), day=day[ok], X=X[ok], tw_fc=tw[ok], tw_ref=ref_tw[ok]))
    cat = lambda k: np.concatenate([r[k] for r in rows])
    return cat("city"), cat("day"), np.vstack([r["X"] for r in rows]), cat("tw_fc"), cat("tw_ref")


def mae(e): return float(np.mean(np.abs(e))) if len(e) else float("nan")


def report(mask, lead, tw_fc, tw_ref, preds):
    """preds: dict name -> predicted error. Returns metrics: overall, per lead, hot tail (by forecast and by reference wet-bulb)."""
    err = tw_ref - tw_fc
    out = {}
    for n, p in preds.items():
        r = err - p  # remaining error after correction
        m = {"n": int(mask.sum()), "mae": mae(r[mask]), "bias": float(np.mean(-r[mask])) if mask.any() else None}
        for L in LEADS:
            mm = mask & (lead == L); m[f"lead{L}"] = mae(r[mm])
        hf = mask & (tw_fc >= HOT); m["hot_fc_n"] = int(hf.sum()); m["hot_fc_mae"] = mae(r[hf])
        hr = mask & (tw_ref >= HOT); m["hot_ref_n"] = int(hr.sum()); m["hot_ref_mae"] = mae(r[hr])
        out[n] = m
    return out


def day_bootstrap(mask, day, a, b, reps=1000, seed=0):
    """Paired block bootstrap by calendar day: CI of MAE(a) - MAE(b) where a, b are absolute residuals."""
    rng = np.random.default_rng(seed)
    days = np.unique(day[mask])
    sa = np.array([np.abs(a[mask & (day == d)]).sum() for d in days]); sb = np.array([np.abs(b[mask & (day == d)]).sum() for d in days])
    n = np.array([(mask & (day == d)).sum() for d in days])
    diffs = []
    for _ in range(reps):
        k = rng.integers(0, len(days), len(days))
        diffs.append((sa[k].sum() - sb[k].sum()) / n[k].sum())
    return [float(np.percentile(diffs, 2.5)), float(np.percentile(diffs, 97.5))]


# ---- export / pure inference mirroring model.js ----
def round6(x): return float(f"{x:.6g}")


def export_gbr(gbr, scaler_free=True):
    feat, thr, left, right, roots = [], [], [], [], []
    for est in gbr.estimators_[:, 0]:
        t = est.tree_
        off = len(feat); roots.append(off)
        for i in range(t.node_count):
            leaf = t.children_left[i] == -1
            feat.append(-1 if leaf else int(t.feature[i]))
            thr.append(round6(gbr.learning_rate * t.value[i, 0, 0]) if leaf else round6(t.threshold[i]))
            left.append(-1 if leaf else off + int(t.children_left[i]))
            right.append(-1 if leaf else off + int(t.children_right[i]))
    return dict(type="gbr", init=round6(float(gbr.init_.constant_[0, 0])), roots=roots, feat=feat, thr=thr, left=left, right=right)


def predict_export(m, X):
    out = np.full(len(X), m["init"])
    feat, thr, left, right = (np.array(m[k]) for k in ("feat", "thr", "left", "right"))
    for r in m["roots"]:
        n = np.full(len(X), r)
        while True:
            f = feat[n]; leaf = f < 0
            if leaf.all(): break
            go = X[np.arange(len(X)), np.where(leaf, 0, f)] <= thr[n]
            n = np.where(leaf, n, np.where(go, left[n], right[n]))
        out += thr[n]
    return out


def main():
    city, day, X, tw_fc, tw_ref = load()
    lead = X[:, 4]; err = tw_ref - tw_fc
    D = lambda s: np.datetime64(s)
    seen = ~np.isin(city, HOLDOUT)
    tr = seen & (day <= D(TRAIN_END))
    va = seen & (day >= D(VAL_START)) & (day <= D(VAL_END))
    te = seen & (day >= D(TEST_START))
    ho_va = ~seen & (day >= D(VAL_START)) & (day <= D(VAL_END))
    ho_te = ~seen & (day >= D(TEST_START))
    print("rows", {k: int(v.sum()) for k, v in dict(train=tr, val=va, test=te, holdout_val=ho_va, holdout_test=ho_te).items()}, "total", len(day))

    # Baselines
    zero = np.zeros(len(err))
    bias = np.zeros(len(err))
    for L in LEADS: bias[lead == L] = err[tr & (lead == L)].mean()
    bias_tbl = {int(L): float(err[tr & (lead == L)].mean()) for L in LEADS}

    # Candidate models, chosen on validation only (seen cities, middle period)
    rng = np.random.default_rng(0)
    sub = rng.choice(np.where(tr)[0], size=min(120000, tr.sum()), replace=False)
    cands = {}
    mu, sd = X[tr].mean(0), X[tr].std(0) + 1e-9
    ridge = Ridge(alpha=1.0).fit((X[sub] - mu) / sd, err[sub])
    cands["ridge"] = (ridge, lambda m, Z: m.predict((Z - mu) / sd))
    for nm, kw in {"gbr_d3_n80": dict(n_estimators=80, max_depth=3), "gbr_d4_n80": dict(n_estimators=80, max_depth=4),
                   "gbr_d3_n80_lad": dict(n_estimators=80, max_depth=3, loss="absolute_error")}.items():
        g = GradientBoostingRegressor(learning_rate=0.1, subsample=0.7, min_samples_leaf=200, random_state=0, **kw).fit(X[sub], err[sub])
        cands[nm] = (g, lambda m, Z: m.predict(Z))
    val_mae = {}
    for nm, (m, pr) in cands.items():
        val_mae[nm] = mae((err - pr(m, X))[va]); print("val MAE", nm, round(val_mae[nm], 4))
    val_mae["raw"] = mae(err[va]); val_mae["bias"] = mae((err - bias)[va])
    print("val MAE raw", round(val_mae["raw"], 4), "bias", round(val_mae["bias"], 4))
    best = min(cands, key=lambda k: val_mae[k])
    print("chosen on validation:", best)
    model, pr = cands[best]
    pred = pr(model, X)

    exported = None
    if best.startswith("gbr"):
        exported = export_gbr(model)
        pe = predict_export(exported, X[:2000])
        print("export vs sklearn max |diff|", float(np.abs(pe - pred[:2000]).max()))
        pred = predict_export(exported, X)  # evaluate exactly what ships
    else:  # ridge exported as coefficients
        exported = dict(type="ridge", mu=[round6(v) for v in mu], sd=[round6(v) for v in sd], coef=[round6(v) for v in ridge.coef_], init=round6(ridge.intercept_))
        pred = ((X - np.array(exported["mu"])) / np.array(exported["sd"])) @ np.array(exported["coef"]) + exported["init"]

    preds = {"raw": zero, "bias": bias, "model": pred}
    res = {"val_mae_by_candidate": val_mae, "chosen": best, "bias_table": bias_tbl}
    for nm, mask in dict(val=va, test=te, holdout_val=ho_va, holdout_test=ho_te).items():
        res[nm] = report(mask, lead, tw_fc, tw_ref, preds)
    # Per-city test MAE for model vs raw
    res["per_city_test"] = {c: {"raw": mae(err[(city == c) & (te | ho_te)]), "model": mae((err - pred)[(city == c) & (te | ho_te)]),
                                "n": int(((city == c) & (te | ho_te)).sum())} for c in sorted(set(city))}
    res["boot_test_diff_model_minus_raw"] = day_bootstrap(te, day, err - pred, err)
    res["boot_holdout_test_diff_model_minus_raw"] = day_bootstrap(ho_te, day, err - pred, err)
    res["splits"] = dict(start=START, end=END, train_end=TRAIN_END, val=[VAL_START, VAL_END], test=[TEST_START, END], step_hours=STEP,
                         holdout_cities=HOLDOUT, rows=dict(train=int(tr.sum()), val=int(va.sum()), test=int(te.sum()), holdout_val=int(ho_va.sum()), holdout_test=int(ho_te.sum())))
    res["features"] = FEATURES
    json.dump(res, open(f"{HERE}/metrics.json", "w"), indent=1)

    m = dict(version=1, target="reference wet-bulb minus forecast wet-bulb, deg C", features=FEATURES, leads=LEADS, **exported)
    s = json.dumps(m, separators=(",", ":"))
    open(f"{ROOT}/ml/model.json", "w").write(s)
    print("model.json bytes", len(s))

    # Fixed rows for the JS parity test: raw inputs + expected prediction from the exported model
    pick = rng.choice(np.where(te)[0], 40, replace=False)
    fx = []
    for i in pick:
        c = [cc for cc in CITIES if cc[0] == city[i]][0]
        row = X[i]
        # recover solar hour and day of year from the sin/cos features
        sh = (np.arctan2(row[5], row[6]) * 24 / (2 * np.pi)) % 24
        doy = (np.arctan2(row[7], row[8]) * 365.25 / (2 * np.pi)) % 365.25
        fx.append(dict(t=float(row[0]), rh=float(row[1]), p=float(row[2]), lead=int(row[4]), lat=float(row[9]), elev=float(row[10]),
                       solarHour=float(sh), doy=float(doy), expected=None))
    # recompute expected from the raw inputs exactly as JS will (features from raw -> exported model)
    F, _ = feats(*(np.array([f[k] for f in fx]) for k in ("t", "rh", "p", "lead", "lat", "elev", "solarHour", "doy")))
    exp = predict_export(exported, F) if exported["type"] == "gbr" else ((F - np.array(exported["mu"])) / np.array(exported["sd"])) @ np.array(exported["coef"]) + exported["init"]
    for f, e in zip(fx, exp): f["expected"] = float(e)
    os.makedirs(f"{ROOT}/test", exist_ok=True)
    json.dump(fx, open(f"{ROOT}/test/model_fixture.json", "w"), indent=0)


if __name__ == "__main__":
    main()
