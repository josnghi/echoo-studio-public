# Echoo Studio SQLite schema and migrations

Status: migrations `001` through `042` are the shipped production schema. Migrations `019` through
`034` add or constrain M06 product state; they do not rewrite historical execution truth. Migration
`030` corrects project export ordinals and separates destination identity from settings concurrency;
`031` adds the typed global system-settings singleton; `032` adds live concurrency limits, exposure
accounting and Chrome ownership (D-190); `033` adds the live launch delay (D-193); `034` adds scene
shots (D-195).

The canonical production migration is `packages/persistence/migrations/001_initial.sql`. `schema_migrations` records version `1` atomically. Every database connection uses the Node 22.20 built-in `node:sqlite` synchronous API and enables foreign keys, WAL journaling, and a 5-second busy timeout.

## Tables

| Table | Purpose |
|---|---|
| `schema_migrations` | Applied migration versions and timestamps. |
| `projects` | Versioned local project identity. |
| `workflow_definitions` | Immutable validated workflow snapshot, deterministic plan, and input hash. |
| `jobs` | Durable user request, normalized job state, CAS version, cancellation flag, progress, safe error, free estimate, and the optional predecessor used by a future cross-job retry. |
| `runs` | Initial/retry execution identity and retry parent. |
| `node_runs` | Executed workflow-node identity. |
| `action_attempts` | Attempt identity, stable idempotency key, side-effect state, and — since migration `009` — the durable execution deadline and fence. |
| `job_events` | Gap-free monotonic per-job sequence with correlation ID and safe payload. |
| `worker_leases` | Separate ownership resource: owner, monotonic epoch, acquisition, heartbeat, and expiry. |
| `checkpoints` | Persist-before-work and progress/recovery checkpoints bound to the lease epoch. |
| `assets` | Internal storage metadata, hash, MIME type, size, origin, and complete execution lineage. |
| `artifact_links` | Output relation from asset to job/run/node/action. |
| `audit_events` | Correlated application-service operation audit with allowlisted payloads. |
| `koc_channel_profiles` | Versioned KOC channel profile owned by a project (migration `002`). |
| `koc_scripts` | Versioned script: a brief plus ordered scenes, bound to a channel profile (migration `003`). |
| `job_script_bindings` | One row per enqueue: the compiled workflow and the profile revision a job actually ran (migration `004`). |
| `koc_references` | Reference image metadata owned by a channel profile; bytes live in the managed asset store (migration `005`). |
| `job_binding_references` | The ordered reference list a job actually used (migration `005`). |
| `preflight_reports` | One immutable row per preflight run: verdict, capabilities, estimate, blocking reasons (migration `006`). |
| `approval_requests` | A consequential action awaiting, or carrying, a human decision (migration `007`). |
| `approval_decisions` | Append-only ledger: one row per approval state transition (migration `007`). |
| `client_requests` | Append-only: one row per client intention and the single job it produced (migration `013`). |
| `project_provider_links` | Revisioned project-to-provider-project identity and mirror observation metadata (migration `019`). |
| `provider_library_mirror_items` | Cached provider-library identities, provenance, and observation time (migration `019`). |
| `external_managed_assets` | Provenance for explicitly imported, content-addressed managed images (migration `019`). |
| `studio_characters` | Reusable character identity and invariant written traits (migration `020`). |
| `studio_project_identity` | One project's channel, character, project-local canonical reference, and target format (migration `020`). |
| `studio_character_looks` | Additional project-scoped character reference images (migration `020`). |
| `studio_content_items` | Dated image/video deliverables, each owning one script (migration `020`). |
| `studio_content_generation_links` | Explicit ownership from a content scene to an existing generation job (migration `020`). |
| `studio_project_metadata` | Workspace description and the hidden compatibility-profile binding (migration `021`). |
| `studio_project_characters` | Many-character membership per project, including the first/main character (migration `021`). |
| `studio_workspace_content_items` | Workspace content identity mapped to its existing durable script (migration `021`). |
| `studio_content_formats` | Per-content image/video format default (migration `021`). |
| `studio_scene_characters` | Many-character attachment to each ordered script scene (migration `021`). |
| `studio_workspace_generation_links` | Workspace-content scene ownership of existing generation jobs (migration `021`). |
| `studio_project_library_items` | Project collection links to global managed assets without copying bytes (migration `021`). |
| `studio_generation_drafts` | Explicitly saved generation configuration per content, scene, and target kind (migration `028`). |
| `studio_project_storage` | Per-project output folder, auto-export policy, settings revision, and destination revision (migrations `029`–`030`). |
| `studio_media_exports` | Immutable per-candidate delivery-copy history keyed by destination revision, with status, snapshot, hash, and safe failure code (migrations `029`–`030`). |
| `studio_shots` | Explicit shots of a scene: immutable `shot_id`, display `shot_order`, immutable primary flag, generation fields, `revision` and `content_revision` (migration `034`). |
| `studio_shot_frames` | A non-primary shot's storyboard frame; the primary's frame is the scene's `studio_storyboard_frames` row (migration `034`). |
| `studio_shot_generation_drafts` | A non-primary shot's saved generation configuration; the primary's drafts are the scene's rows (migration `034`). |
| `system_settings` | Typed singleton for non-secret global system policy: provider-library reconnaissance and optional default output parent (migration `031`), live concurrency limits (`032`) and the live launch delay (`033`). |

## Concurrency and recovery rules

- Enqueue uses one short transaction to create the workflow snapshot, job, initial run, node run, action attempt, initial ordered event, and prepared checkpoint.
- Claim selects an eligible queued job and uses a state/version compare-and-swap in the same transaction.
- The worker lease is created at claim time; lease acquisition does not add a lease-specific job state.
- Every new claim increments the retained lease epoch. An expired/stale epoch cannot heartbeat, update progress, checkpoint, transition, or register an asset.
- Per-job event sequence allocation occurs inside the surrounding write transaction.
- Safe pre-side-effect lease expiry closes the old physical attempt and creates a new run/node/action attempt with a monotonic `attempt_number` and `retry_of_run_id`. Exactly one run per job may be queued.
- Retryable failure and safe crash recovery share the same lineage-creation path and a maximum of three total attempts, including the initial attempt. Exhausted known pre-side-effect crash recovery ends as `failed` with `RECOVERY_ATTEMPTS_EXHAUSTED`.
- Safe retry events are symmetric and truthful: `attempt_failed` is followed by `job_requeued` when a new attempt is created, or by `retry_attempts_exhausted` when the cap is reached. Crash recovery remains `worker_lease_expired` followed by `recovery_attempt_created` or `recovery_attempts_exhausted`.
- Ambiguous checkpoints transition through `interrupted` to `uncertain` without creating another attempt. Uncertain work is never retried. Since M03B, *which* checkpoints count as ambiguous is decided in exactly one place, `classifyDeadlineExpiry`, shared by lease-expiry recovery and deadline expiry alike: only `prepared` and `before_external` are safe, and everything else including `progress` is ambiguous (D-069, KI-103). The two triggers stay distinguishable in the record through different codes and event types; only the safety verdict is shared.
- Asset catalog uniqueness on action attempt plus content hash and worker callback deduplication prevent duplicate fake results **within** one attempt. Deduplication *across* attempts is the request ledger's job since M03C: the same logical request reproduces one key, and a replay is answered from the recorded result rather than executed again.
- M01.1 scans and recovers all expired jobs in one short batch transaction. This is acceptable for the current single-worker runtime; per-job recovery transactions must be reconsidered before broader multi-worker concurrency.

For M01.1 and M02a no schema change was required: durable attempt counting already exists in `runs.attempt_number`, with `UNIQUE(job_id, attempt_number)` and `retry_of_run_id`. Migration version assertions were therefore `[1]` **through the end of M02a**. M02B-01 adds migration `002`; the current runtime reports `[1, 2]`.

## M02a migration runner

- Migration filenames must match `NNN_name.sql`, begin at version `1`, and be contiguous. Numeric ordering is independent of directory enumeration order.
- Duplicate versions, malformed names, gaps, an applied version missing from source, or a source filename/history conflicting with an already-applied version fail startup before application work begins.
- Each pending migration and its `schema_migrations` record commit atomically. A failing migration rolls back without recording or partially exposing that version; previously committed versions remain durable.
- The migration directory is injectable for isolated tests. Production uses only the canonical repository directory and still reports `[1]`.
- If constructor-time migration initialization fails, `SqliteStore` closes its database handle before propagating the error.

## Migration 002 — KOC channel profiles

`002_koc_channel_profiles.sql` is the first real second migration, applied by the M02a general
runner with no change to its discovery, ordering, or transaction logic.

`koc_channel_profiles` stores one row per profile with `project_id` referencing `projects(id)`.
All eleven content columns are `NOT NULL` with explicit defaults, and list-valued columns
(`channel_topics_json`, `brand_rules_json`, `prohibited_claims_json`) store `'[]'` rather than
`NULL`. There is deliberately no "never set" state: `revision` must have a determinate meaning from
the first row so a later task can bind an immutable profile snapshot to a job without retrofitting
the table.

- `UNIQUE (project_id, profile_name)` enforces name uniqueness inside a project. The same name in a
  different project is valid.
- `revision` starts at `1` and increases by exactly one per update. It is the **only** strong
  ordering guarantee: `created_at` never moves, and `updated_at` is monotonically non-decreasing
  rather than strictly increasing, because two updates within the same clock millisecond record the
  same timestamp. Compare `revision`, never `updated_at`, to decide which of two reads is newer.
- An update is a **full replacement** and requires all eleven fields. A payload missing any of them
  is rejected with `INVALID_INPUT`; it is never treated as a partial update, and no field is
  silently reset to its create-time default. Defaults apply on create only (D-055).
- `platform`, `language`, and `aspect_ratio` default to `'TikTok'`, `'vi'`, and `'9:16'` — the exact
  literals pinned in `kocWorkflowSchema`. See D-055.
- Reads are ordered `created_at DESC, id DESC` and bounded by the shared `boundedLimitSchema`
  (integer 1..100, default 50), the same bound `jobsList` uses.
- An existing migration-`001` database upgrades in place: the runner applies `002` exactly once and
  earlier rows survive, covered by an integration test.

## Migration 003 — KOC scripts

`003_koc_scripts.sql` adds `koc_scripts`, applied by the same general runner with no change to it.
A script belongs to a project and points at a `koc_channel_profiles` row.

- Every content column is `NOT NULL` with an explicit default; `scenes_json` stores `'[]'`.
- `UNIQUE (project_id, title)`; the same title in another project is valid.
- `revision` starts at `1` and increases by exactly one per update. Update is a **full
  replacement** requiring all fields, same rule as the channel profile (D-056).
- Scenes are `{ order, description, durationSeconds }`. `order` must be contiguous from 1 with no
  gaps or duplicates, at most 20 scenes, each at most `MAX_SCENE_DURATION_SECONDS`. The compiler
  sorts by `order` before hashing, so an ambiguous order would make the input hash ambiguous.
## Migration 004 — the enqueue snapshot belongs to the job

Migration `003` originally stored the enqueue snapshot as four `enqueued_*` columns on the script
row. That put the snapshot on the wrong owner: a script can be enqueued many times, so a second
enqueue silently overwrote the first execution's provenance, and `''`/`0` were doing duty as
"not yet enqueued" sentinels. Migration `004` removes those four columns by rebuilding
`koc_scripts` (SQLite cannot drop a column in place here) and preserving every existing row.

`job_script_bindings` replaces them: primary key `job_id`, referencing `jobs(id)`, with
`script_id`, `workflow_json`, `profile_revision`, and `created_at`. One row per execution, never
overwritten.

The binding is written **inside the same transaction that creates the job**. `enqueue()` takes an
optional binding and inserts it alongside the job, run, node run, action attempt, and initial
event. It is never a second commit: a crash between two commits would leave a job whose provenance
no recovery path could reconstruct.

Read it back by `jobId` (`getJobScriptBinding`) or list every execution of a script newest-first
(`listScriptBindings`).

## Migration 005 — reference library

`koc_references` holds **metadata only**. Bytes go to the managed asset store, content-addressed by
their SHA-256; the row keeps the digest, MIME type, and size, and there is deliberately no path
column, so no row can leak a filesystem location into an audit row or an MCP result.

- `UNIQUE (profile_id, label)`; the same label under another profile is valid.
- `kind` and `orchestrator_visibility` are bounded strings, not closed enums (D-055).
  `orchestrator_visibility` defaults to `'private'`, and no MCP tool exposes references at all.
