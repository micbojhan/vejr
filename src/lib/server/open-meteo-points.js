export function parseOpenMeteoPoints(data) {
  const hourly = data.hourly;
  const fields = ['time', 'temperature_2m', 'apparent_temperature', 'precipitation', 'wind_speed_10m', 'cloud_cover', 'relative_humidity_2m', 'pressure_msl'];
  if (!hourly || fields.some((field) => !Array.isArray(hourly[field]) || hourly[field].length !== hourly.time?.length)) {
    throw new Error('Open-Meteo returnerede et ugyldigt prognosesvar');
  }
  if (hourly.time.length === 0) {
    throw new Error('Open-Meteo returnerede ingen prognosepunkter');
  }
  const expectedUnits = {
    time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C',
    precipitation: 'mm', wind_speed_10m: 'm/s', cloud_cover: '%',
    relative_humidity_2m: '%', pressure_msl: 'hPa'
  };
  for (const [field, expected] of Object.entries(expectedUnits)) {
    if (data.hourly_units?.[field] === expected) continue;
    if (data.hourly_units?.[field] === 'undefined' && hourly[field].every((value) => value === null)) continue;
    throw new Error('Open-Meteo returnerede uventede enheder');
  }

  return hourly.time.map((time, index) => {
    if (!Number.isFinite(time) || time % 3600 !== 0 || (index > 0 && time <= hourly.time[index - 1])) {
      throw new Error('Open-Meteo returnerede et ugyldigt tidspunkt');
    }
    for (const field of fields.slice(1)) {
      if (hourly[field][index] !== null && !Number.isFinite(hourly[field][index])) {
        throw new Error(`Open-Meteo returnerede en ugyldig værdi for ${field}`);
      }
    }
    const nextHour = hourly.time[index + 1] === time + 3600;
    return {
      time: new Date(time * 1000).toISOString(),
      temperature: hourly.temperature_2m[index] ?? null,
      apparentTemperature: hourly.apparent_temperature[index] ?? null,
      windSpeed: hourly.wind_speed_10m[index] ?? null,
      cloudCover: hourly.cloud_cover[index] ?? null,
      humidity: hourly.relative_humidity_2m[index] ?? null,
      pressure: hourly.pressure_msl[index] ?? null,
      precipitation: nextHour ? hourly.precipitation[index + 1] ?? null : null
    };
  });
}

class InvalidDailyForecast extends Error {}

export function parseOpenMeteoDaily(data) {
  try {
    return parseDaily(data);
  } catch (error) {
    if (!(error instanceof InvalidDailyForecast)) throw error;
    return { daily: [], dailyError: error.message };
  }
}

function parseDaily(data) {
  const daily = data.daily;
  if (daily === undefined || daily === null) {
    throw new InvalidDailyForecast('Open-Meteo returnerede ingen dagsprognose');
  }
  if (typeof daily !== 'object' || Array.isArray(daily) || !Array.isArray(daily.time)) {
    throw new InvalidDailyForecast('Open-Meteo returnerede et ugyldigt dagsprognosesvar');
  }
  if (data.daily_units !== undefined &&
      (!data.daily_units || typeof data.daily_units !== 'object' || Array.isArray(data.daily_units))) {
    throw new InvalidDailyForecast('Open-Meteo returnerede ugyldige dagsenheder');
  }
  if (data.daily_units?.time !== undefined && data.daily_units.time !== 'unixtime') {
    throw new InvalidDailyForecast('Open-Meteo returnerede uventede dagsenheder');
  }

  const fields = Object.keys(daily).filter((field) => field !== 'time');
  for (const field of fields) {
    if (!Array.isArray(daily[field]) || daily[field].length !== daily.time.length) {
      throw new InvalidDailyForecast(`Open-Meteo returnerede en ugyldig dagsserie for ${field}`);
    }
  }

  for (let index = 0; index < daily.time.length; index++) {
    const time = daily.time[index];
    if (!Number.isSafeInteger(time) || !Number.isFinite(new Date(time * 1000).getTime()) || time % 86400 !== 0 ||
        (index > 0 && time <= daily.time[index - 1])) {
      throw new InvalidDailyForecast('Open-Meteo returnerede et ugyldigt dagstidspunkt');
    }
    for (const field of fields) {
      const value = daily[field][index];
      if (value !== null && !Number.isFinite(value)) {
        throw new InvalidDailyForecast(`Open-Meteo returnerede en ugyldig dagsværdi for ${field}`);
      }
    }
  }

  return {
    daily: daily.time.map((time, index) => ({
      time: new Date(time * 1000).toISOString(),
      ...Object.fromEntries(fields.map((field) => [field, daily[field][index]]))
    })),
    ...(data.daily_units === undefined ? {} : { dailyUnits: data.daily_units }),
    ...(data.timezone === undefined ? {} : { timezone: data.timezone }),
    ...(data.timezone_abbreviation === undefined ? {} : { timezoneAbbreviation: data.timezone_abbreviation }),
    ...(data.utc_offset_seconds === undefined ? {} : { utcOffsetSeconds: data.utc_offset_seconds })
  };
}
