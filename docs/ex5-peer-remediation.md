# Exercise 5 peer-review follow-up

| Finding | Disposition | Result |
| --- | --- | --- |
| Group creation service responsibility | Architectural improvement | The service validates the name and translates missing-course and unique-constraint errors. The POST handler serializes the existing responses. The persistence helper still protects direct callers and owns the transaction. |
| Authenticated mutation origin checks | Confirmed missing server-side defense, tracked as R4 | Protected API writes and session-bearing logout now use the same origin policy as local sign-in. Synthetic requests established that the old handlers reached the join service or destroyed a session when given a session and untrusted headers. They did not establish browser cookie delivery or demonstrate a live browser exploit. |
| MCP credentials in tool arguments | Exposure risk and compatibility hardening | Trusted launchers can bind an isolated stdio process to one authenticated user and leave credentials out of the model's tool inputs. Legacy shared processes still map bearer arguments to users. Tool histories can still contain those legacy arguments. There is no evidence that a real token was exposed. |
| MCP runtime argument validation | Confirmed functional defect, tracked as R5 | The tool boundary rejects malformed envelopes and invalid input types, ranges and lengths with a static invalid-params response. Service validation still handles session time semantics and domain authorization. |
| Missing DELETE request context | Confirmed diagnostics defect, tracked as R6 | Unexpected group deletion errors now include method and route template in sanitized diagnostics. The HTTP response is unchanged. The other domain error call sites in the app already carried request context. |

## Browser and API compatibility

`PUBLIC_BASE_URL` supplies the trusted application origin. Development defaults to `http://localhost:<PORT>`. A supplied Origin must match exactly. A Referer is consulted only when Origin is absent. Cross-site and same-site sibling Fetch Metadata values are rejected even if a request carries another qualifying header. Host headers are never used to infer the trusted origin.

When both Origin and Referer are absent, requests need browser-controlled same-origin Fetch Metadata, a JSON content type, or `X-StudySync-Request: 1`. The latter two are non-simple cross-origin requests that require browser preflight. StudySync does not grant cross-origin access to these requests. A non-browser client with a valid session can send JSON or explicitly send the header for a bodyless request. The header does not grant identity or override a mismatched Origin. The existing Google GET handshake uses its state, PKCE, and nonce checks.

## MCP launch modes

For an isolated client, configure `MCP_STDIO_USER_ID` in the trusted launcher's environment using the authenticated user's positive safe-integer StudySync ID. The launcher owns the authentication step and must restrict access to the child stdio streams. A model or tool argument cannot choose the process identity. The tool schemas in this mode omit bearer tokens, and the server rejects an explicit token argument. Launch a separate process per user. Do not share a bound process across users.

Existing clients can continue using `MCP_TOKENS` or `MCP_TOKEN` with `MCP_USER_ID` when the process-bound setting is absent. Legacy token arguments may still be recorded by the client. A malformed process-bound setting disables project-tool authentication instead of falling back to legacy credentials. Both modes use the same groups and sessions services for ownership and membership. Lecture tools remain public.
