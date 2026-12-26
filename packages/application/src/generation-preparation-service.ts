import { createHash } from 'node:crypto';
import {
  generationPreparationRequestSchema,
  generationPreparationGetSchema,
  generationPreparationCancelSchema,
  preparedSnapshotSchema,
  type ApplicationPersistencePort,
} from '../../contracts/src/index';
import { canonicalGenerationIntent } from '../../contracts/src/live-execution';
import {
  createSceneGenerationInputs,
  planSceneGeneration,
} from '../../contracts/src/studio-generation-plan';
import {
  providerReferenceCapabilityMatch,
  type ProviderCapabilityView,
} from '../../contracts/src/studio';
import {
  canonicalPreparationJson,
  PREPARATION_BINDING_INVALID,
  PreparationError,
  PREPARATION_READY_TTL_MS,
  preparationRefusalView,
  type FrozenPreparationRequest,
  type GenerationPreparationView,
  type ManagedPreparationSource,
  type PreparationBinding,
  type PreparationCancel,
  type PreparationGet,
  type PreparationRecord,
  type PreparationRequest,
  type PreparedSnapshot,
  type StudioGenerationPreparationServices,
  type VerifiedReferenceReceipt,
} from '../../contracts/src/generation-preparation';

export const hashPreparationValue = (domain: string, value: unknown): string =>
  createHash('sha256')
    .update(`echoo:${domain}:v1\n${canonicalPreparationJson(value)}`, 'utf8')
    .digest('hex');
export const generationIntentHash = (intent: PreparedSnapshot['intent']): string =>
  createHash('sha256').update(canonicalGenerationIntent(intent), 'utf8').digest('hex');

export interface PreparationApplicationRepository {
  require(id: string): PreparationRecord;
  findClient(clientRequestId: string): PreparationRecord | null;
  findUpload(
    projectId: string,
    providerProjectId: string,
    sha256: string,
  ): PreparationRecord | null;
  createGeneration(frozen: FrozenPreparationRequest): PreparationRecord;
  cancel(id: string, expectedRevision: number): PreparationRecord;
  isBound(id: string): boolean;
}

const same = (left: unknown, right: unknown): boolean =>
  canonicalPreparationJson(left) === canonicalPreparationJson(right);
const sha256Text = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');
const durationSeconds = (duration: string): number => Number(duration.replace(/s$/u, ''));

/**
 * Every duplicated snapshot field must agree with the immutable frozen request and the durable row
 * (E1 §4 rule 2/4). A snapshot is evidence of what Flow showed for *this* frozen input; it never
 * re-defines that input. Any disagreement is a binding failure, never a repair.
 */
