import { DurableObject } from 'cloudflare:workers';
import { RoomStorage, handleRequest } from './worker.mjs';

export class MahjongRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = new RoomStorage(ctx.storage);
  }

  fetch(request) {
    return this.room.fetch(request);
  }

  alarm() {
    return this.room.alarm();
  }
}

export default { fetch: handleRequest };
