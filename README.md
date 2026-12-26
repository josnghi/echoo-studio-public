# Echoo Studio

Echoo Studio is a Windows-first, local product surface for one KOC and the many content items that
KOC creates over time. One loopback-only control-plane host owns SQLite, managed assets, and the
supervised workers; both the React Studio and the local STDIO MCP adapter call the same application
service boundary.

Status: **M04 is Accepted / Closed — 2026-09-22; M05 is Accepted / Complete — 2026-09-07. M06 is
open: KI-194 is Accepted / Closed for the current single-live-generation model, M06-1 has named open
work, and M06-2 implementation is not authorized.** M06 adds the project-centric Studio, durable
characters and content items, truthful provider capability/policy/readiness, and keeps the M05
execution engine and safety semantics unchanged.

The installed build contains the constrained M05 live-provider path, so system status reports that
capability even when it is switched off. Live network and billable policy are off by default;
browser readiness remains `unknown — not checked` until an authorized operation establishes it.
The deterministic fake worker remains available for engineering verification. Publishing, remote
MCP transport, desktop packaging, credential capture, and automated sign-in do not exist.

## Requirements

- Windows
- Node.js `22.20.x`
- npm `10.9.3`

Install and verify:

```powershell
npm ci
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path (Get-Location) '.playwright-browsers'
npx playwright install chromium
npm run format:check
npm run lint
npm run typecheck
npm run test:unit
npm run test:integration
npm run test:ui
npm run build
npm run smoke:mcp
npm run test:e2e
```

The lockfile pins the complete dependency graph. Chromium is local E2E tooling only and is installed in the ignored repository-local browser cache above. Tests create databases and asset roots only in temporary directories.

## Runtime topology

Start the built Studio with `npm run studio`. It binds only to `127.0.0.1`, serves the built React shell, owns the sole normal SQLite/runtime composition, and writes an atomic discovery record beneath `%LOCALAPPDATA%\EchooStudio\runtime`. The browser receives an HttpOnly same-site session cookie and a CSRF token; it never receives the discovery service token. The STDIO MCP process reads discovery, verifies protocol and runtime identity, and acts only as a client of the same `ControlPlaneServices` implementation.

The default command leaves all live-provider and billable policy disabled. To enable the complete
authorized live slice, use the single operator switch:

```powershell
$env:ECHOO_LIVE_ENABLED = '1'
npm run studio
```

That switch derives Chrome debug port `9222` and the Google Flow compose URL. An operator may
override them with `ECHOO_CHROME_DEBUG_PORT` and `ECHOO_LIVE_COMPOSE_URL`; an invalid explicit port
is refused. Echoo never starts Chrome, probes for a signed-in session at startup, signs in, or opens
a provider account. The operator must start and sign in to their own Chrome separately. Enabling
the slice authorizes the existing safety-gated live path; it does not bypass preflight, approval,
presence, budget, idempotency, or reconciliation.

The fixed production port is `43127`. A second Studio instance is rejected before it opens SQLite or starts another worker. The standalone worker entry point is test-only and requires an explicit `ECHOO_TEST_STATE_ROOT`; no normal script starts it. Synthetic artifacts remain under the application-state root. The future user-media default is `%USERPROFILE%\Videos\Echoo Studio`; M02a does not create it.

## Moving existing local state

The normal default data root is the repository-local, gitignored `.echoo-data`; discovery remains in
the private `%LOCALAPPDATA%\EchooStudioRuntime\<repository-identity>` runtime root. To move an
existing `%LOCALAPPDATA%\EchooStudio` root, stop Echoo and run the explicit one-shot command
`npm run storage:migrate`. `--source`, `--destination`, and `--runtime-root`, when supplied, must
be absolute paths; an explicit destination that differs from the startup root is called out and
requires a matching `ECHOO_STATE_ROOT`. The command creates a disposable sibling staging directory,
copies only the legacy main DB/WAL into staging, never copies SHM, verifies the SQLite schema and
logical digest plus every managed-asset hash, and atomically promotes the result. On failure it
keeps and names staging so a new run is safe. The command never deletes or modifies the old root.
If the old root remains after a successful migration, Echoo starts only when its recorded path and
DB/WAL/SHM fingerprint still match, and prints a reminder to remove it manually after acceptance. The
`.echoo-data` directory contains private prompts, metadata, references, database and media; keep the
repository access boundary in mind and do not commit or broadly attach it.

