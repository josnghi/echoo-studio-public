# Echoo Studio System Architecture

Status: M01 and M01.1 Accepted / Complete; M02a Accepted / Complete — 2026-08-22 — independent verdict: Pass; M02b Accepted / Complete — 2026-08-23, tagged `m02b-complete`; M03 Accepted / Complete — 2026-08-26, tagged `m03-complete`, independent exit review Pass with no Critical and no High
Architecture stage: implemented M02a local control-plane and Studio-shell slice plus the M02b product workspaces, inside a broader target architecture

> **Delivery boundary:** This document describes the target architecture. M02a delivers the React shell and a loopback HTTP control plane; it does not deliver WebSockets, a browser worker/extension, OS-vault integration, real providers, paid actions, approvals, publishing, remote MCP, or desktop packaging.

## 1. Recommendation

Build Echoo Studio as a Windows-first, local-first, single-user strict TypeScript modular monolith with four runtime roles:

1. A React studio UI.
2. A loopback-only control plane that owns domain state and the API.
3. One or more supervised workers that execute leased jobs through isolated adapters.
4. A local MCP server runtime through which ChatGPT desktop/Codex invokes the same control-plane application services as the UI.

Use SQLite as the durable source of truth and a dedicated filesystem asset store for media. Prefer STDIO MCP for the initial local ChatGPT desktop/Codex integration. Streamable HTTP and Secure MCP Tunnel are later remote-access options. Keep a companion browser extension optional and narrowly scoped for providers that require in-browser interaction; neither MCP nor the extension may become or bypass the control plane.

This direction intentionally reuses behavioral concepts, not legacy code or folder architecture.

## 2. Logical architecture

```text
React Studio UI
    |
    | versioned local HTTP/WebSocket contracts
    v
Local Control Plane
    |- Project / Workflow service
    |- Graph compiler and capability validator
    |- Prompt / Reference profile service
    |- Job scheduler and lease service
    |- Asset catalog
    |- Settings and secret-reference service
    |- Approval and consequential-action service
    `- Event/read-model service
          |
          | SQLite transactions + leases
          v
Supervised Worker Pool
    |- Fake/dry-run adapter
    |- Provider API adapters
    |- Browser automation adapters
    |- CLI/native adapters
    `- Deterministic media adapters
          |
          v
Approved Asset Root + External Providers/Browsers

ChatGPT desktop/Codex
    |
    | local STDIO MCP
    v
Local MCP Server Runtime
    |
    | versioned application-service calls
    `-------------------------------> Local Control Plane
```

The MCP runtime is a protocol adapter. It does not own business state, open SQLite independently for domain writes, invoke workers directly, or call provider/browser adapters. Every MCP operation receives the same validation, persistence, approval, limit, and audit behavior as a UI operation.

## 3. Recommended repository shape for M01+

This is a target, not an instruction to scaffold during M00:

```text
apps/
  studio-web/             React UI
  control-plane/          loopback API and scheduler
  worker/                 supervised job executor
  mcp-server/             local STDIO MCP protocol adapter
packages/
  domain/                 entities, states, policies, error taxonomy
  contracts/              versioned API/event schemas
  persistence/            SQLite repositories and migrations
  workflow/               graph compiler and execution planning
  adapters/               provider/browser/CLI/local adapter interfaces
  asset-store/            managed files, metadata, hashing, streaming
  observability/          redaction, structured logs, diagnostics
  testkit/                fakes, clocks, fixtures, failure injection
  mcp-contracts/          tool/resource schemas mapped to application services
docs/
```

Provider-specific adapters should be separate packages/modules only when their dependencies or release cadence justify it. Avoid premature microservices.

## 4. Domain model

### 4.1 Stable identities

```text
Project
  `- WorkflowDefinition (schema/version)
       `- Job (one user request and immutable input snapshot)
            `- Run (initial execution or retry/resume lineage)
                 `- NodeRun
                      `- ActionAttempt

ProviderOperation          remote side-effect/polling identity
WorkerLease                temporary ownership of a runtime resource
Asset                      managed source or derived media
ArtifactLink               parent/child and job/node provenance
ApprovalSnapshot           immutable user authorization for a consequential action
KocChannelProfile          channel voice, audience, platform, and constraints
IdentityProfile            product/character lock and managed references
SceneTemplate              reusable scene/prompt structure and revision
```

Browser window IDs, tab IDs, process IDs, paths, and provider labels are resource bindings, never domain identities.

### 4.2 Job state machine

```text
queued -----------------------------> running -> succeeded
   |                                    |-----> failed
   |                                    |-----> cancelled
   |                                    |-----> interrupted -> queued (bounded safe recovery/retry)
   |                                    |                  `-> failed (attempts exhausted)
   |                                    `-----> uncertain -> reconciling -> manual_review
   |-> awaiting_approval -> queued (only after explicit user approval)
   |-> waiting_for_user
   `-> cancelled
```

Rules:

- Persist the workflow snapshot, job, run, node, intended action, initial event, and prepared checkpoint before external I/O. Create the lease at claim time and retry lineage only when another physical attempt is created.
- Non-billable fake jobs move directly from `queued` to runnable execution and never require `awaiting_approval`.
- Lease acquisition does not change the job into a lease-specific state. `WorkerLease` separately records owner, epoch, acquired time, heartbeat, and expiry.
- Transition with compare-and-swap/transaction semantics.
- Terminal states are immutable except through a new retry run/job lineage.
- A lease has owner, epoch, acquired time, heartbeat, and expiry.
- An old lease epoch cannot commit results.
- `uncertain` is mandatory when a side effect may have occurred but no durable provider identity/result was recorded.
- `awaiting_approval` means a consequential action is fully prepared but lacks a valid matching user approval snapshot.
- `waiting_for_user` means an assisted/manual step such as login, consent, CAPTCHA, or provider UI recovery is required; automation pauses without attempting circumvention.
- `manual_review` means automated reconciliation cannot prove a safe terminal result or retry.
- An approval snapshot covers provider, model, duration, quantity, reference asset IDs/revisions, and estimated credit/cost boundary. Any covered change invalidates it.
- ChatGPT/MCP, schedulers, workers, adapters, and retry handlers cannot author the user-approval event.

### 4.3 KOC production domain flow

```text
Brief -> Script -> <=10s Scenes -> Prompt/Reference Plan
      -> Capability/Credit Preflight -> User Approval
      -> Generation -> Asset Collection -> ChatGPT Analysis -> Revision
