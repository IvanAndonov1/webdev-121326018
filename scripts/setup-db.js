#!/usr/bin/env node
require('dotenv').config();

const { initializeDatabase } = require('../src/db');

async function main() {
  await initializeDatabase();
  console.log('Database schema and migrations are ready.');
}

main().catch((error) => {
  console.error('Database setup failed:', error.message);
  process.exit(1);
});
