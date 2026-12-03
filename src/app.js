const path = require('node:path');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const express = require('express');
const session = require('express-session');
const connectPgSimple = require('connect-pg-simple');
const db = require('./db');
const groupsService = require('./services/groups');
const sessionsService = require('./services/sessions');
const modelService = require('./services/model');
const googleAuthService = require('./services/google-auth');
const { ValidationError, NotFoundError, ForbiddenError, ConflictError } = require('./errors');
const { validatePort, validatePublicBaseUrl, validateSessionSecret } = require('./config');
const { logUnexpectedError } = require('./logging');
const { createRequestBudget } = require('./request-budget');

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
// A cost-12 hash for unknown and provider-only accounts. Its result is never accepted.
const DUMMY_PASSWORD_HASH = '$2b$12$B4v42tbhArnQAjR1ac/ENegjTCCwRaVAfmlajlIY.uQYfv0z6LfQu';

const GoogleSessionStore = connectPgSimple(session);
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const PUBLIC_ASSETS = new Set(['/styles.css', '/login.js', '/groups.js', '/sessions.js']);

function safeNextDestination(value) {
  if (typeof value !== 'string') return '/study-groups';
  if (!/^\/(?!\/)/.test(value)) return '/study-groups';
  try {
    const url = new URL(value, 'http://studysync.local');
    if (url.origin !== 'http://studysync.local') return '/study-groups';
  } catch {
    return '/study-groups';
  }
  return value;
}

function sendDomainError(res, error, req) {
  if (error instanceof ValidationError) return res.status(422).json({ error: error.message });
  if (error instanceof NotFoundError) return res.status(404).json({ error: error.message });
  if (error instanceof ForbiddenError) return res.status(403).json({ error: error.message });
  if (error instanceof ConflictError) return res.status(409).json({ error: error.message });
  logUnexpectedError(error, { req });
  return res.status(500).json({ error: 'Unable to complete the request.' });
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve()
    .then(() => handler(req, res, next))
    .catch(next);
}

function handleHttpError(error, req, res, next) {
  if (res.headersSent) return next(error);

  const isInvalidBody = error?.type === 'entity.parse.failed';
  const status = isInvalidBody ? 400 : 500;
  const message = isInvalidBody ? 'Invalid request body.' : 'Internal server error.';
  if (!isInvalidBody) logUnexpectedError(error, { req });
  const wantsJson = req.path.startsWith('/api/')
    || (typeof req.accepts === 'function' && req.accepts('json') && !req.accepts('html'));

  if (wantsJson) return res.status(status).json({ error: message });
  return res.status(status).type('text/plain').send(
    isInvalidBody ? 'Invalid request.' : 'The request could not be completed.',
  );
}

function getSessionSecret() {
  return validateSessionSecret(process.env.SESSION_SECRET);
}

function isSecureCookie() {
  if (process.env.NODE_ENV !== 'production') {
    return false;
  }

  const publicBaseUrl = process.env.PUBLIC_BASE_URL || '';
  return /^https:/i.test(publicBaseUrl);
}

function isAllowedMutationRequest(req) {
  const fetchSite = req.get('Sec-Fetch-Site');
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') return false;

  const origin = req.get('Origin');
  const referer = req.get('Referer');
  if (origin === undefined && referer === undefined) {
    // Browsers need a preflight to send a custom header or a JSON content type
    // cross-origin. StudySync does not grant cross-origin access to these requests.
    return fetchSite === 'same-origin'
      || req.get('X-StudySync-Request') === '1'
      || Boolean(req.is('application/json'));
  }

  try {
    const expected = validatePublicBaseUrl(
      process.env.PUBLIC_BASE_URL,
      process.env.NODE_ENV,
      validatePort(process.env.PORT),
    );
    return (origin === undefined ? new URL(referer).origin : origin) === expected;
  } catch {
    return false;
  }
}

function requireAuth(req, res, next) {
  if (!req.session || !req.session.user) {
    const nextUrl = encodeURIComponent(req.originalUrl || '/study-groups');
    return res.redirect(`/login?next=${nextUrl}`);
  }
  return next();
}

function requireApiAuth(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  return next();
}

function rejectUntrustedMutation(res) {
  return res.status(403).json({ error: 'Request must originate from StudySync.' });
}

function requireApiMutation(req, res, next) {
  return requireApiAuth(req, res, () => {
    if (!isAllowedMutationRequest(req)) return rejectUntrustedMutation(res);
    return next();
  });
}

