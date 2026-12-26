import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import type { liveEngineTestKit } from './live-engine';
import type { SqliteStoreOptions } from '../../packages/persistence/src/index';
import { FakeClock } from './runtime';
import { newClientRequestId, type GenerationIntent } from '../../packages/contracts/src/index';
import {
  createSceneGenerationInputs,
  planSceneGeneration,
} from '../../packages/contracts/src/studio-generation-plan';
import {
  GenerationPreparationApplication,
  generationIntentHash,
} from '../../packages/application/src/generation-preparation-service';
import {
  GenerationPreparationWorker,
  type PreparationRead,
  type PreparationStageFactory,
  type SourceImageObservation,
} from '../../apps/browser-worker/src/generation-preparation-worker';
import type {
  PreparationRequest,
  ReferenceUploadIntent,
  VerifiedReferenceReceipt,
} from '../../packages/contracts/src/generation-preparation';

export async function preparationFixture(
  kit: ReturnType<typeof liveEngineTestKit>,
  options: { seedReceipt?: boolean; persistence?: SqliteStoreOptions; sceneCount?: number } = {},
) {
  const clock = new FakeClock(),
    h = kit.harness(clock, options.persistence);
  const workspace = await h.application.studioWorkspacesCreate({
    name: 'Synthetic Prepare',
    description: '',
    providerLink: {
      providerId: 'google_flow',
      value: 'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
    },
  });
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const character = await h.application.studioCharactersCreate({
    projectId: workspace.projectId,
    name: 'Synthetic character',
    invariantTraits: 'Synthetic traits',
    mimeType: 'image/png',
    bytesBase64: bytes.toString('base64'),
  });
  const content = await h.application.studioWorkspaceContentsCreate({
    projectId: workspace.projectId,
    contentDate: '2026-11-12',
    title: 'Synthetic content',
    format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
  });
  await h.application.studioScriptImport({
    mode: 'commit',
    contentId: content.id,
    sourceText: JSON.stringify({
      schema_version: 'echoo-script-v1',
      content: { title: 'Synthetic content', summary: 'Synthetic', media_type: 'video' },
      scenes: Array.from({ length: options.sceneCount ?? 1 }, (_, index) => ({
        order: index + 1,
        duration_sec: 8,
        visual_description: 'Synthetic reference shot',
        character_hints: ['Synthetic character'],
        reference_requirements: [],
        storyboard_prompt: 'Synthetic portrait',
      })),
    }),
    strategy: 'replace',
    expectedScriptRevision: 1,
    acceptedCharacterIdsBySceneOrder: Object.fromEntries(
      Array.from({ length: options.sceneCount ?? 1 }, (_, index) => [
        String(index + 1),
        [character.id],
      ]),
    ),
  });
  const current = h.store.getStudioContent(content.id)!,
    script = h.store.getKocScript(content.scriptId)!;
  const profile = h.store.getKocProfile(script.profileId)!,
    reference = h.store.getKocReference(character.canonicalReferenceId)!;
  h.runtimeTruth.providerCapabilities[0]!.capabilities.push({
    mediaType: 'video',
    models: ['Omni 1.2 Flash'],
    aspectRatios: ['9:16', '16:9'],
    resolutions: ['360p', '720p'],
    durations: ['8s'],
    batchCounts: [1],
    spendsMoney: true,
    referenceInputs: [],
    referenceMediaInputs: [],
    allowsMixedReferenceMedia: false,
  });
  const draft = await h.application.studioGenerationDraftSave({
    contentId: content.id,
    sceneOrder: 1,
    targetKind: 'content_result',
    expectedRevision: 0,
    configuration: {
      providerId: 'google_flow',
      model: 'Omni 1.2 Flash',
      aspect: '9:16',
      resolution: '720p',
      duration: '8s',
      videoMode: 'Ingredients',
      batchCount: 1,
      budget: 100,
      promptOverride: null,
      pickedReferenceKeys: [],
      detachedKeys: [],
      referenceSlots: [{ role: 'character', key: reference.id }],
    },
  });
  const draftRow = h.store.getStudioGenerationDraft({
    contentId: content.id,
    sceneOrder: 1,
    targetKind: 'content_result',
  })!;
  const plan = planSceneGeneration(
    createSceneGenerationInputs({
      client: { studioReferenceImageUrl: () => '', studioManagedAssetUrl: () => '' },
      content: current,
      script,
      scene: script.scenes[0]!,
      references: h.store.listKocReferences({ projectId: workspace.projectId }),
      assets: [],
      libraryItems: h.store.listStudioProjectLibrary(workspace.projectId),
      characters: h.store.listStudioCharacters(workspace.projectId),
      providers: h.runtimeTruth.providerCapabilities,
      storyboardFrameLabel: '',
    }),
    draftRow.configuration,
  );
  const intent: GenerationIntent = plan.intent,
    repository = h.store.generationPreparations();
  const link = h.store.getProjectProviderLink(workspace.projectId)!;
  const uploadIntent: ReferenceUploadIntent = {
    version: 1,
    kind: 'reference_upload',
    projectId: workspace.projectId,
    providerId: 'google_flow',
    providerProjectId: link.providerProjectId,
    providerLinkRevision: link.revision,
    source: {
      kind: 'local_managed_asset',
      referenceId: reference.id,
      referenceRevision: reference.revision,
      sha256: reference.assetSha256,
    },
    runtimeInstanceId: 'runtime_preparation',
    attendedPolicyVersion: 1,
    approvalPermitId: 'permit_synthetic',
  };
  let upload = repository.createUpload('upload_synthetic_seed', uploadIntent);
  const seedToken = h.store.acquireChromeOwnership('chrome_synthetic', 'owner_seed', 30000)!;
  upload = repository.claim(upload.id, upload.revision, seedToken);
  const receipt: VerifiedReferenceReceipt = {
    version: 1,
    receiptId: upload.id,
    source: uploadIntent.source,
    mediaType: 'image',
    providerId: 'google_flow',
    providerProjectId: link.providerProjectId,
    runtimeInstanceId: uploadIntent.runtimeInstanceId,
    account: {
      kind: 'attended_project_continuity',
      policyVersion: 1,
      billingAccountVerified: false,
    },
    identity: { kind: 'canonical_hash', value: 'b'.repeat(64) },
    evidenceDigest: 'a'.repeat(64),
    provenance: 'po_authorized_single_upload_observed',
    observedAt: clock.now().toISOString(),
  };
  h.store.releaseChromeOwnershipConfirmed(seedToken);
  // Without a seeded receipt, the Prepare run itself uploads (production mode).
  if (options.seedReceipt !== false) repository.publish(upload.id, upload.revision, receipt);
  else repository.finish(upload.id, upload.revision, 'refused', 'SYNTHETIC_NOT_SEEDED');
  const request: PreparationRequest = {
    clientRequestId: newClientRequestId(),
    expectedIntentDigest: generationIntentHash(intent),
    target: {
      projectId: workspace.projectId,
      contentId: content.id,
      scriptId: script.id,
      sceneOrder: 1,
      kind: 'content_result',
      shot: { kind: 'implicit' },
      contentRevision: current.revision,
      scriptRevision: script.revision,
      profileRevision: profile.revision,
      draftRevision: draftRow.revision,
    },
  };
  const schedule = vi.fn(),
    application = new GenerationPreparationApplication(
      h.store,
      repository,
      () => h.runtimeTruth.providerCapabilities,
      'runtime_preparation',
      () => clock.now().toISOString(),
      async () => bytes,
      schedule,
    );
  const events: string[] = [],
    reads: PreparationRead[] = [];
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  const read: PreparationRead = {
    observed: {
      mediaType: 'video',
      model: 'Omni 1.2 Flash',
      videoMode: 'Ingredients',
      aspectRatio: '9:16',
      resolution: '720p',
      durationSeconds: 8,
      batchCount: 1,
      referenceCount: 1,
      promptDigest: digest(intent.prompt),
      settingsSignatureDigest: digest('synthetic settings'),
      orderedReferenceSignatureDigest: digest(JSON.stringify([digest('synthetic chip')])),
    },
    references: [
      {
        ordinal: 0,
        receipt,
        mediaType: 'image',
        role: 'reference',
        pickerIdentity: receipt.identity,
        gridIdentity: receipt.identity,
        chipFingerprint: digest('synthetic chip'),
        chipCorrelation: {
          kind: 'observed_selection_to_chip',
          evidenceDigest: digest('synthetic correlation'),
          extractorVersion: 1,
        },
        providerTypedImage: true,
        imageReady: true,
        videoReady: false,
      },
    ],
    quote: { unit: 'credits', amount: 20, authorizedCeiling: 100 },
  };
  const hooks = {
    beforeStep: (step: string) => void step,
    read: (_sample: number, value: PreparationRead) => value,
    releaseConfirmed: true,
    url: link.providerProjectUrl,
    headless: false,
    upload: (bytes: Uint8Array): SourceImageObservation => ({
      sourceSha256: createHash('sha256').update(bytes).digest('hex'),
      evidenceDigest: 'e'.repeat(64),
      image: {
        identity: receipt.identity,
        settled: true,
        providerTypedImage: true,
        imageReady: true,
        videoReady: false,
      },
    }),
  };
  let attached: VerifiedReferenceReceipt | undefined;
  const factory: PreparationStageFactory = {
    async open() {
      if (hooks.headless) {
        const error = new Error('CHROME_NOT_ECHOO_OWNED');
        Object.assign(error, { code: 'CHROME_NOT_ECHOO_OWNED' });
        throw error;
      }
      const chrome = h.store.acquireChromeOwnership('chrome_synthetic', 'owner_prepare', 30000)!;
      if (!chrome) throw new Error('synthetic busy');
      let closed = false;
      const step = (name: string) => {
        hooks.beforeStep(name);
        events.push(name);
      };
      return {
        chrome,
        ownedTabNonce: 'tab_synthetic',
        port: {
          ownedTabUrl: async () => {
            step('url');
            return hooks.url;
          },
          assertAttendedSession: async () => {
            step('session');
          },
          proveEmptyComposer: async () => {
            step('empty');
          },
          uploadImageOnce: async (bytes: Uint8Array) => {
            step('upload');
            return hooks.upload(bytes);
          },
          attachVerifiedExistingImage: async (used: VerifiedReferenceReceipt) => {
            step('attach');
            attached = used;
          },
          configureSavedIntentOnce: async () => {
            step('configure');
          },
          readExactTupleAndQuote: async () => {
            step('read');
            clock.advance(1);
            const base = structuredClone(read);
            if (attached) base.references[0].receipt = attached;
            const value = hooks.read(reads.length, base);
            reads.push(value);
            return value;
          },
          closeOwnedTab: async () => {
            if (!closed) {
              step('close');
              closed = true;
            }
          },
        },
        release: async () => {
          step('release');
          return hooks.releaseConfirmed && h.store.releaseChromeOwnershipConfirmed(chrome)
            ? { kind: 'released' as const, token: chrome, confirmedAt: clock.now().toISOString() }
            : { kind: 'unconfirmed' as const };
        },
      };
    },
  };
  const worker = new GenerationPreparationWorker(
    repository,
    application,
    factory,
    () => clock.now().toISOString(),
    () => clock.now().getTime(),
  );
  return {
    h,
    clock,
    repository,
    application,
    worker,
    factory,
    request,
    intent,
    receipt,
    reference,
    workspace,
    content: current,
    script,
    profile,
    draft,
    draftRow,
    schedule,
    events,
    reads,
    read,
    hooks,
  };
}
