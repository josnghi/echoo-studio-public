# Echoo Studio STDIO MCP contracts and local setup

The frozen 11-tool contract remains version `1` and uses `@modelcontextprotocol/sdk` `1.30.0` and
Zod `4.4.3`. M06 adds no tool or action capability. D-087 remains enforced: MCP cannot trigger,
approve, confirm, or reconcile a live consequential action.

The MCP **actions** remain deterministic, non-billable fake work only. The runtime build itself can
support live and billable work through the separately gated Studio path, so `system_status`
additively reports build capability, authoritative process enablement, and tri-state provider
readiness instead of describing an unchecked/disconnected live-capable build as fake-only. Channel
profiles, scripts, references, preflight, approvals, live generation, and the new M06 product writes
remain absent from MCP; the human-decision route refuses a service credential (D-062). All inputs
are untrusted and pass versioned schemas before the router invokes asynchronous
`ControlPlaneServices`. Results use a versioned envelope with a correlation ID, structured data or a
safe error, and no secret/session/path/blob fields.

## Tools

| Tool | Classification | Purpose |
|---|---|---|
| `system_status` | Read-only | Safety flags, milestone, execution mode, and migrations. |
| `projects_list` | Read-only | List projects. |
| `projects_get` | Read-only | Get one project by opaque ID. |
| `jobs_get_status` | Read-only | Durable state, progress, safe error, run IDs, and asset IDs. |
| `runs_get_status` | Read-only | Retry lineage and run state. |
| `assets_list` | Read-only | Safe managed-asset metadata and `echoo://` references. |
| `assets_get` | Read-only | One safe managed-asset record. |
| `projects_create` | Non-billable write | Create a local project. |
| `workflows_validate` | Non-billable write | Validate/compile without enqueue or external I/O. |
| `fake_jobs_enqueue` | Non-billable write | Enqueue a free deterministic fake job. |
| `fake_jobs_cancel` | Non-billable destructive write | Request cooperative cancellation. |

All tools set `openWorldHint: false`. Read-only tools set `readOnlyHint: true`. Writes set it to `false`; cancellation is additionally marked destructive and idempotent. A host should prompt before non-read-only calls where policy configuration is supported.

There is no approval, confirmation, generation submission, paid action, or publishing tool. The conceptual `ConsequentialActionPreparation` contract can represent `awaiting_approval` with `approvalCreated: false` and `submissionPerformed: false`; no M01 code path creates approval or submits work.

## Safe error codes

M01.1 maps typed application errors structurally and never parses encoded exception messages. The response envelope and tool data shapes remain contract version `1`. Stable MCP failure codes are:

- `TOOL_NOT_FOUND`: the requested name is outside the frozen 11-tool surface.
- `INVALID_INPUT`: tool input failed its versioned schema.
- `NOT_FOUND`: a requested project, job, run, or asset view was absent.
- `PROJECT_NOT_FOUND`: enqueue referenced a project that does not exist.
- `WORKFLOW_INVALID`: semantic workflow validation failed.
- `JOB_PERSISTENCE_FAILED`: a newly persisted job could not be read back.
- `REQUEST_REJECTED`: a fixed fallback for unexpected application failures.

Failure messages are safe fixed/public messages. Structured validation payloads, raw exceptions, prompts, paths, and sensitive values are not returned.

## Safe references

Asset results expose `echoo://assets/{opaqueAssetId}` plus hash, MIME type, size, origin, and lineage. They never expose `internal_relative_path`, an unrestricted filesystem path, or artifact bytes.

## M02a process boundary

The STDIO process no longer constructs `SqliteStore`, assets, the fake adapter, or a worker. It reads `%LOCALAPPDATA%\EchooStudio\runtime\control-plane.discovery.json`, validates the closed discovery schema and service token, checks the loopback handshake/runtime identity, and forwards only typed application-service operations over authenticated loopback HTTP. Discovery and handshake failures map to safe typed transport errors; the token is never returned as MCP content.

This loopback channel is an internal service transport, not remote MCP and not MCP Streamable HTTP. The MCP tool names, input schemas, annotations, result envelopes, resource references, and contract version remain unchanged from M01/M01.1.

## ChatGPT desktop

Run `npm ci`, `npm run build`, and `npm run studio`. Leave the Studio control plane running, then use:

- Command: `C:\Program Files\nodejs\node.exe`
- Argument: `D:\Application\AI-Projects\Echoo-studio\dist\apps\mcp-server\src\main.js`

In ChatGPT desktop: `Settings -> MCP servers -> Add server -> STDIO`, enter the command and argument, save, and restart. If Studio is not running, the MCP host fails closed with a safe unavailable error instead of opening an independent database or worker.

The smoke test starts the built Studio, discovers it from the built STDIO process, verifies all 11
tools and annotations at contract version 1, checks truthful build/policy status, completes a durable
fake job and safe synthetic asset lookup, then confirms graceful discovery cleanup.
