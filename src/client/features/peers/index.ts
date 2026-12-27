/**
 * Everyone else in the room, as you see them: where they are and what they're up to, walking,
 * sitting and smoking, what they said (a bubble over their head), and how loud they are to you.
 */
import * as THREE from 'three';
import { sameLook } from '../../../shared/avatar';
import { seatOn } from '../../../shared/maps';
import type { PeerInfo } from '../../../shared/protocol';
import type { Ctx } from '../../core/context';
import type { CoreState } from '../../core/ctx';
import { noOutline } from '../../core/outline';
import type { Parts } from '../../core/parts';
import { groundAt } from '../../player';
import { store } from '../../state';
import { clip } from '../../ui/dom';
import { renderPeople, updateSpeaking } from '../../ui/people';
import { whereabouts } from '../../ui/whereabouts';
import { Person } from '../../world/character';
import { disposeSprite, textSprite } from '../../world/toon';

/** Going faster than this (m/s), someone's running: a walk is 4.6 and a run 7.5 (see player/index.ts). */
const RUN_SPEED = 6;

export interface RemotePeer {
  person: Person;
  target: THREE.Vector3;
  rotY: number;
  moving: boolean;
  label: string;
  look: PeerInfo['look'];
  bubble?: { sprite: THREE.Sprite; until: number };
  /** Seconds walked since their last footstep. */
  stepT: number;
  /** How fast they're going (m/s), evened out: at a run, their feet say so. */
  speed: number;
}