- Update is a full replacement of the metadata. The bytes are immutable once stored.
- `koc_scripts.reference_ids_json` attaches up to ten references to a script. Every attached id must
  belong to the profile the script points at; compiling or enqueueing otherwise fails with
  `KOC_REFERENCE_NOT_IN_PROFILE`.
- `job_binding_references` records the ordered list a job actually used, written in the same
  transaction as the job and its binding. Because that list is provenance, deleting a reference a
  job used is refused with `KOC_REFERENCE_IN_USE` rather than rewriting history.

The JSON transport carries bytes base64 encoded under the 1 MiB body cap, bounded by
`MAX_REFERENCE_BASE64_LENGTH`. A larger upload needs a separate binary endpoint (KI-091).

## Migration 006 — capability and credit preflight

`006_preflight_reports.sql` adds `preflight_reports` and one nullable column on
`job_script_bindings`. The general runner is unchanged.

- A report is **append-only**. `preflightRun` inserts; nothing updates or deletes a report. Running
  preflight twice on unchanged input produces two rows with identical content, because a report
  records that a check happened at a moment rather than caching an answer.
- `sequence` is a per-script monotonic counter allocated inside the write transaction, with
  `UNIQUE (script_id, sequence)` — the same pattern `job_events` uses per job. Two reports written
  inside one clock millisecond share `created_at`, so ordering by timestamp could not name the
  newest one. `preflightLatest` orders by `sequence DESC`.
- `reference_fingerprint` is a deterministic string over the attached references, sorted by id and
  rendered as `id:revision` pairs. The revision is essential: a reference update is a full
  replacement that keeps the id, so a fingerprint over ids alone would not notice that the material
  behind an approved report had been replaced (D-061). An id that no longer resolves renders with a
  distinct `missing` marker, which no real revision can collide with because revisions start at `1`.
- `verdict` is `'ready'` or `'blocked'`. Every blocking reason in `blocking_reasons_json` is a
  stable code plus the ids it is about — never free text — so a caller can branch on the code.
- `job_script_bindings.preflight_report_id` is added with `ALTER TABLE ADD COLUMN` and is
  **nullable**, which is the one place this schema does not use a `NOT NULL` default. SQLite
  requires a `NULL` default when adding a column with a `REFERENCES` clause, and more importantly
  there is nothing truthful to backfill: a binding written before this migration was gated by no
  report, and inventing one would fabricate provenance. `NULL` therefore means exactly one thing —
  "written before migration `006`" — and no code path can produce it afterwards, because
  `kocScriptsEnqueue` refuses without a valid report id.
- The report id is written **inside the transaction that creates the job**, alongside the binding
  and the reference list. A failed binding write takes the job with it, covered by test.

## Migration 007 — approval inbox

`007_approval_requests.sql` adds the two approval tables. The general runner is unchanged.

- `approval_requests.state` is one of `pending`, `approved`, `rejected`, `expired`. Only `pending`
  is decidable; the other three are terminal.
- `decided_at` and `decided_by` are nullable and are `NULL` **exactly while** `state` is `pending`.
  That is not a "never set" sentinel: `state` is the disambiguator, the same role `revision` plays
  elsewhere, and a test asserts the invariant in both directions. `job_id` is likewise nullable and
  means "not bound to a job", which is every request in M02b because no billable action exists yet.
- `summary_json` is validated by a closed, numeric schema — identifiers, counts, a verdict, and an
  estimate. There is deliberately no field for prose, so script and reference content cannot reach
  a durable approval row. An unexpected field is rejected outright rather than stripped.
- `approval_decisions` is **append-only and the database enforces it**. `BEFORE UPDATE` and
  `BEFORE DELETE` triggers abort with `APPROVAL_DECISIONS_APPEND_ONLY`. The ledger row and the
  request row commit in one transaction, proven by a fault-injection test that makes the ledger
  insert abort and asserts the request stays `pending`.
- `sequence` is allocated per request inside the write transaction, exactly as `job_events` and
  `preflight_reports` allocate theirs.
- A decision is bound to the `revision` the user was shown (D-063), so a resubmission is refused
  rather than silently overwriting an earlier decision.

## Migration 008 — preflight provenance and the subtitle capability

`008_preflight_provenance.sql` adds two columns and changes no existing behaviour by default.

- `preflight_reports.capability_registry_version` records which registry produced a report's
  capabilities and credit estimate (D-065). Rows written earlier record `1`, which is the version
  that actually produced them rather than a backfilled guess.
- `koc_scripts.burn_subtitles` is an opt-in boolean defaulting to `0`. It is the input that makes
  `PREFLIGHT_CAPABILITY_UNAVAILABLE` reachable end to end, because the deterministic fake adapter
  burns nothing into its synthetic artifact (D-064).

Two further rules changed with this migration, without schema support:

- **`preflightRun` reuses a still-current report.** If the script revision, profile revision, and
  reference fingerprint all match the newest report, that report is returned and no row is written.
  A new row is written only when an input genuinely changed. The table is still append-only; it
  simply stops accumulating rows that all say the same thing.
- **The enqueue gate is re-checked inside the job transaction** (D-066). `ScriptEnqueueBinding`
  carries the three values the gate observed, and `enqueue` re-reads them before writing the job,
  aborting with `PREFLIGHT_STALE` if any moved.

## Migration 009 — durable execution deadlines and attempt fencing

`009_attempt_deadlines.sql` adds three columns to `action_attempts` plus a partial index. It changes
no existing behaviour for any attempt that finishes on time.

- `deadline_at` is when the attempt must be classified as expired, or `NULL`. `NULL` is honest
  absence rather than a "not yet written" sentinel: it means the attempt has been created but never
  claimed, so it has not started and cannot be late, or that it predates this migration and
  genuinely ran without a deadline. Historical rows are **not** backfilled — inventing a timestamp
  would make the durable record claim something that never happened — and the sweep therefore only
  ever considers rows where a deadline actually exists (D-068).
- `fence_state` is `open` or `deadline_exceeded`, `NOT NULL DEFAULT 'open'`. `open` is a real state
  the row occupies, the same shape as `side_effect_state`'s `not_started`, not a placeholder.
- `fenced_at` is when the fence closed, or `NULL` while the attempt is still open.
- `idx_action_attempt_deadline` is partial on `deadline_at IS NOT NULL`, so the sweep's pre-check is
  an index probe rather than a scan of every attempt ever run.

The rules this migration supports:

- **The deadline is stamped when the attempt starts**, by `claimNext`, from
  `ACTION_ATTEMPT_DEADLINE_MILLISECONDS`. A replacement attempt created by a requeue never inherits
  the expired deadline: it arrives with `NULL` and is stamped fresh when it is itself claimed.
- **The control plane detects expiry**, through `enforceDeadlines` on the injectable clock, invoked
  from the worker poll. No worker times itself, because the case a deadline exists for is a hung
  worker whose own timer would never fire (D-068).
- **Expiry is classified, not acted on, and lease recovery uses the same classification.**
  `prepared` and `before_external` requeue within `MAX_TOTAL_ATTEMPTS`, ending as `failed` with `DEADLINE_ATTEMPTS_EXHAUSTED` at the cap. Every
  other phase, including `progress`, becomes `uncertain` with no new attempt (D-069). Events are
  `attempt_deadline_exceeded` followed by `deadline_attempt_created`,
  `deadline_attempts_exhausted`, or `job_uncertain`.
- **The sweep is idempotent.** The fence closes in the same transaction as the classification and
  the sweep selects only attempts whose fence is still open, so repeating it creates no second
  replacement attempt and emits no duplicate event.
- **Fencing refuses late writes.** Every lease-bound write checks the fence before the lease and
  raises `ATTEMPT_FENCED`, which is deliberately distinct from the retryable `STALE_LEASE`.
- **Cancellation is cooperative and durably requested.** `jobs.cancel_requested` survives a restart,
  and an observed cancellation resolves to `cancelled` only before an external effect has started;
  afterwards it goes `uncertain` → `reconciling` → `manual_review` (D-070).

## Migration 010 — the client-request ledger

`010_request_ledger.sql` adds `request_ledger`, one row per logical external request (KI-077).

- `idempotency_key` is the primary key, produced by `deriveIdempotencyKey({ jobId, scope })`. It
  comes from durable identity alone — never `attempt_number`, never random — so every attempt at the
  same work reproduces it (D-071).
- `scope` records which external request within the job this is; today the workflow node id. It is
  its own column because a later milestone will make more than one external call per job, at which
  point keying on the job alone would make the second call look like a replay of the first.
- `request_digest` is the content hash of the immutable compiled payload, deliberately **separate**
  from the key. Folding it in would make a changed payload silently become a second request, and
  would make the "same key, different payload" invariant unrepresentable (D-072).
- `state` is `in_flight` | `succeeded` | `failed` | `uncertain`, each a state the row genuinely
  occupies. `result_ref` is the recorded outcome or `NULL` while there is not one — honest absence,
  as with `action_attempts.deadline_at`.
- `idx_request_ledger_scope` is `UNIQUE(job_id, scope)`, the cardinality the key derivation implies,
  stated in the schema so it survives a change to the derivation.

The rules this migration supports:

- **The ledger is consulted before the adapter, never after.** `beginExternalRequest` returns
  `execute`, `replay`, or `blocked`; only `execute` reaches the adapter.
- **The row and the pre-external checkpoint are one durable fact.** Both are written in the same
  transaction, checkpoint first, so a failed ledger write rolls the checkpoint back and the external
  call does not happen. Recording after the call would not be a ledger at all.
- **A mismatched digest is a hard refusal**, `IDEMPOTENCY_DIGEST_MISMATCH`, which aborts the
  transaction and leaves the row untouched.
- **`in_flight` and `uncertain` refuse execution** and route the job to `manual_review` with
  `IDEMPOTENT_REQUEST_NOT_REPLAYABLE`. Re-execution is permitted only from `failed`, which means a
  definite negative outcome; anything indefinite is recorded `uncertain` (D-073).
- **`uncertain` is permanent.** No sweep removes or alters it. Recovery settles a request with the
  same verdict that decides the attempt (D-069): a provably-safe recovery releases the row so the
  replacement attempt may run it, and anything else seals it.

## Migration 011 — the locator registry

`011_locator_registry.sql` adds three tables implementing SYSTEM_ARCHITECTURE §23.1 and §23.2.

- `locator_registry` holds one row per rung per version of an interaction target: provider, surface,
  target key, rung, value, fingerprint, version, and a last-known-good marker. Recording a candidate
  is unprivileged; only promotion is not (D-079).
- `idx_locator_registry_lkg` is a **partial unique index** on `(provider, surface, target_key) WHERE
  is_last_known_good = 1`. Two trusted rows would mean the ladder had two answers to "what is
  currently trusted", and whichever the query returned first would decide what gets clicked. The
  database refuses the state rather than the application promising to avoid it.
- `locator_regression_runs` holds the only evidence promotion accepts, bound to a specific candidate
  version and fixture. Rows are written from an observation — which element was selected, or none —
  and the verdict is derived by `judgeRegressionRun`, so a caller cannot report that its own
  candidate passed.
- `locator_resolution_events` records every step down the ladder and every stop below the threshold.
  The columns are deliberately narrow: a rung, a refusal reason, and a confidence per mille. Nothing
  records what the page said, because that is session content and this table would be the easiest
  place to leak it.

The rules this migration supports:

- **Only the last-known-good version is offered to execution.** A candidate awaiting promotion is
  visible to a regression run and to nothing else.
- **Promotion requires both controls**, positive and negative, bound to the version being promoted,
  and fails with `LOCATOR_PROMOTION_UNVERIFIED` otherwise. The swap is atomic.
- **The plan is bounded and immutable.** `locatorPlanFor` hands the browser side every rung at once,
  in ladder order; the browser side never queries the registry mid-resolution and never opens the
  database.
- **Resolution fails closed.** Below the confidence threshold, or within the ambiguity margin of the
  runner-up, the action stops without touching the page and the job goes to `waiting_for_user`.

## Migration 012 — human-presence proof and uncertain reconciliation

`012_human_presence_proofs.sql` adds three tables and one column, closing KI-105 before an action and
KI-104 after one (D-080, D-081, D-082).

