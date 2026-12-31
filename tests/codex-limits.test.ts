import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCodexLimits } from '../src/server/codex-limits.js';

test('Codex uses the actual duration and converts reset seconds to milliseconds', () => {
  const plan = parseCodexLimits({ planType: 'plus', primary: { usedPercent: 23, windowDurationMins: 300, resetsAt: 123 },
    secondary: { usedPercent: 0, windowDurationMins: 10080 } });
  assert.equal(plan.plan, 'plus');
  assert.deepEqual(plan.windows, [{ label: '5h session', pct: 23, resetsAt: 123000 }, { label: 'Week', pct: 0, resetsAt: undefined }]);
  assert.deepEqual(parseCodexLimits({ primary: { usedPercent: 20, windowDurationMins: 60 }, secondary: null }).windows, []);
  assert.deepEqual(parseCodexLimits(null).windows, []);
});
