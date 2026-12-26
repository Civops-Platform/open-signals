/**
 * Water: NOAA CO-OPS water levels, USGS river gauges, NOAA GLERL Great Lakes ice.
 * All US government work (public domain).
 * Ported from Civops-Platform/signals src/pipelines/waterfowl/sources.js.
 */

import { reading } from '../contract.js';
import { getJson, localDate, sleep as defaultSleep } from './http.js';

const DATUM_NAMES = { LWD: 'low water datum', MLLW: 'mean lower low water' };
const coopsUrl = (station, datum, app) => `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?station=${station}&product=water_level`
  + `&datum=${datum}&units=english&time_zone=gmt&format=json&range=72&application=${app}`;

/**
 * The last 72 hours at one station. Great Lakes stations report against Low Water Datum;
 * tidal stations have no LWD and report against Mean Lower Low Water. Which one is read off
 * the station's answer: ask for LWD, and on "There is no LWD" ask again for MLLW.
 */
export async function coopsStation(f, station, { app = 'open-signals' } = {}) {
  for (const datum of ['LWD', 'MLLW']) {
    try {
      const data = await getJson(f, coopsUrl(station, datum, app));
      if (data.error) {
        if (/no\s+\w+\s+for the station/i.test(data.error.message)) continue;
        throw new Error(data.error.message);
      }
      return { datum, data };
    } catch (e) {
      if (e.status === 400 && /no\s+\w+\s+for the station/i.test(e.body || '')) continue;
      throw e;
    }
  }
  throw new Error(`station ${station} offers neither LWD nor MLLW`);
}

/** Daily mean/min/max of the last 72 hours at each CO-OPS station (place.refs.coops). */
export const coops = {
  source: 'noaa-coops',
  metrics: ['water_level'],
  places: 'places with refs.coops (a CO-OPS station id, e.g. 9063085)',
  async fetch({ fetch: f, now, places, src, app }) {
    const source = src('noaa-coops');
    const out = [];
    const failed = [];
    const stations = places.filter((p) => p.refs?.coops);
    for (const pl of stations) {
      const station = pl.refs.coops;
      let got;
      // One station failing never sinks the others.
      try { got = await coopsStation(f, station, { app }); }
      catch (e) { failed.push(`${station}: ${e.message.slice(0, 120)}`); continue; }
      const { datum, data } = got;
      const m = data.metadata || {};
      const place = {
        ...pl,
        name: pl.name || m.name || `CO-OPS ${station}`,
        lat: Number.isFinite(pl.lat) ? pl.lat : Number(m.lat),
        lng: Number.isFinite(pl.lng) ? pl.lng : Number(m.lon),
      };
      const byDay = new Map();
      for (const p of data.data || []) {
        const v = Number(p.v);
        if (p.v === '' || !Number.isFinite(v)) continue;
        const day = localDate(new Date(p.t.replace(' ', 'T') + 'Z'));
        (byDay.get(day) || byDay.set(day, []).get(day)).push(v);
      }
      for (const [day, vs] of byDay) {
        const mean = vs.reduce((a, b) => a + b, 0) / vs.length;
        out.push(reading({
          source, id: `${station}:${day}`, at: day, metric: 'water_level', place,
          value: Math.round(mean * 1000) / 1000, unit: `ft above ${datum}`,
          summary: `${place.name} ${day}: mean ${mean.toFixed(2)} ft above ${DATUM_NAMES[datum]} (range ${Math.min(...vs).toFixed(2)}–${Math.max(...vs).toFixed(2)}, ${vs.length} readings, preliminary)`
            + (datum === 'MLLW' ? '; tidal station, so the daily mean averages the tides' : ''),
          fields: { station, mean_ft: mean, min_ft: Math.min(...vs), max_ft: Math.max(...vs), readings: vs.length, datum, quality: 'preliminary' },
          url: `https://tidesandcurrents.noaa.gov/stationhome.html?id=${station}`, fetchedAt: now.toISOString(),
        }));
      }
    }
    if (stations.length && failed.length === stations.length) throw new Error(`every station failed: ${failed.join('; ')}`);
    return { status: 'ok', readings: out, ...(failed.length ? { detail: `${failed.length} of ${stations.length} stations failed: ${failed.join('; ')}` } : {}) };
  },
};

