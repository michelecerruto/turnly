import assert from 'node:assert/strict';
import { it } from 'node:test';

import { emptyState } from '../src/room-state.js';
import { connectRoom } from '../src/sync.js';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const DAY = '2026-11-25';

class FakeSocket extends EventTarget {
  static OPEN = 1;
  static last;
  readyState = 1;
  sent = [];
  constructor() {
    super();
    FakeSocket.last = this;
  }
  send(text) {
    this.sent.push(JSON.parse(text));
  }
  close() {}
  receive(message) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
}

it("doesn't undo a change the server hasn't confirmed yet", (t) => {
  const { WebSocket } = globalThis;
  globalThis.WebSocket = FakeSocket;
  t.after(() => {
    globalThis.WebSocket = WebSocket;
  });
  const states = [];
  const room = connectRoom('room', {
    hello: () => ({ type: 'hello', day: DAY }),
    onState: (state) => states.push(state.done),
    onSeen: () => {},
    onShareSeen: () => {},
  });
  const socket = FakeSocket.last;
  room.send({ type: 'mark', day: DAY, person: A, done: true });
  room.send({ type: 'mark', day: DAY, person: B, done: true });
  const [first, second] = socket.sent;
  socket.receive({ type: 'state', state: { ...emptyState(DAY), done: [A] }, ack: first.id });
  socket.receive({ type: 'state', state: { ...emptyState(DAY), done: [A, B] }, ack: second.id });
  socket.receive({ type: 'state', state: { ...emptyState(DAY), done: [A] } });
  assert.deepEqual(states, [[A, B], [A, B], [A]]);
});
