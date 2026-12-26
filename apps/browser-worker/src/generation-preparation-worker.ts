import { createHash } from 'node:crypto';
import type { ChromeOwnership } from '../../../packages/contracts/src/chrome-ownership';
import {
  canonicalPreparationJson,
  PreparationError,
  PREPARATION_READY_TTL_MS,
  PREPARATION_QUEUE_TTL_MS,
  PREPARATION_RUN_TTL_MS,
  type FrozenPreparationRequest,
  type PreparationRecord,
  type PreparedObservation,
  type PreparedReferenceProof,
  type PreparedSnapshot,
  type ReferenceUploadIntent,
  type VerifiedReferenceReceipt,
} from '../../../packages/contracts/src/generation-preparation';
import { parseFlowProjectId } from './flow-project-identity';

export type PreparationRead = {
  observed: Omit<PreparedObservation, 'firstReadAt' | 'secondReadAt'>;
  references: [PreparedReferenceProof];
  quote: { unit: 'credits'; amount: number; authorizedCeiling: number };
};

/**
 * The whole capability a preparation executor has. One upload of the managed image when Flow has
 * none yet; no Create, raw Page/Browser/CDP, evaluate, click, submit, approval, reservation or
 * credit-ledger capability exists here.
 */
export interface PreparationComposerPort {
  ownedTabUrl(): Promise<string>;
  assertAttendedSession(): Promise<void>;
  proveEmptyComposer(): Promise<void>;
  /** Supplies these bytes to Flow's Ingredients library once and reports the settled image. */
  uploadImageOnce(bytes: Uint8Array): Promise<SourceImageObservation>;
  attachVerifiedExistingImage(receipt: VerifiedReferenceReceipt): Promise<void>;
  configureSavedIntentOnce(intent: PreparedSnapshot['intent']): Promise<void>;
  readExactTupleAndQuote(): Promise<PreparationRead>;
  closeOwnedTab(): Promise<void>;
}
export interface PreparationStage {
  chrome: ChromeOwnership;
  ownedTabNonce: string;
  port: PreparationComposerPort;
  release(): Promise<
    { kind: 'released'; token: ChromeOwnership; confirmedAt: string } | { kind: 'unconfirmed' }
  >;
}
export interface PreparationStageFactory {
  /** Metadata-only reservation; page creation is lazy, after durable admission. */
  open(frozen: FrozenPreparationRequest): Promise<PreparationStage>;
}
export interface PreparationWorkerRepository {
  require(id: string): PreparationRecord;
  claim(id: string, revision: number, token: ChromeOwnership): PreparationRecord;
  assertFence(token: ChromeOwnership): void;
  publish(id: string, revision: number, snapshot: PreparedSnapshot): PreparationRecord;
  finish(
    id: string,
    revision: number,
    state: 'refused' | 'cancelled' | 'expired' | 'invalidated',
    code: string,
  ): PreparationRecord;
  cleanupUnconfirmed(id: string, revision: number): PreparationRecord;
  beginUpload(
    clientRequestId: string,
    input: ReferenceUploadIntent,
    token: ChromeOwnership,
  ): PreparationRecord;
  publishReceipt(
    id: string,
    revision: number,
    receipt: VerifiedReferenceReceipt,
  ): PreparationRecord;
  markUploadUncertain(id: string, revision: number): PreparationRecord;
  invalidateReceipt(id: string): void;
}
export interface PreparationFreshnessPort {
  assertCurrent(row: PreparationRecord): FrozenPreparationRequest;
  verifySource(frozen: FrozenPreparationRequest): Promise<void>;
  sourceBytes(frozen: FrozenPreparationRequest): Promise<Uint8Array>;
  currentReceipt(frozen: FrozenPreparationRequest): VerifiedReferenceReceipt | null;
}

/** What one upload showed: exactly one settled, typed image that appeared for these bytes. */
export type SourceImageObservation = {
  sourceSha256: string;
  evidenceDigest: string;
  image: {
    identity: VerifiedReferenceReceipt['identity'];
    settled: boolean;
    providerTypedImage: boolean;
    imageReady: boolean;
    videoReady: boolean;
  } | null;
  /** Why no image was proven, as a short internal step name (diagnosis only). */
  failure?: string;
};

