const { Client } = require('pg');

const DEFAULT_PORT = 3000;
const VALID_ENVIRONMENTS = new Set(['development', 'test', 'production']);
const SECURE_SSL_MODES = new Set(['require', 'verify-ca', 'verify-full']);
const TLS_PARAMETERS = [
  'ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'sslnegotiation', 'uselibpqcompat',
];

function configurationError(name, message) {
  const error = new Error(`${name} ${message}`);
  error.configurationDetail = error.message;
  return error;
}

function validateSessionSecret(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw configurationError('SESSION_SECRET', 'must be set.');
  }
  if (value !== value.trim()) {
    throw configurationError('SESSION_SECRET', 'must not have surrounding whitespace.');
  }
  if (value.length < 32) {
    throw configurationError('SESSION_SECRET', 'must be at least 32 characters long.');
  }
  if (/^(change-me|development-secret|study-sync-dev-secret|replace-with-|your[-_])/i.test(value)) {
    throw configurationError('SESSION_SECRET', 'must not use a placeholder value.');
  }
  return value;
}

function validateDatabaseUrl(value, environment) {
  if (typeof value !== 'string' || value.length === 0) {
    throw configurationError('DATABASE_URL', 'must be set to a PostgreSQL connection URL.');
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw configurationError('DATABASE_URL', 'must be a valid PostgreSQL connection URL.');
  }

  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname.length < 2) {
    throw configurationError('DATABASE_URL', 'must include a PostgreSQL scheme, host, and database name.');
  }

  if (environment === 'production') validateProductionDatabase(url, value);

  return value;
}

function validateProductionDatabase(url, connectionString) {
  if (isLocalDatabaseHost(url.hostname)) {
    throw configurationError('DATABASE_URL', 'must not point to a local database in production.');
  }

  const parameters = url.searchParams;
  if (parameters.has('ssl') || TLS_PARAMETERS.some((key) => parameters.getAll(key).length > 1)) {
    throw configurationError('DATABASE_URL', 'must not contain conflicting or duplicate TLS settings.');
  }
  if (!SECURE_SSL_MODES.has(parameters.get('sslmode'))) {
    throw configurationError('DATABASE_URL', 'must require TLS in production (for example, sslmode=require).');
  }

  let effective;
  try {
    ({ connectionParameters: effective } = new Client({ connectionString }));
  } catch {
    throw configurationError('DATABASE_URL', 'must contain valid PostgreSQL connection settings.');
  }

  if (effective.isDomainSocket || isLocalDatabaseHost(effective.host)) {
    throw configurationError('DATABASE_URL', 'must not point to a local database in production.');
  }
  const { ssl } = effective;
  if (!ssl || ssl.rejectUnauthorized === false || ssl.checkServerIdentity
    || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw configurationError('DATABASE_URL', 'must require TLS with certificate and hostname verification in production.');
  }
}

function isLocalDatabaseHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  return host === 'localhost'
    || host.endsWith('.localhost')
    || host === '0.0.0.0'
    || host === '::1'
    || host.startsWith('127.');
}

function validatePort(value) {
  if (value === undefined) return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw configurationError('PORT', 'must be an integer from 1 to 65535.');
  }
  return port;
}

function validatePublicBaseUrl(value, environment, port) {
  if (typeof value !== 'string' || value.length === 0) {
    if (environment === 'production') {
      throw configurationError('PUBLIC_BASE_URL', 'must be set to the HTTPS application origin in production.');
    }
    return `http://localhost:${port}`;
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw configurationError('PUBLIC_BASE_URL', 'must be a valid HTTP or HTTPS URL.');
  }

  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw configurationError('PUBLIC_BASE_URL', 'must be a valid HTTP or HTTPS URL without credentials.');
  }
  if (environment === 'production' && url.protocol !== 'https:') {
    throw configurationError('PUBLIC_BASE_URL', 'must use HTTPS in production.');
  }
  return url.origin;
}

function loadConfig(environment = process.env) {
  const nodeEnv = environment.NODE_ENV || 'development';
  if (!VALID_ENVIRONMENTS.has(nodeEnv)) {
    throw configurationError('NODE_ENV', 'must be development, test, or production.');
  }

  const sessionSecret = validateSessionSecret(environment.SESSION_SECRET);
  const port = validatePort(environment.PORT);
  const databaseUrl = validateDatabaseUrl(environment.DATABASE_URL, nodeEnv);
  const publicBaseUrl = validatePublicBaseUrl(environment.PUBLIC_BASE_URL, nodeEnv, port);
  const hasGoogleClientId = String(environment.GOOGLE_CLIENT_ID || '').trim().length > 0;
  const hasGoogleClientSecret = String(environment.GOOGLE_CLIENT_SECRET || '').trim().length > 0;
  if (hasGoogleClientId !== hasGoogleClientSecret) {
    throw configurationError(
      'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET',
      'must both be set or both be left empty.',
    );
  }

  return { nodeEnv, sessionSecret, port, databaseUrl, publicBaseUrl };
}

module.exports = {
  loadConfig,
  validateDatabaseUrl,
  validatePort,
  validatePublicBaseUrl,
  validateSessionSecret,
};
