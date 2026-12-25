import { nameOf, tileFace } from './tiles.js';
import { createTableSound, createTurnReminder } from './sound.js';

const $ = selector => document.querySelector(selector);
const lobby = $('#lobby');
const room = $('#room');
const errorBox = $('#message');
const sessionKey = 'huangchuan-seat';
const actionText = { win: '胡', pong: '碰', kong: '杠', pass: '过' };
const returnRoom = $('#return-room');
const reopenDialog = $('#reopen-room');
const renameDialog = $('#rename-room-seat');
const renameError = $('#rename-error');
let session = loadSeat('sessionStorage');
let remembered = loadSeat('localStorage');
let state;
let selection;
let joining = false;
let busy = false;
let polling = false;
let pollTimer;
let deadline = null;

function loadSeat(storage) {
  try {
    const seat = JSON.parse(window[storage].getItem(sessionKey));
    return typeof seat?.code === 'string' && typeof seat?.token === 'string' ? seat : null;
  } catch {
    return null;
  }
}

function saveSeat(storage, seat) {
  try {
    if (seat) window[storage].setItem(sessionKey, JSON.stringify(seat));
    else window[storage].removeItem(sessionKey);
  } catch {
    // The active seat remains available in this tab.
  }
}

function rememberSeat(seat) {
  session = remembered = seat;
  saveSeat('sessionStorage', seat);
  saveSeat('localStorage', seat);
}

function sameSeat(first, second) {
  return first?.code === second?.code && first?.token === second?.token;
}
if (session) rememberSeat(session);

const escape = value => String(value).replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const money = points => '¥' + (points / 100).toFixed(2);
const signed = points => (points > 0 ? '+' : '') + points;
const sound = createTableSound($('#sound-toggle'));
const setTurnReminder = createTurnReminder(sound.remind);
$('.sample-hand').innerHTML = [27, 9, 18, 13, 29, 4].map(tile => tileFace(tile)).join('');

function message(text = '') {
  errorBox.textContent = text;
  errorBox.hidden = !text;
}

