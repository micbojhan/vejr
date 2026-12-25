import path from 'node:path';
import { cities, hasDmiSiteCoverage } from '../cities.js';
import { stations } from '../stations.js';
import { collectAdditionalCityFeeds, collectAdditionalGlobalFeeds } from './additional-weather-feeds.js';
import { fetchBbcForecast } from './bbc-forecast.js';
import { bbcMapStore, collectBbcMaps } from './bbc-maps.js';
import { collectionStatus } from './collection-status.js';
import { createDmiSiteCache } from './dmi-site-cache.js';
import { getDiskRetention } from './disk-retention.js';
import { collectDmiClimateDetails, getDmiClimate } from './dmi-climate.js';
import { collectDmiStationMetadata } from './dmi-station-metadata.js';
import { collectDmiClimateMaps, collectDmiMapImage, dmiMapImageStore } from './dmi-map-images.js';
import { collectDmiRadarFrame, dmiRadarFrameStore } from './dmi-radar-frames.js';
import { collectDmiSatelliteFrames, dmiSatelliteFrameStore, satelliteLayers } from './dmi-satellite-frames.js';
import { collectDmiWmsFrames, dmiWmsFrameStore } from './dmi-wms-frames.js';
import { dmiWmsLayers } from '../dmi-wms-layers.js';
import { dmiMapAreas, dmiMapClient, newDmiMapIds } from './dmi-map.js';
import { getDmiSite } from './dmi-site.js';
import { fetchDmiForecast } from './dmi-forecast.js';
import {
  fetchChmiForecast, fetchDwdAiconForecast, fetchDwdD2Forecast, fetchDwdD2RucForecast,
  fetchDwdEuropeForecast, fetchDwdGlobalForecast, fetchEcmwfForecast, fetchEcmwfOpenDataForecast,
  fetchCmaForecast, fetchGemForecast, fetchGfsForecast, fetchJmaForecast, fetchKnmiForecast, fetchMeteoFranceEuropeForecast,
  fetchMeteoFranceForecast, fetchMeteoFranceWorldForecast, fetchUkmoForecast
} from './european-forecasts.js';
import { forecastHistory } from './forecast-history.js';
import { recordHistory } from './history-recording.js';
import { fetchIconForecast } from './icon.js';
import { fetchEnsembleForecast } from './ensemble-forecast.js';
import { fetchLongForecast } from './long-forecast.js';
import { fetchHistoricalWeather } from './open-meteo-historical.js';
import { fetchHurghadaObservations } from './hurghada-observations.js';
import { fetchMetJsonWithMetadata } from './met.js';
import { fetchMetModel } from './met-model.js';
import { rawWeatherHistory } from './raw-weather-history.js';
import { runWithLiveWeather } from './raw-weather-fetch.js';
import { fetchRadarTimeline } from './rainviewer.js';
import { fetchDmiObservations, fetchMetForecast } from './weather.js';
import { getYrSite } from './yr-site.js';

const interval = 15 * 60_000;
const intervalVariation = 2 * 60_000;
const minimumJobInterval = 15 * 60_000;
const imageRetryInterval = 5 * 60_000;
const maxImageRetries = 3;
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function fetchCollectedMetForecast(city) {
  let retrievedAt = null;
  const getMetJson = async (target) => {
    const result = await fetchMetJsonWithMetadata(target);
    retrievedAt = result.retrievedAt;
    return result.data;
  };
  const forecast = await fetchMetForecast(getMetJson, city, { includeAll: true });
  return { ...forecast, forecastRetrievedAt: retrievedAt };
}