/** A receipt from a completed upload observation, or null when it proved nothing. */
export function receiptFromUpload(
  upload: PreparationRecord,
  observation: SourceImageObservation,
  observedAt: string,
): VerifiedReferenceReceipt | null {
  const intent = upload.request as ReferenceUploadIntent;
  const image = observation.image;
  if (
    observation.sourceSha256 !== intent.source.sha256 ||
    !/^[0-9a-f]{64}$/u.test(observation.evidenceDigest) ||
    !image?.settled ||
    !image.providerTypedImage ||
    !image.imageReady ||
    image.videoReady
  )
    return null;
  return {
    version: 1,
    receiptId: upload.id,
    source: intent.source,
    mediaType: 'image',
    providerId: 'google_flow',
    providerProjectId: intent.providerProjectId,
    runtimeInstanceId: intent.runtimeInstanceId,
    account: {
      kind: 'attended_project_continuity',
      policyVersion: 1,
      billingAccountVerified: false,
    },
    identity: image.identity,
    evidenceDigest: observation.evidenceDigest,
    provenance: 'po_authorized_single_upload_observed',
    observedAt,
  };
}

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/** One complete read must equal the frozen request on every field, independently. */
export function assertPreparedRead(
  frozen: FrozenPreparationRequest,
  read: PreparationRead,
  receipt: VerifiedReferenceReceipt,
): void {
  const expected = frozen.intent;
  const settings = expected.settings;
  const observed = read.observed;
  if (
    settings.mediaType !== 'video' ||
    observed.mediaType !== 'video' ||
    observed.model !== settings.model ||
    observed.videoMode !== settings.videoMode ||
    observed.aspectRatio !== settings.aspectRatio ||
    observed.resolution !== settings.resolution ||
    observed.batchCount !== settings.batchCount ||
    observed.referenceCount !== 1 ||
    observed.promptDigest !== sha256(expected.prompt)
  )
    throw new PreparationError('PREPARATION_READBACK_MISMATCH');
  if (observed.durationSeconds !== Number(settings.duration.replace(/s$/u, '')))
    throw new PreparationError('PREPARATION_DURATION_DERIVED_MISMATCH');
  const [proof] = read.references;
  if (
    read.references.length !== 1 ||
    proof?.ordinal !== 0 ||
    proof.mediaType !== 'image' ||
    !proof.providerTypedImage ||
    !proof.imageReady ||
    proof.videoReady ||
    canonicalPreparationJson(proof.receipt) !== canonicalPreparationJson(receipt) ||
    canonicalPreparationJson(proof.pickerIdentity) !== canonicalPreparationJson(receipt.identity) ||
    canonicalPreparationJson(proof.gridIdentity) !== canonicalPreparationJson(receipt.identity) ||
    !/^[0-9a-f]{64}$/u.test(proof.chipFingerprint) ||
    proof.chipCorrelation.kind !== 'observed_selection_to_chip' ||
    !/^[0-9a-f]{64}$/u.test(proof.chipCorrelation.evidenceDigest)
  )
    throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
  if (
    read.quote.unit !== 'credits' ||
    !Number.isInteger(read.quote.amount) ||
    read.quote.amount < 0 ||
    read.quote.authorizedCeiling !== expected.authorizedCreditBudget
  )
    throw new PreparationError('PREPARATION_QUOTE_UNAVAILABLE');
  if (read.quote.amount > read.quote.authorizedCeiling)
    throw new PreparationError('PREPARATION_BUDGET_EXCEEDED');
}