export const USGS_PARAMETERS = {
  '00060': { name: 'discharge', unit: 'ft3/s' },
  '00065': { name: 'gage_height', unit: 'ft' },
};

// Without a key the OGC API rate-limits a run of ~40 gauges. A refused gauge falls back to the
// legacy WaterServices IV feed, announced to retire in early 2027
// (waterdata.usgs.gov/blog/api-waterservices-decom). Every reading says which feed it came from.
export const LEGACY_IV_RETIRES = 'early 2027';

export async function usgsLegacyIv(f, gauge) {
  const site = gauge.replace(/^USGS-/, '');
  const data = await getJson(f, `https://waterservices.usgs.gov/nwis/iv/?format=json&sites=${site}&parameterCd=00060,00065&siteStatus=all`);
  const out = [];
  for (const ts of data.value?.timeSeries || []) {
    const code = ts.variable?.variableCode?.[0]?.value;
    const vals = ts.values?.[0]?.value || [];
    const last = vals[vals.length - 1];
    if (!code || !last || last.value === '' || Number(last.value) === Number(ts.variable?.noDataValue)) continue;
    out.push({ parameter_code: code, value: Number(last.value), time: last.dateTime,
      unit_of_measure: ts.variable?.unit?.unitCode || null, approval_status: (last.qualifiers || []).join(',') || null });
  }
  return out;
}

/** Latest discharge and gage height at each USGS gauge (place.refs.usgs, e.g. USGS-04193500). */
export const usgsWater = {
  source: 'usgs-water',
  metrics: ['river_discharge', 'river_gage_height'],
  places: 'places with refs.usgs (a monitoring location id, e.g. USGS-04193500)',
  async fetch({ fetch: f, env = {}, now, places, src, paceMs = 0, sleep = defaultSleep }) {
    const source = src('usgs-water');
    const out = [];
    const failed = [];
    const fellBack = [];
    const gauges = places.filter((p) => p.refs?.usgs);
    const key = env.USGS_API_KEY;
    for (const [i, pl] of gauges.entries()) {
      const gauge = pl.refs.usgs;
      if (!key && paceMs && i > 0) await sleep(paceMs);
      const url = `https://api.waterdata.usgs.gov/ogcapi/v1/collections/latest-continuous/items?f=json&monitoring_location_id=${gauge}&limit=50${key ? `&api_key=${key}` : ''}`;
      let points;
      let feed = 'ogcapi';
      try {
        const data = await getJson(f, url, {}, 20000, true);
        points = (data.features || []).map((feat) => ({ ...feat.properties, coordinates: feat.geometry?.coordinates }));
      } catch (e) {
        if (e.status !== 429) { failed.push(`${gauge}: ${e.message.slice(0, 120)}`); continue; }
        try { points = await usgsLegacyIv(f, gauge); feed = 'waterservices-legacy'; fellBack.push(gauge); }
        catch (e2) { failed.push(`${gauge}: 429 from the OGC API, and the legacy feed failed too: ${e2.message.slice(0, 100)}`); continue; }
      }
      for (const p of points) {
        const param = USGS_PARAMETERS[p.parameter_code];
        if (!param || p.value == null || p.value === '') continue;
        const [lng, lat] = p.coordinates || [];
        const place = { ...pl, name: pl.name || gauge, lat: Number.isFinite(pl.lat) ? pl.lat : lat, lng: Number.isFinite(pl.lng) ? pl.lng : lng };
        const at = new Date(p.time);
        const day = localDate(at);
        out.push(reading({
          source, id: `${gauge}:${p.parameter_code}:${day}`, at: at.toISOString(), metric: `river_${param.name}`, place,
          value: p.value, unit: p.unit_of_measure || param.unit,
          summary: `${place.name}: ${param.name.replace('_', ' ')} ${p.value} ${p.unit_of_measure || param.unit} at ${at.toISOString()} (${p.approval_status || 'unknown status'})`
            + (feed === 'waterservices-legacy' ? `; via USGS WaterServices (legacy, retiring ${LEGACY_IV_RETIRES})` : ''),
          fields: { gauge, parameter_code: p.parameter_code, observed_at: at.toISOString(), approval_status: p.approval_status ?? null, feed },
          url: `https://waterdata.usgs.gov/monitoring-location/${gauge}/`, fetchedAt: now.toISOString(),
        }));
      }
    }
    if (gauges.length && failed.length === gauges.length) throw new Error(`every gauge failed: ${failed.join('; ')}`);
    const notes = [];
    if (fellBack.length) notes.push(`${fellBack.length} of ${gauges.length} gauges read from the legacy WaterServices feed after a 429 (set USGS_API_KEY)`);
    if (failed.length) notes.push(`${failed.length} of ${gauges.length} gauges failed: ${failed.join('; ')}`);
    return { status: 'ok', readings: out, ...(notes.length ? { detail: notes.join('; ') } : {}) };
  },
};

