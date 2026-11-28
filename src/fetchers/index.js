/**
 * Every fetcher, by catalog source id. A fetcher is
 *   { source, metrics, places, params?, fetch(ctx) → { status, readings, detail? } }
 * where ctx = { fetch, env, now, places, params, src(id) → catalog entry }
 * and status is one of
 *   ok              readings were produced
 *   off_season      the upstream answered and has nothing for this time of year
 *   not_configured  a key this source needs is not set (said so, never an empty "ok")
 * Anything else throws.
 */

import { openMeteo, waterfowlWsi } from './open-meteo.js';
import { coops, usgsWater, glerlIce } from './water.js';
import { ebird } from './ebird.js';
import { usdaNass } from './usda-nass.js';
import { usgsEarthquakes } from './usgs-earthquakes.js';
import { usgsVolcanoes, noaaNwps } from './hazards.js';
import { epaEcho } from './epa-echo.js';
import { openfdaRecalls, usaspendingAwards } from './business.js';
import { gbif } from './gbif.js';
import { nasaEonet, worldBank } from './global.js';
import { emsc, ibtracs } from './world-hazards.js';
import { eurostat } from './europe.js';
import { gemPowerPlants } from './power-plants.js';
import { openfema } from './fema.js';
import { amsBargeLocks, btsBorderCrossings, epaTri, epaCampd } from './us-freight-emissions.js';
import { openMeteoFlood, openMeteoAir } from './open-meteo-global.js';
import { smithsonianVolcanoes } from './volcanoes-world.js';
import { adsbLol } from './flights.js';
import { nasaFirms } from './firms.js';
import { nwsAlerts } from './nws-alerts.js';
import { usbrRise } from './usbr-rise.js';
import { corroboration } from './corroborate.js';
import { digitrafficAis } from './digitraffic.js';
import { osmDataCenters } from './data-centers.js';
import { secFilings } from './sec-filings.js';
import { noaaNhc } from './nhc.js';
import { nhtsaRecalls } from './nhtsa-recalls.js';
import { eiaElectricityPrice } from './eia.js';
import { usaceMvnLocks, nrcsSnotel, usDroughtMonitor, spcStormReports, nifcWfigs } from './us-water-hazards.js';

export const FETCHERS = Object.fromEntries(
  [openMeteo, waterfowlWsi, coops, usgsWater, glerlIce, ebird, usdaNass, usgsEarthquakes, usgsVolcanoes, noaaNwps, epaEcho, openfdaRecalls, usaspendingAwards, gbif, nasaEonet, worldBank,
    emsc, ibtracs, eurostat, gemPowerPlants, openfema,
    openMeteoFlood, openMeteoAir, smithsonianVolcanoes,
    amsBargeLocks, btsBorderCrossings, epaTri, epaCampd,
    usaceMvnLocks, nrcsSnotel, usDroughtMonitor, spcStormReports, nifcWfigs,
    adsbLol, nasaFirms, nwsAlerts, usbrRise, corroboration, digitrafficAis, osmDataCenters, secFilings, noaaNhc, nhtsaRecalls, eiaElectricityPrice].map((x) => [x.source, x]),
);