/** Registers what follows the people in the office (store 'peers' and 'cars'), their ticks, and chat and peer.act. */
export function installPeers(ctx: Ctx, core: CoreState, parts: Pick<Parts, 'puff' | 'worlds' | 'walking' | 'talk' | 'hud'>) {
  const { scene, voice, sound, player } = ctx;
  const { plan } = parts.worlds;
  const remotes = new Map<string, RemotePeer>();
  const editProfile = () => parts.hud.editProfile();
  const walkTo = (id: string) => parts.walking.walkTo(id);

  function syncPeers() {
    for (const [id, peer] of store.peers) {
      // Everyone's in the one room with you: except someone on the 2D view, they're not standing anywhere.
      if (id === store.you || peer.lite) continue;
      let r = remotes.get(id);
      if (!r) {
        const person = new Person(peer.name, peer.color, peer.look);
        person.setCostume(store.theme.active);
        person.onSmoke = parts.puff;
        person.root.position.set(peer.x, peer.y, peer.z);
        scene.add(person.root);
        noOutline(person.root);
        r = { person, target: new THREE.Vector3(peer.x, peer.y, peer.z), rotY: peer.rotY, moving: false, label: '', look: { ...peer.look }, stepT: 0, speed: 0 };
        remotes.set(id, r);
      }
      const label = `${peer.name}|${peer.voice ? (peer.muted ? 'm' : 'v') : '-'}|${peer.color}`;
      if (label !== r.label) {
        r.label = label;
        r.person.setLabel(peer.name, peer.voice ? peer.muted : null);
        r.person.setColor(peer.color);
        noOutline(r.person.root);
      }
      if (!sameLook(peer.look, r.look)) {
        r.look = { ...peer.look };
        r.person.setLook(peer.look);
        noOutline(r.person.root);
      }
      r.person.setSmoking(!!peer.smoking);
      r.person.setGolf(!!peer.golfing);
      r.person.carry(peer.carrying);
      r.person.read(!!peer.reading);
      r.person.sit(peer.seat ? (seatOn(plan(), peer.seat)?.hips ?? null) : null);
      r.person.setDoing(whereabouts(peer, plan()));
    }
    for (const [id, r] of remotes) {
      const peer = store.peers.get(id);
      if (!peer || peer.lite) {
        scene.remove(r.person.root);
        remotes.delete(id);
      }
    }
    renderPeople(voice, editProfile, walkTo);
    parts.talk.refreshShares();
  }
  store.on('peers', syncPeers);

  ctx.ticks.add('others', ({ dt, t, now }) => {
    for (const [id, r] of remotes) {
      const p = store.peers.get(id);
      if (!p) continue;
      // Sitting, they're wherever their seat puts them.
      const sat = p.seat ? seatOn(plan(), p.seat) : undefined;
      const at = sat ?? p;
      r.target.set(at.x, at.y, at.z);
      const pos = r.person.root.position;
      const fromX = pos.x;
      const fromZ = pos.z;
      pos.lerp(r.target, Math.min(1, dt * 12));
      let diff = at.rotY - r.person.root.rotation.y;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      r.person.root.rotation.y += diff * Math.min(1, dt * 12);
      // On their feet if they're standing on something: the floor, a desk, a stair, the loft.
      const ground = groundAt(player.colliders, p.x, p.z, p.y);
      const airborne = !sat && p.y > ground + 0.05;
      const walking = !sat && p.moving && !airborne;
      r.person.update(dt, t, walking, airborne && Math.abs(pos.y - r.target.y) > 0.01);
      // Their walk cycle takes a step every π/11 seconds, and every π/14 at a run, as yours does.
      if (dt > 0) r.speed += (Math.min(RUN_SPEED * 2, Math.hypot(pos.x - fromX, pos.z - fromZ) / dt) - r.speed) * Math.min(1, dt * 5);
      const running = r.speed > RUN_SPEED;
      const stride = Math.PI / (running ? 14 : 11);
      r.stepT = walking ? r.stepT + dt : 0.2;
      if (r.stepT >= stride) {
        r.stepT -= stride;
        sound.stepAt(pos.x, pos.z, pos.y, running ? 1 : 0);
      }
      r.person.setVoiceLevel(p.voice && !p.muted ? voice.levelOf(id) : 0);
      r.person.emojiLift = r.bubble ? 0.45 : 0;
      if (r.bubble && now > r.bubble.until) {
        r.person.root.remove(r.bubble.sprite);
        disposeSprite(r.bubble.sprite);
        r.bubble = undefined;
      }
      const d = Math.hypot(pos.x - player.pos.x, pos.z - player.pos.z);
      voice.setVolume(id, d < 4 ? 1 : Math.max(0.2, 1 - (d - 4) / 16));
    }
  });
  let speakTick = 0;
  ctx.ticks.add('hud', ({ now }) => {
    if (now - speakTick > 200) {
      speakTick = now;
      // What people are up to changes as they walk about, not only when they open something.
      for (const [id, r] of remotes) {
        const p = store.peers.get(id);
        if (p) r.person.setDoing(whereabouts(p, plan()));
      }
      renderPeople(voice, editProfile, walkTo, false);
      updateSpeaking(voice);
    }
  });
  ctx.messages.on('chat', (msg) => sayBubble(msg.from, msg.text));
  ctx.messages.on('peer.act', (msg) => {
    const r = remotes.get(msg.id);
    if (msg.golf !== undefined) {
      // A club out at the tee, or back in the bag.
      const p = store.peers.get(msg.id);
      if (p) {
        if (msg.golf) p.golfing = true;
        else delete p.golfing;
      }
      r?.person.setGolf(msg.golf);
      return;
    }
    if (msg.smoke === undefined) {
      r?.person.reach();
      return;
    }
    const p = store.peers.get(msg.id);
    if (p) p.smoking = msg.smoke;
    r?.person.setSmoking(msg.smoke);
  });

  function sayBubble(from: string, text: string) {
    if (from === store.you) return;
    const r = remotes.get(from);
    if (!r) return;
    if (r.bubble) {
      r.person.root.remove(r.bubble.sprite);
      disposeSprite(r.bubble.sprite);
    }
    const sprite = textSprite(`💬 ${clip(text, 60)}`, { bg: '#ffffff', size: 34 });
    sprite.position.y = r.person.bubbleY;
    r.person.root.add(sprite);
    r.bubble = { sprite, until: performance.now() + 6000 };
  }

  return {
    /** Everyone else on your floor, as you see them, by peer id. */
    remotes,
  };
}
