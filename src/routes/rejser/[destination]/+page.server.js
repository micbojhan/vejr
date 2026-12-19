import { error } from '@sveltejs/kit';
import { destinations } from '../../../lib/destinations.js';

export function load({ params }) {
  if (!Object.hasOwn(destinations, params.destination)) {
    error(404, 'Rejsemålet findes ikke');
  }

  return { destination: destinations[params.destination] };
}
