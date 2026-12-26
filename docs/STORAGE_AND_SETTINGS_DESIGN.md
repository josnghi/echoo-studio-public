# Storage and settings design

**Status: APPROVED — 2026-09-22 (Product Owner); amended 2026-09-23 by PROJECT-STORAGE-01A**

## 1. Summary

Echoo needs four deliberately separate configuration layers:

| Layer | Owns | Does not own |
| --- | --- | --- |
| Bootstrap | `EchooDataRoot`, the private runtime root, process bindings, and startup validation before SQLite opens | User preferences, project delivery folders, provider credentials |
| System settings | Durable non-secret preferences and runtime policy shared by UI and workers | Bootstrap paths, project-specific paths, secret values |
| Project settings | A project's concrete `mediaOutputFolder` and its export policy | Managed-asset identity, global defaults, credentials |
| Secrets | Future provider credential values behind an OS-backed secret-store port | JSON/SQLite settings, discovery, evidence, logs, MCP results |

The development `EchooDataRoot` should move from `%LOCALAPPDATA%\EchooStudio` to
`<repository>\.echoo-data`. The current internal names — `echoo-studio.sqlite`, `m01-assets`, and
`diagnostics` — should stay unchanged in the first move. `m01-assets` is already a durable
compatibility surface (`apps/control-plane/src/runtime.ts`, `DEFAULT_ASSET_DIRECTORY`), and retaining
the layout keeps an existing absolute `ECHOO_STATE_ROOT` override working without a second data
rewrite.

The discovery record is different. It is small, secret-bearing runtime IPC material and should move
to a private, user-scoped runtime root outside the repository. Provider credentials are a third
problem and should not be implemented by either storage task.

Project output is a derivative delivery copy. The managed asset remains authoritative. Export has
its own durable state, never controls job success, and never overwrites an existing file silently.

### Source-audit boundary

The inventory used these searches over `apps/` and `packages/`, followed by symbol-level reads of
each match:

- Node filesystem imports: `node:fs`, `node:fs/promises`, and `node:os`.
- Explicit writes: `writeFile`, `writeFileSync`, `appendFile`, `mkdir`, `mkdirSync`, `rename`,
  `copyFile`, `createWriteStream`, `mkdtemp`, `unlink`, and synchronous variants.
- Implicit/owned writes: `new DatabaseSync`, `download.createReadStream`, `saveAs`, `outDir`,
  `stateRoot`, `assetRoot`, `webRoot`, `evidence`, `cache`, `log`, `temporary`, and `download`.
- Bootstrap and tests: `ECHOO_*`, `tmpdir`, `mkdtemp`, and `ECHOO_TEST_STATE_ROOT` across
  `apps/`, `packages/`, and `tests/`.

No discovery-file content, database row, or media file was opened. The only inspection of the
Product Owner's current state root was an aggregate byte total for each top-level directory and an
aggregate for root-level files. Nothing below `runtime/` was listed.

### Current root measurement

Measured at `%LOCALAPPDATA%\EchooStudio` on 2026-09-22:

| Top-level entry | Bytes | Approximate size |
| --- | ---: | ---: |
| `diagnostics` | 43,150,792 | 41.15 MiB |
| `m01-assets` | 186,382,517 | 177.75 MiB |
| `runtime` | 260 | 260 B |
| Root-level files, aggregated | 46,110,312 | 43.97 MiB |

The measured total is about 262.87 MiB. Root-level filenames were not printed; source establishes
that the durable database is `echoo-studio.sqlite` with SQLite-managed WAL/SHM siblings.

## 2. Filesystem inventory

`Heavy` means it can grow materially with normal use. `Secret-bearing` is narrower than private:
the database and media are private Product Owner material, but contracts prohibit provider secrets
from being stored in them.

