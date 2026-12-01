function logUnexpectedError(error, { event = 'http_request_failed', req, retryAttempt } = {}) {
  const firstFrame = typeof error?.stack === 'string'
    ? error.stack.split('\n').slice(1).find((line) => /^\s+at\s/.test(line))?.trim()
    : undefined;
  const name = /^[A-Za-z][A-Za-z0-9]*$/.test(error?.name || '') ? error.name : 'Error';
  const code = /^[A-Z0-9_]{1,32}$/.test(error?.code || '') ? error.code : undefined;
  const configurationDetail = typeof error?.configurationDetail === 'string'
    && /^[A-Z_]+(?: and [A-Z_]+)? must [A-Za-z0-9 .,()/:=-]+$/.test(error.configurationDetail)
    ? error.configurationDetail
    : undefined;
  const context = {
    event,
    name,
    ...(code ? { code } : {}),
    ...(configurationDetail ? { configuration: configurationDetail } : {}),
    ...(firstFrame ? { location: firstFrame.slice(0, 240) } : {}),
    ...(req ? {
      method: /^[A-Z]{3,10}$/.test(req.method || '') ? req.method : 'UNKNOWN',
      route: typeof req.route?.path === 'string' ? req.route.path : 'unmatched',
    } : {}),
    ...(Number.isInteger(retryAttempt) ? { retryAttempt } : {}),
  };
  console.error(JSON.stringify(context));
}

module.exports = { logUnexpectedError };
