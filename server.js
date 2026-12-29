/* Онлайн-сервер SHASHKA ONLINE. Все ходы проверяются здесь. */
'use strict';
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const Rules = require('./rules.js');

const PORT = process.env.PORT || 3000;
// ORIGIN: адрес вашего сайта, например https://name.github.io (без / в конце)
const ORIGIN = process.env.ORIGIN || '*';
const GRACE_PLAY = 60000;      // сколько ждать вернувшегося игрока
const GRACE_WAIT = 5 * 60000;  // сколько живёт комната, пока хозяин отправляет код

const app = express();
app.get('/', (req, res) => res.send('SHASHKA ONLINE server is running'));
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: ORIGIN }, maxHttpBufferSize: 10000 });

const rooms = new Map();   // код -> комната
let queued = null;         // комната, ждущая случайного соперника
const attempts = new Map(); // защита от перебора кодов

const cleanName = n => String(n || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 16) || 'Игрок';
const cleanRating = r => Number.isFinite(r) ? Math.max(100, Math.min(4000, Math.round(r))) : 1000;

function newCode() {
  let code;
  do code = String(crypto.randomInt(100000, 1000000)); while (rooms.has(code));
  return code;
}

function makeRoom(isPrivate, seconds) {
  const room = {
    code: newCode(), isPrivate, players: [], game: null, gameNo: 0,
    seconds: [30, 60, 120].includes(seconds) ? seconds : 60,
    remaining: 0, deadline: 0, clock: null, drawBy: 0, last: null
  };
  rooms.set(room.code, room);
  return room;
}

function addPlayer(socket, room, data) {
  const player = {
    token: crypto.randomUUID(), sid: socket.id, connected: true, left: false,
    name: cleanName(data.name), rating: cleanRating(data.rating),
    color: room.players.length ? -room.players[0].color : 1,
    rematch: false, grace: null
  };
  room.players.push(player);
  socket.data.code = room.code;
  socket.data.token = player.token;
  socket.join(room.code);
  socket.emit('joined', { code: room.code, token: player.token });
  return player;
}

function send(room) {
  if (!room.game) return;
  const g = room.game;
  const left = room.clock ? Math.max(0, room.deadline - Date.now()) : room.remaining;
  for (const p of room.players) {
    if (!p.connected) continue;
    const other = room.players.find(o => o !== p);
    io.to(p.sid).emit('state', {
      code: room.code, gameNo: room.gameNo,
      board: g.board, turn: g.turn, ply: g.ply, winner: g.winner, reason: g.reason,
      last: room.last, color: p.color,
      me: { name: p.name, rating: p.rating },
      opponent: { name: other.name, rating: other.rating, connected: other.connected, left: other.left },
      timeLeft: left, clockRunning: !!room.clock,
      rematchMine: p.rematch, rematchTheirs: other.rematch,
      drawBy: room.drawBy
    });
  }
}

function stopClock(room) {
  if (!room.clock) return;
  clearTimeout(room.clock);
  room.clock = null;
  room.remaining = Math.max(0, room.deadline - Date.now());
}

function startClock(room) {
  stopClock(room);
  const g = room.game;
  if (!g || g.winner !== null || room.players.some(p => !p.connected)) return;
  room.deadline = Date.now() + room.remaining;
  room.clock = setTimeout(() => finish(room, -g.turn, 'time'), room.remaining);
}

function finish(room, winner, reason) {
  if (!room.game || room.game.winner !== null) return;
  stopClock(room);
  room.game.winner = winner;
  room.game.reason = reason;
  room.drawBy = 0;
  send(room);
}

function startGame(room) {
  if (queued === room) queued = null;
  room.game = Rules.createGame();
  room.gameNo++;
  room.last = null;
  room.drawBy = 0;
  room.players.forEach(p => (p.rematch = false));
  room.remaining = room.seconds * 1000;
  startClock(room);
  send(room);
}

function destroy(room) {
  stopClock(room);
  room.players.forEach(p => clearTimeout(p.grace));
  rooms.delete(room.code);
  if (queued === room) queued = null;
}

function context(socket) {
  const room = rooms.get(socket.data.code);
  const player = room && room.players.find(p => p.token === socket.data.token);
  return player && player.sid === socket.id ? { room, player } : {};
}

function leave(socket) {
  const { room, player } = context(socket);
  socket.data.code = socket.data.token = null;
  if (!room) return;
  socket.leave(room.code);
  if (!room.game) return destroy(room);
  player.left = true;
  player.connected = false;
  clearTimeout(player.grace);
  if (room.game.winner === null) finish(room, -player.color, 'resign');
  else send(room);
  if (room.players.every(p => p.left)) destroy(room);
}

