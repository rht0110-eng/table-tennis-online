const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');

const app = express();
const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  transports: ['websocket', 'polling'],
  pingInterval: 25000,
  pingTimeout: 20000,
  maxHttpBufferSize: 1e6,
});

app.get('/', (_req, res) => res.json({
  name: 'Table Tennis Online Server',
  status: 'ok',
  rooms: [...rooms.values()].filter(r => r.status !== 'closed').length,
}));
app.get('/health', (_req, res) => res.status(200).send('ok'));

const rooms = new Map();
const quickQueue = [];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, Number(n) || 0));
const cleanName = value => String(value || 'Player').trim().replace(/[<>\u0000-\u001f]/g, '').slice(0, 16) || 'Player';

function makeCode() {
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!rooms.has(code)) return code;
  }
  throw new Error('Could not allocate a room code');
}
function publicRoom(room) {
  return {
    code: room.code,
    status: room.status,
    players: [...room.players.values()].map(p => ({ name: p.name, role: p.role, ready: p.ready })),
  };
}
function sendRoom(room) {
  io.to(room.code).emit('room_update', publicRoom(room));
}
function attachPlayer(socket, room, role, name) {
  socket.join(room.code);
  socket.data.roomCode = room.code;
  socket.data.role = role;
  room.players.set(socket.id, { id: socket.id, name: cleanName(name), role, ready: false });
  socket.emit('room_joined', { code: room.code, role, room: publicRoom(room) });
  sendRoom(room);
}
function leaveRoom(socket, reason = 'left') {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  socket.leave(code);
  socket.data.roomCode = null;
  socket.data.role = null;
  if (!room) return;
  room.players.delete(socket.id);
  if (room.players.size === 0) {
    room.status = 'closed';
    rooms.delete(code);
  } else if ([...room.players.values()].some(p => p.role === 'host')) {
    room.status = 'waiting';
    room.startedAt = null;
    for (const p of room.players.values()) p.ready = false;
    io.to(code).emit('opponent_left', { reason });
    sendRoom(room);
  } else {
    // The room creator left: close the orphaned room instead of leaving two guests without a host.
    io.to(code).emit('room_closed', { reason: 'host_left' });
    for (const sid of room.players.keys()) {
      const remaining = io.sockets.sockets.get(sid);
      if (remaining) { remaining.leave(code); remaining.data.roomCode = null; remaining.data.role = null; }
    }
    room.players.clear();
    room.status = 'closed';
    rooms.delete(code);
  }
}
function maybeStart(room) {
  if (room.players.size !== 2 || room.status === 'playing') return;
  const players = [...room.players.values()];
  if (!players.every(p => p.ready)) return;
  room.status = 'playing';
  room.startedAt = Date.now();
  io.to(room.code).emit('match_start', {
    code: room.code,
    players: players.map(p => ({ name: p.name, role: p.role })),
    startedAt: room.startedAt,
  });
  sendRoom(room);
}
function roomFor(socket) {
  const code = socket.data.roomCode;
  return code ? rooms.get(code) : null;
}

