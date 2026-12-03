# StudySync Exercise 5 peer review

## 1. Review scope and methodology

This document records the responses to the external review of StudySync (`IvanAndonov1/webdev-121326018`, `main`). The reviewed baseline was `c2629375edef3a739615f0e3fdb0420bb2df87a8`, after the pre-Exercise 5 security remediation. The implementation and follow-up documentation were checked at `1e543a40368df3b07d651460b9d59866603e2a75`.

The colleague used two independent AI review passes. Gemini inspected an extracted, line-numbered source export and reported six findings. The second agent inspected incomplete source excerpts, explicitly lacked the ability to run database tests, and supplied an initial report followed by two independently identified findings. The export supported tracing the paths it contained. The second pass's initial security hypotheses had less supporting context, and its supplementary observations agreed with Gemini on the transaction and UI defects. There is no evidence of manual testing by the colleague.

The original reports are represented by the supplied findings summary. This document checks the claims against baseline and final source, the test-only and fix commits, existing authorization and model tests, and GitHub Actions run and job metadata. Repository records include [the remediation notes](docs/ex5-peer-remediation.md), [AGENT_LOG.md](AGENT_LOG.md), [USAGE.md](USAGE.md), and [SPEC.md](SPEC.md). Source inspection can establish a missing check or trace a guarded code path. Exploitability requires additional evidence about execution and the environment. The later regressions use an injected database client, controlled browser responses, synthetic authenticated HTTP requests, and MCP fixtures to test specific behavior.

## 2. Findings from the review of StudySync

The original IDs are scoped to each agent. Numbers in the original-report column refer to the supplied report order, with the second agent's supplementary items numbered 5 and 6. The first column uses the final remediation IDs. Severity describes the supported impact and is assessed here. Source line references in this table are at the reviewed baseline. Short commit IDs resolve to the full test and fix references in section 3.

| Final ID | Original agent and item | Category and severity | Baseline file and lines | Original verdict | Independent verification | Final disposition | Test / fix commits |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | Gemini 1, second agent supplementary 5 | Data integrity, medium | `src/db.js:300–333` | Confirmed non-atomic creation | Separate writes plus injected membership failure | Fixed with a transaction | `f3ef740` / `72a1f98` |
| R2 | Gemini 2, second agent supplementary 6 | UI correctness, medium | `public/sessions.js:48–105, 167–172` | Confirmed stale response race | Controlled success and rejection ordering | Fixed with a request generation guard | `8da1cfa` / `03f8fb3` |
| R3 | Second agent initial 2 | MCP interoperability, medium | `mcp-server/server.js:229–240` | Unsupported version echoed | Initialize fixtures exercise unsupported and invalid inputs | Fixed with explicit negotiation | `bd4ebe6` / `6b79cd1` |
| R4 | Second agent initial 1 | CSRF defense gap, medium | `src/app.js:180, 355–372, 443–450, 483–524` | Conditional CSRF risk | Synthetic session requests establish missing origin enforcement. Browser cookie delivery was unverified. | Added origin protection. Live-browser exploitation remains unverified. | `e57dfff` / `b468003` |
| R5 | Gemini 3, input validation | MCP input validation, medium | `mcp-server/server.js:48–82, 181–212, 251–256` | Runtime validation gap | Malformed calls reach the old handler and the regression checks rejection before service invocation | Fixed at tool boundary | `b3b24a8` / `cb51f95` |
| R6 | Gemini 4, DELETE error diagnostics | Diagnostics, low | `src/app.js:36–42, 526–532` | Missing request context in DELETE error handler | Injected unexpected deletion error checks log metadata | Fixed request context | `e7aa891` / `9a2ffa7` |
| — | Gemini 3, token exposure | Credential handling, conditional | `mcp-server/server.js:48–82, 125–140, 169–207` | Exposure risk and validation gap in one item | Legacy tokens are arguments visible to clients. No actual disclosure was evidenced. | Added process-bound option. Legacy exposure risk remains. | Compatibility tests and implementation in `cfade1c` |
| — | Gemini 4, group creation service boundary | Architecture, low | `src/app.js:422–440` | Confirmed service bypass | POST handler called persistence and translated errors directly | Routed through the service and moved policy there | Route wiring in `72a1f98`; service refactor and tests in `1fbf7cf`, expanded tests in `83960e6` |
| — | Gemini 5 | Stored XSS hypothesis, severity unsubstantiated | `public/groups.js:108–122, 218–228`; `public/sessions.js:70–79` | Investigated false positive | The cited values enter text nodes | Disputed for the cited renderers | Existing source and UI/model coverage |
| — | Gemini 6 | Cross-user authorization hypothesis, severity unsubstantiated | `src/services/groups.js:23–72`; `src/services/sessions.js:17–65` | Investigated false positive | Ownership, membership, and creator checks plus acceptance tests | Disputed for the cited operations | Existing AC-13, AC-22, AC-25, AC-26, AC-32 tests |
| — | Second agent initial 3 | MCP authentication hypothesis, severity unsubstantiated | `mcp-server/server.js:125–140, 169–212` | Unauthenticated project-tool access claim | Unmapped callers are rejected before project services | False positive for project tools. Lecture tools are public. | Existing AC-9/AC-30 test plus `cfade1c` compatibility tests |
| — | Second agent initial 4 | Model prompt injection / SSRF hypothesis, severity unsubstantiated | `src/services/model.js:20–51`; `src/app.js:510–524` | Unsubstantiated hypothesis from incomplete excerpts | Prompt input can influence suggestions. Source shows a fixed provider host and a text response. | No privileged action or attacker-controlled outbound host established | Existing fake-provider tests |