- `human_presence_proofs` holds one row per issued proof: purpose, subject id, subject revision, the
  decision it authorizes, the snapshot digest it is bound to, a salted `code_hash`, a nonce, the
  issue and expiry stamps, and the label of the channel the code went out over. There is deliberately
  **no** `consumed_at` column here, so the table can be append-only in the strong sense: a proof row
  states what was issued, and a statement about the past does not change. `BEFORE UPDATE` and
  `BEFORE DELETE` abort with `HUMAN_PRESENCE_PROOFS_APPEND_ONLY`.
- The code itself is stored nowhere. Only `sha256(nonce + ':' + normalized code)` reaches a row, so
  no query, dump, audit, or transport response can recover it — it exists on the issuance channel
  and in the person's hands.
- `subject_id` is not a foreign key. The two purposes point at two different tables — an approval
  request id, or a `request_ledger.idempotency_key` — and a column that could reference either
  references neither.
- `human_presence_proof_consumptions` makes single use a database fact: `proof_id` is the primary
  key, so a second consumption cannot be inserted at all. The row is written inside the same
  transaction as the decision it authorized, so a decision that commits always burned its proof and
  a burned proof always produced a decision. It is append-only under the same trigger pattern.
- `ledger_reconciliations` records one human conclusion about an `uncertain` row: `from_state`, the
  observed outcome, the resulting state, who recorded it, a free-text note, and the proof they spent.
  `from_state` is stored explicitly so the record remembers the row *was* `uncertain` after
  `request_ledger.state` has moved on — closing a row must never erase the provenance that made it
  worth closing. Append-only, `UNIQUE (idempotency_key, sequence)`, triggers abort with
  `LEDGER_RECONCILIATIONS_APPEND_ONLY`.
- `request_ledger.reconciliation_id` is added as a nullable reference to the record that closed the
  row. Honest absence rather than a sentinel, exactly like `request_ledger.result_ref`: a row nobody
  has reconciled has no reconciliation, and `''` would be claiming an empty one.

The rules this migration supports:

- **A Studio session no longer approves on its own.** Every decision on `HumanDecisionServices`
  spends a proof; a caller with a valid session, the exact Origin, and the correct CSRF token but no
  proof is refused with `HUMAN_PRESENCE_PROOF_REQUIRED`.
- **Proofs are single-use, short-lived, and content-bound.** Replay, expiry, wrong decision, wrong
  request, wrong purpose, and changed content are six distinct stable refusals.
- **Reconciliation is never automatic.** `reconcileUncertainRequest` is the only code path that moves
  a row out of `uncertain`; no sweep, heuristic, or clock can. D-073 is unchanged.
- **Closing is atomic with its record.** The state change, the append-only reconciliation row, the
  pointer between them, and the proof consumption commit together or not at all.

## Migration 013 — client request identity

`013_client_requests.sql` adds one append-only table, closing KI-107 in front of the ledger
migration `010` added (D-083).

- `client_requests` holds one row per intention: the `client_request_id` the client minted, which
  job-creation `operation` it named, the `request_digest` of what it asked for, the one `job_id` it
  produced, and `created_at`. It is written in the **same transaction** as that job, so there is no
  state in which a job exists without its intention recorded.
- The identity is **never derived from the payload**. A content hash would forbid a user from
  deliberately enqueueing identical content twice and would make "same identity, different work" a
  state that cannot occur, so the rule guarding it could never be tested. It is minted randomly by
  the client and held across resends by the client.
- `request_digest` is compared, never derived from — identity and digest are two independent things,
  exactly as `idempotency_key` and `request_digest` are in `request_ledger`. It contains identifiers
  and content hashes only: the operation, the project, the workflow id, the compiled `inputHash`,
  and the bound script id. No field content reaches the row.
- There is no `revision` and no `updated_at`. This is a record of something that happened, not a
  mutable entity: `BEFORE UPDATE` and `BEFORE DELETE` abort with `CLIENT_REQUESTS_APPEND_ONLY`, so a
  revision column could only ever hold `1`. The same shape as `human_presence_proofs`.
- `idx_client_requests_job` states the cardinality from the other direction: one job per intention.

The rules this migration supports:

- **One intention, at most one job.** The lookup, the digest comparison, and the job creation are one
  transaction, because an application-layer check could not be the authority: two overlapping
  enqueues of one intention would both read "not seen yet" before either wrote.
- **Two deliberate identical enqueues are still two jobs.** Different identities, same payload, two
  jobs — the case a content-derived key would have silently collapsed into one.
- **Same identity, different work is a hard refusal.** `CLIENT_REQUEST_DIGEST_MISMATCH`, never a
  silent replay of the first job and never a second job under one identity.
- **The wire requires it.** Both loopback job-creation schemas make `clientRequestId` mandatory, so
  no networked client reaches job creation without one.

## Migration 014 — execution provenance, the approval binding, and the spend cap

`014_live_execution.sql` is the migration that makes the first live provider slice possible and, more
importantly, makes the fake path structurally unable to reach it (D-087, D-088, D-089, D-090).

It is the **first** migration to add columns to an existing table rather than only adding tables.
That has one visible consequence for the upgrade tests: a build only ever writes the schema it was
built for, so today's `enqueue` can no longer write into a database that predates `014`, and the
pre-existing row those tests need is now written by `tests/helpers/legacy-jobs.ts` in the shape the
old build produced. That is a more faithful simulation than calling current code against an old
schema ever was.

### `jobs.execution_class` and `jobs.origin`

- `execution_class` is the discriminator D-087 requires: `deterministic_fake` or `live_google_flow`.
  It is a column on `jobs` rather than a row in a side table for two reasons that both matter — the
  worker's claim predicate stays a single indexed comparison with no join a future query could
  forget, and a job that exists always has a class, so there is no window and no legacy row in which
  the class is absent and something downstream has to decide what absence means.
- The default backfills every pre-`014` job as `deterministic_fake`. That is not a sentinel standing
  in for "unknown": until this migration, `deterministic_fake_only` was the declared and only
  execution mode, so every job that already exists genuinely is one.
- `origin` records which client originated the job. Existing rows get `mcp_or_local`, the term the
  audit actor column has always used for "this build did not distinguish the two", and that value is
  deliberately not an originator the live gate admits.
- `jobs_execution_provenance_immutable` is a `BEFORE UPDATE` trigger that aborts with
  `JOB_EXECUTION_PROVENANCE_IMMUTABLE` when either column changes. It is the difference between
  "must not" and **cannot**: no sequence of retries, recoveries, approvals, edits, or repairs can
  move a job onto the live path, because the database will not hold the state. It freezes provenance
  alone — `state`, `progress`, `version`, and `cancel_requested` move constantly and must keep
  moving.
- `idx_jobs_execution_class` supports the claim predicate. Each worker claims exactly its own class,
  so a fake job is not merely rejected by the live worker; it is never returned to it.

### `live_job_authorizations`

One row per live job, written in the same transaction as the job, append-only by trigger.

- The **content** as separate comparable columns: `script_id`, `script_revision`, `profile_id`,
  `profile_revision`, `reference_fingerprint`, `scene_count`, `burn_subtitles`, and
  `preflight_report_id`. Each is a component of `approval_snapshot_digest`, so a change that would
  break the digest also breaks one of these — two layers over one fact, compared at two different
  moments.
- The **authorization**: `approval_request_id`, `approval_revision` at binding time, and
  `approval_snapshot_digest`, the digest of the consequential content the person was actually shown.
- The **evidence**: `presence_proof_id`, the proof that person spent. It points at evidence rather
  than at the mere existence of a decision row.
- `idx_live_job_authorizations_approval` and `idx_live_job_authorizations_proof` anchor the ceiling
  at the evidence: one approval authorizes at most one live job, and one presence proof backs at
  most one. Without them a single approval could be spent repeatedly, and each resulting job would
  pass its own per-job spend cap quite happily.
- There is no `revision` and no `updated_at`, and `BEFORE UPDATE`/`BEFORE DELETE` abort with
  `LIVE_JOB_AUTHORIZATIONS_APPEND_ONLY`. Same shape and same reason as `client_requests`: this is a
  record of something that happened, not a mutable entity.

### `live_generation_reservations`

The spend cap. One row per live job, `job_id` as the primary key, append-only by trigger.

- Written inside the same `BEGIN IMMEDIATE` that writes the ledger row, so the check and the write
  cannot be separated by a second caller, a crash, or a future edit that moves them apart. There is
  no in-memory counter and no read-then-write — both are checks two concurrent callers can pass.
- `idempotency_key` records which logical external request the reservation paid for, so the
  reservation and the ledger row can be shown to describe the same call rather than two coincidental
  ones. `approval_request_id` and `presence_proof_id` record what authorized the spend.
- **It never releases**, and that is deliberately stricter than the request ledger. The ledger
  releases a row whose recovery proved the external call never started, which is correct for its
  purpose: it stops an effect being *repeated*. This stops one being *produced* that nobody approved
  a second time. A live job that fails safely does not get another attempt at the provider.

The rules this migration supports:

- **A fake job cannot reach the live path.** Not by flag, not by retry, not by recovery, not by a
  later approval. The class is immutable and the live worker's claim predicate never returns it.
- **No submission without the exact approved snapshot.** Every component is re-compared inside the
  transaction that reserves the generation, alongside the preflight report still being the current
  one and still reading `ready`.
- **One live job, one generation, ever.** Enforced by a primary key, not by a rule someone remembers.
- **`assets.origin` tells the truth.** It is derived from the producing job's execution class rather
  than hardcoded to `synthetic_fake`, so a live result is not recorded as something Echoo invented.

### M04 finalization used migration 014 without a parallel result table

At M04 closeout no migration `015` was needed. The existing `request_ledger.result_ref` was the
durable M04 success reference: after the attached provider lifecycle reached `completed`, the live worker wrote the
stable provider-owned `data-tile-id` value there in the same existing ledger completion operation.
The existing checkpoint table records `external_side_effect_started`, `provider_processing`, and
`provider_completed`; job progress and terminal state remain on their existing rows.

M04 does not register a managed asset merely to claim success. Current Flow offers generated-media
actions through a menu that also contains publishing and paid upscale, and direct provider-internal
media calls are prohibited. Managed download/capture remains M05. A completed M04 job therefore has
a succeeded ledger row with a provider result reference and may have no asset row; this supersedes
the earlier M04A assumption that definite success required local bytes while preserving migration
014's provenance and spend-cap rules.

### M05 uses migrations 015 and 016 for job-owned N-result lineage

M05 changes the product outcome from one provider reconciliation reference to 1..N acquired outputs
owned by one durable generation job. Migration `015_generation_intent_and_results` therefore adds:

- `generation_intents`, one immutable requested snapshot per live job;
- `provider_executions`, which keeps requested/applied settings, applied references, authorized
  budget, provider quote, Echoo reservation, optional observed charge, and lifecycle distinct;
- `provider_results`, one immutable provider identity and output ordinal per output, each optionally
  linked to its exact managed asset;
- `provider_asset_inventory`, the read-only identity map for authorized Flow library assets; and
- `media_operations`, the lineage shape for a later explicit derived action without mutating its
  original source asset.

Migration 015 also rebuilds `assets` and `artifact_links` one-for-one while removing only the old
per-attempt uniqueness. Two provider outputs may have byte-identical content and share the physical
content-addressed file, but they remain two logical managed-asset rows with distinct result ownership.
Every pre-existing row and identifier is copied unchanged.

Migration `016_m05_lineage_constraints` adds prospective insert/update triggers that reject an
execution/job mismatch, result-asset/job mismatch, derived source-result/source-asset mismatch,
derived execution/job mismatch, or derived result-asset/job mismatch. It neither rewrites nor
invalidates already-written data. At application to the pre-acceptance live state, the new M05
intent, execution, result, and live-asset tables contained zero rows. D-105 names one negative
integration test for every constraint and the immutable-identity triggers from 015.

Migration `017_live_authorization_release` re-anchors the one-approval-one-live-job ceiling at an
**epoch** rather than at a bare identity (D-107). `live_job_authorizations` gains
`authorization_epoch INTEGER NOT NULL DEFAULT 0`, which is a true statement about every pre-existing
row rather than a sentinel: no release existed, so none of them can be anything else. Migration
`014`'s two unconditional unique indexes are replaced by `(approval_request_id, authorization_epoch)`
and `(presence_proof_id, authorization_epoch)`, so with no release row the constraint is identical to
what `014` enforced.

