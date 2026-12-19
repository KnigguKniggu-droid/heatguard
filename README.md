# HeatGuard

Live wet-bulb heat risk for any city: the measure of whether sweat can still cool the human body.

Live site: https://heatguard-kartikeya-lathi.vercel.app

Built for STEM For Tomorrow 2026.

## What it does

- Maps current wet-bulb temperature in 50 cities and across a 240-point global grid.
- Forecasts 7 days of hourly risk for any city, and marks the coolest two daylight hours of each day.
- Adjusts a personal planning limit for who is going outside and what they are doing.
- Shows a climate what-if (+0 to +4 °C) and a model projection of high-risk days from the 1960s to the 2040s.
- Explains the temperature and humidity relationship with an interactive 3D surface.

## How it works

`heat.js` solves the psychrometric equation by bisection, using Bolton (1980) saturation vapour pressure and live surface pressure. Stull (2011) is an independent cross-check. It also computes the NWS heat index and a shade WBGT estimate.

Reference limits: 31 °C measured in healthy young adults (Vecellio et al. 2022) and 35 °C theoretical (Sherwood and Huber 2010). The risk bands are HeatGuard's own.

## Run and test

No build step and no API keys.

    python -m http.server 8765
    node --test test/heat.test.js

## Data and libraries

Open-Meteo (forecast, geocoding, air quality, climate; CC BY 4.0), BigDataCloud reverse geocoding, Esri World Dark Gray basemap, Natural Earth land outline, Leaflet 1.9.4, Lenis 1.3.32, and the Bricolage Grotesque and JetBrains Mono fonts.

## AI assistance

Claude Code (Anthropic) helped write and test the code, design and documentation.

## Limits

Shade estimates ignore sun and wind. The climate projection uses one model run. HeatGuard raises awareness and is not medical or safety advice.
