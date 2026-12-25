import assert from 'node:assert/strict';
import test from 'node:test';
import { CLAIM_TIMEOUT, TURN_TIMEOUT, automaticAction, gameView, options, play, player, startGame } from '../game.mjs';
import { scoreWin, waits } from '../rules.mjs';
import { ACTION_DELAY, newRoom, nextAutomatic, requestRoom, runAutomatic } from '../room.mjs';

const act = (game, seat, action) => play(game, seat, { ...action, prompt: game.prompt });
const humans = () => ['阿一', '阿二', '阿三', '阿四'].map(name => player(name));
const has = (score, name) => score.mouths.some(item => item.name === name);

test('点炮凑成的三张按碰算，不计坎儿；自摸凑成和原有的三张照计', () => {
  const before = [0, 1, 2, 9, 10, 11, 18, 19, 20, 3, 3, 22, 22];
  assert.equal(has(scoreWin([...before, 22], [], false, 22), '5条一坎儿'), false);
  assert.equal(has(scoreWin([...before, 22], [], true), '5条一坎儿'), true);
  const concealed = [0, 1, 2, 9, 10, 11, 18, 18, 18, 3, 3, 22, 22];
  assert.equal(has(scoreWin([...concealed, 22], [], false, 22), '1条一坎儿'), true);
});

function robbingTable() {
  const game = startGame(humans());
  game.seats[0].melds = [{ kind: 'pong', tiles: [4, 4, 4] }];
  game.seats[0].hand = [9, 10, 11, 18, 19, 20, 27, 27, 28, 28, 4];
  game.drawn = 4;
  const waiting = [0, 1, 2, 3, 5, 9, 10, 11, 18, 19, 20, 29, 29];
  game.seats[1].hand = [...waiting];
  game.seats[1].ready = waits(waiting, []);
  assert.deepEqual(game.seats[1].ready, [4]);
  act(game, 0, { type: 'kong', tile: 4, kind: 'added' });
  return game;
}

test('回头杠的牌正好是别人听的牌，可以抢杠胡，杠牌的人付分，胡家坐庄', () => {
  const game = robbingTable();
  assert.equal(game.phase, 'claim');
  assert.deepEqual(options(game, 1).choices, ['pass', 'win']);
  assert.deepEqual(options(game, 2), {});
  act(game, 1, { type: 'win' });
  assert.equal(game.phase, 'ended');
  assert.equal(game.status, '抢杠胡');
  assert.equal(game.result.from, 0);
  assert.equal(game.result.robbedKong, true);
  assert.equal(game.seats[0].melds[0].kind, 'pong');
  assert.equal(game.seats[0].hand.includes(4), false);
  const points = game.result.wins[0].points;
  assert.deepEqual(game.players.map(item => item.points), [-points, points, 0, 0]);
  assert.equal(game.nextDealer, 1);
});

test('没人抢杠时回头杠照常完成并补牌', () => {
  const game = robbingTable();
  act(game, 1, { type: 'pass' });
  assert.equal(game.phase, 'turn');
  assert.equal(game.turn, 0);
  assert.equal(game.seats[0].melds[0].kind, 'added');
  assert.equal(game.seats[0].melds[0].tiles.length, 4);
  assert.ok(Number.isInteger(game.drawn));
});

test('流局不换庄，下一局由上一局定下的庄家坐庄', () => {
  const game = startGame(humans());
  game.wall = [];
  for (const seat of [1, 2, 3]) game.seats[seat].hand = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  game.seats[0].hand = [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 29];
  game.drawn = 29;
  act(game, 0, { type: 'discard', tile: 29 });
  assert.equal(game.status, '流局');
  assert.equal(game.nextDealer, 0);

  const room = newRoom('5555', 0);
  room.players = humans().slice(0, 2);
  room.tokens = ['host', 'guest'];
  requestRoom(room, 'start', { token: 'host' }, 0);
  assert.equal(room.game.dealer, 0);
  room.game.phase = 'ended';
  room.game.nextDealer = 2;
  requestRoom(room, 'start', { token: 'host' }, 1);
  assert.equal(room.game.dealer, 2);
});

