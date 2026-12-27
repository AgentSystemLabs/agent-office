// The room's dog.
import type { DogClientMsg } from '../../../shared/protocol.js';
import type { Ctx } from '../../office/context.js';
import { str } from '../../office/input.js';
import { DOG_BREED_NAMES, DOG_COAT_NAMES } from '../../../shared/dog.js';
import type { HandlerMap, RoomViewPieces } from './types.js';

export const dogView: RoomViewPieces['dog'] = (ctx) => ctx.room.dog.view();

export const dogHandlers = {
  'dog.pet'(ctx, c) {
    ctx.room.dog.pet(c.peer);
  },
  'dog.name'(ctx, c, msg) {
    const who = c.peer.name;
    const name = ctx.room.dog.rename(str(msg.name, 200));
    ctx.toastAll(`🐶 ${who} named the dog ${name}`);
  },
  'dog.breed'(ctx, c, msg) {
    const breed = ctx.room.dog.setBreed(msg.breed);
    if (breed) ctx.toastAll(`🐶 ${c.peer.name} made ${ctx.room.dog.dogName} a ${DOG_BREED_NAMES[breed].replace(/^\S+ /, '')}`);
  },
  'dog.coat'(ctx, c, msg) {
    if (ctx.room.dog.setCoat(msg.coat)) ctx.toastAll(`🐶 ${c.peer.name} gave ${ctx.room.dog.dogName} a ${(DOG_COAT_NAMES[msg.coat] ?? '').toLowerCase()} coat`);
  },
} satisfies HandlerMap<DogClientMsg>;
