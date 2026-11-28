/**
 * The speaking order. Ranking each person by a hash of `seed` + name gives a daily shuffle that
 * is identical on every attendee's machine and that joins or leaves never reorder. Rules pin
 * people first or last, or skip them; a manual order set today reorders everyone in between.
 *
 * @typedef {object} OrderRules
 * @property {string} seed changes per meeting and per day
 * @property {string | null} first name of who always speaks first
 * @property {string | null} last name of who always speaks last
 * @property {string[]} skip names of who never takes a turn
 * @property {string[] | null} manualOrder names in the order set by hand today
 */

/**
 * @template {{ id: string, name: string }} T
 * @param {T[]} participants one entry per participant
 * @param {OrderRules} rules
 * @returns {{ queue: T[], skipped: T[] }}
 */
export function speakingOrder(participants, { seed, first, last, skip, manualOrder }) {
  const skipped = participants.filter((participant) => skip.includes(participant.name));
  const shuffled = participants
    .filter((participant) => !skip.includes(participant.name))
    .sort((a, b) => rank(seed, a.name) - rank(seed, b.name) || a.id.localeCompare(b.id));
  const head = shuffled.filter((participant) => participant.name === first);
  const tail = shuffled.filter((participant) => participant.name === last);
  const middle = shuffled.filter((participant) => participant.name !== first && participant.name !== last);
  const ordered = manualOrder ? applyManualOrder(middle, manualOrder) : middle;
  return { queue: [...head, ...ordered, ...tail], skipped };
}

/**
 * Who speaks now: whoever was picked as speaking out of turn, otherwise the first person waiting.
 * Who speaks next: the first other person waiting.
 *
 * @template {{ name: string }} T
 * @param {T[]} queue
 * @param {{ isDone: (name: string) => boolean, speaking: string | null }} turn
 * @returns {{ current: T | undefined, upcoming: T | undefined }}
 */
export function whoseTurn(queue, { isDone, speaking }) {
  const waiting = queue.filter((participant) => !isDone(participant.name));
  const current = waiting.find((participant) => participant.name === speaking) ?? waiting[0];
  return { current, upcoming: waiting.find((participant) => participant !== current) };
}

/** Returns `names` with the entry at `index` swapped with its neighbour `delta` steps away. */
export function moveName(names, index, delta) {
  const target = index + delta;
  if (target < 0 || target >= names.length) return names;
  const moved = [...names];
  [moved[index], moved[target]] = [moved[target], moved[index]];
  return moved;
}

/**
 * Adds to `order` the entries only `previous` has, such as people who left for a moment, each
 * right after the entry it used to follow.
 */
export function mergeOrder(order, previous) {
  const merged = [...order];
  previous.forEach((entry, index) => {
    if (!merged.includes(entry)) merged.splice(merged.indexOf(previous[index - 1]) + 1, 0, entry);
  });
  return merged;
}

/**
 * `manualOrder` with everyone in `order` given a place. Marking someone done fixes the order this
 * way, so people who join later go after everyone already waiting. Returns `manualOrder` itself
 * when everyone already has a place.
 *
 * @param {string[]} order
 * @param {string[] | null} manualOrder
 */
export function withEveryonePlaced(order, manualOrder) {
  if (manualOrder && order.every((entry) => manualOrder.includes(entry))) return manualOrder;
  return mergeOrder(order, manualOrder ?? []);
}

/** People in `manualOrder` take its positions; late joiners never go before someone waiting. */
function applyManualOrder(shuffled, manualOrder) {
  const position = new Map(manualOrder.map((name, index) => [name, index]));
  const isPlaced = (participant) => position.has(participant.name);
  const placed = shuffled.filter(isPlaced).sort((a, b) => position.get(a.name) - position.get(b.name));
  return [...placed, ...shuffled.filter((participant) => !isPlaced(participant))];
}

/** 32-bit FNV-1a hash of `seed:name`. */
function rank(seed, name) {
  const text = `${seed}:${name}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  }
  return hash >>> 0;
}
