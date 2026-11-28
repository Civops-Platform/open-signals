/**
 * NHTSA vehicle safety recalls, by make and model year, from api.nhtsa.gov/recalls/recallsByVehicle.
 * Keyless; US government work, with the agency's API Use Policy at https://api.nhtsa.gov/.
 *
 * That policy says the API is for NHTSA.gov's own search pages and is "NOT meant to be used by any other
 * applications to perform bulk VIN lookups", with an automated rate control behind it. So this fetcher
 * never looks up a VIN, never enumerates the whole fleet, and keeps to one make and one or two model
 * years a request (about a dozen calls), cached for hours by the service.
 *   params.make        one make, default TESLA
 *   params.modelYear   a four-digit model year; default this year and last
 *   params.days        recalls reported in the last N days, default 365
 *
 * NHTSA answers an empty list for a make and year without a model, so the models are listed first
 * (products/vehicle/models) and each is asked for. A recall is not an event at a place: readings
 * carry no place (the old pin at NHTSA's address was a fiction, see signals migrations/009).
 */

import { reading } from '../contract.js';
import { getJson } from './http.js';

const MAX_MODELS = 30; // per make and year; a longer lineup is cut and said so in `detail`
const API = 'https://api.nhtsa.gov';

// "15/11/2022" is day/month/year
function reported(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '').trim());
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}

export const nhtsaRecalls = {
  source: 'nhtsa-recalls',
  metrics: ['vehicle_recall'],
  places: 'none: a recall is not an event at a place',
  params: { make: 'one vehicle make, default TESLA', modelYear: 'four-digit model year', days: 'recalls reported in the last N days, default 365' },
  async fetch({ fetch: f, now, src, params = {} }) {
    const source = src('nhtsa-recalls');
    const make = String(params.make || 'TESLA').trim().toUpperCase();
    if (!/^[A-Z0-9 &.\-]{1,40}$/.test(make)) throw Object.assign(new Error('make must be a vehicle make such as FORD'), { status: 400 });
    const thisYear = now.getUTCFullYear();
    const years = params.modelYear ? [Number(params.modelYear)] : [thisYear, thisYear - 1];
    if (years.some((y) => !Number.isInteger(y) || y < 1949 || y > thisYear + 2)) throw Object.assign(new Error('modelYear must be a four-digit year'), { status: 400 });
    const days = Number.isFinite(Number(params.days)) && Number(params.days) > 0 ? Math.min(Number(params.days), 3650) : 365;
    const cutoff = new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10);
    const seen = new Set();
    const out = [];
    let cut = 0, refused = 0;
    for (const y of years) {
      const ml = await getJson(f, `${API}/products/vehicle/models?modelYear=${y}&make=${encodeURIComponent(make)}&issueType=r`, {}, 20000);
      const models = [...new Set((ml.results || []).map((r) => r.model).filter(Boolean))];
      if (models.length > MAX_MODELS) cut += models.length - MAX_MODELS;
      for (const model of models.slice(0, MAX_MODELS)) {
        let data;
        try {
          data = await getJson(f, `${API}/recalls/recallsByVehicle?make=${encodeURIComponent(make)}&model=${encodeURIComponent(model)}&modelYear=${y}`, {}, 20000);
        } catch (e) {
          // NHTSA lists some model names (e.g. "ROBOTAXI (CYBERCAB)") that its own recalls endpoint answers 400 to, with an empty result body
          if (e.status === 400) { refused += 1; continue; }
          throw e;
        }
        for (const r of data.results || []) {
          const campaign = r.NHTSACampaignNumber;
          const at = reported(r.ReportReceivedDate);
          if (!campaign || !at || at < cutoff || seen.has(campaign)) continue;
          seen.add(campaign);
          const units = r.PotentialNumberofUnitsAffected;
          out.push(reading({
            source, id: campaign, at, metric: 'vehicle_recall', place: null,
            value: units != null && units !== '' && Number.isFinite(Number(units)) ? Number(units) : null,
            unit: 'vehicles potentially affected',
            summary: `NHTSA recall ${campaign}: ${r.Make || make} ${r.Model || model} ${r.ModelYear || y}, ${r.Component || 'component not given'}`,
            fields: { campaign, manufacturer: r.Manufacturer ?? null, make: r.Make ?? null, model: r.Model ?? null, model_year: r.ModelYear ?? null, component: r.Component ?? null,
              summary: String(r.Summary || '').slice(0, 400), consequence: String(r.Consequence || '').slice(0, 300), remedy: String(r.Remedy || '').slice(0, 300),
              over_the_air_update: r.overTheAirUpdate ?? null, park_outside: r.parkOutSide ?? null, park_it: r.parkIt ?? null },
            url: `https://www.nhtsa.gov/?nhtsaId=${encodeURIComponent(campaign)}`, fetchedAt: now.toISOString(),
          }));
        }
      }
    }
    out.sort((a, b) => (a.at < b.at ? 1 : -1));
    const notes = [cut && `${cut} models beyond the first ${MAX_MODELS} per year were not asked for`, refused && `${refused} model names NHTSA lists but will not answer for were skipped`].filter(Boolean);
    return { status: 'ok', readings: out, ...(notes.length ? { detail: notes.join('; ') } : {}) };
  },
};
