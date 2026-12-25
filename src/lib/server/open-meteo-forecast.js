import { parseOpenMeteoDaily, parseOpenMeteoPoints } from './open-meteo-points.js';
import { fetchArchivedWeather, isWeatherArchiveOnly } from './raw-weather-fetch.js';
import { openMeteoCache } from './open-meteo-cache.js';

const cacheDuration = 30 * 60 * 1000;

// Forecast API variables documented for the generic and selected model APIs.
export const openMeteoHourlyVariables = [
  'temperature_2m', 'relative_humidity_2m', 'dew_point_2m', 'apparent_temperature',
  'precipitation_probability', 'precipitation', 'rain', 'showers', 'snowfall', 'hail',
  'snow_depth', 'snow_depth_water_equivalent', 'weather_code', 'pressure_msl', 'surface_pressure',
  'cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'cloud_cover_2m',
  'visibility', 'cloud_base', 'cloud_top', 'evapotranspiration', 'et0_fao_evapotranspiration',
  'vapour_pressure_deficit', 'wind_speed_10m', 'wind_speed_50m', 'wind_speed_80m',
  'wind_speed_100m', 'wind_speed_120m', 'wind_speed_150m', 'wind_speed_180m',
  'wind_speed_200m', 'wind_speed_250m', 'wind_speed_300m', 'wind_speed_350m',
  'wind_speed_450m', 'wind_direction_10m', 'wind_direction_50m', 'wind_direction_80m',
  'wind_direction_100m', 'wind_direction_120m', 'wind_direction_150m', 'wind_direction_180m',
  'wind_direction_200m', 'wind_direction_250m', 'wind_direction_300m', 'wind_direction_350m',
  'wind_direction_450m', 'wind_gusts_10m', 'surface_temperature', 'temperature_50m',
  'temperature_80m', 'temperature_100m', 'temperature_120m', 'temperature_150m',
  'temperature_180m', 'temperature_200m', 'temperature_250m', 'temperature_300m',
  'soil_temperature_0cm', 'soil_temperature_6cm', 'soil_temperature_18cm',
  'soil_temperature_54cm', 'soil_moisture_0_to_1cm', 'soil_moisture_1_to_3cm',
  'soil_moisture_3_to_9cm', 'soil_moisture_9_to_27cm', 'soil_moisture_27_to_81cm',
  'uv_index', 'uv_index_clear_sky', 'is_day', 'sunshine_duration', 'wet_bulb_temperature_2m',
  'total_column_integrated_water_vapour', 'cape', 'lifted_index', 'convective_inhibition',
  'freezing_level_height', 'boundary_layer_height', 'lightning_potential', 'updraft',
  'convective_cloud_base', 'convective_cloud_top', 'snowfall_height',
  'shortwave_radiation', 'direct_radiation', 'diffuse_radiation', 'direct_normal_irradiance',
  'global_tilted_irradiance', 'terrestrial_radiation', 'shortwave_radiation_instant',
  'direct_radiation_instant', 'diffuse_radiation_instant', 'direct_normal_irradiance_instant',
  'global_tilted_irradiance_instant', 'terrestrial_radiation_instant'
].join(',');