| Current path expression | Resolver / process | Access and source evidence | Heavy | Mutable | Secret-bearing |
| --- | --- | --- | ---: | ---: | ---: |
| `%LOCALAPPDATA%\EchooStudio` unless `ECHOO_STATE_ROOT` is present | Control plane: `defaultStateRoot` and `main` in `apps/control-plane/src/runtime.ts` and `apps/control-plane/src/main.ts`; MCP: `defaultServiceStateRoot` and `main` in `packages/loopback-transport/src/service-client/index.ts` and `apps/mcp-server/src/main.ts` | Current shared state-root bootstrap; `path.resolve` makes a relative environment override depend on each process's working directory today | Yes | Yes | Mixed |
| `<stateRoot>\echoo-studio.sqlite`, plus SQLite-owned `-wal` and `-shm` siblings | Control plane only: `createRuntime`; `SqliteStore.constructor` in `packages/persistence/src/index.ts` | SQLite opens and mutates durable domain state; migration SQL is read from the module-relative migrations directory | Yes | Yes | No by contract; private prompts, metadata, references, and audit state are present |
| `<assetRoot>`; default `<stateRoot>\m01-assets` | Control plane and in-process workers: `createRuntime`; `ManagedAssetStore.initialize` | Root creation and contained reads/writes | Yes | Yes | No credentials; private media |
| `<assetRoot>\<sha-prefix>\<asset-id>.json` | Fake worker through `ManagedAssetStore.putSyntheticJson` | Synthetic managed output | Low | Append-only | No |
| `<assetRoot>\media\<sha-prefix>\<sha256>.<allowlisted-extension>` | Browser/live worker through `ManagedAssetStore.putMediaBytes` | Validated provider output; exclusive content-addressed write | Yes | Append-only | No credentials; private media |
| `<assetRoot>\references\<sha-prefix>\<sha256>` | Application through `ManagedAssetStore.putReferenceBytes` / `readReferenceBytes` | User reference bytes; exclusive content-addressed write | Yes | Append-only | No credentials; private media |
| `<assetRoot>\external\<sha-prefix>\<sha256>.<allowlisted-extension>` | Application through `ManagedAssetStore.putExternalMediaBytes` | Validated external image/video import | Yes | Append-only | No credentials; private media |
| `<stateRoot>\diagnostics\surface-evidence\<bounded-name>.json` | Browser worker: `SurfaceEvidenceStore.constructor`, `record`, `recordSettingsSkip`, `recordComposerArmSkip`, and `writeDocument` in `apps/browser-worker/src/surface-evidence.ts` | Bounded, sanitized observation-only evidence; directory created lazily; exclusive writes | Yes | Append-only | No by schema; still private diagnostic material |
| `<stateRoot>\diagnostics\m04-finalization-zero-cost-smoke\<configuration>\*.json` | Browser worker diagnostic: `ZeroCostSmokeJournal` in `apps/browser-worker/src/zero-cost-smoke-journal.ts` | Prepared/click/lifecycle/outcome checkpoint journal; exclusive writes and reads of its own records | Yes | Append-only | No by schema; private provider metadata |
| `<stateRoot>\runtime\control-plane.discovery.json` and `.tmp-<uuid>` | Control plane writes/renames/removes in `startLoopbackServer`; MCP reads through `LoopbackServiceClient.discovery` | Per-runtime bind identity and bearer `serviceToken`; atomic temporary write then rename | No | Replaced every run | **Yes** — local IPC bearer token |
| Persistence migrations under the source/build package, resolved from `__dirname` | Control plane: `SqliteStore.discoverMigrations` | Read-only SQL and content hashes; test injection may select another directory | No | No at runtime | No |
| `ECHOO_WEB_ROOT` or current `<cwd>\dist-web` | Control plane: `startStudio`; loopback server static-file handler | Read-only canonical web build. This cwd-derived default is not state and is outside `EchooDataRoot` | No | No at runtime | No |
| `<repo>\dist` and `<repo>\dist-web` | TypeScript/Vite build processes: `tsconfig.build.json`; `apps/studio-web/vite.config.ts` | Build output; Vite empties and rewrites `dist-web`; its boundary plugin reads emitted JavaScript | Moderate | Yes during build | No |
| Browser/Playwright-owned download temporary storage, path opaque to Echoo | Attached Chrome plus browser worker: `downloadBytes` in `apps/browser-worker/src/attached-chrome-session.ts` | `Download.createReadStream()` is consumed into memory; Echoo never accepts or resolves a provider filename and creates no pre-ingest product file | Potentially | Ephemeral | No credentials; private media may pass through it |
| Playwright's ephemeral browser profile/cache under the OS/browser temporary area | Offline browser worker: `PlaywrightBrowserSession.run` in `apps/browser-worker/src/playwright-session.ts` | `chromium.launch()` plus `browser.newContext()` with no persistent profile; closed in `finally`; location is owned by Playwright, not configured by Echoo | Potentially | Ephemeral | No for the offline fixture |
| Operator Chrome profile and cache | Operator Chrome; Echoo only uses `chromium.connectOverCDP` in `AttachedChromeSession` | External resource. Echoo opens one owned tab and does not enumerate, copy, or migrate the profile | External | External | Potentially, but out of bounds and never read by Echoo |
| User/browser-selected download destination for `echoo-plan-v1.template.json` and `echoo-script-v1.template.json` | Browser: `downloadTextDocument` in `apps/studio-web/src/M06Studio.tsx` | Browser download manager resolves the destination. The current Results media download button is disabled, so there is no product media-download path yet | No | User-controlled | No |
| `%TEMP%\echoo-*` test directories | Unit/integration/e2e/smoke processes through `mkdtempSync(path.join(tmpdir(), ...))`; shared helpers in `tests/helpers/runtime.ts` and `tests/helpers/studio.ts` | Disposable databases, assets, diagnostics, discovery fixtures, schema fixtures, and browser artifacts; removed by tests | Potentially | Yes | Synthetic discovery tokens can exist |
| Explicit `ECHOO_TEST_STATE_ROOT` | Standalone test worker: `apps/worker/src/main.ts` | Required test-only runtime root; production refuses to use the standalone worker without it | Potentially | Yes | May contain a synthetic discovery token if a full runtime uses it |
| Process stdout/stderr | Control plane, MCP, and presence console | Console sink chosen by the process host. Source defines no Echoo log file or log directory | Host-dependent | Yes | Presence codes reach the operator console by design; Echoo must never persist them |

There is no application-owned cache directory, general temporary-media directory, file log, or
`copyFile`/`createWriteStream` product path in current source. The proposed design must not invent a
cache migration for a cache that does not exist. Future application-owned cache/temp paths belong
under `EchooDataRoot`; opaque browser-owned temporary storage remains outside it and is never treated
as durable state.

## 3. Four layers

### 3.1 Bootstrap configuration

Bootstrap is resolved before SQLite opens. It owns:

- `EchooDataRoot`;
- the separate private runtime root used for discovery;
- `ECHOO_STATE_ROOT` precedence;
- development repository-root discovery;
- root-layout validation, writability checks, and legacy-data conflict detection;
- operator process bindings such as the loopback port, web build root, Chrome debug port, and live
  capability switches.

