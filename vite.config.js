import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    sveltekit({ adapter: adapter() }),
    {
      name: 'weather-collector',
      apply: 'serve',
      configureServer(server) {
        server.middlewares.use('/api', (_request, response) => {
          response.statusCode = 503;
          response.end('Vejrdata er midlertidigt utilgængelige under omlægningen til databasecache.');
        });
        let stop;
        let closed = false;
        server.httpServer?.once('listening', async () => {
          try {
            const { startWeatherCollector } = await server.ssrLoadModule('/src/lib/server/weather-collector.js');
            if (!closed) {
              // Indsamling er midlertidigt sat på pause under omlægningen.
              console.info(process.env.WEATHER_COLLECTION_ENABLED === '0'
                ? 'Automatisk vejrindsamling er slået fra; historikoprydning er aktiv.'
                : 'Automatisk vejrindsamling er startet; rådata gemmes med tilfældigt forskudte indsamlinger omkring hver time.');
            }
          } catch (error) {
            console.error('Kunne ikke starte vejrindsamling:', error);
          }
        });
        server.httpServer?.once('close', () => {
          closed = true;
          stop?.();
        });
      }
    }
  ]
});
