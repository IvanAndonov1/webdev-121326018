
# Agent Log

This file records interactions with AI agents during the Web Development course.

## 2026-10-27 · MCP Server Implementation

- **Goal:** Implement a working MCP server using Node.js without an MCP SDK or framework.
- **Delegated:** Asked ChatGPT to explain the JSON-RPC protocol, review the implementation, and help troubleshoot errors.
- **Checkpoints:** Successfully implemented initialization, tool discovery, tool execution, and error handling. The server passed all 12 self-checks.
- **Went wrong:** Initially encountered incorrect file paths and confused the error handling for unknown tools with unknown JSON-RPC methods.
- **Changed by hand:** Corrected the `callTool()` and `handle()` functions, added error handling, and verified the responses using the course checker.

## 2026-10-27 · Gemini CLI Integration

- **Goal:** Connect Gemini CLI to the MCP server and verify that an AI agent can discover and use its tools.
- **Delegated:** Asked ChatGPT for help diagnosing slow responses and interpreting Gemini CLI debug logs.
- **Checkpoints:** Gemini CLI successfully connected to the MCP server named `my-project` and discovered both `find_lecture` and `count_lectures`.
- **Went wrong:** Gemini CLI failed to complete model requests. Debug logs showed repeated HTTP 503 `UNAVAILABLE` errors indicating high demand for the selected model. Even a simple arithmetic question failed to complete.
- **Changed by hand:** Tested different models, enabled debug logging, and inspected the API errors. No changes to the MCP server implementation were necessary.
- **Result:** MCP connection and tool discovery succeeded. Actual tool execution by Gemini remains unverified because of the model API failures.

## 2026-10-27 · npm Start Command

- **Goal:** Configure a standard command for starting the MCP server.
- **Delegated:** Asked ChatGPT to explain the npm configuration and verification steps.
- **Checkpoints:** Created `package.json`, added the `mcp` script, and successfully ran the course self-check through npm.
- **Went wrong:** No issues encountered.
- **Changed by hand:** Added the npm script and verified that `npm run --silent mcp` starts the server correctly.
- **Result:** All 12 self-checks passed.

## 2026-11-17 · Project Orientation

- **Goal:** Read the course scaffolding and understand how the repository is organized before implementing the remaining exercises.
- **Delegated:** Reviewed the repository-level documentation, the exercise check scripts, and the existing MCP server implementation.
- **Checkpoints:** Confirmed the repository is a course workspace with Exercise 1 in `mcp-server/` and the project work to be done in the root. The root `README.md` explains the expected deliverables, while `SPEC.md` is the place to define the app's goals, acceptance criteria, and architecture.
- **Went wrong:** No implementation work was started; this was an orientation pass only.
- **Changed by hand:** Confirmed the project structure, the CI workflow, and the `mcp` command contract.
- **Result:** The workspace is a blank course scaffold ready for the app specification and the eventual backend/frontend implementation.

## 2026-11-17 · Exercise 2 remediation and verification

- **Goal:** Repair the missing Exercise 2 implementation, fix the CI and security issues described in the review notes, and verify the project works reproducibly.
- **Delegated:** Reviewed the repository state, the course checkers, and the required fix list before building the minimal Project 2 app and validation suite.
- **Checkpoints:** Rebuilt the application around a simple Express + PostgreSQL stack, added a protected study-groups page, implemented local sign-in and session hardening, and verified the browser-side rendering uses safe text nodes.
- **Went wrong:** The repository started without the project code, so the work had to be reconstructed from the exercise requirements instead of patching a pre-existing implementation. The review notes also required explicit Postgres setup in CI and repeatable test isolation.
- **Changed by hand:** Added the app files under `src/`, `public/`, `tests/`, and `db/`, updated GitHub Actions to run PostgreSQL-backed tests and coverage, and corrected the specification and log files to match reality.
- **Result:** The app is ready for Exercise 2 validation with an explicit database setup, secure session handling, protected routes, and regression tests that cover the required behaviors.

