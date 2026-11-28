import * as meeting from './meeting.js';
import { moveName, speakingOrder, whoseTurn } from './order.js';
import { clearOverlays, hasLostOverlays, renderOverlays } from './overlays.js';
import { hidePanel, mountPanel, renderPanel, showNotice } from './panel.js';
import { containsParticipant, scanParticipants, uniqueBy } from './participants.js';
import { loadStyles } from './shadow.js';

/** Stops Turnly and Meet from undoing each other forever within one frame. */
const MAX_REPAIRS_PER_FRAME = 5;

const repairObserver = new MutationObserver(repairBeforePaint);
let repairsThisFrame = 0;
/** The latest queue, read by the click and keyboard handlers. */
let queue = [];
/** Who is speaking now, see `whoseTurn`. */
let current;

await loadStyles();
mountPanel({
  onDone: markCurrentDone,
  onReset: meeting.reset,
  onCheck: clickPerson,
  onMove: (index, delta) => meeting.setManualOrder(moveName(names(queue), index, delta)),
  onToggleFirst: meeting.toggleFirst,
  onToggleLast: meeting.toggleLast,
  onToggleSkip: meeting.toggleSkip,
});
chrome.runtime.onMessage.addListener(answerPopup);
addEventListener('keydown', handleShortcut, true);
repairObserver.observe(document.body, { childList: true, subtree: true });
requestAnimationFrame(tick);

/**
 * Re-reads Meet's DOM every frame, so the UI follows resizes, layout changes, fullscreen,
 * joins and leaves without depending on Meet's internal events.
 */
function tick() {
  // After the extension is updated or removed, this script keeps running but can't save.
  if (!chrome.runtime?.id) {
    repairObserver.disconnect();
    clearOverlays();
    if (meeting.isEnabled()) showNotice('Turnly was updated. Reload the page to continue.');
    return;
  }
  requestAnimationFrame(tick);
  repairsThisFrame = 0;

  meeting.syncMeeting(location.pathname);
  if (!meeting.isEnabled()) {
    clearOverlays();
    hidePanel();
    return;
  }
  render();
}

/**
 * Meet re-renders tiles when the active speaker changes, which drops the overlays. Waiting for the
 * next frame would paint one without them; mutation callbacks still run before the paint.
 */
function repairBeforePaint(records) {
  if (repairsThisFrame >= MAX_REPAIRS_PER_FRAME || !chrome.runtime?.id || !meeting.isEnabled()) return;
  if (!hasLostOverlays() && !records.some(addsParticipant)) return;
  repairsThisFrame += 1;
  render();
}

function addsParticipant(record) {
  return [...record.addedNodes].some(containsParticipant);
}

function render() {
  const { tiles, rows } = scanParticipants();
  const everyone = [...tiles, ...rows];
  // Turnly tells people apart by display name, so people sharing one are a single queue entry.
  const participants = uniqueBy(uniqueBy(everyone, 'id'), 'name');
  const visibleNames = names(participants);
  if (!meeting.prepare(visibleNames)) return;

  const elsewhere = meeting
    .updatePresence(visibleNames)
    .filter((name) => !visibleNames.includes(name))
    .map((name) => ({ id: `elsewhere:${name}`, name }));

  const order = speakingOrder([...participants, ...elsewhere], { seed: meeting.seed(), ...meeting.orderRules() });
  queue = order.queue;
  const turn = whoseTurn(queue, { isDone: meeting.isDone, speaking: meeting.speaking() });
  current = turn.current;
  const { upcoming } = turn;
  const skippedIds = new Set(order.skipped.map((participant) => participant.id));

  renderOverlays(
    everyone.filter((participant) => !skippedIds.has(participant.id)),
    { isDone: meeting.isDone, currentName: current?.name, upcomingName: upcoming?.name, onCheck: clickPerson },
  );
  renderPanel({
    tiles,
    queue,
    skipped: order.skipped,
    current,
    upcoming,
    isDone: meeting.isDone,
    rules: meeting.orderRules(),
    synced: meeting.isSynced(),
  });
}

function markCurrentDone() {
  if (current) markDone(current.name);
}

function markDone(name) {
  meeting.fixOrder(names(queue));
  meeting.toggle(name);
}

/**
 * A check on someone done unmarks them, on the current speaker marks them done, and on anyone
 * else makes them the current speaker.
 */
function clickPerson(name) {
  if (meeting.isDone(name)) meeting.toggle(name);
  else if (name === current?.name) markDone(name);
  else meeting.setSpeaking(name);
}

/** Alt+Shift+N marks the current speaker as done, unless the user is typing. */
function handleShortcut(event) {
  if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
  if (event.code !== 'KeyN' || !meeting.isEnabled()) return;
  const target = event.composedPath()[0];
  if (target.isContentEditable || target.closest?.('input, textarea, select')) return;
  event.preventDefault();
  markCurrentDone();
}

/** The toolbar popup asks for the meeting's state, and may switch Turnly on or off. */
function answerPopup(message, _sender, sendResponse) {
  if (message.type !== 'turnly:meeting') return;
  if (typeof message.enabled === 'boolean') meeting.setEnabled(message.enabled);
  sendResponse({ code: meeting.meetingCode(), enabled: meeting.isEnabled(), synced: meeting.isSynced() });
}

function names(participants) {
  return participants.map((participant) => participant.name);
}
