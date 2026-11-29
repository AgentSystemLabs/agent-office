import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { dailyBrief, queue, vietnamTime, workspace } from './desks.mjs';
import { tellDesk, withOffice } from './office.mjs';
import { MarketingError, readPokeConfig } from './poke-config.mjs';
import { pollReplies } from './poke-replies.mjs';

const stateFile = path.join(workspace, '.marketing-state.json');

async function readState() {
  try {
    return JSON.parse(await readFile(stateFile, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new MarketingError('Cannot read the marketing scheduler state.');
  }
}

async function saveState(state) {
  const temp = `${stateFile}.tmp`;
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`);
  await rename(temp, stateFile);
}

const onError = (error) => console.error(error instanceof MarketingError ? error.message : 'Marketing could not reach the office or Poke.');

try {
  const { values } = parseArgs({ options: { 'schedule-only': { type: 'boolean' }, 'replies-only': { type: 'boolean' } } });
  if (values['schedule-only'] && values['replies-only']) throw new MarketingError('Choose only one mode.');
  await mkdir(queue, { recursive: true });
  const config = values['schedule-only'] ? null : await readPokeConfig(import.meta.dirname);
  const state = await readState();
  for (;;) {
    const [day, clock] = vietnamTime.format(new Date()).split(' ');
    if (!values['replies-only'] && clock >= '08:30' && clock < '12:00' && state.lastDaily !== day) {
      try {
        await withOffice((office) => tellDesk(office, 'desk-10', dailyBrief(day)));
        state.lastDaily = day;
        await saveState(state);
        console.log(`Đã giao kế hoạch ngày ${day} cho Phòng Marketing.`);
      } catch (error) {
        onError(error);
      }
    }
    if (config) {
      await pollReplies({
        config, queue, since: state.lastReply,
        onFrame: async (id) => {
          state.lastReply = id;
          await saveState(state);
        },
      }).catch(onError);
    }
    await delay(30_000);
  }
} catch (error) {
  onError(error);
  process.exitCode = 1;
}