`live_authorization_releases` is the new append-only table: one row per released job, carrying the
approval, the presence proof, the epoch it opens, the evidence counts the decision was made on, who
released it, and when. It is protected by update and delete triggers like every other authorization
row, and by two evidence triggers — a release is refused for any job that has a provider execution, a
provider result, or a managed asset, and a release must describe a real authorization at the epoch
below it. A third trigger on `live_job_authorizations` refuses any `authorization_epoch` above zero
that no release opened, so "the approval is spendable again" is a consequence of a durable row rather
than a claim made by whichever code path created the next job.

`tests/integration/m05-release-migration.test.ts` proves the in-place upgrade from a migration-016
database exactly once with rows preserved and no re-application on reopen — which matters more than
usual here, because `017` drops and recreates indexes and a second application would fail — plus the
epoch-0 backfill, the unchanged epoch-0 ceiling, the unreleased-epoch refusal, the append-only
triggers, and the authorization-mismatch refusal.

## M05 batch candidates, content uniqueness, and acquisition corrections (migration 018)

Migration `018_batch_candidates` makes three durable facts expressible that a generation previously
had no way to state.

`provider_candidates` is one append-only row per **provider output attempt** of one provider
execution: its `candidate_ordinal` inside the provider's own batch, its `disposition`
(`completed`, `provider_failed`, `rejected_provider`, `uncertain`), the `provider_results` row it
produced when it completed, the `page_session_ordinal` the disposition was read in, and an
`evidence_json` of counts and closed-vocabulary classifications. `UNIQUE (provider_execution_id,
candidate_ordinal)` makes one slot one row. Three checks carry the rules that matter: a candidate
ordinal is between 1 and 4; a `completed` disposition names a result and every other disposition
names none; and **a terminal disposition may only carry `page_session_ordinal = 0`** — the session
that clicked Create — because a reload destroys the failure state of a candidate that failed, so a
failure observed afterwards is not an observation of this generation. Triggers hold the lineage the
same way migration `016` does for results: a candidate belongs to an execution of its own job, and a
completed candidate names a result of that same execution and job. Update and delete are refused.

The job-level outcome is **derived** from these rows rather than stored beside them, so there is
exactly one place that knows what "partial success" means.

`assets_live_content_unique_across_jobs` refuses, at insert, any `live_provider` asset whose SHA-256
already exists against a **different** job. Two paid x2 runs each wrote one asset that was not their
output, and both wrong assets were the same file, already stored under another job; every gate before
acquisition reasoned about what the provider's surface was showing, and this one reasons only about
what arrived. It is restricted to `live_provider` origin because synthetic fake assets are
deterministic by design and are expected to repeat. The application layer checks the same fact first
and raises a typed `ACQUIRED_MEDIA_CONTENT_DUPLICATE`, because a driver message is not something a
caller can branch on, and because the refusal must happen before the bytes are written into the
managed asset store rather than after.

`acquisition_corrections` records that one acquisition is now known to be wrong (the D-107
discipline): the job, the asset, the provider result, the closed-vocabulary `reason`, the numbers the
decision was made on, and who recorded it. `UNIQUE (asset_id, correction)` makes it once-only, a
trigger refuses a correction naming an asset the job does not own, and update and delete are refused.
Nothing is repaired: the asset row, the provider result, the job state and the bytes on disk stay
exactly as they are, because they are the evidence. What changes is that
`listUsableProviderResults` — the single query every downstream operation asks — stops returning the
quarantined result.

`tests/integration/live-slice.test.ts` proves the in-place upgrade to version 18 exactly once, the
partial-batch and all-failed paths through the real worker, the cross-job content refusal with a
planted duplicate, the page-session check and the append-only triggers at the database boundary, the
quarantine with the rows left intact, and a query over every route an asset can be reached by showing
no asset belongs to more than one job.

## M02a UI query and payload rules

## M06 Studio product state (migration 019)

Migration `019_studio_product_state` is additive and does not alter any execution table or
historical row.

- `project_provider_links` stores one revisioned provider-project identity per Echoo project:
  provider id, provider project id/name/url, mirror observation time and provenance, and timestamps.
- `provider_library_mirror_items` stores the durable cached media identities last observed for that
  link, including media kind, stable label, optional canonical URL/local asset link, provenance, and
  observation time. Opening the Studio performs no provider synchronization.
- `external_managed_assets` records externally originated, magic-verified, content-addressed images
  by managed asset id, SHA-256, MIME type, size, source name, internal relative path, and the ordinary
  `koc_references` row created atomically with it. Public read models expose only the opaque resource
  URI, never the internal path.

The application layer enforces optimistic revision comparison for link edits, validates that an
import's profile belongs to its project, and rejects declared image media that does not match PNG,
JPEG, or WebP magic bytes. Migration tests upgrade a database at version 018 once, preserve its
existing project rows, and reopen at version 019 without reapplying the migration.

## M06 usable Studio entities (migration 020)

Migration `020_studio_content_and_characters` completes the product hierarchy without moving or
rewriting existing job, result, approval, provider, asset, or audit rows.

- `studio_characters` gives a character its own reusable identity and invariant written traits; it
  is not a channel profile.
- `studio_project_identity` makes one project one KOC by binding its selected channel, character,
  project-local canonical character reference, and target format. Reusing a character reuses the
  same content-addressed image bytes while retaining project-local reference ownership.
- `studio_character_looks` records additional saved references for that character in a project.
- `studio_content_items` stores date, title, kind, and its own script identity. A project can own
  many content items over time.
- `studio_content_generation_links` associates an existing generation job with exactly one content
  scene. Result counts are derived from these links and existing candidate dispositions; execution
  ownership is not changed.

The complete-project application transaction creates or reuses the selected channel and character,
requires a canonical image for a new character, and writes the project identity atomically. Named
integration coverage upgrades a real version-019 database once, then creates, lists, opens, and
reopens character/content rows and their scene result ownership at version 020.

## M06-1 workspace correction (migration 021)

Migration `021_studio_workspace` additively represents the final Product Owner hierarchy and
supersedes the product assumptions in migration 020 without deleting or rewriting its rows.

- `studio_project_metadata` makes a project a creative workspace with a description. Its
  `compatibility_profile_id` is an application bridge for the older script contract only; it is not
  presented as a channel and does not gate creative work.
- `studio_project_characters` gives a project many characters, with the first recorded as main. Each
  character keeps a canonical `koc_references` image and may have additional looks.
- `studio_workspace_content_items` and `studio_content_formats` make each content item own its script
  and image/video format default.
- `studio_scene_characters` records the character set attached to each ordered scene.
- `studio_workspace_generation_links` connects a content scene to existing generation truth without
  changing the job, candidate, result, approval, or asset owner.
- `studio_project_library_items` is a collection relation. Reusing an item in another project adds a
  link to the same global managed-asset id and SHA-256; it does not copy media bytes.

Migration 021 performs compatible backfills from the earlier M06 rows. It introduces no schema for
the deferred M06-2 capabilities and no execution, provider, billing, retry, approval, or audit-truth
change. Empty-database and restart integration controls prove workspace creation, two characters,
per-content format, three persisted scenes, scene-character attachment, and cross-project no-copy
asset reuse against real SQLite rows.

## M06-1b durable creative inputs (migration 022)

Six tables holding the creative detail an imported or hand-written script carries, above the
unchanged M05 execution truth. None of them changes how a job executes, what it costs, or who owns a
result.

- `studio_scene_creative_details` holds one scene's written content — title, character hints,
  dialogue, voice-over, on-screen text, camera, audio notes, storyboard prompt and generation notes —
  plus the flag saying whether any configured provider can produce its duration. The flag is
  recorded, never used to clamp the number a person wrote.
- `studio_scene_reference_requirements` records what a scene *needs* rather than what it has. A
  requirement stays unresolved until a real asset is attached through one of the media routes; a
  label never becomes an asset.
- `studio_storyboard_frames` binds one scene to the ordinary managed asset that is its frame, with
  the provider and model recorded **as applied**.
- `studio_live_job_provider_projects` snapshots the provider project a live job was authorised
  against, so the identity guard compares against what was bound rather than against whatever tab is
  open.
- `studio_generation_targets` records which Studio surface a job was started from — a storyboard
  frame, a content result, a character look, or the library.
- `studio_character_look_assets` links a character to the additional looks saved into it.

## M06-1d the runner's own tables: recorded content, and recorded repairs

Two tables the migration runner owns and creates itself, not through a migration file. They have to
exist, in their current shape, before any migration can be read — and a repair numbered after `023`
could never run before it, which is the ordering the whole of M06-1d turns on.

### `schema_migrations.content_sha256`

The SHA-256 of the migration file's exact bytes, recorded when the migration is applied. Added by the
runner with `ALTER TABLE … ADD COLUMN` when it is absent, so an existing database gains the column
without gaining a claim.

An applied migration whose file no longer hashes to the recorded value refuses the start and names
the file. A row whose hash is `NULL` is **unknown**, never a match: it is what a database migrated
before this column existed carries, and it is never backfilled from today's file, because writing
today's hash against a row applied from a different file would record a lie about what happened. The
absence is what makes the schema comparison below run at all (D-133).

### `schema_reconciliations`

One append-only row per object the runner repaired: when, what type, what name, what it did, and how
many rows it carried across. A correct database never gains a row, so an empty table is the ordinary
state and a non-empty one is a fact worth reading (D-134).

### What the reconciliation compares against

Not a canonical schema written down anywhere. When a database's applied content is unknown, the
runner builds a **reference database in memory** from the same migration files at the same version
and compares `sqlite_master` object by object, on the stored statement text. Two databases that agree
there agree about constraints and defaults, not only about column names. Every repair replays the
reference's own statement.

Rows are carried across every column the two shapes share. Where the canonical shape adds a
`NOT NULL` column with no default that the live table cannot supply, and that table is not empty, the
repair refuses and names the table and the columns rather than inventing values or dropping rows. A
table that no migration creates is reported rather than removed.

A table is rebuilt without any `ALTER TABLE … RENAME` — rows out to a scratch table, drop, recreate
from the reference statement, rows back, then the reference's own indexes and triggers. That is
deliberate: a rename re-parses the schema, and this code exists precisely because the schema may not
survive one yet.

### The rename probe

Before any pending migration, the runner creates a scratch table inside a savepoint, renames it, and
rolls back. A rename is what makes SQLite re-parse every trigger, so this validates the whole schema
where failing costs nothing. Ten triggers in this project reference `NEW.` or `OLD.` inside a `WHEN`
clause, which SQLite does not validate at `CREATE TRIGGER` time; the probe validates all of them at
once, and a failure carries SQLite's own sentence naming the trigger (D-135).

## M06-1c media-typed intents and the presence session (migrations 023 and 024)

### Migration 023 — a generation intent carries only the settings its media type has

`generation_intents.resolution` and `.duration` become nullable, and a `CHECK` over `media_type`
decides which rows may fill them: a video row has both, an image row has neither. NULL here means
"this kind of request has no such value", not "not yet written", and the `CHECK` is what makes that
distinction enforceable rather than conventional. It is the same discriminated union the
`GenerationSettings` type and `generationSettingsSchema` state, expressed where no future store
method can bypass it.

Existing rows carry over unchanged except that an image row's two invented values become NULL. No
`intent_digest` is recomputed: a digest is a statement about what was hashed at the time, and
rewriting one would make a historical record describe a request that was never made. Every video row
keeps both values and hashes identically, because the canonical serializer's video branch still emits
the same keys in the same order.

The table's two append-only triggers are dropped and recreated around the swap. `DROP TABLE` does not
fire a `BEFORE DELETE` trigger in SQLite, rows are copied before the drop, and the replacement carries
the same two triggers, so nothing is lost and nothing is weakened.

### Migration 024 — the presence session, the presence switch, and the audit trail for both

Four tables, all beside the approval and spend machinery rather than inside it. The out-of-band
presence code is not in any of them and is not derivable from any of them; a session is a derived
record saying that a person proved presence once, when, on which runtime process, and until when.

- `presence_policy` holds the on/off switch and the session lifetime, as one row written the first
  time the switch is flipped. **A fresh database has no row**, and the absence of a row means the safe
  state — presence required, eight hours — which is what "a fresh database is ON" must mean if it is
  to be true without anybody choosing it. Seeding a row would have needed a wall-clock timestamp in a
  system whose every other durable write takes an injectable clock.
- `presence_sessions` records each unlock: the runtime instance it belongs to, the proof that was
  spent for it, when it opened, when it expires, and how it ended. **Expiry is a read, not a write** —
  a session is current when it has not ended and the clock has not passed `expires_at` — so no sweep
  is needed and no row is current merely because a sweep did not run. A trigger allows exactly one
  transition, from open to ended; nothing else about a session may be rewritten.