Bootstrap values are not ordinary settings because ordinary settings require the database whose
location bootstrap is choosing.

### 3.2 System settings

**SYSTEM-SETTINGS-01 amendment.** Locale and theme are browser-shell preferences, not durable
server settings: the toolbar stores them per browser and never sends them to the control plane.
The durable system-settings singleton therefore contains only global non-secret policy such as
provider-library reconnaissance and the optional default media-output parent. This amendment is
recorded in D-178 and D-179 and applies to section 4.E below.

System settings are non-secret, global, typed, revisioned, validated, and audited. The first shared
settings are:

- provider-library reconnaissance: boolean, default `false`;
- an optional default media-output parent folder used only to prefill a new project's concrete
  folder.

The current presence policy remains a system setting but retains its stronger storage, route,
session, revision, and audit rules.

### 3.3 Project settings

`mediaOutputFolder` is project metadata. A project stores one concrete, normalized absolute folder
and an `autoExportGeneratedMedia` flag. A system default may suggest the value during project
creation, but it never becomes a late-bound destination: once saved, the project value is the
authority for future export records.

The managed asset store remains global and authoritative. The project folder is not an import root,
asset root, backup, or source of lineage.

### 3.4 Secrets

Provider credentials are future secret-store values. SQLite stores only an opaque secret reference
and safe metadata. Secret values never appear in settings JSON, SQLite content columns, discovery,
diagnostic evidence, events, audits, logs, UI read responses, or MCP responses.

The runtime `serviceToken` is threat-modelled separately in decision C. It is an ephemeral local IPC
credential, not a provider credential and not a reusable user secret.

## 4. Decisions A–G

### A. Bootstrap — `EchooDataRoot`

**Decision.** One shared bootstrap resolver is used by the control plane and MCP server.

Precedence is:

1. `ECHOO_STATE_ROOT`, if supplied;
2. in development, `<repository>\.echoo-data`;
3. packaged default: deferred to a packaging decision.

The repository is located from the executing module's path by walking to the `echoo-studio` package
marker. It is never inferred from `cwd`. This works for source execution and compiled `dist/`
execution, and it gives the ChatGPT Desktop-launched MCP process the same answer even when its
working directory is unrelated. An absolute `ECHOO_STATE_ROOT` keeps its existing meaning. A
relative override is resolved against the detected repository root, not each process's `cwd`, so it
cannot select two roots accidentally.

The first implementation keeps `echoo-studio.sqlite`, `m01-assets`, and `diagnostics` directly under
the root. The alternative tidy rename to `database/`, `managed-assets/`, and `evidence/` is rejected
for this move because it adds a second compatibility migration with no product benefit. The current
asset directory name is explicitly documented as durable, and an override pointing at an existing
root must remain usable.

A small secret-free layout marker identifies an initialized Echoo root and its layout version. Root
handling is fail-closed:

- Missing repository default plus no legacy data: create the root and marker, then verify write,
  atomic rename, and cleanup before SQLite opens.
- Missing repository default plus recognized legacy data: refuse normal startup and direct the
  operator to the one-shot migration.
- Existing empty root: initialize it after the same writability probe.
- Existing marked root: require the supported product/layout marker. When recognized legacy data
  also remains, startup additionally requires a verified migration-completion record for that exact
  canonical legacy path and an unchanged legacy DB-file fingerprint; otherwise it refuses.
- Existing unmarked root selected by an explicit override: accept only the exact recognized current
  Echoo layout after database/schema validation, then add the marker. This preserves existing
  `ECHOO_STATE_ROOT` use.
- Existing non-empty unknown root, unsupported marker, symlink/reparse escape, or unwritable root:
  refuse before bind, SQLite, workers, or discovery and report the normalized expected path.
- MCP never creates or adopts a data root. It resolves the same development identity, reads the
  private discovery root from decision C, and reports control-plane unavailable when discovery is
  absent or mismatched.

Packaged behavior is explicitly deferred. `ECHOO_STATE_ROOT` remains highest precedence; no packaged
default may derive from `cwd` or assume the install directory is writable.

**Accepted development trade-off.** `.gitignore` prevents accidental Git inclusion; it is not an
access boundary. Coding agents and any same-user process working in the repository can read
`.echoo-data`. The database and media may contain prompts, references, and private material. The
Product Owner's instruction accepts that limitation for the repo-local development root, with
provider credentials and discovery kept elsewhere, no automatic attachment of `.echoo-data`, and a
future packaging default outside source.

**Alternatives rejected.** Keeping `%LOCALAPPDATA%\EchooStudio` for heavy state repeats the system-disk
failure. Deriving from `cwd` diverges for ChatGPT Desktop MCP. Moving the database but leaving assets
or diagnostics in AppData does not solve the storage problem. Reorganizing every internal directory
during the root move increases migration risk without changing behavior.

### B. Migration from `%LOCALAPPDATA%\EchooStudio`

**Decision.** Migration is an explicit, one-shot operator command. It is not a guarded first-start
mutation. Normal startup detects the conflict and explains the command, but never copies data.

The command requires Echoo to be stopped and refuses if it can handshake with a live runtime, cannot
obtain the required SQLite exclusivity, or sees either source change during verification. It creates
no merge and deletes nothing.

