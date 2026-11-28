#!/usr/bin/env node
/**
 * Weekly hub watcher: reads the hubs named in catalog/hub-watch.json, compares what they list with
 * the last run and with catalog/sources.json, and writes candidate catalogue rows for a person to
 * review. It never edits the catalogue and never reads a licence: every candidate row is
 * `license: "unknown"` with a note saying so, because a licence is only recorded after someone reads
 * the terms (CLAUDE.md).
 *
 *   node scripts/watch-hubs.mjs [--state DIR] [--out DIR] [--dry] [--date YYYY-MM-DD]
 *
 *   --state  where the last-seen snapshot lives (default $HUB_WATCH_STATE, else ~/.local/state/open-signals/hub-watch)
 *   --out    where candidates-<date>.json and .md go (default <state>/out)
 *   --dry    print the diff and write nothing
 *
 * Run it from a timer on the DGX (deploy/open-signals-hub-watch.timer), not on a laptop.
 * Exit 0 with candidates or without; 1 if every target failed; 2 on a bad argument.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { UA } from '../src/fetchers/http.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

export const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; } };
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

/** Hosts the catalogue already knows: every source's homepage, api and terms. */
export function knownHosts(sources) {
  const hosts = new Set();
  for (const s of sources) for (const k of ['homepage', 'api', 'terms']) { const h = hostOf(s[k]); if (h) hosts.add(h); }
  return hosts;
}

async function get(fetchFn, url, accept) {
  const res = await fetchFn(url, { headers: { 'User-Agent': UA, Accept: accept }, signal: AbortSignal.timeout(45000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} from ${hostOf(url)}: ${text.slice(0, 120)}`);
  return text;
}

/** [text](https://…) and bare <https://…> links in a markdown file → one item per host. */
export function markdownLinkItems(md, { ignore_hosts: ignore = [] } = {}) {
  const byHost = new Map();
  for (const m of md.matchAll(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)) {
    const url = m[2], host = hostOf(url);
    if (!host || ignore.some((h) => host === h || host.endsWith(`.${h}`))) continue;
    const it = byHost.get(host) ?? { key: host, name: host, links: [] };
    if (it.links.length < 3 && !it.links.some((l) => l.url === url)) it.links.push({ text: m[1].replace(/[*_`]/g, '').trim() || null, url });
    byHost.set(host, it);
  }
  return [...byHost.values()];
}

/** Sitemap <loc>s under a prefix → one item per first path segment. */
export function sitemapGroupItems(xml, { prefix }) {
  const groups = new Map();
  for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const loc = m[1].trim();
    if (!loc.startsWith(prefix)) continue;
    const seg = loc.slice(prefix.length).split('/')[0];
    if (!seg) continue;
    const g = groups.get(seg) ?? { key: seg, name: seg, links: [{ text: null, url: `${prefix}${seg}` }], pages: 0 };
    g.pages += 1;
    groups.set(seg, g);
  }
  return [...groups.values()];
}

/** MCP Registry search results → one item per server name. */
export function registryItems(responses) {
  const by = new Map();
  for (const body of responses) for (const e of body?.servers || []) {
    const s = e.server || e;
    if (!s?.name || by.has(s.name)) continue;
    const url = s.websiteUrl || s.repository?.url || null;
    by.set(s.name, { key: s.name, name: s.title || s.name, description: String(s.description || '').slice(0, 200), links: url ? [{ text: null, url }] : [] });
  }
  return [...by.values()];
}

async function readTarget(fetchFn, t) {
  if (t.kind === 'markdown-links') return markdownLinkItems(await get(fetchFn, t.url, 'text/plain'), t);
  if (t.kind === 'sitemap-groups') return sitemapGroupItems(await get(fetchFn, t.url, 'application/xml'), t);
  if (t.kind === 'mcp-registry') {
    const bodies = [];
    for (const q of t.search || []) bodies.push(JSON.parse(await get(fetchFn, `${t.url}?search=${encodeURIComponent(q)}&limit=100`, 'application/json')));
    return registryItems(bodies);
  }
  throw new Error(`unknown target kind ${t.kind}`);
}

/**
 * The diff. Pure given its inputs, so it is testable. A candidate is an item the hub lists now that
 * the last snapshot did not hold and, for link hubs, whose host the catalogue does not already know.
 */
