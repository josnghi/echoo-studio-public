import type { GenerationIntent } from './live-execution';
import type { ChromeOwnership } from './chrome-ownership';

export const PREPARATION_READY_TTL_MS = 600_000;
export const PREPARATION_QUEUE_TTL_MS = 120_000;
/** One Prepare may include one upload (up to 120 s) plus attach, configure and two reads. */
export const PREPARATION_RUN_TTL_MS = 300_000;
export const ATTENDED_PREPARATION_POLICY_VERSION = 1;
export const preparationOperations = [
  'studioGenerationPreparationRequest',
  'studioGenerationPreparationGet',
  'studioGenerationPreparationCancel',
] as const;
export type PreparationOperation = (typeof preparationOperations)[number];

/** Approval/enqueue/replay refusals (not view states). Browser-safe literals. */
export const PREPARATION_ALREADY_BOUND = 'PREPARATION_ALREADY_BOUND';
export const PREPARATION_BINDING_INVALID = 'PREPARATION_BINDING_INVALID';
export const PREPARATION_UNAVAILABLE = 'PREPARATION_UNAVAILABLE';

/** The approved E1 §4 view refusal vocabulary; nothing else is shown on a preparation view. */
export const preparationRefusalCodes = [
  'PREPARATION_SCOPE_UNSUPPORTED',
  'PREPARATION_INPUT_CHANGED',
  'PREPARATION_BUSY',
  'PREPARATION_EXPIRED',
  'PREPARATION_CANCELLED',
  'PREPARATION_RUNTIME_CHANGED',
  'PREPARATION_CLOCK_INVALID',
  'PREPARATION_PROJECT_MISMATCH',
  'PREPARATION_ACCOUNT_UNVERIFIABLE',
  'PREPARATION_SESSION_CHANGED',
  'PREPARATION_REFERENCE_PROVENANCE_REQUIRED',
  'PREPARATION_REFERENCE_MISMATCH',
  'PREPARATION_COMPOSER_NOT_EMPTY',
  'PREPARATION_READBACK_MISMATCH',
  'PREPARATION_DURATION_DERIVED_MISMATCH',
  'PREPARATION_QUOTE_UNAVAILABLE',
  'PREPARATION_QUOTE_CHANGED',
  'PREPARATION_BUDGET_EXCEEDED',
  'PREPARATION_CLEANUP_UNCONFIRMED',
  'PREPARATION_CHROME_FENCE_LOST',
  'PREPARATION_INTERRUPTED',
  'PREPARATION_REPLAY_MISMATCH',
  'PREPARATION_ALREADY_BOUND',
  'CHROME_NOT_ECHOO_OWNED',
  'CONTROL_PLANE_UNAUTHORIZED',
] as const;
export type PreparationRefusalCode = (typeof preparationRefusalCodes)[number];

/**
 * Maps an internal stop code onto the approved view vocabulary. A snapshot/binding inconsistency
 * means the durable inputs no longer prove the snapshot, which the person sees as changed input;
 * anything unrecognised is shown as an interruption rather than invented as a new public code.
 */
export const DURATION_MISMATCH_SEPARATOR = '@';

/** A stored stop code, with Flow's derived length when it was observed (`CODE@10s`). */
export function preparationRefusalView(stored: string): {
  code: PreparationRefusalCode;
  observedDuration?: string;
} {
  const [code = stored, observed] = stored.split(DURATION_MISMATCH_SEPARATOR);
  const mapped = preparationViewRefusalCode(code);
  return mapped === 'PREPARATION_DURATION_DERIVED_MISMATCH' && observed && /^\d+s$/u.test(observed)
    ? { code: mapped, observedDuration: observed }
    : { code: mapped };
}

export function preparationViewRefusalCode(code: string): PreparationRefusalCode {
  if ((preparationRefusalCodes as readonly string[]).includes(code))
    return code as PreparationRefusalCode;
  if (code === PREPARATION_BINDING_INVALID || code === 'PREPARATION_SNAPSHOT_INVALID')
    return 'PREPARATION_INPUT_CHANGED';
  if (code === 'PREPARATION_REFERENCE_IMAGE_MISSING') return 'PREPARATION_REFERENCE_MISMATCH';
  return 'PREPARATION_INTERRUPTED';
}

export type PreparationBinding = { id: string; digest: string };
export type PreparationTarget = {
  projectId: string;
  contentId: string;
  scriptId: string;
  sceneOrder: number;
  kind: 'content_result';
  shot: { kind: 'implicit' } | { kind: 'explicit'; shotId: string; contentRevision: number };
  contentRevision: number;
  scriptRevision: number;
  profileRevision: number;
  draftRevision: number;
};
export type PreparationRequest = {
  clientRequestId: string;
  target: PreparationTarget;
  expectedIntentDigest: string;
};
export type PreparationGet = { id: string };
export type PreparationCancel = { id: string; expectedRevision: number };
export type ManagedPreparationSource =
  | { kind: 'local_managed_asset'; referenceId: string; referenceRevision: number; sha256: string }
  | { kind: 'managed_asset'; assetId: string; sha256: string };
export type PreparedImageIdentity =
  { kind: 'provider_uuid'; value: string } | { kind: 'canonical_hash'; value: string };
