"""Shared constants for fetch.py and train.py."""
START, END = "2025-11-01", "2026-10-31"
LEADS = [1, 3, 5, 7]
# (name, lat, lon) from app.js CITIES
CITIES = [("Dubai",25.20,55.27),("Mumbai",19.08,72.88),("Singapore",1.29,103.85),("Phoenix",33.45,-112.07),
 ("Miami",25.76,-80.19),("Riyadh",24.71,46.68),("Lagos",6.45,3.39),("Darwin",-12.46,130.84),("Khartoum",15.50,32.56),
 ("Lima",-12.05,-77.04),("Cairo",30.04,31.24),("Houston",29.76,-95.37),("Rio de Janeiro",-22.91,-43.17),
 ("Buenos Aires",-34.60,-58.38),("Tokyo",35.68,139.69)]
VARS = ["temperature_2m", "relative_humidity_2m", "surface_pressure"]
