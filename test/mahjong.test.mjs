import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { automaticAction, botAction, gameView, options, play, player, startGame } from '../game.mjs';
import { scoreWin, waits } from '../rules.mjs';
import { makeServer } from '../server.mjs';
import { TILE_ASSET_IDS, tileFace } from '../public/tiles.js';
import { createTurnReminder } from '../public/sound.js';

const ordinary = [0, 1, 2, 3, 4, 5, 9, 10, 11, 18, 19, 20, 27, 27];
const act = (game, seat, action) => play(game, seat, { ...action, prompt: game.prompt });
const names = ['阿一', '阿二', '阿三', '阿四'];
const valueOf = (items, name) => items.find(item => item.name === name)?.value;

test('牌面沿用游戏的牌编号，中发白映射到相应 SVG，暗牌使用牌背', () => {
  assert.equal(new Set(TILE_ASSET_IDS).size, 30);
  for (const [tile, id] of [[0, 'm1'], [17, 'p9'], [18, 's1'], [26, 's9'], [27, 'z7'], [28, 'z6'], [29, 'z5b'], [null, 'back']]) {
    assert.ok(tileFace(tile).includes('/assets/tiles/svg/' + id + '.svg'));
  }
  assert.ok(tileFace(18, { action: true, drawn: true }).includes('aria-label="1条"'));
});

test('普通胡按嘴给分，有番胡牌加一番，多种牌型叠加也只加一次', () => {
  const plain = scoreWin(ordinary, [], false);
  assert.equal(plain.fanTotal, 0);
  assert.deepEqual(plain.fans, []);
  assert.equal(plain.points, plain.mouthTotal);
  assert.equal(valueOf(plain.mouths, '点炮胡'), 1);
  const plainSelfDraw = scoreWin(ordinary, [], true);
  assert.equal(valueOf(plainSelfDraw.mouths, '自摸'), 2);
  assert.equal(plainSelfDraw.points, 4);
  const single = scoreWin([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 27, 27], [], false);
  assert.deepEqual(single.fans, [{ name: '一条龙', value: 1 }, { name: '有番胡牌加番', value: 1 }]);
  assert.equal(single.points, single.mouthTotal * 2);
  const fake = scoreWin([0, 1, 2, 3, 4, 5, 6, 7, 8, 1, 2, 3, 27, 27], [], true);
  assert.deepEqual(fake.fans, [{ name: '一条龙', value: 1 }, { name: '假红', value: 3 }, { name: '有番胡牌加番', value: 1 }]);
  assert.equal(fake.points, fake.mouthTotal * 5);
  const red = scoreWin([0, 1, 2, 3, 4, 5, 6, 7, 8, 1, 1, 27, 28, 29], [], false);
  assert.equal(valueOf(red.fans, '真红'), 4);
  assert.equal(valueOf(red.mouths, '一组中发白'), 1);
  const pure = scoreWin([0, 0, 0, 1, 1, 1, 4, 4, 4, 6, 6, 6, 8, 8], [], false);
  assert.equal(pure.fanTotal, 7);
  assert.equal(pure.mouths.filter(item => item.name.startsWith('断')).length, 2);
});

test('双豪七叠加后结算十九番，每组四张只计暗杠两嘴', () => {
  const hand = [1, 1, 1, 1, 3, 3, 3, 3, 11, 11, 20, 20, 27, 27];
  const score = scoreWin(hand, [], false);
  assert.equal(score.fanTotal, 19);
  assert.equal(valueOf(score.mouths, '2万暗杠'), 2);
  assert.equal(valueOf(score.mouths, '4万暗杠'), 2);
  assert.equal(valueOf(score.mouths, '缺幺'), 1);
  assert.equal(score.mouths.filter(item => item.name.endsWith('坎儿')).length, 0);
  assert.equal(score.points, score.mouthTotal * 19);
});

test('门清保留暗杠，碰与回头杠不给坎儿，大吊车按五番计', () => {
  const melds = [
    { kind: 'pong', tiles: [0, 0, 0] },
    { kind: 'added', tiles: [9, 9, 9, 9] },
    { kind: 'concealed', tiles: [18, 18, 18, 18] },
    { kind: 'open', tiles: [27, 27, 27, 27] },
  ];
  const score = scoreWin([29, 29], melds, false);
  assert.equal(valueOf(score.fans, '大吊车'), 5);
  assert.equal(valueOf(score.mouths, '1条暗杠'), 2);
  assert.equal(valueOf(score.mouths, '1筒回头杠'), 1);
  assert.equal(valueOf(score.mouths, '中明杠'), 1);
  assert.equal(valueOf(score.mouths, '门清'), undefined);
  assert.equal(score.mouths.filter(item => item.name.endsWith('坎儿')).length, 0);
  const concealed = { kind: 'concealed', tiles: [23, 23, 23, 23] };
  assert.equal(valueOf(scoreWin(ordinary.slice(3), [concealed], false).mouths, '门清'), 1);
});