async function api(endpoint, input) {
  const response = await fetch('/api/' + endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(5000),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}

function update(next) {
  if (next.token && !sameSeat(session, next)) {
    rememberSeat({ token: next.token, code: next.code });
    state = null;
  }
  if (state && next.revision <= state.revision) return;
  if (!state || next.game?.prompt !== state.game?.prompt || next.round !== state.round) selection = undefined;
  if (state && next.game && !document.hidden) {
    const previous = next.round === state.round ? (state.game?.sounds?.at(-1)?.id ?? 0) : 0;
    const events = (next.game.sounds ?? []).filter(event => event.id > previous);
    sound.play(events.slice(-8));
  }
  state = next;
  deadline = Number.isFinite(next.game?.timeLeft) ? performance.now() + next.game.timeLeft : null;
  render();
}

function needsInput(game) {
  return Boolean(game && ((game.phase === 'turn' && game.turn === state.seat && !game.autoDiscard)
    || (game.phase === 'claim' && game.options.choices)));
}

function countdownText() {
  if (deadline === null || !needsInput(state?.game)) return '';
  const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
  return ' · 还剩 ' + seconds + ' 秒' + (state.game.phase === 'claim' ? '，超时自动过' : '，超时自动出牌并托管');
}

setInterval(() => {
  const label = document.getElementById('countdown');
  if (label) label.textContent = countdownText();
}, 500);

function syncTurnReminder() {
  const game = state?.game;
  const key = needsInput(game) && !busy && !document.hidden && !errorBox.dataset.offline
    ? [state.code, state.round, game.prompt].join(':') : null;
  setTurnReminder(key);
}

function participant(index, playerInfo, seat, active) {
  const name = escape(playerInfo.name);
  const ring = active ? '<span class="turn-ring" role="img" aria-label="轮到出牌"></span>' : '';
  const tag = (seat?.ready ? '<span class="ready-tag">已听</span>' : '') +
    (seat?.trustee ? '<span class="ready-tag trustee-tag">托管</span>' : '');
  const dealer = state.game?.dealer === index ? '<span class="dealer">庄</span>' : '';
  return '<div class="participant' + (active ? ' active' : '') + '">' +
    '<div>' + ring + '<strong>' + name + '</strong>' + dealer + tag + '</div>' +
    '<span>' + (index === state.seat ? '你 · ' : playerInfo.bot ? '电脑 · ' : '') +
    signed(playerInfo.points) + ' 分</span></div>';
}

function melds(seat) {
  const names = { pong: '碰', open: '明杠', concealed: '暗杠', added: '回头杠' };
  return seat.melds.map(meld => '<span class="meld" title="' + names[meld.kind] + '">' +
    meld.tiles.map(tile => tileFace(tile)).join('') + '</span>').join('');
}

function seatArea(index, position) {
  const game = state.game;
  const seat = game.seats[index];
  const playerInfo = state.players[index];
  return '<div class="opponent ' + position + '">' +
    participant(index, playerInfo, seat, game.phase === 'turn' && game.turn === index) +
    '<div class="tile-backs" aria-label="手牌 ' + seat.handSize + ' 张">' +
    Array.from({ length: Math.min(13, seat.handSize) }, () => '<i></i>').join('') + '</div>' +
    '<div class="melds">' + melds(seat) + '</div></div>';
}

function riverArea(index, position) {
  const discards = state.game.seats[index].discards.filter(item => !item.claimed);
  return '<div class="river river-' + position + '" aria-label="' + escape(state.players[index].name) + '的弃牌">' +
    discards.map(item => tileFace(item.tile, { marked: item.ready })).join('') + '</div>';
}

function riverScrollPositions() {
  return new Map(Array.from(room.querySelectorAll('.river'), river => [
    river.className,
    {
      count: river.childElementCount,
      top: river.scrollTop,
      atEnd: river.scrollHeight - river.clientHeight - river.scrollTop < 4,
    },
  ]));
}

function restoreRiverScroll(positions) {
  for (const river of room.querySelectorAll('.river')) {
    const previous = positions.get(river.className);
    river.scrollTop = previous && previous.count === river.childElementCount && !previous.atEnd
      ? previous.top : river.scrollHeight;
  }
}

function actionButtons(game) {
  const trust = game.seats[state.seat].trustee
    ? '<button type="button" class="secondary" data-trust>取消托管</button>' : '';
  return trust + playButtons(game);
}

function playButtons(game) {
  const legal = game.options;
  if (legal.choices) {
    return legal.choices.map(type => '<button type="button" data-play="' + type + '"' +
      (type === 'pass' ? ' class="secondary"' : '') + '>' + actionText[type] + '</button>').join('');
  }
  if (!legal.discards || game.autoDiscard) return '';
  const actions = [];
  if (legal.win) actions.push('<button type="button" data-play="win">自摸</button>');
  for (const kong of legal.kongs) {
    actions.push('<button type="button" class="secondary" data-play="kong" data-value="' + kong.tile +
      '" data-kind="' + kong.kind + '">' + (kong.kind === 'added' ? '回头杠' : '暗杠') + ' ' + nameOf(kong.tile) + '</button>');
  }
  const outgoing = selection ?? (game.waits && game.drawn !== null ? game.drawn : undefined);
  if (outgoing !== undefined && legal.discards.includes(outgoing)) {
    if (legal.ready[outgoing]) actions.push('<button type="button" data-play="ready" data-value="' + outgoing + '">喊听并出牌</button>');
    actions.push('<button type="button" data-play="discard" data-value="' + outgoing +
      '"' + (legal.ready[outgoing] ? ' class="secondary"' : '') + '>打出' + nameOf(outgoing) + '</button>');
  }
  return actions.join('');
}

function results(game) {
  const result = game.result;
  if (!result) return '';
  const names = index => escape(state.players[index].name);
  const list = entries => entries.map(item => '<li><span>' + escape(item.name) + '</span><b>+' + item.value + '</b></li>').join('');
  return '<div class="result"><h2>' + escape(game.status) + '</h2>' +
    result.wins.map(win => '<article class="winner"><h3>' + names(win.seat) + '胡牌</h3>' +
      '<div class="revealed">' + win.hand.map(tile => tileFace(tile)).join('') + '</div>' +
      '<div class="melds">' + melds(game.seats[win.seat]) + '</div>' +
      '<p class="formula">' + win.mouthTotal + ' 嘴' + (win.fanTotal ? ' × ' + win.fanTotal + ' 番' : ' · 普通胡牌') +
      ' = ' + win.points + ' 分</p><div class="breakdown"><div><h4>嘴数</h4><ul>' + list(win.mouths) +
      '</ul></div><div><h4>番数</h4>' + (win.fans.length ? '<ul>' + list(win.fans) + '</ul>' : '<p>无番</p>') +
      '</div></div></article>').join('') +
    (result.transfers.length ? '<h3>各家结算</h3><ul class="transfers">' + result.transfers.map(item =>
      '<li><span>' + names(item.from) + ' → ' + names(item.to) + '</span><b>' + item.points +
      ' 分 · ' + money(item.points) + '</b></li>').join('') + '</ul>' : '') +
    (state.seat === 0 ? '<button type="button" data-start>开始下一局</button>' : '<p>等房主开下一局。</p>') + '</div>';
}

function render() {
  syncTurnReminder();
  lobby.hidden = Boolean(state);
  room.hidden = !state;
  if ((!state || state.game) && renameDialog.open) renameDialog.close();
  returnRoom.hidden = !remembered || Boolean(state);
  if (remembered) returnRoom.textContent = '返回原房间 · ' + remembered.code;
  if (!state) {
    room.replaceChildren();
    return;
  }
  const info = '<header class="room-bar"><div><span>房间码</span> <strong>' + state.code +
    '</strong></div><div class="room-actions"><button type="button" class="quiet" data-copy>复制房间码</button>' +
    (state.seat === 0 && state.game ? '<button type="button" class="quiet" data-reopen>重新开桌</button>' : '') +
    '</div></header>';
  const game = state.game;
  if (!game) {
    const slots = Array.from({ length: 4 }, (_, index) =>
      state.players[index] ? participant(index, state.players[index]) : '<div class="participant empty">空位</div>');
    room.innerHTML = info + '<div class="waiting"><h2>等朋友入座</h2><p>把房间码发给朋友一起打，也可以一个人直接开始，空位由电脑补齐。开局后朋友不能再加入。</p>' +
      '<div class="slots">' + slots.join('') + '</div><div class="buttons">' + (state.seat === 0 ?
        '<button type="button" data-start>' + (state.players.length < 2 ? '一个人打（对三个电脑）' : '开始打牌') + '</button>' :
        '<p>等房主开局。</p>') +
      '<button type="button" class="secondary" data-invite>复制邀请链接</button>' +
      '<button type="button" class="secondary" data-rename>修改昵称</button></div></div>';
    return;
  }
  const index = state.seat;
  const opposite = (index + 2) % 4;
  const previous = (index + 3) % 4;
  const next = (index + 1) % 4;
  const own = game.seats[index];
  const playable = game.autoDiscard ? [] : (game.options.discards ?? []);
  const myTile = (tile, drawn = false) => tileFace(tile, {
    action: playable.includes(tile) && (!own.ready || drawn),
    selected: selection === tile && (!own.ready || drawn),
    drawn,
  });
  const preview = selection !== undefined ? game.options.ready?.[selection] : undefined;
  const riverPositions = riverScrollPositions();
  room.innerHTML = info + '<div class="table"><div class="table-detail"><span>第 ' + state.round + ' 局</span><span>余牌 ' +
    game.remaining + '</span></div>' + seatArea(opposite, 'north') + seatArea(previous, 'west') + seatArea(next, 'east') +
    '<div class="rivers">' + riverArea(opposite, 'north') + riverArea(previous, 'west') + riverArea(next, 'east') +
    riverArea(index, 'south') + '<div class="center-mark" aria-hidden="true">潢川</div></div>' +
    '<div class="own-area">' + participant(index, state.players[index], own, game.phase === 'turn' && game.turn === index) +
    '<div class="melds">' + melds(own) + '</div></div></div>' +
    '<section class="controls" aria-label="我的手牌"><p id="turn-status" role="status">' + escape(game.status) +
    (game.autoDiscard ? ' · 自动出牌' : game.claim && !game.options.choices ? ' · 等待其他玩家' : '') +
    '<span id="countdown">' + countdownText() + '</span></p><div class="hand">' +
    game.hand.map(tile => myTile(tile)).join('') + (game.drawn !== null ? myTile(game.drawn, true) : '') + '</div>' +
    '<p class="waits" id="waits">' + (game.waits ? '听 ' + game.waits.map(nameOf).join('、') :
      preview ? '打出后可喊听 · 等 ' + preview.map(nameOf).join('、') : '') + '</p><div class="buttons" id="moves">' +
    actionButtons(game) + '</div></section>' + results(game);
  restoreRiverScroll(riverPositions);
}

async function perform(endpoint, input, showError = message) {
  if (busy) return false;
  busy = true;
  syncTurnReminder();
  message();
  try {
    const next = await api(endpoint, input);
    update(next);
    return true;
  } catch (error) {
    showError(error.status ? error.message : '连接失败，请检查网络后重试。');
    return false;
  } finally {
    busy = false;
    syncTurnReminder();
  }
}

async function poll() {
  if (!session || polling || busy) return;
  polling = true;
  const seat = session;
  try {
    const next = await api('state', { ...seat, knownRevision: state?.revision });
    if (seat !== session) return;
    update(next);
    if (errorBox.dataset.offline) {
      delete errorBox.dataset.offline;
      message();
      syncTurnReminder();
    }
  } catch (error) {
    if (seat !== session) return;
    if (error.status === 403) {
      session = state = null;
      saveSeat('sessionStorage', null);
      if (sameSeat(loadSeat('localStorage'), seat)) saveSeat('localStorage', null);
      remembered = loadSeat('localStorage');
      setJoining(true);
      $('#code').value = seat.code;
      render();
      message(error.message);
    } else {
      errorBox.dataset.offline = 'true';
      message('正在重新连接牌桌…');
      syncTurnReminder();
    }
  } finally {
    polling = false;
  }
}

$('#show-rules').addEventListener('click', () => $('#rules').showModal());
function setJoining(value) {
  joining = value;
  $('#join-field').hidden = !joining;
  $('#code').required = joining;
  $('#submit-room').textContent = joining ? '加入房间' : '创建房间';
  $('#toggle-join').textContent = joining ? '返回创建' : '加入房间';
}
const invitedCode = new URLSearchParams(location.search).get('room');
if (invitedCode && /^[A-Z0-9]{4,8}$/.test(invitedCode)) {
  // A new invitation should open the join form even in a browser with a different active seat.
  if (session && session.code !== invitedCode) {
    session = null;
    saveSeat('sessionStorage', null);
  }
  setJoining(true);
  $('#code').value = invitedCode;
}
$('#toggle-join').addEventListener('click', () => {
  setJoining(!joining);
  (joining ? $('#code') : $('#name')).focus();
});
returnRoom.addEventListener('click', () => {
  if (!remembered || busy) return;
  session = remembered;
  saveSeat('sessionStorage', session);
  poll();
});
$('#room-form').addEventListener('submit', event => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget));
  perform(joining ? 'join' : 'create', data);
});
function showRenameError(text = '') {
  if (!renameDialog.open) {
    message(text);
    return;
  }
  renameError.textContent = text;
  renameError.hidden = !text;
}
$('#rename-form').addEventListener('submit', async event => {
  event.preventDefault();
  const name = $('#new-name').value.trim();
  if (!name) {
    showRenameError('请输入昵称。');
    return;
  }
  showRenameError();
  if (await perform('rename', { ...session, name }, showRenameError)) renameDialog.close();
});
$('#cancel-rename').addEventListener('click', () => renameDialog.close());
let reopenRequest;
reopenDialog.addEventListener('close', () => {
  const mode = reopenDialog.returnValue;
  if (reopenRequest && (mode === 'same' || mode === 'new')) {
    perform('reopen', { ...reopenRequest, mode });
  }
  reopenRequest = undefined;
});
room.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || busy) return;
  if ('copy' in button.dataset || 'invite' in button.dataset) {
    const inviting = 'invite' in button.dataset;
    const invitation = new URL('/', location.href);
    invitation.searchParams.set('room', state.code);
    try {
      await navigator.clipboard.writeText(inviting ? invitation.href : state.code);
      message(inviting ? '邀请链接已复制。' : '房间码已复制。');
    } catch {
      message((inviting ? invitation.href : '房间码 ' + state.code) + '，可选中后复制。');
    }
  } else if ('reopen' in button.dataset) {
    reopenRequest = { ...session, round: state.round };
    reopenDialog.returnValue = 'cancel';
    reopenDialog.showModal();
  } else if ('rename' in button.dataset) {
    $('#new-name').value = state.players[state.seat].name;
    renameDialog.showModal();
    showRenameError();
    $('#new-name').select();
  } else if ('start' in button.dataset) {
    perform('start', session);
  } else if ('trust' in button.dataset) {
    perform('trust', { ...session, round: state.round });
  } else if ('tile' in button.dataset) {
    const chosen = Number(button.dataset.tile);
    selection = selection === chosen ? undefined : chosen;
    for (const item of room.querySelectorAll('[data-tile]')) {
      const selected = Number(item.dataset.tile) === selection;
      item.classList.toggle('selected', selected);
      item.setAttribute('aria-pressed', selected);
    }
    const waiting = state.game.options.ready?.[selection];
    $('#waits').textContent = state.game.waits ? '听 ' + state.game.waits.map(nameOf).join('、') :
      waiting ? '打出后可喊听 · 等 ' + waiting.map(nameOf).join('、') : '';
    $('#moves').innerHTML = actionButtons(state.game);
  } else if (button.dataset.play) {
    const action = { type: button.dataset.play, prompt: state.game.prompt };
    if ('value' in button.dataset) action.tile = Number(button.dataset.value);
    if ('kind' in button.dataset) action.kind = button.dataset.kind;
    perform('play', { ...session, round: state.round, action });
  }
});
function pollAgain() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    await poll();
    pollAgain();
  }, document.hidden ? 10000 : state?.game && state.game.phase !== 'ended' ? 1000 : 2500);
}

document.addEventListener('visibilitychange', () => {
  syncTurnReminder();
  if (!document.hidden) poll();
  pollAgain();
});
render();
poll();
pollAgain();
