const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const HM = require('../ml/model.js');
HM.load(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'ml', 'model.json'), 'utf8')));
const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'model_fixture.json'), 'utf8'));

test('fixture has rows', () => assert.ok(fx.length >= 20));
test('JS inference matches Python on fixed rows within 1e-6', () => {
  for (const r of fx) {
    const got = HM.predictError(r);
    assert.ok(Math.abs(got - r.expected) <= 1e-6, `${got} vs ${r.expected}`);
  }
});
test('model.json is under 150 KB', () => assert.ok(fs.statSync(path.join(__dirname, '..', 'ml', 'model.json')).size < 150 * 1024));