## 2026-11-24 · Exercise 3 implementation plan · awaiting approval

- **Objective:** Complete Exercise 3 end to end for StudySync while preserving Exercise 1 and Exercise 2 behavior.
- **Selected feature:** PostgreSQL-backed study-group membership and study-session scheduling, with upcoming-session views, rescheduling, cancellation, authorization, model suggestions, and project MCP tools.
- **Agent/autonomy:** Copilot SDK in VS Code is acting as the implementation agent. The approved scope allows repository implementation and normal tests/commits; it does not authorize secrets, dependencies, applied migration edits, MCP tool changes, auth-rule changes, CI changes, coverage changes, pushes, or destructive cleanup. The plan below is awaiting human approval.
- **Autonomy boundaries:** Before implementation begins, no application code or migration is changed. After approval, implementation and verification proceed autonomously within this feature scope. Sensitive operations and destructive changes stop for explicit approval.

### Proposed implementation

1. **Database migration:** Add a numbered `002_study_sessions.sql` migration that extends `study_groups` with `max_members`, creates `study_sessions` with `TIMESTAMPTZ` start/end fields and foreign keys, records migration state, and adds membership/session indexes. UTC is the stored convention. A PostgreSQL exclusion constraint on `tstzrange(starts_at, ends_at, '[)')` plus a transaction/advisory lock prevents concurrent overlap in one group; PostgreSQL's btree GiST support will be enabled if available.
2. **Data access:** Add SQL owners under `src/db.js` or extracted data-access modules for group membership, capacity, session CRUD, upcoming sessions, and conflict-safe inserts/updates. Raw SQL remains outside HTTP and service layers.
3. **Service layer:** Add `src/services/groups.js`, `src/services/sessions.js`, and a shared typed error module. Services contain interval validation, membership eligibility, duplicate/capacity checks, ownership checks, and conflict translation; they use only data-access functions and expose no Express objects.
4. **REST API:** Add `/api/groups/:id/join`, `/api/groups/me`, `/api/groups/:id/sessions`, and `PATCH`/`DELETE /api/sessions/:id`. Route handlers read session identity and request structure only, call services, and map domain errors to 401/403/404/409/422/500 as appropriate. Fix the login `next` redirect to allow only safe local destinations.
5. **Authorization:** Membership is checked for scheduling and all writes use `req.session.user.id`; only `created_by` may reschedule/cancel. A token-to-user map will protect MCP identity.
6. **Browser UI:** Extend `public/groups.html` and `public/groups.js` with join/member state, upcoming-session loading/empty/error/success states, session scheduling, and creator-only reschedule/cancel controls using `textContent`. Add model suggestion output clearly labeled as a suggestion.
7. **Model feature:** Add a service module that calls a configured hosted provider with an `AbortSignal` timeout, strict response validation, and deterministic fallback for missing keys, timeout, provider failure/rate limiting, or malformed output. Tests inject a fake client and never call the network.
8. **MCP integration:** Preserve `find_lecture` and `count_lectures`; add at least `list_groups`, `join_group`, and `list_sessions`, all implemented by calling the shared StudySync services. MCP arguments carry a bearer token, mapped only on the server to a user id.
9. **Tests:** Add service direct tests and PostgreSQL-backed HTTP integration tests for duplicate/capacity/missing-group/interval/overlap/ownership/unauthenticated cases. Include exact-end, partial, contained, identical, cross-group, and parallel conflict boundaries; database state is asserted after failures. Existing tests and Exercise 1 tools remain in the suite.
10. **Scheduling conflict rule:** The service performs interval and overlap validation for clear domain errors, while the database exclusion constraint is the final authority for concurrent transactions. Both conflict paths translate to 409 and save no additional interval.
11. **Documentation and verification:** Update `SPEC.md` with AC-19 through AC-31, real test traceability, architecture, MCP table, and future-criterion pending mappings; add `docs/feature-3.md`, migration/setup docs, and log/usage evidence. Run test, coverage, MCP, Ex2, Ex3, and CI-related checks.

