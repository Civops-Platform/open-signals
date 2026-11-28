/**
 * US Energy Information Administration: average retail price of electricity by state, latest month,
 * from the v2 API (https://api.eia.gov/v2/electricity/retail-sales/data). Key in EIA_API_KEY (free,
 * https://www.eia.gov/opendata/register.php). US government work (public domain); EIA asks for an
 * acknowledgment, e.g. "Source: U.S. Energy Information Administration".
 *
 * Without a key the run reports not_configured, never an empty ok. Readings sit at the state
 * centroid (the usda-nass table), the same convention as crop progress.
 *   params.sector   ALL (default) | RES | COM | IND   (EIA's sectorid)
 */

import { reading } from '../contract.js';
import { getJson } from './http.js';
import { STATE_CENTROIDS } from './usda-nass.js';

const SECTORS = { ALL: 'all sectors', RES: 'residential', COM: 'commercial', IND: 'industrial' };
const API = 'https://api.eia.gov/v2/electricity/retail-sales/data/';

export const eiaElectricityPrice = {
  source: 'eia',
  metrics: ['electricity_price'],
  places: 'none needed: each state is placed at its centroid',
  params: { sector: Object.keys(SECTORS) },
  async fetch({ fetch: f, env, now, src, params = {} }) {
    const key = env?.EIA_API_KEY;
    if (!key) return { status: 'not_configured', readings: [], detail: 'EIA_API_KEY is not set (free key: https://www.eia.gov/opendata/register.php)' };
    const source = src('eia');
    const sector = SECTORS[String(params.sector).toUpperCase()] ? String(params.sector).toUpperCase() : 'ALL';
    const qs = new URLSearchParams({ frequency: 'monthly', 'data[0]': 'price', 'facets[sectorid][]': sector, 'sort[0][column]': 'period', 'sort[0][direction]': 'desc', length: '400' });
    const body = await getJson(f, `${API}?api_key=${encodeURIComponent(key)}&${qs}`, {}, 30000);
    const rows = body?.response?.data;
    if (!Array.isArray(rows)) throw new Error(`EIA returned no data array: ${JSON.stringify(body?.error ?? body).slice(0, 200)}`);
    // the request is newest first, so the first row seen for a state is its latest month
    const latest = new Map();
    for (const r of rows) if (r.stateid && r.stateid !== 'US' && STATE_CENTROIDS[r.stateid] && !latest.has(r.stateid) && r.price != null && Number.isFinite(Number(r.price))) latest.set(r.stateid, r);
    const out = [];
    for (const [st, r] of latest) {
      const [lat, lng] = STATE_CENTROIDS[st];
      const period = String(r.period); // YYYY-MM
      out.push(reading({
        source, id: `${st}:${sector}:${period}`, at: `${period}-01`, metric: 'electricity_price',
        place: { id: `state-${st}`, name: r.stateDescription || st, lat, lng, state: st },
        value: Number(r.price), unit: r['price-units'] || 'cents per kilowatt-hour',
        summary: `${r.stateDescription || st}: ${Number(r.price)} cents/kWh, ${SECTORS[sector]}, ${period}`,
        fields: { state: st, sector: SECTORS[sector], period },
        url: 'https://www.eia.gov/electricity/monthly/', fetchedAt: now.toISOString(),
      }));
    }
    return { status: 'ok', readings: out };
  },
};
