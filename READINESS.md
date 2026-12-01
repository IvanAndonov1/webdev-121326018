# Readiness report: StudySync

**Status: not deployed; production readiness has not been demonstrated.** This draft separates automated local evidence from steps that still require your accounts, credentials, browser, and deployment.

## 1. Live URL and how to verify it

There is no live URL yet. `course.json` has an empty `liveUrl`; no Neon project, Google OAuth client, or Render service was created or changed. Do not treat the local container as a production deployment.

**How I checked:** inspected `course.json` and the repository configuration. No external deployment or account access was performed.

After you deploy, record the real HTTPS URL in `course.json`, then verify the public login page and the `/health` endpoint from a browser or HTTP client. Record the observed results here only after you perform those checks.

## 2. Environment variables

| Variable | Required? | Purpose | Value source | Secret? |
|---|---|---|---|---|
| `NODE_ENV` | Optional (defaults to development) | Selects development, test, or production behavior. | Set to `production` in Render; Docker defaults to production. | No |
| `DATABASE_URL` | Required | PostgreSQL connection used by the app and migrations; production requires TLS and a non-local host. | Neon connection details, entered only in Render settings with `sslmode=require`. | Yes |
| `SESSION_SECRET` | Required | Signs the browser session cookie; production rejects weak or placeholder values. | Generate a private random value of at least 32 characters and enter only in Render settings. | Yes |
| `PUBLIC_BASE_URL` | Required in production | Public application origin used for secure-cookie and OAuth callback configuration. | Exact HTTPS Render origin, without a path. | No |
| `PORT` | Optional locally; supplied by Render | HTTP listener port; defaults to 3000. | Render supplies it; local development may use the default or a chosen port. | No |
| `GOOGLE_CLIENT_ID` | Optional as a pair; needed for Google first-user access unless accounts are provisioned | OAuth web-client identifier. Must be set with `GOOGLE_CLIENT_SECRET`. | Google Cloud OAuth client; enter in Render settings. | No |
| `GOOGLE_CLIENT_SECRET` | Optional as a pair | OAuth client credential. | Google Cloud OAuth client; enter only in Render settings. | Yes |
| `GEMINI_API_KEY` | Optional | Enables hosted study suggestions; deterministic fallback works without it. | Provider key entered only in Render after data terms and billing tier are approved. | Yes |
| `MODEL_NAME` | Optional | Selects the model; defaults to `gemini-3.5-flash-lite`. | Optional deployment setting; otherwise the application default. | No |
| `MCP_TOKEN` | Optional; MCP process only | Legacy token input for local StudySync project tools. | Local MCP client/operator configuration. | Yes |
| `MCP_USER_ID` | Optional; MCP process only | User ID associated with `MCP_TOKEN`. | Local StudySync database/operator configuration. | No |
| `MCP_TOKENS` | Optional; MCP process only | Token-to-user mappings for StudySync project tools. | Local MCP process configuration. | Yes |
| `PGHOST` | CI only | PostgreSQL host for GitHub Actions. | CI PostgreSQL service configuration. | No |
| `PGPORT` | CI only | PostgreSQL port for GitHub Actions. | CI PostgreSQL service configuration. | No |
| `PGUSER` | CI only | PostgreSQL user for GitHub Actions. | CI PostgreSQL service configuration. | No |
| `PGPASSWORD` | CI only | PostgreSQL password for GitHub Actions. | CI PostgreSQL service configuration. | Yes |
| `POSTGRES_USER` | CI only | Initializes the temporary PostgreSQL service container. | GitHub Actions service configuration (`postgres`). | No |
| `POSTGRES_PASSWORD` | CI only | Password for the temporary PostgreSQL service container. | GitHub Actions service configuration (`postgres`); test-only, not a production credential. | Yes |
| `POSTGRES_DB` | CI only | Initial database created by the temporary PostgreSQL service container. | GitHub Actions service configuration (`postgres`). | No |
| `STUDYSYNC_TEST_DATABASE` | Tests only | Explicit test-database opt-in used by safety tests. | Test process configuration; never a production setting. | No |

