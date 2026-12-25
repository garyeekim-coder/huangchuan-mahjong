import { randomInt } from 'node:crypto';
import { TILES, scoreWin, tileCounts, tileName, waits } from './rules.mjs';

const order = (a, b) => a - b;
export const CLAIM_TIMEOUT = 15000;
export const TURN_TIMEOUT = 30000;
const next = seat => (seat + 1) % 4;
const sameTiles = (first, second) => first.join(',') === second.join(',');

export function player(name, bot = false) {
  return { name, bot, points: 0 };
}

function recordSound(game, type, seat = null) {
  const sounds = game.sounds ??= [];
  sounds.push({ id: (sounds.at(-1)?.id ?? 0) + 1, type, seat });
  if (sounds.length > 24) sounds.shift();
}

export function startGame(players, dealer = 0, deck = TILES.flatMap(tile => Array(4).fill(tile))) {
  const wall = [...deck];
  if (arguments.length < 3) {
    for (let index = wall.length - 1; index > 0; index--) {
      const other = randomInt(index + 1);
      [wall[index], wall[other]] = [wall[other], wall[index]];
    }
  }
  const game = {
    players,
    dealer,
    turn: dealer,
    wall,
    seats: players.map(() => ({
      hand: wall.splice(-13).sort(order), melds: [], discards: [], ready: null,
    })),
    prompt: 0,
    phase: 'turn',
    result: null,
  };
  draw(game, dealer);
  return game;
}

function draw(game, seat, replacement = false) {
  if (!game.wall.length) {
    finish(game, [], null);
    return;
  }
  game.phase = 'turn';
  game.turn = seat;
  game.drawn = replacement ? game.wall.shift() : game.wall.pop();
  game.seats[seat].hand.push(game.drawn);
  game.claim = null;
  game.prompt++;
  game.status = game.players[seat].name + (replacement ? '补了一张牌' : '摸了一张牌');
  recordSound(game, 'draw', seat);
}

function removeTiles(hand, tile, count) {
  for (let index = 0; index < count; index++) hand.splice(hand.indexOf(tile), 1);
}

function applyKong(seat, tile, kind) {
  if (kind === 'added') {
    removeTiles(seat.hand, tile, 1);
    const meld = seat.melds.find(item => item.kind === 'pong' && item.tiles[0] === tile);
    meld.kind = kind;
    meld.tiles.push(tile);
  } else {
    removeTiles(seat.hand, tile, kind === 'concealed' ? 4 : 3);
    seat.melds.push({ kind, tiles: Array(4).fill(tile) });
  }
}

function preservesWaits(seat, tile, kind) {
  if (!seat.ready) return true;
  const after = structuredClone(seat);
  applyKong(after, tile, kind);
  return sameTiles(seat.ready, waits(after.hand, after.melds));
}

function turnOptions(game, index) {
  const seat = game.seats[index];
  const drawn = game.drawn;
  const canWin = seat.ready?.includes(drawn) && scoreWin(seat.hand, seat.melds, true);
  const counts = tileCounts(seat.hand);
  const discards = seat.ready ? [drawn] : TILES.filter(tile => counts[tile]);
  const ready = {};
  if (!seat.ready) {
    for (const tile of discards) {
      const hand = [...seat.hand];
      removeTiles(hand, tile, 1);
      const waiting = waits(hand, seat.melds);
      if (waiting.length) ready[tile] = waiting;
    }
  }
  const kongs = [];
  if (game.wall.length) {
    for (const tile of TILES) {
      if (counts[tile] === 4 && preservesWaits(seat, tile, 'concealed')) {
        kongs.push({ tile, kind: 'concealed' });
      }
    }
    for (const meld of seat.melds.filter(item => item.kind === 'pong')) {
      const tile = meld.tiles[0];
      if (counts[tile] && preservesWaits(seat, tile, 'added')) kongs.push({ tile, kind: 'added' });
    }
  }
  return { discards, ready, kongs, win: Boolean(canWin) };
}