| Data class | Current source | Migration action | Reason |
| --- | --- | --- | --- |
| Durable authoritative state | `echoo-studio.sqlite` plus logical committed WAL state | **Copy** raw main DB and WAL bytes only into command-owned sibling staging, never copy SHM, then open only the staged copy read-only and promote a verified SQLite backup into the destination | The source remains filesystem-read-only; SQLite rebuilds the WAL index on staging and the destination receives a self-contained verified database |
| Managed assets | `m01-assets/**` | **Copy** with exclusive destination creation, preserve every internal relative path, and compare SHA-256 plus byte length for every file | Database rows refer to paths relative to this durable compatibility root |
| Diagnostics/evidence | `diagnostics/**` | **Leave behind by default; optional verified copy only when the operator explicitly asks** | Evidence is not domain state and has no execution-decision port. The untouched old root preserves it without forcing another 41 MiB copy |
| Ephemeral runtime discovery | `runtime/control-plane.discovery.json` and atomic temp sibling | **Regenerate; never carry over** | The token and runtime identity are per-process and invalid after shutdown; decision C changes its root |
| Application cache/temp | None currently | **Regenerate/leave behind** if later versions add it | Cache is non-authoritative; no current cache is invented for this migration |
| Browser/Playwright temp/profile | Browser or OS-owned locations | **Leave behind / browser cleans up** | Echoo does not own these roots and must not enumerate or migrate them |

The migration creates a unique sibling staging directory, probes SQLite exclusivity before and after
copying, snapshots the source including mtimes, and requires the source to remain unchanged. It
copies only the main DB and WAL into staging; SHM is never copied and no SQLite handle opens a
legacy path. A helper opens only the staged copy read-only, writes a backup into staging, and
verification compares integrity, ordered migration identity, the canonical `sqlite_schema` digest,
per-table counts and logical digests. An exact whole-file hash is not the primary DB comparison
because a valid SQLite backup may have a different page layout. Managed assets use exact file hashes.
Only after every verification passes, the command atomically writes a migration-completion record
into staging and renames it to the destination: canonical legacy source path, completion time,
verified DB logical digest, asset count/byte/hash summary, and the size/mtime fingerprint (including
absence) of the legacy main DB, WAL, and SHM files. Any failure keeps disposable staging named in
the refusal and leaves the final destination absent.

If both source and destination contain any recognized Echoo data before a verified completion,
migration and normal startup both refuse. They never select one by freshness, timestamp, size, or
migration version. After a successful migration, normal startup may coexist with the untouched old
root only when the destination marker's completion record names that exact canonical legacy path
and its DB/WAL/SHM size/mtime fingerprint still matches. Startup then prints one removal reminder
and otherwise does not read, write, or lock legacy content. A missing record, a different source, or
a changed fingerprint refuses; no merge or freshness choice is attempted. An explicit
`ECHOO_STATE_ROOT` still selects exactly the configured root. If the destination contains a partial
failed migration, the command reports it and requires the operator to choose a new empty destination
or remove the partial destination manually; it never resumes a merge.

The old root remains byte-for-byte untouched until the Product Owner removes it manually after live
acceptance. The migration tool prints aggregate counts/digests and paths, never database rows, media,
tokens, or discovery content.

**Alternatives rejected.** Whole-directory copy carries a dead service token and cache/temp. Copying
the three SQLite files independently risks an inconsistent WAL snapshot. Automatic first-start
migration can surprise the operator, consumes disk without a review point, and makes a partial copy
part of startup. Merge semantics cannot preserve one authoritative history safely.

### C. Service token and discovery (KI-132)

**Threat model.** The `serviceToken` is random per runtime, authenticates the MCP service principal
to loopback, and expires operationally when that control plane stops. Disclosure does not reveal a
provider credential, but while the runtime is alive it lets a same-user reader call every operation
available to that service principal. It still cannot use the human-decision or live route, approve a
generation, open a presence session, or mutate the presence policy. The risk is local IPC authority
and unintended data access, not provider-account takeover.

**Decision.** Move discovery to a small private `EchooRuntimeRoot` outside the repository, defaulting
to `%LOCALAPPDATA%\EchooStudioRuntime\<repository-identity>`. The repository identity is a stable
digest of the same canonical module-derived repository root used by decision A. The control plane
creates the directory with an ACL limited to the current user and required Windows system account,
verifies the ACL, atomically writes discovery, and removes only its own record. Failure to establish
or verify protection is a startup refusal.

The control plane and MCP use the same resolver. Tests inject a runtime root explicitly. ChatGPT
Desktop's working directory is irrelevant. The discovery schema and handshake checks remain closed;
only the root changes. The current `.claude` read deny remains defense in depth, not the protection
mechanism.

This materially reduces accidental repository-agent reads and keeps secret-bearing runtime state out
of `.echoo-data`. It does **not** protect against malware, an administrator, or an intentionally
same-user process: those actors can act as the user and may be able to read or change the files. That
residual risk remains documented under KI-132.

**Option evaluated: keep discovery beside `EchooDataRoot`.** Adding an ACL to a file inside the
repository is fragile because coding agents run as the same user; splitting public discovery and the
token into two files in the same tree only changes which file is read. Encrypting the token with
DPAPI would reduce accidental plaintext disclosure, but every legitimate MCP process must decrypt it
as the same user, so it does not defeat an intentional same-user process and adds a new bootstrap
failure surface. This option is rejected for the first implementation.