### Planned checkpoints and commits

- Plan review checkpoint: stop here for approval. If requested, record changes and rationale before application edits.
- Migration/checkpoint: migration mechanism, schema, fresh/upgrade database verification, existing suite, readable diff, commit.
- Service checkpoint: direct service tests for membership and scheduling rules turn red-to-green, commit.
- API checkpoint: HTTP integration tests and status-code behavior, commit.
- UI/model/MCP checkpoints: browser states, fake-model tests, and shared-service MCP tools each commit separately.
- Final checkpoint: mutation red-to-green evidence, full diff review, logs, checkers, and CI, then push only if approved by GitHub/platform process.

### Planned tests and preservation

- Business rule tests are named with AC identifiers. Genuinely future criteria (such as provider linking and additional screens) remain explicitly marked pending in test titles/spec rather than claimed implemented.
- Preserved behavior: bcrypt login, session fixation/logout, protected pages, owner-only deletion, seeded PostgreSQL data, Exercise 1 MCP protocol/tools, course/group/membership data, and existing CI jobs/coverage thresholds.

**Plan review status:** not yet reviewed or approved. No implementation work is being claimed as complete.

## 2026-11-24 · Exercise 3 implementation and verification

- **Objective:** Complete membership, scheduling, model suggestions, MCP integration, and Exercise 3 verification.
- **Agent used:** Copilot SDK in VS Code.
- **Autonomy level:** The follow-up implementation instruction authorized autonomous implementation within the planned feature scope. No human code/diff review is claimed.
- **Checkpoints:** Baseline commit `87de5fc` verified; local PostgreSQL test database started; migration and services committed; API/UI/model/MCP committed; official checkers, mutation test, and logs followed.
- **Approved plan and review:** The implementation plan was written first. The session follow-up instructed implementation and was treated as plan execution authorization; no separate human approval or diff review was claimed.
- **Changes requested in review:** No separate plan-change response was received.
- **Commits made:** `d7c0aaf` migration and services; `a92fbc3` API, UI, model, MCP, architecture, and Exercise 3 tests.
- **Problems encountered:** PostgreSQL initially was stopped; an isolated Docker test database was started on port 5433. A route-registration bug was corrected because new routes had been nested inside the group-create handler.
- **Corrections applied:** Exercise 3 routes were moved to top-level handlers, browser loading/empty strings were added to JavaScript, and HTTP fixture selection was corrected to join a group that the demo user did not already own.
- **Failure-test evidence:** The overlap exclusion constraint was dropped for an isolated test run. `node --test --test-name-pattern='AC-22 AC-23' tests/exercise3.test.js` failed with exit 1 and `Missing expected rejection.` The constraint was restored exactly, and the same command exited 0 with `# pass 1 / # fail 0`.
- **Unexpected changes:** Only necessary files for migration, service/API/UI/model/MCP, tests, specification, and documentation were changed. No unrelated dependency, CI, migration, secret, or authentication behavior was added.

- **Final verification:** Baseline and full Exercise 3 test suite passed 29/29 after the final test additions. Exercise 1 MCP conformance passed 12/12. Exercise 2 checker passed 32/32. Exercise 3 checker passed 18/18. The existing `npm run coverage` gate remains below its 100%-across-`src` threshold: latest run reported 95.23% lines, 88.56% branches, and 98.44% functions. It is not reported as passing and thresholds were not weakened.

## What the agent did that I did not ask for

The only additional implementation choices were closely scoped to the approved Exercise 3 feature: a server-side bearer-token/MCP user mapping, a model suggestion endpoint, migration-state tracking, UTC/TIMESTAMPTZ documentation, and additional pending-spec tests for genuinely future provider linking and extra-screen criteria. These additions support the requested feature and truthful traceability. No unrelated files or dependencies were added.