test('直接杠红中仍算门清，截图中的普通自摸由三家各付六分', () => {
  const game = startGame(names.map(name => player(name)), 1);
  const winningHand = [0, 1, 2, 10, 10, 10, 12, 12, 23, 24, 25];
  const handBeforeKong = [...winningHand.slice(0, -1), 27, 27, 27];
  game.seats[0].hand = handBeforeKong;
  game.seats[0].ready = waits(handBeforeKong, []);
  game.seats[1].hand = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 13, 15, 27];
  for (const index of [2, 3]) game.seats[index].hand = ordinary.slice(0, -2).concat(4);
  game.drawn = 27;
  game.wall[0] = 25;
  act(game, 1, { type: 'discard', tile: 27 });
  act(game, 0, { type: 'kong' });
  act(game, 0, { type: 'win' });
  const score = game.result.wins[0];
  assert.equal(score.fanTotal, 0);
  assert.deepEqual(score.mouths, [
    { name: '门清', value: 1 },
    { name: '上听', value: 1 },
    { name: '2筒一坎儿', value: 1 },
    { name: '中明杠', value: 1 },
    { name: '自摸', value: 2 },
  ]);
  assert.equal(score.points, 6);
  assert.deepEqual(game.players.map(seat => seat.points), [18, -6, -6, -6]);
});

test('听牌后自动打出普通摸牌，有胡或杠时等待本人', () => {
  const game = startGame(names.map(name => player(name)));
  const waiting = ordinary.slice(0, -1);
  game.seats[0].hand = [...waiting, 14];
  game.drawn = 14;
  assert.equal(automaticAction(game), null);
  game.seats[0].ready = waits(waiting, []);
  const automatic = automaticAction(game);
  assert.deepEqual(automatic, { index: 0, type: 'discard', tile: 14 });
  assert.equal(gameView(game, 0).autoDiscard, true);
  act(game, automatic.index, automatic);
  assert.equal(game.seats[0].discards.at(-1).tile, 14);

  const selfDraw = startGame(names.map(name => player(name)));
  selfDraw.seats[0].hand = [...ordinary];
  selfDraw.seats[0].ready = [27];
  selfDraw.drawn = 27;
  assert.equal(gameView(selfDraw, 0).options.win, true);
  assert.equal(automaticAction(selfDraw), null);

  const kong = startGame(names.map(name => player(name)));
  const kongWaiting = [0, 0, 0, 3, 4, 5, 9, 10, 11, 18, 19, 20, 27];
  kong.seats[0].hand = [...kongWaiting, 0];
  kong.seats[0].ready = waits(kongWaiting, []);
  kong.drawn = 0;
  assert.ok(gameView(kong, 0).options.kongs.some(item => item.tile === 0));
  assert.equal(automaticAction(kong), null);
});

test('提示音每五秒触发，同一回合不重置，换人即停止', () => {
  let lastId = 0;
  let beeps = 0;
  const intervals = new Map();
  const updateReminder = createTurnReminder(() => { beeps++; }, {
    setInterval(callback, duration) {
      assert.equal(duration, 5000);
      intervals.set(++lastId, callback);
      return lastId;
    },
    clearInterval(id) { intervals.delete(id); },
  });
  updateReminder('first');
  updateReminder('first');
  assert.equal(lastId, 1);
  assert.equal(beeps, 0);
  intervals.get(1)();
  assert.equal(beeps, 1);
  updateReminder('second');
  assert.deepEqual([...intervals.keys()], [2]);
  updateReminder(null);
  assert.equal(intervals.size, 0);
});

test('喊听后只允许听口完全不变的杠', () => {
  const unchanged = [0, 0, 0, 3, 4, 5, 9, 10, 11, 18, 19, 20, 27];
  const changed = [0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 8, 8];
  for (const [before, allowed] of [[unchanged, true], [changed, false]]) {
    const game = startGame(names.map(name => player(name)));
    game.seats[0] = { hand: [...before, 0], melds: [], discards: [], ready: waits(before, []) };
    game.drawn = 0;
    assert.equal(options(game, 0).kongs.some(item => item.tile === 0), allowed);
    assert.deepEqual(options(game, 0).discards, [0]);
  }
});

