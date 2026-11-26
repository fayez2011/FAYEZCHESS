const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { test } = require('node:test');
const { io } = require('socket.io-client');

test('private multiplayer matches', { timeout: 20000 }, async t => {
  const processServer = spawn(process.execPath, ['server.js'], {
    cwd: __dirname, env: { ...process.env, PORT: '0' },
  });
  t.after(() => processServer.kill());
  const [output] = await once(processServer.stdout, 'data');
  const url = 'http://127.0.0.1:' + output.toString().trim().split(' ').at(-1);
  assert.deepEqual(await (await fetch(url + '/health')).json(), { status: 'ok' });
  assert.match(await (await fetch(url)).text(), /ONLINE MULTIPLAYER/);

  async function client() {
    const socket = io(url, { forceNew: true, reconnection: false, transports: ['websocket'] });
    t.after(() => socket.disconnect());
    socket.on('state', state => { socket.position = state; });
    await once(socket, 'connect');
    return socket;
  }
  const send = (socket, name, data) => socket.timeout(2000).emitWithAck(name, data);
  const action = (socket, name) => send(socket, 'action', { action: name, round: socket.position.round });
  const move = (socket, notation) => send(socket, 'move', {
    from: notation.slice(0, 2), to: notation.slice(2, 4), promotion: notation[4],
    round: socket.position.round, ply: socket.position.history.length,
  });
  const waitForBoth = async (first, second, task) => {
    const states = Promise.all([once(first, 'state'), once(second, 'state')]);
    assert.deepEqual(await task(), {});
    await states;
  };
  async function play(white, black, moves) {
    for (const [i, notation] of moves.split(' ').entries()) {
      await waitForBoth(white, black, () => move(i % 2 ? black : white, notation));
      assert.deepEqual(white.position.board, black.position.board);
    }
  }

  const host = await client();
  let guest = await client();
  const outsider = await client();
  let update = once(host, 'state');
  const hostSeat = await send(host, 'create', { name: 'Host', color: 'w', control: '3+2' });
  assert.match(hostSeat.code, /^[A-Z2-9]{6}$/);
  await update;
  assert.equal(host.position.started, false);
  let count = 0;
  outsider.on('state', () => count++);
  assert.match((await send(outsider, 'resume', { code: hostSeat.code, token: 'incorrect' })).error, /expired/);
  update = Promise.all([once(host, 'state'), once(guest, 'state')]);
  const guestSeat = await send(guest, 'join', { name: 'Guest', code: hostSeat.code });
  await update;
  assert.equal(host.position.color, 'w');
  assert.equal(guest.position.color, 'b');
  assert.equal(host.position.running, 'w');
  assert.match((await send(outsider, 'join', { name: 'Other', code: hostSeat.code })).error, /two players/);
  assert.match((await move(guest, 'e7e5')).error, /turn/);
  assert.match((await move(host, 'e2e5')).error, /Illegal/);
  assert.match((await move(host, 'e7e5')).error, /Illegal/);

  await play(host, guest, 'f2f3');
  assert.ok(host.position.times.w > 180000 && host.position.times.w <= 182000);
  assert.ok(Math.abs(host.position.times.b - guest.position.times.b) < 50);
  assert.equal(host.position.running, 'b');
  assert.match((await move(host, 'f2f3')).error, /turn/);
  assert.match((await send(guest, 'move', { from: 'e7', to: 'e5', round: 1, ply: 0 })).error, /changed/);
  update = once(host, 'state');
  guest.disconnect();
  await update;
  assert.equal(host.position.players.b.connected, false);
  guest = await client();
  update = Promise.all([once(host, 'state'), once(guest, 'state')]);
  assert.deepEqual(await send(guest, 'resume', guestSeat), guestSeat);
  await update;
  assert.equal(guest.position.history[0].san, 'f3');
  await waitForBoth(host, guest, () => move(guest, 'e7e5'));
  await waitForBoth(host, guest, () => move(host, 'g2g4'));
  await waitForBoth(host, guest, () => move(guest, 'd8h4'));
  assert.deepEqual(host.position.result, { winner: 'b', reason: 'Checkmate' });
  assert.deepEqual(guest.position.result, host.position.result);
  assert.equal(host.position.running, null);
  await waitForBoth(host, guest, () => action(host, 'rematch'));
  await waitForBoth(host, guest, () => action(guest, 'rematch'));
  assert.equal(host.position.color, 'b');
  assert.equal(guest.position.round, 2);
  assert.equal(guest.position.history.length, 0);

  await play(guest, host, 'e2e4 a7a6 e4e5 d7d5 e5d6 e7e6 g1f3 g8f6 f1e2 f8e7 e1g1');
  assert.equal(guest.position.history[4].captured, 'p');
  assert.equal(guest.position.board[3][3], null);
  assert.equal(guest.position.history.at(-1).san, 'O-O');
  assert.equal(host.position.board[7][5], 'R');
  await waitForBoth(host, guest, () => action(guest, 'offer'));
  await waitForBoth(host, guest, () => action(host, 'decline'));
  assert.equal(guest.position.offer, null);
  await waitForBoth(host, guest, () => action(host, 'offer'));
  await waitForBoth(host, guest, () => action(guest, 'accept'));
  assert.equal(host.position.result.reason, 'Draw agreed');
  await waitForBoth(host, guest, () => action(host, 'rematch'));
  await waitForBoth(host, guest, () => action(guest, 'rematch'));
  await play(host, guest, 'a2a4 h7h5 a4a5 h5h4 a5a6 h4h3 a6b7 h3g2');
  assert.match((await move(host, 'b7a8')).error, /Illegal/);
  await waitForBoth(host, guest, () => move(host, 'b7a8n'));
  assert.equal(guest.position.board[0][0], 'N');
  await waitForBoth(host, guest, () => action(guest, 'resign'));
  assert.deepEqual(host.position.result, { winner: 'w', reason: 'Resignation' });
  await waitForBoth(host, guest, () => action(host, 'rematch'));
  await waitForBoth(host, guest, () => action(guest, 'rematch'));
  await play(guest, host, 'g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1 f6g8');
  assert.deepEqual(host.position.result, { winner: null, reason: 'Threefold repetition' });
  assert.equal(count, 0);
});
