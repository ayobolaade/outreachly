import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveSettings, dailyCap, CEILINGS } from '../server/limits.js';
import { normalizePhone, normalizeEmail, parseCsv } from '../server/util.js';

test('settings can never exceed the hard ceilings', () => {
  const s = effectiveSettings({ warmDaily: 500, steadyDaily: 9999, gapSec: [1, 2], batchSize: 99 });
  assert.equal(s.warmDaily, CEILINGS.warmDaily);
  assert.equal(s.steadyDaily, CEILINGS.steadyDaily);
  assert.ok(s.gapSec[0] >= CEILINGS.gapMinSec);
  assert.equal(s.batchSize, CEILINGS.batchMax);
});

test('daily cap ramps up and respects the warm-up week', () => {
  const s = effectiveSettings();
  assert.equal(dailyCap(s, 0), 10);
  assert.equal(dailyCap(s, 1), 20);
  assert.equal(dailyCap(s, 5), 20);   // still warming up
  assert.equal(dailyCap(s, 7), 50);   // steady state
});

test('phone and email normalisation', () => {
  assert.equal(normalizePhone('0803 123 4567'), '2348031234567');
  assert.equal(normalizePhone('+234 803 123 4567'), '2348031234567');
  assert.equal(normalizePhone('12345'), null);
  assert.equal(normalizeEmail(' Ada@Example.com '), 'ada@example.com');
  assert.equal(normalizeEmail('nope'), null);
});

test('csv parsing handles quotes and blank lines', () => {
  assert.deepEqual(parseCsv('name,phone\n"Ade, Jr",0803\n\nBola,0805\r\n'), [['name', 'phone'], ['Ade, Jr', '0803'], ['Bola', '0805']]);
});
