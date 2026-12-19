# Forecast-error model (experiment, NOT shipped in the app)

Goal: predict `reference wet-bulb minus forecast wet-bulb` for an Open-Meteo forecast hour, so the app could draw a corrected line.

**Result: not shipped.** The model beats the raw forecast on held-out time for cities it was trained on (MAE 0.903 to 0.863 deg C). It makes unseen cities worse (0.718 to 0.753 deg C). The gate for the UI line required both, so the page does not use it. `ml/model.json`, `ml/model.js` and `test/model.test.js` stay in the repo as a reproducible record. Nothing loads them.

## Sources
- Forecasts: Open-Meteo Previous Runs API (`previous-runs-api.open-meteo.com/v1/forecast`), variables `temperature_2m`, `relative_humidity_2m`, `surface_pressure` with suffixes `_previous_day1`, `_previous_day3`, `_previous_day5`, `_previous_day7`. Each suffix is a forecast issued about that many days before the valid hour. Best-match model chosen by Open-Meteo (not pinned).
- Reference: ERA5 via the Open-Meteo archive API (`archive-api.open-meteo.com/v1/archive`), same three variables.
- **ERA5 is a reanalysis, not a station observation.** It is a gridded model-plus-data-assimilation product. "Error" here means disagreement with ERA5. It is not error against a thermometer and hygrometer in the city. ERA5 has its own humidity and heat biases.
- Wet-bulb: same equation as `heat.js` (Bolton saturation vapour pressure, psychrometric equation, 60-step bisection), with the forecast hour's own surface pressure for the forecast and ERA5 surface pressure for the reference.
- Raw responses cached in `ml/cache` (gitignored). `ml/fetch.py` downloads, `ml/fetch_config.py` lists cities and dates.

## Data
- 15 of the sampled cities: Dubai, Mumbai, Singapore, Phoenix, Miami, Lagos, Khartoum, Cairo, Rio de Janeiro, Buenos Aires, Tokyo (11 seen) and Riyadh, Darwin, Lima, Houston (4 held out whole). I planned 18 cities. The API rate limit stopped the download at 15, so Dhaka, Perth and Manaus are missing.
- 2025-11-01 to 2026-10-31 UTC, every 3rd hour (00, 03, ... UTC), leads 1, 3, 5, 7 days. 175,200 rows total (15 x 2,920 x 4), none dropped.
- Row counts: train 79,904; validation 19,008; test 24,640 (seen cities). Held-out cities: validation 6,912; test 8,960. Held-out cities are never in training.

## Split dates (UTC, by time)
| Split | Dates |
|---|---|
| Train | 2025-11-01 to 2026-06-15 |
| Gap | 2026-06-16 to 2026-06-22 (7 days, equal to the longest lead) |
| Validation | 2026-06-23 to 2026-08-15 |
| Gap | 2026-08-16 to 2026-08-22 (7 days) |
| Test | 2026-08-23 to 2026-10-31 |

## Model
Features: forecast temperature, RH, pressure, forecast wet-bulb, lead day, sin/cos of local solar hour (UTC hour + lon/15), sin/cos of day of year, latitude, elevation.
Candidates: ridge, and three small `GradientBoostingRegressor` models (depth 3 or 4, 80 trees, one with absolute-error loss), trained on a subsample of up to 120,000 training rows. Choice used validation MAE on seen cities only. Validation MAE: ridge 0.854, gbr d3 0.805, gbr d4 0.807, gbr d3 LAD 0.795 (chosen), raw 0.859, per-lead bias 0.861. The chosen model is exported (20.7 KB `model.json`, thresholds rounded to 6 significant digits). The tables use the exported model, not the sklearn object. The test set was scored once by the final script run.

Baselines: the raw forecast (predicted error 0) and a per-lead constant bias fitted on train (lead 1: +0.148, lead 3: -0.046, lead 5: -0.064, lead 7: +0.050 deg C).

## Metrics (MAE in deg C of wet-bulb; lower is better)
"Hot tail" is shown two ways. Forecast Tw >= 24 is what an app can know at prediction time. ERA5 Tw >= 24 selects on the outcome, so it favours methods that predict a higher value. "Mean residual" is the mean of (ERA5 minus corrected forecast).

**Validation (seen cities, 2026-06-23 to 2026-08-15)**

| Method | Rows | MAE all | Lead 1 | Lead 3 | Lead 5 | Lead 7 | Hot tail, forecast Tw >= 24 (rows) | Hot tail, ERA5 Tw >= 24 (rows) | Mean residual (ERA5 minus corrected) |
|---|---|---|---|---|---|---|---|---|---|
| Raw forecast | 19008 | 0.859 | 0.686 | 0.787 | 0.936 | 1.027 | 0.715 (8014) | 0.699 (8252) | -0.042 |
| Per-lead bias | 19008 | 0.861 | 0.690 | 0.790 | 0.936 | 1.028 | 0.721 (8014) | 0.700 (8252) | -0.064 |
| Model | 19008 | 0.795 | 0.635 | 0.733 | 0.858 | 0.954 | 0.646 (8014) | 0.622 (8252) | -0.018 |

**Test (seen cities, 2026-08-23 to 2026-10-31)**