- `approval_presence_authorizations` records how one approval decision proved a person was present:
  `per_action`, `session` or `not_required`, the session id where there is one, the proof that was
  spent, and the content revision and digest the live path re-checks. It is written in the same
  transaction as the decision, so an approved request cannot exist without it.
- `live_job_presence_authorizations` copies the same three facts onto the job. Copied, not joined:
  flipping the switch afterwards must never rewrite what an existing job required.

Both authorisation tables are append-only. The ceilings in migrations `014` and `017` — one approval
and one presence proof per live job — are untouched, because every authorisation mode still spends
exactly one proof.

## M06-1f through M06-1h: a scene's frame, and a scene's record (migrations 025, 026 and 027)

This section was missing for 025 and 026 when they shipped, in M06-1f and M06-1g. It is written
now, beside 027, because the three are one story: a scene's frame is a recorded decision, the
decision is constrained to its two values, and the scene the frame belongs to has a record however
it was made.

### Migration 025 — how a scene's frame came to be the one

`studio_storyboard_frames` gains `chosen_by` and `job_id`. `generation` means the generation
produced exactly one usable candidate, so there was nothing to choose; `person` means somebody picked
one of several. A scene with usable candidates and no frame row is the third state: a choice is owed,
and the step that consumes the frame refuses. `job_id` is nullable because rows written before 025
cannot know which job produced them, and unknown is recorded as unknown rather than backfilled. Both
columns are added with `ALTER TABLE … ADD COLUMN`, which rewrites no row.

The writer never lets the machine overwrite a person: the conflict clause of the one frame writer
replaces a row only when the existing row is not `person`, or when the new one is (M06-1g §1).

### Migration 026 — `chosen_by` holds one of its two values, and has no default

025 declared `chosen_by TEXT NOT NULL DEFAULT 'generation'`. The default meant an insert that forgot
the column recorded "the machine chose", and nothing constrained the vocabulary. 026 rebuilds the
table with `CHECK (chosen_by IN ('generation', 'person'))` and no default, following the rebuild
pattern 023 established, and copies existing rows verbatim. The table has no triggers, so there is
nothing to drop and recreate around the swap. 025 is not edited: its applied content hash is on the
Product Owner's database.

### Migration 027 — every scene has its record; every generated image is in its library

**Scene records.** `studio_scene_creative_details` used to be written only by the two JSON imports,
so a content item built in the Studio's own editor had scenes and no scene records — and
`studio_storyboard_frames` has a foreign key to that record, so no frame could be written for such a
scene. The foreign key is kept: a frame belongs to a scene. At runtime there is now one writer of the
record, used by script import, plan import and the editor's own save. 027 backfills the rows that
writer would have written:

- **Derived:** `content_id` from the content item owning the script, `scene_order` from each scene's
  own `order` in `scenes_json`, and `created_at` and `updated_at` from the script's `updated_at` —
  the latest moment the scene is known to have existed as written, not the migration's clock.
- **Left empty**, because nothing in the database says it: `title`, `character_hints_json` (`[]`),
  `dialogue`, `voice_over`, `on_screen_text`, `camera`, `audio_notes`, `storyboard_prompt`,
  `generation_notes` (all `''`) and `duration_compatibility` (`'unknown'`). The scene's visual
  description is deliberately **not** copied into `storyboard_prompt`: it lives in the script, the
  surface falls back to it, and a copy would drift the first time a person edits the script.
- A scene that already has a record — every scene of an imported content item — is not touched.
  Rows are only added.

**Generated images in the project library.** `captureStudioGeneratedAsset` used to file an asset in
`studio_project_library_items` only for a *library* generation; a look, a storyboard frame or a
scene result was in the store and absent from Thư viện. At runtime every target kind is now filed.
027 files the existing ones: an image asset with a provider result row, a Studio generation target in
the same project, and no acquisition correction. The label is `Generated · <model>` from the
generation's immutable intent, `created_at` is the asset's. A link row only; no bytes are copied, and
a quarantined file is never offered for reuse. Videos are not filed, at runtime or by the backfill,
because the runtime captures image outputs only.

**What it did on the Product Owner's database**, measured on a scratch copy before this shipped and
deleted afterwards: "Debut Tiểu Hoa" went from zero scene records to one; "Video đi dạo", whose script has
four scenes, from three records to four; and eleven generated images
were filed in the library — four looks, four scene results and three storyboard images. No schema
reconciliation ran; the three rows in `schema_reconciliations` are M06-1d's, from 2026-09-10.

### Removing a library item removes the link and nothing else

`studio_project_library_items` rows can now be deleted by a person (M06-1h §5). Nothing references
that table: storyboard frames and looks point at `assets`, and characters, requirements and scripts
point at `koc_references`. Deleting a link therefore cannot break any of them and deletes no bytes.

## M06-1j generation drafts and future retry lineage (migration 028)

`028_generation_drafts_and_retry_lineage.sql` adds two independent, additive pieces of state. It
does not update or backfill an existing job.

### Explicitly saved generation drafts

`studio_generation_drafts` stores the configuration a person explicitly saves for one
`content_id`, `scene_order`, and `target_kind`. That triple is the primary key. The row carries the
provider, model, media settings, prompt override, chosen references, deliberate automatic-reference
detachments, budget and a monotonic revision. Saving replaces the complete draft and increments the
revision; merely editing controls in React writes nothing.

The draft is configuration only. It contains no approval, presence proof, authorization,
reservation, job state or provider result. Loading it therefore never restores any of those things.
Values that the current capability no longer offers remain visible as unsupported so the person can
repair them; the reader does not coerce them to a current default.

### Nullable predecessor on jobs

`jobs.retry_of_job_id` is a nullable self-reference. Existing rows remain `NULL`, and M06-1j has no
writer or user-facing one-click Retry action. The column prepares the explicit M06-1k relationship:
an old immutable job may be the predecessor of a newly created job. It is not permission to mutate,
reauthorize or re-execute the old job, and it does not change run-level safe recovery through
`runs.retry_of_run_id`.

## M02a UI query and payload rules

Recent jobs are ordered by `created_at DESC, id DESC`; runs by `attempt_number ASC, id ASC`; and the bounded latest event window is returned in chronological sequence order. Defaults and maximum limits are enforced by application schemas.

Before `job_events.payload_json` or `audit_events.payload_json` is written, the payload is converted through the event/audit allowlist registry. Unknown fields are stripped, normalized safe errors expose no raw exception data, non-JSON values are removed, and strings, arrays, nesting, and final serialized size are bounded. Persistence never stores the original object as a fallback.

SQLite files, WAL/SHM files, generated artifacts, and logs are ignored and stay outside source folders. Tests use OS temporary directories and remove them after each case.

## Migration 029 — project storage and delivery-copy exports

`029_project_storage_and_exports.sql` adds the per-project delivery settings row
`studio_project_storage`. Every existing project receives one row with no output folder, automatic
export enabled, and revision `1`; an unset folder is a real `not_configured` state, not an implicit
Echoo data directory. The folder is project metadata and is normalized and validated by the control
plane before this row is updated.