## 3. Отговори на рецензията за моя проект

### R1 — Atomic group creation

Confirmed by both agents and by the test “R1 rolls back the group insert when owner membership creation fails” in `tests/group-creation.test.js:5`. It injects a membership-write failure and asserts the single-client sequence through rollback and release, with no pool-level insert. At the baseline each insert used a separate pool query. The fix wraps both inserts in one transaction on a checked-out client, commits after inserting the owner membership, rolls back on error, and releases the client even when rollback fails (`src/db.js:300–348` at the final revision). The targeted failure test uses a mock client.

Test `f3ef7408537dacb9c4a140693fc4469925cb0055` → fix `72a1f9822fdf22b2b01bb7a81ae0898c4b1e6e7b`. [First RED][red1] · [First GREEN][green1]

### R2 — Stale session responses

Confirmed by both agents. Each session load now records a generation, and both the success and error paths exit when that generation has been superseded. Earlier requests may still complete, but only the latest can update the list, loading indicator, or error state. The regressions “R2 an older successful load cannot render after the current group” and “R2 an older error cannot clear the current loading state or show an error” are in `tests/sessions-ui.test.js:40,54`. They use deterministic fetch and DOM fixtures.

Test `8da1cfa48dc1adcc391ebc680afc92e1f23d93f5` → fix `03f8fb3cbbc0d032c32767323c1bbfdb3bd8eda5`. [First RED][red1] · [First GREEN][green1]

### R3 — MCP protocol negotiation

Confirmed. The baseline echoed the requested version and dereferenced missing parameters. Initialize now returns the server's supported course revision `2025-11-25` for a date-shaped version string and returns JSON-RPC invalid params for a missing or malformed value (`mcp-server/server.js:268–283`). A client must support the returned version for interoperability. The exact regressions are “R3 negotiates the course protocol when the requested version is unsupported” and “R3 rejects missing and invalid protocol versions as invalid params” in `tests/mcp-negotiation.test.js:36,41`.

Test `bd4ebe6cd565f14f59908e78f2a803d2a656aacf` → fix `6b79cd16083c92fcdd1af7ce12058887812da477`. [First RED][red1] · [First GREEN][green1]

### R4 — Origin protection on authenticated mutations

Partially confirmed. The baseline already used `SameSite=Lax` cookies, while the authenticated write handlers and logout lacked the shared origin check. “R4 authenticated join rejects foreign and sibling origins before the service” and “R4 logout rejects an untrusted source without destroying the session” (`tests/mutation-origin.test.js:32,83`) attach a synthetic session and exercise the server's decision. They establish the missing defense. Browser cookie delivery and a live-browser exploit were unverified.

The fix applies the shared origin check to authenticated API writes and to logout with a signed-in or OAuth-handshake session (`src/app.js:80–129,376–395`). It expects the origin configured by `PUBLIC_BASE_URL` (localhost with the configured port in development), checks Referer when Origin is absent, and rejects cross-site and same-site sibling Fetch Metadata values. With neither Origin nor Referer, it accepts same-origin Fetch Metadata, JSON content type, or `X-StudySync-Request: 1`. Browsers require preflight for cross-origin JSON or a custom header, and the app provides no cross-origin grant. Non-browser session clients can use JSON or the explicit header, which confers no authentication and cannot override a foreign Origin. The Google GET flow retains its state, PKCE, and nonce checks.

Test `e57dfffba8b2c9e287766188fbaad6f65b050009` → fix `b468003ceae938f87b3c0ad5ab3eb281e81ee7ae`. The across-route test “every API mutation uses the origin check before processing authenticated requests” was added in `83960e632fc4269a1ba3570f4ecd03b467ec3869`. [Second RED][red2] · [Second GREEN][green2]

### R5 — Runtime MCP argument validation and credential handling

