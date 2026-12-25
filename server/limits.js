import { between } from './util.js';
export { between };

/** Hard ceilings enforced server-side. Customers and admins can tune settings but never exceed these. */
export const CEILINGS = { warmDaily: 30, steadyDaily: 100, gapMinSec: 45, batchMax: 10 };

export const DEFAULTS = {
  warmDaily: 20,        // daily cap during warm-up (first week of a number)
  steadyDaily: 50,      // daily cap after warm-up
  rampPerDay: 10,       // cap grows by this much each day until it reaches the target
  warmDays: 7,
  gapSec: [60, 180],    // random gap between messages
  batchSize: 5,
  batchPauseMin: [15, 30],
  hours: [8, 18],       // local sending window [start, end)
  tz: 'Africa/Lagos',
  failurePct: 5,        // auto-pause when failures exceed this share of attempts
  minSample: 20,
  weeklyPerContact: 1,  // campaign messages per contact per 7 days
};

const clamp = (v, lo, hi, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

export function effectiveSettings(overrides = {}) {
  const o = { ...DEFAULTS, ...overrides };
  const gapLo = clamp(o.gapSec?.[0], CEILINGS.gapMinSec, 3600, DEFAULTS.gapSec[0]);
  const gapHi = clamp(o.gapSec?.[1], gapLo, 7200, Math.max(gapLo, DEFAULTS.gapSec[1]));
  const pLo = clamp(o.batchPauseMin?.[0], 1, 600, DEFAULTS.batchPauseMin[0]);
  const pHi = clamp(o.batchPauseMin?.[1], pLo, 1200, Math.max(pLo, DEFAULTS.batchPauseMin[1]));
  const h0 = clamp(o.hours?.[0], 0, 23, DEFAULTS.hours[0]);
  const h1 = clamp(o.hours?.[1], h0 + 1, 24, DEFAULTS.hours[1]);
  let tz = DEFAULTS.tz;
  try { new Intl.DateTimeFormat('en', { timeZone: o.tz }); tz = o.tz; } catch { /* keep default */ }
  return {
    warmDaily: Math.round(clamp(o.warmDaily, 1, CEILINGS.warmDaily, DEFAULTS.warmDaily)),
    steadyDaily: Math.round(clamp(o.steadyDaily, 1, CEILINGS.steadyDaily, DEFAULTS.steadyDaily)),
    rampPerDay: Math.round(clamp(o.rampPerDay, 1, 50, DEFAULTS.rampPerDay)),
    warmDays: Math.round(clamp(o.warmDays, 1, 30, DEFAULTS.warmDays)),
    gapSec: [gapLo, gapHi],
    batchSize: Math.round(clamp(o.batchSize, 1, CEILINGS.batchMax, DEFAULTS.batchSize)),
    batchPauseMin: [pLo, pHi],
    hours: [h0, h1],
    tz,
    failurePct: clamp(o.failurePct, 1, 20, DEFAULTS.failurePct),
    minSample: Math.round(clamp(o.minSample, 5, 200, DEFAULTS.minSample)),
    weeklyPerContact: Math.round(clamp(o.weeklyPerContact, 1, 7, DEFAULTS.weeklyPerContact)),
  };
}

/** Daily cap for a number that has been sending for `ageDays` days (0 on its first day). */
export function dailyCap(s, ageDays) {
  const target = ageDays < s.warmDays ? s.warmDaily : s.steadyDaily;
  return Math.min(target, s.rampPerDay * (ageDays + 1));
}