function armGrace(room, player) {
  clearTimeout(player.grace);
  player.grace = setTimeout(() => {
    if (!room.game) return destroy(room);
    if (room.game.winner === null) finish(room, -player.color, 'disconnect');
    player.left = true;
    if (room.players.every(p => !p.connected)) destroy(room);
    else send(room);
  }, room.game ? GRACE_PLAY : GRACE_WAIT);
}

function disconnected(socket) {
  const { room, player } = context(socket);
  if (!room) return;
  player.connected = false;
  if (queued === room) return destroy(room);
  stopClock(room);
  armGrace(room, player);
  send(room);
}

io.on('connection', socket => {
  const fail = message => socket.emit('err', message);
  const on = (event, handler) => socket.on(event, data => {
    try { handler(data && typeof data === 'object' ? data : {}); }
    catch (e) { console.error(event, e); }
  });

  on('create', data => {
    leave(socket);
    if (rooms.size > 2000) return fail('Сервер занят, попробуйте позже');
    const room = makeRoom(true, data.seconds);
    addPlayer(socket, room, data);
    socket.emit('waiting', { code: room.code });
  });

  on('join', data => {
    const forwarded = String(socket.handshake.headers['x-forwarded-for'] || '');
    const ip = forwarded.split(',')[0].trim() || socket.handshake.address;
    const count = (attempts.get(ip) || 0) + 1;
    attempts.set(ip, count);
    if (count > 15) return fail('Слишком много попыток. Подождите минуту');
    const room = rooms.get(String(data.code || ''));
    if (!room || !room.isPrivate) return fail('Комната не найдена. Проверьте код');
    if (room.players.length > 1) return fail('В этой комнате уже два игрока');
    if (room.code === socket.data.code) return fail('Это ваша комната. Отправьте код другу');
    leave(socket);
    addPlayer(socket, room, data);
    // хозяин мог ненадолго выйти, чтобы отправить код
    startGame(room);
    room.players.filter(p => !p.connected).forEach(p => armGrace(room, p));
  });

  on('find', data => {
    leave(socket);
    if (queued && queued.players[0].connected) {
      const room = queued;
      addPlayer(socket, room, data);
      startGame(room);
    } else {
      queued = makeRoom(false, 60);
      addPlayer(socket, queued, data);
      socket.emit('waiting', { code: null });
    }
  });

  on('resume', data => {
    const room = rooms.get(String(data.code || ''));
    const player = room && room.players.find(p => p.token === data.token);
    if (!player || player.left) return socket.emit('gone');
    clearTimeout(player.grace);
    player.sid = socket.id;
    player.connected = true;
    socket.data.code = room.code;
    socket.data.token = player.token;
    socket.join(room.code);
    if (!room.game) return socket.emit('waiting', { code: room.code });
    startClock(room);
    send(room);
  });

  on('move', data => {
    const { room, player } = context(socket);
    if (!room || !room.game) return;
    const g = room.game;
    if (g.winner !== null) return send(room);
    if (g.turn !== player.color || g.ply !== data.ply) return send(room);
    if (room.clock && Date.now() >= room.deadline) return finish(room, -g.turn, 'time');
    const move = Rules.findMove(g, data.from, data.path);
    if (!move) { fail('Такой ход не по правилам'); return send(room); }
    stopClock(room);
    Rules.play(g, move);
    room.last = move;
    if (room.drawBy !== player.color) room.drawBy = 0;
    room.remaining = room.seconds * 1000;
    startClock(room);
    send(room);
  });

  on('draw', () => {
    const { room, player } = context(socket);
    if (!room || !room.game || room.game.winner !== null) return;
    if (room.drawBy === -player.color) return finish(room, 0, 'agreed');
    room.drawBy = player.color;
    send(room);
  });

  on('resign', () => {
    const { room, player } = context(socket);
    if (room) finish(room, -player.color, 'resign');
  });

  on('rematch', () => {
    const { room, player } = context(socket);
    if (!room || !room.game || room.game.winner === null) return;
    if (room.players.some(p => p.left)) return fail('Соперник уже вышел');
    player.rematch = true;
    if (room.players.every(p => p.rematch && p.connected)) {
      room.players.forEach(p => (p.color = -p.color)); // меняемся цветами
      startGame(room);
    } else send(room);
  });

  on('leave', () => leave(socket));
  socket.on('disconnect', () => disconnected(socket));
});

setInterval(() => attempts.clear(), 60000);
// убираем заброшенные комнаты
setInterval(() => {
  for (const room of rooms.values())
    if (room.players.every(p => !p.connected) && (!room.game || room.game.winner !== null))
      destroy(room);
}, 10 * 60000);

server.listen(PORT, () => console.log('Server on port ' + PORT));
