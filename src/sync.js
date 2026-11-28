/**
 * Connection to the meeting's room on the sync server. Turnly never depends on it: every change is
 * applied and saved locally first, changes made while offline are queued and sent, in order, once
 * the connection is back, and the server answers with the room state.
 */
import { applyChange } from './room-state.js';

const SERVER_URL = 'wss://turnly.turnly-server.workers.dev';
const MAX_RETRY_MS = 30_000;
/** A server that hasn't confirmed a change by then may never do so, and others' changes must show. */
const CONFIRM_MS = 5000;

/**
 * @param {string} roomId
 * @param {object} options
 * @param {() => import('./room-state.js').Change} options.hello sent first on every connection
 * @param {(state: import('./room-state.js').RoomState) => void} options.onState
 * @param {(people: import('./roster.js').Sighting[]) => void} options.onSeen
 * @param {() => void} options.onShareSeen someone connected and needs to know who is present
 */
export function connectRoom(roomId, { hello, onState, onSeen, onShareSeen }) {
  /** @type {import('./room-state.js').Change[]} */
  const pending = [];
  /** Sent but not confirmed yet, so an earlier change's answer doesn't briefly undo them. */
  let unconfirmed = [];
  /** @type {WebSocket | null} */
  let socket = null;
  let retryMs = 1000;
  let retryTimer = null;
  let closed = false;

  function open() {
    try {
      socket = new WebSocket(`${SERVER_URL}/rooms/${roomId}`);
    } catch {
      // Some browsers refuse the connection synchronously, for example under a stricter page policy.
      socket = null;
      retry();
      return;
    }
    socket.addEventListener('open', () => {
      retryMs = 1000;
      socket.send(JSON.stringify(hello()));
      while (pending.length > 0) transmit(pending.shift());
    });
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.type === 'state') onState(withOwnChanges(message));
      if (message.type === 'shareSeen') onShareSeen();
      if (message.type === 'seen') onSeen(message.people);
    });
    socket.addEventListener('close', retry);
  }

  function retry() {
    if (closed) return;
    retryTimer = setTimeout(open, retryMs);
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
  }

  function transmit(change) {
    const id = crypto.randomUUID();
    unconfirmed.push({ id, change, expires: Date.now() + CONFIRM_MS });
    socket.send(JSON.stringify({ ...change, id }));
  }

  function withOwnChanges({ state, ack }) {
    unconfirmed = unconfirmed.filter(({ id, expires }) => id !== ack && expires > Date.now());
    return unconfirmed.map(({ change }) => change).reduce(applyChange, state);
  }

  function isOpen() {
    return socket?.readyState === WebSocket.OPEN;
  }

  open();
  return {
    /** @param {import('./room-state.js').Change} change */
    send(change) {
      if (isOpen()) transmit(change);
      else pending.push(change);
    },
    /** @param {import('./roster.js').Sighting[]} people */
    sendSeen(people) {
      if (isOpen()) socket.send(JSON.stringify({ type: 'seen', people }));
    },
    isConnected: isOpen,
    close() {
      closed = true;
      clearTimeout(retryTimer);
      socket?.close();
    },
  };
}

/** How a person is known to the server and in shared state: never by their name. */
export function personToken(meeting, name) {
  return sha256(`${meeting}\n${name}`);
}

/** Hex SHA-256 of `text`. Used for room ids and people, so the server never sees names. */
export async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
