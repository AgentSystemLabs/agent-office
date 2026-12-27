/**
 * Arriving: everything the office says goes through ctx.messages from here (each type's `before`
 * handlers, the store, the routers, then its `after` handlers), and arriving (a welcome, a
 * project.view) is handled here; the rest are registered with what they're about. Also what the page
 * says about where you are: the project in the corner and the tab's title, the upgrade banner, and the
 * sign-ins a newcomer is greeted with.
 */
import { OFFICE_PLAN } from '../../shared/maps';
import { renderTitle } from '../shared/title';
import { lastSpot, store, type Spot } from '../state';
import { routeAccountsMessage } from '../ui/accounts';
import { routeProjectsMessage } from '../ui/projects';
import { openChangesFor, routeChangesMessage } from '../ui/changes';
import { $, toast } from '../ui/dom';
import { providerLabel } from '../ui/provider';
import { routePullMessage } from '../ui/pull';
import { openSignIns } from '../ui/signins';
import { routeTeamMessage } from '../ui/team';
import { openTerminalFor, routeTerminalMessage } from '../ui/terminal';
import { restarting, showRestarting, showUpgraded } from '../ui/upgrade';
import { routeWhiteboardMessage } from '../features/whiteboard/ui';
import type { Ctx } from './context';
import type { CoreState } from './ctx';
import type { Parts } from './parts';

export type ArrivalParts = Pick<Parts, 'worlds' | 'place' | 'maps' | 'views' | 'cards' | 'hoops' | 'golf' | 'focus'>;

/**
 * Registers arriving's messages and the routers (see the order below), and what follows the upgrade
 * and the project. Install it before anything else hears a welcome.
 */