The migration also adds `studio_media_exports`, one durable outbox record per eligible usable
candidate. It snapshots the project-storage revision, destination folder, generated filename,
content hash and byte length, together with target/candidate lineage and an idempotent status
(`pending`, `exporting`, `exported`, or `failed`). The managed asset remains authoritative and the
job's terminal state is independent of this delivery-copy state. The `(asset_id,
project_storage_revision)` uniqueness constraint prevents duplicate intent for a candidate at one
historical export revision; migration 030 clarifies that this is the destination revision, not the
optimistic settings revision. Changing a folder therefore creates no move or rewrite of an existing
export.

## Migration 030 — project export corrections

`030_project_export_corrections.sql` adds `studio_project_storage.destination_revision`, initialized
from each row's existing `revision`. It rebuilds `studio_media_exports` without changing existing
row ids or values, preserves both indexes and foreign keys, removes upper ordinal bounds while
retaining positive safe-integer checks, and permits a null `relative_path` only for a `failed` row.
The unique `(asset_id, project_storage_revision)` constraint remains the one-record-per-candidate-
per-destination guarantee. From this migration onward, normalized folder changes increment
`destination_revision`; policy-only settings saves do not.

## Migration 031 — global system settings

`031_system_settings.sql` adds the typed singleton `system_settings` row. It stores the
provider-library reconnaissance flag, an optional normalized default media-output parent, optimistic
`revision`, and created/updated timestamps with closed constraints. The row is a sibling of
`presence_policy`; one application service composes both records. A missing row reads as
reconnaissance OFF, no default parent, and revision `1`; the first complete replacement writes
revision `2`.

Locale and theme are intentionally absent from this table: they are per-browser shell preferences.
The row is not exposed through MCP. Since `PROVIDER-LIBRARY-RECON-01`, the live worker reads the
reconnaissance flag through a read-only policy port composed by the control plane (D-182); workers
never read this table.

## Migration 033 — live launch delay

`033_live_launch_stagger.sql` adds one column to `system_settings`:
`live_launch_stagger_ms INTEGER NOT NULL DEFAULT 500`, constrained to an SQLite integer between 0
and 10,000. It is additive only: an existing row keeps every other value and reads 500 until a
complete settings write replaces it, and a missing row still reads the documented default (500). The
control plane gives the process's launch gate a read-only reader of this value (D-193); workers
never read this table.

## M06-2 scene shots (migration 034)

`034_studio_shots.sql` is additive only. No table is re-keyed or rebuilt, no migration `001`–`033`
changes, and no existing row is written or backfilled.

- **The implicit-shot rule.** A scene with no row in `studio_shots` is a scene with exactly one
  implicit shot, read from the scene's own sources as before: `koc_scripts.scenes_json` for the
  visual description and duration, `studio_scene_creative_details` for the six shot-level fields, and
  the scene's frame, drafts, links and targets. No read of an implicit scene touches `studio_shots`.
  A scene is explicit if and only if it has at least one shot row; there is no flag to drift.
- **Identity.** `shot_id` is the key and never changes. `shot_order` is the position among the
  scene's active shots (`1..n`, unique by partial index) and is a label only; an archived shot has
  `shot_order` NULL (`CHECK ((archived_at IS NULL) = (shot_order IS NOT NULL))`). Exactly one shot of
  an explicit scene is primary (partial unique index), the primary is written first (trigger
  `studio_shots_primary_first`), and `shot_id`, `content_id`, `scene_order` and `is_primary` are
  immutable (trigger `studio_shots_identity_immutable`).
- **Frames and drafts.** `studio_storyboard_frames` and `studio_generation_drafts` stay keyed by
  scene. Their scene row **is** the primary's frame and drafts: the primary flag makes
  `(content_id, scene_order) ↔ primary shot_id` one-to-one and permanent. A non-primary shot's frame
  and drafts live in `studio_shot_frames` / `studio_shot_generation_drafts`, keyed by `shot_id`;
  triggers refuse a sidecar row for a primary. One persistence resolver
  (`resolveShotOwner` / `resolvedShot`, with `jobsOf`, `frameOf`, `draftOf`) decides which shot owns
  a record; none of them reads `shot_order`.
- **Targets.** `studio_generation_targets` gains `shot_id` (nullable, FK) and
  `shot_content_revision` (nullable). NULL `shot_id` on every existing row and on every row of an
  implicit scene means the primary (or implicit) shot. Both columns are immutable (trigger
  `studio_generation_targets_shot_immutable`); a named `shot_id` must belong to the target's own
  scene, be active, and be a scene-kind target (trigger `studio_generation_targets_shot_scene`). In
  M06-2a no target names a shot; a target on an explicit scene records the primary's
  `content_revision` in `shot_content_revision`, and an implicit scene's target names neither column.
- **Revisions.** `revision` is the optimistic-concurrency counter; reorder, archive and restore may
  move it. `content_revision` moves only when a generation-relevant field changes (visual
  description, duration, camera, dialogue, voice-over, on-screen text, storyboard prompt, generation
  notes). Materialization writes the primary at revision 1 and content revision 1.
- **Archive.** History(X) is a job resolving to X or a frame of X. A non-primary shot with no
  history is deleted with its sidecar drafts; every other shot is archived (non-primary with history,
  and the primary with or without history). The primary is never hard-deleted and its flag never
  moves; the last active shot of a scene cannot be removed. Restore returns a shot to the end of the
  active list.
- **Materialization.** Adding the first shot to an implicit scene, in one transaction, inserts the
  scene record if absent (the existing `ON CONFLICT DO NOTHING` insert), inserts the primary copied
  from the implicit shot's sources, and inserts the new shot. Nothing else is written.
- **Bounds.** At most 20 active shots per scene and 400 shot rows per content, enforced by the single
  writer, as is contiguity of `shot_order`.

## M07 editor data foundation (migration 035)

`035_studio_editor_core.sql` adds 23 STRICT tables. It does not alter/backfill a pre-035 table or
change migrations 001–034. The general migration runner is unchanged. The bootstrap migration-name
inventory includes 035 and preserves recognition of the previous 034 layout for upgrade.

| Tables | Keys and binding |
| --- | --- |
| `studio_edit_workspace_kinds` | PK `kind`; initial registered kind `project` |
| `studio_edit_workspaces` | PK `id`; kind FK; revision/archive/timestamps; deferred project binding |
| `studio_edit_project_workspaces` | PK/FK `workspace_id`; UNIQUE project FK; checked project kind |
| `studio_edit_owner_kinds` | PK `kind`; initial registered kind `content` |
| `studio_edit_owners` | PK `id`; workspace/kind FKs; revision/archive/timestamps; deferred content binding and explicit nullable active-assembly pointer restricted to the same owner |
| `studio_edit_content_owners` | PK/FK `owner_id`; content and scene FKs; nullable non-primary shot FK; closed shot/scene/film shape. Partial unique canonical tuples, with non-null discriminator; primary/implicit shots use `legacy_primary` |
| `studio_editor_sources` | PK `id`; workspace FK; closed source/media kinds and SHA-256. Deferred kind-specific binding FKs and exactly-one CHECK prevent committing an unbound root |
| `studio_editor_generated_sources` | PK/FK `source_id`; UNIQUE generated asset FK; exact original result and editor-owner FKs |
| `studio_imported_assets` | PK `id`; workspace FK; managed location, safe basename, MIME/kind, length/hash and provenance; revision/archive/timestamps. No job/reference FK |
| `studio_editor_imported_sources` | PK/FK `source_id`; UNIQUE imported-asset FK; checked imported kind and same workspace/digest/media kind |
| `studio_import_content_bindings` | composite PK `(source_id, content_id)` with real imported-source/content FKs and workspace scope guard |
| `studio_import_receipts` | PK request FK; request digest; UNIQUE source FK; imported-asset FK; immutable response; request/digest composite FK to editor receipt |
| `studio_take_choices` | PK shot-owner FK; generated asset FK; revision/archive/timestamps; usable-video and canonical shot guard, including on future updates |
| `studio_media_probes` | composite PK `(source_id, probe_profile_digest)`; composite source/digest FK; immutable stream/origin/timebase/duration/index/tool/result document. Fixture metadata is explicitly labelled |
| `studio_segments` | PK `id`; owner FK; revision/archive/timestamps; deferred composite FK to immutable head revision |
| `studio_segment_revisions` | composite PK `(segment_id, revision)`; source/profile/digest composite probe FK; exact SQLite INTEGER in/out/timebase and selected streams. Nonnegative half-open bounds and trusted-stream checks |
| `studio_assemblies` | PK `id`; owner FK; UNIQUE `(owner_id, ordinal)`; bounded title; revision/archive/timestamps |
| `studio_timelines` | PK `id`; UNIQUE assembly FK; revision/archive/timestamps; deferred head-revision and same-timeline history-cursor FKs |
| `studio_timeline_revisions` | composite PK `(timeline_id, revision)`; assembly/timeline composite FK; assembly revision snapshot; immutable bounded versioned full JSON document and digest |
| `studio_timeline_revision_sources` | composite PK `(timeline_id, timeline_revision, clip_id)`; exact timeline and segment revision/source/digest composite FKs and source-kind FK; one row per clip use, including muted/disabled |
| `studio_assembly_revision_origins` | composite PK `(timeline_id, timeline_revision, composition_group_id)`; parent snapshot FK and exact child assembly/timeline revision composite FK; complete mapping JSON |
| `studio_edit_receipts` | global PK `command_id`; digest, actor, typed target, immutable result. Creation receipts have no timeline; root-operation receipts have before/result root revisions (0 means absent); edit receipts pin before/result timeline revisions |
| `studio_edit_history` | PK `id`; parent/branch and before/after snapshot FKs; UNIQUE command FK; composite FK requires the same timeline and before/after revisions as the edit receipt |

Bindings, source roots, probes, revisions, source/origin pins, receipts and history reject UPDATE and
DELETE. Mutable roots reject identity/timestamp changes, non-monotonic updates and DELETE. Their
revision advances exactly once per update. Archive retains identities and pinned history.

`StudioEditorService` is the application entry point. `studioEditorCreate`, `studioEditorCommand`,
`studioEditorRootCommand` and `studioEditorRead` use the existing guarded loopback transport; all
three writes are in both server and browser mutation sets.
Every creation writes its root/binding/revision, receipt and allowlisted audit in one existing
`BEGIN IMMEDIATE` transaction. Replays return the stored result before parent-head checks; a changed
payload with the same command id returns `EDITOR_COMMAND_ID_REUSED`.

Generated registration reuses the existing shot resolver, completed candidate, original usable
result and asset identity; quarantine remains authoritative. Trusted probe/import fixtures require
an explicit in-process test option; no import fixture operation exists on the transport. No ffprobe
execution is claimed. Root timeline creation accepts an empty document only; the complete frozen
multitrack payload structurally validates and round-trips in fixtures, while authoring unsupported
content returns `EDITOR_FEATURE_UNSUPPORTED`. Core commands are implemented in slice 1a-ii;
composition, promotion and managed import remain unsupported. Slice 1b-i adds mix/fit/markers and
revision-bound proposals as described below.

PTS travels as canonical decimal strings and is stored/read using BigInt within signed SQLite
INTEGER bounds. Range arithmetic and stream-timebase conversion are exact; non-integral conversion
and overflow refuse rather than round. Normalized ticks and signed stream origins remain distinct.
Document limits are 1 MiB UTF-8, 32 tracks, 512 clips, 256 markers and 64 ducking routes; the
command-operation policy is 64. These are safety limits; the 1a-ii measured fixture uses all 512 clips
and 32 tracks with a large core-only document, not later-slice effects as padding.
The measured snapshot fixture and timing limits are recorded in the implementation report.

### Slice 1a-ii command, history and retention rules

The timeline envelope is `{schemaVersion:1, commandId, timelineId, expectedTimelineRevision,
expectedHistoryCursorId, actorKind, operations[1..64]}`. Typed root commands use their target and
expected choice/segment/assembly revision; assembly archive/restore also compares the timeline
revision. They share the global receipt namespace. A receipt is checked first inside one
`BEGIN IMMEDIATE`: identical digest returns its immutable response before current-head checks;
a changed digest returns `EDITOR_COMMAND_ID_REUSED`. A failed batch rolls back every row,
including its audit. The successful receipt is the autosave.

Simulation operates on a copy. Newly added or changed clips require an eligible source, a same-content/workspace
segment pin, a subrange within that immutable segment revision, selected streams within its stream
set, matching probe lane kinds, and an exact source kind/digest pin in
`studio_timeline_revision_sources`. Disabled clips remain pinned. Destination duration is
`ceil(outPTS × timebase × FPS) − ceil(inPTS × timebase × FPS)` under
`first_frame_at_or_after`; all intermediate arithmetic uses BigInt rational integers. Only the final
stored time is bounded to SQLite INTEGER. No speed adjustment fills a gap.

Insert/overwrite names its ripple tracks or exact overwritten clips. Exact-interval deletion
requires boundary clips to have been split within the batch. Ripple deletion removes the one common
interval covered on every selected track; simultaneous durations are never summed. Linked clips
move/trim/delete atomically, without an unlink policy. Missing linked scope refuses with
`EDITOR_RIPPLE_SCOPE_REQUIRED`; a locked linked track refuses with `EDITOR_TRACK_LOCKED` before
scope validation. Slice 1b-i extends `setTrackState` from locked/enabled to complete track state. Removed objects remain in prior
snapshots; archiveTrack requires the exact contained-clip removal set.

**Canonical undo/redo semantics on 035:**

- A normal edit appends a history node whose parent is the current cursor. It inherits that branch
  when the parent has no children; an existing child causes a fresh `branch_id`. Root nodes start
  a fresh branch. No history node is deleted or rewritten.
- Undo appends a new timeline revision from the cursor node's **before** snapshot and moves the
  cursor to `parent_id`, possibly NULL. It writes an edit receipt and no history node.
- Redo follows the child of the cursor (or a root when NULL) that is ancestor-or-self of the newest
  history node. Newest means insertion order (`rowid`), so tied injected timestamps are unambiguous.
  It appends the child's **after** snapshot, moves the cursor there, and writes no history node.
  No such child returns `EDITOR_HISTORY_CONFLICT`.
- RestoreRevision is a normal new edit of an old snapshot and appends a history node.
- Every activation revalidates all target sources and re-inserts every clip pin. Ineligible media
  returns `EDITOR_SOURCE_UNAVAILABLE` without changing history. Timeline revision numbers always
  increase, including undo/redo and assembly archive/restore; segment archive/restore also appends
  a new immutable segment revision.

Assembly archive/restore receipts retain typed before/after assembly metadata in their immutable
`response_json`. Historical assembly reads use those snapshots; their timeline documents and pins
remain in `studio_timeline_revisions` at the recorded assembly revision. This uses the existing 035
receipt journal without a new table or migration.

The newest-node rule is valid only because cursor movement is undo, redo, or a new history node.
The cursor is always ancestor-or-self of the newest node (NULL denotes its conceptual root).
For example A → B → undo → undo → redo → C creates a distinct branch for C; undo/redo returns
to C, while B remains readable. A future feature that switches to an old branch **without a new
node** needs an explicit active-branch tip in an additive later migration. It must not reuse the
newest-node rule. The head read model includes cursor, redo availability and last receipt.

**L1 SQL limit:** migration 035's segment-bounds trigger only checks bounds for streams with the
same timebase as the segment. Mixed-timebase bounds are enforced by `validateEditorRange` in the
application path for creation, revision, restore and changed clip writes. Migration 036 adds the
corrective trigger described below; migration 035 is unchanged.

**S14 retention:** an editor content-owner row is history even for empty/archived assemblies.
Shot removal archives a bound shot. Script replacement and plan/content replacement refuse with
`EDITOR_OWNER_HAS_HISTORY` and a Vietnamese message directing the person to “Thêm vào”, before
any row changes; append remains available. The registration owner on a generated source is not
exclusive ownership evidence. Guards use the durable content owner, not that registration field.

### Migration 036 — proposals and remaining single-timeline commands (slice 1b-i)

| Table | Keys and integrity |
| --- | --- |
| `studio_edit_proposals` | PK `id`; immutable digest/canonical bounded JSON, producer kind/name/version and capability basis, content FK, exact composite assembly/timeline revision FK, document/profile digests, nullable opaque workflow ids without future-table FKs, origin proposal FK |
| `studio_proposal_reviews` | PK/FK `proposal_id`, one mutable review per proposal; revision starts at 1; pending → modified/rejected/applied under expected-revision CAS; actor kind, created/updated timestamps, deferred receipt FK; identity/creation time preserved and revision increments exactly once; DELETE refused |
| `studio_proposal_applications` | PK/FK `proposal_id` gives one application; UNIQUE receipt FK; insert trigger requires an edit receipt on the proposal target at its bound before-revision; immutable apply-policy id/version/digest and timestamp |

All three tables are STRICT. Proposals and applications refuse UPDATE and DELETE. Proposal JSON
has `json_valid`, schema-version and 1 MiB byte bounds. Application validation enforces the closed
schema, bounded lists, canonical digest, evidence/range bindings and supported typed operations.
The proposal target trigger verifies the exact document digest and content ownership. Workflow
run/item ids are nullable opaque text, deliberately without references to future workflow tables.

**Carry-forward after source invalidation (Cowork M1):** ordinary edits validate the resulting
document. An unchanged clip may retain its exact pin from the current head: the implementation
compares its entire canonical item, including id, item revision, segment revision, range and mix.
The new snapshot copies those pin values to its own revision; old rows remain immutable. This is
stricter than the required id/revision/pin/range equality. Additions and changes always revalidate
eligibility. Removing an unavailable clip or replacing it with an eligible take remains possible.
The timeline read model exposes `sourceAvailability[]` entries keyed by `clipId`, with
`sourceUnavailable` and a safe `reasonCode`; this metadata is outside the immutable document.
Undo, redo, restoreRevision and restoreAssembly revalidate their targets without carry-forward.
Archive does not require eligibility. archiveSegment refuses `EDITOR_SOURCE_PINNED` while any
non-archived assembly/timeline head pins any revision of that segment. archiveAssembly refuses
`EDITOR_ACTIVE_ASSEMBLY` for the active pointer. `setActiveAssembly` changes that pointer only
under owner and assembly revision checks and writes an owner root receipt.

**Commands:** replaceTake preserves the complete clip item except its segment/range and incremented
item revision, checks same-shot ownership and source/transition handles, and never ripples. setMix,
setAudioRole, setDucking, setFit, complete setTrackState and marker create/update/archive share the
existing batch simulator, pins, edit receipt and one history boundary. Command fade inputs use
frames. Dialogue role is explicit. Transitions cannot be created/changed through commands yet;
existing typed adjacent settings are preserved. Output-profile changes, non-unit speed and real
imports remain unsupported. Composition, drafts and promotion are described below.

**Durable shot cuts (D-208):** `createShotAssemblyFromSegments` creates the first cut;
`duplicateAssembly` is a shot-only, same-owner root command accepting `ownerId`,
`expectedOwnerRevision`, `title` and immutable `source: {assemblyId, timelineId, timelineRevision}`
under the usual schemaVersion/commandId/actorKind envelope. It preserves every property and external
pin while deriving all internal IDs from commandId. Source-head/owner CAS, normal source eligibility,
revision pins, creation history and receipt commit together. The copy is its own history root.
The existing root mutation route and its Origin/CSRF gates are reused; MCP remains 11 tools/version 1.
Cut add/remove/reorder/trim use `insert` / `rippleDelete` / `move` / `trim`; undo/redo use persisted
history with timeline revision and cursor CAS. Editing selection is a guarded per-shot localStorage
preference and never changes the active pointer. No schema migration is required.

**Proposal flow:** the pure producer port has two synthetic test registrations only; production
registers neither. No createProposal transport route exists. Creation validates the frozen target,
bindings and operations before persisting its review/root receipt. Apply checks its receipt before
heads, validates every binding and uses the same `commitCommand` batch path as manual commands.
Its edit receipt, history node, application and review update commit in one BEGIN IMMEDIATE.
Stale bindings return `EDITOR_PROPOSAL_STALE` with safe ids and no writes. Modify creates a new
digest/proposal/review with the original producer/evidence and an origin FK, without changing the
original document. Reject changes review state only. Both use root receipts targeting review.
The guarded `studioEditorRootCommand` operation already belongs to both mutation sets; its closed
payload union now includes Apply/Modify/Reject and setActiveAssembly. No new transport operation
or MCP tool is added.

**Exact SQL coverage:** `studio_segment_revisions_exact_bounds` supplements the unchanged 035
trigger. For each selected stream with positive INTEGER timebase factors and canonical nonnegative
endPTS within signed SQLite INTEGER, it compares
`outPTS × segmentNum × streamDen > streamEndPTS × streamNum × segmentDen` only when **both**
left-to-right products have SQLite type INTEGER. Such mixed-timebase out-of-bounds inserts abort.
If either product promotes to REAL, SQL deliberately makes no comparison; it never treats REAL
as exact. All application writes use BigInt conversion/range validation, so those out-of-bounds
cases also refuse. Non-integral tick conversion and final INTEGER overflow refuse separately.
SQL does not additionally prove frame-index membership or cross-timebase divisibility; the
application does. Tests exercise SQL's exact subset and the application-only overflow subset.

### M07 slice 1b-ii-a — composition, draft receipts and promotion (no migration)

`insertAssemblyRevision` and `updateFromShot` extend the existing edit envelope, simulator and
`commitCommand`. All tracks become isolated composition buses. Clips, retired split identities,
tracks, links, transitions, markers, ducking routes and nested groups get deterministic ids derived
from command id, operation ordinal, kind and child id. Group placement is a fixed frame offset.
Each clip's immediate origin pins the child assembly/timeline/clip; nested historical lineage
remains reachable through that child's immutable snapshot and origins. No media bytes are copied.
Unrepresentable elements/mappings, cycles, cross-content inputs and unavailable child sources
refuse atomically. Composing requires equivalent output profiles; no implicit conversion exists.

Each appended revision writes one `studio_assembly_revision_origins` row per group. The existing
`mapping_json` stores the full id map plus a `baseline` of every mapped element, including nested
groups and retired split ids in the clip map. Unchanged groups copy that baseline forward. A
replacement compares current items and references with the insertion baseline and refuses named
conflicts. Other groups keep every value, including item revisions and track orders. Replacement
buses reuse the removed group's ordered slots; additional buses use unused orders at the end.
Timeline reads expose origin rows and, with `compareComposition`, an old/new diff containing ids
only. Pin/origin rows on a scene never change when a child head advances.

`createDraftFromShotOrder` is a root command targeting an expected-absent assembly. One
BEGIN IMMEDIATE creates the assembly, empty timeline revision 1, complete revision 2/pins/origins,
one history node, a deterministic child edit receipt and the root receipt. Frozen input revisions,
ordered shots, choices and named gaps are retained in the root response. The selection order is
explicit assembly pin, saved take choice, then eligible originals ordered by
`(job.created_at, job.id, candidate_ordinal, result.id, asset.id)` with `selection: tentative`.
Uncut takes require frozen source/probe bindings and use verified decodable bounds; missing or
short shots retain their named frame gaps. All-missing accepted drafts contain one disabled empty
video bus, so the normal edit path still records one history item; no placeholder media is created.

There is no draft column: a draft has its creation receipt and is not the owner's active assembly.
`promoteDraft` targets `promotion` and checks the exact draft assembly/timeline pins, expected owner
revision and nullable current-active assembly/timeline pin, then CASes the active pointer and owner
revision. Old assemblies, pins and history remain intact. Actor is person/fixture only; no automatic
promotion exists. Replay precedes all current-head checks. Non-pending proposal reviews now return
`EDITOR_PROPOSAL_STALE` for new Apply/Modify/Reject commands; stale Modify retains that code.

Slice 1b-ii-b uses these same tables, with no migration. `setOutputProfile` appends an ordinary
immutable timeline revision and edit receipt/history boundary. Legacy documents without
`output.fitPolicy` mean `contain`; newly set profiles store the explicit policy. FPS conversion
plans remain in the command request digest, while the resulting complete snapshot stores each
converted frame value. No render/workflow table is introduced. Assembly reads expose `incomplete`
and `gaps` from the draft creation receipt, before and after explicit promotion. Timeline reads
also expose safe source pins from the requested revision; render preparation resolves only exact
segment and child assembly/timeline revisions, never child heads or filesystem locations.

**RenderSpec ownership (Cowork 1b-ii-b I1, resolved in 038).** `RenderSpecV1.ownerScope` carries
`shot | scene | film`; `rootOwnerKind` carries `content`. Both belong to canonical identity.
The authoring input `RenderTimelineSnapshot.ownerKind` retains its existing scope vocabulary for
compatibility. No 035 owner kind or binding is changed.

### Migration 037 — the user-installed FFmpeg directory (slice 2a)

`037_studio_media_tooling.sql` adds one nullable column, `system_settings.ffmpeg_bin_directory`,
with a 3–240 character CHECK. `NULL` is the deliberate "not configured" state; existing rows keep
every value and read `NULL` after the upgrade. The column has its own typed complete write
(`setMediaToolingDirectory`) that shares the singleton's revision CAS and first-write rule with the
existing complete write; neither write changes the other's columns. The value is a local, absolute
Windows directory stored as typed after normalization (no UNC, device namespace, URL, relative
path, traversal, control character or reserved name). It is browser-principal configuration only:
never an MCP payload, a prompt, an audit value or part of any digest. The audit records only the
revision and whether a directory is configured or changed.

Readiness and the pair's identity (hashes, versions, build configuration, encoder/filter lists)
are not persisted; they are recomputed by "Kiểm tra" and held in memory per directory. No probe or
media-tool table is added: ffprobe documents use the existing 035 `studio_media_probes`, whose
CHECKs already allowed `evidence_kind = 'ffprobe'` and `durationEvidence = 'probe_verified'`.
An ffprobe document records `containerTimebase` (microseconds) and, per stream, rational FPS,
codec and dimensions/sample rate; an `unsupported` document records `unsupportedReason` and keeps
every timing field `null` (never 0). Registration is idempotent per asset and probe profile: an
existing source keeps its id, a new profile adds only its immutable probe row, and a known profile
writes nothing. Tool failures are never persisted.

### Migration 038 — immutable local render and derived delivery

`038_studio_local_render.sql` adds ten STRICT tables, independent of provider/generation jobs:

| Table | Durable fact and constraints |
| --- | --- |
| `studio_render_specs` | Immutable canonical spec/digest, workspace/owner/project/content and four-part timeline pin FKs. `json_valid` and four output roles. |
| `studio_render_spec_sources` | Immutable row per clip use, exact timeline source/segment revision/digest/source-kind FKs and source snapshot. Repeated uses retain separate clip ids. |
| `studio_transition_verifications` | Reserved verification records: preset/version/parameters, fixture/compiler/config/toolchain digests, results and safe derived preview reference. No registry rows in wave 1. |
| `studio_render_jobs` | UNIQUE `(project_id,spec_digest,purpose)` with purpose `final | preview | part`. Immutable readable export name captured at submit. State `queued | rendering | validating | completed | cancelled | failed`; revision, cancel flag, progress, interruption count, safe error. |
| `studio_render_attempts` | Numbered per-job attempts, lease epoch, private output identity derived from attempt id, nullable promotion manifest JSON, state including `interrupted`, revision and timestamps. |
| `studio_render_leases` | Separate owner/epoch/heartbeat/expiry per job. State does not imply lease ownership. |
| `studio_render_events` | Immutable append-only state/progress/cancel/retry events with JSON payload. |
| `studio_derived_assets` | Immutable managed output metadata, role `muxed | video_only | audio_bed | dialogue_key`, MIME MP4/WAV, digest/length/contained relative location and real ownership FKs. UNIQUE `(render_job_id,output_role)`. |
| `studio_derived_asset_sources` | Immutable per-use lineage. Kind `generated_take | imported_media | derived_asset`, exactly one corresponding generated/imported/derived FK; optional paired segment revision FK and source snapshot. No self-input. |
| `studio_render_exports` | Separate revisioned outbox UNIQUE `(asset_id,destination_revision)`, destination/name/hash/length snapshot, state `pending | copying | exported | failed`. |

Immutable rows reject UPDATE and DELETE. Render attempt transitions use immediate transactions and
lease fencing; the separate export lane claims and records revisioned outbox states. Output role,
explicit render range and globally anchored audio sample endpoints
belong to the spec's canonical bytes/digest. Source/provenance CHECKs in 035 remain unchanged;
derived inputs for a future Film pass use 038 lineage. No migration runner or historical migration
is changed. Only local `final` requests are submitted in wave 1; Film execution remains refused at
the application render service. No generation approvals or provider side effects are attached.

### Migration 039 — Film documents and exact Scene pins

`039_studio_film_documents.sql` adds two STRICT tables without rebuilding or editing 035–038.
`studio_film_revision_refs` has primary key `(timeline_id,timeline_revision,ref_id)`, unique ordinal
per revision, nonnegative ordinal/start frame, no self timeline, and exact composite Scene FK to
`studio_timeline_revisions(assembly_id,assembly_revision,timeline_id,revision)` (035 candidate key).
The reverse Scene-pin index supports lifecycle lookup. Triggers require Film owner, Scene child,
same content/workspace, and equality with the JSON ref's ordinal/id/start/pin. Every row is
immutable and cannot be deleted. Film document discriminators are legal only as `film` on Film
owners; Scene origins cannot insert Film children. Legacy discriminator-free Film JSON is retained.

Completeness of ref rows is an application guarantee: one immediate snapshot transaction writes
revision, refs, Film source snapshots, receipt, history and head. Reads compare complete ordered
rows against JSON and refuse `EDITOR_FILM_INTEGRITY` on omission. SQLite cannot enforce that
post-revision completeness at initial revision INSERT. Interval ordering/non-overlap, profile
equality, limits and the current-head archive guard are application checks, not SQL constraints.

`studio_film_render_spec_parts` has primary key `(film_spec_digest,ordinal)`, nonnegative ordinal,
`ref_id`, role `video_only | audio_bed | dialogue_key`, and two FKs to `studio_render_specs`.
Rows reject UPDATE/DELETE. Gate 4-i creates the table only; 4-ii will populate part associations.
Bootstrap recognizes a ledger through 038 as upgradable; current migration head is 039.
QC/analysis migration reservation is now 040, workflow reservation 041 (D-220).

### Migration 041 — bounded local Studio workflow execution (D-232)

041_studio_workflow_runs.sql adds exactly seven STRICT tables. It references existing 040 QC
reports and M07 Editor proposals/receipts without changing historical migrations or M05 jobs,
approvals, billing, acquisition or quarantine semantics. At 041 integration the shipped migration head was 041; 042 is additive below.

| Table | Durable fact and principal constraints |
| --- | --- |
| studio_workflow_runs | Immutable manifest and bounded execution bundle/digests, scope, globally unique client intention/request digest, runtime profile, business state/cancel flag and fixed run deadline. Same intention replays before queue capacity; changed digest refuses. |
| studio_workflow_items | Frozen owner/source/input pins, bounded ordinal, per-item business outcome, safe reason, revision and timestamps. Composite item/run ownership and scope guards. |
| studio_workflow_steps | Materialized supported node, exact item/run/manifest identity, input/dependency refs, stable operation key, state, bounded attempt count and persisted next-eligible time. Only the two local version-1 kinds. |
| studio_workflow_attempts | Append lineage with ordinal/predecessor, worker and lease epoch, immutable claim deadline, state and write fence. Composite parent FK, same-step retry guard and one-open-attempt index. |
| studio_workflow_leases | Separate renewable owner/epoch/heartbeat/expiry resource per step. Tombstones cannot be deleted; takeover advances epoch and cannot steal an unexpired owner. |
| studio_workflow_checkpoints | Append-only attempt sequence/phase, bounded safe metadata and optional 040 child id. Current claim guard and child ownership checks; the QC attempt and binding are written in the same QC transaction. |
| studio_workflow_outputs | Immutable one-per-step/slot publication: QC report reference, pending Editor proposal + receipt, or a named outcome. Exact variant, composite producing-attempt FK, slot/kind, claim/deadline, QC identity/range and proposal/receipt/body guards. |

Business state never implies lease ownership. Claim/CAS and all mutations use BEGIN IMMEDIATE
with the injected host clock. Heartbeats extend the 30 s lease, never the fixed attempt/run
deadlines. Per-identity QC epochs are independent from step epochs. Cross-process restart waits
for expiry, closes the old fence and applies the same bounded recovery classifier as deadlines.
A completed bound QC report can be adopted without re-probing only after exact receipt/input
validation. Unknown effects, missing/contradictory receipts or exhausted attempts become review;
there is no automatic uncertain retry.

Run/item/step inputs, identities and creation times are immutable. State changes increment revision
and keep updated_at monotonic. Timestamps are normalized UTC; null represents absence. JSON uses
UTF-8 byte limits and explicit required-key checks. Application reads validate snapshot schemas and
digests, including typed output metadata; SQL does not compute SHA-256. Claim/deadline indices and
composite FKs are exercised by the 041 SQLite preflight suite.

One proposal transaction writes M07 proposal/review/receipt/audit and 041 output/checkpoint/settlement.
There is no two-commit proposal/output gap and no generic nested transaction support. Cancellation
retains already committed evidence and pending proposals. A completed run does not apply a proposal
or certify cinematic quality. No media blobs, paths, provider commands or executable selectors are
stored in checkpoints or status outputs. The manifest and bundle are local immutable snapshots,
not transport/MCP payloads.

041 verification and handoff: the 040→041 once/reopen and constraint suites run against real SQLite;
unsandboxed Windows evidence includes all 38 ordinary 041 integration/crash cases and the selected
real ALAC workflow case. The subsequent asset-root lifecycle remediation only awaits shutdown in
its compatibility test; it changes no schema, migration, lease policy or production shutdown order.
See D-232 and the implementation report for exact commits, results and retained limitations.


### Migration 042 — verified Director source per import batch (D-235)

`042_studio_director_sources.sql` adds one STRICT table, `studio_director_sources`, without
rewriting any migration 001–041 or historical product row. The accepted head recorded
here was043 (D-238, accepted 2026-11-05); the current source head is044 (D-250).

| Column | Durable fact / bound |
| --- | --- |
| content_id, script_id | Existing content/script foreign keys; repository preflight checks their ownership pair |
| script_revision | Revision produced by the import (2 through the maximum safe integer); UNIQUE with content_id |
| strategy, scene_order_offset | replace/append; offset 0–100; replace requires 0; append records the pre-import scene count |
| source_digest | Exactly 64 lowercase hexadecimal characters, copied from the unchanged VS-01A audit |
| source_text, byte_length | Exact UTF-8 import text, including fences/BOM/whitespace; 1–262144 bytes; stored length must equal SQL BLOB length |
| created_at | Normalized UTC timestamp of the import |

The verified explicit-shot branch of `importStudioScript` inserts the row in the same existing
transaction as script/scenes/shots, content updates and both import audits. A source-write failure
rolls all of them back. Legacy callers without sourceText and v1/implicit imports do not enter this
branch; refused imports store nothing. The source repository preflights CHECK/UNIQUE/FK ownership
conditions before SQL. SHA-256 integrity is rechecked by the internal application read, not by SQL.

`directorSourceRead(contentId)` reconstructs the latest verified replace and later append batches,
including missing-source batches. All source rows, import audits and authoritative shots are read
on the same store connection in one transaction. Rebuilt sidecars retain preview identities;
shot bindings and current/edited/moved/archived states are separate per-spec metadata. The original
shot revision is 1 (the existing insert invariant). Only current bindings are usable downstream.
Unbound content shots, including archived rows, are listed separately. No sidecar, plan, manifest
or package is persisted, and there is no route or MCP method. See KI-315 for legacy unknown
revision metadata and KI-316 for physically deleted shots.

### Migration 043 — segment-intelligence evaluations and Director brief history

`043_studio_segment_intelligence.sql` adds two STRICT tables without changing 001–042 or their runner:

| Table | Durable fact |
| --- | --- |
| studio_segment_intelligence_evaluations | Owner/clientRequestId uniqueness; exact content, shot, assembly/timeline/clip/segment revision pins; QC-bound request digest; original decision and editorial-plan snapshots; proposal and brief references/digests; explicit storage projections and creation time |
| studio_director_repair_briefs | Owner/intent/idempotency-key uniqueness; producing evaluation; original M09D brief JSON/digest; projected route, regeneration flag, attempt ordinal, limit and escalation reasons |

Both owner FKs reference `studio_edit_owners(id)`, the actual 035 identity table (PO-authorized
correction to the prompt's nonexistent studio_asset_owners). Four indexes support owner/intent
chronology and latest-by-timeline reads. The evaluation's editorial_plan_json is a versioned storage
envelope containing the unchanged domain plan, comparison, original brief and evaluation metadata
(shot-input/QC-evidence digests, corrupt-bundle count and brief limit). decision_json is the original
validated domain decision; editorial_plan_digest is the embedded domain plan digest.

SqliteStore owns one BEGIN IMMEDIATE on its existing connection. Inside it, I5 rechecks live pins,
loads published valid/completed Pass 0 bundles without cache mutation, binds replay to their canonical
snapshot, loads committed brief history, computes the plan, verifies or inserts the pending proposal,
and stores evaluation/brief rows. Both fault seams run before that transaction commits. No nested
transaction or alternate timeline writer exists. Reads use the same connection in a transaction and
change no table, including cache state and audit.

Existing proposal rows require exact canonical body/digest, producer, all target/profile pins and
null workflow IDs. Timestamp-bearing output is recomputed at the original proposal time for reuse.
The review state remains authoritative; pending becomes stale when target pins move. Original M09D
none/already_selected and lowercase brief routes remain intact in JSON; only storage/UI metadata
projects already_satisfied and uppercase routes. A replayed brief from an earlier target remains
historical and is not inserted into a domain plan for a different decision.

The cap counts committed Director regeneration briefs, never provider generations. Only a non-null
M09D generation brief consumes a slot. Cross-connection requests observe committed history under
BEGIN IMMEDIATE; the third distinct failed state escalates ATTEMPTS_EXHAUSTED after two briefs.
Brief replay inserts no duplicate row. The inherited domain history bound is 64; excess history
fails closed with SEGMENT_INTELLIGENCE_HISTORY_LIMIT. No provider action follows any brief.

### Migration 044 — immutable optional video mode (D-250)

`044_generation_video_mode.sql` adds exactly one nullable TEXT column,
`generation_intents.video_mode`. Its CHECK accepts NULL, or Frames/Ingredients
only on a video row. No backfill or old migration changes. NULL preserves the
historical implicit Ingredients route; the reader omits the property, retaining
the previous canonical intent JSON and digest. Explicit modes are included in
the canonical digest and written in the same existing intent/job transaction.
Append-only triggers and all prior media-shape constraints are unchanged.

Draft configuration, approval summary and provider execution already have JSON
envelopes, so they require no additional columns. Ownership registers044 to
WS-OMNI-1.2; bootstrap lists its exact name. Unregistered045 remains a refusal.
Temporary-DB tests cover043->044 once/reopen, unchanged old rows/digests and CHECK
negative/positive controls. Real-DB application is separately gated by PO backup
confirmation, Studio OFF and supervised §7 OK; no agent DB copy or manual SQL.

## Optional AI prompt provenance (WS-M09C-AI follow-up, 2026-11-15)

No table or migration is added. Existing generation draft configuration JSON may carry
`promptSource` (AI job ID, assisted-package digest and selection time). The AI job JSON retains
the request, normalized shot context, instruction version, supplier identity/output and staged
skill hashes. For a Studio enqueue whose submitted prompt equals the saved override, the same
transaction copies `promptSource` into the new job’s existing `prepared` checkpoint data JSON.
It is descriptive lineage, never an approval or input to provider billing; legacy rows omit it.
Replacing the draft leaves that job’s source intact.

## Migration 048 — completed-result download recovery (P-10)

The `provider_candidates_resolved` view overlays an original uncertain candidate only when its same-job, same-execution ordinal has an acquired original result marked `resultRecovery` in asset metadata. Raw candidate observations remain append-only. Editor generated-source and take-choice eligibility use this view; recovery stores the managed asset, artifact link, provider result and export request in the original job transaction, resolves its existing request/execution state, and leaves credit amounts unchanged. No new generation job, approval or credit reservation is created. Migration 047→048 preserves existing rows and runs once.

## Migration 049 — Production Runs (Level 1.5 C0)

C0's [migration candidate](../packages/persistence/migrations/pending/049_production_runs.sql)
is verified through the normal migration runner on temporary databases. Studio's startup
migration list ends at 048. Moving the candidate into that list and applying it to a real DB
requires PO authorization and the established backup procedure (D-269).

| STRICT table | Records |
| --- | --- |
| `production_runs` | Content, preset, budget ceiling, approval validity, evaluation mode, state and revision |
| `production_briefs` | Brief revisions, selected supplier job ID and digest, imported script revision |
| `production_items` | Shot references, state, and current script, Shot, prompt-draft and take pins |
| `production_jobs` | Pinned prompt-draft revision, immutable configuration and digest, estimate, approval/Prepare/live-execution/exposure references, and retake lineage |
| `production_decisions` | Append-only reason and actor for a run or item decision |
| `production_credit_evidence` | Append-only audit evidence by job |
| `production_events` | Append-only scoped transitions and outbound manifests |

The production ledger keeps references to the engines' prompts, takes, verdicts and Film. The
existing `live_credit_exposures` table owns budget holds. The run's headroom counts concurrent
reservations and cumulative attributable or uncertain spend.

049 adds the three AI step kinds `ai_qc_quick`, `ai_qc_deep` and `ai_cut_proposal` and adds
`ai_qc` and `ai_cut` to the result-kind checks. Both AI result types use a digest and require the
technical QC attempt, editor proposal and receipt columns to be null. The rebuild stages rows
in temporary tables, drops dependent tables in foreign-key order, then restores the rows and 041
schema objects. The PO approved two additional branches in `studio_workflow_output_slot` to
bind AI QC to analysis slots and AI Cut to proposal slots. Each step and slot still has at most
one output. The existing bounded technical QC workflow still owns its attempts, leases and
checkpoints.