```

Briefs bind KOC/channel profile, product/character identity locks, platform target, brand constraints, and template revisions. Every job snapshots these inputs. ChatGPT analysis creates a proposed new prompt/template revision; it never mutates the completed run or reuses approval silently.

## 5. Workflow compilation and execution

The workflow definition is declarative. Before enqueue, the compiler must:

1. Validate schema version and migrate if supported.
2. Validate unique node/edge IDs and typed ports.
3. Detect cycles unless a future explicit loop construct allows them.
4. Resolve variables and required inputs.
5. Resolve provider capabilities and invalid combinations.
6. Calculate deterministic execution order and parallel groups.
7. Classify each action as pure, local side effect, idempotent external side effect, or non-idempotent external side effect.
8. Produce an immutable execution plan and input hash.
9. Calculate estimated credit/cost class, per-job/per-batch limits, provider/account concurrency demand, and retry risk.
10. Require a valid approval snapshot before compiling a billable submission step as runnable.

The worker executes the compiled plan; it does not reinterpret arbitrary UI state.

## 6. Adapter contract

All generation/external adapters should expose equivalent conceptual operations:

- `getCapabilities()`
- `checkReadiness()` with no paid side effect
- `prepare()` to validate and materialize inputs
- `submit()` returning a durable operation identity whenever possible
- `poll()` or event subscription
- `reconcile()` after uncertain/interrupted state
- `cancel()` where supported
- `collectOutputs()` into managed assets
- `cleanup()` for temporary remote/local resources

Paid adapters additionally separate `prepare()` from `confirmAndSubmit()`. Preparation may be initiated by UI or MCP; confirmation requires an explicit user approval recorded through the consequential-action service. A retry never reuses approval for changed inputs and never resubmits an uncertain operation.

Every operation returns structured status, normalized error code, retryability, provider metadata, and redacted evidence. Adapters never write directly to UI state.

## 7. Browser automation boundary

Browser automation is a worker adapter, not a global service-worker singleton.

Recommended resource model:

```text
BrowserWorker
  provider/platform
  opaque profile binding
  process/context identity
  page fingerprint
  readiness
  current lease + epoch
  last heartbeat
```

Requirements:

- One side-effecting composer/session is exclusively leased during submission/correlation.
- Commands include job/run/node/action and lease identity.
- Semantic locators and page fingerprints are versioned.
- Fixed sleeps are bounded fallbacks, not primary synchronization.
- Network observation may be used as evidence but auth/session payloads are never persisted.
- No cookie extraction, copying, or workflow-embedded browser profiles.
- No CAPTCHA bypass, fingerprint evasion, anti-detection simulation, or profile bundling.
- The adapter can transition to `waiting_for_user` and expose a safe assisted/manual-action request.
- Live-site smoke tests are manual/isolated and never the only CI signal.

An optional companion extension is a supported component for adapters that need in-browser interaction. It has origin-specific permissions, validates every control-plane-issued lease/command, and returns structured redacted observations. It does not schedule jobs, persist domain truth, hold general provider credentials, or expose cookie/session material.

## 8. Persistence

### 8.1 SQLite

Recommended transactional tables/read models:

- projects, workflow_definitions, workflow_versions
- jobs, runs, node_runs, action_attempts
- job_events with per-job monotonic sequence
- provider_operations and checkpoints
- workers and worker_leases
- assets and artifact_links
- settings with non-secret values only
- secret_references containing identifiers/metadata, never secret values
- approval_snapshots with immutable covered configuration and user/time attribution
- koc_channel_profiles, identity_profiles, and template_revisions

Use migrations from the first implementation milestone. Repositories own SQL; domain logic does not.

### 8.2 Asset store

- User approves one or more asset roots.
- Import copies or links according to explicit policy; the catalog records which.
- Internal APIs use asset IDs, not arbitrary paths.
- Content hashes detect duplicates and support integrity checks.
- Derived assets record parent IDs, job/run/node, provider/model, prompt snapshot reference, and creation parameters.
- Streaming resolves IDs server-side and enforces root containment.
- Trash/retention and cleanup are explicit jobs.

## 9. Prompt and reference architecture

Represent prompt material as structured, versioned domain data:

- prompt document and revision
- reusable blocks (subject, camera, motion, lighting, audio, negative constraints)
- resolved prompt snapshot for a job
- reference-set asset IDs and role labels
- optional identity/character/product profile

The resolver is deterministic and testable. Provider adapters translate the resolved snapshot into provider-specific requests. Prompt text and reference previews are excluded from routine logs/events.

Scene planning enforces a maximum of 10 seconds per scene. Platform, brand, product, character, and channel constraints remain structured inputs so ChatGPT can propose revisions without rewriting immutable historical prompts.

## 10. Capability registry

The registry should describe, per adapter/model version:

- execution mode: fake, API, browser, CLI, local
- media input/output types
- reference asset count/types
- supported aspect ratios, duration, resolution, quantity
- concurrency/rate/credit class
- cancellability and resumability
- side-effect/idempotency behavior
- readiness prerequisites
- estimated credit/cost class and approval requirement
- per-job/per-batch limits, provider/account concurrency, and retry risk
- lifecycle status: available, configured, unavailable, deprecated, experimental

The UI renders controls from capabilities. The compiler validates the same schema. Adapters remain the authority at execution time and record the actual model used.

Provider boundaries:

- Google Flow is a priority browser-assisted candidate for a later live milestone, not M01.
- Grok remains a candidate pending provider terms and a safe supported execution mode.
- ChatGPT is never browser-automated by Echoo Studio.
- ChatGPT-native image generation occurs in ChatGPT; a result may later be explicitly imported as a managed asset with provenance.
- A future OpenAI API generator is a separate provider adapter with separate credentials, billing, capability data, and approval.

## 11. MCP architecture

### 11.1 Initial transport and trust boundary

- Prefer local STDIO MCP for ChatGPT desktop/Codex.
- Defer Streamable HTTP and Secure MCP Tunnel until remote authentication, authorization, user presence, and threat modeling are approved.
- Treat all MCP arguments as untrusted and validate them against versioned schemas.
- The MCP server calls control-plane application services; it does not access provider adapters, worker queues, secrets, or domain tables directly.

### 11.2 Initial conceptual tools

Read-only:

- `system_status`
- `projects_list` / `projects_get`
- `jobs_get_status` / `runs_get_status`
- `assets_list` / `assets_get`

Non-billable writes:

- `projects_create`
- `workflows_validate`
- `fake_jobs_enqueue`
- `fake_jobs_cancel`

Future paid flow:

- `generation_prepare` returns preflight/approval requirements without submission
- explicit user confirmation is a separate UI/user-presence action and is never supplied by ChatGPT/MCP

Tool results return structured IDs, states, capability/preflight metadata, normalized safe errors, and safe MCP resource/asset references. They never return secret values, cookies, session material, large media blobs, or unrestricted local paths.

## 12. Security architecture

- Secret values live only in the OS credential vault and are retrieved in worker/control-plane memory for the shortest practical duration.
- The UI can create/update/delete a secret binding but cannot read the stored value back.
- The local API binds to loopback, uses an app-session token, validates Origin, and protects state-changing requests from cross-site use.
- M02a routes every persisted event and audit payload through a closed event-type registry with field allowlists, normalized safe errors, depth/string/array limits, and a final 8 KiB cap. Unknown fields are stripped and counted; raw payloads are never persisted as a fallback.
- Diagnostic bundles exclude prompts, references, headers, cookies, screenshots, and filesystem listings by default.
- Child processes use executable plus argument arrays; no shell interpolation of user input.
- Filesystem access resolves and verifies allowed roots.
- Extension/native-host permissions, if introduced, are optional and origin-specific.
- MCP transport handlers cannot bypass approval snapshots, cost/batch limits, or audit events.
- Consequential approval requires explicit user presence and is immutable, attributable, and configuration-bound.

## 13. Observability and errors

Define a versioned error taxonomy such as:

- validation/configuration
- authentication/readiness
- quota/rate/cost
- locator/page-version
- network/provider
- timeout/cancelled
- asset/filesystem
- worker/lease/recovery
- uncertain-side-effect
- approval-required/waiting-for-user/manual-review
- internal/invariant

Persist structured events with IDs, state changes, progress, duration, safe evidence, and causal error. Keep verbose private diagnostics local, short-lived, opt-in, and separately protected.

## 14. Testing strategy

M01/M01.1 establish tests before live adapters:

- Domain state-machine and retry-policy unit tests.
- SQLite repository and atomic-lease integration tests.
- Graph compiler fixtures.
- Fake provider supporting deterministic success, slow progress, timeout, cancellation, crash, duplicate callback, and uncertain submission.
- Worker restart and stale-lease tests.
- Asset-root traversal, hashing, lineage, and cleanup tests.
- Contract tests shared by UI/control plane/worker.
- Browser adapter HTML fixtures and recorded redacted response shapes; no authenticated live site in CI.
- MCP contract tests proving tool calls route through application services and cannot bypass validation, approval, or audit behavior.
- Approval-snapshot invalidation tests for provider, model, duration, quantity, reference, and cost-boundary changes.
- Fake KOC flow fixtures with <=10-second scene validation and ChatGPT-style revision proposals.

## 15. Future publishing boundary

Publishing adapters for Facebook, YouTube, TikTok, or other channels are deferred. A future adapter may prepare a draft and preview, but externally visible posting requires a separate immutable user confirmation. MCP may prepare the draft but cannot confirm posting. Ambiguous posting enters manual review and is never blindly retried.

## 16. Deployment and packaging

For early milestones, run the UI, control plane, and worker locally with development supervision. Decide the desktop shell only after the runtime contracts work. A shell such as Electron or Tauri is a packaging decision, not the architecture itself.

The initial release is Windows-first. Desktop packaging remains outside M01; the runtime contracts must work before a shell/installer is selected.

## 17. M01 runtime slice

```text
ChatGPT desktop/Codex -> STDIO MCP -> control-plane application service
  -> SQLite durable job/event/lease/checkpoint state
  -> supervised fake worker/provider -> synthetic managed asset
  -> structured MCP status/result and safe asset reference