## ChatGPT desktop MCP setup

First run `npm ci`, `npm run build`, and `npm run studio` in this repository. Leave Studio running, then open:

`Settings -> MCP servers -> Add server -> STDIO`

Use:

- Command: `C:\Program Files\nodejs\node.exe`
- Arguments: `D:\Application\AI-Projects\Echoo-studio\dist\apps\mcp-server\src\main.js`

Save and restart ChatGPT desktop. The MCP process is now a thin loopback client and will return a safe unavailable/identity error if Studio is absent or its discovery identity changes. Configure a write-prompting policy for every tool whose name is not in the documented read-only set, where the host supports tool policies. Do not mark `projects_create`, `workflows_validate`, `fake_jobs_enqueue`, or `fake_jobs_cancel` as read-only.

The project does not edit global ChatGPT or Codex configuration automatically.

## Repository layout

- `apps/control-plane`: sole normal runtime host, loopback server, and shutdown owner.
- `apps/studio-web`: React/Vite local Studio shell.
- `apps/worker`: deterministic worker and supervisor; standalone entry point is test-only.
- `apps/mcp-server`: official SDK STDIO adapter and loopback service client.
- `packages/domain`: versioned identities, states, costs, and transition policy.
- `packages/contracts`: untrusted-input Zod schemas, application persistence port, and safe projections.
- `packages/application`: shared control-plane service boundary.
- `packages/persistence`: ordered, atomic SQLite migration runner and repositories.
- `packages/workflow`: typed graph validation, plan compilation, and input hashing.
- `packages/adapters`: deterministic fake provider and provider-independent adapter boundaries.
- `packages/asset-store`: contained synthetic artifact writes and hashing.
- `packages/observability`: correlation IDs plus centralized allowlisted, bounded event/audit payloads.
- `packages/testkit`: deterministic KOC fixture without an application dependency.
- `packages/mcp-contracts`: explicit MCP tools, annotations, validation, and safe errors.
- `packages/loopback-transport`: shared schemas, secure HTTP host, service client, and browser client.
- `tests/helpers`: test-only runtime composition, clocks, and temporary cleanup.

## Documentation and contributor navigation

Start here. [docs/PROJECT_INDEX.md](docs/PROJECT_INDEX.md) is the documentation map: it names the one
authoritative source for each topic and defines precedence when sources conflict.

- [Documentation index](docs/PROJECT_INDEX.md) — start here
- [Current authorized task](docs/tasks/CURRENT_TASK.md) — what may be worked on right now
- [AI collaboration workflow](docs/AI_WORKFLOW.md)
- [Review reports](docs/reviews/)

Implementation agents read `docs/tasks/CURRENT_TASK.md` before changing anything. If it says
`Status: None`, there is no authorized work.

## Project and review navigation

- [Shared agent rules](AGENTS.md)
- [Claude role routing](CLAUDE.md)
- [Project context and independent-review handoff](docs/PROJECT_CONTEXT_AND_REVIEW_HANDOFF.md)
- [Independent code-review protocol](docs/CODE_REVIEW_PROTOCOL.md)
- [Database schema](docs/DATABASE_SCHEMA.md)
- [MCP contracts and setup](docs/MCP.md)
- [Milestone evidence](docs/MILESTONE_STATUS.md)

### Operating the Google Flow tab

While Echoo is generating, leave the Google Flow tab it is driving alone, including its Batch/Grid
controls. Interacting with that tab can make result attribution unprovable. Echoo then keeps the jobs
as **Chưa xác định**; resolve them in **Trung tâm việc (Job Center)**. Do not blindly resubmit them.