/** Owned-tab URL only: exact Flow origin and route project, never a label or another tab. */
export async function assertOwnedPreparationProject(
  port: PreparationComposerPort,
  expected: string,
): Promise<void> {
  const value = await port.ownedTabUrl();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PreparationError('PREPARATION_PROJECT_MISMATCH');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !['labs.google', 'flow.google.com'].includes(url.hostname)
  )
    throw new PreparationError('PREPARATION_PROJECT_MISMATCH');
  let actual: string | null = null;
  try {
    actual = parseFlowProjectId(value);
  } catch {
    // Malformed encoding is a refusal.
  }
  if (actual !== expected) throw new PreparationError('PREPARATION_PROJECT_MISMATCH');
  await port.assertAttendedSession();
}

/** Exact zero-Create replay proof (F2 shape); this function cannot submit or approve anything. */
export async function reconstructPreparedSnapshot(
  snapshot: PreparedSnapshot,
  frozen: FrozenPreparationRequest,
  port: PreparationComposerPort,
  assertCurrent: () => void,
): Promise<void> {
  const check = async () => {
    assertCurrent();
    await assertOwnedPreparationProject(port, snapshot.providerProjectId);
    assertCurrent();
  };
  await check();
  await port.proveEmptyComposer();
  await check();
  const [prepared] = snapshot.references;
  await port.attachVerifiedExistingImage(prepared.receipt);
  await check();
  await port.configureSavedIntentOnce(snapshot.intent);
  await check();
  // Read times differ by construction; every other observed field must be identical.
  const expected = Object.fromEntries(
    Object.entries(snapshot.observed).filter(
      ([key]) => key !== 'firstReadAt' && key !== 'secondReadAt',
    ),
  );
  for (let sample = 0; sample < 2; sample++) {
    const current = await port.readExactTupleAndQuote();
    await check();
    assertPreparedRead(frozen, current, prepared.receipt);
    if (
      canonicalPreparationJson(current.observed) !== canonicalPreparationJson(expected) ||
      canonicalPreparationJson(current.references) !== canonicalPreparationJson(snapshot.references)
    )
      throw new PreparationError('PREPARATION_REPLAY_MISMATCH');
    // An increase and a decrease both refuse: the person approved this exact number.
    if (current.quote.amount !== snapshot.quote.amount)
      throw new PreparationError('PREPARATION_QUOTE_CHANGED');
  }
}

/**
 * One preparation attempt: admission, attach/configure once, two complete reads, own-tab close,
 * acknowledged D-247 release, then ready by CAS. Never retries a step and never Creates.
 */
/** `UNCLASSIFIED`, plus the error's class name when it is a plain identifier (never its message). */
export function unclassifiedErrorName(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  return /^[A-Za-z]{1,40}$/u.test(name) && name !== 'Error'
    ? `UNCLASSIFIED_${name.toUpperCase()}`
    : 'UNCLASSIFIED';
}

export class GenerationPreparationWorker {
  public constructor(
    private readonly repository: PreparationWorkerRepository,
    private readonly freshness: PreparationFreshnessPort,
    private readonly stages: PreparationStageFactory,
    private readonly now: () => string,
    private readonly monotonic: () => number = () => performance.now(),
  ) {}

