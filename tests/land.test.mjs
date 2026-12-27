import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { wfigsPerimeters, usdmMap, usdmDates, snotelSnow, parseSnodasDepth } from '../src/fetchers/land.js';

const fx = (n) => readFileSync(new URL(`fixtures/${n}`, import.meta.url), 'utf8');
const reply = (body, status = 200) => ({ ok: status < 300, status, headers: { get: () => null }, text: async () => body });

test('perimeters: saved sample, and an ArcGIS error body throws', async () => {
  const got = await wfigsPerimeters({ fetch: async () => reply(fx('wfigs-perimeters.json')), since: '2026-01-01' });
  assert.equal(got.length, 2);
  const m = got.find((x) => x.id === '2026-WYHDD-000478');
  assert.equal(m.name, 'Moonshine');
  assert.ok(m.acres > 7000 && m.geometry.coordinates.length);
  await assert.rejects(wfigsPerimeters({ fetch: async () => reply('{"error":{"code":400}}'), since: '2026-01-01' }), /WFIGS/);
  await assert.rejects(wfigsPerimeters({ fetch: async () => reply('busy', 503), since: '2026-01-01' }), /503/);
});

test('drought map: dates, newest posted map, and failure', async () => {
  assert.deepEqual(usdmDates(new Date('2026-12-27T12:00:00Z'), 2), ['2026-12-22', '2026-12-15']);
  assert.equal(usdmDates(new Date('2026-12-22T12:00:00Z'))[0], '2026-12-22');
  const f = async (u) => (u.includes('20261222') ? reply('no', 404) : reply(fx('usdm-map.json')));
  const m = await usdmMap({ fetch: f, now: new Date('2026-12-23T00:00:00Z') });
  assert.equal(m.date, '2026-12-15');
  assert.deepEqual(m.polygons.map((p) => p.dm), [0, 1, 2, 3, 4]);
  await assert.rejects(usdmMap({ fetch: async () => reply('down', 500) }), /500/);
});

test('SNOTEL: depth and water equivalent from the saved sample', async () => {
  const f = async (u) => reply(fx(u.includes('/stations?') ? 'awdb-stations.json' : 'awdb-snow.json'));
  const got = await snotelSnow({ fetch: f, now: new Date('2026-12-27T00:00:00Z') });
  const s = got.find((x) => x.triplet === '309:WY:SNTL');
  assert.ok(s.swe_in > 0 && s.depth_in > 0 && s.swe_median_in > 0);
  await assert.rejects(snotelSnow({ fetch: async () => reply('[]') }), /no stations/);
});

function tar(files) {
  return Buffer.concat([...files.flatMap(([name, data]) => {
    const h = Buffer.alloc(512);
    h.write(name);
    h.write(data.length.toString(8).padStart(11, '0'), 124);
    return [h, data, Buffer.alloc((512 - (data.length % 512)) % 512)];
  }), Buffer.alloc(1024)]);
}

test('SNODAS: grid header and values; a masked cell is null, not zero', () => {
  const header = ['Number of columns: 2', 'Number of rows: 1', 'Minimum x-axis coordinate: -110', 'Maximum y-axis coordinate: 45',
    'X-axis resolution: 0.5', 'No data value: -9999'].join('\n');
  const raw = Buffer.alloc(4);
  raw.writeInt16BE(254, 0);
  raw.writeInt16BE(-9999, 2);
  const g = parseSnodasDepth(tar([['us_ssmv11036x.txt.gz', gzipSync(header)], ['us_ssmv11036x.dat.gz', gzipSync(raw)]]));
  assert.equal(g.at(-109.9, 44.9), 254);
  assert.equal(g.at(-109.4, 44.9), null);
  assert.equal(g.at(0, 0), null);
  assert.throws(() => parseSnodasDepth(tar([])), /no snow depth/);
});
