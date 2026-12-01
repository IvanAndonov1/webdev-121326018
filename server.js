require('dotenv').config();

const { loadConfig } = require('./src/config');
const { logUnexpectedError } = require('./src/logging');

const DATABASE_RETRY_DELAY_MS = 5000;

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function initializeDatabaseUntilReady({
  initializeDatabase,
  seedDevelopmentData,
  readiness,
  retryDelayMs = DATABASE_RETRY_DELAY_MS,
}) {
  let retryAttempt = 0;
  while (!readiness.initialized) {
    try {
      await initializeDatabase();
      if (seedDevelopmentData) await seedDevelopmentData();
      readiness.initialized = true;
    } catch (error) {
      retryAttempt += 1;
      logUnexpectedError(error, {
        event: 'database_initialization_failed',
        retryAttempt,
      });
      await wait(retryDelayMs);
    }
  }
}

async function start() {
  const config = loadConfig();
  const { createApp } = require('./src/app');
  const { initializeDatabase, seedDevelopmentData } = require('./src/db');

  const readiness = { initialized: false };
  const app = createApp({ isDatabaseInitialized: () => readiness.initialized });
  const port = config.port;
  const server = app.listen(port);
  await new Promise((resolve, reject) => {
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    server.once('listening', onListening);
    server.once('error', onError);
  });
  console.log(`StudySync listening on port ${port}.`);

  void initializeDatabaseUntilReady({
    initializeDatabase,
    seedDevelopmentData: config.nodeEnv === 'production' ? null : seedDevelopmentData,
    readiness,
  });
  return server;
}

if (require.main === module) {
  start().catch((error) => {
    logUnexpectedError(error, { event: 'server_start_failed' });
    process.exit(1);
  });
}

module.exports = {
  start,
  initializeDatabaseUntilReady,
};
