import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAgyLimits } from '../src/server/agy-limits.js';

test('`agy usage` rows become the 5-hour and weekly windows of each model group, as percent used', () => {
  const out = [
    'Gemini Models\tWeekly Limit Remaining\t71%\t2027-01-03T09:12:37Z',
    'Gemini Models\tFive Hour Limit Remaining\t81%\t2026-12-31T03:16:10Z',
    'Claude and GPT models\tWeekly Limit Remaining\t100%\t',
    'Claude and GPT models\tFive Hour Limit Remaining\t100%',
    'not a row',
    '',
  ].join('\r\n');
  assert.deepEqual(parseAgyLimits(out), [
    { label: 'Gemini 5h', pct: 19, resetsAt: Date.parse('2026-12-31T03:16:10Z') },
    { label: 'Gemini week', pct: 29, resetsAt: Date.parse('2027-01-03T09:12:37Z') },
    { label: 'Claude/GPT 5h', pct: 0, resetsAt: undefined },
    { label: 'Claude/GPT week', pct: 0, resetsAt: undefined },
  ]);
  assert.deepEqual(parseAgyLimits('Error: not signed in'), []);
});