| Method | Rows | MAE all | Lead 1 | Lead 3 | Lead 5 | Lead 7 | Hot tail, forecast Tw >= 24 (rows) | Hot tail, ERA5 Tw >= 24 (rows) | Mean residual (ERA5 minus corrected) |
|---|---|---|---|---|---|---|---|---|---|
| Raw forecast | 24640 | 0.903 | 0.756 | 0.792 | 0.930 | 1.133 | 0.710 (9525) | 0.659 (9580) | -0.050 |
| Per-lead bias | 24640 | 0.905 | 0.757 | 0.796 | 0.930 | 1.137 | 0.715 (9525) | 0.659 (9580) | -0.072 |
| Model | 24640 | 0.863 | 0.701 | 0.764 | 0.892 | 1.095 | 0.669 (9525) | 0.648 (9580) | +0.114 |

**Held-out cities, test period (never in training)**

| Method | Rows | MAE all | Lead 1 | Lead 3 | Lead 5 | Lead 7 | Hot tail, forecast Tw >= 24 (rows) | Hot tail, ERA5 Tw >= 24 (rows) | Mean residual (ERA5 minus corrected) |
|---|---|---|---|---|---|---|---|---|---|
| Raw forecast | 8960 | 0.718 | 0.564 | 0.646 | 0.760 | 0.900 | 0.701 (1550) | 0.860 (1808) | +0.287 |
| Per-lead bias | 8960 | 0.717 | 0.534 | 0.662 | 0.785 | 0.887 | 0.710 (1550) | 0.860 (1808) | +0.265 |
| Model | 8960 | 0.753 | 0.591 | 0.698 | 0.807 | 0.916 | 0.758 (1550) | 0.964 (1808) | +0.397 |

**Held-out cities, validation period**

| Method | Rows | MAE all | Lead 1 | Lead 3 | Lead 5 | Lead 7 | Hot tail, forecast Tw >= 24 (rows) | Hot tail, ERA5 Tw >= 24 (rows) | Mean residual (ERA5 minus corrected) |
|---|---|---|---|---|---|---|---|---|---|
| Raw forecast | 6912 | 0.754 | 0.587 | 0.711 | 0.810 | 0.908 | 0.824 (1138) | 1.078 (1588) | +0.434 |
| Per-lead bias | 6912 | 0.752 | 0.546 | 0.735 | 0.842 | 0.888 | 0.831 (1138) | 1.076 (1588) | +0.412 |
| Model | 6912 | 0.769 | 0.615 | 0.732 | 0.819 | 0.910 | 0.834 (1138) | 1.078 (1588) | +0.323 |

Paired day-block bootstrap, 95% interval of MAE(model) minus MAE(raw), 1,000 resamples:
- Seen cities, test: [-0.050, -0.030] deg C (model better).
- Held-out cities, test: [+0.025, +0.045] deg C (model worse).

Per-city test MAE (raw to model): model is better in 10 of 11 seen cities (Cairo 0.948 to 0.799, Khartoum 1.094 to 1.000, Dubai 1.292 to 1.227; Buenos Aires only 1.068 to 1.060). It is worse in Phoenix (1.246 to 1.300). Of the held-out cities it is worse in Darwin, Houston, Lima and Riyadh (Lima 0.405 to 0.485).

## Reading the result
- The gain on seen cities is real but small: about 0.04 deg C, 4.4% of raw MAE. It is largest at lead 1 (0.756 to 0.701) and smallest at lead 3 (0.792 to 0.764).
- The per-lead constant bias does no better than the raw forecast. It is the right simple baseline, and the errors are not a constant offset.
- The model does not generalise to new places. With 11 training cities, latitude and elevation let the trees memorise city-specific errors. A model that cannot be trusted for a place it has not seen cannot go in an app that serves any city on the map.
- Hot tail (forecast Tw >= 24): small gain on seen cities (0.710 to 0.669), a loss on held-out cities (0.701 to 0.758).

## Limits
- ERA5 is a reanalysis, not an observation. Corrections toward ERA5 are not proven corrections toward the truth.
- Only about 12 months. Train covers Nov to mid-June, validation Jun to Aug, test Sep to Oct. The test season is absent from training for northern cities, which hurts any model with a seasonal feature. A second year would help. UNKNOWN: how much of the held-out loss comes from season shift and how much from new places.
- Only 15 cities, every 3rd hour, leads 1, 3, 5 and 7 days. Lead 2, 4 and 6 are not measured. No lead 0 (nowcast) data.
- The Open-Meteo "best match" model can change over time, which shifts the error pattern. The Previous Runs data is only a proxy for the live app forecast.
- Test numbers for 6 cities were seen once during a smoke test of the pipeline, before the remaining data was downloaded. The final run used a rule fixed beforehand (pick on validation, report test once) and a different, larger dataset.
- Small lat/elev feature set and no tuning beyond three configs. A longer series and more cities could change the answer.

## Reproduce
```
python ml/fetch.py     # polite: rate limited, resumes from ml/cache
python ml/train.py     # writes ml/model.json, ml/metrics.json, test/model_fixture.json
node --test test/*.test.js
```
`test/model.test.js` checks that `ml/model.js` matches the Python export within 1e-6 on 40 fixed test rows.
