# StudySync production readiness (evidence-based draft)

**Status: not deployed; production readiness has not been demonstrated.** This report separates automated local evidence from steps that still require your accounts, credentials, browser, and deployment.

## Live URL

There is no live URL yet. `course.json` has an empty `liveUrl`; no Neon project, Google OAuth client, or Render service was created or changed. Do not treat the local container as a production deployment.

**How I checked:** inspected `course.json` and the repository configuration. No external deployment or account access was performed.

## Environment variables

| Variable | Required? | Purpose and production setting |
|---|---|---|
| `NODE_ENV` | Required | Set to `production`; the Docker image defaults to this. |
| `DATABASE_URL` | Required | Neon PostgreSQL URL with TLS required (for example, `sslmode=require`). Never use the local development or test database. |
| `SESSION_SECRET` | Required | Generate a private random value of at least 32 characters. Do not reuse the example or commit the value. |
| `PUBLIC_BASE_URL` | Required | Exact HTTPS Render origin, without a path. Used for secure cookies and OAuth callback URLs. |
| `PORT` | Optional locally; supplied by Render | HTTP listen port; defaults to 3000. |
| `GOOGLE_CLIENT_ID` | Optional as a pair; needed for first-user access on a fresh deployment unless users are pre-provisioned | OAuth web-client ID. Set together with the secret to enable Google sign-in. |
| `GOOGLE_CLIENT_SECRET` | Optional as a pair | OAuth web-client secret. Never commit it or put it in a client-side file. |
| `GEMINI_API_KEY` | Optional | Enables hosted study suggestions. Leave unset until the data-handling and billing decisions in the Model section are reviewed. |
| `MODEL_NAME` | Optional | Defaults to `gemini-3.5-flash-lite`; the former `gemini-2.5-flash` default is deprecated. |
| `MCP_TOKEN`, `MCP_USER_ID`, `MCP_TOKENS` | Optional; MCP process only | Map local MCP bearer tokens to StudySync user IDs. Do not publish the MCP listener or reuse a web-session secret. |
| `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` | CI only | Configure the GitHub Actions PostgreSQL service; they are not Render application settings. |
| `STUDYSYNC_TEST_DATABASE` | Tests only | Explicit test-database opt-in used by Exercise 3 safety tests; not a production setting. |

`GEMINI_API_KEY` is optional because the service returns deterministic fallback suggestions when it is absent. `MODEL_NAME` has a code default. Google OAuth settings must be both present or both absent. The application rejects missing or invalid required startup configuration without printing secret values.

**How I checked:** reviewed all `process.env` references and `.env.example`, `src/config.js`, the CI workflow, and the MCP server. The values above are names and purposes only; no real credential was inspected or used.

## Failure behaviour and health

- `GET /health` runs `SELECT 1`; it returns `200 {"status":"ok"}` when the database answers and `503 {"status":"unavailable"}` otherwise.
- Invalid JSON receives a safe `400`; unknown API paths receive a JSON `404`; uncaught request errors receive generic text or JSON without a stack trace or database message.
- Authenticated API routes retain their domain-specific `401`, `403`, `404`, `409`, and `422` responses.
- Missing, slow, rate-limited, or malformed model responses use the deterministic fallback. The suggestion screen remains usable and labels fallback output.
- The Docker image has a health probe for `/health`. An unhealthy health result checks database readiness, not just whether Node is listening.

**How I checked:** automated tests exercised database-up/down health responses, malformed JSON, unknown routes, generic internal errors, and protection against leaking an injected database error. A local Docker image was built and run against the dedicated local test database; `/health` returned 200 and Docker reported `healthy`. No managed database was tested.

## The four UI states

The groups and sessions screens include loading, empty, error, and success feedback. The login screen shows an initial instruction, a loading message, a readable error, and a success message before redirecting. Course and session lists use DOM text nodes rather than interpolated HTML.

**How I checked:** automated tests verified authenticated screen routes, course selection persistence, and state-handling code paths; the Exercise 2 and 3 checkers passed. I did **not** open a browser or capture screenshots. Rendered loading, empty, error, and success screenshots are **pending your observation**.

## Request waterfall

1. The browser requests `/` and is redirected to `/login` or `/study-groups`.
2. The protected groups screen loads `/api/courses` and `/api/groups`.
3. The protected sessions screen loads `/api/groups`; selecting a joined group loads `/api/groups/:id/sessions`.
4. Group and session changes use authenticated API routes and the same service-layer authorization rules as MCP tools.
5. A user-triggered suggestion sends the topic and goal to the configured model endpoint; it is not part of group or session loading.
6. `/health` checks PostgreSQL with `SELECT 1`.

No browser network waterfall, production latency, or cold-start duration has been measured.

**How I checked:** traced the browser scripts, Express routes, service calls, and data helpers. This is a code-path description, not a production timing result.

## Security

- Configuration validation rejects insecure production database URLs, non-HTTPS public origins, and weak or placeholder session secrets.
- Production sessions use the PostgreSQL `session` table created by migration 003; the session store does not silently create its table.
- Google sign-in verifies session-bound state, PKCE, nonce, audience, and verified email; local account linking and ambiguous collisions are covered by fake-provider tests.
- Group editing/deletion and session scheduling authorization are enforced in services; group owners schedule sessions and members may view upcoming sessions.
- Generic error handling does not return stack traces or injected database connection details. `.dockerignore` excludes local environment files, and the container runs as the non-root `node` user.
- CI is configured for tests, coverage, MCP conformance, Exercise 2/3 checks, and Docker image builds. No GitHub Actions run for these unpushed changes is claimed.

