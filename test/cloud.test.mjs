import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest, RoomStorage } from '../worker.mjs';
import { newRoom, ROOM_LIFETIME } from '../room.mjs';
import { player, startGame } from '../game.mjs';
import { waits } from '../rules.mjs';

function localWorker({ failBeforeAdopt = false } = {}) {
  const rooms = new Map();
  const env = {
    ASSETS: { fetch: () => new Response('潢川麻将') },
    ROOMS: {
      getByName(code, { locationHint }) {
        assert.equal(locationHint, 'weur');
        if (!rooms.has(code)) {
          const instance = { entries: new Map(), queue: Promise.resolve() };
          instance.storage = {
            get: async key => structuredClone(instance.entries.get(key)),
            put: async (key, room) => instance.entries.set(key, structuredClone(room)),
            setAlarm: async when => { instance.nextAlarm = when; },
            deleteAll: async () => instance.entries.clear(),
          };
          rooms.set(code, instance);
        }
        const instance = rooms.get(code);
        return {
          fetch(url, init) {
            if (failBeforeAdopt && new URL(url).pathname === '/internal/adopt') {
              failBeforeAdopt = false;
              return Response.json({ error: '临时断开' }, { status: 503 });
            }
            const result = instance.queue.then(() => new RoomStorage(instance.storage).fetch(new Request(url, init)));
            instance.queue = result.catch(() => {});
            return result;
          },
        };
      },
    },
  };
  return { call: request => handleRequest(request, env), rooms };
}

function workerClient(options) {
  const external = process.env.MAHJONG_TEST_WORKER_URL;
  const local = external ? null : localWorker(options);
  const base = external ?? 'https://mahjong.test';
  const request = (path, init) => {
    const req = new Request(base + path, init);
    return local ? local.call(req) : fetch(req);
  };
  async function post(operation, body) {
    const response = await request('/api/' + operation, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: new URL(base).origin },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }
  return { local, post };
}

const credentials = ({ token, code }) => ({ token, code });

test('云端唤醒旧房间的自动出牌，在无浏览器操作时也会打出普通牌', async () => {
  const code = '4826';
  const startedAt = Date.now();
  const room = newRoom(code, startedAt);
  room.players = ['房主', '客人', '另一个客人', '第四位玩家'].map(name => player(name));
  room.tokens = ['host', 'guest'];
  room.round = 1;
  room.game = startGame(room.players);
  const waiting = [0, 1, 2, 3, 4, 5, 9, 10, 11, 18, 19, 20, 27];
  room.game.seats[0].hand = [...waiting, 14];
  room.game.seats[0].ready = waits(waiting, []);
  room.game.drawn = 14;
  let pending = startedAt + ROOM_LIFETIME;
  let saved = room;
  const storage = new RoomStorage({
    get: async () => structuredClone(saved),
    put: async (_key, value) => { saved = value; },
    getAlarm: async () => pending,
    setAlarm: async time => { pending = time; },
  });
  const state = await storage.fetch(new Request('https://mahjong.test/api/state', {
    method: 'POST',
    body: JSON.stringify({ token: 'guest', code }),
  }));
  assert.equal(state.status, 200);
  assert.ok(pending < startedAt + 5000);
  await storage.alarm();
  assert.equal(saved.game.seats[0].discards.at(-1).tile, 14);
  assert.equal(saved.revision, 1);
});

test('等候页改名同步给同桌，保存原座位，开局后关闭改名', async () => {
  const { post } = workerClient();
  const created = (await post('create', { name: '房主' })).data;
  const host = credentials(created);
  const joined = (await post('join', { code: host.code, name: '来客' })).data;
  const guest = credentials(joined);
  assert.equal((await post('rename', { code: host.code, name: '陌生人' })).status, 403);
  assert.equal((await post('rename', { ...guest, name: '   ' })).status, 400);
  const renamed = await post('rename', { ...guest, name: '  新昵称  ', seat: 0 });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.code, host.code);
  assert.equal(renamed.data.seat, joined.seat);
  const synced = await post('state', { ...host, knownRevision: joined.revision });
  assert.deepEqual(synced.data.players.map(player => player.name), ['房主', '新昵称']);
  assert.equal((await post('state', guest)).data.players[joined.seat].name, '新昵称');
  assert.equal((await post('rename', { ...host, name: '新房主名' })).status, 200);
  const started = await post('start', host);
  assert.deepEqual(started.data.players.slice(0, 2).map(player => player.name), ['新房主名', '新昵称']);
  assert.equal((await post('rename', { ...guest, name: '牌局中' })).status, 409);
});

