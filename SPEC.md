# StudySync

## Project option
Study groups.

## Goals
- Help students find or create study groups around a topic, deadline, or course.
- Let a signed-in student review nearby groups, create a new group, and remove one they created.
- Keep the app easy to run in Codespaces with a local PostgreSQL database and simple browser-based flows.

## Non-goals
- We are not building Google OAuth or other social sign-in for Exercise 2.
- We are not implementing a model-powered recommender or AI-generated summaries yet.
- We are not building a production-ready multi-tenant backend or a distributed cache.
- We are not building chat, scheduling, or calendar integrations in this slice.
- We are not building mobile-native clients or a desktop app.

## Constraints
- The application must run in a simple Node.js and PostgreSQL setup, with no extra framework beyond Express.
- Every request must be accountable to the database state and the authenticated user context.
- The code must be safe against direct HTML injection from stored group names and descriptions.
- The repository must keep the Exercise 1 MCP server working without changing its contract.

## The model feature
- Provider: Google Gemini API. Default model: `gemini-3.5-flash-lite`, settable with `MODEL_NAME`. The prior `gemini-2.5-flash` default is deprecated and automatically routes to the replacement model.
- Input: the user provides a course topic, weak area, or study goal, and the app asks the model for suggestions.
- Output: the model returns a small list of group names or revision prompts labeled as suggestions, never as facts the app already knows.
- When it fails: the app shows a friendly fallback message, keeps the rest of the screen usable, and does not block the user from browsing study groups.

## Auth
- Local: the app uses email and password sign-in against the `users` table in PostgreSQL.
- Provider: Google OAuth uses OpenID Connect identity verification, session-bound state, PKCE, a nonce, and a verified email claim. Google configuration is optional; the local-password flow remains available when Google is not configured.
- Linking: users must first sign in with their local password, then explicitly link Google from the authenticated study-groups page. The verified Google email must match that account; linking adds the provider subject to the existing user row, preserving memberships and scheduled sessions. Anonymous Google sign-in never links an existing local account by email alone. New Google identities with unused emails may create Google-only accounts. Ambiguous email matches, mismatched identities, and competing provider links are rejected.
- Sessions: production uses the PostgreSQL `connect-pg-simple` store and the table introduced by migration `003_google_accounts_and_sessions.sql`; development and tests use the in-memory store. Production cookies are secure and trust the configured single hosting proxy.

## MCP tools
| Tool | What it does | Who may call it |
| --- | --- | --- |
| `find_lecture` | Retrieves one locally stored lecture by lecture number. | MCP client. |
| `count_lectures` | Counts all locally stored lectures. | MCP client. |
| `list_groups` | Lists the authenticated student's joined StudySync groups through the shared group service. | Authenticated MCP identity from a trusted process or a mapped legacy bearer token. |
| `join_group` | Joins an open study group through the shared membership service and enforces capacity and duplicate rules. | Authenticated MCP identity. |
| `list_sessions` | Lists upcoming sessions for a group when the authenticated MCP user is a member. | Authenticated MCP identity. |
| `schedule_session` | Creates a study session through the shared scheduling service and enforces group-owner and overlap rules. | Authenticated MCP identity matching the group owner. |

### Future MCP tools
- `find_group`, `create_group`, and `delete_group` are not implemented as MCP tools in this project.

## UI
- Stack: Node.js, Express, PostgreSQL, HTML, CSS, and a small browser script with no extra framework.
- Screens: login page, protected study-groups page with course selection and group management, and protected study-session page.
- Shared design tokens define spacing, color, typography, and card styles. Screens provide loading, empty, error, and success feedback.
- The app uses visible focus styles, 44-pixel minimum interactive controls, labeled inputs, and safe text rendering for stored values. Actual viewport, contrast, keyboard, and assistive-technology checks remain manual.

## Architecture
- `server.js` boots the app and initializes the database schema.
- `src/app.js` handles Express routes, login/logout flows, auth guarding, and authenticated API endpoints.
- `src/db.js` owns database queries, repeatable schema bootstrap, numbered-migration execution, and deterministic development seeds.
- `src/services/groups.js` enforces owner-only group editing/deletion; `src/services/sessions.js` enforces owner-only scheduling and member access to upcoming sessions for HTTP and MCP callers.
- `db/migrations/003_google_accounts_and_sessions.sql` adds provider-only account support, a unique Google subject, and the PostgreSQL session-store table used by production.
- `public/groups.html` and `public/groups.js` render and update the study-groups page in the browser.
- The Exercise 1 MCP server in `mcp-server/server.js` stays separate and is not used as a direct database layer for the web app.