export type AttendedProjectEvidence = {
  kind: 'attended_project_continuity';
  policyVersion: 1;
  billingAccountVerified: false;
};
export type ReferenceUploadIntent = {
  version: 1;
  kind: 'reference_upload';
  projectId: string;
  providerId: 'google_flow';
  providerProjectId: string;
  providerLinkRevision: number;
  source: ManagedPreparationSource;
  runtimeInstanceId: string;
  attendedPolicyVersion: 1;
  approvalPermitId: string;
};
export type VerifiedReferenceReceipt = {
  version: 1;
  receiptId: string;
  source: ManagedPreparationSource;
  mediaType: 'image';
  providerId: 'google_flow';
  providerProjectId: string;
  runtimeInstanceId: string;
  account: AttendedProjectEvidence;
  identity: PreparedImageIdentity;
  evidenceDigest: string;
  provenance: 'po_authorized_single_upload_observed' | 'reconciliation';
  observedAt: string;
};
export type PreparedReferenceProof = {
  ordinal: 0;
  receipt: VerifiedReferenceReceipt;
  mediaType: 'image';
  role: 'reference';
  pickerIdentity: PreparedImageIdentity;
  gridIdentity: PreparedImageIdentity;
  chipFingerprint: string;
  chipCorrelation: {
    kind: 'observed_selection_to_chip';
    evidenceDigest: string;
    extractorVersion: 1;
  };
  providerTypedImage: true;
  imageReady: true;
  videoReady: false;
};
export type PreparedObservation = {
  mediaType: 'video';
  model: 'Omni 1.2 Flash';
  videoMode: 'Ingredients';
  aspectRatio: '16:9' | '9:16' | '1:1';
  resolution: '360p' | '720p' | '1080p';
  durationSeconds: number;
  batchCount: 1;
  referenceCount: 1;
  promptDigest: string;
  settingsSignatureDigest: string;
  orderedReferenceSignatureDigest: string;
  firstReadAt: string;
  secondReadAt: string;
};
export type PreparationQuote = {
  unit: 'credits';
  amount: number;
  authorizedCeiling: number;
  observedAt: string;
};
export type FrozenPreparationRequest = {
  version: 1;
  request: PreparationRequest;
  draftStorage: 'scene_primary' | 'shot';
  sceneInputDigest: string;
  profileId: string;
  providerId: 'google_flow';
  providerProjectId: string;
  providerLinkRevision: number;
  runtimeInstanceId: string;
  intent: GenerationIntent;
  intentDigest: string;
  /** The one managed image; Prepare uploads it when Flow has no usable receipt yet. */
  source: ManagedPreparationSource;
  /** The receipt known at request time, or null when Prepare will upload. Not authoritative. */
  receipt: VerifiedReferenceReceipt | null;
};
export type PreparedSnapshot = {
  version: 1;
  preparationId: string;
  runtimeInstanceId: string;
  target: PreparationTarget;
  draftStorage: 'scene_primary' | 'shot';
  sceneInputDigest: string;
  profileId: string;
  providerId: 'google_flow';
  providerProjectId: string;
  providerLinkRevision: number;
  account: AttendedProjectEvidence;
  intent: GenerationIntent;
  intentDigest: string;
  references: [PreparedReferenceProof];
  observed: PreparedObservation;
  quote: PreparationQuote;
  preparationStage: {
    chrome: ChromeOwnership;
    ownedTabNonce: string;
    projectIdFromOwnedUrl: string;
    tabClosedAt: string;
    ownershipReleasedAt: string;
  };
  preparedAt: string;
  expiresAt: string;
};
export type PreparationState =
  | 'queued'
  | 'running'
  | 'ready'
  | 'refused'
  | 'cancelled'
  | 'expired'
  | 'invalidated'
  | 'uncertain'
  | 'reconciled_absent';
export type UploadReconciliation = {
  supervision: 'po_attended';
  permitId: string;
  evidenceDigest: string;
  outcome: 'one_settled_image' | 'verified_absent';
};
export type PreparationRecord = {
  id: string;
  recordKind: 'generation' | 'reference_upload';
  clientRequestId: string;
  requestDigest: string;
  projectId: string;
  runtimeInstanceId: string;
  request: FrozenPreparationRequest | ReferenceUploadIntent;
  state: PreparationState;
  cancelRequested: boolean;
  claim: ChromeOwnership | null;
  startedAt: string | null;
  finishedAt: string | null;
  snapshot: PreparedSnapshot | VerifiedReferenceReceipt | null;
  snapshotDigest: string | null;
  expiresAt: string | null;
  refusalCode: string | null;
  reconciliation: UploadReconciliation | null;
  reconciledAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
};
export type GenerationPreparationView = {
  contractVersion: 1;
  id: string;
  revision: number;
  state: Exclude<PreparationState, 'uncertain' | 'reconciled_absent'>;
  cancelRequested: boolean;
  target: PreparationTarget;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  eligibility: 'not_ready' | 'eligible' | 'expired' | 'invalidated' | 'bound';
  /** `observedDuration` is Flow's derived length when it differs from the saved one. */
  refusal: { code: PreparationRefusalCode; observedDuration?: string | undefined } | null;
  review: {
    binding: PreparationBinding;
    intent: GenerationIntent;
    providerProjectId: string;
    providerLinkRevision: number;
    exactQuote: number;
    authorizedCeiling: number;
    preparedAt: string;
    expiresAt: string;
  } | null;
};
export interface StudioGenerationPreparationServices {
  studioGenerationPreparationRequest(input: PreparationRequest): Promise<GenerationPreparationView>;
  studioGenerationPreparationGet(input: PreparationGet): Promise<GenerationPreparationView>;
  studioGenerationPreparationCancel(input: PreparationCancel): Promise<GenerationPreparationView>;
}

export class PreparationError extends Error {
  public readonly retryable = false;
  public constructor(public readonly code: string) {
    super(code);
    this.name = 'PreparationError';
  }
}

/** JSON only. Historical generation/presence serializers are deliberately separate. */
export function canonicalPreparationJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalPreparationJson).join(',')}]`;
  if (typeof value !== 'object' || value === null)
    throw new PreparationError('PREPARATION_INPUT_INVALID');
  return `{${Object.entries(value)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalPreparationJson(item)}`)
    .join(',')}}`;
}
