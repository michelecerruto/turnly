/**
 * State of the current meeting, the single place that reads and writes it.
 *
 * - The room state (done marks and manual order for today, first/last/skip rules) is shared with
 *   every attendee through the sync server, and cached in `chrome.storage.local` so Turnly keeps
 *   working offline. People are identified by display name, the one thing every attendee sees
 *   the same, hashed with the meeting code so the server never sees a name. Who is present is
 *   shared too, with encrypted names, and kept only in memory.
 * - Whether Turnly shows in a meeting is a personal choice, kept in `chrome.storage.sync`. Nothing
 *   is sent in meetings where it is off.
 */
import { mergeOrder, withEveryonePlaced } from './order.js';
import { applyChange, emptyState } from './room-state.js';
import { createNameCipher, createRoster } from './roster.js';
import { connectRoom, personToken, sha256 } from './sync.js';

const ROOM_PREFIX = 'room:';
const SETTINGS_PREFIX = 'meeting:';
const LEGACY_PREFIX = 'turnly:';
const SHARE_EVERY_MS = 10_000;
/** Meet animates tiles in and out, so changes in who is visible come in bursts. */
const SHARE_CHANGE_AFTER_MS = 1000;
const MEETING_CODE = /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\b/;

let meetingPath = null;
let code = null;
let day = null;
let loaded = false;
let enabled = false;
/** @type {import('./room-state.js').RoomState} */
let state = emptyState('');
/** @type {ReturnType<typeof connectRoom> | null} */
let room = null;
let roomId = null;
/** @type {Map<string, string>} display name → token */
let tokens = new Map();
/** @type {Map<string, string>} token → display name */
let names = new Map();
/** Names whose token is still being computed. */
let hashing = new Set();
let roster = createRoster();
/** @type {Promise<Awaited<ReturnType<typeof createNameCipher>>> | null} */
let cipher = null;
/** @type {Map<string, Promise<string>>} display name → encrypted name */
let encryptedNames = new Map();
let lastShared = { at: 0, names: '' };

/** Switches to the meeting at `pathname`. Cheap no-op while the path is unchanged. */
export function syncMeeting(pathname) {
  if (pathname === meetingPath) return;
  meetingPath = pathname;
  room?.close();
  room = null;
  roomId = null;
  code = pathname.match(MEETING_CODE)?.[1] ?? null;
  day = today();
  loaded = false;
  enabled = false;
  state = emptyState(day);
  tokens = new Map();
  names = new Map();
  hashing = new Set();
  roster = createRoster();
  cipher = code ? createNameCipher(code) : null;
  encryptedNames = new Map();
  lastShared = { at: 0, names: '' };
  if (code) load(code);
}

export function meetingCode() {
  return code;
}

/** False until the meeting's state has loaded, so nothing flashes in meetings where it's off. */
export function isEnabled() {
  return loaded && enabled;
}

export function setEnabled(value) {
  enabled = value;
  chrome.storage.sync.set({ [`${SETTINGS_PREFIX}${code}`]: { enabled } });
  updateConnection();
}

export function isSynced() {
  return room?.isConnected() ?? false;
}

/** Seed for the shuffle: the same for every attendee of this meeting today, and as in 1.0. */
export function seed() {
  return `${LEGACY_PREFIX}${code}:${day}`;
}

/**
 * Starts hashing names not seen yet. Returns whether every name is ready, since marks and
 * rules can only be matched to people whose token is known.
 *
 * @param {string[]} displayNames
 */
export function prepare(displayNames) {
  let ready = true;
  for (const name of displayNames) {
    if (tokens.has(name)) continue;
    ready = false;
    if (hashing.has(name)) continue;
    hashing.add(name);
    const meeting = code;
    personToken(meeting, name).then((token) => {
      if (code !== meeting) return;
      hashing.delete(name);
      tokens.set(name, token);
      names.set(token, name);
    });
  }
  return ready;
}

/**
 * Records and shares who this browser sees, and returns everyone present, including people only
 * other attendees see. Call it once `prepare` is ready.
 *
 * @param {string[]} visibleNames
 */
export function updatePresence(visibleNames) {
  const now = Date.now();
  roster.see(visibleNames, now);
  shareSightings(visibleNames, now);
  return roster.present(now);
}

async function shareSightings(visibleNames, now) {
  if (!isSynced() || visibleNames.length === 0) return;
  const joined = [...visibleNames].sort().join('\n');
  const wait = joined === lastShared.names ? SHARE_EVERY_MS : SHARE_CHANGE_AFTER_MS;
  if (now - lastShared.at < wait) return;
  lastShared = { at: now, names: joined };
  const sharedRoom = room;
  const people = await Promise.all(
    visibleNames.map(async (name) => ({ person: tokens.get(name), name: await encryptName(name) })),
  );
  if (room === sharedRoom) sharedRoom.sendSeen(people);
}

function encryptName(name) {
  if (!encryptedNames.has(name)) {
    encryptedNames.set(name, cipher.then((ready) => ready.encrypt(name)));
  }
  return encryptedNames.get(name);
}

async function receiveSightings(people) {
  const meeting = code;
  const seen = await Promise.all(people.map((sighting) => sightedName(meeting, sighting)));
  if (code === meeting) roster.see(seen.filter(Boolean), Date.now());
}

