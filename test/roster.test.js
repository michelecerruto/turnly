import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isValidSightings } from '../src/room-state.js';
import { createNameCipher, createRoster } from '../src/roster.js';
import { personToken } from '../src/sync.js';

describe('createRoster', () => {
  it('keeps people for a minute after they were last seen', () => {
    const roster = createRoster();
    roster.see(['Ada', 'Bo'], 0);
    roster.see(['Bo'], 30_000);
    assert.deepEqual(roster.present(59_999), ['Ada', 'Bo']);
    assert.deepEqual(roster.present(60_000), ['Bo']);
  });
});

describe('createNameCipher', () => {
  const MEETING = 'abc-defg-hij';
  const sighting = async (name, meeting = MEETING) => ({
    person: await personToken(meeting, name),
    name: await (await createNameCipher(meeting)).encrypt(name),
  });

  it('reads a name from the same meeting', async () => {
    const cipher = await createNameCipher(MEETING);
    assert.equal(await cipher.readSighting(await sighting('Zoë 李')), 'Zoë 李');
  });

  it("rejects a name that doesn't match the person's token", async () => {
    const cipher = await createNameCipher(MEETING);
    const forged = { ...(await sighting('Ada')), person: await personToken(MEETING, 'Bo') };
    assert.equal(await cipher.readSighting(forged), null);
  });

  it('rejects a name from another meeting, and anything not encrypted', async () => {
    const cipher = await createNameCipher(MEETING);
    assert.equal(await cipher.readSighting(await sighting('Ada', 'xyz-defg-hij')), null);
    assert.equal(await cipher.readSighting({ person: await personToken(MEETING, 'Ada'), name: 'not base64!' }), null);
  });
});

describe('isValidSightings', () => {
  it('accepts tokens with encrypted names only', () => {
    const person = 'a'.repeat(64);
    assert.equal(isValidSightings({ type: 'seen', people: [{ person, name: 'AAAA' }] }), true);
    for (const people of [null, [null], [{ person: 'Ada', name: 'AAAA' }], [{ person, name: 'A'.repeat(1001) }]]) {
      assert.equal(isValidSightings({ type: 'seen', people }), false);
    }
  });
});