## 2026-11-24 · Coverage and incremental commit follow-up

- **Goal:** Close uncovered service, route, migration, transaction, and model fallback behavior and bring the repository to the required incremental-commit count.
- **Checkpoints:** Added direct tests for domain-error mapping, redirect guards, migration success/failure, join transaction fallbacks, service authorization/error branches, model validation, and database row fallbacks. The complete suite passes 32/32.
- **Coverage status:** The latest coverage run passes 100% line, branch, and function coverage. No threshold was changed and no test was weakened.
- **Corrections:** Expanded join and membership transaction outcomes, then made database client release explicit per join result to remove the remaining uncovered transaction path.
- **Commit:** Test and database fallback work was committed separately as `dfd5856`.
- **Verification:** Exercise 1 MCP conformance passes 12/12, Exercise 2 passes 32/32, and Exercise 3 passes 18/18. The full diff remains limited to Exercise 3 implementation, tests, and documentation.

## 2026-11-17 · Final Exercise 2 corrections

- **Goal:** Replace SHA-256 password storage with bcrypt, restore the course/group/membership relational model, and enforce study-group ownership authorization without changing Exercise 1 MCP behavior.
- **Checkpoints:** Added bcrypt password hashing and comparison, deterministic course and membership seeding, course and owner foreign keys, transactional owner checks for deletion, owner-aware browser controls, and additional PostgreSQL integration tests.
- **Went wrong:** The first PostgreSQL test run found no local listener on the test port, so the existing test container was started and the suite was rerun.
- **Changed by hand:** Updated `src/db.js`, `src/app.js`, `public/groups.js`, `db/schema.sql`, `SPEC.md`, `AGENT_LOG.md`, and `USAGE.md`; updated acceptance-criteria numbering and traceability.
- **Result:** The local Node test suite passed 15/15 after the PostgreSQL test database was available.

## 2026-11-24 · Exercise 3 CI, MCP security, and specification corrections

- **Goal:** Fix GitHub Actions PostgreSQL deadlocks, remove MCP bearer-token leakage, replace source-string MCP assertions with protocol integration tests, and align the specification and documentation with the implementation.
- **Root cause:** The Node test runner executed `tests/app.test.js` and `tests/exercise3.test.js` concurrently, and both suites truncated and seeded the same PostgreSQL test database. This caused 40P01 deadlocks in the test and coverage jobs.
- **Corrections:** Changed `npm test` and `npm run coverage` to use `--test-concurrency=1`; added a dedicated-test-database guard to `resetDatabase()`; removed raw MCP request logging and retained only non-sensitive JSON-RPC method/tool metadata; added spawned-child MCP JSON-RPC tests for initialization, tools/list, authentication, membership, scheduling, overlap, authorization, and token non-disclosure.
- **Specification corrections:** Removed unimplemented `find_group`, `create_group`, and `delete_group` MCP rows, added the original lecture tools, retained future MCP tools in a separate subsection, and updated AC-9, AC-30, and model traceability.
- **Documentation corrections:** Updated `AGENTS.md`, `SPEC.md`, `USAGE.md`, and the Spec vs result section. No migration was edited, no dependency or threshold changed, and no push was performed.

## 2026-12-01 · Exercise 4 Stage 2 database and service corrections