export function assertSnapshotMatchesFrozen(
  snapshot: PreparedSnapshot,
  frozen: FrozenPreparationRequest,
  row: PreparationRecord,
  receipt: VerifiedReferenceReceipt | null,
): void {
  const invalid = (): never => {
    throw new PreparationError(PREPARATION_BINDING_INVALID);
  };
  if (!preparedSnapshotSchema.safeParse(snapshot).success) invalid();
  const settings = frozen.intent.settings;
  const [proof] = snapshot.references;
  const stage = snapshot.preparationStage;
  const observed = snapshot.observed;
  if (
    snapshot.version !== 1 ||
    snapshot.preparationId !== row.id ||
    snapshot.runtimeInstanceId !== frozen.runtimeInstanceId ||
    snapshot.runtimeInstanceId !== row.runtimeInstanceId ||
    !same(snapshot.target, frozen.request.target) ||
    snapshot.draftStorage !== frozen.draftStorage ||
    snapshot.sceneInputDigest !== frozen.sceneInputDigest ||
    snapshot.profileId !== frozen.profileId ||
    snapshot.providerId !== frozen.providerId ||
    snapshot.providerProjectId !== frozen.providerProjectId ||
    snapshot.providerLinkRevision !== frozen.providerLinkRevision ||
    !same(snapshot.intent, frozen.intent) ||
    snapshot.intentDigest !== frozen.intentDigest ||
    generationIntentHash(snapshot.intent) !== snapshot.intentDigest ||
    !proof ||
    snapshot.references.length !== 1 ||
    !receipt ||
    !same(proof.receipt, receipt) ||
    !same(receipt.source, frozen.source) ||
    !same(proof.pickerIdentity, receipt.identity) ||
    !same(proof.gridIdentity, receipt.identity)
  )
    invalid();
  if (
    settings.mediaType !== 'video' ||
    observed.model !== settings.model ||
    observed.videoMode !== settings.videoMode ||
    observed.aspectRatio !== settings.aspectRatio ||
    observed.resolution !== settings.resolution ||
    observed.batchCount !== settings.batchCount ||
    observed.durationSeconds !== durationSeconds(settings.duration) ||
    observed.promptDigest !== sha256Text(frozen.intent.prompt) ||
    snapshot.quote.authorizedCeiling !== frozen.intent.authorizedCreditBudget ||
    snapshot.quote.amount > snapshot.quote.authorizedCeiling ||
    snapshot.quote.observedAt !== observed.secondReadAt ||
    snapshot.preparedAt !== observed.secondReadAt ||
    !same(stage.chrome, row.claim) ||
    stage.projectIdFromOwnedUrl !== frozen.providerProjectId
  )
    invalid();
  // Ordered, absolute: claim → first read < second read ≤ tab close ≤ release ≤ publication, and
  // the validity is exactly the approved interval from the second complete read.
  const at = (value: string | null): number => (value === null ? Number.NaN : Date.parse(value));
  const expectedExpiry = at(observed.secondReadAt) + PREPARATION_READY_TTL_MS;
  if (
    !(at(row.startedAt) <= at(observed.firstReadAt)) ||
    !(at(observed.firstReadAt) < at(observed.secondReadAt)) ||
    !(at(observed.secondReadAt) <= at(stage.tabClosedAt)) ||
    !(at(stage.tabClosedAt) <= at(stage.ownershipReleasedAt)) ||
    !(at(stage.ownershipReleasedAt) <= at(row.finishedAt)) ||
    at(snapshot.expiresAt) !== expectedExpiry ||
    row.expiresAt !== snapshot.expiresAt ||
    !(at(row.finishedAt) < at(snapshot.expiresAt))
  )
    invalid();
}

/** Local saved-state resolver. No provider discovery, browser, upload or approval authority. */
export class GenerationPreparationApplication implements StudioGenerationPreparationServices {
  /** Highest server time this runtime has observed; a lower reading is a clock rollback. */
  private clockHighWater = Number.NEGATIVE_INFINITY;

  public constructor(
    private readonly store: ApplicationPersistencePort,
    private readonly repository: PreparationApplicationRepository,
    private readonly providers: () => ProviderCapabilityView[],
    public readonly runtimeInstanceId: string,
    private readonly now: () => string,
    private readonly readSource: (source: ManagedPreparationSource) => Promise<Uint8Array>,
    private readonly schedule?: (id: string) => void,
  ) {}

