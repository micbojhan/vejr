<script>
  import { setContext, untrack } from 'svelte';
  import { dev } from '$app/environment';
  import CollectionStatus from '../lib/CollectionStatus.svelte';
  import { hasDmiSiteCoverage } from '../lib/cities.js';
  import DmiOverview from '../lib/DmiOverview.svelte';
  import DmiClimate from '../lib/DmiClimate.svelte';
  import DailyVisualOverview from '../lib/DailyVisualOverview.svelte';
  import DailyRangeChart from '../lib/DailyRangeChart.svelte';
  import ForecastCharts from '../lib/ForecastCharts.svelte';
  import Navigation from '../lib/Navigation.svelte';
  import OfficialWarnings from '../lib/OfficialWarnings.svelte';
  import PrecipitationNowcast from '../lib/PrecipitationNowcast.svelte';
  import RainAlert from '../lib/RainAlert.svelte';
  import SingleModelMeteogram from '../lib/SingleModelMeteogram.svelte';
  import TodayTomorrow from '../lib/TodayTomorrow.svelte';
  import YrOverview from '../lib/YrOverview.svelte';
  import WeatherMaps from '../lib/WeatherMaps.svelte';
  import SourceControl from '../lib/SourceControl.svelte';
  import { createForecastSources } from '../lib/forecast-comparison.js';
  import { EXTENDED_GRAPH_HISTORY_HOURS, LONG_GRAPH_HISTORY_HOURS } from '../lib/graph-history-range.js';
  import { weatherErrorsContext } from '../lib/weather-errors.svelte.js';

  let { data } = $props();
  let localErrors = $state({});
  setContext(weatherErrorsContext, localErrors);
  let city = $derived(data.city);
  let overviewSelection = $state({ cityId: null, date: null });
  let selectedOverviewDate = $derived(overviewSelection.cityId === city.id ? overviewSelection.date : null);
  let station = $derived(data.station);
  let selectedStation = $derived(data.selectedStation);
  let weather = $state(null);
  let error = $state(null);
  let longForecast = $state(null);
  let longForecastError = $state(null);
  let ensembleForecast = $state(null);
  let ensembleError = $state(null);
  let ensembleLoading = $state(true);
  let iconForecast = $state(null);
  let iconError = $state(null);
  let iconLoading = $state(true);
  let dmiSite = $state(null);
  let dmiError = $state(null);
  let dmiLoading = $state(true);
  let yrSite = $state(null);
  let yrError = $state(null);
  let yrLoading = $state(true);
  let dmiModel = $state(null);
  let dmiModelError = $state(null);
  let dmiModelLoading = $state(true);
  let metModel = $state(null);
  let metModelError = $state(null);
  let metModelLoading = $state(true);
  let europeanForecasts = $state(null);
  let europeanError = $state(null);
  let europeanLoading = $state(true);
  let globalForecasts = $state(null);
  let globalError = $state(null);
  let globalLoading = $state(true);
  let bbcForecast = $state(null);
  let bbcError = $state(null);
  let bbcLoading = $state(true);
  let climate = $state(null);
  let climateError = $state(null);
  let climateLoading = $state(true);
  let today = $derived(data.climate?.date ?? new Intl.DateTimeFormat('sv-SE', {
    timeZone: city.timeZone ?? 'Europe/Copenhagen', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date()));
  let historicalForecast = $state([]);
  let historicalError = $state(null);
  let historicalLoading = $state(true);
  let graphHistory = $state(null);
  let graphHistoryError = $state(null);
  let graphHistoryLoading = $state(true);
  let actualHistory = $state(null);
  let actualHistoryError = $state(null);
  let actualHistoryLoading = $state(false);
  let controls = $state({});
  let sourceResults = $state({});
  let refreshModel = $state(() => {});
  let refreshResource = $state(() => {});
  let loadOlderHistory = () => {};
  function requestOlderHistory(period) {
    if (period.startsWith('past')) loadOlderHistory();
  }
  let historyErrors = $derived([
    weather?.historyError, yrSite?.historyError, dmiSite?.historyError, iconForecast?.historyError,
    metModel?.historyError, dmiModel?.historyError, europeanForecasts?.historyError, globalForecasts?.historyError,
    bbcForecast?.historyError, climate?.historyError, ensembleForecast?.historyError
  ].filter(Boolean));
  let forecastSources = $derived.by(() => {
    const fetched = {
      yr: yrSite?.forecast?.retrievedAt, dmi: dmiSite?.forecast?.retrievedAt,
      'met-model': metModel?.retrievedAt, icon: iconForecast?.retrievedAt,
      'dmi-model': dmiModel?.retrievedAt, knmi: europeanForecasts?.knmi?.data?.retrievedAt,
      ukmo: europeanForecasts?.ukmo?.data?.retrievedAt, ecmwf: europeanForecasts?.ecmwf?.data?.retrievedAt,
      'ecmwf-open-data': europeanForecasts?.ecmwfOpenData?.data?.retrievedAt,
      'dwd-global': europeanForecasts?.dwdGlobal?.data?.retrievedAt,
      'dwd-aicon': europeanForecasts?.dwdAicon?.data?.retrievedAt,
      'dwd-eu': europeanForecasts?.dwdEurope?.data?.retrievedAt,
      'dwd-d2': europeanForecasts?.dwdD2?.data?.retrievedAt,
      'dwd-d2-ruc': europeanForecasts?.dwdD2Ruc?.data?.retrievedAt,
      meteofrance: europeanForecasts?.meteofrance?.data?.retrievedAt, chmi: europeanForecasts?.chmi?.data?.retrievedAt,
      'meteofrance-europe': europeanForecasts?.meteofranceEurope?.data?.retrievedAt,
      'meteofrance-world': europeanForecasts?.meteofranceWorld?.data?.retrievedAt,
      gfs: globalForecasts?.gfs?.data?.retrievedAt, 'gefs-ensemble': ensembleForecast?.retrievedAt,
      gem: globalForecasts?.gem?.data?.retrievedAt,
      jma: globalForecasts?.jma?.data?.retrievedAt, cma: globalForecasts?.cma?.data?.retrievedAt,
      bbc: bbcForecast?.retrievedAt
    };
    return createForecastSources({
      yrForecast: yrSite?.forecast?.data?.points,
      metForecast: weather?.forecastAll ?? weather?.forecastExtended ?? weather?.forecast,
      metModelForecast: metModel?.points,
      iconForecast: iconForecast?.points,
      dmiForecast: dmiSite?.forecast?.data?.points,
      dmiModelForecast: dmiModel?.points,
      dwdGlobalForecast: europeanForecasts?.dwdGlobal?.data?.points,
      dwdAiconForecast: europeanForecasts?.dwdAicon?.data?.points,
      dwdEuForecast: europeanForecasts?.dwdEurope?.data?.points,
      dwdD2Forecast: europeanForecasts?.dwdD2?.data?.points,
      dwdD2RucForecast: europeanForecasts?.dwdD2Ruc?.data?.points,
      knmiForecast: europeanForecasts?.knmi?.data?.points,
      ukmoForecast: europeanForecasts?.ukmo?.data?.points,
      ecmwfForecast: europeanForecasts?.ecmwf?.data?.points,
      ecmwfOpenDataForecast: europeanForecasts?.ecmwfOpenData?.data?.points,
      meteoFranceForecast: europeanForecasts?.meteofrance?.data?.points,
      meteoFranceEuropeForecast: europeanForecasts?.meteofranceEurope?.data?.points,
      meteoFranceWorldForecast: europeanForecasts?.meteofranceWorld?.data?.points,
      chmiForecast: europeanForecasts?.chmi?.data?.points,
      gfsForecast: globalForecasts?.gfs?.data?.points,
      gefsEnsembleForecast: ensembleForecast?.points,
      gemForecast: globalForecasts?.gem?.data?.points,
      jmaForecast: globalForecasts?.jma?.data?.points,
      cmaForecast: globalForecasts?.cma?.data?.points,
      bbcForecast: bbcForecast?.points
    }).map((source) => ({
      ...source, issuedAt: source.id === 'met' ? weather?.forecastUpdatedAt : undefined,
      points: source.points.map((point) => ({ ...point, retrievedAt: source.id === 'met' ? weather?.forecastRetrievedAt : fetched[source.id] }))
    }));
  });
  let dailyForecasts = $derived([
    { id: 'icon', label: 'DWD ICON', data: iconForecast },
    { id: 'dwd-global', label: 'DWD ICON Global', data: europeanForecasts?.dwdGlobal?.data },
    { id: 'dwd-aicon', label: 'DWD AICON Global', data: europeanForecasts?.dwdAicon?.data },
    { id: 'dwd-eu', label: 'DWD ICON Europe', data: europeanForecasts?.dwdEurope?.data },
    { id: 'dwd-d2', label: 'DWD ICON-D2', data: europeanForecasts?.dwdD2?.data },
    { id: 'dwd-d2-ruc', label: 'DWD ICON-D2 RUC', data: europeanForecasts?.dwdD2Ruc?.data },
    { id: 'met-model', label: 'MET Nordic', data: metModel },
    { id: 'dmi-model', label: 'DMI HARMONIE', data: dmiModel },
    { id: 'knmi', label: 'KNMI HARMONIE', data: europeanForecasts?.knmi?.data },
    { id: 'ukmo', label: 'Met Office', data: europeanForecasts?.ukmo?.data },
    { id: 'ecmwf', label: 'ECMWF IFS', data: europeanForecasts?.ecmwf?.data },
    { id: 'ecmwf-open-data', label: 'ECMWF IFS Open Data', data: europeanForecasts?.ecmwfOpenData?.data },
    { id: 'meteofrance', label: 'Météo-France', data: europeanForecasts?.meteofrance?.data },
    { id: 'meteofrance-europe', label: 'Météo-France ARPEGE Europe', data: europeanForecasts?.meteofranceEurope?.data },
    { id: 'meteofrance-world', label: 'Météo-France ARPEGE World', data: europeanForecasts?.meteofranceWorld?.data },
    { id: 'chmi', label: 'CHMI ALADIN', data: europeanForecasts?.chmi?.data },
    { id: 'gfs', label: 'NOAA GFS', data: globalForecasts?.gfs?.data },
    { id: 'gem', label: 'Canada GEM', data: globalForecasts?.gem?.data },
    { id: 'jma', label: 'JMA GSM', data: globalForecasts?.jma?.data },
    { id: 'cma', label: 'CMA GRAPES Global', data: globalForecasts?.cma?.data }
  ].filter((source) => source.data?.daily?.length || source.data?.dailyError));
  let forecastLoading = $derived((!weather && !error) || (yrLoading && !yrSite) || (dmiLoading && !dmiSite) || (iconLoading && !iconForecast) ||
    (dmiModelLoading && !dmiModel) || (metModelLoading && !metModel) || (europeanLoading && !europeanForecasts) ||
    (globalLoading && !globalForecasts) || (bbcLoading && !bbcForecast));
  let additionalForecastErrors = $derived([
    europeanForecasts?.ecmwfOpenData?.error && `ECMWF IFS Open Data: ${europeanForecasts.ecmwfOpenData.error}`,
    europeanForecasts?.dwdGlobal?.error && `DWD ICON Global: ${europeanForecasts.dwdGlobal.error}`,
    europeanForecasts?.dwdAicon?.error && `DWD AICON Global: ${europeanForecasts.dwdAicon.error}`,
    europeanForecasts?.dwdEurope?.error && `DWD ICON Europe: ${europeanForecasts.dwdEurope.error}`,
    europeanForecasts?.dwdD2?.error && `DWD ICON-D2: ${europeanForecasts.dwdD2.error}`,
    europeanForecasts?.dwdD2Ruc?.error && `DWD ICON-D2 RUC: ${europeanForecasts.dwdD2Ruc.error}`,
    europeanForecasts?.meteofranceEurope?.error && `Météo-France ARPEGE Europe: ${europeanForecasts.meteofranceEurope.error}`,
    europeanForecasts?.meteofranceWorld?.error && `Météo-France ARPEGE World: ${europeanForecasts.meteofranceWorld.error}`
  ].filter(Boolean));
  let forecastErrors = $derived([
    (error || weather?.forecastError) && `MET Norway: ${error || weather.forecastError}`,
    (yrError || yrSite?.forecast?.error) && `Yr: ${yrError || yrSite.forecast.error}`,
    (dmiError || dmiSite?.forecast?.error) && `DMI: ${dmiError || dmiSite.forecast.error}`,
    iconError && `DWD ICON: ${iconError}`,
    metModelError && `MET Nordic: ${metModelError}`,
    dmiModelError && `DMI HARMONIE: ${dmiModelError}`,
    europeanError && `Europæiske modeller: ${europeanError}`,
    europeanForecasts?.knmi?.error && `KNMI: ${europeanForecasts.knmi.error}`,
    europeanForecasts?.ukmo?.error && `Met Office: ${europeanForecasts.ukmo.error}`,
    europeanForecasts?.ecmwf?.error && `ECMWF IFS: ${europeanForecasts.ecmwf.error}`,
    europeanForecasts?.meteofrance?.error && `Météo-France: ${europeanForecasts.meteofrance.error}`,
    europeanForecasts?.chmi?.error && `CHMI ALADIN: ${europeanForecasts.chmi.error}`,
    globalError && `Globale modeller: ${globalError}`,
    globalForecasts?.gfs?.error && `NOAA GFS: ${globalForecasts.gfs.error}`,
    globalForecasts?.gem?.error && `Canada GEM: ${globalForecasts.gem.error}`,
    globalForecasts?.jma?.error && `JMA GSM: ${globalForecasts.jma.error}`,
    globalForecasts?.cma?.error && `CMA GRAPES Global: ${globalForecasts.cma.error}`,
    (bbcError || bbcForecast?.staleError) && `BBC Weather: ${bbcError || bbcForecast.staleError}`,
    ...additionalForecastErrors
  ].filter(Boolean));
  let failedMaps = $state([]);
  let hasDmiCoverage = $derived(city.coverage?.dmi !== false);
  let hasDmiSite = $derived(hasDmiSiteCoverage(city));
  let hasMetNordicCoverage = $derived(city.coverage?.metNordic !== false);

  const europeanModels = [
    ['knmi', 'knmi', 'KNMI HARMONIE'], ['ukmo', 'ukmo', 'Met Office'],
    ['ecmwf', 'ecmwf', 'ECMWF IFS'], ['ecmwfOpenData', 'ecmwf-open-data', 'ECMWF IFS Open Data'],
    ['dwdGlobal', 'dwd-global', 'DWD ICON Global'], ['dwdAicon', 'dwd-aicon', 'DWD AICON'],
    ['dwdEurope', 'dwd-eu', 'DWD ICON Europe'], ['dwdD2', 'dwd-d2', 'DWD ICON-D2'],
    ['dwdD2Ruc', 'dwd-d2-ruc', 'DWD ICON-D2 RUC'], ['meteofrance', 'meteofrance', 'Météo-France'],
    ['meteofranceEurope', 'meteofrance-europe', 'Météo-France Europe'],
    ['meteofranceWorld', 'meteofrance-world', 'Météo-France World'], ['chmi', 'chmi', 'CHMI ALADIN']
  ];
  const globalModels = [['gfs', 'gfs', 'NOAA GFS'], ['gem', 'gem', 'Canada GEM'],
    ['jma', 'jma', 'JMA GSM'], ['cma', 'cma', 'CMA GRAPES Global']];
  const climateResources = [['mean_temp', 'DMI temperatur'], ['acc_precip', 'DMI nedbør'], ['mean_wind_speed', 'DMI vind']];
  const dmiResources = [['forecast', 'DMI prognose'], ['location', 'DMI regionaludsigt og sol'],
    ['warnings', 'DMI varsler'], ['sea-observations', 'DMI vandstandsmålinger'], ['sea-forecast', 'DMI vandstandsprognose']];
  const yrResources = [['forecast', 'Yr prognose'], ['location', 'Yr sted'], ['warnings', 'Yr varsler'], ['celestial', 'Yr sol og måne (arkiv)']];
  function resourceItem(label, raw, value) {
    return { label, time: value?.data?.retrievedAt ?? value?.retrievedAt,
      unavailable: raw?.unavailable, error: raw?.error ?? raw?.staleError,
      retained: Boolean((raw?.error || raw?.staleError) && (value?.data || value?.points)) };
  }
  function selectedResource(value, id) {
    if (id === 'sea-observations') return value?.seaLevel?.data?.observations ?? (value?.seaLevel?.error ? value.seaLevel : undefined);
    if (id === 'sea-forecast') return value?.seaLevel?.data?.forecast ?? (value?.seaLevel?.error ? value.seaLevel : undefined);
    return value?.[id];
  }

  const formatNumber = (value, decimals = 1) =>
    value === null || value === undefined ? '--' : Number(value).toFixed(decimals);

  function formatObserved(observation) {
    if (!observation?.observed) return 'Ingen aktuel måling';
    return `Målt ${new Date(observation.observed).toLocaleString('da-DK', {
      timeZone: 'Europe/Copenhagen',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    })}`;
  }

  function formatPeriod(value) {
    return new Date(value).toLocaleString('da-DK', {
      timeZone: city.timeZone ?? 'Europe/Copenhagen',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function chartDay(key, time, values, title = `Fra ${formatPeriod(time)}`) {
    const zone = city.timeZone ?? 'Europe/Copenhagen';
    return {
      key, title, ...values,
      label: new Date(time).toLocaleDateString('da-DK', { timeZone: zone, weekday: 'short' }),
      date: new Date(time).toLocaleDateString('da-DK', { timeZone: zone, day: 'numeric', month: 'numeric' })
    };
  }

  let longForecastDays = $derived((longForecast?.periods ?? []).map((period) => chartDay(period.start, period.start, {
    minimum: period.minimum, maximum: period.maximum, precipitation: period.precipitation,
    probability: period.precipitationProbability, frost: period.frostProbability
  })));
  let comingDays = $derived((weather?.dailyForecast ?? []).map((day) => {
    const time = `${day.date}T12:00:00Z`;
    return chartDay(day.date, time, { minimum: day.minimum, maximum: day.maximum },
      new Date(time).toLocaleDateString('da-DK', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }));
  }));

  function scrollHourlyForecast(event) {
    const region = event.currentTarget;
    if (region.scrollWidth <= region.clientWidth) return;
    if (event.key === 'ArrowRight') region.scrollLeft += 120;
    else if (event.key === 'ArrowLeft') region.scrollLeft -= 120;
    else if (event.key === 'Home') region.scrollLeft = 0;
    else if (event.key === 'End') region.scrollLeft = region.scrollWidth;
    else return;
    event.preventDefault();
  }

  $effect(() => {
    const cityId = city.id;
    const stationId = station?.id;
    const dmiSiteAvailable = hasDmiSite;
    const dmiAvailable = hasDmiCoverage;
    const metAvailable = hasMetNordicCoverage;
    const bbcAvailable = Boolean(city.bbcId);
    let active = true;
    const pending = new Set();
    const controller = new AbortController();
    const current = () => active && city.id === cityId && station?.id === stationId;
    const request = async (id, path, apply, setError, setLoading, merge = (next) => next, query = '') => {
      if (!current() || pending.has(id)) return;
      pending.add(id);
      setLoading?.(true);
      try {
        const stationQuery = stationId && (id === 'weather' || id === 'actual') ? `&station=${encodeURIComponent(stationId)}` : '';
        const response = await fetch(`/api/${path}?city=${encodeURIComponent(cityId)}${stationQuery}${query}`, { signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
        if (!current()) return;
        const value = merge(result);
        apply(value);
        if (id === 'weather' && query) {
          const previous = { ...sourceResults[id] };
          if (query.includes('part=forecast')) delete previous.forecastError;
          if (query.includes('part=observations')) { delete previous.observationError; delete previous.observationErrors; }
          sourceResults[id] = { ...previous, ...result };
        } else if (id === 'dmi' && query && result.seaLevel?.data) {
          const previousSea = sourceResults[id]?.seaLevel;
          const previousData = previousSea?.data ?? (previousSea?.error
            ? { observations: { error: previousSea.error }, forecast: { error: previousSea.error } } : {});
          sourceResults[id] = { ...sourceResults[id], ...result, seaLevel: {
            ...result.seaLevel, data: { ...previousData, ...result.seaLevel.data }
          } };
        } else {
          sourceResults[id] = query ? { ...sourceResults[id], ...result } : result;
        }
        setError?.(null);
      } catch (cause) {
        if (current()) setError?.(cause instanceof Error ? cause.message : 'Ukendt fejl');
      } finally {
        pending.delete(id);
        if (current()) setLoading?.(false);
      }
    };
    // Keep a successful resource when a grouped response reports a later failure.
    const mergeResources = (previous, next) => {
      if (!previous || !next || typeof next !== 'object' || Array.isArray(next)) return next;
      if (next.error && !next.data) return { ...previous };
      const merged = { ...next };
      for (const key of Object.keys(next)) {
        if (next[key] && typeof next[key] === 'object' && !Array.isArray(next[key])) {
          merged[key] = mergeResources(previous[key], next[key]);
        }
      }
      return merged;
    };
    const mergeSelected = (previous, next, group, resource) => {
      const missing = { error: 'Ikke hentet' };
      const base = group === 'dmi'
        ? { forecast: missing, location: missing, warnings: missing, seaLevel: missing, ...previous }
        : { ...previous };
      if (!next.error) delete base.error;
      if (group === 'dmi' && resource.startsWith('sea-') && next.seaLevel?.data) {
        const key = resource === 'sea-observations' ? 'observations' : 'forecast';
        const old = base.seaLevel?.data ?? { observations: missing, forecast: missing };
        return { ...base, seaLevel: { ...next.seaLevel, data: {
          ...old, ...next.seaLevel.data, [key]: mergeResources(old[key], next.seaLevel.data[key])
        } } };
      }
      return { ...base, ...mergeResources(base, next) };
    };
    const mergeWeather = (next) => {
      const merged = { observations: {}, forecast: [], forecastExtended: [], forecastAll: [], dailyForecast: [], ...weather, ...next };
      if (Object.hasOwn(next, 'forecastAll') && !next.forecastError) delete merged.forecastError;
      if (Object.hasOwn(next, 'observations') && !next.observationError) {
        delete merged.observationError;
        delete merged.observationErrors;
      }
      if (!weather) return merged;
      if (next.forecastError && weather.forecastAll?.length) {
        for (const key of ['forecast', 'forecastExtended', 'forecastAll', 'dailyForecast', 'forecastUpdatedAt', 'forecastRetrievedAt']) merged[key] = weather[key];
      }
      if (next.observationError) {
        merged.observations = { ...next.observations };
        const failed = next.observationErrors ? Object.keys(next.observationErrors) : Object.keys(weather.observations ?? {});
        for (const key of failed) {
          if (weather.observations?.[key]) {
            merged.observations[key] = weather.observations[key];
            merged.updatedAt = null;
          }
        }
      }
      return merged;
    };
    untrack(() => {
      weather = error = longForecast = longForecastError = ensembleForecast = ensembleError = null;
      iconForecast = iconError = dmiSite = dmiError = yrSite = yrError = null;
      dmiModel = dmiModelError = metModel = metModelError = europeanForecasts = europeanError = null;
      globalForecasts = globalError = bbcForecast = bbcError = climate = climateError = null;
      historicalForecast = []; historicalError = graphHistory = graphHistoryError = actualHistory = actualHistoryError = null;
      sourceResults = {}; controls = {}; failedMaps = [];
    });
    let historyHours = EXTENDED_GRAPH_HISTORY_HOURS;
    let graphRequest = 0;
    let actualRequest = 0;
    let graphRunning = false;
    let actualRunning = false;
    let graphQueued = false;
    let actualQueued = false;
    const busy = (id, setter) => (value) => { controls[id] = { ...controls[id], loading: value }; setter?.(value); };
    const fail = (id, setter) => (value) => { controls[id] = { ...controls[id], error: value }; setter?.(value); };
    const load = (id, path, apply, setter, loading, merge) => () =>
      request(id, path, apply, fail(id, setter), busy(id, loading), merge);
    const loadWeather = load('weather', 'weather', (v) => weather = v, (v) => error = v, null, mergeWeather);
    const loadWeatherPart = (part) => () => request('weather', 'weather', (v) => weather = v,
      (v) => {
        fail(part, part === 'forecast' ? (message) => error = message : null)(v);
        if (!v) controls.weather = { ...controls.weather, error: null };
      }, busy('weather'), mergeWeather, `&part=${part}`);
    const loadLongForecast = load('long', 'long-forecast', (v) => longForecast = v, (v) => longForecastError = v);
    const loadEnsembleForecast = load('ensemble', 'ensemble-forecast', (v) => ensembleForecast = v, (v) => ensembleError = v, (v) => ensembleLoading = v);
    const loadIconForecast = load('icon', 'icon-forecast', (v) => iconForecast = v, (v) => iconError = v, (v) => iconLoading = v);
    const loadDmiSite = load('dmi', 'dmi-site', (v) => dmiSite = v, (v) => dmiError = v, (v) => dmiLoading = v, (v) => mergeResources(dmiSite, v));
    const loadDmiModel = load('dmiModel', 'dmi-forecast', (v) => dmiModel = v, (v) => dmiModelError = v, (v) => dmiModelLoading = v);
    const loadYrSite = load('yr', 'yr-site', (v) => yrSite = v, (v) => yrError = v, (v) => yrLoading = v, (v) => mergeResources(yrSite, v));
    const loadMetModel = load('metModel', 'met-model', (v) => metModel = v, (v) => metModelError = v, (v) => metModelLoading = v);
    const loadEuropeanForecasts = load('european', 'european-forecasts', (v) => europeanForecasts = v, (v) => europeanError = v, (v) => europeanLoading = v, (v) => mergeResources(europeanForecasts, v));
    const loadGlobalForecasts = load('global', 'global-forecasts', (v) => globalForecasts = v, (v) => globalError = v, (v) => globalLoading = v, (v) => mergeResources(globalForecasts, v));
    const loadBbcForecast = load('bbc', 'bbc-forecast', (v) => bbcForecast = v, (v) => bbcError = v, (v) => bbcLoading = v);
    const loadClimate = load('climate', 'dmi-climate', (v) => climate = v, (v) => climateError = v, (v) => climateLoading = v, (v) => mergeResources(climate, v));
    const loadResource = (group, resource) => () => {
      const previous = group === 'dmi' ? dmiSite : group === 'yr' ? yrSite : climate;
      const path = group === 'dmi' ? 'dmi-site' : group === 'yr' ? 'yr-site' : 'dmi-climate';
      return request(group, path, (value) => {
        if (group === 'dmi') dmiSite = value;
        else if (group === 'yr') yrSite = value;
        else climate = value;
      }, fail(`${group}:${resource}`), busy(group),
      (value) => mergeSelected(previous, value, group, resource), `&resource=${encodeURIComponent(resource)}`);
    };
    const loadModel = (group, id) => () => {
      const european = group === 'european';
      const previous = european ? europeanForecasts : globalForecasts;
      return request(group, european ? 'european-forecasts' : 'global-forecasts',
        (v) => { if (european) europeanForecasts = v; else globalForecasts = v; },
        fail(group, european ? (v) => europeanError = v : (v) => globalError = v),
        busy(group, european ? (v) => europeanLoading = v : (v) => globalLoading = v),
        (v) => ({ ...previous, ...mergeResources(previous, v) }), `&source=${encodeURIComponent(id)}`);
    };
    const loadHistoricalForecast = load('historical', 'historical-forecast', (v) => {
      if (!Array.isArray(v.points)) throw new Error('Ugyldigt svar fra prognosehistorikken');
      historicalForecast = v.points;
    }, (v) => historicalError = v, (v) => historicalLoading = v);

    async function loadGraphHistory() {
      if (graphRunning) { graphQueued = true; return; }
      graphRunning = true;
      const request = ++graphRequest;
      graphHistoryLoading = true;
      try {
        const response = await fetch(`/api/forecast-graph-history?city=${encodeURIComponent(cityId)}&hours=${historyHours}`, { signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
        if (!Array.isArray(result.points)) throw new Error('Ugyldigt svar fra grafhistorikken');
        if (!current() || request !== graphRequest || graphQueued) return;
        graphHistory = result;
        graphHistoryError = null;
      } catch (cause) {
        if (current() && request === graphRequest && !graphQueued) graphHistoryError = cause instanceof Error ? cause.message : 'Ukendt fejl';
      } finally {
        graphRunning = false;
        if (current() && request === graphRequest) {
          if (graphQueued) { graphQueued = false; loadGraphHistory(); }
          else graphHistoryLoading = false;
        }
      }
    }

    async function loadActualHistory() {
      if (actualRunning) { actualQueued = true; return; }
      actualRunning = true;
      const request = ++actualRequest;
      actualHistoryLoading = true;
      try {
        const stationQuery = stationId ? `&station=${encodeURIComponent(stationId)}` : '';
        const response = await fetch(`/api/actual-graph-history?city=${encodeURIComponent(cityId)}${stationQuery}&hours=${historyHours}`, { signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
        if (!Array.isArray(result.sources) || !Array.isArray(result.errors)) throw new Error('Ugyldigt svar fra målehistorikken');
        if (!current() || request !== actualRequest || actualQueued) return;
        actualHistory = result;
        actualHistoryError = null;
      } catch (cause) {
        if (current() && request === actualRequest && !actualQueued) actualHistoryError = cause instanceof Error ? cause.message : 'Ukendt fejl';
      } finally {
        actualRunning = false;
        if (current() && request === actualRequest) {
          if (actualQueued) { actualQueued = false; loadActualHistory(); }
          else actualHistoryLoading = false;
        }
      }
    }

    loadOlderHistory = () => {
      if (historyHours === LONG_GRAPH_HISTORY_HOURS) {
        if (graphHistoryError && !graphHistoryLoading) loadGraphHistory();
        if (actualHistoryError && !actualHistoryLoading) loadActualHistory();
        return;
      }
      historyHours = LONG_GRAPH_HISTORY_HOURS;
      loadGraphHistory();
      loadActualHistory();
    };

    untrack(() => {
      const loaders = { weather: loadWeather, long: loadLongForecast, ensemble: loadEnsembleForecast,
        icon: loadIconForecast, dmi: loadDmiSite, yr: loadYrSite, dmiModel: loadDmiModel,
        metModel: loadMetModel, european: loadEuropeanForecasts, global: loadGlobalForecasts,
        bbc: loadBbcForecast, climate: loadClimate, historical: loadHistoricalForecast };
      for (const [id, refresh] of Object.entries(loaders)) controls[id] = { refresh };
      controls.forecast = { refresh: loadWeatherPart('forecast') };
      controls.observations = { refresh: loadWeatherPart('observations') };
      controls.graph = { refresh: loadGraphHistory };
      controls.actual = { refresh: loadActualHistory };
      refreshModel = (group, id) => loadModel(group, id)();
      refreshResource = (group, id) => loadResource(group, id)();
      loadWeather();
      loadLongForecast();
      loadEnsembleForecast();
      loadIconForecast();
      if (dmiSiteAvailable) loadDmiSite();
      else dmiLoading = false;
      loadYrSite();
      if (dmiAvailable) { loadDmiModel(); loadClimate(); }
      else { dmiModelLoading = false; climateLoading = false; }
      if (metAvailable) loadMetModel();
      else metModelLoading = false;
      loadEuropeanForecasts().then(() => { if (current()) loadGlobalForecasts(); });
      if (bbcAvailable) loadBbcForecast();
      else bbcLoading = false;
      loadHistoricalForecast();
      loadGraphHistory();
      loadActualHistory();
    });
    const graphHistoryTimer = setInterval(loadGraphHistory, 15 * 60_000);
    const actualHistoryTimer = setInterval(loadActualHistory, 15 * 60_000);
    return () => {
      active = false;
      controller.abort();
      graphRequest++;
      actualRequest++;
      loadOlderHistory = () => {};
      clearInterval(graphHistoryTimer);
      clearInterval(actualHistoryTimer);
    };
  });
</script>

<svelte:head>
  <title>Vejr {selectedStation ? `ved ${station.name}` : `i ${city.name}`}</title>
</svelte:head>

<header>
  <h1>Vejr {selectedStation ? `ved ${station.name}` : `i ${city.name}`}</h1>
  {#if selectedStation}
    <p>Stationsmålinger fra {station.name}. Prognoser og kommuneværdier vises for {city.name}, den valgte nærliggende by, og er ikke punktprognoser for stationen.</p>
  {/if}
  <p id="updated" role="status">
    {#if !hasDmiCoverage}
      DMI-stationsmålinger er ikke tilgængelige for {city.name}.
    {:else if error}
      Kunne ikke hente alle vejrdata: {error}
    {:else if weather}
      {#if weather.updatedAt}
        Stationsdata hentet {new Date(weather.updatedAt).toLocaleString('da-DK', { timeZone: city.timeZone ?? 'Europe/Copenhagen' })}
      {:else}
        Intet hentetidspunkt for stationsdata.
      {/if}
    {:else}
      Henter aktuelle vejrdata...
    {/if}
  </p>
  {#if dev}
    <p class="archive-notice" role="status">Vejrdata læses først fra databasen. Mangler data, forsøger serveren et livekald og gemmer et gyldigt svar til næste gang. Automatisk indsamling sker separat.</p>
  {/if}
  <Navigation {city} {station} {selectedStation} />
  <nav class="section-links" aria-label="Hop til afsnit">
    <a href="#hourly-title">Time for time</a>
    <a href="#comparison-title">Sammenlign</a>
    <a href="#weather-maps">Vejrkort</a>
  </nav>
</header>

<ForecastCharts
        onPeriodChange={requestOlderHistory}
        {historyErrors}
        {additionalForecastErrors}
        {graphHistory}
        {graphHistoryError}
        {graphHistoryLoading}
        {actualHistory}
        {actualHistoryError}
        {actualHistoryLoading}
        {longForecast}
        {ensembleError}
        {ensembleLoading}
        {dailyForecasts}
        {city}
        sources={forecastSources}
        metError={error || weather?.forecastError}
        yrError={yrError || yrSite?.forecast?.error}
        {yrLoading}
        {iconError}
        {iconLoading}
        dmiError={dmiError || dmiSite?.forecast?.error}
        {dmiLoading}
        {dmiModelError}
        {dmiModelLoading}
        {metModelError}
        {metModelLoading}
        knmiError={europeanForecasts?.knmi?.error}
        ukmoError={europeanForecasts?.ukmo?.error}
        ecmwfError={europeanForecasts?.ecmwf?.error}
        meteoFranceError={europeanForecasts?.meteofrance?.error}
        chmiError={europeanForecasts?.chmi?.error}
        {europeanError}
        {europeanLoading}
        gfsError={globalForecasts?.gfs?.error}
        gemError={globalForecasts?.gem?.error}
        jmaError={globalForecasts?.jma?.error}
        cmaError={globalForecasts?.cma?.error}
        {globalError}
        {globalLoading}
        bbcError={bbcError || bbcForecast?.staleError}
        {bbcLoading}
>
  {#snippet children(comparisonChart, comparisonInfo, comparisonErrors)}
<main>
  <OfficialWarnings {city} dmiWarnings={dmiSite?.warnings} yrWarnings={yrSite?.warnings}
    {dmiError} {yrError} {dmiLoading} {yrLoading} />
  <DailyVisualOverview {city} sources={forecastSources} loading={forecastLoading}
    selectedDate={selectedOverviewDate} onSelectDate={(date) => overviewSelection = { cityId: city.id, date }} />
  <SingleModelMeteogram {city} sources={forecastSources} loading={forecastLoading}
    selectedDate={selectedOverviewDate} celestial={yrSite?.celestial?.data} />
  {#key city.id}<PrecipitationNowcast {city} />{/key}
  {#if city.id === 'aarhus'}
    <RainAlert />
  {/if}
  <CollectionStatus />
  <div class="grid">
    <div class="comparison source-panel">
      <details>
        <summary>Prognosekilder · hentetider og opdatering</summary>
        <p>Opdatering spørger serveren igen; cache, arkiv og udbydernes ventetider respekteres. Et nyt upstream-kald er ikke garanteret.</p>
        <div class="source-grid">
          <SourceControl label="NOAA GEFS ensemble" timeZone={city.timeZone} {...controls.ensemble}
            items={[resourceItem('Ensemble', ensembleForecast, ensembleForecast)]} />
          <SourceControl label="DWD ICON" timeZone={city.timeZone} {...controls.icon}
            items={[resourceItem('ICON', iconForecast, iconForecast)]} />
          {#if hasMetNordicCoverage}<SourceControl label="MET Nordic" timeZone={city.timeZone} {...controls.metModel}
            items={[resourceItem('MET Nordic', metModel, metModel)]} />{/if}
          {#if hasDmiCoverage}<SourceControl label="DMI HARMONIE" timeZone={city.timeZone} {...controls.dmiModel}
            items={[resourceItem('HARMONIE', dmiModel, dmiModel)]} />{/if}
          {#if city.bbcId}<SourceControl label="BBC Weather" timeZone={city.timeZone} {...controls.bbc}
            items={[resourceItem('BBC', bbcForecast, bbcForecast)]} />{/if}
          <SourceControl label="Gemte timeprognoser" timeZone={city.timeZone} {...controls.historical}
            items={[{ label: 'Arkivsøgning' }]} />
        </div>
        <details>
          <summary>Europæiske modeller</summary>
          <p>Hver knap anmoder kun om den navngivne model. Én model opdateres ad gangen i gruppen.</p>
          {#if controls.european?.error}<p role="status">{controls.european.error}</p>{/if}
          <div class="source-grid">
            {#each europeanModels as [key, id, label] (id)}
              <SourceControl {label} timeZone={city.timeZone} loading={controls.european?.loading}
                refresh={() => refreshModel('european', id)}
                items={[resourceItem(label, sourceResults.european?.[key], europeanForecasts?.[key])]} />
            {/each}
          </div>
        </details>
        <details>
          <summary>Globale modeller</summary>
          <p>Hver knap anmoder kun om den navngivne model. Én model opdateres ad gangen i gruppen.</p>
          {#if controls.global?.error}<p role="status">{controls.global.error}</p>{/if}
          <div class="source-grid">
            {#each globalModels as [key, id, label] (id)}
              <SourceControl {label} timeZone={city.timeZone} loading={controls.global?.loading || controls.european?.loading}
                refresh={() => refreshModel('global', id)}
                items={[resourceItem(label, sourceResults.global?.[key], globalForecasts?.[key])]} />
            {/each}
          </div>
        </details>
      </details>
    </div>
    {#if hasDmiCoverage && station}
      <article class="card full">
      <div class="card-header">
        <h2>Observationer fra {station.name}</h2>
        <small>DMI: {station.name}, station {station.id}</small>
      </div>
      <div class="card-body observation-layout">
        <div>
          <div class="temperature">{formatNumber(weather?.observations.temp_dry?.value)} °C</div>
          <p class="observation-time">{formatObserved(weather?.observations.temp_dry)}</p>
          <p class="source-note">Målingerne er fra station {station.name}, ikke nødvendigvis fra {city.name}. Observationer er rå målinger og kan afvige fra vejret lokalt. Stationer måler ikke nødvendigvis alle parametre.</p>
          {#if weather?.observationError}<p class="source-note" role="status">Stationsmålinger kunne ikke hentes: {weather.observationError}</p>{/if}
        </div>
        <div class="metrics">
          <div class="metric"><span>Nedbør, seneste time</span><strong>{formatNumber(weather?.observations.precip_past1h?.value)} mm</strong><small>{formatObserved(weather?.observations.precip_past1h)}</small></div>
          <div class="metric"><span>Vind</span><strong>{formatNumber(weather?.observations.wind_speed?.value)} m/s{weather?.observations.wind_dir?.value != null ? ` · ${formatNumber(weather.observations.wind_dir.value, 0)}°` : ''}</strong><small>{formatObserved(weather?.observations.wind_speed)}</small></div>
          <div class="metric"><span>Vindstød, seneste time</span><strong>{formatNumber(weather?.observations.wind_gust_always_past1h?.value)} m/s</strong><small>{formatObserved(weather?.observations.wind_gust_always_past1h)}</small></div>
          <div class="metric"><span>Luftfugtighed</span><strong>{formatNumber(weather?.observations.humidity?.value)} %</strong><small>{formatObserved(weather?.observations.humidity)}</small></div>
          <div class="metric"><span>Lufttryk ved havniveau</span><strong>{formatNumber(weather?.observations.pressure_at_sea?.value)} hPa</strong><small>{formatObserved(weather?.observations.pressure_at_sea)}</small></div>
          <div class="metric"><span>Dugpunkt</span><strong>{formatNumber(weather?.observations.temp_dew?.value)} °C</strong><small>{formatObserved(weather?.observations.temp_dew)}</small></div>
        </div>
      </div>
      </article>
    {:else}
      <article class="card full">
        <div class="card-header"><h2>DMI-stationsmålinger</h2><small>Ikke tilgængelige for {city.name}</small></div>
        <div class="card-body"><p>DMI’s observationsnet dækker ikke {city.name}. Der vises derfor ingen danske stationsmålinger som lokale observationer.</p></div>
      </article>
    {/if}

    <div class="comparison">
      <SourceControl label="MET Norway prognose" timeZone={city.timeZone} refresh={controls.forecast?.refresh}
        loading={controls.weather?.loading} error={controls.forecast?.error || controls.weather?.error}
        items={[{ label: 'MET-prognose', time: weather?.forecastRetrievedAt, error: sourceResults.weather?.forecastError, retained: Boolean(weather?.forecastAll?.length) }]} />
      {#if hasDmiCoverage}
        <SourceControl label="DMI stationsmålinger" timeZone={city.timeZone} refresh={controls.observations?.refresh}
          loading={controls.weather?.loading} error={controls.observations?.error || controls.weather?.error}
          items={[{ label: 'Samlet konservativ hentetid (ældste kendte parameter)', time: weather?.updatedAt, error: sourceResults.weather?.observationError, retained: Boolean(weather?.observations && sourceResults.weather?.observationError) }]} />
      {/if}
    </div>
    <div class="comparison">
      <TodayTomorrow {city} sources={forecastSources} {climate} {climateLoading} {climateError} {forecastLoading} {forecastErrors} {historicalForecast} {historicalLoading} {historicalError} onchartkeydown={scrollHourlyForecast} />
      {#if hasDmiCoverage}
        {#if controls.climate?.error || sourceResults.climate?.error}<p role="status">DMI kommuneværdier: {controls.climate?.error || sourceResults.climate?.error}</p>{/if}
        <div class="source-grid">
        {#each climateResources as [id, label] (id)}
          <SourceControl {label} timeZone={city.timeZone} loading={controls.climate?.loading}
            error={controls[`climate:${id}`]?.error} refresh={() => refreshResource('climate', id)}
            items={[resourceItem(label, sourceResults.climate?.[id], climate?.[id])]} />
        {/each}
        </div>
        <DmiClimate {city} {climate} loading={climateLoading && !climate} error={climate ? null : climateError} />
      {/if}
    </div>

    {#if hasDmiSite}
      <div class="comparison">
        {#if controls.dmi?.error || sourceResults.dmi?.error}<p role="status">DMI webdata: {controls.dmi?.error || sourceResults.dmi?.error}</p>{/if}
        <div class="source-grid">
          {#each dmiResources.filter(([id]) => !id.startsWith('sea-') || city.id === 'aarhus') as [id, label] (id)}
            <SourceControl {label} timeZone={city.timeZone} loading={controls.dmi?.loading}
              error={controls[`dmi:${id}`]?.error} refresh={() => refreshResource('dmi', id)}
              items={[resourceItem(label, selectedResource(sourceResults.dmi, id), selectedResource(dmiSite, id))]} />
          {/each}
        </div>
        <DmiOverview {city} site={dmiSite} loading={dmiLoading && !dmiSite} error={dmiSite ? null : dmiError} {today} />
      </div>
    {/if}

    <div class="comparison">
      {#if controls.yr?.error || sourceResults.yr?.error}<p role="status">Yr webdata: {controls.yr?.error || sourceResults.yr?.error}</p>{/if}
      <div class="source-grid">
        {#each yrResources as [id, label] (id)}
          <SourceControl {label} timeZone={city.timeZone} loading={controls.yr?.loading}
            error={controls[`yr:${id}`]?.error} refresh={() => refreshResource('yr', id)}
            items={[resourceItem(label, sourceResults.yr?.[id], yrSite?.[id])]}
            note={id === 'celestial' ? 'Genlæser arkivet, ikke Yr direkte. Hentetider findes pr. hændelse i oversigten.' : null} />
        {/each}
      </div>
      <YrOverview {city} site={yrSite} loading={yrLoading && !yrSite} error={yrSite ? null : yrError} />
    </div>

    <div class="comparison">
      <details class="history-controls">
        <summary>Grafhistorik · opdater arkivsøgninger</summary>
        <div class="source-grid">
          <SourceControl label="Prognosehistorik" timeZone={city.timeZone} refresh={controls.graph?.refresh}
            loading={graphHistoryLoading} error={graphHistoryError} items={[{ label: 'Arkivsøgning' }]} />
          <SourceControl label="Målehistorik" timeZone={city.timeZone} refresh={controls.actual?.refresh}
            loading={actualHistoryLoading} error={actualHistoryError} items={[{ label: 'Arkivsøgning' }]} />
        </div>
      </details>
      {@render comparisonChart()}
    </div>

    <article class="card full">
      <div class="card-header"><h2>21-dages prognose</h2><small>MET Norway</small></div>
      <div class="card-body">
        <SourceControl label="MET langtidsprognose" timeZone={city.timeZone} {...controls.long}
          items={[{ label: '21 dage', time: longForecast?.retrievedAt }]} />
        <p class="chart-note">Usikker langtidsprognose · hver søjle dækker 24 timer · risiko = over 0,5 mm{longForecast?.updatedAt ? ` · udgivet ${formatPeriod(longForecast.updatedAt)}` : ''}</p>
        {#if longForecastError && !longForecast}
          <div class="error" role="status">{longForecastError}</div>
        {:else if !longForecast}
          <div class="error">Henter langtidsprognose...</div>
        {:else if longForecast.periods.length === 0}
          <div class="error">Ingen langtidsprognose tilgængelig.</div>
        {:else}
          <DailyRangeChart days={longForecastDays} label={`21-dages prognose for ${city.name} fra MET Norway`} />
        {/if}
      </div>
    </article>

    <article class="card full">
      <div class="card-header"><h2>Vejrudsigt de kommende dage</h2><small>MET Norway</small></div>
      <div class="card-body">
        {#if error && !weather}
          <div class="error">Prognosen kunne ikke hentes.</div>
        {:else if !weather}
          <div class="error">Henter prognose...</div>
        {:else if weather.dailyForecast.length === 0}
          <div class="error">Ingen prognose tilgængelig.</div>
        {:else}
          <DailyRangeChart days={comingDays} label={`Laveste og højeste temperatur de kommende dage for ${city.name}`} />
        {/if}
      </div>
    </article>

    <div class="comparison" id="weather-maps">{#key city.id}<WeatherMaps {city} />{/key}</div>

    <article class="card full">
      <div class="card-header"><h2>Meteogram</h2><small>Yr / Norsk Meteorologisk Institutt</small></div>
      <img class="weather-image" src={`https://www.yr.no/nb/innhold/2-${city.yrId}/meteogram.svg`} alt={`Meteogram for ${city.name}`} />
      <div class="card-body links">
        <a href={`https://www.yr.no/nb/v%C3%A6rvarsel/daglig-tabell/2-${city.yrId}`}>Se hele vejrudsigten for {city.name} hos Yr</a>
        {#if city.id === 'aarhus'}
        <a href="https://www.yr.no/nb/v%C3%A6rvarsel/graf/2-2624652/Danmark/Region%20Midtjylland/Aarhus%20Kommune/%C3%85rhus">Vejrudsigt som graf hos Yr</a>
        <a href="https://www.yr.no/nb/21-dagersvarsel/2-2624652/Danmark/Region%20Midtjylland/Aarhus%20Kommune/%C3%85rhus">21-dages prognose hos Yr</a>
        <a href="https://www.yr.no/nb/detaljer/graf/2-2624652/Danmark/Region%20Midtjylland/Aarhus%20Kommune/%C3%85rhus">Detaljeret graf hos Yr</a>
        <a href="https://www.yr.no/nb/utskrift/v%C3%A6rvarsel/2-2624652/Danmark/Region%20Midtjylland/%C3%85rhus/%C3%85rhus">Udskriv prognosen fra Yr (PDF)</a>
        <a href="https://www.dmi.dk/lokation/show/DK/2624652/Aarhus/">DMI's vejrudsigt for Aarhus</a>
        <a href="https://www.dmi.dk/lokationarkiv/show/DK/2624652/Aarhus/#arkiv">DMI's vejrarkiv for Aarhus</a>
        <a href="https://vejr.tv2.dk/vejr/aarhus-2624652">TV 2 Vejrs prognose for Aarhus</a>
        {/if}
      </div>
    </article>
  </div>

  {#if hasDmiCoverage}
  <section class="climate">
    <h2>Klimakort fra DMI</h2>
    <p>Dagskort for <time datetime={data.climate.date}>{data.climate.date}</time>. Et kort kan mangle, hvis DMI endnu ikke har offentliggjort det.</p>
    <div class="grid">
      {#each data.climate.maps as map (map.id)}
        <article class="card">
          <div class="card-header"><h3>{map.name}</h3></div>
          {#if failedMaps.includes(map.id)}
            <div class="error" role="status">Kortet er ikke tilgængeligt fra DMI.</div>
          {:else}
            <img class="weather-image" src={map.url} alt={`${map.name} kort`} loading="lazy" onerror={() => failedMaps = [...failedMaps, map.id]} />
          {/if}
        </article>
      {/each}
    </div>
  </section>
  {/if}
  <section class="bottom-box" aria-labelledby="info-title">
    <h2 id="info-title">Information og kilder</h2>
    {@render comparisonInfo()}
  <footer>
    <p>DMI-observationer vises kun for danske steder inden for DMI’s dækning. Prognoser: Meteorologisk institutt (MET Norway), bearbejdet til time- og døgnvisning.
      Data er udgivet under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>;
      se også <a href="https://api.met.no/doc/License">MET Norways datalicens</a> og
      <a href="https://www.dmi.dk/friedata/dokumentation/terms-of-use">DMI's brugsvilkår</a>.</p>
  </footer>
  </section>
  <section class="bottom-box errors-box" aria-labelledby="errors-title">
    <h2 id="errors-title">Fejl og datavarsler</h2>
    {@render comparisonErrors()}
    {#if longForecastError}<p role="status">MET Norway langtidsprognose: {longForecastError}</p>{/if}
    {#if climateError}<p role="status">DMI kommuneværdier: {climateError}</p>{/if}
    {#if climate?.error}<p role="status">DMI kommuneværdier: {climate.error}</p>{/if}
    {#each [climate?.mean_temp?.error, climate?.acc_precip?.error, climate?.mean_wind_speed?.error].filter(Boolean) as climateValueError}
      <p role="status">DMI kommuneværdier: {climateValueError}</p>
    {/each}
    {#each dailyForecasts.filter((source) => source.data.dailyError) as source (source.id)}
      <p role="status">{source.label}: døgnprognosen kunne ikke fortolkes: {source.data.dailyError}</p>
    {/each}
    {#if historicalError}<p role="status">Gemte timeprognoser: {historicalError}</p>{/if}
    {#if weather?.observationError}<p role="status">Stationsmålinger: {weather.observationError}</p>{/if}
    {#if bbcForecast?.staleError && bbcForecast.retrievedAt}<p role="status">BBC: Seneste gemte prognose hentet {formatPeriod(bbcForecast.retrievedAt)}.</p>{/if}
    {#if bbcForecast?.points?.length && !bbcForecast.points.some((point) => Date.parse(point.time) >= Math.floor(Date.now() / 3600000) * 3600000)}
      <p role="status">Den gemte BBC-prognose indeholder ingen aktuelle eller fremtidige tidspunkter.</p>
    {/if}
    {#if failedMaps.length}<p role="status">DMI-klimakort kunne ikke hentes: {failedMaps.join(', ')}.</p>{/if}
    {#if dmiSite?.location?.error}<p role="status">DMI regionaludsigt: {dmiSite.location.error}</p>{/if}
    {#if dmiSite?.warnings?.error}<p role="status">DMI varsler: {dmiSite.warnings.error}</p>{/if}
    {#if dmiSite?.seaLevel?.error}<p role="status">DMI vandstand: {dmiSite.seaLevel.error}</p>{/if}
    {#if dmiSite?.seaLevel?.data?.observations?.error}<p role="status">DMI vandstandsmålinger: {dmiSite.seaLevel.data.observations.error}</p>{/if}
    {#if dmiSite?.seaLevel?.data?.forecast?.error}<p role="status">DMI vandstandsprognose: {dmiSite.seaLevel.data.forecast.error}</p>{/if}
    {#if yrSite?.warnings?.error}<p role="status">Yr varsler: {yrSite.warnings.error}</p>{/if}
    {#if yrSite?.celestial?.error}<p role="status">Yr sol og måne: {yrSite.celestial.error}</p>{/if}
    {#each Object.values(localErrors).flat() as localError}
      <p role="status">{localError}</p>
    {/each}
  </section>
</main>
  {/snippet}
</ForecastCharts>

<style>
  :global(:root) { color-scheme: dark; --bg: #07111f; --panel: #101d2f; --panel-2: #15273d; --border: #253a55; --text: #edf5ff; --muted: #9fb0c7; }
  :global(*) { box-sizing: border-box; }
  :global(body) { margin: 0; min-height: 100vh; font: 16px/1.45 Segoe UI, Arial, sans-serif; color: var(--text); background: linear-gradient(145deg, var(--bg), #0c2540); }
  header { max-width: 1160px; margin: 0 auto; padding: 1.25rem 1.25rem .75rem; }
  h1, h2, h3, p { margin-top: 0; }
  h1 { margin-bottom: .25rem; }
  header p { color: var(--muted); }
  header .archive-notice { color: #ffd78c; font-size: .9rem; }
  .section-links { display: flex; flex-wrap: wrap; gap: .75rem; margin-top: 1rem; }
  .section-links a { color: #a9d8ff; }
  main { max-width: 1160px; margin: 0 auto; padding: 0 1.25rem 3rem; }
  .grid { display: grid; grid-template-columns: repeat(12, 1fr); gap: 1rem; }
  .card { grid-column: span 4; min-width: 0; overflow: hidden; border: 1px solid var(--border); border-radius: 14px; background: rgba(16, 29, 47, .96); box-shadow: 0 14px 38px rgba(0, 0, 0, .18); }
  .card.wide { grid-column: span 8; }
  .card.full { grid-column: 1 / -1; }
  .comparison { grid-column: 1 / -1; min-width: 0; }
  .source-panel { padding: .8rem 1rem; border: 1px solid var(--border); border-radius: 12px; background: var(--panel); }
  .source-panel summary { cursor: pointer; font-weight: 600; }
  .source-panel p { margin: .6rem 0; color: var(--muted); font-size: .85rem; }
  .source-panel details details { margin-top: .75rem; }
  .source-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: .5rem; margin-top: .6rem; }
  .history-controls { margin: .75rem 0; color: var(--muted); font-size: .85rem; }
  .history-controls summary { cursor: pointer; }
  .card h2, .card h3 { margin: 0; }
  .card-header { display: flex; align-items: center; justify-content: space-between; padding: .9rem 1rem; border-bottom: 1px solid var(--border); }
  .card-header small { color: var(--muted); }
  .card-body { padding: 1rem; }
  .temperature { font-size: 4.5rem; line-height: 1; font-weight: 700; }
  .observation-layout { display: grid; grid-template-columns: minmax(180px, 1fr) 3fr; gap: 1rem; }
  .metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .75rem; }
  .metric { padding: .75rem; border-radius: 10px; background: var(--panel-2); }
  .metric span { display: block; color: var(--muted); font-size: .85rem; }
  .metric strong { display: block; margin-top: .15rem; font-size: 1.25rem; }
  .metric small, .observation-time, .source-note { color: var(--muted); font-size: .8rem; }
  .observation-time { margin: .4rem 0 1rem; }
  .source-note { margin: 1rem 0 0; }
  .chart-note { margin: 0 0 .6rem; color: var(--muted); font-size: .8rem; }
  .weather-image { display: block; width: 100%; min-height: 240px; object-fit: contain; background: #edf4f7; }
  .bottom-box { margin-top: 1.25rem; padding: 1rem; border: 1px solid var(--border); border-radius: 14px; background: var(--panel); }
  .bottom-box h2 { margin: 0 0 .75rem; }
  .errors-box { border-left: 3px solid #ffd78c; }
  .error { min-height: 120px; display: grid; place-items: center; color: var(--muted); text-align: center; }
  .climate { margin-top: 2rem; }
  .climate > p, .card-body > p { color: var(--muted); }
  .links { display: flex; flex-wrap: wrap; gap: 1rem; }
  .links a { color: #a9d8ff; }
  footer { margin-top: 2rem; color: var(--muted); font-size: .85rem; }
  footer a { color: #a9d8ff; }
  @media (max-width: 900px) { .card, .card.wide { grid-column: span 6; } .card.full { grid-column: 1 / -1; } .observation-layout { grid-template-columns: 1fr; } .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @media (max-width: 620px) { .card, .card.wide, .card.full { grid-column: 1 / -1; } .temperature { font-size: 3.5rem; } }
</style>
