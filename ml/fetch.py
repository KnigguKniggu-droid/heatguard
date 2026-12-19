"""Download and cache raw Open-Meteo responses (previous-runs forecast + ERA5 archive)."""
import json, os, sys, time, urllib.request, urllib.parse, urllib.error
HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "cache")
from fetch_config import START, END, LEADS, CITIES, VARS
def get(url, params, path):
    if os.path.exists(path): return
    q = urllib.parse.urlencode(params, safe=",")
    for k in range(30):
        try:
            with urllib.request.urlopen(url + "?" + q, timeout=300) as r: data = r.read()
            json.loads(data); open(path, "wb").write(data); print("ok", path, len(data), flush=True); time.sleep(5); return
        except urllib.error.HTTPError as e:
            wait = 300 if e.code == 429 else 30  # 429: hourly limit, wait politely
            print("retry", path, e, "wait", wait, flush=True); time.sleep(wait)
        except Exception as e:
            print("retry", path, e, flush=True); time.sleep(30)
    sys.exit("failed " + path)
os.makedirs(CACHE, exist_ok=True)
for name, lat, lon in CITIES:
    s = name.replace(" ", "_")
    base = dict(latitude=lat, longitude=lon, start_date=START, end_date=END, timezone="UTC")
    fv = [f"{v}_previous_day{d}" for d in LEADS for v in VARS]
    get("https://previous-runs-api.open-meteo.com/v1/forecast", dict(base, hourly=",".join(fv)), f"{CACHE}/{s}_fc.json")
    get("https://archive-api.open-meteo.com/v1/archive", dict(base, hourly=",".join(VARS)), f"{CACHE}/{s}_era.json")