export function createWeatherCollector({
  places = Object.values(cities),
  stationPlaces = Object.values(stations),
  cache,
  status = cache ? undefined : collectionStatus,
  clients = {
    collectAdditionalCityFeeds, collectAdditionalGlobalFeeds, collectDmiClimateDetails, collectDmiStationMetadata,
    getDmiClimate, getDmiSite, getYrSite, fetchBbcForecast, collectBbcMaps, fetchDmiForecast, fetchKnmiForecast,
    fetchUkmoForecast, fetchEcmwfForecast, fetchEcmwfOpenDataForecast,
    fetchDwdGlobalForecast, fetchDwdAiconForecast, fetchDwdEuropeForecast, fetchDwdD2Forecast, fetchDwdD2RucForecast,
    fetchMeteoFranceForecast, fetchMeteoFranceEuropeForecast, fetchMeteoFranceWorldForecast, fetchChmiForecast,
    fetchGfsForecast, fetchGemForecast, fetchJmaForecast, fetchCmaForecast, fetchIconForecast, fetchMetModel, fetchDmiObservations,
    fetchLongForecast: (city) => fetchLongForecast(undefined, city),
    collectDmiMapImage, collectDmiClimateMaps,
    collectDmiRadarFrame, collectDmiSatelliteFrames, collectDmiWmsFrames,
    fetchRadarTimeline,
    fetchHistoricalWeather, fetchHurghadaObservations, fetchEnsembleForecast,
    fetchMetForecast: fetchCollectedMetForecast
  },
  save = recordHistory,
  prune = async () => {
    const { retentionDays } = await getDiskRetention();
    const results = await Promise.allSettled([
      forecastHistory.cleanup({ retentionDays }), rawWeatherHistory.cleanup(),
      dmiMapImageStore.cleanup(), dmiRadarFrameStore.cleanup(), dmiSatelliteFrameStore.cleanup(),
      dmiWmsFrameStore.cleanup(), bbcMapStore.cleanup()
    ]);
    const failures = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
    if (failures.length) throw new AggregateError(failures, 'Vejrhistorikken kunne ikke ryddes op');
  },
  snapshotCached = () => rawWeatherHistory.snapshotLatest(),
  mapEnabled = true,
  mapClient = dmiMapClient,
  nextMapLocation = () => rawWeatherHistory.nextDmiMapLocation(newDmiMapIds),
  mapSpacing = 5_000,
  wait = pause,
  spacing = 1_000,
  random = Math.random,
  now = Date.now,
  logger = console
} = {}) {
  const jobCache = cache ?? createDmiSiteCache({ directory: path.resolve('.env.weather-collector-cache') });
  let running = false;
  let stopped = false;
  let timer;
  let imageTimer;
  let retryTimer;
  let started = false;
  const imageRetries = new Map();
  let imageRunning = false;
  let imageRunFinished;
  let snapshotTimer;
  let runFinished;
  const pendingSnapshots = new Set();

  function saveCachedSnapshot() {
    const snapshot = (async () => {
      try {
        await snapshotCached();
      } catch (error) {
        logger.error('Kunne ikke gemme cachet vejrhistorik:', error);
      }
    })();
    pendingSnapshots.add(snapshot);
    snapshot.then(() => pendingSnapshots.delete(snapshot));
    return snapshot;
  }

  async function saveData(city, data) {
    const failures = await save({ city: city.id, ...data });
    if (failures.length) throw new Error(`Lagring mislykkedes: ${failures.join(', ')}`);
  }

  async function saveForecast(city, source, forecast) {
    if (!Array.isArray(forecast?.points) ||
        !forecast.points.some((point) => Number.isFinite(Date.parse(point?.time)))) {
      throw new Error(`${source} indeholder ingen gyldige prognosepunkter`);
    }
    await saveData(city, { forecasts: [{
      source, points: forecast.points,
      sourceRetrievedAt: forecast.retrievedAt,
      sourceIssuedAt: forecast.issuedAt
    }] });
  }

  async function collectMet(city) {
    const forecast = await clients.fetchMetForecast(city);
    await saveForecast(city, 'met', {
      points: forecast.forecastAll ?? forecast.forecastExtended, issuedAt: forecast.forecastUpdatedAt,
      retrievedAt: forecast.forecastRetrievedAt
    });
  }

  async function collectYr(city) {
    const result = await clients.getYrSite(city.id);
    if (!result.forecast?.error) {
      await saveForecast(city, 'yr', { ...result.forecast?.data, retrievedAt: result.forecast?.retrievedAt });
    }
    const errors = ['forecast', 'location', 'warnings', 'celestial']
      .filter((name) => result[name]?.error)
      .map((name) => `${name}: ${result[name].error}`);
    if (errors.length) throw new Error(errors.join('; '));
  }

  async function collectDmi(city) {
    const result = await clients.getDmiSite(city.id);
    if (!result.forecast?.error) {
      await saveForecast(city, 'dmi', { ...result.forecast?.data, retrievedAt: result.forecast?.retrievedAt });
    }
    const resources = ['forecast', 'location', 'warnings'];
    if (city.id === 'aarhus') resources.push('seaLevel');
    const errors = resources.filter((name) => result[name]?.error)
      .map((name) => `${name}: ${result[name].error}`);
    if (errors.length) throw new Error(errors.join('; '));
  }

  async function collectHistoricalWeather(city) {
    const result = await clients.fetchHistoricalWeather(city);
    if (!Array.isArray(result?.points) ||
        !result.points.some((point) => Number.isFinite(Date.parse(point?.time)))) {
      throw new Error('Open-Meteo historisk vejrdata indeholder ingen gyldige punkter');
    }
    const failures = await save({ city: city.id, observations: [{
      source: 'open-meteo-reanalysis',
      sourceRetrievedAt: result.retrievedAt,
      observations: { model: result.model, points: result.points }
    }] });
    if (failures.length) throw new Error(`Lagring mislykkedes: ${failures.join(', ')}`);
  }

  async function collectHurghadaObservations(city, policy) {
    const result = await clients.fetchHurghadaObservations({ policy, now: now() });
    if (!Array.isArray(result?.points) || !result.points.length) throw new Error('NOAA GHCNh indeholder ingen observationer');
    const failures = await save({ city: city.id, observations: [{
      source: 'noaa-ghcnh-hegn', sourceRetrievedAt: result.retrievedAt,
      observations: { station: 'EGI0000HEGN', points: result.points }
    }] });
    if (failures.length) throw new Error(`Lagring mislykkedes: ${failures.join(', ')}`);
  }

  async function collectClimate(city) {
    const climate = await clients.getDmiClimate(city.id);
    if (climate.error) throw new Error(climate.error);
    const errors = [];
    const observations = [];
    for (const parameter of ['mean_temp', 'acc_precip', 'mean_wind_speed']) {
      const result = climate[parameter];
      if (result?.error) errors.push(`${parameter}: ${result.error}`);
      else if (!result?.data || !Array.isArray(result.data.points)) errors.push(`${parameter}: ugyldige data`);
      else if (result.data.points.length) observations.push({
        source: `dmi-climate-${result.data.municipalityId}-${parameter.replaceAll('_', '-')}`,
        observations: result.data,
        sourceRetrievedAt: result.retrievedAt
      });
    }
    if (observations.length) await saveData(city, { observations });
    if (errors.length) throw new Error(errors.join('; '));
  }

  async function collectStation(station) {
    const result = await clients.fetchDmiObservations(station.id, {
      wait, spacing, random, includeAdditional: true, shouldStop: () => stopped
    });
    const hasObservation = Object.values(result.observations).some((observation) =>
      Number.isFinite(Date.parse(observation?.observed)) && Number.isFinite(observation?.value));
    if (!hasObservation) throw new Error(`DMI station ${station.id} indeholder ingen gyldige observationer${result.observationError ? `: ${result.observationError}` : ''}`);
    const failures = await save({ observations: [{
      source: station.id === '06072' ? 'dmi-odum-06072' : `dmi-station-${station.id}`,
      observations: result.observations, sourceRetrievedAt: result.updatedAt
    }] });
    if (failures.length) throw new Error(`Lagring mislykkedes: ${failures.join(', ')}`);
    if (result.observationError) throw new Error(result.observationError);
  }

  const jobs = [
    ['met', collectMet],
    ['yr', collectYr],
    ['dmi', collectDmi],
    ['icon', async (city) => saveForecast(city, 'icon', await clients.fetchIconForecast(city))],
    ['met-model', async (city) => saveForecast(city, 'met-model', await clients.fetchMetModel(city))],
    ['dmi-model', async (city) => saveForecast(city, 'dmi-model', await clients.fetchDmiForecast(city))],
    ['knmi', async (city) => saveForecast(city, 'knmi', await clients.fetchKnmiForecast(city))],
    ['ukmo', async (city) => saveForecast(city, 'ukmo', await clients.fetchUkmoForecast(city))],
    ['ecmwf', async (city) => saveForecast(city, 'ecmwf', await clients.fetchEcmwfForecast(city))],
    ['ecmwf-open-data', async (city) => saveForecast(city, 'ecmwf-open-data', await clients.fetchEcmwfOpenDataForecast(city))],
    ['dwd-global', async (city) => saveForecast(city, 'dwd-global', await clients.fetchDwdGlobalForecast(city))],
    ['dwd-aicon', async (city) => saveForecast(city, 'dwd-aicon', await clients.fetchDwdAiconForecast(city))],
    ['dwd-eu', async (city) => saveForecast(city, 'dwd-eu', await clients.fetchDwdEuropeForecast(city))],
    ['dwd-d2', async (city) => saveForecast(city, 'dwd-d2', await clients.fetchDwdD2Forecast(city))],
    ['dwd-d2-ruc', async (city) => saveForecast(city, 'dwd-d2-ruc', await clients.fetchDwdD2RucForecast(city))],
    ['meteofrance', async (city) => saveForecast(city, 'meteofrance', await clients.fetchMeteoFranceForecast(city))],
    ['meteofrance-europe', async (city) => saveForecast(city, 'meteofrance-europe', await clients.fetchMeteoFranceEuropeForecast(city))],
    ['meteofrance-world', async (city) => saveForecast(city, 'meteofrance-world', await clients.fetchMeteoFranceWorldForecast(city))],
    ['chmi', async (city) => saveForecast(city, 'chmi', await clients.fetchChmiForecast(city))],
    ['gfs', async (city) => saveForecast(city, 'gfs', await clients.fetchGfsForecast(city))],
    ['gefs-ensemble', async (city) => saveForecast(city, 'gefs-ensemble', await clients.fetchEnsembleForecast(city)), 6 * 60 * 60_000],
    ['gem', async (city) => saveForecast(city, 'gem', await clients.fetchGemForecast(city))],
    ['jma', async (city) => saveForecast(city, 'jma', await clients.fetchJmaForecast(city))],
    ['cma', async (city) => saveForecast(city, 'cma', await clients.fetchCmaForecast(city))],
    ['historical-weather', collectHistoricalWeather, 6 * 60 * 60_000],
    ['ghcnh-observations', collectHurghadaObservations, 12 * 60 * 60_000],
    ['bbc', async (city) => {
      const forecast = await clients.fetchBbcForecast(city);
      await saveForecast(city, 'bbc', forecast);
      if (forecast.staleError) throw new Error(`BBC-prognosen er fra arkivet: ${forecast.staleError}`);
    }],
    ['climate', collectClimate],
    ['climate-details', async (city) => { await clients.collectDmiClimateDetails(city.id, () => stopped); }],
    ['additional', async (city) => {
      await clients.collectAdditionalCityFeeds(city.id, {
        dmi: city.coverage?.dmi !== false,
        yr: true,
        shouldStop: () => stopped
      });
    }],
    ['met-long', async (city) => { await clients.fetchLongForecast(city); }]
  ];

  function supportsCityJob(city, name) {
    const coverage = city.coverage ?? {};
    if (name === 'dmi' && !hasDmiSiteCoverage(city)) return false;
    if (['dmi-model', 'climate', 'climate-details'].includes(name) && coverage.dmi === false) return false;
    if (name === 'met-model' && coverage.metNordic === false) return false;
    if (name === 'knmi' && coverage.knmi === false) return false;
    if (name === 'ukmo' && coverage.ukmo === false) return false;
    if (name === 'chmi' && coverage.chmi === false) return false;
    if (['dwd-eu', 'dwd-d2', 'dwd-d2-ruc'].includes(name) && coverage.dwdRegional === false) return false;
    if (name === 'meteofrance-europe' && coverage.meteoFranceEurope === false) return false;
    if (['historical-weather', 'ghcnh-observations'].includes(name) && city.id !== 'hurghada') return false;
    if (name === 'bbc' && !city.bbcId) return false;
    return true;
  }

  async function runJob(key, run, minimumDelay = minimumJobInterval, imageRetry = false) {
    try {
      const result = await jobCache(key, async (policy) => {
        if (!imageRetry) policy.setMinimumDelay(minimumDelay);
        try {
          await run(policy);
        } catch (error) {
          if (imageRetry && !stopped) {
            if (Number.isFinite(error?.retryAt)) policy.setExpiresAt(error.retryAt);
            const backoff = Math.min(60 * 60_000,
              imageRetryInterval * 2 ** Math.min(policy.previousThrottleCount ?? 0, 4));
            policy.setMinimumDelay(error?.throttled
              ? Math.max(error.httpStatus === 503 ? imageRetryInterval : minimumDelay, backoff)
              : minimumDelay);
          }
          try { await status?.record(key, false, now()); }
          catch (statusError) { logger.error('Kunne ikke gemme indsamlingsstatus:', statusError); }
          throw error;
        }
        if (imageRetry) policy.setMinimumDelay(minimumDelay);
        await status?.record(key, true, now());
        return { saved: true };
      }, imageRetry ? { throttleInterval: imageRetryInterval } : undefined);
      if (imageRetry) {
        if (result.throttled && Number.isFinite(result.retryAt) && result.throttleCount <= maxImageRetries) {
          imageRetries.set(key, result.retryAt);
        } else {
          imageRetries.delete(key);
        }
        if (result.throttled && Number.isFinite(result.retryAt)) {
          for (const [otherKey, retryAt] of imageRetries) {
            if (otherKey !== key && retryAt < result.retryAt) imageRetries.set(otherKey, result.retryAt);
          }
        }
        scheduleImageRetry();
      }
      if (result.error) {
        logger.error(`Vejrindsamling ${key}: ${result.error}`);
        return result.throttled === true;
      }
      return false;
    } catch (error) {
      if (imageRetry) {
        imageRetries.delete(key);
        scheduleImageRetry();
      }
      try { await status?.record(key, false, now()); }
      catch (statusError) { logger.error('Kunne ikke gemme indsamlingsstatus:', statusError); }
      logger.error(`Vejrindsamling ${key} kunne ikke gennemføres:`, error);
      return error?.throttled === true;
    }
  }

  function scheduleImageRetry() {
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    retryTimer = undefined;
    if (!started || stopped || imageRunning || !imageRetries.size) return;
    const earliest = Math.min(...imageRetries.values());
    retryTimer = setTimeout(async () => {
      retryTimer = undefined;
      if (imageRunFinished) await imageRunFinished;
      if (stopped) return;
      const due = new Set([...imageRetries].filter(([, retryAt]) => retryAt <= now()).map(([key]) => key));
      try {
        if (due.size) await runDmiImageJobs(due);
      } catch (error) {
        logger.error('Genforsøg på DMI-billeder mislykkedes:', error);
      }
      scheduleImageRetry();
    }, Math.min(2_147_483_647, Math.max(0, earliest - now())));
    retryTimer.unref();
  }

  async function runDmiImageJobs(retryKeys) {
    if (stopped || !mapEnabled || !places.some((city) => city.coverage?.dmi !== false) || imageRunning) return false;
    imageRunning = true;
    let finishRun;
    imageRunFinished = new Promise((resolve) => { finishRun = resolve; });
    try {
      await runWithLiveWeather(async () => {
        let throttled = false;
        const shouldStop = () => stopped || throttled;
        async function collect(key, run) {
          const delay = Math.max(spacing, mapSpacing);
          if (delay > 0) await wait(delay * (1 + random() * 2));
          if (!shouldStop()) return runJob(key, run, minimumJobInterval, true);
          return false;
        }
        const scheduled = [];
        for (const kind of ['pressure', 'radar', 'satellite', 'base-osm', 'base-states']) {
          scheduled.push([`collector-dmi-map-${kind}`,
            (policy) => clients.collectDmiMapImage(policy, shouldStop, kind)]);
        }
        for (const layer of ['radar', 'opera']) {
          scheduled.push([`collector-dmi-wms-${layer}`,
            (policy) => clients.collectDmiWmsFrames(policy, shouldStop, layer)]);
        }
        scheduled.push(['collector-dmi-radar-frame',
          (policy) => clients.collectDmiRadarFrame(policy, shouldStop)]);
        for (const layer of satelliteLayers) {
          const key = `collector-dmi-satellite-${layer.replaceAll('_', '-')}`;
          scheduled.push([key, (policy) => clients.collectDmiSatelliteFrames(policy, shouldStop, layer)]);
        }
        for (const { id: layer } of dmiWmsLayers.filter(({ id }) => !['radar', 'opera'].includes(id))) {
          const key = `collector-dmi-wms-${layer.replaceAll('_', '-')}`;
          scheduled.push([key, (policy) => clients.collectDmiWmsFrames(policy, shouldStop, layer)]);
        }
        scheduled.push(['collector-dmi-climate-maps', () => clients.collectDmiClimateMaps(shouldStop)]);
        if (retryKeys) {
          for (let i = scheduled.length - 1; i >= 0; i--) {
            if (!retryKeys.has(scheduled[i][0])) scheduled.splice(i, 1);
          }
        }
        let next = 0;
        async function worker() {
          while (next < scheduled.length && !shouldStop()) {
            const [key, run] = scheduled[next++];
            if (await collect(key, run)) throttled = true;
          }
        }
        await Promise.all([worker(), worker()]);
      });
      return true;
    } finally {
      imageRunning = false;
      finishRun();
      imageRunFinished = undefined;
      scheduleImageRetry();
    }
  }

  async function runOnce() {
    if (running) return false;
    running = true;
    let finishRun;
    runFinished = new Promise((resolve) => { finishRun = resolve; });
    try {
      try {
        await prune();
      } catch (error) {
        logger.error('Kunne ikke slette gammel vejrhistorik:', error);
      }
      const hasDmiPlaces = places.some((city) => city.coverage?.dmi !== false);
      const hasRadarPlaces = places.some((city) => city.coverage?.radar !== false);
      const scheduled = places.length ? [
        ...(hasDmiPlaces
          ? [...new Map(stationPlaces.map((station) => [station.id, station])).values()]
            .map((station) => [station.id === '06072' ? 'collector-odum' : `collector-station-${station.id}`, () => collectStation(station)])
          : []),
        ...(hasRadarPlaces ? [['collector-radar', () => clients.fetchRadarTimeline()]] : []),
        ...(hasDmiPlaces ? [['collector-dmi-station-metadata', () => clients.collectDmiStationMetadata(() => stopped)]] : []),
        [hasDmiPlaces ? 'collector-additional' : 'collector-additional-yr',
          () => clients.collectAdditionalGlobalFeeds({ dmi: hasDmiPlaces, yr: true, shouldStop: () => stopped })]
      ] : [];
      const bbcLocations = [...new Set(places.map((city) => city.bbcId).filter(Boolean))];
      if (mapEnabled && places.length) {
        scheduled.push(['collector-bbc-maps', async () => {
          const result = await clients.collectBbcMaps({ maxTiles: 24, locations: bbcLocations, shouldStop: () => stopped });
          if (result.errors.length) throw new Error(`BBC-kortindsamling mislykkedes delvist: ${result.errors.join(', ')}`);
          if (result.stopped) throw new Error('BBC-kortindsamling blev afbrudt');
        }]);
      }
      for (const city of places) {
        for (const [name, collect, minimumDelay] of jobs) {
          if (!supportsCityJob(city, name)) continue;
          scheduled.push([`collector-${city.id}-${name}`, (policy) => collect(city, policy), false, false, minimumDelay]);
        }
      }
      if (hasDmiPlaces && mapEnabled) {
        for (const [index, area] of dmiMapAreas.entries()) {
          scheduled.push([`collector-dmi-map-area-${index + 1}`, () => mapClient.area(area), true]);
        }
        scheduled.push(['collector-dmi-map-capabilities', async () => {
          try {
            await mapClient.capabilities();
          } catch (error) {
            logger.error(`Vejrindsamling collector-dmi-map-capabilities: ${error instanceof Error ? error.message : String(error)}`);
          }
        }, true, true]);
        for (let i = 0; i < Math.min(20, newDmiMapIds.length); i++) {
          scheduled.push(['collector-dmi-map-rotation', async () => {
            try {
              const id = await nextMapLocation();
              await runJob(`collector-dmi-map-forecast-${id}`, () => mapClient.forecast(id));
            } catch (error) {
              logger.error('Vejrindsamling DMI kortrotation kunne ikke gennemføres:', error);
            }
          }, true, true]);
        }
      }
      for (let i = scheduled.length - 1; i > 0; i--) {
        const index = Math.floor(random() * (i + 1));
        [scheduled[i], scheduled[index]] = [scheduled[index], scheduled[i]];
      }
      const historicalJobIndex = scheduled.findIndex(([key]) => key === 'collector-hurghada-historical-weather');
      if (historicalJobIndex > 0) {
        scheduled.unshift(scheduled.splice(historicalJobIndex, 1)[0]);
      }
      const airportJobIndex = scheduled.findIndex(([key]) => key === 'collector-hurghada-ghcnh-observations');
      if (airportJobIndex > 1) {
        scheduled.splice(1, 0, scheduled.splice(airportJobIndex, 1)[0]);
      }
      const imageRun = runDmiImageJobs();
      try {
        for (const [key, run, mapJob, direct, minimumDelay] of scheduled) {
          if (stopped) break;
          const delay = mapJob ? Math.max(spacing, mapSpacing) : spacing;
          if (delay > 0) await wait(delay * (1 + random() * 2));
          if (stopped) break;
          await runWithLiveWeather(() => direct ? run() : runJob(key, run, minimumDelay));
        }
      } finally {
        await imageRun;
      }
      if (!stopped && places.length) await saveCachedSnapshot();
      return true;
    } finally {
      running = false;
      finishRun();
      runFinished = undefined;
    }
  }

  function start() {
    if (timer !== undefined || running) return;
    stopped = false;
    started = true;
    async function cycle() {
      timer = undefined;
      const startedAt = now();
      try {
        await runOnce();
      } catch (error) {
        logger.error('Vejrindsamling mislykkedes:', error);
      }
      if (!stopped) {
        const nextInterval = interval + random() * intervalVariation;
        timer = setTimeout(cycle, Math.max(0, nextInterval - (now() - startedAt)));
        timer.unref();
      }
    }
    timer = setTimeout(cycle, 0);
    timer.unref();
    if (mapEnabled && places.some((city) => city.coverage?.dmi !== false)) {
      async function imageCycle() {
        imageTimer = undefined;
        const startedAt = now();
        try {
          await runDmiImageJobs();
        } catch (error) {
          logger.error('Vejrindsamling DMI-billeder kunne ikke gennemføres:', error);
        }
        if (!stopped) {
          const nextInterval = interval + random() * intervalVariation;
          imageTimer = setTimeout(imageCycle, Math.max(0, nextInterval - (now() - startedAt)));
          imageTimer.unref();
        }
      }
      imageTimer = setTimeout(imageCycle, 0);
      imageTimer.unref();
    }
    if (places.length) {
      const snapshotCycle = async () => {
        snapshotTimer = undefined;
        await saveCachedSnapshot();
        if (!stopped) {
          snapshotTimer = setTimeout(snapshotCycle, interval);
          snapshotTimer.unref();
        }
      };
      snapshotTimer = setTimeout(snapshotCycle, interval);
      snapshotTimer.unref();
    }
  }

  function stop() {
    stopped = true;
    started = false;
    if (timer !== undefined) clearTimeout(timer);
    if (imageTimer !== undefined) clearTimeout(imageTimer);
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    if (snapshotTimer !== undefined) clearTimeout(snapshotTimer);
    timer = undefined;
    imageTimer = undefined;
    retryTimer = undefined;
    imageRetries.clear();
    snapshotTimer = undefined;
    return Promise.all([
      ...(runFinished ? [runFinished] : []),
      ...(imageRunFinished ? [imageRunFinished] : []),
      ...pendingSnapshots
    ]);
  }

  return { runOnce, start, stop };
}

let collector;
export function startWeatherCollector() {
  if (!collector) {
    collector = createWeatherCollector(process.env.WEATHER_COLLECTION_ENABLED === '0' ? { places: [] } : {});
    collector.start();
  }
  return () => {
    const activeCollector = collector;
    collector = undefined;
    return activeCollector?.stop();
  };
}