export const GREAT_LAKES = {
  Erie: { id: 'lake-erie', name: 'Lake Erie (lake-wide)', lat: 42.2, lng: -81.2 },
  Huron: { id: 'lake-huron', name: 'Lake Huron (lake-wide)', lat: 44.8, lng: -82.4 },
  Michigan: { id: 'lake-michigan', name: 'Lake Michigan (lake-wide)', lat: 44.0, lng: -87.0 },
  Superior: { id: 'lake-superior', name: 'Lake Superior (lake-wide)', lat: 47.7, lng: -87.5 },
  St_Clair: { id: 'lake-st-clair', name: 'Lake St. Clair (lake-wide)', lat: 42.45, lng: -82.7 },
  GL_Total: { id: 'great-lakes', name: 'Great Lakes total', lat: 45.0, lng: -84.5 },
};
// glerlIce has no 'Ontario' variable (checked 2026-10-10: Erie, Huron, Michigan,
// Superior, St_Clair, GL_Total, and an undocumented 'America'), so Lake Ontario
// is not offered rather than guessed at.

/** Lake-wide ice concentration (four Great Lakes, Lake St. Clair, all-lakes total), last 21 days. Published roughly Dec–May. */
export const glerlIce = {
  source: 'glerl',
  metrics: ['lake_ice_cover'],
  places: 'fixed: Erie, Huron, Michigan, Superior, St. Clair, and the all-lakes total',
  async fetch({ fetch: f, now, src, params = {} }) {
    const source = src('glerl');
    const lakes = params.lakes || Object.keys(GREAT_LAKES);
    const since = localDate(new Date(now.getTime() - 21 * 86400000));
    const url = `https://apps.glerl.noaa.gov/erddap/tabledap/glerlIce.json?time%2C${lakes.join('%2C')}&time%3E%3D${since}`;
    let data;
    try {
      data = await getJson(f, url);
    } catch (e) {
      // ERDDAP answers 404 "no matching results" between spring melt and the first ice analysis.
      if (e.status === 404 && /actual_range|no matching results/i.test(e.body || '')) {
        return { status: 'off_season', readings: [], detail: 'no ice analysis published in the last 21 days' };
      }
      throw e;
    }
    const cols = data.table?.columnNames || ['time', ...lakes];
    const out = [];
    for (const row of data.table?.rows || []) {
      const day = String(row[0]).slice(0, 10);
      cols.slice(1).forEach((lake, i) => {
        const v = row[i + 1];
        const place = GREAT_LAKES[lake];
        if (v == null || !place) return;
        out.push(reading({
          source, id: `${place.id}:${day}`, at: day, metric: 'lake_ice_cover', place,
          value: v, unit: 'percent',
          summary: `${place.name.replace(' (lake-wide)', '')} ice cover ${day}: ${v}% (lake-wide, GLERL/NIC analysis)`,
          fields: { dataset: 'glerlIce', scope: 'lake-wide' },
          url: 'https://www.glerl.noaa.gov/data/ice/', fetchedAt: now.toISOString(),
        }));
      });
    }
    return { status: out.length ? 'ok' : 'off_season', readings: out };
  },
};