export function diffHubs({ results, snapshot, known, date }) {
  const next = JSON.parse(JSON.stringify(snapshot || {}));
  const candidates = [];
  for (const { target, items, error } of results) {
    if (error) continue;
    const seen = (next[target.hub] ??= {});
    for (const it of items) {
      if (seen[it.key]) continue;
      seen[it.key] = date;
      if (target.kind === 'markdown-links' && known.has(it.key)) continue;
      const url = it.links[0]?.url ?? null;
      candidates.push({
        id: slug(target.kind === 'markdown-links' ? it.key : `${target.hub}-${it.key}`),
        name: it.name, homepage: url, topics: [], coverage: null,
        license: 'unknown',
        license_note: `Candidate from ${target.hub} on ${date}; terms not read. Not served until someone reads the agency's own terms page.`,
        fetcher: null, found_via: [target.hub],
        evidence: { kind: target.kind, links: it.links, ...(it.description ? { description: it.description } : {}), ...(it.pages ? { pages: it.pages } : {}) },
      });
    }
  }
  return { candidates, snapshot: next };
}

export function report({ candidates, date, errors, first }) {
  const lines = [`# Hub watch ${date}`, '', `${candidates.length} candidate rows${first ? ' (first run: this is everything the hubs list that the catalogue does not already know)' : ''}. Licence is unknown on every one: read the terms before recording any.`, ''];
  for (const e of errors) lines.push(`- target failed: ${e}`);
  if (errors.length) lines.push('');
  const by = {};
  for (const c of candidates) (by[c.found_via[0]] ??= []).push(c);
  for (const [hub, rows] of Object.entries(by)) {
    lines.push(`## ${hub} (${rows.length})`, '');
    for (const r of rows) lines.push(`- ${r.name}${r.homepage ? ` <${r.homepage}>` : ''}${r.evidence.description ? `: ${r.evidence.description}` : ''}${r.evidence.pages ? ` (${r.evidence.pages} pages)` : ''}`);
    lines.push('');
  }
  return lines.join('\n');
}

export async function run({ fetch: fetchFn = fetch, state, out, dry = false, date = new Date().toISOString().slice(0, 10), config = readJson(path.join(ROOT, 'catalog/hub-watch.json')), sources = readJson(path.join(ROOT, 'catalog/sources.json')).sources } = {}) {
  const snapPath = path.join(state, 'snapshot.json');
  const hadSnapshot = fs.existsSync(snapPath);
  const snapshot = hadSnapshot ? readJson(snapPath) : {};
  const results = [];
  for (const target of config.targets) {
    try { results.push({ target, items: await readTarget(fetchFn, target) }); } catch (e) { results.push({ target, error: e.message }); }
  }
  const errors = results.filter((r) => r.error).map((r) => `${r.target.hub}: ${r.error}`);
  const { candidates, snapshot: next } = diffHubs({ results, snapshot, known: knownHosts(sources), date });
  const md = report({ candidates, date, errors, first: !hadSnapshot });
  if (!dry) {
    fs.mkdirSync(out, { recursive: true });
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(out, `candidates-${date}.json`), `${JSON.stringify({ date, candidates }, null, 2)}\n`);
    fs.writeFileSync(path.join(out, `candidates-${date}.md`), `${md}\n`);
    fs.writeFileSync(snapPath, `${JSON.stringify(next, null, 1)}\n`);
  }
  return { candidates, errors, md, allFailed: results.every((r) => r.error) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = process.argv.slice(2);
  const opt = (n) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
  const bad = a.filter((x, i) => x.startsWith('--') && !['--state', '--out', '--dry', '--date'].includes(x));
  if (bad.length) { console.error(`unknown option ${bad[0]}`); process.exit(2); }
  const state = opt('--state') || process.env.HUB_WATCH_STATE || path.join(os.homedir(), '.local/state/open-signals/hub-watch');
  const r = await run({ state, out: opt('--out') || path.join(state, 'out'), dry: a.includes('--dry'), ...(opt('--date') ? { date: opt('--date') } : {}) });
  console.log(r.md);
  process.exit(r.allFailed ? 1 : 0);
}