- **Goal:** Prepare the database for future Google identity linking and persistent PostgreSQL sessions; enforce group ownership in shared services; align session scheduling with the Study Groups requirements.
- **Database changes:** Added `003_google_accounts_and_sessions.sql` without modifying migrations 001 or 002. It preserves current user rows, adds a unique Google subject, permits provider-only accounts while requiring at least one authentication method, and creates the `connect-pg-simple` session table and expiry index. The OAuth flow and persistent session-store runtime are not implemented in this stage.
- **Migration evidence:** Exercised a fresh schema and a simulated existing Exercise 3 schema using isolated schemas inside a temporary local PostgreSQL 16 `studysync_test` database. Repeated initialization applied migrations once and preserved the fixture user's password hash, membership, scheduled study session, Google subject, and persistent-session row. This does not claim that a real external database was inspected.
- **Service and API changes:** Added owner-only group editing for name/description and moved group deletion authorization into `groupsService`; group owner/course are immutable. Group owners now schedule sessions, while members can view upcoming sessions. HTTP and MCP session operations use the same session service. Rescheduling and cancellation retain their existing creator-only rule.
- **Verification:** `npm test` passed 42/42; `npm run coverage` passed 42/42 with 100% line, branch, and function coverage; MCP conformance passed 12/12; Exercise 2 passed 32/32; Exercise 3 passed 18/18. The first targeted MCP test run exposed a test-fixture declaration-shadowing error; it was corrected before the final full verification. No deployment, external credential use, or human code review is claimed.

## 2026-12-01 · Exercise 4 Stage 3 OAuth and persistent sessions

- **Goal:** Implement verified Google sign-in and secure local-account linking while preserving local authentication, existing study data, and production session persistence.
- **Authentication and authorization:** Added Google OpenID Connect ID-token verification with state, PKCE, nonce, a ten-minute state lifetime, verified-email checks, collision detection, and authenticated-account linking. Anonymous Google sign-in links to one existing account only when its verified email matches; ambiguous matches and mismatched links are rejected. Login sessions are regenerated; linking retains the already-authenticated account.
- **Data and sessions:** Reused migration 003 without editing applied migrations or adding a new schema migration. Added atomic conditional Google-subject attachment and provider-only account creation. Production uses the migration-created PostgreSQL `session` table via `connect-pg-simple`, with automatic table creation disabled; development/test continue to use in-memory sessions. `supertest` is now a development dependency.
- **Evidence:** Fake-provider behavioral tests cover local/Google resolution to the same user, preserved memberships and scheduled sessions, verified and unverified emails, account collisions, unauthorized linking, OAuth state/PKCE/nonce, and session persistence across separate app instances. All tests used a separately named tmpfs-only PostgreSQL 16 container bound to loopback; pre-existing stopped containers and their volumes were not modified. No Google request, real credential, deployment, or external database was used.
- **Verification:** `npm test` passed 60/60. `npm run coverage` passed 60/60 with 100% line, branch, and function coverage. Exercise 1 MCP conformance passed 12/12; Exercise 2 passed 32/32; Exercise 3 passed 18/18. npm reported zero dependency vulnerabilities. Initial test/checker invocations inherited an unusable database setting and failed authentication; they were rerun with the explicit isolated test URL and passed. No database operation was made by the failed-authentication attempts.

## 2026-12-01 · Exercise 4 Stage 4 course selection and UI

- **Goal:** Close the three-screen and course-selection gaps while preserving the existing group, session, model, and login flows.
- **UI and API changes:** Added the protected study-sessions screen with schedule, edit, cancel, upcoming, loading, empty, error, and success states. Group scheduling is shown only for owners; members can select their groups and view upcoming sessions. Added an authenticated course catalog API and explicit course selection for group creation; group edits keep course and owner immutable. Login, groups, and sessions now share design tokens, visible focus styles, responsive CSS, labeled controls, and text-only rendering for stored values.
- **Documentation and limitations:** Updated AC-7 traceability and the UI checklist. The model request data is documented as user-entered topic plus the fixed study-session goal; no account or session data is intentionally sent. Responsive rendering, contrast measurement, keyboard-only use, screen-reader behavior, screenshots, and manual accessibility checks remain unverified.
- **Verification:** `npm test` and `npm run coverage` passed 62/62; line, branch, and function coverage each remained 100%. Exercise 1 MCP conformance passed 12/12; Exercise 2 passed 32/32; Exercise 3 passed 18/18. All database-backed checks used the isolated loopback PostgreSQL test database. No external provider, deployment, or real credential was used.