export function installArrival(ctx: Ctx, core: CoreState, parts: ArrivalParts) {
  const { net, voice, player } = ctx;
  const { inOffice, plan } = parts.worlds;
  const { placeAt, placeAtSpawn } = parts.place;

  /** Whether the next welcome is this page's first (it puts you back where you were last time). */
  let firstWelcome = true;
  /** The server version this page was loaded with. */
  let bootVersion = '';
  let upgradePhase = '';

  net.onStatus((up) => $('conn').classList.toggle('hidden', up));
  /** Whether this page has shown someone their sign-ins yet (it greets a newcomer once). */
  net.onMessage((msg) => ctx.messages.dispatch(msg));
  ctx.messages.on(
    'welcome',
    () => {
      voice.reset();
      parts.views.seatedOnArrival();
    },
    'before',
  );
  ctx.messages.on('project.view', () => parts.views.seatedOnArrival(), 'before');
  ctx.messages.on('worker.remove', (msg) => parts.views.sendingHome(msg.workerId), 'before');
  // Once the store has it (the features have their own, registered with them, first).
  ctx.messages.onAny(() => parts.views.settled());
  ctx.messages.onAny(routeTerminalMessage);
  ctx.messages.onAny(routeChangesMessage);
  ctx.messages.onAny(routeTeamMessage);
  ctx.messages.onAny(routeAccountsMessage);
  ctx.messages.onAny(routePullMessage);
  ctx.messages.onAny(routeProjectsMessage);
  ctx.messages.onAny((msg) => routeWhiteboardMessage(msg, net));
  ctx.messages.on('welcome', (msg) => {
    const { maps } = parts;
    // A few pings, to line this page's clock up with the office's for the jukebox.
    for (let i = 0; i < 5; i++) setTimeout(() => net.send({ t: 'ping', at: performance.now() }), 200 + i * 500);
    const mine = store.peers.get(store.you);
    if (firstWelcome && mine) {
      firstWelcome = false;
      // Where the office put you: back in the spot you left (if there's still room there), else at the door.
      const saved = lastSpot();
      const sameMap = !!saved && (saved.map ?? OFFICE_PLAN.id) === plan().id;
      const b = plan().bounds;
      const inRoom = inOffice() || (mine.x > b.minX + 0.3 && mine.x < b.maxX - 0.3 && mine.z > b.minZ + 0.3 && mine.z < b.maxZ - 0.3);
      if (sameMap && inRoom && player.fits(mine.x, mine.z, mine.y)) placeAt(mine);
      else placeAtSpawn();
    } else if (!store.floor) placeAtSpawn();
    if (voice.inVoice || voice.sharing) net.send({ t: 'voice', voice: voice.inVoice, muted: voice.muted, sharing: voice.sharing });
    if (player.seat) net.send({ t: 'sit', seat: player.seat.key });
    const carrying = core.carrying;
    if (carrying) net.send({ t: 'carry', issue: carrying.issue, title: carrying.title });
    if (parts.golf.golf.active) net.send({ t: 'act', golf: true });
    // The office let go of the ball for you while you were away.
    parts.hoops.ballNews(false);
    // After a reconnect the server has forgotten which terminal we had open, and what we're doing.
    parts.focus.sendDoing(true);
    const openId = openTerminalFor();
    if (openId && store.workers.has(openId)) net.send({ t: 'worker.attach', workerId: openId });
    const watching = openChangesFor();
    if (watching && store.workers.has(watching.workerId)) net.send({ t: 'changes.watch', ...watching });
    renderProject();
    ctx.hud.refresh();
    // Back from a restart on another version: this page's code is stale, so load the new one.
    if (!bootVersion) bootVersion = msg.version;
    else if (msg.version !== bootVersion || restarting()) showUpgraded(msg.upgrade);
    upgradePhase = msg.upgrade.phase;
    voice.syncPeers();
  });
  ctx.messages.on('project.view', () => {
    const carrying = core.carrying;
    if (carrying) {
      toast(`📌 #${carrying.issue} stayed behind on the other project's board`);
      parts.cards.setCarrying(null);
    }
    renderProject();
  });
  ctx.messages.on('signins.needed', (msg) => openSignIns(net, msg.why));
  ctx.messages.on('toast', (msg) => toast(msg.text, msg.level));

  function renderUpgrade() {
    const u = store.upgrade;
    const banner = $('upgrade-banner');
    banner.classList.toggle('hidden', u.phase !== 'building');
    banner.textContent = `🛠️ ${u.by ?? 'Someone'} is upgrading the office. It restarts on the new version in a minute or two.`;
  }
  store.on('upgrade', renderUpgrade);
  ctx.messages.on('upgrade', (msg) => {
    if (msg.state.phase === 'restarting') showRestarting(msg.state, net);
    if (msg.state.phase === 'failed' && upgradePhase === 'building') toast(`The upgrade failed, so the office stays on ${msg.state.current?.sha ?? 'this version'}`, 'error');
    upgradePhase = msg.state.phase;
  });

  /** The project in the top bar: the one whose boards you're looking at. */
  function renderProject() {
    const p = store.project;
    renderTitle();
    if (!p) {
      $('project-name').textContent = '🏢 Agent Office';
      $('project-meta').textContent = store.floors.length ? 'Pick a project' : 'No projects yet — add one';
      $('project-meta').classList.add('lobby');
      ctx.world().setProjectName(store.floors.length ? 'Pick a project' : 'Office');
      return;
    }
    const n = store.floors.findIndex((f) => f.id === store.floor);
    $('project-meta').classList.remove('lobby');
    $('project-name').textContent = `🏢 ${p.name}`;
    $('project-meta').textContent = [n >= 0 && store.floors.length > 1 && `${n + 1} of ${store.floors.length} projects`, p.branch && `⎇ ${p.branch}`, p.dir, `default: ${providerLabel(p.defaultProvider, p)}`].filter(Boolean).join(' · ');
    ctx.world().setProjectName(p.name);
  }
  store.on('floors', renderProject);
  store.on('project', renderProject);

  /** Where to put you back when the office lets you in: where you are now, or before this page was loaded, where you were last time. */
  function whereNow(): Spot | null {
    return firstWelcome ? lastSpot() : parts.place.spotHere();
  }

  return { renderProject, whereNow };
}
