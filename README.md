# HeatGuard

Live wet-bulb heat risk for any city: the measure of whether sweat can still cool the human body.

Live site: https://heatguard-kartikeya-lathi.vercel.app

Devpost: https://devpost.com/software/heatguard-84adhc

Built for STEM For Tomorrow 2026.

## What it does

- Maps current wet-bulb temperature in 50 cities and across a 240-point global grid.
- Keeps one live 3D Earth (Three.js, WebGPU with a WebGL 2 fallback, then a 2D canvas) behind the whole page. The land is coloured by the 240 readings. The sky takes the colour of the number on the screen.
- Forecasts 7 days of hourly risk for any city, and marks the coolest two daylight hours of each day.
- Adjusts a personal planning limit for who is going outside and what they are doing.
- Shows the share of 31 GFS ensemble runs that pass that limit, hour by hour. This share is not calibrated.
- Shows a climate what-if (+0 to +4 °C) and a model projection of high-risk days from the 1960s to the 2040s.
- Explains the temperature and humidity relationship with an interactive 3D surface.

## How it works

`heat.js` solves the psychrometric equation by bisection, using Bolton (1980) saturation vapour pressure and live surface pressure. Stull (2011) is an independent cross-check. It also computes the NWS heat index and a shade WBGT estimate.

`ensemble.js` applies the same equation to every ensemble run. `api/world.js` is a small Vercel function that caches weather responses for all visitors. It accepts only known request types and validated coordinates. `climate.json` holds saved climate projections for the sampled cities, built by `scripts/build-climate.js`. If the function is missing or fails, the app calls Open-Meteo directly, then falls back to saved data.

Reference limits: 31 °C measured in healthy young adults (Vecellio et al. 2022) and 35 °C theoretical (Sherwood and Huber 2010). The risk bands are HeatGuard's own.

## Run and test

No build step and no API keys.

    python -m http.server 8765
    npm test

## Data and libraries

Open-Meteo (forecast, ensemble, geocoding, air quality, climate; CC BY 4.0), BigDataCloud reverse geocoding, Esri World Dark Gray basemap, Natural Earth land outline, Three.js 0.180.0, Leaflet 1.9.4, Lenis 1.3.32, and the Special Gothic and JetBrains Mono fonts.

## AI assistance

Claude Code (Anthropic) helped write and test the code, design and documentation.

## Machine learning experiment (not used in the app)

`ml/` holds a trained forecast correction. On later dates it lowered the average error from 0.903 to 0.863 °C for the 11 cities it learned from, but raised it from 0.718 to 0.753 °C for 4 cities it had never seen. HeatGuard serves any city, so the correction did not ship. The data, dates, method and limits are in `ml/README.md`.

## Limits

Shade estimates ignore sun and wind. The climate projection uses one model run. HeatGuard raises awareness and is not medical or safety advice.
