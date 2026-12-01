require('dotenv').config();

const { loadConfig } = require('./src/config');

async function start() {
  const config = loadConfig();
  const { createApp } = require('./src/app');
  const { initializeDatabase, seedDevelopmentData } = require('./src/db');

  await initializeDatabase();

  if (config.nodeEnv !== 'production') {
    await seedDevelopmentData();
  }

  const app = createApp();
  const port = config.port;
  app.listen(port, () => {
    console.log(`StudySync running on http://localhost:${port}`);
  });
}

start().catch((error) => {
  console.error(`Failed to start StudySync: ${error.message}`);
  process.exit(1);
});