export function options(game, index) {
  if (game.phase === 'turn' && index === game.turn) return turnOptions(game, index);
  if (game.phase === 'claim' && !game.claim.answers.has(index)) {
    return game.claim.options.get(index) ?? {};
  }
  return {};
}

function discard(game, index, tile, ready) {
  const seat = game.seats[index];
  removeTiles(seat.hand, tile, 1);
  seat.hand.sort(order);
  if (ready) seat.ready = ready;
  seat.discards.push({ tile, claimed: false, ready: Boolean(ready) });
  game.drawn = null;
  game.status = game.players[index].name + (ready ? '喊听，打出' : '打出') + tileName(tile);
  recordSound(game, ready ? 'ready' : 'discard');
  const offered = new Map();
  for (let distance = 1; distance < 4; distance++) {
    const other = (index + distance) % 4;
    const opponent = game.seats[other];
    const count = tileCounts(opponent.hand)[tile];
    const choices = ['pass'];
    if (opponent.ready?.includes(tile) && scoreWin([...opponent.hand, tile], opponent.melds, false)) {
      choices.push('win');
    }
    if (!opponent.ready && count >= 2) choices.push('pong');
    if (count === 3 && game.wall.length && preservesWaits(opponent, tile, 'open')) choices.push('kong');
    if (choices.length > 1) offered.set(other, { choices });
  }
  if (!offered.size) {
    draw(game, next(index));
    return;
  }
  game.phase = 'claim';
  game.prompt++;
  game.claim = { from: index, tile, options: offered, answers: new Map() };
}

function resolveClaims(game) {
  const claim = game.claim;
  const { from, tile, answers } = claim;
  const ordered = [...claim.options.keys()];
  const winners = ordered.filter(seat => answers.get(seat) === 'win');
  if (claim.robbing) {
    if (winners.length) {
      removeTiles(game.seats[from].hand, tile, 1);
      finish(game, winners, from, tile);
      return;
    }
    game.claim = null;
    completeKong(game, from, tile, 'added');
    return;
  }
  if (winners.length) {
    game.seats[from].discards.at(-1).claimed = true;
    finish(game, winners, from, tile);
    return;
  }
  const seat = ordered.find(index => ['kong', 'pong'].includes(answers.get(index)));
  if (seat === undefined) {
    draw(game, next(from));
    return;
  }
  game.seats[from].discards.at(-1).claimed = true;
  game.claim = null;
  if (answers.get(seat) === 'kong') {
    applyKong(game.seats[seat], tile, 'open');
    recordSound(game, 'kong');
    draw(game, seat, true);
    game.status = game.players[seat].name + '明杠' + tileName(tile) + '，已补牌';
  } else {
    const current = game.seats[seat];
    removeTiles(current.hand, tile, 2);
    current.melds.push({ tiles: [tile, tile, tile], kind: 'pong' });
    game.phase = 'turn';
    game.turn = seat;
    game.prompt++;
    game.status = game.players[seat].name + '碰' + tileName(tile) + '，请出牌';
    recordSound(game, 'pong');
  }
}

function completeKong(game, index, tile, kind) {
  applyKong(game.seats[index], tile, kind);
  recordSound(game, 'kong');
  draw(game, index, true);
  if (game.phase === 'turn') {
    game.status = game.players[index].name + (kind === 'added' ? '回头杠' : '暗杠') + '，已补牌';
  }
}

// 抢杠胡: before an added kong completes, ready players waiting on that tile may win on it.
function offerRobbing(game, index, tile) {
  const offered = new Map();
  for (let distance = 1; distance < 4; distance++) {
    const other = (index + distance) % 4;
    const opponent = game.seats[other];
    if (opponent.ready?.includes(tile) && scoreWin([...opponent.hand, tile], opponent.melds, false, tile)) {
      offered.set(other, { choices: ['pass', 'win'] });
    }
  }
  if (!offered.size) return false;
  game.phase = 'claim';
  game.prompt++;
  game.drawn = null;
  game.claim = { from: index, tile, options: offered, answers: new Map(), robbing: true };
  game.status = game.players[index].name + '回头杠' + tileName(tile) + '，可以抢杠胡';
  recordSound(game, 'kong');
  return true;
}