## 2026-12-01 · Exercise 4 Stage 5 production hardening

- **Goal:** Prepare the web application for container hosting with observable database health, safe HTTP failures, a production Docker image, updated CI, and an evidence-based readiness report.
- **Runtime and deployment changes:** Added `/health` with a database readiness query and non-sensitive 503 response; centralized API/page 404 and request-error handling; forwarded rejected login/model promises to Express error handling; and removed the startup URL log. Added a Node 22 production Dockerfile that installs production dependencies, runs as the non-root `node` user, and probes `/health`.
- **Model and disclosure:** Updated the default from the deprecated model identifier to `gemini-3.5-flash-lite`, with a fake-client test asserting the configured URL and topic/goal-only prompt. The UI warns users not to enter sensitive topics. No real API key or provider request was used. The readiness report records the topic and goal fields, possible user-entered personal data, unverified data terms/tier, and clearly labeled illustrative pricing.
- **CI:** The Node job now runs the Exercise 3 checker (which runs the suite) and fetches full history for commit-count traceability. The existing coverage thresholds and separate coverage job are unchanged. GitHub Actions has not run for these unpushed changes.
- **Verification:** `npm test` passed 65/65. `npm run coverage` passed 65/65 at 100% line, branch, and function coverage. Exercise 1 MCP conformance passed 12/12; Exercise 2 passed 32/32; Exercise 3 passed 18/18. The Exercise 4 checker passed 26/29; its three failures remain intentionally open because the UI checklist/screenshots require personal browser evidence and `course.json` has no real live URL. A local Docker image built and ran against only the dedicated local test database; Docker reported healthy, `/health` returned 200, and `/` returned the sign-in page. No browser, hosted database, deployment, rollback, restore, real OAuth, or model-provider verification is claimed.
- **Readiness limits:** The report leaves manual layout/accessibility, external OAuth, Neon persistence, rollback/restore, live URL, screenshots, and post-push CI evidence open. Fresh production deployments have no seeded users; first-user access requires configured Google sign-in or an approved account-provisioning process because there is no self-service local registration.
- **Review and commit status:** No human review is claimed. No push, deployment, external account action, real credential use, or destructive operation occurred.

## 2026-12-01 · Exercise 4 corrective review

- **Goal:** Address the five corrections from the user's independent review before any push.
- **Startup and health:** Environment validation still occurs before listening. The HTTP listener now starts before database initialization; initialization and development seeding retry in the background, and readiness remains false until both complete. `/health` returns exactly `200 {"status":"ok","db":"ok"}` when initialized and queryable, otherwise `503 {"status":"error","db":"down"}`.
- **Outage evidence:** Added a child-process test using an unreachable PostgreSQL port; it verifies the server binds and responds 503 without leaking dummy connection credentials. Rebuilt Docker image `studysync-corrective-20261201:verify`. A container against the dedicated local `studysync_test` database reached Docker `healthy`, served `/login`, and returned the exact healthy JSON. A separate container using a refused loopback database connection remained running and returned the exact down JSON; logs contained only a safe event, `ECONNREFUSED`, source location, and retry number. Only the two corrective verification containers were removed afterward; the existing PostgreSQL test container and its volume were not modified.
- **Google account linking:** Anonymous Google login no longer attaches a matching email to an existing local account. Users must first authenticate locally, then use the existing authenticated “Link Google account” action; the verified Google email must match the signed-in user. Google-only onboarding remains for unused emails. Behavioral tests cover rejected anonymous linking, legitimate linking to the same user with existing memberships/sessions preserved, unverified emails, duplicate/colliding accounts, and attempts to link another user's identity.
- **Diagnostics:** Unexpected request and startup exceptions are logged with a safe event/name/error code/source frame and static route context. Exception messages, request bodies, headers, query strings, and credentials are omitted. Configuration errors may include only their generated safe variable/message label so startup still identifies missing or invalid settings.
- **Documentation:** Reorganized `READINESS.md` to the required title and exactly nine numbered second-level headings, expanded the environment table with purpose/source/secret classification, retained unverified manual evidence as open, and placed deployment actions under a third-level heading. Added a code-derived architecture table for login, study-groups, and study-sessions in `SPEC.md`.
- **Verification:** `npm test` and `npm run coverage` passed 68/68; coverage is 100% line, branch, and function. Exercise 1 MCP conformance passed 12/12; Exercise 2 passed 32/32; Exercise 3 passed 18/18. Exercise 4 passed 26/29; only manual UI ticks/screenshots and the real live URL remain open. Docker build and both healthy/outage runtime checks passed. `git diff --check` and changed JavaScript syntax checks passed. No external OAuth, Neon, Render, production database, real credential, deployment, or push was used.

