
# Usage

This file records AI agent usage during the Web Development course.

| Date | Tool | Input tokens | Output tokens | Credits (if no tokens) | List-price cost |
|---|---|---:|---:|---|---|
| 2026-10-27 | Gemini CLI | 3,644 | 71 | | $0.00127 |
| 2026-11-17 | Copilot SDK in VS Code | — | — | Project orientation and repository review | — |
| 2026-11-17 | Copilot SDK in VS Code | — | — | Final Exercise 2 password, schema, ownership, test, and documentation corrections | — |
| 2026-11-24 | Copilot SDK in VS Code | — | — | Exercise 3 implementation, PostgreSQL migration, services, API, UI, model, MCP, tests, checkers, and logs | — |
| 2026-11-24 | Copilot SDK in VS Code | — | — | Exercise 3 CI isolation, MCP security, real protocol integration tests, specification, and documentation corrections | — |
| 2026-12-01 | Copilot SDK in VS Code | — | — | Exercise 4 Stage 3 Google OAuth linking and PostgreSQL production sessions | — |
| 2026-12-01 | Copilot SDK in VS Code | — | — | Exercise 4 Stage 4 course selection, session screen, shared UI states, and accessibility preparation | — |
| 2026-12-01 | Copilot SDK in VS Code | — | — | Exercise 4 Stage 5 Docker, health/error handling, CI, model-input disclosure, readiness report, and local verification | — |
| 2026-12-01 | Copilot SDK in VS Code | — | — | Exercise 4 corrective review: database-outage health readiness, password-proven Google linking, safe diagnostics, architecture table, and final local verification | — |

## Session Notes

The recorded Gemini CLI session was used to test MCP integration.

Gemini successfully connected to the custom MCP server and discovered its two tools. However, requests to the Gemini model API repeatedly failed with HTTP 503 `UNAVAILABLE` errors.

The recorded token counts come from Gemini CLI's usage statistics. They do not represent a successful MCP tool execution.

The 2026-11-17 Copilot SDK session was used to audit the repository, confirm the missing project state, and complete the Exercise 2 remediation described in the review notes.

The 2026-12-01 Copilot SDK session used injected Google OAuth fakes and an isolated local PostgreSQL database. No real OAuth credentials or provider requests were used.

The 2026-12-01 Stage 4 session added a protected study-session screen and course selection. Automated tests and course checkers passed; viewport rendering and manual accessibility checks were not performed.

The 2026-12-01 Stage 5 session added production-container and health-check support, safe HTTP error responses, CI integration, and the readiness draft. Automated tests and a local Docker run passed, but there was no hosted deployment, browser/accessibility verification, real provider request, external OAuth verification, or human review.

The 2026-12-01 corrective review session moved database initialization behind the listening HTTP server, verified healthy and refused-database Docker behavior against only local resources, required local authentication before linking Google to an existing account, and updated the architecture/readiness documentation. Browser, hosted deployment, and external account verification were outside that session. Later evidence is recorded in `READINESS.md`.

## Pricing Reference

No model pricing was used during the Exercise 2 remediation session. The earlier Gemini CLI entry is retained as historical usage only.

## 2026-12-02 · Exercise 4 finalization

Codex reviewed the existing screenshots and frontend, ran lightweight checks with stubbed browser APIs and an HTML parser, and updated the UI and readiness evidence. Tool-reported token counts, credits, and cost are unavailable for this session.

## 2026-12-06 · Final completion and verification

Copilot SDK in VS Code fast-forwarded the feature branch to `origin/main`, updated the review and readiness documentation, retained the Sessions loading-space improvement, and ran the requested checkers and tests. Full-suite and coverage results were blocked by the unavailable isolated local PostgreSQL server. The requested Daniel peer-review source was not present, so no peer findings were fabricated. No production database, real credentials, model provider, push, or commit was used. Session token counts, credits, and cost are unavailable.

## 2026-12-03 · Exercise 5 peer-review remediation

Codex added and ran regression tests, implemented the three fixes, and ran local verification and course checks. The regressions used an injected database client, controlled browser responses, and synthetic MCP requests. No production database or model API was contacted during testing. Session token counts, credits, and cost are unavailable.

## 2026-12-03 · Exercise 5 peer-review follow-up

Codex added test-first regressions, implemented the remaining five peer-review changes, and ran local tests and course checks. The checks used synthetic session fixtures and fake MCP services. No production database, real bearer token, or model request was used in testing. Session token counts, credits, and cost are unavailable.

## 2026-12-04 · Final submission audit

Codex ran repository and browser verification, made small frontend and documentation fixes, strengthened membership test evidence, and recorded submission blockers. Browser tests used disposable local data and the deterministic model fallback. Session token counts, credits and cost are unavailable.

## 2026-12-06 · Local test reproduction and peer review

Codex added the isolated test database configuration and cross-platform coverage runner, integrated the supplied peer-review evidence, and ran local verification attempts. The environment denied Docker and loopback database access. Session token counts, credits, and cost are unavailable.

## 2026-12-06 · Final coursework cleanup

Codex organized the independent peer-review sources and documented the project owner’s successful Codespaces verification. The final cleanup used Git diff and JavaScript syntax checks. Session token counts, credits, and cost are unavailable.