Confirmed for runtime input validation. The advertised schemas previously did not enforce the call boundary. The server now checks the call parameters and validates declared arguments for required fields, types, integer bounds, and string lengths before dispatch. Invalid inputs receive a static JSON-RPC `-32602` error, while missing credentials retain an unauthorized tool result for otherwise valid calls (`mcp-server/server.js:97–121,178–190,296–300`). Session time semantics and domain permissions remain service responsibilities. The regressions are “R5 invalid group IDs are rejected at the MCP boundary before services” and “R5 malformed MCP envelopes and fields return safe invalid params errors” in `tests/mcp-input.test.js:45,56`.

Test `b3b24a8612bc483c614d4b24aaed167ef68182e3` → fix `cb51f9580ef728efe34bb495b3affc97345a796d`. [Second RED][red2] · [Second GREEN][green2]

The token observation identifies exposure risk. The evidence contains no observed credential leak. Follow-up `cfade1c1935d8fe1ce28b028dbc0ced9feb2264e` added `MCP_STDIO_USER_ID`, so a trusted launcher can bind a dedicated stdio process to an authenticated user's StudySync ID. Bound schemas omit the token and calls with explicit tokens are rejected in valid bound mode. Invalid bound configuration denies project-tool authentication. The launcher owns authentication and stdio isolation and must use one process per user. Legacy `MCP_TOKENS` or `MCP_TOKEN` with `MCP_USER_ID` remain available when binding is absent. Client histories can still record legacy bearer arguments. The same commit adds “trusted stdio identity is bound to the process and keeps credentials out of calls” and “legacy token maps preserve multiple identities and caller arguments cannot elevate privileges” (`tests/mcp-input.test.js:78,100`). [Second GREEN][green2]

### R6 — DELETE error diagnostics

Gemini identified the missing request context in finding 4. The defect was confirmed by “R6 unexpected group DELETE errors log the method and route template” in `tests/group-delete-logging.test.js:11`. It injects a group deletion failure. The baseline handler omitted the request when calling `sendDomainError`. The fix passes it so an unexpected failure includes the HTTP method and route template in sanitized diagnostics. The generic HTTP 500 response is preserved (`src/app.js:36–42,543–549` at the final revision).

Test `e7aa89179ceffc15eb9f75f6c3d43f2f0201cf6f` → fix `9a2ffa7150fb257c0639970405b661b68ffdb5fa`. [Second RED][red2] · [Second GREEN][green2]

### Group creation service responsibility

Gemini's architecture observation was confirmed. R1 introduced the route-to-service entry point. Follow-up `1fbf7cf4fbb4042982f581c385589329c9628d2b` moved name validation and missing-course and unique-constraint error translation into `src/services/groups.js`, with the route serializing the resulting HTTP responses. The persistence helper still protects direct callers and owns the transaction. “group creation validates its name and translates persistence errors at the service boundary” in `tests/group-creation-service.test.js:11` was added with the refactor and expanded in `83960e632fc4269a1ba3570f4ecd03b467ec3869`. This improvement has no separate test-first ID. The application still has direct data access in routes such as the course selector and group listing (`src/app.js:424–435`). [First GREEN][green1] · [Second GREEN][green2]

### Disputed or unsubstantiated findings

- **Stored XSS.** The group name and description, session title and displayed details, and model suggestion items are inserted via `textContent` at the baseline lines in section 2. HTML-looking values in those fields render as text. The verdict covers those sinks. Existing fake-provider and browser-state coverage is in `tests/exercise3.test.js` (AC-29/AC-31). No dedicated fix was needed for these renderers.
- **Cross-user group/session access.** Group edits and deletion check ownership. Scheduling checks group ownership, upcoming-session reads require ownership or membership, and rescheduling and cancellation check the session creator. See the baseline services cited in section 2 and `tests/exercise3.test.js:221,257,310` for the acceptance cases. The identified paths already enforced the claimed boundary.
- **Unauthenticated MCP project tools.** Baseline project handlers resolve identity through server-configured token mappings and return an unauthorized result for unmapped tokens before reaching the service. Public lecture tools and tool discovery are intentional. Existing coverage is “AC-9 and AC-30 MCP project tools reuse services and carry authenticated identity” (`tests/exercise3.test.js:408`). The process-bound change adds an alternative identity mechanism.
- **Model prompt injection / SSRF.** The hypothesis remains unsubstantiated. Topic and goal enter a bounded prompt. The provider request uses the fixed host shown in `src/services/model.js:32`, and the handler returns bounded suggestion strings or fallback text. Prompt influence on the suggestion text is possible. The reviewed call path supplies no privileged model actions, and the excerpts and subsequent evidence show no attacker-controlled destination. `tests/exercise3.test.js:601,672` uses fake-provider checks for the fields and fallback behavior. There is no exploit regression or corresponding fix for this hypothesis.

## 4. Точност по прегледи