test('有胡牌时必须主动喊听，且一炮多响由点炮者分别付分', () => {
  const game = startGame(names.map(name => player(name)));
  game.seats[0].hand = [...ordinary];
  game.drawn = 27;
  assert.equal(options(game, 0).win, false);
  assert.ok(options(game, 0).ready[27].includes(27));
  game.seats[1].hand = ordinary.slice(0, -1);
  game.seats[2].hand = [6, 7, 8, 12, 13, 14, 15, 16, 17, 21, 22, 23, 27];
  game.seats[3].hand = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
  game.seats[1].ready = [27];
  game.seats[2].ready = [27];
  act(game, 0, { type: 'ready', tile: 27 });
  assert.deepEqual(options(game, 1).choices, ['pass', 'win']);
  assert.throws(() => act(game, 1, { type: 'pong' }), /不能/);
  act(game, 1, { type: 'win' });
  assert.equal(game.phase, 'claim');
  act(game, 2, { type: 'win' });
  assert.equal(game.phase, 'ended');
  assert.deepEqual(game.result.transfers.map(item => [item.from, item.to]), [[0, 1], [0, 2]]);
  assert.equal(game.players[0].points, -game.players[1].points - game.players[2].points);
  assert.deepEqual(gameView(game, 0).sounds.map(item => item.type), ['draw', 'ready', 'win']);
  assert.deepEqual(gameView(game, 1).sounds.map(item => item.type), ['ready', 'win']);
});

test('自摸由另外三家各付，并且本人以外只能看到手牌张数', () => {
  const game = startGame(names.map(name => player(name)));
  game.seats[0].hand = [...ordinary];
  game.seats[0].ready = [27];
  game.drawn = 27;
  assert.equal(gameView(game, 1).seats[0].hand, undefined);
  assert.equal(gameView(game, 1).drawn, null);
  act(game, 0, { type: 'win' });
  const points = game.result.wins[0].points;
  assert.deepEqual(game.players.map(item => item.points), [3 * points, -points, -points, -points]);
});

test('电脑能打完整局，牌张守恒且所有玩家分数和为零', () => {
  for (let round = 0; round < 24; round++) {
    const game = startGame(names.map(name => player(name, true)));
    let actions = 0;
    while (game.phase !== 'ended' && actions++ < 650) {
      const move = botAction(game);
      assert.ok(move);
      act(game, move.index, move);
      assert.equal(game.wall.length + game.seats.reduce((sum, seat) => sum +
        seat.hand.length + seat.melds.reduce((tiles, meld) => tiles + meld.tiles.length, 0) +
        seat.discards.filter(tile => !tile.claimed).length, 0) + (game.result?.from != null ? 1 : 0), 120);
    }
    assert.equal(game.phase, 'ended');
    assert.equal(game.players.reduce((sum, current) => sum + current.points, 0), 0);
  }
});

test('房间服务支持两、三、四位真人，分发私有手牌并同步操作', async () => {
  const server = makeServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = async (endpoint, input, expected = 200) => {
    const response = await fetch(root + '/api/' + endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    });
    assert.equal(response.status, expected);
    return response.json();
  };
  try {
    for (const path of ['/', '/app.js', '/style.css', '/tiles.js', '/sound.js']) {
      assert.equal((await fetch(root + path)).status, 200);
    }
    await Promise.all([...TILE_ASSET_IDS, 'back'].map(async id => {
      const response = await fetch(root + '/assets/tiles/svg/' + id + '.svg');
      assert.equal(response.headers.get('content-type'), 'image/svg+xml');
      assert.match(await response.text(), /viewBox="-12 -8 324 464"/);
    }));
    for (const cue of ['pong', 'kong', 'ready', 'win']) {
      const response = await fetch(root + '/audio/' + cue + '.wav');
      assert.equal(response.headers.get('content-type'), 'audio/wav');
      const clip = Buffer.from(await response.arrayBuffer());
      assert.equal(clip.toString('ascii', 0, 4), 'RIFF');
      assert.ok(clip.length > 1000);
    }
    for (const people of [2, 3, 4]) {
      const host = await post('create', { name: names[0] });
      const members = [host];
      await post('start', host, 400);
      for (const name of names.slice(1, people)) members.push(await post('join', { code: host.code, name }));
      await post('start', members[1], 400);
      const started = await post('start', host);
      assert.equal(started.players.filter(item => item.bot).length, 4 - people);
      assert.equal(started.game.hand.length + 1, 14);
      const guestView = await post('state', members[1]);
      assert.equal(guestView.game.hand.length, 13);
      assert.equal(guestView.game.remaining, 67);
      await post('join', { code: host.code, name: '迟到' }, 400);
      const action = { type: 'discard', tile: started.game.drawn, prompt: started.game.prompt };
      await post('play', { ...members[1], round: started.round, action }, 400);
      const played = await post('play', { ...host, round: started.round, action });
      assert.ok(played.game.seats[0].discards.some(item => item.tile === action.tile));
      const refreshed = await post('state', members[1]);
      assert.ok(refreshed.revision >= played.revision);
      assert.equal(refreshed.game.seats[0].hand, undefined);
      await post('play', { ...host, round: started.round, action }, 400);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