  /** Server UTC, refusing a reading earlier than one already used by this runtime. */
  private currentTime(): string {
    const value = this.now();
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed) || parsed < this.clockHighWater)
      throw new PreparationError('PREPARATION_CLOCK_INVALID');
    this.clockHighWater = parsed;
    return value;
  }

  /** An unadvertised single-image Omni route is decided by its existing Prepare read-back. */
  public productionReferenceVerification(input: PreparationRequest): 'catalog' | 'prepare' {
    const { intent } = this.resolve(input);
    const route = this.providers()
      .find(({ id }) => id === 'google_flow')
      ?.capabilities.find(
        (capability) =>
          capability.mediaType === intent.settings.mediaType &&
          capability.models.includes(intent.settings.model),
      );
    if (providerReferenceCapabilityMatch(route, intent.references).available) return 'catalog';
    if (route && !route.referenceMediaInputs?.length) return 'prepare';
    throw new PreparationError('PRODUCTION_REFERENCE_CAPABILITY_UNAVAILABLE');
  }

  public resolve(input: PreparationRequest): FrozenPreparationRequest {
    const target = input.target;
    const content = this.store.getStudioContent(target.contentId);
    const script = this.store.getKocScript(target.scriptId);
    const profile = script ? this.store.getKocProfile(script.profileId) : null;
    const link = this.store.getProjectProviderLink(target.projectId);
    if (
      !content ||
      !script ||
      !profile ||
      !link ||
      content.projectId !== target.projectId ||
      content.scriptId !== script.id ||
      script.projectId !== target.projectId ||
      content.revision !== target.contentRevision ||
      script.revision !== target.scriptRevision ||
      profile.revision !== target.profileRevision ||
      link.providerId !== 'google_flow'
    )
      throw new PreparationError('PREPARATION_INPUT_CHANGED');
    const scene = script.scenes.find((x) => x.order === target.sceneOrder);
    const detail = content.sceneDetails?.[String(target.sceneOrder)];
    const explicitShotId = target.shot.kind === 'explicit' ? target.shot.shotId : null;
    const shot =
      explicitShotId === null ? null : detail?.shots?.find((x) => x.shotId === explicitShotId);
    if (
      !scene ||
      (target.shot.kind === 'implicit' && detail?.shots?.length) ||
      (target.shot.kind === 'explicit' &&
        (!shot || shot.archivedAt || shot.contentRevision !== target.shot.contentRevision))
    )
      throw new PreparationError('PREPARATION_INPUT_CHANGED');
    const draft = this.store.getStudioGenerationDraft({
      contentId: target.contentId,
      sceneOrder: target.sceneOrder,
      targetKind: 'content_result',
      ...(shot ? { shotId: shot.shotId } : {}),
    });
    if (draft?.revision !== target.draftRevision)
      throw new PreparationError('PREPARATION_INPUT_CHANGED');
    const references = this.store.listKocReferences({ projectId: target.projectId });
    const assets = this.store.listAssets(target.projectId);
    const plan = planSceneGeneration(
      createSceneGenerationInputs({
        client: { studioReferenceImageUrl: () => '', studioManagedAssetUrl: () => '' },
        content,
        script,
        scene,
        ...(shot ? { shot } : {}),
        references,
        assets,
        libraryItems: this.store.listStudioProjectLibrary(target.projectId),
        characters: this.store.listStudioCharacters(target.projectId),
        providers: this.providers(),
        storyboardFrameLabel: '',
      }),
      draft.configuration,
    );
    const intent = plan.intent;
    const [reference] = intent.references;
    if (
      intent.settings.mediaType !== 'video' ||
      intent.settings.model !== 'Omni 1.2 Flash' ||
      intent.settings.videoMode !== 'Ingredients' ||
      intent.settings.batchCount !== 1 ||
      intent.references.length !== 1 ||
      reference?.mediaType !== 'image' ||
      reference.kind === 'provider_asset' ||
      intent.authorizedCreditBudget <= 0 ||
      plan.refusals.some((x) => x !== 'references')
    )
      throw new PreparationError('PREPARATION_SCOPE_UNSUPPORTED');
    const intentDigest = generationIntentHash(intent);
    if (intentDigest !== input.expectedIntentDigest)
      throw new PreparationError('PREPARATION_INPUT_CHANGED');
    const source: ManagedPreparationSource =
      reference.kind === 'managed_asset'
        ? { kind: reference.kind, assetId: reference.assetId, sha256: reference.sha256 }
        : {
            kind: reference.kind,
            referenceId: reference.referenceId,
            referenceRevision: reference.referenceRevision,
            sha256: reference.sha256,
          };
    // Production mode: no receipt yet is not a refusal — Prepare uploads the image itself.
    const receipt = this.receiptFor(target.projectId, link.providerProjectId, source);
    const frame = detail?.storyboardFrame;
    const sceneInput = {
      scene,
      detail: detail
        ? {
            title: detail.title,
            characterHints: detail.characterHints,
            dialogue: detail.dialogue,
            voiceOver: detail.voiceOver,
            onScreenText: detail.onScreenText,
            camera: detail.camera,
            audioNotes: detail.audioNotes,
            storyboardPrompt: detail.storyboardPrompt,
            generationNotes: detail.generationNotes,
            durationCompatibility: detail.durationCompatibility,
            requirements: detail.referenceRequirements,
            frame: frame
              ? {
                  assetId: frame.assetId,
                  sha256: assets.find((x) => x.id === frame.assetId)?.sha256 ?? null,
                }
              : null,
          }
        : null,
      shot: shot
        ? {
            shotId: shot.shotId,
            contentRevision: shot.contentRevision,
            visualDescription: shot.visualDescription,
            camera: shot.camera,
            dialogue: shot.dialogue,
            voiceOver: shot.voiceOver,
            onScreenText: shot.onScreenText,
            storyboardPrompt: shot.storyboardPrompt,
            generationNotes: shot.generationNotes,
            durationSeconds: shot.durationSeconds,
            frame: shot.storyboardFrame?.assetId ?? null,
          }
        : null,
    };
    return {
      version: 1,
      request: input,
      draftStorage: shot && !shot.isPrimary ? 'shot' : 'scene_primary',
      sceneInputDigest: hashPreparationValue('preparation-scene-input', sceneInput),
      profileId: profile.id,
      providerId: 'google_flow',
      providerProjectId: link.providerProjectId,
      providerLinkRevision: link.revision,
      runtimeInstanceId: this.runtimeInstanceId,
      intent,
      intentDigest,
      source,
      receipt,
    };
  }

  /** The usable receipt for these exact bytes in this Flow project, from any runtime, or null. */
  public receiptFor(
    projectId: string,
    providerProjectId: string,
    source: ManagedPreparationSource,
  ): VerifiedReferenceReceipt | null {
    const row = this.repository.findUpload(projectId, providerProjectId, source.sha256);
    const receipt =
      row?.state === 'ready' ? (row.snapshot as VerifiedReferenceReceipt | null) : null;
    return receipt?.providerProjectId === providerProjectId && same(receipt.source, source)
      ? receipt
      : null;
  }

  public currentReceipt(frozen: FrozenPreparationRequest): VerifiedReferenceReceipt | null {
    return this.receiptFor(
      frozen.request.target.projectId,
      frozen.providerProjectId,
      frozen.source,
    );
  }

  /** The managed bytes, re-hashed against the frozen SHA-256 on every read. */
  public async sourceBytes(frozen: FrozenPreparationRequest): Promise<Uint8Array> {
    const bytes = await this.readSource(frozen.source);
    if (createHash('sha256').update(bytes).digest('hex') !== frozen.source.sha256)
      throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
    return bytes;
  }

  public async verifySource(frozen: FrozenPreparationRequest): Promise<void> {
    await this.sourceBytes(frozen);
  }

  public assertCurrent(row: PreparationRecord): FrozenPreparationRequest {
    if (row.recordKind !== 'generation') throw new PreparationError('PREPARATION_NOT_FOUND');
    if (row.runtimeInstanceId !== this.runtimeInstanceId)
      throw new PreparationError('PREPARATION_RUNTIME_CHANGED');
    const frozen = row.request as FrozenPreparationRequest;
    // The receipt is looked up live (Prepare may have uploaded since); everything else is frozen.
    if (!same({ ...this.resolve(frozen.request), receipt: null }, { ...frozen, receipt: null }))
      throw new PreparationError('PREPARATION_INPUT_CHANGED');
    return frozen;
  }

  /**
   * The one eligibility predicate for a Prepare binding, reused by approval, presence, decision,
   * enqueue and paid replay. It never writes and never extends validity.
   */
  public assertBinding(
    binding: PreparationBinding,
    intent?: PreparedSnapshot['intent'],
  ): PreparedSnapshot {
    const row = this.repository.require(binding.id);
    if (row.recordKind !== 'generation') throw new PreparationError(PREPARATION_BINDING_INVALID);
    const now = this.currentTime();
    // Durable timestamps are server-written and monotonic per row; reading "now" earlier than any
    // of them means the clock moved backwards.
    if (now < row.updatedAt || now < row.createdAt)
      throw new PreparationError('PREPARATION_CLOCK_INVALID');
    const frozen = this.assertCurrent(row);
    if (row.state === 'cancelled' || row.cancelRequested)
      throw new PreparationError('PREPARATION_CANCELLED');
    if (row.state === 'expired') throw new PreparationError('PREPARATION_EXPIRED');
    if (row.state === 'invalidated')
      throw new PreparationError(row.refusalCode ?? 'PREPARATION_INPUT_CHANGED');
    if (row.state !== 'ready' || row.snapshotDigest !== binding.digest || !row.snapshot)
      throw new PreparationError(PREPARATION_BINDING_INVALID);
    if (!row.expiresAt || now >= row.expiresAt) throw new PreparationError('PREPARATION_EXPIRED');
    const snapshot = row.snapshot as PreparedSnapshot;
    if (hashPreparationValue('prepared-generation', snapshot) !== binding.digest)
      throw new PreparationError(PREPARATION_BINDING_INVALID);
    assertSnapshotMatchesFrozen(snapshot, frozen, row, this.currentReceipt(frozen));
    if (now < snapshot.preparedAt) throw new PreparationError('PREPARATION_CLOCK_INVALID');
    if (intent && generationIntentHash(intent) !== snapshot.intentDigest)
      throw new PreparationError(PREPARATION_BINDING_INVALID);
    return snapshot;
  }

  private view(row: PreparationRecord): GenerationPreparationView {
    if (
      row.recordKind !== 'generation' ||
      row.state === 'uncertain' ||
      row.state === 'reconciled_absent'
    )
      throw new PreparationError('PREPARATION_NOT_FOUND');
    let eligibility: GenerationPreparationView['eligibility'] = 'not_ready';
    let code = row.refusalCode;
    if (row.state === 'ready' && row.snapshotDigest && this.repository.isBound(row.id)) {
      // A paid job owns it now; validity is no longer a question this view answers.
      eligibility = 'bound';
    } else if (row.state === 'ready' && row.snapshotDigest) {
      try {
        this.assertBinding({ id: row.id, digest: row.snapshotDigest });
        eligibility = 'eligible';
      } catch (error) {
        code = error instanceof PreparationError ? error.code : 'PREPARATION_INPUT_CHANGED';
        eligibility = code === 'PREPARATION_EXPIRED' ? 'expired' : 'invalidated';
      }
    } else if (row.state === 'queued' || row.state === 'running') {
      try {
        this.assertCurrent(row);
      } catch (error) {
        code = error instanceof PreparationError ? error.code : 'PREPARATION_INPUT_CHANGED';
        eligibility = 'invalidated';
      }
    } else {
      eligibility = row.state === 'expired' ? 'expired' : 'invalidated';
    }
    const snapshot = row.snapshot as PreparedSnapshot | null;
    return {
      contractVersion: 1,
      id: row.id,
      revision: row.revision,
      state: row.state,
      cancelRequested: row.cancelRequested,
      target: (row.request as FrozenPreparationRequest).request.target,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      expiresAt: row.expiresAt,
      eligibility,
      refusal: code ? preparationRefusalView(code) : null,
      review:
        snapshot && row.snapshotDigest
          ? {
              binding: { id: row.id, digest: row.snapshotDigest },
              intent: snapshot.intent,
              providerProjectId: snapshot.providerProjectId,
              providerLinkRevision: snapshot.providerLinkRevision,
              exactQuote: snapshot.quote.amount,
              authorizedCeiling: snapshot.quote.authorizedCeiling,
              preparedAt: snapshot.preparedAt,
              expiresAt: snapshot.expiresAt,
            }
          : null,
    };
  }

  public async studioGenerationPreparationRequest(
    input: PreparationRequest,
  ): Promise<GenerationPreparationView> {
    const parsed = generationPreparationRequestSchema.safeParse(input);
    if (!parsed.success) throw new PreparationError('INVALID_INPUT');
    const old = this.repository.findClient(parsed.data.clientRequestId);
    if (old) {
      // Same identity and input returns the original resource without resolving or scheduling
      // anything again, even if current rows moved; a different input is a conflict.
      if (
        old.recordKind !== 'generation' ||
        !same((old.request as FrozenPreparationRequest).request, parsed.data)
      )
        throw new PreparationError('CLIENT_REQUEST_CONFLICT');
      return this.view(old);
    }
    if (!this.schedule) throw new PreparationError('PREPARATION_UNAVAILABLE');
    const frozen = this.resolve(parsed.data);
    await this.verifySource(frozen);
    // Re-resolve after byte I/O; no stale metadata is committed across an await.
    if (!same(this.resolve(parsed.data), frozen))
      throw new PreparationError('PREPARATION_INPUT_CHANGED');
    const created = this.repository.createGeneration(frozen);
    this.schedule(created.id);
    return this.view(created);
  }

  public async studioGenerationPreparationGet(
    input: PreparationGet,
  ): Promise<GenerationPreparationView> {
    const parsed = generationPreparationGetSchema.safeParse(input);
    if (!parsed.success) throw new PreparationError('INVALID_INPUT');
    return this.view(this.repository.require(parsed.data.id));
  }

  public async studioGenerationPreparationCancel(
    input: PreparationCancel,
  ): Promise<GenerationPreparationView> {
    const parsed = generationPreparationCancelSchema.safeParse(input);
    if (!parsed.success) throw new PreparationError('INVALID_INPUT');
    return this.view(this.repository.cancel(parsed.data.id, parsed.data.expectedRevision));
  }
}