## 2026-12-02 · Exercise 4 finalization

- Reviewed the pre-existing Sessions error-copy change and the nine supplied screenshots. Updated the UI checklist and the nine-section readiness report using source checks, screenshot inspection, and the owner’s hosted verification summary.
- Stubbed Sessions loading, empty, and network error responses, plus the suggestion fallback and a subsequent group action. Checked the three HTML pages for explicit form labels, titles, and language.
- Left browser-only and incomplete UI requirements open. The empty Sessions capture and an updated error capture are still pending.
- Verified 14 PNG references across both documents and ran the Exercise 4 checker once. It passed 30/33, including UI evidence. The all-ticked check failed on 11 open items. The two public fetches failed, and a direct retry identified DNS resolution error `EAI_AGAIN`. The checker skipped the title check.

## 2026-12-03 · Exercise 5 peer-review remediation

- Confirmed R1–R3 with five deterministic regression cases on the original code and recorded three test-only commits before the fixes.
- Made group creation and its owner membership atomic, routed the create endpoint through the groups service, guarded the Sessions list against stale responses and errors, and negotiated MCP revision 2025-11-25.
- All five regression cases passed after the fixes. The MCP course checker passed 12 checks with the server connected through inherited pipes. The Exercise 5 checker passed the defense, traceability, and commit history checks with Git subprocess output captured through files. It still requires the student's `REVIEW.md`.
- Workspace Git metadata was read-only, so the commits were created in an isolated clone. GitHub DNS blocked the RED push before implementation. Loopback sockets were denied, which prevented verification of the full suite and coverage gates against a disposable PostgreSQL database.

## 2026-12-03 · Exercise 5 peer-review follow-up

- Preserved the Exercise 5 R1–R3 branch history. Recorded test-only commits for the untrusted mutation origin, malformed MCP inputs, and missing deletion diagnostics before fixing those defects.
- Moved group creation validation and error translation into the groups service. Added shared origin checks for authenticated mutations and logout, process-bound stdio authentication with legacy MCP compatibility, MCP argument validation, and sanitized DELETE route context.
- Verified the previous branch GREEN run through GitHub. The shell could not resolve GitHub for the new push, and the connector's write action was blocked by the session's approval policy. A disposable loopback PostgreSQL instance could not bind under the sandbox, leaving the full suite and coverage gates unverified locally.
- Recorded the compatibility and security limits in `docs/ex5-peer-remediation.md`. The synthetic mutation test proves what the handler did with an attached session. It does not demonstrate a browser exploit.

## 2026-12-04 · Final submission audit

- Installed locked dependencies and verified the test suite against a new loopback-only PostgreSQL cluster. Checked the course gates, CI workflow syntax, hosted health and sign-in HTML, and the published CI result for the starting revision.
- Used Playwright, Chromium and axe-core to measure responsive layout, feedback latency, rendered contrast, accessible names and touch targets. Kept pending feedback visible for group and session actions, corrected pressed-link contrast, enlarged the date/time picker triggers, and restored the course prompt after group editing.
- Added a full-group HTTP 409 and membership-count assertion to the existing acceptance tests and corrected the AC-19 through AC-21 evidence mapping. Updated the UI and readiness evidence. The review sources arrived in the later peer-review integration session.

