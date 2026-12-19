"""Print markdown metric tables from ml/metrics.json (used to write ml/README.md)."""
import json, os
r = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "metrics.json")))
names = {"raw": "Raw forecast", "bias": "Per-lead bias", "model": "Model"}
for sp, title in [("val", "Validation (seen cities, 2026-06-23 to 2026-08-15)"), ("test", "Test (seen cities, 2026-08-23 to 2026-10-31)"),
                  ("holdout_test", "Held-out cities, test period (never in training)"), ("holdout_val", "Held-out cities, validation period")]:
    print(f"\n**{title}**\n\n| Method | Rows | MAE all | Lead 1 | Lead 3 | Lead 5 | Lead 7 | Hot tail, forecast Tw >= 24 (rows) | Hot tail, ERA5 Tw >= 24 (rows) | Mean residual (ERA5 minus corrected) |\n|---|---|---|---|---|---|---|---|---|---|")
    for k, m in r[sp].items():
        print(f"| {names[k]} | {m['n']} | {m['mae']:.3f} | {m['lead1']:.3f} | {m['lead3']:.3f} | {m['lead5']:.3f} | {m['lead7']:.3f} | {m['hot_fc_mae']:.3f} ({m['hot_fc_n']}) | {m['hot_ref_mae']:.3f} ({m['hot_ref_n']}) | {-m['bias']:+.3f} |")
