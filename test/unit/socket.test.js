import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { createSocketClient } from '../../src/delta/socket.js';

function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) return resolve(true);
      if (Date.now() - started > timeoutMs) return reject(new Error('timeout'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

test('connects, sends subscriptions and receives messages', async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const port = server.address().port;
  const received = [];
  const sent = [];
  server.on('connection', (socket) => {
    socket.on('message', (buffer) => {
      sent.push(JSON.parse(buffer.toString()));
      if (JSON.parse(buffer.toString()).type === 'subscribe') {
        socket.send(JSON.stringify({ type: 'subscriptions', channels: [{ name: 'v2/ticker' }] }));
      }
    });
  });

  const messages = [];
  const client = createSocketClient({
    name: 'test',
    url: `ws://127.0.0.1:${port}`,
    onOpen: (socket) => {
      socket.send({ type: 'enable_heartbeat' });
      socket.send({ type: 'subscribe', payload: { channels: [{ name: 'v2/ticker', symbols: ['BTCUSD'] }] } });
    },
    onMessage: (message) => messages.push(message),
  });
  t.after(() => {
    client.close();
    server.close();
  });
  client.connect();
  await waitFor(() => client.snapshot().state === 'open');
  await waitFor(() => messages.length > 0);
  const types = sent.map((message) => message.type);
  assert.ok(types.includes('enable_heartbeat'));
  const subscribe = sent.find((message) => message.type === 'subscribe');
  assert.deepEqual(subscribe.payload.channels[0], { name: 'v2/ticker', symbols: ['BTCUSD'] });
  assert.equal(messages[0].type, 'subscriptions');

  client.close();
  await waitFor(() => client.snapshot().state === 'closed');
});

test('heartbeat messages do not reach the message handler', async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const port = server.address().port;
  server.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'heartbeat' }));
    socket.send(JSON.stringify({ type: 'v2/ticker', symbol: 'BTCUSD' }));
  });
  const messages = [];
  const client = createSocketClient({
    name: 'test-heartbeat',
    url: `ws://127.0.0.1:${port}`,
    heartbeat: false,
    onMessage: (message) => messages.push(message),
  });
  t.after(() => {
    client.close();
    server.close();
  });
  client.connect();
  await waitFor(() => messages.length > 0);
  assert.equal(messages[0].type, 'v2/ticker');
  assert.equal(client.snapshot().messages, 2);
  client.close();
});