**Option evaluated: private runtime root.** It separates heavy/private product data from ephemeral
IPC authority, is dependency-free when implemented with Windows ACL facilities, preserves the
per-runtime token and handshake model, and is therefore recommended.

### D. Future provider secret store

**Decision.** `SYSTEM-SETTINGS-01` reserves a Secrets category in the UI and contracts but implements
no secret value storage, secret entry form, or provider credential. The placeholder states that
credentials are not configured through ordinary settings. A real secret store requires its own
Product Owner-approved task and threat model.

The future boundary is a narrow `SecretStore` port: set/replace/delete and resolve-by-opaque-reference
for authorized control-plane/worker code, with no read-back method for UI or MCP. SQLite may hold the
opaque reference, provider/account label, created/updated metadata, and status; never the value.

Dependency-free Windows options considered:

- DPAPI through a carefully isolated OS facility can encrypt a blob for the current user. It avoids
  plaintext at rest but needs a safe bridge that never places the secret in command-line arguments,
  stdout, logs, or temporary files; it is Windows/user bound and complicates backup and recovery.
- Windows Credential Manager can store generic credentials, but Node has no suitable built-in
  retrieval API. Shell tools are incomplete for secure round-trip application use.
- A user-only ACL around an encrypted local blob is useful defense in depth, not a vault by itself.

A maintained native Windows Credential Manager/DPAPI binding may be the best future implementation,
but selecting or adding it **requires separate Product Owner approval** under Engineering Standards
section 10. Electron `safeStorage` is not available before packaging, and a remote vault would add
network identity and a larger threat surface.

**Alternatives rejected now.** Plain JSON, environment persistence, SQLite values, the discovery
file, browser storage, and reversible application-managed encryption all violate the secret boundary.
Implementing a vault during settings work would add an unapproved dependency and conflate preferences
with credentials.

### E. System settings

**SYSTEM-SETTINGS-01 amendment.** This section's original locale-persistence proposal is amended
by D-179: locale and theme are browser-shell preferences. The durable row below carries only the
typed global policy that the control plane and future worker policy port need; the local toolbar
owns locale/theme fallback and does not call a server settings mutation.

#### Existing presence mechanism audit

| Layer | Existing mechanism and evidence |
| --- | --- |
| Schema | Migration `024_presence_sessions_and_policy.sql` defines singleton `presence_policy` with `presence_required`, TTL, revision, timestamps, constraints, and safe absent-row default semantics documented in source |
| Store | `SqliteStore.getPresencePolicy` returns ON/eight hours/revision 1 when no row exists; `setPresencePolicy` enforces expected revision, writes in one transaction, increments revision, and emits `presence_policy_set` |
| Application | `HumanDecisionApplication.presenceState` is the read; `presencePolicySet` requires the current runtime's open session in both directions and maps revision conflict explicitly |
| Transport | `presenceState`, session open/end, and policy set exist only on the human-decision route in `packages/loopback-transport/src/server/index.ts`; bearer/service principal is refused before body parsing |
| UI | `PresenceSetting` in `apps/studio-web/src/StudioViews.tsx` renders under Hệ thống, carries expected revision, disables save without a session, and treats the UI guard as presentation only |
| MCP boundary | D-130 and the closed decision-operation set make the presence switch unreadable and unwriteable through MCP; the MCP surface stays 11 tools at `contractVersion` 1 |

**Decision.** Use the sibling-store option, coordinated by one system-settings domain/application
service. Do not rewrite `presence_policy` into a generic row.

Migration `031` should add a typed singleton `system_settings` row for provider-library
reconnaissance and — if approved — default media-output parent. It carries
revision from its first migration, timestamps, closed constraints, and no generic key/value JSON.
An absent row has one documented reader default: reconnaissance OFF, no default output parent,
revision 1; first write produces revision 2, mirroring the proven presence pattern. Locale and theme
have their own browser-storage defaults.

The single system-settings service is the authoritative policy source. It composes the new typed row
with the existing presence-policy reader. Presence writes continue through
`HumanDecisionApplication` and its current route/session gate, but call the same settings domain
boundary; ordinary non-secret settings use a control-plane application operation with optimistic
revision. This is one settings system with two typed persistence records for different security
classes, not two unrelated preference frameworks.

UI and workers receive values through that application boundary. Workers receive a read-only policy
port, not `SqliteStore`, environment guesses, or `GenerationIntent`. The MCP adapter gains no tool
and no settings mutation. No existing MCP response is widened with paths or settings.

New-setting validation is closed and complete-replacement: reconnaissance is a boolean; an approved
default-output parent is either a normalized absolute Windows path or absent.
Each update requires expected revision and records one audit event with entity identity, new
revision, and changed-field count only. The existing `presence_policy_set` event, revision, and
safety checks stay unchanged.

The current locale and theme are browser-shell state (`apps/studio-web/src/locale.ts` and the
toolbar in `apps/studio-web/src/App.tsx`). Failure to read browser storage keeps the safe/default
VI/System shell and does not silently overwrite durable state. They are not worker policy inputs.

Provider-library reconnaissance is read once per live execution immediately before the current
inventory decision. OFF skips `providerAssetInventory` but still invokes `onSurfaceReady([])`,
preserving lease heartbeat, progress 25, checkpoint, and cancellation. ON runs the existing scan and
passes its result to the same callback. The setting and revision may be recorded in safe internal
diagnostic metadata, but neither enters `GenerationIntent`, the approval digest, or a provider
request.

