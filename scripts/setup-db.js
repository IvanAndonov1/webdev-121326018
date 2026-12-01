#!/usr/bin/env node
require('dotenv').config();

const { loadConfig } = require('../src/config');

async function main() {
  loadConfig();
  const { initializeDatabase } = require('../src/db');
  await initializeDatabase();
  console.log('Database schema and migrations are ready.');
}

main().catch((error) => {
  console.error('Database setup failed:', error.message);
  process.exit(1);
});
