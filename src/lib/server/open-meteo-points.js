export function parseOpenMeteoPoints(data) {
  const hourly = data.hourly;
  const fields = ['time', 'temperature_2m', 'apparent_temperature', 'precipitation', 'wind_speed_10m', 'cloud_cover', 'relative_humidity_2m', 'pressure_msl'];
  if (!hourly || fields.some((field) => !Array.isArray(hourly[field]) || hourly[field].length !== hourly.time?.length)) {
    throw new Error('Open-Meteo returnerede et ugyldigt prognosesvar');
  }
  if (hourly.time.length === 0) {
    throw new Error('Open-Meteo returnerede ingen prognosepunkter');
  }
  if (data.hourly_units?.time !== 'unixtime' ||
      data.hourly_units?.temperature_2m !== '°C' ||
      data.hourly_units?.apparent_temperature !== '°C' ||
      data.hourly_units?.precipitation !== 'mm' ||
      data.hourly_units?.wind_speed_10m !== 'm/s' ||
      data.hourly_units?.cloud_cover !== '%' ||
      data.hourly_units?.relative_humidity_2m !== '%' ||
      data.hourly_units?.pressure_msl !== 'hPa') {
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
