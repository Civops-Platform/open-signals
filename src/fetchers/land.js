/**
 * Land conditions with their shapes and grids, for consumers that match them to areas of their own.
 * The point readings (incidents, SNOTEL, county drought) are in us-water-hazards.js; these return
 * what those leave out. All keyless. Every function throws when the source cannot be read: an empty
 * list is only ever the source saying "none".
 *
 *   wfigsPerimeters  wildland fire perimeters, NIFC WFIGS Interagency Fire Perimeters. US government
 *                    work; the item carries a no-warranty, no-liability disclaimer and no use
 *                    restriction (read 2026-12-27, arcgis.com item 5e72b1699bf74eefb3f3aff6f4ba5511).
 *                    Not every fire has a mapped perimeter.
 *   usdmMap          the weekly US Drought Monitor map as polygons (D0-D4). Reuse with the credit
 *                    wording at droughtmonitor.unl.edu/About/Permission.aspx (read 2026-10-10).
 *   snotelSnow       snow water equivalent and snow depth at every active SNOTEL station (USDA NRCS
 *                    AWDB). US government work; data are provisional.
 *   snodasDepth      the daily modelled snow depth grid over the contiguous US, about 1 km (NOAA
 *                    NOHRSC SNODAS, distributed by NSIDC, data set G02158). Free; citation required:
 *                    National Operational Hydrologic Remote Sensing Center (2004), SNODAS Data
 *                    Products at NSIDC, Version 1, doi:10.7265/N5TB14TC (read 2026-12-27). A model
 *                    that assimilates observations, not a measurement. No Alaska or Hawaii.
 */

import { gunzipSync } from 'node:zlib';
import { getJson, UA } from './http.js';

const PERIMETERS = 'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters/FeatureServer/0';
const PERIMETER_FIELDS = ['attr_UniqueFireIdentifier', 'attr_IncidentName', 'attr_IncidentTypeCategory', 'poly_GISAcres', 'attr_IncidentSize',
  'attr_PercentContained', 'attr_FireDiscoveryDateTime', 'attr_FireOutDateTime', 'attr_ModifiedOnDateTime_dt', 'attr_POOState'];

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const day = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null);

/** Perimeters of fires discovered on or after `since` (YYYY-MM-DD), out or still burning. */
export async function wfigsPerimeters({ fetch: f = fetch, since, offsetDeg = 0.001, pageSize = 500 }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since || '')) throw new Error('since must be YYYY-MM-DD');
  const out = [];
  for (let offset = 0, page = 0; ; page++) {
    if (page >= 100) throw new Error('WFIGS perimeters: more than 100 pages');
    const qs = new URLSearchParams({ f: 'geojson', where: `attr_FireDiscoveryDateTime >= TIMESTAMP '${since} 00:00:00'`, outFields: PERIMETER_FIELDS.join(','),
      outSR: '4326', maxAllowableOffset: String(offsetDeg), geometryPrecision: '4', orderByFields: 'OBJECTID', resultOffset: String(offset), resultRecordCount: String(pageSize) });
    const d = await getJson(f, `${PERIMETERS}/query?${qs}`, {}, 120000);
    if (d.error || !Array.isArray(d.features)) throw new Error(`WFIGS perimeters: ${JSON.stringify(d.error || d).slice(0, 200)}`);
    for (const ft of d.features) {
      const a = ft.properties || {};
      if (!a.attr_UniqueFireIdentifier || !ft.geometry) continue;
      out.push({
        id: a.attr_UniqueFireIdentifier, name: String(a.attr_IncidentName || 'Unnamed').trim(), type: a.attr_IncidentTypeCategory || null,
        acres: num(a.poly_GISAcres) ?? num(a.attr_IncidentSize), contained_pct: num(a.attr_PercentContained),
        discovered: day(a.attr_FireDiscoveryDateTime), out_on: day(a.attr_FireOutDateTime), updated: day(a.attr_ModifiedOnDateTime_dt),
        state: String(a.attr_POOState || '').replace(/^US-/, '') || null, geometry: ft.geometry,
      });
    }
    offset += d.features.length;
    if (!d.features.length || !(d.exceededTransferLimit || d.properties?.exceededTransferLimit)) return out;
  }
}

/** The Tuesdays on or before `now`, newest first. A map is dated on its Tuesday and posted that Thursday. */
export function usdmDates(now = new Date(), n = 3) {
  const t = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 5) % 7));
  return Array.from({ length: n }, (_, i) => new Date(t.getTime() - i * 7 * 86400e3).toISOString().slice(0, 10));
}

/** The drought map dated `date` (a Tuesday), or with no date the newest one posted. */
export async function usdmMap({ fetch: f = fetch, date, now = new Date() } = {}) {
  let last;
  for (const d of date ? [date] : usdmDates(now)) {
    try {
      const fc = await getJson(f, `https://droughtmonitor.unl.edu/data/json/usdm_${d.replace(/-/g, '')}.json`, {}, 120000);
      const polygons = (fc.features || []).map((x) => ({ dm: num(x.properties?.DM), geometry: x.geometry })).filter((x) => x.dm != null && x.geometry);
      if (!polygons.length) throw new Error(`USDM map ${d} has no polygons`);
      return { date: d, polygons };
    } catch (e) {
      last = e;
      if (e.status !== 404) throw e;
    }
  }
  throw last;
}

const AWDB = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1';

