# Web Development course · your workspace

This repository is your workspace for the whole course: Exercise 1 in `mcp-server/`, and your project (Exercises 2–5) in the rest of it. Everything runs in your browser through GitHub Codespaces, so nothing needs to be installed on your laptop.

By the end you hand in one working application: a backend and a frontend over a real database, sign-in with a password **and** with a provider, a feature that uses a model, your own MCP server over the same data, a UI that holds up on a phone and a keyboard, and tests that trace to the criteria in your spec. The full target is on the course site under **Resources → The course project**, and the questions you will be asked about it are under **Resources → The defence**. Read both before you start Exercise 2.

## Start

1. On the course template page, click **Use this template → Create a new repository**. Make it **public** and name it `webdev-<your faculty number>`.
2. Your repository is public, so the lecturer and your Exercise 5 review partner can read it without an invitation. That also means **no keys, passwords or client secrets ever go into it**: put them in **Settings → Secrets and variables → Codespaces** instead, where the workspace picks them up as environment variables.
3. Click **Code → Codespaces → Create codespace on main**. The first start takes a few minutes while the tools are installed.
4. When the terminal shows `Workspace ready`, type `gemini` and follow the sign-in steps on the course setup page.
5. Fill in `AGENTS.md` as you go, and add one entry to `AGENT_LOG.md` and `USAGE.md` after every agent session.

The course setup page explains accounts, sign-in, free limits and what to do if something goes wrong.

## What is already here

| Path | What it is for |
|---|---|
| `.devcontainer/` | The workspace definition: Node 22, Python 3.12, SQLite, Docker, GitHub CLI, Gemini CLI |
| `.gemini/settings.json` | Tells Gemini CLI to read `AGENTS.md`, and where it finds your MCP servers (Exercise 1) |
| `.vscode/mcp.json` | The same for Copilot, if you use it (the key is `servers`) |
| `.github/workflows/ci.yml` | Runs your tests, the coverage gate, the MCP conformance check and the spec check on every push |
| `AGENTS.md` | Instructions your agent reads every session |
| `SPEC.md` | Your project specification (Exercise 2) |
| `AGENT_LOG.md`, `USAGE.md` | The logs you keep from Exercise 1 on |
| `mcp-server/` | Exercise 1, with `lectures.json`, `messages.jsonl` and the self-check `check.mjs` |
| `checks/` | One self-check per exercise: `node checks/ex2.mjs`, `ex3`, `ex4`, `ex5`, plus `project.mjs` before the defence |
| `docs/UI.md` | The UI checklist your project is graded against (Exercise 4) |
| `REVIEW.md` | Exercise 5 review evidence and R1–R6 remediation history |
| `DEFENSE.md` | Your notes for the defence (Exercise 5) |
| `.env.example` | Every environment variable your app needs, with placeholder values |
| `course.json` | How to start your MCP server, and where your deployment answers |

## Course configuration

Two facts about your copy that nobody can work out by reading the code:

```json
{
  "mcp": "npm run mcp",
  "liveUrl": "https://webdev-121326018.onrender.com"
}
```

`mcp` is the command that starts your MCP server, which the Exercise 1 check runs.
`package.json` defines the `mcp` script. `liveUrl` points to the Render deployment. The self-checks read both values from `course.json`.

## Local test database and verification

Use Node.js 22, the dependencies from `package-lock.json` (`npm ci` on a fresh checkout), and Docker Compose v2 with a running local Docker engine. Start the isolated PostgreSQL 16 database from the repository root.

```sh
docker compose -f compose.test.yml up -d --wait --wait-timeout 90
```

Compose uses the `studysync-test` project, a disposable data directory, and the loopback binding `127.0.0.1:55432`. If Docker reports that the port is occupied, resolve that conflict before running the suite. Run one suite at a time because its integration tests reset the same fixture tables.

Set the test environment in the same terminal for every command below. These values are local fixtures.

**Bash or zsh**

```sh
export NODE_ENV=test
export DATABASE_URL=postgresql://studysync_test:local-studysync-test@127.0.0.1:55432/studysync_test
export SESSION_SECRET=studysync-local-test-signing-fixture
```

**PowerShell**

```powershell
$env:NODE_ENV = 'test'
$env:DATABASE_URL = 'postgresql://studysync_test:local-studysync-test@127.0.0.1:55432/studysync_test'
$env:SESSION_SECRET = 'studysync-local-test-signing-fixture'
```

Initialize the schema and migrations, then run verification. The Exercise 4 checker contacts the deployment in `course.json`. The project checker reruns the exercise and coverage checks.

```sh
npm run setup-db
npm test
npm run coverage
node checks/ex2.mjs
node checks/ex3.mjs
node checks/ex4.mjs
node checks/ex5.mjs
node checks/project.mjs
node mcp-server/check.mjs -- node mcp-server/server.js
git diff --check
```

Stop the database and discard its disposable data. Close the test terminal before returning to development.

```sh
docker compose -f compose.test.yml down
```

## Reproduce the loading measurement

Run the standalone Playwright check in Codespaces Bash. It uses intercepted API fixtures with the actual frontend assets. Add `--record` after the script name to save a completed run to the UI checklist.

```bash
npm exec --yes --package=playwright@1.51.1 --call \
  'playwright install chromium && NODE_PATH="$(dirname "$(dirname "$(command -v playwright)")")" node scripts/check-ui-loading.cjs'
```

## Showing your work

When an exercise is done, commit and push, so your work is on GitHub and CI has run on it. Then ask the assistant to check your work in the room. They go through the exercise page's **What the assistant checks** list with you, at your codespace, and either accept the exercise or tell you exactly what is still missing.

## Save your free quota

Stop the codespace when you finish (**Code → Codespaces → … → Stop codespace**) and delete codespaces you no longer need.