function saveSession(req) {
  return new Promise((resolve, reject) => {
    req.session.save((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function matchesOAuthState(pending, providedState) {
  if (
    !pending
    || typeof pending.state !== 'string'
    || typeof providedState !== 'string'
    || typeof pending.codeVerifier !== 'string'
    || typeof pending.nonce !== 'string'
    || !Number.isFinite(pending.issuedAt)
  ) {
    return false;
  }
  const age = Date.now() - pending.issuedAt;
  if (age < 0 || age > OAUTH_STATE_TTL_MS) return false;
  const expected = Buffer.from(pending.state);
  const actual = Buffer.from(providedState);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function createApp({
  googleOAuthClientFactory = googleAuthService.createGoogleOAuthClient,
  sessionStore: providedSessionStore,
  isDatabaseInitialized = () => true,
} = {}) {
  const app = express();
  const reserveLoginAccount = createRequestBudget(10, LOGIN_WINDOW_MS);
  const reserveLoginClient = createRequestBudget(40, LOGIN_WINDOW_MS);
  const reserveModelUser = createRequestBudget(10, 60_000);
  const reserveModelGlobal = createRequestBudget(120, 60_000);
  const publicDir = path.join(__dirname, '..', 'public');
  if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
  const sessionStore = providedSessionStore || (
    process.env.NODE_ENV === 'production'
      ? new GoogleSessionStore({
        pool: db.pool,
        tableName: 'session',
        createTableIfMissing: false,
        ttl: 60 * 60,
      })
      : undefined
  );

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(
    session({
      name: 'connect.sid',
      secret: getSessionSecret(),
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecureCookie(),
        maxAge: 60 * 60 * 1000,
      },
      rolling: true,
      ...(sessionStore ? { store: sessionStore } : {}),
    }),
  );

  app.get('/login', (req, res) => {
    res.sendFile(path.join(publicDir, 'login.html'));
  });

  app.get('/auth/google', async (req, res) => {
    let oauth;
    try {
      oauth = googleOAuthClientFactory();
    } catch (error) {
      if (error instanceof googleAuthService.GoogleOAuthConfigurationError) {
        return res.status(503).json({ error: 'Google sign-in is not configured.' });
      }
      logUnexpectedError(error, { req });
      return res.status(500).json({ error: 'Unable to start Google sign-in.' });
    }

    const state = randomBytes(32).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const userId = req.session.user?.id ?? null;

    try {
      const authorizationUrl = oauth.client.generateAuthUrl({
        access_type: 'online',
        scope: ['openid', 'email', 'profile'],
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        redirect_uri: oauth.redirectUri,
        prompt: 'select_account',
      });
      req.session.googleOAuth = { state, codeVerifier, nonce, userId, issuedAt: Date.now() };
      await saveSession(req);
      return res.redirect(authorizationUrl);
    } catch (error) {
      logUnexpectedError(error, { req });
      delete req.session.googleOAuth;
      return res.status(500).json({ error: 'Unable to start Google sign-in.' });
    }
  });

  app.get('/auth/google/callback', async (req, res) => {
    const pending = req.session?.googleOAuth;
    if (!matchesOAuthState(pending, req.query.state)) {
      return res.status(400).json({ error: 'Google sign-in state is invalid or expired.' });
    }

    delete req.session.googleOAuth;
    try {
      await saveSession(req);
    } catch (error) {
      logUnexpectedError(error, { req });
      return res.status(500).json({ error: 'Unable to complete Google sign-in.' });
    }

    const pendingUserId = pending.userId ?? null;
    const currentUserId = req.session.user?.id ?? null;
    if (
      (pendingUserId === null) !== (currentUserId === null)
      || (pendingUserId !== null && Number(pendingUserId) !== Number(currentUserId))
    ) {
      return res.status(403).json({ error: 'The signed-in account changed during Google sign-in.' });
    }
    if (typeof req.query.error === 'string') {
      return res.status(403).json({ error: 'Google sign-in was not completed.' });
    }
    if (typeof req.query.code !== 'string' || req.query.code.length === 0) {
      return res.status(400).json({ error: 'Google did not return an authorization code.' });
    }

    let oauth;
    try {
      oauth = googleOAuthClientFactory();
    } catch (error) {
      if (error instanceof googleAuthService.GoogleOAuthConfigurationError) {
        return res.status(503).json({ error: 'Google sign-in is not configured.' });
      }
      logUnexpectedError(error, { req });
      return res.status(500).json({ error: 'Unable to complete Google sign-in.' });
    }

    let identity;
    try {
      identity = await googleAuthService.verifyGoogleIdentity(oauth.client, {
        code: req.query.code,
        codeVerifier: pending.codeVerifier,
        nonce: pending.nonce,
        clientId: oauth.clientId,
        redirectUri: oauth.redirectUri,
      });
    } catch (error) {
      if (error instanceof ForbiddenError || error instanceof ValidationError) {
        return sendDomainError(res, error, req);
      }
      logUnexpectedError(error, { req });
      return res.status(502).json({ error: 'Unable to verify Google sign-in. Please try again.' });
    }

    let user;
    try {
      user = await googleAuthService.resolveGoogleAccount(identity, pendingUserId);
    } catch (error) {
      return sendDomainError(res, error, req);
    }

    try {
      if (pendingUserId === null) await regenerateSession(req);
      req.session.user = { id: user.id, email: user.email, name: user.name };
      await saveSession(req);
    } catch (error) {
      logUnexpectedError(error, { req });
      return res.status(500).json({ error: 'Unable to save the authenticated session.' });
    }
    return res.redirect('/study-groups');
  });

  app.post('/login', asyncRoute(async (req, res) => {
    if (!isAllowedMutationRequest(req)) {
      return res.status(403).json({ error: 'Sign in from the StudySync login page.' });
    }
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const releaseAccountAttempt = reserveLoginAccount(email);
    const releaseClientAttempt = releaseAccountAttempt && reserveLoginClient(req.ip);
    if (!releaseClientAttempt) {
      releaseAccountAttempt?.();
      res.set('Retry-After', String(Math.ceil((LOGIN_WINDOW_MS - Date.now() % LOGIN_WINDOW_MS) / 1000)));
      return res.status(429).json({ error: 'Too many sign-in attempts. Try again later.' });
    }

    const user = await db.getUserByEmail(email);
    const passwordHash = user?.password_hash;
    const passwordMatches = await db.verifyPassword(password, passwordHash || DUMMY_PASSWORD_HASH);
    if (!passwordHash || !passwordMatches) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    releaseAccountAttempt();
    releaseClientAttempt();

    req.session.regenerate((regenerateError) => {
      if (regenerateError) {
        logUnexpectedError(regenerateError, { req });
        return res.status(500).json({ error: 'Unable to start a secure session.' });
      }

      req.session.user = { id: user.id, email: user.email, name: user.name };
      req.session.save((saveError) => {
        if (saveError) {
          logUnexpectedError(saveError, { req });
          return res.status(500).json({ error: 'Unable to save the session.' });
        }

        const redirectUrl = safeNextDestination(req.body?.next);
        return res.redirect(redirectUrl);
      });
    });
  }));

  app.post('/logout', (req, res) => {
    if ((req.session?.user || req.session?.googleOAuth) && !isAllowedMutationRequest(req)) {
      return rejectUntrustedMutation(res);
    }
    const destroy = () => {
      res.clearCookie('connect.sid', { path: '/' });
      return res.redirect('/login');
    };

    if (!req.session) {
      return destroy();
    }

    req.session.destroy((error) => {
      if (error) {
        logUnexpectedError(error, { req });
        return res.status(500).json({ error: 'Unable to log out.' });
      }
      return destroy();
    });
  });

  app.get(['/study-groups', '/groups.html'], requireAuth, (req, res) => {
    res.sendFile(path.join(publicDir, 'groups.html'));
  });

  app.get(['/study-sessions', '/sessions.html'], requireAuth, (req, res) => {
    res.sendFile(path.join(publicDir, 'sessions.html'));
  });

  app.get('/health', asyncRoute(async (req, res) => {
    try {
      await db.pool.query('SELECT 1');
      if (!isDatabaseInitialized()) {
        return res.status(503).json({ status: 'error', db: 'down' });
      }
      return res.status(200).json({ status: 'ok', db: 'ok' });
    } catch {
      return res.status(503).json({ status: 'error', db: 'down' });
    }
  }));

  const servePublicAsset = express.static(publicDir);
  app.use((req, res, next) => {
    if (!PUBLIC_ASSETS.has(req.path)) return next();
    return servePublicAsset(req, res, next);
  });

  app.get('/api/courses', requireApiAuth, async (req, res) => {
    try {
      return res.json(await db.getCourses());
    } catch (error) {
      logUnexpectedError(error, { req });
      return res.status(500).json({ error: 'Unable to load courses.' });
    }
  });

  app.get('/api/groups', requireApiAuth, async (req, res) => {
    try {
      const groups = await db.getGroups(req.session.user.id);
      return res.json(groups.map((group) => ({
        ...group,
        is_owner: Number(group.owner_id) === Number(req.session.user.id),
      })));
    } catch (error) {
      logUnexpectedError(error, { req });
      return res.status(500).json({ error: 'Unable to load groups.' });
    }
  });

  app.post('/api/groups', requireApiMutation, async (req, res) => {
    try {
      const group = await groupsService.createGroup({
        name: req.body?.name,
        description: req.body?.description || '',
        courseId: req.body?.courseId,
        ownerId: req.session.user.id,
      });
      return res.status(201).json({ ...group, is_owner: true });
    } catch (error) {
      if (error.message === 'Group name is required.' || error.message === 'A valid course is required.') {
        return res.status(422).json({ error: error.message });
      }
      if (error.code === '23505') {
        return res.status(409).json({ error: 'A group with this name already exists for the selected course.' });
      }
      logUnexpectedError(error, { req });
      return res.status(500).json({ error: 'Unable to create the group.' });
    }
  });

  app.post('/api/groups/:id/join', requireApiMutation, async (req, res) => {
    try {
      const membership = await groupsService.joinGroup(req.session.user.id, req.params.id);
      return res.status(201).json(membership);
    } catch (error) {
      return sendDomainError(res, error, req);
    }
  });

  app.patch('/api/groups/:id', requireApiMutation, async (req, res) => {
    try {
      const group = await groupsService.updateGroup(
        req.session.user.id,
        req.params.id,
        req.body,
      );
      return res.json(group);
    } catch (error) {
      return sendDomainError(res, error, req);
    }
  });

  app.get('/api/groups/me', requireApiAuth, async (req, res) => {
    try {
      const groups = await groupsService.getUserGroups(req.session.user.id);
      return res.json(groups);
    } catch (error) {
      return sendDomainError(res, error, req);
    }
  });

  app.get('/api/groups/:id/sessions', requireApiAuth, async (req, res) => {
    try {
      const sessions = await sessionsService.getUpcomingSessions(req.session.user.id, req.params.id);
      return res.json(sessions);
    } catch (error) {
      return sendDomainError(res, error, req);
    }
  });

  app.post('/api/groups/:id/sessions', requireApiMutation, async (req, res) => {
    try {
      const session = await sessionsService.scheduleSession(req.session.user.id, req.params.id, req.body);
      return res.status(201).json(session);
    } catch (error) {
      return sendDomainError(res, error, req);
    }
  });

  app.patch('/api/sessions/:id', requireApiMutation, async (req, res) => {
    try {
      const session = await sessionsService.rescheduleSession(req.session.user.id, req.params.id, req.body);
      return res.json(session);
    } catch (error) {
      return sendDomainError(res, error, req);
    }
  });

  app.delete('/api/sessions/:id', requireApiMutation, async (req, res) => {
    try {
      await sessionsService.cancelSession(req.session.user.id, req.params.id);
      return res.status(204).end();
    } catch (error) {
      return sendDomainError(res, error, req);
    }
  });

  app.post('/api/model/suggestions', requireApiMutation, asyncRoute(async (req, res) => {
    if (process.env.GEMINI_API_KEY) {
      const releaseUserRequest = reserveModelUser(req.session.user.id);
      if (!releaseUserRequest || !reserveModelGlobal('all')) {
        releaseUserRequest?.();
        return res.json({ suggestions: [...modelService.FALLBACK], source: 'fallback', fallback: true });
      }
    }

    const result = await modelService.generateStudySuggestions({
      topic: req.body?.topic,
      goal: req.body?.goal,
    });
    return res.json(result);
  }));

  app.delete('/api/groups/:id', requireApiMutation, async (req, res) => {
    try {
      await groupsService.deleteGroup(req.session.user.id, req.params.id);
      return res.status(204).end();
    } catch (error) {
      return sendDomainError(res, error, req);
    }
  });

  app.get('/', (req, res) => {
    const target = req.session && req.session.user ? '/study-groups' : '/login';
    return res.redirect(target);
  });

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found.' });
    return res.status(404).type('text/plain').send('Page not found.');
  });
  app.use(handleHttpError);

  return app;
}

module.exports = {
  createApp,
  requireAuth,
  requireApiAuth,
  getSessionSecret,
  isSecureCookie,
  safeNextDestination,
  sendDomainError,
  asyncRoute,
  handleHttpError,
};