All current `ECHOO_LIVE_*` switches remain operator/process bootstrap controls:

| Environment switch | Decision |
| --- | --- |
| `ECHOO_LIVE_ENABLED` | Remains explicit process capability/billable-policy opt-in; never a setting |
| `ECHOO_LIVE_COMPOSE_URL` | Remains a provider resource binding |
| `ECHOO_CHROME_DEBUG_PORT` | Remains an operator-owned browser binding |
| `ECHOO_LIVE_CAPTURE_SETTINGS` | Remains a diagnostic process switch |
| `ECHOO_LIVE_ARM_COMPOSER` | Remains a diagnostic process switch |
| `ECHOO_LIVE_ZERO_COST_SMOKE` | Remains an explicit diagnostic harness opt-in |

None becomes a system setting. Provider-library reconnaissance is a new persisted system setting,
not an `ECHOO_LIVE_*` environment decision. If a temporary environment override is retained for
diagnosis, it may only force OFF and must be reported as an operator override; it cannot become a
second source of truth or silently force ON.

**Alternative rejected: merge presence into one generic settings table.** It would require moving a
proven safety gate, absent-row safe default, decision route, revision, and audit behavior for no user
benefit. **Alternative rejected: unrelated locale/recon preferences.** Browser local storage or an
independent JSON file gives UI and workers different policy sources and bypasses revision/audit.

### F. Project setting — `mediaOutputFolder`

**Decision.** Add typed per-project storage metadata, preferably a sibling
`studio_project_storage` record keyed by `project_id`, rather than overloading the existing
unrevisioned `studio_project_metadata` row. It holds a concrete normalized absolute
`mediaOutputFolder`, `autoExportGeneratedMedia`, revision, and timestamps. Paths are never emitted in
audit or MCP responses.

The system default, if approved, only prefills `<default parent>\<safe Project Name>` during project
creation or when an existing project first opens storage settings. Saving resolves and persists the
concrete folder on the project. Changing the global default never retargets an existing project.
With no saved project folder, generation and managed capture continue and export state is
`not_configured`; Echoo does not invent an internal delivery folder.

#### Export trigger and state

After bytes pass MIME/signature and intent validation, the managed file is committed, and the
asset/provider-result ownership is durably registered, the same durable capture transaction creates
one pending export record for each eligible candidate. A recovery reconciliation also finds any
eligible asset that predates or escaped record creation, so a crash between file and database facts
cannot lose export intent.

Actual copying is a separate supervised local action. Job terminal classification does not wait for
it. An export failure, unavailable drive, collision, permission refusal, or restart never turns a
successful generation into a failed/uncertain job and never changes provider, approval, presence,
billing, idempotency, acquisition, or quarantine semantics.

Each export record includes project, job, asset, scene order, derived scene-local generation
ordinal, optional shot ordinal, candidate ordinal, media type, **destination revision** (separate from
the optimistic settings revision), destination snapshot, relative filename, expected SHA-256/byte
length, status, safe error code, attempt count, and timestamps. Migration 030 initializes each
destination revision from the existing settings revision. The absolute destination is private
database state and never leaves the browser UI route. One immutable record exists per candidate and
destination revision; it is not a field on the job.

States are `pending`, `exporting`, `exported`, and `failed`. Recovery behavior is idempotent:

- Persist the record before copying.
- Build the name only from typed Echoo facts and an allowlisted extension; never from a provider
  filename, label, URL, or prompt.
- Create the destination file exclusively. If a matching file already exists with the expected hash
  and length, mark the record exported without rewriting it.
- If the process crashed after file creation but before the DB update, recovery hashes the file and
  settles the record as exported when it matches.
- If an existing file differs, allocate a deterministic `-conflictNN` suffix under an exclusive
  create. Never truncate or replace it.
- A partial/mismatched file is evidence of an interrupted or external write; preserve it, choose a
  new collision-safe name, and record the chosen path.

Only usable, non-quarantined original media candidates are eligible. Derived previews, synthetic
JSON, invalidated acquisitions, evidence, and references are not exports.

#### Filename and path rules

The scene form is:

`sceneNN-{frame|video}_GGG[-shotSS]-candidateCC.<ext>`

`NN` is zero-padded scene order, `GGG` is the existing scene-local generation ordinal from D-156,
`SS` is an optional reserved shot segment for M06-2, and `CC` is the provider candidate ordinal.
There is no job id. Example names are `scene01-frame_003-candidate01.png` and
`scene01-video_018-shot02-candidate01.mp4`. The shot segment is omitted until a durable shot exists;
existing files are never renamed when shots arrive.

For current non-scene targets, the first implementation uses an equally typed target-local prefix
(`character-look` or `library`) and target-local ordinal; it never fabricates `scene00`. This keeps
all generated media eligible without weakening the required scene naming rule.

