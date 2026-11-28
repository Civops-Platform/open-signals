// NHC, NHTSA recalls and EIA, against payloads in each upstream's own shape. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { noaaNhc } from '../src/fetchers/nhc.js';
import { nhtsaRecalls } from '../src/fetchers/nhtsa-recalls.js';
import { eiaElectricityPrice } from '../src/fetchers/eia.js';
import { validateReading, servable } from '../src/contract.js';
import { createService, LAYERS } from '../src/service.js';
import { I3X_LAYERS } from '../src/i3x.js';
import { source } from '../src/catalog.js';
import { NOW, res, stubFetch, ctx } from './helpers.mjs';

const valid = (rs) => rs.forEach((r) => assert.deepEqual(validateReading(r), [], JSON.stringify(r)));

test('catalogue: all three are public domain with a terms URL, an attribution and a quoted reading date', () => {
  for (const id of ['noaa-nhc', 'nhtsa-recalls', 'eia']) {
    const s = source(id);
    assert.equal(s.license, 'public_domain', id);
    assert.match(s.terms, /^https:\/\//, id);
    assert.ok(s.attribution, id);
    assert.match(s.license_note, /read 2026-11-27/, id);
    assert.equal(servable(s.license, {}), true);
  }
  assert.equal(source('noaa-nhc').auth, null);
  assert.equal(source('nhtsa-recalls').auth, null);
  assert.equal(source('eia').auth.env, 'EIA_API_KEY');
  assert.equal(LAYERS.nhc_storms.source, 'noaa-nhc');
  assert.equal(LAYERS.electricity_prices.source, 'eia');
  assert.ok(I3X_LAYERS.nhc_storms && I3X_LAYERS.electricity_prices);
});

// CurrentStorms.json, in the shape NHC publishes
const storm = (o) => ({ id: 'al092026', binNumber: 'AT4', name: 'Ian', classification: 'HU', intensity: '110', pressure: '948', latitude: '22.7N', longitude: '83.2W',
  latitudeNumeric: 22.7, longitudeNumeric: -83.2, movementDir: 13, movementSpeed: 10, lastUpdate: '2026-10-10T14:00:00.000Z',
  publicAdvisory: { advNum: '21A', issuance: '2026-10-10T14:00:00.000Z', url: 'https://www.nhc.noaa.gov/text/MIATCPAT4.shtml' },
  forecastDiscussion: { url: 'https://www.nhc.noaa.gov/text/MIATCDAT4.shtml' }, forecastTrack: { kmzFile: 'https://www.nhc.noaa.gov/storm_graphics/AT09/x.kmz' }, ...o });

test('nhc: one reading per system, wind in knots, basin from the id, advisory links kept', async () => {
  const f = stubFetch([[/CurrentStorms\.json$/, res(200, { activeStorms: [storm(), storm({ id: 'ep032026', name: 'Cristina', classification: 'TS', intensity: '45', pressure: '', latitudeNumeric: 15.1, longitudeNumeric: -110.2, movementDir: null, movementSpeed: null }), storm({ id: 'bad', latitudeNumeric: null })] })]]);
  const r = await noaaNhc.fetch(ctx(f));
  assert.equal(r.status, 'ok');
  valid(r.readings);
  assert.equal(r.readings.length, 2);
  const ian = r.readings[0];
  assert.equal(ian.value, 110);
  assert.equal(ian.fields.classification_name, 'hurricane');
  assert.equal(ian.fields.basin, 'Atlantic');
  assert.equal(ian.fields.advisory_number, '21A');
  assert.match(ian.summary, /^Hurricane Ian \(Atlantic\): 110 kt winds, 948 mb, moving 13° at 10 mph/);
  const cri = r.readings[1];
  assert.equal(cri.fields.basin, 'eastern North Pacific');
  assert.equal(cri.fields.pressure_mb, null);
  assert.doesNotMatch(cri.summary, /moving/);
});

test('nhc: an empty list is off_season, a malformed body is an error', async () => {
  const empty = await noaaNhc.fetch(ctx(stubFetch([[/CurrentStorms/, res(200, { activeStorms: [] })]])));
  assert.equal(empty.status, 'off_season');
  assert.deepEqual(empty.readings, []);
  await assert.rejects(noaaNhc.fetch(ctx(stubFetch([[/CurrentStorms/, res(200, { nope: 1 })]]))), /activeStorms/);
});

test('nhc: layer serves features with wind and advisory link', async () => {
  const svc = createService({ fetch: stubFetch([[/CurrentStorms/, res(200, { activeStorms: [storm()] })]]), env: {}, now: () => NOW });
  const L = await svc.layer('nhc_storms', {});
  assert.equal(L.features.length, 1);
  assert.equal(L.features[0].properties.value, 110);
});

// NHTSA: models are listed first because make + year alone answers an empty list
const recall = (campaign, reportedOn, o = {}) => ({ Manufacturer: 'Tesla, Inc.', NHTSACampaignNumber: campaign, ReportReceivedDate: reportedOn, Component: 'EXTERIOR LIGHTING:TAIL LIGHTS',
  Summary: 'Tesla is recalling certain vehicles.', Consequence: 'Reduced visibility.', Remedy: 'OTA update.', overTheAirUpdate: true, parkIt: false, parkOutSide: false,
  ModelYear: '2026', Make: 'TESLA', Model: 'MODEL 3', ...o });
const nhtsaRoutes = () => [
  [/products\/vehicle\/models\?modelYear=2026&make=TESLA&issueType=r/, res(200, { count: 3, results: [{ modelYear: '2026', make: 'TESLA', model: 'MODEL 3' }, { modelYear: '2026', make: 'TESLA', model: 'MODEL 3' }, { modelYear: '2026', make: 'TESLA', model: 'CYBERTRUCK' }] })],
  [/products\/vehicle\/models\?modelYear=2025/, res(200, { count: 1, results: [{ modelYear: '2025', make: 'TESLA', model: 'MODEL 3' }] })],
  [/recallsByVehicle\?make=TESLA&model=MODEL%203&modelYear=2026/, res(200, { Count: 2, results: [recall('26V100000', '15/09/2026', { PotentialNumberofUnitsAffected: '1200' }), recall('24V001000', '05/01/2024')] })],
  [/recallsByVehicle\?make=TESLA&model=CYBERTRUCK&modelYear=2026/, res(200, { Count: 1, results: [recall('26V100000', '15/09/2026', { Model: 'CYBERTRUCK' })] })],
  [/recallsByVehicle\?make=TESLA&model=MODEL%203&modelYear=2025/, res(200, { Count: 1, results: [recall('25V500000', '02/03/2026', { ModelYear: '2025', PotentialNumberofUnitsAffected: '' })] })],
];

test('nhtsa-recalls: models listed first, one reading per campaign, d/m/y dates read right, old ones cut, no place', async () => {
  const f = stubFetch(nhtsaRoutes());
  const r = await nhtsaRecalls.fetch(ctx(f));
  valid(r.readings);
  assert.deepEqual(r.readings.map((x) => x.id), ['nhtsa-recalls:26V100000', 'nhtsa-recalls:25V500000']);
  assert.deepEqual(r.readings.map((x) => x.at), ['2026-09-15', '2026-03-02']);
  assert.equal(r.readings[0].value, 1200);
  assert.equal(r.readings[1].value, null);
  assert.equal(r.readings[0].place, null);
  assert.ok(f.calls.every((c) => !/vin/i.test(c.url)), 'never a VIN lookup');
  assert.equal(f.calls.length, 2 + 2 + 1, 'two model lists, three vehicle asks (the duplicate model is asked once)');
  const wide = await nhtsaRecalls.fetch(ctx(stubFetch(nhtsaRoutes()), { params: { days: '3650' } }));
  assert.ok(wide.readings.some((x) => x.id === 'nhtsa-recalls:24V001000'));
});

test('nhtsa-recalls: make and year are validated, and a long lineup is cut and said so', async () => {
  const f = stubFetch(nhtsaRoutes());
  await assert.rejects(nhtsaRecalls.fetch(ctx(f, { params: { make: 'x;drop' } })), (e) => e.status === 400);
  await assert.rejects(nhtsaRecalls.fetch(ctx(f, { params: { modelYear: '20x6' } })), (e) => e.status === 400);
  const many = Array.from({ length: 35 }, (_, i) => ({ model: `M${i}` }));
  const g = stubFetch([[/products\/vehicle\/models/, res(200, { results: many })], [/recallsByVehicle/, res(200, { results: [] })]]);
  const r = await nhtsaRecalls.fetch(ctx(g, { params: { make: 'ford', modelYear: '2026' } }));
  assert.match(r.detail, /5 models beyond the first 30/);
  assert.equal(g.calls.length, 1 + 30);
});

// EIA retail-sales rows, newest period first
const row = (stateid, period, price, name) => ({ period, stateid, stateDescription: name, sectorid: 'ALL', sectorName: 'all sectors', price, 'price-units': 'cents per kilowatt-hour' });

test('nhtsa-recalls: a model NHTSA lists but answers 400 for is skipped and counted, not a failed run', async () => {
  const g = stubFetch([[/products\/vehicle\/models/, res(200, { results: [{ model: 'ROBOTAXI (CYBERCAB)' }, { model: 'MODEL Y' }] })],
    [/model=ROBOTAXI/, res(400, { Count: 0, Message: 'Results returned successfully', results: [] })],
    [/model=MODEL%20Y/, res(200, { results: [recall('26V200000', '01/10/2026', { Model: 'MODEL Y' })] })]]);
  const r = await nhtsaRecalls.fetch(ctx(g, { params: { modelYear: '2026' } }));
  assert.deepEqual(r.readings.map((x) => x.id), ['nhtsa-recalls:26V200000']);
  assert.match(r.detail, /1 model names NHTSA lists but will not answer for/);
});

test('eia: without a key it says not_configured and never calls out', async () => {
  const f = stubFetch([]);
  const r = await eiaElectricityPrice.fetch(ctx(f));
  assert.equal(r.status, 'not_configured');
  assert.deepEqual(r.readings, []);
  assert.equal(f.calls.length, 0);
});

test('eia: newest month per state at the state centroid; US total, unknown states and null prices skipped; the key goes in the query only', async () => {
  const f = stubFetch([[/api\.eia\.gov\/v2\/electricity\/retail-sales\/data\//, res(200, { response: { total: 6, data: [
    row('OH', '2026-08', '13.2', 'Ohio'), row('US', '2026-08', '17.0', 'U.S. Total'), row('OH', '2026-07', '12.9', 'Ohio'),
    row('TX', '2026-08', null, 'Texas'), row('TX', '2026-07', '12.1', 'Texas'), row('ZZ', '2026-08', '9', 'Nowhere'),
  ] } })]]);
  const r = await eiaElectricityPrice.fetch(ctx(f, { env: { EIA_API_KEY: 'k3y' }, params: { sector: 'res' } }));
  valid(r.readings);
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.readings.map((x) => [x.place.state, x.value, x.at]), [['OH', 13.2, '2026-08-01'], ['TX', 12.1, '2026-07-01']]);
  assert.ok(Math.abs(r.readings[0].place.lat - 40.3) < 0.1);
  const url = new URL(f.calls[0].url);
  assert.equal(url.searchParams.get('api_key'), 'k3y');
  assert.equal(url.searchParams.get('facets[sectorid][]'), 'RES');
  assert.ok(!JSON.stringify(r.readings).includes('k3y'), 'the key never reaches a reading');
  await assert.rejects(eiaElectricityPrice.fetch(ctx(stubFetch([[/eia/, res(200, { error: 'bad key' })]]), { env: { EIA_API_KEY: 'x' } })), /no data array/);
});