export const openMeteoDailyVariables = [
  'weather_code', 'temperature_2m_max', 'temperature_2m_min', 'temperature_2m_mean',
  'apparent_temperature_max', 'apparent_temperature_min', 'apparent_temperature_mean',
  'uv_index_max', 'uv_index_clear_sky_max', 'sunrise', 'sunset', 'daylight_duration',
  'sunshine_duration', 'moonrise', 'moonset', 'moon_phase', 'rain_sum', 'showers_sum',
  'snowfall_sum', 'snowfall_water_equivalent_sum', 'precipitation_sum', 'precipitation_hours',
  'precipitation_probability_max', 'precipitation_probability_mean', 'precipitation_probability_min',
  'wind_speed_10m_max', 'wind_speed_10m_mean', 'wind_speed_10m_min', 'wind_gusts_10m_max',
  'wind_gusts_10m_mean', 'wind_gusts_10m_min', 'wind_direction_10m_dominant',
  'shortwave_radiation_sum', 'et0_fao_evapotranspiration', 'et0_fao_evapotranspiration_sum',
  'cape_mean', 'cape_max', 'cape_min', 'cloud_cover_mean', 'cloud_cover_max', 'cloud_cover_min',
  'dew_point_2m_mean', 'dew_point_2m_max', 'dew_point_2m_min',
  'growing_degree_days_base_0_limit_50', 'leaf_wetness_probability_mean',
  'relative_humidity_2m_mean', 'relative_humidity_2m_max', 'relative_humidity_2m_min',
  'pressure_msl_mean', 'pressure_msl_max', 'pressure_msl_min', 'surface_pressure_mean',
  'surface_pressure_max', 'surface_pressure_min', 'updraft_max', 'visibility_mean',
  'visibility_min', 'visibility_max', 'wet_bulb_temperature_2m_mean',
  'wet_bulb_temperature_2m_max', 'wet_bulb_temperature_2m_min', 'vapour_pressure_deficit_max'
].join(',');

export function createOpenMeteoForecastClient(model, modelName, fetchImpl = fetchArchivedWeather, now = () => Date.now(), persistentCache = fetchImpl === fetchArchivedWeather ? openMeteoCache : undefined, forecastDays = 16) {
  const cache = new Map();
  const pending = new Map();

  return async function fetchForecast(location) {
    const archiveOnly = isWeatherArchiveOnly();
    const key = `${location.lat},${location.lon}`;
    const previous = archiveOnly ? undefined : cache.get(key);
    if (previous && now() >= previous.cachedAt && now() - previous.cachedAt < cacheDuration) return previous.forecast;
    if (!archiveOnly && pending.has(key)) return pending.get(key);

    const request = (async () => {
      const url = new URL('https://api.open-meteo.com/v1/forecast');
      url.search = new URLSearchParams({
        latitude: String(location.lat),
        longitude: String(location.lon),
        hourly: openMeteoHourlyVariables,
        daily: openMeteoDailyVariables,
        models: model,
        temperature_unit: 'celsius',
        precipitation_unit: 'mm',
        wind_speed_unit: 'ms',
        timeformat: 'unixtime',
        timezone: 'UTC',
        forecast_days: String(forecastDays)
      });

      const cached = persistentCache?.get(url.href, now(), cacheDuration);
      if (cached) {
        if (!archiveOnly) cache.set(key, cached);
        return cached.forecast;
      }
      if (!archiveOnly) persistentCache?.assertAvailable(now());
      const response = await fetchImpl(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(20_000)
      });
      if (!response.ok) {
        if (response.status === 429 && fetchImpl !== fetchArchivedWeather) {
          persistentCache?.recordRateLimit(now(), response.headers.get('retry-after'));
        }
        throw new Error(`Open-Meteo svarede med HTTP ${response.status}`);
      }
      const data = await response.json();
      const points = parseOpenMeteoPoints(data);
      const daily = parseOpenMeteoDaily(data);
      if (!points.some((point) => [
        point.temperature, point.apparentTemperature, point.precipitation, point.windSpeed,
        point.cloudCover, point.humidity, point.pressure
      ].some(Number.isFinite))) {
        throw new Error(`${modelName} har ingen prognoseværdier for stedet`);
      }
      const forecast = {
        points,
        ...daily,
        retrievedAt: response.headers.get('x-weather-source-fetched-at') ?? new Date(now()).toISOString()
      };
      const cachedAt = now();
      const replayedFromArchive = archiveOnly && response.headers.has('x-weather-source-fetched-at');
      if (!replayedFromArchive) persistentCache?.set(url.href, cachedAt, forecast);
      if (!archiveOnly) cache.set(key, { forecast, cachedAt });
      return forecast;
    })();

    if (archiveOnly) return request;
    pending.set(key, request);
    try {
      return await request;
    } finally {
      pending.delete(key);
    }
  };
}
