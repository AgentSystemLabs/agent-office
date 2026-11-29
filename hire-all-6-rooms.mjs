import { mkdir } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { marketingDesks, queue } from './scripts/marketing/desks.mjs';
import { officeDesks } from './scripts/marketing/office-desks.mjs';
import { withOffice } from './scripts/marketing/office.mjs';
import { MarketingError } from './scripts/marketing/poke-config.mjs';

try {
  const { values } = parseArgs({ options: { replace: { type: 'boolean' }, 'marketing-only': { type: 'boolean' } } });
  const tasks = values['marketing-only'] ? marketingDesks : [...officeDesks, ...marketingDesks];
  await mkdir(queue, { recursive: true });
  await withOffice(async (office) => {
    for (const { deskId, provider, label, color = '#2b2d42', prompt } of tasks) {
      if (label && office.labels[deskId]?.text !== label) {
        await office.wait((message) => message.t === 'plan' && message.plan.labels[deskId]?.text === label,
          { t: 'desk.label', deskId, text: label, color });
      }
      const existing = office.workers.get(deskId);
      if (existing && !values.replace) {
        console.log(`${deskId} already occupied. Pass --replace to re-hire.`);
        continue;
      }
      if (existing) {
        await office.wait((message) => message.t === 'worker.remove' && message.workerId === existing.id,
          { t: 'worker.kill', workerId: existing.id, cleanup: 'keep' });
      }
      await office.wait((message) => message.t === 'worker.update' && message.worker.deskId === deskId
        && message.worker.provider === provider,
      { t: 'worker.spawn', kind: 'agent', deskId, provider, prompt });
      console.log(`${deskId} hired (${provider}).`);
    }
  });
} catch (error) {
  console.error(error instanceof MarketingError ? error.message : 'Could not hire the office workers. Check the arguments and local office.');
  process.exitCode = 1;
}
