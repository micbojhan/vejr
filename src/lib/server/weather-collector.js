import path from 'node:path';
import { cities } from '../cities.js';
import { collectAdditionalCityFeeds, collectAdditionalGlobalFeeds } from './additional-weather-feeds.js';
import { createDmiSiteCache } from './dmi-site-cache.js';
import { collectDmiClimateDetails, getDmiClimate } from './dmi-climate.js';
import { getDmiSite } from './dmi-site.js';
import { fetchDmiForecast } from './dmi-forecast.js';
import { fetchKnmiForecast, fetchUkmoForecast } from './european-forecasts.js';
import { forecastHistory } from './forecast-history.js';
import { recordHistory } from './history-recording.js';
import { fetchIconForecast } from './icon.js';
import { fetchLongForecast } from './long-forecast.js';
import { fetchMetJson } from './met.js';
import { fetchMetModel } from './met-model.js';
import { rawWeatherHistory } from './raw-weather-history.js';
import { runWithLiveWeather } from './raw-weather-fetch.js';
import { fetchRadarTimeline } from './rainviewer.js';
import { fetchDmiObservations, fetchMetForecast } from './weather.js';
import { getYrSite } from './yr-site.js';

const interval = 15 * 60_000;
const intervalVariation = 2 * 60_000;
const minimumJobInterval = 15 * 60_000;
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export function createWeatherCollector({
  places = Object.values(cities),
  cache = createDmiSiteCache({ directory: path.resolve('.env.weather-collector-cache') }),
  clients = {
    collectAdditionalCityFeeds, collectAdditionalGlobalFeeds, collectDmiClimateDetails,
    getDmiClimate, getDmiSite, getYrSite, fetchDmiForecast, fetchKnmiForecast,
    fetchUkmoForecast, fetchIconForecast, fetchMetModel, fetchDmiObservations,
    fetchLongForecast: (city) => fetchLongForecast(undefined, city),
    fetchRadarTimeline,
    fetchMetForecast: (city) => fetchMetForecast(fetchMetJson, city)
  },
  save = recordHistory,
  prune = async () => {
    const results = await Promise.allSettled([forecastHistory.cleanup(), rawWeatherHistory.cleanup()]);
    const failures = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
    if (failures.length) throw new AggregateError(failures, 'Vejrhistorikken kunne ikke ryddes op');
  },
  snapshotCached = () => rawWeatherHistory.snapshotLatest(),
  wait = pause,
  spacing = 1_000,
  random = Math.random,
  now = Date.now,
  logger = console
} = {}) {
  let running = false;
  let stopped = false;
  let timer;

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
      points: forecast.forecastExtended, issuedAt: forecast.forecastUpdatedAt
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

  async function collectStation(city) {
    const result = await clients.fetchDmiObservations();
    const hasObservation = Object.values(result.observations).some((observation) =>
      Number.isFinite(Date.parse(observation?.observed)) && Number.isFinite(observation?.value));
    if (!hasObservation) throw new Error('DMI Ødum indeholder ingen gyldige observationer');
    await saveData(city, { observations: [{
      source: 'dmi-odum-06072', observations: result.observations, sourceRetrievedAt: result.updatedAt
    }] });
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
    ['climate', collectClimate],
    ['climate-details', async (city) => { await clients.collectDmiClimateDetails(city.id); }],
    ['additional', async (city) => { await clients.collectAdditionalCityFeeds(city.id); }],
    ['met-long', async (city) => { await clients.fetchLongForecast(city); }]
  ];

  async function runJob(key, run) {
    try {
      const result = await cache(key, async (policy) => {
        policy.setMinimumDelay(minimumJobInterval);
        await run();
        return { saved: true };
      });
      if (result.error) logger.error(`Vejrindsamling ${key}: ${result.error}`);
    } catch (error) {
      logger.error(`Vejrindsamling ${key} kunne ikke gennemføres:`, error);
    }
  }

  async function runOnce() {
    if (running) return false;
    running = true;
    try {
      try {
        await prune();
      } catch (error) {
        logger.error('Kunne ikke slette gammel vejrhistorik:', error);
      }
      const scheduled = places.length ? [
        ['collector-odum', () => collectStation(places[0])],
        ['collector-radar', () => clients.fetchRadarTimeline()],
        ['collector-additional', () => clients.collectAdditionalGlobalFeeds()]
      ] : [];
      for (const city of places) {
        for (const [name, collect] of jobs) {
          scheduled.push([`collector-${city.id}-${name}`, () => collect(city)]);
        }
      }
      for (let i = scheduled.length - 1; i > 0; i--) {
        const index = Math.floor(random() * (i + 1));
        [scheduled[i], scheduled[index]] = [scheduled[index], scheduled[i]];
      }
      for (const [key, run] of scheduled) {
        if (stopped) return true;
        if (spacing > 0) await wait(spacing * (1 + random() * 2));
        if (stopped) return true;
        await runWithLiveWeather(() => runJob(key, run));
      }
      if (!stopped && places.length) {
        try {
          await snapshotCached();
        } catch (error) {
          logger.error('Kunne ikke gemme cachet vejrhistorik:', error);
        }
      }
      return true;
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer !== undefined || running) return;
    stopped = false;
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
  }

  function stop() {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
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
    collector?.stop();
    collector = undefined;
  };
}
