/**
 * NOAA National Hurricane Center: every active tropical or subtropical system NHC is advising on, from
 * https://www.nhc.noaa.gov/CurrentStorms.json. Keyless; US government work (public domain), see
 * https://www.nhc.noaa.gov/disclaimer.shtml.
 *
 * One reading per system at its latest advisory position. The value is the maximum sustained wind in
 * knots. Atlantic, eastern Pacific and central Pacific only; for every basin and every agency use
 * the IBTrACS layer. This is an advisory summary, not the advisory: follow the product links and the
 * National Weather Service for anything that matters.
 *
 * An empty list is `off_season` ("NHC is advising on nothing"), because that is what the upstream
 * says most of the year and a zero-row ok would read as a fault.
 */

import { reading } from '../contract.js';
import { getJson } from './http.js';

const URL_ = 'https://www.nhc.noaa.gov/CurrentStorms.json';
const CLASS = { TD: 'tropical depression', TS: 'tropical storm', HU: 'hurricane', PTC: 'potential tropical cyclone', STD: 'subtropical depression', STS: 'subtropical storm', PC: 'post-tropical cyclone', TY: 'typhoon', STY: 'super typhoon', TC: 'tropical cyclone', SD: 'subtropical depression', SS: 'subtropical storm' };
const BASIN = { al: 'Atlantic', ep: 'eastern North Pacific', cp: 'central North Pacific' };

const num = (v) => (v == null || String(v).trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export const noaaNhc = {
  source: 'noaa-nhc',
  metrics: ['nhc_storm'],
  places: 'none needed: each system is placed at its latest advisory position',
  async fetch({ fetch: f, now, src }) {
    const source = src('noaa-nhc');
    const data = await getJson(f, URL_, {}, 20000);
    const list = Array.isArray(data?.activeStorms) ? data.activeStorms : null;
    if (!list) throw new Error('NHC CurrentStorms.json has no activeStorms list');
    const fetchedAt = now.toISOString();
    const out = [];
    for (const s of list) {
      const lat = num(s.latitudeNumeric), lng = num(s.longitudeNumeric);
      if (!s.id || lat == null || lng == null) continue;
      const at = Number.isNaN(Date.parse(s.lastUpdate)) ? fetchedAt : new Date(s.lastUpdate).toISOString();
      const kind = CLASS[s.classification] || s.classification || 'system';
      const kt = num(s.intensity);
      const basin = BASIN[String(s.id).slice(0, 2).toLowerCase()] ?? null;
      out.push(reading({
        source, id: `${s.id}:${at}`, at, metric: 'nhc_storm',
        place: { id: `nhc-${s.id}`, name: `${kind} ${s.name || s.id}`, lat, lng },
        value: kt, unit: 'kt (max sustained wind)',
        summary: `${kind[0].toUpperCase()}${kind.slice(1)} ${s.name || s.id}${basin ? ` (${basin})` : ''}: ${kt != null ? `${kt} kt winds` : 'winds not given'}${num(s.pressure) != null ? `, ${num(s.pressure)} mb` : ''}`
          + `${num(s.movementSpeed) != null && num(s.movementDir) != null ? `, moving ${num(s.movementDir)}° at ${num(s.movementSpeed)} mph` : ''}`,
        fields: {
          storm_id: s.id, name: s.name ?? null, classification: s.classification ?? null, classification_name: CLASS[s.classification] ?? null, basin,
          pressure_mb: num(s.pressure), movement_dir_deg: num(s.movementDir), movement_speed_mph: num(s.movementSpeed),
          advisory_number: s.publicAdvisory?.advNum ?? null, advisory_url: s.publicAdvisory?.url ?? null,
          discussion_url: s.forecastDiscussion?.url ?? null, forecast_track_kmz: s.forecastTrack?.kmzFile ?? null,
        },
        url: s.publicAdvisory?.url || `https://www.nhc.noaa.gov/`, fetchedAt,
      }));
    }
    if (!out.length) return { status: 'off_season', readings: [], detail: 'NHC lists no active tropical or subtropical systems' };
    return { status: 'ok', readings: out };
  },
};
