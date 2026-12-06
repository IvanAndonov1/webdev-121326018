# StudyGroups peer review — first independent pass

**Reviewed repository:** https://github.com/danielgeorgiev10/webdev-121326029
**Revision:** `b403cdf232c3a9e64b123f641e45a607f1c84aca` (`main`, “Exercise 2: spec and slice 1”)
**Review method:** Independent source-code inspection of the public GitHub repository, its Exercise 2 specification, test suite and GitHub Actions job logs. This review did **not** execute the source or a PostgreSQL test database locally. Findings distinguish observed CI failures, code-level behavior, and unverified consequences.

## Scope and limitations

The revision principally implements Exercise 2, Slice 1: local-password sign-in, session cookies, a protected upcoming-meetings page, a PostgreSQL-backed meetings endpoint, and three acceptance tests. `SPEC.md` describes later-stage Google OAuth, Gemini-powered Study Assistant, invitations, and project-specific MCP tools, but those features are not present in the reviewed revision. These future features should not be mischaracterized as newly discovered defects in the existing Slice 1 implementation.

## Findings

### R1 — CI does not provision a PostgreSQL database for integration tests

- **Category / severity:** Test environment / delivery reliability — **High** (blocks current CI).
- **Evidence:** [`.github/workflows/ci.yml`, lines 10–26](https://github.com/danielgeorgiev10/webdev-121326029/blob/b403cdf/.github/workflows/ci.yml#L10-L26) runs `npm test` without PostgreSQL service, database creation or schema installation. [`test/slice1.test.js`, lines 37–67](https://github.com/danielgeorgiev10/webdev-121326029/blob/b403cdf/test/slice1.test.js#L37-L67) makes real `db.query` calls. [GitHub Actions run 45042853975](https://github.com/danielgeorgiev10/webdev-121326029/actions/runs/45042853975) failed its `test` and `coverage` jobs; AC-12 and AC-13 failed with `ECONNREFUSED`. The `mcp` and `spec` jobs passed.
- **Verdict:** **Confirmed by recorded CI execution.** A database connection is unavailable in the documented workflow; the logs establish a failure to connect, not a bug in the meetings SQL itself.
- **Recommended fix:** Provision an isolated PostgreSQL CI service, set a dedicated test `DATABASE_URL`, apply `src/data/schema.sql`, and use the exact same setup in test and coverage jobs. Add cleanup and rerun all checks; do not lower coverage gates.

### R2 — Database-writing tests have no production-database safeguard

- **Category / severity:** Test isolation / data integrity — **Medium**, potentially serious under a mistaken `DATABASE_URL` configuration.
- **Evidence:** [`src/data/db.js`, lines 1–9](https://github.com/danielgeorgiev10/webdev-121326029/blob/b403cdf/src/data/db.js#L1-L9) uses the configured `DATABASE_URL`, falling back to the ordinary `studygroups` database. [`test/slice1.test.js`, lines 37–67 and 104–130](https://github.com/danielgeorgiev10/webdev-121326029/blob/b403cdf/test/slice1.test.js#L37-L67) inserts and deletes real database records. There is no explicit test database name validation or `NODE_ENV=test` safeguard in these paths.
- **Verdict:** **Confirmed source-level isolation gap; no production data damage observed or claimed.**
- **Recommended fix:** Require a clearly designated test database for database-writing tests; reject non-test database names or unsafe hosts before any write, and use isolated fixture setup/cleanup. Do not test this by pointing at a production database.

### R3 — Malformed MCP requests can receive no JSON-RPC response

- **Category / severity:** MCP protocol reliability / input validation — **Medium**.
- **Evidence:** [`mcp-server/server.js`, lines 38–61, 77–104](https://github.com/danielgeorgiev10/webdev-121326029/blob/b403cdf/mcp-server/server.js#L38-L104) dereferences `message.params.protocolVersion`, `message.params.name`, and `message.params.arguments.number` without verifying that `params` and `arguments` exist and have appropriate shapes. The outer `catch` logs the error to stderr without sending a JSON-RPC error response.
- **Reproduction candidate:** Send `{"jsonrpc":"2.0","id":100,"method":"initialize"}` or `{"jsonrpc":"2.0","id":101,"method":"tools/call","params":{"name":"find_lecture"}}` to the stdio process. A compliant request should receive an appropriate protocol error, not silence. **These malformed requests were not executed as part of this first pass.**
- **Verdict:** **Code-path defect strongly supported by inspection; runtime reproduction pending.**
- **Recommended fix:** Validate envelopes and tool arguments at the MCP boundary; on invalid requests with an ID, return a valid JSON-RPC error (`-32602` for invalid params as applicable). Add malformed-request regression tests.

### R4 — HTTP routes disclose raw internal exception messages

- **Category / severity:** Information disclosure / HTTP error semantics — **Medium–Low**.
- **Evidence:** [`src/routes/auth.js`, lines 22–24 and 33–35](https://github.com/danielgeorgiev10/webdev-121326029/blob/b403cdf/src/routes/auth.js#L22-L35) sends `err.message` directly to the client and treats all login exceptions as `401`. [`src/routes/meetings.js`, lines 11–13](https://github.com/danielgeorgiev10/webdev-121326029/blob/b403cdf/src/routes/meetings.js#L11-L13) returns raw service/database error messages with `500`. For example, a database failure inside the login service is reported as an authentication error with its internal message rather than as an unavailable service.
- **Verdict:** **Confirmed source-level response behavior.** Actual disclosure of sensitive database details depends on the exception raised; no exploit or secret leak was observed.
- **Recommended fix:** Return constant safe public messages (`Invalid email or password` for invalid credentials, a generic message for unexpected 500 errors); log sanitized details server-side and distinguish known authentication failures from infrastructure faults. Add tests injecting service failures and asserting no internal message reaches the response.

## Additional observations (not counted as confirmed defects)

- MCP initialization echoes the client-supplied `protocolVersion` instead of negotiating against a supported version, [`mcp-server/server.js`, lines 45–50](https://github.com/danielgeorgiev10/webdev-121326029/blob/b403cdf/mcp-server/server.js#L45-L50). Add unsupported-version compatibility tests; exact behavior depends on the protocol version policy being targeted.
- [`package.json`, line 10](https://github.com/danielgeorgiev10/webdev-121326029/blob/b403cdf/package.json#L10) requires a local ignored `.env` file when starting through `npm start`; fresh-clone setup instructions should state how to create it. This is a reproducibility concern, not proof of a running-app security defect.
- `docs/UI.md` and `DEFENSE.md` remain templates; the full course submission has not been implemented at the inspected Exercise 2 revision. Do not score this as a defect in the already-implemented Slice 1 functionality.

## Independent verification still required

1. Run malformed MCP requests in a disposable clone and capture both stdout and stderr. Confirm R3 rather than relying solely on static reasoning.
2. Add focused, isolated tests that inject internal service errors and confirm R4. Do not induce failures against any production system.
3. Review test-database protections without exposing any real credentials or connecting to production. R2 is about unsafe configuration possibilities, not observed damage.
4. Perform another **independent agent pass**, retaining its original unedited findings. For each pass, calculate precision only after classifying and verifying its findings. No second-pass results or precision numbers have been invented in this report.
5. Confirm that this is the **assigned peer repository** for the course before treating this as the completed assigned-review deliverable.

## Coverage summary

- Source and GitHub Actions logs inspected; the exact revision and evidence paths are recorded.
- **One finding directly demonstrated in CI** (R1), **two source-level behaviors** (R2, R4), and **one source-supported protocol defect awaiting runtime reproduction** (R3).
- No GitHub commits, files or pull requests were changed in the colleague's repository.
