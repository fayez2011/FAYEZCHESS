'use strict';

const { createServer } = require('node:http');
const { createReadStream } = require('node:fs');
const { join } = require('node:path');
const { randomInt, randomBytes } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { Server } = require('socket.io');
const { Chess } = require('chess.js');

const controls = new Map([
  ['unlimited', [0, 0]], ['1', [60, 0]], ['3', [180, 0]], ['5', [300, 0]],
  ['10', [600, 0]], ['15', [900, 0]], ['30', [1800, 0]],
  ['3+2', [180, 2]], ['5+3', [300, 3]], ['10+5', [600, 5]],
]);
const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/chess/', ['index.html', 'text/html']],
  ['/chess', ['index.html', 'text/html']],
  ['/online.js', ['online.js', 'application/javascript']],
  ['/chess/online.js', ['online.js', 'application/javascript']],
  ['/online.css', ['online.css', 'text/css']],
  ['/chess/online.css', ['online.css', 'text/css']],
]);
const server = createServer((req, res) => {
  const path = req.url.split('?')[0];
  if (path === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end('{"status":"ok"}');
  }
  const file = files.get(path);
  if (!file || !['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(404);
    return res.end('Not found');
  }
  res.writeHead(200, { 'Content-Type': file[1] + '; charset=utf-8', 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') return res.end();
  createReadStream(join(__dirname, file[0])).on('error', () => res.destroy()).pipe(res);
});
const io = new Server(server, { maxHttpBufferSize: 4096 });
const rooms = new Map();
const other = color => color === 'w' ? 'b' : 'w';
const roomLifetime = 30 * 60 * 1000;
const reconnectWindow = 10 * 60 * 1000;

function end(room, winner, reason) {
  if (room.result) return;
  room.times = remaining(room);
  room.result = { winner, reason };
  room.offer = null;
  clearTimeout(room.timer);
}

function remaining(room) {
  const times = { ...room.times };
  if (room.started && !room.result && room.base) {
    const color = room.chess.turn();
    times[color] = Math.max(0, times[color] - (performance.now() - room.since));
  }
  return times;
}

function expireClock(room) {
  if (!room.started || room.result || !room.base) return false;
  const loser = room.chess.turn();
  if (remaining(room)[loser] > 0) return false;
  const winner = other(loser);
  const material = room.chess.board().flat().filter(piece => piece && piece.color === winner);
  end(room, material.every(piece => piece.type === 'k') ? null : winner, 'Time expired');
  return true;
}

function schedule(room) {
  clearTimeout(room.timer);
  if (!room.base || room.result) return;
  room.timer = setTimeout(() => {
    if (expireClock(room)) publish(room);
    else schedule(room);
  }, Math.ceil(remaining(room)[room.chess.turn()]));
  room.timer.unref();
}

function snapshot(room, player, clockOnly = false) {
  const clock = { times: remaining(room), running: room.started && !room.result && room.base ? room.chess.turn() : null };
  if (clockOnly) return { ...clock, code: room.code, round: room.round, ply: room.moves.length };
  const active = room.started && !room.result;
  return {
    ...clock, code: room.code, round: room.round, color: player.color, control: room.control,
    started: room.started, result: room.result, offer: room.offer, rematch: [...room.rematch],
    players: Object.fromEntries(room.players.map(p => [p.color, {
      name: p.name, connected: Boolean(p.socket), left: p.left,
    }])),
    turn: room.chess.turn(), check: room.chess.isCheck(),
    board: room.chess.board().map(row => row.map(p => !p ? null : p.color === 'w' ? p.type.toUpperCase() : p.type)),
    history: room.moves,
    legal: active && player.color === room.chess.turn()
      ? room.chess.moves({ verbose: true }).map(({ from, to, promotion }) => ({ from, to, promotion })) : [],
  };
}

function publish(room) {
  room.updated = Date.now();
  for (const player of room.players) player.socket?.emit('state', snapshot(room, player));
}

function start(room) {
  room.started = true;
  room.round++;
  room.chess = new Chess();
  room.moves = [];
  room.result = null;
  room.offer = null;
  room.rematch.clear();
  room.times = { w: room.base, b: room.base };
  room.since = performance.now();
  schedule(room);
}

function attach(room, player, socket) {
  const oldSocket = player.socket;
  player.socket = socket;
  player.disconnectedAt = null;
  socket.data.seat = { room, player };
  if (oldSocket && oldSocket !== socket) {
    oldSocket.emit('seat-replaced');
    oldSocket.disconnect(true);
  }
}

function nickname(value) {
  if (typeof value !== 'string') return '';
  const name = value.trim();
  return name.length <= 24 && !/[\p{C}]/u.test(name) ? name : '';
}

function playerFor(name, color) {
  return { name, color, token: randomBytes(32).toString('base64url'), socket: null, left: false };
}

io.on('connection', socket => {
  let hits = 0;
  let windowStart = Date.now();
  const event = (name, handler) => socket.on(name, (value, ack) => {
    if (typeof ack !== 'function') return;
    if (Date.now() - windowStart >= 10000) {
      windowStart = Date.now();
      hits = 0;
    }
    if (++hits > 30) return ack({ error: 'Too many requests. Try again in a moment.' });
    if (!value || typeof value !== 'object' || Array.isArray(value)) return ack({ error: 'Invalid request.' });
    handler(value, ack);
  });
  const fail = (ack, error) => ack({ error });
  const seated = (visitor, handler) => event(visitor, (data, ack) => {
    const seat = socket.data.seat;
    if (!seat || seat.player.socket !== socket) return fail(ack, 'Join a room first.');
    if (expireClock(seat.room)) publish(seat.room);
    handler(seat.room, seat.player, data, ack);
  });
  const connected = (room, player, ack) => {
    attach(room, player, socket);
    ack({ code: room.code, token: player.token });
    publish(room);
  };

  event('create', (data, ack) => {
    if (socket.data.seat) return fail(ack, 'Leave your current room first.');
    const name = nickname(data.name);
    const control = controls.get(data.control);
    if (!name || !control || !['w', 'b', 'random'].includes(data.color)) return fail(ack, 'Enter a nickname and choose valid settings.');
    if (rooms.size >= 1000) return fail(ack, 'The server is busy. Try again shortly.');
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code;
    do {
      code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('');
    } while (rooms.has(code));
    const player = playerFor(name, data.color === 'random' ? ['w', 'b'][randomInt(2)] : data.color);
    const [base, increment] = control.map(seconds => seconds * 1000);
    const room = {
      code, control: data.control, base, increment, players: [player], chess: new Chess(),
      moves: [], times: { w: base, b: base }, round: 0, started: false,
      result: null, offer: null, rematch: new Set(),
    };
    rooms.set(code, room);
    connected(room, player, ack);
  });

  event('join', (data, ack) => {
    if (socket.data.seat) return fail(ack, 'Leave your current room first.');
    const room = rooms.get(data.code);
    const name = nickname(data.name);
    if (!name) return fail(ack, 'Enter a nickname of 1–24 characters.');
    if (!room) return fail(ack, 'Room not found. Check the code.');
    if (room.players.length !== 1) return fail(ack, 'This room already has two players.');
    if (!room.players[0].socket) return fail(ack, 'The host is reconnecting. Try again shortly.');
    const player = playerFor(name, other(room.players[0].color));
    room.players.push(player);
    start(room);
    connected(room, player, ack);
  });

  event('resume', (data, ack) => {
    if (socket.data.seat) return fail(ack, 'You are already in a room.');
    const room = rooms.get(data.code);
    const player = room?.players.find(p => !p.left && p.token === data.token);
    if (!player || (player.disconnectedAt && Date.now() - player.disconnectedAt > reconnectWindow)) {
      return fail(ack, 'This seat has expired.');
    }
    expireClock(room);
    connected(room, player, ack);
  });

  seated('move', (room, player, data, ack) => {
    if (!room.started || room.result || player.color !== room.chess.turn()) return fail(ack, 'It is not your turn.');
    if (data.round !== room.round || data.ply !== room.moves.length) return fail(ack, 'The position has changed.');
    if (typeof data.from !== 'string' || typeof data.to !== 'string' ||
        !/^[a-h][1-8]$/.test(data.from) || !/^[a-h][1-8]$/.test(data.to) ||
        (data.promotion !== undefined && !['q', 'r', 'b', 'n'].includes(data.promotion))) {
      return fail(ack, 'Invalid move.');
    }
    const times = remaining(room);
    if (room.base && times[player.color] === 0) {
      if (expireClock(room)) publish(room);
      return fail(ack, 'Time expired.');
    }
    let move;
    try {
      move = room.chess.move({ from: data.from, to: data.to, promotion: data.promotion });
    } catch {
      return fail(ack, 'Illegal move.');
    }
    if (room.base) times[player.color] += room.increment;
    room.times = times;
    room.since = performance.now();
    const { from, to, piece, color, captured, san, flags } = move;
    room.moves.push({ from, to, piece, color, captured, san, flags });
    if (room.offer === other(player.color)) room.offer = null;
    if (room.chess.isCheckmate()) end(room, player.color, 'Checkmate');
    else if (room.chess.isStalemate()) end(room, null, 'Stalemate');
    else if (room.chess.isInsufficientMaterial()) end(room, null, 'Insufficient material');
    else if (room.chess.isThreefoldRepetition()) end(room, null, 'Threefold repetition');
    else if (room.chess.isDrawByFiftyMoves()) end(room, null, 'Fifty-move rule');
    schedule(room);
    ack({});
    publish(room);
  });

  seated('action', (room, player, { action, round }, ack) => {
    if (round !== room.round) return fail(ack, 'The match has changed.');
    const opponent = room.players.find(p => p !== player);
    const active = room.started && !room.result;
    if (action === 'leave') {
      if (active) end(room, opponent.color, 'Opponent left the room');
      player.left = true;
      player.socket = null;
      delete socket.data.seat;
      room.rematch.clear();
      if (!opponent || opponent.left) rooms.delete(room.code);
    } else if (active && action === 'resign') {
      end(room, opponent.color, 'Resignation');
    } else if (active && action === 'offer' && !room.offer) {
      room.offer = player.color;
    } else if (active && room.offer === opponent.color && ['accept', 'decline'].includes(action)) {
      if (action === 'accept') end(room, null, 'Draw agreed');
      else room.offer = null;
    } else if (room.result && action === 'rematch' && opponent && !opponent.left && opponent.socket) {
      room.rematch.add(player.color);
      if (room.rematch.size === 2) {
        for (const p of room.players) p.color = other(p.color);
        start(room);
      }
    } else {
      return fail(ack, 'That action is unavailable.');
    }
    ack({});
    publish(room);
  });

  socket.on('disconnect', () => {
    const seat = socket.data.seat;
    if (!seat || seat.player.socket !== socket) return;
    seat.player.socket = null;
    seat.player.disconnectedAt = Date.now();
    seat.room.rematch.clear();
    publish(seat.room);
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.updated > roomLifetime && room.players.every(p => !p.socket)) {
      clearTimeout(room.timer);
      rooms.delete(code);
      continue;
    }
    const abandoned = room.players.find(p => p.disconnectedAt && !p.left && now - p.disconnectedAt > reconnectWindow);
    if (abandoned && room.started && !room.result) {
      abandoned.left = true;
      end(room, other(abandoned.color), 'Opponent failed to reconnect');
      publish(room);
    }
    if (room.started && !room.result && room.base) {
      for (const p of room.players) p.socket?.volatile.emit('clock', snapshot(room, p, true));
    }
  }
}, 2000).unref();

server.listen(Number(process.env.PORT || 3000), '0.0.0.0', () => {
  console.log('Fayez Chess listening on port ' + server.address().port);
});
