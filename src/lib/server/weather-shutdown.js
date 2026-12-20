export function registerWeatherShutdown(stop, processObject = process, logger = console) {
  let stopping = false;

  function shutdown() {
    if (stopping) return;
    stopping = true;
    const reminder = setInterval(() => {
      logger.error('Vejrindsamlingen afventer stadig afslutning under nedlukning.');
    }, 60_000);
    Promise.resolve()
      .then(stop)
      .catch((error) => {
        logger.error('Vejrindsamlingen kunne ikke afsluttes:', error);
        processObject.exitCode = 1;
      })
      .finally(() => clearInterval(reminder));
  }

  processObject.once('SIGTERM', shutdown);
  processObject.once('SIGINT', shutdown);
  processObject.once('sveltekit:shutdown', shutdown);
}