```

M01 contains no real provider, browser automation/extension, credential, generation, billable action, social publishing, remote MCP transport, or desktop packaging.

## 18. Deliberately deferred choices

- Desktop shell and installer.
- Desktop HTTP framework for the later loopback/UI surface; M01 uses direct application-service composition.
- First live provider/browser platform after the M01 fake path; Google Flow is the priority browser-assisted candidate, while Grok remains conditional.
- Cloud sync and multi-user collaboration.
- Exact companion-extension design and permissions.
- Streamable HTTP and Secure MCP Tunnel design.
- Social publishing adapters.
- Cooperative wall-clock deadline enforcement with cancellation/attempt fencing. **Implemented in M03B and reviewed at the M03 exit gate** (D-068, D-069, D-070): deadlines are durable, detected by a control-plane sweep on an injectable clock rather than by the attempt timing itself, classified by checkpoint phase, and fenced. M03D fixture-tested the adapter contract against a real browser and a local fixture. The condition this line placed on M04 is therefore met; M04 remains unauthorized for every other reason.
- Cross-enqueue/client-request idempotency keys tied to immutable approval scope. This must be decided before any paid or live submission tool.

These choices should be decided with a thin vertical-slice requirement, not by copying legacy dependencies.

## 19. M01 implemented architecture

M01 selects npm workspaces, strict TypeScript 5.9, Zod schemas, the Node 22.20 built-in `node:sqlite` synchronous API with migration `001_initial`, Vitest, and the official TypeScript MCP SDK. No HTTP framework is used: `apps/mcp-server/src/main.ts` is the composition root and may construct runtime infrastructure through `createRuntime`. The handler module `apps/mcp-server/src/server.ts` receives only `ControlPlaneServices` and does not import persistence, worker, adapter, or asset-store implementations.

Job states are normalized to `queued`, `running`, `succeeded`, `failed`, `cancelled`, `interrupted`, `uncertain`, `reconciling`, `manual_review`, `awaiting_approval`, and `waiting_for_user`. Leasing is exclusively a separate resource. The implemented fake path is free and transitions directly from `queued` to `running`.

## 20. M01.1 implemented corrective hardening

M01.1 keeps migration `001` and the frozen 11-tool STDIO MCP surface. It adds:

- a resilient, non-overlapping supervisor loop that classifies failures safely, reschedules in `finally`, applies bounded exponential consecutive-error backoff, treats `STALE_LEASE` as ownership loss, and supports awaitable shutdown;
- a maximum of three total durable attempts shared by safe failure and crash recovery, with new run/node/action lineage for every recovery and `interrupted -> failed` on known pre-side-effect exhaustion;
- an application persistence port and application-facing projections in `packages/contracts`, with concrete `SqliteStore` construction confined to the composition root;
- enforceable lint and all-runtime-source tests for dependency direction and forbidden network/provider/browser/credential/remote-transport capabilities;
- typed application errors and fixed safe MCP mappings without changing tool names, schemas, annotations, or success data shapes;
- deterministic cancellation synchronization, pre-creation asset containment, and scene orders that are unique, contiguous, and normalized before hashing/execution;
- repository LF policy through `.gitattributes`.

Timeout behavior remains deterministic classification and terminal handling, not a real cooperative wall-clock deadline. Per-attempt callback/result idempotency remains implemented; two separate `fake_jobs_enqueue` calls intentionally create distinct jobs.

## 21. M02a implemented local-control-plane architecture

M02a changes the runtime from an MCP-owned composition to one authoritative Studio host:

```text
React/Vite browser client -- same-origin HTTP --> apps/control-plane
STDIO MCP adapter -------- authenticated HTTP --> apps/control-plane
                                                   |
                                                   +-- EchooApplication
                                                   +-- SqliteStore
                                                   +-- ManagedAssetStore
                                                   +-- FakeWorkerSupervisor