### Browser screens

| Screen | Rendering strategy and source | Loading behavior | Rationale |
| --- | --- | --- | --- |
| Login | `src/app.js` serves `public/login.html`; `public/login.js` submits credentials with `fetch` and updates the status message using DOM text. | Starts with an instruction, displays a signing-in status, then shows success or a readable error; the submit button is re-enabled after failure. | Keeps authentication server-owned while providing inline feedback and enabling the protected Google-link flow after local sign-in. |
| Study groups | `src/app.js` protects and serves `public/groups.html`; `public/groups.js` fetches courses/groups and creates DOM nodes, assigning stored values through text properties rather than HTML interpolation. | Course selector and group list expose loading, empty, error, and success states; model suggestions have their own pending/fallback feedback. | Preserves a small no-framework client, safe rendering, and the existing group/course workflows. |
| Study sessions | `src/app.js` protects and serves `public/sessions.html`; `public/sessions.js` fetches groups and upcoming sessions and builds interactive DOM elements. | Group/session loading, empty results, API failures, and successful scheduling/edit/cancel operations are surfaced in the page. | Separates session management from group discovery while reusing authenticated API and service-layer authorization. |

These are code-derived rendering and state descriptions. Viewport measurements, rendered screenshots, keyboard-only checks, contrast measurements, and assistive-technology observations remain for manual review.

## Acceptance criteria
- [AC-1] A registered student can sign in with a valid local email and password and is redirected to the study-groups page.
- [AC-2] A student who enters an invalid email or password sees a 401-level authentication failure and no authenticated session is created.
- [AC-3] The database stores at least users, courses, study groups, and group memberships with valid foreign keys.
- [AC-4] A study group belongs to exactly one course and exactly one owner.
- [AC-5] The application has at least one many-to-many user-to-group membership relationship.
- [AC-6] Google or another provider-based sign-in and secure account linking are implemented in the full project.
- [AC-7] The full project provides login, study-group, and study-session screens with keyboard-visible focus and responsive navigation.
- [AC-8] The full project integrates a hosted model and displays a timeout or fallback message for provider failures.
- [AC-9] The full project exposes at least three project-specific MCP tools through the Exercise 1 server boundary.
- [AC-10] The full project exposes a REST API and enforces server-side authorization.

### Slice 1: sign-in and study-groups list
- [AC-11] A signed-in student can fetch a database-backed list of groups with course and owner information.
- [AC-12] A signed-in student can create a group that is owned by that student's authenticated user record.
- [AC-13] Only the owner can delete a group; another authenticated user receives 403 and the unauthenticated response is 401.
- [AC-14] A successful login regenerates the session ID before the user is attached to the session.
- [AC-15] Logging out destroys the server-side session and clears the browser cookie that identifies it.
- [AC-16] A direct request to `/groups.html` or `/api/groups` without a valid session is rejected with the appropriate redirect or 401.
- [AC-17] Malicious HTML stored in a group name or description is rendered as text by browser code instead of executing.
- [AC-18] Database setup is repeatable and test state is isolated, resetting only the dedicated test database.

### Slice 2: study-group membership and session scheduling
- [AC-19] A signed-in student joins an open study group and PostgreSQL records exactly one membership.
- [AC-20] Attempting to join the same group twice returns 409 Conflict and leaves one membership row.
- [AC-21] Attempting to join a full study group returns 409 Conflict and inserts no membership.
- [AC-22] The group owner schedules a valid session, and group members can view it in the upcoming-session list.
- [AC-23] Scheduling a partially, fully, or identically overlapping session in the same group returns 409 Conflict and saves no session.
- [AC-24] A session whose end is not later than its start returns 422 Unprocessable Entity.
- [AC-25] The authenticated session creator can reschedule or cancel only their own session.
- [AC-26] Another authenticated student attempting to modify or cancel another user's session receives 403 Forbidden.
- [AC-27] An unauthenticated user attempting to create, modify, or cancel a session receives 401 Unauthorized.
- [AC-28] A nonexistent study group or session returns 404 Not Found.
- [AC-29] The browser clearly shows loading, empty, success, and error states for membership and scheduling.
- [AC-30] Project MCP tools call the shared service functions and enforce the same authenticated identity and authorization rules as the HTTP API.
- [AC-31] Model-assisted study suggestions are valid, labeled, and fall back deterministically without preventing manual scheduling.
- [AC-32] Only a group's owner can edit its name and description; its owner and associated course remain immutable.
- [AC-33] Fresh installations and existing Exercise 3 databases apply new numbered migrations once without losing user, membership, scheduled-session, or persistent-session data.

