# Readiness report: StudySync

StudySync is deployed on Render with Neon PostgreSQL. The project owner has reported manual production verification of the deployment, Neon, Google OAuth, Gemini, CI, persistence across redeploy, and Render rollback. The December 4 Chromium audit verified the three target widths, rendered text contrast, and control sizes. See the [UI checklist](docs/UI.md) for measurements and section 7 for verification gaps.

## 1. Live URL and how to verify it

Open [StudySync on Render](https://webdev-121326018.onrender.com) to view the sign-in page. The [health endpoint](https://webdev-121326018.onrender.com/health) should return HTTP 200 with `{"status":"ok","db":"ok"}` when PostgreSQL is ready.

**How I checked:** The project owner reported that the December 6 Codespaces Exercise 4 run passed all 34 checks, including the Render health endpoint, sign-in page, and page title. An earlier sandbox run could not resolve the Render hostname. The December 4 audit also recorded a direct health response of `{"status":"ok","db":"ok"}`.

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
| `GEMINI_API_KEY` | Optional | Enables hosted study suggestions; deterministic fallback works without it. | Provider key supplied through Render settings. | Yes |
| `MODEL_NAME` | Optional | Selects the model; defaults to `gemini-3.5-flash-lite`. | Optional deployment setting; otherwise the application default. | No |
| `MCP_STDIO_USER_ID` | Optional, MCP process only | Binds an isolated stdio process to one authenticated StudySync user. | Trusted launcher after authenticating the user. | No |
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

**How I checked:** automated tests cover retry-after-failure, readiness gating, unavailable-database startup, safe error responses, and sanitized diagnostic logs. A local Docker image reached `healthy` and returned `200 {"status":"ok","db":"ok"}` against only the dedicated local PostgreSQL test database. A separate local Docker container using an unreachable loopback PostgreSQL port remained running, logged a safe initialization diagnostic, returned `503 {"status":"error","db":"down"}`, and did not log its dummy connection credentials. These were the earlier local outage checks. The owner separately reported verifying Neon in production.

The project owner reports that a Render rollback was manually tested and completed successfully. The observed rollback duration was 11.3 seconds, and the application was subsequently restored to the intended version. This is owner-reported production evidence; no Neon database restore rehearsal is claimed.

## 4. Four states of one screen

Study Sessions has screenshot evidence for all four states. The error capture shows the current message. The empty screenshot shows earlier copy, and a browser test verified the current owner guidance.

| State | Evidence |
|---|---|
| Loading | [Initial group-list request](docs/ui/slow.png). A pending fetch stub also showed the Sessions list loading indicator. |
| Empty | [Empty Sessions after cancellation](docs/ui/empty.png) shows “No upcoming sessions for this group yet.” An empty response stub also verified the current next-step copy for owners and members. |
| Error | [Current Sessions error](docs/ui/error.png) shows “Sessions could not be loaded. Please try again.” Chromium reproduced it by aborting the selected group’s sessions request at 380 CSS pixels. |
| Success | [Scheduling confirmation](docs/ui/success.png) shows “Session scheduled.” and the populated Upcoming sessions list. |

**How I checked:** reviewed the supplied captures and exercised the Sessions list in Chromium with delayed, empty, aborted and successful requests. See the [UI checklist](docs/UI.md) for the other screens and remaining browser checks.

Additional UI verification on December 2, 2026: The project owner manually verified the complete keyboard-only workflow, visible keyboard focus, and visually stable page loading. Chrome DevTools audits on Study Groups and Study Sessions at 400px and 768px detected no horizontal overflow, viewport-escaping elements, undersized visible touch targets, missing visible form labels, or low-contrast candidates. The December 4 audit extended the rendered checks to 380, 768 and 1280 CSS pixels on all three screens.

## 5. Request waterfall

1. The browser requests `/` and is redirected to `/login` or `/study-groups`.
2. The protected groups screen starts `/api/courses` and `/api/groups` independently.
3. The protected sessions screen loads `/api/groups`; selecting a joined group loads `/api/groups/:id/sessions`.
4. Group and session changes use authenticated API routes and the same service-layer authorization rules as MCP tools.
5. A user-triggered suggestion posts to `/api/model/suggestions`; the server then calls the configured provider.
6. `/health` checks database initialization readiness and PostgreSQL with `SELECT 1`.

**Study Groups production waterfall (December 2, 2026)**

Page: `https://webdev-121326018.onrender.com/study-groups`

Measured after refreshing the authenticated Study Groups page:

| Resource | Type | Start (ms) | Duration (ms) | End (ms) |
|---|---|---:|---:|---:|
| `/styles.css` | Stylesheet | 217 | 188 | 405 |
| `/groups.js` | Script | 218 | 187 | 404 |
| `/api/courses` | Fetch | 416 | 206 | 622 |
| `/api/groups` | Fetch | 417 | 192 | 609 |

The navigation recorded 5 requests including the document, 2 of them API requests. The browser document load event was 418ms, and the last recorded resource completion was 622ms. `/api/courses` and `/api/groups` started approximately 1ms apart and overlapped; no unnecessary sequential dependency was observed between these calls. Resource timing values are relative to navigation start. The 622ms completion is not a measured final visual paint.

**Login page production waterfall (December 2, 2026)**

| Resource | Start (ms) | Duration (ms) | End (ms) |
|---|---:|---:|---:|
| `/styles.css` | 248 | 134 | 382 |
| `/login.js` | 249 | 134 | 383 |

The navigation recorded 3 requests including the document and 0 API requests. The document load event was 391ms; the last recorded resource completion was 383ms.

**How I checked:** traced the browser scripts, Express routes, service calls, and data helpers. The project owner used Chrome DevTools and the Performance API to record resource timing after refreshing the production pages. No cold-start measurement, full Core Web Vitals audit, or final visual paint measurement was performed.

## 6. Security basics checked

- Configuration validation rejects insecure production database URLs, non-HTTPS public origins, and weak or placeholder session secrets.
- Production sessions use the PostgreSQL `session` table created by migration 003; the session store does not silently create its table.
- The project owner inspected the production `connect.sid` cookie in Chrome DevTools → Application → Cookies. `HttpOnly`, `Secure`, and `SameSite=Lax` were enabled. HttpOnly prevents ordinary page JavaScript from reading the session cookie; Secure restricts sending it to HTTPS connections; SameSite=Lax reduces cross-site request risks while permitting appropriate top-level navigation. The application source (`src/app.js`) specifies a one-hour `maxAge`; this is a source-code setting, not a separate browser timing measurement.
- Google sign-in verifies session-bound state, PKCE, nonce, audience, and verified email. First-time linking to a local account requires successful local authentication, then an explicit Google-link flow; a verified email match alone cannot link an account.
- Protected API requests without authentication return `401`. Group deletion, group editing, and session scheduling authorization are enforced in services; group owners schedule sessions and members may view upcoming sessions. Existing automated tests cover owner deletion and reject deletion by another authenticated user with `403`. Server-side ownership restrictions have been reviewed in the code and verified by automated tests. A separate live two-account deletion attempt was not performed because a second production test account was unavailable.
- Generic client errors do not return stack traces or injected database connection details. Diagnostic logs omit exception messages, credentials, request data, and connection strings.
- The owner manually ran `git log -p | grep -i -E "secret|password|token|api_key"` and reviewed the resulting matches. The manual Git-history search returned references to environment-variable names, example values, test fixtures, placeholder credentials, and historical code changes. No obvious real production credentials were identified in the reviewed output. This is not a guarantee that every possible secret format has been detected.
- `.dockerignore` excludes local environment files, and the container runs as the non-root `node` user.
- CI is configured for tests, coverage, MCP conformance, Exercise 2/3 checks, and Docker image builds. The owner reported verifying CI for the deployed revision.

**How I checked:** local automated tests, configuration tests, migration tests on a dedicated local PostgreSQL database, Docker checks, and the Exercise 1–3 checkers. The owner separately reported verifying hosted OAuth and Neon. The December 4 audit confirmed that the [GitHub Actions run for the starting revision](https://github.com/IvanAndonov1/webdev-121326018/actions/runs/47371581799) passed all four jobs. An actionlint check of the workflow and a redacted Gitleaks scan of reachable history also passed.

## 7. Known gaps, ranked by risk

| Risk | Status | What remains |
|---|---|---|
| **High — database restore rehearsal** | Open | The project owner reports a successful Render rollback in 11.3 seconds, followed by restoration to the intended application version. A Neon database backup/restore rehearsal remains unverified. |
| **High — model data handling and billing** | Open | Confirm the active provider tier and data-handling settings. The owner verified model output. |
| **Medium — browser and accessibility checks** | Checklist evidence complete | Chromium verified responsive layout, rendered contrast, touch targets, and all 11 accessible input names. Axe-core found no missing labels. The project owner completed a keyboard-only workflow. In Codespaces, all six initial loading samples met the approximately 100 ms target at 380 × 800 with intercepted API responses. Spoken screen-reader announcements were not directly tested. See the [UI checklist](docs/UI.md). |
| **Medium — Sessions loading-space reservation** | Partially verified | The project owner observed stable loading. The audit moved the selected-group loading indicator next to the selector and captured the current error message. The Sessions panel and upcoming list now reserve minimum space in CSS. The updated footprint still needs a browser layout-shift measurement. |
| **Medium — live two-account authorization check** | Open | Code review and automated tests cover unauthenticated `401` responses and ownership-based deletion, including rejection of another user's deletion attempt. A separate live two-account deletion test was not performed because a second production test account was unavailable. |
| **Medium — local account onboarding** | Open | Google sign-in is the self-service path for new users. Local accounts require provisioning. |

### December 6 Codespaces verification

The project owner reported the following results from the normal Codespaces Bash terminal with the dedicated PostgreSQL test database running.

| Check | Result |
| --- | --- |
| Exercise 2 | 32/32 passed |
| Exercise 3 | 18/18 passed |
| Exercise 4 | 34/34 passed |
| Exercise 5 | 16/16 passed |
| Project checker | 7/7 passed |
| `npm test` | 114/114 passed |
| Service coverage | 100% lines, branches, and functions. All three gates passed. |
| Overall line coverage | 99.88%. The 80% gate passed. |
| MCP conformance | 12/12 passed |

The [local test instructions](README.md#local-test-database-and-verification) reproduce the database setup with PostgreSQL 16 on loopback port 55432. Earlier sandbox attempts were limited by local Docker, network and process access. Those attempts are recorded in the [verification log](AGENT_LOG.md#2026-12-06--local-test-reproduction-and-peer-review).

## 8. Model feature

The application sends the caller-provided topic and goal to the configured hosted model when the user requests suggestions. The browser currently supplies the topic entered in the form and the fixed goal `prepare for study session`; the service truncates both fields to 200 characters. The application does not intentionally attach email, password, group membership, or scheduled-session fields. However, a user can type personal or sensitive information into the topic, so the page warns against doing so.

The default model is `gemini-3.5-flash-lite`. The provider account tier and data-handling settings remain unconfirmed in this report.

The pricing page review recorded on 2026-12-01 lists paid standard text rates of **$0.30 per million input tokens** and **$2.50 per million output tokens** for the default model. With an illustrative 100 input tokens and 100 output tokens, the estimate is **$0.00028 per call**. This uses assumed token counts and excludes taxes. [Provider pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.5-flash-lite)

The service has a five-second timeout and falls back on missing keys, provider errors, rate limits, and unusable output. The UI labels model output as suggestions.

**How I checked:** reviewed the model service and the browser request, inspected the owner-supplied [hosted model result](docs/ui/kubernetes.png) and [fallback](docs/ui/fallback.png), and used a stubbed fallback response to verify that group actions still work. The project owner reported the real provider verification.

## 9. MCP

The original Exercise 1 lecture MCP server remains separate. StudySync project tools call the shared services using an identity bound by a trusted launcher through `MCP_STDIO_USER_ID` or resolved from configured legacy bearer mappings. MCP runs locally over stdio. The web container requires none of the MCP identity settings.

**How I checked:** The project owner reported 12/12 for MCP conformance and 18/18 for the Exercise 3 checker in the December 6 Codespaces run. The web deployment has no public MCP endpoint.