io.on('connection', socket => {
  socket.emit('server_ready', { version: 1 });

  socket.on('create_room', payload => {
    leaveRoom(socket, 'replaced');
    try {
      const code = makeCode();
      const room = { code, status: 'waiting', players: new Map(), startedAt: null, lastStateAt: 0 };
      rooms.set(code, room);
      attachPlayer(socket, room, 'host', payload?.name);
    } catch (error) {
      socket.emit('online_error', { message: 'ルームを作成できませんでした。もう一度試してください。' });
    }
  });

  socket.on('join_room', payload => {
    const code = String(payload?.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    const room = rooms.get(code);
    if (!room || room.status === 'closed') return socket.emit('online_error', { message: 'そのルームは見つかりません。コードを確認してください。' });
    if (room.players.size >= 2) return socket.emit('online_error', { message: 'このルームは満員です。' });
    if (room.status === 'playing') return socket.emit('online_error', { message: 'この試合はすでに始まっています。' });
    attachPlayer(socket, room, 'guest', payload?.name);
  });

  socket.on('quick_match', payload => {
    leaveRoom(socket, 'replaced');
    const name = cleanName(payload?.name);
    while (quickQueue.length) {
      const otherId = quickQueue.shift();
      const other = io.sockets.sockets.get(otherId);
      if (!other || other.disconnected || other.data.roomCode) continue;
      const code = makeCode();
      const room = { code, status: 'waiting', players: new Map(), startedAt: null, lastStateAt: 0 };
      rooms.set(code, room);
      attachPlayer(other, room, 'host', other.data.pendingName || 'Player');
      attachPlayer(socket, room, 'guest', name);
      socket.emit('quick_match_found', { code });
      other.emit('quick_match_found', { code });
      return;
    }
    socket.data.pendingName = name;
    quickQueue.push(socket.id);
    socket.emit('quick_match_waiting');
  });

  socket.on('ready', () => {
    const room = roomFor(socket);
    if (!room || room.status === 'playing') return;
    const player = room.players.get(socket.id);
    if (!player) return;
    player.ready = true;
    sendRoom(room);
    maybeStart(room);
  });

  // The guest controls the far-side paddle. Inputs are clamped and sent only to the host.
  socket.on('paddle_input', payload => {
    const room = roomFor(socket);
    if (!room || room.status !== 'playing' || socket.data.role !== 'guest') return;
    const input = {
      x: clamp(payload?.x, -1.5, 1.5),
      y: clamp(payload?.y, 0.4, 1.7),
      vx: clamp(payload?.vx, -18, 18),
      vy: clamp(payload?.vy, -18, 18),
      aim: clamp(payload?.aim, -1, 1),
      tilt: clamp(payload?.tilt, -1, 1),
      rb: Math.round(clamp(payload?.rb, 0, 5)),
      sentAt: Date.now(),
    };
    socket.to(room.code).emit('remote_paddle', input);
  });

  // Host is authoritative for the prototype: only host snapshots can update the guest view.
  socket.on('game_state', payload => {
    const room = roomFor(socket);
    if (!room || room.status !== 'playing' || socket.data.role !== 'host') return;
    const now = Date.now();
    if (now - room.lastStateAt < 15) return; // allow up to ~66 snapshots / second
    room.lastStateAt = now;
    const arr = (value, length, limit) => Array.isArray(value) && value.length === length && value.every(Number.isFinite)
      ? value.map(v => clamp(v, -limit, limit)) : null;
    const score = Array.isArray(payload?.score) && payload.score.length === 8 && payload.score.every(Number.isFinite)
      ? [
          Math.round(clamp(payload.score[0], 0, 20)),
          Math.round(clamp(payload.score[1], 0, 20)),
          Math.round(clamp(payload.score[2], 0, 10)),
          Math.round(clamp(payload.score[3], 0, 10)),
          Math.round(clamp(payload.score[4], 1, 20)),
          payload.score[5] === -1 ? -1 : 1,
          Math.round(clamp(payload.score[6], 0, 10000)),
          Math.round(clamp(payload.score[7], 0, 10000)),
        ] : null;
    const clean = {
      b: arr(payload?.b, 9, 100),
      p: arr(payload?.p, 7, 100),
      c: arr(payload?.c, 4, 100),
      score,
      bounces: Math.round(clamp(payload?.bounces, 0, 2)),
      phase: ['serve', 'rally', 'point', 'over'].includes(payload?.phase) ? payload.phase : 'serve',
      serving: payload?.serving ? 1 : 0,
      hitBy: payload?.hitBy === -1 ? -1 : 1,
      racket: arr(payload?.racket, 12, 100),
    };
    if (!clean.b || !clean.p || !clean.c || !clean.score || !clean.racket) return;
    socket.to(room.code).emit('game_state', clean);
  });

  socket.on('remote_serve', payload => {
    const room = roomFor(socket);
    if (!room || room.status !== 'playing' || socket.data.role !== 'guest') return;
    socket.to(room.code).emit('remote_serve', { serveIndex: Math.round(clamp(payload?.serveIndex, 0, 9)) });
  });

  socket.on('leave_room', () => leaveRoom(socket));
  socket.on('disconnect', () => {
    const qIndex = quickQueue.indexOf(socket.id);
    if (qIndex >= 0) quickQueue.splice(qIndex, 1);
    leaveRoom(socket, 'disconnected');
  });
});

const port = Number(process.env.PORT) || 3000;
httpServer.listen(port, '0.0.0.0', () => {
  console.log(`Table Tennis Online Server listening on ${port}`);
});