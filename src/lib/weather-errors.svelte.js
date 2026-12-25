import { getContext } from 'svelte';

export const weatherErrorsContext = Symbol('weather-errors');

export function reportWeatherErrors(key, getErrors) {
  const errors = getContext(weatherErrorsContext);
  if (!errors) return;
  $effect(() => {
    errors[key] = getErrors().filter(Boolean);
    return () => { delete errors[key]; };
  });
}