The denominator for each pass is its six original reported items. Each item occupies one category. A compound item counts once as a confirmed-defect item when at least one of its observations is a confirmed defect. Gemini item 3 qualifies through the runtime validation gap, and item 4 qualifies through the DELETE diagnostics defect. The credential handling risk in item 3 and the architectural observation in item 4 are documented in the findings table and replies without adding items to the tally. The second pass's initial CSRF item is counted as a confirmed missing defense, with the live-browser claim left conditional. The model prompt injection and SSRF claims occupy one unresolved item because they were reported together. Agreement across the two agents counts once per agent for each independently reported defect.

| External pass | Items with confirmed defects | Architecture-only items | False positives | Unresolved hypotheses | Confirmed-defect items / reported items |
| --- | --- | --- | --- | --- | --- |
| Gemini, six items from the source export | 4 (atomicity, stale responses, argument validation, DELETE diagnostics) | 0 | 2 (stored XSS, cross-user bypass) | 0 | 4/6 (66.7%) |
| Second agent, four initial plus two supplementary items | 4 (missing origin protection, protocol negotiation, atomicity, stale responses) | 0 | 1 (unauthenticated project-tool access) | 1 (model prompt injection / SSRF) | 4/6 (66.7%) |

The second agent's initial report contributes two confirmed defects out of four items. Its supplementary report contributes two out of two. These ratios describe confirmed defects in the external StudySync reviews. They do not measure validated exploits or the precision of my future review of the assigned colleague project.

## 5. Потвърдени проблеми, които никой агент не откри

Gemini finding 4 included the missing DELETE request context tracked as R6. The baseline call site, regression, and fix establish the defect and its correction. No additional finding discovered independently after both agent reviews can be established from the available evidence.

## 6. My assigned peer-project review: PENDING

I have not yet reviewed my assigned colleague's repository because the colleague requested that I postpone it. This portion of Exercise 5 remains outstanding. The StudySync findings above are the incoming review and my responses.

After conducting the assigned review, add the following evidence.

- The assigned repository URL, exact reviewed revision, and inspection scope.
- The independent review passes, actual agent usage and access limits, and finding IDs R1–R4 with severity, code evidence, verification steps and results, and verdicts.
- The precision for each pass, with denominators, and any independently verified problem the agents missed.
- The review and submission evidence required by the course, including which checks were executed and any verification limits.

## 7. Final evidence and limitations

All six `test(Rn)` commits precede their corresponding `fix(Rn)` commits in the current Git history. Each RED revision contains its batch's three regression commits and precedes its batch's fixes. GitHub Actions run and job metadata confirmed the following revisions and outcomes.

| Sequence | Run and exact head | Workflow | test | coverage | mcp | spec |
| --- | --- | --- | --- | --- | --- | --- |
| R1–R3 RED | [47180561094][red1] · `bd4ebe6cd565f14f59908e78f2a803d2a656aacf` | Failure | Fail | Fail | Pass | Pass |
| R1–R3 GREEN | [47181274394][green1] · `0527ae5d4fda17b7eb8257505b187e7d58305f45` | Success | Pass | Pass | Pass | Pass |
| R4–R6 RED | [47185888047][red2] · `e7aa89179ceffc15eb9f75f6c3d43f2f0201cf6f` | Failure | Fail | Fail | Pass | Pass |
| R4–R6 GREEN | [47186639357][green2] · `1e543a40368df3b07d651460b9d59866603e2a75` | Success | Pass | Pass | Pass | Pass |

CI verification is at job level. Individual failing assertions are described by the committed tests and repository records. The public run pages required sign-in for detailed logs. The documentation pass did not rerun the application suite, exercise the production database, send a live model request, use real MCP credentials, or perform a manual cross-origin browser test or accessibility audit. The original follow-up logs also record local limits on disposable PostgreSQL verification. Existing automated CI evidence covers the test, coverage, MCP, and spec jobs at both GREEN revisions.

The architecture still mixes service-backed routes with direct database helpers. Trusted-process MCP identity relies on an authenticating launcher and isolated stdio. Legacy clients retain bearer arguments. The origin policy relies on correct deployment origin configuration and applies alongside session authentication.

The local `node checks/ex5.mjs` run passed 16/16 structural checks, including its `DEFENSE.md` heuristic. The university deliverable remains incomplete. The assigned peer-project review and the student's personally written `DEFENSE.md` still need to be completed before submission and defence. The structural checker cannot verify that a real assigned review took place or that the student authored the defence answers.

[red1]: https://github.com/IvanAndonov1/webdev-121326018/actions/runs/47180561094
[green1]: https://github.com/IvanAndonov1/webdev-121326018/actions/runs/47181274394
[red2]: https://github.com/IvanAndonov1/webdev-121326018/actions/runs/47185888047
[green2]: https://github.com/IvanAndonov1/webdev-121326018/actions/runs/47186639357
