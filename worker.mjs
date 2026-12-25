import {
  ACTION_DELAY, ROOM_LIFETIME, RoomError, adoptRoom, dispatchRoom, endpointOf, newRoom,
  nextAutomatic, parseInput, requestRoom, runAutomatic,
} from './room.mjs';

const maxBodySize = 4096;
const roomKey = 'room';
const internalPaths = { '/internal/adopt': 'adopt', '/internal/retarget': 'retarget' };

function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

function errorResponse(error) {
  if (error instanceof RoomError) return json({ error: error.message }, error.status);
  console.error('Mahjong request failed', error.name);
  return json({ error: '牌桌暂时无法连接，请重试。' }, 503);
}

async function readInput(request) {
  if (!request.headers.get('content-type')?.startsWith('application/json') || !request.body) {
    throw new RoomError('请求格式有误。');
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let body = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return parseInput(body + decoder.decode());
      size += value.byteLength;
      if (size > maxBodySize) {
        await reader.cancel();
        throw new RoomError('请求内容过长。', 413);
      }
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export async function handleRequest(request, env) {
  const url = new URL(request.url);
  const endpoint = endpointOf(url.pathname);
  if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
  if (request.method !== 'POST' || !endpoint) return json({ error: '页面不存在。' }, 404);
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return json({ error: '请从麻将网页进入。' }, 403);
  try {
    const input = await readInput(request);
    const data = await dispatchRoom(endpoint, input, async (code, operation, payload) => {
      const stub = env.ROOMS.getByName(code, { locationHint: 'weur' });
      const path = operation === 'adopt' || operation === 'retarget' ? '/internal/' : '/api/';
      const response = await stub.fetch(url.origin + path + operation, {
        method: 'POST', body: JSON.stringify({ ...payload, code }),
      });
      const result = await response.json();
      if (!response.ok) throw new RoomError(result.error, response.status);
      return result;
    });
    return json(data);
  } catch (error) {
    return errorResponse(error);
  }
}

export class RoomStorage {
  constructor(storage) {
    this.storage = storage;
  }

  async save(room, now) {
    const automatic = nextAutomatic(room);
    const nextAlarm = automatic ? Math.max(automatic.at, now + 20) : room.touched + ROOM_LIFETIME;
    // Durable Objects batch these writes together when neither is awaited before the other.
    await Promise.all([this.storage.put(roomKey, room), this.storage.setAlarm(nextAlarm)]);
  }

  async fetch(request) {
    try {
      const path = new URL(request.url).pathname;
      const endpoint = endpointOf(path) ?? (Object.hasOwn(internalPaths, path) && internalPaths[path]);
      if (!endpoint || request.method !== 'POST') return json({ error: '页面不存在。' }, 404);
      const input = await request.json();
      const now = Date.now();
      let room = await this.storage.get(roomKey);
      if (room && now - room.touched >= ROOM_LIFETIME) room = undefined;
      if (endpoint === 'adopt') {
        const next = adoptRoom(room, input.code, input, now);
        if (!room) await this.save(next.room, now);
        return json(next.data);
      }
      if (endpoint === 'create') {
        if (room) return json({ error: '房间码已使用。' }, 409);
        room = newRoom(input.code, now);
      }
      const result = requestRoom(room, endpoint, input, now);
      if (endpoint !== 'state') {
        await this.save(room, now);
      } else if (room.game && room.game.promptAt === undefined) {
        // Wake a timeout or automatic move in a room saved by an earlier version.
        const automatic = nextAutomatic(room);
        if (automatic) {
          const due = Math.max(automatic.at, now + 20);
          const alarm = await this.storage.getAlarm();
          if (alarm === null || alarm > due) await this.storage.setAlarm(due);
        }
      }
      return json(result);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async alarm() {
    const room = await this.storage.get(roomKey);
    if (!room) return;
    const now = Date.now();
    const expires = room.touched + ROOM_LIFETIME;
    if (now >= expires) {
      await this.storage.deleteAll();
      return;
    }
    const action = nextAutomatic(room);
    if (action && action.at <= now + ACTION_DELAY) {
      runAutomatic(room, action, now);
      await this.save(room, now);
    } else {
      await this.storage.setAlarm(action ? action.at : expires);
    }
  }
}