```

- `apps/control-plane` binds `127.0.0.1` before constructing runtime infrastructure, serves the built React assets, owns graceful shutdown, and is the only normal entry point that opens SQLite or starts a worker.
- A fixed production port (`43127`) gives browser same-origin stability. Port `0` is accepted only through explicit programmatic/test configuration. A second Echoo instance is distinguished from a foreign port conflict.
- Browser identity uses an HttpOnly `SameSite=Strict` cookie plus a short-lived CSRF token. Mutations require the exact loopback Origin. Service identity uses a cryptographically random bearer token stored only in the state-root discovery record. There is no CORS response surface.
- Discovery is written atomically only after bind and runtime initialization. It records the protocol, port, process and runtime identity. The MCP client validates its schema, performs a handshake, and rejects identity/protocol changes. Browser schemas deliberately exclude the service token.
- Static serving permits only `GET`/`HEAD`, an extension allowlist, canonical realpath containment, and extensionless SPA fallback. Encoded traversal, Windows absolute/UNC forms, NULs, and junction escapes are rejected. CSP, MIME, nosniff, and referrer headers are set.
- `ControlPlaneServices` is asynchronous. React and MCP clients implement that same interface; the protocol layers do not import persistence, worker, adapter, or asset-store implementations.
- M02a adds bounded recent-job, per-job-run, and per-job-event queries to the application/persistence ports. Ordering and limits are deterministic and shared across clients.
- Vite's production close hook fails the build if the browser output contains Node/runtime/discovery/service-token implementation markers. Source boundary tests separately enforce package and transport dependency direction.

The local HTTP transport is an approved M02a exception solely between processes on loopback. It is not MCP Streamable HTTP and it does not authorize remote binding or remote MCP.

## 21.1 M02b human-decision boundary

M02b adds a second application-service interface beside `ControlPlaneServices`:

```text
React Studio ---- session cookie + CSRF ----> /__echoo/decision/v1/  -> HumanDecisionServices
React Studio ---- session cookie + CSRF ----> /__echoo/api/v1/       -> ControlPlaneServices
STDIO MCP ------- bearer service token -----> /__echoo/api/v1/       -> ControlPlaneServices
STDIO MCP ------- bearer service token -----> /__echoo/decision/v1/  -> refused (403)
```

`HumanDecisionServices` owns `approvalsList`, `approvalsGet`, and `approvalsDecide`. Preparing a
request stays on `ControlPlaneServices`, because an orchestrator may prepare a consequential action
and may never confirm one. The refusal happens before the request body is read. See D-062 and
D-063.

## 21.2 M03F human-presence boundary

M03F adds a second layer inside the M02b boundary rather than changing it. §21.1 still holds exactly
as written: the routes, the principals, and the bearer refusal are unchanged.

```text
React Studio ---- session cookie + CSRF ----> /__echoo/decision/v1/  -> HumanDecisionServices
                                                                         |
                                                          requires a HumanPresenceProof
                                                                         |
control plane process ---- stdout ---------> operator console --------> the person
```

The Studio can ask for a proof and can never complete one. `presenceChallengeCreate` mints a durable
proof row and hands the code to a `HumanPresenceChannel`; the concrete channel writes it to the
control-plane process's own standard output, which the page has no way to read. Everything the
challenge returns to the browser — the proof id, the digest, the nonce, the expiry — is already
derivable from data the page can see. The one value that is not never crosses the transport.

`HumanDecisionServices` now owns `approvalsList`, `approvalsGet`, `approvalsDecide`,
`presenceChallengeCreate`, `reconciliationsList`, `reconciliationsGet`, and
`reconciliationsRecord`. The last three are the `uncertain` ledger surface: the same principal and
the same route as approvals, because a person concluding what happened is the same kind of act as a
person deciding what may happen. Preparation stays on `ControlPlaneServices` (D-062), and the MCP
surface is untouched at 11 tools and `contractVersion` 1.

See D-080 for why the verifier is at the application boundary, D-081 for what the proof binds to and
what the console channel deliberately does not prove, and D-082 for why reconciliation is never
automatic.

## 21.3 M04A live execution boundary

M04A adds a **third** application interface, route, and client beside the two §21.1 and §21.2
describe. Both of those still hold exactly as written; nothing about them changed.

```text
React Studio ---- session cookie + CSRF ----> /__echoo/live/v1/     -> LiveExecutionServices
React Studio ---- session cookie + CSRF ----> /__echoo/decision/v1/ -> HumanDecisionServices
React Studio ---- session cookie + CSRF ----> /__echoo/api/v1/      -> ControlPlaneServices
STDIO MCP ------- bearer service token -----> /__echoo/api/v1/      -> ControlPlaneServices
STDIO MCP ------- bearer service token -----> /__echoo/decision/v1/ -> refused (403)
STDIO MCP ------- bearer service token -----> /__echoo/live/v1/     -> refused (403)
```

`LiveExecutionServices` owns `liveSliceStatus`, `liveJobsEnqueue`, and `liveJobAuthorization`. Every
one is gated — the exact Origin, the CSRF header, and the browser session, reads included — and the
bearer refusal happens before the body is read, exactly as on the decision route.

**Why a third route rather than more operations on the second.** Deciding and starting are not the
same act. Deciding is a person answering a question about something already prepared; starting is a
client acting on the answer. Keeping them apart means a future change to who may decide cannot
silently change who may spend. It is also the transport half of D-087: the execution class is written
as a literal by exactly one method, and that method lives on an object the service principal never
receives, so "MCP cannot start a live generation" is a property of the transport rather than a
convention about which tools were registered.

**Default off, and absent rather than idle.** `createRuntime` composes `LiveExecutionApplication`,
the live worker, and its supervisor only when `liveExecution.enabled` is explicitly `true` — absent
and `false` both mean absent. A runtime without it hands the transport no live surface at all, so the
route refuses because the capability is missing from the process, not because a flag said no. The
flag is deliberately **separate** from `browserWorker.enabled`: one drives a local fixture offline
and for free, the other reaches a provider and spends money, and a single switch covering both would
mean enabling the offline worker also enabled being charged.

**Execution provenance and the worker split.** Jobs carry an immutable `execution_class` and `origin`
from creation (D-088). `claimNext` takes an execution class and makes it a predicate on the query, so
`FakeWorker` and `BrowserWorker` claim `deterministic_fake` and `LiveGoogleFlowWorker` claims
`live_google_flow`. A fake job is never offered to the live worker, and the database refuses any
attempt to change the class afterwards.

**The chain a live generation traverses**, with every step already built by M01–M03 and reused rather
than reimplemented:

```text
Studio live intent
  -> clientRequestId                       (D-083, one intention is at most one job)
  -> current preflight, verdict ready      (D-060, D-066)
  -> approval prepared and approved        (D-062, D-063)
  -> human-presence proof spent            (D-080, D-081)
  -> live execution class assigned durably (D-087, D-088)
  -> approval snapshot bound to the job    (D-089)
  -> one-generation reservation            (D-090)
  -> request ledger consulted              (D-071, D-072, D-073)
  -> verified locator, bounded ladder      (D-077, D-078, D-079)
  -> final gates, current-control re-resolution
  -> provider readiness exactly enabled
  -> external_side_effect_started          (D-069, D-070)
  -> exactly one Google Flow submit
  -> submitted / processing lifecycle
  -> bounded read-only reconciliation
  -> stable completed provider result ref
  -> request_ledger.result_ref
  -> succeeded                             (D-104)
