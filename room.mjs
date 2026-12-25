import { randomBytes, randomInt } from 'node:crypto';
import { automaticAction, gameView, play, player, startGame, timeoutAction, waitingTimeout } from './game.mjs';

const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const ROOM_LIFETIME = 12 * 60 * 60 * 1000;
export const ACTION_DELAY = 380;
export const endpointOf = path => /^\/api\/(create|join|state|start|play|reopen|rename|trust)$/.exec(path)?.[1];
export const codeOf = input => typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';

export function randomCode() {
  return String(randomInt(10000)).padStart(4, '0');
}

function validCode(code) {
  return /^\d{4}$/.test(code) || ([6, 8].includes(code.length) && [...code].every(character => alphabet.includes(character)));
}

export class RoomError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function parseInput(body) {
  let input;
  try {
    input = JSON.parse(body);
  } catch {
    throw new RoomError('请求格式有误。');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RoomError('请求格式有误。');
  return input;
}

export function newRoom(code, now) {
  return { code, players: [], tokens: [], round: 0, revision: 0, game: null, touched: now };
}

// Remember when the table last changed, so timeouts count from that moment.
function stamp(room, now) {
  const game = room.game;
  if (game && game.stampedPrompt !== game.prompt) {
    game.stampedPrompt = game.prompt;
    game.promptAt = now;
  }
}

const promptStart = room => room.game.promptAt ?? room.touched;

function timeLeft(room, index, now) {
  const game = room.game;
  if (!game || game.phase === 'ended' || room.players[index]?.bot) return null;
  const limit = waitingTimeout(game, index);
  return limit === null ? null : Math.max(0, promptStart(room) + limit - now);
}

function view(room, index, now = Date.now()) {
  return {
    code: room.code,
    seat: index,
    round: room.round,
    revision: room.revision,
    players: room.players.map(({ name, points, bot }) => ({ name, points, bot })),
    game: room.game && { ...gameView(room.game, index), timeLeft: timeLeft(room, index, now) },
  };
}

function playerName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) throw new RoomError('请输入昵称。');
  return Array.from(name).slice(0, 12).join('');
}

export async function dispatchRoom(endpoint, input, callRoom) {
  if (endpoint === 'create') {
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        return await callRoom(randomCode(), endpoint, input);
      } catch (error) {
        if (error.status !== 409) throw error;
      }
    }
    throw new RoomError('暂时无法生成房间码，请重试。', 503);
  }

  const code = codeOf(input);
  if (!validCode(code)) {
    throw endpoint === 'join'
      ? new RoomError('请输入四位数字房间码。')
      : new RoomError('座位已失效，请重新加入房间。', 403);
  }
  const payload = endpoint === 'reopen' && input.mode === 'new'
    ? { ...input, candidate: randomCode() } : input;
  const result = await callRoom(code, endpoint, payload);
  if (!result.moveTo) return result;

  let { moveTo, hostName } = result;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      return await callRoom(moveTo, 'adopt', { from: code, token: input.token, hostName });
    } catch (error) {
      if (error.status !== 409) throw error;
      ({ moveTo } = await callRoom(code, 'retarget', {
        token: input.token, previousTarget: moveTo, candidate: randomCode(),
      }));
    }
  }
  throw new RoomError('暂时无法生成房间码，请重新连接。', 503);
}

export function adoptRoom(room, code, { from, token, hostName }, now) {
  if (room) {
    if (room.movedFrom !== from || room.tokens[0] !== token) throw new RoomError('房间码已使用。', 409);
    return { room, data: { ...view(room, 0), token } };
  }
  const next = newRoom(code, now);
  next.movedFrom = from;
  next.players.push(player(hostName));
  next.tokens.push(token);
  next.revision++;
  return { room: next, data: { ...view(next, 0), token } };
}