/** One row per SNOTEL station with a reading in the three days up to `now`. */
export async function snotelSnow({ fetch: f = fetch, now = new Date() } = {}) {
  const iso = (d) => d.toISOString().slice(0, 10);
  const range = `beginDate=${iso(new Date(now.getTime() - 3 * 86400e3))}&endDate=${iso(now)}`;
  const q = (el) => getJson(f, `${AWDB}/data?stationTriplets=*:*:SNTL&elements=${el}&duration=DAILY&${range}&centralTendencyType=MEDIAN&periodRef=END`, {}, 180000);
  // One element per request: AWDB refuses more than 1,000 station elements at once.
  const [stations, wteq, snwd] = await Promise.all([
    getJson(f, `${AWDB}/stations?stationTriplets=*:*:SNTL&activeOnly=true&returnForecastPointMetadata=false&returnReservoirMetadata=false&returnStationElements=false`, {}, 120000),
    q('WTEQ'), q('SNWD'),
  ]);
  // Any one of the three missing would turn into stations with no reading, or none at all.
  if (![stations, wteq, snwd].every((x) => Array.isArray(x) && x.length)) throw new Error('AWDB returned no stations or no data');
  const byTriplet = new Map(wteq.map((s) => [s.stationTriplet, { ...s, data: [...(s.data || [])] }]));
  for (const s of snwd) {
    const have = byTriplet.get(s.stationTriplet);
    if (have) have.data.push(...(s.data || [])); else byTriplet.set(s.stationTriplet, s);
  }
  const latest = (st, code) => ((st.data || []).find((d) => d.stationElement?.elementCode === code)?.values || [])
    .filter((v) => num(v.value) != null).sort((a, b) => b.date.localeCompare(a.date))[0];
  const out = [];
  // Every active station is listed, with nulls when it has not reported: silent is not absent.
  for (const s of stations) {
    const st = byTriplet.get(s.stationTriplet) || {};
    const swe = latest(st, 'WTEQ'), depth = latest(st, 'SNWD');
    if (num(s.latitude) == null || num(s.longitude) == null) continue;
    out.push({
      triplet: s.stationTriplet, name: s.name, state: s.stateCode, lat: num(s.latitude), lng: num(s.longitude), elevation_ft: num(s.elevation),
      date: (swe || depth)?.date.slice(0, 10) ?? null, swe_in: num(swe?.value), swe_median_in: num(swe?.median), depth_in: num(depth?.value),
      depth_date: depth ? depth.date.slice(0, 10) : null, url: `https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=${s.stationId}`,
    });
  }
  return out;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const snodasUrl = (date) => {
  const [y, m, d] = date.split('-');
  return `https://noaadata.apps.nsidc.org/NOAA/G02158/masked/${y}/${m}_${MONTHS[Number(m) - 1]}/SNODAS_${y}${m}${d}.tar`;
};

/** Plain ustar members of a tar buffer. */
export function* tarEntries(buf) {
  for (let o = 0; o + 512 <= buf.length;) {
    const name = buf.toString('utf8', o, o + 100).replace(/\0.*$/s, '');
    if (!name) return;
    const size = parseInt(buf.toString('ascii', o + 124, o + 136).replace(/[\0 ]/g, ''), 8) || 0;
    yield { name, data: buf.subarray(o + 512, o + 512 + size) };
    o += 512 + Math.ceil(size / 512) * 512;
  }
}

/** The snow depth grid out of a SNODAS daily tar (product 1036). Depth is in millimetres. */
export function parseSnodasDepth(tar) {
  let header = null, raw = null;
  for (const e of tarEntries(tar)) {
    if (!e.name.includes('11036')) continue;
    if (e.name.endsWith('.txt.gz')) header = gunzipSync(e.data).toString('utf8');
    else if (e.name.endsWith('.dat.gz')) raw = gunzipSync(e.data);
  }
  if (!header || !raw) throw new Error('SNODAS tar has no snow depth product');
  const field = (label) => {
    const v = Number(header.match(new RegExp(`^${label}:\\s*(\\S+)`, 'm'))?.[1]);
    if (!Number.isFinite(v)) throw new Error(`SNODAS header has no '${label}'`);
    return v;
  };
  const ncols = field('Number of columns'), nrows = field('Number of rows');
  if (raw.length !== ncols * nrows * 2) throw new Error(`SNODAS grid is ${raw.length} bytes, expected ${ncols * nrows * 2}`);
  const grid = { ncols, nrows, xmin: field('Minimum x-axis coordinate'), ymax: field('Maximum y-axis coordinate'),
    cell: field('X-axis resolution'), nodata: field('No data value'), raw };
  /** Depth in mm at a point, or null outside the grid or its mask. */
  grid.at = (lng, lat) => {
    const col = Math.floor((lng - grid.xmin) / grid.cell), row = Math.floor((grid.ymax - lat) / grid.cell);
    if (col < 0 || row < 0 || col >= ncols || row >= nrows) return null;
    const v = raw.readInt16BE((row * ncols + col) * 2);
    return v === grid.nodata ? null : v;
  };
  return grid;
}

export async function snodasDepth({ fetch: f = fetch, date }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('date must be YYYY-MM-DD');
  const res = await f(snodasUrl(date), { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(180000) });
  if (!res.ok) throw Object.assign(new Error(`${res.status} from noaadata.apps.nsidc.org for SNODAS ${date}`), { status: res.status });
  return { date, grid: parseSnodasDepth(Buffer.from(await res.arrayBuffer())) };
}