**How I checked:** local automated tests, configuration tests, migration tests on a dedicated local PostgreSQL database, Docker build/runtime checks, and the Exercise 1–3 checkers. These checks do not substitute for external account, database, or deployment verification.

## Model feature

The application sends the caller-provided topic and goal to the configured hosted model when the user requests suggestions. The browser currently supplies the topic entered in the form and the fixed goal `prepare for study session`; the service truncates both fields to 200 characters. The application does not intentionally attach email, password, group membership, or scheduled-session fields. However, a user can type personal or sensitive information into the topic, so the page warns against doing so.

The default model setting was changed after reviewing the provider's model page: the old `gemini-2.5-flash` identifier is deprecated and automatically routes to its replacement. The current default is `gemini-3.5-flash-lite`. **Do not enable a real key until you review the provider's current data terms and confirm the account tier.** The current pricing page says free-tier content may be used to improve the provider's products, while paid-tier content is not; no tier or account policy was configured or verified for this project.

The pricing page lists paid standard text rates of **$0.30 per million input tokens** and **$2.50 per million output tokens** for the selected default model (checked 2026-12-01; prices can change). Illustrative per-call estimate only: assuming 100 input tokens and 100 output tokens, `100 × $0.30 / 1,000,000 + 100 × $2.50 / 1,000,000 = $0.00028`. This is not a measured token count or a real bill; no provider request was made. Free-tier usage, taxes, and future pricing changes are excluded.

The service has a five-second timeout and falls back on missing keys, provider errors, rate limits, and unusable output. The UI labels model output as suggestions.

**How I checked:** inspected `src/services/model.js`, the suggestion route and browser request, ran fake-provider tests, and reviewed the official [model status](https://ai.google.dev/gemini-api/docs/models/gemini-2.5-flash) and [pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.5-flash-lite) pages on 2026-12-01. No key or user topic was sent to the provider.

## MCP

The original Exercise 1 lecture MCP server remains separate. StudySync project tools map configured bearer tokens to server-side user IDs and call the shared services. MCP is not deployed or publicly exposed; `MCP_TOKEN`, `MCP_USER_ID`, and `MCP_TOKENS` are not needed by the web container.

**How I checked:** the Exercise 1 protocol conformance checker passed 12/12; Exercise 3 MCP integration checks passed 18/18. No public MCP endpoint or production token was created.

## Gaps and risks

| Risk | Status | What remains |
|---|---|---|
| **High — no production deployment or live URL** | Open | Create and configure Neon and Render, deploy only after reviewing secrets and migration behavior, then record the actual HTTPS URL in `course.json`. |
| **High — production data persistence/restore not observed** | Open | Verify migration and session persistence on the managed database, then document a tested backup/restore or rollback procedure. Local migration/session tests are not Neon persistence evidence. |
| **High — Google OAuth is not configured externally** | Open | Create the OAuth consent/client configuration and verify the HTTPS callback in a real browser; no client credentials or real Google sign-in test exists. |
| **High — model data and billing tier not approved** | Open | Review the provider's data terms, decide whether to use the paid tier, and authorize adding a secret only if desired. Until then keep `GEMINI_API_KEY` absent. |
| **Medium — no self-service local account registration** | Open | Fresh production deployments have no seeded users. Configure Google sign-in for first-user access or provision local accounts through an approved administrative process; local sign-in alone cannot create a new account. |
| **Medium — browser and accessibility evidence is missing** | Open | Check 380/768/1280-pixel layouts, keyboard-only flows, visible focus, contrast with a named tool, 44-pixel targets, and screen-reader labels; capture the requested screenshots. |
| **Medium — rollback is not tested** | Open | Before production use, establish and test a Render rollback and a Neon restore plan without using production data. |
| **Medium — CI has not run on GitHub for these changes** | Open | Review the local commits and authorize a push; then inspect the real workflow run and resolve any failures. No push was made. |

The `docs/UI.md` checkboxes remain unticked intentionally where manual observation is required. No manual browser, accessibility, deployment, rollback, restore, or production-readiness conclusion is claimed.

**How I checked:** compared the repository and local automated evidence with the assignment checklist. Items marked open have not been performed.

## Manual actions before deployment

These are instructions, not completed actions:

1. **Neon:** create a PostgreSQL project in your account and choose a region close to the Render service. Create an application database/role, enable TLS, and copy the connection URL into Render's `DATABASE_URL` secret with `sslmode=require`. Confirm backup/restore options and persistence policy. Do not paste the value into chat, source, or this report.
2. **Google Cloud:** configure the OAuth consent screen and a Web application client. Add the exact Render origin and redirect URI `https://<your-render-host>/auth/google/callback`. Store the client ID and secret only in Render settings. Verify consent, test-user access, verified-email linking, and callback behavior in a real browser. On a fresh deployment, this is the user self-service path; there is no local registration form.
3. **Render:** create a Web Service from the reviewed repository/branch and select the repository `Dockerfile`. Add `NODE_ENV=production`, `DATABASE_URL`, a newly generated `SESSION_SECRET`, and `PUBLIC_BASE_URL=https://<your-render-host>`. Add both Google OAuth values together only after configuration. Keep `GEMINI_API_KEY` unset until the Model data/tier decision is approved; Render supplies `PORT`.
4. Review the migration output, `/health`, HTTPS cookie behavior, login, account linking, group/course flows, session permissions, and persistence after a restart. Record the observed results and real URL here only after you perform them.
5. Before any future production data is created, agree on a rollback/restore runbook and perform a safe rehearsal. No rollback or data restore was performed in this work.