```

Two files in `apps/browser-worker/src/**` now import a browser-automation library —
`playwright-session.ts` for the offline fixture and `google-flow-session.ts` for the live provider.
D-076's zone was not widened: adding the second was a deliberate edit to the ESLint zone's boundary
test, which names both files and fails if a third appears. §23.2's rules are unchanged, and the live
session's isolation is credential isolation rather than egress isolation — an ephemeral context with
no stored state, no persistent profile, and nothing read from the user's own browser, destroyed when
the run ends.

See D-088 for why provenance is written once and frozen by a trigger, D-089 for what the approval
binding covers and when it is re-checked, D-090 for the spend cap, and D-104 for the final provider
lifecycle and definite-success boundary. D-091's earlier local-byte success assumption is
superseded for M04; managed capture remains M05.

## 21.4 M04 final asynchronous provider lifecycle

The provider session owns one attached-Chrome tab from navigation through terminal classification.
Submission is outside reconciliation and can occur once only after current preflight, approval,
presence, reservation, ledger, locator, readiness, and zero-credit diagnostic gates. Reconciliation
has a deliberately weaker capability surface:

```text
Create once
  -> SUBMITTED
  -> poll bounded result inventory
  -> PROCESSING (normal; transient tile ids are not durable)
  -> after Phase A, periodic project reload (read-only)
  -> COMPLETED when one media-bearing fe_id_<UUID> repeats on consecutive reads
  -> persist request_ledger.result_ref

explicit provider refusal -> REJECTED
ambiguous/changing ready ids, read/reload failure, or bound exhaustion -> UNCERTAIN
```

The inventory stores only valid provider ids and Image/Video readiness booleans. Duplicate DOM
representations of one tile are coalesced by id. Attribution compares the bounded pre-Create set to
every later set; exactly one new logical result is required. Visible labels, prompt text, tile order,
count delta alone, and generic network success are never attribution keys. A completed id is checked
twice because live A showed that a non-ready processing id can be replaced during generation.

The current cadence is one-second polling, no reload during the first 30 seconds, then at most one
read-only reload per 15 seconds. Image reconciliation is bounded at five minutes. Lower Priority
Video is bounded at eighteen minutes, below the twenty-minute durable live-attempt deadline.
(FLOW-MODEL-CATALOG-01 amendment: that model is now `Veo 3.1 - Lite`, billable, D-184; the video
bound is unchanged.) Each
observation renews the lease and checks cancellation; cancellation or a thrown observation after
the side-effect boundary is classified by the existing uncertain/fencing machinery, never retried.

The provider-native composer clear is also bounded: for non-empty state the unique
`closeClear prompt` button may be clicked once, followed by exact empty/placeholder verification.
There is no keyboard-clear or provider-internal fallback. The diagnostic journal persists only
safe lifecycle, counts, timing, readiness and provider ids; prompt and output-label content are not
accepted. Production uses the same reconciliation core but remains Studio-originated text-to-video
only. Image remains diagnostic-only and MCP remains outside live execution.

## 21.5 M07 slice 2a media-tool process boundary and seekable delivery

**Process boundary.** `packages/adapters/src/media-tooling.ts` is the only module that runs the
user-installed `ffmpeg.exe`/`ffprobe.exe` pair, and the only file the `node:child_process` lint
exception names for it. The pair comes only from the System Settings directory (037): no PATH
lookup, download, install or substitution. Each run uses `spawn` with `shell: false`,
`windowsHide: true`, a fixed argument array (only the media path is substituted, as one `file:`
argument with `-protocol_whitelist file`), an environment of `SystemRoot`/`windir`/`TEMP`/`TMP`, a
private per-run working directory under the private runtime root (`<runtime root>/media-tooling/run-*`, never the data root; hotfix DATA-ROOT-01), a timeout and an output cap; overrunning
either kills the process tree. Diagnostics are bounded and path-redacted. Readiness is
`not_configured | missing | unsupported_build | ready`, separate from generation/provider
readiness. "Kiểm tra" re-reads the PE architecture, SHA-256 of both files, `-version`, the build
configuration and a JSON capability probe on a generated `lavfi` source; encoder/filter lists are
recorded for later slices. Both hashes are rechecked before every probe; a change makes readiness
not ready and refuses the probe with `MEDIA_TOOLING_CHANGED` until the pair is checked again. The
browser worker never imports this module. A child process is a failure boundary, not a sandbox
(KI-227).

**Probe path.** `StudioMediaService` (application) resolves a managed asset by id through the
asset store, re-verifies its stored digest through an opened handle, then asks the adapter to
probe the contained file. The pure domain parser turns ffprobe JSON into a probe document under
the supported timestamp profile (D-206); anything else is `unsupported` with a typed reason and no
invented timing. Production `generatedSource` registration is this application path only; the
caller-supplied probe path stays test-only and trusted-fixture-only. Range authoring from an
unsupported probe is refused with `EDITOR_PROBE_UNSUPPORTED_TIMING`.

**Delivery path.** `/__echoo/ui/assets/<id>` keeps its URL identity and session-cookie guard. The
transport validates the id grammar, calls `studioManagedAssetOpen` (application asset-read port),
plans one byte range with `planByteRange`, and streams `[start, end]` from the opened handle with
`GET`/`HEAD`, `206`/`416`, `Content-Range`, `Accept-Ranges` and a strong digest ETag. The handle is
closed exactly once on finish, error or client abort. Media tooling and source details are
browser-principal local routes (`/__echoo/local/v1/media/*`,
`/__echoo/local/v1/system-settings/media-tooling-set`); none is an MCP operation, and MCP remains
11 tools at `contractVersion` 1.
**Preview strips (D-207).** `MediaToolingPort.renderPreviewStrip` re-verifies the configured binary
pair and uses the same hidden, shell-free, minimal-environment runner and private per-run scratch
directory as probing, with a 30-second timeout and bounded output. Only verified frame indices,
the managed media path and the private output path vary in its fixed extraction arguments.
`StudioMediaService.previewStrip` rechecks the asset and probe before queueing; `PreviewStrips`
deduplicates equal-byte keys and caps concurrent renders at two. JPEGs and metadata sidecars are
atomically published under `<runtime root>/media-cache/strip-v1`, evicting oldest strips at 500 MiB.
They are regenerable display cache entries, never assets or durable editing data. Browser-only
`POST /__echoo/local/v1/media/preview-strip` uses the local media Origin/CSRF guard and returns
ready/pending/unavailable. `GET /__echoo/ui/preview-strips/<strict filename>` uses the UI session
guard and serves only JPEG cache entries with private immutable caching. Neither route exposes
filesystem paths or adds an MCP operation. The existing CSP is unchanged.

## 22. M02a migration and observability boundaries

`SqliteStore` now discovers numeric `NNN_name.sql` migrations from an injectable directory, sorts them numerically, rejects malformed/duplicate/gapped/conflicting histories, and applies each pending migration in its own atomic transaction. Startup closes the database if migration initialization fails. Production still contains only `001_initial.sql`, so the durable schema version remains `[1]`.

All persisted job-event and audit payloads cross a centralized allowlist registry in `packages/observability`. Unknown event/audit types and fields are reduced to safe bounded metadata rather than causing the durable operation to fail. Safe errors retain only approved code, public message, category, and retryability. This boundary is tested against secret-shaped unknown keys, excessive nesting, long strings/arrays, non-JSON values, and the serialized size ceiling.

## 23. Adaptive browser execution and agent budget — architecture direction

> **Status:** architecture direction for later authorized milestones. It records design intent derived from current Echoo Studio constraints plus the external analysis preserved in [RESEARCH_REFERENCE.md](RESEARCH_REFERENCE.md). It authorizes nothing: not browser automation, not a live provider, not billable work, not agent-assisted repair.

### 23.1 Deterministic execution first

Known provider workflows should use deterministic browser execution by default. An LLM, vision model, or computer-use agent is not part of the normal interaction loop merely because an action occurs in a browser.

The intended escalation order is:

```text
exact/stable locator
  -> semantic locator
  -> versioned element/page fingerprint
  -> known bounded deterministic fallback
  -> agent-assisted repair
  -> waiting_for_user / manual_review
```

Routine actions such as selecting a model, applying aspect ratio/duration, uploading a managed asset, entering a resolved prompt, waiting for an observable state, collecting an output, downloading an asset, moving files, rendering, and FFmpeg post-processing remain deterministic whenever a verified adapter exists.

AI reasoning is reserved for uncertainty, interpretation, creative judgment, unknown provider states, and exceptional recovery.

### 23.2 Self-healing locator model

Important provider surfaces and interaction targets may maintain a versioned locator record and structural fingerprint. A fingerprint may include the provider/surface identity, role, accessible name, stable attributes, nearby labels, ancestor/container signature, expected interaction type, and last-known-good locator version. Browser window IDs, tab IDs, process IDs, raw paths, and transient provider labels remain resource bindings rather than domain identity.

When an exact locator fails, the adapter may attempt bounded semantic/fingerprint resolution. It must never search indefinitely or interact with an arbitrary vaguely matching element. Confidence below a defined threshold pauses the affected action rather than guessing.

### 23.3 Agent-assisted repair is an exception path

If a material provider UI change defeats the deterministic locator stack, a separately authorized repair process may inspect safe evidence such as sanitized DOM/accessibility information, permitted screenshots, failed-locator evidence, previous fingerprints, and provider fixtures. It proposes a candidate locator/fingerprint revision rather than silently editing the production adapter.

M04C implements only the **observation input** to that future process, not the repair process. When
the ladder stops as `unresolved` or the session reports `surface_changed`, the offline fixture and
attached-Chrome sessions use one collector to write a redacted interactive-element inventory under
`<state-root>/diagnostics/surface-evidence`. It records role, bounded/redacted accessible name, a
closed stable-attribute allowlist, a closed container signature, interaction type, sanitized
origin/path, role counts, and the stop outcome. It never records screenshots, `innerHTML`, arbitrary
page prose, DOM paths, ids, classes, arbitrary `data-*` values, or locator advice. Element count,
field length, and total file size are fixed product bounds. Schema-v3 evidence reports element-cap
and byte-cap loss separately, with exact counts, rather than collapsing them into one `truncated`
flag.

That file is persisted diagnostic data and deliberately has no database or execution-decision port.
Jobs, events, approvals, audits, preflight, provider-result classification, and locator promotion do
not reference it. Failure to write it reports only a fixed diagnostic code and cannot change the
session outcome. A successful first-rung execution writes no file. D-094 records this boundary.

M04I keeps one observation as one synchronous page-side evaluation while extending its structural
walk through reachable open shadow roots under a four-crossing bound. Traversal is deterministic at
the host position, does not follow slots through the composed tree, and de-duplicates node identity.
Evidence reports traversed-root count and only reports the depth bound when a deeper reachable open
root was actually omitted. Closed roots remain inaccessible. The later production descriptor probe
is still explicitly non-atomic with `elements[]`; its `agreesWithElements` flag reports, rather than
hides, any contradiction with the earlier sanitized snapshot. D-099 records the exact semantics.

Post-M04I live evidence reported zero reachable open roots traversed in each relevant capture, so
open-shadow visibility was not the cause of that Flow-page discrepancy; the generic traversal stays.
M04J identifies the actual loss boundary: complete historical 58-element captures were already near
the former 16 KiB cap, and deterministic tail removal then deleted the composer cluster as project
content grew. Schema version 3 raises the final-document cap to 64 KiB and records `elementCap`,
`elementCapDroppedCount`, `byteCap`, `byteCapElementsDropped`, and
`ancestorSignaturesDroppedForByteCap`. Byte fitting serializes the complete element-capped document,
omits optional ancestor signatures before deleting whole observations, and includes all final
summary/descriptor metadata in the cap. For resolved descriptors only, the diagnostic records
whether agreement existed before byte trimming and was specifically lost afterwards; unresolved
descriptors have no unique target to classify. D-100 records the decision and reopens KI-116 because
the latest settings structural probe returned six candidates rather than a unique binding.

M04K raises the independently bounded element headroom from 64 to 128 after current live evidence
reported 65–66 interactive controls and 1–2 element-cap drops at the composer tail. The 64-KiB final
document bound remains separate. The same evidence replaces the old submit hypothesis with an
unpromoted observed identity: button role, exact evidence name `arrow_forwardCreate`, and
`aria-disabled` presence. Presence identifies the control; value is mutable provider readiness.
After every existing consequential gate, the attached session creates a fresh bounded probe,
resolves exactly one current control, and requires the raw attribute value to be exactly `false`.
Only then is `external_side_effect_started` committed and an ordinary, non-forced click allowed.
A not-ready control is a typed definite pre-side-effect refusal, never `uncertain`.

The M04K settings candidate adds the anchored bounded
`/crop_[a-z0-9_]{1,32}x[1-9][0-9]{0,2}$/u` suffix observed in the current Image and earlier Video
composer names to role/button, menu relationship, expanded-state presence, uniqueness, and the
consequential-name guard. This removes five machine-observed header near-misses in fixtures without
using position or encoding a product setting. KI-116 remains open until the production descriptor
probe verifies one agreeing candidate on an attached live Chrome surface.

M04M keeps prompt mutation and action acceptance as separate verified boundaries. Its default-off
diagnostic recognizes the existing production prompt identity plus current `data-slate-editor`
structure, performs at most one browser clear gesture and one browser text insertion, and verifies
normalized visible state after each mutation and again pre-submit. It never persists prompt text or
falls back to DOM assignment, Enter, React/Fiber, or Slate internals. Partial editor state is a
pre-side-effect refusal, not an invitation to mutate again.

Current live evidence also produced a separately versioned submit identity. V19 retains its original
accessible-name meaning; v20 requires a button with `aria-disabled` present and one exact descendant
`arrow_forward` token, independent of localized label text. The expected identity is selected by
the promoted registry version, and v20 reached last-known-good only through D-079 positive and
negative controls. Post-Create diagnostic network evidence is capped at 32 events and structurally
cannot accept hosts, queries, headers, cookies, authorization, bodies, tokens, or signed URLs. Such
traffic can support reconciliation work but cannot by itself classify provider acceptance.

A repair candidate should record at least:

- provider and surface/version context;
- failed locator and last-known-good version;
- candidate locator/fingerprint;
- safe supporting evidence;
- confidence;
- fixture/regression result;
- isolated smoke result where explicitly authorized;
- creator/time and promotion state.

Promotion requires positive and negative controls proving that the intended target is selected and a plausible wrong target is rejected. No repair may weaken login, consent, CAPTCHA, approval, session, secret, or consequential-action boundaries. Ambiguous repair transitions to `waiting_for_user` or `manual_review`.

### 23.4 Agent-cost amortization

Echoo Studio should treat agent discovery/repair cost as reusable engineering knowledge rather than per-job execution cost:

> Use AI for uncertainty; use deterministic software for repetition.

> Agent discovery or repair cost should be amortized across subsequent deterministic executions.

A reasoning agent may be expensive while exploring a newly changed provider UI, but once the interaction contract is verified, future jobs should reuse the deterministic adapter instead of paying to rediscover the same UI on every run.

### 23.5 Candidate deterministic media pipeline

External analysis (see [RESEARCH_REFERENCE.md](RESEARCH_REFERENCE.md)) indicates that a short-video pipeline can be decomposed into script/prompt generation, TTS/timing, visual generation, stock-media acquisition, programmatic composition, audio normalization, and export. The following are candidates for later isolated evaluation, not selected dependencies:

```text
Script
  -> TTS adapter
  -> audio asset + word/segment timing
  -> subtitle timeline

Immutable VideoSpec
  -> deterministic composition engine (evaluate Remotion or equivalent)
  -> FFmpeg post-processing
  -> managed final video asset
```

A TTS provider that returns trustworthy word/segment timing may remove a separate forced-alignment stage. Remotion is a research candidate because React-defined compositions can be rendered repeatedly from immutable data, but it is not adopted until a later authorized prototype compares reproducibility, performance, packaging cost, and maintenance against alternatives.

Provider-output collection should use the narrowest reliable supported mechanism available to that provider (browser download, durable provider asset identity, safe observed result URL, or API result). No mechanism is assumed solely from an external demonstration.

### 23.6 Roadmap placement

This direction fits the existing roadmap without advancing authorization:

- **M02b:** complete. Product workspace foundations, references, capability/credit preflight, and the Approval Inbox shipped; prompt documents and revisions were not built.
- **M03:** isolated browser-worker foundation, locator registry, semantic locators, fingerprints, fixture lab, failure diagnostics, optional extension contract, and cooperative deadline/fencing gates. M03A closed the revision preconditions, M03B the durable deadlines and cooperative cancellation, M03C the client-request ledger, and M03D added the offline browser worker and fixture lab (D-074, D-075, D-076) — the first task in which `before_external` and `external_side_effect_started` describe a surface outside the process. M03E added the locator registry, the semantic locator, the page fingerprint, and the bounded resolution ladder (D-077, D-078, D-079) — §23.1 and §23.2 are now implemented rather than described. M03F added the human-presence proof and the `uncertain` reconciliation surface (D-080, D-081, D-082) — the last safety slice before the M03 exit gate, and the point at which a Studio session stopped being sufficient to approve anything. M03G closed the gate table in front of M04 (D-083, D-084, D-085, D-086): a client-generated request identity in front of the M03C ledger so one intention is at most one job, a typed adapter outcome vocabulary with one total mapping into a ledger state, a caller for the approval-expiry sweep on the worker poll, and the browser worker composed into `createRuntime` behind a flag that defaults to off. Agent-assisted repair (§23.3) remains unbuilt, and the promotion rule is what will keep it able only to propose.
- **M03+ / later authorized task:** bounded agent-assisted locator-repair prototype and promotion workflow.
- **M04:** first separately authorized assisted Google Flow live slice, subject to provider terms, safety, idempotency, deadline/cancellation, and independent review.
- **M05:** deterministic download/post-processing, FFmpeg, and evaluation of a programmatic composition/TTS-timing pipeline.

This section must not be interpreted as permission to start any of those tasks. `docs/tasks/CURRENT_TASK.md` remains the authorization source.

### Editor ripple deletion across empty lanes (D-209)

For `rippleDelete`, each scoped track must have exact selected coverage of `[startFrame,endFrame)`
or be entirely empty in that interval, with at least one covered track. A gap with an unselected
intersection or partial selected coverage is refused. Removal keeps the explicit closed linked set;
future clips on every scoped track shift left once, with the existing lock, shifted linked-set,
overlap, immutable-pin, CAS and history checks inside one transaction. The UI uses this operation
for silent clips between linked AV clips; it does not emulate ripple with separate delete/move writes.

### Editor composition translation, update ripple and reserved time (D-212–D-214)

The editor uses one `timelineExtent` definition: maximum active clip end or active reserved range
end. Only positive range markers in category `edit` with explicit `reservesTime: true` reserve time.
They cannot overlap active footage on any track or each other. Ordinary markers keep their existing
semantics. Archived reservations remain authoring history without occupancy or extent. The same
extent is used by document validation, library duration, composition/draft placement and render
planning. Render planning refuses active reservations in the root or any reachable pinned child;
placeholders never become media or source pins.

Explicit composition updates derive placement from immutable baseline coordinates and one common
translation, checking membership and all non-time fields. Moves and ripples synchronize offsets
for fully shifted groups, including nested groups, inside command simulation. Partial shifts remain
local edits. Timeline snapshots store current offsets; per-revision lineage origins keep their
original baseline. Old snapshots with stale offsets can be updated through derived translation;
reads never repair them. Pins stay immutable until an explicit update.

Optional update ripple validates the client's complete track, linked-clip and reservation scope
under D-213 whole-group replacement: own gaps, unequal AV lengths and own reservations are replaced
together, including nested items. Foreign intersections on scoped tracks and foreign reservations
in the old interval are refused. Foreign clips on unscoped tracks starting before the old finish
stay stationary; linked closure and full final validation still apply. Later clips require scoped
tracks and later foreign reservations require explicit ids, shifting once in the same transaction
as replacement. The UI must explain scope for independent music/VO. `rippleDelete` retains D-209
coverage and its separately PO-approved optional reservation scope; existing
ripple commands without one refuse affected reservations. Block moves do not implicitly move
markers. Archive-before-insert replaces a placeholder in one batch, one CAS and one history node.

### Scene library output (D-216)

The editor library includes scene assemblies, archived entries and their active identity in ordinal
order. A block is a nonempty top-level composition group; the existing domain item membership and
translation comparison derive effective bounds and local edit ids from immutable insertion origins.
Pinned child snapshots supply child extent, while current shot metadata supplies shot identity and
archive status. Active scene-level reserved markers are listed separately. This is a pure read:
stale offsets are never repaired, pins are never advanced, and shot views and film ownership retain
their existing shape. The loopback service passes the output through; MCP has no library route.

### Scene workspace (D-215)

The Dựng step composes finished shot assemblies in a single derived lane. The browser reads a scene
head and its own pinned segment revisions for preview and filmstrips; it never follows a shot's
latest or active assembly implicitly. One SequencePreview controller advances through video and
silent timed slates for reservations, gaps and failed media. Explicit retry resolves the same source.

Pure scene builders submit complete clip moves and explicit marker updates in one CAS envelope;
only same-assembly update uses F2 ripple. Replacement inserts before delete to preserve valid
composition mappings during mid-batch validation. Update, whole-block conflict replacement and
confirmed assembly swap follow durable history and receipts. Selection follows the replacement's
start and pin. Scene trims are limited to unique video edges and all linked partners' source bounds.

Initialization is a resumable owner/assembly/timeline/content/activation sequence, derived afresh
from durable reads. Shared deterministic candidate ids and CAS prevent parallel filled candidates;
the user chooses content explicitly. Only the existing single pending envelope persists in the
browser. Other uncompleted assemblies remain read-only. Film/export and all execution semantics
retain their previous boundaries.

Scene UI saved state also includes read/render reconciliation: receipt, reread Scene head, then
selection by (start,pin). SceneMode exposes this completion state to the assemble-mode header;
shared command persistence and footage save behavior are unchanged.

## Production Run (Level 1.5)

The production ledger coordinates the brief, Shot pins, exact approved configurations, QC
decisions, assembly and finishing for one content item. Generation uses the existing preparation,
approval and live job paths. Batch approval checks the run revision and credit headroom in the
same transaction that records the approvals and holds. The headroom calculation retains spend
after an exposure settles. The existing 041 runtime still owns bounded take-scoped work. Subtitle
references pin an exact revision in the existing Film timeline document store.

C0 defines the contracts, pure rules and names for the browser-principal `production/*` routes.
P1 registers and implements the routes. MCP remains 11 tools at contract version 1. D-266 and
D-267 record the approvals and subtitle decisions. [Approved design](../claude/design/ECHOO_LEVEL_1_5_INTEGRATED_PRODUCTION_DESIGN.md).

## Outbound data to suppliers

Policy v1 covers the Google Antigravity cloud model reached by the local agy CLI. A dispatch uses
only its per-job temporary context folder under the runtime root. The manifest records supplier,
step, categories, counts, bytes, context root and policy version.

| Step | Allowed data |
| --- | --- |
| Brief | Brief text, content-owned reference images, skills and the selected preset's lesson material |
| Prompts | Shot facts, prompts, content-owned reference images, skills and ledgers |
| Quick QC | Up to ten frames from the take |
| Deep QC | Grids and boundary frames for at most six windows |
| Repair | Prompt, take-scoped QC findings and frames |
| AI Cut | Frames sampled from the take and neighbouring takes owned by the content |

Stage references as JPEG with a long side up to 1024 pixels. Source skill and ledger files only
from the configured Skills folder. Exclude credentials, cookies, browser profiles, databases, the
repository and assets from other content. Ask the user again for a new category, supplier or
material outside the content's ownership. TTS requires separate review. KI-251 remains risk
accepted. [D-268 outbound policy](DECISIONS.md#d-268--approve-outbound-data-policy-v1-for-agy).