`GEMINI_API_KEY` is optional because the service returns deterministic fallback suggestions when it is absent. `MODEL_NAME` has a code default. Google OAuth settings must be both present or both absent. Startup validation reports invalid variable names without printing their values.

**How I checked:** reviewed `process.env` references, `.env.example`, `src/config.js`, the CI workflow, and the MCP server. No real credential was inspected or used.

## 3. What happens when things fail

- `GET /health` checks both successful database initialization and `SELECT 1`. It returns `200 {"status":"ok","db":"ok"}` when ready and `503 {"status":"error","db":"down"}` otherwise.
- The HTTP listener starts after environment validation and before database initialization. Database initialization retries while the process remains available; production readiness remains false until migrations complete.
- Invalid configuration still fails before the HTTP listener starts and names the relevant environment variable without exposing its value.
- Invalid JSON receives a safe `400`; unknown API paths receive a JSON `404`; uncaught request errors receive generic text or JSON without a stack trace or database message.
- Unexpected server errors are logged with a safe event, error name/code, source location, and route context. Error messages, request bodies, headers, query strings, and credentials are not logged.
- Authenticated API routes retain their domain-specific `401`, `403`, `404`, `409`, and `422` responses.
- Missing, slow, rate-limited, or malformed model responses use the deterministic fallback. The suggestion screen remains usable and labels fallback output.
- The Docker image has a health probe for `/health`.

**How I checked:** automated tests cover retry-after-failure, readiness gating, unavailable-database startup, safe error responses, and sanitized diagnostic logs. A local Docker image reached `healthy` and returned `200 {"status":"ok","db":"ok"}` against only the dedicated local PostgreSQL test database. A separate local Docker container using an unreachable loopback PostgreSQL port remained running, logged a safe initialization diagnostic, returned `503 {"status":"error","db":"down"}`, and did not log its dummy connection credentials. No managed database was tested.

## 4. Four states of one screen

The groups and sessions screens include loading, empty, error, and success feedback. The login screen shows an initial instruction, a loading message, a readable error, and a success message before redirecting. Course and session lists use DOM text nodes rather than interpolated HTML.

**How I checked:** automated tests verify authenticated screen routes, course-selection persistence, and state-handling code paths; the Exercise 2 and 3 checkers passed. I did **not** open a browser or capture screenshots. Rendered loading, empty, error, and success screenshots are **pending your observation**.

## 5. Request waterfall

1. The browser requests `/` and is redirected to `/login` or `/study-groups`.
2. The protected groups screen loads `/api/courses` and `/api/groups`.
3. The protected sessions screen loads `/api/groups`; selecting a joined group loads `/api/groups/:id/sessions`.
4. Group and session changes use authenticated API routes and the same service-layer authorization rules as MCP tools.
5. A user-triggered suggestion sends the topic and goal to the configured model endpoint; it is not part of group or session loading.
6. `/health` checks database initialization readiness and PostgreSQL with `SELECT 1`.

No browser network waterfall, production latency, or cold-start duration has been measured.

**How I checked:** traced the browser scripts, Express routes, service calls, and data helpers. This is a code-path description, not a production timing result.

## 6. Security basics checked

- Configuration validation rejects insecure production database URLs, non-HTTPS public origins, and weak or placeholder session secrets.
- Production sessions use the PostgreSQL `session` table created by migration 003; the session store does not silently create its table.
- Google sign-in verifies session-bound state, PKCE, nonce, audience, and verified email. First-time linking to a local account requires successful local authentication, then an explicit Google-link flow; a verified email match alone cannot link an account.
- Group editing/deletion and session scheduling authorization are enforced in services; group owners schedule sessions and members may view upcoming sessions.
- Generic client errors do not return stack traces or injected database connection details. Diagnostic logs omit exception messages, credentials, request data, and connection strings.
- `.dockerignore` excludes local environment files, and the container runs as the non-root `node` user.
- CI is configured for tests, coverage, MCP conformance, Exercise 2/3 checks, and Docker image builds. No GitHub Actions run for unpushed changes is claimed.