function reopenRoom(room, index, input, now) {
  if (index !== 0) throw new RoomError('只有房主可以重新开桌。', 403);
  if (input.mode !== 'same' && input.mode !== 'new') throw new RoomError('请选择重开方式。');
  if (input.round !== room.round || (!room.game && room.reopenedRound !== room.round)) {
    throw new RoomError('牌桌已更新，请重新选择。', 409);
  }
  if (!room.game) return view(room, index);
  room.game = null;
  room.players = [player(room.players[0].name)];
  room.tokens = [room.tokens[0]];
  room.reopenedRound = room.round;
  room.touched = now;
  room.revision++;
  if (input.mode === 'new') {
    room.moveTo = input.candidate;
    return { moveTo: room.moveTo, hostName: room.players[0].name };
  }
  return view(room, index);
}

export function requestRoom(room, endpoint, input, now) {
  if (endpoint === 'create' || endpoint === 'join') {
    if (!room) throw new RoomError('找不到这个房间，请检查房间码。', 404);
    if (room.moveTo) throw new RoomError('这桌已关闭，请向房主索取新房间码。', 404);
    if (room.game || room.players.length >= 4) throw new RoomError('这桌已满或已经开局。');
    const name = playerName(input.name);
    const index = room.players.length;
    const token = randomBytes(24).toString('hex');
    room.players.push(player(name));
    room.tokens.push(token);
    room.touched = now;
    room.revision++;
    return { ...view(room, index), token };
  }

  const index = typeof input.token === 'string' ? room?.tokens.indexOf(input.token) : -1;
  if (index === undefined || index < 0) {
    const message = room?.reopenedRound !== undefined
      ? '房主已重新开桌，请用房主发的房间码重新加入。'
      : '座位已失效，请重新加入房间。';
    throw new RoomError(message, 403);
  }
  if (room.moveTo) {
    if (endpoint === 'retarget' && room.moveTo === input.previousTarget) {
      room.moveTo = input.candidate;
      room.touched = now;
      room.revision++;
    }
    return { moveTo: room.moveTo, hostName: room.players[0].name };
  }
  if (endpoint === 'reopen') return reopenRoom(room, index, input, now);
  if (endpoint === 'retarget') throw new RoomError('这桌没有需要更换的房间码。', 409);
  if (endpoint === 'rename') {
    if (room.game) throw new RoomError('请在等候入座时修改昵称。', 409);
    const name = playerName(input.name);
    if (room.players[index].name !== name) {
      room.players[index].name = name;
      room.revision++;
    }
  }
  if (endpoint === 'start') {
    if (index !== 0) throw new RoomError('请等房主开局。');
    if (room.game && room.game.phase !== 'ended') throw new RoomError('这局还在进行中。');
    while (room.players.length < 4) room.players.push(player('电脑 ' + (room.players.length + 1), true));
    const dealer = room.game ? room.game.nextDealer ?? room.round % 4 : 0;
    room.game = startGame(room.players, dealer);
    room.round++;
    room.revision++;
  }
  if (endpoint === 'play') {
    if (!room.game || input.round !== room.round || !input.action) throw new RoomError('牌局已更新。');
    try {
      play(room.game, index, input.action);
    } catch (error) {
      throw new RoomError(error.message);
    }
    room.game.seats[index].trustee = false;
    room.revision++;
  }
  if (endpoint === 'trust') {
    if (!room.game || input.round !== room.round) throw new RoomError('牌局已更新。');
    if (room.game.seats[index].trustee) {
      room.game.seats[index].trustee = false;
      room.revision++;
    }
  }
  if (endpoint !== 'state') {
    room.touched = now;
    stamp(room, now);
  }
  return input.knownRevision === room.revision && endpoint === 'state'
    ? { revision: room.revision } : view(room, index, now);
}

// The next move the server makes on its own and the time it is due: a bot, a 托管 player, or a timeout.
export function nextAutomatic(room) {
  const game = room.game;
  if (!game || game.phase === 'ended') return null;
  const start = promptStart(room);
  const immediate = automaticAction(game);
  if (immediate) return { ...immediate, at: start + ACTION_DELAY };
  const late = timeoutAction(game);
  return late && { ...late, at: start + late.delay };
}

export function runAutomatic(room, action, now) {
  const { index, type, tile, kind, timeout } = action;
  play(room.game, index, { type, tile, kind, prompt: room.game.prompt });
  if (timeout === 'turn') room.game.seats[index].trustee = true;
  room.revision++;
  room.touched = now;
  stamp(room, now);
}