## 2026-12-06 · Final completion and verification

- Fast-forwarded `fix/final-submission` to `origin/main` at `e1e5c91`; `HEAD` now matches the remote-tracking branch. Preserved the existing workspace changes and made no commit or push.
- Preserved the incoming StudySync R1–R6 findings and RED/GREEN evidence. Updated the Daniel peer-review section to state that the requested source file and underlying reports are unavailable; no findings or precision results were invented, and Daniel's repository was not modified.
- Added minimum space for the Study Sessions workspace and upcoming list during loading. The documented Playwright audit leaves initial loading timing and human screen-reader announcements open. No browser runtime/tool was available in this environment.
- Targeted R1–R6 regression tests passed 14/14. Exercise 2 passed 32/32; Exercise 3 passed 17/18 because the suite could not connect to the isolated local PostgreSQL target; Exercise 4 passed 33/34 with two UI items unticked; Exercise 5 passed 16/16; MCP conformance passed 12/12. The integrated project checker passed 3/7.
- `npm test` reported 54/114 passing and 60 failing after connections to `127.0.0.1:5432/studysync_test` were refused. `npm run coverage` therefore did not measure a complete run: service coverage was 27.32% lines, 65.52% branches, and 15.79% functions; overall coverage was 47.95% lines, 83.79% branches, and 44.74% functions. These figures do not establish the coverage gates.
- The Exercise 4 checker's read-only health, page, and title requests passed. No production or shared database, credentials, or model provider was used.

## 2026-12-06 · Local test reproduction and peer review

- Added `compose.test.yml` for disposable loopback PostgreSQL 16 and documented schema setup and verification with explicit test settings. Replaced the POSIX coverage command with a Node runner. A controlled command probe verified that both gates run and failure of either gives exit code 1.
- Integrated the two supplied reviews of Daniel’s pinned revision into Section 6. Preserved Sections 1–5 and the R1–R6 history. Formal course assignment remains unverified.
- Compose configuration passed. Container startup failed with Docker socket access denied, and schema setup failed with `connect EPERM` at `127.0.0.1:55432`. The suite reported 11 passing and 6 failing test files out of 17. Service coverage from the incomplete run was 27.32% lines, 65.52% branches, and 15.79% functions. Overall coverage was 47.83% lines, 83.51% branches, and 44.74% functions. Both gate commands returned nonzero.
- Exercise 2 passed 32/32. Exercises 3–5 returned 16/18, 30/33, and 14/16. The project checker returned 2/7 and MCP conformance returned 2/8 after reply timeouts. Node’s synchronous Git invocation returned `EPERM`. Direct Git history retained all six test-first pairs. Render DNS resolution failed, and Exercise 4 also reported the two unchecked UI items.
- Chromium startup failed with an operation-not-permitted error. Preserved the previous rendered UI results and left initial loading paint timing and human screen-reader verification open.

## 2026-12-06 · Final Codespaces verification

- The project owner reported Exercise 2 at 32/32, Exercise 3 at 18/18, Exercise 4 at 34/34, Exercise 5 at 16/16, the project checker at 7/7, and MCP conformance at 12/12. With the dedicated local PostgreSQL database running, all 114 tests passed. Service lines, branches, and functions reached 100% coverage, and overall line coverage reached 99.88%.
- The targeted Chromium run measured all six initial loading samples within 100 ms. Chromium’s Accessibility API and axe-core supplied the input-label evidence. Human screen-reader listening was outside the verification. See the [UI checklist](docs/UI.md).
- Preserved both peer-review reports alongside the consolidated Section 6 findings and the original R1–R6 evidence. Formal peer assignment and the student's confirmation of their defence notes remain open.
