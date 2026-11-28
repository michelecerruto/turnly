/**
 * Who is in the meeting. Each browser only sees the people Meet has rendered for it, so attendees
 * tell each other who they see. The server relays these sightings without keeping them, and names
 * are encrypted with a key derived from the meeting code, which the server never receives.
 *
 * @typedef {{ person: string, name: string }} Sighting a person's token and encrypted name
 */
import { personToken } from './sync.js';

/** How long someone nobody sees any more stays in the queue. */
const PRESENCE_MS = 60_000;
const IV_BYTES = 12;

export function createRoster() {
  /** @type {Map<string, number>} display name → when last seen */
  const lastSeen = new Map();
  return {
    /** @param {string[]} names */
    see(names, now) {
      for (const name of names) lastSeen.set(name, now);
    },
    /** @returns {string[]} */
    present(now) {
      return [...lastSeen].filter(([, seenAt]) => now - seenAt < PRESENCE_MS).map(([name]) => name);
    },
  };
}

/** @param {string} meeting meeting code */
export async function createNameCipher(meeting) {
  const secret = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`names\n${meeting}`));
  const key = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return {
    /** @returns {Promise<string>} */
    async encrypt(name) {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(name));
      return btoa(String.fromCharCode(...iv, ...new Uint8Array(data)));
    },
    /**
     * The sighting's name, or null unless it was encrypted for this meeting and matches the
     * person's token, so a sighting can't attach someone else's marks to a name.
     *
     * @param {Sighting} sighting
     * @returns {Promise<string | null>}
     */
    async readSighting({ person, name: encrypted }) {
      const name = await decrypt(key, encrypted);
      if (name === null || (await personToken(meeting, name)) !== person) return null;
      return name;
    },
  };
}

async function decrypt(key, text) {
  try {
    const bytes = Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
    const iv = bytes.slice(0, IV_BYTES);
    const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, bytes.slice(IV_BYTES));
    return new TextDecoder().decode(data);
  } catch {
    return null;
  }
}