async function sightedName(meeting, sighting) {
  const { person } = sighting;
  if (names.has(person)) return names.get(person);
  const name = await (await cipher).readSighting(sighting);
  if (name === null || code !== meeting) return null;
  tokens.set(name, person);
  names.set(person, name);
  return name;
}

/** @returns {Omit<import('./order.js').OrderRules, 'seed'>} rules in display names */
export function orderRules() {
  const { rules, manualOrder } = state;
  return {
    first: names.get(rules.first) ?? null,
    last: names.get(rules.last) ?? null,
    skip: knownNames(rules.skip),
    manualOrder: manualOrder && knownNames(manualOrder),
  };
}

export function isDone(name) {
  return state.done.includes(tokens.get(name));
}

/** @returns {string | null} who was picked as speaking out of turn */
export function speaking() {
  return names.get(state.speaking) ?? null;
}

export function toggle(name) {
  change({ type: 'mark', day, person: tokens.get(name), done: !isDone(name) });
}

export function setSpeaking(name) {
  change({ type: 'setSpeaking', day, person: tokens.get(name) });
}

export function reset() {
  change({ type: 'setDone', day, people: [] });
}

/** @param {string[]} order everyone in the queue, in the order chosen for today */
export function setManualOrder(order) {
  const people = order.map((name) => tokens.get(name));
  change({ type: 'setOrder', day, order: mergeOrder(people, state.manualOrder ?? []) });
}

/** @param {string[]} order everyone in the queue, see `withEveryonePlaced` */
export function fixOrder(order) {
  const fixed = withEveryonePlaced(order.map((name) => tokens.get(name)), state.manualOrder);
  if (fixed !== state.manualOrder) change({ type: 'setOrder', day, order: fixed });
}

export function toggleFirst(name) {
  const person = tokens.get(name);
  const { first, last, skip } = state.rules;
  setRules({ first: first === person ? null : person, last: last === person ? null : last, skip });
}

export function toggleLast(name) {
  const person = tokens.get(name);
  const { first, last, skip } = state.rules;
  setRules({ first: first === person ? null : first, last: last === person ? null : person, skip });
}

export function toggleSkip(name) {
  const person = tokens.get(name);
  const { skip } = state.rules;
  setRules({
    ...state.rules,
    skip: skip.includes(person) ? skip.filter((skipped) => skipped !== person) : [...skip, person],
  });
}

function setRules(rules) {
  change({ type: 'setRules', rules });
}

/** @param {import('./room-state.js').Change} roomChange */
function change(roomChange) {
  state = applyChange(state, roomChange);
  saveRoom();
  room?.send(roomChange);
}

function knownNames(people) {
  return people.map((person) => names.get(person)).filter(Boolean);
}

function today() {
  return new Date().toLocaleDateString('en-CA');
}

async function load(meeting) {
  const roomKey = `${ROOM_PREFIX}${meeting}`;
  const settingsKey = `${SETTINGS_PREFIX}${meeting}`;
  const legacyKey = `${LEGACY_PREFIX}${meeting}:${day}`;
  const [local, synced, id] = await Promise.all([
    chrome.storage.local.get([roomKey, legacyKey]),
    chrome.storage.sync.get(settingsKey),
    sha256(`room\n${meeting}`),
  ]);
  if (code !== meeting) return;

  state = applyChange(local[roomKey] ?? emptyState(day), { type: 'hello', day });
  const legacyMarks = await legacyDone(meeting, local[legacyKey]);
  if (code !== meeting) return;
  if (legacyMarks.length > 0) state = applyChange(state, { type: 'setDone', day, people: legacyMarks });

  roomId = id;
  // Meetings that already used Turnly 1.0 today stay on.
  enabled = synced[settingsKey]?.enabled ?? legacyMarks.length > 0;
  loaded = true;
  updateConnection();
  removeLegacyMarks(legacyKey);
}

/** Turnly 1.0 saved today's marks as participant id → display name. */
async function legacyDone(meeting, marks) {
  const legacyNames = Object.values(marks ?? {});
  return Promise.all(legacyNames.map((name) => personToken(meeting, name)));
}

/** Keeps other meetings' 1.0 marks from today, so they can still be carried over there. */
async function removeLegacyMarks(migratedKey) {
  const all = await chrome.storage.local.get(null);
  const legacy = Object.keys(all).filter(
    (key) => key === migratedKey || (key.startsWith(LEGACY_PREFIX) && !key.endsWith(`:${day}`)),
  );
  if (legacy.length > 0) await chrome.storage.local.remove(legacy);
}

function updateConnection() {
  const shouldConnect = loaded && enabled && roomId !== null;
  if (shouldConnect && !room) {
    room = connectRoom(roomId, {
      hello: () => ({ type: 'hello', day, state }),
      onState: receiveState,
      onSeen: receiveSightings,
      onShareSeen: () => {
        lastShared.at = 0;
      },
    });
  }
  if (!shouldConnect && room) {
    room.close();
    room = null;
  }
}

function receiveState(roomState) {
  if (roomState.day < day) return;
  state = roomState;
  saveRoom();
}

function saveRoom() {
  if (!code) return;
  chrome.storage.local.set({ [`${ROOM_PREFIX}${code}`]: state });
}
