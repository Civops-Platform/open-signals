// The hub watcher's diff: link extraction, host matching against the catalogue, first run vs second, failures. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, diffHubs, knownHosts, markdownLinkItems, sitemapGroupItems, registryItems, hostOf } from '../scripts/watch-hubs.mjs';
import { res, stubFetch } from './helpers.mjs';

const MD = `# Sources
- [USGS](https://www.usgs.gov/information-policies/copyrights) and [again](https://www.usgs.gov/other)
- [Kartverket](https://www.kartverket.no/api-og-data/vilkar-for-bruk) and [lib](https://github.com/x/y) and [CC](https://creativecommons.org/licenses/by/4.0/)
- [SEPTA](https://www3.septa.org/developer/)
`;
const SITEMAP = `<urlset><url><loc>https://wm.test/docs/about</loc></url><url><loc>https://wm.test/docs/api-reference/climateservice/a</loc></url><url><loc>https://wm.test/docs/api-reference/climateservice/b</loc></url><url><loc>https://wm.test/docs/api-reference/cyberservice/c</loc></url></urlset>`;
const REG = (names) => ({ servers: names.map((n) => ({ server: { name: n, title: n.toUpperCase(), description: 'x', websiteUrl: `https://${n.split('/')[0]}.example/` } })) });
const CONFIG = { targets: [
  { hub: 'gods-eye-view', kind: 'markdown-links', url: 'https://raw.test/DATA_SOURCES.md', ignore_hosts: ['github.com', 'creativecommons.org'] },
  { hub: 'world-monitor', kind: 'sitemap-groups', url: 'https://wm.test/docs/sitemap.xml', prefix: 'https://wm.test/docs/api-reference/' },
  { hub: 'mcp-registry', kind: 'mcp-registry', url: 'https://registry.test/v0/servers', search: ['location', 'weather'] },
] };
const SOURCES = [{ id: 'usgs', homepage: 'https://www.usgs.gov', api: null, terms: null }];
const fetcher = (reg) => stubFetch([[/raw\.test/, res(200, MD)], [/wm\.test/, res(200, SITEMAP)], [/registry\.test.*search=location/, res(200, REG(reg))], [/registry\.test.*search=weather/, res(200, REG(['b/w']))]]);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hubwatch-'));

test('link extraction: one item per host, ignored hosts dropped, at most three links each', () => {
  const items = markdownLinkItems(MD, { ignore_hosts: ['github.com', 'creativecommons.org'] });
  assert.deepEqual(items.map((i) => i.key).sort(), ['kartverket.no', 'usgs.gov', 'www3.septa.org']);
  assert.equal(items.find((i) => i.key === 'usgs.gov').links.length, 2);
  assert.equal(hostOf('https://WWW.Example.com/x'), 'example.com');
});

test('sitemap groups and registry servers', () => {
  assert.deepEqual(sitemapGroupItems(SITEMAP, { prefix: 'https://wm.test/docs/api-reference/' }).map((g) => [g.key, g.pages]), [['climateservice', 2], ['cyberservice', 1]]);
  assert.deepEqual(registryItems([REG(['a/x', 'b/y']), REG(['a/x'])]).map((s) => s.key), ['a/x', 'b/y']);
});

test('first run: candidates are everything the catalogue does not know, every one licence unknown, none served', async () => {
  const dir = tmp();
  const r = await run({ fetch: fetcher(['a/x']), state: dir, out: path.join(dir, 'out'), date: '2026-11-27', config: CONFIG, sources: SOURCES });
  const ids = r.candidates.map((c) => c.id).sort();
  assert.ok(!ids.includes('usgs-gov'), 'usgs.gov is already catalogued');
  assert.deepEqual(ids, ['a-x'.replace('a-x', 'mcp-registry-a-x'), 'kartverket-no', 'world-monitor-climateservice', 'world-monitor-cyberservice', 'www3-septa-org', 'mcp-registry-b-w'].sort());
  for (const c of r.candidates) { assert.equal(c.license, 'unknown'); assert.match(c.license_note, /terms not read/); assert.equal(c.fetcher, null); }
  assert.match(r.md, /first run/);
  const written = JSON.parse(fs.readFileSync(path.join(dir, 'out/candidates-2026-11-27.json'), 'utf8'));
  assert.equal(written.candidates.length, 6);
  assert.ok(fs.existsSync(path.join(dir, 'snapshot.json')));
});

test('second run: only what is new since the snapshot; --dry writes nothing', async () => {
  const dir = tmp();
  await run({ fetch: fetcher(['a/x']), state: dir, out: path.join(dir, 'out'), date: '2026-11-20', config: CONFIG, sources: SOURCES });
  const dry = await run({ fetch: fetcher(['a/x', 'c/z']), state: dir, out: path.join(dir, 'out'), date: '2026-11-27', dry: true, config: CONFIG, sources: SOURCES });
  assert.deepEqual(dry.candidates.map((c) => c.id), ['mcp-registry-c-z']);
  assert.ok(!fs.existsSync(path.join(dir, 'out/candidates-2026-11-27.json')));
  const again = await run({ fetch: fetcher(['a/x', 'c/z']), state: dir, out: path.join(dir, 'out'), date: '2026-11-27', config: CONFIG, sources: SOURCES });
  assert.deepEqual(again.candidates.map((c) => c.id), ['mcp-registry-c-z'], 'the dry run did not consume it');
  const third = await run({ fetch: fetcher(['a/x', 'c/z']), state: dir, out: path.join(dir, 'out'), date: '2026-12-04', config: CONFIG, sources: SOURCES });
  assert.deepEqual(third.candidates, []);
});

test('a failing hub is reported and its snapshot left alone; all failing is flagged', async () => {
  const dir = tmp();
  const f = stubFetch([[/raw\.test/, res(500, 'down')], [/wm\.test/, res(200, SITEMAP)], [/registry\.test/, res(200, REG([]))]]);
  const r = await run({ fetch: f, state: dir, out: dir, date: '2026-11-27', config: CONFIG, sources: SOURCES });
  assert.match(r.errors[0], /gods-eye-view: 500/);
  assert.equal(r.allFailed, false);
  assert.ok(!('gods-eye-view' in JSON.parse(fs.readFileSync(path.join(dir, 'snapshot.json'), 'utf8'))));
  const all = await run({ fetch: stubFetch([[/./, res(503, 'x')]]), state: tmp(), out: tmp(), date: '2026-11-27', config: CONFIG, sources: SOURCES });
  assert.equal(all.allFailed, true);
});

test('knownHosts reads homepage, api and terms; the real config targets only hubs that exist in hubs.json', () => {
  assert.deepEqual([...knownHosts([{ homepage: 'https://a.com', api: 'https://api.b.org/v1', terms: 'https://www.c.net/t' }])].sort(), ['a.com', 'api.b.org', 'c.net']);
  const cfg = JSON.parse(fs.readFileSync(new URL('../catalog/hub-watch.json', import.meta.url), 'utf8'));
  const hubs = JSON.parse(fs.readFileSync(new URL('../catalog/hubs.json', import.meta.url), 'utf8')).hubs.map((h) => h.id);
  for (const t of cfg.targets) assert.ok(hubs.includes(t.hub), t.hub);
  assert.ok(diffHubs({ results: [], snapshot: {}, known: new Set(), date: 'd' }).candidates.length === 0);
});
