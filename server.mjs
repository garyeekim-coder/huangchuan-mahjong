import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';
import { TILE_ASSET_DIRECTORY, TILE_ASSET_IDS } from './public/tiles.js';
import {
  ROOM_LIFETIME, RoomError, adoptRoom, dispatchRoom, endpointOf, newRoom,
  nextAutomatic, parseInput, requestRoom, runAutomatic,
} from './room.mjs';

const files = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/tiles.js': ['tiles.js', 'text/javascript; charset=utf-8'],
  '/sound.js': ['sound.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
for (const cue of ['pong', 'kong', 'ready', 'win']) {
  files['/audio/' + cue + '.wav'] = ['audio/' + cue + '.wav', 'audio/wav'];
}
for (const id of [...TILE_ASSET_IDS, 'back']) {
  const path = TILE_ASSET_DIRECTORY + id + '.svg';
  files[path] = [path.slice(1), 'image/svg+xml'];
}
for (const filename of ['README.md', 'LICENSE-GPL-2.0-s1.txt']) {
  const path = 'assets/tiles/' + filename;
  files['/' + path] = [path, 'text/plain; charset=utf-8'];
}
function send(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(body));
}

async function readBody(request) {
  let body = '';
  for await (const chunk of request.setEncoding('utf8')) {
    body += chunk;
    if (body.length > 4096) throw new RoomError('请求内容过长。', 413);
  }
  return parseInput(body);
}

function advanceAutomatic(room) {
  if (room.timer) return;
  const planned = nextAutomatic(room);
  if (!planned) return;
  room.timer = setTimeout(() => {
    room.timer = null;
    const now = Date.now();
    const action = nextAutomatic(room);
    if (action && action.at <= now + 20) runAutomatic(room, action, now);
    advanceAutomatic(room);
  }, Math.max(0, planned.at - Date.now()));
  // The listening server keeps the process alive; a pending timeout alone should not.
  room.timer.unref?.();
}

function cancelAutomatic(room) {
  clearTimeout(room.timer);
  room.timer = null;
}

export function makeServer() {
  const rooms = new Map();
  return createServer(async (request, response) => {
    try {
      const path = new URL(request.url, 'http://localhost').pathname;
      if (request.method === 'GET' && Object.hasOwn(files, path)) {
        const [filename, contentType] = files[path];
        const body = await readFile(new URL('./public/' + filename, import.meta.url));
        response.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
        });
        response.end(body);
        return;
      }
      const endpoint = endpointOf(path);
      if (request.method !== 'POST' || !endpoint) {
        send(response, 404, { error: '页面不存在。' });
        return;
      }
      const input = await readBody(request);
      const now = Date.now();
      if (endpoint === 'create' || endpoint === 'reopen') {
        for (const [code, oldRoom] of rooms) {
          if (now - oldRoom.touched >= ROOM_LIFETIME) {
            cancelAutomatic(oldRoom);
            rooms.delete(code);
          }
        }
      }
      const result = await dispatchRoom(endpoint, input, (code, operation, payload) => {
        let room = rooms.get(code);
        if (room && now - room.touched >= ROOM_LIFETIME) {
          cancelAutomatic(room);
          rooms.delete(code);
          room = undefined;
        }
        if (operation === 'adopt') {
          const next = adoptRoom(room, code, payload, now);
          rooms.set(code, next.room);
          return next.data;
        }
        if (operation === 'create') {
          if (room) throw new RoomError('房间码已使用。', 409);
          if (rooms.size >= 1000) throw new RoomError('房间数量已满，请稍后再试。', 503);
          room = newRoom(code, now);
          const result = requestRoom(room, operation, payload, now);
          rooms.set(code, room);
          return result;
        }
        const result = requestRoom(room, operation, payload, now);
        if (['start', 'play', 'reopen', 'trust'].includes(operation)) {
          cancelAutomatic(room);
          advanceAutomatic(room);
        }
        return result;
      });
      send(response, 200, result);
    } catch (error) {
      if (!response.headersSent && !response.destroyed) {
        send(response, error.status ?? 500, { error: error.status ? error.message : '牌桌暂时无法连接。' });
      }
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 4173);
  makeServer().listen(port, process.env.MAHJONG_HOST ?? '0.0.0.0', () => {
    console.log('本机  http://localhost:' + port);
    for (const list of Object.values(networkInterfaces())) {
      for (const address of list ?? []) {
        if (address.family === 'IPv4' && !address.internal) console.log('局域网  http://' + address.address + ':' + port);
      }
    }
  });
}