  public async run(id: string): Promise<PreparationRecord> {
    let row = this.repository.require(id);
    if (row.recordKind !== 'generation' || row.state !== 'queued') return row;
    const queuedFor = Date.parse(this.now()) - Date.parse(row.createdAt);
    if (!Number.isFinite(queuedFor) || queuedFor < 0)
      return this.repository.finish(row.id, row.revision, 'refused', 'PREPARATION_CLOCK_INVALID');
    if (queuedFor >= PREPARATION_QUEUE_TTL_MS)
      return this.repository.finish(row.id, row.revision, 'expired', 'PREPARATION_EXPIRED');
    let stage: PreparationStage | null = null;
    let released = false;
    const startedMono = this.monotonic();
    const startedWall = Date.parse(this.now());
    let lastWall = startedWall;
    const check = () => {
      const wall = Date.parse(this.now());
      const elapsed = this.monotonic() - startedMono;
      if (!Number.isFinite(wall) || wall < lastWall || elapsed < 0)
        throw new PreparationError('PREPARATION_CLOCK_INVALID');
      lastWall = wall;
      if (elapsed >= PREPARATION_RUN_TTL_MS || wall - startedWall >= PREPARATION_RUN_TTL_MS)
        throw new PreparationError('PREPARATION_EXPIRED');
      const current = this.repository.require(id);
      if (current.cancelRequested) throw new PreparationError('PREPARATION_CANCELLED');
      if (
        current.state !== 'running' ||
        !stage ||
        canonicalPreparationJson(current.claim) !== canonicalPreparationJson(stage.chrome)
      )
        throw new PreparationError('PREPARATION_CHROME_FENCE_LOST');
      row = current;
      this.repository.assertFence(stage.chrome);
      this.freshness.assertCurrent(row);
    };
    try {
      const frozen = this.freshness.assertCurrent(row);
      await this.freshness.verifySource(frozen);
      stage = await this.stages.open(frozen);
      const opened = stage;
      row = this.repository.claim(id, row.revision, opened.chrome);
      const context = async () => {
        check();
        await assertOwnedPreparationProject(opened.port, frozen.providerProjectId);
        check();
      };
      await context();
      await opened.port.proveEmptyComposer();
      await context();
      // Production mode (PO 2026-11-12): the Prepare click is the permission to upload the one
      // managed image when Flow has no usable receipt yet. Intent is persisted before the bytes go.
      let receipt = this.freshness.currentReceipt(frozen);
      let uploadedHere = !receipt;
      const uploadOnce = async (): Promise<VerifiedReferenceReceipt> => {
        let made: VerifiedReferenceReceipt | null = null;
        const bytes = await this.freshness.sourceBytes(frozen);
        const upload = this.repository.beginUpload(
          `upload_${id}`,
          {
            version: 1,
            kind: 'reference_upload',
            projectId: frozen.request.target.projectId,
            providerId: 'google_flow',
            providerProjectId: frozen.providerProjectId,
            providerLinkRevision: frozen.providerLinkRevision,
            source: frozen.source,
            runtimeInstanceId: frozen.runtimeInstanceId,
            attendedPolicyVersion: 1,
            approvalPermitId: id,
          },
          opened.chrome,
        );
        let observation: SourceImageObservation | undefined;
        try {
          observation = await opened.port.uploadImageOnce(bytes);
        } finally {
          made = observation ? receiptFromUpload(upload, observation, this.now()) : null;
          if (made) this.repository.publishReceipt(upload.id, upload.revision, made);
          else this.repository.markUploadUncertain(upload.id, upload.revision);
        }
        if (!made)
          throw new PreparationError(
            observation?.failure && /^[a-z_]{1,48}$/u.test(observation.failure)
              ? `PREPARATION_REFERENCE_PROVENANCE_REQUIRED@${observation.failure.toUpperCase()}`
              : 'PREPARATION_REFERENCE_PROVENANCE_REQUIRED',
          );
        await context();
        return made;
      };
      if (!receipt) receipt = await uploadOnce();
      try {
        await opened.port.attachVerifiedExistingImage(receipt);
      } catch (error) {
        // A stored receipt whose image is gone from Flow, or no longer in the grid's front window:
        // retire it and upload once more in this same run (the new image lands at the front).
        if (
          uploadedHere ||
          !(error instanceof PreparationError) ||
          error.code !== 'PREPARATION_REFERENCE_IMAGE_MISSING'
        )
          throw error;
        this.repository.invalidateReceipt(receipt.receiptId);
        receipt = await uploadOnce();
        uploadedHere = true;
        await opened.port.attachVerifiedExistingImage(receipt);
      }
      await context();
      await opened.port.configureSavedIntentOnce(frozen.intent);
      await context();
      const first = await opened.port.readExactTupleAndQuote();
      await context();
      assertPreparedRead(frozen, first, receipt);
      const firstReadAt = this.now();
      const second = await opened.port.readExactTupleAndQuote();
      await context();
      assertPreparedRead(frozen, second, receipt);
      const secondReadAt = this.now();
      if (canonicalPreparationJson(first) !== canonicalPreparationJson(second))
        throw new PreparationError('PREPARATION_READBACK_MISMATCH');
      await this.freshness.verifySource(frozen);
      await context();
      const snapshot: PreparedSnapshot = {
        version: 1,
        preparationId: id,
        runtimeInstanceId: frozen.runtimeInstanceId,
        target: frozen.request.target,
        draftStorage: frozen.draftStorage,
        sceneInputDigest: frozen.sceneInputDigest,
        profileId: frozen.profileId,
        providerId: 'google_flow',
        providerProjectId: frozen.providerProjectId,
        providerLinkRevision: frozen.providerLinkRevision,
        account: {
          kind: 'attended_project_continuity',
          policyVersion: 1,
          billingAccountVerified: false,
        },
        intent: frozen.intent,
        intentDigest: frozen.intentDigest,
        references: second.references,
        observed: { ...second.observed, firstReadAt, secondReadAt },
        quote: { ...second.quote, observedAt: secondReadAt },
        preparationStage: {
          chrome: opened.chrome,
          ownedTabNonce: opened.ownedTabNonce,
          projectIdFromOwnedUrl: frozen.providerProjectId,
          tabClosedAt: '',
          ownershipReleasedAt: '',
        },
        preparedAt: secondReadAt,
        // Absolute from the second complete read; cleanup and publication consume it.
        expiresAt: new Date(Date.parse(secondReadAt) + PREPARATION_READY_TTL_MS).toISOString(),
      };
      await opened.port.closeOwnedTab();
      check();
      snapshot.preparationStage.tabClosedAt = this.now();
      const release = await opened.release();
      if (
        release.kind !== 'released' ||
        canonicalPreparationJson(release.token) !== canonicalPreparationJson(opened.chrome)
      )
        throw new PreparationError('PREPARATION_CLEANUP_UNCONFIRMED');
      released = true;
      snapshot.preparationStage.ownershipReleasedAt = release.confirmedAt;
      row = this.repository.require(id);
      if (row.cancelRequested) throw new PreparationError('PREPARATION_CANCELLED');
      this.freshness.assertCurrent(row);
      if (this.now() >= snapshot.expiresAt) throw new PreparationError('PREPARATION_EXPIRED');
      return this.repository.publish(id, row.revision, snapshot);
    } catch (error) {
      let cleanupConfirmed = !stage || released;
      if (stage && !released) {
        try {
          this.repository.assertFence(stage.chrome);
          await stage.port.closeOwnedTab();
          this.repository.assertFence(stage.chrome);
          cleanupConfirmed = (await stage.release()).kind === 'released';
        } catch {
          cleanupConfirmed = false;
        }
      }
      row = this.repository.require(id);
      if (
        row.state === 'queued' &&
        error instanceof PreparationError &&
        error.code === 'PREPARATION_BUSY'
      )
        return row;
      // Unknown cleanup keeps the row running: the barrier holds until recovery resolves it.
      if (!cleanupConfirmed && row.state === 'running')
        return this.repository.cleanupUnconfirmed(id, row.revision);
      if (row.state !== 'queued' && row.state !== 'running') return row;
      const code =
        error instanceof PreparationError
          ? error.code
          : error &&
              typeof error === 'object' &&
              'code' in error &&
              error.code === 'CHROME_NOT_ECHOO_OWNED'
            ? 'CHROME_NOT_ECHOO_OWNED'
            : // Keep the internal stop name for diagnosis (`CODE@REASON`); the view still shows
              // PREPARATION_INTERRUPTED. Only this repository's own screaming-snake names pass.
              `PREPARATION_INTERRUPTED@${
                error instanceof Error && /^[A-Z][A-Z0-9_:.]{2,60}$/u.test(error.message)
                  ? error.message
                  : unclassifiedErrorName(error)
              }`;
      return this.repository.finish(
        id,
        row.revision,
        code === 'PREPARATION_CANCELLED'
          ? 'cancelled'
          : code === 'PREPARATION_EXPIRED'
            ? 'expired'
            : 'refused',
        code,
      );
    }
  }
}