Every numeric part is a positive safe integer and uses minimum padding (`sceneNN`, `GGG`, `shotSS`,
and `candidateCC`); values such as scene 100 and generation 1000 are valid. Extensions come from
validated MIME/signature.
Project-name prefill removes trailing dots/spaces, separators, traversal segments, control
characters, and Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`,
`LPT1`–`LPT9`). The saved folder is canonicalized as a drive-letter absolute path; file construction
verifies containment after resolution and rejects reparse/symlink escape. UNC and device/long-path
namespaces are refused. Mapped drive letters remain allowed as a known low-priority limitation;
availability is checked at export/open time.

Changing a project folder affects future export records only. Existing exported files stay where
they are. The destination revision increments only when the normalized folder changes; toggling
auto-export or re-saving the same folder does not. Existing pending/failed records remain bound to
their destination snapshot. Retry of an old-revision failure evaluates the current destination and
creates a new record; a later explicit “Export existing media” preview/run backfills eligible assets
with per-item isolation. Retryability is one shared policy: transient delivery failures can retry,
while naming, eligibility, path-grammar, and media-type failures remain non-retryable until data or
the destination changes. Changing a setting never moves files implicitly.

Project Results and the Job Center use one shared destination-revision selection and presentation.
They show export state and, for an exported candidate, **Mở file** and **Mở thư mục**. These actions
resolve the recorded export, never reveal or open `m01-assets`. When a folder is unavailable they
show a warning and retry/settings action while the generation remains successful; non-retryable
failures never offer Retry. Project Settings offers **Xuất media hiện có / Export existing media**:
it is disabled until a folder is saved, shows preview counts first, and runs only after explicit
confirmation with the current settings revision. The Project Library continues to represent
managed assets and does not pretend the delivery copy is authoritative.

**Alternatives rejected.** Making the project folder the asset store lets Explorer edits break
lineage and references. Copying before managed commit risks presenting unvalidated media. Moving old
files on folder change is a large consequential action. Reusing provider filenames enables
traversal, reserved-name, and collision bugs. Candidate scope remains open question 2; exporting all
usable candidates is the recommendation, not a locked decision.

#### Check against `PROJECT_STORAGE_DESIGN_NOTES.md`

| Prior point | Result |
| --- | --- |
| Managed store authoritative; project folder is a delivery copy | Confirmed by asset-store and result lineage source |
| Export failure never fails generation | Confirmed and strengthened with a separate durable export state/outbox |
| Move heavy state out of AppData | Confirmed for application-owned DB, assets, and diagnostics; browser-owned opaque temp cannot be relocated by Echoo |
| Repo-local `.echoo-data` | Confirmed for development, with the explicit access-boundary trade-off |
| `database/`, `managed-assets/`, `evidence/`, `runtime/`, `cache/` layout | Corrected: retain current DB/asset/diagnostics names; move runtime discovery outside the repo; do not invent cache |
| Global default prefills `<root>\<Project Name>` | Kept as Product Owner open question 1 |
| One root with `Images/` and `Videos/` | Confirmed; no per-scene folders initially |
| No job id; scene-local ordinal and candidate ordinal | Confirmed, with reserved optional shot segment |
| No implicit move on folder change | Confirmed |
| Results and Job Center expose open actions | Confirmed |
| Project record owns output root and auto-export toggle | Confirmed through typed per-project storage metadata |

### G. Task split, order, tests, and model tiers

Keep two implementation tasks. They touch different risk centers and deserve independent review:
bootstrap/filesystem migration/export idempotency versus the existing presence safety gate and
shared runtime policy. The order remains D-166's canonical order.

#### 1. `PROJECT-STORAGE-01`

Scope:

- shared module-derived bootstrap resolver for control plane and MCP;
- repo-local development `EchooDataRoot`, root marker, validation, and unchanged
  `ECHOO_STATE_ROOT` precedence;
- separate private discovery runtime root and ACL verification;
- explicit stopped one-shot legacy migration command;
- migrations `029` and `030` for per-project storage, destination revisions, and export records;
- project storage UI, folder selection/validation, export worker/recovery, and Results/Job Center
  state/actions;
- `.gitignore` entry for `.echoo-data/` and documentation for the accepted access trade-off;
- no provider submission and no real generation.

Negative/positive controls:

- different control-plane/MCP working directories resolve the same default; a cwd-based mutant fails;
- absolute and relative `ECHOO_STATE_ROOT` precedence; an unknown/unwritable/escaping root refuses
  before SQLite;
- recognized legacy data plus missing new root refuses normal startup; clean first start succeeds;
- source and destination both populated refuse; empty destination migration succeeds;
- WAL-backed committed data reaches the destination through SQLite copy; copying only the main DB is
  a failing control;
- corrupt destination fails integrity; mismatched row count/logical digest or asset hash fails;
- discovery and temp are never copied; the old root is unchanged;
- private runtime discovery is found by MCP from an unrelated cwd; data-root discovery is rejected;
- traversal, reserved names, provider filenames, reparse escape, and silent overwrite are refused;
- duplicate/restarted export settles one record/file; a different collision gets a suffix;
- unavailable destination and export failure leave the job succeeded;
- quarantined/invalidated and non-media assets are not exported; every eligible usable candidate is;
- changing the folder does not move or rewrite an existing export.

Product Owner live checks:

- with Echoo stopped, migrate the current root, compare reported integrity/count/digests and asset
  hashes, then confirm the old root remains untouched;
- launch control plane and ChatGPT Desktop MCP from different working directories and verify one
  runtime handshake without opening discovery content;
- use existing managed image/video candidates to exercise export, restart recovery, collision,
  unplugged/unavailable folder, and **Mở file / Mở thư mục**; no provider call is needed;
- after acceptance, the Product Owner alone decides whether to remove the old root.

Model tiers: **High (Sol)** for bootstrap, migration safety, schema/outbox, path security, and negative
control design; **Mid (Terra)** for decided UI wiring and localized presentation; **Light (Luna)** for
suite execution, formatting, evidence collection, status bookkeeping, and Git closeout.

#### 2. `SYSTEM-SETTINGS-01`

Scope:

- migration `031` for the typed non-secret system-settings singleton;
- one settings domain/application service and read-only worker policy port;
- browser-local EN/VI/System shell preferences and system-settings UI;
- provider-library reconnaissance default OFF and worker consumption at the existing surface-ready
  point, without changing `GenerationIntent` or approval digest;
- optional default media-output parent only if open question 1 is approved;
- Secrets placeholder only; no secret store or dependency;
- preserve `presence_policy`, its decision route, session requirement, revision, audit, job snapshot,
  and MCP negative boundary unchanged;
- MCP remains exactly 11 tools at `contractVersion` 1 and has no settings mutation.

Negative/positive controls:

- fresh DB returns VI/recon OFF/revision 1; a valid first write becomes revision 2;
- invalid locale/path and partial update refuse with a specific code; valid complete replacement
  succeeds;
- stale expected revision refuses; current revision succeeds;
- locale/theme survive browser-shell remount when storage is available and fall back safely when it is not;
- recon OFF never calls `providerAssetInventory` but does call `onSurfaceReady([])` and preserves
  heartbeat/progress/checkpoint/cancel; recon ON calls the scan once;
- neither setting enters intent serialization or approval digest;
- every existing presence positive/negative control still passes, including session required in
  both directions, revision conflict, audit event, job-mode snapshot, bearer refusal, and absence
  from MCP/control-plane operations;
- tool count remains 11 and `contractVersion` remains 1;
- each `ECHOO_LIVE_*` value remains an environment/bootstrap input, not a database override.

Product Owner live checks:

- switch EN/VI, restart, and confirm the selected locale returns;
- confirm presence ON/OFF still requires an open presence session and remains visible/audited as
  before;
- confirm reconnaissance shows OFF by default. Live provider timing/scan validation belongs to the
  later `PROVIDER-LIBRARY-RECON-01` task and requires its own authorization.

Model tiers: **High (Sol)** for the settings/presence boundary, migration, worker policy point, and
negative controls; **Mid (Terra)** for decided locale/settings UI wiring; **Light (Luna)** for full
verification, bookkeeping, and Git closeout.

## 5. Open questions for the Product Owner

1. **What should a project with no saved `mediaOutputFolder` use?**
   - **Answered — approved by the Product Owner.** Use a system-level default media-output parent.
     It prefills `<parent>\<safe Project Name>`, and the concrete resolved folder is saved per
     project. Existing projects without a saved folder remain `not_configured` until the user saves
     the suggestion; generation still succeeds. An implicit folder under `.echoo-data` remains
     rejected because delivery output should not be confused with internal state.
2. **Export every usable candidate or only the selected candidate?**
   - **Answered — approved by the Product Owner.** Export every usable, non-quarantined
     image/video candidate. This matches the request that generated images and videos go to the
     project folder, preserves alternatives, and aligns filenames with candidate ordinals.
     Selection remains a separate creative decision.
## 6. Risks

| Risk | Treatment |
| --- | --- |
| Coding agents can read repo-local DB/media | Explicit Product Owner acceptance; keep discovery and credentials elsewhere; do not attach or log paths/content |
| Private runtime ACL does not defeat a same-user adversary | State the residual KI-132 risk; keep token per-runtime, route-limited, short-lived, and out of the repo |
| Migration temporarily needs duplicate disk space | Preflight source totals plus destination free space; explicit one-shot command; no deletion or merge |
| SQLite WAL copied incorrectly | Use SQLite logical copy while stopped; verify integrity, migration identity, counts, and logical digests |
| External/removable/network folder disappears | Separate failed export state; generation and managed capture stay successful; retry explicitly |
| Crash leaves a file but no success row | Durable record first, exclusive file creation, hash-based recovery, and no overwrite |
| Explorer user edits/deletes exported files | Managed asset remains authoritative; open action detects missing/mismatch; no silent repair |
| Windows path aliases, reserved names, reparse points, and UNC behavior | Canonicalize, allowlist filename components, verify containment at action time, and add negative controls |
| Scene-local ordinal changes after later jobs appear | Derive from immutable `created_at, id` ordering already defined by D-156 and persist the chosen ordinal on the export record |
| A generic settings refactor weakens presence | Keep `presence_policy` and human-decision route unchanged; shared service composes rather than migrates it |
| UI briefly renders the wrong language | Load settings before localized product mount; default/error shell remains VI without writing |
| Recon setting becomes a second approval input | Read through the worker policy port at the scan point; prohibit intent/digest fields with source scans and tests |
| Secret placeholder is mistaken for a vault | Label it unavailable/reserved; no input control or persistence until a separate approved task |

## 7. Proposed delivery sequence

1. Product Owner reviews this proposed note and answers the two open questions.
2. Update this note if an answer changes the design; record accepted architecture decisions only
   after Product Owner approval.
3. Implement and independently review `PROJECT-STORAGE-01` with migration `029`.
4. Perform Product Owner migration/export live checks; acceptance remains the Product Owner's call.
5. Implement and independently review `SYSTEM-SETTINGS-01` with migration `031`.
6. Continue with `PROVIDER-LIBRARY-RECON-01`; it consumes the approved setting but remains a separate
   task, as required by D-166.

Neither implementation task adds a provider call, a paid action, a secret dependency, an MCP tool,
or a `contractVersion` change.