**How I checked:** local automated tests, configuration tests, migration tests on a dedicated local PostgreSQL database, Docker checks, and the Exercise 1–3 checkers. These checks do not substitute for external account, database, or deployment verification.

## 7. Known gaps, ranked by risk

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

### Manual actions before deployment

1. **Neon:** create a PostgreSQL project in your account and choose a region close to the Render service. Create an application database/role, enable TLS, and copy the connection URL into Render's `DATABASE_URL` secret with `sslmode=require`. Confirm backup/restore options and persistence policy. Do not paste the value into chat, source, or this report.
2. **Google Cloud:** configure the OAuth consent screen and a Web application client. Add the exact Render origin and redirect URI `https://<your-render-host>/auth/google/callback`. Store the client ID and secret only in Render settings. Verify consent, test-user access, password-authenticated account linking, and callback behavior in a real browser. On a fresh deployment, this is the user self-service path; there is no local registration form.
3. **Render:** create a Web Service from the reviewed repository/branch and select the repository `Dockerfile`. Add `NODE_ENV=production`, `DATABASE_URL`, a newly generated `SESSION_SECRET`, and `PUBLIC_BASE_URL=https://<your-render-host>`. Add both Google OAuth values together only after configuration. Keep `GEMINI_API_KEY` unset until the Model data/tier decision is approved; Render supplies `PORT`.
4. Review the migration output, `/health`, HTTPS cookie behavior, login, account linking, group/course flows, session permissions, and persistence after a restart. Record the observed results and real URL here only after you perform them.
5. Before any future production data is created, agree on a rollback/restore runbook and perform a safe rehearsal. No rollback or data restore was performed in this work.

## 8. Model feature

The application sends the caller-provided topic and goal to the configured hosted model when the user requests suggestions. The browser currently supplies the topic entered in the form and the fixed goal `prepare for study session`; the service truncates both fields to 200 characters. The application does not intentionally attach email, password, group membership, or scheduled-session fields. However, a user can type personal or sensitive information into the topic, so the page warns against doing so.

The default model setting was changed after reviewing the provider's model page: the old `gemini-2.5-flash` identifier is deprecated and automatically routes to its replacement. The current default is `gemini-3.5-flash-lite`. **Do not enable a real key until you review the provider's current data terms and confirm the account tier.** The current pricing page says free-tier content may be used to improve the provider's products, while paid-tier content is not; no tier or account policy was configured or verified for this project.

The pricing page lists paid standard text rates of **$0.30 per million input tokens** and **$2.50 per million output tokens** for the selected default model (checked 2026-12-01; prices can change). Illustrative per-call estimate only: assuming 100 input tokens and 100 output tokens, `100 × $0.30 / 1,000,000 + 100 × $2.50 / 1,000,000 = $0.00028`. This is not a measured token count or a real bill; no provider request was made. Free-tier usage, taxes, and future pricing changes are excluded.

The service has a five-second timeout and falls back on missing keys, provider errors, rate limits, and unusable output. The UI labels model output as suggestions.

**How I checked:** inspected `src/services/model.js`, the suggestion route and browser request, ran fake-provider tests, and reviewed the official [model status](https://ai.google.dev/gemini-api/docs/models/gemini-2.5-flash) and [pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.5-flash-lite) pages on 2026-12-01. No key or user topic was sent to the provider.

## 9. MCP

The original Exercise 1 lecture MCP server remains separate. StudySync project tools map configured bearer tokens to server-side user IDs and call the shared services. MCP is not deployed or publicly exposed; `MCP_TOKEN`, `MCP_USER_ID`, and `MCP_TOKENS` are not needed by the web container.

**How I checked:** the Exercise 1 protocol conformance checker passed 12/12; Exercise 3 MCP integration checks passed 18/18. No public MCP endpoint or production token was created.