function finish(game, winners, from, tile) {
  const transfers = [];
  const wins = winners.map(index => {
    const seat = game.seats[index];
    const hand = from === null ? [...seat.hand] : [...seat.hand, tile];
    const score = scoreWin(hand, seat.melds, from === null, from === null ? null : tile);
    const payers = from === null ? [0, 1, 2, 3].filter(payer => payer !== index) : [from];
    for (const payer of payers) {
      game.players[payer].points -= score.points;
      game.players[index].points += score.points;
      transfers.push({ from: payer, to: index, points: score.points });
    }
    return { seat: index, hand: hand.sort(order), ...score };
  });
  game.phase = 'ended';
  game.prompt++;
  // The winner deals next; with several winners, the player who gave the tile does. A draw keeps the dealer.
  game.nextDealer = winners.length > 1 ? from : winners.length ? winners[0] : game.dealer;
  game.result = { wins, transfers, from, robbedKong: Boolean(game.claim?.robbing) };
  game.status = wins.length
    ? (from === null ? '自摸' : game.claim?.robbing ? '抢杠胡' : winners.length > 1 ? '一炮多响' : '点炮胡') : '流局';
  if (wins.length) recordSound(game, 'win');
}

export function play(game, index, action) {
  if (action.prompt !== game.prompt) throw new Error('牌桌已更新，请重新选择。');
  const allowed = options(game, index);
  if (game.phase === 'claim' && allowed.choices?.includes(action.type)) {
    game.claim.answers.set(index, action.type);
    if (game.claim.answers.size === game.claim.options.size) resolveClaims(game);
    return;
  }
  if (action.type === 'win' && allowed.win) {
    finish(game, [index], null);
    return;
  }
  const { tile } = action;
  if (action.type === 'kong' && allowed.kongs?.some(item => item.tile === tile && item.kind === action.kind)) {
    if (action.kind === 'added' && offerRobbing(game, index, tile)) return;
    completeKong(game, index, tile, action.kind);
    return;
  }
  if (action.type === 'ready' && allowed.ready?.[tile]) {
    discard(game, index, tile, allowed.ready[tile]);
    return;
  }
  if (action.type === 'discard' && allowed.discards?.includes(tile)) {
    discard(game, index, tile);
    return;
  }
  throw new Error('现在不能这样出牌。');
}

export function botAction(game) {
  if (game.phase === 'claim') {
    for (const index of game.claim.options.keys()) {
      if (!game.players[index].bot) continue;
      const choices = options(game, index).choices;
      if (choices) return { index, type: ['win', 'kong', 'pong', 'pass'].find(type => choices.includes(type)) };
    }
    return null;
  }
  const index = game.turn;
  if (game.phase !== 'turn' || !game.players[index].bot) return null;
  const allowed = options(game, index);
  if (allowed.win) return { index, type: 'win' };
  if (allowed.kongs.length) return { index, type: 'kong', ...allowed.kongs[0] };
  const bestReady = Object.entries(allowed.ready).sort((first, second) => second[1].length - first[1].length)[0];
  if (bestReady) return { index, type: 'ready', tile: Number(bestReady[0]) };
  return { index, type: 'discard', tile: weakestDiscard(game, index, allowed) };
}

function weakestDiscard(game, index, allowed) {
  const counts = tileCounts(game.seats[index].hand);
  const value = tile => {
    const neighbors = tile < 27 ? [-2, -1, 1, 2].filter(offset =>
      tile % 9 + offset >= 0 && tile % 9 + offset < 9 && counts[tile + offset]).length : 0;
    return counts[tile] * 4 + neighbors;
  };
  return [...allowed.discards].sort((first, second) => value(first) - value(second))[0];
}

