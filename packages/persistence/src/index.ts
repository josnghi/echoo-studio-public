import type { DraftBatchPort } from '../../contracts/src/ai-draft-cut';
import { StudioAiQcRepository } from './studio-ai-qc';
import { promptSourceSchema, type PromptSource } from '../../contracts/src/prompt-source';
import { StudioWorkflowRepository } from './workflow-runtime-repository';
import { GenerationPreparationRepository } from './generation-preparations';
import {
  PREPARATION_ALREADY_BOUND,
  PREPARATION_BINDING_INVALID,
  PreparationError,
  type PreparationBinding,
  type PreparedSnapshot,
} from '../../contracts/src/generation-preparation';
import type { GenerationIntent } from '../../contracts/src/live-execution';
import { resolveEditorOwnerShot } from '../../domain/src/editor-owner-shot';
import { DirectorSourceRepository } from './director-source-repository';
import { StudioQCRepository } from './qc-repository';
import { readTechnicalQcResults, type TechnicalQcResultQuery } from './qc-result-read';
import { StudioSegmentIntelligenceRepository } from './segment-intelligence-repository';
import type {
  SegmentIntelligencePins,
  SegmentIntelligenceRead,
} from '../../contracts/src/studio-segment-intelligence';
import {
  WorkflowRuntimeError,
  type WorkflowRunStartV1,
} from '../../contracts/src/workflow-runtime';
import type { QCEvidenceArtifactV1, QCAnalysisIdentityV1 } from '../../contracts/src/cinematic-qc';
import {
  canonicalEditorJson as workflowJson,
  editorSha256 as workflowHash,
} from '../../domain/src/editor-canonical';
import { StudioEditorRepository } from './studio-editor';
import { EditorImportRepository } from './editor-import';
import { StudioRenderRepository } from './studio-render';
import { safeProjectFolderName } from '../../contracts/src/export-name';
import {
  EditorError,
  type EditorCreate,
  type EditorImportFixture,
  type EditorRead,
  type EditorFilmReadHooks,
  type EditorRecord,
  type EditorCommand,
  type EditorRootCommand,
  type EditorProposalCreate,
} from '../../contracts/src/studio-editor';
import {
  normalizeLibraryName,
  libraryNameSlug,
  studioLibraryLabelSchema,
  type StudioLibraryRenameResult,
  type StudioLibraryAutoNameResult,
} from '../../contracts/src/library-naming';
import { createHash, randomUUID } from 'node:crypto';
import { types as utilTypes } from 'node:util';
import { canRelease, type ProductionReleaseEvidence } from '../../domain/src/production-run';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { productionAssemblyReader } from './production-assembly';
import type { ChromeOwnership } from '../../contracts/src/chrome-ownership';
import type {
  LiveExposureCeilingWarning,
  LiveExposureDecision,
  LiveExposureInvalidReason,
  LiveExposureNeedsReview,
  LiveExposurePolicy,
  LiveExposureFacts,
  LiveCreditExposureView,
} from '../../contracts/src/live-exposure';
import type {
  ApplicationPersistencePort,
  AssetView,
  KocChannelProfileFields,
  KocChannelProfileView,
  KocProfilesListOptions,
  JobScriptBindingView,
  KocScriptFields,
  KocScriptScene,
  KocScriptView,
  KocScriptsListOptions,
  KocReferenceFields,
  KocReferenceView,
  KocReferencesListOptions,
  ApprovalDecisionView,
  ApprovalPrepareFields,
  ApprovalRequestView,
  ApprovalState,
  ApprovalSummary,
  ApprovalsListOptions,
  HumanPresenceProofRecord,
  HumanPresenceProofView,
  LedgerReconciliationView,
  PresenceDecision,
  PresenceProofPurpose,
  ReconciliationOutcome,
  ReconciliationsListOptions,
  UncertainRequestDetailView,
  UncertainRequestView,
  CapabilityId,
  PreflightBlockingReason,
  PreflightEstimateBreakdown,
  PreflightReportFields,
  PreflightReportView,
  PreflightVerdict,
  ScriptEnqueueBinding,
  AssetOrigin,
  ExecutionClass,
  JobOrigin,
  LiveAuthorizationReleaseEvidence,
  LiveAuthorizationReleaseView,
  LiveGenerationReservationView,
  LiveJobAuthorizationView,
  LiveProviderProjectBinding,
  JobProvenance,
  GenerationIntentView,
  GenerationSettings,
  JobPresenceAuthorizationView,
  StudioAssetProvenance,
  StudioPlanDayPreview,
  StudioLibraryKind,
  PresenceAuthorizationMode,
  PresencePolicyView,
  PresenceSessionView,
  AppliedGenerationReference,
  ProviderExecutionView,
  ProviderResultView,
  ProviderAssetInventoryView,
  AdapterOutcome,
  ClientRequestIdentity,
  EnqueueOutcome,
  EnqueuedExecutionIds,
  FakeScenario,
  JobEventView,
  JobEventsOptions,
  JobView,
  JobsListOptions,
  KocWorkflow,
  PersistenceExecutionPlan,
  ProjectView,
  RunView,
  RunsListOptions,
  ExternalAssetImportView,
  ExternalManagedAssetView,
  ProjectProviderLinkView,
  StudioCharacterView,
  StudioContentGenerationLinkView,
  StudioContentView,
  StudioProjectView,
  StudioOutputFormat,
  StudioGeneratedFor,
  StudioLibraryItemUsage,
  StudioProjectLibraryAssetView,
  StudioProjectLibraryRemoveResult,
  StudioCharacterLookRemoveResult,
  StudioSceneCreativeDetailView,
  StudioScriptImportCommit,
  StudioShotFields,
  StudioShotOwner,
  StudioShotRemoveInput,
  StudioShotReorderInput,
  StudioShotRestoreInput,
  StudioShotSaveInput,
  StudioImplicitShotSaveInput,
  StudioImplicitShotWriteResult,
  StudioShotView,
  StudioShotWriteResult,
  StudioDraftKey,
  StudioDraftConfiguration,
  StudioGenerationDraft,
  StudioGenerationDraftSaveInput,
  SystemSettingsMediaToolingSetInput,
  SystemSettingsRecord,
  SystemSettingsSetInput,
} from '../../contracts/src/index';
import {
  PREFLIGHT_STALE,
  LIVE_PROVIDER,
  LIVE_PROVIDER_CAPABILITY_ID,
  PRESENCE_POLICY_REVISION_CONFLICT,
  PRESENCE_SESSION_DEFAULT_TTL_SECONDS,
  isPresenceSessionCurrent,
  studioLibraryKinds,
  studioMediaTypeFromMime,
  studioSceneFrameRefusal,
  presenceSessionRemaining,
  referenceFingerprint,
  videoGenerationSettings,
  APPROVAL_NOT_FOUND,
  APPROVAL_NOT_PENDING,
  APPROVAL_PENDING_STATE,
  APPROVAL_REVISION_CONFLICT,
  APPROVAL_SYSTEM_EXPIRY_PRINCIPAL,
  KOC_PROFILE_NAME_CONFLICT,
  KOC_PROFILE_REVISION_CONFLICT,
  KOC_SCRIPT_TITLE_CONFLICT,
  KOC_SCRIPT_REVISION_CONFLICT,
  KOC_REFERENCE_IN_USE,
  KOC_REFERENCE_LABEL_CONFLICT,
  KOC_REFERENCE_REVISION_CONFLICT,
  ACTION_ATTEMPT_DEADLINE_MILLISECONDS,
  LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS,
  ATTEMPT_FENCE_DEADLINE_EXCEEDED,
  ATTEMPT_FENCE_OPEN,
  ATTEMPT_FENCED,
  canReexecuteRequest,
  classifyCancellation,
  classifyDeadlineExpiry,
  deriveIdempotencyKey,
  assetOrigins,
  assetOriginFor,
  CLIENT_REQUEST_DIGEST_MISMATCH,
  STUDIO_RETRY_PREDECESSOR_INVALID,
  DEFAULT_JOB_PROVENANCE,
  DETERMINISTIC_FAKE,
  isLiveExecutionClass,
  LIVE_GOOGLE_FLOW,
  LIVE_APPROVAL_ALREADY_SPENT,
  LIVE_APPROVAL_NOT_CURRENT,
  evaluateLiveAuthorizationRelease,
  LIVE_RELEASE_ALREADY_RELEASED,
  LIVE_RELEASE_EVIDENCE_UNREADABLE,
  LIVE_RELEASE_MANAGED_ASSET_PRESENT,
  LIVE_RELEASE_NOT_RELEASABLE_JOB,
  LIVE_RELEASE_OUTCOME_UNCERTAIN,
  LIVE_RELEASE_PROVIDER_EXECUTION_PRESENT,
  LIVE_RELEASE_PROVIDER_RESULT_PRESENT,
  LIVE_RELEASE_SUBMIT_LIFECYCLE_PRESENT,
  LIVE_AUTHORIZATION_REQUIRED,
  LIVE_AUTHORIZATION_STALE,
  LIVE_EXECUTION_CLASS_MISMATCH,
  LIVE_ORIGIN_FORBIDDEN,
  LIVE_PRESENCE_PROOF_REQUIRED,
  LIVE_PROVENANCE_INCONSISTENT,
  LIVE_SPEND_CAP_EXCEEDED,
  mayOriginateLiveAction,
  IDEMPOTENCY_DIGEST_MISMATCH,
  ledgerStateForAdapterOutcome,
  REQUEST_IN_FLIGHT,
  REQUEST_SUCCEEDED,
  REQUEST_UNCERTAIN,
  type RequestLedgerState,
  HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED,
  RECONCILABLE_LEDGER_STATE,
  RECONCILIATION_NOT_FOUND,
  RECONCILIATION_NOT_UNCERTAIN,
  RECONCILIATION_REVISION_CONFLICT,
  reconciledLedgerState,
  judgeRegressionRun,
  LOCATOR_CONTROL_NEGATIVE,
  LOCATOR_CONTROL_POSITIVE,
  LOCATOR_PROMOTION_UNVERIFIED,
  LOCATOR_REGRESSION_REJECTED_WRONG,
  LOCATOR_REGRESSION_SELECTED_INTENDED,
  LOCATOR_RUNGS,
  type LocatorRung,
  type CancellationOutcome,
  PersistenceConflictError,
  ACQUIRED_MEDIA_CONTENT_DUPLICATE,
  ACQUISITION_INVALIDATED,
  aggregateBatchOutcome,
  CANDIDATE_PROVIDER_FAILED,
  CANDIDATE_REJECTED_PROVIDER,
  usableCandidateCount,
  type AcquisitionCorrectionReason,
  type AcquisitionCorrectionView,
  type BatchOutcome,
  type CandidateDisposition,
  type ProviderCandidateView,
  PROJECT_PROVIDER_LINK_REVISION_CONFLICT,
  STUDIO_CHARACTER_NOT_FOUND,
  STUDIO_CONTENT_GENERATION_CONFLICT,
  STUDIO_CONTENT_NOT_FOUND,
  STUDIO_CONTENT_TITLE_CONFLICT,
  STUDIO_PLAN_REPLACE_HAS_HISTORY,
  STUDIO_PROJECT_INCOMPLETE,
  MAX_SHOTS_PER_CONTENT,
  MAX_SHOTS_PER_SCENE,
  STUDIO_SCRIPT_REPLACE_HAS_HISTORY,
  STUDIO_SHOT_LAST_ACTIVE,
  STUDIO_SHOT_LIMIT,
  STUDIO_SHOT_NOT_FOUND,
  STUDIO_SHOT_REORDER_MISMATCH,
  STUDIO_SHOT_REVISION_CONFLICT,
  STUDIO_SHOT_TARGET_CONFLICT,
  SYSTEM_SETTINGS_REVISION_CONFLICT,
} from '../../contracts/src/index';
import {
  assertJobTransition,
  type CostEstimate,
  type JobState,
  type SafeError,
} from '../../domain/src/index';
import {
  allowlistAuditPayload,
  allowlistEventPayload,
  allowlistSafeError,
} from '../../observability/src/index';

/**
 * The media-typed settings of one stored generation intent (M06-1c §1c).
 *
 * A single reader, so the union is reconstructed from `media_type` in exactly one place. The row's
 * own `CHECK` guarantees a video row has both video columns; a video row that somehow did not would
 * be a corrupted database rather than an image request, so it is refused rather than downgraded.
 */
function generationSettingsFromRow(row: Record<string, unknown>): GenerationSettings {
  const common = {
    model: row.model as string,
    aspectRatio: row.aspect_ratio as GenerationSettings['aspectRatio'],
    batchCount: row.batch_count as GenerationSettings['batchCount'],
  };
  if (row.media_type !== 'video') return { mediaType: 'image', ...common };
  if (typeof row.resolution !== 'string' || typeof row.duration !== 'string') {
    throw new PersistenceError(
      'GENERATION_INTENT_MEDIA_SHAPE_INVALID',
      'A stored video generation intent is missing its resolution or duration',
    );
  }
  return {
    mediaType: 'video',
    ...common,
    resolution: row.resolution as '360p' | '720p',
    duration: row.duration as Extract<GenerationSettings, { mediaType: 'video' }>['duration'],
    ...(row.video_mode === null || row.video_mode === undefined
      ? {}
      : { videoMode: row.video_mode as 'Frames' | 'Ingredients' }),
  };
}

/**
 * The calendar date one plan day falls on: the plan's start plus `day - 1` whole days.
 *
 * A plan orders itself by `day`; a date is a convenience the document may omit. When it does, the
 * dates are derived here so the durable rows still carry one, rather than inventing a sentinel.
 */
function planDayDate(startIso: string, day: number): string {
  const start = new Date(startIso.slice(0, 10));
  start.setUTCDate(start.getUTCDate() + day - 1);
  return start.toISOString().slice(0, 10);
}

/**
 * An applied migration's file no longer hashes to what was recorded when it was applied.
 *
 * Its own code because it is the one startup refusal a person can act on directly: the database was
 * migrated from a different revision of a named file, and only a person can say which of the two is
 * the one to keep.
 */
export const MIGRATION_CONTENT_CHANGED = 'MIGRATION_CONTENT_CHANGED';

/**
 * SQLite cannot re-parse this database's schema, so no migration that renames a table can run.
 *
 * The message carries SQLite's own sentence, which names the offending trigger. That name is the
 * whole diagnosis; without it the failure reads as a migration that "did not work".
 */
export const SCHEMA_NOT_REPARSABLE = 'SCHEMA_NOT_REPARSABLE';

/** The schema repair stopped rather than destroying or inventing data. */
export const SCHEMA_REPAIR_REFUSED = 'SCHEMA_REPAIR_REFUSED';

type SchemaObject = {
  type: 'table' | 'index' | 'trigger' | 'view';
  name: string;
  tableName: string;
  sql: string | null;
};

type SchemaDifference = {
  kind: SchemaObject['type'];
  name: string;
  /** The statement that produces the correct object, or `null` when it should not exist at all. */
  referenceSql: string | null;
};

/** SHA-256 of a migration file's exact bytes. The identity of what was applied, not of what it did. */
function migrationContentHash(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/**
 * Every object that differs between a live schema and the one its sources produce.
 *
 * Compared on the stored statement text, which is what SQLite itself normalises and stores, so two
 * databases that agree here agree about constraints and defaults as well as about columns. Tables
 * come first in the result: rebuilding one drops its indexes and triggers, and repairing those
 * before the table would repair objects that are about to be discarded.
 */
function schemaDifferences(
  live: readonly SchemaObject[],
  reference: readonly SchemaObject[],
): SchemaDifference[] {
  const referenceByName = new Map(reference.map((object) => [object.name, object]));
  const liveByName = new Map(live.map((object) => [object.name, object]));
  const differences: SchemaDifference[] = [];
  for (const object of live) {
    const expected = referenceByName.get(object.name);
    if (!expected) {
      differences.push({ kind: object.type, name: object.name, referenceSql: null });
      continue;
    }
    if (expected.sql !== object.sql) {
      differences.push({ kind: expected.type, name: object.name, referenceSql: expected.sql });
    }
  }
  for (const object of reference) {
    if (!liveByName.has(object.name)) {
      differences.push({ kind: object.type, name: object.name, referenceSql: object.sql });
    }
  }
  // A rebuilt table drops and recreates its own indexes and triggers, so it has to go first.
  return differences.sort((left, right) =>
    left.kind === right.kind ? 0 : left.kind === 'table' ? -1 : right.kind === 'table' ? 1 : 0,
  );
}

type Clock = { now(): Date };

type SynchronousResult<Result> = Result &
  ([Extract<Result, PromiseLike<unknown>>] extends [never] ? unknown : never);

function runSynchronousProductionWork<Result>(work: () => Result): Result {
  if (utilTypes.isAsyncFunction(work)) throw new TypeError('PRODUCTION_TRANSACTION_MUST_BE_SYNC');
  const result = work();
  if (
    result !== null &&
    (typeof result === 'function' || typeof result === 'object') &&
    typeof (result as { then?: unknown }).then === 'function'
  ) {
    if (utilTypes.isPromise(result))
      void Promise.prototype.then.call(result, undefined, () => undefined);
    throw new TypeError('PRODUCTION_TRANSACTION_MUST_BE_SYNC');
  }
  return result;
}
type Ids = EnqueuedExecutionIds;
type ExecutionAttempt = Ids & { attemptNumber: number; idempotencyKey: string };
export type LeaseClaim = Ids & {
  projectId: string;
  workflow: KocWorkflow;
  inputHash: string;
  scenario: FakeScenario;
  /**
   * The provenance the job was created with, carried on the claim so a worker never has to ask the
   * environment what kind of work it is holding. It is read from the row, never derived.
   */
  executionClass: ExecutionClass;
  origin: JobOrigin;
  owner: string;
  epoch: number;
  attemptNumber: number;
  idempotencyKey: string;
};

/**
 * What the ledger decides about one logical external request (M03C, unchanged).
 *
 * Named as a type because two public methods now return it: the ordinary one and the live one that
 * puts a gate in front of the identical logic. A second inline union would be two things that agree
 * today.
 */
export type ExternalRequestDecision =
  | { decision: 'execute'; idempotencyKey: string }
  | { decision: 'replay'; idempotencyKey: string; resultRef: string | null }
  | { decision: 'blocked'; idempotencyKey: string; state: RequestLedgerState };

type JobRow = {
  id: string;
  project_id: string;
  workflow_id: string;
  state: JobState;
  version: number;
  input_hash: string;
  input_snapshot_json: string;
  cost_estimate_json: string;
  fake_scenario: FakeScenario;
  execution_class: ExecutionClass;
  origin: JobOrigin;
  retry_of_job_id: string | null;
  cancel_requested: number;
  progress: number;
  safe_error_json: string | null;
  created_at: string;
  updated_at: string;
};
type RunRow = {
  id: string;
  job_id: string;
  attempt_number: number;
  retry_of_run_id: string | null;
  state: JobState;
  started_at: string | null;
  finished_at: string | null;
};
type LeaseRow = {
  job_id: string;
  owner: string;
  epoch: number;
  acquired_at: string;
  heartbeat_at: string;
  expires_at: string;
};

function id(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll('-', '')}`;
}

/** One stable sentence per refusal. Ids and reasons only; never anything read from a page. */
/**
 * The sentence a person reads when the store refuses a scene frame, one per reason of the shared
 * rule (M06-1h §2). The surface does not offer the action for any of these, so reaching one means
 * the state changed between rendering and pressing, and the sentence says what changed.
 */
const STUDIO_SCENE_FRAME_REFUSAL_MESSAGES: Record<
  NonNullable<ReturnType<typeof studioSceneFrameRefusal>>,
  string
> = {
  scene_missing: 'Cảnh này không thuộc nội dung đang mở.',
  not_this_project: 'Ảnh này không thuộc dự án của nội dung.',
  not_image: 'Khung hình của cảnh phải là ảnh.',
  not_from_this_content: 'Ảnh này không đến từ một lần tạo của nội dung này.',
  not_from_this_shot: 'Ảnh này không đến từ một lần tạo của shot này.',
  not_usable: 'Ảnh này không phải kết quả dùng được của lần tạo đó.',
};

const LIVE_RELEASE_REFUSAL_MESSAGES: Record<string, string> = {
  [LIVE_RELEASE_OUTCOME_UNCERTAIN]:
    'This job is uncertain, so nothing can prove it never reached the provider',
  [LIVE_RELEASE_PROVIDER_RESULT_PRESENT]: 'The provider produced a result for this job',
  [LIVE_RELEASE_MANAGED_ASSET_PRESENT]: 'A managed asset is owned by this job',
  [LIVE_RELEASE_PROVIDER_EXECUTION_PRESENT]:
    'A provider execution, and therefore a persisted provider quote, exists for this job',
  [LIVE_RELEASE_SUBMIT_LIFECYCLE_PRESENT]: 'A submit lifecycle was persisted for this job',
};

function asJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

/**
 * A stale write is refused with the same typed class the uniqueness rules already use, so the
 * application maps it without inspecting a driver message or importing this module (D-041).
 *
 * The message deliberately says nothing about what the stored record now contains. A refusal is not
 * a read: telling a losing writer the current field values would hand it a way to reconstruct a
 * record it was never authorised to see, and the caller only needs to know that it must reload.
 */
function profileRevisionConflict(): PersistenceConflictError {
  return new PersistenceConflictError(
    KOC_PROFILE_REVISION_CONFLICT,
    'The channel profile changed since it was read',
  );
}

function scriptRevisionConflict(): PersistenceConflictError {
  return new PersistenceConflictError(
    KOC_SCRIPT_REVISION_CONFLICT,
    'The script changed since it was read',
  );
}

/**
 * The content a live job was approved for is no longer the content that would run.
 *
 * Its own factory beside the revision-conflict ones, and its message deliberately says nothing
 * about *which* component moved. A refusal is not a read: naming the field would tell a caller
 * something about durable state it did not ask for, and the only useful response is the same either
 * way — a person looks at the script again and approves the version that now exists.
 */
/**
 * Reads a stored asset origin back through the allowlist, falling closed to `synthetic_fake`.
 *
 * Fail-closed here means the *cautious* answer is the one that claims less: an unrecognised value
 * must not be reported as a live provider result, because that would attribute real provenance to
 * something nobody can vouch for. Rows written before migration `014` all genuinely carry
 * `synthetic_fake`, so this changes nothing for them.
 */
function assetOrigin(value: unknown): AssetOrigin {
  return (assetOrigins as readonly string[]).includes(String(value))
    ? (String(value) as AssetOrigin)
    : 'synthetic_fake';
}

function liveAuthorizationStale(): PersistenceConflictError {
  return new PersistenceConflictError(
    LIVE_AUTHORIZATION_STALE,
    'The content this live job was approved for has changed since it was approved',
  );
}

function referenceRevisionConflict(): PersistenceConflictError {
  return new PersistenceConflictError(
    KOC_REFERENCE_REVISION_CONFLICT,
    'The reference changed since it was read',
  );
}

export const MAX_TOTAL_ATTEMPTS = 3;

export type SqliteStoreOptions = {
  migrationsDirectory?: string;
  /** Trusted metadata and crash barriers for temporary editor fixtures; no production wiring. */
  editorFixturesForTesting?: boolean;
  editorBarrierForTesting?: (point: 'beforeCommit' | 'afterCommit') => void;
  segmentIntelligenceBarrierForTesting?: (
    phase: 'after_proposal_before_evaluation' | 'before_commit',
  ) => void;
  /** Test-only export fault seam. It is never wired to an environment variable, route or client. */
  projectExportFaultForTesting?: (
    phase: 'capture' | 'reconcile' | 'backfill',
    assetId: string,
  ) => void;
  /** Test-only observation of the shared eligibility query. It is never wired to a route or client. */
  projectExportEligibilityQueryForTesting?: (filter: StudioExportEligibilityFilter) => void;
  /**
   * How long a claimed attempt may run before the deadline sweep classifies it as expired.
   *
   * It is configured on the **store**, not passed in by `claimNext`, because the deadline belongs
   * to the control plane. A worker that supplied its own deadline would be timing itself, and the
   * case a deadline exists for is a worker that has stopped working — precisely when its own timer
   * never fires. Defaults to {@link ACTION_ATTEMPT_DEADLINE_MILLISECONDS}.
   */
  deadlineMilliseconds?: number;
  /**
   * The same quantity for an attempt whose execution class reaches a real provider. Defaults to
   * {@link LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS}. See that constant for why the number differs
   * while the mechanism does not.
   */
  liveDeadlineMilliseconds?: number;
};

export type StudioProjectStorageRecord = {
  projectId: string;
  mediaOutputFolder: string | null;
  autoExportGeneratedMedia: boolean;
  revision: number;
  /** Changes only when the normalized destination folder changes. */
  destinationRevision: number;
  createdAt: string;
  updatedAt: string;
};

export type StudioMediaExportStatus = 'pending' | 'exporting' | 'exported' | 'failed';

export type StudioMediaExportRecord = {
  id: string;
  projectId: string;
  jobId: string;
  assetId: string;
  targetKind: 'storyboard' | 'content_result' | 'character_look' | 'library';
  sceneOrder: number | null;
  generationOrdinal: number;
  shotOrdinal: number | null;
  candidateOrdinal: number;
  mediaType: 'image' | 'video';
  projectStorageRevision: number;
  destinationFolder: string | null;
  relativePath: string | null;
  expectedSha256: string;
  expectedSizeBytes: number;
  status: StudioMediaExportStatus;
  safeErrorCode: string | null;
  attemptCount: number;
  exportedAt: string | null;
  createdAt: string;
  updatedAt: string;
  internalRelativePath?: string;
};

export type StudioExportExistingPreview = {
  eligible: number;
  alreadyExportedAtCurrentRevision: number;
  pendingAtCurrentRevision: number;
  nonRetryableAtCurrentRevision: number;
  willQueue: number;
};

export type StudioExportExistingResult = { queued: number; failed: number; skipped: number };

type StudioExportSource = {
  provider_result_id: string;
  asset_id: string;
  job_id: string;
  sha256: string;
  mime_type: string;
  size_bytes: number;
  metadata_json: string;
  output_index: number;
  target_kind: StudioMediaExportRecord['targetKind'];
  project_id: string;
  content_id: string | null;
  scene_order: number | null;
  character_id: string | null;
  job_created_at: string;
  media_output_folder: string | null;
  auto_export_generated_media: number;
  destination_revision: number;
};

export type StudioExportEligibilityFilter = {
  projectId?: string;
  assetId?: string;
  providerResultId?: string;
};

/**
 * Returns true only for failures which may safely stay inside an export SAVEPOINT. Every recognized
 * SQLite error fails closed by default: node:sqlite reports `ERR_SQLITE_ERROR` with numeric
 * `errcode`, whose primary code is `errcode & 0xff`. The sole contained SQLite case is primary
 * constraint code 19 from this module's `studio_media_exports` INSERT. Textual SQLite codes remain
 * a compatibility fallback; failed SAVEPOINT control statements are handled before this classifier.
 */
function isContainedStudioMediaExportError(
  error: unknown,
  raisedByStudioMediaExportsStatement: boolean,
): boolean {
  if (!error || typeof error !== 'object') return true;
  const fields = error as Record<string, unknown>;
  const code = fields.code;
  const errcode = fields.errcode;
  const text = [code, errcode, error instanceof Error ? error.message : '']
    .filter((value): value is string => typeof value === 'string')
    .join(' ');
  const textualSqliteCode = /\bSQLITE_[A-Z0-9_]+\b/u.test(text);
  const numericPrimaryCode = typeof errcode === 'number' ? errcode & 0xff : null;
  const isSqliteError =
    code === 'ERR_SQLITE_ERROR' || typeof errcode === 'number' || textualSqliteCode;
  if (!isSqliteError) return true;
  return (
    raisedByStudioMediaExportsStatement &&
    (numericPrimaryCode === 19 || /\bSQLITE_CONSTRAINT(?:_[A-Z0-9_]+)?\b/u.test(text))
  );
}

function studioExportDestinationIdentity(folder: string | null): string | null {
  if (folder === null) return null;
  const withoutTrailingSeparators = /^[A-Za-z]:[\\/]$/u.test(folder)
    ? folder
    : folder.replace(/[\\/]+$/u, '');
  return withoutTrailingSeparators.toLowerCase();
}

const exportMediaExtensions: Readonly<Record<string, string>> = {
  'audio/wav': 'wav',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

function padded(value: number, width: number, label: string): string {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new PersistenceError('STUDIO_EXPORT_NUMBER_OUT_OF_RANGE', `${label} is out of range`);
  }
  return String(value).padStart(width, '0');
}

function durablePositiveOrdinal(value: number): number {
  return Number.isSafeInteger(value) && value >= 1 ? value : 1;
}

export type StudioRenderNameInput = {
  targetKind: 'render';
  contentTitle: string;
  assemblyTitle: string;
  scope: 'shot' | 'scene' | 'film';
  sceneOrder: number | null;
  shotOrdinal: number | null;
  archivedShotId?: string;
  timelineRevision: number;
  mimeType: string;
};
export function studioMediaExportRelativePath(
  input:
    | StudioRenderNameInput
    | {
        targetKind: 'storyboard' | 'content_result' | 'character_look' | 'library';
        sceneOrder: number | null;
        generationOrdinal: number;
        shotOrdinal: number | null;
        /** Explicit Studio export names sort by scene then shot. */
        shotFirst?: boolean;
        /** Stable fallback only for an explicit archived shot. */
        archivedShotId?: string;
        candidateOrdinal: number;
        mimeType: string;
      },
): string {
  const extension = exportMediaExtensions[input.mimeType];
  if (!extension)
    throw new PersistenceError(
      'STUDIO_EXPORT_MIME_UNSUPPORTED',
      'The validated media type is not exportable',
    );
  if (input.targetKind === 'render') {
    const scope = input.scope === 'shot' ? 'Shot' : input.scope === 'scene' ? 'Cảnh' : 'Phim';
    const scene = input.sceneOrder === null ? '' : padded(input.sceneOrder, 2, 'scene order');
    const shot =
      input.scope !== 'shot'
        ? ''
        : input.archivedShotId
          ? `-archived-${input.archivedShotId.slice(0, 6)}`
          : `-${padded(input.shotOrdinal ?? 1, 2, 'shot ordinal')}`;
    return path.win32.join(
      safeProjectFolderName(input.contentTitle),
      'Dựng phim',
      `${scope} ${scene}${shot} - ${safeProjectFolderName(input.assemblyTitle)} - r${String(input.timelineRevision)}.${extension}`,
    );
  }
  const mediaType = input.mimeType.startsWith('image/') ? 'image' : 'video';
  const generation = padded(input.generationOrdinal, 3, 'generation ordinal');
  const candidate = padded(input.candidateOrdinal, 2, 'candidate ordinal');
  let filename: string;
  if (input.targetKind === 'storyboard' || input.targetKind === 'content_result') {
    if (input.sceneOrder === null)
      throw new PersistenceError(
        'STUDIO_EXPORT_SCENE_REQUIRED',
        'A scene export requires a scene order',
      );
    const scene = padded(input.sceneOrder, 2, 'scene order');
    const shot =
      input.archivedShotId !== undefined
        ? `-shot-archived-${input.archivedShotId.slice(0, 6)}`
        : input.shotOrdinal === null
          ? ''
          : `-shot${padded(input.shotOrdinal, 2, 'shot ordinal')}`;
    filename = input.shotFirst
      ? `scene${scene}${shot}-${mediaType === 'image' ? 'frame' : 'video'}_${generation}-candidate${candidate}.${extension}`
      : `scene${scene}-${mediaType === 'image' ? 'frame' : 'video'}_${generation}${shot}-candidate${candidate}.${extension}`;
  } else {
    const prefix = input.targetKind === 'character_look' ? 'character-look' : 'library';
    filename = `${prefix}_${generation}-candidate${candidate}.${extension}`;
  }
  return path.win32.join(mediaType === 'image' ? 'Images' : 'Videos', filename);
}

const retryableStudioExportErrors = new Set([
  'folder_unavailable',
  'export_io_failed',
  'collision_limit',
  'export_capture_failed',
  'export_name_unavailable',
  'auto_export_disabled',
]);

/** One fail-closed policy shared by server actions and UI projection. */
export function isStudioMediaExportRetryable(
  safeErrorCode: string | null,
  currentDestinationConfigured = false,
): boolean {
  if (safeErrorCode === 'not_configured') return currentDestinationConfigured;
  return safeErrorCode !== null && retryableStudioExportErrors.has(safeErrorCode);
}

type MigrationFile = { version: number; name: string; path: string };

export class PersistenceError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PersistenceError';
  }
}

export class SqliteStore implements ApplicationPersistencePort {
  private preparationValidator:
    ((binding: PreparationBinding, intent?: GenerationIntent) => PreparedSnapshot) | undefined;
  /** Composition installs the application's binding validator (WS-B1-GEN E2). */
  public configurePreparationValidation(
    validate: (binding: PreparationBinding, intent?: GenerationIntent) => PreparedSnapshot,
  ): void {
    this.preparationValidator = validate;
  }
  /** Throws a named `PreparationError` unless the binding is ready, current and unexpired. */
  public assertGenerationPreparation(
    binding: PreparationBinding,
    intent?: GenerationIntent,
  ): PreparedSnapshot {
    if (!this.preparationValidator) throw new PreparationError('PREPARATION_UNAVAILABLE');
    return this.preparationValidator(binding, intent);
  }
  /** The same check, surfaced as the typed persistence conflict the live paths already map. */
  private assertGenerationPreparationConflict(
    binding: PreparationBinding,
    intent?: GenerationIntent,
  ): PreparedSnapshot {
    try {
      return this.assertGenerationPreparation(binding, intent);
    } catch (error) {
      if (error instanceof PreparationError)
        throw new PersistenceConflictError(error.code, 'The bound preparation is not eligible');
      throw error;
    }
  }
  /** The system switch for a headless/windowless Chrome (046); false on an older schema. */
  public allowHeadlessChrome(): boolean {
    try {
      return this.getSystemSettings().allowHeadlessChrome;
    } catch {
      return false;
    }
  }
  /** Whether migration 045 is present; tests and upgrades may open an older schema. */
  private preparationSchemaPresent(): boolean {
    return Boolean(
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'generation_preparations'",
        )
        .get(),
    );
  }
  /** True while any preparation/upload row is running, including an unconfirmed cleanup. */
  public preparationAdmissionHeld(): boolean {
    if (!this.preparationSchemaPresent()) return false;
    return Boolean(
      this.db
        .prepare("SELECT 1 FROM generation_preparations WHERE state = 'running' LIMIT 1")
        .get(),
    );
  }
  /** No-op for an ordinary live job; a named conflict for a prepared job whose binding lapsed. */
  private assertLivePreparationInTransaction(jobId: string): void {
    const binding = this.getLivePreparationBinding(jobId);
    const authorization = this.liveAuthorizationRow(jobId);
    if (authorization && this.hasProductionApproval(authorization.approvalRequestId)) {
      const approval = this.getApprovalRequest(authorization.approvalRequestId);
      if (
        !binding ||
        !approval ||
        approval.expiresAt <= this.now() ||
        this.getLiveCreditExposure(jobId)?.disposition !== 'held'
      ) {
        throw new PersistenceConflictError(
          'PRODUCTION_APPROVAL_UNAVAILABLE',
          'Production needs a current approval, hold and Prepare result',
        );
      }
    }
    if (!binding) return;
    const intent = this.getGenerationIntent(jobId);
    this.assertGenerationPreparationConflict(binding, intent ?? undefined);
  }
  /** The immutable 045 binding of a live job, or null for every non-prepared job. */
  public getLivePreparationBinding(jobId: string): PreparationBinding | null {
    if (!this.preparationSchemaPresent()) return null;
    const row = this.db
      .prepare(
        `SELECT generation_preparation_id AS id, generation_preparation_digest AS digest
           FROM live_job_authorizations WHERE job_id = ?`,
      )
      .get(jobId) as { id: string | null; digest: string | null } | undefined;
    if (row?.id && row.digest) return { id: row.id, digest: row.digest };
    if (!this.productionSchemaPresent()) return null;
    const production = this.db
      .prepare(
        `SELECT p.id,p.snapshot_digest AS digest
      FROM production_jobs j JOIN production_job_approvals a ON a.production_job_id=j.id
      JOIN generation_preparations p ON p.id=j.preparation_id WHERE j.live_job_id=?`,
      )
      .get(jobId);
    if (typeof production?.id !== 'string' || typeof production.digest !== 'string') return null;
    return { id: production.id, digest: production.digest };
  }
  private readonly db: DatabaseSync;
  private productionComposition = false;
  private productionSchemaPresentCache: boolean | undefined;

  private productionSchemaPresent(): boolean {
    return (this.productionSchemaPresentCache ??= Boolean(
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_job_approvals'",
        )
        .get(),
    ));
  }

  public hasProductionApproval(approvalRequestId: string): boolean {
    return (
      this.productionSchemaPresent() &&
      Boolean(
        this.db
          .prepare('SELECT 1 FROM production_job_approvals WHERE approval_request_id=?')
          .get(approvalRequestId),
      )
    );
  }

  private isProductionLiveJob(jobId: string): boolean {
    if (!this.productionSchemaPresent()) return false;
    const authorization = this.liveAuthorizationRow(jobId);
    return authorization !== null && this.hasProductionApproval(authorization.approvalRequestId);
  }

  public armProductionJob(jobId: string, binding: PreparationBinding): void {
    if (!this.productionComposition) throw new Error('PRODUCTION_TRANSACTION_REQUIRED');
    const job = this.requiredJob(jobId);
    const authorization = this.getLiveJobAuthorization(jobId);
    const intent = this.getGenerationIntent(jobId);
    if (
      job.state !== 'awaiting_approval' ||
      !intent ||
      !authorization ||
      !this.hasProductionApproval(authorization.approvalRequestId)
    ) {
      throw new PersistenceConflictError(
        'PRODUCTION_JOB_NOT_ARMABLE',
        'The production engine job is not awaiting Prepare',
      );
    }
    this.assertGenerationPreparationConflict(binding, intent);
    const bound = this.db
      .prepare(
        `SELECT 1 FROM approval_requests WHERE generation_preparation_id=?
      UNION ALL SELECT 1 FROM production_jobs WHERE preparation_id=? LIMIT 1`,
      )
      .get(binding.id, binding.id);
    if (bound)
      throw new PersistenceConflictError(
        PREPARATION_ALREADY_BOUND,
        'This preparation has already authorized generation',
      );
    const linked = this.db
      .prepare(
        `UPDATE production_jobs SET preparation_id=?,updated_at=?
      WHERE live_job_id=? AND preparation_id IS NULL`,
      )
      .run(binding.id, this.now(), jobId);
    if (linked.changes !== 1)
      throw new PersistenceConflictError(
        'PRODUCTION_JOB_NOT_ARMABLE',
        'The production job is already bound',
      );
    this.db
      .prepare("UPDATE jobs SET state='queued',version=version+1,updated_at=? WHERE id=?")
      .run(this.now(), jobId);
    this.appendEvent(jobId, 'job_queued', 'queued', 0, jobId, {}, this.now());
  }
  private exposurePolicy: LiveExposurePolicy | undefined;

  public configureLiveExposurePolicy(policy: LiveExposurePolicy): void {
    this.exposurePolicy = policy;
  }

  private requiredExposurePolicy(): LiveExposurePolicy {
    if (!this.exposurePolicy)
      throw new PersistenceConflictError(
        'LIVE_EXPOSURE_POLICY_UNAVAILABLE',
        'Live accounting policy is not composed',
      );
    return this.exposurePolicy;
  }

  private readonly deadlineMilliseconds: number;

  private readonly liveDeadlineMilliseconds: number;

  public constructor(
    private readonly databasePath: string,
    private readonly clock: Clock = { now: () => new Date() },
    private readonly options: SqliteStoreOptions = {},
  ) {
    this.deadlineMilliseconds =
      options.deadlineMilliseconds ?? ACTION_ATTEMPT_DEADLINE_MILLISECONDS;
    this.liveDeadlineMilliseconds =
      options.liveDeadlineMilliseconds ?? LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS;
    this.db = new DatabaseSync(databasePath);
    try {
      this.db.exec('PRAGMA foreign_keys = ON');
      this.db.exec('PRAGMA journal_mode = WAL');
      this.db.exec('PRAGMA busy_timeout = 5000');
      this.migrate();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  public close(): void {
    this.db.close();
  }

  /** Supplies the Studio production coordinator with the store's transaction and Shot pins. */
  public connectProductionCoordinator<T>(
    create: (storage: {
      db: DatabaseSync;
      assembly: ReturnType<typeof productionAssemblyReader>;
      transaction: <Result>(work: () => SynchronousResult<Result>) => Result;
      now: () => string;
      materializeShots: (contentId: string, scriptId: string) => StudioShotView[];
      liveCreateUnattempted: (jobId: string) => boolean;
      cancelLiveJob: (jobId: string, correlationId: string) => void;
      reconcileProductionNoCharge: (jobId: string, decisionId: string) => boolean;
    }) => T,
  ): T {
    return create({
      db: this.db,
      assembly: productionAssemblyReader(this.db),
      transaction: (work) => {
        if (this.productionComposition) return this.transaction(work);
        return this.transaction(() => {
          this.productionComposition = true;
          try {
            return runSynchronousProductionWork(work);
          } finally {
            this.productionComposition = false;
          }
        });
      },
      now: () => this.now(),
      materializeShots: (contentId, scriptId) => {
        const explicitScenes = new Set(
          this.listStudioContentShots(contentId).map((shot) => shot.sceneOrder),
        );
        for (const scene of this.getKocScript(scriptId)?.scenes ?? []) {
          if (!explicitScenes.has(scene.order)) {
            this.materializeImplicitShot(contentId, scene.order, scene, this.now());
          }
        }
        return this.listStudioContentShots(contentId).filter((shot) => !shot.archived);
      },
      liveCreateUnattempted: (jobId) => {
        const facts = this.liveExposureFacts(jobId);
        return (
          facts.identityValid &&
          facts.allAttemptsNotStarted &&
          (facts.execution === 'absent' || facts.execution === 'prepared') &&
          (facts.ledger === 'absent' || facts.ledger === 'in_flight') &&
          !facts.phases.includes('external_side_effect_started')
        );
      },
      cancelLiveJob: (jobId, correlationId) => {
        this.requestCancellation(jobId, correlationId);
      },
      reconcileProductionNoCharge: (jobId, decisionId) =>
        this.reconcileProductionNoCharge(jobId, decisionId),
    });
  }
  /** Control-plane-only repository; transports never receive this capability. */
  public generationPreparations(): GenerationPreparationRepository {
    return new GenerationPreparationRepository(this.db, () => this.now());
  }
  /** Checks durable retry lineage independently of job-list pagination or state. */
  public hasRetryChild(jobId: string): boolean {
    return (
      this.db.prepare('SELECT 1 FROM jobs WHERE retry_of_job_id = ? LIMIT 1').get(jobId) !==
      undefined
    );
  }
  /** Reads the committed request identity for authoritative enqueue replay. */
  public findCommittedClientRequest(clientRequestId: string) {
    const row = this.db
      .prepare(
        'SELECT job_id, operation, request_digest FROM client_requests WHERE client_request_id = ?',
      )
      .get(clientRequestId) as
      { job_id: string; operation: string; request_digest: string } | undefined;
    return row
      ? { jobId: row.job_id, operation: row.operation, requestDigest: row.request_digest }
      : null;
  }
  /** Internal coherent snapshot; no route or MCP exposure. */
  public readDirectorSourceBatches(contentId: string) {
    return this.transaction(() => new DirectorSourceRepository(this.db).read(contentId));
  }
  /** Bounded historical QC summaries; no cache validation or product writes (I4 A1). */
  public readTechnicalQcResults(input: TechnicalQcResultQuery) {
    return this.transaction(() => readTechnicalQcResults(this.db, input));
  }
  private segmentIntelligenceRepository() {
    return new StudioSegmentIntelligenceRepository(
      this.db,
      this.editorRepository(),
      {
        getContent: this.getStudioContent.bind(this),
        getScript: this.getKocScript.bind(this),
        getShot: this.getStudioShot.bind(this),
      },
      () => this.now(),
      this.options.segmentIntelligenceBarrierForTesting,
    );
  }
  public evaluateSegmentIntelligence(input: SegmentIntelligencePins) {
    return this.transaction(() => this.segmentIntelligenceRepository().evaluate(input));
  }
  public readStudioShotRepairContext(input: { contentId: string; shotId: string }) {
    return this.transaction(() =>
      this.segmentIntelligenceRepository().readShotRepairContext(input),
    );
  }
  public readSegmentIntelligence(input: SegmentIntelligenceRead) {
    return this.transaction(() => this.segmentIntelligenceRepository().read(input));
  }
  /** A repository on this same connection, never an application-owned SQLite opener. */
  public renderRepository(): StudioRenderRepository {
    return new StudioRenderRepository(
      this.db,
      (fn) => this.transaction(fn),
      () => this.now(),
      (input) => studioMediaExportRelativePath(input),
      (projectId) => this.getStudioProjectStorage(projectId),
    );
  }
  public getDerivedManagedAssetStorage(assetId: string) {
    const row = this.db
      .prepare(
        'SELECT project_id,sha256,mime_type,internal_relative_path,spec_digest FROM studio_derived_assets WHERE id=?',
      )
      .get(assetId);
    return row
      ? {
          projectId: String(row.project_id),
          sha256: String(row.sha256),
          mimeType: String(row.mime_type),
          internalRelativePath: String(row.internal_relative_path),
          specDigest: String(row.spec_digest),
        }
      : null;
  }

  private editorRepository(): StudioEditorRepository {
    return new StudioEditorRepository(
      this.db,
      this,
      (operation) => this.transaction(operation),
      () => this.now(),
      this.options.editorBarrierForTesting,
    );
  }

  public workflowSourceProbe(identity: QCAnalysisIdentityV1) {
    return new StudioQCRepository(this.db).getVerifiedSourceProbe(identity);
  }
  /** Internal host factory; no transport, fixture-gate or generic transaction changes. */
  public workflowRepository(options: {
    verifyEvidenceArtifact: (e: QCEvidenceArtifactV1) => boolean;
    barrier?: (phase: string) => void;
  }) {
    const editor = this.editorRepository();
    const verifyPins = (request: WorkflowRunStartV1) => {
      const m = request.manifest,
        content = this.getStudioContent(m.contentId),
        script = content ? this.getKocScript(content.scriptId) : null;
      function stale(): never {
        throw new WorkflowRuntimeError('WORKFLOW_INPUT_STALE');
      }
      if (
        !content ||
        !script ||
        content.projectId !== m.projectId ||
        content.revision !== m.inputSnapshot.contentRevision ||
        script.revision !== m.inputSnapshot.scriptRevision
      )
        stale();
      const qc = new StudioQCRepository(this.db);
      for (const i of request.executionInput.items) {
        const probe = qc.getVerifiedSourceProbe(i.identity);
        editor.validateWorkflowSourceRange(i.ownerId, {
          ...i.clipRange,
          probeProfileDigest: probe.profileDigest,
          sha256: i.asset.sha256,
          streams: probe.streams.map((s) => s.index),
        });
        const owner = this.db
          .prepare(
            'SELECT o.*,w.workspace_id FROM studio_edit_content_owners o JOIN studio_edit_owners w ON w.id=o.owner_id WHERE owner_id=? AND w.archived_at IS NULL',
          )
          .get(i.ownerId) as
          | {
              content_id: string;
              workspace_id: string;
              scope: string;
              scene_order: number;
              stored_shot_id: string | null;
              canonical_discriminator: string;
            }
          | undefined;
        if (
          owner?.content_id !== m.contentId ||
          owner.workspace_id !== m.workspaceId ||
          owner.scope !== 'shot' ||
          owner.scene_order !== i.intent.scope.sceneOrder ||
          i.intent.scope.scriptRevision !== m.inputSnapshot.scriptRevision ||
          i.intent.scope.contentRevision !== m.inputSnapshot.contentRevision
        )
          stale();
        let resolvedTarget: StudioShotOwner;
        try {
          resolvedTarget = this.resolveShotOwner(
            m.contentId,
            owner.scene_order,
            i.intent.scope.shotId === 'legacy_primary' ? null : i.intent.scope.shotId,
          );
        } catch {
          stale();
        }
        if (
          i.intent.scope.shotId === 'legacy_primary' &&
          owner.canonical_discriminator !== 'legacy_primary'
        )
          stale();
        const expectedDiscriminator =
          resolvedTarget.kind === 'shot' ? resolvedTarget.shotId : 'legacy_primary';
        if (owner.canonical_discriminator !== expectedDiscriminator) stale();
        const provenanceByShotId = new Map<string, { sceneOrder: number; shotSpecId: string }>();
        let hasProvenance = false;
        const provenanceRows = this.db
          .prepare(
            "SELECT safe_payload_json FROM audit_events WHERE operation = 'studio_script_import_shot_specs' AND subject_id = ? ORDER BY rowid ASC",
          )
          .all(m.contentId);
        const object = (v: unknown): v is Record<string, unknown> =>
          v !== null && typeof v === 'object' && !Array.isArray(v);
        const positiveInteger = (v: unknown): v is number =>
          typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
        for (const row of provenanceRows) {
          let payload: unknown;
          try {
            payload = JSON.parse(String(row.safe_payload_json)) as unknown;
          } catch {
            stale();
          }
          if (
            !object(payload) ||
            Object.keys(payload).sort().join(',') !==
              'revision,schemaVersion,shotSpecs,sourceDigest,strategy' ||
            payload.schemaVersion !== 1 ||
            !positiveInteger(payload.revision) ||
            payload.revision > m.inputSnapshot.scriptRevision ||
            !['replace', 'append'].includes(String(payload.strategy)) ||
            typeof payload.sourceDigest !== 'string' ||
            !/^[0-9a-f]{64}$/u.test(payload.sourceDigest) ||
            !Array.isArray(payload.shotSpecs) ||
            payload.shotSpecs.length === 0
          )
            stale();
          if (payload.strategy === 'replace') provenanceByShotId.clear();
          hasProvenance = true;
          for (const entry of payload.shotSpecs) {
            if (
              !object(entry) ||
              Object.keys(entry).sort().join(',') !==
                'sceneOrder,shotId,shotOrder,shotSpecId,sourceSceneOrder' ||
              typeof entry.shotId !== 'string' ||
              !/^studio_shot_[0-9a-f]{32}$/u.test(entry.shotId) ||
              !positiveInteger(entry.sceneOrder) ||
              !positiveInteger(entry.sourceSceneOrder) ||
              !positiveInteger(entry.shotOrder) ||
              entry.shotSpecId !==
                `shs_${payload.sourceDigest.slice(0, 16)}_${String(entry.sourceSceneOrder)}_${String(entry.shotOrder)}`
            )
              stale();
            provenanceByShotId.set(entry.shotId, {
              sceneOrder: entry.sceneOrder,
              shotSpecId: entry.shotSpecId,
            });
          }
        }
        const shot = this.resolvedShot({
          contentId: m.contentId,
          sceneOrder: owner.scene_order,
          shotId: owner.stored_shot_id,
        });
        if (hasProvenance) {
          const bound = shot ? provenanceByShotId.get(shot.shotId) : undefined;
          if (
            !shot ||
            bound?.sceneOrder !== owner.scene_order ||
            i.intent.shotSpecId !== bound.shotSpecId
          )
            stale();
        } else if (
          i.intent.shotSpecId.startsWith('shs_') ||
          i.intent.shotSpecId !== owner.canonical_discriminator
        )
          stale();
        if (
          (shot?.contentRevision ?? script.revision) !== i.intent.shotSpecRevision ||
          shot?.archived
        )
          stale();
        const scene = script.scenes.find((s) => s.order === owner.scene_order);
        const snapshot = {
          durationSeconds: shot?.durationSeconds ?? scene?.durationSeconds,
          visualDescription: shot?.visualDescription ?? scene?.description,
          dialogue:
            shot?.dialogue ?? content.sceneDetails?.[String(owner.scene_order)]?.dialogue ?? '',
        };
        const spec = m.inputSnapshot.shotSpecs.find((s) => s.ownerId === i.ownerId);
        if (!spec || workflowJson(snapshot) !== workflowJson(spec.snapshot)) stale();
        for (const binding of i.sourceBindings) {
          const segment = this.db
            .prepare('SELECT revision,archived_at FROM studio_segments WHERE id=?')
            .get(binding.segmentId ?? '') as
            { revision: number; archived_at: string | null } | undefined;
          if (segment?.revision !== binding.segmentRevision || segment?.archived_at !== null)
            stale();
          if (
            !binding.segmentId ||
            !binding.segmentRevision ||
            workflowJson(
              editor.proposalSourceBinding(binding.segmentId, binding.segmentRevision),
            ) !== workflowJson(binding)
          )
            stale();
          const pin = m.inputSnapshot.segments.find((s) => s.segmentId === binding.segmentId);
          if (pin?.revision !== binding.segmentRevision || pin.digest !== workflowHash(binding))
            stale();
        }
        for (const choice of m.inputSnapshot.shotChoiceRevisions) {
          const row = this.db
            .prepare('SELECT revision FROM studio_take_choices WHERE owner_id=?')
            .get(choice.ownerId) as { revision: number } | undefined;
          if (row?.revision !== choice.revision) stale();
        }
        if (i.target) {
          const a = editor.read({ kind: 'assembly', id: i.target.assemblyId }),
            t = editor.read({ kind: 'timeline', id: i.target.timelineId });
          if (
            !a ||
            !t ||
            a.revision !== i.target.assemblyRevision ||
            t.revision !== i.target.timelineRevision ||
            workflowHash(t.data.document) !== i.target.documentDigest
          )
            stale();
        }
      }
    };
    return new StudioWorkflowRepository(this.db, this.clock, editor, { ...options, verifyPins });
  }

  public editorImports() {
    return new EditorImportRepository(
      this.db,
      (work) => this.transaction(work),
      () => this.now(),
      (commandId, action, assetId, details) =>
        this.recordAudit(commandId, action, assetId, details),
    );
  }
  public getImportedManagedAssetStorage(assetId: string) {
    return this.editorImports().storage(assetId);
  }

  public editorCreate(input: EditorCreate, correlationId: string) {
    // The caller-supplied probe path stays test-only and trusted-fixture-only (M07 2a). Production
    // registration goes through `editorRegisterProbedSource`, which only the ready adapter reaches.
    if (
      input.kind === 'generatedSource' &&
      (!this.options.editorFixturesForTesting || input.probe.evidence !== 'trusted_fixture')
    )
      throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    return this.editorRepository().create(input, correlationId);
  }

  public editorImportFixture(input: EditorImportFixture, correlationId: string) {
    if (!this.options.editorFixturesForTesting || input.probe.evidence !== 'trusted_fixture')
      throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    return this.editorRepository().create(input, correlationId, true);
  }

  /**
   * M07 2a production source registration. Not on any transport schema: the application calls it
   * with a probe document its ready ffprobe adapter produced, after re-verifying the asset bytes.
   */
  public editorRegisterProbedSource(
    input: Extract<EditorCreate, { kind: 'generatedSource' }>,
    correlationId: string,
  ) {
    if (input.probe.evidence !== 'ffprobe') throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    return this.editorRepository().registerProbedSource(input, correlationId);
  }

  public editorGeneratedSourceForAsset(assetId: string) {
    return this.editorRepository().generatedSourceForAsset(assetId);
  }

  public editorRead(input: EditorRead) {
    return this.editorRepository().read(input);
  }
  public editorReadFilmPaged(input: EditorRead, hooks: EditorFilmReadHooks) {
    return this.editorRepository().readFilmPaged(input, hooks);
  }
  public editorRenderRead<T>(
    operation: (read: (input: EditorRead) => EditorRecord | null) => T,
  ): T {
    const repository = this.editorRepository();
    repository.enableRenderReadCache();
    return this.transaction(() => operation((input) => repository.read(input)));
  }
  /** M07 2b-i: the content editor's library read model. Reads only. */
  public editorLibrary(contentId: string) {
    return {
      ...this.editorRepository().library(contentId),
      importedSources: this.editorImports().list(contentId),
    };
  }
  public editorPreviewAudioSource(contentId: string, sourceId: string) {
    return this.editorRepository().previewAudioSource(contentId, sourceId);
  }
  public editorCommand(input: EditorCommand, correlationId: string) {
    return this.editorRepository().command(input, correlationId);
  }
  public editorRootCommand(input: EditorRootCommand, correlationId: string) {
    return this.editorRepository().rootCommand(input, correlationId);
  }
  public editorDraftBatch(
    command: Parameters<DraftBatchPort['editorDraftBatch']>[0],
    apply: Parameters<DraftBatchPort['editorDraftBatch']>[1],
    correlationId: string,
  ) {
    return this.editorRepository().draftBatch(command, apply, correlationId);
  }
  public editorProposalCreate(input: EditorProposalCreate, correlationId: string) {
    if (!this.options.editorFixturesForTesting) throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    const registrations = new Map<string, 'technical' | 'semantic'>([
      ['synthetic_technical:synthetic_technical:1', 'technical'],
      ['synthetic_semantic:synthetic_semantic:1', 'semantic'],
    ]);
    const producer = input.proposal.producer;
    const basis = registrations.get(
      `${producer.kind}:${producer.name}:${String(producer.version)}`,
    );
    if (!basis) throw new EditorError('EDITOR_PROPOSAL_INVALID');
    return this.editorRepository().createProposal(input, correlationId, basis);
  }
  public editorProposalSourceBinding(segmentId: string, revision: number) {
    if (!this.options.editorFixturesForTesting) throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    return this.editorRepository().proposalSourceBinding(segmentId, revision);
  }

  public acquireChromeOwnership(
    resourceId: string,
    owner: string,
    leaseMilliseconds: number,
  ): ChromeOwnership | null {
    return this.transaction(() => {
      const now = this.now();
      const previous = this.db
        .prepare(
          'SELECT owner, epoch, expires_at FROM chrome_attachment_owners WHERE resource_id = ?',
        )
        .get(resourceId) as { owner: string; epoch: number; expires_at: string } | undefined;
      if (previous) {
        if (previous.expires_at > now) return null;
        // R1: expiry of infrastructure ownership alone cannot fence an active old job.
        const oldLiveLease = this.db
          .prepare(
            `SELECT 1 FROM worker_leases l JOIN jobs j ON j.id = l.job_id
          WHERE l.owner = ? AND l.expires_at > ? AND j.execution_class = ? LIMIT 1`,
          )
          .get(previous.owner, now, LIVE_GOOGLE_FLOW);
        if (oldLiveLease) return null;
      }
      const epoch = (previous?.epoch ?? 0) + 1;
      const expires = new Date(this.clock.now().getTime() + leaseMilliseconds).toISOString();
      this.db
        .prepare(
          `INSERT INTO chrome_attachment_owners
        (resource_id, owner, epoch, acquired_at, heartbeat_at, expires_at, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?) ON CONFLICT(resource_id) DO UPDATE SET
        owner = excluded.owner, epoch = excluded.epoch, acquired_at = excluded.acquired_at,
        heartbeat_at = excluded.heartbeat_at, expires_at = excluded.expires_at,
        revision = chrome_attachment_owners.revision + 1, updated_at = excluded.updated_at`,
        )
        .run(resourceId, owner, epoch, now, now, expires, now, now);
      return { resourceId, owner, epoch };
    });
  }

  public assertChromeOwnership(ownership: ChromeOwnership): void {
    const valid = this.db
      .prepare(
        `SELECT 1 FROM chrome_attachment_owners
      WHERE resource_id = ? AND owner = ? AND epoch = ? AND expires_at > ?`,
      )
      .get(ownership.resourceId, ownership.owner, ownership.epoch, this.now());
    if (!valid)
      throw new PersistenceError('CHROME_OWNER_FENCED', 'Chrome attachment ownership lost');
  }

  public heartbeatChromeOwnership(ownership: ChromeOwnership, leaseMilliseconds: number): void {
    this.transaction(() => {
      this.assertChromeOwnership(ownership);
      const now = this.now();
      const expires = new Date(this.clock.now().getTime() + leaseMilliseconds).toISOString();
      this.db
        .prepare(
          `UPDATE chrome_attachment_owners SET heartbeat_at = ?, expires_at = ?,
        revision = revision + 1, updated_at = ? WHERE resource_id = ? AND owner = ? AND epoch = ?`,
        )
        .run(now, expires, now, ownership.resourceId, ownership.owner, ownership.epoch);
    });
  }

  public releaseChromeOwnership(ownership: ChromeOwnership): void {
    this.transaction(() => {
      // A stale release must never touch the successor's lease.
      const now = this.now();
      this.db
        .prepare(
          `UPDATE chrome_attachment_owners SET expires_at = ?, revision = revision + 1,
        updated_at = ? WHERE resource_id = ? AND owner = ? AND epoch = ?`,
        )
        .run(now, now, ownership.resourceId, ownership.owner, ownership.epoch);
    });
  }

  /** Internal Prepare cleanup acknowledgement; a stale/expired token never confirms release. */
  public releaseChromeOwnershipConfirmed(ownership: ChromeOwnership): boolean {
    return this.transaction(() => {
      const now = this.now();
      const result = this.db
        .prepare(
          `UPDATE chrome_attachment_owners SET expires_at=?,
        revision=revision+1,updated_at=? WHERE resource_id=? AND owner=? AND epoch=? AND expires_at>?`,
        )
        .run(now, now, ownership.resourceId, ownership.owner, ownership.epoch, now);
      return Number(result.changes) === 1;
    });
  }

  public migrationVersions(): number[] {
    return (
      this.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{
        version: number;
      }>
    ).map((row) => row.version);
  }

  public createProject(name: string, correlationId: string): ProjectView {
    const projectId = id('project');
    const now = this.now();
    this.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO projects (id, contract_version, name, created_at, updated_at) VALUES (?, 1, ?, ?, ?)',
        )
        .run(projectId, name, now, now);
      this.insertProjectStorage(projectId, now);
      this.audit(
        correlationId,
        'mcp_or_local',
        'projects_create',
        projectId,
        { nameLength: name.length },
        now,
      );
    });
    return { id: projectId, contractVersion: 1, name, createdAt: now, updatedAt: now };
  }

  public listProjects(): ProjectView[] {
    return (
      this.db.prepare('SELECT * FROM projects ORDER BY created_at, id').all() as Array<{
        id: string;
        contract_version: 1;
        name: string;
        created_at: string;
        updated_at: string;
      }>
    ).map((row) => ({
      id: row.id,
      contractVersion: 1,
      name: row.name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  public getProject(projectId: string): ProjectView | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as
      { id: string; name: string; created_at: string; updated_at: string } | undefined;
    return row
      ? {
          id: row.id,
          contractVersion: 1,
          name: row.name,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }
      : null;
  }

  public createStudioProject(
    fields: {
      name: string;
      targetFormat: string;
      channel: KocChannelProfileFields;
      character: {
        characterId: string | null;
        name: string;
        invariantTraits: string;
        canonical: { sha256: string; mimeType: string; sizeBytes: number };
      };
    },
    correlationId: string,
  ): StudioProjectView {
    const projectId = id('project');
    const profileId = id('koc_profile');
    const referenceId = id('koc_reference');
    const characterId = fields.character.characterId ?? id('studio_character');
    const now = this.now();
    this.transaction(() => {
      if (fields.character.characterId) {
        const character = this.db
          .prepare('SELECT id FROM studio_characters WHERE id = ?')
          .get(characterId);
        if (!character)
          throw new PersistenceConflictError(
            STUDIO_CHARACTER_NOT_FOUND,
            'The selected character no longer exists',
          );
      }
      this.db
        .prepare(
          'INSERT INTO projects (id, contract_version, name, created_at, updated_at) VALUES (?, 1, ?, ?, ?)',
        )
        .run(projectId, fields.name, now, now);
      this.insertProjectStorage(projectId, now);
      this.db
        .prepare(
          `INSERT INTO koc_channel_profiles (
             id, project_id, contract_version, profile_name, platform, language, aspect_ratio,
             speaking_voice, target_audience, channel_topics_json, tone, call_to_action,
             brand_rules_json, prohibited_claims_json, revision, created_at, updated_at
           ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          profileId,
          projectId,
          fields.channel.profileName,
          fields.channel.platform,
          fields.channel.language,
          fields.targetFormat,
          fields.channel.speakingVoice,
          fields.channel.targetAudience,
          JSON.stringify(fields.channel.channelTopics),
          fields.channel.tone,
          fields.channel.callToAction,
          JSON.stringify(fields.channel.brandRules),
          JSON.stringify(fields.channel.prohibitedClaims),
          now,
          now,
        );
      this.db
        .prepare(
          `INSERT INTO koc_references (
             id, project_id, profile_id, contract_version, label, kind, asset_sha256, mime_type,
             size_bytes, orchestrator_visibility, notes, revision, created_at, updated_at
           ) VALUES (?, ?, ?, 1, ?, 'character', ?, ?, ?, 'private', '', 1, ?, ?)`,
        )
        .run(
          referenceId,
          projectId,
          profileId,
          fields.character.name,
          fields.character.canonical.sha256,
          fields.character.canonical.mimeType,
          fields.character.canonical.sizeBytes,
          now,
          now,
        );
      if (!fields.character.characterId) {
        this.db
          .prepare(
            `INSERT INTO studio_characters (
               id, contract_version, name, invariant_traits, revision, created_at, updated_at
             ) VALUES (?, 1, ?, ?, 1, ?, ?)`,
          )
          .run(characterId, fields.character.name, fields.character.invariantTraits, now, now);
      }
      this.db
        .prepare(
          `INSERT INTO studio_project_identity (
             project_id, channel_profile_id, character_id, canonical_reference_id, target_format,
             revision, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(projectId, profileId, characterId, referenceId, fields.targetFormat, now, now);
      this.db
        .prepare(
          `INSERT INTO studio_project_metadata (
             project_id, description, compatibility_profile_id, created_at, updated_at
           ) VALUES (?, '', ?, ?, ?)`,
        )
        .run(projectId, profileId, now, now);
      this.db
        .prepare(
          `INSERT INTO studio_project_characters (
             project_id, character_id, canonical_reference_id, is_main, created_at
           ) VALUES (?, ?, ?, 1, ?)`,
        )
        .run(projectId, characterId, referenceId, now);
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_projects_create',
        projectId,
        { revision: 1 },
        now,
      );
    });
    const created = this.getStudioProject(projectId);
    if (!created)
      throw new PersistenceError(
        STUDIO_PROJECT_INCOMPLETE,
        'The Studio project could not be read back',
      );
    return created;
  }

  public createStudioWorkspace(
    fields: {
      name: string;
      description: string;
      compatibilityProfile: KocChannelProfileFields;
      providerLink: {
        providerId: string;
        providerProjectId: string;
        providerProjectName: string;
        providerProjectUrl: string;
      } | null;
    },
    correlationId: string,
  ): StudioProjectView {
    const projectId = id('project');
    const profileId = id('koc_profile');
    const now = this.now();
    this.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO projects (id, contract_version, name, created_at, updated_at) VALUES (?, 1, ?, ?, ?)',
        )
        .run(projectId, fields.name, now, now);
      this.insertProjectStorage(projectId, now);
      const profile = fields.compatibilityProfile;
      this.db
        .prepare(
          `INSERT INTO koc_channel_profiles (
             id, project_id, contract_version, profile_name, platform, language, aspect_ratio,
             speaking_voice, target_audience, channel_topics_json, tone, call_to_action,
             brand_rules_json, prohibited_claims_json, revision, created_at, updated_at
           ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          profileId,
          projectId,
          profile.profileName,
          profile.platform,
          profile.language,
          profile.aspectRatio,
          profile.speakingVoice,
          profile.targetAudience,
          JSON.stringify(profile.channelTopics),
          profile.tone,
          profile.callToAction,
          JSON.stringify(profile.brandRules),
          JSON.stringify(profile.prohibitedClaims),
          now,
          now,
        );
      this.db
        .prepare(
          `INSERT INTO studio_project_metadata (
             project_id, description, compatibility_profile_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(projectId, fields.description, profileId, now, now);
      if (fields.providerLink) {
        this.db
          .prepare(
            `INSERT INTO project_provider_links (
               project_id, provider_id, provider_project_id, provider_project_name,
               provider_project_url, mirror_provenance, revision, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, 'never_synced', 1, ?, ?)`,
          )
          .run(
            projectId,
            fields.providerLink.providerId,
            fields.providerLink.providerProjectId,
            fields.providerLink.providerProjectName,
            fields.providerLink.providerProjectUrl,
            now,
            now,
          );
      }
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_workspaces_create',
        projectId,
        { revision: 1 },
        now,
      );
    });
    const created = this.getStudioProject(projectId);
    if (!created)
      throw new PersistenceError(
        STUDIO_PROJECT_INCOMPLETE,
        'The Studio workspace could not be read back',
      );
    return created;
  }

  public listStudioProjects(): StudioProjectView[] {
    return (
      this.db
        .prepare(
          `SELECT p.id
             FROM projects p JOIN studio_project_metadata m ON m.project_id = p.id
            ORDER BY p.updated_at DESC, p.id`,
        )
        .all() as Array<{ id: string }>
    ).flatMap((row) => {
      const project = this.getStudioProject(row.id);
      return project ? [project] : [];
    });
  }

  public getStudioProject(projectId: string): StudioProjectView | null {
    const row = this.db
      .prepare(
        `SELECT p.id AS project_id, p.name AS project_name, p.updated_at AS project_updated_at,
                m.description,
                (SELECT COUNT(*) FROM studio_workspace_content_items x WHERE x.project_id = p.id) AS content_count
           FROM projects p LEFT JOIN studio_project_metadata m ON m.project_id = p.id
          WHERE p.id = ?`,
      )
      .get(projectId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const characters = this.listStudioCharacters(projectId);
    const main = characters.find((character) => character.isMain) ?? null;
    return {
      contractVersion: 1,
      projectId,
      projectName: row.project_name as string,
      description: typeof row.description === 'string' ? row.description : '',
      targetFormat: null,
      channel: null,
      character: main,
      characters,
      contentCount: Number(row.content_count),
      completedContentCount: 0,
      updatedAt: row.project_updated_at as string,
      providerLink: this.getProjectProviderLink(projectId),
    };
  }

  public listStudioCharacters(projectId?: string): StudioCharacterView[] {
    const rows = projectId
      ? (this.db
          .prepare(
            `SELECT c.*, i.project_id, i.canonical_reference_id, i.is_main,
                    (SELECT COUNT(*) FROM studio_project_characters x WHERE x.character_id = c.id) AS project_count
               FROM studio_characters c
               JOIN studio_project_characters i ON i.character_id = c.id
              WHERE i.project_id = ?
              ORDER BY i.is_main DESC, i.created_at, c.id`,
          )
          .all(projectId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT c.*, i.project_id, i.canonical_reference_id, i.is_main,
                    (SELECT COUNT(*) FROM studio_project_characters x WHERE x.character_id = c.id) AS project_count
               FROM studio_characters c
               JOIN studio_project_characters i ON i.character_id = c.id
              WHERE i.project_id = (
                SELECT MIN(x.project_id) FROM studio_project_characters x WHERE x.character_id = c.id
              )
              ORDER BY c.updated_at DESC, c.id`,
          )
          .all() as Array<Record<string, unknown>>);
    return rows.map((row) => this.studioCharacterRow(row));
  }

  public getStudioCharacter(characterId: string, projectId?: string): StudioCharacterView | null {
    return (
      this.listStudioCharacters(projectId).find((character) => character.id === characterId) ?? null
    );
  }

  public createStudioCharacter(
    fields: { projectId: string; name: string; invariantTraits: string },
    stored: {
      assetId: string;
      sha256: string;
      mimeType: string;
      sizeBytes: number;
      internalRelativePath: string;
      createdAt: string;
    },
    correlationId: string,
  ): StudioCharacterView {
    const characterId = id('studio_character');
    const referenceId = id('koc_reference');
    this.transaction(() => {
      const metadata = this.db
        .prepare(
          'SELECT compatibility_profile_id FROM studio_project_metadata WHERE project_id = ?',
        )
        .get(fields.projectId) as { compatibility_profile_id: string } | undefined;
      if (!metadata)
        throw new PersistenceConflictError(
          STUDIO_PROJECT_INCOMPLETE,
          'The Studio workspace no longer exists',
        );
      const first = !this.db
        .prepare('SELECT 1 FROM studio_project_characters WHERE project_id = ? LIMIT 1')
        .get(fields.projectId);
      this.db
        .prepare(
          `INSERT INTO koc_references (
             id, project_id, profile_id, contract_version, label, kind, asset_sha256, mime_type,
             size_bytes, orchestrator_visibility, notes, revision, created_at, updated_at
           ) VALUES (?, ?, ?, 1, ?, 'character', ?, ?, ?, 'private', '', 1, ?, ?)`,
        )
        .run(
          referenceId,
          fields.projectId,
          metadata.compatibility_profile_id,
          fields.name,
          stored.sha256,
          stored.mimeType,
          stored.sizeBytes,
          stored.createdAt,
          stored.createdAt,
        );
      this.db
        .prepare(
          `INSERT INTO external_managed_assets (
             id, project_id, reference_id, sha256, mime_type, size_bytes, source_name, label,
             internal_relative_path, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'Character canonical image', ?, ?, ?)`,
        )
        .run(
          stored.assetId,
          fields.projectId,
          referenceId,
          stored.sha256,
          stored.mimeType,
          stored.sizeBytes,
          fields.name,
          stored.internalRelativePath,
          stored.createdAt,
        );
      this.db
        .prepare(
          `INSERT INTO studio_characters (
             id, contract_version, name, invariant_traits, revision, created_at, updated_at
           ) VALUES (?, 1, ?, ?, 1, ?, ?)`,
        )
        .run(characterId, fields.name, fields.invariantTraits, stored.createdAt, stored.createdAt);
      this.db
        .prepare(
          `INSERT INTO studio_project_characters (
             project_id, character_id, canonical_reference_id, is_main, created_at
           ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(fields.projectId, characterId, referenceId, first ? 1 : 0, stored.createdAt);
      this.db
        .prepare(
          `INSERT INTO studio_project_library_items (
             project_id, asset_id, asset_origin, label, kind, created_at
           ) VALUES (?, ?, 'external', ?, 'character', ?)`,
        )
        .run(
          fields.projectId,
          stored.assetId,
          this.availableLibraryLabel(fields.projectId, fields.name),
          stored.createdAt,
        );
      this.db
        .prepare('UPDATE projects SET updated_at = ? WHERE id = ?')
        .run(stored.createdAt, fields.projectId);
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_characters_create',
        characterId,
        { referenceCount: 1 },
        stored.createdAt,
      );
    });
    const created = this.getStudioCharacter(characterId, fields.projectId);
    if (!created)
      throw new PersistenceError(STUDIO_CHARACTER_NOT_FOUND, 'The character was not read back');
    return created;
  }

  public addStudioCharacterLook(
    characterId: string,
    projectId: string,
    referenceId: string,
    correlationId: string,
  ): StudioCharacterView {
    const now = this.now();
    this.transaction(() => {
      const identity = this.db
        .prepare(
          'SELECT character_id FROM studio_project_characters WHERE project_id = ? AND character_id = ?',
        )
        .get(projectId, characterId);
      const reference = this.db
        .prepare('SELECT id FROM koc_references WHERE id = ? AND project_id = ?')
        .get(referenceId, projectId);
      if (!identity || !reference)
        throw new PersistenceConflictError(
          STUDIO_CHARACTER_NOT_FOUND,
          'The character or image is not available in this project',
        );
      const inserted = this.db
        .prepare(
          `INSERT OR IGNORE INTO studio_character_looks (
             character_id, project_id, reference_id, created_at
           ) VALUES (?, ?, ?, ?)`,
        )
        .run(characterId, projectId, referenceId, now);
      if (Number(inserted.changes) > 0) {
        this.db
          .prepare(
            'UPDATE studio_characters SET revision = revision + 1, updated_at = ? WHERE id = ?',
          )
          .run(now, characterId);
      }
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_character_look_add',
        characterId,
        { referenceCount: this.listStudioCharacterLookIds(characterId).length },
        now,
      );
    });
    const updated = this.getStudioCharacter(characterId, projectId);
    if (!updated)
      throw new PersistenceError(
        STUDIO_CHARACTER_NOT_FOUND,
        'The character could not be read back',
      );
    return updated;
  }

  public importStudioScript(
    fields: StudioScriptImportCommit,
    correlationId: string,
  ): KocScriptView {
    const now = this.now();
    this.transaction(() => {
      let sourceDigest: string | undefined;
      if (fields.sourceText !== undefined) {
        const invalidSource = (): never => {
          throw new PersistenceConflictError(
            'STUDIO_SCRIPT_IMPORT_INVALID',
            'Source text does not match committed scenes',
          );
        };
        let parsed: unknown;
        try {
          const text = fields.sourceText.replace(/^\uFEFF/u, '').trim();
          const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(text);
          parsed = JSON.parse(fenced ? (fenced[1]?.trim() ?? '') : text) as unknown;
        } catch {
          invalidSource();
        }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) invalidSource();
        if (fields.scenes.some((scene) => scene.shots !== undefined)) {
          const defaultedString = (value: unknown): string => {
            if (value === undefined) return '';
            if (typeof value !== 'string') return invalidSource();
            return value;
          };
          const compileSceneDescription = (text: string): string => {
            if (text.length <= 500) return text;
            let result = '';
            for (const character of text) {
              if (result.length + character.length > 500) break;
              result += character;
            }
            return result;
          };
          const source = parsed as Record<string, unknown>;
          if (
            source.schema_version !== 'echoo-script-v2' ||
            !Array.isArray(source.scenes) ||
            source.scenes.length !== fields.scenes.length
          )
            invalidSource();
          if (
            source.content === null ||
            typeof source.content !== 'object' ||
            Array.isArray(source.content)
          )
            invalidSource();
          const sourceContent = source.content as Record<string, unknown>;
          if (
            typeof sourceContent.title !== 'string' ||
            sourceContent.title !== fields.title ||
            defaultedString(sourceContent.summary) !== fields.summary
          )
            invalidSource();
          for (const scene of fields.scenes) {
            const raw: unknown = (source.scenes as unknown[]).find(
              (candidate) =>
                candidate !== null &&
                typeof candidate === 'object' &&
                !Array.isArray(candidate) &&
                (candidate as Record<string, unknown>).order === scene.sceneOrder,
            );
            if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) invalidSource();
            const value = raw as Record<string, unknown>;
            if (
              value.order !== scene.sceneOrder ||
              defaultedString(value.title) !== scene.title ||
              defaultedString(value.audio_notes) !== scene.audioNotes ||
              !Array.isArray(value.shots) ||
              value.shots.length === 0 ||
              value.shots.length !== scene.shots?.length
            )
              invalidSource();
            const narrative = defaultedString(value.narrative);
            if ((scene.narrative ?? '') !== narrative) invalidSource();
            let totalShotDuration = 0;
            let firstShotOrder = Infinity;
            let firstShotVisualDescription = '';
            for (const shot of scene.shots ?? []) {
              const rawShot: unknown = (value.shots as unknown[]).find(
                (candidate) =>
                  candidate !== null &&
                  typeof candidate === 'object' &&
                  !Array.isArray(candidate) &&
                  (candidate as Record<string, unknown>).order === shot.shotOrder,
              );
              if (rawShot === null || typeof rawShot !== 'object' || Array.isArray(rawShot))
                invalidSource();
              const sourceShot = rawShot as Record<string, unknown>;
              if (
                sourceShot.order !== shot.shotOrder ||
                sourceShot.duration_sec !== shot.durationSeconds ||
                typeof sourceShot.visual_description !== 'string' ||
                sourceShot.visual_description !== shot.visualDescription ||
                defaultedString(sourceShot.camera) !== shot.camera ||
                defaultedString(sourceShot.dialogue) !== shot.dialogue ||
                defaultedString(sourceShot.voice_over) !== shot.voiceOver ||
                defaultedString(sourceShot.on_screen_text) !== shot.onScreenText ||
                defaultedString(sourceShot.storyboard_prompt) !== shot.storyboardPrompt ||
                defaultedString(sourceShot.generation_notes) !== shot.generationNotes
              )
                invalidSource();
              totalShotDuration += shot.durationSeconds;
              if (shot.shotOrder < firstShotOrder) {
                firstShotOrder = shot.shotOrder;
                firstShotVisualDescription = shot.visualDescription;
              }
            }
            if (
              scene.durationSeconds !== totalShotDuration ||
              scene.visualDescription !==
                compileSceneDescription(
                  narrative.trim() !== '' ? narrative : firstShotVisualDescription,
                )
            )
              invalidSource();
          }
        }
        sourceDigest = createHash('sha256').update(fields.sourceText, 'utf8').digest('hex');
      }
      const shotSpecs: Array<{
        shotId: string;
        sceneOrder: number;
        sourceSceneOrder: number;
        shotOrder: number;
        shotSpecId: string;
      }> = [];
      const row = this.db
        .prepare(
          `SELECT s.*, x.project_id AS content_project_id
             FROM koc_scripts s
             JOIN studio_workspace_content_items x ON x.script_id = s.id
            WHERE x.id = ? AND s.id = ?`,
        )
        .get(fields.contentId, fields.scriptId) as Record<string, unknown> | undefined;
      if (!row)
        throw new PersistenceConflictError(
          STUDIO_CONTENT_NOT_FOUND,
          'The content script no longer exists',
        );
      if (Number(row.revision) !== fields.expectedScriptRevision) throw scriptRevisionConflict();
      const existingScenes = asJson<KocScriptScene[]>(String(row.scenes_json));
      const baseOrder = fields.strategy === 'append' ? existingScenes.length : 0;
      const importedScenes = fields.scenes.map((scene, index) => ({
        order: baseOrder + index + 1,
        durationSeconds: scene.durationSeconds,
        description: scene.visualDescription,
      }));
      const nextScenes =
        fields.strategy === 'append' ? [...existingScenes, ...importedScenes] : importedScenes;
      if (nextScenes.length > 100)
        throw new PersistenceConflictError(
          'STUDIO_SCRIPT_SCENE_LIMIT',
          'The imported script would exceed 100 scenes',
        );
      const nextTitle = fields.strategy === 'replace' ? fields.title : String(row.title);
      this.assertScriptTitleAvailable(String(row.project_id), nextTitle, fields.scriptId);
      // M06-2a, design §1.2.3. Replace on a content that has shots: a shot with history stops the
      // whole import by name; shots without history go with the scenes they belong to, below, in
      // this same transaction. A content with no shot — every content before M06-2a — reads zero
      // rows here and replaces exactly as it always did.
      const existingShots =
        fields.strategy === 'replace' ? this.listStudioContentShots(fields.contentId) : [];
      if (fields.strategy === 'replace') this.assertNoEditorOwnerHistory([fields.contentId]);
      if (existingShots.length > 0) {
        const withHistory = existingShots.filter((shot) => this.studioShotHasHistory(shot.shotId));
        if (withHistory.length > 0)
          throw new PersistenceConflictError(
            STUDIO_SCRIPT_REPLACE_HAS_HISTORY,
            `${String(withHistory.length)} shot đã có lịch sử tạo; Echoo không xoá lịch sử đó. Hãy chọn "Thêm vào" hoặc xoá thủ công trước.`,
          );
      }
      const nextRevision = fields.expectedScriptRevision + 1;
      const updated = this.db
        .prepare(
          `UPDATE koc_scripts SET title = ?, brief = ?, scenes_json = ?, revision = ?, updated_at = ?
            WHERE id = ? AND revision = ?`,
        )
        .run(
          nextTitle,
          fields.strategy === 'replace' ? fields.summary : String(row.brief),
          JSON.stringify(nextScenes),
          nextRevision,
          now,
          fields.scriptId,
          fields.expectedScriptRevision,
        );
      if (Number(updated.changes) === 0) throw scriptRevisionConflict();
      if (fields.strategy === 'replace') {
        if (existingShots.length > 0) {
          // History-less by the check above: no target names them and no sidecar frame exists.
          this.db
            .prepare(
              `DELETE FROM studio_shot_generation_drafts
                WHERE shot_id IN (SELECT shot_id FROM studio_shots WHERE content_id = ?)`,
            )
            .run(fields.contentId);
          this.db.prepare('DELETE FROM studio_shots WHERE content_id = ?').run(fields.contentId);
        }
        this.db
          .prepare('DELETE FROM studio_scene_reference_requirements WHERE content_id = ?')
          .run(fields.contentId);
        this.db
          .prepare('DELETE FROM studio_scene_creative_details WHERE content_id = ?')
          .run(fields.contentId);
        this.db
          .prepare('DELETE FROM studio_scene_characters WHERE content_id = ?')
          .run(fields.contentId);
      }
      const insertRequirement = this.db.prepare(
        `INSERT INTO studio_scene_reference_requirements (
           content_id, scene_order, requirement_order, requirement_type, label, description,
           resolved_reference_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      );
      const insertCharacter = this.db.prepare(
        `INSERT OR IGNORE INTO studio_scene_characters (
           content_id, scene_order, character_id, created_at
         ) VALUES (?, ?, ?, ?)`,
      );
      for (const [index, scene] of fields.scenes.entries()) {
        const targetOrder = baseOrder + index + 1;
        this.writeSceneCreativeDetail(fields.contentId, targetOrder, scene, now);
        // `echoo-script-v2`: every v2 scene is written explicit, shot 1 primary (D6). A v1 scene
        // carries no `shots` and writes exactly the rows a v1 import always wrote.
        if (scene.shots) {
          if (this.listStudioShots(fields.contentId, targetOrder).length > 0)
            throw new PersistenceConflictError(
              STUDIO_SHOT_TARGET_CONFLICT,
              `Cảnh ${String(targetOrder)} đã có shot; Echoo không ghi đè.`,
            );
          for (const shot of scene.shots) {
            const shotId = this.insertStudioShot(
              {
                contentId: fields.contentId,
                sceneOrder: targetOrder,
                shotOrder: shot.shotOrder,
                isPrimary: shot.shotOrder === 1,
                durationCompatibility: shot.durationCompatibility,
                visualDescription: shot.visualDescription,
                durationSeconds: shot.durationSeconds,
                camera: shot.camera,
                dialogue: shot.dialogue,
                voiceOver: shot.voiceOver,
                onScreenText: shot.onScreenText,
                storyboardPrompt: shot.storyboardPrompt,
                generationNotes: shot.generationNotes,
              },
              now,
            );
            if (sourceDigest !== undefined)
              shotSpecs.push({
                shotId,
                sceneOrder: targetOrder,
                sourceSceneOrder: scene.sceneOrder,
                shotOrder: shot.shotOrder,
                shotSpecId: `shs_${sourceDigest.slice(0, 16)}_${String(scene.sceneOrder)}_${String(shot.shotOrder)}`,
              });
          }
        }
        for (const [requirementIndex, requirement] of scene.referenceRequirements.entries())
          insertRequirement.run(
            fields.contentId,
            targetOrder,
            requirementIndex + 1,
            requirement.type,
            requirement.label,
            requirement.description,
            now,
            now,
          );
        for (const characterId of new Set(
          fields.acceptedCharacterIdsBySceneOrder[String(scene.sceneOrder)] ?? [],
        )) {
          const owned = this.db
            .prepare(
              'SELECT 1 FROM studio_project_characters WHERE project_id = ? AND character_id = ?',
            )
            .get(String(row.content_project_id), characterId);
          if (!owned)
            throw new PersistenceConflictError(
              STUDIO_CHARACTER_NOT_FOUND,
              'An imported character suggestion is no longer available in this project',
            );
          insertCharacter.run(fields.contentId, targetOrder, characterId, now);
        }
      }
      this.db
        .prepare(
          `UPDATE studio_workspace_content_items SET title = ?, revision = revision + 1, updated_at = ?
            WHERE id = ?`,
        )
        .run(nextTitle, now, fields.contentId);
      this.db
        .prepare('UPDATE projects SET updated_at = ? WHERE id = ?')
        .run(now, String(row.project_id));
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_script_import',
        fields.contentId,
        { revision: nextRevision, sceneCount: importedScenes.length },
        now,
      );
      // Machine-only provenance, append-only through this persistence API. Keep the legacy
      // audit above untouched; its allowlist deliberately strips this operation's payload.
      if (sourceDigest !== undefined && shotSpecs.length > 0) {
        this.db
          .prepare(
            'INSERT INTO audit_events (id, correlation_id, actor, operation, subject_id, safe_payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            id('audit'),
            correlationId,
            'mcp_or_local',
            'studio_script_import_shot_specs',
            fields.contentId,
            JSON.stringify({
              schemaVersion: 1,
              revision: nextRevision,
              strategy: fields.strategy,
              sourceDigest,
              shotSpecs,
            }),
            now,
          );
        // sourceDigest is computed only when sourceText is present in this verified branch.
        const sourceText = fields.sourceText as string;
        new DirectorSourceRepository(this.db).insert({
          content_id: fields.contentId,
          script_id: fields.scriptId,
          script_revision: nextRevision,
          strategy: fields.strategy,
          scene_order_offset: baseOrder,
          source_digest: sourceDigest,
          source_text: sourceText,
          byte_length: Buffer.byteLength(sourceText, 'utf8'),
          created_at: now,
        });
      }
    });
    const imported = this.getKocScript(fields.scriptId);
    if (!imported)
      throw new PersistenceError(STUDIO_CONTENT_NOT_FOUND, 'The imported script was not read back');
    return imported;
  }

  private studioCharacterRow(row: Record<string, unknown>): StudioCharacterView {
    const characterId = row.id as string;
    return {
      contractVersion: 1,
      id: characterId,
      projectId: row.project_id as string,
      name: row.name as string,
      invariantTraits: row.invariant_traits as string,
      canonicalReferenceId: row.canonical_reference_id as string,
      lookReferenceIds: this.listStudioCharacterLookIds(characterId),
      lookAssetIds: (
        this.db
          .prepare(
            'SELECT asset_id FROM studio_character_look_assets WHERE character_id = ? ORDER BY created_at, asset_id',
          )
          .all(characterId) as Array<{ asset_id: string }>
      ).map((item) => item.asset_id),
      projectCount: Number(row.project_count),
      revision: Number(row.revision),
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
      isMain: Number(row.is_main) === 1,
    };
  }

  private listStudioCharacterLookIds(characterId: string): string[] {
    return (
      this.db
        .prepare(
          'SELECT reference_id FROM studio_character_looks WHERE character_id = ? ORDER BY created_at, reference_id',
        )
        .all(characterId) as Array<{ reference_id: string }>
    ).map((row) => row.reference_id);
  }

  public createStudioContent(
    fields: { projectId: string; contentDate: string; title: string; kind: 'image' | 'video' },
    correlationId: string,
  ): StudioContentView {
    return this.createStudioWorkspaceContent(
      {
        ...fields,
        format: {
          kind: fields.kind,
          aspect: '9:16',
          duration: fields.kind === 'video' ? '8s' : null,
          resolution: fields.kind === 'video' ? '720p' : null,
        },
      },
      correlationId,
    );
  }

  /**
   * Creates a whole plan's worth of content, or nothing at all (M06-1c §8.2).
   *
   * **One atomic write.** Thirty days of content is thirty content items, thirty scripts and every
   * scene under them; a partial import would leave a person with a calendar they could neither
   * trust nor finish, and no recovery path expects one. Every insert below is inside the single
   * `BEGIN IMMEDIATE` this method runs in, so a refusal anywhere rolls all of it back.
   *
   * `replace` deletes the project's existing content items **only** when none of them has any
   * generation history. A content item that has been generated against carries durable execution
   * records, and deleting those is not a Studio operation — so the import is refused by name and the
   * person is told how many items stand in the way, rather than having history quietly removed.
   */
  public importStudioPlan(
    fields: {
      projectId: string;
      strategy: 'replace' | 'append';
      days: StudioPlanDayPreview[];
      startDate: string | null;
      acceptedCharacterIdsByContentKey: Record<string, string[]>;
    },
    correlationId: string,
  ): string[] {
    const now = this.now();
    const createdContentIds: string[] = [];
    this.transaction(() => {
      const metadata = this.db
        .prepare(
          'SELECT compatibility_profile_id FROM studio_project_metadata WHERE project_id = ?',
        )
        .get(fields.projectId) as { compatibility_profile_id: string } | undefined;
      if (!metadata)
        throw new PersistenceConflictError(
          STUDIO_PROJECT_INCOMPLETE,
          'The Studio workspace no longer exists',
        );
      const existing = this.db
        .prepare('SELECT id, script_id FROM studio_workspace_content_items WHERE project_id = ?')
        .all(fields.projectId) as Array<{ id: string; script_id: string }>;
      if (fields.strategy === 'replace' && existing.length > 0) {
        this.assertNoEditorOwnerHistory(existing.map((item) => item.id));
        const generated = existing.filter(
          (item) =>
            (
              this.db
                .prepare(
                  'SELECT 1 AS present FROM studio_workspace_generation_links WHERE content_id = ?',
                )
                .get(item.id) as { present: number } | undefined
            )?.present === 1,
        );
        if (generated.length > 0)
          throw new PersistenceConflictError(
            STUDIO_PLAN_REPLACE_HAS_HISTORY,
            `${String(generated.length)} nội dung đã có lịch sử tạo; Echoo không xoá lịch sử đó. Hãy chọn "Thêm vào" hoặc xoá thủ công trước.`,
          );
        for (const item of existing) {
          // M06-2a. A content item reaching this line has no generation link, so its shots (if a
          // v2 script was imported into it) have no job; they leave with the scenes they hang from.
          // A content item with no shot deletes nothing here.
          this.db
            .prepare(
              `DELETE FROM studio_shot_generation_drafts
                WHERE shot_id IN (SELECT shot_id FROM studio_shots WHERE content_id = ?)`,
            )
            .run(item.id);
          this.db.prepare('DELETE FROM studio_shots WHERE content_id = ?').run(item.id);
          this.db
            .prepare('DELETE FROM studio_scene_reference_requirements WHERE content_id = ?')
            .run(item.id);
          this.db
            .prepare('DELETE FROM studio_scene_creative_details WHERE content_id = ?')
            .run(item.id);
          this.db.prepare('DELETE FROM studio_scene_characters WHERE content_id = ?').run(item.id);
          this.db.prepare('DELETE FROM studio_content_formats WHERE content_id = ?').run(item.id);
          this.db.prepare('DELETE FROM studio_workspace_content_items WHERE id = ?').run(item.id);
          this.db.prepare('DELETE FROM koc_scripts WHERE id = ?').run(item.script_id);
        }
      }
      const insertRequirement = this.db.prepare(
        `INSERT INTO studio_scene_reference_requirements (
           content_id, scene_order, requirement_order, requirement_type, label, description,
           resolved_reference_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      );
      const insertCharacter = this.db.prepare(
        `INSERT OR IGNORE INTO studio_scene_characters (
           content_id, scene_order, character_id, created_at
         ) VALUES (?, ?, ?, ?)`,
      );
      for (const day of fields.days) {
        const contentDate = day.date ?? planDayDate(fields.startDate ?? now, day.day);
        for (const [contentIndex, content] of day.contents.entries()) {
          const contentId = id('studio_content');
          const scriptId = id('koc_script');
          const clash = this.db
            .prepare(
              `SELECT id FROM studio_workspace_content_items
                WHERE project_id = ? AND content_date = ? AND title = ?`,
            )
            .get(fields.projectId, contentDate, content.title);
          if (clash)
            throw new PersistenceConflictError(
              STUDIO_CONTENT_TITLE_CONFLICT,
              `Ngày ${String(day.day)} đã có nội dung trùng tên "${content.title}".`,
            );
          this.assertScriptTitleAvailable(fields.projectId, content.title, null);
          const mediaKind = content.mediaType ?? 'video';
          this.db
            .prepare(
              `INSERT INTO koc_scripts (
                 id, project_id, profile_id, contract_version, title, brief, burn_subtitles,
                 scenes_json, reference_ids_json, revision, created_at, updated_at
               ) VALUES (?, ?, ?, 1, ?, ?, 0, ?, '[]', 1, ?, ?)`,
            )
            .run(
              scriptId,
              fields.projectId,
              metadata.compatibility_profile_id,
              content.title,
              content.summary,
              JSON.stringify(
                content.scenes.map((scene, index) => ({
                  order: index + 1,
                  durationSeconds: scene.durationSeconds,
                  description: scene.visualDescription,
                })),
              ),
              now,
              now,
            );
          this.db
            .prepare(
              `INSERT INTO studio_workspace_content_items (
                 id, project_id, script_id, content_date, title, content_kind, revision,
                 created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
            )
            .run(
              contentId,
              fields.projectId,
              scriptId,
              contentDate,
              content.title,
              mediaKind,
              now,
              now,
            );
          this.db
            .prepare(
              `INSERT INTO studio_content_formats (
                 content_id, media_kind, aspect, duration, resolution, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              contentId,
              mediaKind,
              content.defaultAspectRatio ?? '9:16',
              mediaKind === 'video' ? '8s' : null,
              mediaKind === 'video' ? '720p' : null,
              now,
              now,
            );
          const key = `${String(day.day)}:${String(contentIndex + 1)}`;
          for (const [index, scene] of content.scenes.entries()) {
            const order = index + 1;
            this.writeSceneCreativeDetail(contentId, order, scene, now);
            for (const [requirementIndex, requirement] of scene.referenceRequirements.entries())
              insertRequirement.run(
                contentId,
                order,
                requirementIndex + 1,
                requirement.type,
                requirement.label,
                requirement.description,
                now,
                now,
              );
            for (const characterId of new Set(
              fields.acceptedCharacterIdsByContentKey[`${key}:${String(scene.sceneOrder)}`] ?? [],
            ))
              insertCharacter.run(contentId, order, characterId, now);
          }
          createdContentIds.push(contentId);
        }
      }
      this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, fields.projectId);
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_plan_import',
        fields.projectId,
        { dayCount: fields.days.length, contentCount: createdContentIds.length },
        now,
      );
    });
    return createdContentIds;
  }

  public createStudioWorkspaceContent(
    fields: {
      projectId: string;
      contentDate: string;
      title: string;
      format: StudioOutputFormat;
    },
    correlationId: string,
  ): StudioContentView {
    const contentId = id('studio_content');
    const scriptId = id('koc_script');
    const now = this.now();
    this.transaction(() => {
      const metadata = this.db
        .prepare(
          'SELECT compatibility_profile_id FROM studio_project_metadata WHERE project_id = ?',
        )
        .get(fields.projectId) as { compatibility_profile_id: string } | undefined;
      if (!metadata)
        throw new PersistenceConflictError(
          STUDIO_PROJECT_INCOMPLETE,
          'The Studio workspace no longer exists',
        );
      const clash = this.db
        .prepare(
          'SELECT id FROM studio_workspace_content_items WHERE project_id = ? AND content_date = ? AND title = ?',
        )
        .get(fields.projectId, fields.contentDate, fields.title);
      if (clash)
        throw new PersistenceConflictError(
          STUDIO_CONTENT_TITLE_CONFLICT,
          'A content item with that date and title already exists',
        );
      this.assertScriptTitleAvailable(fields.projectId, fields.title, null);
      this.db
        .prepare(
          `INSERT INTO koc_scripts (
             id, project_id, profile_id, contract_version, title, brief, burn_subtitles,
             scenes_json, reference_ids_json, revision, created_at, updated_at
           ) VALUES (?, ?, ?, 1, ?, '', 0, '[]', '[]', 1, ?, ?)`,
        )
        .run(scriptId, fields.projectId, metadata.compatibility_profile_id, fields.title, now, now);
      this.db
        .prepare(
          `INSERT INTO studio_workspace_content_items (
             id, project_id, script_id, content_date, title, content_kind, revision,
             created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          contentId,
          fields.projectId,
          scriptId,
          fields.contentDate,
          fields.title,
          fields.format.kind,
          now,
          now,
        );
      this.db
        .prepare(
          `INSERT INTO studio_content_formats (
             content_id, media_kind, aspect, duration, resolution, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          contentId,
          fields.format.kind,
          fields.format.aspect,
          fields.format.duration,
          fields.format.resolution,
          now,
          now,
        );
      this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, fields.projectId);
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_contents_create',
        contentId,
        { revision: 1, sceneCount: 0 },
        now,
      );
    });
    const created = this.getStudioContent(contentId);
    if (!created)
      throw new PersistenceError(
        STUDIO_CONTENT_NOT_FOUND,
        'The content item could not be read back',
      );
    return created;
  }

  public listStudioContents(projectId: string): StudioContentView[] {
    const rows = this.db
      .prepare(
        `SELECT x.*, s.scenes_json, s.updated_at AS script_updated_at,
                f.media_kind AS format_kind, f.aspect AS format_aspect,
                f.duration AS format_duration, f.resolution AS format_resolution
           FROM studio_workspace_content_items x
           JOIN koc_scripts s ON s.id = x.script_id
           JOIN studio_content_formats f ON f.content_id = x.id
          WHERE x.project_id = ?
          ORDER BY x.content_date DESC, x.created_at DESC, x.id`,
      )
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.studioContentRow(row));
  }

  public getStudioContent(contentId: string): StudioContentView | null {
    const row = this.db
      .prepare(
        `SELECT x.*, s.scenes_json, s.updated_at AS script_updated_at,
                f.media_kind AS format_kind, f.aspect AS format_aspect,
                f.duration AS format_duration, f.resolution AS format_resolution
           FROM studio_workspace_content_items x
           JOIN koc_scripts s ON s.id = x.script_id
           JOIN studio_content_formats f ON f.content_id = x.id
          WHERE x.id = ?`,
      )
      .get(contentId) as Record<string, unknown> | undefined;
    return row ? this.studioContentRow(row) : null;
  }

  private studioContentRow(row: Record<string, unknown>): StudioContentView {
    const scenes = asJson<KocScriptScene[]>(row.scenes_json as string);
    const contentUpdatedAt = row.updated_at as string;
    const scriptUpdatedAt = row.script_updated_at as string;
    const updatedAt = scriptUpdatedAt > contentUpdatedAt ? scriptUpdatedAt : contentUpdatedAt;
    return {
      contractVersion: 1,
      id: row.id as string,
      projectId: row.project_id as string,
      contentDate: row.content_date as string,
      title: row.title as string,
      kind: row.content_kind as 'image' | 'video',
      scriptId: row.script_id as string,
      sceneCount: scenes.length,
      completedSceneCount: 0,
      state: scenes.length === 0 ? 'draft' : 'in_progress',
      revision: Number(row.revision),
      createdAt: row.created_at as string,
      updatedAt,
      defaultFormat: {
        kind: row.format_kind as 'image' | 'video',
        aspect: String(row.format_aspect),
        duration: (row.format_duration as string | null) ?? null,
        resolution: (row.format_resolution as string | null) ?? null,
      },
      sceneCharacterIds: this.studioSceneCharacterMap(row.id as string),
      sceneDetails: this.studioSceneDetails(row.id as string),
    };
  }

  private studioSceneDetails(contentId: string): Record<string, StudioSceneCreativeDetailView> {
    const details: Record<string, StudioSceneCreativeDetailView> = {};
    const rows = this.db
      .prepare(
        `SELECT * FROM studio_scene_creative_details
          WHERE content_id = ? ORDER BY scene_order`,
      )
      .all(contentId) as Array<Record<string, unknown>>;
    const requirementRows = this.db
      .prepare(
        `SELECT * FROM studio_scene_reference_requirements
          WHERE content_id = ? ORDER BY scene_order, requirement_order`,
      )
      .all(contentId) as Array<Record<string, unknown>>;
    const frameRows = this.db
      .prepare('SELECT * FROM studio_storyboard_frames WHERE content_id = ?')
      .all(contentId) as Array<Record<string, unknown>>;
    // M06-2a. Read for every content, attached only to explicit scenes: a scene with no shot rows
    // gets no `shots` key at all, so its view is exactly the view it had before shots existed.
    // M06-2b. Each shot also carries its own frame and whether it has history, both resolved here by
    // the one resolver's rules — so no screen decides which frame row belongs to which shot.
    const shots = this.listStudioContentShots(contentId).map((shot) => ({
      ...shot,
      storyboardFrame: this.frameOf(shot.shotId),
      hasHistory: this.studioShotHasHistory(shot.shotId),
    }));
    for (const row of rows) {
      const sceneOrder = Number(row.scene_order);
      const sceneShots = shots.filter((shot) => shot.sceneOrder === sceneOrder);
      details[String(sceneOrder)] = {
        sceneOrder,
        title: String(row.title),
        characterHints: asJson<string[]>(String(row.character_hints_json)),
        dialogue: String(row.dialogue),
        voiceOver: String(row.voice_over),
        onScreenText: String(row.on_screen_text),
        camera: String(row.camera),
        audioNotes: String(row.audio_notes),
        storyboardPrompt: String(row.storyboard_prompt),
        generationNotes: String(row.generation_notes),
        durationCompatibility: String(row.duration_compatibility) as
          'compatible' | 'unsupported' | 'unknown',
        referenceRequirements: requirementRows
          .filter((requirement) => Number(requirement.scene_order) === sceneOrder)
          .map((requirement) => ({
            order: Number(requirement.requirement_order),
            type: String(requirement.requirement_type) as
              'character_look' | 'product' | 'location' | 'style' | 'other',
            label: String(requirement.label),
            description: String(requirement.description),
            resolvedReferenceId: (requirement.resolved_reference_id as string | null) ?? null,
          })),
        storyboardFrame: (() => {
          const frame = frameRows.find((item) => Number(item.scene_order) === sceneOrder);
          return frame
            ? {
                assetId: String(frame.asset_id),
                providerId: String(frame.provider_id),
                model: String(frame.model),
                createdAt: String(frame.created_at),
                // How this scene came to use this asset (M06-1f §3). `generation` means the run
                // produced exactly one usable candidate and there was nothing to choose; `person`
                // means somebody looked at several and picked.
                chosenBy: String(frame.chosen_by) === 'person' ? 'person' : 'generation',
                jobId: (frame.job_id as string | null) ?? null,
              }
            : null;
        })(),
        ...(sceneShots.length > 0 ? { shots: sceneShots } : {}),
      };
    }
    return details;
  }

  /* ----------------------------------------------------------------------------------------------
   * M06-2 scene shots (migration 034, D-195).
   *
   * A scene with no row in `studio_shots` is a scene with one implicit shot, and nothing here is
   * read for it. An explicit scene has exactly one immutable primary; the scene's own frame row,
   * draft rows and every generation target with no shot reference belong to that primary **by its
   * flag**. Non-primary shots keep their frame and drafts in the sidecars, keyed by `shot_id`.
   *
   * `resolveShotOwner` / `resolvedShot` are the only place "which shot" is decided. `jobsOf`,
   * `frameOf` and `draftOf` read `shot_id`, `is_primary`, `content_id` and `scene_order` only —
   * never `shot_order` — so a reorder cannot move anything a shot owns.
   * -------------------------------------------------------------------------------------------- */

  private studioShotRow(row: Record<string, unknown>): StudioShotView {
    return {
      shotId: String(row.shot_id),
      contentId: String(row.content_id),
      sceneOrder: Number(row.scene_order),
      shotOrder: row.shot_order === null ? null : Number(row.shot_order),
      isPrimary: Number(row.is_primary) === 1,
      archived: row.archived_at !== null,
      archivedAt: (row.archived_at as string | null) ?? null,
      durationSeconds: Number(row.duration_seconds),
      visualDescription: String(row.visual_description),
      camera: String(row.camera),
      dialogue: String(row.dialogue),
      voiceOver: String(row.voice_over),
      onScreenText: String(row.on_screen_text),
      storyboardPrompt: String(row.storyboard_prompt),
      generationNotes: String(row.generation_notes),
      durationCompatibility: String(row.duration_compatibility) as
        'compatible' | 'unsupported' | 'unknown',
      revision: Number(row.revision),
      contentRevision: Number(row.content_revision),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private shotSchemaPresentCache: boolean | undefined;
  /**
   * Whether migration 034 is present. Always true at head. Historical migration fixtures open a store
   * with only a prefix of the migration directory and drive today's code over it — the seam
   * `insertProjectStorage` documents — and on such a store a scene has no shot rows because it
   * cannot have any. Production never supplies that seam, so a missing table there stays a hard
   * SQLite failure.
   */
  private shotSchemaPresent(): boolean {
    this.shotSchemaPresentCache ??=
      !this.options.migrationsDirectory ||
      this.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'studio_shots'")
        .get() !== undefined;
    return this.shotSchemaPresentCache;
  }

  /** Every shot of one content item: by scene, active shots in order, then archived by creation. */
  private listStudioContentShots(contentId: string): StudioShotView[] {
    if (!this.shotSchemaPresent()) return [];
    return (
      this.db
        .prepare(
          `SELECT * FROM studio_shots WHERE content_id = ?
            ORDER BY scene_order, shot_order IS NULL, shot_order, created_at, shot_id`,
        )
        .all(contentId) as Array<Record<string, unknown>>
    ).map((row) => this.studioShotRow(row));
  }

  /** Every shot of one scene: active shots in order, then archived shots by creation. */
  public listStudioShots(contentId: string, sceneOrder: number): StudioShotView[] {
    return this.listStudioContentShots(contentId).filter((shot) => shot.sceneOrder === sceneOrder);
  }

  public getStudioShot(shotId: string): StudioShotView | null {
    if (!this.shotSchemaPresent()) return null;
    const row = this.db.prepare('SELECT * FROM studio_shots WHERE shot_id = ?').get(shotId) as
      Record<string, unknown> | undefined;
    return row ? this.studioShotRow(row) : null;
  }

  /**
   * Who owns a scene-keyed record (design §1.3.3) — the one place this is decided.
   *
   * A null `shotId` is every legacy record's reference: on an implicit scene it is the implicit
   * shot, and on an explicit scene it is the primary, found by its flag and never by position. A
   * named shot must belong to this scene. With `forWrite`, an archived shot is refused: nothing new
   * is written for a shot that is not active.
   */
  public resolveShotOwner(
    contentId: string,
    sceneOrder: number,
    shotId: string | null,
    options: { forWrite?: boolean } = {},
  ): StudioShotOwner {
    const refuse = (message: string): never => {
      throw new PersistenceConflictError(STUDIO_SHOT_TARGET_CONFLICT, message);
    };
    if (shotId !== null) {
      const shot = this.getStudioShot(shotId);
      if (shot?.contentId !== contentId || shot.sceneOrder !== sceneOrder)
        return refuse('Shot này không thuộc cảnh đang mở.');
      if (options.forWrite && shot.archived)
        return refuse('Shot này đã được lưu trữ; khôi phục shot trước.');
      return shot.isPrimary ? { kind: 'primary', shotId } : { kind: 'shot', shotId };
    }
    if (!this.shotSchemaPresent()) return { kind: 'implicit' };
    const primary = this.db
      .prepare(
        `SELECT shot_id, archived_at FROM studio_shots
          WHERE content_id = ? AND scene_order = ? AND is_primary = 1`,
      )
      .get(contentId, sceneOrder) as { shot_id: string; archived_at: string | null } | undefined;
    if (!primary) return { kind: 'implicit' };
    if (options.forWrite && primary.archived_at !== null)
      return refuse('Shot gốc của cảnh này đã được lưu trữ; khôi phục shot trước.');
    return { kind: 'primary', shotId: primary.shot_id };
  }

  /**
   * `resolvedShot(target)` (design §1.7.2): the target's own shot when it names one, else the scene's
   * primary by flag when the scene is explicit, else null — the implicit shot.
   */
  public resolvedShot(target: {
    contentId: string;
    sceneOrder: number;
    shotId: string | null;
  }): StudioShotView | null {
    const owner = this.resolveShotOwner(target.contentId, target.sceneOrder, target.shotId);
    return owner.kind === 'implicit' ? null : this.getStudioShot(owner.shotId);
  }

  /**
   * The shot a job resolves to, and the content revision its target recorded (Amendment A02 §2).
   *
   * A job with a scene link and no target row is a null target. A job with no scene at all — a
   * character look, a library generation, a script job — is null here.
   */
  public resolvedShotOfJob(jobId: string): {
    contentId: string;
    sceneOrder: number;
    shot: StudioShotView | null;
    storedShotContentRevision: number | null;
    storedShotId: string | null;
  } | null {
    const target = this.db
      .prepare(
        this.shotSchemaPresent()
          ? `SELECT target_kind, content_id, scene_order, shot_id, shot_content_revision
               FROM studio_generation_targets WHERE job_id = ?`
          : `SELECT target_kind, content_id, scene_order, NULL AS shot_id,
                    NULL AS shot_content_revision
               FROM studio_generation_targets WHERE job_id = ?`,
      )
      .get(jobId) as
      | {
          target_kind: string;
          content_id: string | null;
          scene_order: number | null;
          shot_id: string | null;
          shot_content_revision: number | null;
        }
      | undefined;
    let scene: { contentId: string; sceneOrder: number } | null = null;
    if (target) {
      if (
        (target.target_kind === 'storyboard' || target.target_kind === 'content_result') &&
        target.content_id !== null &&
        target.scene_order !== null
      )
        scene = { contentId: target.content_id, sceneOrder: target.scene_order };
    } else {
      const link = this.db
        .prepare(
          'SELECT content_id, scene_order FROM studio_workspace_generation_links WHERE job_id = ?',
        )
        .get(jobId) as { content_id: string; scene_order: number } | undefined;
      if (link) scene = { contentId: link.content_id, sceneOrder: link.scene_order };
    }
    if (!scene) return null;
    return {
      ...scene,
      shot: this.resolvedShot({ ...scene, shotId: target?.shot_id ?? null }),
      storedShotContentRevision: target?.shot_content_revision ?? null,
      storedShotId: target?.shot_id ?? null,
    };
  }

  /**
   * `jobsOf(X)` (design §1.7.2): the jobs whose target names X, and — when X is the primary — every
   * job of X's scene with no shot reference, including a job linked to the scene with no target row.
   * Ordered by creation, the order `#k` is counted in.
   */
  public jobsOf(shotId: string): string[] {
    const shot = this.getStudioShot(shotId);
    if (!shot) return [];
    const primary = shot.isPrimary ? 1 : 0;
    return (
      this.db
        .prepare(
          `SELECT t.job_id AS job_id, j.created_at AS created_at
             FROM studio_generation_targets t JOIN jobs j ON j.id = t.job_id
            WHERE t.shot_id = ?
           UNION
           SELECT t.job_id, j.created_at
             FROM studio_generation_targets t JOIN jobs j ON j.id = t.job_id
            WHERE ? = 1 AND t.shot_id IS NULL AND t.content_id = ? AND t.scene_order = ?
              AND t.target_kind IN ('storyboard', 'content_result')
           UNION
           SELECT l.job_id, j.created_at
             FROM studio_workspace_generation_links l JOIN jobs j ON j.id = l.job_id
            WHERE ? = 1 AND l.content_id = ? AND l.scene_order = ?
              AND NOT EXISTS (SELECT 1 FROM studio_generation_targets t WHERE t.job_id = l.job_id)
            ORDER BY created_at, job_id`,
        )
        .all(
          shotId,
          primary,
          shot.contentId,
          shot.sceneOrder,
          primary,
          shot.contentId,
          shot.sceneOrder,
        ) as Array<{ job_id: string }>
    ).map((row) => row.job_id);
  }

  /** `frameOf(X)`: the scene's frame row for the primary, the sidecar row for any other shot. */
  public frameOf(
    shotId: string,
  ): NonNullable<StudioSceneCreativeDetailView['storyboardFrame']> | null {
    const shot = this.getStudioShot(shotId);
    if (!shot) return null;
    const row = (
      shot.isPrimary
        ? this.db
            .prepare(
              'SELECT * FROM studio_storyboard_frames WHERE content_id = ? AND scene_order = ?',
            )
            .get(shot.contentId, shot.sceneOrder)
        : this.db.prepare('SELECT * FROM studio_shot_frames WHERE shot_id = ?').get(shotId)
    ) as Record<string, unknown> | undefined;
    return row
      ? {
          assetId: String(row.asset_id),
          providerId: String(row.provider_id),
          model: String(row.model),
          createdAt: String(row.created_at),
          chosenBy: String(row.chosen_by) === 'person' ? 'person' : 'generation',
          jobId: (row.job_id as string | null) ?? null,
        }
      : null;
  }

  /** `draftOf(X, kind)`: the scene's draft row for the primary, the sidecar row for any other shot. */
  public draftOf(
    shotId: string,
    targetKind: StudioDraftKey['targetKind'],
  ): StudioGenerationDraft | null {
    const shot = this.getStudioShot(shotId);
    if (!shot) return null;
    const key = { contentId: shot.contentId, sceneOrder: shot.sceneOrder, targetKind };
    if (shot.isPrimary) return this.getStudioGenerationDraft(key);
    const row = this.db
      .prepare('SELECT * FROM studio_shot_generation_drafts WHERE shot_id = ? AND target_kind = ?')
      .get(shotId, targetKind) as
      | { configuration_json: string; revision: number; created_at: string; updated_at: string }
      | undefined;
    return row
      ? {
          ...key,
          configuration: JSON.parse(row.configuration_json) as StudioDraftConfiguration,
          revision: row.revision,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }
      : null;
  }

  /**
   * History(X) (design §1.7.3): a job resolving to X, or a frame of X. Results, managed assets and
   * exports all hang from a job. Drafts are configuration, not history.
   */
  public studioShotHasHistory(shotId: string): boolean {
    const shot = this.getStudioShot(shotId);
    return (
      this.jobsOf(shotId).length > 0 ||
      this.frameOf(shotId) !== null ||
      (this.editorOwnerBindingsAvailable() &&
        shot !== null &&
        this.db
          .prepare(
            `SELECT * FROM studio_edit_content_owners WHERE content_id=? AND scene_order=? AND scope='shot'`,
          )
          .all(shot.contentId, shot.sceneOrder)
          .some((owner) => resolveEditorOwnerShot(owner, [shot]).state === 'bound'))
    );
  }
  private assertNoEditorOwnerHistory(contentIds: string[]): void {
    if (!this.editorOwnerBindingsAvailable()) return;
    const count = contentIds.filter(
      (id) =>
        !!this.db
          .prepare('SELECT 1 FROM studio_edit_content_owners WHERE content_id=? LIMIT 1')
          .get(id),
    ).length;
    if (count)
      throw new PersistenceConflictError(
        'EDITOR_OWNER_HAS_HISTORY',
        `${String(count)} nội dung đã có lịch sử biên tập; Echoo không xoá lịch sử đó. Hãy chọn "Thêm vào" để giữ lại nội dung và cảnh hiện có.`,
      );
  }
  private editorOwnerBindingsAvailable(): boolean {
    return !!this.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='studio_edit_content_owners'",
      )
      .get();
  }

  /** The content item and the scene a shot write is about, or a named refusal. */
  private requireStudioScene(contentId: string, sceneOrder: number): KocScriptScene {
    const content = this.db
      .prepare(
        `SELECT s.scenes_json FROM studio_workspace_content_items x
           JOIN koc_scripts s ON s.id = x.script_id WHERE x.id = ?`,
      )
      .get(contentId) as { scenes_json: string } | undefined;
    const scene = content
      ? asJson<KocScriptScene[]>(content.scenes_json).find((item) => item.order === sceneOrder)
      : undefined;
    if (!scene)
      throw new PersistenceConflictError(
        STUDIO_CONTENT_NOT_FOUND,
        'Cảnh này không thuộc nội dung đang mở.',
      );
    return scene;
  }

  /**
   * Materialization (design §1.7.2, Amendment A02 §6). Inside the caller's transaction.
   *
   * The scene record is inserted if it is absent, with the existing `ON CONFLICT DO NOTHING` insert;
   * then the implicit shot is inserted as the primary at position 1, revision 1 and content revision
   * 1, its fields **copied** from the implicit shot's sources. No existing row is written: the scene
   * record, its frame, its drafts, its targets and links keep exactly what they hold, and their null
   * shot reference now resolves to this primary by its flag.
   */
  private materializeImplicitShot(
    contentId: string,
    sceneOrder: number,
    scene: KocScriptScene,
    now: string,
  ): string {
    this.writeSceneCreativeDetail(contentId, sceneOrder, null, now);
    const detail = this.db
      .prepare(
        `SELECT camera, dialogue, voice_over, on_screen_text, storyboard_prompt, generation_notes,
                duration_compatibility
           FROM studio_scene_creative_details WHERE content_id = ? AND scene_order = ?`,
      )
      .get(contentId, sceneOrder) as Record<string, string>;
    const shotId = id('studio_shot');
    this.db
      .prepare(
        `INSERT INTO studio_shots (
           shot_id, content_id, scene_order, shot_order, is_primary, duration_seconds,
           visual_description, camera, dialogue, voice_over, on_screen_text, storyboard_prompt,
           generation_notes, duration_compatibility, archived_at, revision, content_revision,
           created_at, updated_at
         ) VALUES (?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, 1, ?, ?)`,
      )
      .run(
        shotId,
        contentId,
        sceneOrder,
        scene.durationSeconds,
        scene.description,
        detail.camera ?? '',
        detail.dialogue ?? '',
        detail.voice_over ?? '',
        detail.on_screen_text ?? '',
        detail.storyboard_prompt ?? '',
        detail.generation_notes ?? '',
        detail.duration_compatibility ?? 'unknown',
        now,
        now,
      );
    return shotId;
  }

  private insertStudioShot(
    fields: {
      contentId: string;
      sceneOrder: number;
      shotOrder: number;
      isPrimary: boolean;
      durationCompatibility: 'compatible' | 'unsupported' | 'unknown';
    } & StudioShotFields,
    now: string,
  ): string {
    const shotId = id('studio_shot');
    this.db
      .prepare(
        `INSERT INTO studio_shots (
           shot_id, content_id, scene_order, shot_order, is_primary, duration_seconds,
           visual_description, camera, dialogue, voice_over, on_screen_text, storyboard_prompt,
           generation_notes, duration_compatibility, archived_at, revision, content_revision,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, 1, ?, ?)`,
      )
      .run(
        shotId,
        fields.contentId,
        fields.sceneOrder,
        fields.shotOrder,
        fields.isPrimary ? 1 : 0,
        fields.durationSeconds,
        fields.visualDescription,
        fields.camera,
        fields.dialogue,
        fields.voiceOver,
        fields.onScreenText,
        fields.storyboardPrompt,
        fields.generationNotes,
        fields.durationCompatibility,
        now,
        now,
      );
    return shotId;
  }

  /**
   * Renumbers a scene's active shots to `1..n` in the given order (labels only).
   *
   * SQLite checks the position index row by row inside one `UPDATE`, so the shots first move out of
   * the way (`+ 1000`) and then take their final positions. Only `shot_order`, `revision` and
   * `updated_at` are written, and `revision` moves only for a shot whose position changed.
   * `content_revision` is never written here: a move is not a content change (Amendment A02 §2).
   */
  private positionStudioShots(
    contentId: string,
    sceneOrder: number,
    ordered: StudioShotView[],
    now: string,
  ): void {
    this.db
      .prepare(
        `UPDATE studio_shots SET shot_order = shot_order + 1000
          WHERE content_id = ? AND scene_order = ? AND shot_order IS NOT NULL`,
      )
      .run(contentId, sceneOrder);
    const place = this.db.prepare(
      `UPDATE studio_shots
          SET shot_order = ?,
              revision = revision + ?,
              updated_at = CASE WHEN ? = 1 THEN ? ELSE updated_at END
        WHERE shot_id = ?`,
    );
    for (const [index, shot] of ordered.entries()) {
      const moved = shot.shotOrder !== index + 1 ? 1 : 0;
      place.run(index + 1, moved, moved, now, shot.shotId);
    }
  }

  private studioShotWriteResult(
    contentId: string,
    sceneOrder: number,
    outcome: StudioShotWriteResult['outcome'],
    shotId: string | null,
  ): StudioShotWriteResult {
    return {
      contractVersion: 1,
      contentId,
      sceneOrder,
      outcome,
      shotId,
      shots: this.listStudioShots(contentId, sceneOrder),
    };
  }

  /**
   * `studioShotSave` (design §1.8, M06-2a).
   *
   * Without a `shotId` it adds a shot at the end of the scene's active list; on an implicit scene it
   * first materializes the implicit shot as the primary, in the same transaction. With a `shotId` it
   * edits that active shot at its expected revision. `content_revision` moves only when a
   * generation-relevant field actually changed.
   */
  public saveStudioShot(
    input: StudioShotSaveInput & {
      durationCompatibility: 'compatible' | 'unsupported' | 'unknown';
    },
    correlationId: string,
  ): StudioShotWriteResult {
    const now = this.now();
    const written = this.transaction(() => {
      const scene = this.requireStudioScene(input.contentId, input.sceneOrder);
      const fields = input.fields;
      if (input.shotId === undefined) {
        if (this.listStudioShots(input.contentId, input.sceneOrder).length === 0)
          this.materializeImplicitShot(input.contentId, input.sceneOrder, scene, now);
        const shots = this.listStudioShots(input.contentId, input.sceneOrder);
        const active = shots.filter((shot) => !shot.archived);
        if (active.length + 1 > MAX_SHOTS_PER_SCENE)
          throw new PersistenceConflictError(
            STUDIO_SHOT_LIMIT,
            `Cảnh ${String(input.sceneOrder)} đã có ${String(active.length)} shot; tối đa ${String(MAX_SHOTS_PER_SCENE)}.`,
          );
        if (this.listStudioContentShots(input.contentId).length + 1 > MAX_SHOTS_PER_CONTENT)
          throw new PersistenceConflictError(
            STUDIO_SHOT_LIMIT,
            `Nội dung đã có tối đa ${String(MAX_SHOTS_PER_CONTENT)} shot.`,
          );
        const shotId = this.insertStudioShot(
          {
            contentId: input.contentId,
            sceneOrder: input.sceneOrder,
            shotOrder: active.length + 1,
            isPrimary: false,
            durationCompatibility: input.durationCompatibility,
            ...fields,
          },
          now,
        );
        this.audit(
          correlationId,
          'mcp_or_local',
          'studio_shot_saved',
          input.contentId,
          {
            sceneOrder: input.sceneOrder,
            revision: 1,
            contentRevision: 1,
            outcome: 'created',
            shotCount: active.length + 1,
          },
          now,
        );
        return { outcome: 'created' as const, shotId };
      }
      this.resolveShotOwner(input.contentId, input.sceneOrder, input.shotId, { forWrite: true });
      const current = this.getStudioShot(input.shotId);
      if (!current)
        throw new PersistenceConflictError(STUDIO_SHOT_NOT_FOUND, 'Không tìm thấy shot này.');
      if (current.revision !== input.expectedRevision)
        throw new PersistenceConflictError(
          STUDIO_SHOT_REVISION_CONFLICT,
          'Shot đã được thay đổi ở nơi khác. Tải lại bản đã lưu?',
        );
      const contentChanged =
        current.visualDescription !== fields.visualDescription ||
        current.durationSeconds !== fields.durationSeconds ||
        current.camera !== fields.camera ||
        current.dialogue !== fields.dialogue ||
        current.voiceOver !== fields.voiceOver ||
        current.onScreenText !== fields.onScreenText ||
        current.storyboardPrompt !== fields.storyboardPrompt ||
        current.generationNotes !== fields.generationNotes;
      const updated = this.db
        .prepare(
          `UPDATE studio_shots SET
             duration_seconds = ?, visual_description = ?, camera = ?, dialogue = ?, voice_over = ?,
             on_screen_text = ?, storyboard_prompt = ?, generation_notes = ?,
             duration_compatibility = ?, revision = revision + 1,
             content_revision = content_revision + ?, updated_at = ?
           WHERE shot_id = ? AND revision = ?`,
        )
        .run(
          fields.durationSeconds,
          fields.visualDescription,
          fields.camera,
          fields.dialogue,
          fields.voiceOver,
          fields.onScreenText,
          fields.storyboardPrompt,
          fields.generationNotes,
          input.durationCompatibility,
          contentChanged ? 1 : 0,
          now,
          input.shotId,
          input.expectedRevision,
        );
      if (Number(updated.changes) === 0)
        throw new PersistenceConflictError(
          STUDIO_SHOT_REVISION_CONFLICT,
          'Shot đã được thay đổi ở nơi khác. Tải lại bản đã lưu?',
        );
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_shot_saved',
        input.contentId,
        {
          sceneOrder: input.sceneOrder,
          revision: current.revision + 1,
          contentRevision: current.contentRevision + (contentChanged ? 1 : 0),
          outcome: 'updated',
        },
        now,
      );
      return { outcome: 'updated' as const, shotId: input.shotId };
    });
    return this.studioShotWriteResult(
      input.contentId,
      input.sceneOrder,
      written.outcome,
      written.shotId,
    );
  }

  /** `studioShotReorder`: display positions only. Ownership never moves (design §1.7.2 proof). */
  public reorderStudioShots(
    input: StudioShotReorderInput,
    correlationId: string,
  ): StudioShotWriteResult {
    const now = this.now();
    this.transaction(() => {
      this.requireStudioScene(input.contentId, input.sceneOrder);
      const active = this.listStudioShots(input.contentId, input.sceneOrder).filter(
        (shot) => !shot.archived,
      );
      const byId = new Map(active.map((shot) => [shot.shotId, shot] as const));
      if (
        input.shotIds.length !== active.length ||
        new Set(input.shotIds).size !== input.shotIds.length ||
        input.shotIds.some((shotId) => !byId.has(shotId))
      )
        throw new PersistenceConflictError(
          STUDIO_SHOT_REORDER_MISMATCH,
          'Danh sách shot đã thay đổi; tải lại cảnh trước khi sắp xếp.',
        );
      this.positionStudioShots(
        input.contentId,
        input.sceneOrder,
        input.shotIds.map((shotId) => byId.get(shotId) as StudioShotView),
        now,
      );
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_shot_reordered',
        input.contentId,
        { sceneOrder: input.sceneOrder, shotCount: active.length },
        now,
      );
    });
    return this.studioShotWriteResult(input.contentId, input.sceneOrder, 'reordered', null);
  }

  /**
   * `studioShotRemove` (design §1.7.3 as amended by A02 §5).
   *
   * A non-primary shot with no history is deleted with its sidecar drafts. Every other shot is
   * archived: a non-primary shot with history, and the primary with or without history. The primary
   * is never hard-deleted and its flag never moves, so the scene's legacy frame, drafts and
   * null-target jobs stay with it and come back with it on restore. The last active shot of a scene
   * cannot be removed.
   */
  public removeStudioShot(
    input: StudioShotRemoveInput,
    correlationId: string,
  ): StudioShotWriteResult {
    const now = this.now();
    const outcome = this.transaction(() => {
      this.requireStudioScene(input.contentId, input.sceneOrder);
      this.resolveShotOwner(input.contentId, input.sceneOrder, input.shotId, { forWrite: true });
      const shot = this.getStudioShot(input.shotId) as StudioShotView;
      if (shot.revision !== input.expectedRevision)
        throw new PersistenceConflictError(
          STUDIO_SHOT_REVISION_CONFLICT,
          'Shot đã được thay đổi ở nơi khác. Tải lại bản đã lưu?',
        );
      const active = this.listStudioShots(input.contentId, input.sceneOrder).filter(
        (item) => !item.archived,
      );
      if (active.length <= 1)
        throw new PersistenceConflictError(
          STUDIO_SHOT_LAST_ACTIVE,
          'Cảnh phải còn ít nhất một shot.',
        );
      const result: 'deleted' | 'archived' =
        !shot.isPrimary && !this.studioShotHasHistory(shot.shotId) ? 'deleted' : 'archived';
      if (result === 'deleted') {
        this.db
          .prepare('DELETE FROM studio_shot_generation_drafts WHERE shot_id = ?')
          .run(shot.shotId);
        this.db.prepare('DELETE FROM studio_shots WHERE shot_id = ?').run(shot.shotId);
      } else {
        this.db
          .prepare(
            `UPDATE studio_shots
                SET archived_at = ?, shot_order = NULL, revision = revision + 1, updated_at = ?
              WHERE shot_id = ? AND revision = ?`,
          )
          .run(now, now, shot.shotId, input.expectedRevision);
      }
      this.positionStudioShots(
        input.contentId,
        input.sceneOrder,
        active.filter((item) => item.shotId !== shot.shotId),
        now,
      );
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_shot_removed',
        input.contentId,
        { sceneOrder: input.sceneOrder, outcome: result, shotCount: active.length - 1 },
        now,
      );
      return result;
    });
    return this.studioShotWriteResult(input.contentId, input.sceneOrder, outcome, input.shotId);
  }

  /** `studioShotRestore`: an archived shot returns to the end of the active list, content untouched. */
  public restoreStudioShot(
    input: StudioShotRestoreInput,
    correlationId: string,
  ): StudioShotWriteResult {
    const now = this.now();
    this.transaction(() => {
      this.requireStudioScene(input.contentId, input.sceneOrder);
      this.resolveShotOwner(input.contentId, input.sceneOrder, input.shotId);
      const shot = this.getStudioShot(input.shotId) as StudioShotView;
      if (!shot.archived)
        throw new PersistenceConflictError(
          STUDIO_SHOT_TARGET_CONFLICT,
          'Shot này đang hoạt động; không cần khôi phục.',
        );
      if (shot.revision !== input.expectedRevision)
        throw new PersistenceConflictError(
          STUDIO_SHOT_REVISION_CONFLICT,
          'Shot đã được thay đổi ở nơi khác. Tải lại bản đã lưu?',
        );
      const active = this.listStudioShots(input.contentId, input.sceneOrder).filter(
        (item) => !item.archived,
      );
      if (active.length + 1 > MAX_SHOTS_PER_SCENE)
        throw new PersistenceConflictError(
          STUDIO_SHOT_LIMIT,
          `Cảnh ${String(input.sceneOrder)} đã có ${String(active.length)} shot; tối đa ${String(MAX_SHOTS_PER_SCENE)}.`,
        );
      this.db
        .prepare(
          `UPDATE studio_shots
              SET archived_at = NULL, shot_order = ?, revision = revision + 1, updated_at = ?
            WHERE shot_id = ? AND revision = ?`,
        )
        .run(active.length + 1, now, shot.shotId, input.expectedRevision);
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_shot_restored',
        input.contentId,
        { sceneOrder: input.sceneOrder, shotCount: active.length + 1 },
        now,
      );
    });
    return this.studioShotWriteResult(input.contentId, input.sceneOrder, 'restored', input.shotId);
  }

  /**
   * `studioImplicitShotSave` (M06-2b): the one shot of a scene with no shot rows, saved in place.
   *
   * Nothing is materialized. The implicit shot's fields are the scene's own sources (design §1.1.5),
   * so this writes exactly those: the visual description and duration into the M05 script's scene —
   * the same columns, revision and content-item revision editing a scene has always written — and the
   * six shot-level columns into the scene record. One transaction, one expected revision: the
   * script's. A scene that is explicit by now is refused by name, because its shots have their own
   * writer and its scene columns are dormant.
   */
  public saveStudioImplicitShot(
    input: StudioImplicitShotSaveInput & {
      durationCompatibility: 'compatible' | 'unsupported' | 'unknown';
    },
    correlationId: string,
  ): StudioImplicitShotWriteResult {
    const now = this.now();
    const scriptRevision = this.transaction(() => {
      this.requireStudioScene(input.contentId, input.sceneOrder);
      if (this.resolveShotOwner(input.contentId, input.sceneOrder, null).kind !== 'implicit')
        throw new PersistenceConflictError(
          STUDIO_SHOT_TARGET_CONFLICT,
          'Cảnh này đã có shot; tải lại cảnh trước khi lưu.',
        );
      const script = this.db
        .prepare(
          `SELECT s.id, s.revision, s.scenes_json FROM studio_workspace_content_items x
             JOIN koc_scripts s ON s.id = x.script_id WHERE x.id = ?`,
        )
        .get(input.contentId) as { id: string; revision: number; scenes_json: string };
      if (script.revision !== input.expectedScriptRevision) throw scriptRevisionConflict();
      const fields = input.fields;
      const scenes = asJson<KocScriptScene[]>(script.scenes_json).map((scene) =>
        scene.order === input.sceneOrder
          ? {
              ...scene,
              description: fields.visualDescription,
              durationSeconds: fields.durationSeconds,
            }
          : scene,
      );
      const nextRevision = script.revision + 1;
      const updated = this.db
        .prepare(
          `UPDATE koc_scripts SET scenes_json = ?, revision = ?, updated_at = ?
            WHERE id = ? AND revision = ?`,
        )
        .run(JSON.stringify(scenes), nextRevision, now, script.id, script.revision);
      if (Number(updated.changes) === 0) throw scriptRevisionConflict();
      this.db
        .prepare(
          `UPDATE studio_workspace_content_items SET revision = revision + 1, updated_at = ?
            WHERE script_id = ?`,
        )
        .run(now, script.id);
      this.writeSceneCreativeDetail(input.contentId, input.sceneOrder, null, now);
      this.db
        .prepare(
          `UPDATE studio_scene_creative_details SET
             camera = ?, dialogue = ?, voice_over = ?, on_screen_text = ?, storyboard_prompt = ?,
             generation_notes = ?, duration_compatibility = ?, updated_at = ?
           WHERE content_id = ? AND scene_order = ?`,
        )
        .run(
          fields.camera,
          fields.dialogue,
          fields.voiceOver,
          fields.onScreenText,
          fields.storyboardPrompt,
          fields.generationNotes,
          input.durationCompatibility,
          now,
          input.contentId,
          input.sceneOrder,
        );
      this.db
        .prepare(
          `UPDATE projects SET updated_at = ?
            WHERE id = (SELECT project_id FROM studio_workspace_content_items WHERE id = ?)`,
        )
        .run(now, input.contentId);
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_implicit_shot_saved',
        input.contentId,
        { sceneOrder: input.sceneOrder, scriptRevision: nextRevision },
        now,
      );
      return nextRevision;
    });
    return {
      contractVersion: 1,
      contentId: input.contentId,
      sceneOrder: input.sceneOrder,
      scriptRevision,
    };
  }

  private studioSceneCharacterMap(contentId: string): Record<string, string[]> {
    const result: Record<string, string[]> = {};
    for (const row of this.db
      .prepare(
        `SELECT scene_order, character_id FROM studio_scene_characters
          WHERE content_id = ? ORDER BY scene_order, character_id`,
      )
      .all(contentId) as Array<{ scene_order: number; character_id: string }>) {
      const key = String(row.scene_order);
      result[key] = [...(result[key] ?? []), row.character_id];
    }
    return result;
  }

  /**
   * The one writer of a scene's creative record (M06-1h §1).
   *
   * `studio_scene_creative_details` used to have two insert sites, both inside the JSON imports, and
   * nothing else. A content item built in the Studio therefore had scenes and no scene records — and
   * `studio_storyboard_frames` declares a foreign key to that record, so a storyboard frame for such a
   * scene could never be written, by a generation or by a person. Every storyboard fix of M06-1f and
   * M06-1g was correct and unreachable, and the refusal a person saw was *"Cảnh này không thuộc nội
   * dung đang mở."* about a scene they were looking at.
   *
   * The foreign key stays: a frame belongs to a scene. What was wrong is that the scene had no record,
   * so every path that makes a scene now comes through here. An import passes what the document said
   * and overwrites the row with it; the Studio's own editor passes `null`, which makes the row exist
   * and never overwrites what an import already wrote, because a person saving a script is not
   * restating its storyboard prompt.
   */
  private writeSceneCreativeDetail(
    contentId: string,
    sceneOrder: number,
    detail: Omit<
      StudioSceneCreativeDetailView,
      'sceneOrder' | 'referenceRequirements' | 'shots'
    > | null,
    now: string,
  ): void {
    if (detail === null) {
      this.db
        .prepare(
          `INSERT INTO studio_scene_creative_details (content_id, scene_order, created_at, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(content_id, scene_order) DO NOTHING`,
        )
        .run(contentId, sceneOrder, now, now);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO studio_scene_creative_details (
           content_id, scene_order, title, character_hints_json, dialogue, voice_over,
           on_screen_text, camera, audio_notes, storyboard_prompt, generation_notes,
           duration_compatibility, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(content_id, scene_order) DO UPDATE SET
           title = excluded.title,
           character_hints_json = excluded.character_hints_json,
           dialogue = excluded.dialogue,
           voice_over = excluded.voice_over,
           on_screen_text = excluded.on_screen_text,
           camera = excluded.camera,
           audio_notes = excluded.audio_notes,
           storyboard_prompt = excluded.storyboard_prompt,
           generation_notes = excluded.generation_notes,
           duration_compatibility = excluded.duration_compatibility,
           updated_at = excluded.updated_at`,
      )
      .run(
        contentId,
        sceneOrder,
        detail.title,
        JSON.stringify(detail.characterHints),
        detail.dialogue,
        detail.voiceOver,
        detail.onScreenText,
        detail.camera,
        detail.audioNotes,
        detail.storyboardPrompt,
        detail.generationNotes,
        detail.durationCompatibility,
        now,
        now,
      );
  }

  public setStudioSceneCharacters(
    contentId: string,
    scenes: Array<{ sceneOrder: number; characterIds: string[] }>,
    correlationId: string,
  ): StudioContentView {
    const now = this.now();
    this.transaction(() => {
      const content = this.getStudioContent(contentId);
      if (!content)
        throw new PersistenceConflictError(
          STUDIO_CONTENT_NOT_FOUND,
          'The content item no longer exists',
        );
      const script = this.getKocScript(content.scriptId);
      const sceneOrders = new Set(script?.scenes.map((scene) => scene.order) ?? []);
      this.db.prepare('DELETE FROM studio_scene_characters WHERE content_id = ?').run(contentId);
      for (const scene of scenes) {
        if (!sceneOrders.has(scene.sceneOrder))
          throw new PersistenceConflictError(
            STUDIO_CONTENT_NOT_FOUND,
            'A selected scene no longer exists',
          );
        for (const characterId of new Set(scene.characterIds)) {
          const owned = this.db
            .prepare(
              `SELECT 1 FROM studio_project_characters
                WHERE project_id = ? AND character_id = ?`,
            )
            .get(content.projectId, characterId);
          if (!owned)
            throw new PersistenceConflictError(
              STUDIO_CHARACTER_NOT_FOUND,
              'A selected character is not in this project',
            );
          this.db
            .prepare(
              `INSERT INTO studio_scene_characters (
                 content_id, scene_order, character_id, created_at
               ) VALUES (?, ?, ?, ?)`,
            )
            .run(contentId, scene.sceneOrder, characterId, now);
        }
      }
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_scene_characters_set',
        contentId,
        { sceneCount: scenes.length },
        now,
      );
    });
    const updated = this.getStudioContent(contentId);
    if (!updated)
      throw new PersistenceError(STUDIO_CONTENT_NOT_FOUND, 'The content item was not read back');
    return updated;
  }

  public linkStudioContentGeneration(
    fields: { contentId: string; jobId: string; sceneOrder: number },
    correlationId: string,
  ): StudioContentGenerationLinkView {
    const now = this.now();
    this.transaction(() => {
      const content = this.db
        .prepare(
          `SELECT x.project_id, s.scenes_json
             FROM studio_workspace_content_items x JOIN koc_scripts s ON s.id = x.script_id
            WHERE x.id = ?`,
        )
        .get(fields.contentId) as { project_id: string; scenes_json: string } | undefined;
      if (!content)
        throw new PersistenceConflictError(
          STUDIO_CONTENT_NOT_FOUND,
          'The content item no longer exists',
        );
      const job = this.db.prepare('SELECT project_id FROM jobs WHERE id = ?').get(fields.jobId) as
        { project_id: string } | undefined;
      const scenes = asJson<KocScriptScene[]>(content.scenes_json);
      if (
        job?.project_id !== content.project_id ||
        !scenes.some((scene) => scene.order === fields.sceneOrder)
      )
        throw new PersistenceConflictError(
          STUDIO_CONTENT_GENERATION_CONFLICT,
          'The generation does not belong to this content scene',
        );
      const existing = this.db
        .prepare(
          'SELECT content_id, scene_order FROM studio_workspace_generation_links WHERE job_id = ?',
        )
        .get(fields.jobId) as { content_id: string; scene_order: number } | undefined;
      if (existing) {
        if (existing.content_id !== fields.contentId || existing.scene_order !== fields.sceneOrder)
          throw new PersistenceConflictError(
            STUDIO_CONTENT_GENERATION_CONFLICT,
            'The generation is already owned by another content scene',
          );
        return;
      }
      this.db
        .prepare(
          `INSERT INTO studio_workspace_generation_links (content_id, job_id, scene_order, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(fields.contentId, fields.jobId, fields.sceneOrder, now);
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_content_generation_link',
        fields.contentId,
        { sceneCount: 1 },
        now,
      );
    });
    return {
      contractVersion: 1,
      contentId: fields.contentId,
      jobId: fields.jobId,
      sceneOrder: fields.sceneOrder,
      createdAt: (
        this.db
          .prepare('SELECT created_at FROM studio_workspace_generation_links WHERE job_id = ?')
          .get(fields.jobId) as { created_at: string }
      ).created_at,
    };
  }

  /** Immutable creative lineage, available to future result/QC views without reading supplier files. */
  public aiQcRepository() {
    return new StudioAiQcRepository(this.db);
  }

  public getStudioPromptSource(jobId: string): PromptSource | null {
    const row = this.db
      .prepare(
        "SELECT data_json FROM checkpoints WHERE job_id = ? AND phase = 'prepared' ORDER BY created_at LIMIT 1",
      )
      .get(jobId) as { data_json: string } | undefined;
    if (!row) return null;
    const data = JSON.parse(row.data_json) as { promptSource?: unknown };
    const parsed = promptSourceSchema.safeParse(data.promptSource);
    return parsed.success ? parsed.data : null;
  }

  /** What a job was generated for, or null when no Studio target owns it (M06-1i §3). */
  public getStudioGenerationTargetKind(
    jobId: string,
  ): 'storyboard' | 'content_result' | 'character_look' | 'library' | null {
    const row = this.db
      .prepare('SELECT target_kind FROM studio_generation_targets WHERE job_id = ?')
      .get(jobId) as
      { target_kind: 'storyboard' | 'content_result' | 'character_look' | 'library' } | undefined;
    return row?.target_kind ?? null;
  }

  /**
   * Every durable scene link in the store, for the global Job Center (M06-1k §3.1).
   *
   * The same table and the same ordering the per-content read uses — `scene_order, created_at,
   * job_id` — because the scene-local ordinal is derived from that order and the Job Center must
   * show the ordinal the local surfaces show. `studio_content_generation_links` holds zero rows in
   * the entire database and is not read here or anywhere else.
   */
  public listAllStudioContentGenerationLinks(): StudioContentGenerationLinkView[] {
    return (
      this.db
        .prepare(
          `SELECT content_id, job_id, scene_order, created_at
             FROM studio_workspace_generation_links
            ORDER BY content_id, scene_order, created_at, job_id`,
        )
        .all() as Array<{
        content_id: string;
        job_id: string;
        scene_order: number;
        created_at: string;
      }>
    ).map((row) => ({
      contractVersion: 1,
      contentId: row.content_id,
      jobId: row.job_id,
      sceneOrder: row.scene_order,
      createdAt: row.created_at,
    }));
  }

  /**
   * Every Studio generation target, so a job with no scene link can still be placed under a project.
   *
   * A character look and a library generation carry a project and no content or scene; both are real
   * work a person started, and neither may vanish from a global view for want of a scene.
   */
  public listStudioGenerationTargets(): Array<{
    jobId: string;
    targetKind: 'storyboard' | 'content_result' | 'character_look' | 'library';
    projectId: string;
    contentId: string | null;
    sceneOrder: number | null;
  }> {
    return (
      this.db
        .prepare(
          `SELECT job_id, target_kind, project_id, content_id, scene_order
             FROM studio_generation_targets ORDER BY created_at, job_id`,
        )
        .all() as Array<{
        job_id: string;
        target_kind: 'storyboard' | 'content_result' | 'character_look' | 'library';
        project_id: string;
        content_id: string | null;
        scene_order: number | null;
      }>
    ).map((row) => ({
      jobId: row.job_id,
      targetKind: row.target_kind,
      projectId: row.project_id,
      contentId: row.content_id,
      sceneOrder: row.scene_order,
    }));
  }

  /** How many durable jobs exist, so a bounded read can say it was bounded rather than imply totality. */
  public countJobs(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS total FROM jobs').get() as
      { total: number } | undefined;
    return row?.total ?? 0;
  }

  public listStudioContentGenerationLinks(contentId: string): StudioContentGenerationLinkView[] {
    return (
      this.db
        .prepare(
          `SELECT content_id, job_id, scene_order, created_at
             FROM studio_workspace_generation_links
            WHERE content_id = ? ORDER BY scene_order, created_at, job_id`,
        )
        .all(contentId) as Array<{
        content_id: string;
        job_id: string;
        scene_order: number;
        created_at: string;
      }>
    ).map((row) => ({
      contractVersion: 1,
      contentId: row.content_id,
      jobId: row.job_id,
      sceneOrder: row.scene_order,
      createdAt: row.created_at,
    }));
  }

  public captureStudioGeneratedAsset(
    jobId: string,
    assetId: string,
    providerId: string,
    model: string,
    /**
     * Whether this asset was the generation's only usable candidate (M06-1f §3, M06-1g §4).
     *
     * It decides one thing and only one: whether a **storyboard** scene adopts it automatically. A
     * scene uses exactly one image, so a batch of several contains a choice, and a machine that
     * adopted the last one would be making that choice silently — which is how the wrong image
     * reaches a paid video generation. Character looks and the project library take every result
     * either way.
     *
     * Required rather than defaulted. It used to default to `{ soleUsableCandidate: true }`, so a
     * caller that forgot the argument adopted automatically — an omission resolving toward *the
     * machine decided*, which is the direction that loses a person's decision rather than the one
     * that refuses.
     */
    options: { soleUsableCandidate: boolean },
  ): void {
    const target = this.db
      .prepare(
        this.shotSchemaPresent()
          ? `SELECT target_kind, project_id, content_id, scene_order, character_id, shot_id
               FROM studio_generation_targets WHERE job_id = ?`
          : `SELECT target_kind, project_id, content_id, scene_order, character_id,
                    NULL AS shot_id
               FROM studio_generation_targets WHERE job_id = ?`,
      )
      .get(jobId) as
      | {
          target_kind: 'storyboard' | 'content_result' | 'character_look' | 'library';
          project_id: string;
          content_id: string | null;
          scene_order: number | null;
          character_id: string | null;
          shot_id: string | null;
        }
      | undefined;
    if (!target) return;
    const asset = this.db.prepare('SELECT project_id FROM assets WHERE id = ?').get(assetId) as
      { project_id: string } | undefined;
    if (asset?.project_id !== target.project_id)
      throw new PersistenceConflictError(
        'STUDIO_GENERATED_ASSET_OWNERSHIP_CONFLICT',
        'The generated asset does not belong to the Studio target project',
      );
    const now = this.now();
    this.transaction(() => {
      if (
        target.target_kind === 'storyboard' &&
        target.content_id &&
        target.scene_order &&
        options.soleUsableCandidate
      ) {
        // M06-2b: the frame belongs to the shot the target resolves to, through the one resolver. A
        // target with no shot reference is the primary's (the scene row) or the implicit shot's —
        // exactly the row this wrote before shots existed.
        this.writeShotOwnedFrame(
          this.resolveShotOwner(target.content_id, target.scene_order, target.shot_id),
          {
            contentId: target.content_id,
            sceneOrder: target.scene_order,
            assetId,
            providerId,
            model,
            chosenBy: 'generation',
            jobId,
          },
          now,
        );
      } else if (target.target_kind === 'character_look' && target.character_id) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO studio_character_look_assets (
               character_id, project_id, asset_id, created_at
             ) VALUES (?, ?, ?, ?)`,
          )
          .run(target.character_id, target.project_id, assetId, now);
      }
      // Every target kind, not only a library generation (M06-1h §4). A look, a storyboard frame
      // and a scene result each existed in the store, showed in Kết quả, and were absent from Thư
      // viện — which is where a person goes to reuse one. A link row, never a copy of the bytes;
      // where it came from is read from the generation's own target when the library is listed.
      this.db
        .prepare(
          `INSERT INTO studio_project_library_items (
             project_id, asset_id, asset_origin, label, kind, created_at
           ) VALUES (?, ?, 'generated', ?, 'generated', ?)
           ON CONFLICT(project_id, asset_id) DO NOTHING`,
        )
        .run(
          target.project_id,
          assetId,
          this.availableLibraryLabel(target.project_id, this.generatedLibraryLabel(assetId, model)),
          now,
        );
    });
  }

  /**
   * Records which asset a scene uses, and how it came to be the one (M06-1f §2, §3; M06-1g §1).
   *
   * One writer for both routes — the run that produced a single usable candidate, and the person who
   * picked one of several — so "the scene's media" has one shape however it was decided. Reversible
   * by construction: a person choosing again replaces the row and says so.
   *
   * ## The machine never overwrites a person
   *
   * The upsert used to be unconditional, and the sequence that cost a decision was an ordinary one:
   * generate four, look at four, choose the third — then run one more generation on the same scene
   * to try a variation. That generation returns one image, `soleUsableCandidate` is true, and the
   * row was silently replaced. The record then said the machine chose, and the next paid video
   * generation attached an image nobody picked.
   *
   * So the conflict clause states both halves of the rule in one predicate. A row saying a person
   * decided is never overwritten by the machine; a person may always overwrite anything, including
   * their own earlier choice. The predicate is deliberately one expression rather than a branch in
   * TypeScript: the rule is about the state of the row being replaced, which only the database can
   * see at the moment of replacement.
   *
   * The machine declining is not the end of it — a scene whose newer results nobody has looked at
   * says so on the surface, from the frame's own `job_id` and the scene's later generations
   * (`sceneHasUnreviewedResults`). Declining quietly would be a smaller version of the same defect.
   */
  private writeStoryboardFrame(
    frame: {
      contentId: string;
      sceneOrder: number;
      assetId: string;
      providerId: string;
      model: string;
      chosenBy: 'generation' | 'person';
      jobId: string | null;
    },
    now: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO studio_storyboard_frames (
           content_id, scene_order, asset_id, provider_id, model, created_at, chosen_by, job_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(content_id, scene_order) DO UPDATE SET
           asset_id = excluded.asset_id,
           provider_id = excluded.provider_id,
           model = excluded.model,
           created_at = excluded.created_at,
           chosen_by = excluded.chosen_by,
           job_id = excluded.job_id
         WHERE studio_storyboard_frames.chosen_by <> 'person'
            OR excluded.chosen_by = 'person'`,
      )
      .run(
        frame.contentId,
        frame.sceneOrder,
        frame.assetId,
        frame.providerId,
        frame.model,
        now,
        frame.chosenBy,
        frame.jobId,
      );
  }

  /**
   * The frame writer for a shot (M06-2b): the scene row for the primary or implicit shot, through
   * {@link writeStoryboardFrame}, and the sidecar row for any other shot.
   *
   * The sidecar's conflict clause is the scene row's predicate, copied verbatim: a row saying a
   * person decided is never overwritten by the machine, and a person may always overwrite anything.
   * Migration 034's trigger refuses a sidecar row for a primary shot, so the two halves cannot
   * overlap.
   */
  private writeShotOwnedFrame(
    owner: StudioShotOwner,
    frame: Parameters<SqliteStore['writeStoryboardFrame']>[0],
    now: string,
  ): void {
    if (owner.kind !== 'shot') {
      this.writeStoryboardFrame(frame, now);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO studio_shot_frames (
           shot_id, asset_id, provider_id, model, created_at, chosen_by, job_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(shot_id) DO UPDATE SET
           asset_id = excluded.asset_id,
           provider_id = excluded.provider_id,
           model = excluded.model,
           created_at = excluded.created_at,
           chosen_by = excluded.chosen_by,
           job_id = excluded.job_id
         WHERE studio_shot_frames.chosen_by <> 'person'
            OR excluded.chosen_by = 'person'`,
      )
      .run(
        owner.shotId,
        frame.assetId,
        frame.providerId,
        frame.model,
        now,
        frame.chosenBy,
        frame.jobId,
      );
  }

  /**
   * Records that a person chose this candidate as the scene's media (M06-1f §2, §3).
   *
   * Three things are checked before anything is written, and each of them is a way the wrong image
   * could otherwise reach a paid video generation: the scene must exist on this content item, the
   * asset must belong to the same project, and the asset must actually be a usable output of a
   * generation **linked to this content item**. The last one is the one that matters — without it a
   * person could bind any asset in the project to any scene, and the durable record would say a
   * generation produced something it never produced.
   */
  public chooseStudioSceneFrame(
    input: { contentId: string; sceneOrder: number; assetId: string; shotId?: string },
    correlationId: string,
  ): StudioContentView {
    const now = this.now();
    this.transaction(() => {
      const content = this.db
        .prepare('SELECT project_id, script_id FROM studio_workspace_content_items WHERE id = ?')
        .get(input.contentId) as { project_id: string; script_id: string } | undefined;
      if (!content)
        throw new PersistenceConflictError(
          STUDIO_CONTENT_NOT_FOUND,
          'Không tìm thấy nội dung này.',
        );
      const scene = this.db
        .prepare(
          'SELECT 1 AS present FROM studio_scene_creative_details WHERE content_id = ? AND scene_order = ?',
        )
        .get(input.contentId, input.sceneOrder) as { present: number } | undefined;
      const asset = this.db
        .prepare('SELECT project_id, job_id, mime_type FROM assets WHERE id = ?')
        .get(input.assetId) as
        { project_id: string; job_id: string; mime_type: string } | undefined;
      const jobId = asset?.job_id ?? '';
      // M06-2b. Whose frame this is, decided by the one resolver: a named shot must be an active
      // shot of this scene; no name is the primary on an explicit scene and the implicit shot
      // otherwise. On an explicit scene the image must come from a generation that resolves to that
      // same shot — one shot's output never becomes another shot's frame.
      const owner = this.resolveShotOwner(input.contentId, input.sceneOrder, input.shotId ?? null, {
        forWrite: true,
      });
      const fromThisShot =
        owner.kind === 'implicit'
          ? undefined
          : asset !== undefined && this.resolvedShotOfJob(jobId)?.shot?.shotId === owner.shotId;
      // The same rule the surface reads before it offers the action (M06-1h §2), enforced here from
      // the store's own facts rather than trusting that the surface asked it.
      const refusal = studioSceneFrameRefusal({
        sceneExists: scene !== undefined,
        assetInProject: asset?.project_id === content.project_id,
        mimeType: asset?.mime_type ?? null,
        fromThisContent:
          asset !== undefined &&
          (this.db
            .prepare(
              `SELECT 1 AS present FROM studio_workspace_generation_links
                WHERE content_id = ? AND job_id = ?
               UNION ALL
               SELECT 1 AS present FROM studio_generation_targets
                WHERE job_id = ? AND content_id = ?`,
            )
            .get(input.contentId, jobId, jobId, input.contentId) as
            { present: number } | undefined) !== undefined,
        ...(fromThisShot === undefined ? {} : { fromThisShot }),
        usable:
          asset !== undefined &&
          this.listUsableProviderResults(jobId).some((result) => result.assetId === input.assetId),
      });
      if (refusal !== null)
        throw new PersistenceConflictError(
          refusal === 'not_this_project'
            ? 'STUDIO_GENERATED_ASSET_OWNERSHIP_CONFLICT'
            : STUDIO_CONTENT_GENERATION_CONFLICT,
          STUDIO_SCENE_FRAME_REFUSAL_MESSAGES[refusal],
        );
      const intent = this.getGenerationIntent(jobId);
      this.writeShotOwnedFrame(
        owner,
        {
          contentId: input.contentId,
          sceneOrder: input.sceneOrder,
          assetId: input.assetId,
          // The same provider the worker records when it adopts a sole candidate, so the two
          // routes to this row cannot disagree about which provider produced the image.
          providerId: LIVE_PROVIDER_CAPABILITY_ID,
          model: intent?.settings.model ?? 'unknown',
          chosenBy: 'person',
          jobId,
        },
        now,
      );
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_scene_frame_chosen',
        input.contentId,
        { sceneOrder: input.sceneOrder },
        now,
      );
    });
    const updated = this.getStudioContent(input.contentId);
    if (!updated)
      throw new PersistenceError(
        'STUDIO_CONTENT_WRITE_FAILED',
        'The content item could not be read back',
      );
    return updated;
  }

  /**
   * Resolves one of a scene's declared reference requirements with a real reference (M06-1f §5).
   *
   * M06-1c §7.4 made a `reference_requirement` a durable unresolved need, and then nothing could
   * ever resolve it: the column was written `NULL` at import and never written again. So the video
   * surface showed *Trang phục đi biển · chưa có tư liệu* as a chip a person could read and not act
   * on, and the generation it gates could never become possible.
   *
   * The reference must belong to the same project as the content item. That is the whole check, and
   * it is the one that matters: a requirement resolved with another project's asset would attach
   * that asset to this project's paid generation.
   *
   * Reversible by resolving it again with a different reference. Nothing is deleted and the
   * requirement itself is never removed — it is what the scene says it needs, which does not stop
   * being true because somebody answered it.
   */
  public resolveStudioSceneReferenceRequirement(
    input: { contentId: string; sceneOrder: number; requirementOrder: number; referenceId: string },
    correlationId: string,
  ): StudioContentView {
    const now = this.now();
    this.transaction(() => {
      const content = this.db
        .prepare('SELECT project_id FROM studio_workspace_content_items WHERE id = ?')
        .get(input.contentId) as { project_id: string } | undefined;
      if (!content)
        throw new PersistenceConflictError(
          STUDIO_CONTENT_NOT_FOUND,
          'Không tìm thấy nội dung này.',
        );
      const requirement = this.db
        .prepare(
          `SELECT 1 AS present FROM studio_scene_reference_requirements
            WHERE content_id = ? AND scene_order = ? AND requirement_order = ?`,
        )
        .get(input.contentId, input.sceneOrder, input.requirementOrder) as
        { present: number } | undefined;
      if (!requirement)
        throw new PersistenceConflictError(
          STUDIO_CONTENT_GENERATION_CONFLICT,
          'Yêu cầu tư liệu này không còn thuộc cảnh đang mở.',
        );
      const reference = this.db
        .prepare('SELECT project_id FROM koc_references WHERE id = ?')
        .get(input.referenceId) as { project_id: string } | undefined;
      if (reference?.project_id !== content.project_id)
        throw new PersistenceConflictError(
          'STUDIO_REFERENCE_OWNERSHIP_CONFLICT',
          'Tư liệu này không thuộc dự án của nội dung.',
        );
      this.db
        .prepare(
          `UPDATE studio_scene_reference_requirements
              SET resolved_reference_id = ?, updated_at = ?
            WHERE content_id = ? AND scene_order = ? AND requirement_order = ?`,
        )
        .run(input.referenceId, now, input.contentId, input.sceneOrder, input.requirementOrder);
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_scene_reference_requirement_resolved',
        input.contentId,
        { sceneOrder: input.sceneOrder, requirementOrder: input.requirementOrder },
        now,
      );
    });
    const updated = this.getStudioContent(input.contentId);
    if (!updated)
      throw new PersistenceError(
        'STUDIO_CONTENT_WRITE_FAILED',
        'The content item could not be read back',
      );
    return updated;
  }

  public setProjectProviderLink(
    fields: {
      projectId: string;
      providerId: string;
      providerProjectId: string;
      providerProjectName: string;
      providerProjectUrl: string;
      expectedRevision: number | null;
    },
    correlationId: string,
  ): ProjectProviderLinkView {
    const now = this.now();
    this.transaction(() => {
      const existing = this.db
        .prepare('SELECT revision FROM project_provider_links WHERE project_id = ?')
        .get(fields.projectId) as { revision: number } | undefined;
      if (!existing && fields.expectedRevision !== null)
        throw new PersistenceConflictError(
          PROJECT_PROVIDER_LINK_REVISION_CONFLICT,
          'The provider project link no longer exists',
        );
      if (existing && existing.revision !== fields.expectedRevision)
        throw new PersistenceConflictError(
          PROJECT_PROVIDER_LINK_REVISION_CONFLICT,
          'The provider project link changed since it was read',
        );

      const inventory =
        fields.providerId === 'google_flow'
          ? (this.db
              .prepare(
                `SELECT provider_asset_id, media_kind, stable_label, canonical_media_url, observed_at
                   FROM provider_asset_inventory
                  WHERE provider = 'google.flow' AND media_kind IN ('image', 'video')
                   ORDER BY observed_at DESC, provider_asset_id`,
              )
              .all() as Array<{
              provider_asset_id: string;
              media_kind: string;
              stable_label: string | null;
              canonical_media_url: string | null;
              observed_at: string;
            }>)
          : [];
      const lastSyncedAt = inventory.length > 0 ? String(inventory[0]?.observed_at) : null;
      const provenance = inventory.length > 0 ? 'persisted_provider_observation' : 'never_synced';

      if (existing) {
        this.db
          .prepare(
            `UPDATE project_provider_links SET provider_id = ?, provider_project_id = ?,
               provider_project_name = ?, provider_project_url = ?, mirror_last_synced_at = ?,
               mirror_provenance = ?, revision = ?, updated_at = ?
             WHERE project_id = ? AND revision = ?`,
          )
          .run(
            fields.providerId,
            fields.providerProjectId,
            fields.providerProjectName,
            fields.providerProjectUrl,
            lastSyncedAt,
            provenance,
            existing.revision + 1,
            now,
            fields.projectId,
            existing.revision,
          );
        this.db
          .prepare('DELETE FROM provider_library_mirror_items WHERE project_id = ?')
          .run(fields.projectId);
      } else {
        this.db
          .prepare(
            `INSERT INTO project_provider_links (
               project_id, provider_id, provider_project_id, provider_project_name,
               provider_project_url, mirror_last_synced_at, mirror_provenance, revision,
               created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          )
          .run(
            fields.projectId,
            fields.providerId,
            fields.providerProjectId,
            fields.providerProjectName,
            fields.providerProjectUrl,
            lastSyncedAt,
            provenance,
            now,
            now,
          );
      }

      const insertMirror = this.db.prepare(
        `INSERT INTO provider_library_mirror_items (
           project_id, provider_asset_id, media_kind, label, canonical_media_url,
           local_asset_id, provenance, observed_at
         ) VALUES (?, ?, ?, ?, ?, NULL, 'persisted_provider_observation', ?)`,
      );
      for (const item of inventory) {
        insertMirror.run(
          fields.projectId,
          item.provider_asset_id,
          item.media_kind,
          item.stable_label ?? 'Provider media',
          item.canonical_media_url,
          item.observed_at,
        );
      }
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_project_provider_link_set',
        fields.projectId,
        { revision: existing ? existing.revision + 1 : 1, assetCount: inventory.length },
        now,
      );
    });
    const result = this.getProjectProviderLink(fields.projectId);
    if (!result) throw new PersistenceError('PROJECT_PROVIDER_LINK_WRITE_FAILED', 'Link not found');
    return result;
  }

  public getProjectProviderLink(projectId: string): ProjectProviderLinkView | null {
    const row = this.db
      .prepare('SELECT * FROM project_provider_links WHERE project_id = ?')
      .get(projectId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const items = this.db
      .prepare(
        `SELECT * FROM provider_library_mirror_items
           WHERE project_id = ? ORDER BY observed_at DESC, provider_asset_id`,
      )
      .all(projectId) as Array<Record<string, unknown>>;
    const lastSyncedAt = (row.mirror_last_synced_at as string | null) ?? null;
    return {
      contractVersion: 1,
      projectId,
      providerId: String(row.provider_id),
      providerProjectId: String(row.provider_project_id),
      providerProjectName: String(row.provider_project_name),
      providerProjectUrl: String(row.provider_project_url),
      revision: Number(row.revision),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      mirror: {
        items: items.map((item) => ({
          providerAssetId: String(item.provider_asset_id),
          mediaKind: String(item.media_kind) === 'video' ? 'video' : 'image',
          label: String(item.label),
          canonicalMediaUrl: (item.canonical_media_url as string | null) ?? null,
          localAssetId: (item.local_asset_id as string | null) ?? null,
          provenance:
            String(item.provenance) === 'fixture' ? 'fixture' : 'persisted_provider_observation',
          observedAt: String(item.observed_at),
        })),
        lastSyncedAt,
        ageSeconds: lastSyncedAt
          ? Math.max(0, Math.floor((this.clock.now().getTime() - Date.parse(lastSyncedAt)) / 1_000))
          : null,
        provenance:
          String(row.mirror_provenance) === 'fixture'
            ? 'fixture'
            : String(row.mirror_provenance) === 'persisted_provider_observation'
              ? 'persisted_provider_observation'
              : 'never_synced',
        sync: {
          available: false,
          reason: 'No provider-library synchronization adapter is configured',
        },
      },
    };
  }

  public createExternalManagedAsset(
    fields: {
      projectId: string;
      profileId: string;
      label: string;
      kind: string;
      notes: string;
      sourceName: string;
    },
    stored: {
      assetId: string;
      sha256: string;
      mimeType: string;
      sizeBytes: number;
      internalRelativePath: string;
      createdAt: string;
    },
    correlationId: string,
  ): ExternalAssetImportView {
    const referenceId = id('koc_reference');
    this.transaction(() => {
      fields = { ...fields, label: this.availableLibraryLabel(fields.projectId, fields.label) };
      // Library renames intentionally leave the reference row's label alone. Allocate its
      // internal display label independently so re-uploading that basename still succeeds.
      const referenceNames = new Set(
        (
          this.db
            .prepare('SELECT label FROM koc_references WHERE profile_id = ?')
            .all(fields.profileId) as Array<{ label: string }>
        ).map((row) => normalizeLibraryName(row.label)),
      );
      let referenceLabel = fields.label;
      for (let suffix = 2; referenceNames.has(normalizeLibraryName(referenceLabel)); suffix += 1) {
        const tail = '-' + String(suffix);
        referenceLabel = fields.label.slice(0, 120 - tail.length) + tail;
      }
      this.assertReferenceLabelAvailable(fields.profileId, referenceLabel, null);
      this.db
        .prepare(
          `INSERT INTO koc_references (
             id, project_id, profile_id, contract_version, label, kind, asset_sha256, mime_type,
             size_bytes, orchestrator_visibility, notes, revision, created_at, updated_at
           ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, 'private', ?, 1, ?, ?)`,
        )
        .run(
          referenceId,
          fields.projectId,
          fields.profileId,
          referenceLabel,
          fields.kind,
          stored.sha256,
          stored.mimeType,
          stored.sizeBytes,
          fields.notes,
          stored.createdAt,
          stored.createdAt,
        );
      this.db
        .prepare(
          `INSERT INTO external_managed_assets (
             id, project_id, reference_id, sha256, mime_type, size_bytes, source_name, label,
             internal_relative_path, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          stored.assetId,
          fields.projectId,
          referenceId,
          stored.sha256,
          stored.mimeType,
          stored.sizeBytes,
          fields.sourceName,
          fields.label,
          stored.internalRelativePath,
          stored.createdAt,
        );
      this.db
        .prepare(
          `INSERT INTO studio_project_library_items (
             project_id, asset_id, asset_origin, label, kind, created_at
           ) VALUES (?, ?, 'external', ?, ?, ?)`,
        )
        .run(fields.projectId, stored.assetId, fields.label, fields.kind, stored.createdAt);
      this.audit(
        correlationId,
        'mcp_or_local',
        'external_managed_asset_import',
        stored.assetId,
        { sizeBytes: stored.sizeBytes, referenceCount: 1 },
        stored.createdAt,
      );
    });
    const asset = this.listExternalManagedAssets(fields.projectId, 100).find(
      (entry) => entry.id === stored.assetId,
    );
    if (!asset) throw new PersistenceError('EXTERNAL_ASSET_WRITE_FAILED', 'Asset not found');
    return { contractVersion: 1, asset, referenceId };
  }

  public listExternalManagedAssets(projectId?: string, limit = 50): ExternalManagedAssetView[] {
    const rows = projectId
      ? (this.db
          .prepare(
            `SELECT * FROM external_managed_assets
               WHERE project_id = ? ORDER BY created_at DESC, id LIMIT ?`,
          )
          .all(projectId, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM external_managed_assets ORDER BY created_at DESC, id LIMIT ?')
          .all(limit) as Array<Record<string, unknown>>);
    return rows.map((row) => ({
      id: String(row.id),
      contractVersion: 1,
      projectId: String(row.project_id),
      referenceId: String(row.reference_id),
      sha256: String(row.sha256),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      source: 'external',
      sourceName: String(row.source_name),
      label: String(row.label),
      createdAt: String(row.created_at),
      resourceUri: `echoo://assets/${String(row.id)}`,
    }));
  }

  public getExternalManagedAssetStorage(referenceId: string): {
    assetId: string;
    projectId: string;
    sha256: string;
    mimeType: string;
    internalRelativePath: string;
  } | null {
    const row = this.db
      .prepare(
        `SELECT id, project_id, sha256, mime_type, internal_relative_path
           FROM external_managed_assets
          WHERE reference_id = ?`,
      )
      .get(referenceId) as
      | {
          id: string;
          project_id: string;
          sha256: string;
          mime_type: string;
          internal_relative_path: string;
        }
      | undefined;
    return row
      ? {
          assetId: row.id,
          projectId: row.project_id,
          sha256: row.sha256,
          mimeType: row.mime_type,
          internalRelativePath: row.internal_relative_path,
        }
      : null;
  }

  public getExternalManagedAssetStorageByAssetId(assetId: string): {
    referenceId: string;
    projectId: string;
    sha256: string;
    mimeType: string;
    internalRelativePath: string;
  } | null {
    const row = this.db
      .prepare(
        `SELECT reference_id, project_id, sha256, mime_type, internal_relative_path
           FROM external_managed_assets
          WHERE id = ?`,
      )
      .get(assetId) as
      | {
          reference_id: string;
          project_id: string;
          sha256: string;
          mime_type: string;
          internal_relative_path: string;
        }
      | undefined;
    return row
      ? {
          referenceId: row.reference_id,
          projectId: row.project_id,
          sha256: row.sha256,
          mimeType: row.mime_type,
          internalRelativePath: row.internal_relative_path,
        }
      : null;
  }

  /**
   * Where generated bytes came from, read from the job that produced them (M06-1c §7).
   *
   * The provider is the job's execution class and the model is the immutable generation intent's,
   * so this is provenance rather than a claim. A generated asset with no intent behind it — an
   * older row, or one a fake worker produced — reports `unknown` rather than inventing a provider.
   */
  private generatedAssetProvenance(jobId: unknown): StudioAssetProvenance {
    const intent = typeof jobId === 'string' ? this.getGenerationIntent(jobId) : null;
    if (!intent) return { origin: 'generated', providerId: 'unknown', model: 'unknown' };
    return { origin: 'generated', providerId: LIVE_PROVIDER, model: intent.settings.model };
  }

  /** All labels, including rows beyond the UI's bounded list, participate in uniqueness. */
  private availableLibraryLabel(projectId: string, base: string, exceptAssetId?: string): string {
    const names = new Set(
      (
        this.db
          .prepare('SELECT asset_id, label FROM studio_project_library_items WHERE project_id = ?')
          .all(projectId) as Array<{ asset_id: string; label: string }>
      )
        .filter((row) => row.asset_id !== exceptAssetId)
        .map((row) => normalizeLibraryName(row.label)),
    );
    let label = base;
    for (let suffix = 2; names.has(normalizeLibraryName(label)); suffix += 1) {
      const tail = '-' + String(suffix);
      label = base.slice(0, 120 - tail.length) + tail;
    }
    return label;
  }

  private generatedLibraryLabel(assetId: string, fallbackModel = 'media'): string {
    const asset = this.db
      .prepare('SELECT job_id, mime_type, created_at, metadata_json FROM assets WHERE id = ?')
      .get(assetId) as
      { job_id: string; mime_type: string; created_at: string; metadata_json: string } | undefined;
    if (!asset) return libraryNameSlug(fallbackModel) + '-' + assetId.slice(-6);
    const target = this.db
      .prepare('SELECT * FROM studio_generation_targets WHERE job_id = ?')
      .get(asset.job_id) as
      | {
          project_id: string;
          content_id: string | null;
          scene_order: number | null;
          target_kind: string;
          character_id: string | null;
        }
      | undefined;
    const intent = this.db
      .prepare('SELECT model FROM generation_intents WHERE job_id = ?')
      .get(asset.job_id) as { model: string } | undefined;
    const model = intent?.model ?? fallbackModel;
    const metadata = asJson<Record<string, unknown>>(asset.metadata_json);
    const result = this.db
      .prepare(
        'SELECT output_index FROM provider_results WHERE asset_id = ? ORDER BY output_index LIMIT 1',
      )
      .get(assetId) as { output_index: number } | undefined;
    const candidate =
      typeof metadata.candidateOrdinal === 'number'
        ? metadata.candidateOrdinal
        : (result?.output_index ?? 1);
    const job = this.db.prepare('SELECT created_at FROM jobs WHERE id = ?').get(asset.job_id) as
      { created_at: string } | undefined;
    const ordered = target
      ? this.db
          .prepare(
            'SELECT t.job_id FROM studio_generation_targets t JOIN jobs j ON j.id = t.job_id WHERE t.project_id = ? AND (j.created_at < ? OR (j.created_at = ? AND j.id <= ?)) AND t.content_id IS ? AND t.scene_order IS ? AND t.character_id IS ? ORDER BY j.created_at, j.id',
          )
          .all(
            target.project_id,
            job?.created_at ?? asset.created_at,
            job?.created_at ?? asset.created_at,
            asset.job_id,
            target.content_id,
            target.scene_order,
            target.character_id,
          )
      : [];
    const shot = this.resolvedShotOfJob(asset.job_id)?.shot;
    const ordinal = Math.max(
      1,
      shot ? this.jobsOf(shot.shotId).indexOf(asset.job_id) + 1 : ordered.length,
    );
    const pad = (value: number) => String(value).padStart(2, '0');
    if (target?.scene_order)
      return (
        'canh' +
        pad(target.scene_order) +
        (shot?.shotOrder != null ? '-shot' + pad(shot.shotOrder) : '') +
        (asset.mime_type.startsWith('video/') ? '-video' : '-anh') +
        pad(ordinal) +
        '-pa' +
        String(candidate)
      );
    if (target?.target_kind === 'character_look' && target.character_id) {
      const character = this.db
        .prepare('SELECT name FROM studio_characters WHERE id = ?')
        .get(target.character_id) as { name: string } | undefined;
      return (
        ('nhanvat-' + libraryNameSlug(character?.name ?? 'character')).slice(0, 115) +
        '-' +
        pad(ordinal)
      );
    }
    return (
      libraryNameSlug(model).slice(0, 100) +
      '-' +
      asset.created_at.slice(0, 10).replaceAll('-', '') +
      '-' +
      assetId.slice(-6)
    );
  }

  private writeLibraryLabel(
    projectId: string,
    assetId: string,
    label: string,
    correlationId: string,
  ): StudioLibraryRenameResult {
    const row = this.db
      .prepare(
        'SELECT label FROM studio_project_library_items WHERE project_id = ? AND asset_id = ?',
      )
      .get(projectId, assetId) as { label: string } | undefined;
    if (!row)
      throw new PersistenceConflictError('STUDIO_LIBRARY_ITEM_NOT_FOUND', 'Library item not found');
    const parsed = studioLibraryLabelSchema.safeParse(label);
    if (!parsed.success)
      throw new PersistenceConflictError('INVALID_INPUT', 'Invalid library name');
    if (this.availableLibraryLabel(projectId, parsed.data, assetId) !== parsed.data)
      throw new PersistenceConflictError(
        'STUDIO_LIBRARY_NAME_CONFLICT',
        'Tên này đã có trong thư viện',
      );
    this.db
      .prepare(
        'UPDATE studio_project_library_items SET label = ? WHERE project_id = ? AND asset_id = ?',
      )
      .run(parsed.data, projectId, assetId);
    this.audit(
      correlationId,
      'mcp_or_local',
      'studio_library_item_renamed',
      assetId,
      { projectId, oldLabel: row.label, newLabel: parsed.data },
      this.now(),
    );
    return { projectId, assetId, label: parsed.data };
  }

  public renameStudioProjectLibraryItem(
    projectId: string,
    assetId: string,
    label: string,
    correlationId: string,
  ): StudioLibraryRenameResult {
    return this.transaction(() => this.writeLibraryLabel(projectId, assetId, label, correlationId));
  }

  public autoNameStudioProjectLibrary(
    projectId: string,
    confirm: boolean,
    correlationId: string,
  ): StudioLibraryAutoNameResult {
    return this.transaction(() => {
      const rows = (
        this.db
          .prepare(
            "SELECT asset_id, label FROM studio_project_library_items WHERE project_id = ? AND asset_origin = 'generated' ORDER BY created_at, asset_id",
          )
          .all(projectId) as Array<{ asset_id: string; label: string }>
      ).filter(
        (row) =>
          /^Generated · .+/u.test(row.label) &&
          !this.db
            .prepare(
              "SELECT 1 FROM audit_events WHERE operation = 'studio_library_item_renamed' AND subject_id = ? AND json_extract(safe_payload_json, '$.projectId') = ? LIMIT 1",
            )
            .get(row.asset_id, projectId),
      );
      if (confirm)
        for (const row of rows)
          this.writeLibraryLabel(
            projectId,
            row.asset_id,
            this.availableLibraryLabel(
              projectId,
              this.generatedLibraryLabel(row.asset_id),
              row.asset_id,
            ),
            correlationId,
          );
      return { count: rows.length };
    });
  }

  public listStudioProjectLibrary(projectId: string, limit = 100): StudioProjectLibraryAssetView[] {
    const links = this.db
      .prepare(
        `SELECT * FROM studio_project_library_items
          WHERE project_id = ? ORDER BY created_at DESC, asset_id LIMIT ?`,
      )
      .all(projectId, limit) as Array<Record<string, unknown>>;
    return links.flatMap<StudioProjectLibraryAssetView>((link) => {
      if (String(link.asset_origin) === 'external') {
        const row = this.db
          .prepare('SELECT * FROM external_managed_assets WHERE id = ?')
          .get(String(link.asset_id)) as Record<string, unknown> | undefined;
        if (!row) return [];
        const mediaType = studioMediaTypeFromMime(String(row.mime_type));
        if (!mediaType)
          throw new PersistenceError(
            'STUDIO_LIBRARY_MEDIA_INVALID',
            'Project library asset has an unsupported managed MIME type',
          );
        return [
          {
            contractVersion: 1 as const,
            projectId,
            assetId: String(row.id),
            referenceId: String(row.reference_id),
            sha256: String(row.sha256),
            mimeType: String(row.mime_type),
            mediaType,
            sizeBytes: Number(row.size_bytes),
            source: 'uploaded' as const,
            // Recorded, never typed (M06-1c §7). A row whose bytes a person put there has one
            // possible provenance, and it is not a free-text field.
            provenance: { origin: 'uploaded' as const },
            label: String(link.label),
            kind: (studioLibraryKinds as readonly string[]).includes(String(link.kind))
              ? (String(link.kind) as StudioLibraryKind)
              : ('character' as const),
            createdAt: String(link.created_at),
            resourceUri: `echoo://assets/${String(row.id)}`,
            generatedFor: null,
            usages: this.libraryItemUsages(projectId, String(row.id), String(row.reference_id)),
          },
        ];
      }
      const row = this.db
        .prepare('SELECT * FROM assets WHERE id = ?')
        .get(String(link.asset_id)) as Record<string, unknown> | undefined;
      if (!row) return [];
      const mediaType = studioMediaTypeFromMime(String(row.mime_type));
      if (!mediaType)
        throw new PersistenceError(
          'STUDIO_LIBRARY_MEDIA_INVALID',
          'Project library asset has an unsupported managed MIME type',
        );
      return [
        {
          contractVersion: 1 as const,
          projectId,
          assetId: String(row.id),
          referenceId: null,
          sha256: String(row.sha256),
          mimeType: String(row.mime_type),
          mediaType,
          sizeBytes: Number(row.size_bytes),
          source: 'generated' as const,
          // The provider and model that actually produced these bytes, read from the job's own
          // immutable generation intent rather than from a label anybody wrote.
          provenance: this.generatedAssetProvenance(row.job_id),
          label: String(link.label),
          kind: 'generated' as const,
          createdAt: String(link.created_at),
          resourceUri: `echoo://assets/${String(row.id)}`,
          generatedFor: this.generatedFor(row.job_id),
          usages: this.libraryItemUsages(projectId, String(row.id), null),
        },
      ];
    });
  }

  /** What a generated asset was made for, from its generation's own target (M06-1h §4). */
  private generatedFor(jobId: unknown): StudioGeneratedFor | null {
    if (typeof jobId !== 'string') return null;
    const target = this.db
      .prepare(
        `SELECT t.target_kind, t.scene_order, c.title AS content_title, ch.name AS character_name
           FROM studio_generation_targets t
           LEFT JOIN studio_workspace_content_items c ON c.id = t.content_id
           LEFT JOIN studio_characters ch ON ch.id = t.character_id
          WHERE t.job_id = ?`,
      )
      .get(jobId) as
      | {
          target_kind: StudioGeneratedFor['target'];
          scene_order: number | null;
          content_title: string | null;
          character_name: string | null;
        }
      | undefined;
    const shot = this.resolvedShotOfJob(jobId)?.shot;
    return target
      ? {
          target: target.target_kind,
          contentTitle: target.content_title,
          sceneOrder: target.scene_order,
          ...(shot ? { shotOrder: shot.shotOrder } : {}),
          characterName: target.character_name,
        }
      : null;
  }

  /**
   * Everything in this project that uses a library item, for the person deciding to remove it
   * (M06-1h §5).
   *
   * Each usage points at the asset or its reference directly, which is why removing the library link
   * breaks none of them. A generated asset is used by storyboard frames and looks; an upload by the
   * characters, requirements and scripts that name its reference.
   */
  private libraryItemUsages(
    projectId: string,
    assetId: string,
    referenceId: string | null,
  ): StudioLibraryItemUsage[] {
    const usages: StudioLibraryItemUsage[] = [];
    for (const frame of this.db
      .prepare(
        `SELECT c.title, f.scene_order FROM studio_storyboard_frames f
           JOIN studio_workspace_content_items c ON c.id = f.content_id
          WHERE f.asset_id = ? AND c.project_id = ? ORDER BY c.title, f.scene_order`,
      )
      .all(assetId, projectId) as Array<{ title: string; scene_order: number }>)
      usages.push({
        kind: 'storyboard_frame',
        contentTitle: frame.title,
        sceneOrder: frame.scene_order,
      });
    for (const look of this.db
      .prepare(
        `SELECT ch.name FROM studio_character_look_assets l
           JOIN studio_characters ch ON ch.id = l.character_id
          WHERE l.asset_id = ? AND l.project_id = ? ORDER BY ch.name`,
      )
      .all(assetId, projectId) as Array<{ name: string }>)
      usages.push({ kind: 'character_look', characterName: look.name });
    if (referenceId === null) return usages;
    for (const character of this.db
      .prepare(
        `SELECT ch.name FROM studio_project_characters p
           JOIN studio_characters ch ON ch.id = p.character_id
          WHERE p.canonical_reference_id = ? AND p.project_id = ? ORDER BY ch.name`,
      )
      .all(referenceId, projectId) as Array<{ name: string }>)
      usages.push({ kind: 'character_canonical', characterName: character.name });
    for (const look of this.db
      .prepare(
        `SELECT ch.name FROM studio_character_looks l
           JOIN studio_characters ch ON ch.id = l.character_id
          WHERE l.reference_id = ? AND l.project_id = ? ORDER BY ch.name`,
      )
      .all(referenceId, projectId) as Array<{ name: string }>)
      usages.push({ kind: 'character_look', characterName: look.name });
    for (const requirement of this.db
      .prepare(
        `SELECT c.title, r.scene_order, r.label FROM studio_scene_reference_requirements r
           JOIN studio_workspace_content_items c ON c.id = r.content_id
          WHERE r.resolved_reference_id = ? AND c.project_id = ?
          ORDER BY c.title, r.scene_order, r.requirement_order`,
      )
      .all(referenceId, projectId) as Array<{ title: string; scene_order: number; label: string }>)
      usages.push({
        kind: 'scene_requirement',
        contentTitle: requirement.title,
        sceneOrder: requirement.scene_order,
        label: requirement.label,
      });
    for (const script of this.db
      .prepare(
        `SELECT c.title FROM studio_workspace_content_items c
           JOIN koc_scripts s ON s.id = c.script_id
           JOIN json_each(s.reference_ids_json) AS ref ON ref.value = ?
          WHERE c.project_id = ? ORDER BY c.title`,
      )
      .all(referenceId, projectId) as Array<{ title: string }>)
      usages.push({ kind: 'script_reference', contentTitle: script.title });
    return usages;
  }

  /**
   * Takes an item out of this project's library, and only that (M06-1h §5).
   *
   * A decision about the project's collection, not about bytes. The managed asset, its reference,
   * every storyboard frame, look, requirement and script that uses it, and every other project's
   * library link are untouched: each of those points at the asset or reference directly, and none of
   * them at this row. Nothing is deleted from the store, and the result does not claim it was.
   */
  public removeStudioProjectLibraryItem(
    input: { projectId: string; assetId: string },
    correlationId: string,
  ): StudioProjectLibraryRemoveResult {
    const now = this.now();
    let usageCount = 0;
    this.transaction(() => {
      const link = this.db
        .prepare(
          'SELECT 1 AS present FROM studio_project_library_items WHERE project_id = ? AND asset_id = ?',
        )
        .get(input.projectId, input.assetId) as { present: number } | undefined;
      if (!link)
        throw new PersistenceConflictError(
          'STUDIO_LIBRARY_ASSET_NOT_FOUND',
          'Mục này không còn trong thư viện dự án.',
        );
      const reference = this.db
        .prepare('SELECT reference_id FROM external_managed_assets WHERE id = ?')
        .get(input.assetId) as { reference_id: string } | undefined;
      usageCount = this.libraryItemUsages(
        input.projectId,
        input.assetId,
        reference?.reference_id ?? null,
      ).length;
      this.db
        .prepare('DELETE FROM studio_project_library_items WHERE project_id = ? AND asset_id = ?')
        .run(input.projectId, input.assetId);
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_project_library_item_removed',
        input.assetId,
        { usageCount },
        now,
      );
    });
    return {
      contractVersion: 1,
      projectId: input.projectId,
      assetId: input.assetId,
      usageCount,
    };
  }

  /**
   * Takes one generated look off one character, and only that (M06-1i §7).
   *
   * `studio_character_look_assets` is the same shape of link as a library row, and it gets the same
   * guarantee: the managed asset, its library entry, every storyboard frame that uses it and every
   * other character's look are untouched, because each of those points at the asset directly. The
   * usage count excludes the link being removed.
   */
  public removeStudioCharacterLookAsset(
    input: { characterId: string; projectId: string; assetId: string },
    correlationId: string,
  ): StudioCharacterLookRemoveResult {
    const now = this.now();
    let usageCount = 0;
    this.transaction(() => {
      const link = this.db
        .prepare(
          `SELECT 1 AS present FROM studio_character_look_assets
            WHERE character_id = ? AND project_id = ? AND asset_id = ?`,
        )
        .get(input.characterId, input.projectId, input.assetId) as { present: number } | undefined;
      if (!link)
        throw new PersistenceConflictError(
          'STUDIO_CHARACTER_LOOK_NOT_FOUND',
          'Diện mạo này không còn gắn với nhân vật.',
        );
      this.db
        .prepare(
          'DELETE FROM studio_character_look_assets WHERE character_id = ? AND project_id = ? AND asset_id = ?',
        )
        .run(input.characterId, input.projectId, input.assetId);
      usageCount = this.libraryItemUsages(input.projectId, input.assetId, null).length;
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_character_look_removed',
        input.assetId,
        { usageCount },
        now,
      );
    });
    return {
      contractVersion: 1,
      characterId: input.characterId,
      projectId: input.projectId,
      assetId: input.assetId,
      usageCount,
    };
  }

  public linkStudioProjectLibraryAsset(
    projectId: string,
    assetId: string,
    label: string | undefined,
    correlationId: string,
  ): StudioProjectLibraryAssetView {
    const external = this.db
      .prepare('SELECT label, created_at FROM external_managed_assets WHERE id = ?')
      .get(assetId) as { label: string; created_at: string } | undefined;
    const generated = this.db.prepare('SELECT created_at FROM assets WHERE id = ?').get(assetId) as
      { created_at: string } | undefined;
    if (!external && !generated)
      throw new PersistenceConflictError('STUDIO_LIBRARY_ASSET_NOT_FOUND', 'Asset not found');
    const now = this.now();
    this.transaction(() => {
      const project = this.db
        .prepare('SELECT 1 FROM studio_project_metadata WHERE project_id = ?')
        .get(projectId);
      if (!project)
        throw new PersistenceConflictError(
          STUDIO_PROJECT_INCOMPLETE,
          'The Studio workspace no longer exists',
        );
      const existing = this.db
        .prepare(
          'SELECT label FROM studio_project_library_items WHERE project_id = ? AND asset_id = ?',
        )
        .get(projectId, assetId) as { label: string } | undefined;
      this.db
        .prepare(
          `INSERT INTO studio_project_library_items (
             project_id, asset_id, asset_origin, label, kind, created_at
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(project_id, asset_id) DO UPDATE SET label = excluded.label`,
        )
        .run(
          projectId,
          assetId,
          external ? 'external' : 'generated',
          this.availableLibraryLabel(
            projectId,
            label ?? existing?.label ?? external?.label ?? this.generatedLibraryLabel(assetId),
            assetId,
          ),
          external ? 'product' : 'generated',
          now,
        );
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_project_library_link',
        assetId,
        { projectCount: 1 },
        now,
      );
    });
    const linked = this.listStudioProjectLibrary(projectId).find(
      (item) => item.assetId === assetId,
    );
    if (!linked) throw new PersistenceError('STUDIO_LIBRARY_LINK_FAILED', 'Asset link not found');
    return linked;
  }

  /**
   * Creates one job, and — when the caller supplies a client request identity — creates it at most
   * once per intention (KI-107).
   *
   * The deduplication lookup, the digest comparison, and the job creation are one transaction. An
   * application-layer check could not be the authority here: two overlapping enqueues of the same
   * intention would both read "not seen yet" before either wrote, which is exactly the double-click
   * this layer exists to catch.
   */
  public enqueue(
    plan: PersistenceExecutionPlan,
    estimate: CostEstimate,
    correlationId: string,
    binding?: ScriptEnqueueBinding,
    clientRequest?: ClientRequestIdentity,
    provenance: JobProvenance = DEFAULT_JOB_PROVENANCE,
  ): EnqueueOutcome {
    const ids: Ids = {
      jobId: id('job'),
      runId: id('run'),
      nodeRunId: id('node'),
      actionAttemptId: id('action'),
    };
    const now = this.now();
    const finalNodeId = plan.orderedNodeIds.at(-1) ?? 'fake_artifact';
    /** Read inside the transaction from durable releases; never supplied by a caller (D-107). */
    let liveAuthorizationEpoch = 0;
    return this.transaction(() => {
      const production =
        provenance.liveAuthorization !== undefined &&
        this.hasProductionApproval(provenance.liveAuthorization.approvalRequestId);
      if (production && !this.productionComposition)
        throw new PersistenceConflictError(
          'PRODUCTION_TRANSACTION_REQUIRED',
          'Use the production batch transaction',
        );
      const initialState = production ? 'awaiting_approval' : 'queued';
      if (clientRequest) {
        const seen = this.db
          .prepare(
            'SELECT job_id, operation, request_digest FROM client_requests WHERE client_request_id = ?',
          )
          .get(clientRequest.clientRequestId) as
          { job_id: string; operation: string; request_digest: string } | undefined;
        if (seen) {
          // Checked before anything is created, and it aborts the transaction rather than
          // returning an outcome. The same intention describing different work means the client
          // held an identity across an edit, and neither silent option is acceptable: returning
          // the first job answers a question nobody asked, and creating a second job under one
          // identity is the duplicate this table exists to prevent.
          if (
            seen.operation !== clientRequest.operation ||
            seen.request_digest !== clientRequest.digest
          ) {
            throw new PersistenceConflictError(
              CLIENT_REQUEST_DIGEST_MISMATCH,
              'This client request identity was already recorded for different work',
            );
          }
          this.audit(
            correlationId,
            'mcp_or_local',
            'fake_jobs_enqueue',
            seen.job_id,
            {
              inputHash: plan.inputHash,
              clientRequestId: clientRequest.clientRequestId,
              deduplicated: true,
            },
            now,
          );
          return { outcome: 'deduplicated' as const, jobId: seen.job_id };
        }
      }
      // The one place a live class and its authorization are checked against each other, and it is
      // the durable write rather than the caller. A live job without a bound approval, or a fake
      // job carrying one, is a state the database refuses to hold rather than a mistake a code
      // review has to notice.
      const live = isLiveExecutionClass(provenance.executionClass);
      if (live !== (provenance.liveAuthorization !== undefined)) {
        throw new PersistenceConflictError(
          LIVE_PROVENANCE_INCONSISTENT,
          'A live job must carry exactly one bound authorization, and a fake job none',
        );
      }
      if (live !== (provenance.generationIntent !== undefined)) {
        throw new PersistenceConflictError(
          LIVE_PROVENANCE_INCONSISTENT,
          'A live job must carry exactly one immutable generation intent, and a fake job none',
        );
      }
      if (live !== (provenance.providerProjectBinding !== undefined)) {
        throw new PersistenceConflictError(
          LIVE_PROVENANCE_INCONSISTENT,
          'A live Studio job must carry exactly one provider-project binding, and a fake job none',
        );
      }
      if (live && !mayOriginateLiveAction(provenance.origin)) {
        throw new PersistenceConflictError(
          LIVE_ORIGIN_FORBIDDEN,
          'This originator may not create a live job',
        );
      }
      const existingWorkflow = this.db
        .prepare('SELECT project_id, input_hash FROM workflow_definitions WHERE id = ?')
        .get(plan.workflowId) as { project_id: string; input_hash: string } | undefined;
      if (
        existingWorkflow &&
        (existingWorkflow.project_id !== plan.snapshot.projectId ||
          existingWorkflow.input_hash !== plan.inputHash)
      ) {
        throw new Error('WORKFLOW_ID_CONFLICT');
      }
      this.db
        .prepare(
          'INSERT OR IGNORE INTO workflow_definitions (id, project_id, contract_version, input_hash, snapshot_json, plan_json, created_at) VALUES (?, ?, 1, ?, ?, ?, ?)',
        )
        .run(
          plan.workflowId,
          plan.snapshot.projectId,
          plan.inputHash,
          JSON.stringify(plan.snapshot),
          JSON.stringify({ orderedNodeIds: plan.orderedNodeIds }),
          now,
        );
      // Lineage is written on the new job and nowhere else (M06-1k §5). The predecessor must exist
      // and must belong to the same project — a retry that crossed projects would put a job under a
      // history it does not share. It is a reference, not a binding: nothing about the predecessor's
      // approval, presence proof or reservation is inherited.
      if (provenance.retryOfJobId !== undefined) {
        const predecessor = this.jobRow(provenance.retryOfJobId);
        if (predecessor?.project_id !== plan.snapshot.projectId) {
          throw new PersistenceConflictError(
            STUDIO_RETRY_PREDECESSOR_INVALID,
            'The job this retry names was not found in this project',
          );
        }
      }
      // `retry_of_job_id` is named only when there is lineage to write. A first attempt — which is
      // every job this product created before M06-1k — inserts exactly the columns it always did and
      // leaves the nullable one to its default. That keeps a job created by an older build and a job
      // created now byte-identical rows, and it means a schema with no place for lineage refuses a
      // retry rather than silently dropping it.
      const retryOfJobId = provenance.retryOfJobId;
      this.db
        .prepare(
          `INSERT INTO jobs (id, project_id, workflow_id, state, input_hash, input_snapshot_json, cost_estimate_json, fake_scenario, execution_class, origin, created_at, updated_at${
            retryOfJobId === undefined ? '' : ', retry_of_job_id'
          }) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${retryOfJobId === undefined ? '' : ', ?'})`,
        )
        .run(
          ids.jobId,
          plan.snapshot.projectId,
          plan.workflowId,
          initialState,
          plan.inputHash,
          JSON.stringify(plan.snapshot),
          JSON.stringify(estimate),
          plan.snapshot.fakeScenario,
          // Written once, here, and frozen by `jobs_execution_provenance_immutable`. Nothing
          // downstream recomputes it, and nothing can move a job from one class to the other.
          provenance.executionClass,
          provenance.origin,
          now,
          now,
          ...(retryOfJobId === undefined ? [] : [retryOfJobId]),
        );
      this.db
        .prepare(`INSERT INTO runs (id, job_id, attempt_number, state) VALUES (?, ?, 1, 'queued')`)
        .run(ids.runId, ids.jobId);
      this.db
        .prepare(`INSERT INTO node_runs (id, run_id, node_id, state) VALUES (?, ?, ?, 'queued')`)
        .run(ids.nodeRunId, ids.runId, finalNodeId);
      this.db
        .prepare(
          `INSERT INTO action_attempts (id, node_run_id, attempt_number, idempotency_key, state, created_at) VALUES (?, ?, 1, ?, 'queued', ?)`,
        )
        // The key identifies the logical external request, so it is derived from the job and the
        // request scope — never from `attemptNumber`, never randomly, and deliberately not from the
        // payload. A content-derived key would make two enqueues of identical content collide on
        // one key across two different jobs, and would make "same key, different payload"
        // unrepresentable rather than enforced. The digest is carried separately.
        .run(
          ids.actionAttemptId,
          ids.nodeRunId,
          deriveIdempotencyKey({ jobId: ids.jobId, scope: finalNodeId }),
          now,
        );
      this.db
        .prepare(
          `INSERT INTO checkpoints (id, job_id, run_id, node_run_id, action_attempt_id, phase, data_json, created_at) VALUES (?, ?, ?, ?, ?, 'prepared', ?, ?)`,
        )
        .run(
          id('checkpoint'),
          ids.jobId,
          ids.runId,
          ids.nodeRunId,
          ids.actionAttemptId,
          JSON.stringify({ inputHash: plan.inputHash }),
          now,
        );
      this.appendEvent(
        ids.jobId,
        production ? 'job_awaiting_production_prepare' : 'job_queued',
        initialState,
        0,
        correlationId,
        { estimate },
        now,
      );
      if (binding) {
        this.assertPreflightExpectationHolds(binding);
        this.db
          .prepare(
            `INSERT INTO job_script_bindings (job_id, script_id, workflow_json, profile_revision, preflight_report_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            ids.jobId,
            binding.scriptId,
            JSON.stringify(binding.workflow),
            binding.profileRevision,
            binding.preflightReportId,
            now,
          );
        for (const [position, referenceId] of binding.referenceIds.entries()) {
          this.db
            .prepare(
              'INSERT INTO job_binding_references (job_id, reference_id, position) VALUES (?, ?, ?)',
            )
            .run(ids.jobId, referenceId, position);
        }
        this.audit(
          correlationId,
          'mcp_or_local',
          'koc_scripts_enqueue',
          binding.scriptId,
          {
            profileRevision: binding.profileRevision,
            sceneCount: binding.workflow.scenes.length,
            referenceCount: binding.referenceIds.length,
            preflightReportId: binding.preflightReportId,
          },
          now,
        );
      }
      if (provenance.studioGenerationTarget) {
        const target = provenance.studioGenerationTarget;
        let sceneShot: StudioShotView | null = null;
        if (target.projectId !== plan.snapshot.projectId)
          throw new PersistenceConflictError(
            'STUDIO_GENERATION_TARGET_CONFLICT',
            'The Studio target project changed before the live job was created',
          );
        if (target.kind === 'storyboard' || target.kind === 'content_result') {
          const content = this.db
            .prepare(
              'SELECT project_id, script_id FROM studio_workspace_content_items WHERE id = ?',
            )
            .get(target.contentId) as { project_id: string; script_id: string } | undefined;
          const script = binding ? this.getKocScript(binding.scriptId) : null;
          if (
            content?.project_id !== plan.snapshot.projectId ||
            content.script_id !== binding?.scriptId ||
            !script?.scenes.some((scene) => scene.order === target.sceneOrder)
          )
            throw new PersistenceConflictError(
              'STUDIO_CONTENT_GENERATION_CONFLICT',
              'The Studio scene target changed before the live job was created',
            );
          // M06-2a, Amendment A02 §3 (M2); M06-2c1. Inside the enqueue transaction, through the one
          // resolver. A named shot must be a shot of this scene (else the resolver refuses); a target
          // that names none resolves to the explicit scene's primary **by its flag**. Either way a
          // job is never created for an archived shot. An implicit scene resolves to nothing and
          // writes exactly the row it always did.
          sceneShot = this.resolvedShot({
            contentId: target.contentId,
            sceneOrder: target.sceneOrder,
            shotId: target.shotId ?? null,
          });
          if (sceneShot?.archived)
            throw new PersistenceConflictError(
              STUDIO_SHOT_TARGET_CONFLICT,
              target.shotId === undefined
                ? 'Shot gốc của cảnh này đã được lưu trữ; khôi phục shot trước khi tạo.'
                : 'Shot này đã được lưu trữ; khôi phục shot trước khi tạo.',
            );
          // M06-2a review L1. The request was built from one revision of the shot's content; if the
          // shot was edited since, the person reviewed a prompt that is no longer the shot's, and
          // nothing is created. An implicit scene has no shot revision to have been built from.
          if (
            target.expectedShotContentRevision !== undefined &&
            sceneShot?.contentRevision !== target.expectedShotContentRevision
          )
            throw new PersistenceConflictError(
              STUDIO_SHOT_TARGET_CONFLICT,
              'Shot đã được sửa sau khi xem lại; mở lại phần xem lại để tạo theo nội dung mới.',
            );
          this.db
            .prepare(
              `INSERT INTO studio_workspace_generation_links (
                 content_id, job_id, scene_order, created_at
               ) VALUES (?, ?, ?, ?)`,
            )
            .run(target.contentId, ids.jobId, target.sceneOrder, now);
        } else if (
          target.kind === 'character_look' &&
          !this.db
            .prepare(
              'SELECT 1 FROM studio_project_characters WHERE project_id = ? AND character_id = ?',
            )
            .get(target.projectId, target.characterId)
        ) {
          throw new PersistenceConflictError(
            'STUDIO_CHARACTER_GENERATION_CONFLICT',
            'The Studio character target changed before the live job was created',
          );
        }
        // The resolved shot's content revision is recorded for every target that resolves to an
        // explicit shot, the primary included (A02 §2). `shot_id` is written exactly when the
        // target named one (M06-2c1); a target that named none keeps NULL and resolves by the flag.
        // A target of an implicit scene names neither column, so its row is byte-identical to a
        // pre-034 row.
        const namedShotId =
          (target.kind === 'storyboard' || target.kind === 'content_result') && sceneShot
            ? (target.shotId ?? null)
            : null;
        this.db
          .prepare(
            `INSERT INTO studio_generation_targets (
               job_id, target_kind, project_id, content_id, scene_order, character_id, created_at${
                 sceneShot ? ', shot_content_revision' : ''
               }${namedShotId !== null ? ', shot_id' : ''}
             ) VALUES (?, ?, ?, ?, ?, ?, ?${sceneShot ? ', ?' : ''}${namedShotId !== null ? ', ?' : ''})`,
          )
          .run(
            ids.jobId,
            target.kind,
            target.projectId,
            target.kind === 'storyboard' || target.kind === 'content_result'
              ? target.contentId
              : null,
            target.kind === 'storyboard' || target.kind === 'content_result'
              ? target.sceneOrder
              : null,
            target.kind === 'character_look' ? target.characterId : null,
            now,
            ...(sceneShot ? [sceneShot.contentRevision] : []),
            ...(namedShotId !== null ? [namedShotId] : []),
          );
        // Optional creative lineage is copied into this new job's existing prepared checkpoint.
        // It never changes the provider intent, consent, billing or enqueue outcome.
        if (
          (target.kind === 'storyboard' || target.kind === 'content_result') &&
          provenance.generationIntent
        ) {
          const draft = this.getStudioGenerationDraft({
            contentId: target.contentId,
            sceneOrder: target.sceneOrder,
            targetKind: target.kind,
            ...(target.shotId ? { shotId: target.shotId } : {}),
          });
          if (
            draft?.configuration.promptSource &&
            draft.configuration.promptOverride === provenance.generationIntent.prompt
          ) {
            this.db
              .prepare(
                "UPDATE checkpoints SET data_json = ? WHERE job_id = ? AND phase = 'prepared'",
              )
              .run(
                JSON.stringify({
                  inputHash: plan.inputHash,
                  promptSource: draft.configuration.promptSource,
                }),
                ids.jobId,
              );
          }
        }
      }
      if (provenance.liveAuthorization) {
        // One approval authorizes one live job **per epoch**, and one presence proof backs one. The
        // unique indexes enforce it; this check is inside the same transaction so the caller gets a
        // stable typed code instead of a driver message (ENGINEERING_STANDARDS §2).
        //
        // The epoch is read from the durable releases rather than supplied: a caller cannot ask to
        // spend an approval again, it can only benefit from a release that already proved the
        // previous job never reached the provider (D-107). With no release the value is `0` and this
        // is exactly migration `014`'s rule.
        liveAuthorizationEpoch = this.currentAuthorizationEpoch(
          provenance.liveAuthorization.approvalRequestId,
          provenance.liveAuthorization.presenceProofId,
        );
        const spent = this.db
          .prepare(
            `SELECT 1 AS present FROM live_job_authorizations
              WHERE (approval_request_id = ? OR presence_proof_id = ?)
                AND authorization_epoch = ?`,
          )
          .get(
            provenance.liveAuthorization.approvalRequestId,
            provenance.liveAuthorization.presenceProofId,
            liveAuthorizationEpoch,
          ) as { present: number } | undefined;
        if (spent) {
          throw new PersistenceConflictError(
            LIVE_APPROVAL_ALREADY_SPENT,
            'This approval has already authorized a live generation',
          );
        }
        const preparation = provenance.liveAuthorization.preparation;
        // A store opened on a pre-045 schema has no binding columns: every approval there is
        // unbound, and a prepared job cannot be created on it at all.
        if (preparation && !this.preparationSchemaPresent())
          throw new PersistenceConflictError(
            PREPARATION_BINDING_INVALID,
            'This store has no preparation schema',
          );
        const approvalBinding = !this.preparationSchemaPresent()
          ? undefined
          : (this.db
              .prepare(
                `SELECT generation_preparation_id AS id, generation_preparation_digest AS digest
               FROM approval_requests WHERE id = ?`,
              )
              .get(provenance.liveAuthorization.approvalRequestId) as
              { id: string | null; digest: string | null } | undefined);
        // The approval's immutable 045 binding and the enqueue binding must be the same pair, and
        // neither side may be present alone (WS-B1-GEN E2). A legacy approval keeps NULL.
        if (
          (approvalBinding?.id ?? null) !== (preparation?.id ?? null) ||
          (approvalBinding?.digest ?? null) !== (preparation?.digest ?? null)
        ) {
          throw new PersistenceConflictError(
            PREPARATION_BINDING_INVALID,
            'The live job preparation binding differs from the approved preparation',
          );
        }
        if (preparation) {
          // One preparation authorizes at most one paid job, including after a release of its
          // approval. A typed refusal here; the 045 unique index is the second layer.
          const bound = this.db
            .prepare(
              'SELECT 1 AS present FROM live_job_authorizations WHERE generation_preparation_id = ?',
            )
            .get(preparation.id) as { present: number } | undefined;
          if (
            bound ||
            (this.productionSchemaPresent() &&
              this.db
                .prepare('SELECT 1 FROM production_jobs WHERE preparation_id=?')
                .get(preparation.id))
          ) {
            throw new PersistenceConflictError(
              PREPARATION_ALREADY_BOUND,
              'This preparation has already authorized a paid generation',
            );
          }
          // Revalidated inside the job transaction: TTL, runtime, frozen inputs and the snapshot.
          this.assertGenerationPreparationConflict(preparation, provenance.generationIntent);
        }
      }
      if (provenance.presenceAuthorization) {
        // The audit answer, on the job's own row, in the transaction that creates the job. There is
        // no ordering in which a live job exists without the record of what proved a person was
        // present for it (M06-1c §6).
        const presence = provenance.presenceAuthorization;
        this.db
          .prepare(
            `INSERT INTO live_job_presence_authorizations (
               job_id, approval_request_id, authorization_mode, presence_required,
               presence_session_id, created_at
             ) VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            ids.jobId,
            presence.approvalRequestId,
            presence.mode,
            presence.presenceRequired ? 1 : 0,
            presence.sessionId,
            now,
          );
      }
      if (provenance.providerProjectBinding) {
        const providerProject = provenance.providerProjectBinding;
        const current = this.getProjectProviderLink(providerProject.projectId);
        if (
          current?.providerId !== providerProject.providerId ||
          current.providerProjectId !== providerProject.providerProjectId ||
          current.providerProjectUrl !== providerProject.providerProjectUrl ||
          current.revision !== providerProject.providerLinkRevision
        ) {
          throw new PersistenceConflictError(
            'LIVE_PROVIDER_PROJECT_BINDING_STALE',
            'The project provider binding changed before the live job was created',
          );
        }
        this.db
          .prepare(
            `INSERT INTO studio_live_job_provider_projects (
               job_id, project_id, provider_id, provider_project_id, provider_project_url,
               provider_link_revision, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            ids.jobId,
            providerProject.projectId,
            providerProject.providerId,
            providerProject.providerProjectId,
            providerProject.providerProjectUrl,
            providerProject.providerLinkRevision,
            now,
          );
      }
      if (provenance.generationIntent) {
        const intent = provenance.generationIntent;
        const videoMode = videoGenerationSettings(intent.settings)?.videoMode;
        // Keep the historical INSERT shape when no mode was supplied. At044 the omitted
        // nullable column remains NULL; explicit modes are always written, never downgraded.
        const hasVideoMode = videoMode !== undefined;
        this.db
          .prepare(
            `INSERT INTO generation_intents (
               job_id, contract_version, intent_digest, prompt, media_type, model, aspect_ratio,
               resolution, duration, batch_count, references_json, output_delivery,
                authorized_credit_budget, created_at${hasVideoMode ? ', video_mode' : ''}
              ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${hasVideoMode ? ', ?' : ''})`,
          )
          .run(
            ids.jobId,
            intent.intentDigest,
            intent.prompt,
            intent.settings.mediaType,
            intent.settings.model,
            intent.settings.aspectRatio,
            // NULL for an image: the column exists for video, and the table's CHECK enforces which
            // rows may fill it (migration 023).
            videoGenerationSettings(intent.settings)?.resolution ?? null,
            videoGenerationSettings(intent.settings)?.duration ?? null,
            intent.settings.batchCount,
            JSON.stringify(intent.references),
            intent.outputDelivery,
            intent.authorizedCreditBudget,
            now,
            ...(hasVideoMode ? [videoMode] : []),
          );
      }
      if (provenance.liveAuthorization) {
        // The same transaction as the job. There is no ordering in which a live job exists without
        // the approval that permitted it, so a live worker reading a job can always ask what
        // authorized it and get an answer or a refusal — never an absence it has to interpret.
        const authorization = provenance.liveAuthorization;
        this.db
          .prepare(
            `INSERT INTO live_job_authorizations (
               job_id, script_id, script_revision, profile_id, profile_revision,
               reference_fingerprint, scene_count, burn_subtitles, preflight_report_id,
               approval_request_id, approval_revision, approval_snapshot_digest,
               presence_proof_id, created_at, authorization_epoch${
                 authorization.preparation
                   ? ', generation_preparation_id, generation_preparation_digest'
                   : ''
               }
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${
               authorization.preparation ? ', ?, ?' : ''
             })`,
          )
          .run(
            ids.jobId,
            authorization.scriptId,
            authorization.scriptRevision,
            authorization.profileId,
            authorization.profileRevision,
            authorization.referenceFingerprint,
            authorization.sceneCount,
            authorization.burnSubtitles ? 1 : 0,
            authorization.preflightReportId,
            authorization.approvalRequestId,
            authorization.approvalRevision,
            authorization.approvalSnapshotDigest,
            authorization.presenceProofId,
            now,
            liveAuthorizationEpoch,
            ...(authorization.preparation
              ? [authorization.preparation.id, authorization.preparation.digest]
              : []),
          );
        this.audit(
          correlationId,
          'studio',
          'live_jobs_enqueue',
          ids.jobId,
          {
            approvalRequestId: authorization.approvalRequestId,
            presenceProofId: authorization.presenceProofId,
            preflightReportId: authorization.preflightReportId,
            scriptRevision: authorization.scriptRevision,
            profileRevision: authorization.profileRevision,
            sceneCount: authorization.sceneCount,
          },
          now,
        );
      }
      if (clientRequest) {
        // Written in the same transaction as the job it names. There is no window in which a job
        // exists without its intention recorded, so a crash cannot produce a job that a resend
        // would then duplicate.
        this.db
          .prepare(
            `INSERT INTO client_requests (client_request_id, operation, request_digest, job_id, created_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(
            clientRequest.clientRequestId,
            clientRequest.operation,
            clientRequest.digest,
            ids.jobId,
            now,
          );
      }
      if (production) {
        this.reserveLiveExposure(
          ids.jobId,
          this.liveAuthorizationRow(ids.jobId)!,
          deriveIdempotencyKey({ jobId: ids.jobId, scope: finalNodeId }),
          correlationId,
          'awaiting_approval',
        );
      }
      this.audit(
        correlationId,
        'mcp_or_local',
        'fake_jobs_enqueue',
        ids.jobId,
        {
          inputHash: plan.inputHash,
          ...(clientRequest ? { clientRequestId: clientRequest.clientRequestId } : {}),
          deduplicated: false,
        },
        now,
      );
      return { outcome: 'created' as const, ids };
    });
  }

  /**
   * Re-checks, **inside the job transaction**, that nothing the preflight gate relied on has
   * moved. The application layer checks the same three values first so a caller gets a clear early
   * error, but that check runs before the transaction opens and so cannot be the thing that
   * guarantees the invariant. Today no `await` separates the two, which makes them atomic by
   * accident of a single-threaded runtime; one added `await` would silently open a race that no
   * existing test would catch. This is the gate that stands in front of every future paid action,
   * so it holds by structure instead.
   *
   * Throwing here aborts the surrounding transaction, so a stale enqueue leaves no job behind.
   */
  private assertPreflightExpectationHolds(binding: ScriptEnqueueBinding): void {
    const script = this.db
      .prepare('SELECT profile_id, revision, reference_ids_json FROM koc_scripts WHERE id = ?')
      .get(binding.scriptId) as
      { profile_id: string; revision: number; reference_ids_json: string } | undefined;
    if (script?.revision !== binding.expectation.scriptRevision) {
      throw new PersistenceConflictError(
        PREFLIGHT_STALE,
        'The script changed after preflight and before the job was created',
      );
    }
    const profile = this.db
      .prepare('SELECT revision FROM koc_channel_profiles WHERE id = ?')
      .get(script.profile_id) as { revision: number } | undefined;
    if (profile?.revision !== binding.expectation.profileRevision) {
      throw new PersistenceConflictError(
        PREFLIGHT_STALE,
        'The channel profile changed after preflight and before the job was created',
      );
    }
    const attached = asJson<string[]>(script.reference_ids_json).map((referenceId) => {
      const row = this.db
        .prepare('SELECT revision FROM koc_references WHERE id = ?')
        .get(referenceId) as { revision: number } | undefined;
      return { id: referenceId, revision: row?.revision ?? null };
    });
    if (referenceFingerprint(attached) !== binding.expectation.referenceFingerprint) {
      throw new PersistenceConflictError(
        PREFLIGHT_STALE,
        'The attached references changed after preflight and before the job was created',
      );
    }
  }

  /**
   * Claims the next queued job **of one execution class** (D-087).
   *
   * The class is a predicate on the query, not a check the worker makes afterwards. A fake job is
   * therefore never returned to the live worker at all: there is no moment at which the live worker
   * holds one and something has to decide not to run it. The parameter defaults to
   * {@link DETERMINISTIC_FAKE}, so a worker reaches the live pool only by naming it — and the only
   * workers that name it are composed behind the live flag.
   */
  public claimNext(
    owner: string,
    leaseMilliseconds: number,
    correlationId: string,
    executionClass: ExecutionClass = DETERMINISTIC_FAKE,
    chromeOwnership?: ChromeOwnership,
  ): LeaseClaim | null {
    return this.transaction(() => {
      const now = this.now();
      if (chromeOwnership) {
        if (chromeOwnership.owner !== owner)
          throw new PersistenceError('CHROME_OWNER_FENCED', 'Claim owner does not own Chrome');
        this.assertChromeOwnership(chromeOwnership);
      }
      const chromeSchema = this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chrome_attachment_owners'",
        )
        .get();
      if (chromeSchema && isLiveExecutionClass(executionClass) && !chromeOwnership) return null;
      if (
        isLiveExecutionClass(executionClass) &&
        this.activeLiveLaneCount(now) >= this.getSystemSettings().maxConcurrentJobs
      )
        return null;
      // A running Prepare (or one whose cleanup is unconfirmed) is the admission barrier for the one
      // dedicated Chrome endpoint; no paid claim starts beside it (WS-B1-GEN E2, E1 §6 step 3).
      if (isLiveExecutionClass(executionClass) && this.preparationAdmissionHeld()) return null;
      const row = this.db
        .prepare(
          `SELECT j.* FROM jobs j LEFT JOIN worker_leases l ON l.job_id = j.id
             WHERE j.state = 'queued'
               AND j.cancel_requested = 0
               AND j.execution_class = ?
               AND (l.job_id IS NULL OR l.expires_at <= ?)
             ORDER BY j.created_at, j.id LIMIT 1`,
        )
        .get(executionClass, now) as JobRow | undefined;
      if (!row) return null;
      assertJobTransition(row.state, 'running');
      const previous = this.db
        .prepare('SELECT epoch FROM worker_leases WHERE job_id = ?')
        .get(row.id) as { epoch: number } | undefined;
      const epoch = (previous?.epoch ?? 0) + 1;
      const expires = new Date(this.clock.now().getTime() + leaseMilliseconds).toISOString();
      this.db
        .prepare(
          `INSERT INTO worker_leases (job_id, owner, epoch, acquired_at, heartbeat_at, expires_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET owner = excluded.owner, epoch = excluded.epoch, acquired_at = excluded.acquired_at, heartbeat_at = excluded.heartbeat_at, expires_at = excluded.expires_at`,
        )
        .run(row.id, owner, epoch, now, now, expires);
      if (chromeSchema)
        this.db
          .prepare(
            'UPDATE worker_leases SET chrome_resource_id = ?, chrome_owner_epoch = ? WHERE job_id = ?',
          )
          .run(chromeOwnership?.resourceId ?? null, chromeOwnership?.epoch ?? null, row.id);
      const changed = this.db
        .prepare(
          `UPDATE jobs SET state = 'running', version = version + 1, updated_at = ? WHERE id = ? AND state = 'queued' AND version = ?`,
        )
        .run(now, row.id, row.version).changes;
      if (changed !== 1) throw new Error('Atomic lease claim lost compare-and-swap');
      const active = this.activeIds(row.id);
      this.db
        .prepare(
          `UPDATE runs SET state = 'running', started_at = COALESCE(started_at, ?) WHERE id = ?`,
        )
        .run(now, active.runId);
      this.db
        .prepare(
          `UPDATE node_runs SET state = 'running', started_at = COALESCE(started_at, ?) WHERE id = ?`,
        )
        .run(now, active.nodeRunId);
      // The deadline is stamped here, when the attempt actually starts, and never earlier: a
      // queued attempt has not begun and cannot be late. A replacement attempt created by a
      // requeue therefore arrives with no deadline and is stamped fresh when it is claimed, so an
      // expired deadline is never inherited by the attempt that replaces it.
      const deadline = new Date(
        this.clock.now().getTime() + this.deadlineFor(row.execution_class),
      ).toISOString();
      this.db
        .prepare(`UPDATE action_attempts SET state = 'running', deadline_at = ? WHERE id = ?`)
        .run(deadline, active.actionAttemptId);
      this.checkpoint(
        { ...active, jobId: row.id },
        epoch,
        'before_external',
        { inputHash: row.input_hash },
        now,
      );
      this.appendEvent(
        row.id,
        'job_started',
        'running',
        row.progress,
        correlationId,
        { leaseOwner: owner, leaseEpoch: epoch },
        now,
      );
      const run = this.db
        .prepare('SELECT attempt_number FROM runs WHERE id = ?')
        .get(active.runId) as { attempt_number: number };
      const action = this.db
        .prepare('SELECT idempotency_key FROM action_attempts WHERE id = ?')
        .get(active.actionAttemptId) as { idempotency_key: string };
      return {
        jobId: row.id,
        projectId: row.project_id,
        ...active,
        workflow: asJson<KocWorkflow>(row.input_snapshot_json),
        inputHash: row.input_hash,
        scenario: row.fake_scenario,
        executionClass: row.execution_class,
        origin: row.origin,
        owner,
        epoch,
        attemptNumber: run.attempt_number,
        idempotencyKey: action.idempotency_key,
      };
    });
  }

  public heartbeat(jobId: string, owner: string, epoch: number, leaseMilliseconds: number): void {
    this.transaction(() => {
      const binding = this.db
        .prepare(
          'SELECT chrome_resource_id, chrome_owner_epoch FROM worker_leases WHERE job_id = ?',
        )
        .get(jobId) as
        { chrome_resource_id: string | null; chrome_owner_epoch: number | null } | undefined;
      if (binding?.chrome_resource_id && binding.chrome_owner_epoch !== null) {
        this.assertChromeOwnership({
          resourceId: binding.chrome_resource_id,
          owner,
          epoch: binding.chrome_owner_epoch,
        });
      }
      const nowDate = this.clock.now();
      const now = nowDate.toISOString();
      const expires = new Date(nowDate.getTime() + leaseMilliseconds).toISOString();
      const changed = this.db
        .prepare(
          'UPDATE worker_leases SET heartbeat_at = ?, expires_at = ? WHERE job_id = ? AND owner = ? AND epoch = ? AND expires_at > ?',
        )
        .run(now, expires, jobId, owner, epoch, now).changes;
      if (changed !== 1) throw new PersistenceError('STALE_LEASE', 'Worker lease ownership lost');
    });
  }

  private activeLiveLaneCount(now: string): number {
    return Number(
      this.db
        .prepare(
          `SELECT COUNT(DISTINCT j.id) AS total FROM jobs j
      JOIN worker_leases l ON l.job_id = j.id
      JOIN runs r ON r.job_id = j.id AND r.attempt_number = (SELECT MAX(attempt_number) FROM runs WHERE job_id = j.id)
      JOIN node_runs n ON n.run_id = r.id JOIN action_attempts a ON a.node_run_id = n.id
      WHERE j.execution_class = ? AND l.expires_at > ? AND a.fence_state = 'open'
        AND a.finished_at IS NULL AND a.state IN ('running','uncertain','reconciling')
        AND EXISTS (SELECT 1 FROM checkpoints c WHERE c.job_id = j.id AND c.run_id = r.id
          AND c.node_run_id = n.id AND c.action_attempt_id = a.id AND c.lease_epoch = l.epoch
          AND c.phase = 'before_external')`,
        )
        .get(LIVE_GOOGLE_FLOW, now)?.total,
    );
  }

  public updateProgress(claim: LeaseClaim, progress: number, correlationId: string): void {
    this.transaction(() => {
      this.assertClaimUsable(claim);
      const now = this.now();
      progress = Math.max(this.requiredJob(claim.jobId).progress, progress);
      this.db
        .prepare('UPDATE jobs SET progress = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(progress, now, claim.jobId);
      this.appendEvent(claim.jobId, 'job_progress', 'running', progress, correlationId, {}, now);
    });
  }

  public isCancellationRequested(jobId: string): boolean {
    const row = this.db.prepare('SELECT cancel_requested FROM jobs WHERE id = ?').get(jobId) as
      { cancel_requested: number } | undefined;
    return row?.cancel_requested === 1;
  }

  public requestCancellation(jobId: string, correlationId: string): JobView | null {
    this.transaction(() => {
      const row = this.jobRow(jobId);
      if (!row) return;
      const now = this.now();
      if (
        row.state === 'queued' ||
        row.state === 'awaiting_approval' ||
        row.state === 'waiting_for_user'
      ) {
        assertJobTransition(row.state, 'cancelled');
        this.db
          .prepare(
            `UPDATE jobs SET state = 'cancelled', cancel_requested = 1, version = version + 1, updated_at = ? WHERE id = ?`,
          )
          .run(now, jobId);
        this.appendEvent(jobId, 'job_cancelled', 'cancelled', row.progress, correlationId, {}, now);
      } else if (row.state === 'running') {
        this.db
          .prepare(
            'UPDATE jobs SET cancel_requested = 1, version = version + 1, updated_at = ? WHERE id = ?',
          )
          .run(now, jobId);
        this.appendEvent(
          jobId,
          'cancellation_requested',
          'running',
          row.progress,
          correlationId,
          {},
          now,
        );
      }
      this.audit(correlationId, 'mcp_or_local', 'fake_jobs_cancel', jobId, {}, now);
      this.reconcileLiveExposure(jobId);
    });
    return this.getJob(jobId);
  }

  public transitionWithLease(
    claim: LeaseClaim,
    to: JobState,
    correlationId: string,
    error: SafeError | null = null,
  ): void {
    this.transaction(() => {
      const normalizedError = error ? (allowlistSafeError(error) as SafeError) : null;
      this.assertClaimUsable(claim);
      const row = this.requiredJob(claim.jobId);
      assertJobTransition(row.state, to);
      const now = this.now();
      this.db
        .prepare(
          'UPDATE jobs SET state = ?, safe_error_json = ?, version = version + 1, updated_at = ? WHERE id = ?',
        )
        .run(to, normalizedError ? JSON.stringify(normalizedError) : null, now, claim.jobId);
      this.db
        .prepare(
          "UPDATE runs SET state = ?, finished_at = CASE WHEN ? IN ('succeeded','failed','cancelled','manual_review') THEN ? ELSE finished_at END WHERE id = ?",
        )
        .run(to, to, now, claim.runId);
      this.db
        .prepare(
          "UPDATE node_runs SET state = ?, finished_at = CASE WHEN ? IN ('succeeded','failed','cancelled','manual_review') THEN ? ELSE finished_at END WHERE id = ?",
        )
        .run(to, to, now, claim.nodeRunId);
      this.db
        .prepare(
          "UPDATE action_attempts SET state = ?, safe_error_json = ?, side_effect_state = CASE WHEN ? = 'uncertain' THEN 'uncertain' ELSE side_effect_state END, finished_at = CASE WHEN ? IN ('succeeded','failed','cancelled','manual_review') THEN ? ELSE finished_at END WHERE id = ?",
        )
        .run(
          to,
          normalizedError ? JSON.stringify(normalizedError) : null,
          to,
          to,
          now,
          claim.actionAttemptId,
        );
      this.appendEvent(
        claim.jobId,
        `job_${to}`,
        to,
        row.progress,
        correlationId,
        normalizedError ? { error: normalizedError } : {},
        now,
      );
      if (['succeeded', 'failed', 'cancelled', 'manual_review'].includes(to))
        this.db
          .prepare('DELETE FROM worker_leases WHERE job_id = ? AND owner = ? AND epoch = ?')
          .run(claim.jobId, claim.owner, claim.epoch);
      this.reconcileLiveExposure(claim.jobId);
    });
  }

  public scheduleRetry(claim: LeaseClaim, correlationId: string, error: SafeError): void {
    this.transaction(() => {
      this.assertClaimUsable(claim);
      const row = this.requiredJob(claim.jobId);
      assertJobTransition(row.state, 'interrupted');
      const now = this.now();
      this.closeExecutionAttempt(claim, 'failed', error, now);
      this.db
        .prepare(
          `UPDATE jobs SET state = 'interrupted', safe_error_json = ?, version = version + 1, updated_at = ? WHERE id = ?`,
        )
        .run(JSON.stringify(error), now, claim.jobId);
      this.appendEvent(
        claim.jobId,
        'attempt_failed',
        'interrupted',
        row.progress,
        correlationId,
        { error, attemptNumber: claim.attemptNumber, runId: claim.runId },
        now,
      );
      if (claim.attemptNumber >= MAX_TOTAL_ATTEMPTS) {
        const exhausted: SafeError = {
          code: 'RETRY_ATTEMPTS_EXHAUSTED',
          category: 'worker',
          message: 'Safe retry attempts exhausted',
          retryable: false,
        };
        assertJobTransition('interrupted', 'failed');
        this.db
          .prepare(
            `UPDATE jobs SET state = 'failed', safe_error_json = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          )
          .run(JSON.stringify(exhausted), now, claim.jobId);
        this.appendEvent(
          claim.jobId,
          'retry_attempts_exhausted',
          'failed',
          row.progress,
          correlationId,
          { error: exhausted, maximumTotalAttempts: MAX_TOTAL_ATTEMPTS },
          now,
        );
        this.db
          .prepare('DELETE FROM worker_leases WHERE job_id = ? AND owner = ? AND epoch = ?')
          .run(claim.jobId, claim.owner, claim.epoch);
        return;
      }
      const next = this.createNextAttempt(claim, now);
      assertJobTransition('interrupted', 'queued');
      this.db
        .prepare(
          `UPDATE jobs SET state = 'queued', progress = 0, safe_error_json = NULL, version = version + 1, updated_at = ? WHERE id = ?`,
        )
        .run(now, claim.jobId);
      this.db
        .prepare(
          'UPDATE worker_leases SET expires_at = ? WHERE job_id = ? AND owner = ? AND epoch = ?',
        )
        .run(now, claim.jobId, claim.owner, claim.epoch);
      this.appendEvent(
        claim.jobId,
        'job_requeued',
        'queued',
        0,
        correlationId,
        { retryRunId: next.runId, retryOfRunId: claim.runId, attemptNumber: next.attemptNumber },
        now,
      );
    });
  }

  public checkpointWithLease(
    claim: LeaseClaim,
    phase: string,
    data: Record<string, unknown>,
  ): void {
    this.transaction(() => {
      this.assertClaimUsable(claim);
      this.checkpoint(claim, claim.epoch, phase, data, this.now());
    });
  }

  public registerAsset(
    claim: LeaseClaim,
    asset: {
      assetId: string;
      sha256: string;
      mimeType: string;
      sizeBytes: number;
      internalRelativePath: string;
      createdAt: string;
    },
    metadata: Record<string, unknown>,
  ): AssetView {
    return this.transaction(() => {
      this.assertClaimUsable(claim);
      this.db
        .prepare(
          `INSERT INTO assets (id, project_id, sha256, mime_type, size_bytes, origin, internal_relative_path, job_id, run_id, node_run_id, action_attempt_id, created_at, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          asset.assetId,
          claim.projectId,
          asset.sha256,
          asset.mimeType,
          asset.sizeBytes,
          // From the job's own execution class, so a real result cannot be recorded as synthetic.
          assetOriginFor(claim.executionClass),
          asset.internalRelativePath,
          claim.jobId,
          claim.runId,
          claim.nodeRunId,
          claim.actionAttemptId,
          asset.createdAt,
          JSON.stringify(metadata),
        );
      this.db
        .prepare(
          `INSERT INTO artifact_links (id, asset_id, job_id, run_id, node_run_id, action_attempt_id, relation, created_at) VALUES (?, ?, ?, ?, ?, ?, 'output', ?)`,
        )
        .run(
          id('link'),
          asset.assetId,
          claim.jobId,
          claim.runId,
          claim.nodeRunId,
          claim.actionAttemptId,
          asset.createdAt,
        );
      return this.getAsset(asset.assetId) as AssetView;
    });
  }

  public getJob(jobId: string): JobView | null {
    const row = this.jobRow(jobId);
    if (!row) return null;
    const runIds = (
      this.db
        .prepare('SELECT id FROM runs WHERE job_id = ? ORDER BY attempt_number')
        .all(jobId) as Array<{ id: string }>
    ).map((item) => item.id);
    const assetIds = (
      this.db
        .prepare('SELECT id FROM assets WHERE job_id = ? ORDER BY created_at, id')
        .all(jobId) as Array<{ id: string }>
    ).map((item) => item.id);
    return {
      id: row.id,
      contractVersion: 1,
      projectId: row.project_id,
      workflowId: row.workflow_id,
      state: row.state,
      executionClass: row.execution_class,
      origin: row.origin,
      retryOfJobId: row.retry_of_job_id ?? null,
      progress: row.progress,
      cancelRequested: row.cancel_requested === 1,
      inputHash: row.input_hash,
      estimate: asJson<CostEstimate>(row.cost_estimate_json),
      error: row.safe_error_json ? asJson<SafeError>(row.safe_error_json) : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      runIds,
      assetIds,
    };
  }

  public listJobs(options: JobsListOptions = {}): JobView[] {
    const limit = options.limit ?? 50;
    const rows = options.projectId
      ? (this.db
          .prepare(
            'SELECT id FROM jobs WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
          )
          .all(options.projectId, limit) as Array<{ id: string }>)
      : (this.db
          .prepare('SELECT id FROM jobs ORDER BY created_at DESC, id DESC LIMIT ?')
          .all(limit) as Array<{ id: string }>);
    return rows.map((row) => this.getJob(row.id)).filter((row): row is JobView => row !== null);
  }

  public listJobEvents(jobId: string, options: JobEventsOptions = {}): JobEventView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM (SELECT job_id, sequence, event_type, state, progress, correlation_id, safe_payload_json, created_at FROM job_events WHERE job_id = ? ORDER BY sequence DESC LIMIT ?) ORDER BY sequence ASC`,
      )
      .all(jobId, options.limit ?? 100) as Array<{
      job_id: string;
      sequence: number;
      event_type: string;
      state: JobState | null;
      progress: number | null;
      correlation_id: string;
      safe_payload_json: string;
      created_at: string;
    }>;
    return rows.map((row) => ({
      contractVersion: 1,
      jobId: row.job_id,
      sequence: row.sequence,
      eventType: row.event_type,
      state: row.state,
      progress: row.progress,
      correlationId: row.correlation_id,
      payload: asJson<Record<string, unknown>>(row.safe_payload_json),
      createdAt: row.created_at,
    }));
  }

  public getRun(runId: string): RunView | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as RunRow | undefined;
    return row
      ? {
          id: row.id,
          contractVersion: 1,
          jobId: row.job_id,
          attemptNumber: row.attempt_number,
          retryOfRunId: row.retry_of_run_id,
          state: row.state,
          startedAt: row.started_at,
          finishedAt: row.finished_at,
        }
      : null;
  }

  public listRuns(jobId: string, options: RunsListOptions = {}): RunView[] {
    const rows = this.db
      .prepare('SELECT * FROM runs WHERE job_id = ? ORDER BY attempt_number ASC, id ASC LIMIT ?')
      .all(jobId, options.limit ?? 50) as RunRow[];
    return rows.map((row) => ({
      id: row.id,
      contractVersion: 1,
      jobId: row.job_id,
      attemptNumber: row.attempt_number,
      retryOfRunId: row.retry_of_run_id,
      state: row.state,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    }));
  }

  public getAsset(assetId: string): AssetView | null {
    const row = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(assetId) as
      Record<string, unknown> | undefined;
    return row ? this.assetRow(row) : null;
  }

  public getAssetStorage(
    assetId: string,
  ): { projectId: string; sha256: string; mimeType: string; internalRelativePath: string } | null {
    const row = this.db
      .prepare(
        'SELECT project_id, sha256, mime_type, internal_relative_path FROM assets WHERE id = ?',
      )
      .get(assetId) as
      | {
          project_id: string;
          sha256: string;
          mime_type: string;
          internal_relative_path: string;
        }
      | undefined;
    return row
      ? {
          projectId: row.project_id,
          sha256: row.sha256,
          mimeType: row.mime_type,
          internalRelativePath: row.internal_relative_path,
        }
      : null;
  }

  public listAssets(projectId?: string, limit = 50): AssetView[] {
    const rows = projectId
      ? (this.db
          .prepare('SELECT * FROM assets WHERE project_id = ? ORDER BY created_at DESC, id LIMIT ?')
          .all(projectId, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM assets ORDER BY created_at DESC, id LIMIT ?')
          .all(limit) as Array<Record<string, unknown>>);
    return rows.map((row) => this.assetRow(row));
  }

  public createKocProfile(
    projectId: string,
    fields: KocChannelProfileFields,
    correlationId: string,
  ): KocChannelProfileView {
    const profileId = id('koc_profile');
    const now = this.now();
    this.transaction(() => {
      this.assertProfileNameAvailable(projectId, fields.profileName, null);
      this.db
        .prepare(
          `INSERT INTO koc_channel_profiles (
             id, project_id, contract_version, profile_name, platform, language, aspect_ratio,
             speaking_voice, target_audience, channel_topics_json, tone, call_to_action,
             brand_rules_json, prohibited_claims_json, revision, created_at, updated_at
           ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          profileId,
          projectId,
          fields.profileName,
          fields.platform,
          fields.language,
          fields.aspectRatio,
          fields.speakingVoice,
          fields.targetAudience,
          JSON.stringify(fields.channelTopics),
          fields.tone,
          fields.callToAction,
          JSON.stringify(fields.brandRules),
          JSON.stringify(fields.prohibitedClaims),
          now,
          now,
        );
      this.audit(
        correlationId,
        'mcp_or_local',
        'koc_profiles_create',
        profileId,
        { revision: 1 },
        now,
      );
    });
    const created = this.getKocProfile(profileId);
    if (!created) {
      throw new PersistenceError('KOC_PROFILE_WRITE_FAILED', 'The profile could not be read back');
    }
    return created;
  }

  public listKocProfiles(options: KocProfilesListOptions = {}): KocChannelProfileView[] {
    const limit = options.limit ?? 50;
    const rows = options.projectId
      ? (this.db
          .prepare(
            'SELECT * FROM koc_channel_profiles WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
          )
          .all(options.projectId, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM koc_channel_profiles ORDER BY created_at DESC, id DESC LIMIT ?')
          .all(limit) as Array<Record<string, unknown>>);
    return rows.map((row) => this.kocProfileRow(row));
  }

  public getKocProfile(profileId: string): KocChannelProfileView | null {
    const row = this.db
      .prepare('SELECT * FROM koc_channel_profiles WHERE id = ?')
      .get(profileId) as Record<string, unknown> | undefined;
    return row ? this.kocProfileRow(row) : null;
  }

  /**
   * The write is conditional on `expectedRevision`, and the condition is evaluated inside the same
   * `BEGIN IMMEDIATE` as the write. Two things enforce it, deliberately:
   *
   * 1. An ordered comparison before the name-uniqueness check, so a stale writer whose payload also
   *    clashes on `profile_name` is told its revision is stale — the thing it can actually act on —
   *    rather than a name conflict that hides the real reason. `decideApprovalRequest` orders its
   *    checks the same way and for the same reason.
   * 2. `AND revision = ?` on the `UPDATE` itself, which is what makes the statement a
   *    compare-and-swap rather than a read followed by an unconditional write. A refactor that
   *    moved the comparison away from the write would still not produce a lost update.
   *
   * A conflict throws, so the transaction rolls back: no column moves, `revision` does not advance,
   * and the audit row that would claim an update happened is never written.
   */
  public updateKocProfile(
    profileId: string,
    fields: KocChannelProfileFields,
    expectedRevision: number,
    correlationId: string,
  ): KocChannelProfileView | null {
    const now = this.now();
    let found = true;
    this.transaction(() => {
      const existing = this.db
        .prepare('SELECT project_id, revision FROM koc_channel_profiles WHERE id = ?')
        .get(profileId) as { project_id: string; revision: number } | undefined;
      if (!existing) {
        found = false;
        return;
      }
      if (existing.revision !== expectedRevision) throw profileRevisionConflict();
      this.assertProfileNameAvailable(existing.project_id, fields.profileName, profileId);
      const nextRevision = expectedRevision + 1;
      const result = this.db
        .prepare(
          `UPDATE koc_channel_profiles SET
             profile_name = ?, platform = ?, language = ?, aspect_ratio = ?, speaking_voice = ?,
             target_audience = ?, channel_topics_json = ?, tone = ?, call_to_action = ?,
             brand_rules_json = ?, prohibited_claims_json = ?, revision = ?, updated_at = ?
           WHERE id = ? AND revision = ?`,
        )
        .run(
          fields.profileName,
          fields.platform,
          fields.language,
          fields.aspectRatio,
          fields.speakingVoice,
          fields.targetAudience,
          JSON.stringify(fields.channelTopics),
          fields.tone,
          fields.callToAction,
          JSON.stringify(fields.brandRules),
          JSON.stringify(fields.prohibitedClaims),
          nextRevision,
          now,
          profileId,
          expectedRevision,
        );
      if (Number(result.changes) === 0) throw profileRevisionConflict();
      this.audit(
        correlationId,
        'mcp_or_local',
        'koc_profiles_update',
        profileId,
        { revision: nextRevision },
        now,
      );
    });
    return found ? this.getKocProfile(profileId) : null;
  }

  private assertProfileNameAvailable(
    projectId: string,
    profileName: string,
    excludingProfileId: string | null,
  ): void {
    const clash = this.db
      .prepare(
        'SELECT id FROM koc_channel_profiles WHERE project_id = ? AND profile_name = ? LIMIT 1',
      )
      .get(projectId, profileName) as { id: string } | undefined;
    if (clash && clash.id !== excludingProfileId) {
      throw new PersistenceConflictError(
        KOC_PROFILE_NAME_CONFLICT,
        'A profile with that name already exists in the project',
      );
    }
  }

  private kocProfileRow(row: Record<string, unknown>): KocChannelProfileView {
    return {
      id: row.id as string,
      contractVersion: 1,
      projectId: row.project_id as string,
      profileName: row.profile_name as string,
      platform: row.platform as string,
      language: row.language as string,
      aspectRatio: row.aspect_ratio as string,
      speakingVoice: row.speaking_voice as string,
      targetAudience: row.target_audience as string,
      channelTopics: asJson<string[]>(row.channel_topics_json as string),
      tone: row.tone as string,
      callToAction: row.call_to_action as string,
      brandRules: asJson<string[]>(row.brand_rules_json as string),
      prohibitedClaims: asJson<string[]>(row.prohibited_claims_json as string),
      revision: row.revision as number,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }

  public createKocScript(
    projectId: string,
    fields: KocScriptFields,
    correlationId: string,
  ): KocScriptView {
    const scriptId = id('koc_script');
    const now = this.now();
    this.transaction(() => {
      this.assertScriptTitleAvailable(projectId, fields.title, null);
      this.db
        .prepare(
          `INSERT INTO koc_scripts (
             id, project_id, profile_id, contract_version, title, brief, burn_subtitles,
             scenes_json, reference_ids_json, revision, created_at, updated_at
           ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          scriptId,
          projectId,
          fields.profileId,
          fields.title,
          fields.brief,
          fields.burnSubtitles ? 1 : 0,
          JSON.stringify(fields.scenes),
          JSON.stringify(fields.referenceIds),
          now,
          now,
        );
      this.audit(
        correlationId,
        'mcp_or_local',
        'koc_scripts_create',
        scriptId,
        { revision: 1 },
        now,
      );
    });
    const created = this.getKocScript(scriptId);
    if (!created) {
      throw new PersistenceError('KOC_SCRIPT_WRITE_FAILED', 'The script could not be read back');
    }
    return created;
  }

  public listKocScripts(options: KocScriptsListOptions = {}): KocScriptView[] {
    const limit = options.limit ?? 50;
    const rows = options.projectId
      ? (this.db
          .prepare(
            'SELECT * FROM koc_scripts WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
          )
          .all(options.projectId, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM koc_scripts ORDER BY created_at DESC, id DESC LIMIT ?')
          .all(limit) as Array<Record<string, unknown>>);
    return rows.map((row) => this.kocScriptRow(row));
  }

  public getKocScript(scriptId: string): KocScriptView | null {
    const row = this.db.prepare('SELECT * FROM koc_scripts WHERE id = ?').get(scriptId) as
      Record<string, unknown> | undefined;
    return row ? this.kocScriptRow(row) : null;
  }

  /** Same compare-and-swap contract, in the same order, as {@link updateKocProfile}. */
  public updateKocScript(
    scriptId: string,
    fields: KocScriptFields,
    expectedRevision: number,
    correlationId: string,
  ): KocScriptView | null {
    const now = this.now();
    let found = true;
    this.transaction(() => {
      const existing = this.db
        .prepare('SELECT project_id, revision FROM koc_scripts WHERE id = ?')
        .get(scriptId) as { project_id: string; revision: number } | undefined;
      if (!existing) {
        found = false;
        return;
      }
      if (existing.revision !== expectedRevision) throw scriptRevisionConflict();
      this.assertScriptTitleAvailable(existing.project_id, fields.title, scriptId);
      const nextRevision = expectedRevision + 1;
      const result = this.db
        .prepare(
          `UPDATE koc_scripts SET
             profile_id = ?, title = ?, brief = ?, burn_subtitles = ?, scenes_json = ?,
             reference_ids_json = ?, revision = ?, updated_at = ?
           WHERE id = ? AND revision = ?`,
        )
        .run(
          fields.profileId,
          fields.title,
          fields.brief,
          fields.burnSubtitles ? 1 : 0,
          JSON.stringify(fields.scenes),
          JSON.stringify(fields.referenceIds),
          nextRevision,
          now,
          scriptId,
          expectedRevision,
        );
      if (Number(result.changes) === 0) throw scriptRevisionConflict();
      this.db
        .prepare(
          `UPDATE studio_workspace_content_items
              SET title = ?, revision = revision + 1, updated_at = ?
            WHERE script_id = ?`,
        )
        .run(fields.title, now, scriptId);
      // A scene written in the Studio's own editor is as much a scene as one that arrived in a JSON
      // document, and it gets the same record (M06-1h §1). Inside this transaction, so a script and
      // the scene rows it implies are never observed apart.
      for (const content of this.db
        .prepare('SELECT id FROM studio_workspace_content_items WHERE script_id = ?')
        .all(scriptId) as Array<{ id: string }>)
        for (const scene of fields.scenes)
          this.writeSceneCreativeDetail(content.id, scene.order, null, now);
      this.db
        .prepare(
          `UPDATE projects SET updated_at = ?
            WHERE id = (SELECT project_id FROM studio_workspace_content_items WHERE script_id = ?)`,
        )
        .run(now, scriptId);
      this.audit(
        correlationId,
        'mcp_or_local',
        'koc_scripts_update',
        scriptId,
        { revision: nextRevision },
        now,
      );
    });
    return found ? this.getKocScript(scriptId) : null;
  }

  public createKocReference(
    projectId: string,
    fields: KocReferenceFields,
    stored: { sha256: string; mimeType: string; sizeBytes: number },
    correlationId: string,
  ): KocReferenceView {
    const referenceId = id('koc_reference');
    const now = this.now();
    this.transaction(() => {
      this.assertReferenceLabelAvailable(fields.profileId, fields.label, null);
      this.db
        .prepare(
          `INSERT INTO koc_references (
             id, project_id, profile_id, contract_version, label, kind, asset_sha256, mime_type,
             size_bytes, orchestrator_visibility, notes, revision, created_at, updated_at
           ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          referenceId,
          projectId,
          fields.profileId,
          fields.label,
          fields.kind,
          stored.sha256,
          stored.mimeType,
          stored.sizeBytes,
          fields.orchestratorVisibility,
          fields.notes,
          now,
          now,
        );
      this.audit(
        correlationId,
        'mcp_or_local',
        'koc_references_create',
        referenceId,
        { revision: 1, sizeBytes: stored.sizeBytes },
        now,
      );
    });
    const created = this.getKocReference(referenceId);
    if (!created) {
      throw new PersistenceError(
        'KOC_REFERENCE_WRITE_FAILED',
        'The reference could not be read back',
      );
    }
    return created;
  }

  public listKocReferences(options: KocReferencesListOptions = {}): KocReferenceView[] {
    const limit = options.limit ?? 50;
    const visible = options.includeArchived === true ? '' : ' AND archived = 0';
    const rows = options.profileId
      ? (this.db
          .prepare(
            `SELECT * FROM koc_references WHERE profile_id = ?${visible} ORDER BY created_at DESC, id DESC LIMIT ?`,
          )
          .all(options.profileId, limit) as Array<Record<string, unknown>>)
      : options.projectId
        ? (this.db
            .prepare(
              `SELECT * FROM koc_references WHERE project_id = ?${visible} ORDER BY created_at DESC, id DESC LIMIT ?`,
            )
            .all(options.projectId, limit) as Array<Record<string, unknown>>)
        : (this.db
            .prepare(
              `SELECT * FROM koc_references WHERE 1 = 1${visible} ORDER BY created_at DESC, id DESC LIMIT ?`,
            )
            .all(limit) as Array<Record<string, unknown>>);
    return rows.map((row) => this.kocReferenceRow(row));
  }

  public getKocReference(referenceId: string): KocReferenceView | null {
    const row = this.db.prepare('SELECT * FROM koc_references WHERE id = ?').get(referenceId) as
      Record<string, unknown> | undefined;
    return row ? this.kocReferenceRow(row) : null;
  }

  /**
   * Same compare-and-swap contract as {@link updateKocProfile}. A reference `revision` is part of
   * the preflight reference fingerprint (D-061), so it is already an input an execution snapshot is
   * identified by; leaving this one write unguarded would keep the lost-update defect alive on it.
   */
  public updateKocReference(
    referenceId: string,
    fields: KocReferenceFields,
    expectedRevision: number,
    correlationId: string,
  ): KocReferenceView | null {
    const now = this.now();
    let found = true;
    this.transaction(() => {
      const existing = this.db
        .prepare('SELECT revision FROM koc_references WHERE id = ?')
        .get(referenceId) as { revision: number } | undefined;
      if (!existing) {
        found = false;
        return;
      }
      if (existing.revision !== expectedRevision) throw referenceRevisionConflict();
      this.assertReferenceLabelAvailable(fields.profileId, fields.label, referenceId);
      const nextRevision = expectedRevision + 1;
      const result = this.db
        .prepare(
          `UPDATE koc_references SET
             profile_id = ?, label = ?, kind = ?, notes = ?, orchestrator_visibility = ?,
             revision = ?, updated_at = ?
           WHERE id = ? AND revision = ?`,
        )
        .run(
          fields.profileId,
          fields.label,
          fields.kind,
          fields.notes,
          fields.orchestratorVisibility,
          nextRevision,
          now,
          referenceId,
          expectedRevision,
        );
      if (Number(result.changes) === 0) throw referenceRevisionConflict();
      this.audit(
        correlationId,
        'mcp_or_local',
        'koc_references_update',
        referenceId,
        { revision: nextRevision },
        now,
      );
    });
    return found ? this.getKocReference(referenceId) : null;
  }

  public deleteKocReference(referenceId: string, correlationId: string): boolean {
    const now = this.now();
    let deleted = false;
    this.transaction(() => {
      // A reference a job already used is part of that job's provenance. Deleting it would rewrite
      // history, so it is refused with a typed error rather than left to the foreign key.
      const used = this.db
        .prepare('SELECT job_id FROM job_binding_references WHERE reference_id = ? LIMIT 1')
        .get(referenceId) as { job_id: string } | undefined;
      if (used) {
        throw new PersistenceConflictError(
          KOC_REFERENCE_IN_USE,
          'This reference was used by a job and cannot be deleted',
        );
      }
      const result = this.db.prepare('DELETE FROM koc_references WHERE id = ?').run(referenceId);
      deleted = Number(result.changes) > 0;
      if (deleted) {
        this.audit(correlationId, 'mcp_or_local', 'koc_references_delete', referenceId, {}, now);
      }
    });
    return deleted;
  }

  public setKocReferenceArchived(
    referenceId: string,
    archived: boolean,
    expectedRevision: number,
    correlationId: string,
  ): KocReferenceView | null {
    const now = this.now();
    const nextRevision = expectedRevision + 1;
    const changed = this.transaction(() => {
      const result = this.db
        .prepare(
          `UPDATE koc_references SET archived = ?, revision = ?, updated_at = ?
             WHERE id = ? AND revision = ?`,
        )
        .run(archived ? 1 : 0, nextRevision, now, referenceId, expectedRevision);
      if (Number(result.changes) === 0) {
        const present = this.db
          .prepare('SELECT 1 FROM koc_references WHERE id = ?')
          .get(referenceId);
        if (present) throw referenceRevisionConflict();
        return false;
      }
      this.audit(
        correlationId,
        'mcp_or_local',
        'koc_references_archive',
        referenceId,
        { revision: nextRevision, archived },
        now,
      );
      return true;
    });
    return changed ? this.getKocReference(referenceId) : null;
  }

  private assertReferenceLabelAvailable(
    profileId: string,
    label: string,
    excludingReferenceId: string | null,
  ): void {
    const clash = this.db
      .prepare('SELECT id FROM koc_references WHERE profile_id = ? AND label = ? LIMIT 1')
      .get(profileId, label) as { id: string } | undefined;
    if (clash && clash.id !== excludingReferenceId) {
      throw new PersistenceConflictError(
        KOC_REFERENCE_LABEL_CONFLICT,
        'A reference with that label already exists in the profile',
      );
    }
  }

  private kocReferenceRow(row: Record<string, unknown>): KocReferenceView {
    return {
      id: row.id as string,
      contractVersion: 1,
      projectId: row.project_id as string,
      profileId: row.profile_id as string,
      label: row.label as string,
      kind: row.kind as string,
      assetSha256: row.asset_sha256 as string,
      mimeType: row.mime_type as string,
      sizeBytes: row.size_bytes as number,
      orchestratorVisibility: row.orchestrator_visibility as string,
      notes: row.notes as string,
      revision: row.revision as number,
      archived: row.archived === 1,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }

  public getJobScriptBinding(jobId: string): JobScriptBindingView | null {
    const row = this.db.prepare('SELECT * FROM job_script_bindings WHERE job_id = ?').get(jobId) as
      Record<string, unknown> | undefined;
    return row ? this.bindingRow(row) : null;
  }

  public listScriptBindings(scriptId: string, limit = 50): JobScriptBindingView[] {
    return (
      this.db
        .prepare(
          'SELECT * FROM job_script_bindings WHERE script_id = ? ORDER BY created_at DESC, job_id DESC LIMIT ?',
        )
        .all(scriptId, limit) as Array<Record<string, unknown>>
    ).map((row) => this.bindingRow(row));
  }

  private bindingRow(row: Record<string, unknown>): JobScriptBindingView {
    return {
      contractVersion: 1,
      jobId: row.job_id as string,
      scriptId: row.script_id as string,
      workflow: asJson<KocWorkflow>(row.workflow_json as string),
      profileRevision: row.profile_revision as number,
      referenceIds: (
        this.db
          .prepare(
            'SELECT reference_id FROM job_binding_references WHERE job_id = ? ORDER BY position',
          )
          .all(row.job_id as string) as Array<{ reference_id: string }>
      ).map((item) => item.reference_id),
      preflightReportId: (row.preflight_report_id as string | null) ?? null,
      createdAt: row.created_at as string,
    };
  }

  public createApprovalRequest(
    fields: ApprovalPrepareFields,
    ttlMilliseconds: number,
    correlationId: string,
  ): ApprovalRequestView {
    let requestId = id('approval');
    const now = this.now();
    let expiresAt = new Date(this.clock.now().getTime() + ttlMilliseconds).toISOString();
    if (fields.summary.preparation && fields.summary.preparation.expiresAt < expiresAt)
      expiresAt = fields.summary.preparation.expiresAt;
    this.transaction(() => {
      const preparation = fields.summary.preparation;
      if (preparation) {
        this.assertGenerationPreparation(preparation);
        const previous = this.db
          .prepare('SELECT id FROM approval_requests WHERE generation_preparation_id=?')
          .get(preparation.id);
        if (previous) {
          const existing = this.getApprovalRequest(String(previous.id));
          if (
            existing?.scriptId !== fields.scriptId ||
            existing.kind !== fields.kind ||
            JSON.stringify(existing.summary) !== JSON.stringify(fields.summary)
          )
            throw new PreparationError('PREPARATION_ALREADY_BOUND');
          requestId = existing.id;
          return;
        }
      }
      this.db
        .prepare(
          `INSERT INTO approval_requests (
             id, job_id, script_id, contract_version, kind, summary_json, state, requested_at,
             expires_at, decision_note, revision, created_at, updated_at${preparation ? ', generation_preparation_id, generation_preparation_digest' : ''}
           ) VALUES (?, ?, ?, 1, ?, ?, 'pending', ?, ?, '', 1, ?, ?${preparation ? ', ?, ?' : ''})`,
        )
        .run(
          requestId,
          fields.jobId,
          fields.scriptId,
          fields.kind,
          JSON.stringify(fields.summary),
          now,
          expiresAt,
          now,
          now,
          ...(preparation ? [preparation.id, preparation.digest] : []),
        );
      this.audit(
        correlationId,
        'mcp_or_local',
        'approvals_prepare',
        requestId,
        { revision: 1, state: APPROVAL_PENDING_STATE },
        now,
      );
    });
    const created = this.getApprovalRequest(requestId);
    if (!created) {
      throw new PersistenceError(
        'APPROVAL_REQUEST_WRITE_FAILED',
        'The approval request could not be read back',
      );
    }
    return created;
  }

  public getApprovalRequest(requestId: string): ApprovalRequestView | null {
    const row = this.db.prepare('SELECT * FROM approval_requests WHERE id = ?').get(requestId) as
      Record<string, unknown> | undefined;
    return row ? this.approvalRow(row) : null;
  }

  public listApprovalRequests(options: ApprovalsListOptions = {}): ApprovalRequestView[] {
    const limit = options.limit ?? 50;
    const rows = options.state
      ? (this.db
          .prepare(
            'SELECT * FROM approval_requests WHERE state = ? ORDER BY requested_at DESC, id DESC LIMIT ?',
          )
          .all(options.state, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM approval_requests ORDER BY requested_at DESC, id DESC LIMIT ?')
          .all(limit) as Array<Record<string, unknown>>);
    return rows.map((row) => this.approvalRow(row));
  }

  public listApprovalDecisions(requestId: string): ApprovalDecisionView[] {
    return (
      this.db
        .prepare('SELECT * FROM approval_decisions WHERE request_id = ? ORDER BY sequence')
        .all(requestId) as Array<Record<string, unknown>>
    ).map((row) => ({
      contractVersion: 1 as const,
      requestId: row.request_id as string,
      sequence: row.sequence as number,
      fromState: row.from_state as ApprovalState,
      toState: row.to_state as ApprovalState,
      decidedBy: row.decided_by as string,
      decisionNote: row.decision_note as string,
      decidedAt: row.decided_at as string,
    }));
  }

  /**
   * One transition, one transaction: the request row, its ledger row, and the consumption of the
   * presence proof that authorized it commit together. A crash between two commits would leave
   * either a decided request with no record of who decided it, a ledger entry for a decision the
   * request does not reflect, or — since M03F — a spent proof with no decision, or a decision whose
   * proof is still spendable.
   *
   * The preconditions are checked inside the transaction, so two concurrent decisions cannot both
   * observe `pending`, and two concurrent decisions cannot both spend one proof.
   */
  public decideApprovalRequest(input: {
    requestId: string;
    expectedRevision: number;
    toState: ApprovalState;
    decidedBy: string;
    decisionNote: string;
    presenceProofId: string;
    /**
     * How this decision proved a person was present, written in the same transaction as the
     * decision itself (M06-1c §6).
     *
     * There is no ordering in which an approved request exists without the record of what
     * authorized it, and the mode is copied rather than looked up — flipping the switch later must
     * never rewrite what an old decision required.
     */
    authorization: {
      mode: PresenceAuthorizationMode;
      presenceRequired: boolean;
      sessionId: string | null;
      subjectRevision: number;
      snapshotDigest: string;
    };
    correlationId: string;
  }): { ok: true; request: ApprovalRequestView } | { ok: false; reason: string } {
    let failure: string | undefined;
    const now = this.now();
    this.transaction(() => {
      const existing = this.db
        .prepare('SELECT state, revision FROM approval_requests WHERE id = ?')
        .get(input.requestId) as { state: ApprovalState; revision: number } | undefined;
      if (!existing) {
        failure = APPROVAL_NOT_FOUND;
        return;
      }
      // Revision first: a resubmitted decision carries the revision it was shown, which no longer
      // matches, and must be reported as the conflict it is rather than as a state problem.
      if (existing.revision !== input.expectedRevision) {
        failure = APPROVAL_REVISION_CONFLICT;
        return;
      }
      if (existing.state !== APPROVAL_PENDING_STATE) {
        failure = APPROVAL_NOT_PENDING;
        return;
      }
      const preparation = this.getApprovalRequest(input.requestId)?.summary.preparation;
      if (input.toState === 'approved' && preparation)
        this.assertGenerationPreparation(preparation);
      // Spending the proof comes before the write it authorizes, inside the same transaction. A
      // proof that was already spent stops the decision here; a decision that fails afterwards
      // rolls the consumption back with it, so the proof is never burned by a decision that did
      // not happen.
      if (!this.consumePresenceProof(input.presenceProofId, input.requestId, now)) {
        failure = HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED;
        return;
      }
      const nextRevision = existing.revision + 1;
      this.db
        .prepare(
          `UPDATE approval_requests SET
             state = ?, decided_at = ?, decided_by = ?, decision_note = ?, revision = ?,
             updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.toState,
          now,
          input.decidedBy,
          input.decisionNote,
          nextRevision,
          now,
          input.requestId,
        );
      this.appendApprovalDecision(
        input.requestId,
        existing.state,
        input.toState,
        input.decidedBy,
        input.decisionNote,
        now,
      );
      this.db
        .prepare(
          `INSERT INTO approval_presence_authorizations (
             approval_request_id, authorization_mode, presence_required, presence_session_id,
             presence_proof_id, subject_revision, snapshot_digest, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.requestId,
          input.authorization.mode,
          input.authorization.presenceRequired ? 1 : 0,
          input.authorization.sessionId,
          input.presenceProofId,
          input.authorization.subjectRevision,
          input.authorization.snapshotDigest,
          now,
        );
      this.audit(
        input.correlationId,
        'mcp_or_local',
        'approvals_decide',
        input.requestId,
        {
          revision: nextRevision,
          state: input.toState,
          presenceMode: input.authorization.mode,
          presenceRequired: input.authorization.presenceRequired,
        },
        now,
      );
    });
    if (failure !== undefined) return { ok: false, reason: failure };
    const request = this.getApprovalRequest(input.requestId);
    if (!request) {
      throw new PersistenceError(
        'APPROVAL_REQUEST_WRITE_FAILED',
        'The approval request could not be read back',
      );
    }
    return { ok: true, request };
  }

  /**
   * Sweeps overdue pending approval requests to `expired`. Returns how many it moved (KI-106).
   *
   * The third control-plane sweep, deliberately the same shape as {@link recoverExpired} and
   * {@link enforceDeadlines}: one correlation id, the store's own injectable clock, idempotent by
   * construction. It is run from the worker poll beside the other two, which is what makes `expired`
   * a state something reaches rather than an enum value nothing produces.
   *
   * **Idempotent by construction.** The query selects only `pending` rows past their expiry, and
   * the transition leaves `expired`, so a second sweep over the same moment selects nothing: no
   * second decision row, no second audit row, no revision advanced twice.
   */
  public expireOverdueApprovals(correlationId: string): number {
    return this.expireOverdueApprovalRequests(this.now(), correlationId);
  }

  /**
   * The only transition no person authors. It is attributed to a fixed system principal so the
   * ledger never implies someone decided what a clock decided.
   *
   * Private: the timestamp is the store's, not a caller's. A sweep whose caller chooses "now" is a
   * sweep a caller can aim at the past or the future, and expiry is precisely the thing that must
   * be decided by one clock.
   */
  private expireOverdueApprovalRequests(now: string, correlationId: string): number {
    return this.transaction(() => {
      const overdue = this.db
        .prepare(
          `SELECT id, revision FROM approval_requests
           WHERE state = 'pending' AND expires_at <= ? ORDER BY requested_at, id`,
        )
        .all(now) as Array<{ id: string; revision: number }>;
      const stamp = this.now();
      for (const row of overdue) {
        this.db
          .prepare(
            `UPDATE approval_requests SET
               state = 'expired', decided_at = ?, decided_by = ?, revision = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(stamp, APPROVAL_SYSTEM_EXPIRY_PRINCIPAL, row.revision + 1, stamp, row.id);
        this.appendApprovalDecision(
          row.id,
          APPROVAL_PENDING_STATE,
          'expired',
          APPROVAL_SYSTEM_EXPIRY_PRINCIPAL,
          '',
          stamp,
        );
        this.audit(
          correlationId,
          'mcp_or_local',
          'approvals_decide',
          row.id,
          { revision: row.revision + 1, state: 'expired' },
          stamp,
        );
      }
      return overdue.length;
    });
  }

  /* ----------------------------------------------------------------------------------------------
   * Typed non-secret system settings (SYSTEM-SETTINGS-01).
   * ------------------------------------------------------------------------------------------- */

  /** The stored singleton, or its one documented default when no write has occurred. */
  public getSystemSettings(): SystemSettingsRecord {
    const row = this.db.prepare('SELECT * FROM system_settings WHERE id = 1').get() as
      Record<string, unknown> | undefined;
    if (!row) {
      return {
        providerLibraryReconEnabled: false,
        maxConcurrentJobs: 1,
        maxInFlightCredits: 100000,
        liveLaunchStaggerMs: 500,
        allowHeadlessChrome: false,
        defaultMediaOutputParent: null,
        ffmpegBinDirectory: null,
        revision: 1,
        updatedAt: null,
      };
    }
    return {
      providerLibraryReconEnabled: row.provider_library_recon_enabled === 1,
      maxConcurrentJobs: Number(row.max_concurrent_jobs),
      maxInFlightCredits: Number(row.max_in_flight_credits),
      liveLaunchStaggerMs: Number(row.live_launch_stagger_ms),
      allowHeadlessChrome: row.allow_headless_chrome === 1,
      defaultMediaOutputParent: (row.default_media_output_parent as string | null) ?? null,
      ffmpegBinDirectory: (row.ffmpeg_bin_directory as string | null) ?? null,
      revision: row.revision as number,
      updatedAt: row.updated_at as string,
    };
  }

  /**
   * M07 2a: the FFmpeg section's typed complete write. Same singleton, same revision CAS and same
   * first-write rule as {@link setSystemSettings}; it changes only `ffmpeg_bin_directory`. The value
   * arrives already validated by the browser-principal settings service; this layer re-checks shape.
   */
  public setMediaToolingDirectory(
    input: SystemSettingsMediaToolingSetInput,
    correlationId: string,
  ): SystemSettingsRecord {
    const unsafe = input as unknown;
    const record =
      unsafe && typeof unsafe === 'object' && !Array.isArray(unsafe)
        ? (unsafe as Record<string, unknown>)
        : null;
    if (
      !record ||
      Object.keys(record).sort().join(',') !== 'expectedRevision,ffmpegBinDirectory' ||
      (record.ffmpegBinDirectory !== null &&
        (typeof record.ffmpegBinDirectory !== 'string' ||
          record.ffmpegBinDirectory.length < 3 ||
          record.ffmpegBinDirectory.length > 240)) ||
      !Number.isInteger(record.expectedRevision) ||
      Number(record.expectedRevision) < 1
    ) {
      throw new PersistenceConflictError(
        'INVALID_INPUT',
        'Complete media tooling setting required',
      );
    }
    const now = this.now();
    this.transaction(() => {
      const current = this.getSystemSettings();
      if (current.revision !== input.expectedRevision) {
        throw new PersistenceConflictError(
          SYSTEM_SETTINGS_REVISION_CONFLICT,
          'System settings changed since they were shown; reload them and try again',
        );
      }
      const nextRevision = current.revision + 1;
      if (current.updatedAt === null) {
        this.db
          .prepare(
            `INSERT INTO system_settings (
               id, provider_library_recon_enabled, default_media_output_parent,
               max_concurrent_jobs, max_in_flight_credits, live_launch_stagger_ms,
               ffmpeg_bin_directory, revision, created_at, updated_at
             ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            current.providerLibraryReconEnabled ? 1 : 0,
            current.defaultMediaOutputParent,
            current.maxConcurrentJobs,
            current.maxInFlightCredits,
            current.liveLaunchStaggerMs,
            input.ffmpegBinDirectory,
            nextRevision,
            now,
            now,
          );
      } else {
        this.db
          .prepare(
            'UPDATE system_settings SET ffmpeg_bin_directory = ?, revision = ?, updated_at = ? WHERE id = 1',
          )
          .run(input.ffmpegBinDirectory, nextRevision, now);
      }
      // The audit names the change, never the path: a local directory is browser-principal data.
      this.audit(
        correlationId,
        'mcp_or_local',
        'system_settings_media_tooling_set',
        'system_settings',
        {
          revision: nextRevision,
          configured: input.ffmpegBinDirectory !== null,
          changed: current.ffmpegBinDirectory !== input.ffmpegBinDirectory,
        },
        now,
      );
    });
    return this.getSystemSettings();
  }

  /** Complete optimistic replacement; the first durable write advances the default revision. */
  public setSystemSettings(
    input: SystemSettingsSetInput,
    correlationId: string,
  ): SystemSettingsRecord {
    const unsafe = input as unknown;
    if (!unsafe || typeof unsafe !== 'object' || Array.isArray(unsafe)) {
      throw new PersistenceConflictError('INVALID_INPUT', 'Complete system settings are required');
    }
    const record = unsafe as Record<string, unknown>;
    if (
      Object.keys(record)
        .filter((key) => key !== 'allowHeadlessChrome')
        .sort()
        .join(',') !==
        'defaultMediaOutputParent,expectedRevision,liveLaunchStaggerMs,maxConcurrentJobs,maxInFlightCredits,providerLibraryReconEnabled' ||
      !Number.isInteger(record.maxConcurrentJobs) ||
      Number(record.maxConcurrentJobs) < 1 ||
      Number(record.maxConcurrentJobs) > 4 ||
      !Number.isInteger(record.maxInFlightCredits) ||
      Number(record.maxInFlightCredits) < 0 ||
      Number(record.maxInFlightCredits) > 400000 ||
      !Number.isInteger(record.liveLaunchStaggerMs) ||
      Number(record.liveLaunchStaggerMs) < 0 ||
      Number(record.liveLaunchStaggerMs) > 10000 ||
      typeof record.providerLibraryReconEnabled !== 'boolean' ||
      (record.allowHeadlessChrome !== undefined &&
        typeof record.allowHeadlessChrome !== 'boolean') ||
      (record.defaultMediaOutputParent !== null &&
        typeof record.defaultMediaOutputParent !== 'string') ||
      !Number.isInteger(record.expectedRevision) ||
      Number(record.expectedRevision) < 1
    ) {
      throw new PersistenceConflictError('INVALID_INPUT', 'Complete system settings are required');
    }
    const now = this.now();
    this.transaction(() => {
      const current = this.getSystemSettings();
      if (current.revision !== input.expectedRevision) {
        throw new PersistenceConflictError(
          SYSTEM_SETTINGS_REVISION_CONFLICT,
          'System settings changed since they were shown; reload them and try again',
        );
      }
      const nextRevision = current.revision + 1;
      const allowHeadless = input.allowHeadlessChrome ?? current.allowHeadlessChrome;
      // Stores opened on a pre-046 schema keep their historical write shape.
      const headlessColumn = (
        this.db.prepare('PRAGMA table_info(system_settings)').all() as Array<{ name: string }>
      ).some((column) => column.name === 'allow_headless_chrome');
      const changedFieldCount =
        Number(current.maxConcurrentJobs !== input.maxConcurrentJobs) +
        Number(current.maxInFlightCredits !== input.maxInFlightCredits) +
        Number(current.liveLaunchStaggerMs !== input.liveLaunchStaggerMs) +
        Number(current.providerLibraryReconEnabled !== input.providerLibraryReconEnabled) +
        Number(current.allowHeadlessChrome !== allowHeadless) +
        Number(current.defaultMediaOutputParent !== input.defaultMediaOutputParent);
      if (current.updatedAt === null) {
        this.db
          .prepare(
            `INSERT INTO system_settings (
               id, provider_library_recon_enabled, default_media_output_parent,
               max_concurrent_jobs, max_in_flight_credits, live_launch_stagger_ms,
               ${headlessColumn ? 'allow_headless_chrome, ' : ''}revision, created_at, updated_at
             ) VALUES (1, ?, ?, ?, ?, ?, ${headlessColumn ? '?, ' : ''}?, ?, ?)`,
          )
          .run(
            input.providerLibraryReconEnabled ? 1 : 0,
            input.defaultMediaOutputParent,
            input.maxConcurrentJobs,
            input.maxInFlightCredits,
            input.liveLaunchStaggerMs,
            ...(headlessColumn ? [allowHeadless ? 1 : 0] : []),
            nextRevision,
            now,
            now,
          );
      } else {
        this.db
          .prepare(
            `UPDATE system_settings
                SET provider_library_recon_enabled = ?, default_media_output_parent = ?,
                    max_concurrent_jobs = ?, max_in_flight_credits = ?,
                    live_launch_stagger_ms = ?,${headlessColumn ? ' allow_headless_chrome = ?,' : ''}
                    revision = ?, updated_at = ?
              WHERE id = 1`,
          )
          .run(
            input.providerLibraryReconEnabled ? 1 : 0,
            input.defaultMediaOutputParent,
            input.maxConcurrentJobs,
            input.maxInFlightCredits,
            input.liveLaunchStaggerMs,
            ...(headlessColumn ? [allowHeadless ? 1 : 0] : []),
            nextRevision,
            now,
          );
      }
      this.audit(
        correlationId,
        'mcp_or_local',
        'system_settings_set',
        'system_settings',
        { revision: nextRevision, changedFieldCount },
        now,
      );
    });
    return this.getSystemSettings();
  }

  /* ----------------------------------------------------------------------------------------------
   * Presence policy and presence sessions (M06-1c §6; D-121, D-122).
   * ------------------------------------------------------------------------------------------- */

  /**
   * The durable presence policy, or the safe default when nobody has ever set one.
   *
   * A fresh database has no row, and that means presence is required with the default lifetime. The
   * default lives here, in one place, so "a fresh database is ON" is a property of the reader rather
   * than of a seed row somebody could forget to write.
   */
  public getPresencePolicy(): PresencePolicyView {
    const row = this.db.prepare('SELECT * FROM presence_policy WHERE id = 1').get() as
      Record<string, unknown> | undefined;
    if (!row) {
      return {
        contractVersion: 1,
        presenceRequired: true,
        sessionTtlSeconds: PRESENCE_SESSION_DEFAULT_TTL_SECONDS,
        // Revision 1 is the state a fresh database is genuinely in, not a placeholder for "unset":
        // presence is required, the lifetime is eight hours, and nobody has changed either. The
        // first write therefore produces revision 2, exactly as every other entity increments.
        revision: 1,
        updatedAt: null,
      };
    }
    return {
      contractVersion: 1,
      presenceRequired: row.presence_required === 1,
      sessionTtlSeconds: row.session_ttl_seconds as number,
      revision: row.revision as number,
      updatedAt: row.updated_at as string,
    };
  }

  /**
   * Writes the policy, refusing when the caller was looking at an older revision.
   *
   * Revision `0` means "there is no row yet", which is exactly what a caller that has just read a
   * fresh database holds. That makes the first write an ordinary optimistic update rather than a
   * special case, and a second caller racing it is refused by the same comparison.
   */
  public setPresencePolicy(
    input: { presenceRequired: boolean; sessionTtlSeconds: number; expectedRevision: number },
    correlationId: string,
  ): PresencePolicyView {
    const now = this.now();
    this.transaction(() => {
      const current = this.getPresencePolicy();
      if (current.revision !== input.expectedRevision) {
        throw new PersistenceConflictError(
          PRESENCE_POLICY_REVISION_CONFLICT,
          'The presence setting changed since it was shown; reload it and set it again',
        );
      }
      const nextRevision = current.revision + 1;
      if (current.updatedAt === null) {
        this.db
          .prepare(
            `INSERT INTO presence_policy (
               id, presence_required, session_ttl_seconds, revision, created_at, updated_at
             ) VALUES (1, ?, ?, ?, ?, ?)`,
          )
          .run(input.presenceRequired ? 1 : 0, input.sessionTtlSeconds, nextRevision, now, now);
      } else {
        this.db
          .prepare(
            `UPDATE presence_policy
                SET presence_required = ?, session_ttl_seconds = ?, revision = ?, updated_at = ?
              WHERE id = 1`,
          )
          .run(input.presenceRequired ? 1 : 0, input.sessionTtlSeconds, nextRevision, now);
      }
      this.audit(
        correlationId,
        'mcp_or_local',
        'presence_policy_set',
        'presence_policy',
        { revision: nextRevision, presenceRequired: input.presenceRequired },
        now,
      );
    });
    return this.getPresencePolicy();
  }

  private presenceSessionRow(row: Record<string, unknown>): {
    id: string;
    runtimeInstanceId: string;
    openedAt: string;
    expiresAt: string;
    endedAt: string | null;
  } {
    return {
      id: row.id as string,
      runtimeInstanceId: row.runtime_instance_id as string,
      openedAt: row.opened_at as string,
      expiresAt: row.expires_at as string,
      endedAt: (row.ended_at as string | null) ?? null,
    };
  }

  /**
   * The session that is current for this runtime instance right now, or nothing.
   *
   * Expiry is decided here, on the clock, and never by a sweep. A session nobody swept is not a
   * session that is still open, which is the difference between a rule and a hope.
   */
  public getCurrentPresenceSession(runtimeInstanceId: string): PresenceSessionView | null {
    const row = this.db
      .prepare(
        `SELECT * FROM presence_sessions
          WHERE runtime_instance_id = ? AND ended_at IS NULL
          ORDER BY opened_at DESC, id DESC LIMIT 1`,
      )
      .get(runtimeInstanceId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const session = this.presenceSessionRow(row);
    const now = this.clock.now();
    if (!isPresenceSessionCurrent(session, runtimeInstanceId, now)) return null;
    return {
      contractVersion: 1,
      id: session.id,
      runtimeInstanceId: session.runtimeInstanceId,
      openedAt: session.openedAt,
      expiresAt: session.expiresAt,
      remainingMilliseconds: presenceSessionRemaining(session.expiresAt, now),
    };
  }

  /** One named session, whatever state it is in. Used to tell "locked" and "expired" apart. */
  public getPresenceSessionState(
    sessionId: string,
  ): { id: string; runtimeInstanceId: string; expiresAt: string; endedAt: string | null } | null {
    const row = this.db.prepare('SELECT * FROM presence_sessions WHERE id = ?').get(sessionId) as
      Record<string, unknown> | undefined;
    return row ? this.presenceSessionRow(row) : null;
  }

  /**
   * Opens a session by spending the proof a person read out of band.
   *
   * One transaction: the proof is consumed, any session still open on this runtime instance is
   * superseded, and the new row is written. A person who unlocks twice ends up with one session,
   * not two, and the superseded one records why it ended.
   */
  public openPresenceSession(
    input: { runtimeInstanceId: string; presenceProofId: string; ttlSeconds: number },
    correlationId: string,
  ): PresenceSessionView {
    const now = this.now();
    const sessionId = id('presence_session');
    const expiresAt = new Date(Date.parse(now) + input.ttlSeconds * 1000).toISOString();
    this.transaction(() => {
      if (!this.consumePresenceProof(input.presenceProofId, input.runtimeInstanceId, now)) {
        throw new PersistenceConflictError(
          HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED,
          'That presence code was already used',
        );
      }
      this.db
        .prepare(
          `UPDATE presence_sessions SET ended_at = ?, ended_reason = 'superseded'
            WHERE runtime_instance_id = ? AND ended_at IS NULL`,
        )
        .run(now, input.runtimeInstanceId);
      this.db
        .prepare(
          `INSERT INTO presence_sessions (
             id, runtime_instance_id, presence_proof_id, opened_at, expires_at, ended_at,
             ended_reason, created_at
           ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
        )
        .run(sessionId, input.runtimeInstanceId, input.presenceProofId, now, expiresAt, now);
      this.audit(
        correlationId,
        'mcp_or_local',
        'presence_session_opened',
        sessionId,
        { ttlSeconds: input.ttlSeconds },
        now,
      );
    });
    const opened = this.getCurrentPresenceSession(input.runtimeInstanceId);
    if (opened?.id !== sessionId) {
      throw new PersistenceError(
        'PRESENCE_SESSION_WRITE_FAILED',
        'The presence session could not be read back',
      );
    }
    return opened;
  }

  /** Khoa lai. Ends the named session immediately; a session already ended stays as it was. */
  public endPresenceSession(sessionId: string, correlationId: string): boolean {
    const now = this.now();
    let ended = false;
    this.transaction(() => {
      const changes = this.db
        .prepare(
          `UPDATE presence_sessions SET ended_at = ?, ended_reason = 'locked'
            WHERE id = ? AND ended_at IS NULL`,
        )
        .run(now, sessionId);
      ended = Number(changes.changes) > 0;
      if (ended) {
        this.audit(correlationId, 'mcp_or_local', 'presence_session_ended', sessionId, {}, now);
      }
    });
    return ended;
  }

  /** How one job was authorized. The audit answer, read from the job's own row. */
  public getJobPresenceAuthorization(jobId: string): JobPresenceAuthorizationView | null {
    const row = this.db
      .prepare('SELECT * FROM live_job_presence_authorizations WHERE job_id = ?')
      .get(jobId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      contractVersion: 1,
      jobId: row.job_id as string,
      approvalRequestId: row.approval_request_id as string,
      authorizationMode: row.authorization_mode as PresenceAuthorizationMode,
      presenceRequired: row.presence_required === 1,
      presenceSessionId: (row.presence_session_id as string | null) ?? null,
      createdAt: row.created_at as string,
    };
  }

  /** How one approval was authorized, including the content digest the live path re-checks. */
  public getApprovalPresenceAuthorization(requestId: string): {
    approvalRequestId: string;
    authorizationMode: PresenceAuthorizationMode;
    presenceRequired: boolean;
    presenceSessionId: string | null;
    presenceProofId: string;
    subjectRevision: number;
    snapshotDigest: string;
  } | null {
    const row = this.db
      .prepare('SELECT * FROM approval_presence_authorizations WHERE approval_request_id = ?')
      .get(requestId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      approvalRequestId: row.approval_request_id as string,
      authorizationMode: row.authorization_mode as PresenceAuthorizationMode,
      presenceRequired: row.presence_required === 1,
      presenceSessionId: (row.presence_session_id as string | null) ?? null,
      presenceProofId: row.presence_proof_id as string,
      subjectRevision: row.subject_revision as number,
      snapshotDigest: row.snapshot_digest as string,
    };
  }

  /* ----------------------------------------------------------------------------------------------
   * Human presence (M03F, KI-105).
   * ------------------------------------------------------------------------------------------- */

  public createHumanPresenceProof(
    fields: {
      purpose: PresenceProofPurpose;
      subjectId: string;
      subjectRevision: number;
      decision: PresenceDecision;
      snapshotDigest: string;
      codeHash: string;
      nonce: string;
      expiresAt: string;
      channel: string;
    },
    correlationId: string,
  ): HumanPresenceProofView {
    const proofId = id('presence');
    const now = this.now();
    this.transaction(() => {
      let proofExpiry = fields.expiresAt;
      if (fields.purpose === 'approval_decision' && fields.decision === 'approve') {
        const request = this.getApprovalRequest(fields.subjectId),
          preparation = request?.summary.preparation;
        if (preparation) {
          this.assertGenerationPreparation(preparation);
          if (request?.revision !== fields.subjectRevision || request.state !== 'pending')
            throw new PreparationError('PREPARATION_BINDING_INVALID');
          if (preparation.expiresAt < proofExpiry) proofExpiry = preparation.expiresAt;
        }
      }
      this.db
        .prepare(
          `INSERT INTO human_presence_proofs (
             id, purpose, subject_id, subject_revision, decision, snapshot_digest, code_hash,
             nonce, issued_at, expires_at, channel, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          proofId,
          fields.purpose,
          fields.subjectId,
          fields.subjectRevision,
          fields.decision,
          fields.snapshotDigest,
          fields.codeHash,
          fields.nonce,
          now,
          proofExpiry,
          fields.channel,
          now,
        );
      this.audit(
        correlationId,
        'mcp_or_local',
        'presence_challenge_issued',
        proofId,
        { purpose: fields.purpose, subjectRevision: fields.subjectRevision },
        now,
      );
    });
    const created = this.getHumanPresenceProof(proofId);
    if (!created) {
      throw new PersistenceError(
        'HUMAN_PRESENCE_PROOF_WRITE_FAILED',
        'The presence proof could not be read back',
      );
    }
    return this.presenceProofView(created);
  }

  public getHumanPresenceProof(proofId: string): HumanPresenceProofRecord | null {
    const row = this.db
      .prepare(
        `SELECT p.*, c.proof_id IS NOT NULL AS consumed FROM human_presence_proofs p
           LEFT JOIN human_presence_proof_consumptions c ON c.proof_id = p.id
          WHERE p.id = ?`,
      )
      .get(proofId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      consumed: Number(row.consumed) === 1,
      contractVersion: 1,
      id: row.id as string,
      purpose: row.purpose as PresenceProofPurpose,
      subjectId: row.subject_id as string,
      subjectRevision: row.subject_revision as number,
      decision: row.decision as PresenceDecision,
      snapshotDigest: row.snapshot_digest as string,
      nonce: row.nonce as string,
      issuedAt: row.issued_at as string,
      expiresAt: row.expires_at as string,
      channel: row.channel as string,
      codeHash: row.code_hash as string,
    };
  }

  /**
   * Burns a proof, or reports that it was already burned.
   *
   * Called only from inside a caller's transaction, immediately before the write it authorizes. The
   * `SELECT` is not the guarantee — the primary key on `human_presence_proof_consumptions` is —
   * but it is what turns a driver constraint message into a typed refusal the caller can name.
   */
  private consumePresenceProof(proofId: string, subjectId: string, now: string): boolean {
    const proof = this.db
      .prepare('SELECT purpose FROM human_presence_proofs WHERE id = ?')
      .get(proofId) as { purpose: string } | undefined;
    if (!proof) return false;
    const consumed = this.db
      .prepare('SELECT 1 AS present FROM human_presence_proof_consumptions WHERE proof_id = ?')
      .get(proofId) as { present: number } | undefined;
    if (consumed) return false;
    this.db
      .prepare(
        `INSERT INTO human_presence_proof_consumptions (proof_id, purpose, subject_id, consumed_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(proofId, proof.purpose, subjectId, now);
    return true;
  }

  /** Test-only introspection of the single-use record. */
  public humanPresenceConsumptionsForTesting(
    proofId: string,
  ): Array<{ proofId: string; purpose: string; subjectId: string; consumedAt: string }> {
    return (
      this.db
        .prepare('SELECT * FROM human_presence_proof_consumptions WHERE proof_id = ?')
        .all(proofId) as Array<Record<string, unknown>>
    ).map((row) => ({
      proofId: row.proof_id as string,
      purpose: row.purpose as string,
      subjectId: row.subject_id as string,
      consumedAt: row.consumed_at as string,
    }));
  }

  /**
   * Narrows a stored proof to the shape the transport may return.
   *
   * Written as an explicit field list rather than by removing the two server-only keys: a spread
   * that subtracts is a spread that silently starts including whatever field is added next, and the
   * field this must never leak is the stored code hash.
   */
  private presenceProofView(record: HumanPresenceProofRecord): HumanPresenceProofView {
    return {
      contractVersion: 1,
      id: record.id,
      purpose: record.purpose,
      subjectId: record.subjectId,
      subjectRevision: record.subjectRevision,
      decision: record.decision,
      snapshotDigest: record.snapshotDigest,
      nonce: record.nonce,
      issuedAt: record.issuedAt,
      expiresAt: record.expiresAt,
      channel: record.channel,
    };
  }

  /* ----------------------------------------------------------------------------------------------
   * Reconciling an `uncertain` ledger row (M03F, KI-104).
   * ------------------------------------------------------------------------------------------- */

  public listUncertainRequests(options: ReconciliationsListOptions = {}): UncertainRequestView[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM request_ledger WHERE state = ?
             ORDER BY updated_at DESC, idempotency_key DESC LIMIT ?`,
        )
        .all(RECONCILABLE_LEDGER_STATE, options.limit ?? 50) as Array<Record<string, unknown>>
    ).map((row) => this.ledgerRequestRow(row));
  }

  public getLedgerRequest(idempotencyKey: string): UncertainRequestView | null {
    const row = this.db
      .prepare('SELECT * FROM request_ledger WHERE idempotency_key = ?')
      .get(idempotencyKey) as Record<string, unknown> | undefined;
    return row ? this.ledgerRequestRow(row) : null;
  }

  public listLedgerReconciliations(idempotencyKey: string): LedgerReconciliationView[] {
    return (
      this.db
        .prepare('SELECT * FROM ledger_reconciliations WHERE idempotency_key = ? ORDER BY sequence')
        .all(idempotencyKey) as Array<Record<string, unknown>>
    ).map((row) => ({
      contractVersion: 1 as const,
      id: row.id as string,
      idempotencyKey: row.idempotency_key as string,
      sequence: row.sequence as number,
      fromState: row.from_state as string,
      observedOutcome: row.observed_outcome as ReconciliationOutcome,
      resultingState: row.resulting_state as string,
      reconciledBy: row.reconciled_by as string,
      note: row.note as string,
      presenceProofId: row.presence_proof_id as string,
      reconciledAt: row.reconciled_at as string,
    }));
  }

  /**
   * The **only** way an `uncertain` row is ever closed.
   *
   * D-073 is unchanged by this method: no sweep, no heuristic, and no inference from other state
   * may close one of these rows, and none does. What changes is that a person now has somewhere to
   * put what they found, instead of the row being closable only by editing the database by hand.
   *
   * The append-only reconciliation row is the authoritative record and carries `from_state`, so the
   * row remembers it *was* `uncertain` after `request_ledger.state` has moved on. The state change,
   * the reconciliation row, the pointer between them, and the consumption of the presence proof are
   * one transaction: there is no ordering in which a closed row exists without the record that
   * closed it.
   */
  public reconcileUncertainRequest(input: {
    idempotencyKey: string;
    expectedRevision: number;
    outcome: ReconciliationOutcome;
    note: string;
    reconciledBy: string;
    presenceProofId: string;
    correlationId: string;
  }): { ok: true; request: UncertainRequestDetailView } | { ok: false; reason: string } {
    let failure: string | undefined;
    const now = this.now();
    this.transaction(() => {
      const existing = this.db
        .prepare('SELECT job_id, state, revision FROM request_ledger WHERE idempotency_key = ?')
        .get(input.idempotencyKey) as
        { job_id: string; state: RequestLedgerState; revision: number } | undefined;
      if (!existing) {
        failure = RECONCILIATION_NOT_FOUND;
        return;
      }
      // Revision before state, for the reason `decideApprovalRequest` orders them that way: a
      // resubmission carries a revision that no longer matches and must be reported as the conflict
      // it is rather than as a state problem.
      if (existing.revision !== input.expectedRevision) {
        failure = RECONCILIATION_REVISION_CONFLICT;
        return;
      }
      if (existing.state !== RECONCILABLE_LEDGER_STATE) {
        failure = RECONCILIATION_NOT_UNCERTAIN;
        return;
      }
      if (!this.consumePresenceProof(input.presenceProofId, input.idempotencyKey, now)) {
        failure = HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED;
        return;
      }
      const reconciliationId = id('reconciliation');
      const resultingState = reconciledLedgerState(input.outcome);
      const sequence = (
        this.db
          .prepare(
            `SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence FROM ledger_reconciliations
               WHERE idempotency_key = ?`,
          )
          .get(input.idempotencyKey) as { sequence: number }
      ).sequence;
      this.db
        .prepare(
          `INSERT INTO ledger_reconciliations (
             id, idempotency_key, sequence, from_state, observed_outcome, resulting_state,
             reconciled_by, note, presence_proof_id, reconciled_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          reconciliationId,
          input.idempotencyKey,
          sequence,
          existing.state,
          input.outcome,
          resultingState,
          input.reconciledBy,
          input.note,
          input.presenceProofId,
          now,
        );
      this.db
        .prepare(
          `UPDATE request_ledger SET state = ?, reconciliation_id = ?, revision = revision + 1,
             updated_at = ? WHERE idempotency_key = ? AND state = ?`,
        )
        .run(
          resultingState,
          reconciliationId,
          now,
          input.idempotencyKey,
          RECONCILABLE_LEDGER_STATE,
        );
      this.appendEvent(
        existing.job_id,
        'request_reconciled',
        null,
        null,
        input.correlationId,
        { idempotencyKey: input.idempotencyKey, requestState: resultingState },
        now,
      );
      this.reconcileLiveExposure(existing.job_id);
      this.audit(
        input.correlationId,
        'mcp_or_local',
        'reconciliations_record',
        reconciliationId,
        { revision: existing.revision + 1, verdict: input.outcome },
        now,
      );
    });
    if (failure !== undefined) return { ok: false, reason: failure };
    const request = this.getLedgerRequest(input.idempotencyKey);
    if (!request) {
      throw new PersistenceError(
        'LEDGER_RECONCILIATION_WRITE_FAILED',
        'The reconciled ledger row could not be read back',
      );
    }
    return {
      ok: true,
      request: {
        request,
        reconciliations: this.listLedgerReconciliations(input.idempotencyKey),
      },
    };
  }

  private ledgerRequestRow(row: Record<string, unknown>): UncertainRequestView {
    return {
      contractVersion: 1,
      idempotencyKey: row.idempotency_key as string,
      jobId: row.job_id as string,
      scope: row.scope as string,
      requestDigest: row.request_digest as string,
      state: row.state as string,
      actionAttemptId: row.action_attempt_id as string,
      reconciliationId: (row.reconciliation_id as string | null) ?? null,
      revision: row.revision as number,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }

  private appendApprovalDecision(
    requestId: string,
    fromState: ApprovalState,
    toState: ApprovalState,
    decidedBy: string,
    decisionNote: string,
    decidedAt: string,
  ): void {
    const next = this.db
      .prepare(
        'SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence FROM approval_decisions WHERE request_id = ?',
      )
      .get(requestId) as { sequence: number };
    this.db
      .prepare(
        `INSERT INTO approval_decisions
           (request_id, sequence, from_state, to_state, decided_by, decision_note, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(requestId, next.sequence, fromState, toState, decidedBy, decisionNote, decidedAt);
  }

  private approvalRow(row: Record<string, unknown>): ApprovalRequestView {
    return {
      id: row.id as string,
      contractVersion: 1,
      jobId: (row.job_id as string | null) ?? null,
      scriptId: row.script_id as string,
      kind: row.kind as string,
      summary: asJson<ApprovalSummary>(row.summary_json as string),
      state: row.state as ApprovalState,
      requestedAt: row.requested_at as string,
      expiresAt: row.expires_at as string,
      decidedAt: (row.decided_at as string | null) ?? null,
      decidedBy: (row.decided_by as string | null) ?? null,
      decisionNote: row.decision_note as string,
      liveAuthorizationReleaseCount: this.liveAuthorizationReleaseCount(row.id as string),
      revision: row.revision as number,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }

  /** How many releases this approval has accumulated. Read from the append-only release rows. */
  private liveAuthorizationReleaseCount(approvalRequestId: string): number {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) AS total FROM live_authorization_releases WHERE approval_request_id = ?',
      )
      .get(approvalRequestId) as { total: number } | undefined;
    return row?.total ?? 0;
  }

  /**
   * One row per preflight run. A report is never updated or replaced: `preflightRun` is a record of
   * what was true at one moment, and the enqueue gate compares the newest one against current
   * state rather than trusting a mutable flag.
   *
   * `sequence` is allocated inside the write transaction, exactly as `job_events` allocates its
   * per-job sequence. Two reports created inside one clock tick share `created_at`, so ordering by
   * timestamp alone could not name the newest one.
   */
  public createPreflightReport(
    scriptId: string,
    fields: PreflightReportFields,
    correlationId: string,
  ): PreflightReportView {
    const reportId = id('preflight');
    const now = this.now();
    this.transaction(() => {
      const next = this.db
        .prepare(
          'SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence FROM preflight_reports WHERE script_id = ?',
        )
        .get(scriptId) as { sequence: number };
      this.db
        .prepare(
          `INSERT INTO preflight_reports (
             id, script_id, contract_version, capability_registry_version, sequence,
             script_revision, profile_revision, reference_fingerprint, verdict,
             required_capabilities_json, estimated_credits, estimate_breakdown_json,
             blocking_reasons_json, created_at
           ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          reportId,
          scriptId,
          fields.capabilityRegistryVersion,
          next.sequence,
          fields.scriptRevision,
          fields.profileRevision,
          fields.referenceFingerprint,
          fields.verdict,
          JSON.stringify(fields.requiredCapabilities),
          fields.estimatedCredits,
          JSON.stringify(fields.estimateBreakdown),
          JSON.stringify(fields.blockingReasons),
          now,
        );
      this.audit(
        correlationId,
        'mcp_or_local',
        'preflight_run',
        reportId,
        {
          scriptRevision: fields.scriptRevision,
          profileRevision: fields.profileRevision,
          capabilityCount: fields.requiredCapabilities.length,
          blockingReasonCount: fields.blockingReasons.length,
          estimatedCredits: fields.estimatedCredits,
          verdict: fields.verdict,
        },
        now,
      );
    });
    const created = this.getPreflightReport(reportId);
    if (!created) {
      throw new PersistenceError(
        'PREFLIGHT_REPORT_WRITE_FAILED',
        'The preflight report could not be read back',
      );
    }
    return created;
  }

  public getPreflightReport(reportId: string): PreflightReportView | null {
    const row = this.db.prepare('SELECT * FROM preflight_reports WHERE id = ?').get(reportId) as
      Record<string, unknown> | undefined;
    return row ? this.preflightRow(row) : null;
  }

  public getLatestPreflightReport(scriptId: string): PreflightReportView | null {
    const row = this.db
      .prepare('SELECT * FROM preflight_reports WHERE script_id = ? ORDER BY sequence DESC LIMIT 1')
      .get(scriptId) as Record<string, unknown> | undefined;
    return row ? this.preflightRow(row) : null;
  }

  public listPreflightReports(scriptId: string, limit = 50): PreflightReportView[] {
    return (
      this.db
        .prepare(
          'SELECT * FROM preflight_reports WHERE script_id = ? ORDER BY sequence DESC LIMIT ?',
        )
        .all(scriptId, limit) as Array<Record<string, unknown>>
    ).map((row) => this.preflightRow(row));
  }

  private preflightRow(row: Record<string, unknown>): PreflightReportView {
    return {
      id: row.id as string,
      contractVersion: 1,
      capabilityRegistryVersion: row.capability_registry_version as number,
      scriptId: row.script_id as string,
      sequence: row.sequence as number,
      scriptRevision: row.script_revision as number,
      profileRevision: row.profile_revision as number,
      referenceFingerprint: row.reference_fingerprint as string,
      verdict: row.verdict as PreflightVerdict,
      requiredCapabilities: asJson<CapabilityId[]>(row.required_capabilities_json as string),
      estimatedCredits: row.estimated_credits as number,
      estimateBreakdown: asJson<PreflightEstimateBreakdown>(row.estimate_breakdown_json as string),
      blockingReasons: asJson<PreflightBlockingReason[]>(row.blocking_reasons_json as string),
      createdAt: row.created_at as string,
    };
  }

  private assertScriptTitleAvailable(
    projectId: string,
    title: string,
    excludingScriptId: string | null,
  ): void {
    const clash = this.db
      .prepare('SELECT id FROM koc_scripts WHERE project_id = ? AND title = ? LIMIT 1')
      .get(projectId, title) as { id: string } | undefined;
    if (clash && clash.id !== excludingScriptId) {
      throw new PersistenceConflictError(
        KOC_SCRIPT_TITLE_CONFLICT,
        'A script with that title already exists in the project',
      );
    }
  }

  private kocScriptRow(row: Record<string, unknown>): KocScriptView {
    return {
      id: row.id as string,
      contractVersion: 1,
      projectId: row.project_id as string,
      profileId: row.profile_id as string,
      title: row.title as string,
      brief: row.brief as string,
      burnSubtitles: Number(row.burn_subtitles) === 1,
      scenes: asJson<KocScriptScene[]>(row.scenes_json as string),
      referenceIds: asJson<string[]>(row.reference_ids_json as string),
      revision: row.revision as number,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }

  public events(
    jobId: string,
  ): Array<{ sequence: number; eventType: string; state: string | null; progress: number | null }> {
    return (
      this.db
        .prepare(
          'SELECT sequence, event_type, state, progress FROM job_events WHERE job_id = ? ORDER BY sequence',
        )
        .all(jobId) as Array<{
        sequence: number;
        event_type: string;
        state: string | null;
        progress: number | null;
      }>
    ).map((row) => ({
      sequence: row.sequence,
      eventType: row.event_type,
      state: row.state,
      progress: row.progress,
    }));
  }

  public eventPayloads(jobId: string): Array<Record<string, unknown>> {
    return (
      this.db
        .prepare('SELECT safe_payload_json FROM job_events WHERE job_id = ? ORDER BY sequence')
        .all(jobId) as Array<{ safe_payload_json: string }>
    ).map((row) => asJson<Record<string, unknown>>(row.safe_payload_json));
  }

  /** Test-only: lets a test open a second handle to assert a database-level rule. */
  public databasePathForTesting(): string {
    return this.databasePath;
  }

  /** Test-only inspection of the shared filtered eligibility query and its SQLite access plan. */
  public studioExportEligibilityQueryPlanForTesting(
    filter: StudioExportEligibilityFilter,
  ): string[] {
    const statement = this.studioExportEligibilityStatement(filter);
    return (
      this.db.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`).all(...statement.parameters) as Array<{
        detail: string;
      }>
    ).map((row) => row.detail);
  }

  /** Test-only identity projection of the shared eligibility query. */
  public studioExportSourceIdsForTesting(filter: StudioExportEligibilityFilter = {}): Array<{
    providerResultId: string;
    assetId: string;
    projectId: string;
  }> {
    return this.listEligibleStudioExportSources(filter).map((source) => ({
      providerResultId: source.provider_result_id,
      assetId: source.asset_id,
      projectId: source.project_id,
    }));
  }

  /** Test-only schema introspection, used to prove a migration removed columns. */
  public tableColumnsForTesting(table: string): string[] {
    return (
      this.db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table) as Array<{ name: string }>
    ).map((row) => row.name);
  }

  public auditPayloads(operation: string): Array<Record<string, unknown>> {
    return (
      this.db
        .prepare('SELECT safe_payload_json FROM audit_events WHERE operation = ? ORDER BY rowid')
        .all(operation) as Array<{ safe_payload_json: string }>
    ).map((row) => asJson<Record<string, unknown>>(row.safe_payload_json));
  }

  /**
   * Test-only introspection of the durable deadline and fence columns. These are not on any view:
   * a deadline is a control-plane mechanism, not something a caller reads back, so exposing it
   * through `JobView` would make it look like product data.
   */
  public attemptFencingForTesting(jobId: string): Array<{
    actionAttemptId: string;
    attemptNumber: number;
    deadlineAt: string | null;
    fenceState: string;
    fencedAt: string | null;
  }> {
    return (
      this.db
        .prepare(
          `SELECT a.id, a.attempt_number, a.deadline_at, a.fence_state, a.fenced_at
             FROM runs r JOIN node_runs n ON n.run_id = r.id
             JOIN action_attempts a ON a.node_run_id = n.id
            WHERE r.job_id = ? ORDER BY a.attempt_number`,
        )
        .all(jobId) as Array<{
        id: string;
        attempt_number: number;
        deadline_at: string | null;
        fence_state: string;
        fenced_at: string | null;
      }>
    ).map((row) => ({
      actionAttemptId: row.id,
      attemptNumber: row.attempt_number,
      deadlineAt: row.deadline_at,
      fenceState: row.fence_state,
      fencedAt: row.fenced_at,
    }));
  }

  public checkpointPhases(jobId: string): string[] {
    return (
      this.db
        .prepare('SELECT phase FROM checkpoints WHERE job_id = ? ORDER BY created_at, rowid')
        .all(jobId) as Array<{ phase: string }>
    ).map((row) => row.phase);
  }

  public attemptHistory(jobId: string): Array<{
    runId: string;
    nodeRunId: string;
    actionAttemptId: string;
    attemptNumber: number;
    retryOfRunId: string | null;
    runState: JobState;
    nodeState: JobState;
    actionState: JobState;
    idempotencyKey: string;
  }> {
    return (
      this.db
        .prepare(
          `SELECT r.id AS run_id, n.id AS node_run_id, a.id AS action_attempt_id, r.attempt_number, r.retry_of_run_id, r.state AS run_state, n.state AS node_state, a.state AS action_state, a.idempotency_key FROM runs r JOIN node_runs n ON n.run_id = r.id JOIN action_attempts a ON a.node_run_id = n.id WHERE r.job_id = ? ORDER BY r.attempt_number`,
        )
        .all(jobId) as Array<{
        run_id: string;
        node_run_id: string;
        action_attempt_id: string;
        attempt_number: number;
        retry_of_run_id: string | null;
        run_state: JobState;
        node_state: JobState;
        action_state: JobState;
        idempotency_key: string;
      }>
    ).map((row) => ({
      runId: row.run_id,
      nodeRunId: row.node_run_id,
      actionAttemptId: row.action_attempt_id,
      attemptNumber: row.attempt_number,
      retryOfRunId: row.retry_of_run_id,
      runState: row.run_state,
      nodeState: row.node_state,
      actionState: row.action_state,
      idempotencyKey: row.idempotency_key,
    }));
  }

  public tableCounts(): Record<string, number> {
    return Object.fromEntries(
      [
        'projects',
        'workflow_definitions',
        'jobs',
        'runs',
        'node_runs',
        'action_attempts',
        'job_events',
        'worker_leases',
        'checkpoints',
        'assets',
        'artifact_links',
        'audit_events',
        'job_script_bindings',
        'client_requests',
        'live_job_authorizations',
        'live_generation_reservations',
      ].map((table) => {
        const row = this.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
          count: number;
        };
        return [table, row.count];
      }),
    );
  }

  public lease(jobId: string): LeaseRow | null {
    return (
      (this.db.prepare('SELECT * FROM worker_leases WHERE job_id = ?').get(jobId) as
        LeaseRow | undefined) ?? null
    );
  }

  public auditCount(operation?: string): number {
    const row = operation
      ? (this.db
          .prepare('SELECT COUNT(*) AS count FROM audit_events WHERE operation = ?')
          .get(operation) as { count: number })
      : (this.db.prepare('SELECT COUNT(*) AS count FROM audit_events').get() as { count: number });
    return row.count;
  }

  /**
   * A scene's — or, with `shotId`, a shot's — saved generation configuration (M06-2b).
   *
   * Routed through `resolveShotOwner`: a key without `shotId`, and a key naming the primary, read the
   * scene row that every draft before shots was written to; a key naming any other shot reads that
   * shot's sidecar row, by its id and never by its position.
   */
  public getStudioGenerationDraft(key: StudioDraftKey): StudioGenerationDraft | null {
    if (key.shotId !== undefined) {
      const owner = this.resolveShotOwner(key.contentId, key.sceneOrder, key.shotId);
      if (owner.kind === 'shot') {
        const draft = this.draftOf(owner.shotId, key.targetKind);
        return draft ? { ...draft, shotId: owner.shotId } : null;
      }
      const draft = this.getStudioGenerationDraft({
        contentId: key.contentId,
        sceneOrder: key.sceneOrder,
        targetKind: key.targetKind,
      });
      return draft ? { ...draft, shotId: key.shotId } : null;
    }
    const row = this.db
      .prepare(
        'SELECT * FROM studio_generation_drafts WHERE content_id = ? AND scene_order = ? AND target_kind = ?',
      )
      .get(key.contentId, key.sceneOrder, key.targetKind) as
      | { configuration_json: string; revision: number; created_at: string; updated_at: string }
      | undefined;
    return row
      ? {
          ...key,
          configuration: JSON.parse(row.configuration_json) as StudioDraftConfiguration,
          revision: row.revision,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }
      : null;
  }

  public saveStudioGenerationDraft(
    input: StudioGenerationDraftSaveInput,
    correlationId: string,
  ): StudioGenerationDraft {
    return this.transaction(() => {
      const content = this.getStudioContent(input.contentId);
      const script = content ? this.getKocScript(content.scriptId) : null;
      if (!script?.scenes.some((scene) => scene.order === input.sceneOrder))
        throw new PersistenceConflictError(
          'STUDIO_DRAFT_TARGET_NOT_FOUND',
          'The generation target no longer exists',
        );
      // M06-2b: whose draft this is, by the one resolver. Nothing new is written for an archived shot.
      const owner =
        input.shotId === undefined
          ? null
          : this.resolveShotOwner(input.contentId, input.sceneOrder, input.shotId, {
              forWrite: true,
            });
      const previous = this.getStudioGenerationDraft(input);
      if ((previous?.revision ?? 0) !== input.expectedRevision)
        throw new PersistenceConflictError(
          'STUDIO_DRAFT_REVISION_CONFLICT',
          'The saved configuration changed; reload it before saving',
        );
      const now = this.now();
      if (owner?.kind === 'shot') {
        const updatedAt = previous && previous.updatedAt > now ? previous.updatedAt : now;
        this.db
          .prepare(
            `INSERT INTO studio_shot_generation_drafts (shot_id, target_kind, configuration_json, revision, created_at, updated_at)
          VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT(shot_id, target_kind) DO UPDATE SET
          configuration_json = excluded.configuration_json, revision = studio_shot_generation_drafts.revision + 1, updated_at = excluded.updated_at`,
          )
          .run(owner.shotId, input.targetKind, JSON.stringify(input.configuration), now, updatedAt);
        this.audit(
          correlationId,
          'mcp_or_local',
          'studio_generation_draft_saved',
          input.contentId,
          { sceneOrder: input.sceneOrder, revision: (previous?.revision ?? 0) + 1 },
          now,
        );
        const saved = this.getStudioGenerationDraft(input);
        if (!saved)
          throw new PersistenceConflictError(
            'STUDIO_DRAFT_WRITE_FAILED',
            'The generation configuration was not persisted',
          );
        return saved;
      }
      const updatedAt = previous && previous.updatedAt > now ? previous.updatedAt : now;
      this.db
        .prepare(
          `INSERT INTO studio_generation_drafts (content_id, scene_order, target_kind, configuration_json, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, 1, ?, ?) ON CONFLICT(content_id, scene_order, target_kind) DO UPDATE SET
        configuration_json = excluded.configuration_json, revision = studio_generation_drafts.revision + 1, updated_at = excluded.updated_at`,
        )
        .run(
          input.contentId,
          input.sceneOrder,
          input.targetKind,
          JSON.stringify(input.configuration),
          now,
          updatedAt,
        );
      this.audit(
        correlationId,
        'mcp_or_local',
        'studio_generation_draft_saved',
        input.contentId,
        { sceneOrder: input.sceneOrder, revision: (previous?.revision ?? 0) + 1 },
        now,
      );
      const saved = this.getStudioGenerationDraft(input);
      if (!saved)
        throw new PersistenceConflictError(
          'STUDIO_DRAFT_WRITE_FAILED',
          'The generation configuration was not persisted',
        );
      return saved;
    });
  }

  public recordAudit(
    correlationId: string,
    operation: string,
    subjectId: string | null,
    payload: Record<string, unknown> = {},
  ): void {
    this.audit(correlationId, 'mcp_or_local', operation, subjectId, payload, this.now());
  }

  /**
   * Classifies every running attempt whose deadline has passed. Returns how many it classified.
   *
   * This is the control plane detecting expiry, not a worker noticing its own lateness. It mirrors
   * {@link recoverExpired} deliberately — same sweep shape, same injectable clock, same
   * checkpoint-driven decision — because both answer the same question: a worker is no longer a
   * trustworthy reporter, so what is safe to do about the attempt it was running?
   *
   * **Idempotent by construction.** The fence is closed in the same transaction as the
   * classification, and the query only ever selects attempts whose fence is still open, so a second
   * sweep over the same expiry selects nothing: no second replacement attempt, no duplicate
   * terminal event, no counter advanced twice. The job leaving `running` is a second, independent
   * guard.
   */
  public enforceDeadlines(correlationId: string): number {
    // Cheap read-only pre-check. This runs on every worker poll, and the overwhelming majority of
    // polls have nothing to classify; opening `BEGIN IMMEDIATE` to discover that would take the
    // write lock thousands of times for no reason. The authoritative selection still happens
    // inside the transaction below, so this decides only whether to bother, never what to do.
    if (!this.hasExpiredAttempt()) return 0;
    return this.transaction(() => {
      const now = this.now();
      const rows = this.db
        .prepare(
          `SELECT j.id AS job_id, a.id AS action_id
             FROM jobs j
             JOIN runs r ON r.job_id = j.id AND r.state = 'running'
             JOIN node_runs n ON n.run_id = r.id
             JOIN action_attempts a ON a.node_run_id = n.id
            WHERE j.state = 'running'
              AND a.fence_state = ?
              AND a.deadline_at IS NOT NULL
              AND a.deadline_at <= ?
            ORDER BY j.created_at, j.id`,
        )
        .all(ATTEMPT_FENCE_OPEN, now) as Array<{ job_id: string; action_id: string }>;
      for (const item of rows) {
        const job = this.requiredJob(item.job_id);
        const attempt = this.currentAttempt(item.job_id, 'running');
        // Close the fence first. From here the worker that is still running this attempt cannot
        // write anything: whatever it reports afterwards arrives after the outcome was decided.
        this.db
          .prepare('UPDATE action_attempts SET fence_state = ?, fenced_at = ? WHERE id = ?')
          .run(ATTEMPT_FENCE_DEADLINE_EXCEEDED, now, item.action_id);
        const expired: SafeError = {
          code: 'ATTEMPT_DEADLINE_EXCEEDED',
          category: 'timeout',
          message: 'The attempt exceeded its durable execution deadline',
          retryable: true,
        };
        assertJobTransition(job.state, 'interrupted');
        this.closeExecutionAttempt(attempt, 'interrupted', expired, now);
        this.db
          .prepare(
            `UPDATE jobs SET state = 'interrupted', safe_error_json = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          )
          .run(JSON.stringify(expired), now, item.job_id);
        this.appendEvent(
          item.job_id,
          'attempt_deadline_exceeded',
          'interrupted',
          job.progress,
          correlationId,
          { attemptNumber: attempt.attemptNumber, runId: attempt.runId },
          now,
        );
        // Expiry says only that time ran out. What is safe to do next comes entirely from the
        // checkpoint, and `progress` is not safe: see `classifyDeadlineExpiry`.
        const outcome = classifyDeadlineExpiry(this.lastCheckpointPhase(item.action_id));
        // The request the lost attempt was holding is settled by the same verdict, in this same
        // transaction. A released request may be run by the replacement attempt; a sealed one is
        // the wall every later retry hits.
        this.settleRequestForRecovery(item.job_id, item.action_id, outcome, now);
        if (outcome === 'requeue' && attempt.attemptNumber < MAX_TOTAL_ATTEMPTS) {
          const next = this.createNextAttempt(attempt, now);
          assertJobTransition('interrupted', 'queued');
          this.db
            .prepare(
              `UPDATE jobs SET state = 'queued', progress = 0, safe_error_json = NULL, version = version + 1, updated_at = ? WHERE id = ?`,
            )
            .run(now, item.job_id);
          this.appendEvent(
            item.job_id,
            'deadline_attempt_created',
            'queued',
            0,
            correlationId,
            {
              reason: 'safe_checkpoint',
              retryRunId: next.runId,
              retryOfRunId: attempt.runId,
              attemptNumber: next.attemptNumber,
            },
            now,
          );
        } else if (outcome === 'requeue') {
          const exhausted: SafeError = {
            code: 'DEADLINE_ATTEMPTS_EXHAUSTED',
            category: 'timeout',
            message: 'Safe deadline retry attempts exhausted',
            retryable: false,
          };
          assertJobTransition('interrupted', 'failed');
          this.db
            .prepare(
              `UPDATE jobs SET state = 'failed', safe_error_json = ?, version = version + 1, updated_at = ? WHERE id = ?`,
            )
            .run(JSON.stringify(exhausted), now, item.job_id);
          this.appendEvent(
            item.job_id,
            'deadline_attempts_exhausted',
            'failed',
            job.progress,
            correlationId,
            {
              error: exhausted,
              lastRunId: attempt.runId,
              maximumTotalAttempts: MAX_TOTAL_ATTEMPTS,
            },
            now,
          );
        } else {
          assertJobTransition('interrupted', 'uncertain');
          const uncertain: SafeError = {
            code: 'DEADLINE_CHECKPOINT_AMBIGUOUS',
            category: 'uncertain_side_effect',
            message: 'The expired attempt cannot be proven safe to run again',
            retryable: false,
          };
          this.closeExecutionAttempt(attempt, 'uncertain', uncertain, now);
          this.db
            .prepare(
              `UPDATE jobs SET state = 'uncertain', safe_error_json = ?, version = version + 1, updated_at = ? WHERE id = ?`,
            )
            .run(JSON.stringify(uncertain), now, item.job_id);
          this.appendEvent(
            item.job_id,
            'job_uncertain',
            'uncertain',
            job.progress,
            correlationId,
            { reason: 'deadline_ambiguous_checkpoint', error: uncertain, runId: attempt.runId },
            now,
          );
        }
        // Expire the lease too, so the worker's next heartbeat also fails rather than silently
        // renewing ownership of an attempt that no longer exists.
        this.db
          .prepare('UPDATE worker_leases SET expires_at = ? WHERE job_id = ?')
          .run(now, item.job_id);
        if (outcome === 'uncertain' && this.isProductionLiveJob(item.job_id))
          this.reconcileLiveExposure(item.job_id);
      }
      return rows.length;
    });
  }

  /**
   * Resolves an observed cancellation for a claim into the state it actually justifies, and
   * applies it. Returns which one happened.
   *
   * The worker calls this instead of asserting `cancelled` itself. A worker knows it *observed* the
   * cancellation flag; it does not get to decide what that means, because the answer depends on
   * whether an external effect has already started — a durable fact the store owns. Reporting a
   * clean `cancelled` after an artifact already exists would be a lie the durable record then
   * carries forever.
   */
  public classifyAndApplyCancellation(
    claim: LeaseClaim,
    correlationId: string,
  ): CancellationOutcome {
    const outcome = classifyCancellation(this.lastCheckpointPhase(claim.actionAttemptId));
    if (outcome === 'cancelled') {
      this.transitionWithLease(claim, 'cancelled', correlationId, {
        code: 'CANCELLED',
        category: 'cancelled',
        message: 'Cancelled at a cooperative checkpoint before any external effect',
        retryable: false,
      });
      return 'cancelled';
    }
    // An external effect may already exist, so this is not a clean cancellation and must never be
    // recorded as one. It follows the same path a genuinely ambiguous side effect follows.
    this.transitionWithLease(claim, 'uncertain', correlationId, {
      code: 'CANCELLED_AFTER_EXTERNAL_EFFECT',
      category: 'uncertain_side_effect',
      message: 'Cancellation arrived after an external effect had started',
      retryable: false,
    });
    this.transitionWithLease(claim, 'reconciling', correlationId);
    this.transitionWithLease(claim, 'manual_review', correlationId, {
      code: 'CANCELLED_SIDE_EFFECT_NEEDS_REVIEW',
      category: 'uncertain_side_effect',
      message: 'A cancelled attempt that had started an external effect requires manual review',
      retryable: false,
    });
    return 'uncertain';
  }

  private hasExpiredAttempt(): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 FROM action_attempts
          WHERE fence_state = ? AND deadline_at IS NOT NULL AND deadline_at <= ? LIMIT 1`,
      )
      .get(ATTEMPT_FENCE_OPEN, this.now());
    return row !== undefined;
  }

  /** The most recent checkpoint phase for an attempt, or `null` when it has none. */
  private lastCheckpointPhase(actionAttemptId: string): string | null {
    const row = this.db
      .prepare(
        'SELECT phase FROM checkpoints WHERE action_attempt_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
      )
      .get(actionAttemptId) as { phase: string } | undefined;
    return row?.phase ?? null;
  }

  /** A consequential checkpoint remains evidence even after later checkpoints supersede it. */
  public liveWorkerExceptionEvidence(claim: LeaseClaim): {
    sideEffectStarted: boolean;
    requestState: RequestLedgerState | null;
  } {
    this.assertClaimUsable(claim);
    const sideEffectStarted =
      this.db
        .prepare(
          `SELECT 1 FROM checkpoints
            WHERE action_attempt_id = ? AND phase = 'external_side_effect_started' LIMIT 1`,
        )
        .get(claim.actionAttemptId) !== undefined;
    const key = deriveIdempotencyKey({ jobId: claim.jobId, scope: this.requestScope(claim) });
    const row = this.db
      .prepare('SELECT state FROM request_ledger WHERE idempotency_key = ?')
      .get(key) as { state: RequestLedgerState } | undefined;
    return { sideEffectStarted, requestState: row?.state ?? null };
  }

  /** Backstop for older or regressed writers that left an ambiguous live job marked failed. */
  public hasAmbiguousLiveExternalOutcome(jobId: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM request_ledger l
            JOIN action_attempts a ON a.id = l.action_attempt_id
            JOIN checkpoints c ON c.action_attempt_id = a.id
           WHERE l.job_id = ? AND l.state IN ('in_flight', 'uncertain')
             AND c.phase = 'external_side_effect_started' LIMIT 1`,
        )
        .get(jobId) !== undefined
    );
  }

  /**
   * Claims the logical external request for this attempt, deciding whether the adapter may run.
   *
   * The ledger row and the `before_external` checkpoint are written in **one** transaction, in that
   * order — checkpoint first, ledger second — so a ledger write that fails rolls the checkpoint back
   * with it. Recording the request after the external call would not be a ledger at all: the window
   * it has to close is precisely the one where the call happened and nothing durable knows.
   *
   * Returns what the caller may do, never a bare boolean, because the three answers need different
   * handling and collapsing them would let a caller treat "already done" as "go ahead".
   */
  public beginExternalRequest(
    claim: LeaseClaim,
    requestDigest: string,
    correlationId: string,
  ): ExternalRequestDecision {
    return this.transaction(() => {
      this.assertClaimUsable(claim);
      return this.beginRequestInTransaction(claim, requestDigest, correlationId);
    });
  }

  /**
   * The live counterpart, and deliberately the **same** ledger call with a gate in front of it.
   *
   * Everything M03C built is reused rather than reimplemented: the key, the digest comparison, the
   * replay answer, the wall an `in_flight` or `uncertain` row puts up. What this adds is the part
   * that only matters when money is involved, and all of it happens inside the one
   * `BEGIN IMMEDIATE` that also writes the ledger row:
   *
   *  1. the job really is the execution class this worker serves, and its origin may originate a
   *     live action — provenance is re-read from the row, never taken from the caller;
   *  2. an approval is bound to this job, is still `approved`, and is still at the revision that
   *     was bound. "Some approved request exists for this script" is not authorization, and a newer
   *     approval must not retroactively authorize an older job;
   *  3. the presence proof that approval spent still exists and was consumed, so a person was shown
   *     to be there;
   *  4. the content that approval described has not moved — every component of the digest the
   *     person was shown, re-compared against current state;
   *  5. the preflight report is still the current one and still says `ready`;
   *  6. and only then, only when the ledger says `execute`, the one generation this job will ever
   *     be allowed is reserved.
   *
   * The ordering of 6 matters. Reserving before consulting the ledger would spend the job's single
   * generation on a replay that drives nothing, so a legitimate replacement attempt for work already
   * completed would be refused for having run out of budget it never used.
   */
  public beginLiveGeneration(
    claim: LeaseClaim,
    requestDigest: string,
    correlationId: string,
  ): ExternalRequestDecision {
    return this.transaction(() => {
      this.assertClaimUsable(claim);
      const authorization = this.assertLiveAuthorization(claim);
      const decision = this.beginRequestInTransaction(claim, requestDigest, correlationId);
      if (decision.decision === 'execute') {
        // A Prepare-bound job re-proves its preparation (TTL, runtime, frozen inputs, snapshot)
        // before any exposure or reservation exists; a refusal rolls the ledger write back too.
        this.assertLivePreparationInTransaction(claim.jobId);
        this.reserveLiveExposure(
          claim.jobId,
          authorization,
          decision.idempotencyKey,
          correlationId,
        );
        this.reserveLiveGeneration(claim, authorization, decision.idempotencyKey, correlationId);
      }
      return decision;
    });
  }

  public getLiveCreditExposure(jobId: string): LiveCreditExposureView | null {
    const row = this.db.prepare('SELECT * FROM live_credit_exposures WHERE job_id = ?').get(jobId);
    return row
      ? {
          jobId,
          idempotencyKey: String(row.idempotency_key),
          approvedAmount: Number(row.approved_amount),
          acceptedQuote: row.accepted_quote === null ? null : Number(row.accepted_quote),
          heldAmount: Number(row.held_amount),
          disposition: row.disposition as LiveCreditExposureView['disposition'],
          revision: Number(row.revision),
        }
      : null;
  }

  /** Database facts, not a second encoding of the application's terminal predicate. */
  public liveExposureFacts(jobId: string): LiveExposureFacts {
    const job = this.requiredJob(jobId);
    const intent = this.getGenerationIntent(jobId);
    const authorization = this.getLiveJobAuthorization(jobId);
    const permit = this.getLiveGenerationReservation(jobId);
    const executions = this.db
      .prepare('SELECT * FROM provider_executions WHERE job_id = ?')
      .all(jobId);
    const ledgers = this.db.prepare('SELECT * FROM request_ledger WHERE job_id = ?').all(jobId);
    const execution = executions[0];
    const ledger = ledgers[0];
    const attempts = this.db
      .prepare(
        `SELECT a.* FROM action_attempts a JOIN node_runs n ON n.id = a.node_run_id
      JOIN runs r ON r.id = n.run_id WHERE r.job_id = ?`,
      )
      .all(jobId);
    const checkpoints = this.db
      .prepare('SELECT phase FROM checkpoints WHERE job_id = ? ORDER BY rowid')
      .all(jobId);
    const candidates = this.db
      .prepare(
        `SELECT c.*, r.job_id AS result_job, r.provider_execution_id AS result_execution
      FROM provider_candidates_resolved c LEFT JOIN provider_results r ON r.id = c.provider_result_id WHERE c.job_id = ?`,
      )
      .all(jobId);
    const count = (table: 'provider_results' | 'assets'): number =>
      Number(
        this.db.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE job_id = ?`).get(jobId)
          ?.total,
      );
    let reconciliation: LiveExposureFacts['reconciliation'] = 'none';
    if (ledger?.reconciliation_id) {
      const resolution = this.db
        .prepare(
          `SELECT r.* FROM ledger_reconciliations r
        JOIN human_presence_proof_consumptions p ON p.proof_id = r.presence_proof_id
        AND p.subject_id = r.idempotency_key AND p.purpose = 'ledger_reconciliation'
        JOIN human_presence_proofs proof ON proof.id = p.proof_id
        AND proof.purpose = p.purpose AND proof.subject_id = r.idempotency_key
        AND proof.decision = r.observed_outcome AND proof.subject_revision = ?
        WHERE r.id = ? AND r.idempotency_key = ? AND r.from_state = 'uncertain'
        AND r.resulting_state = ?`,
        )
        .get(
          Number(ledger.revision) - 1,
          String(ledger.reconciliation_id),
          String(ledger.idempotency_key),
          String(ledger.state),
        );
      reconciliation =
        resolution &&
        ['effect_occurred', 'effect_did_not_occur'].includes(String(resolution.observed_outcome))
          ? (resolution.observed_outcome as LiveExposureFacts['reconciliation'])
          : 'invalid';
    }
    const end = this.db
      .prepare(
        `SELECT event_type FROM job_events WHERE job_id = ? AND event_type IN
      ('job_failed','job_waiting_for_user','job_cancelled','job_started','recovery_attempt_created',
       'recovery_attempts_exhausted','deadline_attempts_exhausted','job_uncertain','job_succeeded') ORDER BY sequence DESC LIMIT 1`,
      )
      .get(jobId);
    const production =
      authorization !== null && this.hasProductionApproval(authorization.approvalRequestId);
    const key =
      permit?.idempotencyKey ??
      (ledger ? String(ledger.idempotency_key) : null) ??
      (production && attempts.length === 1 ? String(attempts[0]!.idempotency_key) : null);
    const exposure = this.db
      .prepare('SELECT * FROM live_credit_exposures WHERE job_id = ?')
      .get(jobId);
    // The same clauses as before, in the same order, each named so a failure says which (§2.1).
    const identityFailure = ((): LiveExposureInvalidReason | null => {
      if (!intent) return 'intent_missing';
      if (!authorization) return 'authorization_missing';
      if (executions.length > 1) return 'multiple_provider_executions';
      if (ledgers.length > 1) return 'multiple_request_ledgers';
      if (
        permit &&
        (permit.approvalRequestId !== authorization.approvalRequestId ||
          permit.presenceProofId !== authorization.presenceProofId)
      )
        return 'permit_authorization_mismatch';
      if (
        ledger &&
        (ledger.idempotency_key !== key || !attempts.some((a) => a.id === ledger.action_attempt_id))
      )
        return 'ledger_identity_mismatch';
      if (
        execution &&
        (execution.idempotency_key !== key ||
          execution.authorized_credit_budget !== intent.authorizedCreditBudget)
      )
        return 'execution_identity_mismatch';
      if (!candidates.every((c) => c.provider_execution_id === execution?.id))
        return 'candidate_execution_mismatch';
      if (
        exposure &&
        (exposure.idempotency_key !== key ||
          exposure.intent_digest !== intent.intentDigest ||
          exposure.approval_request_id !== authorization.approvalRequestId ||
          exposure.presence_proof_id !== authorization.presenceProofId ||
          exposure.approved_amount !== intent.authorizedCreditBudget)
      )
        return 'exposure_identity_mismatch';
      if (
        ledger &&
        !['in_flight', 'uncertain', 'succeeded', 'failed'].includes(String(ledger.state))
      )
        return 'ledger_state_unknown';
      if (
        execution &&
        !['prepared', 'submitted', 'uncertain', 'completed', 'rejected'].includes(
          String(execution.state),
        )
      )
        return 'execution_state_unknown';
      return null;
    })();
    return {
      identityValid: identityFailure === null,
      identityFailure,
      ledger: ledger ? (ledger.state as LiveExposureFacts['ledger']) : 'absent',
      execution: execution ? (execution.state as LiveExposureFacts['execution']) : 'absent',
      phases: checkpoints.map((c) => String(c.phase)),
      allAttemptsNotStarted: attempts.every((a) => a.side_effect_state === 'not_started'),
      neverClaimed:
        (production
          ? checkpoints.every((checkpoint) => checkpoint.phase === 'prepared')
          : checkpoints.length === 0) && attempts.every((a) => a.state === 'queued'),
      jobState: job.state,
      lastEndEvent: end ? String(end.event_type) : null,
      expectedCount: intent?.settings.batchCount ?? 0,
      reconciliation,
      candidates: candidates.map((c) => ({
        ordinal: Number(c.candidate_ordinal),
        disposition: String(c.disposition),
        pageSessionOrdinal: Number(c.page_session_ordinal),
        resultOwned: c.result_job === jobId && c.result_execution === execution?.id,
      })),
      resultCount: count('provider_results'),
      assetCount: count('assets'),
    };
  }

  /**
   * Every job that may still hold credit, and the jobs whose facts could not be classified.
   *
   * One job's inconsistent facts never refuse another job (D-191). A job that classifies `invalid`,
   * or whose amount is malformed, is counted as held at its approved budget — 0 when it has no
   * readable intent — and reported in `needsReview` for the Job Center to resolve. Only the job being
   * admitted keeps the fail-closed path: its own invalid facts still refuse it, and only it.
   */
  private effectiveLiveHolds(admittingJobId: string | null = null): {
    holds: Array<{ jobId: string; amount: number }>;
    needsReview: LiveExposureNeedsReview[];
  } {
    const policy = this.requiredExposurePolicy();
    const holds: Array<{ jobId: string; amount: number }> = [];
    const needsReview: LiveExposureNeedsReview[] = [];
    const flag = (jobId: string, reason: LiveExposureInvalidReason): void => {
      let budget = 0;
      try {
        const approved = this.getGenerationIntent(jobId)?.authorizedCreditBudget;
        if (Number.isSafeInteger(approved) && Number(approved) >= 0 && Number(approved) <= 100000)
          budget = Number(approved);
      } catch {
        // No readable intent: counted at 0 and still flagged.
      }
      needsReview.push({ jobId, reason });
      holds.push({ jobId, amount: budget });
    };
    const rows = this.db
      .prepare(
        `SELECT job_id FROM live_generation_reservations UNION SELECT job_id FROM live_credit_exposures`,
      )
      .all();
    for (const item of rows) {
      const jobId = String(item.job_id);
      const own = jobId === admittingJobId;
      let decision: LiveExposureDecision;
      try {
        decision = policy.classify(this.liveExposureFacts(jobId));
      } catch (error) {
        if (own) throw error;
        flag(jobId, 'exposure_facts_unreadable');
        continue;
      }
      if (decision.kind === 'invalid') {
        if (own)
          throw new PersistenceConflictError(
            'LIVE_EXPOSURE_EVIDENCE_INVALID',
            `Cannot establish exposure for job ${jobId} (${decision.reason})`,
          );
        flag(jobId, decision.reason);
        continue;
      }
      const exposure = this.getLiveCreditExposure(jobId);
      const amount = exposure
        ? exposure.heldAmount
        : decision.kind === 'release'
          ? 0
          : Number(
              this.db
                .prepare('SELECT quoted_credits FROM provider_executions WHERE job_id = ?')
                .get(jobId)?.quoted_credits ??
                this.getGenerationIntent(jobId)?.authorizedCreditBudget,
            );
      if (!Number.isSafeInteger(amount) || amount < 0 || amount > 100000) {
        if (own)
          throw new PersistenceConflictError(
            'LIVE_EXPOSURE_EVIDENCE_INVALID',
            `Invalid exposure amount for job ${jobId}`,
          );
        flag(jobId, 'exposure_amount_invalid');
        continue;
      }
      holds.push({ jobId, amount });
    }
    return { holds, needsReview };
  }

  /**
   * The advisory aggregate read behind the confirmation card: what is held now, and whether a
   * request of this size would go above the warning threshold. Read-only. Admission recomputes the
   * same answer inside its own transaction, so this preview is never what decides anything.
   */
  public liveExposureCeilingPreview(requested: number): LiveExposureCeilingWarning | null {
    if (!this.exposurePolicy) return null;
    const { holds, needsReview } = this.effectiveLiveHolds();
    return this.exposurePolicy.reserve(
      this.getSystemSettings().maxInFlightCredits,
      holds,
      '',
      requested,
      false,
      needsReview.map((item) => item.jobId),
    );
  }

  /** The ceiling warning recorded when this job was admitted, read from its durable event. */
  public liveExposureCeilingWarning(
    jobId: string,
  ): Pick<LiveExposureCeilingWarning, 'held' | 'requested' | 'ceiling'> | null {
    const row = this.db
      .prepare(
        `SELECT safe_payload_json FROM job_events
        WHERE job_id = ? AND event_type = 'live_exposure_ceiling_exceeded'
        ORDER BY sequence DESC LIMIT 1`,
      )
      .get(jobId);
    if (!row) return null;
    try {
      const payload = JSON.parse(String(row.safe_payload_json)) as Record<string, unknown>;
      const { held, requested, ceiling } = payload;
      return Number.isSafeInteger(held) &&
        Number.isSafeInteger(requested) &&
        Number.isSafeInteger(ceiling)
        ? { held: Number(held), requested: Number(requested), ceiling: Number(ceiling) }
        : null;
    } catch {
      return null;
    }
  }

  private reserveLiveExposure(
    jobId: string,
    authorization: LiveJobAuthorizationView,
    key: string,
    correlationId: string,
    state: JobState = 'running',
  ): LiveExposureCeilingWarning | null {
    const ceiling = this.getSystemSettings().maxInFlightCredits;
    const { holds, needsReview } = this.effectiveLiveHolds(jobId);
    const existing = this.getLiveCreditExposure(jobId);
    const intent = this.getGenerationIntent(jobId);
    if (!intent)
      throw new PersistenceConflictError(
        'LIVE_GENERATION_INTENT_REQUIRED',
        'Exposure requires an immutable intent',
      );
    if (existing && existing.idempotencyKey !== key)
      throw new PersistenceConflictError(
        'LIVE_EXPOSURE_IDENTITY_MISMATCH',
        'Exposure request does not match',
      );
    const historical = holds.find((h) => h.jobId === jobId);
    const warning = this.requiredExposurePolicy().reserve(
      ceiling,
      holds,
      jobId,
      intent.authorizedCreditBudget,
      existing !== null || historical !== undefined,
      needsReview.map((item) => item.jobId),
    );
    if (existing) return null;
    const amount = historical?.amount ?? intent.authorizedCreditBudget;
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO live_credit_exposures
      (job_id, idempotency_key, intent_digest, approval_request_id, presence_proof_id, approved_amount,
       accepted_quote, held_amount, disposition, revision, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 'held', 1, ?, ?)`,
      )
      .run(
        jobId,
        key,
        intent.intentDigest,
        authorization.approvalRequestId,
        authorization.presenceProofId,
        intent.authorizedCreditBudget,
        amount,
        now,
        now,
      );
    this.exposureEvent(jobId, 'reserved', amount);
    // Both on the admitted job, so the facts it was admitted against stay with it.
    if (needsReview.length > 0)
      this.appendEvent(
        jobId,
        'live_exposure_needs_review',
        state,
        null,
        correlationId,
        {
          needsReviewJobIds: needsReview.map((item) => item.jobId),
          needsReviewReasons: needsReview.map((item) => item.reason),
        },
        now,
      );
    if (warning)
      this.appendEvent(
        jobId,
        'live_exposure_ceiling_exceeded',
        state,
        null,
        correlationId,
        { ...warning },
        now,
      );
    return warning;
  }

  private exposureEvent(jobId: string, reason: string, amount: number): void {
    this.db
      .prepare(
        `INSERT INTO live_credit_exposure_events (job_id, sequence, reason, held_amount, created_at)
      VALUES (?, (SELECT COALESCE(MAX(sequence),0)+1 FROM live_credit_exposure_events WHERE job_id = ?), ?, ?, ?)`,
      )
      .run(jobId, jobId, reason, amount, this.now());
  }

  private reconcileLiveExposure(jobId: string): void {
    const current = this.getLiveCreditExposure(jobId);
    if (!current || current.disposition === 'released') return;
    const facts = this.liveExposureFacts(jobId);
    const decision = this.requiredExposurePolicy().classify(facts);
    if (decision.kind === 'invalid') return; // Preserve the hold; the aggregate counts it and flags it.
    if (this.isProductionLiveJob(jobId)) {
      this.reconcileProductionExposure(jobId, current, facts, decision);
      return;
    }
    if (decision.kind === 'release') {
      const charge = this.db
        .prepare('SELECT actual_charged_credits FROM provider_executions WHERE job_id = ?')
        .get(jobId);
      const reason =
        decision.reason.startsWith('terminal_') && charge?.actual_charged_credits == null
          ? `${decision.reason}_charge_unknown`
          : decision.reason;
      this.db
        .prepare(
          `UPDATE live_credit_exposures SET held_amount = 0, disposition = 'released', revision = revision + 1, updated_at = ? WHERE job_id = ?`,
        )
        .run(this.now(), jobId);
      this.exposureEvent(jobId, reason, 0);
    } else if (
      current.disposition === 'held' &&
      (facts.ledger === 'uncertain' ||
        ['uncertain', 'reconciling', 'manual_review'].includes(facts.jobState))
    ) {
      this.db
        .prepare(
          `UPDATE live_credit_exposures SET disposition = 'unresolved', revision = revision + 1, updated_at = ? WHERE job_id = ?`,
        )
        .run(this.now(), jobId);
      this.exposureEvent(jobId, 'outcome_unresolved', current.heldAmount);
    }
  }

  private reconcileProductionExposure(
    jobId: string,
    current: LiveCreditExposureView,
    facts: LiveExposureFacts,
    decision: LiveExposureDecision,
  ): void {
    const job = this.db
      .prepare('SELECT id,state FROM production_jobs WHERE live_job_id=?')
      .get(jobId);
    if (!job) return;
    const started = facts.phases.some((phase) =>
      ['external_side_effect_started', 'provider_processing', 'provider_completed'].includes(phase),
    );
    const create =
      !started && facts.allAttemptsNotStarted && facts.ledger !== 'uncertain'
        ? 'not_attempted'
        : 'uncertain';
    const confirmedDebit = this.getProviderExecution(jobId)?.actualChargedCredits;
    const reason = decision.kind === 'release' ? decision.reason : null;
    const evidence: ProductionReleaseEvidence | undefined =
      reason === 'reconciled_no_effect'
        ? { jobId: String(job.id), kind: 'provider_no_charge' }
        : reason === 'pre_submit_cancelled' ||
            (reason === 'pre_submit_refused' && job.state === 'needs_reapproval')
          ? { jobId: String(job.id), kind: 'cancel_before_create' }
          : undefined;
    const releasable = canRelease(
      {
        id: String(job.id),
        create,
        approvedMax: current.approvedAmount,
        ...(confirmedDebit == null ? {} : { confirmedDebit }),
      },
      evidence,
    );
    // A normal completed delivery settles an active hold. A previously unresolved result still needs
    // an attributable no-charge or PO reconciliation record before any hold is released.
    const settled =
      reason === 'terminal_success' && current.disposition === 'held' && facts.assetCount > 0;
    if (releasable || settled) {
      this.releaseProductionExposure(
        jobId,
        settled ? 'terminal_success' : String(reason),
        releasable ? evidence : undefined,
      );
    } else if (
      current.disposition === 'held' &&
      (facts.ledger === 'uncertain' ||
        [
          'failed',
          'waiting_for_user',
          'uncertain',
          'reconciling',
          'manual_review',
          'succeeded',
        ].includes(facts.jobState))
    ) {
      this.db
        .prepare(
          `UPDATE live_credit_exposures SET disposition='unresolved',revision=revision+1,updated_at=? WHERE job_id=?`,
        )
        .run(this.now(), jobId);
      this.exposureEvent(jobId, 'outcome_unresolved', current.heldAmount);
    }
  }

  private reconcileProductionNoCharge(jobId: string, decisionId: string): boolean {
    if (!this.productionComposition || !this.isProductionLiveJob(jobId)) return false;
    const row = this.db
      .prepare(
        `SELECT j.id FROM production_jobs j JOIN production_items i ON i.id=j.item_id
      JOIN production_decisions d ON d.item_id=i.id AND d.run_id=i.run_id
      WHERE j.live_job_id=? AND d.id=? AND d.kind='credit_reconciliation' AND d.actor='person'
      AND json_extract(d.refs_json,'$[0]')=j.id`,
      )
      .get(jobId, decisionId);
    const exposure = this.getLiveCreditExposure(jobId);
    if (!row || exposure?.disposition !== 'unresolved') return false;
    const evidence: ProductionReleaseEvidence = {
      jobId: String(row.id),
      kind: 'po_reconciliation_no_charge',
    };
    const charge = this.getProviderExecution(jobId)?.actualChargedCredits;
    if (
      !canRelease(
        {
          id: evidence.jobId,
          create: 'uncertain',
          approvedMax: exposure.approvedAmount,
          ...(charge == null ? {} : { confirmedDebit: charge }),
        },
        evidence,
      )
    )
      return false;
    this.releaseProductionExposure(jobId, 'reconciled_no_effect', evidence);
    return true;
  }

  private releaseProductionExposure(
    jobId: string,
    reason: string,
    evidence?: ProductionReleaseEvidence,
  ): void {
    this.db
      .prepare(
        `UPDATE live_credit_exposures SET held_amount=0,disposition='released',
      revision=revision+1,updated_at=? WHERE job_id=?`,
      )
      .run(this.now(), jobId);
    this.exposureEvent(jobId, reason, 0);
    if (evidence) {
      const digest = workflowHash({ jobId: evidence.jobId, kind: evidence.kind });
      this.db
        .prepare(
          `INSERT INTO production_credit_evidence (id,job_id,class,evidence_kind,amount,observed_at,evidence_digest)
        VALUES (?,?,'released_evidence',?,0,?,?) ON CONFLICT(id) DO NOTHING`,
        )
        .run(digest, evidence.jobId, evidence.kind, this.now(), digest);
    }
  }

  /**
   * The ledger decision, without the transaction, so the live path can compose the identical logic
   * behind its gate instead of carrying a second copy of it.
   */
  private beginRequestInTransaction(
    claim: LeaseClaim,
    requestDigest: string,
    correlationId: string,
  ): ExternalRequestDecision {
    {
      const now = this.now();
      const scope = this.requestScope(claim);
      const key = deriveIdempotencyKey({ jobId: claim.jobId, scope });

      // Written before the ledger row on purpose: if the ledger write fails, this rolls back too,
      // and the durable record never claims an external call was about to happen when it was not.
      this.checkpoint(claim, claim.epoch, 'before_external', { inputHash: claim.inputHash }, now);

      const existing = this.db
        .prepare(
          'SELECT state, request_digest, result_ref FROM request_ledger WHERE idempotency_key = ?',
        )
        .get(key) as
        | { state: RequestLedgerState; request_digest: string; result_ref: string | null }
        | undefined;

      if (!existing) {
        this.db
          .prepare(
            `INSERT INTO request_ledger (
               idempotency_key, job_id, scope, request_digest, state, result_ref,
               action_attempt_id, revision, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, NULL, ?, 1, ?, ?)`,
          )
          .run(
            key,
            claim.jobId,
            scope,
            requestDigest,
            REQUEST_IN_FLIGHT,
            claim.actionAttemptId,
            now,
            now,
          );
        this.appendEvent(
          claim.jobId,
          'external_request_recorded',
          'running',
          null,
          correlationId,
          { idempotencyKey: key, attemptNumber: claim.attemptNumber },
          now,
        );
        return { decision: 'execute' as const, idempotencyKey: key };
      }

      // Checked before the state, and it aborts the transaction rather than returning a decision:
      // the same logical request arriving with a different compiled payload means something
      // upstream is corrupt, and neither silent option is acceptable. Returning the first result
      // answers a question nobody asked; executing the new payload creates the duplicate external
      // work this table exists to prevent.
      if (existing.request_digest !== requestDigest) {
        throw new PersistenceConflictError(
          IDEMPOTENCY_DIGEST_MISMATCH,
          'This idempotency key was already recorded with a different request payload',
        );
      }

      if (existing.state === REQUEST_SUCCEEDED) {
        this.appendEvent(
          claim.jobId,
          'external_request_replayed',
          'running',
          null,
          correlationId,
          { idempotencyKey: key, attemptNumber: claim.attemptNumber },
          now,
        );
        return {
          decision: 'replay' as const,
          idempotencyKey: key,
          resultRef: existing.result_ref,
        };
      }

      if (canReexecuteRequest(existing.state)) {
        // A definite negative outcome: nothing happened that running again would repeat. The row is
        // handed to this attempt rather than duplicated, so there is still exactly one per request.
        this.db
          .prepare(
            `UPDATE request_ledger SET state = ?, result_ref = NULL, action_attempt_id = ?,
               revision = revision + 1, updated_at = ? WHERE idempotency_key = ?`,
          )
          .run(REQUEST_IN_FLIGHT, claim.actionAttemptId, now, key);
        this.appendEvent(
          claim.jobId,
          'external_request_recorded',
          'running',
          null,
          correlationId,
          { idempotencyKey: key, attemptNumber: claim.attemptNumber },
          now,
        );
        return { decision: 'execute' as const, idempotencyKey: key };
      }

      // `in_flight` or `uncertain`. An external effect may be in progress or may already exist, and
      // nothing here can prove otherwise, so this is where a retry hits the wall (D-069's reasoning
      // applied to the request rather than the attempt).
      return { decision: 'blocked' as const, idempotencyKey: key, state: existing.state };
    }
  }

  /**
   * Everything that must be true before a live job may reach the provider, read from durable state
   * inside the caller's transaction.
   *
   * Throws rather than returning a verdict. A gate that returned `false` would have a caller, and a
   * caller that could forget to look at it; every refusal here is a `PersistenceConflictError` with
   * its own stable code, so the surrounding transaction aborts and the job is left exactly as it
   * was — nothing reserved, nothing in the ledger, nothing sent.
   */
  private assertLiveAuthorization(claim: LeaseClaim): LiveJobAuthorizationView {
    const job = this.db
      .prepare('SELECT execution_class, origin FROM jobs WHERE id = ?')
      .get(claim.jobId) as { execution_class: ExecutionClass; origin: JobOrigin } | undefined;
    // Re-read from the row rather than trusted from the claim. The claim is a value the worker has
    // been holding, possibly across an await; the row is the fact.
    if (!job || !isLiveExecutionClass(job.execution_class)) {
      throw new PersistenceConflictError(
        LIVE_EXECUTION_CLASS_MISMATCH,
        'This job is not a live job and must never reach a provider',
      );
    }
    if (!mayOriginateLiveAction(job.origin)) {
      throw new PersistenceConflictError(
        LIVE_ORIGIN_FORBIDDEN,
        'This job was not originated by a client permitted to spend money',
      );
    }
    const authorization = this.liveAuthorizationRow(claim.jobId);
    if (!authorization) {
      throw new PersistenceConflictError(
        LIVE_AUTHORIZATION_REQUIRED,
        'This live job has no approval bound to it',
      );
    }
    const approval = this.db
      .prepare('SELECT state, revision FROM approval_requests WHERE id = ?')
      .get(authorization.approvalRequestId) as
      { state: ApprovalState; revision: number } | undefined;
    // The bound approval, at the bound revision, still approved. A request that was approved and
    // has since moved is not the request this job was created from, and an approval created later
    // for the same script is a different request entirely.
    if (approval?.state !== 'approved' || approval.revision !== authorization.approvalRevision) {
      throw new PersistenceConflictError(
        LIVE_APPROVAL_NOT_CURRENT,
        'The approval this live job was created from is no longer the approval that stands',
      );
    }
    const consumed = this.db
      .prepare(
        `SELECT 1 AS present FROM human_presence_proof_consumptions
          WHERE proof_id = ? AND purpose = 'approval_decision' AND subject_id = ?`,
      )
      .get(authorization.presenceProofId, authorization.approvalRequestId) as
      { present: number } | undefined;
    // Evidence that was *spent*, not evidence that was issued. A proof nobody burned proves nothing
    // about whether a person was in front of the console when this was approved.
    if (!consumed) {
      throw new PersistenceConflictError(
        LIVE_PRESENCE_PROOF_REQUIRED,
        'No human-presence proof was spent to approve this live job',
      );
    }
    this.assertLiveContentUnchanged(authorization);
    return authorization;
  }

  /**
   * Every component of the approved snapshot, re-compared against current state.
   *
   * The digest itself is compared at creation, in the application layer, where the one canonical
   * serializer and the hash live (D-081). This is the same fact expressed as values a SQL predicate
   * can check, so the invariant is re-established at the moment that actually spends money rather
   * than only at the moment the job was created. Two layers over one fact; neither relies on the
   * other having run.
   */
  private assertLiveContentUnchanged(authorization: LiveJobAuthorizationView): void {
    const script = this.db
      .prepare(
        `SELECT profile_id, revision, reference_ids_json, scenes_json, burn_subtitles
           FROM koc_scripts WHERE id = ?`,
      )
      .get(authorization.scriptId) as
      | {
          profile_id: string;
          revision: number;
          reference_ids_json: string;
          scenes_json: string;
          burn_subtitles: number;
        }
      | undefined;
    if (!script) throw liveAuthorizationStale();
    const profile = this.db
      .prepare('SELECT revision FROM koc_channel_profiles WHERE id = ?')
      .get(script.profile_id) as { revision: number } | undefined;
    const attached = asJson<string[]>(script.reference_ids_json).map((referenceId) => {
      const row = this.db
        .prepare('SELECT revision FROM koc_references WHERE id = ?')
        .get(referenceId) as { revision: number } | undefined;
      return { id: referenceId, revision: row?.revision ?? null };
    });
    // Every component in one comparison, so no future edit can add a field to the binding and
    // forget to re-check it here: adding a column without adding a pair below leaves the value
    // unread, which a reviewer sees, rather than leaving a check that silently always passes.
    const unchanged =
      script.revision === authorization.scriptRevision &&
      script.profile_id === authorization.profileId &&
      (script.burn_subtitles === 1) === authorization.burnSubtitles &&
      asJson<unknown[]>(script.scenes_json).length === authorization.sceneCount &&
      profile?.revision === authorization.profileRevision &&
      referenceFingerprint(attached) === authorization.referenceFingerprint;
    if (!unchanged) throw liveAuthorizationStale();
    // The preflight gate, at the moment of submission rather than the moment of enqueue. The bound
    // report must still be the newest one for this script and must still say `ready`: a report that
    // has been superseded describes a state that is no longer current, and one that says `blocked`
    // was never permission to run.
    const latest = this.db
      .prepare(
        `SELECT id, verdict FROM preflight_reports WHERE script_id = ?
          ORDER BY sequence DESC LIMIT 1`,
      )
      .get(authorization.scriptId) as { id: string; verdict: PreflightVerdict } | undefined;
    if (latest?.id !== authorization.preflightReportId || latest.verdict !== 'ready') {
      throw new PersistenceConflictError(
        PREFLIGHT_STALE,
        'The preflight report this live job was created from is no longer the current one',
      );
    }
  }

  /**
   * The spend cap: one generation per live job, for the lifetime of the job.
   *
   * A primary-key insert inside the transaction that also writes the ledger row, so the check and
   * the write cannot be separated by anything — not by a second caller, not by a crash, and not by
   * a future edit that moves one of them apart. There is no in-memory counter and no
   * read-then-write: both of those are checks two concurrent callers can pass.
   *
   * The row is never deleted, so this refuses even after a recovery that proved nothing was sent.
   * That is deliberate and stricter than the ledger's release path — see migration `014`.
   */
  private reserveLiveGeneration(
    claim: LeaseClaim,
    authorization: LiveJobAuthorizationView,
    idempotencyKey: string,
    correlationId: string,
  ): void {
    const now = this.now();
    const reserved = this.db
      .prepare(
        `INSERT OR IGNORE INTO live_generation_reservations (
           job_id, idempotency_key, approval_request_id, presence_proof_id, reserved_at
         ) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        claim.jobId,
        idempotencyKey,
        authorization.approvalRequestId,
        authorization.presenceProofId,
        now,
      ).changes;
    if (Number(reserved) !== 1) {
      throw new PersistenceConflictError(
        LIVE_SPEND_CAP_EXCEEDED,
        'This live job has already reserved the one generation it is permitted',
      );
    }
    this.appendEvent(
      claim.jobId,
      'live_generation_reserved',
      'running',
      null,
      correlationId,
      { idempotencyKey, attemptNumber: claim.attemptNumber },
      now,
    );
  }

  public getLiveJobAuthorization(jobId: string): LiveJobAuthorizationView | null {
    return this.liveAuthorizationRow(jobId);
  }

  public getLiveProviderProjectBinding(jobId: string): LiveProviderProjectBinding | null {
    const row = this.db
      .prepare('SELECT * FROM studio_live_job_provider_projects WHERE job_id = ?')
      .get(jobId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      projectId: String(row.project_id),
      providerId: String(row.provider_id),
      providerProjectId: String(row.provider_project_id),
      providerProjectUrl: String(row.provider_project_url),
      providerLinkRevision: Number(row.provider_link_revision),
    };
  }

  private liveAuthorizationRow(jobId: string): LiveJobAuthorizationView | null {
    const row = this.db
      .prepare('SELECT * FROM live_job_authorizations WHERE job_id = ?')
      .get(jobId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      contractVersion: 1,
      jobId: row.job_id as string,
      scriptId: row.script_id as string,
      scriptRevision: row.script_revision as number,
      profileId: row.profile_id as string,
      profileRevision: row.profile_revision as number,
      referenceFingerprint: row.reference_fingerprint as string,
      sceneCount: row.scene_count as number,
      burnSubtitles: row.burn_subtitles === 1,
      preflightReportId: row.preflight_report_id as string,
      approvalRequestId: row.approval_request_id as string,
      approvalRevision: row.approval_revision as number,
      approvalSnapshotDigest: row.approval_snapshot_digest as string,
      presenceProofId: row.presence_proof_id as string,
      createdAt: row.created_at as string,
    };
  }

  /**
   * The epoch an approval and its presence proof are currently at.
   *
   * `0` until a release opens `1`. Read from `live_authorization_releases`, which is append-only and
   * whose insert trigger already refused any job carrying provider evidence, so this number cannot
   * be advanced by anything other than a proven-clean release.
   */
  private currentAuthorizationEpoch(approvalRequestId: string, presenceProofId: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(MAX(release_epoch), 0) AS epoch FROM live_authorization_releases
          WHERE approval_request_id = ? AND presence_proof_id = ?`,
      )
      .get(approvalRequestId, presenceProofId) as { epoch: number } | undefined;
    return row?.epoch ?? 0;
  }

  /**
   * Everything durable that would mean this job might have reached the provider.
   *
   * Counts, deliberately, and each read from a different table. The rule this feeds is fail-closed
   * on **evidence** rather than on a state name: a job sitting in `waiting_for_user` proves nothing
   * on its own, and a job whose attempt says `uncertain` proves the opposite of what a release needs.
   */
  public liveAuthorizationReleaseEvidence(jobId: string): LiveAuthorizationReleaseEvidence {
    const count = (sql: string, ...parameters: string[]): number => {
      const row = this.db.prepare(sql).get(...parameters) as { total: number } | undefined;
      // A read that does not answer is not zero. The caller turns this into a refusal.
      if (!row || typeof row.total !== 'number')
        throw new Error('LIVE_RELEASE_EVIDENCE_UNREADABLE');
      return row.total;
    };
    const providerExecutionCount = count(
      'SELECT COUNT(*) AS total FROM provider_executions WHERE job_id = ?',
      jobId,
    );
    return {
      jobId,
      providerExecutionCount,
      providerResultCount: count(
        'SELECT COUNT(*) AS total FROM provider_results WHERE job_id = ?',
        jobId,
      ),
      managedAssetCount: count('SELECT COUNT(*) AS total FROM assets WHERE job_id = ?', jobId),
      // `provider_executions.quoted_credits` is `NOT NULL`, so every execution row carries a
      // persisted quote and this is the same durable fact reported under its own name.
      persistedQuoteCount: providerExecutionCount,
      submitLifecycleCount:
        count(
          `SELECT COUNT(*) AS total FROM checkpoints
            WHERE job_id = ?
              AND phase IN ('external_side_effect_started', 'provider_processing', 'provider_completed')`,
          jobId,
        ) +
        count(
          `SELECT COUNT(*) AS total FROM action_attempts a
             JOIN node_runs n ON n.id = a.node_run_id
             JOIN runs r ON r.id = n.run_id
            WHERE r.job_id = ? AND a.side_effect_state <> 'not_started'`,
          jobId,
        ) +
        // A ledger row is **not** a submit lifecycle, and this is the distinction the whole rule
        // turns on. `beginLiveGeneration` writes the row before a browser exists, so its presence
        // says only that this job was authorized to try. What says a provider was actually reached
        // is narrower and exact: `authorizeProviderSubmit` writes the `provider_executions` row
        // immediately before the click, and `onConsequentialActionStarting` refuses to proceed
        // without one — so no provider execution row means no click, with no window between them.
        //
        // That leaves the ledger states that can only be reached by `completeExternalRequest`
        // carrying an adapter outcome, which means the adapter ran. `in_flight` is not one of them:
        // a worker that threw before touching the provider leaves exactly that, and treating it as
        // evidence would make every pre-provider failure permanently unreleasable — which is the
        // situation D-107 exists to correct.
        count(
          `SELECT COUNT(*) AS total FROM request_ledger
            WHERE state IN ('succeeded', 'uncertain')
              AND idempotency_key IN (
                SELECT a.idempotency_key FROM action_attempts a
                  JOIN node_runs n ON n.id = a.node_run_id
                  JOIN runs r ON r.id = n.run_id
                 WHERE r.job_id = ?
              )`,
          jobId,
        ),
      uncertainSignalCount:
        count(
          `SELECT COUNT(*) AS total FROM jobs
            WHERE id = ? AND state IN ('uncertain', 'reconciling', 'manual_review')`,
          jobId,
        ) +
        count(
          `SELECT COUNT(*) AS total FROM action_attempts a
             JOIN node_runs n ON n.id = a.node_run_id
             JOIN runs r ON r.id = n.run_id
            WHERE r.job_id = ? AND (a.side_effect_state = 'uncertain' OR a.state = 'uncertain')`,
          jobId,
        ) +
        count(
          `SELECT COUNT(*) AS total FROM provider_executions
            WHERE job_id = ? AND state = 'uncertain'`,
          jobId,
        ),
    };
  }

  /**
   * Releases one live authorization whose durable record proves it never reached the provider.
   *
   * ## What it does, exactly
   *
   * It writes **one new row**. It does not mutate, repair, requeue, or delete anything belonging to
   * the released job: that job stays exactly as it failed, because it is the evidence. What the new
   * row changes is what a *future* enqueue is allowed to do — the approval and the presence proof
   * move to a new epoch, so one more live job may bind them, once.
   *
   * ## What it deliberately cannot do
   *
   * It cannot run anything. No job is created here, no lease is claimed, no worker is touched, no
   * settings are read, and no provider is named. A person still enqueues afterwards. That is the
   * same discipline that keeps reconciliation from becoming a retry loop, and it is asserted
   * directly by a mutation check that counts provider submissions after a release.
   *
   * ## Fail-closed on evidence, not on a state name
   *
   * Every refusal below is a distinct code. `uncertain` is checked first and is never releasable —
   * it is the state that exists precisely because nobody observed the outcome, so reading it as
   * "no evidence of a charge" would invert its meaning.
   */
  public releaseLiveAuthorization(input: {
    jobId: string;
    releasedBy: string;
    correlationId: string;
  }): LiveAuthorizationReleaseView {
    return this.transaction(() => {
      const authorization = this.liveAuthorizationRow(input.jobId);
      const job = this.jobRow(input.jobId);
      if (
        !authorization ||
        !job ||
        !isLiveExecutionClass(job.execution_class) ||
        this.hasProductionApproval(authorization.approvalRequestId)
      ) {
        throw new PersistenceConflictError(
          LIVE_RELEASE_NOT_RELEASABLE_JOB,
          'This job is not a live job with a bound authorization',
        );
      }
      const alreadyReleased = this.db
        .prepare('SELECT 1 AS present FROM live_authorization_releases WHERE released_job_id = ?')
        .get(input.jobId) as { present: number } | undefined;
      if (alreadyReleased) {
        throw new PersistenceConflictError(
          LIVE_RELEASE_ALREADY_RELEASED,
          'This authorization has already been released once',
        );
      }
      let evidence: LiveAuthorizationReleaseEvidence;
      try {
        evidence = this.liveAuthorizationReleaseEvidence(input.jobId);
      } catch {
        throw new PersistenceConflictError(
          LIVE_RELEASE_EVIDENCE_UNREADABLE,
          'The durable evidence for this job could not be read, so nothing may be released',
        );
      }
      // The rule itself lives in `contracts` as a pure function over the evidence, so it can be
      // exercised one fact at a time. This layer's job is to gather the facts durably and to turn
      // the verdict into a typed refusal.
      const verdict = evaluateLiveAuthorizationRelease(evidence);
      if (!verdict.releasable) {
        throw new PersistenceConflictError(
          verdict.code,
          LIVE_RELEASE_REFUSAL_MESSAGES[verdict.code] ?? 'This authorization may not be released',
        );
      }
      const releaseEpoch =
        this.currentAuthorizationEpoch(
          authorization.approvalRequestId,
          authorization.presenceProofId,
        ) + 1;
      const now = this.now();
      const releaseId = id('release');
      this.db
        .prepare(
          `INSERT INTO live_authorization_releases (
             id, released_job_id, approval_request_id, presence_proof_id, release_epoch,
             evidence_json, released_by, released_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          releaseId,
          input.jobId,
          authorization.approvalRequestId,
          authorization.presenceProofId,
          releaseEpoch,
          JSON.stringify(evidence),
          input.releasedBy,
          now,
        );
      this.audit(
        input.correlationId,
        'studio',
        'live_authorization_release',
        input.jobId,
        {
          approvalRequestId: authorization.approvalRequestId,
          presenceProofId: authorization.presenceProofId,
          releaseEpoch,
          providerExecutionCount: evidence.providerExecutionCount,
          providerResultCount: evidence.providerResultCount,
          managedAssetCount: evidence.managedAssetCount,
          persistedQuoteCount: evidence.persistedQuoteCount,
          submitLifecycleCount: evidence.submitLifecycleCount,
          uncertainSignalCount: evidence.uncertainSignalCount,
        },
        now,
      );
      return {
        contractVersion: 1,
        id: releaseId,
        releasedJobId: input.jobId,
        approvalRequestId: authorization.approvalRequestId,
        presenceProofId: authorization.presenceProofId,
        releaseEpoch,
        evidence,
        releasedBy: input.releasedBy,
        releasedAt: now,
      };
    });
  }

  /** Every release recorded against one approval, oldest first. Append-only history, never a state. */
  public listLiveAuthorizationReleases(approvalRequestId: string): LiveAuthorizationReleaseView[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM live_authorization_releases WHERE approval_request_id = ?
            ORDER BY release_epoch`,
        )
        .all(approvalRequestId) as Array<Record<string, unknown>>
    ).map((row) => ({
      contractVersion: 1,
      id: row.id as string,
      releasedJobId: row.released_job_id as string,
      approvalRequestId: row.approval_request_id as string,
      presenceProofId: row.presence_proof_id as string,
      releaseEpoch: row.release_epoch as number,
      evidence: asJson<LiveAuthorizationReleaseEvidence>(row.evidence_json as string),
      releasedBy: row.released_by as string,
      releasedAt: row.released_at as string,
    }));
  }

  public getLiveGenerationReservation(jobId: string): LiveGenerationReservationView | null {
    const row = this.db
      .prepare('SELECT * FROM live_generation_reservations WHERE job_id = ?')
      .get(jobId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      contractVersion: 1,
      jobId: row.job_id as string,
      idempotencyKey: row.idempotency_key as string,
      approvalRequestId: row.approval_request_id as string,
      presenceProofId: row.presence_proof_id as string,
      reservedAt: row.reserved_at as string,
    };
  }

  public getGenerationIntent(jobId: string): GenerationIntentView | null {
    const row = this.db.prepare('SELECT * FROM generation_intents WHERE job_id = ?').get(jobId) as
      Record<string, unknown> | undefined;
    if (!row) return null;
    const storedReferences = asJson<Array<Record<string, unknown>>>(row.references_json as string);
    const references = storedReferences.map((reference) => {
      if (reference.mediaType === 'image' || reference.mediaType === 'video') {
        return reference as GenerationIntentView['references'][number];
      }
      // Intents written before VIDEO-REF-01 could only carry image references. Preserve that
      // historical meaning when reading them rather than rewriting an applied migration or row.
      return {
        ...reference,
        mediaType: 'image' as const,
        role: 'reference' as const,
      } as GenerationIntentView['references'][number];
    });
    return {
      contractVersion: 1,
      jobId: row.job_id as string,
      intentDigest: row.intent_digest as string,
      prompt: row.prompt as string,
      settings: generationSettingsFromRow(row),
      references,
      outputDelivery: row.output_delivery as GenerationIntentView['outputDelivery'],
      authorizedCreditBudget: row.authorized_credit_budget as number,
      createdAt: row.created_at as string,
    };
  }

  public upsertProviderAssetInventory(
    assets: ReadonlyArray<
      Pick<
        ProviderAssetInventoryView,
        'providerAssetId' | 'mediaKind' | 'stableLabel' | 'canonicalMediaUrl'
      >
    >,
  ): void {
    this.transaction(() => {
      const observedAt = this.now();
      const statement = this.db.prepare(
        `INSERT INTO provider_asset_inventory (
           provider, provider_asset_id, media_kind, stable_label, canonical_media_url, observed_at
         ) VALUES ('google.flow', ?, ?, ?, ?, ?)
         ON CONFLICT(provider, provider_asset_id) DO UPDATE SET
           media_kind = excluded.media_kind,
           stable_label = excluded.stable_label,
           canonical_media_url = excluded.canonical_media_url,
           observed_at = excluded.observed_at`,
      );
      for (const asset of assets) {
        statement.run(
          asset.providerAssetId,
          asset.mediaKind,
          asset.stableLabel,
          asset.canonicalMediaUrl,
          observedAt,
        );
      }
    });
  }

  public listProviderAssetInventory(): ProviderAssetInventoryView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM provider_asset_inventory
           WHERE provider = 'google.flow'
           ORDER BY observed_at DESC, provider_asset_id ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      contractVersion: 1,
      provider: 'google.flow',
      providerAssetId: row.provider_asset_id as string,
      mediaKind: row.media_kind as ProviderAssetInventoryView['mediaKind'],
      stableLabel: (row.stable_label as string | null) ?? null,
      canonicalMediaUrl: (row.canonical_media_url as string | null) ?? null,
      observedAt: row.observed_at as string,
    }));
  }

  /**
   * Persists the settings/reference readback and reserves the provider quote immediately before
   * Create. The sum is checked and written in one transaction; an unknown quote never reaches here.
   */
  public authorizeProviderSubmit(
    claim: LeaseClaim,
    idempotencyKey: string,
    applied: {
      settings: GenerationSettings;
      references: AppliedGenerationReference[];
      quotedCredits: number;
    },
    correlationId: string,
  ): ProviderExecutionView {
    return this.transaction(() => {
      this.assertClaimUsable(claim);
      const intent = this.getGenerationIntent(claim.jobId);
      if (!intent) {
        throw new PersistenceConflictError(
          'LIVE_GENERATION_INTENT_REQUIRED',
          'This live job has no immutable generation intent',
        );
      }
      // The final existing submit gate: a prepared job's binding must still stand here, in the same
      // transaction that authorizes the provider submit (E1 §7 step 5).
      this.assertLivePreparationInTransaction(claim.jobId);
      if (JSON.stringify(intent.settings) !== JSON.stringify(applied.settings)) {
        throw new PersistenceConflictError(
          'LIVE_SETTINGS_MISMATCH',
          'The provider settings readback differs from the requested generation intent',
        );
      }
      if (
        JSON.stringify(intent.references) !==
        JSON.stringify(
          applied.references.map((item) =>
            item.kind === 'local_managed_asset'
              ? {
                  kind: item.kind,
                  referenceId: item.referenceId,
                  referenceRevision: item.referenceRevision,
                  sha256: item.sha256,
                  mediaType: item.mediaType,
                  role: item.role,
                }
              : item.kind === 'provider_asset'
                ? {
                    kind: item.kind,
                    providerAssetId: item.providerAssetId,
                    mediaType: item.mediaType,
                    role: item.role,
                  }
                : {
                    kind: item.kind,
                    assetId: item.assetId,
                    sha256: item.sha256,
                    mediaType: item.mediaType,
                    role: item.role,
                  },
          ),
        )
      ) {
        throw new PersistenceConflictError(
          'LIVE_REFERENCE_UNRESOLVED',
          'The provider reference attachments differ from the requested generation intent',
        );
      }
      if (!Number.isSafeInteger(applied.quotedCredits) || applied.quotedCredits < 0) {
        throw new PersistenceConflictError(
          'LIVE_CREDIT_QUOTE_UNREADABLE',
          'The provider credit quote was not an exact non-negative integer',
        );
      }
      const existing = this.db
        .prepare('SELECT id FROM provider_executions WHERE job_id = ? AND idempotency_key = ?')
        .get(claim.jobId, idempotencyKey) as { id: string } | undefined;
      if (existing) {
        const execution = this.providerExecutionRow(existing.id) as ProviderExecutionView;
        const exposure = this.getLiveCreditExposure(claim.jobId);
        if (exposure?.idempotencyKey !== idempotencyKey || exposure.disposition === 'released') {
          throw new PersistenceConflictError(
            'LIVE_EXPOSURE_IDENTITY_MISMATCH',
            'A matching active exposure is required before submit',
          );
        }
        this.requiredExposurePolicy().reprice(exposure.heldAmount, applied.quotedCredits);
        if (execution.quotedCredits !== applied.quotedCredits) {
          throw new PersistenceConflictError(
            IDEMPOTENCY_DIGEST_MISMATCH,
            'The same provider action identity was replayed with a different quote',
          );
        }
        return execution;
      }
      const spent = this.db
        .prepare(
          `SELECT COALESCE(SUM(reserved_credits), 0) AS total
             FROM provider_executions WHERE job_id = ?`,
        )
        .get(claim.jobId) as { total: number };
      if (spent.total + applied.quotedCredits > intent.authorizedCreditBudget) {
        // The numbers travel with the refusal. They are integers, not content, and without them a
        // person is told only that the quote was too high — not by how much, and so not what they
        // would have to authorise instead. That is the difference between a refusal someone can act
        // on and one they can only repeat.
        throw new PersistenceConflictError(
          'LIVE_CREDIT_BUDGET_EXCEEDED',
          `The provider quoted ${String(applied.quotedCredits)} credits and this job has ${String(
            Math.max(0, intent.authorizedCreditBudget - spent.total),
          )} of its authorised ${String(intent.authorizedCreditBudget)} remaining`,
        );
      }
      const exposure = this.getLiveCreditExposure(claim.jobId);
      if (exposure?.idempotencyKey !== idempotencyKey || exposure.disposition === 'released') {
        throw new PersistenceConflictError(
          'LIVE_EXPOSURE_IDENTITY_MISMATCH',
          'A matching active exposure is required before submit',
        );
      }
      this.requiredExposurePolicy().reprice(exposure.heldAmount, applied.quotedCredits);
      if (applied.quotedCredits < exposure.heldAmount) {
        const heldAmount = this.isProductionLiveJob(claim.jobId)
          ? exposure.heldAmount
          : applied.quotedCredits;
        this.db
          .prepare(
            `UPDATE live_credit_exposures SET accepted_quote = ?, held_amount = ?, revision = revision + 1, updated_at = ? WHERE job_id = ?`,
          )
          .run(applied.quotedCredits, heldAmount, this.now(), claim.jobId);
        this.exposureEvent(claim.jobId, 'quote_accepted', heldAmount);
      }
      const executionId = id('provider_execution');
      const now = this.now();
      this.db
        .prepare(
          `INSERT INTO provider_executions (
             id, job_id, idempotency_key, requested_settings_json, applied_settings_json,
             applied_references_json, authorized_credit_budget, quoted_credits, reserved_credits,
             actual_charged_credits, state, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'prepared', ?, ?)`,
        )
        .run(
          executionId,
          claim.jobId,
          idempotencyKey,
          JSON.stringify(intent.settings),
          JSON.stringify(applied.settings),
          JSON.stringify(applied.references),
          intent.authorizedCreditBudget,
          applied.quotedCredits,
          applied.quotedCredits,
          now,
          now,
        );
      this.appendEvent(
        claim.jobId,
        'provider_quote_reserved',
        'running',
        null,
        correlationId,
        {
          providerExecutionId: executionId,
          quotedCredits: applied.quotedCredits,
          runningReservedCredits: spent.total + applied.quotedCredits,
        },
        now,
      );
      return this.providerExecutionRow(executionId) as ProviderExecutionView;
    });
  }

  public setProviderExecutionState(
    claim: LeaseClaim,
    providerExecutionId: string,
    state: ProviderExecutionView['state'],
    correlationId: string,
  ): void {
    this.transaction(() => {
      this.assertClaimUsable(claim);
      const now = this.now();
      const changed = this.db
        .prepare(
          'UPDATE provider_executions SET state = ?, updated_at = ? WHERE id = ? AND job_id = ?',
        )
        .run(state, now, providerExecutionId, claim.jobId).changes;
      if (Number(changed) !== 1) throw new Error('PROVIDER_EXECUTION_NOT_FOUND');
      this.appendEvent(
        claim.jobId,
        'provider_execution_state',
        'running',
        null,
        correlationId,
        { providerExecutionId, state },
        now,
      );
    });
  }

  /** Last cancellation check and durable consequential marker are one atomic boundary. */
  public startLiveProviderSubmit(
    claim: LeaseClaim,
    providerExecutionId: string,
    correlationId: string,
  ): boolean {
    return this.transaction(() => {
      this.assertClaimUsable(claim);
      if (this.isCancellationRequested(claim.jobId)) return false;
      const execution = this.db
        .prepare('SELECT state FROM provider_executions WHERE id = ? AND job_id = ?')
        .get(providerExecutionId, claim.jobId);
      const exposure = this.getLiveCreditExposure(claim.jobId);
      if (execution?.state !== 'prepared' || exposure?.disposition !== 'held') {
        throw new PersistenceConflictError(
          'LIVE_SUBMIT_NOT_AUTHORIZED',
          'A prepared provider execution and held exposure are required',
        );
      }
      const now = this.now();
      this.checkpoint(claim, claim.epoch, 'external_side_effect_started', {}, now);
      this.db
        .prepare(
          "UPDATE provider_executions SET state = 'submitted', updated_at = ? WHERE id = ? AND job_id = ?",
        )
        .run(now, providerExecutionId, claim.jobId);
      this.appendEvent(
        claim.jobId,
        'provider_execution_state',
        'running',
        null,
        correlationId,
        { providerExecutionId, state: 'submitted' },
        now,
      );
      return true;
    });
  }

  public resultRecoveryTarget(jobId: string): ResultRecoveryTarget {
    const job = this.getJob(jobId);
    const intent = this.getGenerationIntent(jobId);
    const project = this.getLiveProviderProjectBinding(jobId);
    const executions = this.listProviderExecutions(jobId);
    const diagnostic = this.db
      .prepare(
        "SELECT safe_payload_json FROM job_events WHERE job_id=? AND event_type='browser_operation_failed' ORDER BY sequence DESC LIMIT 1",
      )
      .get(jobId);
    const key = diagnostic
      ? (asJson<{ elementKey?: string }>(String(diagnostic.safe_payload_json)).elementKey ?? '')
      : '';
    if (
      job?.executionClass !== 'live_google_flow' ||
      job.state !== 'manual_review' ||
      !intent ||
      !project ||
      executions.length !== 1 ||
      executions[0]?.state !== 'uncertain' ||
      !key.includes(':outcome=completed:') ||
      !key.includes(':attribution=attributed:') ||
      !key.includes(':corroborated=1:') ||
      !key.includes(':download_unavailable')
    )
      throw new PersistenceConflictError(
        'RESULT_RECOVERY_NOT_AVAILABLE',
        'This job has no completed, attributed download to recover',
      );
    const candidates = this.listProviderCandidates(jobId);
    if (
      candidates.length !== intent.settings.batchCount ||
      candidates.some(
        (candidate) =>
          candidate.disposition !== 'uncertain' ||
          candidate.evidence.providerResultObserved !== true,
      )
    )
      throw new PersistenceConflictError(
        'RESULT_RECOVERY_NOT_AVAILABLE',
        'Completed result evidence is incomplete',
      );
    return {
      jobId,
      project,
      intent,
      providerExecutionId: executions[0].id,
      candidates: candidates.map((candidate) => ({
        ordinal: candidate.candidateOrdinal,
        providerResultId:
          typeof candidate.evidence.providerResultIdentity === 'string'
            ? candidate.evidence.providerResultIdentity
            : null,
      })),
    };
  }

  public completeResultRecovery(
    target: ResultRecoveryTarget,
    outputs: StoredRecoveredOutput[],
    correlationId: string,
  ): JobView {
    return this.transaction(() => {
      const existing = this.getJob(target.jobId);
      if (existing?.state === 'succeeded') return existing;
      const current = this.resultRecoveryTarget(target.jobId);
      if (
        current.providerExecutionId !== target.providerExecutionId ||
        outputs.length !== current.candidates.length ||
        new Set(outputs.map((output) => output.providerResultId)).size !== outputs.length ||
        outputs.some(
          (output) =>
            !current.candidates.some(
              (candidate) =>
                candidate.ordinal === output.ordinal &&
                (!candidate.providerResultId ||
                  candidate.providerResultId === output.providerResultId),
            ),
        )
      )
        throw new PersistenceConflictError(
          'RESULT_RECOVERY_IDENTITY_MISMATCH',
          'Recovered results do not match the attributed candidate slots',
        );
      const attempt = this.db
        .prepare(
          `SELECT r.id AS run_id,n.id AS node_run_id,a.id AS action_attempt_id
        FROM action_attempts a JOIN node_runs n ON n.id=a.node_run_id JOIN runs r ON r.id=n.run_id
        WHERE r.job_id=? ORDER BY a.created_at DESC LIMIT 1`,
        )
        .get(target.jobId);
      if (!attempt)
        throw new PersistenceConflictError(
          'RESULT_RECOVERY_NOT_AVAILABLE',
          'The original attempt is missing',
        );
      const now = this.now();
      for (const output of outputs) {
        const asset = output.asset;
        this.assertAcquiredContentUnique(target.jobId, asset.sha256);
        this.db
          .prepare(
            `INSERT INTO assets (id,project_id,sha256,mime_type,size_bytes,origin,internal_relative_path,
          job_id,run_id,node_run_id,action_attempt_id,created_at,metadata_json) VALUES(?,?,?,?,?,'live_provider',?,?,?,?,?,?,?)`,
          )
          .run(
            asset.assetId,
            current.project.projectId,
            asset.sha256,
            asset.mimeType,
            asset.sizeBytes,
            asset.internalRelativePath,
            target.jobId,
            String(attempt.run_id),
            String(attempt.node_run_id),
            String(attempt.action_attempt_id),
            asset.createdAt,
            JSON.stringify({
              resultRecovery: true,
              generationJobId: target.jobId,
              generationIntentDigest: current.intent.intentDigest,
              providerExecutionId: current.providerExecutionId,
              providerResultId: output.providerResultId,
              outputIndex: output.ordinal,
              candidateOrdinal: output.ordinal,
              variant: 'original',
              requestedSettings: current.intent.settings,
              referenceCount: current.intent.references.length,
            }),
          );
        this.db
          .prepare(
            `INSERT INTO artifact_links(id,asset_id,job_id,run_id,node_run_id,action_attempt_id,relation,created_at)
          VALUES(?,?,?,?,?,?,'output',?)`,
          )
          .run(
            id('link'),
            asset.assetId,
            target.jobId,
            String(attempt.run_id),
            String(attempt.node_run_id),
            String(attempt.action_attempt_id),
            now,
          );
        const resultId = id('provider_result');
        this.db
          .prepare(
            `INSERT INTO provider_results(id,job_id,provider_execution_id,provider_result_id,output_index,
          canonical_media_url,asset_id,variant,source_provider_result_id,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,'original',NULL,?,?)`,
          )
          .run(
            resultId,
            target.jobId,
            current.providerExecutionId,
            output.providerResultId,
            output.ordinal,
            output.canonicalMediaUrl,
            asset.assetId,
            now,
            now,
          );
        this.createStudioMediaExport(resultId, asset.assetId, now);
      }
      this.db
        .prepare("UPDATE provider_executions SET state='completed',updated_at=? WHERE id=?")
        .run(now, current.providerExecutionId);
      this.db
        .prepare(
          "UPDATE request_ledger SET state='succeeded',result_ref=?,revision=revision+1,updated_at=? WHERE job_id=? AND state='uncertain'",
        )
        .run(current.providerExecutionId, now, target.jobId);
      this.db
        .prepare(
          "UPDATE jobs SET state='succeeded',progress=100,safe_error_json=NULL,version=version+1,updated_at=? WHERE id=?",
        )
        .run(now, target.jobId);
      this.db
        .prepare("UPDATE runs SET state='succeeded',finished_at=coalesce(finished_at,?) WHERE id=?")
        .run(now, String(attempt.run_id));
      this.db
        .prepare(
          "UPDATE node_runs SET state='succeeded',finished_at=coalesce(finished_at,?) WHERE id=?",
        )
        .run(now, String(attempt.node_run_id));
      this.appendEvent(
        target.jobId,
        'job_result_recovered',
        'succeeded',
        100,
        correlationId,
        { providerExecutionId: current.providerExecutionId, resultCount: outputs.length },
        now,
      );
      this.reconcileLiveExposure(target.jobId);
      const recovered = this.getJob(target.jobId);
      if (!recovered) throw new Error('Recovered job is missing');
      return recovered;
    });
  }

  public recordProviderResults(
    claim: LeaseClaim,
    providerExecutionId: string,
    providerResultIds: readonly string[],
    correlationId: string,
  ): ProviderResultView[] {
    return this.transaction(() => {
      this.assertClaimUsable(claim);
      const now = this.now();
      const stableProviderResultIds = [...new Set(providerResultIds)].sort((left, right) =>
        left.localeCompare(right),
      );
      if (stableProviderResultIds.length !== providerResultIds.length) {
        throw new PersistenceConflictError(
          'PROVIDER_RESULT_IDENTITY_DUPLICATE',
          'One provider output identity appeared more than once for the same generation action',
        );
      }
      for (const [index, providerResultId] of stableProviderResultIds.entries()) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO provider_results (
               id, job_id, provider_execution_id, provider_result_id, output_index,
               canonical_media_url, asset_id, variant, source_provider_result_id, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, NULL, NULL, 'original', NULL, ?, ?)`,
          )
          .run(
            id('provider_result'),
            claim.jobId,
            providerExecutionId,
            providerResultId,
            index + 1,
            now,
            now,
          );
      }
      this.appendEvent(
        claim.jobId,
        'provider_results_attributed',
        'running',
        null,
        correlationId,
        { providerExecutionId, resultCount: stableProviderResultIds.length },
        now,
      );
      return this.listProviderResults(claim.jobId);
    });
  }

  public attachProviderResultAsset(
    claim: LeaseClaim,
    providerResultId: string,
    assetId: string,
    canonicalMediaUrl: string | null,
  ): void {
    this.transaction(() => {
      this.assertClaimUsable(claim);
      const now = this.now();
      const changed = this.db
        .prepare(
          `UPDATE provider_results SET asset_id = ?, canonical_media_url = ?, updated_at = ?
             WHERE id = ? AND job_id = ? AND asset_id IS NULL`,
        )
        .run(assetId, canonicalMediaUrl, now, providerResultId, claim.jobId).changes;
      if (Number(changed) !== 1) throw new Error('PROVIDER_RESULT_ASSET_ALREADY_SET_OR_MISSING');
      // The provider-result attachment is the durable point at which a validated original becomes
      // a usable candidate. Its export outbox row is written in this same transaction; copying is a
      // later local action and can never affect the job's terminal classification.
      this.createStudioMediaExport(providerResultId, assetId, now);
    });
  }

  public getStudioProjectStorage(projectId: string): StudioProjectStorageRecord | null {
    const row = this.db
      .prepare('SELECT * FROM studio_project_storage WHERE project_id = ?')
      .get(projectId) as Record<string, unknown> | undefined;
    return row ? this.projectStorageRow(row) : null;
  }

  public setStudioProjectStorage(input: {
    projectId: string;
    mediaOutputFolder: string | null;
    autoExportGeneratedMedia: boolean;
    expectedRevision: number;
  }): StudioProjectStorageRecord {
    return this.transaction(() => {
      const now = this.now();
      const current = this.getStudioProjectStorage(input.projectId);
      if (current?.revision !== input.expectedRevision) {
        throw new PersistenceConflictError(
          'STUDIO_PROJECT_STORAGE_REVISION_CONFLICT',
          'Project storage settings changed since they were read',
        );
      }
      const sameDestination =
        studioExportDestinationIdentity(current.mediaOutputFolder) ===
        studioExportDestinationIdentity(input.mediaOutputFolder);
      const changed = this.db
        .prepare(
          `UPDATE studio_project_storage
              SET media_output_folder = ?, auto_export_generated_media = ?, revision = revision + 1,
                  destination_revision = destination_revision + ?,
                  updated_at = ?
            WHERE project_id = ? AND revision = ?`,
        )
        .run(
          input.mediaOutputFolder,
          input.autoExportGeneratedMedia ? 1 : 0,
          sameDestination ? 0 : 1,
          now,
          input.projectId,
          input.expectedRevision,
        ).changes;
      if (Number(changed) !== 1) {
        throw new PersistenceConflictError(
          'STUDIO_PROJECT_STORAGE_REVISION_CONFLICT',
          'Project storage settings changed since they were read',
        );
      }
      return this.getStudioProjectStorage(input.projectId) as StudioProjectStorageRecord;
    });
  }

  /**
   * Startup backstop. Enumeration failures propagate; each candidate is isolated so an export-only
   * defect cannot prevent the control plane from starting or prevent later candidates reconciling.
   */
  public reconcileStudioMediaExports(): number {
    const rows = this.listEligibleStudioExportSources().filter((source) => {
      const existing = this.getStudioMediaExportForAssetRevision(
        source.asset_id,
        source.destination_revision,
      );
      return (
        !existing ||
        (existing.status === 'failed' && existing.safeErrorCode === 'export_name_unavailable')
      );
    });
    for (const source of rows) {
      this.transaction(() => {
        this.createStudioMediaExportFromSource(source, this.now(), 'reconcile', false);
      });
    }
    return rows.length;
  }

  public recoverStudioMediaExports(): number {
    return Number(
      this.db
        .prepare(
          `UPDATE studio_media_exports SET status = 'pending', safe_error_code = NULL, updated_at = ?
            WHERE status = 'exporting'`,
        )
        .run(this.now()).changes,
    );
  }

  public claimNextStudioMediaExport(): StudioMediaExportRecord | null {
    return this.transaction(() => {
      const row = this.db
        .prepare(
          `SELECT export.*, asset.internal_relative_path
             FROM studio_media_exports AS export
             JOIN assets AS asset ON asset.id = export.asset_id
            WHERE export.status = 'pending'
              AND NOT EXISTS (
                    SELECT 1 FROM acquisition_corrections AS correction
                     WHERE correction.asset_id = export.asset_id
                  )
            ORDER BY export.created_at, export.id LIMIT 1`,
        )
        .get() as Record<string, unknown> | undefined;
      if (!row) return null;
      const now = this.now();
      this.db
        .prepare(
          `UPDATE studio_media_exports
              SET status = 'exporting', safe_error_code = NULL,
                  attempt_count = attempt_count + 1, updated_at = ?
            WHERE id = ? AND status = 'pending'`,
        )
        .run(now, row.id as string);
      return this.mediaExportRow({
        ...row,
        status: 'exporting',
        updated_at: now,
        attempt_count: Number(row.attempt_count) + 1,
      });
    });
  }

  public getStudioMediaExport(exportId: string): StudioMediaExportRecord | null {
    const row = this.db.prepare('SELECT * FROM studio_media_exports WHERE id = ?').get(exportId) as
      Record<string, unknown> | undefined;
    return row ? this.mediaExportRow(row) : null;
  }

  public listStudioMediaExports(projectId?: string): StudioMediaExportRecord[] {
    const rows = projectId
      ? (this.db
          .prepare(
            'SELECT * FROM studio_media_exports WHERE project_id = ? ORDER BY created_at, id',
          )
          .all(projectId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM studio_media_exports ORDER BY created_at, id')
          .all() as Array<Record<string, unknown>>);
    return rows.map((row) => this.mediaExportRow(row));
  }

  public completeStudioMediaExport(exportId: string, relativePath: string): void {
    const now = this.now();
    const changed = this.db
      .prepare(
        `UPDATE studio_media_exports
            SET status = 'exported', relative_path = ?, safe_error_code = NULL,
                exported_at = ?, updated_at = ?
          WHERE id = ? AND status = 'exporting'`,
      )
      .run(relativePath, now, now, exportId).changes;
    if (Number(changed) !== 1) throw new Error('STUDIO_EXPORT_NOT_CLAIMED');
  }

  public failStudioMediaExport(exportId: string, safeErrorCode: string): void {
    const changed = this.db
      .prepare(
        `UPDATE studio_media_exports
            SET status = 'failed', safe_error_code = ?, updated_at = ?
          WHERE id = ? AND status IN ('pending', 'exporting')`,
      )
      .run(safeErrorCode, this.now(), exportId).changes;
    if (Number(changed) !== 1) throw new Error('STUDIO_EXPORT_NOT_PENDING');
  }

  public retryStudioMediaExport(exportId: string): StudioMediaExportRecord | null {
    return this.transaction(() => {
      const requested = this.getStudioMediaExport(exportId);
      if (!requested) return null;
      if (!this.studioExportAssetEligible(requested.assetId)) {
        throw new PersistenceConflictError(
          'export_not_eligible',
          'The managed candidate is no longer eligible for export',
        );
      }
      if (requested.status === 'exported') {
        throw new PersistenceConflictError(
          'export_already_exported',
          'An exported snapshot cannot be retried',
        );
      }
      const storage = this.getStudioProjectStorage(requested.projectId);
      if (!storage?.mediaOutputFolder) {
        throw new PersistenceConflictError('not_configured', 'Project output is not configured');
      }
      let current =
        requested.projectStorageRevision === storage.destinationRevision
          ? requested
          : this.getStudioMediaExportForAssetRevision(
              requested.assetId,
              storage.destinationRevision,
            );
      if (
        !current ||
        (current.status === 'failed' && current.safeErrorCode === 'export_name_unavailable')
      ) {
        const source = this.studioExportSourceForAsset(requested.assetId);
        if (!source) {
          throw new PersistenceConflictError(
            'export_not_eligible',
            'The managed candidate is no longer eligible for export',
          );
        }
        this.createStudioMediaExportFromSource(source, this.now(), 'backfill', true);
        current = this.getStudioMediaExportForAssetRevision(
          requested.assetId,
          storage.destinationRevision,
        );
      }
      if (!current) return null;
      if (current.status === 'exported') {
        throw new PersistenceConflictError(
          'export_already_exported',
          'An exported snapshot cannot be retried',
        );
      }
      if (current.status === 'pending' || current.status === 'exporting') return current;
      if (!isStudioMediaExportRetryable(current.safeErrorCode, true)) {
        throw new PersistenceConflictError(
          'export_not_retryable',
          'This export failure is not retryable at the current destination',
        );
      }
      this.db
        .prepare(
          `UPDATE studio_media_exports SET status = 'pending', safe_error_code = NULL, updated_at = ?
            WHERE id = ? AND status = 'failed'`,
        )
        .run(this.now(), current.id);
      return this.getStudioMediaExport(current.id);
    });
  }

  public previewExistingStudioMediaExports(projectId: string): StudioExportExistingPreview {
    const storage = this.getStudioProjectStorage(projectId);
    const revision = storage?.destinationRevision ?? 1;
    const sources = this.listEligibleStudioExportSources({ projectId });
    const preview: StudioExportExistingPreview = {
      eligible: sources.length,
      alreadyExportedAtCurrentRevision: 0,
      pendingAtCurrentRevision: 0,
      nonRetryableAtCurrentRevision: 0,
      willQueue: 0,
    };
    for (const source of sources) {
      const current = this.getStudioMediaExportForAssetRevision(source.asset_id, revision);
      if (!current) preview.willQueue += 1;
      else if (current.status === 'exported') preview.alreadyExportedAtCurrentRevision += 1;
      else if (current.status === 'pending' || current.status === 'exporting')
        preview.pendingAtCurrentRevision += 1;
      else if (
        isStudioMediaExportRetryable(current.safeErrorCode, Boolean(storage?.mediaOutputFolder))
      )
        preview.willQueue += 1;
      else preview.nonRetryableAtCurrentRevision += 1;
    }
    return preview;
  }

  public exportExistingStudioMedia(input: {
    projectId: string;
    expectedRevision: number;
  }): StudioExportExistingResult {
    return this.transaction(() => {
      const storage = this.getStudioProjectStorage(input.projectId);
      if (storage?.revision !== input.expectedRevision) {
        throw new PersistenceConflictError(
          'STUDIO_PROJECT_STORAGE_REVISION_CONFLICT',
          'Project storage settings changed since they were read',
        );
      }
      if (!storage.mediaOutputFolder) {
        throw new PersistenceConflictError('not_configured', 'Project output is not configured');
      }
      const result: StudioExportExistingResult = { queued: 0, failed: 0, skipped: 0 };
      // The enumeration query is outside item containment by design; failure here aborts the action.
      for (const source of this.listEligibleStudioExportSources({ projectId: input.projectId })) {
        const current = this.getStudioMediaExportForAssetRevision(
          source.asset_id,
          storage.destinationRevision,
        );
        if (
          !current ||
          (current.status === 'failed' && current.safeErrorCode === 'export_name_unavailable')
        ) {
          const created = this.createStudioMediaExportFromSource(
            source,
            this.now(),
            'backfill',
            true,
          );
          if (created?.status === 'pending') result.queued += 1;
          else if (created?.status === 'failed') result.failed += 1;
          else result.failed += 1;
          continue;
        }
        if (
          current.status === 'failed' &&
          isStudioMediaExportRetryable(current.safeErrorCode, true)
        ) {
          this.db
            .prepare(
              `UPDATE studio_media_exports
                  SET status = 'pending', safe_error_code = NULL, updated_at = ? WHERE id = ?`,
            )
            .run(this.now(), current.id);
          result.queued += 1;
        } else result.skipped += 1;
      }
      return result;
    });
  }

  public getProviderExecution(jobId: string): ProviderExecutionView | null {
    const row = this.db
      .prepare(
        'SELECT id FROM provider_executions WHERE job_id = ? ORDER BY created_at, id LIMIT 1',
      )
      .get(jobId) as { id: string } | undefined;
    return row ? this.providerExecutionRow(row.id) : null;
  }

  /**
   * Every provider execution this job ever authorized, oldest first.
   *
   * Distinct from {@link getProviderExecution}, which answers "the execution" for a job that has at
   * most one. This answers "how many", which is the question the release rule asks: an authorization
   * may be released only when the durable answer is none.
   */
  public listProviderExecutions(jobId: string): ProviderExecutionView[] {
    return (
      this.db
        .prepare('SELECT id FROM provider_executions WHERE job_id = ? ORDER BY created_at, id')
        .all(jobId) as Array<{ id: string }>
    ).flatMap((row) => {
      const view = this.providerExecutionRow(row.id);
      return view ? [view] : [];
    });
  }

  private providerExecutionRow(providerExecutionId: string): ProviderExecutionView | null {
    const row = this.db
      .prepare('SELECT * FROM provider_executions WHERE id = ?')
      .get(providerExecutionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      contractVersion: 1,
      id: row.id as string,
      jobId: row.job_id as string,
      idempotencyKey: row.idempotency_key as string,
      requestedSettings: asJson<GenerationSettings>(row.requested_settings_json as string),
      appliedSettings: asJson<GenerationSettings>(row.applied_settings_json as string),
      appliedReferences: asJson<ProviderExecutionView['appliedReferences']>(
        row.applied_references_json as string,
      ),
      authorizedCreditBudget: row.authorized_credit_budget as number,
      quotedCredits: row.quoted_credits as number,
      reservedCredits: row.reserved_credits as number,
      actualChargedCredits: row.actual_charged_credits as number | null,
      state: row.state as ProviderExecutionView['state'],
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }

  /**
   * Records the disposition of every candidate slot of one provider execution.
   *
   * Append-only and written in one transaction, because "what happened to each output of this
   * batch" is one logical fact. A crash between two of them would leave a batch that is partly
   * accounted for, which is precisely the state the aggregate rules treat as `uncertain` — true,
   * but true for the wrong reason.
   *
   * The durable rule the database enforces beside this one is the page-session invariant: a
   * terminal disposition may only carry `pageSessionOrdinal` zero, the session that clicked Create.
   * A reload destroys the failure state of a candidate that failed, so a failure observed after one
   * is not an observation of this generation at all.
   */
  public recordProviderCandidates(
    claim: LeaseClaim,
    providerExecutionId: string,
    candidates: ReadonlyArray<{
      candidateOrdinal: number;
      disposition: CandidateDisposition;
      providerResultId: string | null;
      pageSessionOrdinal: number;
      evidence: Record<string, unknown>;
    }>,
    correlationId: string,
  ): ProviderCandidateView[] {
    return this.transaction(() => {
      this.assertClaimUsable(claim);
      const now = this.now();
      const ordinals = new Set(candidates.map((candidate) => candidate.candidateOrdinal));
      if (ordinals.size !== candidates.length) {
        throw new PersistenceConflictError(
          'PROVIDER_CANDIDATE_ORDINAL_DUPLICATE',
          'One candidate ordinal was recorded more than once for the same generation action',
        );
      }
      for (const candidate of candidates) {
        this.db
          .prepare(
            `INSERT INTO provider_candidates (
               id, job_id, provider_execution_id, candidate_ordinal, disposition,
               provider_result_id, page_session_ordinal, observed_at, evidence_json, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id('provider_candidate'),
            claim.jobId,
            providerExecutionId,
            candidate.candidateOrdinal,
            candidate.disposition,
            candidate.providerResultId,
            candidate.pageSessionOrdinal,
            now,
            JSON.stringify(candidate.evidence),
            now,
          );
      }
      const dispositions = candidates.map((candidate) => candidate.disposition);
      this.appendEvent(
        claim.jobId,
        'provider_candidates_recorded',
        'running',
        null,
        correlationId,
        {
          providerExecutionId,
          candidateCount: candidates.length,
          usableCount: usableCandidateCount(dispositions),
          failedCount: dispositions.filter(
            (disposition) =>
              disposition === CANDIDATE_PROVIDER_FAILED ||
              disposition === CANDIDATE_REJECTED_PROVIDER,
          ).length,
        },
        now,
      );
      return this.listProviderCandidates(claim.jobId);
    });
  }

  public listProviderCandidates(jobId: string): ProviderCandidateView[] {
    return (
      this.db
        .prepare(
          'SELECT * FROM provider_candidates_resolved WHERE job_id = ? ORDER BY candidate_ordinal, id',
        )
        .all(jobId) as Array<Record<string, unknown>>
    ).map((row) => ({
      contractVersion: 1 as const,
      id: row.id as string,
      jobId: row.job_id as string,
      providerExecutionId: row.provider_execution_id as string,
      candidateOrdinal: row.candidate_ordinal as number,
      disposition: row.disposition as CandidateDisposition,
      providerResultId: row.provider_result_id as string | null,
      pageSessionOrdinal: row.page_session_ordinal as number,
      observedAt: row.observed_at as string,
      evidence: asJson<Record<string, unknown>>(row.evidence_json as string),
      createdAt: row.created_at as string,
    }));
  }

  /**
   * The job-level outcome of a batch, derived from its candidates rather than stored beside them.
   *
   * Derived because a stored aggregate is a second copy of a fact, and the two copies eventually
   * disagree. There is exactly one place that knows what "partial success" means, and it is a pure
   * function the UI, the worker and this store all call.
   */
  public batchOutcomeFor(jobId: string, requestedCandidateCount: number): BatchOutcome {
    return aggregateBatchOutcome({
      requestedCandidateCount,
      dispositions: this.listProviderCandidates(jobId).map((candidate) => candidate.disposition),
    });
  }

  /**
   * Refuses content that already belongs to another job, before it can become an asset.
   *
   * The database enforces the same rule with a trigger, so this cannot be the only guard; it exists
   * because a driver message is not something a caller can branch on, and because the refusal has
   * to happen before the bytes are written into the managed asset store rather than after.
   */
  public assertAcquiredContentUnique(jobId: string, sha256: string): void {
    const row = this.db
      .prepare(
        `SELECT id, job_id FROM assets
          WHERE sha256 = ? AND origin = 'live_provider' AND job_id <> ?
          ORDER BY created_at, id LIMIT 1`,
      )
      .get(sha256, jobId) as { id: string; job_id: string } | undefined;
    if (!row) return;
    throw new PersistenceConflictError(
      ACQUIRED_MEDIA_CONTENT_DUPLICATE,
      'The acquired file is byte-identical to an asset already owned by a different job',
    );
  }

  /**
   * Appends a correction invalidating one acquisition (D-107 discipline).
   *
   * Nothing is mutated and nothing is deleted: the asset, the provider result, the job row and the
   * bytes on disk all stay exactly as they are, because they are the evidence. What changes is that
   * {@link listUsableProviderResults} stops returning the result, so no later operation can treat a
   * quarantined file as one of the job's outputs.
   *
   * Deliberately not lease-scoped. These jobs are terminal and hold no lease; the correction is a
   * Product Owner decision recorded against the record, not a step of a running attempt.
   */
  public recordAcquisitionCorrection(input: {
    jobId: string;
    assetId: string;
    providerResultId: string | null;
    reason: AcquisitionCorrectionReason;
    evidence: Record<string, unknown>;
    recordedBy: string;
    correlationId: string;
  }): AcquisitionCorrectionView {
    return this.transaction(() => {
      const now = this.now();
      const asset = this.db.prepare('SELECT job_id FROM assets WHERE id = ?').get(input.assetId) as
        { job_id: string } | undefined;
      if (!asset) {
        throw new PersistenceConflictError(
          'ACQUISITION_CORRECTION_ASSET_MISSING',
          'The asset named by this correction does not exist',
        );
      }
      if (asset.job_id !== input.jobId) {
        throw new PersistenceConflictError(
          'ACQUISITION_CORRECTION_ASSET_JOB_MISMATCH',
          'The asset named by this correction belongs to a different job',
        );
      }
      const existing = this.db
        .prepare('SELECT id FROM acquisition_corrections WHERE asset_id = ? AND correction = ?')
        .get(input.assetId, ACQUISITION_INVALIDATED) as { id: string } | undefined;
      if (existing) {
        throw new PersistenceConflictError(
          'ACQUISITION_CORRECTION_ALREADY_RECORDED',
          'This acquisition has already been invalidated',
        );
      }
      const correctionId = id('acquisition_correction');
      this.db
        .prepare(
          `INSERT INTO acquisition_corrections (
             id, job_id, asset_id, provider_result_id, correction, reason,
             evidence_json, recorded_by, recorded_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          correctionId,
          input.jobId,
          input.assetId,
          input.providerResultId,
          ACQUISITION_INVALIDATED,
          input.reason,
          JSON.stringify(input.evidence),
          input.recordedBy,
          now,
        );
      this.db
        .prepare(
          `UPDATE studio_media_exports
              SET status = 'failed', safe_error_code = 'acquisition_invalidated', updated_at = ?
            WHERE asset_id = ? AND status IN ('pending', 'exporting')`,
        )
        .run(now, input.assetId);
      this.appendEvent(
        input.jobId,
        'acquisition_invalidated',
        null,
        null,
        input.correlationId,
        { assetId: input.assetId, reason: input.reason },
        now,
      );
      return this.getAcquisitionCorrections(input.jobId).find(
        (correction) => correction.id === correctionId,
      ) as AcquisitionCorrectionView;
    });
  }

  public getAcquisitionCorrections(jobId: string): AcquisitionCorrectionView[] {
    return (
      this.db
        .prepare('SELECT * FROM acquisition_corrections WHERE job_id = ? ORDER BY recorded_at, id')
        .all(jobId) as Array<Record<string, unknown>>
    ).map((row) => ({
      contractVersion: 1 as const,
      id: row.id as string,
      jobId: row.job_id as string,
      assetId: row.asset_id as string,
      providerResultId: row.provider_result_id as string | null,
      correction: ACQUISITION_INVALIDATED,
      reason: row.reason as AcquisitionCorrectionReason,
      evidence: asJson<Record<string, unknown>>(row.evidence_json as string),
      recordedBy: row.recorded_by as string,
      recordedAt: row.recorded_at as string,
    }));
  }

  /**
   * The outputs of a job a person may actually use.
   *
   * Everything downstream of a generation — reuse as a reference, an edit, an upscale, a Studio
   * gallery — asks this rather than {@link listProviderResults}, so an invalidated acquisition is
   * quarantined in one place instead of being filtered by each caller that remembers to.
   */
  public listUsableProviderResults(jobId: string): ProviderResultView[] {
    const quarantined = new Set(
      this.getAcquisitionCorrections(jobId).map((correction) => correction.assetId),
    );
    return this.listProviderResults(jobId).filter(
      (result) => result.assetId !== null && !quarantined.has(result.assetId),
    );
  }

  public listProviderResults(jobId: string): ProviderResultView[] {
    return (
      this.db
        .prepare('SELECT * FROM provider_results WHERE job_id = ? ORDER BY output_index, id')
        .all(jobId) as Array<Record<string, unknown>>
    ).map((row) => ({
      contractVersion: 1,
      id: row.id as string,
      jobId: row.job_id as string,
      providerExecutionId: row.provider_execution_id as string,
      providerResultId: row.provider_result_id as string,
      outputIndex: row.output_index as number,
      canonicalMediaUrl: row.canonical_media_url as string | null,
      assetId: row.asset_id as string | null,
      variant: row.variant as ProviderResultView['variant'],
      sourceProviderResultId: row.source_provider_result_id as string | null,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    }));
  }

  /**
   * The proof that was actually spent to approve one request, or `null`.
   *
   * Joined through `human_presence_proof_consumptions` rather than read from
   * `human_presence_proofs` alone, because an issued proof is not evidence — a spent one is. Both
   * tables are append-only and protected by triggers, so this answer cannot be rewritten later.
   */
  public getConsumedApprovalPresenceProof(requestId: string): HumanPresenceProofView | null {
    const row = this.db
      .prepare(
        `SELECT p.* FROM human_presence_proofs p
           JOIN human_presence_proof_consumptions c ON c.proof_id = p.id
          WHERE p.purpose = 'approval_decision' AND p.subject_id = ? AND p.decision = 'approve'
          ORDER BY c.consumed_at DESC, p.id DESC LIMIT 1`,
      )
      .get(requestId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      contractVersion: 1,
      id: row.id as string,
      purpose: row.purpose as PresenceProofPurpose,
      subjectId: row.subject_id as string,
      subjectRevision: row.subject_revision as number,
      decision: row.decision as PresenceDecision,
      snapshotDigest: row.snapshot_digest as string,
      nonce: row.nonce as string,
      issuedAt: row.issued_at as string,
      expiresAt: row.expires_at as string,
      channel: row.channel as string,
    };
  }

  public hasPromotedLocator(provider: string, surface: string, targetKey: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS present FROM locator_registry
          WHERE provider = ? AND surface = ? AND target_key = ? AND is_last_known_good = 1
          LIMIT 1`,
      )
      .get(provider, surface, targetKey) as { present: number } | undefined;
    return row !== undefined;
  }

  /** How long an attempt of this execution class may run. One mechanism, two values. */
  private deadlineFor(executionClass: ExecutionClass): number {
    return isLiveExecutionClass(executionClass)
      ? this.liveDeadlineMilliseconds
      : this.deadlineMilliseconds;
  }

  /**
   * Records the outcome of a request that was actually executed.
   *
   * It takes what the adapter **observed**, not a ledger state (KI-108). The translation is
   * {@link ledgerStateForAdapterOutcome}, the one total mapping, so `failed` cannot be reached by a
   * caller writing it directly — which is how a dropped connection would otherwise become a request
   * the ledger permits resending after it may already have been billed.
   */
  public completeExternalRequest(
    claim: LeaseClaim,
    outcome: AdapterOutcome,
    resultRef: string | null,
    correlationId: string,
  ): void {
    this.transaction(() => {
      this.assertClaimUsable(claim);
      const state = ledgerStateForAdapterOutcome(outcome);
      const now = this.now();
      const key = deriveIdempotencyKey({ jobId: claim.jobId, scope: this.requestScope(claim) });
      const changed = this.db
        .prepare(
          `UPDATE request_ledger SET state = ?, result_ref = ?, revision = revision + 1,
             updated_at = ? WHERE idempotency_key = ? AND state = ?`,
        )
        .run(state, resultRef, now, key, REQUEST_IN_FLIGHT).changes;
      if (Number(changed) === 0) return;
      this.appendEvent(
        claim.jobId,
        'external_request_settled',
        null,
        null,
        correlationId,
        { idempotencyKey: key, requestState: state },
        now,
      );
      this.reconcileLiveExposure(claim.jobId);
    });
  }

  /**
   * Releases or seals the request a lost attempt was holding, using the **same** safety
   * classification that decides the attempt's own fate (D-069).
   *
   * A recovery that provably reached no further than `prepared` or `before_external` proves the
   * external call never started, so the request is released and the replacement attempt may run it.
   * Anything else seals the row as `uncertain`, which is permanent: it is the only evidence the
   * effect might exist, and no sweep may ever remove it.
   *
   * Called inside the caller's transaction, so the request's fate and the attempt's fate commit
   * together or not at all.
   */
  private settleRequestForRecovery(
    jobId: string,
    actionAttemptId: string,
    outcome: 'requeue' | 'uncertain',
    now: string,
  ): void {
    const scope = this.scopeForAttempt(actionAttemptId);
    if (scope === null) return;
    const key = deriveIdempotencyKey({ jobId, scope });
    if (outcome === 'requeue') {
      this.db
        .prepare(`DELETE FROM request_ledger WHERE idempotency_key = ? AND state = ?`)
        .run(key, REQUEST_IN_FLIGHT);
      return;
    }
    this.db
      .prepare(
        `UPDATE request_ledger SET state = ?, revision = revision + 1, updated_at = ?
           WHERE idempotency_key = ? AND state = ?`,
      )
      .run(REQUEST_UNCERTAIN, now, key, REQUEST_IN_FLIGHT);
  }

  /** Which external request within the job this claim represents. Today, the workflow node. */
  private requestScope(claim: LeaseClaim): string {
    const scope = this.scopeForAttempt(claim.actionAttemptId);
    if (scope === null) {
      throw new PersistenceError(
        'NODE_RUN_NOT_FOUND',
        'The claim has no addressable request scope',
      );
    }
    return scope;
  }

  private scopeForAttempt(actionAttemptId: string): string | null {
    const row = this.db
      .prepare(
        `SELECT n.node_id FROM action_attempts a JOIN node_runs n ON n.id = a.node_run_id
          WHERE a.id = ?`,
      )
      .get(actionAttemptId) as { node_id: string } | undefined;
    return row?.node_id ?? null;
  }

  /**
   * Records why a browser operation did not produce a result, in a form that is safe to keep.
   *
   * It goes through `appendEvent`, so the closed observability allowlist filters it: only the
   * registered fields survive and anything else is stripped rather than persisted. That matters
   * more here than anywhere else so far, because this is the first failure path whose evidence
   * comes from a page. The fields are a failure kind, an element key this adapter owns, and a
   * machine error code the surface exposed — never page text, never a screenshot, never a path,
   * and never a browser, tab, or process id, which are resource bindings rather than identity
   * (SYSTEM_ARCHITECTURE §23.2).
   *
   * That distinction is the whole purpose: `surface_changed` and `rejected` are what let someone
   * tell "the provider changed its interface" from "the provider said no" without keeping anything
   * that could carry session content.
   */
  /**
   * Records how far reference attachment has got (M06-1f §6).
   *
   * A job event rather than a progress number, because attachment happens **before** anything has
   * been submitted and the job's progress percentage means "how far through the run", which this is
   * not. Counts and a closed-vocabulary step name only: no file name, no provider text, no bytes.
   */
  public recordGenerationStep(
    claim: LeaseClaim,
    step: string,
    deadlineMilliseconds: number,
    correlationId: string,
    measurement?: {
      reconciliationReads?: number;
      reconciliationAbsorbed?: number;
      reconciliationReason?: string;
      finalBaselineAt?: string;
      createAttemptAt?: string;
      toctouGapMilliseconds?: number;
    },
  ): void {
    this.transaction(() => {
      this.assertClaimUsable(claim);
      this.appendEvent(
        claim.jobId,
        'generation_step',
        'running',
        this.requiredJob(claim.jobId).progress,
        correlationId,
        {
          step,
          stepDeadlineMilliseconds: deadlineMilliseconds,
          ...(measurement ?? {}),
        },
        this.now(),
      );
    });
  }

  public recordReferenceAttachProgress(
    claim: LeaseClaim,
    progress: {
      ordinal: number;
      of: number;
      step: string;
      deadlineMilliseconds: number;
      providerResultId?: string;
    },
    correlationId: string,
  ): void {
    this.transaction(() => {
      this.assertClaimUsable(claim);
      const row = this.requiredJob(claim.jobId);
      this.appendEvent(
        claim.jobId,
        'reference_attach_progress',
        'running',
        row.progress,
        correlationId,
        {
          referenceOrdinal: progress.ordinal,
          referenceCount: progress.of,
          step: progress.step,
          // Carried so the Studio shows elapsed against what this run will actually wait, rather
          // than against a constant restated in the browser and free to drift (M06-1g §3).
          stepDeadlineMilliseconds: progress.deadlineMilliseconds,
          ...(progress.providerResultId ? { providerResultId: progress.providerResultId } : {}),
        },
        this.now(),
      );
    });
  }

  public recordBrowserDiagnostic(
    claim: LeaseClaim,
    diagnostic: { failureKind: string; elementKey?: string; errorCode?: string },
    correlationId: string,
  ): void {
    this.transaction(() => {
      this.assertClaimUsable(claim);
      const row = this.requiredJob(claim.jobId);
      this.appendEvent(
        claim.jobId,
        'browser_operation_failed',
        'running',
        row.progress,
        correlationId,
        {
          failureKind: diagnostic.failureKind,
          ...(diagnostic.elementKey === undefined ? {} : { elementKey: diagnostic.elementKey }),
          ...(diagnostic.errorCode === undefined ? {} : { errorCode: diagnostic.errorCode }),
        },
        this.now(),
      );
    });
  }

  // ---------------------------------------------------------------- locator registry (M03E)

  /**
   * Records a candidate locator for one rung of one target.
   *
   * Deliberately unprivileged: proposing a locator is safe, and only making one live is not. A
   * later agent-assisted repair process (§23.3) is meant to be able to call this. What it is not
   * meant to be able to do is {@link promoteLocator}, and the separation between the two is the
   * entire safety property — see D-079.
   */
  public recordLocatorCandidate(input: {
    provider: string;
    surface: string;
    targetKey: string;
    rung: LocatorRung;
    value: string;
    fingerprint: string;
    version: number;
  }): void {
    this.transaction(() => {
      const now = this.now();
      this.db
        .prepare(
          `INSERT INTO locator_registry (
             id, provider, surface, target_key, rung, value, fingerprint, version,
             is_last_known_good, promoted_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
        )
        .run(
          id('locator'),
          input.provider,
          input.surface,
          input.targetKey,
          input.rung,
          input.value,
          input.fingerprint,
          input.version,
          now,
          now,
        );
    });
  }

  /**
   * The bounded, immutable input the browser side resolves against.
   *
   * This is the whole of what leaves the control plane. The browser worker never opens the
   * database and never queries the registry mid-resolution: it is handed the rungs for one target,
   * in ladder order, and hands back structured evidence. A resolution that could go back for more
   * options would not be bounded, and boundedness is what §23.2 requires.
   *
   * Only the last-known-good version is offered. Candidates awaiting promotion are visible to a
   * regression run and to nothing else, which is what stops an unverified locator from being
   * reachable by ordinary execution.
   */
  public locatorPlanFor(
    provider: string,
    surface: string,
    targetKey: string,
  ): {
    version: number;
    rungs: Array<{ rung: LocatorRung; value: string; fingerprint: string }>;
  } | null {
    const lkg = this.db
      .prepare(
        `SELECT version FROM locator_registry
          WHERE provider = ? AND surface = ? AND target_key = ? AND is_last_known_good = 1`,
      )
      .get(provider, surface, targetKey) as { version: number } | undefined;
    if (!lkg) return null;
    const rows = this.db
      .prepare(
        `SELECT rung, value, fingerprint FROM locator_registry
          WHERE provider = ? AND surface = ? AND target_key = ? AND version = ?`,
      )
      .all(provider, surface, targetKey, lkg.version) as Array<{
      rung: LocatorRung;
      value: string;
      fingerprint: string;
    }>;
    // Ordered by the ladder rather than by insertion, so the plan cannot depend on what order rows
    // happened to be written in.
    const ordered = (LOCATOR_RUNGS as readonly LocatorRung[])
      .map((rung) => rows.find((row) => row.rung === rung))
      .filter((row): row is { rung: LocatorRung; value: string; fingerprint: string } =>
        Boolean(row),
      );
    return { version: lkg.version, rungs: ordered };
  }

  /**
   * Records what a fixture regression observed, and derives the verdict from it.
   *
   * The caller reports which element the resolution selected, or `null` for a refusal. It does not
   * report whether that was right: {@link judgeRegressionRun} decides, by comparing against the
   * target the fixture declares. A caller-supplied pass would be the caller marking its own
   * homework, which is precisely the shape a future repair process must not be able to use.
   */
  public recordLocatorRegression(input: {
    provider: string;
    surface: string;
    targetKey: string;
    candidateVersion: number;
    fixtureKey: string;
    controlKind: string;
    intendedElementKey: string;
    selectedElementKey: string | null;
  }): string {
    const outcome = judgeRegressionRun({
      controlKind: input.controlKind,
      intendedElementKey: input.intendedElementKey,
      selectedElementKey: input.selectedElementKey,
    });
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO locator_regression_runs (
             id, provider, surface, target_key, candidate_version, fixture_key, control_kind,
             outcome, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id('locrun'),
          input.provider,
          input.surface,
          input.targetKey,
          input.candidateVersion,
          input.fixtureKey,
          input.controlKind,
          outcome,
          this.now(),
        );
    });
    return outcome;
  }

  /**
   * Makes a candidate version the last-known-good, and only if the evidence exists.
   *
   * Both controls are required, bound to this exact version: a positive run proving it selects the
   * intended target, and a negative run proving it refuses a plausible wrong one. The negative is
   * the half that matters — a locator loose enough to match anything passes every positive control
   * ever written — and requiring it is what makes this structure safe to point an agent at later.
   *
   * The swap happens in one transaction, and the partial unique index makes a two-last-known-good
   * state impossible even if this code were wrong.
   */
  public promoteLocator(input: {
    provider: string;
    surface: string;
    targetKey: string;
    version: number;
    correlationId: string;
  }): void {
    this.transaction(() => {
      const evidence = this.db
        .prepare(
          `SELECT control_kind, outcome FROM locator_regression_runs
            WHERE provider = ? AND surface = ? AND target_key = ? AND candidate_version = ?`,
        )
        .all(input.provider, input.surface, input.targetKey, input.version) as Array<{
        control_kind: string;
        outcome: string;
      }>;
      const passedPositive = evidence.some(
        (row) =>
          row.control_kind === LOCATOR_CONTROL_POSITIVE &&
          row.outcome === LOCATOR_REGRESSION_SELECTED_INTENDED,
      );
      const passedNegative = evidence.some(
        (row) =>
          row.control_kind === LOCATOR_CONTROL_NEGATIVE &&
          row.outcome === LOCATOR_REGRESSION_REJECTED_WRONG,
      );
      if (!passedPositive || !passedNegative) {
        throw new PersistenceConflictError(
          LOCATOR_PROMOTION_UNVERIFIED,
          'A locator version becomes last-known-good only after passing both fixture controls',
        );
      }
      const candidate = this.db
        .prepare(
          `SELECT 1 FROM locator_registry
            WHERE provider = ? AND surface = ? AND target_key = ? AND version = ? LIMIT 1`,
        )
        .get(input.provider, input.surface, input.targetKey, input.version);
      if (!candidate) {
        throw new PersistenceConflictError(
          LOCATOR_PROMOTION_UNVERIFIED,
          'There is no such locator version to promote',
        );
      }
      const now = this.now();
      // Cleared before it is set, in this same transaction, so the two-row state the partial unique
      // index forbids never even momentarily exists.
      this.db
        .prepare(
          `UPDATE locator_registry SET is_last_known_good = 0, updated_at = ?
            WHERE provider = ? AND surface = ? AND target_key = ? AND is_last_known_good = 1`,
        )
        .run(now, input.provider, input.surface, input.targetKey);
      this.db
        .prepare(
          `UPDATE locator_registry SET is_last_known_good = 1, promoted_at = ?, updated_at = ?
            WHERE provider = ? AND surface = ? AND target_key = ? AND version = ? AND rung = 'exact'`,
        )
        .run(now, now, input.provider, input.surface, input.targetKey, input.version);
      this.audit(
        input.correlationId,
        'mcp_or_local',
        'locator_promoted',
        input.targetKey,
        { locatorVersion: input.version },
        now,
      );
    });
  }

  /**
   * Records that the ladder went below its first rung, or stopped without resolving.
   *
   * A fallback that works silently is a system degrading where nobody is looking. These rows make
   * interface drift visible while it is still cheap to act on, rather than at the moment the last
   * rung breaks too.
   */
  public recordLocatorResolutionEvent(input: {
    jobId: string | null;
    provider: string;
    surface: string;
    targetKey: string;
    rung: string;
    eventKind: 'fallback_used' | 'resolution_stopped';
    reason?: string;
    confidence?: number;
    locatorVersion: number;
  }): void {
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO locator_resolution_events (
             id, job_id, provider, surface, target_key, rung, event_kind, reason,
             confidence_per_mille, locator_version, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id('locevent'),
          input.jobId,
          input.provider,
          input.surface,
          input.targetKey,
          input.rung,
          input.eventKind,
          input.reason ?? '',
          Math.round((input.confidence ?? 0) * 1000),
          input.locatorVersion,
          this.now(),
        );
    });
  }

  /** Test-only introspection of the locator registry and its evidence. */
  /**
   * The next candidate version for one interaction target.
   *
   * Versions are per target and monotonic (migration `011`), so a repair or readiness pass run
   * twice produces two candidates rather than colliding with itself — and the second is judged on
   * its own evidence, exactly as a revision after a provider redesign would be. Allocating a
   * version is deliberately unprivileged: proposing is safe, and only promoting is not (D-079).
   */
  /**
   * The rungs of one **candidate** version, in ladder order.
   *
   * Distinct from {@link locatorPlanFor}, which returns only the last-known-good version and returns
   * `null` when nothing is trusted. That distinction is the whole point: execution may only use a
   * promoted plan, while a readiness or repair pass must be able to try a candidate against a real
   * surface in order to produce the evidence promotion needs. Reading a candidate is unprivileged;
   * making one live is not (D-079).
   */
  public locatorCandidateRungs(
    provider: string,
    surface: string,
    targetKey: string,
    version: number,
  ): Array<{ rung: LocatorRung; value: string; fingerprint: string }> {
    const rows = this.db
      .prepare(
        `SELECT rung, value, fingerprint FROM locator_registry
          WHERE provider = ? AND surface = ? AND target_key = ? AND version = ?`,
      )
      .all(provider, surface, targetKey, version) as Array<Record<string, unknown>>;
    const byRung = new Map(rows.map((row) => [String(row.rung), row]));
    // Ordered by `LOCATOR_RUNGS` rather than by the query, so the ladder is always tried
    // strongest-first regardless of the order rows happen to come back in.
    return LOCATOR_RUNGS.flatMap((rung) => {
      const row = byRung.get(rung);
      return row ? [{ rung, value: String(row.value), fingerprint: String(row.fingerprint) }] : [];
    });
  }

  public nextLocatorVersion(provider: string, surface: string, targetKey: string): number {
    const row = this.db
      .prepare(
        `SELECT MAX(version) AS highest FROM locator_registry
          WHERE provider = ? AND surface = ? AND target_key = ?`,
      )
      .get(provider, surface, targetKey) as { highest: number | null } | undefined;
    return (row?.highest ?? 0) + 1;
  }

  public locatorRegistryForTesting(
    provider: string,
    surface: string,
    targetKey: string,
  ): Array<{ rung: string; version: number; isLastKnownGood: boolean; promotedAt: string | null }> {
    return (
      this.db
        .prepare(
          `SELECT rung, version, is_last_known_good, promoted_at FROM locator_registry
            WHERE provider = ? AND surface = ? AND target_key = ?
            ORDER BY version, rung`,
        )
        .all(provider, surface, targetKey) as Array<Record<string, unknown>>
    ).map((row) => ({
      rung: String(row.rung),
      version: Number(row.version),
      isLastKnownGood: Number(row.is_last_known_good) === 1,
      promotedAt: typeof row.promoted_at === 'string' ? row.promoted_at : null,
    }));
  }

  public locatorResolutionEventsForTesting(targetKey: string): Array<{
    rung: string;
    eventKind: string;
    reason: string;
    confidence: number;
    locatorVersion: number;
  }> {
    return (
      this.db
        .prepare(
          `SELECT rung, event_kind, reason, confidence_per_mille, locator_version
             FROM locator_resolution_events WHERE target_key = ? ORDER BY created_at, rowid`,
        )
        .all(targetKey) as Array<Record<string, unknown>>
    ).map((row) => ({
      rung: String(row.rung),
      eventKind: String(row.event_kind),
      reason: String(row.reason),
      confidence: Number(row.confidence_per_mille) / 1000,
      locatorVersion: Number(row.locator_version),
    }));
  }

  /** Test-only introspection of the durable ledger. */
  /**
   * Attempts to change a job's execution class by raw SQL, so a test can prove the database refuses.
   *
   * This is the only way the attempt can be made at all: there is no application method, no
   * transport operation, and no MCP tool that writes this column after creation. That is precisely
   * why the probe exists — an invariant whose violation is unreachable through the product still
   * has to be shown to be enforced, or the enforcement is only a claim (D-087).
   */
  public forceExecutionClassForTesting(jobId: string, executionClass: string): void {
    this.db.prepare('UPDATE jobs SET execution_class = ? WHERE id = ?').run(executionClass, jobId);
  }

  /**
   * Moves an approval request to `approved` **without** consuming a presence proof.
   *
   * `HumanDecisionApplication` cannot produce this state and neither can `decideApprovalRequest`,
   * which burns a proof in the same transaction. It is written here by raw SQL so the live gate's
   * `LIVE_PRESENCE_PROOF_REQUIRED` refusal has something to refuse — a negative control for a state
   * the product makes unreachable and the gate must still fail closed against.
   */
  public approveWithoutPresenceForTesting(requestId: string, expectedRevision: number): void {
    const now = this.now();
    this.db
      .prepare(
        `UPDATE approval_requests SET state = 'approved', decided_at = ?, decided_by = 'test',
           revision = ?, updated_at = ? WHERE id = ? AND revision = ?`,
      )
      .run(now, expectedRevision + 1, now, requestId, expectedRevision);
  }

  /** Attempts to repoint a live job's bound approval, so a test can prove the row is append-only. */
  public rebindLiveApprovalForTesting(jobId: string, approvalRequestId: string): void {
    this.db
      .prepare('UPDATE live_job_authorizations SET approval_request_id = ? WHERE job_id = ?')
      .run(approvalRequestId, jobId);
  }

  /**
   * Attempts to write an authorization epoch no release opened.
   *
   * Unreachable through the product: `enqueue` reads the epoch from durable releases and no caller
   * can supply one. The probe exists for the same reason `forceExecutionClassForTesting` does — an
   * invariant whose violation is unreachable still has to be shown to be enforced, or the
   * enforcement is only a claim (D-107).
   */
  public forgeAuthorizationEpochForTesting(jobId: string, epoch: number): void {
    const row = this.db
      .prepare('SELECT * FROM live_job_authorizations WHERE job_id = ?')
      .get(jobId) as Record<string, unknown> | undefined;
    if (!row) throw new Error('LIVE_AUTHORIZATION_NOT_FOUND');
    this.db
      .prepare(
        `INSERT INTO live_job_authorizations (
           job_id, script_id, script_revision, profile_id, profile_revision,
           reference_fingerprint, scene_count, burn_subtitles, preflight_report_id,
           approval_request_id, approval_revision, approval_snapshot_digest,
           presence_proof_id, created_at, authorization_epoch
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `${jobId}_forged`,
        row.script_id as string,
        row.script_revision as number,
        row.profile_id as string,
        row.profile_revision as number,
        row.reference_fingerprint as string,
        row.scene_count as number,
        row.burn_subtitles as number,
        row.preflight_report_id as string,
        row.approval_request_id as string,
        row.approval_revision as number,
        row.approval_snapshot_digest as string,
        row.presence_proof_id as string,
        this.now(),
        epoch,
      );
  }

  /**
   * Attempts to write a release row directly, bypassing the evidence rule in the application path.
   *
   * The database is the second layer over that rule, and this probe is how it is shown to be one.
   */
  public forgeAuthorizationReleaseForTesting(jobId: string): void {
    const row = this.db
      .prepare('SELECT * FROM live_job_authorizations WHERE job_id = ?')
      .get(jobId) as Record<string, unknown> | undefined;
    if (!row) throw new Error('LIVE_AUTHORIZATION_NOT_FOUND');
    this.db
      .prepare(
        `INSERT INTO live_authorization_releases (
           id, released_job_id, approval_request_id, presence_proof_id, release_epoch,
           evidence_json, released_by, released_at
         ) VALUES (?, ?, ?, ?, 1, '{}', 'test', ?)`,
      )
      .run(
        id('release'),
        jobId,
        row.approval_request_id as string,
        row.presence_proof_id as string,
        this.now(),
      );
  }

  /** Attempts to delete a spend reservation, so a test can prove the ceiling cannot be lifted. */
  public deleteReservationForTesting(jobId: string): void {
    this.db.prepare('DELETE FROM live_generation_reservations WHERE job_id = ?').run(jobId);
  }

  /**
   * Returns a job and its attempt to a claimable state, standing in for a recovery.
   *
   * Deliberately clears the lease and the terminal state and nothing else: the ledger row and the
   * spend reservation stay exactly where they are, so a test can isolate which of the two mechanisms
   * refuses a second submission rather than watching them both fire at once.
   */
  public requeueForTesting(jobId: string): void {
    const now = this.now();
    this.db.prepare('DELETE FROM worker_leases WHERE job_id = ?').run(jobId);
    this.db
      .prepare(
        `UPDATE jobs SET state = 'queued', version = version + 1, safe_error_json = NULL,
           updated_at = ? WHERE id = ?`,
      )
      .run(now, jobId);
    const active = this.db
      .prepare(
        `SELECT a.id AS attempt_id, r.id AS run_id, n.id AS node_run_id
           FROM runs r JOIN node_runs n ON n.run_id = r.id
           JOIN action_attempts a ON a.node_run_id = n.id
          WHERE r.job_id = ? ORDER BY r.attempt_number DESC, a.attempt_number DESC LIMIT 1`,
      )
      .get(jobId) as { attempt_id: string; run_id: string; node_run_id: string } | undefined;
    if (!active) return;
    this.db
      .prepare(
        `UPDATE action_attempts SET state = 'queued', finished_at = NULL, deadline_at = NULL,
           fence_state = ?, fenced_at = NULL WHERE id = ?`,
      )
      .run(ATTEMPT_FENCE_OPEN, active.attempt_id);
    this.db
      .prepare(`UPDATE runs SET state = 'queued', finished_at = NULL WHERE id = ?`)
      .run(active.run_id);
    this.db
      .prepare(`UPDATE node_runs SET state = 'queued', finished_at = NULL WHERE id = ?`)
      .run(active.node_run_id);
  }

  /**
   * Removes a job's ledger rows, standing in for the release a provably safe recovery performs.
   *
   * It exists so the spend cap can be tested **alone**: with the ledger out of the way, a second
   * submission has nothing but the reservation stopping it, so a passing test proves the cap rather
   * than proving the ledger for a second time.
   */
  public releaseLedgerForTesting(jobId: string): void {
    this.db.prepare('DELETE FROM request_ledger WHERE job_id = ?').run(jobId);
  }

  /**
   * Every text value in every table, with the table and column it came from.
   *
   * The instrument behind the credential scan (M04A AC 8). It is a whole-database sweep rather than
   * a list of tables anybody remembered to check, because the failure mode being guarded against is
   * a value reaching a place nobody thought about — and a scan that only looked where the author
   * expected trouble would miss exactly that.
   */
  public dumpAllRowsForTesting(): Array<{ table: string; column: string; text: string }> {
    const tables = (
      this.db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    const entries: Array<{ table: string; column: string; text: string }> = [];
    for (const table of tables) {
      if (table.startsWith('sqlite_')) continue;
      for (const row of this.db.prepare(`SELECT * FROM "${table}"`).all() as Array<
        Record<string, unknown>
      >) {
        for (const [column, value] of Object.entries(row)) {
          // Column names as well as values: a leak can be a key just as easily as a payload. Every
          // column in this schema is a scalar, so JSON serialization is faithful and total.
          entries.push({ table, column, text: `${column}=${JSON.stringify(value) ?? 'null'}` });
        }
      }
    }
    return entries;
  }

  public requestLedgerForTesting(jobId: string): Array<{
    idempotencyKey: string;
    scope: string;
    requestDigest: string;
    state: RequestLedgerState;
    resultRef: string | null;
    revision: number;
  }> {
    return (
      this.db
        .prepare('SELECT * FROM request_ledger WHERE job_id = ? ORDER BY created_at, rowid')
        .all(jobId) as Array<Record<string, unknown>>
    ).map((row) => ({
      idempotencyKey: String(row.idempotency_key),
      scope: String(row.scope),
      requestDigest: String(row.request_digest),
      state: row.state as RequestLedgerState,
      resultRef: typeof row.result_ref === 'string' ? row.result_ref : null,
      revision: Number(row.revision),
    }));
  }

  public recoverExpired(correlationId: string): number {
    return this.transaction(() => {
      const now = this.now();
      const rows = this.db
        .prepare(
          `SELECT j.id FROM jobs j JOIN worker_leases l ON l.job_id = j.id WHERE j.state = 'running' AND l.expires_at <= ?`,
        )
        .all(now) as Array<{ id: string }>;
      for (const item of rows) {
        const job = this.requiredJob(item.id);
        const attempt = this.currentAttempt(item.id, 'running');
        assertJobTransition(job.state, 'interrupted');
        const interruptedError: SafeError = {
          code: 'WORKER_LEASE_EXPIRED',
          category: 'lease',
          message: 'Worker lease expired before completion',
          retryable: true,
        };
        this.closeExecutionAttempt(attempt, 'interrupted', interruptedError, now);
        this.db
          .prepare(
            `UPDATE jobs SET state = 'interrupted', safe_error_json = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          )
          .run(JSON.stringify(interruptedError), now, item.id);
        this.appendEvent(
          item.id,
          'worker_lease_expired',
          'interrupted',
          job.progress,
          correlationId,
          { attemptNumber: attempt.attemptNumber, runId: attempt.runId },
          now,
        );
        // The same safety classification the deadline sweep uses, deliberately shared rather than
        // restated. A lease expiring and a deadline expiring are different triggers, but they ask
        // the same question of the same evidence — could an external side effect already have
        // happened? Keeping a second phase list here is what let the two disagree about `progress`,
        // so that in production, where the lease is far shorter than the deadline, a worker hung
        // after touching outside was quietly requeued (KI-103).
        const leaseOutcome = classifyDeadlineExpiry(
          this.lastCheckpointPhase(attempt.actionAttemptId),
        );
        this.settleRequestForRecovery(item.id, attempt.actionAttemptId, leaseOutcome, now);
        if (leaseOutcome === 'requeue') {
          if (attempt.attemptNumber >= MAX_TOTAL_ATTEMPTS) {
            const exhausted: SafeError = {
              code: 'RECOVERY_ATTEMPTS_EXHAUSTED',
              category: 'worker',
              message: 'Safe crash recovery attempts exhausted',
              retryable: false,
            };
            assertJobTransition('interrupted', 'failed');
            this.db
              .prepare(
                `UPDATE jobs SET state = 'failed', safe_error_json = ?, version = version + 1, updated_at = ? WHERE id = ?`,
              )
              .run(JSON.stringify(exhausted), now, item.id);
            this.appendEvent(
              item.id,
              'recovery_attempts_exhausted',
              'failed',
              job.progress,
              correlationId,
              {
                error: exhausted,
                lastRunId: attempt.runId,
                maximumTotalAttempts: MAX_TOTAL_ATTEMPTS,
              },
              now,
            );
          } else {
            const next = this.createNextAttempt(attempt, now);
            assertJobTransition('interrupted', 'queued');
            this.db
              .prepare(
                `UPDATE jobs SET state = 'queued', progress = 0, safe_error_json = NULL, version = version + 1, updated_at = ? WHERE id = ?`,
              )
              .run(now, item.id);
            this.appendEvent(
              item.id,
              'recovery_attempt_created',
              'queued',
              0,
              correlationId,
              {
                reason: 'safe_checkpoint',
                retryRunId: next.runId,
                retryOfRunId: attempt.runId,
                attemptNumber: next.attemptNumber,
              },
              now,
            );
          }
        } else {
          assertJobTransition('interrupted', 'uncertain');
          const uncertain: SafeError = {
            code: 'RECOVERY_CHECKPOINT_AMBIGUOUS',
            category: 'uncertain_side_effect',
            message: 'Recovery checkpoint cannot prove that retry is safe',
            retryable: false,
          };
          this.closeExecutionAttempt(attempt, 'uncertain', uncertain, now);
          this.db
            .prepare(
              `UPDATE jobs SET state = 'uncertain', safe_error_json = ?, version = version + 1, updated_at = ? WHERE id = ?`,
            )
            .run(JSON.stringify(uncertain), now, item.id);
          this.appendEvent(
            item.id,
            'job_uncertain',
            'uncertain',
            job.progress,
            correlationId,
            { reason: 'ambiguous_checkpoint', error: uncertain, runId: attempt.runId },
            now,
          );
        }
        this.db
          .prepare('UPDATE worker_leases SET expires_at = ? WHERE job_id = ?')
          .run(now, item.id);
        if (leaseOutcome === 'uncertain' && this.isProductionLiveJob(item.id))
          this.reconcileLiveExposure(item.id);
      }
      return rows.length;
    });
  }

  /**
   * Applies the migration sources to this database, and refuses when it cannot prove they match.
   *
   * ## What went wrong, and why the version and the name were not enough
   *
   * The Product Owner's database is the only one that has been migrated incrementally across this
   * project's whole life. On 2026-09-10 it stopped opening: migration `023` carries the first
   * `ALTER TABLE … RENAME` in the project's history, SQLite re-parses **every** trigger in the
   * schema during a rename, and that validated — for the first time ever — a trigger created by
   * `016` whose `WHEN` clause names a column his `media_operations` does not have. A `NEW.` reference
   * inside a `WHEN` clause is not checked at `CREATE TRIGGER` time; nothing had ever inserted into
   * `media_operations`, so nothing had ever fired it either.
   *
   * His table differed because `015` and `018` were edited after his database had already applied
   * them. This runner recorded only a version and a name, so an edited migration was never
   * re-applied and never reported, and the two schemas diverged silently for months.
   *
   * ## The three things this method now does about it
   *
   * 1. **Records and verifies a content hash.** An applied migration whose file no longer hashes to
   *    what was recorded is a refusal that names it. A migration with **no** recorded hash is
   *    treated as *unknown*, never as a match, and is never backfilled from today's file — writing
   *    today's hash against a row applied from a different file would record a lie about what
   *    happened.
   * 2. **Reconciles the schema when it cannot prove a match.** Unknown hashes mean the sources
   *    cannot vouch for the shape, so the shape itself is compared against a reference database
   *    built from those same sources, and any difference is repaired or refused by name.
   * 3. **Probes the rename before trusting it.** A pre-flight rename on a scratch table forces the
   *    same full schema re-parse where failing costs nothing, so a latently invalid trigger is named
   *    in a sentence instead of surfacing as a mid-migration rollback.
   */
  private migrate(): void {
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)',
    );
    // Added here rather than by a migration file because `schema_migrations` is the runner's own
    // table: it has to exist, in its current shape, before any migration can be read.
    const migrationColumns = (
      this.db.prepare('SELECT name FROM pragma_table_info(?)').all('schema_migrations') as Array<{
        name: string;
      }>
    ).map((column) => column.name);
    if (!migrationColumns.includes('content_sha256')) {
      this.db.exec('ALTER TABLE schema_migrations ADD COLUMN content_sha256 TEXT');
    }
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS schema_reconciliations (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         reconciled_at TEXT NOT NULL,
         object_type TEXT NOT NULL,
         object_name TEXT NOT NULL,
         action TEXT NOT NULL,
         rows_carried INTEGER NOT NULL
       )`,
    );
    const migrations = this.discoverMigrations();
    const applied = this.db
      .prepare('SELECT version, name, content_sha256 FROM schema_migrations ORDER BY version')
      .all() as Array<{ version: number; name: string; content_sha256: string | null }>;
    const byVersion = new Map(migrations.map((migration) => [migration.version, migration]));
    const changed: string[] = [];
    const unknown: string[] = [];
    for (let index = 0; index < applied.length; index += 1) {
      const row = applied[index];
      if (!row) throw new PersistenceError('MIGRATION_STATE_INVALID', 'Migration state is invalid');
      if (row.version !== index + 1) {
        throw new PersistenceError(
          'MIGRATION_STATE_INVALID',
          'Applied migration versions are gapped',
        );
      }
      const source = byVersion.get(row.version);
      if (!source) {
        throw new PersistenceError(
          'MIGRATION_SOURCE_MISSING',
          'An applied migration is absent from the migration source',
        );
      }
      if (source.name !== row.name) {
        throw new PersistenceError(
          'MIGRATION_STATE_CONFLICT',
          'An applied migration conflicts with its migration source',
        );
      }
      if (row.content_sha256 === null) unknown.push(row.name);
      else if (row.content_sha256 !== migrationContentHash(source.path)) changed.push(row.name);
    }
    if (changed.length > 0) {
      // Named, because "a migration changed" is not something a person can act on and "018 changed"
      // is. Not repaired automatically either: an edit to an applied migration may have changed a
      // backfill as well as a shape, and only a person can say which.
      throw new PersistenceError(
        MIGRATION_CONTENT_CHANGED,
        `These applied migrations no longer match their source files: ${changed.join(', ')}. ` +
          'The database was migrated from a different revision of them. Restore the files, or ' +
          'reconcile the database deliberately; Echoo will not guess which is correct.' +
          (unknown.length > 0
            ? ` The content applied for ${unknown.join(', ')} is unknown and was not assumed to match.`
            : ''),
      );
    }
    // Unknown is not a match. When the sources cannot vouch for the shape, the shape is compared.
    if (unknown.length > 0) this.reconcileSchema(applied.length);
    const appliedVersions = new Set(applied.map((row) => row.version));
    const pending = migrations.filter((migration) => !appliedVersions.has(migration.version));
    if (pending.length > 0) this.assertSchemaReparsable();
    for (const migration of pending) {
      const sql = readFileSync(migration.path, 'utf8');
      this.transaction(() => {
        this.db.exec(sql);
        this.db
          .prepare(
            'INSERT INTO schema_migrations (version, name, applied_at, content_sha256) VALUES (?, ?, ?, ?)',
          )
          .run(migration.version, migration.name, this.now(), migrationContentHash(migration.path));
      });
    }
  }

  /**
   * Forces SQLite to re-parse the whole schema, where failing is free.
   *
   * A rename is the operation that triggers the re-parse, so the probe is a rename — of a scratch
   * table created and discarded inside a savepoint, touching nothing. If a trigger anywhere in the
   * schema references a column that does not exist, this is where it is discovered, with the
   * trigger's own name in the message, instead of half way through a migration that then rolls back
   * and reports nothing useful.
   */
  private assertSchemaReparsable(): void {
    this.db.exec('SAVEPOINT echoo_schema_probe');
    try {
      this.db.exec('CREATE TABLE echoo_schema_probe (id INTEGER PRIMARY KEY)');
      this.db.exec('ALTER TABLE echoo_schema_probe RENAME TO echoo_schema_probe_renamed');
    } catch (error) {
      this.db.exec('ROLLBACK TO echoo_schema_probe');
      this.db.exec('RELEASE echoo_schema_probe');
      throw new PersistenceError(
        SCHEMA_NOT_REPARSABLE,
        'This database holds a schema object SQLite cannot re-parse, so no migration that renames ' +
          `a table can run against it. SQLite reported: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.db.exec('ROLLBACK TO echoo_schema_probe');
    this.db.exec('RELEASE echoo_schema_probe');
  }

  /**
   * Brings a database whose applied content is unknown to the shape its migration sources produce.
   *
   * ## Why this is code and not a migration
   *
   * A `.sql` migration cannot branch on whether a column exists, and a migration numbered after
   * `023` can never run *before* it — which is the only ordering in which it could unblock `023`'s
   * rename. So the repair is a step inside the runner, ahead of pending migrations.
   *
   * It runs automatically rather than as a command the operator must discover, because the failure
   * being fixed is precisely that the machine knew something and said nothing: a person whose Studio
   * will not open cannot be expected to first find out that a repair exists.
   *
   * ## What it compares against
   *
   * A reference database built in memory from the same migration files, applied to the same version
   * this database has reached. There is deliberately no hand-written canonical schema: a second copy
   * of the truth is a second copy to drift. Every difference is repaired from the reference's own
   * `sqlite_master` text.
   *
   * ## What it refuses to do
   *
   * Rebuild a table that holds rows the canonical shape cannot accept. Rows are carried across every
   * column the two shapes share; when the canonical shape adds a `NOT NULL` column with no default
   * that the live table cannot supply, and the live table is not empty, the repair stops and names
   * the table and the columns. `media_operations` is exactly that case, and it is empty in practice
   * — but "expected to be empty" is not "verified empty", and the repair must not be the thing that
   * makes the assumption true.
   *
   * A correct database differs in nothing, so this is a no-op that writes no row.
   */
  private reconcileSchema(highestAppliedVersion: number): void {
    const reference = this.referenceSchema(highestAppliedVersion);
    if (reference === null) return;
    const live = this.schemaObjects(this.db);
    const differences = schemaDifferences(live, this.schemaObjects(reference));
    if (differences.length === 0) {
      reference.close();
      return;
    }
    const now = this.now();
    this.transaction(() => {
      // Allowed inside a transaction, unlike `foreign_keys`, and it is what makes dropping and
      // recreating a referenced table possible without tearing down every child first. Constraints
      // are still enforced at commit, so nothing is relaxed — only deferred.
      this.db.exec('PRAGMA defer_foreign_keys = ON');
      const record = this.db.prepare(
        `INSERT INTO schema_reconciliations
           (reconciled_at, object_type, object_name, action, rows_carried)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const difference of differences) {
        if (difference.kind === 'table') {
          const carried = this.rebuildTable(difference.name, difference.referenceSql, reference);
          record.run(now, 'table', difference.name, 'rebuilt', carried);
          continue;
        }
        if (difference.referenceSql === null) {
          this.db.exec(
            `DROP ${difference.kind === 'index' ? 'INDEX' : 'TRIGGER'} IF EXISTS "${difference.name}"`,
          );
          record.run(now, difference.kind, difference.name, 'dropped', 0);
          continue;
        }
        this.db.exec(
          `DROP ${difference.kind === 'index' ? 'INDEX' : 'TRIGGER'} IF EXISTS "${difference.name}"`,
        );
        this.db.exec(difference.referenceSql);
        record.run(now, difference.kind, difference.name, 'recreated', 0);
      }
    });
    reference.close();
  }

  /**
   * Rebuilds one table to the reference shape, carrying every row it can and refusing when it
   * cannot carry them all.
   *
   * No `ALTER TABLE … RENAME` anywhere in here, deliberately: a rename re-parses the schema, and
   * this method exists precisely because the schema may not survive one yet.
   */
  private rebuildTable(name: string, referenceSql: string | null, reference: DatabaseSync): number {
    if (referenceSql === null) {
      // Present here, absent from the sources. Nothing in this project has ever produced such a
      // table, so it is reported rather than dropped: dropping an unrecognised table is exactly the
      // kind of confident guess that loses data.
      throw new PersistenceError(
        SCHEMA_REPAIR_REFUSED,
        `This database holds a table "${name}" that no migration creates. Echoo will not remove it.`,
      );
    }
    const liveColumns = new Set(
      (
        this.db.prepare('SELECT name FROM pragma_table_info(?)').all(name) as Array<{
          name: string;
        }>
      ).map((column) => column.name),
    );
    const referenceColumns = reference
      .prepare(
        'SELECT name, [notnull] AS required, dflt_value AS fallback FROM pragma_table_info(?)',
      )
      .all(name) as Array<{ name: string; required: number; fallback: string | null }>;
    const carryable = referenceColumns
      .map((column) => column.name)
      .filter((column) => liveColumns.has(column));
    const rows = (
      this.db.prepare(`SELECT COUNT(*) AS total FROM "${name}"`).get() as { total: number }
    ).total;
    const unsatisfiable = referenceColumns.filter(
      (column) =>
        column.required === 1 && column.fallback === null && !liveColumns.has(column.name),
    );
    if (rows > 0 && unsatisfiable.length > 0) {
      throw new PersistenceError(
        SCHEMA_REPAIR_REFUSED,
        `Table "${name}" holds ${String(rows)} row(s) and its corrected shape requires ` +
          `${unsatisfiable.map((column) => column.name).join(', ')}, which this database cannot ` +
          'supply. Echoo will not rebuild it and will not invent those values.',
      );
    }
    const scratch = `echoo_reconcile_${name}`;
    this.db.exec(`DROP TABLE IF EXISTS "${scratch}"`);
    if (carryable.length > 0) {
      const columnList = carryable.map((column) => `"${column}"`).join(', ');
      this.db.exec(`CREATE TABLE "${scratch}" AS SELECT ${columnList} FROM "${name}"`);
    }
    this.db.exec(`DROP TABLE "${name}"`);
    this.db.exec(referenceSql);
    if (carryable.length > 0) {
      const columnList = carryable.map((column) => `"${column}"`).join(', ');
      this.db.exec(`INSERT INTO "${name}" (${columnList}) SELECT ${columnList} FROM "${scratch}"`);
      this.db.exec(`DROP TABLE "${scratch}"`);
    }
    // Dropping the table dropped its indexes and triggers with it, so the reference's own are
    // recreated here rather than being left to the object-level pass, which has already been
    // computed against a schema that no longer exists.
    for (const object of this.schemaObjects(reference)) {
      if (object.tableName !== name || object.type === 'table' || object.sql === null) continue;
      this.db.exec(object.sql);
    }
    return carryable.length > 0 ? rows : 0;
  }

  /** Every user object in one database, keyed for comparison. SQLite's own internals are excluded. */
  private schemaObjects(database: DatabaseSync): SchemaObject[] {
    return (
      database
        .prepare(
          "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as Array<{ type: string; name: string; tbl_name: string; sql: string | null }>
    )
      .filter((row) => row.name !== 'schema_migrations' && row.name !== 'schema_reconciliations')
      .map((row) => ({
        type: row.type as SchemaObject['type'],
        name: row.name,
        tableName: row.tbl_name,
        sql: row.sql,
      }));
  }

  /**
   * A throwaway database holding exactly what the migration sources produce at this version.
   *
   * Returns `null` when the sources cannot reach that version at all, which leaves the caller with
   * nothing to compare against and nothing to claim.
   */
  private referenceSchema(highestAppliedVersion: number): DatabaseSync | null {
    const migrations = this.discoverMigrations().filter(
      (migration) => migration.version <= highestAppliedVersion,
    );
    if (migrations.length !== highestAppliedVersion) return null;
    const reference = new DatabaseSync(':memory:');
    for (const migration of migrations) reference.exec(readFileSync(migration.path, 'utf8'));
    return reference;
  }

  private discoverMigrations(): MigrationFile[] {
    const sourceDirectory = path.resolve(__dirname, '..', 'migrations');
    const buildDirectory = path.resolve(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      'packages',
      'persistence',
      'migrations',
    );
    const directory = this.options.migrationsDirectory
      ? path.resolve(this.options.migrationsDirectory)
      : existsSync(sourceDirectory)
        ? sourceDirectory
        : buildDirectory;
    if (!existsSync(directory)) {
      throw new PersistenceError('MIGRATION_SOURCE_MISSING', 'Migration source is unavailable');
    }
    const migrations: MigrationFile[] = [];
    const versions = new Set<number>();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.sql')) continue;
      const match = /^(\d+)_([a-z0-9][a-z0-9_-]*)\.sql$/u.exec(entry.name);
      if (!match) {
        throw new PersistenceError('MIGRATION_NAME_INVALID', 'Migration filename is malformed');
      }
      const versionText = match[1];
      if (!versionText) {
        throw new PersistenceError('MIGRATION_VERSION_INVALID', 'Migration version is invalid');
      }
      const version = Number(versionText);
      if (!Number.isSafeInteger(version) || version < 1 || versionText.length < 3) {
        throw new PersistenceError('MIGRATION_VERSION_INVALID', 'Migration version is invalid');
      }
      if (versions.has(version)) {
        throw new PersistenceError(
          'MIGRATION_VERSION_DUPLICATE',
          'Migration version is duplicated',
        );
      }
      versions.add(version);
      migrations.push({
        version,
        name: entry.name.slice(0, -'.sql'.length),
        path: path.join(directory, entry.name),
      });
    }
    migrations.sort((left, right) => left.version - right.version);
    for (let index = 0; index < migrations.length; index += 1) {
      const migration = migrations[index];
      if (migration?.version !== index + 1) {
        throw new PersistenceError(
          'MIGRATION_VERSION_GAP',
          'Migration versions must be contiguous',
        );
      }
    }
    return migrations;
  }

  private insertProjectStorage(projectId: string, now: string): void {
    // Historical migration fixtures intentionally open a store with only a prefix of the migration
    // directory, seed a project, close it, then reopen against the full runner. Production never
    // supplies that test seam; at head, a missing table remains a hard SQLite failure.
    if (
      this.options.migrationsDirectory &&
      this.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'studio_project_storage'",
        )
        .get() === undefined
    )
      return;
    this.db
      .prepare(
        `INSERT INTO studio_project_storage (
           project_id, media_output_folder, auto_export_generated_media,
           revision, destination_revision, created_at, updated_at
         ) VALUES (?, NULL, 1, 1, 1, ?, ?)`,
      )
      .run(projectId, now, now);
  }

  private projectStorageRow(row: Record<string, unknown>): StudioProjectStorageRecord {
    return {
      projectId: row.project_id as string,
      mediaOutputFolder: row.media_output_folder as string | null,
      autoExportGeneratedMedia: row.auto_export_generated_media === 1,
      revision: row.revision as number,
      destinationRevision: row.destination_revision as number,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }

  private mediaExportRow(row: Record<string, unknown>): StudioMediaExportRecord {
    return {
      id: row.id as string,
      projectId: row.project_id as string,
      jobId: row.job_id as string,
      assetId: row.asset_id as string,
      targetKind: row.target_kind as StudioMediaExportRecord['targetKind'],
      sceneOrder: row.scene_order as number | null,
      generationOrdinal: row.generation_ordinal as number,
      shotOrdinal: row.shot_ordinal as number | null,
      candidateOrdinal: row.candidate_ordinal as number,
      mediaType: row.media_type as 'image' | 'video',
      projectStorageRevision: row.project_storage_revision as number,
      destinationFolder: row.destination_folder as string | null,
      relativePath: row.relative_path as string,
      expectedSha256: row.expected_sha256 as string,
      expectedSizeBytes: row.expected_size_bytes as number,
      status: row.status as StudioMediaExportStatus,
      safeErrorCode: row.safe_error_code as string | null,
      attemptCount: row.attempt_count as number,
      exportedAt: row.exported_at as string | null,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
      ...(typeof row.internal_relative_path === 'string'
        ? { internalRelativePath: row.internal_relative_path }
        : {}),
    };
  }

  private createStudioMediaExport(providerResultId: string, assetId: string, now: string): void {
    const [source] = this.listEligibleStudioExportSources({ providerResultId, assetId });
    if (source) this.createStudioMediaExportFromSource(source, now, 'capture', false);
  }

  /** One eligibility query shared by capture, reconciliation and explicit backfill. */
  private listEligibleStudioExportSources(
    filter: StudioExportEligibilityFilter = {},
  ): StudioExportSource[] {
    this.options.projectExportEligibilityQueryForTesting?.({ ...filter });
    const statement = this.studioExportEligibilityStatement(filter);
    return this.db.prepare(statement.sql).all(...statement.parameters) as StudioExportSource[];
  }

  private studioExportEligibilityStatement(filter: StudioExportEligibilityFilter): {
    sql: string;
    parameters: string[];
  } {
    const conditions = [
      "result.variant = 'original'",
      "(asset.mime_type LIKE 'image/%' OR asset.mime_type LIKE 'video/%')",
      `NOT EXISTS (
           SELECT 1 FROM acquisition_corrections AS correction
            WHERE correction.asset_id = asset.id
         )`,
    ];
    const parameters: string[] = [];
    if (filter.projectId !== undefined) {
      conditions.push('target.project_id = ?');
      parameters.push(filter.projectId);
    }
    if (filter.assetId !== undefined) {
      conditions.push('asset.id = ?');
      parameters.push(filter.assetId);
    }
    if (filter.providerResultId !== undefined) {
      conditions.push('result.id = ?');
      parameters.push(filter.providerResultId);
    }
    return {
      sql: `SELECT result.id AS provider_result_id, asset.id AS asset_id, asset.job_id,
                asset.sha256, asset.mime_type, asset.size_bytes, asset.metadata_json,
                result.output_index, target.target_kind, target.project_id, target.content_id,
                target.scene_order, target.character_id, job.created_at AS job_created_at,
                storage.media_output_folder, storage.auto_export_generated_media,
                storage.destination_revision
           FROM provider_results AS result
           JOIN assets AS asset ON asset.id = result.asset_id
           JOIN studio_generation_targets AS target ON target.job_id = asset.job_id
           JOIN jobs AS job ON job.id = asset.job_id
           JOIN studio_project_storage AS storage ON storage.project_id = target.project_id
          WHERE ${conditions.join('\n            AND ')}
          ORDER BY asset.created_at, asset.id`,
      parameters,
    };
  }

  private studioExportSourceForAsset(assetId: string): StudioExportSource | null {
    return this.listEligibleStudioExportSources({ assetId })[0] ?? null;
  }

  private studioExportAssetEligible(assetId: string): boolean {
    return this.studioExportSourceForAsset(assetId) !== null;
  }

  private getStudioMediaExportForAssetRevision(
    assetId: string,
    destinationRevision: number,
  ): StudioMediaExportRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM studio_media_exports
          WHERE asset_id = ? AND project_storage_revision = ?`,
      )
      .get(assetId, destinationRevision) as Record<string, unknown> | undefined;
    return row ? this.mediaExportRow(row) : null;
  }

  private studioExportGenerationOrdinal(source: StudioExportSource): number {
    const resolved = this.resolvedShotOfJob(source.job_id)?.shot;
    if (resolved) return this.jobsOf(resolved.shotId).indexOf(source.job_id) + 1;
    let ordinalWhere: string;
    const parameters: Array<string | number | null> = [
      source.project_id,
      source.job_created_at,
      source.job_created_at,
      source.job_id,
    ];
    if (source.target_kind === 'storyboard' || source.target_kind === 'content_result') {
      ordinalWhere = 'other.content_id IS ? AND other.scene_order IS ?';
      parameters.push(source.content_id, source.scene_order);
    } else if (source.target_kind === 'character_look') {
      ordinalWhere = "other.target_kind = 'character_look' AND other.character_id = ?";
      parameters.push(source.character_id);
    } else ordinalWhere = "other.target_kind = 'library'";
    return (
      this.db
        .prepare(
          `SELECT COUNT(DISTINCT other.job_id) AS ordinal
             FROM studio_generation_targets AS other
             JOIN jobs AS other_job ON other_job.id = other.job_id
            WHERE other.project_id = ?
              AND (other_job.created_at < ? OR (other_job.created_at = ? AND other.job_id <= ?))
              AND ${ordinalWhere}`,
        )
        .get(...parameters) as { ordinal: number }
    ).ordinal;
  }

  /**
   * Export-only failures are contained inside this savepoint. Database lifecycle/control failures
   * and catastrophic SQLite primary codes are deliberately rethrown: a corrupt or unwritable
   * connection is not an export failure and must fail closed.
   */
  private createStudioMediaExportFromSource(
    source: StudioExportSource,
    now: string,
    phase: 'capture' | 'reconcile' | 'backfill',
    explicit: boolean,
  ): StudioMediaExportRecord | null {
    const existing = this.getStudioMediaExportForAssetRevision(
      source.asset_id,
      source.destination_revision,
    );
    if (
      existing &&
      !(existing.status === 'failed' && existing.safeErrorCode === 'export_name_unavailable')
    )
      return existing;
    const savepoint = `echoo_export_${phase}`;
    this.db.exec(`SAVEPOINT ${savepoint}`);
    let raisedByStudioMediaExportsStatement = false;
    try {
      this.options.projectExportFaultForTesting?.(phase, source.asset_id);
      const metadata = asJson<Record<string, unknown>>(source.metadata_json);
      const candidateOrdinal =
        typeof metadata.candidateOrdinal === 'number'
          ? metadata.candidateOrdinal
          : source.output_index;
      const generationOrdinal = this.studioExportGenerationOrdinal(source);
      const exportShot = this.resolvedShotOfJob(source.job_id)?.shot;
      const shotOrdinal = exportShot?.shotOrder ?? null;
      let relativePath: string | null = null;
      let namingError: string | null = null;
      try {
        relativePath = studioMediaExportRelativePath({
          targetKind: source.target_kind,
          sceneOrder: source.scene_order,
          generationOrdinal,
          shotOrdinal,
          shotFirst: exportShot !== undefined,
          ...(exportShot && shotOrdinal === null ? { archivedShotId: exportShot.shotId } : {}),
          candidateOrdinal,
          mimeType: source.mime_type,
        });
      } catch (error) {
        if (error instanceof PersistenceError && error.code === 'STUDIO_EXPORT_MIME_UNSUPPORTED')
          namingError = 'export_media_type_unsupported';
        else if (error instanceof PersistenceError) namingError = 'export_name_unavailable';
        else throw error;
      }
      const configured = source.media_output_folder !== null;
      const enabled = source.auto_export_generated_media === 1;
      const safeErrorCode =
        namingError ??
        (!configured ? 'not_configured' : !explicit && !enabled ? 'auto_export_disabled' : null);
      const status: StudioMediaExportStatus = safeErrorCode === null ? 'pending' : 'failed';
      raisedByStudioMediaExportsStatement = true;
      if (existing) {
        this.db
          .prepare(
            `UPDATE studio_media_exports SET relative_path = ?, shot_ordinal = ?, status = ?, safe_error_code = ?, updated_at = ? WHERE id = ? AND status = 'failed' AND safe_error_code = 'export_name_unavailable'`,
          )
          .run(relativePath, shotOrdinal, status, safeErrorCode, now, existing.id);
      } else {
        this.insertStudioMediaExport(
          source,
          durablePositiveOrdinal(generationOrdinal),
          durablePositiveOrdinal(candidateOrdinal),
          relativePath,
          status,
          safeErrorCode,
          now,
          shotOrdinal,
        );
      }
      raisedByStudioMediaExportsStatement = false;
      this.db.exec(`RELEASE ${savepoint}`);
      return this.getStudioMediaExportForAssetRevision(
        source.asset_id,
        source.destination_revision,
      );
    } catch (error) {
      this.rollbackExportSavepoint(savepoint);
      if (!isContainedStudioMediaExportError(error, raisedByStudioMediaExportsStatement))
        throw error;
      return this.bestEffortStudioExportFailure(source, now);
    }
  }

  private rollbackExportSavepoint(name: string): void {
    // A failed rollback/release means the connection is untrustworthy and is never contained.
    this.db.exec(`ROLLBACK TO ${name}`);
    this.db.exec(`RELEASE ${name}`);
  }

  private bestEffortStudioExportFailure(
    source: StudioExportSource,
    now: string,
  ): StudioMediaExportRecord | null {
    const savepoint = 'echoo_export_failure';
    this.db.exec(`SAVEPOINT ${savepoint}`);
    let raisedByStudioMediaExportsStatement = false;
    try {
      const metadata = asJson<Record<string, unknown>>(source.metadata_json);
      const candidateOrdinal =
        typeof metadata.candidateOrdinal === 'number'
          ? metadata.candidateOrdinal
          : source.output_index;
      raisedByStudioMediaExportsStatement = true;
      this.insertStudioMediaExport(
        source,
        durablePositiveOrdinal(this.studioExportGenerationOrdinal(source)),
        durablePositiveOrdinal(candidateOrdinal),
        null,
        'failed',
        'export_capture_failed',
        now,
      );
      raisedByStudioMediaExportsStatement = false;
      this.db.exec(`RELEASE ${savepoint}`);
      return this.getStudioMediaExportForAssetRevision(
        source.asset_id,
        source.destination_revision,
      );
    } catch (error) {
      this.rollbackExportSavepoint(savepoint);
      if (!isContainedStudioMediaExportError(error, raisedByStudioMediaExportsStatement))
        throw error;
      return null;
    }
  }

  private insertStudioMediaExport(
    source: StudioExportSource,
    generationOrdinal: number,
    candidateOrdinal: number,
    relativePath: string | null,
    status: StudioMediaExportStatus,
    safeErrorCode: string | null,
    now: string,
    shotOrdinal: number | null = this.resolvedShotOfJob(source.job_id)?.shot?.shotOrder ?? null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO studio_media_exports (
           id, project_id, job_id, asset_id, target_kind, scene_order, generation_ordinal,
           shot_ordinal, candidate_ordinal, media_type, project_storage_revision,
           destination_folder, relative_path, expected_sha256, expected_size_bytes,
           status, safe_error_code, attempt_count, exported_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
      )
      .run(
        id('studio_export'),
        source.project_id,
        source.job_id,
        source.asset_id,
        source.target_kind,
        source.scene_order,
        generationOrdinal,
        shotOrdinal,
        candidateOrdinal,
        source.mime_type.startsWith('image/') ? 'image' : 'video',
        source.destination_revision,
        source.media_output_folder,
        relativePath,
        source.sha256,
        source.size_bytes,
        status,
        safeErrorCode,
        now,
        now,
      );
  }

  private transaction<T>(operation: () => T): T {
    if (this.productionComposition) {
      this.db.exec('SAVEPOINT production_composed_write');
      try {
        const result = runSynchronousProductionWork(operation);
        this.db.exec('RELEASE production_composed_write');
        return result;
      } catch (error) {
        this.db.exec('ROLLBACK TO production_composed_write; RELEASE production_composed_write');
        throw error;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private now(): string {
    return this.clock.now().toISOString();
  }
  private jobRow(jobId: string): JobRow | null {
    return (
      (this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as JobRow | undefined) ?? null
    );
  }
  private requiredJob(jobId: string): JobRow {
    const row = this.jobRow(jobId);
    if (!row) throw new Error('JOB_NOT_FOUND');
    return row;
  }
  private activeIds(jobId: string): Omit<Ids, 'jobId'> {
    const row = this.db
      .prepare(
        `SELECT r.id AS run_id, n.id AS node_id, a.id AS action_id FROM runs r JOIN node_runs n ON n.run_id = r.id JOIN action_attempts a ON a.node_run_id = n.id WHERE r.job_id = ? AND r.state = 'queued' ORDER BY r.attempt_number DESC LIMIT 1`,
      )
      .get(jobId) as { run_id: string; node_id: string; action_id: string } | undefined;
    if (!row) throw new Error('RUN_NOT_FOUND');
    return { runId: row.run_id, nodeRunId: row.node_id, actionAttemptId: row.action_id };
  }
  private currentAttempt(jobId: string, state: JobState): ExecutionAttempt {
    const row = this.db
      .prepare(
        `SELECT r.id AS run_id, r.attempt_number, n.id AS node_id, a.id AS action_id, a.idempotency_key FROM runs r JOIN node_runs n ON n.run_id = r.id JOIN action_attempts a ON a.node_run_id = n.id WHERE r.job_id = ? AND r.state = ? ORDER BY r.attempt_number DESC LIMIT 1`,
      )
      .get(jobId, state) as
      | {
          run_id: string;
          attempt_number: number;
          node_id: string;
          action_id: string;
          idempotency_key: string;
        }
      | undefined;
    if (!row) throw new PersistenceError('RUN_NOT_FOUND', 'Active execution attempt not found');
    return {
      jobId,
      runId: row.run_id,
      nodeRunId: row.node_id,
      actionAttemptId: row.action_id,
      attemptNumber: row.attempt_number,
      idempotencyKey: row.idempotency_key,
    };
  }
  private createNextAttempt(previous: ExecutionAttempt, now: string): ExecutionAttempt {
    const queued = this.db
      .prepare(`SELECT COUNT(*) AS count FROM runs WHERE job_id = ? AND state = 'queued'`)
      .get(previous.jobId) as { count: number };
    if (queued.count !== 0) {
      throw new PersistenceError(
        'QUEUED_ATTEMPT_ALREADY_EXISTS',
        'A queued execution attempt already exists for this job',
      );
    }
    if (previous.attemptNumber >= MAX_TOTAL_ATTEMPTS) {
      throw new PersistenceError(
        'ATTEMPT_LIMIT_REACHED',
        'The durable execution attempt limit has been reached',
      );
    }
    const next: ExecutionAttempt = {
      jobId: previous.jobId,
      runId: id('run'),
      nodeRunId: id('node'),
      actionAttemptId: id('action'),
      attemptNumber: previous.attemptNumber + 1,
      idempotencyKey: previous.idempotencyKey,
    };
    const node = this.db
      .prepare('SELECT node_id FROM node_runs WHERE id = ?')
      .get(previous.nodeRunId) as { node_id: string } | undefined;
    if (!node) throw new PersistenceError('NODE_RUN_NOT_FOUND', 'Previous node run not found');
    this.db
      .prepare(
        `INSERT INTO runs (id, job_id, attempt_number, retry_of_run_id, state) VALUES (?, ?, ?, ?, 'queued')`,
      )
      .run(next.runId, next.jobId, next.attemptNumber, previous.runId);
    this.db
      .prepare(`INSERT INTO node_runs (id, run_id, node_id, state) VALUES (?, ?, ?, 'queued')`)
      .run(next.nodeRunId, next.runId, node.node_id);
    this.db
      .prepare(
        `INSERT INTO action_attempts (id, node_run_id, attempt_number, idempotency_key, state, created_at) VALUES (?, ?, ?, ?, 'queued', ?)`,
      )
      .run(next.actionAttemptId, next.nodeRunId, next.attemptNumber, next.idempotencyKey, now);
    return next;
  }
  private closeExecutionAttempt(
    attempt: Pick<ExecutionAttempt, 'runId' | 'nodeRunId' | 'actionAttemptId'>,
    state: JobState,
    error: SafeError,
    now: string,
  ): void {
    this.db
      .prepare('UPDATE runs SET state = ?, finished_at = ? WHERE id = ?')
      .run(state, now, attempt.runId);
    this.db
      .prepare('UPDATE node_runs SET state = ?, finished_at = ? WHERE id = ?')
      .run(state, now, attempt.nodeRunId);
    this.db
      .prepare(
        `UPDATE action_attempts SET state = ?, safe_error_json = ?, side_effect_state = CASE WHEN ? = 'uncertain' THEN 'uncertain' ELSE side_effect_state END, finished_at = ? WHERE id = ?`,
      )
      .run(state, JSON.stringify(error), state, now, attempt.actionAttemptId);
  }
  /**
   * The single gate every lease-bound write passes through.
   *
   * The fence is checked **before** the lease, and the order is the point. When the control plane
   * classifies an attempt as expired it also expires the lease, so a late worker would otherwise
   * always be told `STALE_LEASE` — a normal, retryable ownership handover. That is the wrong answer
   * to "your attempt is dead and its outcome is already recorded", and a worker that retried
   * through it would be retrying a classification, not a blip. Checking the fence first gives that
   * case its own stable code.
   *
   * Routing every lease-bound write through one method is deliberate: adding a new one without
   * fencing it should require deleting a call to this, not merely forgetting to add a call.
   */
  private assertClaimUsable(claim: LeaseClaim): void {
    this.assertAttemptOpen(claim.actionAttemptId);
    this.assertLease(claim);
    const owned = this.db
      .prepare(
        `SELECT 1 FROM action_attempts a
      JOIN node_runs n ON n.id = a.node_run_id JOIN runs r ON r.id = n.run_id
      WHERE a.id = ? AND n.id = ? AND r.id = ? AND r.job_id = ?`,
      )
      .get(claim.actionAttemptId, claim.nodeRunId, claim.runId, claim.jobId);
    if (!owned)
      throw new PersistenceConflictError(
        'CLAIM_IDENTITY_MISMATCH',
        'The claim identities do not belong to one job',
      );
  }
  private assertAttemptOpen(actionAttemptId: string): void {
    const row = this.db
      .prepare('SELECT fence_state FROM action_attempts WHERE id = ?')
      .get(actionAttemptId) as { fence_state: string } | undefined;
    if (row && row.fence_state !== ATTEMPT_FENCE_OPEN) {
      throw new PersistenceError(
        ATTEMPT_FENCED,
        'This action attempt was already classified and can no longer report a result',
      );
    }
  }
  private assertLease(claim: Pick<LeaseClaim, 'jobId' | 'owner' | 'epoch'>): void {
    const now = this.now();
    const row = this.db
      .prepare(
        'SELECT 1 FROM worker_leases WHERE job_id = ? AND owner = ? AND epoch = ? AND expires_at > ?',
      )
      .get(claim.jobId, claim.owner, claim.epoch, now);
    if (!row) throw new PersistenceError('STALE_LEASE', 'Worker lease ownership lost');
  }
  private appendEvent(
    jobId: string,
    eventType: string,
    state: JobState | null,
    progress: number | null,
    correlationId: string,
    payload: Record<string, unknown>,
    now: string,
  ): void {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence FROM job_events WHERE job_id = ?')
      .get(jobId) as { sequence: number };
    this.db
      .prepare(
        'INSERT INTO job_events (job_id, sequence, event_type, state, progress, correlation_id, safe_payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        jobId,
        row.sequence,
        eventType,
        state,
        progress,
        correlationId,
        JSON.stringify(allowlistEventPayload(eventType, payload)),
        now,
      );
  }
  private checkpoint(
    ids: Ids,
    epoch: number,
    phase: string,
    data: Record<string, unknown>,
    now: string,
  ): void {
    this.db
      .prepare(
        'INSERT INTO checkpoints (id, job_id, run_id, node_run_id, action_attempt_id, lease_epoch, phase, data_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id('checkpoint'),
        ids.jobId,
        ids.runId,
        ids.nodeRunId,
        ids.actionAttemptId,
        epoch,
        phase,
        JSON.stringify(data),
        now,
      );
  }
  private audit(
    correlationId: string,
    actor: string,
    operation: string,
    subjectId: string | null,
    payload: Record<string, unknown>,
    now: string,
  ): void {
    this.db
      .prepare(
        'INSERT INTO audit_events (id, correlation_id, actor, operation, subject_id, safe_payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id('audit'),
        correlationId,
        actor,
        operation,
        subjectId,
        JSON.stringify(allowlistAuditPayload(operation, payload)),
        now,
      );
  }
  private assetRow(row: Record<string, unknown>): AssetView {
    const assetId = String(row.id);
    return {
      id: assetId,
      contractVersion: 1,
      projectId: String(row.project_id),
      sha256: String(row.sha256),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      origin: assetOrigin(row.origin),
      jobId: String(row.job_id),
      runId: String(row.run_id),
      nodeRunId: String(row.node_run_id),
      actionAttemptId: String(row.action_attempt_id),
      createdAt: String(row.created_at),
      resourceUri: `echoo://assets/${assetId}`,
      metadata: asJson<Record<string, unknown>>(String(row.metadata_json)),
    };
  }
}
import type {
  ResultRecoveryTarget,
  StoredRecoveredOutput,
} from '../../contracts/src/result-recovery';
