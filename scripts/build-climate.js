// Builds climate.json from saved Open-Meteo Climate API responses. Usage: node scripts/build-climate.js <folder of lat_lon.json files>
const fs = require('fs'), path = require('path');
const H = require('../heat.js'), { decades } = require('../climate.js'), CITIES = require('../cities.js');
const dir = process.argv[2], out = {};
for (const c of CITIES) {
  const f = path.join(dir, `${c[2]}_${c[3]}.json`);
  if (fs.existsSync(f)) out[`${c[2].toFixed(2)},${c[3].toFixed(2)}`] = decades(JSON.parse(fs.readFileSync(f, 'utf8')).daily, H);
}
fs.writeFileSync(path.join(__dirname, '..', 'climate.json'), JSON.stringify(out));
console.log(Object.keys(out).length, 'of', CITIES.length, 'cities');
