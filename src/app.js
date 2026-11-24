const path = require('node:path');
const express = require('express');
const session = require('express-session');
const db = require('./db');
const groupsService = require('./services/groups');
const sessionsService = require('./services/sessions');
const modelService = require('./services/model');
const { ValidationError, NotFoundError, ForbiddenError, ConflictError } = require('./errors');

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

function sendDomainError(res, error) {
  if (error instanceof ValidationError) return res.status(422).json({ error: error.message });
  if (error instanceof NotFoundError) return res.status(404).json({ error: error.message });
  if (error instanceof ForbiddenError) return res.status(403).json({ error: error.message });
  if (error instanceof ConflictError) return res.status(409).json({ error: error.message });
  return res.status(500).json({ error: 'Unable to complete the request.' });
}

function getSessionSecret() {
  if (process.env.NODE_ENV === 'production') {
    const secret = process.env.SESSION_SECRET || '';
    if (!secret || secret === 'development-secret' || secret.length < 32) {
      throw new Error('SESSION_SECRET must be set to a secure value in production.');
    }
    return secret;
  }

  return process.env.SESSION_SECRET || 'study-sync-dev-secret';
}

function isSecureCookie() {
  if (process.env.NODE_ENV !== 'production') {
    return false;
  }

  const publicBaseUrl = process.env.PUBLIC_BASE_URL || '';
  return /^https:/i.test(publicBaseUrl);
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

function createApp() {
  const app = express();
  const publicDir = path.join(__dirname, '..', 'public');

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
    }),
  );

  app.get('/login', (req, res) => {
    res.sendFile(path.join(publicDir, 'login.html'));
  });

  app.post('/login', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const user = await db.getUserByEmail(email);
    const passwordMatches = user
      ? await db.verifyPassword(password, user.password_hash)
      : false;

    if (!passwordMatches) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    req.session.regenerate((regenerateError) => {
      if (regenerateError) {
        return res.status(500).json({ error: 'Unable to start a secure session.' });
      }

      req.session.user = { id: user.id, email: user.email, name: user.name };
      req.session.save((saveError) => {
        if (saveError) {
          return res.status(500).json({ error: 'Unable to save the session.' });
        }

        const redirectUrl = safeNextDestination(req.body?.next);
        return res.redirect(redirectUrl);
      });
    });
  });

  app.post('/logout', (req, res) => {
    const destroy = () => {
      res.clearCookie('connect.sid', { path: '/' });
      return res.redirect('/login');
    };

    if (!req.session) {
      return destroy();
    }

    req.session.destroy((error) => {
      if (error) {
        return res.status(500).json({ error: 'Unable to log out.' });
      }
      return destroy();
    });
  });

  app.get(['/study-groups', '/groups.html'], requireAuth, (req, res) => {
    res.sendFile(path.join(publicDir, 'groups.html'));
  });

  app.use(express.static(publicDir));

  app.get('/api/groups', requireApiAuth, async (req, res) => {
    try {
      const groups = await db.getGroups(req.session.user.id);
      return res.json(groups.map((group) => ({
        ...group,
        is_owner: Number(group.owner_id) === Number(req.session.user.id),
      })));
    } catch (error) {
      return res.status(500).json({ error: 'Unable to load groups.' });
    }
  });

  app.post('/api/groups', requireApiAuth, async (req, res) => {
    try {
      const group = await db.createGroup({
        name: req.body?.name,
        description: req.body?.description || '',
        courseId: req.body?.courseId,
        ownerId: req.session.user.id,
      });
      return res.status(201).json({ ...group, is_owner: true });
    } catch (error) {
      return res.status(400).json({ error: error.message || 'Unable to create the group.' });
    }
  });

  app.post('/api/groups/:id/join', requireApiAuth, async (req, res) => {
    try {
      const membership = await groupsService.joinGroup(req.session.user.id, req.params.id);
      return res.status(201).json(membership);
    } catch (error) {
      return sendDomainError(res, error);
    }
  });

  app.get('/api/groups/me', requireApiAuth, async (req, res) => {
    try {
      const groups = await groupsService.getUserGroups(req.session.user.id);
      return res.json(groups);
    } catch (error) {
      return sendDomainError(res, error);
    }
  });

  app.get('/api/groups/:id/sessions', requireApiAuth, async (req, res) => {
    try {
      const sessions = await sessionsService.getUpcomingSessions(req.session.user.id, req.params.id);
      return res.json(sessions);
    } catch (error) {
      return sendDomainError(res, error);
    }
  });

  app.post('/api/groups/:id/sessions', requireApiAuth, async (req, res) => {
    try {
      const session = await sessionsService.scheduleSession(req.session.user.id, req.params.id, req.body);
      return res.status(201).json(session);
    } catch (error) {
      return sendDomainError(res, error);
    }
  });

  app.patch('/api/sessions/:id', requireApiAuth, async (req, res) => {
    try {
      const session = await sessionsService.rescheduleSession(req.session.user.id, req.params.id, req.body);
      return res.json(session);
    } catch (error) {
      return sendDomainError(res, error);
    }
  });

  app.delete('/api/sessions/:id', requireApiAuth, async (req, res) => {
    try {
      await sessionsService.cancelSession(req.session.user.id, req.params.id);
      return res.status(204).end();
    } catch (error) {
      return sendDomainError(res, error);
    }
  });

  app.post('/api/model/suggestions', requireApiAuth, async (req, res) => {
    const result = await modelService.generateStudySuggestions({
      topic: req.body?.topic,
      goal: req.body?.goal,
    });
    return res.json(result);
  });

  app.delete('/api/groups/:id', requireApiAuth, async (req, res) => {
    try {
      const result = await db.deleteGroup(req.params.id, req.session.user.id);
      if (result.status === 'not-found') {
        return res.status(404).json({ error: 'Group not found.' });
      }
      if (result.status === 'forbidden') {
        return res.status(403).json({ error: 'Only the group owner can delete this group.' });
      }
      return res.status(204).end();
    } catch (error) {
      return res.status(400).json({ error: 'Unable to delete group.' });
    }
  });

  app.get('/', (req, res) => {
    const target = req.session && req.session.user ? '/study-groups' : '/login';
    return res.redirect(target);
  });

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
};