test('跨网版隔离房间，在并发请求下只保存一次出牌，支持座位恢复', async () => {
  const { local, post } = workerClient();
  const created = await post('create', { name: '阿甲' });
  const remote = await post('join', { name: '阿乙', code: created.data.code });
  assert.equal(created.status, 200);
  assert.equal(remote.status, 200);
  assert.match(created.data.code, /^\d{4}$/);
  const host = credentials(created.data);
  const guest = credentials(remote.data);
  const other = await post('create', { name: '另一桌' });
  assert.notEqual(other.data.code, host.code);
  assert.equal((await post('state', { code: other.data.code, token: host.token })).status, 403);
  assert.equal((await post('start', guest)).status, 400);
  const startResponses = await Promise.all([post('start', host), post('start', host)]);
  assert.deepEqual(startResponses.map(item => item.status).sort(), [200, 400]);
  const started = startResponses.find(item => item.status === 200).data;
  assert.equal(started.players.filter(item => item.bot).length, 2);
  assert.equal(started.game.sounds.at(-1).type, 'draw');
  const action = {
    type: 'discard', tile: started.game.drawn, prompt: started.game.prompt,
  };
  const moves = await Promise.all(
    [post('play', { ...host, round: started.round, action }), post('play', { ...host, round: started.round, action })],
  );
  assert.deepEqual(moves.map(item => item.status).sort(), [200, 400]);
  const refreshed = await post('state', guest);
  assert.equal(refreshed.data.round, started.round);
  assert.equal(refreshed.data.game.seats[0].discards.length, 1);
  assert.ok(refreshed.data.game.sounds.some(event => event.type === 'discard'));
  assert.equal(refreshed.data.game.seats[0].hand, undefined);
  const unchanged = await post('state', { ...guest, knownRevision: refreshed.data.revision });
  assert.equal(unchanged.data.game?.seats[0].hand, undefined);
  assert.ok(unchanged.data.revision >= refreshed.data.revision);
  if (local) {
    const stored = local.rooms.get(host.code);
    const saved = await stored.storage.get('room');
    assert.equal(saved.game.players, saved.players);
    assert.ok(stored.nextAlarm > Date.now());
  }
});

test('只有房主能重开，支持沿用原码、换四位码，以及重连后找回新房间', async () => {
  const { local, post } = workerClient({ failBeforeAdopt: true });
  const created = await post('create', { name: '房主' });
  assert.equal(created.status, 200);
  const host = credentials(created.data);
  const guest = credentials((await post('join', { code: host.code, name: '老朋友' })).data);
  const first = (await post('start', host)).data;
  const restored = await post('state', guest);
  assert.equal(restored.data.seat, 1);
  assert.deepEqual(restored.data.game.hand.length, 13);
  assert.equal((await post('reopen', { ...guest, mode: 'same', round: first.round })).status, 403);
  const same = await post('reopen', { ...host, mode: 'same', round: first.round });
  assert.equal(same.status, 200);
  assert.equal(same.data.code, host.code);
  assert.equal(same.data.game, null);
  assert.equal(same.data.players.length, 1);
  assert.equal((await post('state', guest)).status, 403);
  const guestAgain = credentials((await post('join', { code: host.code, name: '老朋友' })).data);
  await post('reopen', { ...host, mode: 'same', round: first.round });
  assert.equal((await post('state', guestAgain)).status, 200);
  const second = (await post('start', host)).data;
  assert.equal(second.round, first.round + 1);

  const moved = await post('reopen', { ...host, mode: 'new', round: second.round });
  assert.equal(moved.status, local ? 503 : 200);
  const recovered = await post('state', host);
  assert.equal(recovered.status, 200);
  assert.match(recovered.data.code, /^\d{4}$/);
  assert.notEqual(recovered.data.code, host.code);
  assert.equal(recovered.data.token, host.token);
  assert.equal(recovered.data.game, null);
  assert.equal(recovered.data.players.length, 1);
  assert.equal((await post('state', guestAgain)).status, 403);
  assert.equal((await post('join', { name: '迟到', code: host.code })).status, 404);
  const newGuest = await post('join', { name: '新朋友', code: recovered.data.code });
  assert.equal(newGuest.status, 200);
  const retried = await post('reopen', { ...host, mode: 'new', round: second.round });
  assert.equal(retried.data.code, recovered.data.code);
  assert.equal(retried.data.players.length, 2);
  const third = await post('start', credentials(recovered.data));
  assert.equal(third.status, 200);
  assert.equal(third.data.game.phase, 'turn');
});