test('出牌超时自动打出摸到的牌并托管，托管后立即代打，可手动取消', () => {
  for (let attempt = 0; attempt < 5; attempt++) {
    let now = 1000;
    const room = newRoom('7777', now);
    room.players = humans().slice(0, 2);
    room.tokens = ['host', 'guest'];
    requestRoom(room, 'start', { token: 'host' }, now);
    const first = nextAutomatic(room);
    assert.equal(first.timeout, 'turn');
    assert.equal(first.at, now + TURN_TIMEOUT);
    assert.equal(first.tile, room.game.drawn);
    const shown = requestRoom(room, 'state', { token: 'host' }, now + 1000);
    assert.equal(shown.game.timeLeft, TURN_TIMEOUT - 1000);
    now = first.at;
    runAutomatic(room, first, now);
    assert.equal(room.game.seats[0].trustee, true);
    assert.equal(gameView(room.game, 1).seats[0].trustee, true);

    for (let step = 0; step < 200 && room.game.phase !== 'ended'; step++) {
      if (room.game.phase === 'turn' && room.game.turn === 0) break;
      const next = nextAutomatic(room);
      if (next.timeout === 'claim') assert.equal(next.at, room.game.promptAt + CLAIM_TIMEOUT);
      now = Math.max(now, next.at);
      runAutomatic(room, next, now);
    }
    if (room.game.phase === 'ended') continue;
    if (options(room.game, 0).win) continue;
    const helped = nextAutomatic(room);
    assert.equal(helped.timeout, undefined);
    assert.equal(helped.at, room.game.promptAt + ACTION_DELAY);
    assert.deepEqual(automaticAction(room.game).index, 0);

    requestRoom(room, 'trust', { token: 'host', round: room.round }, now);
    assert.equal(room.game.seats[0].trustee, false);
    assert.equal(nextAutomatic(room).timeout, 'turn');
    return;
  }
  assert.fail('五次牌局都提前结束，没能回到房主的回合');
});

test('碰杠胡超时自动算过，不进入托管', () => {
  const game = startGame(humans());
  const room = newRoom('8888', 0);
  room.players = game.players;
  room.tokens = ['a', 'b', 'c', 'd'];
  room.round = 1;
  room.game = game;
  game.seats[1].hand = [7, 7, 0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 28];
  game.seats[0].hand = [...game.seats[0].hand.filter(tile => tile !== 7).slice(0, 13), 7];
  game.drawn = 7;
  requestRoom(room, 'play', { token: 'a', round: 1, action: { type: 'discard', tile: 7, prompt: game.prompt } }, 0);
  assert.equal(game.phase, 'claim');
  const late = nextAutomatic(room);
  assert.equal(late.timeout, 'claim');
  assert.equal(late.at, CLAIM_TIMEOUT);
  for (let step = 0; step < 4 && game.phase === 'claim'; step++) runAutomatic(room, nextAutomatic(room), CLAIM_TIMEOUT * (step + 1));
  assert.notEqual(game.phase, 'claim');
  assert.equal(game.seats[1].trustee, undefined);
});

test('一炮多响由点炮的人坐庄，只有一人胡时由胡家坐庄', () => {
  for (const [answers, dealer] of [[['win', 'win'], 0], [['pass', 'win'], 2]]) {
    const game = startGame(humans());
    const waiting = [0, 1, 2, 3, 5, 9, 10, 11, 18, 19, 20, 29, 29];
    for (const seat of [1, 2]) {
      game.seats[seat].hand = [...waiting];
      game.seats[seat].ready = waits(waiting, []);
    }
    game.seats[3].hand = [6, 7, 8, 12, 13, 14, 21, 22, 23, 24, 25, 26, 28];
    game.seats[0].hand = [6, 7, 8, 12, 13, 14, 21, 22, 23, 24, 25, 26, 28, 4];
    game.drawn = 4;
    act(game, 0, { type: 'discard', tile: 4 });
    act(game, 1, { type: answers[0] });
    act(game, 2, { type: answers[1] });
    assert.equal(game.phase, 'ended');
    assert.equal(game.nextDealer, dealer);
  }
});

test('一位真人可以直接开局对三个电脑，能打完并接着开下一局', () => {
  let now = 0;
  const room = newRoom('1111', now);
  const { token } = requestRoom(room, 'create', { name: '独行' }, now);
  for (let round = 1; round <= 10; round++) {
    requestRoom(room, 'start', { token }, now);
    assert.deepEqual(room.players.map(item => item.bot), [false, true, true, true]);
    assert.equal(room.round, round);
    for (let step = 0; step < 1000 && room.game.phase !== 'ended'; step++) {
      const action = nextAutomatic(room);
      assert.ok(action, '牌局不应停住');
      now = Math.max(now, action.at);
      runAutomatic(room, action, now);
    }
    assert.equal(room.game.phase, 'ended');
    assert.equal(room.players.reduce((sum, item) => sum + item.points, 0), 0);
  }
});
