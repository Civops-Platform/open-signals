// Licence records from the 2026-11-27 agency-terms review: each has the agency's own terms URL, a read date, and a licence that
// matches what the note says. A source is `unknown` until its terms are read; none of these is upgraded on a guess.
import test from 'node:test';
import assert from 'node:assert/strict';
import { source, SOURCES } from '../src/catalog.js';
import { LICENSES, servable } from '../src/contract.js';

const REVIEWED = ['ndow-data-hub', 'ndow-migration-corridors', 'ndow-big-game-status', 'usgs-padus', 'odfw-population-surveys'];

test('reviewed sources: licence from the closed list, an https terms URL, read on 2026-11-27, nothing fetched yet', () => {
  for (const id of REVIEWED) {
    const s = source(id);
    assert.ok(s, id);
    assert.ok(LICENSES.includes(s.license), id);
    assert.match(s.terms, /^https:\/\//, `${id} terms`);
    assert.match(s.license_note, /2026-11-27/, `${id} read date`);
    assert.equal(s.fetcher, null, `${id} has no fetcher`);
    assert.ok(s.attribution, `${id} attribution`);
  }
});

test('a licence is only upgraded where the note quotes the agency', () => {
  for (const id of REVIEWED) {
    const s = source(id);
    if (s.license === 'unknown') assert.match(s.license_note, /^Not served/, id);
    else assert.match(s.license_note, /\\"|"/, `${id} quotes its terms`), assert.equal(servable(s.license, {}), true);
  }
  assert.equal(source('ndow-data-hub').license, 'open');
  assert.match(source('ndow-data-hub').license_note, /public information and is available for download without restrictions/);
  assert.match(source('ndow-data-hub').license_note, /Black Bear/, 'the items the statement does not cover are named');
  assert.equal(source('usgs-padus').license, 'public_domain');
  assert.match(source('usgs-padus').license_note, /U\.S\. Public Domain/);
  assert.match(source('usgs-padus').license_note, /10\.5066\/P96WBCHS/);
  for (const id of ['ndow-migration-corridors', 'ndow-big-game-status', 'odfw-population-surveys']) assert.equal(source(id).license, 'unknown', id);
});

test('the NDOW corridor copy points at the USGS originals, which are served', () => {
  assert.equal(source('ndow-migration-corridors').superseded_by, 'usgs-ungulate-migrations');
  assert.equal(source('usgs-ungulate-migrations').license, 'open');
  assert.match(source('usgs-ungulate-migrations').coverage, /NV/);
});

test('every source id is unique', () => {
  const ids = SOURCES.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
});