## Traceability
| Criterion | Test |
| --- | --- |
| AC-1 | `tests/app.test.js` valid local login |
| AC-2 | `tests/app.test.js` invalid password rejection |
| AC-3 | `tests/app.test.js` course, group, and membership database relationships |
| AC-4 | `tests/app.test.js` group course and owner foreign keys |
| AC-5 | `tests/app.test.js` unique many-to-many membership |
| AC-6 | `tests/google-auth.test.js` verified account linking, user/session preservation, unverified email rejection, collisions, and unauthorized linking |
| AC-7 | `tests/app.test.js` authenticated login, groups, sessions routes, and shared focus/responsive styles |
| AC-8 | `tests/exercise3.test.js` fake-provider model fallback and timeout behavior |
| AC-9 | `tests/exercise3.test.js` real spawned-MCP protocol and StudySync tool integration |
| AC-10 | `tests/app.test.js` API and server-side ownership authorization |
| AC-11 | `tests/app.test.js` authenticated database-backed group list |
| AC-12 | `tests/app.test.js` group creation assigns authenticated owner |
| AC-13 | `tests/app.test.js` HTTP deletion outcomes and `tests/exercise3.test.js` service-layer owner enforcement |
| AC-14 | `tests/app.test.js` session fixation prevention |
| AC-15 | `tests/app.test.js` logout destroys session and clears cookie |
| AC-16 | `tests/app.test.js` protected page and API authentication |
| AC-17 | `tests/app.test.js` malicious HTML is treated as text |
| AC-18 | `tests/app.test.js` database reset and repeatable setup |
| AC-19 | `tests/exercise3.test.js` duplicate and capacity membership rules |
| AC-20 | `tests/exercise3.test.js` duplicate and capacity membership rules |
| AC-21 | `tests/exercise3.test.js` HTTP duplicate join and unauthenticated membership |
| AC-22 | `tests/exercise3.test.js` owner-only scheduling and member visibility |
| AC-23 | `tests/exercise3.test.js` overlap and boundary scheduling |
| AC-24 | `tests/exercise3.test.js` invalid intervals and unauthenticated scheduling |
| AC-25 | `tests/exercise3.test.js` creator-only reschedule and cancel |
| AC-26 | `tests/exercise3.test.js` creator-only reschedule and cancel |
| AC-27 | `tests/exercise3.test.js` invalid intervals and unauthenticated scheduling |
| AC-28 | `tests/exercise3.test.js` nonexistent resources |
| AC-29 | `tests/exercise3.test.js` browser states and model fallback |
| AC-30 | `tests/exercise3.test.js` real MCP authentication, membership, scheduling, overlap, and identity integration |
| AC-31 | `tests/exercise3.test.js` browser states and model fallback |
| AC-32 | `tests/app.test.js` HTTP edit permissions and `tests/exercise3.test.js` service-layer ownership |
| AC-33 | `tests/migrations.test.js` fresh and existing Exercise 3 migration compatibility |

## Spec vs result
- Passed criteria: StudySync has local sign-in, PostgreSQL-backed groups and memberships, protected browser/API flows, owner-authorized group editing/deletion and session scheduling, member access to upcoming sessions, creator authorization, model fallback, and real protocol-level MCP tools.
- Stage 2 database preparation: migration 003 is covered against fresh and existing Exercise 3 schemas. Stage 3 behavioral tests exercise Google OAuth state/PKCE/nonce validation, verified-email linking, collisions, and PostgreSQL session persistence across app instances.
- Missed or corrected behavior: Passwords use bcrypt instead of unsalted SHA-256, the MCP specification now lists only implemented tools, MCP bearer-token diagnostics do not expose raw requests, and test database resets are guarded and serialized.
- Remaining full-project gap: AC-7's three screens and shared interaction styles are implemented and covered by route/markup tests, but keyboard-only use, contrast measurements, screen-reader behavior, and responsive rendering still require manual verification. Other criteria are mapped to their listed behavioral tests; passing checkers alone is not treated as evidence.
