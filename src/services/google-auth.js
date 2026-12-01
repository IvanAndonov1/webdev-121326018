const { OAuth2Client } = require('google-auth-library');
const db = require('../db');
const { ConflictError, ForbiddenError, ValidationError } = require('../errors');

class GoogleOAuthConfigurationError extends Error {
  constructor(message = 'Google OAuth requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.') {
    super(message);
    this.name = 'GoogleOAuthConfigurationError';
  }
}

function createGoogleOAuthClient(environment = process.env) {
  const clientId = String(environment.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = String(environment.GOOGLE_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) throw new GoogleOAuthConfigurationError();

  const baseUrl = environment.PUBLIC_BASE_URL || `http://localhost:${environment.PORT || 3000}`;
  let redirectUri;
  try {
    const url = new URL(baseUrl);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
    redirectUri = new URL('/auth/google/callback', url.origin).toString();
  } catch {
    throw new GoogleOAuthConfigurationError('PUBLIC_BASE_URL must be a valid HTTP or HTTPS URL.');
  }

  return {
    client: new OAuth2Client(clientId, clientSecret, redirectUri),
    clientId,
    redirectUri,
  };
}

async function verifyGoogleIdentity(client, { code, codeVerifier, nonce, clientId, redirectUri }) {
  const tokenResult = await client.getToken({
    code,
    codeVerifier,
    redirect_uri: redirectUri,
  });
  const idToken = tokenResult.tokens?.id_token;
  if (!idToken) throw new ForbiddenError('Google did not provide a verifiable identity.');

  const ticket = await client.verifyIdToken({ idToken, audience: clientId });
  const identity = ticket?.getPayload();
  if (!identity || typeof nonce !== 'string' || identity.nonce !== nonce) {
    throw new ForbiddenError('Google identity verification failed.');
  }
  return identity;
}

function normalizeGoogleIdentity(identity) {
  if (!identity || typeof identity !== 'object' || identity.email_verified !== true) {
    throw new ForbiddenError('Google must verify the email address before sign-in.');
  }

  const googleSub = typeof identity.sub === 'string' ? identity.sub.trim() : '';
  const email = typeof identity.email === 'string' ? identity.email.trim().toLowerCase() : '';
  if (!googleSub || !email) {
    throw new ValidationError('Google did not provide the required account details.');
  }

  const displayName = typeof identity.name === 'string' ? identity.name.trim() : '';
  return {
    googleSub,
    email,
    name: (displayName || email).slice(0, 255),
  };
}

async function attachGoogleSubject(user, googleSub, authenticatedUserId) {
  if (user.google_sub === googleSub) return user;
  if (user.google_sub) {
    throw new ConflictError('This account is already linked to a different Google account.');
  }

  let updated;
  try {
    updated = await db.attachGoogleSubject(user.id, googleSub);
  } catch (error) {
    if (error.code !== '23505') throw error;
  }
  if (updated) return updated;

  const [linkedAccount, currentUser] = await Promise.all([
    db.getUserByGoogleSub(googleSub),
    db.getUserById(user.id),
  ]);
  if (linkedAccount && Number(linkedAccount.id) === Number(user.id)) return linkedAccount;
  if (linkedAccount && authenticatedUserId !== null) {
    throw new ForbiddenError('That Google account is linked to a different user.');
  }
  if (linkedAccount) throw new ConflictError('That Google account is linked to a different user.');
  if (currentUser?.google_sub) {
    throw new ConflictError('This account was linked to a different Google account.');
  }
  throw new ConflictError('The account changed during Google sign-in. Please retry.');
}

async function resolveGoogleAccount(identity, authenticatedUserId = null) {
  const { googleSub, email, name } = normalizeGoogleIdentity(identity);
  const isLinkFlow = authenticatedUserId !== null && authenticatedUserId !== undefined;
  const emailMatches = await db.getUsersByNormalizedEmail(email);
  if (emailMatches.length > 1) {
    throw new ConflictError('Multiple StudySync accounts use this email address.');
  }

  const linkedAccount = await db.getUserByGoogleSub(googleSub);
  if (linkedAccount) {
    if (emailMatches.length && Number(emailMatches[0].id) !== Number(linkedAccount.id)) {
      throw new ConflictError('The Google identity conflicts with an existing StudySync account.');
    }
    if (isLinkFlow && Number(linkedAccount.id) !== Number(authenticatedUserId)) {
      throw new ForbiddenError('That Google account is linked to a different user.');
    }
    return linkedAccount;
  }

  if (isLinkFlow) {
    if (!Number.isSafeInteger(Number(authenticatedUserId)) || Number(authenticatedUserId) < 1) {
      throw new ForbiddenError('A valid signed-in account is required to link Google.');
    }
    const signedInUser = await db.getUserById(authenticatedUserId);
    if (!signedInUser) throw new ForbiddenError('The signed-in account no longer exists.');
    if (signedInUser.email.trim().toLowerCase() !== email) {
      throw new ForbiddenError('The verified Google email must match the signed-in account.');
    }
    if (emailMatches.length && Number(emailMatches[0].id) !== Number(signedInUser.id)) {
      throw new ConflictError('The Google email matches a different StudySync account.');
    }
    return attachGoogleSubject(signedInUser, googleSub, authenticatedUserId);
  }

  if (emailMatches.length) {
    return attachGoogleSubject(emailMatches[0], googleSub, null);
  }

  const created = await db.createGoogleUser({ email, name, googleSub });
  if (created) return created;

  const [linkedAfterRace, emailMatchesAfterRace] = await Promise.all([
    db.getUserByGoogleSub(googleSub),
    db.getUsersByNormalizedEmail(email),
  ]);
  if (emailMatchesAfterRace.length > 1) {
    throw new ConflictError('Multiple StudySync accounts use this email address.');
  }
  if (linkedAfterRace) {
    if (
      emailMatchesAfterRace.length
      && Number(emailMatchesAfterRace[0].id) !== Number(linkedAfterRace.id)
    ) {
      throw new ConflictError('The Google identity conflicts with an existing StudySync account.');
    }
    return linkedAfterRace;
  }
  if (emailMatchesAfterRace.length) {
    return attachGoogleSubject(emailMatchesAfterRace[0], googleSub, null);
  }
  throw new ConflictError('The account changed during Google sign-in. Please retry.');
}

module.exports = {
  GoogleOAuthConfigurationError,
  createGoogleOAuthClient,
  verifyGoogleIdentity,
  normalizeGoogleIdentity,
  resolveGoogleAccount,
};