// The tile a timed-out or 托管 player throws: the one just drawn, or the weakest tile after a pong.
function fallbackDiscard(game, index, allowed) {
  return Number.isInteger(game.drawn) && allowed.discards.includes(game.drawn)
    ? game.drawn : weakestDiscard(game, index, allowed);
}

function canAutoDiscard(game, index, allowed) {
  return Boolean(game.seats[index].ready && Number.isInteger(game.drawn)
    && allowed.discards?.includes(game.drawn) && !allowed.win && !allowed.kongs.length);
}

export function automaticAction(game) {
  const botMove = botAction(game);
  if (botMove) return botMove;
  if (game.phase === 'claim') {
    // 托管 players pass at once, but a chance to win still waits for the normal timeout.
    for (const [index, offer] of game.claim.options) {
      if (game.claim.answers.has(index) || !game.seats[index].trustee) continue;
      if (!offer.choices.includes('win')) return { index, type: 'pass' };
    }
    return null;
  }
  if (game.phase !== 'turn') return null;
  const index = game.turn;
  const allowed = options(game, index);
  if (game.seats[index].ready && canAutoDiscard(game, index, allowed)) {
    return { index, type: 'discard', tile: game.drawn };
  }
  if (game.seats[index].trustee && !allowed.win) {
    return { index, type: 'discard', tile: fallbackDiscard(game, index, allowed) };
  }
  return null;
}

// What happens to a human who has not answered in time: pass a claim, or throw a tile and go 托管.
export function timeoutAction(game) {
  if (game.phase === 'claim') {
    for (const index of game.claim.options.keys()) {
      if (!game.claim.answers.has(index) && !game.players[index].bot) {
        return { index, type: 'pass', timeout: 'claim', delay: CLAIM_TIMEOUT };
      }
    }
    return null;
  }
  if (game.phase !== 'turn' || game.players[game.turn].bot) return null;
  const index = game.turn;
  const allowed = options(game, index);
  if (!allowed.discards?.length) return null;
  return { index, type: 'discard', tile: fallbackDiscard(game, index, allowed), timeout: 'turn', delay: TURN_TIMEOUT };
}

export function waitingTimeout(game, index) {
  if (game.phase === 'claim') return game.claim.options.has(index) && !game.claim.answers.has(index) ? CLAIM_TIMEOUT : null;
  return game.phase === 'turn' && game.turn === index ? TURN_TIMEOUT : null;
}

export function gameView(game, index) {
  const seat = game.seats[index];
  const drawn = game.phase === 'turn' && game.turn === index ? game.drawn : null;
  const hand = [...seat.hand];
  if (drawn !== null) hand.pop();
  const allowed = options(game, index);
  return {
    phase: game.phase,
    dealer: game.dealer,
    turn: game.turn,
    prompt: game.prompt,
    remaining: game.wall.length,
    status: game.status,
    sounds: (game.sounds ?? []).filter(event => event.seat === null || event.seat === index)
      .map(({ id, type }) => ({ id, type })),
    hand: hand.sort(order),
    drawn,
    waits: seat.ready,
    claim: game.phase === 'claim' ? { from: game.claim.from, tile: game.claim.tile } : null,
    options: allowed,
    autoDiscard: drawn !== null && canAutoDiscard(game, index, allowed),
    result: game.result,
    seats: game.seats.map((item, position) => ({
      ready: Boolean(item.ready),
      trustee: Boolean(item.trustee),
      handSize: item.hand.length,
      discards: item.discards,
      melds: item.melds.map(meld => ({
        ...meld,
        tiles: position !== index && game.phase !== 'ended' && meld.kind === 'concealed'
          ? [null, null, null, null] : meld.tiles,
      })),
    })),
  };
}
