/**
 * Decorations drawn inside each participant's video tile or People-panel avatar. Living inside
 * Meet's own elements keeps Meet's popups and menus stacked above them, and keeps them visible
 * in fullscreen.
 */
import { attachStyledShadow } from './shadow.js';

// Intrinsic size keeps the icon small even if the stylesheet ever fails to load.
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>';
const TOGGLE_BUTTON = `<button class="toggle" type="button">${CHECK_ICON}</button>`;
const MARKUP = {
  tile: `
    <div class="overlay tile">
      <div class="veil"></div>
      ${TOGGLE_BUTTON}
      <span class="turn now">Now</span>
      <span class="turn next">Next</span>
    </div>`,
  row: `<div class="overlay row">${TOGGLE_BUTTON}</div>`,
};

/** @type {Map<Element, { host: HTMLElement, el: Element, button: HTMLButtonElement, name?: string }>} */
const overlays = new Map();

/**
 * Creates, updates and removes overlays so they match `participants` exactly.
 *
 * @param {import('./participants.js').Participant[]} participants
 * @param {object} state
 * @param {(name: string) => boolean} state.isDone
 * @param {string} [state.currentName] name of who is speaking now
 * @param {string} [state.upcomingName] name of who speaks after them
 * @param {(name: string) => void} state.onCheck someone's check was clicked, see `checkLabel`
 */
export function renderOverlays(participants, { isDone, currentName, upcomingName, onCheck }) {
  const mounted = new Set();
  for (const participant of participants) {
    mounted.add(participant.mount);
    const overlay = overlays.get(participant.mount) ?? createOverlay(participant, onCheck);
    updateOverlay(overlay, participant, {
      isDone: isDone(participant.name),
      isCurrent: participant.name === currentName,
      isUpcoming: participant.name === upcomingName,
    });
  }
  for (const [mount, overlay] of overlays) {
    if (mounted.has(mount)) continue;
    overlay.host.remove();
    overlays.delete(mount);
  }
}

/** Whether Meet removed an overlay, or the tile it was in, since the last render. */
export function hasLostOverlays() {
  return [...overlays].some(([mount, { host }]) => host.parentElement !== mount || !host.isConnected);
}

export function clearOverlays() {
  for (const overlay of overlays.values()) overlay.host.remove();
  overlays.clear();
}

function createOverlay({ kind, mount }, onCheck) {
  const host = document.createElement('turnly-overlay');
  host.style.cssText = 'position: absolute; inset: 0; pointer-events: none;';
  const root = attachStyledShadow(host, MARKUP[kind]);

  const overlay = { host, el: root.querySelector('.overlay'), button: root.querySelector('.toggle') };
  // Meet's tiles react to pointer events (focus, pin menu); keep our clicks to ourselves.
  for (const type of ['pointerdown', 'mousedown', 'click']) {
    overlay.button.addEventListener(type, (event) => event.stopPropagation());
  }
  overlay.button.addEventListener('click', () => onCheck(overlay.name));
  overlays.set(mount, overlay);
  return overlay;
}

function updateOverlay(overlay, { mount, name, hasVideo = false }, { isDone, isCurrent, isUpcoming }) {
  // Meet re-renders tiles and can drop foreign children; put the overlay back if so.
  if (overlay.host.parentElement !== mount) mount.append(overlay.host);
  overlay.name = name;
  overlay.el.classList.toggle('is-done', isDone);
  overlay.el.classList.toggle('is-current', isCurrent);
  overlay.el.classList.toggle('is-upcoming', isUpcoming);
  overlay.el.classList.toggle('has-video', hasVideo);
  const title = checkLabel(name, { isDone, isCurrent });
  if (overlay.button.title !== title) overlay.button.title = title;
  if (overlay.button.ariaPressed !== String(isDone)) overlay.button.ariaPressed = String(isDone);
}

/** What clicking a person's check does, see `clickPerson` in main.js. */
export function checkLabel(name, { isDone, isCurrent }) {
  if (isDone) return `Undo ${name}`;
  if (isCurrent) return `Mark ${name} as done`;
  return `Mark ${name} as speaking now`;
}
