import { claimLiveForTest, injectedChromeBroker } from '../helpers/live-ownership';
import {
  OMNI_1_2_DURATION_RANGE,
  providerDurationValues,
} from '../../packages/contracts/src/studio';
import type { CdpConnectionBroker } from '../../apps/browser-worker/src/cdp-broker';
import { createHash } from 'node:crypto';
import { fork } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EchooApplication,
  HumanDecisionApplication,
  LiveExecutionApplication,
} from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { DeterministicFakeAdapter } from '../../packages/adapters/src/index';
import {
  ADAPTER_DEFINITE_FAILURE,
  ADAPTER_DEFINITE_SUCCESS,
  ADAPTER_UNCERTAIN,
  canonicalGenerationIntent,
  generationSettingsSchema,
  ACTION_ATTEMPT_DEADLINE_MILLISECONDS,
  DETERMINISTIC_FAKE,
  deriveIdempotencyKey,
  executionClasses,
  FIRST_LIVE_SLICE_SCOPE,
  isLiveExecutionClass,
  jobOrigins,
  LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS,
  LIVE_APPROVAL_ALREADY_SPENT,
  LIVE_APPROVAL_REQUIRED,
  LIVE_APPROVAL_SNAPSHOT_MISMATCH,
  LIVE_AUTHORIZATION_STALE,
  LIVE_GENERATIONS_PER_JOB,
  LIVE_GOOGLE_FLOW,
  LIVE_LOCATOR_UNVERIFIED,
  LIVE_ORIGIN_FORBIDDEN,
  LIVE_PRESENCE_PROOF_REQUIRED,
  LIVE_PROJECT_CONTEXT_MISMATCH,
  LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
  LIVE_REFERENCE_CAPABILITY_UNAVAILABLE,
  LIVE_REFERENCE_IDENTITY_NOT_DURABLE,
  LIVE_RELEASE_ALREADY_RELEASED,
  LIVE_RELEASE_NOT_RELEASABLE_JOB,
  LIVE_RELEASE_OUTCOME_UNCERTAIN,
  LIVE_RELEASE_PROVIDER_EXECUTION_PRESENT,
  LIVE_RELEASE_PROVIDER_RESULT_PRESENT,
  STUDIO_RETRY_SNAPSHOT_MOVED,
  STUDIO_RETRY_PREDECESSOR_INVALID,
  STUDIO_SHOT_TARGET_CONFLICT,
  projectSceneJobs,
  studioMediaTypeFromMime,
  canonicalStudioRetrySnapshot,
  projectStudioJob,
  studioJobActions,
  studioJobDuration,
  LIVE_PROVIDER,
  LIVE_SPEND_CAP_EXCEEDED,
  LIVE_SURFACE,
  LIVE_TARGET_SUBMIT,
  LOCATOR_PROMOTION_UNVERIFIED,
  mayOriginateLiveAction,
  newClientRequestId,
  PREFLIGHT_STALE,
  PREFLIGHT_BLOCKED,
  PersistenceConflictError,
  REQUEST_SUCCEEDED,
  REQUEST_IN_FLIGHT,
  REQUEST_UNCERTAIN,
  canReexecuteRequest,
  type ApprovalSummary,
  type CandidateObservation,
  type GenerationIntent,
  type ProviderAssetInventoryView,
  type ProviderCapabilityView,
} from '../../packages/contracts/src/index';
import { MCP_TOOL_SPECS } from '../../packages/mcp-contracts/src/index';
import { McpToolRouter } from '../../packages/mcp-contracts/src/index';
import {
  SqliteStore,
  type LeaseClaim,
  type SqliteStoreOptions,
} from '../../packages/persistence/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { FakeWorker } from '../../apps/worker/src/worker';
import {
  batchAttributionUnproven,
  LiveGoogleFlowWorker,
  type LiveWorkerPolicyPort,
} from '../../apps/browser-worker/src/live-worker';
import { liveWorkerPolicyFor } from '../../apps/control-plane/src/runtime';
import { GOOGLE_FLOW_EXPECTED_SUBMIT } from '../../apps/browser-worker/src/google-flow-surface';
import {
  nextGoogleFlowCandidateVersion,
  seedGoogleFlowLocatorCandidate,
} from '../../apps/browser-worker/src/google-flow-bootstrap';
import type {
  CountingLiveProviderSession,
  LiveGenerationOutcome,
} from '../../apps/browser-worker/src/live-session';
import type { DomProbe } from '../../apps/browser-worker/src/resolution';
import { FakeClock, RecordingPresenceChannel } from '../helpers/runtime';
import {
  classifyLiveExposure,
  LiveExecutionAccountingService,
} from '../../packages/application/src/live-exposure';
import { LiveWorkerSupervisor } from '../../apps/browser-worker/src/live-supervisor';
import { LiveLaunchGate } from '../../apps/browser-worker/src/launch-gate';
import { ManualLiveScheduler } from '../helpers/manual-live-scheduler';
import { ProjectMediaExporter } from '../../apps/control-plane/src/project-export';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

const LEASE_MILLISECONDS = LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS * 4;

type ProviderLibraryEntry = Pick<
  ProviderAssetInventoryView,
  'providerAssetId' | 'mediaKind' | 'stableLabel' | 'canonicalMediaUrl'
>;

const FLOW_CAPABILITY: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    {
      mediaType: 'image',
      aspectRatios: ['9:16', '16:9', '4:3', '1:1', '3:4'],
      durations: [],
      resolutions: [],
      models: ['Nano Banana 2', 'Nano Banana Pro'],
      batchCounts: [1, 2, 3, 4],
      spendsMoney: false,
      referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
      referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 10 }],
      allowsMixedReferenceMedia: false,
    },
    {
      mediaType: 'video',
      aspectRatios: ['9:16', '16:9'],
      durations: ['4s', '6s', '8s', '10s'],
      resolutions: ['360p', '720p'],
      models: ['Omni 1.2 Flash'],
      batchCounts: [1, 2, 3, 4],
      spendsMoney: true,
      referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
      referenceMediaInputs: [
        { mediaType: 'image', role: 'reference', maxCount: 5 },
        { mediaType: 'video', role: 'reference', maxCount: 1 },
      ],
      allowsMixedReferenceMedia: true,
    },
    {
      mediaType: 'video',
      aspectRatios: ['9:16', '16:9'],
      durations: ['4s', '6s', '8s'],
      resolutions: ['720p'],
      models: ['Veo 3.1 - Lite'],
      batchCounts: [1, 2, 3, 4],
      spendsMoney: true,
      referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
      referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 3 }],
      allowsMixedReferenceMedia: false,
    },
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};

/** What the registry says the submit control is. Shared by the plan and by the probe below. */
const submitObservation = (elementKey: string): CandidateObservation => ({
  elementKey,
  role: GOOGLE_FLOW_EXPECTED_SUBMIT.role,
  accessibleName: GOOGLE_FLOW_EXPECTED_SUBMIT.accessibleName,
  stableAttributes: { 'aria-disabled': 'false' },
  nearbyLabels: GOOGLE_FLOW_EXPECTED_SUBMIT.nearbyLabels,
  ancestorSignature: GOOGLE_FLOW_EXPECTED_SUBMIT.ancestorSignature,
  interactionType: GOOGLE_FLOW_EXPECTED_SUBMIT.interactionType,
});

/**
 * M04A. The first live Google Flow slice, exercised entirely offline.
 *
 * Every test here runs with a scripted provider session, no browser, and no network. That is
 * deliberate and it is the whole division of labour with the two live specs under `tests/e2e`:
 * what is under test *here* is the safety architecture — provenance, approval binding, presence,
 * the spend cap, the ledger, the deadline, the ladder — and every one of those is decided by the
 * ordering of durable writes rather than by which browser performs the click. A suite that needed a
 * Google account to prove that a fake job cannot go live would be a suite nobody could run.
 *
 * The invariants pinned here:
 *
 *   * a job created through `fake_jobs_enqueue` is **structurally** unable to reach the live path,
 *     with the live flag on, for ever (D-087);
 *   * nothing is submitted without an approval bound to the exact content, decided by a person who
 *     spent a presence proof;
 *   * one live job buys at most one generation, and the ceiling is durable;
 *   * every ambiguous observation is `uncertain`, and no automatic path retries it;
 *   * a surface that has changed stops the run before anything is touched.
 */
describe('first live Google Flow slice', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-live-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  function harness(
    clock: ConstructorParameters<typeof SqliteStore>[1] = new FakeClock(),
    options: SqliteStoreOptions = {},
  ) {
    const root = temporaryRoot();
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'), clock, options);
    let closed = false;
    cleanups.push(() => {
      if (closed) return;
      closed = true;
      store.close();
    });
    const presence = new RecordingPresenceChannel();
    const assets = new ManagedAssetStore(path.join(root, 'assets'));
    const runtimeTruth = {
      liveProviderSupported: true,
      billableActionsSupported: true,
      networkProvidersEnabled: true,
      billableActionsEnabled: true,
      providerCapabilities: [structuredClone(FLOW_CAPABILITY)],
    };
    return {
      root,
      clock,
      store,
      presence,
      assets,
      runtimeTruth,
      application: new EchooApplication(store, assets, runtimeTruth),
      decisions: new HumanDecisionApplication(store, clock, presence, undefined, runtimeTruth),
      live: new LiveExecutionApplication(store, runtimeTruth),
    };
  }

  type Harness = ReturnType<typeof harness>;

  const profileFields = (profileName: string) => ({
    profileName,
    platform: 'TikTok',
    language: 'vi',
    aspectRatio: '9:16',
    speakingVoice: '',
    targetAudience: 'Vietnamese women 20-30',
    channelTopics: ['skincare'],
    tone: 'Friendly',
    callToAction: 'Follow for more',
    brandRules: [],
    prohibitedClaims: [],
  });

  const scene = (order: number) => ({
    order,
    description: `Scene ${String(order)} action`,
    durationSeconds: 5,
  });

  const summary = (reportId: string, credits: number): ApprovalSummary => ({
    scriptRevision: 1,
    profileRevision: 1,
    sceneCount: 2,
    referenceCount: 0,
    capabilityCount: 1,
    estimatedCredits: credits,
    preflightVerdict: 'ready',
    preflightReportId: reportId,
  });

  function generationIntent(
    h: Harness,
    seed: Awaited<ReturnType<typeof seededScript>>,
    overrides: Partial<GenerationIntent> = {},
  ): GenerationIntent {
    const script = h.store.getKocScript(seed.script.id);
    if (!script) throw new Error('seeded script missing');
    const references = script.referenceIds.map((referenceId) => {
      const reference = h.store.getKocReference(referenceId);
      if (!reference) throw new Error('seeded reference missing');
      const mediaType = studioMediaTypeFromMime(reference.mimeType);
      if (!mediaType) throw new Error('seeded reference media type unsupported');
      return {
        kind: 'local_managed_asset' as const,
        referenceId: reference.id,
        referenceRevision: reference.revision,
        sha256: reference.assetSha256,
        mediaType,
        role: 'reference' as const,
      };
    });
    return {
      prompt: `Generate ${script.title}`,
      settings: {
        mediaType: 'video',
        model: 'Omni 1.2 Flash',
        aspectRatio: seed.profile.aspectRatio === '16:9' ? '16:9' : '9:16',
        resolution: '720p',
        duration: '8s',
        batchCount: 1,
      },
      references,
      outputDelivery: 'provider_original',
      authorizedCreditBudget: 0,
      ...overrides,
    };
  }

  /**
   * Promotes a version-1 locator for the live submit control the way a deployment would: a
   * candidate, then regression **observations**, then promotion. There is deliberately no path that
   * writes `is_last_known_good` directly, so a test cannot shortcut what production cannot (D-079).
   */
  function promoteLiveSubmitLocator(store: SqliteStore): number {
    const version = nextGoogleFlowCandidateVersion(store);
    seedGoogleFlowLocatorCandidate(store, version);
    store.recordLocatorRegression({
      provider: LIVE_PROVIDER,
      surface: LIVE_SURFACE,
      targetKey: LIVE_TARGET_SUBMIT,
      candidateVersion: version,
      fixtureKey: 'observed_compose',
      controlKind: 'positive',
      intendedElementKey: 'flow_submit',
      selectedElementKey: 'flow_submit',
    });
    store.recordLocatorRegression({
      provider: LIVE_PROVIDER,
      surface: LIVE_SURFACE,
      targetKey: LIVE_TARGET_SUBMIT,
      candidateVersion: version,
      fixtureKey: 'observed_ambiguous',
      controlKind: 'negative',
      intendedElementKey: 'flow_submit',
      selectedElementKey: null,
    });
    store.promoteLocator({
      provider: LIVE_PROVIDER,
      surface: LIVE_SURFACE,
      targetKey: LIVE_TARGET_SUBMIT,
      version,
      correlationId: 'corr_promote_live',
    });
    return version;
  }

  /** A probe reporting one candidate that exactly matches the registry description. */
  const resolvingProbe = (elementKey = 'flow_submit'): DomProbe => ({
    probeExact: async () => [submitObservation(elementKey)],
    probeDescriptor: async () => [submitObservation(elementKey)],
  });

  /**
   * A probe reporting a page that no longer looks like the one anybody verified: two controls that
   * describe identically, so the ladder cannot say which one spends money.
   */
  const driftedProbe = (): DomProbe => {
    const twins = [
      { ...submitObservation('flow_submit_a'), accessibleName: 'Go' },
      { ...submitObservation('flow_submit_b'), accessibleName: 'Go' },
    ];
    return { probeExact: async () => twins, probeDescriptor: async () => twins };
  };

  /**
   * A scripted live session honouring the same contract the Playwright one does: it resolves the
   * consequential control before anything is typed, awaits `beforeConsequentialAction`, resolves
   * the current control again, marks the side-effect boundary, and reports acceptance separately
   * from success.
   *
   * `submissions` counts what would have been sent to Google. Several tests assert it is `0`, and
   * that number is the whole point of the milestone.
   */
  /**
   * Synthetic ISO-BMFF bytes that differ per provider output.
   *
   * Distinct per identity rather than per index, because two outputs of two different jobs are two
   * different videos — and the durable layer now refuses an acquired file whose SHA-256 already
   * belongs to another job. A fixture that produced identical bytes for unrelated jobs would be
   * asserting a misattribution.
   */
  function syntheticMedia(providerResultId: string): Uint8Array {
    const tail = createHash('sha256').update(providerResultId).digest();
    return Uint8Array.from([
      0,
      0,
      0,
      24,
      0x66,
      0x74,
      0x79,
      0x70,
      0x69,
      0x73,
      0x6f,
      0x6d,
      ...tail.subarray(0, 8),
    ]);
  }

  /** One completed batch: every candidate produced media, in the order the provider rendered it. */
  function completedBatch(providerResultIds: readonly string[]): LiveGenerationOutcome {
    return {
      kind: 'batch',
      outcome: ADAPTER_DEFINITE_SUCCESS,
      batchOutcome: 'completed',
      candidates: providerResultIds.map((providerResultId, index) => ({
        ordinal: index + 1,
        disposition: 'completed' as const,
        providerResultId,
        failureCopy: null,
        pageSessionOrdinal: 0,
      })),
      outputs: providerResultIds.map((providerResultId, index) => ({
        candidateOrdinal: index + 1,
        providerResultId,
        bytes: syntheticMedia(providerResultId),
        mimeType: 'video/mp4' as const,
        canonicalMediaUrl: `https://provider.invalid/media/${providerResultId}`,
      })),
      diagnosticKey: 'flow.compose.result:outcome=completed',
      accepted: true,
    };
  }

  function scriptedSession(
    options: {
      probe?: DomProbe;
      outcome?: (prompt: string) => LiveGenerationOutcome;
      onBeforeSubmit?: () => void;
      controlNotReady?: boolean;
      /** Stands in for the owned tab settling on a page that is not the authorized project. */
      projectContextMismatch?: {
        reason: 'no_project_in_current_url' | 'different_project';
        observedProjectId: string | null;
      };
      quotedCredits?: number;
      dropAppliedReferences?: boolean;
      surfaceReadyDelayMilliseconds?: number;
      /** What a whole-library scan would find; reported only when the caller asks for the scan. */
      providerLibrary?: ProviderLibraryEntry[];
      /** Runs after the scan decision and before `onSurfaceReady`, with the job it belongs to. */
      beforeSurfaceReady?: (jobId: string | undefined) => void;
      /** Wraps the `onSurfaceReady` call, so a test can observe exactly what the worker does in it. */
      aroundSurfaceReady?: (run: () => Promise<void>) => Promise<void>;
      /** Refuses reference attachment with this element key, as the attached session does. */
      referenceRefusal?: string;
      throwBeforeSubmit?: boolean;
      throwDuringProcessing?: boolean | 'persistence_conflict';
    } = {},
  ): CountingLiveProviderSession & {
    submissions: string[];
    providerProjects: Array<{ id: string; url: string } | undefined>;
    referenceIntents: GenerationIntent['references'][];
    jobIds: Array<string | undefined>;
    scanDecisions: boolean[];
    surfaceReadyEntries: ProviderLibraryEntry[][];
  } {
    const probe = options.probe ?? resolvingProbe();
    const outcome =
      options.outcome ??
      ((): LiveGenerationOutcome => completedBatch(['fe_id_12345678-1234-4234-8234-123456789abc']));
    return {
      launches: 0,
      submissions: [] as string[],
      providerProjects: [] as Array<{ id: string; url: string } | undefined>,
      referenceIntents: [] as GenerationIntent['references'][],
      jobIds: [] as Array<string | undefined>,
      scanDecisions: [] as boolean[],
      surfaceReadyEntries: [] as ProviderLibraryEntry[][],
      async runGeneration(input) {
        this.launches += 1;
        this.jobIds.push(input.jobId);
        this.providerProjects.push(input.providerProject);
        this.referenceIntents.push((input.references ?? []).map((item) => item.intent));
        if (options.surfaceReadyDelayMilliseconds) {
          await new Promise((resolve) =>
            setTimeout(resolve, options.surfaceReadyDelayMilliseconds),
          );
        }
        if (options.projectContextMismatch) {
          // Refused before the composer is awaited, before the ladder runs, and before anything is
          // typed — which is what makes it a refusal rather than the hydration wait that used to
          // present as a hang.
          return {
            kind: 'project_context_mismatch',
            outcome: ADAPTER_DEFINITE_FAILURE,
            ...options.projectContextMismatch,
          };
        }
        // Asked once, at the point the attached session asks it, and answered the same way: only an
        // explicit `true` scans, and the callback runs with an empty list otherwise.
        const scan = input.shouldScanProviderLibrary?.() === true;
        this.scanDecisions.push(scan);
        const entries = scan ? [...(options.providerLibrary ?? [])] : [];
        this.surfaceReadyEntries.push(entries);
        options.beforeSurfaceReady?.(input.jobId);
        const surfaceReady = () => input.onSurfaceReady(entries);
        await (options.aroundSurfaceReady
          ? options.aroundSurfaceReady(surfaceReady)
          : surfaceReady());
        if (options.referenceRefusal !== undefined) {
          // Where the attached session stops a reference: after settings, before the quote, the
          // gates and anything consequential.
          return {
            kind: 'surface_changed',
            outcome: ADAPTER_DEFINITE_FAILURE,
            missingElementKey: options.referenceRefusal,
            accepted: false,
          };
        }
        if (options.throwBeforeSubmit) throw new Error('local session failed before submission');
        const evidence = await input.resolveSubmit(probe);
        if (!evidence.resolved) {
          return { kind: 'unresolved', outcome: ADAPTER_DEFINITE_FAILURE, evidence };
        }
        await input.beforeConsequentialAction({
          appliedSettings: input.settings!,
          appliedReferences:
            options.dropAppliedReferences === true
              ? []
              : (input.references ?? []).map((reference, index) => ({
                  ...reference.intent,
                  providerAttachmentId: `attachment_${String(index + 1)}`,
                })),
          quotedCredits: options.quotedCredits ?? 0,
        });
        const finalEvidence = await input.resolveSubmit(probe);
        if (!finalEvidence.resolved) {
          return {
            kind: 'unresolved',
            outcome: ADAPTER_DEFINITE_FAILURE,
            evidence: finalEvidence,
          };
        }
        if (options.controlNotReady === true) {
          return { kind: 'control_not_ready', outcome: ADAPTER_DEFINITE_FAILURE };
        }
        await input.onConsequentialActionStarting();
        options.onBeforeSubmit?.();
        // Past this line, money has been spent.
        this.submissions.push(input.prompt);
        await input.onCreateAttemptMeasured?.({
          finalBaselineAt: '2026-09-18T14:00:00.000Z',
          createAttemptAt: '2026-09-18T14:00:00.125Z',
          toctouGapMilliseconds: 125,
          reconciliationReads: 1,
          reconciliationAbsorbed: 0,
        });
        const produced = outcome(input.prompt);
        if (produced.kind === 'batch') {
          await input.onProviderLifecycle({ state: 'submitted', elapsedMilliseconds: 10 });
          await input.onReconciliationObservation();
          await input.onProviderLifecycle({ state: 'processing', elapsedMilliseconds: 20 });
          // The provider's own progress, exactly as the live cohort reader surfaces it.
          await input.onProviderProgress?.({
            percent: 55,
            completed: 0,
            failed: 0,
            pending: produced.candidates.length,
          });
          if (options.throwDuringProcessing === 'persistence_conflict')
            throw new PersistenceConflictError(
              'LIVE_SESSION_CONFLICT',
              'Session lost during processing',
            );
          if (options.throwDuringProcessing) throw new Error('session lost during processing');
          await input.onProviderLifecycle({ state: 'completed', elapsedMilliseconds: 30 });
        }
        return produced;
      },
    };
  }

  function liveWorkerFor(
    h: Harness,
    session: CountingLiveProviderSession,
    policy?: LiveWorkerPolicyPort,
    cdpBroker?: CdpConnectionBroker,
  ): LiveGoogleFlowWorker {
    return new LiveGoogleFlowWorker(h.store, h.assets, session, {
      cdpBroker: cdpBroker ?? injectedChromeBroker(h.store),
      owner: 'live-worker',
      leaseMilliseconds: LEASE_MILLISECONDS,
      providerCapability: FLOW_CAPABILITY,
      ...(policy ? { policy } : {}),
    });
  }

  /** Builds a project, profile, script, and a current `ready` preflight report. */
  async function seededScript(h: Harness, label = 'Live') {
    const project = await h.application.projectsCreate(`${label} project`);
    h.store.setProjectProviderLink(
      {
        projectId: project.id,
        providerId: 'google_flow',
        providerProjectId: '12345678-1234-4234-8234-123456789abc',
        providerProjectName: `${label} Flow project`,
        providerProjectUrl:
          'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
        expectedRevision: null,
      },
      'corr_seed_provider_project',
    );
    const profile = await h.application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields(`${label} channel`),
    });
    const script = await h.application.kocScriptsCreate({
      projectId: project.id,
      profileId: profile.id,
      title: `${label} script`,
      brief: 'Brief',
      burnSubtitles: false,
      scenes: [scene(1), scene(2)],
      referenceIds: [],
    });
    const report = await h.application.preflightRun(script.id);
    expect(report.verdict, 'the seeded script must preflight ready').toBe('ready');
    return { project, profile, script, report };
  }

  async function seededVideoReference(h: Harness, label = 'Video reference') {
    const seed = await seededScript(h, label);
    const mp4 = Buffer.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const libraryAsset = await h.application.studioProjectLibraryUpload({
      projectId: seed.project.id,
      label: 'Source video',
      kind: 'sample_video',
      mimeType: 'video/mp4',
      bytesBase64: mp4.toString('base64'),
    });
    if (!libraryAsset.referenceId) throw new Error('uploaded source video reference missing');
    const reference = h.store.getKocReference(libraryAsset.referenceId);
    if (!reference) throw new Error('uploaded source video reference row missing');
    const script = await h.application.kocScriptsUpdate({
      scriptId: seed.script.id,
      expectedRevision: seed.script.revision,
      profileId: seed.profile.id,
      title: seed.script.title,
      brief: 'Brief',
      burnSubtitles: false,
      scenes: [scene(1), scene(2)],
      referenceIds: [reference.id],
    });
    if (!script) throw new Error('video reference script update missing');
    const report = await h.application.preflightRun(script.id);
    return { ...seed, script, report, reference };
  }

  /**
   * Walks the whole M03F chain the way a person does: prepare, ask for a code, read it off the
   * out-of-band channel, and approve with it. There is deliberately no shortcut — every test that
   * needs an approved request pays for it through the real surface, so a change that broke the
   * chain would break these tests rather than being papered over by a fixture.
   */
  async function approvedRequest(
    h: Harness,
    seed: Awaited<ReturnType<typeof seededScript>>,
    intent: GenerationIntent = generationIntent(h, seed),
  ) {
    const request = await h.application.approvalsPrepare({
      scriptId: seed.script.id,
      kind: 'live_google_flow',
      summary: summary(seed.report.id, seed.report.estimatedCredits),
      generationIntent: intent,
    });
    const issued = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: request.id,
      subjectRevision: request.revision,
      decision: 'approve',
    });
    const decided = await h.decisions.approvalsDecide({
      requestId: request.id,
      expectedRevision: request.revision,
      decision: 'approve',
      note: '',
      presence: { proofId: issued.proofId, code: h.presence.codeFor(issued.proofId) },
    });
    expect(decided.state).toBe('approved');
    return { ...decided, intent };
  }

  /** The full authorized chain, up to and including a queued live job. */
  async function liveJob(
    h: Harness,
    label = 'Live',
    intentOverrides: Partial<GenerationIntent> = {},
  ) {
    const seed = await seededScript(h, label);
    const approval = await approvedRequest(h, seed, generationIntent(h, seed, intentOverrides));
    const job = await h.live.liveJobsEnqueue(
      {
        scriptId: seed.script.id,
        approvalRequestId: approval.id,
        clientRequestId: newClientRequestId(),
        intent: approval.intent,
      },
      { origin: 'studio' },
    );
    return { ...seed, approval, job };
  }

  /** Two completed jobs with result and asset lineage, for durable cross-job negative controls. */
  async function completedCrossJobPair() {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const first = await liveJob(h, 'Lineage A');
    const second = await liveJob(h, 'Lineage B');
    const firstResultId = 'fe_id_aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
    const secondResultId = 'fe_id_bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
    const session = scriptedSession({
      outcome: (prompt) => {
        const resultId = prompt === first.approval.intent.prompt ? firstResultId : secondResultId;
        return completedBatch([resultId]);
      },
    });
    const worker = liveWorkerFor(h, session);
    expect(await worker.processOne()).toBe(true);
    expect(await worker.processOne()).toBe(true);
    const resultA = h.store.listProviderResults(first.job.id)[0];
    const resultB = h.store.listProviderResults(second.job.id)[0];
    if (!resultA?.assetId || !resultB?.assetId) throw new Error('completed result lineage missing');
    return { h, jobA: first.job, jobB: second.job, resultA, resultB };
  }

  // ---------------------------------------------------------------- AC 1

  /**
   * **The test this milestone exists for.**
   *
   * A job created through the MCP tool literally named `fake_jobs_enqueue`, with the live slice
   * fully enabled and a live worker polling, must remain fake for ever. Not "must not run live" —
   * *cannot*: the live worker's claim predicate never returns it, because the execution class it
   * carries is not the one the live worker asks for, and the database refuses to change that
   * column.
   *
   * The assertion that matters is `session.launches === 0`. If this number is ever anything else,
   * the tool named `fake_jobs_enqueue` has become a lie and the user is being charged for it.
   */
  it('never lets an MCP fake job reach the live path, with the live slice enabled', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const project = await h.application.projectsCreate('MCP project');

    // Created exactly as ChatGPT creates one: through the frozen tool surface.
    const router = new McpToolRouter(h.application);
    const result = await router.invoke('fake_jobs_enqueue', { workflow: kocFixture(project.id) });
    expect(result.ok, 'the MCP enqueue must succeed; this is not a test of refusing MCP').toBe(
      true,
    );
    const jobId = (result as { data: { id: string } }).data.id;

    // The live slice is on, and a live worker is polling. Nothing about that changes the job.
    const session = scriptedSession();
    for (let poll = 0; poll < 5; poll += 1) {
      expect(
        await liveWorkerFor(h, session).processOne(),
        'the live worker must find no work at all',
      ).toBe(false);
    }
    expect(session.launches, 'no live session may ever be started for a fake job').toBe(0);
    expect(session.submissions, 'nothing may reach the provider').toEqual([]);
    expect(h.store.getJob(jobId)?.executionClass).toBe(DETERMINISTIC_FAKE);
    expect(h.store.getJob(jobId)?.origin).toBe('mcp');
    expect(h.store.getLiveJobAuthorization(jobId)).toBeNull();

    // Positive control: the same live worker, with a properly authorized Studio job, does act. So
    // the zero above proves the discriminator rather than a worker that never works.
    const authorized = await liveJob(h);
    expect(await liveWorkerFor(h, session).processOne()).toBe(true);
    expect(session.launches, 'a valid Studio live job must start exactly one session').toBe(1);
    expect(session.submissions).toHaveLength(1);
    expect(h.store.getJob(authorized.job.id)?.state).toBe('succeeded');
    expect(
      h.store
        .listJobEvents(authorized.job.id)
        .find(
          (event) =>
            event.eventType === 'generation_step' && event.payload.step === 'create_attempt',
        )?.payload,
    ).toMatchObject({
      finalBaselineAt: '2026-09-18T14:00:00.000Z',
      createAttemptAt: '2026-09-18T14:00:00.125Z',
      toctouGapMilliseconds: 125,
      reconciliationReads: 1,
      reconciliationAbsorbed: 0,
    });

    // And the fake job still ran, as a fake, on the worker that owns it.
    const fakeWorker = new FakeWorker(
      h.store,
      h.assets,
      new DeterministicFakeAdapter({ stepDelayMilliseconds: 0 }),
      { owner: 'fake-worker', leaseMilliseconds: LEASE_MILLISECONDS },
    );
    expect(await fakeWorker.processOne()).toBe(true);
    expect(h.store.getJob(jobId)?.state).toBe('succeeded');
    expect(session.launches, 'running the fake job must still start no live session').toBe(1);
  });

  /**
   * The same claim from the other direction, and the one the Product Owner asked for by name: a
   * fake job created **before** the live flag was on stays fake after it is turned on, for ever.
   *
   * Provenance is immutable, and immutability is enforced by the database rather than by code that
   * remembers not to change it. So this also asserts the refusal directly.
   */
  it('keeps a fake job fake for ever, including after the live flag is turned on', async () => {
    const h = harness();
    const project = await h.application.projectsCreate('Immutable project');
    const job = await h.application.fakeJobsEnqueue(kocFixture(project.id));
    expect(job.executionClass).toBe(DETERMINISTIC_FAKE);

    // There is no application method, no transport operation, and no MCP tool that can move this
    // value — so the attempt is made at the only layer that could: raw SQL against the row.
    expect(() => h.store.forceExecutionClassForTesting(job.id, LIVE_GOOGLE_FLOW)).toThrow(
      /JOB_EXECUTION_PROVENANCE_IMMUTABLE/u,
    );
    expect(h.store.getJob(job.id)?.executionClass).toBe(DETERMINISTIC_FAKE);

    // Negative control for the trigger itself: it freezes provenance and nothing else. A job whose
    // state and progress move constantly must keep moving.
    const claim = h.store.claimNext('fake-worker', LEASE_MILLISECONDS, 'corr_claim');
    expect(claim?.executionClass).toBe(DETERMINISTIC_FAKE);
    if (!claim) throw new Error('the seeded fake job must be claimable');
    h.store.updateProgress(claim, 50, 'corr_progress');
    expect(h.store.getJob(job.id)?.progress).toBe(50);
  });

  // ---------------------------------------------------------------- AC 2

  it('requires one durable Google Flow project binding before approval and never uses an open-tab default', async () => {
    const h = harness();
    const project = await h.application.projectsCreate('Unbound project');
    const profile = await h.application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields('Unbound channel'),
    });
    const script = await h.application.kocScriptsCreate({
      projectId: project.id,
      profileId: profile.id,
      title: 'Unbound script',
      brief: 'Brief',
      burnSubtitles: false,
      scenes: [scene(1)],
      referenceIds: [],
    });
    const report = await h.application.preflightRun(script.id);
    const seed = { project, profile, script, report };

    await expect(
      h.application.approvalsPrepare({
        scriptId: script.id,
        kind: 'live_google_flow',
        summary: summary(report.id, report.estimatedCredits),
        generationIntent: generationIntent(h, seed),
      }),
    ).rejects.toMatchObject({ code: 'LIVE_PROVIDER_PROJECT_BINDING_REQUIRED' });
    expect(h.store.tableCounts().jobs).toBe(0);
  });

  it('fails closed when the authoritative Flow project binding changes after approval', async () => {
    const h = harness();
    const seed = await seededScript(h, 'Binding drift');
    const approval = await approvedRequest(h, seed);
    const current = h.store.getProjectProviderLink(seed.project.id);
    if (!current) throw new Error('provider project binding missing');
    h.store.setProjectProviderLink(
      {
        projectId: seed.project.id,
        providerId: 'google_flow',
        providerProjectId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        providerProjectName: 'Different Flow project',
        providerProjectUrl:
          'https://labs.google/fx/tools/flow/project/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        expectedRevision: current.revision,
      },
      'corr_binding_drift',
    );

    await expect(
      h.live.liveJobsEnqueue(
        {
          scriptId: seed.script.id,
          approvalRequestId: approval.id,
          clientRequestId: newClientRequestId(),
          intent: approval.intent,
        },
        { origin: 'studio' },
      ),
    ).rejects.toMatchObject({ code: LIVE_APPROVAL_SNAPSHOT_MISMATCH });
    expect(h.store.tableCounts().jobs).toBe(0);
  });

  it('carries the exact durable Flow project binding to the worker before Create', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h, 'Exact Flow binding');
    const session = scriptedSession();
    expect(await liveWorkerFor(h, session).processOne()).toBe(true);
    expect(session.providerProjects).toEqual([
      {
        id: '12345678-1234-4234-8234-123456789abc',
        url: 'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
      },
    ]);
    expect(h.store.getLiveProviderProjectBinding(authorized.job.id)).toMatchObject({
      projectId: authorized.project.id,
      providerProjectId: '12345678-1234-4234-8234-123456789abc',
    });
  });

  it('creates a Storyboard image with the assigned character anchor and saves it to the scene', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const workspace = await h.application.studioWorkspacesCreate({
      name: 'Storyboard production',
      description: '',
      providerLink: {
        providerId: 'google_flow',
        value: 'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
      },
    });
    const character = await h.application.studioCharactersCreate({
      projectId: workspace.projectId,
      name: 'Tiểu Hoa',
      invariantTraits: 'Tóc đen dài, gương mặt trái xoan',
      mimeType: 'image/png',
      bytesBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
    });
    const content = await h.application.studioWorkspaceContentsCreate({
      projectId: workspace.projectId,
      contentDate: '2026-09-09',
      title: 'Ngày ra mắt',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
    await h.application.studioScriptImport({
      mode: 'commit',
      contentId: content.id,
      sourceText: JSON.stringify({
        schema_version: 'echoo-script-v1',
        content: { title: 'Ngày ra mắt', summary: 'Một cảnh', media_type: 'video' },
        scenes: [
          {
            order: 1,
            duration_sec: 8,
            visual_description: 'Tiểu Hoa bước tới trước camera.',
            character_hints: ['Tiểu Hoa'],
            reference_requirements: [],
            storyboard_prompt: 'Tiểu Hoa bước tới trước camera, khung dọc.',
          },
        ],
      }),
      strategy: 'replace',
      expectedScriptRevision: 1,
      acceptedCharacterIdsBySceneOrder: { '1': [character.id] },
    });
    const script = await h.application.kocScriptsGet(content.scriptId);
    if (!script) throw new Error('Studio content script missing');
    const report = await h.application.preflightRun(script.id);
    const canonical = await h.application.kocReferencesGet(character.canonicalReferenceId);
    if (!canonical) throw new Error('Canonical character reference missing');
    const intent: GenerationIntent = {
      prompt: 'Tiểu Hoa bước tới trước camera, khung dọc.',
      settings: {
        mediaType: 'image',
        model: 'Nano Banana 2',
        aspectRatio: '9:16',
        batchCount: 1,
      },
      references: [
        {
          kind: 'local_managed_asset',
          referenceId: canonical.id,
          referenceRevision: canonical.revision,
          sha256: canonical.assetSha256,
          mediaType: 'image',
          role: 'reference',
        },
      ],
      outputDelivery: 'provider_original',
      authorizedCreditBudget: 0,
    };
    const request = await h.application.approvalsPrepare({
      scriptId: script.id,
      kind: 'live_google_flow',
      summary: {
        scriptRevision: script.revision,
        profileRevision: report.profileRevision,
        sceneCount: script.scenes.length,
        referenceCount: intent.references.length,
        capabilityCount: report.requiredCapabilities.length,
        estimatedCredits: report.estimatedCredits,
        preflightVerdict: report.verdict,
        preflightReportId: report.id,
      },
      generationIntent: intent,
    });
    const challenge = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: request.id,
      subjectRevision: request.revision,
      decision: 'approve',
    });
    const approval = await h.decisions.approvalsDecide({
      requestId: request.id,
      expectedRevision: request.revision,
      decision: 'approve',
      note: '',
      presence: { proofId: challenge.proofId, code: h.presence.codeFor(challenge.proofId) },
    });
    const job = await h.live.liveJobsEnqueue(
      {
        scriptId: script.id,
        approvalRequestId: approval.id,
        clientRequestId: newClientRequestId(),
        intent,
        studioTarget: {
          kind: 'storyboard',
          projectId: workspace.projectId,
          contentId: content.id,
          sceneOrder: 1,
        },
      },
      { origin: 'studio' },
    );
    const resultId = 'fe_id_22222222-3333-4333-8333-444444444444';
    const session = scriptedSession({
      outcome: () => ({
        kind: 'batch',
        outcome: ADAPTER_DEFINITE_SUCCESS,
        batchOutcome: 'completed',
        candidates: [
          {
            ordinal: 1,
            disposition: 'completed',
            providerResultId: resultId,
            failureCopy: null,
            pageSessionOrdinal: 0,
          },
        ],
        outputs: [
          {
            candidateOrdinal: 1,
            providerResultId: resultId,
            bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
            mimeType: 'image/jpeg',
            canonicalMediaUrl: `https://provider.invalid/media/${resultId}`,
          },
        ],
        diagnosticKey: 'flow.compose.result:outcome=completed',
        accepted: true,
      }),
    });
    expect(await liveWorkerFor(h, session).processOne()).toBe(true);
    expect(session.referenceIntents[0]).toContainEqual(
      expect.objectContaining({ referenceId: character.canonicalReferenceId }),
    );
    const refreshed = await h.application.studioContentsGet(content.id);
    expect(refreshed?.sceneDetails?.['1']?.storyboardFrame).toMatchObject({
      assetId: h.store.listUsableProviderResults(job.id)[0]?.assetId,
      providerId: 'google_flow',
      model: 'Nano Banana 2',
    });
  });

  /**
   * M06-1f §2, §3. A batch of two contains a decision, and the machine does not make it.
   *
   * The sole-candidate case above adopts the image because there is nothing to choose. This is the
   * other half: two usable images and nothing recorded until a person says which, because silently
   * taking one would put an image nobody picked into a paid video generation.
   */
  it('records no scene frame for a batch of two until a person chooses one, and then records who chose', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const workspace = await h.application.studioWorkspacesCreate({
      name: 'Storyboard production',
      description: '',
      providerLink: {
        providerId: 'google_flow',
        value: 'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
      },
    });
    const character = await h.application.studioCharactersCreate({
      projectId: workspace.projectId,
      name: 'Tiểu Hoa',
      invariantTraits: 'Tóc đen dài, gương mặt trái xoan',
      mimeType: 'image/png',
      bytesBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
    });
    const content = await h.application.studioWorkspaceContentsCreate({
      projectId: workspace.projectId,
      contentDate: '2026-09-09',
      title: 'Ngày ra mắt',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
    await h.application.studioScriptImport({
      mode: 'commit',
      contentId: content.id,
      sourceText: JSON.stringify({
        schema_version: 'echoo-script-v1',
        content: { title: 'Ngày ra mắt', summary: 'Hai cảnh', media_type: 'video' },
        scenes: [
          {
            order: 1,
            duration_sec: 8,
            visual_description: 'Tiểu Hoa bước tới trước camera.',
            character_hints: ['Tiểu Hoa'],
            reference_requirements: [],
            storyboard_prompt: 'Tiểu Hoa bước tới trước camera, khung dọc.',
          },
          // Scene 2 exists so the other direction can be proven on a scene nobody has decided:
          // a frame the machine adopted is still replaced by the next single-candidate generation.
          {
            order: 2,
            duration_sec: 8,
            visual_description: 'Tiểu Hoa quay lại nhìn sản phẩm.',
            character_hints: ['Tiểu Hoa'],
            reference_requirements: [],
            storyboard_prompt: 'Tiểu Hoa quay lại nhìn sản phẩm, khung dọc.',
          },
        ],
      }),
      strategy: 'replace',
      expectedScriptRevision: 1,
      acceptedCharacterIdsBySceneOrder: { '1': [character.id], '2': [character.id] },
    });
    const script = await h.application.kocScriptsGet(content.scriptId);
    if (!script) throw new Error('Studio content script missing');
    const report = await h.application.preflightRun(script.id);
    const canonical = await h.application.kocReferencesGet(character.canonicalReferenceId);
    if (!canonical) throw new Error('Canonical character reference missing');
    const intent: GenerationIntent = {
      prompt: 'Tiểu Hoa bước tới trước camera, khung dọc.',
      settings: {
        mediaType: 'image',
        model: 'Nano Banana 2',
        aspectRatio: '9:16',
        batchCount: 2,
      },
      references: [
        {
          kind: 'local_managed_asset',
          referenceId: canonical.id,
          referenceRevision: canonical.revision,
          sha256: canonical.assetSha256,
          mediaType: 'image',
          role: 'reference',
        },
      ],
      outputDelivery: 'provider_original',
      authorizedCreditBudget: 0,
    };
    // One approved storyboard generation of this scene, from approval through presence to a queued
    // job. A closure because this test runs three of them and the point of the test is what the
    // second and third do to the first's result, not the ceremony in front of each.
    const enqueueStoryboard = async (batchCount: 1 | 2) => {
      const request = await h.application.approvalsPrepare({
        scriptId: script.id,
        kind: 'live_google_flow',
        summary: {
          scriptRevision: script.revision,
          profileRevision: report.profileRevision,
          sceneCount: script.scenes.length,
          referenceCount: intent.references.length,
          capabilityCount: report.requiredCapabilities.length,
          estimatedCredits: report.estimatedCredits,
          preflightVerdict: report.verdict,
          preflightReportId: report.id,
        },
        generationIntent: { ...intent, settings: { ...intent.settings, batchCount } },
      });
      const challenge = await h.decisions.presenceChallengeCreate({
        purpose: 'approval_decision',
        subjectId: request.id,
        subjectRevision: request.revision,
        decision: 'approve',
      });
      const approval = await h.decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: request.revision,
        decision: 'approve',
        note: '',
        presence: { proofId: challenge.proofId, code: h.presence.codeFor(challenge.proofId) },
      });
      return h.live.liveJobsEnqueue(
        {
          scriptId: script.id,
          approvalRequestId: approval.id,
          clientRequestId: newClientRequestId(),
          intent: { ...intent, settings: { ...intent.settings, batchCount } },
          studioTarget: {
            kind: 'storyboard',
            projectId: workspace.projectId,
            contentId: content.id,
            sceneOrder: 1,
          },
        },
        { origin: 'studio' },
      );
    };
    const job = await enqueueStoryboard(2);
    const first = 'fe_id_22222222-3333-4333-8333-444444444444';
    const second = 'fe_id_33333333-4444-4444-8444-555555555555';
    const session = scriptedSession({
      outcome: () => ({
        kind: 'batch',
        outcome: ADAPTER_DEFINITE_SUCCESS,
        batchOutcome: 'completed',
        candidates: [first, second].map((providerResultId, index) => ({
          ordinal: index + 1,
          disposition: 'completed' as const,
          providerResultId,
          failureCopy: null,
          pageSessionOrdinal: 0,
        })),
        outputs: [first, second].map((providerResultId, index) => ({
          candidateOrdinal: index + 1,
          providerResultId,
          bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
          mimeType: 'image/jpeg',
          canonicalMediaUrl: `https://provider.invalid/media/${providerResultId}`,
        })),
        diagnosticKey: 'flow.compose.result:outcome=completed',
        accepted: true,
      }),
    });
    expect(await liveWorkerFor(h, session).processOne()).toBe(true);

    // Two usable images and no frame. This is the third state the Studio has to be able to show:
    // not "nothing generated yet" and not "here is the image", but "somebody owes a decision".
    const usable = h.store.listUsableProviderResults(job.id);
    expect(usable).toHaveLength(2);
    const afterGeneration = await h.application.studioContentsGet(content.id);
    expect(afterGeneration?.sceneDetails?.['1']?.storyboardFrame ?? null).toBeNull();

    const chosen = await h.application.studioSceneFrameChoose({
      contentId: content.id,
      sceneOrder: 1,
      assetId: usable[1]?.assetId,
    });
    expect(chosen.sceneDetails?.['1']?.storyboardFrame).toMatchObject({
      assetId: usable[1]?.assetId,
      providerId: 'google_flow',
      model: 'Nano Banana 2',
      // Recorded, not inferred: a later reader can tell a decision from an automatic adoption.
      chosenBy: 'person',
      jobId: job.id,
    });

    // Reversible. Choosing the other candidate replaces the record rather than adding a second one.
    const rechosen = await h.application.studioSceneFrameChoose({
      contentId: content.id,
      sceneOrder: 1,
      assetId: usable[0]?.assetId,
    });
    expect(rechosen.sceneDetails?.['1']?.storyboardFrame).toMatchObject({
      assetId: usable[0]?.assetId,
      chosenBy: 'person',
    });

    // And an asset that did not come from a generation of this content item is refused, because the
    // durable record would otherwise claim a generation produced something it never produced.
    await expect(
      h.application.studioSceneFrameChoose({
        contentId: content.id,
        sceneOrder: 1,
        assetId: canonical.id,
      }),
    ).rejects.toThrow();

    // ## M06-1g §1. A later generation does not take a decision back
    //
    // The sequence that used to cost the decision: having chosen, run one more generation on the
    // same scene to try a variation. It returns one image, `soleUsableCandidate` is true, and the
    // upsert used to overwrite the row — leaving the record saying the machine chose, and the next
    // paid video generation attaching an image nobody picked.
    const soleResultId = 'fe_id_44444444-5555-4555-8555-666666666666';
    // Distinct bytes per generation on purpose. The store refuses a byte-identical asset owned by a
    // different job (`ACQUIRED_MEDIA_CONTENT_DUPLICATE`), which is a guard worth keeping, and two
    // runs of the same fixture would otherwise be testing that guard rather than this rule.
    const soleCandidateSession = (providerResultId: string, marker: number) =>
      scriptedSession({
        outcome: () => ({
          kind: 'batch',
          outcome: ADAPTER_DEFINITE_SUCCESS,
          batchOutcome: 'completed',
          candidates: [
            {
              ordinal: 1,
              disposition: 'completed' as const,
              providerResultId,
              failureCopy: null,
              pageSessionOrdinal: 0,
            },
          ],
          outputs: [
            {
              candidateOrdinal: 1,
              providerResultId,
              bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, marker]),
              mimeType: 'image/jpeg',
              canonicalMediaUrl: `https://provider.invalid/media/${providerResultId}`,
            },
          ],
          diagnosticKey: 'flow.compose.result:outcome=completed',
          accepted: true,
        }),
      });

    const variation = await enqueueStoryboard(1);
    expect(await liveWorkerFor(h, soleCandidateSession(soleResultId, 1)).processOne()).toBe(true);
    const variationAsset = h.store.listUsableProviderResults(variation.id)[0]?.assetId;
    expect(variationAsset, 'the variation did produce a usable image').toBeDefined();
    const afterVariation = await h.application.studioContentsGet(content.id);
    expect(afterVariation?.sceneDetails?.['1']?.storyboardFrame).toMatchObject({
      // Still the person's, still from the job they chose from. Not the image that just arrived.
      assetId: usable[0]?.assetId,
      chosenBy: 'person',
      jobId: job.id,
    });

    // A person may always change their own mind, including to the image the machine just produced.
    const switched = await h.application.studioSceneFrameChoose({
      contentId: content.id,
      sceneOrder: 1,
      assetId: variationAsset,
    });
    expect(switched.sceneDetails?.['1']?.storyboardFrame).toMatchObject({
      assetId: variationAsset,
      chosenBy: 'person',
      jobId: variation.id,
    });

    // The other direction, which must keep working: a frame the machine adopted because there was
    // nothing to choose is replaced by the next single-candidate generation. Scene 2 has never been
    // decided by anybody, so both of its frames are the machine's.
    const secondScene = async (providerResultId: string, marker: number) => {
      const request = await h.application.approvalsPrepare({
        scriptId: script.id,
        kind: 'live_google_flow',
        summary: {
          scriptRevision: script.revision,
          profileRevision: report.profileRevision,
          sceneCount: script.scenes.length,
          referenceCount: intent.references.length,
          capabilityCount: report.requiredCapabilities.length,
          estimatedCredits: report.estimatedCredits,
          preflightVerdict: report.verdict,
          preflightReportId: report.id,
        },
        generationIntent: { ...intent, settings: { ...intent.settings, batchCount: 1 } },
      });
      const challenge = await h.decisions.presenceChallengeCreate({
        purpose: 'approval_decision',
        subjectId: request.id,
        subjectRevision: request.revision,
        decision: 'approve',
      });
      const approval = await h.decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: request.revision,
        decision: 'approve',
        note: '',
        presence: { proofId: challenge.proofId, code: h.presence.codeFor(challenge.proofId) },
      });
      const enqueued = await h.live.liveJobsEnqueue(
        {
          scriptId: script.id,
          approvalRequestId: approval.id,
          clientRequestId: newClientRequestId(),
          intent: { ...intent, settings: { ...intent.settings, batchCount: 1 } },
          studioTarget: {
            kind: 'storyboard',
            projectId: workspace.projectId,
            contentId: content.id,
            sceneOrder: 2,
          },
        },
        { origin: 'studio' },
      );
      expect(
        await liveWorkerFor(h, soleCandidateSession(providerResultId, marker)).processOne(),
      ).toBe(true);
      return h.store.listUsableProviderResults(enqueued.id)[0]?.assetId;
    };
    const adopted = await secondScene('fe_id_55555555-6666-4666-8666-777777777777', 2);
    expect(
      (await h.application.studioContentsGet(content.id))?.sceneDetails?.['2']?.storyboardFrame,
    ).toMatchObject({ assetId: adopted, chosenBy: 'generation' });
    const readopted = await secondScene('fe_id_66666666-7777-4777-8777-888888888888', 3);
    expect(
      (await h.application.studioContentsGet(content.id))?.sceneDetails?.['2']?.storyboardFrame,
    ).toMatchObject({ assetId: readopted, chosenBy: 'generation' });
    expect(readopted).not.toBe(adopted);
  });

  /**
   * M06-1h §1, §4, §5. A content item built in the Studio is a first-class content item.
   *
   * "Debut Tiểu Hoa" was built through the Studio's own editor, and its one scene had no creative
   * record — the record was written only by the JSON imports. So its storyboard frame could never be
   * written, by a generation or by a person, and every press of **Dùng cho cảnh này** was refused with
   * *"Cảnh này không thuộc nội dung đang mở."* Nothing in this test imports anything: the script is
   * saved through the editor's own route, which is the path the Product Owner used.
   *
   * It then checks the two things that follow from the same sitting. Every image a generation of this
   * project produces is in the project library and says what it was made for, whatever the target;
   * and removing one from the library takes out the link and nothing else — the frame still reads, and
   * the asset and its bytes are still in the store.
   */
  it('lets a Studio-built scene take a frame from a generation and from a person, and files every image in the library', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const workspace = await h.application.studioWorkspacesCreate({
      name: 'Studio-built production',
      description: '',
      providerLink: {
        providerId: 'google_flow',
        value: 'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
      },
    });
    const character = await h.application.studioCharactersCreate({
      projectId: workspace.projectId,
      name: 'Tiểu Hoa',
      invariantTraits: 'Tóc đen dài',
      mimeType: 'image/png',
      bytesBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
    });
    const content = await h.application.studioWorkspaceContentsCreate({
      projectId: workspace.projectId,
      contentDate: '2026-09-15',
      title: 'Debut Tiểu Hoa',
      format: { kind: 'image', aspect: '9:16', duration: null, resolution: null },
    });
    const empty = await h.application.kocScriptsGet(content.scriptId);
    if (!empty) throw new Error('Studio content script missing');
    // The editor's own save: two scenes, written by a person, never imported.
    await h.application.kocScriptsUpdate({
      scriptId: empty.id,
      expectedRevision: empty.revision,
      profileId: empty.profileId,
      title: empty.title,
      brief: '',
      burnSubtitles: false,
      scenes: [
        { order: 1, description: 'Tiểu Hoa bước ra sân khấu.', durationSeconds: 8 },
        { order: 2, description: 'Tiểu Hoa cúi chào.', durationSeconds: 8 },
      ],
      referenceIds: [],
    });
    const saved = await h.application.studioContentsGet(content.id);
    // Both scenes have a record from the moment they exist, and the record carries nothing invented.
    expect(Object.keys(saved?.sceneDetails ?? {}).sort()).toEqual(['1', '2']);
    expect(saved?.sceneDetails?.['1']).toMatchObject({
      storyboardPrompt: '',
      durationCompatibility: 'unknown',
      referenceRequirements: [],
      storyboardFrame: null,
    });
    // A Studio-built scene accepts a character through the same route the editor uses.
    const cast = await h.application.studioSceneCharactersSet({
      contentId: content.id,
      scenes: [
        { sceneOrder: 1, characterIds: [character.id] },
        { sceneOrder: 2, characterIds: [character.id] },
      ],
    });
    expect(cast.sceneCharacterIds).toEqual({ '1': [character.id], '2': [character.id] });

    const script = await h.application.kocScriptsGet(content.scriptId);
    if (!script) throw new Error('Studio content script missing');
    const report = await h.application.preflightRun(script.id);
    const canonical = await h.application.kocReferencesGet(character.canonicalReferenceId);
    if (!canonical) throw new Error('Canonical character reference missing');
    // The workspace profile/default is 9:16. A provider-supported 16:9 request is still valid:
    // profile aspect is a starting value, not an approval or enqueue gate (M06-1j §6).
    const baseIntent: GenerationIntent = {
      prompt: 'Tiểu Hoa bước ra sân khấu.',
      settings: { mediaType: 'image', model: 'Nano Banana 2', aspectRatio: '16:9', batchCount: 1 },
      references: [
        {
          kind: 'local_managed_asset',
          referenceId: canonical.id,
          referenceRevision: canonical.revision,
          sha256: canonical.assetSha256,
          mediaType: 'image',
          role: 'reference',
        },
      ],
      outputDelivery: 'provider_original',
      authorizedCreditBudget: 0,
    };
    await expect(
      h.application.approvalsPrepare({
        scriptId: script.id,
        kind: 'live_google_flow',
        summary: {
          scriptRevision: script.revision,
          profileRevision: report.profileRevision,
          sceneCount: script.scenes.length,
          referenceCount: baseIntent.references.length,
          capabilityCount: report.requiredCapabilities.length,
          estimatedCredits: report.estimatedCredits,
          preflightVerdict: report.verdict,
          preflightReportId: report.id,
        },
        generationIntent: {
          ...baseIntent,
          settings: { ...baseIntent.settings, model: 'Unsupported image model' },
        },
      }),
    ).rejects.toMatchObject({ code: 'LIVE_PROVIDER_CAPABILITY_UNAVAILABLE' });
    let marker = 20;
    // One approved generation with `count` usable images, run to completion by the live worker.
    const generate = async (
      studioTarget:
        | { kind: 'storyboard'; projectId: string; contentId: string; sceneOrder: number }
        | { kind: 'character_look'; projectId: string; characterId: string },
      count: 1 | 2,
    ) => {
      const intent = { ...baseIntent, settings: { ...baseIntent.settings, batchCount: count } };
      const request = await h.application.approvalsPrepare({
        scriptId: script.id,
        kind: 'live_google_flow',
        summary: {
          scriptRevision: script.revision,
          profileRevision: report.profileRevision,
          sceneCount: script.scenes.length,
          referenceCount: intent.references.length,
          capabilityCount: report.requiredCapabilities.length,
          estimatedCredits: report.estimatedCredits,
          preflightVerdict: report.verdict,
          preflightReportId: report.id,
        },
        generationIntent: intent,
      });
      const challenge = await h.decisions.presenceChallengeCreate({
        purpose: 'approval_decision',
        subjectId: request.id,
        subjectRevision: request.revision,
        decision: 'approve',
      });
      const approval = await h.decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: request.revision,
        decision: 'approve',
        note: '',
        presence: { proofId: challenge.proofId, code: h.presence.codeFor(challenge.proofId) },
      });
      const job = await h.live.liveJobsEnqueue(
        {
          scriptId: script.id,
          approvalRequestId: approval.id,
          clientRequestId: newClientRequestId(),
          intent,
          studioTarget,
        },
        { origin: 'studio' },
      );
      const ids = Array.from(
        { length: count },
        (_, index) =>
          `fe_id_${String(marker + index).padStart(8, '0')}-3333-4333-8333-444444444444`,
      );
      const bytes = ids.map((_, index) => marker + index);
      marker += count;
      const session = scriptedSession({
        outcome: () => ({
          kind: 'batch',
          outcome: ADAPTER_DEFINITE_SUCCESS,
          batchOutcome: 'completed',
          candidates: ids.map((providerResultId, index) => ({
            ordinal: index + 1,
            disposition: 'completed' as const,
            providerResultId,
            failureCopy: null,
            pageSessionOrdinal: 0,
          })),
          outputs: ids.map((providerResultId, index) => ({
            candidateOrdinal: index + 1,
            providerResultId,
            bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, bytes[index] ?? 0]),
            mimeType: 'image/jpeg',
            canonicalMediaUrl: `https://provider.invalid/media/${providerResultId}`,
          })),
          diagnosticKey: 'flow.compose.result:outcome=completed',
          accepted: true,
        }),
      });
      expect(await liveWorkerFor(h, session).processOne()).toBe(true);
      return h.store.listUsableProviderResults(job.id).map((result) => result.assetId as string);
    };

    // A generation sets the frame of a Studio-built scene: the write that used to fail on its key.
    const [adopted] = await generate(
      { kind: 'storyboard', projectId: workspace.projectId, contentId: content.id, sceneOrder: 1 },
      1,
    );
    expect(
      (await h.application.studioContentsGet(content.id))?.sceneDetails?.['1']?.storyboardFrame,
    ).toMatchObject({ assetId: adopted, chosenBy: 'generation' });

    // And a person sets one: the press that was refused as "not a scene of this content item".
    const pair = await generate(
      { kind: 'storyboard', projectId: workspace.projectId, contentId: content.id, sceneOrder: 2 },
      2,
    );
    const chosen = await h.application.studioSceneFrameChoose({
      contentId: content.id,
      sceneOrder: 2,
      assetId: pair[1],
    });
    expect(chosen.sceneDetails?.['2']?.storyboardFrame).toMatchObject({
      assetId: pair[1],
      chosenBy: 'person',
    });

    // §4: every image this project generated is in its library, labelled with what it was for —
    // whichever target produced it, not only a library generation.
    const [look] = await generate(
      { kind: 'character_look', projectId: workspace.projectId, characterId: character.id },
      1,
    );
    const library = await h.application.studioProjectLibraryList(workspace.projectId);
    const filed = (assetId: string | undefined) => library.find((item) => item.assetId === assetId);
    expect(filed(adopted)?.generatedFor).toEqual({
      target: 'storyboard',
      contentTitle: 'Debut Tiểu Hoa',
      sceneOrder: 1,
      characterName: null,
    });
    expect(filed(pair[0])?.generatedFor).toMatchObject({ target: 'storyboard', sceneOrder: 2 });
    expect(filed(pair[1])?.generatedFor).toMatchObject({ target: 'storyboard', sceneOrder: 2 });
    expect(filed(look)?.generatedFor).toEqual({
      target: 'character_look',
      contentTitle: null,
      sceneOrder: null,
      characterName: 'Tiểu Hoa',
    });
    // And what uses each one, for the person deciding whether to remove it.
    expect(filed(adopted)?.usages).toEqual([
      { kind: 'storyboard_frame', contentTitle: 'Debut Tiểu Hoa', sceneOrder: 1 },
    ]);
    expect(filed(look)?.usages).toEqual([{ kind: 'character_look', characterName: 'Tiểu Hoa' }]);

    // §5: removing takes out the library link, and only that.
    const storage = h.store.getAssetStorage(adopted as string);
    if (!storage) throw new Error('the adopted asset must be stored');
    const removed = await h.application.studioProjectLibraryRemove({
      projectId: workspace.projectId,
      assetId: adopted,
    });
    expect(removed).toMatchObject({ assetId: adopted, usageCount: 1 });
    const after = await h.application.studioProjectLibraryList(workspace.projectId);
    expect(after.some((item) => item.assetId === adopted)).toBe(false);
    // The frame that points at it still reads, the asset row is still there, and so are its bytes.
    expect(
      (await h.application.studioContentsGet(content.id))?.sceneDetails?.['1']?.storyboardFrame,
    ).toMatchObject({ assetId: adopted, chosenBy: 'generation' });
    expect(h.store.getAssetStorage(adopted as string)).toEqual(storage);
    expect((await h.assets.readManagedAssetBytes(storage.internalRelativePath)).byteLength).toBe(7);
    // The other items were not touched.
    expect(after).toHaveLength(library.length - 1);
    // Removing it again is refused rather than pretending: it is no longer in the library.
    await expect(
      h.application.studioProjectLibraryRemove({
        projectId: workspace.projectId,
        assetId: adopted,
      }),
    ).rejects.toThrow();

    // M06-1i §7: a saved look comes off its character the same way — the link, and only the link.
    const lookStorage = h.store.getAssetStorage(look as string);
    if (!lookStorage) throw new Error('the look must be stored');
    expect((await h.application.studioCharactersGet(character.id))?.lookAssetIds).toEqual([look]);
    // Negative control first: a look this character does not carry is refused by name.
    await expect(
      h.application.studioCharacterLookRemove({
        characterId: character.id,
        projectId: workspace.projectId,
        assetId: adopted,
      }),
    ).rejects.toMatchObject({ code: 'STUDIO_CHARACTER_LOOK_NOT_FOUND' });
    const lookRemoved = await h.application.studioCharacterLookRemove({
      characterId: character.id,
      projectId: workspace.projectId,
      assetId: look,
    });
    // Nothing else used it once the look itself is gone.
    expect(lookRemoved).toEqual({
      contractVersion: 1,
      characterId: character.id,
      projectId: workspace.projectId,
      assetId: look,
      usageCount: 0,
    });
    expect((await h.application.studioCharactersGet(character.id))?.lookAssetIds).toEqual([]);
    // The image is still in the library, still stored, and still readable.
    const afterLook = await h.application.studioProjectLibraryList(workspace.projectId);
    expect(afterLook.find((item) => item.assetId === look)?.usages).toEqual([]);
    expect(h.store.getAssetStorage(look as string)).toEqual(lookStorage);
    expect(
      (await h.assets.readManagedAssetBytes(lookStorage.internalRelativePath)).byteLength,
    ).toBe(7);
    await expect(
      h.application.studioCharacterLookRemove({
        characterId: character.id,
        projectId: workspace.projectId,
        assetId: look,
      }),
    ).rejects.toMatchObject({ code: 'STUDIO_CHARACTER_LOOK_NOT_FOUND' });
  });

  /**
   * M06-1i §6. The provider's reason for a failed candidate is kept verbatim and attributed, and it
   * is not media: no result, no asset, no library item. A reason that may quote the prompt is never
   * written at all.
   */
  it('stores a provider refusal reason verbatim and attributed, and never as media', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h, 'Refused batch', {
      settings: {
        mediaType: 'video',
        model: 'Omni 1.2 Flash',
        aspectRatio: '9:16',
        resolution: '360p',
        duration: '8s',
        batchCount: 2,
      },
    });
    const reason =
      'This prompt might violate our policies about generating prominent people. Please try a different prompt or send feedback. You have not been charged for this generation.';
    const session = scriptedSession({
      outcome: () => ({
        kind: 'batch',
        outcome: ADAPTER_DEFINITE_SUCCESS,
        batchOutcome: 'failed',
        candidates: [
          {
            ordinal: 1,
            disposition: 'rejected_provider' as const,
            providerResultId: null,
            failureCopy: 'policy_refusal',
            providerReason: reason,
            pageSessionOrdinal: 0,
          },
          {
            ordinal: 2,
            disposition: 'rejected_provider' as const,
            providerResultId: null,
            failureCopy: 'policy_refusal',
            // Withheld by the session because it may quote the prompt: nothing to store.
            providerReason: null,
            pageSessionOrdinal: 0,
          },
        ],
        outputs: [],
        diagnosticKey: 'flow.compose.result:outcome=all_failed',
        accepted: true,
      }),
    });
    await liveWorkerFor(h, session).processOne();

    const candidates = h.store.listProviderCandidates(authorized.job.id);
    expect(candidates.map((candidate) => candidate.evidence)).toEqual([
      {
        providerResultObserved: false,
        failureCopy: 'policy_refusal',
        providerMessage: reason,
        providerMessageSource: 'google_flow',
        providerResultIdentity: null,
      },
      { providerResultObserved: false, failureCopy: 'policy_refusal', providerResultIdentity: null },
    ]);
    // Not a media identity: no provider result, no asset, nothing filed.
    expect(candidates.every((candidate) => candidate.providerResultId === null)).toBe(true);
    expect(h.store.listUsableProviderResults(authorized.job.id)).toEqual([]);
    expect(h.store.listAssets()).toEqual([]);

    // What the Studio reads: the words, and who wrote them — read through an application that knows
    // the provider, as the production runtime does.
    const reader = new EchooApplication(h.store, h.assets, {
      liveProviderSupported: true,
      billableActionsSupported: true,
      networkProvidersEnabled: true,
      billableActionsEnabled: true,
      providerCapabilities: [
        {
          contractVersion: 1,
          id: 'google_flow',
          displayName: 'Google Flow',
          kind: 'browser_rpa',
          supported: true,
          capabilities: [],
          costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
          readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
        },
      ],
    });
    const views = await reader.studioProjectResults(authorized.job.projectId);
    const view = views.find((item) => item.jobId === authorized.job.id);
    expect(view?.needsLiveBrowser).toBe(true);
    expect(view?.candidates.map((candidate) => candidate.providerMessage)).toEqual([reason, null]);
    expect(view?.candidates.map((candidate) => candidate.providerMessageSource)).toEqual([
      'Google Flow',
      null,
    ]);
  });

  it('refuses a live job whose approval was never approved, and submits nothing', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const seed = await seededScript(h);
    const intent = generationIntent(h, seed);
    const pending = await h.application.approvalsPrepare({
      scriptId: seed.script.id,
      kind: 'live_google_flow',
      summary: summary(seed.report.id, seed.report.estimatedCredits),
      generationIntent: intent,
    });

    await expect(
      h.live.liveJobsEnqueue(
        {
          scriptId: seed.script.id,
          approvalRequestId: pending.id,
          clientRequestId: newClientRequestId(),
          intent,
        },
        { origin: 'studio' },
      ),
    ).rejects.toMatchObject({ code: LIVE_APPROVAL_REQUIRED });

    const session = scriptedSession();
    expect(await liveWorkerFor(h, session).processOne()).toBe(false);
    expect(session.submissions, 'no submission may happen without an approval').toEqual([]);
    expect(h.store.tableCounts().live_job_authorizations).toBe(0);
  });

  it('runs the approved media generation without pretending to execute the profile voice stage', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const project = await h.application.projectsCreate('Generation-only project');
    h.store.setProjectProviderLink(
      {
        projectId: project.id,
        providerId: 'google_flow',
        providerProjectId: '12345678-1234-4234-8234-123456789abc',
        providerProjectName: 'Generation-only Flow project',
        providerProjectUrl:
          'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
        expectedRevision: null,
      },
      'corr_generation_only_provider_project',
    );
    const profile = await h.application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields('Generation-only channel'),
      speakingVoice: 'Warm natural Vietnamese',
    });
    const script = await h.application.kocScriptsCreate({
      projectId: project.id,
      profileId: profile.id,
      title: 'Generation-only script',
      brief: 'Brief',
      burnSubtitles: false,
      scenes: [scene(1)],
      referenceIds: [],
    });
    const report = await h.application.preflightRun(script.id);
    expect(report.requiredCapabilities).toEqual(['text_to_video', 'voice_synthesis']);
    const seed = { project, profile, script, report };
    const approval = await approvedRequest(h, seed);

    const job = await h.live.liveJobsEnqueue(
      {
        scriptId: script.id,
        approvalRequestId: approval.id,
        clientRequestId: newClientRequestId(),
        intent: approval.intent,
      },
      { origin: 'studio' },
    );
    const session = scriptedSession();
    expect(await liveWorkerFor(h, session).processOne()).toBe(true);
    expect(session.submissions).toEqual([approval.intent.prompt]);
    expect(h.store.getJob(job.id)?.state).toBe('succeeded');
  });

  it('keeps the worker lease alive while a live provider surface is still preparing', async () => {
    const h = harness({ now: () => new Date() });
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h, 'Long preparation');
    // Real time, because the mechanism under test is a real timer: the periodic lease heartbeat
    // the worker runs for the whole awaited provider operation. The margins are wide relative to
    // the lease on purpose — a tighter set proved load-sensitive when the whole integration suite
    // runs in parallel, and a heartbeat test that fails on a busy machine measures the machine.
    // The shape is unchanged: preparation outlasts the lease, and the sweep runs after it expires.
    const leaseMilliseconds = 600;
    const session = scriptedSession({ surfaceReadyDelayMilliseconds: 1_500 });
    const worker = new LiveGoogleFlowWorker(h.store, h.assets, session, {
      owner: 'long-preparation-worker',
      cdpBroker: injectedChromeBroker(h.store, 'long-preparation-worker'),
      leaseMilliseconds,
    });

    const processing = worker.processOne();
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(
      h.store.recoverExpired('corr_concurrent_sweep'),
      'another supervisor must not reclaim a healthy long-running browser operation',
    ).toBe(0);
    await processing;

    expect(h.store.getJob(authorized.job.id)?.state).toBe('succeeded');
    expect(h.store.attemptHistory(authorized.job.id)).toHaveLength(1);
    expect(session.submissions).toHaveLength(1);
  });

  /**
   * The refusal that KI-105 exists for, at the live boundary: an approval that reached `approved`
   * without anybody spending a presence proof authorizes nothing.
   *
   * The approval here is decided through the store directly with a proof that was never issued,
   * which is the only way to produce this state — `HumanDecisionApplication` cannot. That is itself
   * the point: the state is unreachable through the product, and the live gate refuses it anyway.
   */
  it('refuses a live job whose approval spent no presence proof', async () => {
    const h = harness();
    const seed = await seededScript(h);
    const intent = generationIntent(h, seed);
    const request = await h.application.approvalsPrepare({
      scriptId: seed.script.id,
      kind: 'live_google_flow',
      summary: summary(seed.report.id, seed.report.estimatedCredits),
      generationIntent: intent,
    });
    h.store.approveWithoutPresenceForTesting(request.id, request.revision);
    expect(h.store.getApprovalRequest(request.id)?.state).toBe('approved');
    expect(h.store.getConsumedApprovalPresenceProof(request.id)).toBeNull();

    await expect(
      h.live.liveJobsEnqueue(
        {
          scriptId: seed.script.id,
          approvalRequestId: request.id,
          clientRequestId: newClientRequestId(),
          intent,
        },
        { origin: 'studio' },
      ),
    ).rejects.toMatchObject({ code: LIVE_PRESENCE_PROOF_REQUIRED });
  });

  /**
   * Clarification 3, and the strongest binding in the slice: the live job must carry the **exact**
   * approved snapshot, not merely point at some currently approved request.
   *
   * The script is edited after the approval. The approval row itself is untouched and still says
   * `approved`, so a design that asked "is there an approved request for this script?" would say
   * yes and start a paid generation of content nobody looked at.
   */
  it('refuses when the approved content is no longer the content that would run', async () => {
    const h = harness();
    const seed = await seededScript(h);
    const approval = await approvedRequest(h, seed);

    await h.application.kocScriptsUpdate({
      scriptId: seed.script.id,
      expectedRevision: seed.script.revision,
      profileId: seed.profile.id,
      title: seed.script.title,
      brief: 'A different brief entirely',
      burnSubtitles: false,
      scenes: [scene(1), scene(2), scene(3)],
      referenceIds: [],
    });
    // The approval is still approved. Only the content moved.
    expect(h.store.getApprovalRequest(approval.id)?.state).toBe('approved');

    await expect(
      h.live.liveJobsEnqueue(
        {
          scriptId: seed.script.id,
          approvalRequestId: approval.id,
          clientRequestId: newClientRequestId(),
          intent: approval.intent,
        },
        { origin: 'studio' },
      ),
      // A stale preflight is caught first and is the same refusal in spirit; re-running preflight
      // then reaches the snapshot comparison, which is what the second half asserts.
    ).rejects.toMatchObject({ code: PREFLIGHT_STALE });

    await h.application.preflightRun(seed.script.id);
    await expect(
      h.live.liveJobsEnqueue(
        {
          scriptId: seed.script.id,
          approvalRequestId: approval.id,
          clientRequestId: newClientRequestId(),
          intent: approval.intent,
        },
        { origin: 'studio' },
      ),
    ).rejects.toMatchObject({ code: LIVE_APPROVAL_SNAPSHOT_MISMATCH });
  });

  /**
   * The other half of clarification 3: a **newer** approval must not retroactively authorize an
   * older live job, and it does not, because the job binds one approval id and re-checks that one.
   */
  it('binds one approval and does not accept a later one in its place', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const seed = await seededScript(h);
    const first = await approvedRequest(h, seed);
    const created = await h.live.liveJobsEnqueue(
      {
        scriptId: seed.script.id,
        approvalRequestId: first.id,
        clientRequestId: newClientRequestId(),
        intent: first.intent,
      },
      { origin: 'studio' },
    );
    const bound = h.store.getLiveJobAuthorization(created.id);
    expect(bound?.approvalRequestId).toBe(first.id);

    // M06-1c §6. The job carries its own answer to "who was present, and when did they prove it",
    // copied at creation. This approval was decided with a typed code, so the mode is `per_action`
    // and there is no session id to record; the session and switched-off modes are pinned in
    // `presence-session.test.ts`.
    const presenceRecord = h.store.getJobPresenceAuthorization(created.id);
    expect(presenceRecord?.authorizationMode).toBe('per_action');
    expect(presenceRecord?.presenceRequired).toBe(true);
    expect(presenceRecord?.presenceSessionId).toBeNull();
    expect(presenceRecord?.approvalRequestId).toBe(first.id);

    // A second approval for the same script exists and is approved. The job still points at the
    // first, and its authorization row cannot be rewritten to point anywhere else.
    const second = await approvedRequest(h, seed);
    expect(second.id).not.toBe(first.id);
    expect(h.store.getLiveJobAuthorization(created.id)?.approvalRequestId).toBe(first.id);
    expect(() => h.store.rebindLiveApprovalForTesting(created.id, second.id)).toThrow(
      /LIVE_JOB_AUTHORIZATIONS_APPEND_ONLY/u,
    );
  });

  // ---------------------------------------------------------------- AC 3

  /**
   * A preflight report that is no longer current **at the moment of submission** refuses the
   * submission — not merely at enqueue.
   *
   * The job is created while everything is current, and the script then moves. The application-time
   * gate has already run and passed, so the only thing that can catch this is the re-check inside
   * the reservation transaction, which is the one that happens with money on the line.
   */
  it('refuses to submit when the preflight report is stale at submission time', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);

    // Superseded after the job was created and before the worker claims it.
    await h.application.kocScriptsUpdate({
      scriptId: authorized.script.id,
      expectedRevision: authorized.script.revision,
      profileId: authorized.profile.id,
      title: authorized.script.title,
      brief: 'Edited after the job was created',
      burnSubtitles: false,
      scenes: [scene(1), scene(2)],
      referenceIds: [],
    });

    const session = scriptedSession();
    expect(await liveWorkerFor(h, session).processOne()).toBe(true);
    expect(session.launches, 'no browser may be started for an unauthorized submission').toBe(0);
    expect(session.submissions).toEqual([]);
    expect(h.store.getJob(authorized.job.id)).toMatchObject({
      state: 'waiting_for_user',
      error: { code: LIVE_AUTHORIZATION_STALE },
    });
    expect(h.store.getLiveGenerationReservation(authorized.job.id)).toBeNull();
    expect(h.store.requestLedgerForTesting(authorized.job.id)).toEqual([]);

    // Repair/review continues from current content. It creates a new approval and a new immutable
    // job; the predecessor is evidence and is never rebound or put back into execution.
    const predecessor = h.store.getJob(authorized.job.id)!;
    const currentScript = h.store.getKocScript(authorized.script.id)!;
    const currentReport = await h.application.preflightRun(currentScript.id);
    const currentSeed = { ...authorized, script: currentScript, report: currentReport };
    const currentIntent = generationIntent(h, currentSeed);
    const newApproval = await approvedRequest(h, currentSeed, currentIntent);
    const replacement = await h.live.liveJobsEnqueue(
      {
        scriptId: currentScript.id,
        approvalRequestId: newApproval.id,
        clientRequestId: newClientRequestId(),
        intent: currentIntent,
      },
      { origin: 'studio' },
    );
    expect(replacement.id).not.toBe(predecessor.id);
    expect(newApproval.id).not.toBe(authorized.approval.id);
    expect(h.store.getJob(predecessor.id)).toEqual(predecessor);
  });

  // ---------------------------------------------------------------- AC 4

  /**
   * The spend cap. A live job reserves exactly one generation, ever, and a second attempt at one is
   * refused with a stable code.
   *
   * The reservation is durable and never released, so this holds across a restart and across a
   * recovery that proved nothing was sent. That is stricter than the ledger deliberately: the
   * ledger stops an effect being *repeated*, and this stops one being produced that nobody
   * approved twice.
   */
  it('refuses a second generation in one live job with a stable code', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);
    const session = scriptedSession();
    await liveWorkerFor(h, session).processOne();
    expect(session.submissions).toHaveLength(1);
    const reservation = h.store.getLiveGenerationReservation(authorized.job.id);
    expect(reservation?.approvalRequestId).toBe(authorized.approval.id);

    // The job is put back in a claimable state and the ledger row released, so nothing *else* is
    // standing in the way. The cap alone must refuse.
    h.store.requeueForTesting(authorized.job.id);
    h.store.releaseLedgerForTesting(authorized.job.id);
    expect(await liveWorkerFor(h, session).processOne()).toBe(true);

    expect(session.submissions, 'the cap must prevent a second submission').toHaveLength(1);
    expect(h.store.getJob(authorized.job.id)?.state).toBe('waiting_for_user');
    expect(h.store.getJob(authorized.job.id)?.error?.code).toBe(LIVE_SPEND_CAP_EXCEEDED);
    // The reservation is unchanged and unremovable: it is the record that money was committed.
    expect(h.store.getLiveGenerationReservation(authorized.job.id)?.reservedAt).toBe(
      reservation?.reservedAt,
    );
    expect(() => h.store.deleteReservationForTesting(authorized.job.id)).toThrow(
      /LIVE_GENERATION_RESERVATIONS_APPEND_ONLY/u,
    );
    expect(LIVE_GENERATIONS_PER_JOB).toBe(1);
  });

  // ---------------------------------------------------------------- AC 5

  /**
   * The M03C ledger, unchanged, doing its job on the live path: a replacement attempt for a
   * generation that already succeeded replays the recorded result and drives nothing.
   *
   * This is a different mechanism from the spend cap above and is asserted separately, because they
   * fail in different circumstances and a reviewer must be able to see both hold.
   */
  it('replays a succeeded generation instead of submitting a second time', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);
    const session = scriptedSession();
    await liveWorkerFor(h, session).processOne();
    expect(h.store.getJob(authorized.job.id)?.state).toBe('succeeded');

    const key = deriveIdempotencyKey({ jobId: authorized.job.id, scope: 'node_artifact' });
    expect(h.store.getLedgerRequest(key)?.state).toBe(REQUEST_SUCCEEDED);

    // A replacement attempt: the job is claimable again, and the ledger still holds the result.
    h.store.requeueForTesting(authorized.job.id);
    expect(await liveWorkerFor(h, session).processOne()).toBe(true);

    expect(session.submissions, 'the submission count must be exactly one').toHaveLength(1);
    expect(session.launches, 'a replay must not start a browser').toBe(1);
    expect(h.store.getJob(authorized.job.id)?.state).toBe('succeeded');
    expect(h.store.requestLedgerForTesting(authorized.job.id)[0]?.resultRef).toMatch(
      /^provider_execution_/u,
    );
    expect(h.store.listProviderResults(authorized.job.id)).toHaveLength(1);
    expect(h.store.listAssets()).toHaveLength(1);
  });

  // ---------------------------------------------------------------- AC 6

  /**
   * A deadline that expires **after** the submission has begun is `uncertain`, and creates no
   * replacement attempt.
   *
   * The classification is `classifyDeadlineExpiry`, untouched: the last checkpoint is
   * `external_side_effect_started`, which is outside the safe-to-requeue allowlist, so the answer
   * is the cautious one. With real money that is the difference between one charge and two.
   */
  it('classifies a deadline that expires after submission as uncertain, with no new attempt', async () => {
    const clock = new FakeClock();
    const h = harness(clock);
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);

    const session = scriptedSession({
      onBeforeSubmit: () => {
        // The worker is now past the consequential boundary and stops reporting.
        clock.advance(LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS + 1);
        expect(h.store.enforceDeadlines('corr_live_sweep')).toBe(1);
      },
      outcome: () => {
        throw new Error('the hung live execution never returns a result');
      },
    });
    await liveWorkerFor(h, session).processOne();

    expect(h.store.getJob(authorized.job.id)?.state).toBe('uncertain');
    expect(h.store.getJob(authorized.job.id)?.error?.code).toBe('DEADLINE_CHECKPOINT_AMBIGUOUS');
    expect(
      h.store.attemptHistory(authorized.job.id),
      'an ambiguous expiry must create no replacement attempt',
    ).toHaveLength(1);
    const key = deriveIdempotencyKey({ jobId: authorized.job.id, scope: 'node_artifact' });
    expect(h.store.getLedgerRequest(key)?.state).toBe(REQUEST_UNCERTAIN);

    // Positive control for the deadline value: a live attempt is given the live deadline, so the
    // shorter fake one would not have fired here.
    expect(LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS).toBeGreaterThan(
      ACTION_ATTEMPT_DEADLINE_MILLISECONDS,
    );
  });

  /**
   * M06-1h §6. A prompt the verifier refused is named as that, with its sub-step and six numbers.
   *
   * The same refusal recurred across two live sittings as `LIVE_SURFACE_CHANGED` — "the provider
   * surface no longer matches" — when what had happened was a verification Echoo itself refused,
   * and the numbers that would have named the cause were computed and thrown away. The failure a
   * person reads now carries the key and the numbers, and carries nothing typed: the prompt is the
   * one field the assertion checks is absent.
   */
  it('fails a prompt refusal with its own code, the sub-step and the six numbers, and never the prompt', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);
    const session = scriptedSession({
      outcome: () => ({
        kind: 'surface_changed',
        outcome: ADAPTER_DEFINITE_FAILURE,
        missingElementKey: 'flow.compose.prompt:type_not_verified',
        accepted: false,
        promptVerification: {
          observedCharacterCount: 62,
          expectedCharacterCount: 63,
          exactVisibleTextMatch: false,
          nonEmpty: true,
          placeholderSupported: false,
          placeholderPresent: false,
        },
      }),
    });
    await liveWorkerFor(h, session).processOne();

    const job = h.store.getJob(authorized.job.id);
    expect(job?.error).toMatchObject({
      code: 'LIVE_PROMPT_NOT_VERIFIED',
      message:
        'flow.compose.prompt:type_not_verified: observedCharacterCount=62 expectedCharacterCount=63' +
        ' exactVisibleTextMatch=false nonEmpty=true placeholderSupported=false placeholderPresent=false',
    });
    const prompt = h.store.getGenerationIntent(authorized.job.id)?.prompt ?? '';
    expect(prompt.length).toBeGreaterThan(0);
    expect(job?.error?.message.includes(prompt)).toBe(false);
    // A definite pre-consequential refusal: no media, and a settled request rather than an uncertain one.
    expect(h.store.listAssets()).toEqual([]);
    const key = deriveIdempotencyKey({ jobId: authorized.job.id, scope: 'node_artifact' });
    expect(h.store.getLedgerRequest(key)?.state).not.toBe(REQUEST_UNCERTAIN);
  });

  /**
   * M06-1i §1. A settings sub-step that refused fails with its own code and names the sub-step, and
   * says what it compared. On 2026-09-16 the same refusal was reported as a readback mismatch
   * printing two identical signatures; the readback is no longer what a sub-step refusal reports.
   */
  it('fails a settings sub-step refusal with its own code, the sub-step and what it compared', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);
    const session = scriptedSession({
      outcome: () => ({
        kind: 'surface_changed',
        outcome: ADAPTER_DEFINITE_FAILURE,
        missingElementKey: 'flow.compose.settings:model_selection_not_verified',
        accepted: false,
        settingsRefusal: {
          reason: 'model_selection_not_verified',
          step: 'model_verify',
          expected: ['Nano Banana 2', '🍌 Nano Banana 2'],
          observed: '🍌 Nano Banana Pro arrow_drop_down',
          differences: [
            { index: 0, expected: 'U+004E', observed: 'U+1F34C' },
            { index: 16, expected: 'end', observed: 'U+0050' },
          ],
        },
      }),
    });
    await liveWorkerFor(h, session).processOne();

    const job = h.store.getJob(authorized.job.id);
    expect(job?.state).toBe('failed');
    expect(job?.error?.code).toBe('LIVE_SETTINGS_NOT_VERIFIED');
    expect(job?.error?.message).toBe(
      'flow.compose.settings:model_selection_not_verified: expected "Nano Banana 2" or' +
        ' "🍌 Nano Banana 2"; observed "🍌 Nano Banana Pro arrow_drop_down";' +
        ' first difference index 0: U+004E vs U+1F34C / index 16: end vs U+0050',
    );
    // §11: the session was told which job it ran, so its evidence is filed under it.
    expect(session.jobIds).toEqual([authorized.job.id]);
    const key = deriveIdempotencyKey({ jobId: authorized.job.id, scope: 'node_artifact' });
    expect(h.store.getLedgerRequest(key)?.state).not.toBe(REQUEST_UNCERTAIN);
  });

  it.each([
    'model_changed_by_provider',
    'duration_derived_mismatch',
    'reference_count_mismatch',
  ] as const)(
    'fails closed with LIVE_SETTINGS_NOT_VERIFIED for %s without recording a submission',
    async (reason) => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const authorized = await liveJob(h);
      const session = scriptedSession();
      session.runGeneration = async () => ({
        kind: 'surface_changed',
        outcome: ADAPTER_DEFINITE_FAILURE,
        accepted: false,
        missingElementKey: `flow.compose.settings:${reason}`,
        settingsRefusal: {
          reason,
          step: 'readback',
          expected: ['approved setting'],
          observed: 'different setting',
          differences: [],
        },
      });
      await liveWorkerFor(h, session).processOne();
      expect(h.store.getJob(authorized.job.id)?.error).toMatchObject({
        code: 'LIVE_SETTINGS_NOT_VERIFIED',
        retryable: false,
      });
      expect(h.store.getJob(authorized.job.id)?.error?.message).toContain(reason);
      expect(session.submissions).toEqual([]);
      const key = deriveIdempotencyKey({ jobId: authorized.job.id, scope: 'node_artifact' });
      expect(h.store.getLedgerRequest(key)?.state).not.toBe(REQUEST_UNCERTAIN);
    },
  );

  it('names a retired draft model and never substitutes or submits another model', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    // Seed an already-enqueued historical model; current capability remains retired afterwards.
    h.runtimeTruth.providerCapabilities[0]!.capabilities[1]!.models = ['Omni 1.1 Flash'];
    const authorized = await liveJob(h, 'Historical retired', {
      settings: {
        mediaType: 'video',
        model: 'Omni 1.1 Flash',
        aspectRatio: '9:16',
        resolution: '720p',
        duration: '8s',
        batchCount: 1,
      },
    });
    h.runtimeTruth.providerCapabilities[0]!.capabilities[1]!.models = ['Omni 1.2 Flash'];
    const session = scriptedSession();
    const models: string[] = [];
    session.runGeneration = async (input) => {
      models.push(input.settings!.model);
      return {
        kind: 'surface_changed',
        outcome: ADAPTER_DEFINITE_FAILURE,
        accepted: false,
        missingElementKey: 'flow.compose.settings:model_option_not_found',
        settingsRefusal: {
          reason: 'model_option_not_found',
          step: 'model_option',
          expected: ['volume_up Omni 1.1 Flash Leaving Dec 5'],
          observed: 'volume_up Omni 1.2 Flash',
          differences: [],
        },
      };
    };
    await liveWorkerFor(h, session).processOne();
    expect(models).toEqual(['Omni 1.1 Flash']);
    expect(session.submissions).toEqual([]);
    expect(h.store.getJob(authorized.job.id)?.error).toMatchObject({
      code: 'GENERATION_MODEL_RETIRED',
      retryable: false,
    });
    expect(h.store.getJob(authorized.job.id)?.error?.message).toContain(
      'Model này đã bị Google Flow gỡ — hãy chọn model khác',
    );
    expect(h.store.getGenerationIntent(authorized.job.id)?.settings.model).toBe('Omni 1.1 Flash');
  });

  it('refuses retired Omni 1.1 at preflight, approval preparation and pending-approved enqueue without remapping', async () => {
    const h = harness();
    const seed = await seededScript(h, 'Retired stored approval');
    const intent = generationIntent(h, seed, {
      settings: {
        mediaType: 'video',
        model: 'Omni 1.1 Flash',
        aspectRatio: '9:16',
        resolution: '720p',
        duration: '8s',
        batchCount: 1,
      },
    });
    // Historical approval snapshot, created before retirement; never rewritten.
    h.runtimeTruth.providerCapabilities[0]!.capabilities[1]!.models = ['Omni 1.1 Flash'];
    const approved = await approvedRequest(h, seed, intent);
    h.runtimeTruth.providerCapabilities[0]!.capabilities[1]!.models = ['Omni 1.2 Flash'];
    const before = h.store.getApprovalRequest(approved.id);
    const jobs = h.store.listJobs({ limit: 100 });
    const preflight = await h.application.studioGenerationPreflight({
      projectId: seed.project.id,
      providerId: 'google_flow',
      request: intent.settings,
      authorizedBudget: 0,
    });
    expect(preflight).toMatchObject({ canSubmit: false, refusalReason: 'model:Omni 1.1 Flash' });
    await expect(
      h.application.approvalsPrepare({
        scriptId: seed.script.id,
        kind: 'live_google_flow',
        summary: summary(seed.report.id, seed.report.estimatedCredits),
        generationIntent: intent,
      }),
    ).rejects.toMatchObject({
      code: 'LIVE_PROVIDER_CAPABILITY_UNAVAILABLE',
      message: 'model:Omni 1.1 Flash',
    });
    await expect(
      h.live.liveJobsEnqueue(
        {
          scriptId: seed.script.id,
          approvalRequestId: approved.id,
          clientRequestId: newClientRequestId(),
          intent,
        },
        { origin: 'studio' },
      ),
    ).rejects.toMatchObject({ code: PREFLIGHT_BLOCKED, message: 'model:Omni 1.1 Flash' });
    expect(h.store.listJobs({ limit: 100 })).toEqual(jobs);
    expect(h.store.getApprovalRequest(approved.id)).toEqual(before);
    expect(intent.settings.model).toBe('Omni 1.1 Flash');
  });

  it('refuses approving a pending retired snapshot before spending presence, and keeps rejection available', async () => {
    const h = harness();
    const seed = await seededScript(h, 'Pending retired');
    const intent = generationIntent(h, seed, {
      settings: {
        mediaType: 'video',
        model: 'Omni 1.1 Flash',
        aspectRatio: '9:16',
        resolution: '720p',
        duration: '8s',
        batchCount: 1,
      },
    });
    h.runtimeTruth.providerCapabilities[0]!.capabilities[1]!.models = ['Omni 1.1 Flash'];
    const pending = await h.application.approvalsPrepare({
      scriptId: seed.script.id,
      kind: 'live_google_flow',
      summary: summary(seed.report.id, seed.report.estimatedCredits),
      generationIntent: intent,
    });
    const issued = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: pending.id,
      subjectRevision: pending.revision,
      decision: 'approve',
    });
    h.runtimeTruth.providerCapabilities[0]!.capabilities[1]!.models = ['Omni 1.2 Flash'];
    const before = h.store.getApprovalRequest(pending.id);
    const jobs = h.store.listJobs({ limit: 100 });
    await expect(
      h.decisions.approvalsDecide({
        requestId: pending.id,
        expectedRevision: pending.revision,
        decision: 'approve',
        note: '',
        presence: { proofId: issued.proofId, code: h.presence.codeFor(issued.proofId) },
      }),
    ).rejects.toMatchObject({
      code: 'LIVE_PROVIDER_CAPABILITY_UNAVAILABLE',
      message: 'model:Omni 1.1 Flash',
    });
    expect(h.store.getApprovalRequest(pending.id)).toEqual(before);
    expect(h.store.listApprovalDecisions(pending.id)).toEqual([]);
    expect(h.store.listJobs({ limit: 100 })).toEqual(jobs);
    const rejectProof = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: pending.id,
      subjectRevision: pending.revision,
      decision: 'reject',
    });
    expect(
      await h.decisions.approvalsDecide({
        requestId: pending.id,
        expectedRevision: pending.revision,
        decision: 'reject',
        note: '',
        presence: { proofId: rejectProof.proofId, code: h.presence.codeFor(rejectProof.proofId) },
      }),
    ).toMatchObject({ state: 'rejected', summary: { requestedModel: 'Omni 1.1 Flash' } });
  });

  it.each(['Frames', 'Ingredients'] as const)(
    'round-trips Omni %s draft through approval/enqueue and binds mode to the snapshot',
    async (mode) => {
      const h = harness();
      const flow = h.runtimeTruth.providerCapabilities[0]!;
      const old = flow.capabilities.find(
        (c) => c.mediaType === 'video' && c.models.includes('Omni 1.2 Flash'),
      )!;
      flow.capabilities.unshift({
        ...structuredClone(old),
        models: ['Omni 1.2 Flash'],
        durations: providerDurationValues({
          durations: [],
          durationRange: OMNI_1_2_DURATION_RANGE,
        }),
        durationRange: OMNI_1_2_DURATION_RANGE,
      });
      const workspace = await h.application.studioWorkspacesCreate({
        name: `Mode ${mode}`,
        description: '',
        providerLink: {
          providerId: 'google_flow',
          value: 'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
        },
      });
      const content = await h.application.studioWorkspaceContentsCreate({
        projectId: workspace.projectId,
        contentDate: '2026-11-07',
        title: 'Mode draft',
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      const empty = h.store.getKocScript(content.scriptId)!;
      const script = (await h.application.kocScriptsUpdate({
        scriptId: empty.id,
        expectedRevision: empty.revision,
        profileId: empty.profileId,
        title: empty.title,
        brief: '',
        burnSubtitles: false,
        scenes: [{ order: 1, description: 'Mode snapshot', durationSeconds: 8 }],
        referenceIds: [],
      }))!;
      const seed = {
        project: h.store.getProject(workspace.projectId)!,
        profile: h.store.getKocProfile(script.profileId)!,
        script,
        report: await h.application.preflightRun(script.id),
      };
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
          videoMode: mode,
          batchCount: 1,
          budget: 0,
          promptOverride:
            mode === 'Frames' ? generationIntent(h, seed).prompt : 'A different draft',
          promptSource: {
            kind: 'ai_assist',
            jobId: 'assist_' + 'a'.repeat(32),
            packageDigest: 'b'.repeat(64),
            selectedAt: '2026-11-15T00:00:00.000Z',
          },
          pickedReferenceKeys: [],
          detachedKeys: [],
        },
      });
      expect(draft.configuration.videoMode).toBe(mode);
      const base = generationIntent(h, seed);
      const intent: GenerationIntent = {
        ...base,
        settings: generationSettingsSchema.parse({
          mediaType: 'video',
          model: draft.configuration.model,
          aspectRatio: draft.configuration.aspect,
          resolution: draft.configuration.resolution,
          duration: draft.configuration.duration,
          batchCount: draft.configuration.batchCount,
          videoMode: draft.configuration.videoMode,
        }),
      };
      await expect(
        h.application.approvalsPrepare({
          scriptId: seed.script.id,
          kind: 'live_google_flow',
          summary: summary(seed.report.id, 0),
          generationIntent: {
            ...intent,
            settings: { ...intent.settings, duration: '11s', videoMode: 'Frames' },
          },
        }),
      ).rejects.toMatchObject({ code: 'GENERATION_DURATION_UNSUPPORTED' });
      const approved = await approvedRequest(h, seed, intent);
      expect(approved.summary.requestedVideoMode).toBe(mode);
      const otherMode = mode === 'Frames' ? 'Ingredients' : 'Frames';
      if (intent.settings.mediaType !== 'video') throw new Error('Expected video fixture');
      expect(
        canonicalGenerationIntent({
          ...intent,
          settings: { ...intent.settings, videoMode: otherMode },
        }),
      ).not.toBe(canonicalGenerationIntent(intent));
      const request = {
        scriptId: seed.script.id,
        approvalRequestId: approved.id,
        clientRequestId: newClientRequestId(),
        intent,
        studioTarget: {
          kind: 'content_result' as const,
          projectId: workspace.projectId,
          contentId: content.id,
          sceneOrder: 1,
        },
      };
      await expect(
        h.live.liveJobsEnqueue(
          {
            ...request,
            intent: {
              ...intent,
              settings: { ...intent.settings, duration: '11s', videoMode: 'Frames' },
            },
          },
          { origin: 'studio' },
        ),
      ).rejects.toMatchObject({ code: 'GENERATION_DURATION_UNSUPPORTED' });
      await expect(
        h.live.liveJobsEnqueue(
          {
            ...request,
            intent: { ...intent, settings: { ...intent.settings, videoMode: otherMode } },
          },
          { origin: 'studio' },
        ),
      ).rejects.toMatchObject({ code: LIVE_APPROVAL_SNAPSHOT_MISMATCH });
      const job = await h.live.liveJobsEnqueue(request, { origin: 'studio' });
      expect(h.store.getGenerationIntent(job.id)?.settings).toMatchObject({
        model: 'Omni 1.2 Flash',
        videoMode: mode,
        duration: '8s',
      });
      expect(h.store.getGenerationIntent(job.id)?.intentDigest).toBe(
        createHash('sha256').update(canonicalGenerationIntent(intent)).digest('hex'),
      );
      const expectedSource = mode === 'Frames' ? draft.configuration.promptSource : null;
      expect(h.store.getStudioPromptSource(job.id)).toEqual(expectedSource);
      await h.application.studioGenerationDraftSave({
        contentId: content.id,
        sceneOrder: 1,
        targetKind: 'content_result',
        expectedRevision: draft.revision,
        configuration: { ...draft.configuration, promptOverride: 'Replaced after enqueue' },
      });
      expect(h.store.getStudioPromptSource(job.id)).toEqual(expectedSource);
      const reopened = new SqliteStore(path.join(h.root, 'echoo.sqlite'));
      try {
        expect(reopened.getGenerationIntent(job.id)?.settings).toEqual(intent.settings);
        expect(reopened.getStudioPromptSource(job.id)).toEqual(expectedSource);
      } finally {
        reopened.close();
      }
    },
  );

  /**
   * M06-1i §2, the positive control beside the refusal above: a readback that really did not match
   * keeps its own code, and now says where the two signatures part.
   */
  it('fails a readback mismatch with its own code and the first differing code points', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);
    const session = scriptedSession({
      outcome: () => ({
        kind: 'surface_changed',
        outcome: ADAPTER_DEFINITE_FAILURE,
        missingElementKey: 'flow.compose.settings:readback_mismatch',
        accepted: false,
        readback: {
          expected: ['🍌 Nano Banana Procrop_9_16x2', '🍌 Nano Banana Pro crop_9_16 x2'],
          observed: '🍌 Nano Banana Pro crop_9_16 x1',
          differences: [
            { index: 18, expected: 'U+0063', observed: 'U+0020' },
            { index: 30, expected: 'U+0032', observed: 'U+0031' },
          ],
        },
      }),
    });
    await liveWorkerFor(h, session).processOne();

    const job = h.store.getJob(authorized.job.id);
    expect(job?.error).toMatchObject({
      code: 'LIVE_SETTINGS_NOT_VERIFIED',
      message:
        'flow.compose.settings:readback_mismatch: Requested "🍌 Nano Banana Procrop_9_16x2" or' +
        ' "🍌 Nano Banana Pro crop_9_16 x2"; the composer read "🍌 Nano Banana Pro crop_9_16 x1";' +
        ' first difference index 18: U+0063 vs U+0020 / index 30: U+0032 vs U+0031',
    });
  });

  /**
   * The success boundary (clarification 5). A generation the provider accepted and whose media
   * never arrived is `uncertain` — not a failure, and certainly not a success.
   *
   * Money was spent, and this system does not hold the thing it paid for. That is exactly a
   * person's problem, and `uncertain` is what says so.
   */
  it('records an accepted generation with no media as uncertain, never as failed', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);
    const session = scriptedSession({
      outcome: () => ({
        kind: 'surface_changed',
        outcome: ADAPTER_UNCERTAIN,
        missingElementKey: 'video[src]',
        accepted: true,
      }),
    });
    await liveWorkerFor(h, session).processOne();

    expect(session.submissions).toHaveLength(1);
    expect(h.store.getJob(authorized.job.id)?.state).toBe('manual_review');
    const key = deriveIdempotencyKey({ jobId: authorized.job.id, scope: 'node_artifact' });
    expect(h.store.getLedgerRequest(key)?.state).toBe(REQUEST_UNCERTAIN);
    expect(h.store.listAssets(), 'no asset may be recorded for media nobody received').toEqual([]);

    // And it stays uncertain: no sweep closes it, so nothing retries a generation that may have
    // been billed (D-073, D-082).
    for (let sweep = 0; sweep < 5; sweep += 1) {
      h.store.recoverExpired('corr_sweep');
      h.store.enforceDeadlines('corr_sweep');
      h.store.expireOverdueApprovals('corr_sweep');
    }
    expect(h.store.getLedgerRequest(key)?.state).toBe(REQUEST_UNCERTAIN);
    expect(session.submissions).toHaveLength(1);
  });

  it('keeps a local pre-submit session exception a definite failure', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h, 'Pre-submit exception');
    const session = scriptedSession({ throwBeforeSubmit: true });
    await liveWorkerFor(h, session).processOne();

    expect(session.submissions).toEqual([]);
    expect(h.store.getJob(authorized.job.id)?.state).toBe('failed');
    expect(h.store.requestLedgerForTesting(authorized.job.id)[0]?.state).toBe(REQUEST_IN_FLIGHT);
    expect(h.store.hasAmbiguousLiveExternalOutcome(authorized.job.id)).toBe(false);
    expect(await h.decisions.reconciliationsList()).toEqual([]);
    expect((await h.application.studioJobRetryPlan(authorized.job.id))?.degrade).not.toBe(
      'not_retryable',
    );
  });

  it('sends a post-submit session exception to reconciliation and never offers Retry or release', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h, 'Ambiguous exception');
    const jobsBefore = h.store.listJobs({ limit: 100 }).length;
    const session = scriptedSession({ throwDuringProcessing: true });
    await liveWorkerFor(h, session).processOne();

    const key = deriveIdempotencyKey({ jobId: authorized.job.id, scope: 'node_artifact' });
    expect(session.submissions).toHaveLength(1);
    expect(h.store.listJobs({ limit: 100 })).toHaveLength(jobsBefore);
    expect(h.store.getJob(authorized.job.id)?.state).toBe('manual_review');
    expect(h.store.getLedgerRequest(key)?.state).toBe(REQUEST_UNCERTAIN);
    expect(h.store.getLiveGenerationReservation(authorized.job.id)).not.toBeNull();
    expect(h.store.getProviderExecution(authorized.job.id)?.state).toBe('submitted');
    expect(
      (await h.decisions.reconciliationsList()).map((request) => request.idempotencyKey),
    ).toContain(key);

    const center = await h.application.studioJobCenter();
    const generation = center.entries.find(
      (entry) => entry.generation.jobId === authorized.job.id,
    )?.generation;
    expect(generation).toBeDefined();
    const projected = projectStudioJob(generation!);
    expect(projected.status).toBe('unknown');
    expect(
      studioJobActions({ ...projected, job: generation! }, { hasSceneTarget: false }).actions,
    ).not.toContain('retry');
    expect((await h.application.studioJobRetryPlan(authorized.job.id))?.degrade).toBe(
      'not_retryable',
    );
    await expect(
      h.live.liveAuthorizationRelease({ jobId: authorized.job.id }, { origin: 'studio' }),
    ).rejects.toMatchObject({ code: LIVE_RELEASE_OUTCOME_UNCERTAIN });
    expect(h.store.listLiveAuthorizationReleases(authorized.approval.id)).toEqual([]);
  });

  it('projects an older failed row with in-flight post-submit evidence as unknown', async () => {
    const h = harness();
    const authorized = await liveJob(h, 'Legacy ambiguous exception');
    const claim = claimLiveForTest(
      h.store,
      'legacy_worker',
      LEASE_MILLISECONDS,
      'corr_claim',
      LIVE_GOOGLE_FLOW,
    );
    if (!claim) throw new Error('live job must be claimable');
    const intent = h.store.getGenerationIntent(authorized.job.id);
    if (!intent) throw new Error('live job intent missing');
    h.store.beginLiveGeneration(claim, intent.intentDigest, 'corr_begin');
    h.store.checkpointWithLease(claim, 'external_side_effect_started', {});
    h.store.transitionWithLease(claim, 'failed', 'corr_old_bug');

    expect(h.store.getJob(authorized.job.id)?.state).toBe('failed');
    expect(h.store.hasAmbiguousLiveExternalOutcome(authorized.job.id)).toBe(true);
    const center = await h.application.studioJobCenter();
    const generation = center.entries.find(
      (entry) => entry.generation.jobId === authorized.job.id,
    )?.generation;
    const projected = projectStudioJob(generation!);
    expect(projected.status).toBe('unknown');
    expect(
      studioJobActions({ ...projected, job: generation! }, { hasSceneTarget: false }).actions,
    ).not.toContain('retry');
    expect((await h.application.studioJobRetryPlan(authorized.job.id))?.degrade).toBe(
      'not_retryable',
    );
  });

  it('does not turn a post-submit persistence conflict into a pre-submit refusal', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h, 'Post-submit conflict');
    await liveWorkerFor(
      h,
      scriptedSession({ throwDuringProcessing: 'persistence_conflict' }),
    ).processOne();

    expect(h.store.getJob(authorized.job.id)?.state).toBe('manual_review');
    expect(
      h.store.getLedgerRequest(
        deriveIdempotencyKey({ jobId: authorized.job.id, scope: 'node_artifact' }),
      )?.state,
    ).toBe(REQUEST_UNCERTAIN);
  });

  it('keeps a definite post-submit provider failure distinct from uncertainty', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h, 'Definite provider failure');
    const session = scriptedSession({
      outcome: () => ({
        kind: 'surface_changed',
        outcome: ADAPTER_DEFINITE_FAILURE,
        missingElementKey: LIVE_TARGET_SUBMIT,
        accepted: true,
      }),
    });
    await liveWorkerFor(h, session).processOne();

    expect(session.submissions).toHaveLength(1);
    expect(h.store.getJob(authorized.job.id)?.state).toBe('failed');
    expect(
      h.store.getLedgerRequest(
        deriveIdempotencyKey({ jobId: authorized.job.id, scope: 'node_artifact' }),
      )?.state,
    ).toBe('failed');
    expect(h.store.hasAmbiguousLiveExternalOutcome(authorized.job.id)).toBe(false);
    expect(await h.decisions.reconciliationsList()).toEqual([]);
  });

  /**
   * The counterpart, and the positive control for the boundary above: M05 success is reached only
   * when the provider-owned result is exactly attributed, acquired, and durably linked.
   */
  it('succeeds only once the exact provider result reference is durable', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);
    const session = scriptedSession();
    await liveWorkerFor(h, session).processOne();

    const key = deriveIdempotencyKey({ jobId: authorized.job.id, scope: 'node_artifact' });
    expect(h.store.getLedgerRequest(key)).toMatchObject({
      state: REQUEST_SUCCEEDED,
    });
    expect(h.store.requestLedgerForTesting(authorized.job.id)[0]?.resultRef).toMatch(
      /^provider_execution_/u,
    );
    expect(h.store.listProviderResults(authorized.job.id)).toMatchObject([
      {
        providerResultId: 'fe_id_12345678-1234-4234-8234-123456789abc',
        outputIndex: 1,
        variant: 'original',
      },
    ]);
    expect(h.store.listAssets()).toHaveLength(1);
    expect(h.store.getJob(authorized.job.id)?.state).toBe('succeeded');
    expect(h.store.getJob(authorized.job.id)?.executionClass).toBe(LIVE_GOOGLE_FLOW);

    // The checkpoint record distinguishes "we clicked" from "a generation exists".
    const phases = h.store.checkpointPhases(authorized.job.id);
    expect(phases.filter((phase) => phase === 'external_side_effect_started')).toHaveLength(2);
    expect(phases).toContain('provider_processing');
    expect(phases).toContain('provider_completed');
  });

  /**
   * The first paid attempt's actual failure, reproduced end to end.
   *
   * The important assertion is not merely that the job stopped: it is that it stopped with a code
   * naming the project boundary, having submitted nothing and clicked nothing, instead of sitting in
   * the composer-hydration wait until a lease expired.
   */
  it('refuses a generic Flow surface by name rather than waiting for a composer', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);
    const session = scriptedSession({
      projectContextMismatch: { reason: 'no_project_in_current_url', observedProjectId: null },
    });

    await liveWorkerFor(h, session).processOne();

    expect(session.submissions).toEqual([]);
    expect(h.store.getJob(authorized.job.id)).toMatchObject({
      state: 'waiting_for_user',
      error: { code: LIVE_PROJECT_CONTEXT_MISMATCH },
    });
    expect(h.store.checkpointPhases(authorized.job.id)).not.toContain(
      'external_side_effect_started',
    );
    expect(h.store.listProviderExecutions(authorized.job.id)).toEqual([]);
    expect(h.store.listProviderResults(authorized.job.id)).toEqual([]);
  });

  it('refuses a different Flow project by name and records which project it reached', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);
    const session = scriptedSession({
      projectContextMismatch: {
        reason: 'different_project',
        observedProjectId: '11111111-2222-4333-8444-555555555555',
      },
    });

    await liveWorkerFor(h, session).processOne();

    expect(session.submissions).toEqual([]);
    expect(h.store.getJob(authorized.job.id)).toMatchObject({
      state: 'waiting_for_user',
      error: { code: LIVE_PROJECT_CONTEXT_MISMATCH },
    });
    expect(h.store.listProviderExecutions(authorized.job.id)).toEqual([]);
  });

  /* ---------------------------------------------------------------- D-107: releasing an
   * authorization the durable record proves never reached the provider.
   *
   * The scenario these exist for is real and it happened once: surface preparation outran the
   * lease, another supervisor recovered the safe `before_external` checkpoint, and the replacement
   * attempt met the append-only one-generation reservation. Nothing had left the browser, and the
   * person's presence code was consumed anyway.
   * ------------------------------------------------------------------------------------------- */

  /** A live job that reserved its generation and then refused before reaching the provider. */
  async function refusedBeforeProvider(h: Harness, label: string) {
    const authorized = await liveJob(h, label);
    const session = scriptedSession({
      projectContextMismatch: { reason: 'no_project_in_current_url', observedProjectId: null },
    });
    await liveWorkerFor(h, session).processOne();
    expect(session.submissions, 'nothing may have been sent for this to be releasable').toEqual([]);
    return { authorized, session };
  }

  it('releases an authorization whose durable record proves the provider was never reached', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const { authorized } = await refusedBeforeProvider(h, 'Released');

    const evidence = h.store.liveAuthorizationReleaseEvidence(authorized.job.id);
    expect(evidence).toMatchObject({
      providerExecutionCount: 0,
      providerResultCount: 0,
      managedAssetCount: 0,
      persistedQuoteCount: 0,
      submitLifecycleCount: 0,
      uncertainSignalCount: 0,
    });

    const release = await h.live.liveAuthorizationRelease(
      { jobId: authorized.job.id },
      { origin: 'studio' },
    );
    expect(release).toMatchObject({
      contractVersion: 1,
      releasedJobId: authorized.job.id,
      approvalRequestId: authorized.approval.id,
      releaseEpoch: 1,
      releasedBy: 'studio',
    });
    expect(release.evidence).toEqual(evidence);

    // Append-only. The failed job is the evidence and it stays exactly as it failed.
    expect(h.store.getJob(authorized.job.id)).toMatchObject({
      state: 'waiting_for_user',
      error: { code: LIVE_PROJECT_CONTEXT_MISMATCH },
    });
    expect(h.store.getLiveGenerationReservation(authorized.job.id)).not.toBeNull();
    expect(h.store.getLiveJobAuthorization(authorized.job.id)?.jobId).toBe(authorized.job.id);
    expect(h.store.listLiveAuthorizationReleases(authorized.approval.id)).toHaveLength(1);
  });

  /**
   * What the release is *for*: the same approval, and the same presence code the person already
   * read, authorize one more live job. Without the release this is `LIVE_APPROVAL_ALREADY_SPENT`,
   * which is asserted directly below so the difference is attributable to the release and to
   * nothing else.
   */
  it('makes the same approval spendable exactly once more, and then never again', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const { authorized } = await refusedBeforeProvider(h, 'Respend');

    // Negative control first: before the release, the approval is spent.
    await expect(
      h.live.liveJobsEnqueue(
        {
          scriptId: authorized.script.id,
          approvalRequestId: authorized.approval.id,
          clientRequestId: newClientRequestId(),
          intent: authorized.approval.intent,
        },
        { origin: 'studio' },
      ),
    ).rejects.toMatchObject({ code: LIVE_APPROVAL_ALREADY_SPENT });

    await h.live.liveAuthorizationRelease({ jobId: authorized.job.id }, { origin: 'studio' });

    const replacement = await h.live.liveJobsEnqueue(
      {
        scriptId: authorized.script.id,
        approvalRequestId: authorized.approval.id,
        clientRequestId: newClientRequestId(),
        intent: authorized.approval.intent,
      },
      { origin: 'studio' },
    );
    expect(replacement.id).not.toBe(authorized.job.id);
    expect(replacement.executionClass).toBe(LIVE_GOOGLE_FLOW);

    // And the ceiling still holds at the new epoch: one release buys exactly one more job.
    await expect(
      h.live.liveJobsEnqueue(
        {
          scriptId: authorized.script.id,
          approvalRequestId: authorized.approval.id,
          clientRequestId: newClientRequestId(),
          intent: authorized.approval.intent,
        },
        { origin: 'studio' },
      ),
    ).rejects.toMatchObject({ code: LIVE_APPROVAL_ALREADY_SPENT });
  });

  /**
   * The named mutation check.
   *
   * A release must restore an authorization and start nothing. If any path from release reached a
   * provider Create, this number would not be zero — the same discipline that stops reconciliation
   * becoming a retry loop.
   */
  it('starts nothing: no provider submission follows a release', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const { authorized } = await refusedBeforeProvider(h, 'Mutation check');

    await h.live.liveAuthorizationRelease({ jobId: authorized.job.id }, { origin: 'studio' });

    // A live worker polling immediately afterwards must find nothing to claim: a release creates no
    // job, clears no state, and requeues nothing.
    const session = scriptedSession();
    const worker = liveWorkerFor(h, session);
    for (let poll = 0; poll < 5; poll += 1) {
      expect(await worker.processOne(), 'a release must not produce claimable work').toBe(false);
    }
    expect(session.launches).toBe(0);
    expect(session.submissions).toEqual([]);
    expect(h.store.listProviderExecutions(authorized.job.id)).toEqual([]);
    expect(h.store.listProviderResults(authorized.job.id)).toEqual([]);
    expect(h.store.getJob(authorized.job.id)?.state).toBe('waiting_for_user');
  });

  /**
   * D-107 visibility rather than a cap. The count is read from the append-only release rows, so it
   * cannot disagree with them, and it is zero on an approval nothing has released — which is what
   * makes a non-zero value a signal rather than decoration.
   */
  it('reports the release count on the approval a person decides on', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const untouched = await liveJob(h, 'Never released');
    expect(h.store.getApprovalRequest(untouched.approval.id)?.liveAuthorizationReleaseCount).toBe(
      0,
    );

    const { authorized } = await refusedBeforeProvider(h, 'Counted');
    expect(h.store.getApprovalRequest(authorized.approval.id)?.liveAuthorizationReleaseCount).toBe(
      0,
    );
    await h.live.liveAuthorizationRelease({ jobId: authorized.job.id }, { origin: 'studio' });
    expect(h.store.getApprovalRequest(authorized.approval.id)?.liveAuthorizationReleaseCount).toBe(
      1,
    );
    // A second release of the same approval, through a second job, advances it again — the count
    // follows the durable rows and is never a stored counter someone could forget to bump.
    const replacement = await h.live.liveJobsEnqueue(
      {
        scriptId: authorized.script.id,
        approvalRequestId: authorized.approval.id,
        clientRequestId: newClientRequestId(),
        intent: authorized.approval.intent,
      },
      { origin: 'studio' },
    );
    await liveWorkerFor(
      h,
      scriptedSession({
        projectContextMismatch: { reason: 'no_project_in_current_url', observedProjectId: null },
      }),
    ).processOne();
    await h.live.liveAuthorizationRelease({ jobId: replacement.id }, { origin: 'studio' });
    expect(h.store.getApprovalRequest(authorized.approval.id)?.liveAuthorizationReleaseCount).toBe(
      2,
    );
    expect(
      h.store.getApprovalRequest(untouched.approval.id)?.liveAuthorizationReleaseCount,
      'a release must not be attributed to another approval',
    ).toBe(0);
  });

  it('refuses to release the same authorization twice', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const { authorized } = await refusedBeforeProvider(h, 'Double release');

    await h.live.liveAuthorizationRelease({ jobId: authorized.job.id }, { origin: 'studio' });
    await expect(
      h.live.liveAuthorizationRelease({ jobId: authorized.job.id }, { origin: 'studio' }),
    ).rejects.toMatchObject({ code: LIVE_RELEASE_ALREADY_RELEASED });
    expect(h.store.listLiveAuthorizationReleases(authorized.approval.id)).toHaveLength(1);
  });

  it('refuses to release when a provider execution, and therefore a quote, was persisted', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    // A budget the quote fits inside, so the run reaches `authorizeProviderSubmit` rather than
    // stopping at the budget gate — the point here is the execution row, not the ceiling.
    const authorized = await liveJob(h, 'Quoted', { authorizedCreditBudget: 6 });
    // `control_not_ready` authorizes the provider submit — which is what writes the execution row
    // and its quote — and then stops before the click.
    const session = scriptedSession({ controlNotReady: true, quotedCredits: 6 });
    await liveWorkerFor(h, session).processOne();
    expect(session.submissions).toEqual([]);

    const evidence = h.store.liveAuthorizationReleaseEvidence(authorized.job.id);
    expect(evidence).toMatchObject({
      providerExecutionCount: 1,
      persistedQuoteCount: 1,
      providerResultCount: 0,
      managedAssetCount: 0,
    });
    expect(h.store.getProviderExecution(authorized.job.id)?.quotedCredits).toBe(6);

    await expect(
      h.live.liveAuthorizationRelease({ jobId: authorized.job.id }, { origin: 'studio' }),
    ).rejects.toMatchObject({ code: LIVE_RELEASE_PROVIDER_EXECUTION_PRESENT });
    expect(h.store.listLiveAuthorizationReleases(authorized.approval.id)).toEqual([]);
  });

  it('refuses to release when a provider result and a managed asset exist', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h, 'Completed');
    const session = scriptedSession();
    await liveWorkerFor(h, session).processOne();
    expect(h.store.getJob(authorized.job.id)?.state).toBe('succeeded');

    const evidence = h.store.liveAuthorizationReleaseEvidence(authorized.job.id);
    expect(evidence).toMatchObject({
      providerResultCount: 1,
      managedAssetCount: 1,
      providerExecutionCount: 1,
    });
    expect(evidence.submitLifecycleCount).toBeGreaterThan(0);

    await expect(
      h.live.liveAuthorizationRelease({ jobId: authorized.job.id }, { origin: 'studio' }),
    ).rejects.toMatchObject({ code: LIVE_RELEASE_PROVIDER_RESULT_PRESENT });
    expect(h.store.listLiveAuthorizationReleases(authorized.approval.id)).toEqual([]);
  });

  /**
   * The state the whole rule exists to exclude. `uncertain` means the outcome was never observed,
   * so "no evidence of a charge" is not evidence of no charge.
   */
  it('never releases an uncertain job', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h, 'Uncertain');
    const session = scriptedSession({
      outcome: () => ({
        kind: 'surface_changed',
        outcome: ADAPTER_UNCERTAIN,
        missingElementKey: LIVE_TARGET_SUBMIT,
        accepted: true,
      }),
    });
    await liveWorkerFor(h, session).processOne();
    expect(h.store.getJob(authorized.job.id)?.state).toBe('manual_review');

    expect(
      h.store.liveAuthorizationReleaseEvidence(authorized.job.id).uncertainSignalCount,
    ).toBeGreaterThan(0);
    await expect(
      h.live.liveAuthorizationRelease({ jobId: authorized.job.id }, { origin: 'studio' }),
    ).rejects.toMatchObject({ code: LIVE_RELEASE_OUTCOME_UNCERTAIN });
    expect(h.store.listLiveAuthorizationReleases(authorized.approval.id)).toEqual([]);
  });

  it('refuses to release a job that is not a live job with a bound authorization', async () => {
    const h = harness();
    const project = await h.application.projectsCreate('Fake project');
    const fake = await h.application.fakeJobsEnqueue(kocFixture(project.id));
    await expect(
      h.live.liveAuthorizationRelease({ jobId: fake.id }, { origin: 'studio' }),
    ).rejects.toMatchObject({ code: LIVE_RELEASE_NOT_RELEASABLE_JOB });
  });

  /** The live route is the Studio's; an orchestrator principal cannot release an authorization. */
  it('refuses a release that did not originate in the Studio', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const { authorized } = await refusedBeforeProvider(h, 'Wrong origin');
    await expect(
      h.live.liveAuthorizationRelease({ jobId: authorized.job.id }, { origin: 'mcp' }),
    ).rejects.toMatchObject({ code: LIVE_ORIGIN_FORBIDDEN });
    expect(h.store.listLiveAuthorizationReleases(authorized.approval.id)).toEqual([]);
  });

  /**
   * The durable half of the ceiling, probed directly.
   *
   * Nothing in the product can write an authorization at an epoch no release opened — the store
   * reads the epoch rather than accepting one. The trigger is what makes that a property of the
   * database instead of a property of this code path, so it is probed by raw SQL exactly as the
   * other unreachable-state controls are.
   */
  it('refuses an authorization epoch that no release opened', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const { authorized } = await refusedBeforeProvider(h, 'Forged epoch');
    expect(() => h.store.forgeAuthorizationEpochForTesting(authorized.job.id, 1)).toThrow(
      /LIVE_AUTHORIZATION_EPOCH_UNRELEASED/u,
    );
  });

  /** And the evidence half: a release cannot be written for a job carrying provider evidence. */
  it('refuses a release row for a job that has a provider result, at the database boundary', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h, 'Trigger evidence');
    await liveWorkerFor(h, scriptedSession()).processOne();
    expect(h.store.listProviderResults(authorized.job.id)).toHaveLength(1);
    expect(() => h.store.forgeAuthorizationReleaseForTesting(authorized.job.id)).toThrow(
      /LIVE_RELEASE_PROVIDER_EVIDENCE_PRESENT/u,
    );
  });

  it('classifies a not-ready submit as a definite pre-side-effect refusal', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);
    const session = scriptedSession({ controlNotReady: true });

    await liveWorkerFor(h, session).processOne();

    expect(session.submissions).toEqual([]);
    expect(h.store.getJob(authorized.job.id)).toMatchObject({
      state: 'waiting_for_user',
      error: { code: 'LIVE_SUBMIT_NOT_READY' },
    });
    expect(h.store.checkpointPhases(authorized.job.id)).not.toContain(
      'external_side_effect_started',
    );
    const key = deriveIdempotencyKey({ jobId: authorized.job.id, scope: 'node_artifact' });
    expect(h.store.getLedgerRequest(key)?.state).not.toBe(REQUEST_UNCERTAIN);
  });

  // ---------------------------------------------------------------- AC 7

  /**
   * A Google Flow surface that has changed enough to drop the ladder below its threshold stops the
   * run, interacts with nothing, and goes to the human-wait path.
   *
   * Two controls that describe identically is the realistic drift: the ladder cannot say which one
   * spends money, and picking the higher score would make the decision turn on a hair (D-079).
   */
  it('stops without interacting when the provider surface drifts below the threshold', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);
    const session = scriptedSession({ probe: driftedProbe() });
    await liveWorkerFor(h, session).processOne();

    expect(session.submissions, 'a drifted surface must produce no submission').toEqual([]);
    expect(h.store.getJob(authorized.job.id)?.state).toBe('waiting_for_user');
    expect(h.store.getJob(authorized.job.id)?.error?.code).toBe('LIVE_TARGET_UNRESOLVED');
    const events = h.store.locatorResolutionEventsForTesting(LIVE_TARGET_SUBMIT);
    expect(events.some((event) => event.eventKind === 'resolution_stopped')).toBe(true);
  });

  /**
   * The default state of a freshly enabled live slice: enabled, and unable to click anything.
   *
   * Clarification 4. The bootstrap candidate is a hypothesis nobody has verified, so it is not
   * last-known-good and the worker refuses. Promotion needs observations from the real surface, and
   * `promoteLocator` derives its verdicts from what was selected rather than from what a caller
   * claims — so nothing here can promote itself.
   */
  it('refuses to act when the live locator has never been promoted', async () => {
    const clock = new FakeClock();
    const h = harness(clock);
    // A candidate exists, describing the surface. Nothing is trusted.
    const version = nextGoogleFlowCandidateVersion(h.store);
    seedGoogleFlowLocatorCandidate(h.store, version);
    const rows = h.store.locatorRegistryForTesting(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT);
    expect(rows.length).toBeGreaterThan(0);
    expect(
      rows.every((row) => !row.isLastKnownGood),
      'a bootstrap candidate must never be last-known-good',
    ).toBe(true);
    expect(h.store.hasPromotedLocator(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT)).toBe(false);

    const authorized = await liveJob(h);
    const session = scriptedSession();
    await liveWorkerFor(h, session).processOne();

    expect(session.launches, 'no browser may start without a verified locator').toBe(0);
    expect(session.submissions).toEqual([]);
    expect(h.store.getJob(authorized.job.id)?.state).toBe('waiting_for_user');
    expect(h.store.getJob(authorized.job.id)?.error?.code).toBe(LIVE_LOCATOR_UNVERIFIED);

    // Waiting-for-user retains its old job lease. R1 forbids a new Chrome ownership epoch
    // until that lease expires; the explicit fixture must obey the same rule as production.
    expect(injectedChromeBroker(h.store).retain()).toBeNull();
    clock.advance(LEASE_MILLISECONDS + 1);

    // Positive control: promotion through the real rule makes the same job runnable, so the refusal
    // above proves the promotion requirement rather than a worker that never works.
    promoteLiveSubmitLocator(h.store);
    expect(h.store.hasPromotedLocator(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT)).toBe(true);
    const next = await liveJob(h, 'Second');
    expect(await liveWorkerFor(h, session).processOne()).toBe(true);
    expect(h.store.getJob(next.job.id)?.state).toBe('succeeded');
  });

  /** The promotion rule itself is untouched: a candidate with no negative control cannot promote. */
  it('still requires both regression controls to promote a live locator', () => {
    const h = harness();
    const version = nextGoogleFlowCandidateVersion(h.store);
    seedGoogleFlowLocatorCandidate(h.store, version);
    h.store.recordLocatorRegression({
      provider: LIVE_PROVIDER,
      surface: LIVE_SURFACE,
      targetKey: LIVE_TARGET_SUBMIT,
      candidateVersion: version,
      fixtureKey: 'observed_compose',
      controlKind: 'positive',
      intendedElementKey: 'flow_submit',
      selectedElementKey: 'flow_submit',
    });
    expect(() =>
      h.store.promoteLocator({
        provider: LIVE_PROVIDER,
        surface: LIVE_SURFACE,
        targetKey: LIVE_TARGET_SUBMIT,
        version,
        correlationId: 'corr_half_promote',
      }),
    ).toThrow(expect.objectContaining({ code: LOCATOR_PROMOTION_UNVERIFIED }));
    expect(h.store.hasPromotedLocator(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT)).toBe(false);
  });

  // ---------------------------------------------------------------- AC 8

  /**
   * No credential-shaped value reaches any durable row, event, audit payload, or diagnostic.
   *
   * The full authorized chain runs first, so this is a scan over a database that actually did
   * everything: minted a proof, approved with it, created a live job, submitted, and stored an
   * asset. A scan over an empty database would pass vacuously.
   */
  it('keeps every credential-shaped value out of durable rows, events, and audit payloads', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h);
    await liveWorkerFor(h, scriptedSession()).processOne();
    expect(h.store.getJob(authorized.job.id)?.state).toBe('succeeded');

    const dump = h.store.dumpAllRowsForTesting();
    expect(dump.length, 'the scan must actually have rows to look at').toBeGreaterThan(20);

    // Anything a session, a login, or a provider secret would look like.
    const credentialShaped =
      /\b(?:cookie|storagestate|user-data-dir|userdatadir|password|passwd|refresh_token|access_token|bearer|authorization|oauth|api[_-]?key|client_secret|session_id|sid=)\b/iu;
    const offenders = dump.filter((entry) => credentialShaped.test(entry.text));
    expect(offenders.map((entry) => `${entry.table}.${entry.column}`)).toEqual([]);

    // The presence code itself is the sharpest case: it exists, it authorized a real decision, and
    // it must appear in no row at all — only its salted hash does.
    const code = h.presence.notices[0]?.code;
    expect(code, 'a code must actually have been issued').toBeTruthy();
    expect(dump.filter((entry) => entry.text.includes(code ?? '<none>'))).toEqual([]);

    // Negative control: the detector fires on every form it is meant to catch, and does not fire on
    // ordinary durable content. Without this the assertion above would pass on a broken regex.
    for (const sample of [
      'set-cookie: session=abc',
      'storageState.json',
      '--user-data-dir=/home/user/.config/chrome',
      'Authorization: Bearer abc',
      'client_secret=xyz',
      'api_key=xyz',
    ]) {
      expect(credentialShaped.test(sample), sample).toBe(true);
    }
    expect(credentialShaped.test('job_49f2 succeeded with asset_1a2b')).toBe(false);
  });

  // ---------------------------------------------------------------- AC 9

  /**
   * The flag defaults off, and turning it on is an explicit act.
   *
   * Asserted on the composition rather than on behaviour: a runtime without the flag has no live
   * application service and no live worker, so it does not refuse a live enqueue — it has nothing
   * that could perform one. AC 1 covers the "on does not mean MCP can" half; this covers the
   * default.
   */
  it('declares the live slice scope the milestone was reviewed against', () => {
    expect(FIRST_LIVE_SLICE_SCOPE.milestone).toBe('M04A');
    expect(FIRST_LIVE_SLICE_SCOPE.originators).toEqual(['studio']);
    expect(FIRST_LIVE_SLICE_SCOPE.capabilities).toEqual(['text_to_video']);
    expect(FIRST_LIVE_SLICE_SCOPE.referencesEnabled).toBe(false);
    expect(FIRST_LIVE_SLICE_SCOPE.mcpMayTriggerLiveAction).toBe(false);
    // The scope is a declaration and the origin rule is the thing that enforces it. Both directions.
    expect(mayOriginateLiveAction('studio')).toBe(true);
    for (const origin of jobOrigins.filter((entry) => entry !== 'studio')) {
      expect(mayOriginateLiveAction(origin), origin).toBe(false);
    }
    // The live-class allowlist is pointed the safe way round: unknown is not live.
    expect(isLiveExecutionClass(LIVE_GOOGLE_FLOW)).toBe(true);
    expect(isLiveExecutionClass(DETERMINISTIC_FAKE)).toBe(false);
    expect(isLiveExecutionClass('provider_submit_pending')).toBe(false);
    expect(executionClasses).toEqual([DETERMINISTIC_FAKE, LIVE_GOOGLE_FLOW]);
  });

  it('refuses a live enqueue that did not originate in the Studio', async () => {
    const h = harness();
    const seed = await seededScript(h);
    const approval = await approvedRequest(h, seed);
    for (const origin of ['mcp', 'control_plane', 'mcp_or_local'] as const) {
      await expect(
        h.live.liveJobsEnqueue(
          {
            scriptId: seed.script.id,
            approvalRequestId: approval.id,
            clientRequestId: newClientRequestId(),
            intent: approval.intent,
          },
          { origin },
        ),
        origin,
      ).rejects.toMatchObject({ code: LIVE_ORIGIN_FORBIDDEN });
    }
    // Positive control beside them, so the refusals prove the rule rather than a broken route.
    const created = await h.live.liveJobsEnqueue(
      {
        scriptId: seed.script.id,
        approvalRequestId: approval.id,
        clientRequestId: newClientRequestId(),
        intent: approval.intent,
      },
      { origin: 'studio' },
    );
    expect(created.origin).toBe('studio');
    expect(created.executionClass).toBe(LIVE_GOOGLE_FLOW);
  });

  /** A required reference is exact identity, not a best-effort attachment boolean. */
  it('refuses a live job when its approved reference is no longer available', async () => {
    const h = harness();
    const seed = await seededScript(h);
    const reference = await new EchooApplication(h.store, h.assets).kocReferencesCreate({
      projectId: seed.project.id,
      profileId: seed.profile.id,
      label: 'Face still',
      kind: 'face',
      notes: '',
      mimeType: 'image/png',
      bytesBase64: Buffer.from([1, 2, 3, 4]).toString('base64'),
    });
    const script = await h.application.kocScriptsUpdate({
      scriptId: seed.script.id,
      expectedRevision: seed.script.revision,
      profileId: seed.profile.id,
      title: seed.script.title,
      brief: 'Brief',
      burnSubtitles: false,
      scenes: [scene(1), scene(2)],
      referenceIds: [reference.id],
    });
    const report = await h.application.preflightRun(seed.script.id);
    const referencedSeed = { ...seed, script: script!, report };
    const approval = await approvedRequest(h, referencedSeed);
    await h.application.kocReferencesArchive({
      referenceId: reference.id,
      expectedRevision: reference.revision,
      archived: true,
    });
    await expect(
      h.live.liveJobsEnqueue(
        {
          scriptId: seed.script.id,
          approvalRequestId: approval.id,
          clientRequestId: newClientRequestId(),
          intent: approval.intent,
        },
        { origin: 'studio' },
      ),
    ).rejects.toMatchObject({ code: 'LIVE_REFERENCE_UNRESOLVED' });
  });

  it('derives video reference truth from managed MIME and refuses a caller mislabel or Veo route', async () => {
    const h = harness();
    const seed = await seededVideoReference(h);
    const omniIntent = generationIntent(h, seed);
    expect(omniIntent.references).toMatchObject([{ mediaType: 'video', role: 'reference' }]);

    await expect(
      h.application.approvalsPrepare({
        scriptId: seed.script.id,
        kind: 'live_google_flow',
        summary: summary(seed.report.id, seed.report.estimatedCredits),
        generationIntent: {
          ...omniIntent,
          references: omniIntent.references.map((reference) => ({
            ...reference,
            mediaType: 'image' as const,
          })),
        },
      }),
    ).rejects.toMatchObject({ code: 'LIVE_REFERENCE_UNRESOLVED' });

    await expect(
      h.application.approvalsPrepare({
        scriptId: seed.script.id,
        kind: 'live_google_flow',
        summary: summary(seed.report.id, seed.report.estimatedCredits),
        generationIntent: {
          ...omniIntent,
          settings: { ...omniIntent.settings, model: 'Veo 3.1 - Lite' },
        },
      }),
    ).rejects.toMatchObject({
      code: LIVE_REFERENCE_CAPABILITY_UNAVAILABLE,
      message: expect.stringContaining('does not support a video as a reference source'),
    });

    await expect(
      h.application.approvalsPrepare({
        scriptId: seed.script.id,
        kind: 'live_google_flow',
        summary: summary(seed.report.id, seed.report.estimatedCredits),
        generationIntent: omniIntent,
      }),
    ).resolves.toMatchObject({ state: 'pending' });
  });

  it('refuses a now-unsupported video reference before opening a provider session', async () => {
    const h = harness();
    const seed = await seededVideoReference(h, 'Worker capability');
    const intent = generationIntent(h, seed);
    const approval = await approvedRequest(h, seed, intent);
    const job = await h.live.liveJobsEnqueue(
      {
        scriptId: seed.script.id,
        approvalRequestId: approval.id,
        clientRequestId: newClientRequestId(),
        intent,
      },
      { origin: 'studio' },
    );
    const session = scriptedSession();
    const withoutVideoInput: ProviderCapabilityView = {
      ...FLOW_CAPABILITY,
      capabilities: FLOW_CAPABILITY.capabilities.map((capability) =>
        capability.models.includes('Omni 1.2 Flash')
          ? {
              ...capability,
              referenceMediaInputs: [
                { mediaType: 'image' as const, role: 'reference' as const, maxCount: 4 },
              ],
            }
          : capability,
      ),
    };
    const worker = new LiveGoogleFlowWorker(h.store, h.assets, session, {
      owner: 'video-capability-worker',
      cdpBroker: injectedChromeBroker(h.store, 'video-capability-worker'),
      leaseMilliseconds: LEASE_MILLISECONDS,
      providerCapability: withoutVideoInput,
    });

    expect(await worker.processOne()).toBe(true);
    expect(session.launches).toBe(0);
    expect(session.submissions).toEqual([]);
    expect(h.store.getJob(job.id)?.error?.code).toBe(LIVE_REFERENCE_CAPABILITY_UNAVAILABLE);
  });

  /** KI-107's layer, on the live path: one intention is at most one live job, therefore one charge. */
  it('deduplicates a resent live intention into one job', async () => {
    const h = harness();
    const seed = await seededScript(h);
    const approval = await approvedRequest(h, seed);
    const clientRequestId = newClientRequestId();
    const first = await h.live.liveJobsEnqueue(
      {
        scriptId: seed.script.id,
        approvalRequestId: approval.id,
        clientRequestId,
        intent: approval.intent,
      },
      { origin: 'studio' },
    );
    const resent = await h.live.liveJobsEnqueue(
      {
        scriptId: seed.script.id,
        approvalRequestId: approval.id,
        clientRequestId,
        intent: approval.intent,
      },
      { origin: 'studio' },
    );
    expect(resent.id, 'a resend must return the job it already produced').toBe(first.id);
    expect(h.store.tableCounts().live_job_authorizations).toBe(1);
  });

  /**
   * One approval buys one live job. Without this, a person could approve once and a client could
   * spend that approval repeatedly — each new job passing its own per-job spend cap, because that
   * cap is per job. The ceiling has to be anchored at the evidence as well as at the work.
   */
  it('spends one approval on at most one live job', async () => {
    const h = harness();
    const seed = await seededScript(h);
    const approval = await approvedRequest(h, seed);
    await h.live.liveJobsEnqueue(
      {
        scriptId: seed.script.id,
        approvalRequestId: approval.id,
        clientRequestId: newClientRequestId(),
        intent: approval.intent,
      },
      { origin: 'studio' },
    );
    // A different client request identity, so KI-107's layer does not answer this one.
    await expect(
      h.live.liveJobsEnqueue(
        {
          scriptId: seed.script.id,
          approvalRequestId: approval.id,
          clientRequestId: newClientRequestId(),
          intent: approval.intent,
        },
        { origin: 'studio' },
      ),
    ).rejects.toMatchObject({ code: LIVE_APPROVAL_ALREADY_SPENT });
    expect(h.store.tableCounts().live_job_authorizations).toBe(1);
  });

  describe('CONCURRENCY-01 engine', () => {
    it('live_claim_requires_ownership_even_with_empty_table_and_injected_session_claims_with_fixture', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const j = await liveJob(h, 'Explicit ownership');
      const db = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
      try {
        expect(db.prepare('SELECT COUNT(*) AS n FROM chrome_attachment_owners').get()?.n).toBe(0);
        expect(h.store.claimNext('unowned', 1000, 'corr_unowned', LIVE_GOOGLE_FLOW)).toBeNull();
        expect(h.store.getJob(j.job.id)?.state).toBe('queued');
        expect(h.store.lease(j.job.id)).toBeNull();
        expect(db.prepare('SELECT COUNT(*) AS n FROM chrome_attachment_owners').get()?.n).toBe(0);
        const broker = injectedChromeBroker(h.store, 'explicit-fixture');
        const session = scriptedSession();
        expect(await liveWorkerFor(h, session, undefined, broker).processOne()).toBe(true);
        expect(h.store.getJob(j.job.id)?.state).toBe('succeeded');
        expect(db.prepare('SELECT owner FROM chrome_attachment_owners').get()?.owner).toBe(
          'explicit-fixture',
        );
        expect(session.submissions).toHaveLength(1);
      } finally {
        db.close();
      }
    });
    function limits(h: Harness, lanes: number, credits: number) {
      const current = h.store.getSystemSettings();
      h.store.setSystemSettings(
        {
          providerLibraryReconEnabled: current.providerLibraryReconEnabled,
          defaultMediaOutputParent: current.defaultMediaOutputParent,
          maxConcurrentJobs: lanes,
          maxInFlightCredits: credits,
          liveLaunchStaggerMs: current.liveLaunchStaggerMs,
          expectedRevision: current.revision,
        },
        'corr_limits',
      );
    }

    function claim(h: Harness): LeaseClaim {
      const next = claimLiveForTest(
        h.store,
        'concurrency-test',
        LEASE_MILLISECONDS,
        'corr_claim',
        LIVE_GOOGLE_FLOW,
      );
      if (!next) throw new Error('Expected a live claim');
      return next;
    }

    function reserve(h: Harness, c: LeaseClaim) {
      return h.store.beginLiveGeneration(
        c,
        h.store.getGenerationIntent(c.jobId)!.intentDigest,
        'corr_reserve',
      );
    }

    function ceilingEvents(h: Harness, jobId: string) {
      return h.store
        .listJobEvents(jobId)
        .filter((event) => event.eventType === 'live_exposure_ceiling_exceeded')
        .map((event) => event.payload);
    }

    function needsReviewEvents(h: Harness, jobId: string) {
      return h.store
        .listJobEvents(jobId)
        .filter((event) => event.eventType === 'live_exposure_needs_review')
        .map((event) => event.payload);
    }

    function quote(h: Harness, c: LeaseClaim, key: string, amount: number) {
      return h.store.authorizeProviderSubmit(
        c,
        key,
        {
          settings: h.store.getGenerationIntent(c.jobId)!.settings,
          references: [],
          quotedCredits: amount,
        },
        'corr_quote',
      );
    }

    function barrier() {
      let release!: () => void;
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { promise, release };
    }

    async function racers(h: Harness, claims?: LeaseClaim[]) {
      type Reply = {
        result?: { jobId?: string; decision?: string } | null;
        error?: { code: string; message: string };
      };
      let reservationReads = 0;
      const workers = [0, 1].map((i) => {
        const child = fork(
          path.resolve('tests/helpers/concurrency-process.ts'),
          [
            path.join(h.root, 'echoo.sqlite'),
            h.clock.now().toISOString(),
            claims ? 'reserve' : 'claim',
            ...(claims ? [JSON.stringify(claims[i])] : []),
          ],
          { execArgv: ['--import', 'tsx'], stdio: ['pipe', 'ignore', 'pipe', 'ipc'] },
        );
        let stderr = '';
        child.stderr?.on('data', (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        const ready = barrier();
        const result = new Promise<Reply>((resolve, reject) => {
          child.on('error', reject);
          child.on('exit', (code) => {
            if (code) reject(new Error(`Offline child exited ${String(code)}: ${stderr}`));
          });
          child.on('message', (message: Reply & { type: string }) => {
            if (message.type === 'ready') ready.release();
            // The deliberately non-atomic negative control parks both child processes here.
            if (message.type === 'reservation_read' && ++reservationReads === 2) {
              workers.forEach((worker) => worker.child.stdin!.write('G'));
            }
            if (message.type === 'result') resolve(message);
          });
        });
        cleanups.push(() => {
          if (child.connected) child.kill();
        });
        return { child, ready, result };
      });
      await Promise.all(workers.map((w) => w.ready.promise));
      workers.forEach((w) => w.child.send('go'));
      return Promise.all(workers.map((w) => w.result));
    }

    it('two_worker_processes_race_for_last_global_lane / claim_cap_two_with_one_active_and_two_contenders', async () => {
      const h = harness();
      limits(h, 2, 100);
      await liveJob(h, 'Active');
      await liveJob(h, 'Contender A');
      await liveJob(h, 'Contender B');
      const first = claim(h);
      const replies = await racers(h);
      expect(replies.filter((r) => r.result?.jobId)).toHaveLength(1);
      expect(replies.filter((r) => r.result === null)).toHaveLength(1);
      expect(h.store.lease(first.jobId)?.epoch).toBe(first.epoch);
      expect(claimLiveForTest(h.store, 'third', 1000, 'corr_third', LIVE_GOOGLE_FLOW)).toBeNull();
    });

    it('default_one_preserves_fixture_and_serial_order / default_one_preserves_full_execution_order', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const a = await liveJob(h, 'Serial A');
      const entered = barrier();
      const resume = barrier();
      const session = scriptedSession({
        aroundSurfaceReady: async (ready) => {
          entered.release();
          await resume.promise;
          return ready();
        },
        outcome: (prompt) =>
          completedBatch([
            prompt.includes('Serial A')
              ? 'fe_id_aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
              : 'fe_id_bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb',
          ]),
      });
      const scheduler = new ManualLiveScheduler();
      const worker = liveWorkerFor(h, session);
      const supervisor = new LiveWorkerSupervisor(worker, 1000, scheduler);
      supervisor.start();
      await scheduler.tick();
      await entered.promise;
      const b = await liveJob(h, 'Serial B');
      try {
        await scheduler.tick();
        expect(session.launches).toBe(1);
        expect(h.store.getJob(b.job.id)?.state).toBe('queued');
        expect(h.store.lease(b.job.id)).toBeNull();
        expect(
          claimLiveForTest(h.store, 'other-process', 1000, 'corr_other', LIVE_GOOGLE_FLOW),
        ).toBeNull();
        resume.release();
        await supervisor.stop();
        expect(h.store.getJob(a.job.id)?.state).toBe('succeeded');
        expect(h.store.listProviderResults(a.job.id)[0]?.assetId).toBeTruthy();
        await worker.processOne();
        expect(session.submissions).toEqual([a.approval.intent.prompt, b.approval.intent.prompt]);
        expect(h.store.getJob(b.job.id)?.state).toBe('succeeded');
        const eventTypes = h.store.events(a.job.id).map((event) => event.eventType);
        const ordered = [
          'job_started',
          'external_request_recorded',
          'provider_quote_reserved',
          'provider_execution_state',
          'external_request_settled',
          'job_succeeded',
        ];
        const positions = ordered.map((event) => eventTypes.indexOf(event));
        expect(positions.every((position) => position >= 0)).toBe(true);
        expect(positions).toEqual([...positions].sort((left, right) => left - right));
      } finally {
        resume.release();
        await supervisor.stop();
      }
    });

    it('studio_separate_scene_launches_while_a_running (existing enqueue contract)', async () => {
      const h = harness();
      limits(h, 2, 20);
      promoteLiveSubmitLocator(h.store);
      const workspace = await h.application.studioWorkspacesCreate({
        name: 'Separate scenes',
        description: '',
        providerLink: {
          providerId: 'google_flow',
          value: 'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
        },
      });
      const character = await h.application.studioCharactersCreate({
        projectId: workspace.projectId,
        name: 'Actor',
        invariantTraits: 'Synthetic character',
        mimeType: 'image/png',
        bytesBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
      });
      const content = await h.application.studioWorkspaceContentsCreate({
        projectId: workspace.projectId,
        contentDate: '2026-09-30',
        title: 'Two scenes',
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      await h.application.studioScriptImport({
        mode: 'commit',
        contentId: content.id,
        strategy: 'replace',
        expectedScriptRevision: 1,
        acceptedCharacterIdsBySceneOrder: { '1': [character.id], '2': [character.id] },
        sourceText: JSON.stringify({
          schema_version: 'echoo-script-v1',
          content: { title: 'Two scenes', summary: 'Separate launches', media_type: 'video' },
          scenes: [1, 2].map((order) => ({
            order,
            duration_sec: 8,
            visual_description: `Actor scene ${order}`,
            character_hints: ['Actor'],
            reference_requirements: [],
            storyboard_prompt: `Actor scene ${order}`,
          })),
        }),
      });
      const script = (await h.application.kocScriptsGet(content.scriptId))!;
      const canonical = (await h.application.kocReferencesGet(character.canonicalReferenceId))!;
      const enqueue = async (sceneOrder: number) => {
        const report = await h.application.preflightRun(script.id);
        const intent: GenerationIntent = {
          prompt: `Scene ${sceneOrder}`,
          settings: {
            mediaType: 'image',
            model: 'Nano Banana 2',
            aspectRatio: '9:16',
            batchCount: 1,
          },
          references: [
            {
              kind: 'local_managed_asset',
              referenceId: canonical.id,
              referenceRevision: canonical.revision,
              sha256: canonical.assetSha256,
              mediaType: 'image',
              role: 'reference',
            },
          ],
          outputDelivery: 'provider_original',
          authorizedCreditBudget: 0,
        };
        const approval = await h.application.approvalsPrepare({
          scriptId: script.id,
          kind: 'live_google_flow',
          generationIntent: intent,
          summary: {
            scriptRevision: script.revision,
            profileRevision: report.profileRevision,
            sceneCount: 2,
            referenceCount: 1,
            capabilityCount: report.requiredCapabilities.length,
            estimatedCredits: report.estimatedCredits,
            preflightVerdict: report.verdict,
            preflightReportId: report.id,
          },
        });
        const proof = await h.decisions.presenceChallengeCreate({
          purpose: 'approval_decision',
          subjectId: approval.id,
          subjectRevision: approval.revision,
          decision: 'approve',
        });
        await h.decisions.approvalsDecide({
          requestId: approval.id,
          expectedRevision: approval.revision,
          decision: 'approve',
          note: '',
          presence: { proofId: proof.proofId, code: h.presence.codeFor(proof.proofId) },
        });
        return h.live.liveJobsEnqueue(
          {
            scriptId: script.id,
            approvalRequestId: approval.id,
            clientRequestId: newClientRequestId(),
            intent,
            studioTarget: {
              kind: 'storyboard',
              projectId: workspace.projectId,
              contentId: content.id,
              sceneOrder,
            },
          },
          { origin: 'studio' },
        );
      };
      const a = await enqueue(1);
      const entered = barrier();
      const finish = barrier();
      const sessionA = scriptedSession({
        outcome: () => completedBatch(['fe_id_aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa']),
      });
      const run = sessionA.runGeneration.bind(sessionA);
      sessionA.runGeneration = (input) =>
        run({
          ...input,
          onReconciliationObservation: async () => {
            entered.release();
            await finish.promise;
            await input.onReconciliationObservation();
          },
        });
      const running = liveWorkerFor(h, sessionA).processOne();
      try {
        await entered.promise;
        const b = await enqueue(2);
        expect(h.store.getJob(a.id)?.state).toBe('running');
        expect(b.id).not.toBe(a.id);
        const authA = h.store.getLiveJobAuthorization(a.id)!;
        const authB = h.store.getLiveJobAuthorization(b.id)!;
        expect(authA.approvalRequestId).not.toBe(authB.approvalRequestId);
        expect(authA.presenceProofId).not.toBe(authB.presenceProofId);
        await liveWorkerFor(
          h,
          scriptedSession({
            outcome: () => completedBatch(['fe_id_bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb']),
          }),
        ).processOne();
        expect(h.store.getJob(b.id)?.state).toBe('succeeded');
        expect(h.store.getJob(a.id)?.state).toBe('running');
        finish.release();
        await running;
        expect(h.store.getJob(a.id)?.state).toBe('succeeded');
        const refreshed = await h.application.studioContentsGet(content.id);
        expect(refreshed?.sceneDetails?.['1']?.storyboardFrame?.jobId).toBe(a.id);
        expect(refreshed?.sceneDetails?.['2']?.storyboardFrame?.jobId).toBe(b.id);
        expect(h.store.getLiveGenerationReservation(a.id)?.idempotencyKey).not.toBe(
          h.store.getLiveGenerationReservation(b.id)?.idempotencyKey,
        );
      } finally {
        finish.release();
        await running;
      }
    });

    it('jobs_cannot_exchange_authority_or_identity while both claims are active', async () => {
      const h = harness();
      limits(h, 2, 20);
      await liveJob(h, 'Authority A', { authorizedCreditBudget: 10 });
      const a = claim(h);
      await liveJob(h, 'Authority B', { authorizedCreditBudget: 10 });
      const b = claim(h);
      for (const field of ['runId', 'nodeRunId', 'actionAttemptId'] as const) {
        expect(() => reserve(h, { ...a, [field]: b[field] })).toThrowError(
          expect.objectContaining({ code: 'CLAIM_IDENTITY_MISMATCH' }),
        );
      }
      const ra = reserve(h, a);
      const rb = reserve(h, b);
      expect(() => quote(h, a, rb.idempotencyKey, 6)).toThrowError(
        expect.objectContaining({ code: 'LIVE_EXPOSURE_IDENTITY_MISMATCH' }),
      );
      const ea = quote(h, a, ra.idempotencyKey, 6);
      const eb = quote(h, b, rb.idempotencyKey, 6);
      expect(() => h.store.startLiveProviderSubmit(a, eb.id, 'corr_wrong')).toThrowError(
        expect.objectContaining({ code: 'LIVE_SUBMIT_NOT_AUTHORIZED' }),
      );
      expect(h.store.getLiveCreditExposure(a.jobId)?.heldAmount).toBe(6);
      expect(h.store.getLiveCreditExposure(b.jobId)?.heldAmount).toBe(6);
      expect(h.store.startLiveProviderSubmit(a, ea.id, 'corr_a')).toBe(true);
      expect(h.store.startLiveProviderSubmit(b, eb.id, 'corr_b')).toBe(true);
    });

    it('credit_race_admits_both_and_the_later_commit_warns_once (D-191)', async () => {
      const h = harness();
      limits(h, 2, 10);
      const a = await liveJob(h, 'Credit A', { authorizedCreditBudget: 7 });
      const b = await liveJob(h, 'Credit B', { authorizedCreditBudget: 7 });
      const replies = await racers(h, [claim(h), claim(h)]);
      expect(replies.filter((r) => r.result?.decision === 'execute')).toHaveLength(2);
      const exposures = [a, b].map((j) => h.store.getLiveCreditExposure(j.job.id));
      expect(exposures.filter(Boolean)).toHaveLength(2);
      expect(exposures.reduce((total, e) => total + (e?.heldAmount ?? 0), 0)).toBe(14);
      expect([a, b].filter((j) => h.store.getLiveGenerationReservation(j.job.id))).toHaveLength(2);
      // The aggregate read is inside each admission's transaction: one commit saw 0 held and the
      // other saw 7. A non-atomic read would let both see 0 and neither would warn.
      const warnings = [a, b].flatMap((j) => ceilingEvents(h, j.job.id));
      expect(warnings).toEqual([expect.objectContaining({ held: 7, requested: 7, ceiling: 10 })]);
    });

    // ------------------------------------------------------------------ CONCURRENCY-01A (D-191)

    it('over_ceiling_admits_with_warning', async () => {
      const h = harness();
      limits(h, 2, 10);
      await liveJob(h, 'Over A', { authorizedCreditBudget: 7 });
      const a = claim(h);
      expect(reserve(h, a).decision).toBe('execute');
      expect(ceilingEvents(h, a.jobId)).toEqual([]);
      const preview = await h.application.studioGenerationPreflight({
        projectId: h.store.getJob(a.jobId)!.projectId,
        providerId: 'google_flow',
        request: h.store.getGenerationIntent(a.jobId)!.settings,
        authorizedBudget: 7,
      });
      // The confirmation card sees the same numbers before the person confirms; it never refuses.
      expect(preview.creditCeilingWarning).toEqual({ held: 7, requested: 7, ceiling: 10 });
      expect(preview.canSubmit).toBe(true);
      await liveJob(h, 'Over B', { authorizedCreditBudget: 7 });
      const b = claim(h);
      const admitted = reserve(h, b);
      expect(admitted.decision).toBe('execute');
      expect(ceilingEvents(h, b.jobId)).toEqual([
        {
          held: 7,
          requested: 7,
          ceiling: 10,
          contributingJobIds: [a.jobId],
          needsReviewJobIds: [],
        },
      ]);
      expect(h.store.getLiveCreditExposure(b.jobId)).toMatchObject({
        heldAmount: 7,
        disposition: 'held',
        revision: 1,
      });
      // The hold is created once: a replay of the same admission neither re-reserves nor re-warns.
      expect(reserve(h, b).decision).toBe('blocked');
      expect(h.store.getLiveCreditExposure(b.jobId)).toMatchObject({ heldAmount: 7, revision: 1 });
      expect(ceilingEvents(h, b.jobId)).toHaveLength(1);
      const db = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
      try {
        expect(
          db
            .prepare(
              `SELECT COUNT(*) AS n FROM live_credit_exposure_events WHERE job_id = ? AND reason = 'reserved'`,
            )
            .get(b.jobId)?.n,
        ).toBe(1);
      } finally {
        db.close();
      }
      // The job's own notice area reads the warning from its durable event.
      const center = await h.application.studioJobCenter();
      const view = center.entries.find((entry) => entry.generation.jobId === b.jobId)?.generation;
      expect(view?.creditCeilingWarning).toEqual({ held: 7, requested: 7, ceiling: 10 });
      const quiet = center.entries.find((entry) => entry.generation.jobId === a.jobId)?.generation;
      expect(quiet).not.toHaveProperty('creditCeilingWarning');
    });

    it('ceiling_zero_warns_but_admits', async () => {
      const h = harness();
      limits(h, 2, 0);
      await liveJob(h, 'Zero ceiling', { authorizedCreditBudget: 5 });
      const a = claim(h);
      expect(reserve(h, a).decision).toBe('execute');
      expect(h.store.getLiveCreditExposure(a.jobId)?.heldAmount).toBe(5);
      expect(ceilingEvents(h, a.jobId)).toEqual([
        expect.objectContaining({ held: 0, requested: 5, ceiling: 0 }),
      ]);
      // A zero reservation over a zero ceiling with nothing else held is not over: no warning.
      const zero = harness();
      limits(zero, 1, 0);
      await liveJob(zero, 'Zero budget', { authorizedCreditBudget: 0 });
      const z = claim(zero);
      expect(reserve(zero, z).decision).toBe('execute');
      expect(ceilingEvents(zero, z.jobId)).toEqual([]);
    });

    it('own_invalid_identity_still_refuses_only_that_job', async () => {
      const clock = new FakeClock();
      const h = harness(clock);
      limits(h, 2, 100);
      await liveJob(h, 'Own invalid', { authorizedCreditBudget: 10 });
      const old = claimLiveForTest(h.store, 'old', 100, 'corr_old', LIVE_GOOGLE_FLOW)!;
      reserve(h, old);
      const db = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
      try {
        const now = clock.now().toISOString();
        // A provider execution under another request key: the job's own facts no longer identify it.
        db.prepare(
          `INSERT INTO provider_executions (
             id, job_id, idempotency_key, requested_settings_json, applied_settings_json,
             applied_references_json, authorized_credit_budget, quoted_credits, reserved_credits,
             actual_charged_credits, state, created_at, updated_at
           ) VALUES ('provider_execution_stray', ?, 'req:stray', '{}', '{}', '[]', 10, 6, 6, NULL, 'prepared', ?, ?)`,
        ).run(old.jobId, now, now);
      } finally {
        db.close();
      }
      clock.advance(101);
      expect(h.store.recoverExpired('corr_expiry')).toBe(1);
      const replacement = claim(h);
      expect(replacement.jobId).toBe(old.jobId);
      expect(() => reserve(h, replacement)).toThrowError(
        expect.objectContaining({
          code: 'LIVE_EXPOSURE_EVIDENCE_INVALID',
          message: expect.stringContaining(`${old.jobId} (execution_identity_mismatch)`),
        }),
      );
      // Another job is admitted. The broken job is counted at its approved budget and named:
      // 10 (flagged) + 5 > 14 is a warning that carries it, never a refusal.
      limits(h, 2, 14);
      await liveJob(h, 'Unrelated', { authorizedCreditBudget: 5 });
      const other = claim(h);
      expect(other.jobId).not.toBe(old.jobId);
      expect(reserve(h, other).decision).toBe('execute');
      expect(h.store.getLiveCreditExposure(other.jobId)?.heldAmount).toBe(5);
      expect(needsReviewEvents(h, other.jobId)).toEqual([
        {
          needsReviewJobIds: [old.jobId],
          needsReviewReasons: ['execution_identity_mismatch'],
        },
      ]);
      expect(ceilingEvents(h, other.jobId)).toEqual([
        {
          held: 10,
          requested: 5,
          ceiling: 14,
          contributingJobIds: [old.jobId],
          needsReviewJobIds: [old.jobId],
        },
      ]);
    });

    it('quote_above_job_budget_still_refuses_before_create', async () => {
      const h = harness();
      limits(h, 1, 0);
      promoteLiveSubmitLocator(h.store);
      const j = await liveJob(h, 'Quote above budget', { authorizedCreditBudget: 10 });
      const session = scriptedSession({ quotedCredits: 11 });
      await liveWorkerFor(h, session).processOne();
      // Over the advisory ceiling, so admitted with a warning — and then the job's own approved
      // budget refuses the quote before Create, exactly as before.
      expect(ceilingEvents(h, j.job.id)).toEqual([
        expect.objectContaining({ held: 0, requested: 10, ceiling: 0 }),
      ]);
      expect(session.submissions).toHaveLength(0);
      expect(h.store.getProviderExecution(j.job.id)).toBeNull();
      expect(h.store.liveExposureFacts(j.job.id).phases).not.toContain(
        'external_side_effect_started',
      );
      expect(h.store.getJob(j.job.id)?.error?.code).toBe('LIVE_CREDIT_BUDGET_EXCEEDED');
    });

    it('lane_cap_still_hard', async () => {
      const h = harness();
      limits(h, 1, 0);
      await liveJob(h, 'Lane A', { authorizedCreditBudget: 5 });
      await liveJob(h, 'Lane B', { authorizedCreditBudget: 5 });
      const a = claim(h);
      reserve(h, a);
      expect(
        claimLiveForTest(h.store, 'blocked', 1000, 'corr_blocked', LIVE_GOOGLE_FLOW),
      ).toBeNull();
      limits(h, 2, 0);
      expect(claim(h).jobId).not.toBe(a.jobId);
    });

    it('provider_rejected_batch_releases_inflight_hold (CONCURRENCY-01A §2.3, worker path)', async () => {
      const h = harness();
      limits(h, 1, 10);
      promoteLiveSubmitLocator(h.store);
      const j = await liveJob(h, 'All rejected', {
        authorizedCreditBudget: 10,
        settings: {
          mediaType: 'video',
          model: 'Omni 1.2 Flash',
          aspectRatio: '16:9',
          resolution: '720p',
          duration: '10s',
          batchCount: 2,
        },
      });
      const session = scriptedSession({
        quotedCredits: 6,
        outcome: () => ({
          kind: 'batch',
          outcome: ADAPTER_DEFINITE_SUCCESS,
          batchOutcome: 'failed',
          candidates: [1, 2].map((ordinal) => ({
            ordinal,
            disposition: 'rejected_provider' as const,
            providerResultId: null,
            failureCopy: 'policy_refusal',
            pageSessionOrdinal: 0,
          })),
          outputs: [],
          diagnosticKey: 'flow.compose.result:outcome=all_failed',
          accepted: true,
        }),
      });
      await liveWorkerFor(h, session).processOne();
      expect(session.submissions).toHaveLength(1);
      // The §1 shape, produced by the current worker: ledger succeeded, execution rejected.
      const facts = h.store.liveExposureFacts(j.job.id);
      expect(facts).toMatchObject({
        ledger: 'succeeded',
        execution: 'rejected',
        jobState: 'failed',
      });
      expect(classifyLiveExposure(facts)).toEqual({ kind: 'release', reason: 'terminal_failure' });
      expect(h.store.getLiveCreditExposure(j.job.id)).toMatchObject({
        heldAmount: 0,
        disposition: 'released',
      });
      // Nothing is held for it, so the next job at exactly the threshold does not warn.
      await liveJob(h, 'Next', { authorizedCreditBudget: 10 });
      const next = claim(h);
      expect(reserve(h, next).decision).toBe('execute');
      expect(ceilingEvents(h, next.jobId)).toEqual([]);
      expect(needsReviewEvents(h, next.jobId)).toEqual([]);
    });

    async function chromeChild(h: Harness, mode: 'chrome_probe' | 'chrome_live') {
      const child = fork(
        path.resolve('tests/helpers/concurrency-process.ts'),
        [path.join(h.root, 'echoo.sqlite'), h.clock.now().toISOString(), mode],
        { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
      );
      cleanups.push(() => {
        if (child.connected) child.kill();
      });
      return new Promise<{ connections: number; jobId: string | null }>((resolve, reject) => {
        child.on('error', reject);
        child.on('exit', (code) => {
          if (code) reject(new Error(`Chrome ownership child exited ${String(code)}`));
        });
        child.on(
          'message',
          (message: {
            type: string;
            result: { connections: number; jobId: string | null };
            error?: unknown;
          }) => {
            if (message.type === 'ready') child.send('go');
            if (message.type === 'result') {
              if (message.error) reject(new Error(JSON.stringify(message.error)));
              else resolve(message.result);
            }
          },
        );
      });
    }

    it('foreign_process_probe_cannot_attach_while_chrome_owned (independent process)', async () => {
      const h = harness();
      await liveJob(h, 'Owner A');
      const owner = h.store.acquireChromeOwnership(
        'http://127.0.0.1:49999',
        'parent-owner',
        60000,
      )!;
      const c = h.store.claimNext(owner.owner, 60000, 'corr_owner', LIVE_GOOGLE_FLOW, owner)!;
      expect(c).not.toBeNull();
      expect(await chromeChild(h, 'chrome_probe')).toEqual({ connections: 0, jobId: null });
      expect(h.store.lease(c.jobId)?.owner).toBe(owner.owner);
    });

    it('probe_owner_prevents_live_cross_process_attach_race (independent process)', async () => {
      const h = harness();
      const j = await liveJob(h, 'Next live owner');
      const owner = h.store.acquireChromeOwnership('http://127.0.0.1:49999', 'probe-owner', 60000)!;
      expect(await chromeChild(h, 'chrome_live')).toEqual({ connections: 0, jobId: null });
      expect(h.store.getJob(j.job.id)?.state).toBe('queued');
      h.store.releaseChromeOwnership(owner);
      expect(await chromeChild(h, 'chrome_live')).toEqual({ connections: 1, jobId: j.job.id });
      expect(h.store.getProviderExecution(j.job.id)).toBeNull();
      expect(h.store.getLiveGenerationReservation(j.job.id)).toBeNull();
    });

    it('stalled_owner_with_live_lease_blocks_ownership_transfer', async () => {
      const clock = new FakeClock();
      const h = harness(clock);
      await liveJob(h, 'Stalled owner');
      const resource = 'http://127.0.0.1:49999';
      const old = h.store.acquireChromeOwnership(resource, 'old-process', 100)!;
      const c = h.store.claimNext(old.owner, 1000, 'corr_owner', LIVE_GOOGLE_FLOW, old)!;
      expect(c).not.toBeNull();
      const other = new SqliteStore(path.join(h.root, 'echoo.sqlite'), clock);
      cleanups.push(() => other.close());
      clock.advance(101);
      expect(other.acquireChromeOwnership(resource, 'new-process', 100)).toBeNull();
      expect(h.store.lease(c.jobId)?.owner).toBe('old-process');
      expect(() => h.store.heartbeat(c.jobId, c.owner, c.epoch, 1000)).toThrowError(
        expect.objectContaining({ code: 'CHROME_OWNER_FENCED' }),
      );
      clock.advance(900);
      const next = other.acquireChromeOwnership(resource, 'new-process', 100)!;
      expect(next.epoch).toBe(old.epoch + 1);
      expect(() => h.store.assertChromeOwnership(old)).toThrowError(
        expect.objectContaining({ code: 'CHROME_OWNER_FENCED' }),
      );
      expect(h.store.lease(c.jobId)?.owner).toBe('old-process');
      expect(h.store.getLiveGenerationReservation(c.jobId)).toBeNull();
      expect(h.store.getProviderExecution(c.jobId)).toBeNull();
      expect(other.claimNext('intruder', 1000, 'corr_foreign', LIVE_GOOGLE_FLOW)).toBeNull();
    });

    it('lower_lane_limit_drains_without_killing', async () => {
      const h = harness();
      limits(h, 4, 100);
      for (let i = 0; i < 5; i++) await liveJob(h, `Drain ${String(i)}`);
      const claims = Array.from({ length: 4 }, () => claim(h));
      limits(h, 1, 100);
      for (const c of claims) {
        expect(
          claimLiveForTest(h.store, 'blocked', 1000, 'corr_blocked', LIVE_GOOGLE_FLOW),
        ).toBeNull();
        h.store.heartbeat(c.jobId, c.owner, c.epoch, LEASE_MILLISECONDS);
        h.store.transitionWithLease(c, 'failed', 'corr_end');
      }
      expect(claim(h).jobId).not.toBe(claims[0]!.jobId);
    });

    it('lower_ceiling_preserves_holds_and_warns_next / reclaim_reuses_exposure_without_double_count', async () => {
      const h = harness();
      limits(h, 4, 20);
      await liveJob(h, 'Hold A', { authorizedCreditBudget: 7 });
      const a = claim(h);
      await liveJob(h, 'Hold B', { authorizedCreditBudget: 7 });
      const b = claim(h);
      await liveJob(h, 'Hold C', { authorizedCreditBudget: 0 });
      const c = claim(h);
      reserve(h, a);
      reserve(h, b);
      const beforeA = h.store.getLiveCreditExposure(a.jobId);
      limits(h, 4, 5);
      expect(reserve(h, a).decision).toBe('blocked');
      expect(h.store.getLiveCreditExposure(a.jobId)).toEqual(beforeA);
      // A zero-budget job is never over: 14 held + 0 requested is still above 5, so it warns.
      expect(reserve(h, c).decision).toBe('execute');
      expect(ceilingEvents(h, c.jobId)).toEqual([
        expect.objectContaining({ held: 14, requested: 0, ceiling: 5 }),
      ]);
      expect(h.store.getLiveCreditExposure(b.jobId)?.heldAmount).toBe(7);
      expect(h.store.getLiveCreditExposure(c.jobId)).toMatchObject({ heldAmount: 0 });
    });

    it('quote_less_equal_greater_than_current_hold / accepted_quote_reprices_before_create', async () => {
      const h = harness();
      await liveJob(h, 'Quote cases', { authorizedCreditBudget: 10 });
      const c = claim(h);
      const request = reserve(h, c);
      const execution = quote(h, c, request.idempotencyKey, 6);
      const reduced = h.store.getLiveCreditExposure(c.jobId);
      expect(reduced).toMatchObject({ heldAmount: 6, acceptedQuote: 6, revision: 2 });
      expect(quote(h, c, request.idempotencyKey, 6).id).toBe(execution.id);
      expect(h.store.getLiveCreditExposure(c.jobId)).toEqual(reduced);
      expect(() => quote(h, c, request.idempotencyKey, 8)).toThrowError(
        expect.objectContaining({ code: 'LIVE_QUOTE_EXCEEDS_HELD_EXPOSURE' }),
      );
      expect(h.store.liveExposureFacts(c.jobId).phases).not.toContain(
        'external_side_effect_started',
      );
      expect(h.store.getLiveCreditExposure(c.jobId)).toEqual(reduced);
    });

    it('settings_read_inside_reservation_transaction', async () => {
      const h = harness();
      limits(h, 2, 20);
      await liveJob(h, 'Setting race A', { authorizedCreditBudget: 10 });
      const a = claim(h);
      await liveJob(h, 'Setting race B', { authorizedCreditBudget: 10 });
      const b = claim(h);
      const other = new SqliteStore(path.join(h.root, 'echoo.sqlite'), h.clock);
      cleanups.push(() => other.close());
      const probe = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
      try {
        probe.exec('PRAGMA busy_timeout = 0');
        const policy = new LiveExecutionAccountingService();
        const observed: number[] = [];
        other.configureLiveExposurePolicy({
          classify: policy.classify,
          reprice: (held, quote) => policy.reprice(held, quote),
          reserve: (...args) => {
            observed.push(args[0]);
            // A concurrent settings writer cannot enter while admission checks these facts.
            expect(() => probe.exec('BEGIN IMMEDIATE')).toThrow(/locked/u);
            return policy.reserve(...args);
          },
        });
        limits(h, 2, 9); // committed after the contender connection opened
        expect(reserve({ ...h, store: other }, a).decision).toBe('execute');
        expect(ceilingEvents(h, a.jobId)).toEqual([
          expect.objectContaining({ held: 0, requested: 10, ceiling: 9 }),
        ]);
        limits(h, 2, 0); // writer enters after admission commits; it does not change A
        expect(h.store.getLiveCreditExposure(a.jobId)?.heldAmount).toBe(10);
        expect(reserve({ ...h, store: other }, b).decision).toBe('execute');
        expect(ceilingEvents(h, b.jobId)).toEqual([
          expect.objectContaining({ held: 10, requested: 10, ceiling: 0 }),
        ]);
        expect(observed).toEqual([9, 0]);
      } finally {
        probe.close();
      }
    });

    it('reclaim_reuses_exposure_without_double_count_and_never_reuses_generation_permit', async () => {
      const clock = new FakeClock();
      const h = harness(clock);
      limits(h, 1, 10);
      await liveJob(h, 'Reclaimed hold', { authorizedCreditBudget: 10 });
      const old = claimLiveForTest(h.store, 'old', 100, 'corr_old', LIVE_GOOGLE_FLOW)!;
      reserve(h, old);
      const exposure = h.store.getLiveCreditExposure(old.jobId);
      const permit = h.store.getLiveGenerationReservation(old.jobId);
      clock.advance(101);
      expect(h.store.recoverExpired('corr_expiry')).toBe(1);
      const replacement = claim(h);
      expect(replacement.jobId).toBe(old.jobId);
      expect(replacement.epoch).toBeGreaterThan(old.epoch);
      limits(h, 1, 0);
      // Matching exposure is reused even below H. The separate immutable permit still refuses
      // a second consequential request; this is not an aggregate-ceiling refusal.
      expect(() => reserve(h, replacement)).toThrowError(
        expect.objectContaining({ code: LIVE_SPEND_CAP_EXCEEDED }),
      );
      expect(h.store.getLiveCreditExposure(old.jobId)).toEqual(exposure);
      expect(h.store.getLiveGenerationReservation(old.jobId)).toEqual(permit);
      expect(h.store.getProviderExecution(old.jobId)).toBeNull();
    });

    it('terminal_release_preserves_known_nonzero_historical_charge', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const j = await liveJob(h, 'Known receipt', { authorizedCreditBudget: 10 });
      await liveWorkerFor(
        h,
        scriptedSession({
          quotedCredits: 6,
          outcome: () => completedBatch(['fe_id_aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa']),
          onBeforeSubmit: () => {
            const db = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
            try {
              db.prepare(
                'UPDATE provider_executions SET actual_charged_credits = 3 WHERE job_id = ?',
              ).run(j.job.id);
            } finally {
              db.close();
            }
          },
        }),
      ).processOne();
      expect(h.store.getLiveCreditExposure(j.job.id)?.heldAmount).toBe(0);
      expect(h.store.getProviderExecution(j.job.id)?.actualChargedCredits).toBe(3);
    });

    it('cancel_between_quote_and_marker_prevents_submit', async () => {
      const h = harness();
      await liveJob(h, 'Cancel quote', { authorizedCreditBudget: 10 });
      const c = claim(h);
      const r = reserve(h, c);
      const e = quote(h, c, r.idempotencyKey, 6);
      h.store.requestCancellation(c.jobId, 'corr_cancel');
      expect(h.store.startLiveProviderSubmit(c, e.id, 'corr_submit')).toBe(false);
      h.store.classifyAndApplyCancellation(c, 'corr_cancelled');
      expect(h.store.getJob(c.jobId)?.state).toBe('cancelled');
      expect(h.store.getLiveCreditExposure(c.jobId)).toMatchObject({
        heldAmount: 0,
        disposition: 'released',
      });
      expect(h.store.liveExposureFacts(c.jobId).phases).not.toContain(
        'external_side_effect_started',
      );
    });

    it('successful_paid_without_receipt_releases_inflight_hold / terminal_release_does_not_fabricate_actual_charge', async () => {
      const h = harness();
      limits(h, 1, 10);
      promoteLiveSubmitLocator(h.store);
      for (let i = 0; i < 3; i++) {
        const j = await liveJob(h, `Paid ${String(i)}`, { authorizedCreditBudget: 10 });
        const session = scriptedSession({
          quotedCredits: 6,
          outcome: () =>
            completedBatch([`fe_id_aaaaaaaa-1111-4111-8111-${String(i).padStart(12, '0')}`]),
          onBeforeSubmit: () => expect(h.store.getLiveCreditExposure(j.job.id)?.heldAmount).toBe(6),
        });
        await liveWorkerFor(h, session).processOne();
        expect(session.submissions).toHaveLength(1);
        expect(h.store.getJob(j.job.id)?.state).toBe('succeeded');
        expect(h.store.getLiveCreditExposure(j.job.id)).toMatchObject({
          heldAmount: 0,
          disposition: 'released',
          approvedAmount: 10,
          acceptedQuote: 6,
        });
        expect(h.store.getProviderExecution(j.job.id)).toMatchObject({
          actualChargedCredits: null,
          quotedCredits: 6,
        });
      }
    });

    it('terminal_rejection_without_actual_charge_releases_inflight_hold', async () => {
      const h = harness();
      await liveJob(h, 'Rejected', { authorizedCreditBudget: 10 });
      const c = claim(h);
      const r = reserve(h, c);
      const e = quote(h, c, r.idempotencyKey, 6);
      h.store.startLiveProviderSubmit(c, e.id, 'corr_submit');
      h.store.recordProviderCandidates(
        c,
        e.id,
        [
          {
            candidateOrdinal: 1,
            disposition: 'provider_failed',
            pageSessionOrdinal: 0,
            providerResultId: null,
            evidence: {},
          },
        ],
        'corr_candidates',
      );
      h.store.setProviderExecutionState(c, e.id, 'rejected', 'corr_rejected');
      h.store.completeExternalRequest(c, ADAPTER_DEFINITE_FAILURE, null, 'corr_settle');
      expect(classifyLiveExposure(h.store.liveExposureFacts(c.jobId))).toEqual({
        kind: 'release',
        reason: 'terminal_failure',
      });
      expect(h.store.getLiveCreditExposure(c.jobId)?.heldAmount).toBe(0);
      expect(h.store.getProviderExecution(c.jobId)?.actualChargedCredits).toBeNull();
    });

    it('unleased_manual_review_job_does_not_occupy_lane / exposure_release_matrix_rows_1_to_7', async () => {
      const h = harness();
      limits(h, 1, 10);
      promoteLiveSubmitLocator(h.store);
      const a = await liveJob(h, 'Unresolved A', { authorizedCreditBudget: 10 });
      await liveWorkerFor(
        h,
        scriptedSession({ quotedCredits: 6, throwDuringProcessing: true }),
      ).processOne();
      expect(h.store.getJob(a.job.id)?.state).toBe('manual_review');
      expect(h.store.lease(a.job.id)).toBeNull();
      expect(h.store.getLiveCreditExposure(a.job.id)).toMatchObject({
        heldAmount: 6,
        disposition: 'unresolved',
      });
      await liveJob(h, 'Next B', { authorizedCreditBudget: 5 });
      const b = claim(h);
      expect(b.jobId).not.toBe(a.job.id);
      expect(reserve(h, b).decision).toBe('execute');
      expect(ceilingEvents(h, b.jobId)).toEqual([
        expect.objectContaining({
          held: 6,
          requested: 5,
          ceiling: 10,
          contributingJobIds: [a.job.id],
        }),
      ]);
      expect(h.store.getLiveCreditExposure(a.job.id)?.heldAmount).toBe(6);
    });

    it.each(['unleased_uncertain', 'expired', 'fenced', 'active_reconciling'] as const)(
      'lane_occupancy_uses_current_lease_and_attempt: %s',
      async (shape) => {
        const clock = new FakeClock();
        const h = harness(clock);
        limits(h, 1, 20);
        await liveJob(h, 'Occupancy A', { authorizedCreditBudget: 10 });
        const a = claimLiveForTest(h.store, 'occupant', 100, 'corr_a', LIVE_GOOGLE_FLOW)!;
        const r = reserve(h, a);
        const e = quote(h, a, r.idempotencyKey, 6);
        h.store.startLiveProviderSubmit(a, e.id, 'corr_submit');
        h.store.transitionWithLease(a, 'uncertain', 'corr_uncertain');
        if (shape === 'active_reconciling')
          h.store.transitionWithLease(a, 'reconciling', 'corr_reconcile');
        if (shape === 'expired') clock.advance(101);
        const db = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
        try {
          if (shape === 'unleased_uncertain')
            db.prepare('DELETE FROM worker_leases WHERE job_id = ?').run(a.jobId);
          if (shape === 'fenced')
            db.prepare("UPDATE action_attempts SET fence_state = 'expired' WHERE id = ?").run(
              a.actionAttemptId,
            );
        } finally {
          db.close();
        }
        await liveJob(h, 'Occupancy B', { authorizedCreditBudget: 10 });
        const b = claimLiveForTest(h.store, 'next', 100, 'corr_b', LIVE_GOOGLE_FLOW);
        if (shape === 'active_reconciling') expect(b).toBeNull();
        else expect(b?.jobId).not.toBe(a.jobId);
        if (shape !== 'active_reconciling') expect(b).not.toBeNull();
        expect(h.store.getLiveCreditExposure(a.jobId)).toMatchObject({
          heldAmount: 6,
          disposition: 'unresolved',
        });
      },
    );

    it('one_lane_crashes_mid_run_other_completes / parallel_claims_have_distinct_leases_pages_and_heartbeats', async () => {
      const h = harness();
      limits(h, 2, 20);
      promoteLiveSubmitLocator(h.store);
      const a = await liveJob(h, 'Crash A', { authorizedCreditBudget: 10 });
      const entered = barrier();
      const resume = barrier();
      const first = scriptedSession({ quotedCredits: 6, throwDuringProcessing: true });
      const original = first.runGeneration.bind(first);
      first.runGeneration = async (input) =>
        original({
          ...input,
          onReconciliationObservation: async () => {
            entered.release();
            await resume.promise;
            await input.onReconciliationObservation();
          },
        });
      const running = liveWorkerFor(h, first).processOne();
      await entered.promise;
      const b = await liveJob(h, 'Survive B', { authorizedCreditBudget: 10 });
      const second = scriptedSession({ quotedCredits: 6 });
      await liveWorkerFor(h, second).processOne();
      expect(h.store.getJob(b.job.id)?.state).toBe('succeeded');
      expect(h.store.getJob(a.job.id)?.state).toBe('running');
      resume.release();
      await running;
      expect(h.store.getJob(a.job.id)?.state).toBe('manual_review');
      expect(h.store.getLiveCreditExposure(a.job.id)?.heldAmount).toBe(6);
      expect(h.store.getLiveCreditExposure(b.job.id)?.heldAmount).toBe(0);
      expect(h.store.listProviderResults(a.job.id)).toHaveLength(0);
      expect(h.store.listProviderResults(b.job.id)).toHaveLength(1);
    });

    it('cancel_after_marker_keeps_observing_and_holding', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const j = await liveJob(h, 'Cancel after marker', { authorizedCreditBudget: 10 });
      let observed = 0;
      const session = scriptedSession({
        quotedCredits: 6,
        onBeforeSubmit: () => {
          h.store.requestCancellation(j.job.id, 'corr_cancel');
          expect(h.store.getLiveCreditExposure(j.job.id)?.heldAmount).toBe(6);
        },
      });
      const original = session.runGeneration.bind(session);
      session.runGeneration = (input) =>
        original({
          ...input,
          onReconciliationObservation: async () => {
            await input.onReconciliationObservation();
            observed++;
          },
        });
      await liveWorkerFor(h, session).processOne();
      expect(observed).toBeGreaterThan(0);
      expect(session.submissions).toHaveLength(1);
      expect(h.store.getJob(j.job.id)?.state).toBe('succeeded');
      expect(h.store.getLiveCreditExposure(j.job.id)?.heldAmount).toBe(0);
    });

    it.each(['effect_occurred', 'effect_did_not_occur'] as const)(
      'manual %s uses the canonical classifier without changing actual charge',
      async (outcome) => {
        const h = harness();
        promoteLiveSubmitLocator(h.store);
        const j = await liveJob(h, 'Manual resolution', { authorizedCreditBudget: 10 });
        await liveWorkerFor(
          h,
          scriptedSession({ quotedCredits: 6, throwDuringProcessing: true }),
        ).processOne();
        const exposure = h.store.getLiveCreditExposure(j.job.id)!;
        const ledger = h.store.getLedgerRequest(exposure.idempotencyKey)!;
        const challenge = await h.decisions.presenceChallengeCreate({
          purpose: 'ledger_reconciliation',
          subjectId: exposure.idempotencyKey,
          subjectRevision: ledger.revision,
          decision: outcome,
        });
        await h.decisions.reconciliationsRecord({
          idempotencyKey: exposure.idempotencyKey,
          expectedRevision: ledger.revision,
          outcome,
          note: 'Synthetic offline reconciliation',
          presence: { proofId: challenge.proofId, code: h.presence.codeFor(challenge.proofId) },
        });
        expect(h.store.getLiveCreditExposure(j.job.id)?.heldAmount).toBe(
          outcome === 'effect_occurred' ? 6 : 0,
        );
        expect(classifyLiveExposure(h.store.liveExposureFacts(j.job.id)).kind).toBe(
          outcome === 'effect_occurred' ? 'hold' : 'release',
        );
        expect(h.store.getProviderExecution(j.job.id)?.actualChargedCredits).toBeNull();
      },
    );

    it('crash_and_expiry_preserve_job_exposure and fence old completion', async () => {
      const clock = new FakeClock();
      const h = harness(clock);
      await liveJob(h, 'Expire', { authorizedCreditBudget: 10 });
      const c = claim(h);
      const r = reserve(h, c);
      const e = quote(h, c, r.idempotencyKey, 6);
      h.store.startLiveProviderSubmit(c, e.id, 'corr_submit');
      const before = h.store.getLiveCreditExposure(c.jobId);
      clock.advance(LEASE_MILLISECONDS + 1);
      const reopened = new SqliteStore(path.join(h.root, 'echoo.sqlite'), clock);
      cleanups.push(() => reopened.close());
      new LiveExecutionApplication(reopened, h.runtimeTruth);
      reopened.recoverExpired('corr_recover');
      expect(reopened.getLiveCreditExposure(c.jobId)?.heldAmount).toBe(before?.heldAmount);
      expect(() =>
        h.store.completeExternalRequest(c, ADAPTER_DEFINITE_SUCCESS, null, 'corr_stale'),
      ).toThrowError(expect.objectContaining({ code: 'STALE_LEASE' }));
      expect(reopened.getLiveCreditExposure(c.jobId)?.heldAmount).toBe(6);
    });

    it('exposure_schema_only_allows_monotonic_transitions_and_preserves_generation_permit', async () => {
      const h = harness();
      await liveJob(h, 'Schema', { authorizedCreditBudget: 10 });
      const c = claim(h);
      reserve(h, c);
      const db = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
      try {
        const update = (assignment: string) =>
          db
            .prepare(
              `UPDATE live_credit_exposures SET ${assignment}, revision = revision + 1 WHERE job_id = ?`,
            )
            .run(c.jobId);
        for (const assignment of [
          "job_id = 'other'",
          "idempotency_key = 'other'",
          "intent_digest = 'other'",
          "approval_request_id = 'other'",
          "presence_proof_id = 'other'",
          'approved_amount = 11',
          'held_amount = 11',
        ]) {
          expect(() => update(assignment)).toThrow('LIVE_EXPOSURE_NON_MONOTONIC');
        }
        update('held_amount = 6');
        update("disposition = 'unresolved'");
        expect(() => update("disposition = 'held'")).toThrow('LIVE_EXPOSURE_NON_MONOTONIC');
        expect(() => update('held_amount = 7')).toThrow('LIVE_EXPOSURE_NON_MONOTONIC');
        update("disposition = 'released', held_amount = 0");
        for (const disposition of ['held', 'unresolved'])
          expect(() => update(`disposition = '${disposition}'`)).toThrow(
            'LIVE_EXPOSURE_NON_MONOTONIC',
          );
        expect(() =>
          db.prepare('DELETE FROM live_credit_exposures WHERE job_id = ?').run(c.jobId),
        ).toThrow('LIVE_EXPOSURE_APPEND_ONLY');
        expect(() =>
          db.prepare('DELETE FROM live_generation_reservations WHERE job_id = ?').run(c.jobId),
        ).toThrow('LIVE_GENERATION_RESERVATIONS_APPEND_ONLY');
        expect(reserve(h, c).decision).toBe('blocked');
      } finally {
        db.close();
      }
    });

    it.each([
      ['historical_success_tombstone_does_not_consume_current_ceiling', 'success', 'release'],
      ['historical_terminal_rejection', 'rejected', 'release'],
      ['historical_uncertain_tombstone_still_consumes_current_ceiling', 'uncertain', 'hold'],
      ['historical_unquoted_tombstone_holds_approved_budget', 'unquoted', 'hold'],
      [
        'invalid_historical_job_does_not_block_new_admission: contradictory',
        'contradictory',
        'invalid',
      ],
      [
        'invalid_historical_job_does_not_block_new_admission: provider_rejected_batch_uncovered',
        'provider_rejected_batch_uncovered',
        'invalid',
      ],
      [
        'invalid_historical_job_does_not_block_new_admission: provider_rejected_batch_with_result',
        'provider_rejected_batch_with_result',
        'invalid',
      ],
      [
        'historical_provider_rejected_batch_releases (CONCURRENCY-01A §2.3 real shape)',
        'provider_rejected_batch',
        'release',
      ],
      ['legacy_pre_candidate_success', 'pre_candidate', 'hold'],
      ['legacy_pre_phase_success', 'pre_phase', 'hold'],
      ['legacy_reload_era_success', 'reload', 'hold'],
    ])('%s (synthetic pre-032 database)', async (_name, shape, classification) => {
      const migrationRoot = path.join(temporaryRoot(), 'migrations');
      mkdirSync(migrationRoot);
      for (const file of readdirSync('packages/persistence/migrations').filter(
        (name) => /^\d{3}_.*\.sql$/u.test(name) && Number(name.slice(0, 3)) <= 31,
      )) {
        copyFileSync(
          path.join('packages/persistence/migrations', file),
          path.join(migrationRoot, file),
        );
      }
      const h = harness(new FakeClock(), { migrationsDirectory: migrationRoot });
      const batch = shape.startsWith('provider_rejected_batch');
      const j = await liveJob(h, 'Legacy shape', { authorizedCreditBudget: 10 });
      const c = claim(h);
      const intent = h.store.getGenerationIntent(j.job.id)!;
      const request = h.store.beginExternalRequest(c, intent.intentDigest, 'corr_old');
      const auth = h.store.getLiveJobAuthorization(j.job.id)!;
      const db = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
      try {
        const now = h.clock.now().toISOString();
        const execution = 'legacy_execution';
        const saveCandidate = db.prepare(
          `INSERT INTO provider_candidates
           (id, job_id, provider_execution_id, candidate_ordinal, disposition, provider_result_id,
            page_session_ordinal, observed_at, evidence_json, created_at)
           VALUES ('legacy_candidate', ?, ?, 1, ?, ?, 0, ?, '{}', ?)`,
        );
        db.prepare('INSERT INTO live_generation_reservations VALUES (?, ?, ?, ?, ?)').run(
          j.job.id,
          request.idempotencyKey,
          auth.approvalRequestId,
          auth.presenceProofId,
          now,
        );
        db.prepare(
          `INSERT INTO provider_executions VALUES (?, ?, ?, ?, ?, '[]', 10, 6, 6, NULL, ?, ?, ?)`,
        ).run(
          execution,
          j.job.id,
          request.idempotencyKey,
          JSON.stringify(intent.settings),
          JSON.stringify(intent.settings),
          shape === 'uncertain'
            ? 'uncertain'
            : shape === 'rejected' || batch
              ? 'rejected'
              : 'completed',
          now,
          now,
        );
        if (shape === 'unquoted')
          db.prepare('DELETE FROM provider_executions WHERE id = ?').run(execution);
        if (shape !== 'pre_phase') {
          h.store.checkpointWithLease(c, 'external_side_effect_started', {});
          if (batch) h.store.checkpointWithLease(c, 'provider_processing', {});
          else if (shape !== 'uncertain' && shape !== 'rejected')
            h.store.checkpointWithLease(c, 'provider_completed', {});
        }
        if (['success', 'pre_phase', 'reload', 'pre_candidate'].includes(shape)) {
          const result = h.store.recordProviderResults(
            c,
            execution,
            ['fe_id_aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'],
            'corr_old_result',
          )[0]!;
          if (shape === 'success' || shape === 'pre_phase')
            saveCandidate.run(j.job.id, execution, 'completed', result.id, now, now);
          // Reload-era M04/M05 predates candidate dispositions: retain the historical result but no T proof.
          if (shape === 'reload')
            h.store.checkpointWithLease(c, 'progress', { pageSessionOrdinal: 1 });
        } else if (shape === 'rejected' || (batch && shape !== 'provider_rejected_batch_uncovered'))
          // The uncovered variant records no candidate at all: without every slot's terminal
          // disposition the succeeded-ledger/rejected-execution pair stays a contradiction.
          saveCandidate.run(j.job.id, execution, 'rejected_provider', null, now, now);
        if (shape === 'provider_rejected_batch_with_result')
          h.store.recordProviderResults(
            c,
            execution,
            ['fe_id_cccccccc-3333-4333-8333-cccccccccccc'],
            'corr_old_stray_result',
          );
        // The §1 real shape: the provider accepted the request (ledger succeeded), then every
        // candidate failed at the provider (execution rejected) and the job failed.
        db.prepare('UPDATE request_ledger SET state = ? WHERE job_id = ?').run(
          ['uncertain', 'unquoted'].includes(shape)
            ? 'uncertain'
            : ['rejected', 'contradictory'].includes(shape)
              ? 'failed'
              : 'succeeded',
          j.job.id,
        );
        db.prepare('UPDATE jobs SET state = ? WHERE id = ?').run(
          ['uncertain', 'unquoted'].includes(shape)
            ? 'manual_review'
            : ['rejected', 'contradictory'].includes(shape) || batch
              ? 'failed'
              : 'succeeded',
          j.job.id,
        );
        db.prepare(
          "UPDATE action_attempts SET state = 'manual_review', finished_at = ? WHERE id = ?",
        ).run(now, c.actionAttemptId);
        db.prepare('DELETE FROM worker_leases WHERE job_id = ?').run(j.job.id);
        const oldPermit = db.prepare('SELECT * FROM live_generation_reservations').all();
        const oldExecutions = db.prepare('SELECT * FROM provider_executions').all();
        const upgraded = new SqliteStore(path.join(h.root, 'echoo.sqlite'), h.clock);
        cleanups.push(() => upgraded.close());
        const next = {
          ...h,
          store: upgraded,
          live: new LiveExecutionApplication(upgraded, h.runtimeTruth),
        };
        expect(upgraded.migrationVersions().at(-1)).toBe(currentMigrationVersions.at(-1));
        expect(db.prepare('SELECT * FROM live_generation_reservations').all()).toEqual(oldPermit);
        expect(db.prepare('SELECT * FROM provider_executions').all()).toEqual(oldExecutions);
        expect(db.prepare('SELECT COUNT(*) AS n FROM live_credit_exposures').get()?.n).toBe(0);
        expect(classifyLiveExposure(upgraded.liveExposureFacts(j.job.id)).kind).toBe(
          classification,
        );
        limits(next, 1, 10);
        await liveJob(next, 'New after legacy', { authorizedCreditBudget: 10 });
        const nextClaim = claim(next);
        // Whatever the historical job is, the new job is admitted (D-191). A held job counts at its
        // quote (6) or, unquoted, its approved budget; an invalid one at its approved budget (10).
        // Either way H + 10 > 10 is a warning, never a refusal.
        expect(reserve(next, nextClaim).decision).toBe('execute');
        expect(next.store.getLiveCreditExposure(nextClaim.jobId)).toMatchObject({
          heldAmount: 10,
        });
        expect(ceilingEvents(next, nextClaim.jobId)).toEqual(
          classification === 'release'
            ? []
            : [
                expect.objectContaining({
                  held: classification === 'invalid' || shape === 'unquoted' ? 10 : 6,
                  requested: 10,
                  ceiling: 10,
                  contributingJobIds: [j.job.id],
                  needsReviewJobIds: classification === 'invalid' ? [j.job.id] : [],
                }),
              ],
        );
        expect(needsReviewEvents(next, nextClaim.jobId)).toEqual(
          classification === 'invalid'
            ? [
                {
                  needsReviewJobIds: [j.job.id],
                  needsReviewReasons: [
                    shape === 'contradictory'
                      ? 'failed_ledger_with_output'
                      : 'succeeded_ledger_rejected_execution',
                  ],
                },
              ]
            : [],
        );
        expect(upgraded.getLiveCreditExposure(j.job.id)).toBeNull();
        const reopened = new SqliteStore(path.join(h.root, 'echoo.sqlite'), h.clock);
        expect(reopened.migrationVersions().filter((version) => version === 32)).toHaveLength(1);
        reopened.close();
      } finally {
        db.close();
      }
    });
  });

  // ---------------------------------------------------------------- M05 credit and result ownership

  it('submits when the exact provider quote is inside the authorized job budget', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h, 'Inside budget', { authorizedCreditBudget: 2 });
    const session = scriptedSession({ quotedCredits: 2 });
    expect(await liveWorkerFor(h, session).processOne()).toBe(true);
    expect(session.submissions).toHaveLength(1);
    expect(h.store.getProviderExecution(authorized.job.id)).toMatchObject({
      authorizedCreditBudget: 2,
      quotedCredits: 2,
      reservedCredits: 2,
      actualChargedCredits: null,
      state: 'completed',
    });
  });

  it('refuses before Create when the provider quote exceeds the authorized budget', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h, 'Over budget', { authorizedCreditBudget: 2 });
    const session = scriptedSession({ quotedCredits: 3 });
    expect(await liveWorkerFor(h, session).processOne()).toBe(true);
    expect(session.submissions).toEqual([]);
    expect(h.store.getJob(authorized.job.id)?.error?.code).toBe('LIVE_CREDIT_BUDGET_EXCEEDED');
    expect(h.store.getProviderExecution(authorized.job.id)).toBeNull();
  });

  it('tracks cumulative reservations and refuses the action that exhausts remaining budget', async () => {
    const h = harness();
    const authorized = await liveJob(h, 'Cumulative budget', { authorizedCreditBudget: 5 });
    const claim = claimLiveForTest(
      h.store,
      'budget-worker',
      LEASE_MILLISECONDS,
      'corr_budget_claim',
      LIVE_GOOGLE_FLOW,
    );
    if (claim?.jobId !== authorized.job.id) throw new Error('live job not claimable');
    const intent = h.store.getGenerationIntent(claim.jobId);
    if (!intent) throw new Error('generation intent missing');
    const applied = { settings: intent.settings, references: [], quotedCredits: 2 };
    const request = h.store.beginLiveGeneration(claim, intent.intentDigest, 'corr_budget_begin');
    h.store.authorizeProviderSubmit(claim, request.idempotencyKey, applied, 'corr_budget_a');
    // Concurrency binds the only permitted action to its exposure identity. A second action is
    // now refused even when its quote would fit the old cumulative ceiling.
    expect(() =>
      h.store.authorizeProviderSubmit(
        claim,
        'provider_action_b',
        { ...applied, quotedCredits: 3 },
        'corr_budget_b',
      ),
    ).toThrowError(expect.objectContaining({ code: 'LIVE_EXPOSURE_IDENTITY_MISMATCH' }));
    // Synthetic legacy accounting with multiple reserved actions still exercises the retained
    // cumulative guard; no current workflow is allowed to produce this shape.
    const legacy = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
    legacy
      .prepare(
        `INSERT INTO provider_executions
      SELECT 'legacy_action', job_id, 'provider_action_b', requested_settings_json, applied_settings_json,
        applied_references_json, authorized_credit_budget, 3, 3, NULL, state, created_at, updated_at
      FROM provider_executions WHERE job_id = ?`,
      )
      .run(claim.jobId);
    legacy.close();
    expect(() =>
      h.store.authorizeProviderSubmit(
        claim,
        'provider_action_c',
        { ...applied, quotedCredits: 1 },
        'corr_budget_c',
      ),
    ).toThrowError(expect.objectContaining({ code: 'LIVE_CREDIT_BUDGET_EXCEEDED' }));
  });

  it('refuses an unreadable quote and a settings readback mismatch before any provider action', async () => {
    const h = harness();
    const authorized = await liveJob(h, 'Readback refusal', { authorizedCreditBudget: 5 });
    const claim = claimLiveForTest(
      h.store,
      'readback-worker',
      LEASE_MILLISECONDS,
      'corr_readback_claim',
      LIVE_GOOGLE_FLOW,
    );
    if (claim?.jobId !== authorized.job.id) throw new Error('live job not claimable');
    const intent = h.store.getGenerationIntent(claim.jobId);
    if (!intent) throw new Error('generation intent missing');
    expect(() =>
      h.store.authorizeProviderSubmit(
        claim,
        'provider_bad_quote',
        { settings: intent.settings, references: [], quotedCredits: Number.NaN },
        'corr_bad_quote',
      ),
    ).toThrowError(expect.objectContaining({ code: 'LIVE_CREDIT_QUOTE_UNREADABLE' }));
    expect(() =>
      h.store.authorizeProviderSubmit(
        claim,
        'provider_bad_settings',
        {
          settings: { ...intent.settings, aspectRatio: '16:9' },
          references: [],
          quotedCredits: 0,
        },
        'corr_bad_settings',
      ),
    ).toThrowError(expect.objectContaining({ code: 'LIVE_SETTINGS_MISMATCH' }));
  });

  it('refuses without Create when an explicitly requested provider reference is not attached', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    h.store.upsertProviderAssetInventory([
      {
        providerAssetId: 'flow_asset_exact_123',
        mediaKind: 'image',
        stableLabel: null,
        // The durable provider content-id shape, because this test is about a reference that fails
        // to *attach*. A rotating `/asb/` locator would now be refused at authorisation instead
        // (D-112), which is a different rule with its own control below.
        canonicalMediaUrl: 'https://flow-content.google/image/259af48c-1182-4306-a198-52c515101ce5',
      },
    ]);
    const authorized = await liveJob(h, 'Provider reference', {
      references: [
        {
          kind: 'provider_asset',
          providerAssetId: 'flow_asset_exact_123',
          mediaType: 'image',
          role: 'reference',
        },
      ],
    });
    const session = scriptedSession({ dropAppliedReferences: true });
    expect(await liveWorkerFor(h, session).processOne()).toBe(true);
    expect(session.submissions).toEqual([]);
    expect(h.store.getJob(authorized.job.id)?.error?.code).toBe('LIVE_REFERENCE_UNRESOLVED');
  });

  /**
   * D-112, at the boundary the rule names: **authorisation**, not submit.
   *
   * A person approving a generation is deciding about an exact thing. Binding that decision to a
   * rotating session locator produces an approval that cannot be satisfied hours later — which is
   * not a hypothetical: it is how a person-approved batch cell was lost on 2026-09-04.
   */
  it('refuses to authorise a reference bound to a rotating session locator', async () => {
    const h = harness();
    const seed = await seededScript(h, 'Rotating locator');
    h.store.upsertProviderAssetInventory([
      {
        providerAssetId: 'flow_media_sha256_rotating',
        mediaKind: 'image',
        stableLabel: null,
        canonicalMediaUrl: 'https://lh3.googleusercontent.com/asb/AB-nOUZwDRmpMIefPSM19FTqy',
      },
      {
        providerAssetId: 'flow_media_sha256_durable',
        mediaKind: 'image',
        stableLabel: null,
        canonicalMediaUrl: 'https://flow-content.google/image/259af48c-1182-4306-a198-52c515101ce5',
      },
    ]);

    await expect(
      h.application.approvalsPrepare({
        scriptId: seed.script.id,
        kind: 'live_google_flow',
        summary: summary(seed.report.id, seed.report.estimatedCredits),
        generationIntent: generationIntent(h, seed, {
          references: [
            {
              kind: 'provider_asset',
              providerAssetId: 'flow_media_sha256_rotating',
              mediaType: 'image',
              role: 'reference',
            },
          ],
        }),
      }),
    ).rejects.toMatchObject({ code: LIVE_REFERENCE_IDENTITY_NOT_DURABLE });

    // An identity nobody has ever observed is refused for the same reason: the rule is an allowlist.
    await expect(
      h.application.approvalsPrepare({
        scriptId: seed.script.id,
        kind: 'live_google_flow',
        summary: summary(seed.report.id, seed.report.estimatedCredits),
        generationIntent: generationIntent(h, seed, {
          references: [
            {
              kind: 'provider_asset',
              providerAssetId: 'flow_media_sha256_unknown',
              mediaType: 'image',
              role: 'reference',
            },
          ],
        }),
      }),
    ).rejects.toMatchObject({ code: LIVE_REFERENCE_IDENTITY_NOT_DURABLE });

    // The positive control beside both: the durable provider content id is authorised, so the
    // refusals prove the rule rather than proving the route is broken.
    const authorised = await h.application.approvalsPrepare({
      scriptId: seed.script.id,
      kind: 'live_google_flow',
      summary: summary(seed.report.id, seed.report.estimatedCredits),
      generationIntent: generationIntent(h, seed, {
        references: [
          {
            kind: 'provider_asset',
            providerAssetId: 'flow_media_sha256_durable',
            mediaType: 'image',
            role: 'reference',
          },
        ],
      }),
    });
    expect(authorised.summary.referenceCount).toBe(1);
    expect(authorised.state).toBe('pending');
  });

  it('exposes a read-only Flow library inventory keyed by stable provider asset identity', async () => {
    const h = harness();
    h.store.upsertProviderAssetInventory([
      {
        providerAssetId: 'flow_asset_002',
        mediaKind: 'image',
        stableLabel: 'Character reference',
        canonicalMediaUrl: 'https://media.example/asset/002',
      },
    ]);
    expect((await h.live.liveSliceStatus()).providerAssets).toMatchObject([
      {
        provider: 'google.flow',
        providerAssetId: 'flow_asset_002',
        mediaKind: 'image',
        stableLabel: 'Character reference',
      },
    ]);
  });

  /**
   * PROVIDER-LIBRARY-RECON-01. Whether a live execution scans the whole Flow library is operator
   * policy read from System Settings, once per execution, through the worker's read-only port.
   *
   * The scan was the only thing the surface-ready callback did that depended on it. The lease
   * heartbeat, progress 25, the checkpoint and the cancellation check do not, so every OFF case
   * below asserts they still run, in the same order, from a callback given an empty list.
   */
  describe('the provider-library scan follows System Settings (PROVIDER-LIBRARY-RECON-01)', () => {
    const LIBRARY_ENTRY: ProviderLibraryEntry = {
      providerAssetId: 'flow_media_sha256_recon_fixture',
      mediaKind: 'image',
      stableLabel: null,
      canonicalMediaUrl: 'https://flow-content.google/image/5b0c6a44-2f1e-4d35-9a7c-0d3e1f2a4b6c',
    };
    const SURFACE_READY_DUTIES = [
      'heartbeat',
      'updateProgress:25',
      'checkpointWithLease:progress',
      'isCancellationRequested',
    ];

    /** Records, in order, which worker store calls run while `onSurfaceReady` is running. */
    function observingSurfaceReady(store: SqliteStore, calls: string[]) {
      return async (run: () => Promise<void>): Promise<void> => {
        const target = store as unknown as Record<string, (...args: unknown[]) => unknown>;
        const names = [
          'upsertProviderAssetInventory',
          'heartbeat',
          'updateProgress',
          'checkpointWithLease',
          'isCancellationRequested',
        ];
        for (const name of names) {
          const original = target[name]!;
          target[name] = (...args: unknown[]) => {
            calls.push(
              name === 'updateProgress' || name === 'checkpointWithLease'
                ? `${name}:${String(args[1])}`
                : name,
            );
            return original.apply(store, args);
          };
        }
        try {
          await run();
        } finally {
          // The wrappers are own properties; removing them restores the prototype methods.
          for (const name of names) Reflect.deleteProperty(target, name);
        }
      };
    }

    function setLibraryScan(h: Harness, enabled: boolean): void {
      const current = h.store.getSystemSettings();
      h.store.setSystemSettings(
        {
          providerLibraryReconEnabled: enabled,
          maxConcurrentJobs: current.maxConcurrentJobs,
          maxInFlightCredits: current.maxInFlightCredits,
          liveLaunchStaggerMs: current.liveLaunchStaggerMs,
          defaultMediaOutputParent: current.defaultMediaOutputParent,
          expectedRevision: current.revision,
        },
        'corr_recon_setting',
      );
    }

    it('OFF by default: surface-ready still heartbeats, reports 25, checkpoints and checks cancellation, and records no inventory', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const live = await liveJob(h, 'Recon off');
      expect(h.store.getSystemSettings().providerLibraryReconEnabled).toBe(false);
      const calls: string[] = [];
      const session = scriptedSession({
        providerLibrary: [LIBRARY_ENTRY],
        aroundSurfaceReady: observingSurfaceReady(h.store, calls),
      });
      expect(await liveWorkerFor(h, session, liveWorkerPolicyFor(h.store)).processOne()).toBe(true);

      expect(session.scanDecisions).toEqual([false]);
      expect(session.surfaceReadyEntries).toEqual([[]]);
      expect(calls).toEqual(SURFACE_READY_DUTIES);
      expect(h.store.listProviderAssetInventory()).toEqual([]);
      expect(h.store.getJob(live.job.id)?.state).toBe('succeeded');
      expect(session.submissions).toEqual([live.approval.intent.prompt]);
    });

    it('ON: the scan result reaches the inventory through the same callback, then the same duties run', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const live = await liveJob(h, 'Recon on');
      setLibraryScan(h, true);
      const calls: string[] = [];
      const session = scriptedSession({
        providerLibrary: [LIBRARY_ENTRY],
        aroundSurfaceReady: observingSurfaceReady(h.store, calls),
      });
      expect(await liveWorkerFor(h, session, liveWorkerPolicyFor(h.store)).processOne()).toBe(true);

      expect(session.scanDecisions).toEqual([true]);
      expect(session.surfaceReadyEntries).toEqual([[LIBRARY_ENTRY]]);
      expect(calls).toEqual(['upsertProviderAssetInventory', ...SURFACE_READY_DUTIES]);
      expect(h.store.listProviderAssetInventory()).toMatchObject([
        { providerAssetId: LIBRARY_ENTRY.providerAssetId, mediaKind: 'image' },
      ]);
      expect(h.store.getJob(live.job.id)?.state).toBe('succeeded');
    });

    it('OFF: a cancellation requested before surface-ready still stops the job at that checkpoint', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const live = await liveJob(h, 'Recon off cancel');
      const calls: string[] = [];
      const session = scriptedSession({
        beforeSurfaceReady: (jobId) => {
          const requested = h.store.requestCancellation(jobId!, 'corr_recon_cancel');
          expect(requested?.cancelRequested).toBe(true);
        },
        aroundSurfaceReady: observingSurfaceReady(h.store, calls),
      });
      expect(await liveWorkerFor(h, session, liveWorkerPolicyFor(h.store)).processOne()).toBe(true);

      expect(session.scanDecisions).toEqual([false]);
      // The whole duty list ran, and the cancellation check was the last thing that did.
      expect(calls).toEqual(SURFACE_READY_DUTIES);
      expect(h.store.getJob(live.job.id)?.state).toBe('cancelled');
      expect(session.submissions).toEqual([]);
      expect(h.store.listProviderAssetInventory()).toEqual([]);
    });

    it('an absent policy port is OFF, whatever System Settings says', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const live = await liveJob(h, 'Recon no port');
      setLibraryScan(h, true);
      const session = scriptedSession({ providerLibrary: [LIBRARY_ENTRY] });
      expect(await liveWorkerFor(h, session).processOne()).toBe(true);

      expect(session.scanDecisions).toEqual([false]);
      expect(session.surfaceReadyEntries).toEqual([[]]);
      expect(h.store.listProviderAssetInventory()).toEqual([]);
      expect(h.store.getJob(live.job.id)?.state).toBe('succeeded');
    });

    it('a policy read that throws is OFF, and the job continues', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const live = await liveJob(h, 'Recon port throws');
      let reads = 0;
      const failing: LiveWorkerPolicyPort = {
        providerLibraryScanEnabled: () => {
          reads += 1;
          throw new Error('system settings unreadable');
        },
      };
      const session = scriptedSession({ providerLibrary: [LIBRARY_ENTRY] });
      expect(await liveWorkerFor(h, session, failing).processOne()).toBe(true);

      expect(reads).toBe(1);
      expect(session.scanDecisions).toEqual([false]);
      expect(h.store.listProviderAssetInventory()).toEqual([]);
      expect(h.store.getJob(live.job.id)?.state).toBe('succeeded');
      expect(h.store.getJob(live.job.id)?.error).toBeFalsy();
    });

    it('reads System Settings fresh for each job, once, so a change applies to the next job without a restart', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const first = await liveJob(h, 'Recon fresh A');
      const second = await liveJob(h, 'Recon fresh B');
      const composed = liveWorkerPolicyFor(h.store);
      let reads = 0;
      const counted: LiveWorkerPolicyPort = {
        providerLibraryScanEnabled: () => {
          reads += 1;
          return composed.providerLibraryScanEnabled();
        },
      };
      const session = scriptedSession({
        providerLibrary: [LIBRARY_ENTRY],
        // Each job its own provider result, so the two outcomes never contend for one identity.
        outcome: (prompt) =>
          completedBatch([
            prompt === first.approval.intent.prompt
              ? 'fe_id_aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
              : 'fe_id_bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
          ]),
      });
      // One worker for both jobs: nothing is rebuilt between them.
      const worker = liveWorkerFor(h, session, counted);

      expect(await worker.processOne()).toBe(true);
      expect(session.scanDecisions).toEqual([false]);
      expect(h.store.listProviderAssetInventory()).toEqual([]);

      setLibraryScan(h, true);
      expect(await worker.processOne()).toBe(true);
      expect(session.scanDecisions).toEqual([false, true]);
      expect(reads, 'the port is read once per execution').toBe(2);
      expect(h.store.listProviderAssetInventory()).toMatchObject([
        { providerAssetId: LIBRARY_ENTRY.providerAssetId },
      ]);
      expect(h.store.getJob(first.job.id)?.state).toBe('succeeded');
      expect(h.store.getJob(second.job.id)?.state).toBe('succeeded');
    });

    it('OFF: a provider_asset reference with an existing inventory row still attaches', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      h.store.upsertProviderAssetInventory([LIBRARY_ENTRY]);
      const inventoryBefore = h.store.listProviderAssetInventory();
      const reference = {
        kind: 'provider_asset' as const,
        providerAssetId: LIBRARY_ENTRY.providerAssetId,
        mediaType: 'image' as const,
        role: 'reference' as const,
      };
      const live = await liveJob(h, 'Recon off reuse', { references: [reference] });
      const session = scriptedSession();
      expect(await liveWorkerFor(h, session, liveWorkerPolicyFor(h.store)).processOne()).toBe(true);

      expect(session.scanDecisions).toEqual([false]);
      expect(session.referenceIntents).toEqual([[reference]]);
      expect(session.submissions).toEqual([live.approval.intent.prompt]);
      expect(h.store.getJob(live.job.id)?.state).toBe('succeeded');
      // Nothing refreshed the row, and nothing needed to: the approval and the attachment used it.
      expect(h.store.listProviderAssetInventory()).toEqual(inventoryBefore);
    });
  });

  /**
   * REFERENCE-UPLOAD-EMPTY-LIBRARY-01 (D-183). A refused reference attach is classified by its stage:
   * a source that is gone stays `LIVE_REFERENCE_UNRESOLVED`; the provider's attach pipeline failing
   * on a valid source is `LIVE_PROVIDER_REFERENCE_ATTACH_FAILED`. Both refuse the same way, before
   * any provider execution, so what was reserved and spent is identical.
   */
  describe('reference attach refusals are classified by stage (REFERENCE-UPLOAD-EMPTY-LIBRARY-01)', () => {
    async function refusedAt(missingElementKey: string) {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const live = await liveJob(h, `Refused ${missingElementKey}`);
      const session = scriptedSession({ referenceRefusal: missingElementKey });
      expect(await liveWorkerFor(h, session).processOne()).toBe(true);
      const job = h.store.getJob(live.job.id);
      const diagnostic = h.store
        .listJobEvents(live.job.id)
        .find((event) => event.eventType === 'browser_operation_failed');
      return {
        job,
        diagnostic,
        submissions: session.submissions,
        executions: h.store.listProviderExecutions(live.job.id),
        results: h.store.listProviderResults(live.job.id),
        reserved: h.store.getLiveGenerationReservation(live.job.id) !== null,
      };
    }

    for (const [missingElementKey, code, failureKind] of [
      [
        'flow.compose.reference:picker_not_opened',
        LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
        'provider_reference_attach_failed',
      ],
      [
        'flow.compose.reference:picker_state_unknown',
        LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
        'provider_reference_attach_failed',
      ],
      [
        'flow.compose.reference:uploaded_asset_ambiguous:observed=2',
        LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
        'provider_reference_attach_failed',
      ],
      [
        'flow.compose.reference:option_not_found',
        'LIVE_REFERENCE_UNRESOLVED',
        'reference_unresolved',
      ],
    ] as const) {
      it(`refuses ${missingElementKey} as ${code}, naming the stage and submitting nothing`, async () => {
        const refused = await refusedAt(missingElementKey);

        expect(refused.job?.state).toBe('waiting_for_user');
        expect(refused.job?.error?.code).toBe(code);
        expect(refused.job?.error?.message).toContain(`(${missingElementKey})`);
        expect(refused.diagnostic?.payload).toEqual({ failureKind, elementKey: missingElementKey });
        expect(refused.submissions).toEqual([]);
        expect(refused.executions).toEqual([]);
      });
    }

    it('leaves identical spend and reservation state under either code', async () => {
      const shape = (refused: Awaited<ReturnType<typeof refusedAt>>) => ({
        state: refused.job?.state,
        retryable: refused.job?.error?.retryable,
        category: refused.job?.error?.category,
        submissions: refused.submissions,
        executions: refused.executions,
        results: refused.results,
        reserved: refused.reserved,
      });
      const provider = await refusedAt('flow.compose.reference:picker_not_opened');
      const source = await refusedAt('flow.compose.reference:option_not_found');

      expect(provider.job?.error?.code).not.toBe(source.job?.error?.code);
      expect(shape(provider)).toEqual(shape(source));
    });

    it('keeps the Echoo-side pre-check a reference-source failure, before any provider session', async () => {
      const h = harness();
      const seed = await seededVideoReference(h, 'Worker pre-check');
      const intent = generationIntent(h, seed);
      const approval = await approvedRequest(h, seed, intent);
      const job = await h.live.liveJobsEnqueue(
        {
          scriptId: seed.script.id,
          approvalRequestId: approval.id,
          clientRequestId: newClientRequestId(),
          intent,
        },
        { origin: 'studio' },
      );
      // The approved reference moves on between the authorization and the read of its bytes, which
      // is the window only the worker's own check covers (`beginLiveGeneration` re-checks content
      // before it). The read reports the next revision once authorization has happened.
      const store = h.store as unknown as Record<string, (...args: unknown[]) => unknown>;
      const begin = store.beginLiveGeneration!.bind(h.store);
      store.beginLiveGeneration = (...args: unknown[]) => {
        const result = begin(...args);
        const read = h.store.getKocReference.bind(h.store);
        store.getKocReference = (id: unknown) => {
          const row = read(id as string);
          return row?.id === seed.reference.id ? { ...row, revision: row.revision + 1 } : row;
        };
        return result;
      };
      const session = scriptedSession();
      promoteLiveSubmitLocator(h.store);
      expect(await liveWorkerFor(h, session).processOne()).toBe(true);

      expect(session.launches).toBe(0);
      expect(h.store.getJob(job.id)?.error?.code).toBe('LIVE_REFERENCE_UNRESOLVED');
    });
  });

  it('persists both x2 outputs under one logical job with distinct output identities', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const authorized = await liveJob(h, 'Batch x2', {
      settings: {
        mediaType: 'video',
        model: 'Omni 1.2 Flash',
        aspectRatio: '9:16',
        resolution: '360p',
        duration: '8s',
        batchCount: 2,
      },
    });
    const first = 'fe_id_11111111-1111-4111-8111-111111111111';
    const second = 'fe_id_22222222-2222-4222-8222-222222222222';
    // Byte-identical outputs **within one job**. The cross-job content rule does not fire here, and
    // must not: two candidates of the same generation are still two managed assets with their own
    // identities and their own candidate ordinals, which is the collapse migration 015 removed.
    const identicalMedia = Uint8Array.from([
      0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    ]);
    const session = scriptedSession({
      outcome: () => ({
        ...completedBatch([first, second]),
        outputs: [first, second].map((providerResultId, index) => ({
          candidateOrdinal: index + 1,
          providerResultId,
          bytes: identicalMedia,
          mimeType: 'video/mp4' as const,
          canonicalMediaUrl: `https://provider.invalid/media/${providerResultId}`,
        })),
      }),
    });
    await liveWorkerFor(h, session).processOne();
    const results = h.store.listProviderResults(authorized.job.id);
    expect(results).toMatchObject([
      { jobId: authorized.job.id, providerResultId: first, outputIndex: 1, variant: 'original' },
      { jobId: authorized.job.id, providerResultId: second, outputIndex: 2, variant: 'original' },
    ]);
    expect(new Set(results.map((result) => result.assetId)).size).toBe(2);
    expect(results.every((result) => result.assetId !== null)).toBe(true);
  });

  it('keeps interleaved x2 result observations owned by their exact contemporaneous jobs', async () => {
    const h = harness();
    promoteLiveSubmitLocator(h.store);
    const seed = await seededScript(h, 'Contemporaneous');
    const settings = {
      mediaType: 'video' as const,
      model: 'Omni 1.2 Flash',
      aspectRatio: '9:16' as const,
      resolution: '360p' as const,
      duration: '8s' as const,
      batchCount: 2 as const,
    };
    const intentA = generationIntent(h, seed, { prompt: 'Generation A', settings });
    const intentB = generationIntent(h, seed, { prompt: 'Generation B', settings });
    const approvalA = await approvedRequest(h, seed, intentA);
    const approvalB = await approvedRequest(h, seed, intentB);
    const jobA = await h.live.liveJobsEnqueue(
      {
        scriptId: seed.script.id,
        approvalRequestId: approvalA.id,
        clientRequestId: newClientRequestId(),
        intent: intentA,
      },
      { origin: 'studio' },
    );
    const jobB = await h.live.liveJobsEnqueue(
      {
        scriptId: seed.script.id,
        approvalRequestId: approvalB.id,
        clientRequestId: newClientRequestId(),
        intent: intentB,
      },
      { origin: 'studio' },
    );
    const idsA = [
      'fe_id_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'fe_id_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    ];
    const idsB = [
      'fe_id_cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      'fe_id_dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    ];
    const session = scriptedSession({
      outcome: (prompt) => {
        const ids = prompt === intentA.prompt ? idsA : idsB;
        // Reverse observation order deliberately. Ownership and output indexes come from the
        // provider identities plus the job claim, never from DOM/latest-result order.
        return completedBatch([...ids].reverse());
      },
    });
    const worker = liveWorkerFor(h, session);
    expect(await worker.processOne()).toBe(true);
    expect(await worker.processOne()).toBe(true);

    const resultsA = h.store.listProviderResults(jobA.id);
    const resultsB = h.store.listProviderResults(jobB.id);
    expect(resultsA.map((result) => result.providerResultId)).toEqual(idsA);
    expect(resultsB.map((result) => result.providerResultId)).toEqual(idsB);
    expect(resultsA.every((result) => result.jobId === jobA.id && result.assetId !== null)).toBe(
      true,
    );
    expect(resultsB.every((result) => result.jobId === jobB.id && result.assetId !== null)).toBe(
      true,
    );
    expect(new Set([...resultsA, ...resultsB].map((result) => result.assetId)).size).toBe(4);
  });

  it('migration 015 rejects updating an immutable generation intent', async () => {
    const pair = await completedCrossJobPair();
    const raw = new DatabaseSync(path.join(pair.h.root, 'echoo.sqlite'));
    try {
      expect(() =>
        raw
          .prepare('UPDATE generation_intents SET prompt = ? WHERE job_id = ?')
          .run('mutated after execution', pair.jobA.id),
      ).toThrow(/GENERATION_INTENT_IMMUTABLE/u);
    } finally {
      raw.close();
    }
  });

  it('migration 015 rejects deleting an immutable generation intent', async () => {
    const pair = await completedCrossJobPair();
    const raw = new DatabaseSync(path.join(pair.h.root, 'echoo.sqlite'));
    try {
      expect(() =>
        raw.prepare('DELETE FROM generation_intents WHERE job_id = ?').run(pair.jobA.id),
      ).toThrow(/GENERATION_INTENT_IMMUTABLE/u);
    } finally {
      raw.close();
    }
  });

  it('migration 015 rejects changing a provider result identity', async () => {
    const pair = await completedCrossJobPair();
    const raw = new DatabaseSync(path.join(pair.h.root, 'echoo.sqlite'));
    try {
      expect(() =>
        raw
          .prepare('UPDATE provider_results SET output_index = 2 WHERE id = ?')
          .run(pair.resultA.id),
      ).toThrow(/PROVIDER_RESULT_IDENTITY_IMMUTABLE/u);
    } finally {
      raw.close();
    }
  });

  it('migration 016 rejects a provider result owned by another execution job', async () => {
    const pair = await completedCrossJobPair();
    const raw = new DatabaseSync(path.join(pair.h.root, 'echoo.sqlite'));
    try {
      raw.exec('PRAGMA foreign_keys = ON');
      expect(() =>
        raw
          .prepare(
            `INSERT INTO provider_results (
               id, job_id, provider_execution_id, provider_result_id, output_index,
               canonical_media_url, asset_id, variant, source_provider_result_id, created_at, updated_at
             ) VALUES (?, ?, ?, ?, 2, NULL, NULL, 'original', NULL, ?, ?)`,
          )
          .run(
            'provider_result_wrong_execution_job',
            pair.jobA.id,
            pair.resultB.providerExecutionId,
            'provider_result_wrong_execution_job',
            pair.h.clock.now().toISOString(),
            pair.h.clock.now().toISOString(),
          ),
      ).toThrow(/PROVIDER_RESULT_EXECUTION_JOB_MISMATCH/u);
    } finally {
      raw.close();
    }
  });

  it('migration 016 rejects inserting a provider result with another job asset', async () => {
    const pair = await completedCrossJobPair();
    const raw = new DatabaseSync(path.join(pair.h.root, 'echoo.sqlite'));
    try {
      raw.exec('PRAGMA foreign_keys = ON');
      expect(() =>
        raw
          .prepare(
            `INSERT INTO provider_results (
               id, job_id, provider_execution_id, provider_result_id, output_index,
               canonical_media_url, asset_id, variant, source_provider_result_id, created_at, updated_at
             ) VALUES (?, ?, ?, ?, 2, NULL, ?, 'original', NULL, ?, ?)`,
          )
          .run(
            'provider_result_wrong_asset_insert',
            pair.jobA.id,
            pair.resultA.providerExecutionId,
            'provider_result_wrong_asset_insert',
            pair.resultB.assetId,
            pair.h.clock.now().toISOString(),
            pair.h.clock.now().toISOString(),
          ),
      ).toThrow(/PROVIDER_RESULT_ASSET_JOB_MISMATCH/u);
    } finally {
      raw.close();
    }
  });

  it('migration 016 rejects updating a provider result to another job asset', async () => {
    const pair = await completedCrossJobPair();
    const raw = new DatabaseSync(path.join(pair.h.root, 'echoo.sqlite'));
    try {
      expect(() =>
        raw
          .prepare('UPDATE provider_results SET asset_id = ? WHERE id = ?')
          .run(pair.resultB.assetId, pair.resultA.id),
      ).toThrow(/PROVIDER_RESULT_ASSET_JOB_MISMATCH/u);
    } finally {
      raw.close();
    }
  });

  it('migration 016 rejects a derived operation whose source result and asset do not match', async () => {
    const pair = await completedCrossJobPair();
    const raw = new DatabaseSync(path.join(pair.h.root, 'echoo.sqlite'));
    try {
      expect(() =>
        raw
          .prepare(
            `INSERT INTO media_operations (
               id, source_generation_job_id, source_provider_result_id, source_asset_id,
               operation, requested_variant, authorized_credit_budget, provider_execution_id,
               quoted_credits, reserved_credits, actual_charged_credits, result_asset_id,
               state, created_at, updated_at
             ) VALUES (?, ?, ?, ?, 'upscale_1080p', 'upscaled_1080p', 0, NULL,
                       NULL, NULL, NULL, NULL, 'prepared', ?, ?)`,
          )
          .run(
            'media_operation_wrong_source',
            pair.jobA.id,
            pair.resultA.id,
            pair.resultB.assetId,
            pair.h.clock.now().toISOString(),
            pair.h.clock.now().toISOString(),
          ),
      ).toThrow(/MEDIA_OPERATION_SOURCE_LINEAGE_MISMATCH/u);
    } finally {
      raw.close();
    }
  });

  it('migration 016 rejects a derived operation tied to another job execution', async () => {
    const pair = await completedCrossJobPair();
    const raw = new DatabaseSync(path.join(pair.h.root, 'echoo.sqlite'));
    try {
      expect(() =>
        raw
          .prepare(
            `INSERT INTO media_operations (
               id, source_generation_job_id, source_provider_result_id, source_asset_id,
               operation, requested_variant, authorized_credit_budget, provider_execution_id,
               quoted_credits, reserved_credits, actual_charged_credits, result_asset_id,
               state, created_at, updated_at
             ) VALUES (?, ?, ?, ?, 'upscale_1080p', 'upscaled_1080p', 0, ?,
                       NULL, NULL, NULL, NULL, 'prepared', ?, ?)`,
          )
          .run(
            'media_operation_wrong_execution',
            pair.jobA.id,
            pair.resultA.id,
            pair.resultA.assetId,
            pair.resultB.providerExecutionId,
            pair.h.clock.now().toISOString(),
            pair.h.clock.now().toISOString(),
          ),
      ).toThrow(/MEDIA_OPERATION_EXECUTION_JOB_MISMATCH/u);
    } finally {
      raw.close();
    }
  });

  it('migration 016 rejects a derived operation result asset owned by another job', async () => {
    const pair = await completedCrossJobPair();
    const raw = new DatabaseSync(path.join(pair.h.root, 'echoo.sqlite'));
    try {
      expect(() =>
        raw
          .prepare(
            `INSERT INTO media_operations (
               id, source_generation_job_id, source_provider_result_id, source_asset_id,
               operation, requested_variant, authorized_credit_budget, provider_execution_id,
               quoted_credits, reserved_credits, actual_charged_credits, result_asset_id,
               state, created_at, updated_at
             ) VALUES (?, ?, ?, ?, 'upscale_1080p', 'upscaled_1080p', 0, NULL,
                       NULL, NULL, NULL, ?, 'prepared', ?, ?)`,
          )
          .run(
            'media_operation_wrong_result_asset',
            pair.jobA.id,
            pair.resultA.id,
            pair.resultA.assetId,
            pair.resultB.assetId,
            pair.h.clock.now().toISOString(),
            pair.h.clock.now().toISOString(),
          ),
      ).toThrow(/MEDIA_OPERATION_RESULT_ASSET_JOB_MISMATCH/u);
    } finally {
      raw.close();
    }
  });

  it('serializes live jobs until provider correlation has a concurrency-safe token', async () => {
    const h = harness();
    const first = await liveJob(h, 'Concurrent A');
    const second = await liveJob(h, 'Concurrent B');
    const claimed = claimLiveForTest(
      h.store,
      'single-live-worker',
      LEASE_MILLISECONDS,
      'corr_single_live',
      LIVE_GOOGLE_FLOW,
    );
    expect([first.job.id, second.job.id]).toContain(claimed?.jobId);
    expect(
      claimLiveForTest(
        h.store,
        'second-live-worker',
        LEASE_MILLISECONDS,
        'corr_second_live',
        LIVE_GOOGLE_FLOW,
      ),
    ).toBeNull();
  });

  it('makes deletion of the budget gate fail two independent mutation checks', () => {
    const source = readFileSync(
      path.join(process.cwd(), 'packages', 'persistence', 'src', 'index.ts'),
      'utf8',
    );
    const checks = [
      /spent\.total\s*\+\s*applied\.quotedCredits\s*>\s*intent\.authorizedCreditBudget/u,
      /LIVE_CREDIT_BUDGET_EXCEEDED/u,
    ];
    expect(checks.every((check) => check.test(source))).toBe(true);
    const mutant = source.replace(
      /\s*if \(spent\.total \+ applied\.quotedCredits > intent\.authorizedCreditBudget\) \{[\s\S]*?\n\s*\}/u,
      '',
    );
    expect(checks.filter((check) => !check.test(mutant))).toHaveLength(2);
  });

  // ---------------------------------------------------------------- M05 batch candidates

  /**
   * §3 of the M05 attribution prompt, through the real worker and against real rows.
   *
   * Two paid x2 runs reported `succeeded` while each held one file that belonged to neither. The
   * model that allowed it could say only "the job produced N results"; it had no way to say that
   * one candidate completed and its sibling failed, which is an ordinary Flow outcome.
   */
  describe('a batch job records the disposition of every provider output attempt', () => {
    const FIRST = 'fe_id_11111111-1111-4111-8111-111111111111';

    function partialBatch(): LiveGenerationOutcome {
      const completed = completedBatch([FIRST]);
      if (completed.kind !== 'batch') throw new Error('the fixture must build a batch outcome');
      return {
        ...completed,
        batchOutcome: 'partial_success',
        candidates: [
          ...completed.candidates,
          {
            ordinal: 2,
            disposition: 'provider_failed' as const,
            providerResultId: null,
            failureCopy: 'provider_failure',
            // Zero, and that is the whole point: the failure was read in the page session that
            // clicked Create. A reload would have erased it, which is why the failed siblings of
            // both paid runs were invisible.
            pageSessionOrdinal: 0,
          },
        ],
        diagnosticKey: 'flow.compose.result:outcome=partial_success:usable=1:failed=1',
      };
    }

    async function x2Job(h: Harness, label: string) {
      promoteLiveSubmitLocator(h.store);
      return liveJob(h, label, {
        settings: {
          mediaType: 'video',
          model: 'Omni 1.2 Flash',
          aspectRatio: '9:16',
          resolution: '360p',
          duration: '8s',
          batchCount: 2,
        },
      });
    }

    it('terminates a 1-of-2 batch as a usable success with the failed sibling recorded', async () => {
      const h = harness();
      const authorized = await x2Job(h, 'Partial batch');
      await liveWorkerFor(h, scriptedSession({ outcome: () => partialBatch() })).processOne();

      expect(h.store.getJob(authorized.job.id)?.state).toBe('succeeded');
      expect(h.store.batchOutcomeFor(authorized.job.id, 2)).toBe('partial_success');
      const candidates = h.store.listProviderCandidates(authorized.job.id);
      expect(candidates.map((candidate) => candidate.disposition)).toEqual([
        'completed',
        'provider_failed',
      ]);
      expect(candidates.every((candidate) => candidate.pageSessionOrdinal === 0)).toBe(true);
      // One usable output has real value, and a failed sibling never fails the whole job.
      const usable = h.store.listUsableProviderResults(authorized.job.id);
      expect(usable).toHaveLength(1);
      expect(usable[0]?.providerResultId).toBe(FIRST);
      expect(candidates[0]?.providerResultId).toBe(usable[0]?.id);
      // And nothing anywhere resubmitted to top the batch back up to two.
      expect(h.store.listProviderExecutions(authorized.job.id)).toHaveLength(1);
    });

    it('fails a batch whose every candidate failed, and writes no asset for it', async () => {
      const h = harness();
      const authorized = await x2Job(h, 'All failed batch');
      const session = scriptedSession({
        outcome: () => ({
          kind: 'batch',
          outcome: ADAPTER_DEFINITE_SUCCESS,
          batchOutcome: 'failed',
          candidates: [1, 2].map((ordinal) => ({
            ordinal,
            disposition: 'provider_failed' as const,
            providerResultId: null,
            failureCopy: 'provider_failure',
            pageSessionOrdinal: 0,
          })),
          outputs: [],
          diagnosticKey: 'flow.compose.result:outcome=failed:usable=0:failed=2',
          accepted: true,
        }),
      });
      await liveWorkerFor(h, session).processOne();

      expect(h.store.getJob(authorized.job.id)?.state).toBe('failed');
      expect(h.store.getJob(authorized.job.id)?.error?.code).toBe(
        'LIVE_BATCH_ALL_CANDIDATES_FAILED',
      );
      expect(h.store.batchOutcomeFor(authorized.job.id, 2)).toBe('failed');
      expect(h.store.listProviderResults(authorized.job.id)).toEqual([]);
      expect(h.store.getJob(authorized.job.id)?.assetIds).toEqual([]);
    });

    /**
     * §4. Identity says where to look; content says what you got. Both wrong files of both paid runs
     * were the same file, already stored under another job, so content uniqueness would have caught
     * it while knowing nothing at all about identity.
     */
    it('refuses an acquired file whose bytes already belong to a different job', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const first = await liveJob(h, 'Content unique A');
      const second = await liveJob(h, 'Content unique B');
      const planted = syntheticMedia(FIRST);
      const session = scriptedSession({
        outcome: (prompt) => ({
          ...completedBatch([
            prompt === first.approval.intent.prompt
              ? FIRST
              : 'fe_id_33333333-3333-4333-8333-333333333333',
          ]),
          // The second job acquires a file byte-identical to the first job's asset. Nothing about
          // the identity is wrong; the bytes are somebody else's.
          outputs: [
            {
              candidateOrdinal: 1,
              providerResultId:
                prompt === first.approval.intent.prompt
                  ? FIRST
                  : 'fe_id_33333333-3333-4333-8333-333333333333',
              bytes: planted,
              mimeType: 'video/mp4' as const,
              canonicalMediaUrl: 'https://provider.invalid/media/planted',
            },
          ],
        }),
      });
      const worker = liveWorkerFor(h, session);
      expect(await worker.processOne()).toBe(true);
      expect(await worker.processOne()).toBe(true);

      // Whichever of the two the worker claimed first keeps the file; the other is refused. The
      // assertion is deliberately on the pair rather than on a claim order the scheduler owns.
      const jobs = [first.job.id, second.job.id].map((jobId) => ({
        jobId,
        usable: h.store.listUsableProviderResults(jobId).length,
        state: h.store.getJob(jobId)?.state,
      }));
      expect(jobs.filter((job) => job.usable === 1)).toHaveLength(1);
      expect(jobs.filter((job) => job.usable === 0)).toHaveLength(1);
      expect(jobs.filter((job) => job.state === 'succeeded')).toHaveLength(1);
      // The refused job wrote no asset at all: the bytes never became one.
      const refused = jobs.find((job) => job.usable === 0);
      expect(h.store.getJob(refused?.jobId ?? '')?.assetIds).toEqual([]);
    });

    it('refuses a terminal disposition recorded after a reload, at the database boundary', async () => {
      const h = harness();
      const authorized = await x2Job(h, 'Page session rule');
      await liveWorkerFor(h, scriptedSession({ outcome: () => partialBatch() })).processOne();
      const execution = h.store.getProviderExecution(authorized.job.id);
      const database = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
      try {
        const insert = (disposition: string, pageSession: number): void => {
          database
            .prepare(
              `INSERT INTO provider_candidates (
                 id, job_id, provider_execution_id, candidate_ordinal, disposition,
                 provider_result_id, page_session_ordinal, observed_at, evidence_json, created_at
               ) VALUES (?, ?, ?, 3, ?, NULL, ?, '2026-01-01T00:00:00.000Z', '{}', '2026-01-01T00:00:00.000Z')`,
            )
            .run(
              'provider_candidate_probe',
              authorized.job.id,
              execution?.id ?? '',
              disposition,
              pageSession,
            );
        };
        // A failure "observed" in a later page session is not an observation of this generation.
        expect(() => insert('provider_failed', 1)).toThrow(/CHECK constraint failed/u);
        // The positive control beside it: `uncertain` asserts nothing, so it may be written later.
        expect(() => insert('uncertain', 1)).not.toThrow();
        // And the rows already written cannot be rewritten or removed.
        expect(() =>
          database.prepare("UPDATE provider_candidates SET disposition = 'completed'").run(),
        ).toThrow(/PROVIDER_CANDIDATES_APPEND_ONLY/u);
        expect(() => database.prepare('DELETE FROM provider_candidates').run()).toThrow(
          /PROVIDER_CANDIDATES_APPEND_ONLY/u,
        );
      } finally {
        database.close();
      }
    });

    /**
     * §5. `job_a5b7dc01…` and `job_526293ae…` both report `succeeded` while holding a file that is
     * not theirs. They are not repaired: the rows are the evidence. A correction is appended, and
     * the asset stops being reachable as one of the job's outputs.
     */
    it('quarantines an invalidated acquisition without touching the rows or the bytes', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const authorized = await liveJob(h, 'Correction');
      await liveWorkerFor(h, scriptedSession()).processOne();
      const result = h.store.listProviderResults(authorized.job.id)[0];
      if (!result?.assetId) throw new Error('the seeded job must own one asset');

      expect(h.store.listUsableProviderResults(authorized.job.id)).toHaveLength(1);
      const correction = h.store.recordAcquisitionCorrection({
        jobId: authorized.job.id,
        assetId: result.assetId,
        providerResultId: result.id,
        reason: 'ACQUIRED_MEDIA_INTENT_MISMATCH',
        evidence: {
          expectedWidth: 360,
          expectedHeight: 640,
          observedWidth: 720,
          observedHeight: 1280,
        },
        recordedBy: 'product-owner',
        correlationId: 'corr_correction',
      });
      expect(correction).toMatchObject({
        correction: 'acquisition_invalidated',
        reason: 'ACQUIRED_MEDIA_INTENT_MISMATCH',
      });

      // Quarantined out of the usable outputs...
      expect(h.store.listUsableProviderResults(authorized.job.id)).toEqual([]);
      // ...while every row it describes is exactly as it was.
      expect(h.store.listProviderResults(authorized.job.id)).toHaveLength(1);
      expect(h.store.getAsset(result.assetId)).not.toBeNull();
      expect(h.store.getJob(authorized.job.id)?.state).toBe('succeeded');
      // And the correction itself is append-only.
      expect(() =>
        h.store.recordAcquisitionCorrection({
          jobId: authorized.job.id,
          assetId: result.assetId as string,
          providerResultId: result.id,
          reason: 'ACQUIRED_MEDIA_INTENT_MISMATCH',
          evidence: {},
          recordedBy: 'product-owner',
          correlationId: 'corr_correction_again',
        }),
      ).toThrowError(expect.objectContaining({ code: 'ACQUISITION_CORRECTION_ALREADY_RECORDED' }));
    });

    it('leaves no asset reachable from more than one job', async () => {
      const { h } = await completedCrossJobPair();
      const database = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
      try {
        // Nothing here relies on the fixture's shape. It asks the database, over every route an
        // asset can be reached by — its owning column, its artifact links, and the provider result
        // it is attached to — how many distinct jobs each asset belongs to.
        const owners = database
          .prepare(
            `SELECT asset_id, COUNT(DISTINCT job_id) AS jobs FROM (
                 SELECT id AS asset_id, job_id FROM assets
                 UNION SELECT asset_id, job_id FROM artifact_links
                 UNION SELECT asset_id, job_id FROM provider_results WHERE asset_id IS NOT NULL
               ) GROUP BY asset_id`,
          )
          .all() as Array<{ asset_id: string; jobs: number }>;
        expect(owners.length).toBeGreaterThan(1);
        expect(owners.filter((row) => row.jobs !== 1)).toEqual([]);
      } finally {
        database.close();
      }
    });

    it('applies migration 018 to an existing version-17 database exactly once', async () => {
      const h = harness();
      expect(h.store.migrationVersions()).toContain(18);
      const database = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
      try {
        const applied = database
          .prepare('SELECT COUNT(*) AS total FROM schema_migrations WHERE version = 18')
          .get() as { total: number };
        expect(applied.total).toBe(1);
        const tables = database
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('provider_candidates', 'acquisition_corrections') ORDER BY name",
          )
          .all() as Array<{ name: string }>;
        expect(tables.map((row) => row.name)).toEqual([
          'acquisition_corrections',
          'provider_candidates',
        ]);
      } finally {
        database.close();
      }
    });
  });

  // ---------------------------------------------------------------- AC 10

  it('leaves the MCP surface frozen at eleven tools and contract version one', async () => {
    const h = harness();
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    expect(MCP_TOOL_SPECS.map((spec) => spec.name)).not.toContain('live_jobs_enqueue');
    const status = await h.application.systemStatus();
    expect(status.contractVersion).toBe(1);
    // No MCP tool has a field through which an execution class could travel, which is the first of
    // the three independent reasons MCP v1 cannot produce the live discriminator (D-087).
    for (const spec of MCP_TOOL_SPECS) {
      expect(
        JSON.stringify(spec.inputSchema.safeParse({ executionClass: LIVE_GOOGLE_FLOW })),
      ).not.toContain(LIVE_GOOGLE_FLOW);
    }
  });

  // ---------------------------------------------------------------- AC 11 (M06-1k)

  /**
   * Retry, the Job Center, and the three things that must stay true across them (M06-1k §5, §9).
   *
   * These run against the same durable store and the same live application the rest of this file
   * uses, because the claims are about rows: a new job, a lineage column, a predecessor nobody
   * touched, an approval nobody rebound, and a reservation nobody deleted.
   */
  describe('retry is a new job and never a resurrection (M06-1k §5)', () => {
    /** A predecessor that failed at the provider, with its own approval and its own intent. */
    async function predecessorJob(h: Harness, label = 'Retry') {
      const seed = await seededScript(h, label);
      const approval = await approvedRequest(h, seed);
      const job = await h.live.liveJobsEnqueue(
        {
          scriptId: seed.script.id,
          approvalRequestId: approval.id,
          clientRequestId: newClientRequestId(),
          intent: approval.intent,
          studioTarget: undefined,
        },
        { origin: 'studio' },
      );
      return { seed, approval, job };
    }

    /** The digest the Retry card would display, computed the way the plan computes it. */
    function snapshotDigest(h: Harness, jobId: string, seed: { script: { id: string } }) {
      const intent = h.store.getGenerationIntent(jobId);
      const script = h.store.getKocScript(seed.script.id);
      const authorization = h.store.getLiveJobAuthorization(jobId);
      if (!intent || !script || !authorization) throw new Error('predecessor rows missing');
      const profile = h.store.getKocProfile(script.profileId);
      if (!profile) throw new Error('profile missing');
      return createHash('sha256')
        .update(
          canonicalStudioRetrySnapshot({
            jobId,
            intentDigest: intent.intentDigest,
            scriptId: script.id,
            scriptRevision: script.revision,
            profileId: script.profileId,
            profileRevision: profile.revision,
            referenceFingerprint: authorization.referenceFingerprint,
            authorizedCreditBudget: intent.authorizedCreditBudget,
          }),
          'utf8',
        )
        .digest('hex');
    }

    async function failedRetryablePredecessor(h: Harness, settings?: GenerationIntent['settings']) {
      promoteLiveSubmitLocator(h.store);
      const seed = await seededScript(h, 'Provider gate Retry');
      const approval = await approvedRequest(
        h,
        seed,
        generationIntent(h, seed, {
          authorizedCreditBudget: 40,
          ...(settings ? { settings } : {}),
        }),
      );
      const job = await h.live.liveJobsEnqueue(
        {
          scriptId: seed.script.id,
          approvalRequestId: approval.id,
          clientRequestId: newClientRequestId(),
          intent: approval.intent,
        },
        { origin: 'studio' },
      );
      const session = scriptedSession({ throwBeforeSubmit: true });
      expect(await liveWorkerFor(h, session).processOne()).toBe(true);
      expect(session.submissions).toEqual([]);
      expect(h.store.getJob(job.id)?.state).toBe('failed');
      return { seed, approval, job };
    }

    it('keeps a free Retry route eligible while billable actions are disabled', async () => {
      const h = harness();
      const first = await failedRetryablePredecessor(h, {
        mediaType: 'image',
        model: 'Nano Banana Pro',
        aspectRatio: '9:16',
        batchCount: 1,
      });
      h.runtimeTruth.billableActionsEnabled = false;
      const preflight = await h.application.studioGenerationPreflight({
        projectId: first.seed.project.id,
        providerId: 'google_flow',
        request: first.approval.intent.settings,
        authorizedBudget: 40,
      });
      const plan = await h.application.studioJobRetryPlan(first.job.id);
      expect(preflight.refusalReason).toBeNull();
      expect(plan?.providerRefusal).toBeNull();
      expect(plan?.eligible).toBe(true);
    });

    it('keeps first-run preflight and Retry on the same current provider refusal', async () => {
      const h = harness();
      const first = await failedRetryablePredecessor(h);
      const check = async (expected: string | null) => {
        const preflight = await h.application.studioGenerationPreflight({
          projectId: first.seed.project.id,
          providerId: 'google_flow',
          request: first.approval.intent.settings,
          authorizedBudget: 40,
        });
        const plan = await h.application.studioJobRetryPlan(first.job.id);
        expect(preflight.refusalReason).toBe(expected);
        expect(plan?.providerRefusal).toBe(expected);
        expect(preflight.canSubmit).toBe(expected === null);
        expect(plan?.degrade).toBe(expected === null ? null : 'provider_gate_refused');
      };
      await check(null); // production unknown/not_checked readiness passes
      h.runtimeTruth.networkProvidersEnabled = false;
      await check('network_provider_policy_disabled');
      h.runtimeTruth.networkProvidersEnabled = true;
      h.runtimeTruth.billableActionsEnabled = false;
      await check('billable_action_policy_disabled');
      h.runtimeTruth.billableActionsEnabled = true;
      h.runtimeTruth.providerCapabilities[0]!.readiness = {
        state: 'not_ready',
        reason: 'account_unavailable',
        checkedAt: '2026-09-28T00:00:00.000Z',
      };
      await check('provider_not_ready:account_unavailable');
      h.runtimeTruth.providerCapabilities[0]!.readiness = {
        state: 'unknown',
        reason: 'not_checked',
        checkedAt: null,
      };
      h.runtimeTruth.providerCapabilities[0]!.capabilities[1]!.models = ['Replacement model'];
      await check('model:Omni 1.2 Flash');
      h.runtimeTruth.providerCapabilities[0]!.capabilities[1]!.models = ['Omni 1.2 Flash'];
      const link = h.store.getProjectProviderLink(first.seed.project.id)!;
      h.store.setProjectProviderLink(
        { ...link, providerId: 'other', expectedRevision: link.revision },
        'corr_change_provider_link',
      );
      await check('provider_project_not_linked');
    });

    it('rechecks a stale first-run preflight at direct enqueue before creating a job', async () => {
      const h = harness();
      const seed = await seededScript(h, 'First-run stale gate');
      const approval = await approvedRequest(h, seed);
      const preflight = await h.application.studioGenerationPreflight({
        projectId: seed.project.id,
        providerId: 'google_flow',
        request: approval.intent.settings,
        authorizedBudget: 0,
      });
      expect(preflight.canSubmit).toBe(true);
      h.runtimeTruth.networkProvidersEnabled = false;
      const jobsBefore = h.store.listJobs({ limit: 100 }).length;
      const reservationsBefore = countReservations(h);
      await expect(
        h.live.liveJobsEnqueue(
          {
            scriptId: seed.script.id,
            approvalRequestId: approval.id,
            clientRequestId: newClientRequestId(),
            intent: approval.intent,
          },
          { origin: 'studio' },
        ),
      ).rejects.toMatchObject({
        code: PREFLIGHT_BLOCKED,
        message: 'network_provider_policy_disabled',
      });
      expect(h.store.listJobs({ limit: 100 })).toHaveLength(jobsBefore);
      expect(countReservations(h)).toBe(reservationsBefore);
      expect(h.store.getApprovalRequest(approval.id)?.state).toBe('approved');
      const session = scriptedSession();
      expect(await liveWorkerFor(h, session).processOne()).toBe(false);
      expect(session.submissions).toEqual([]);
    });

    it('rechecks a stale eligible Retry plan at direct enqueue without touching the predecessor', async () => {
      const h = harness();
      const first = await failedRetryablePredecessor(h);
      const plan = await h.application.studioJobRetryPlan(first.job.id);
      expect(plan?.eligible).toBe(true);
      expect(plan?.providerRefusal).toBeNull();
      const second = await approvedRequest(h, first.seed, first.approval.intent);
      const predecessor = h.store.getJob(first.job.id);
      const predecessorApproval = h.store.getApprovalRequest(first.approval.id);
      const authorization = h.store.getLiveJobAuthorization(first.job.id);
      const jobsBefore = h.store.listJobs({ limit: 100 }).length;
      const reservationsBefore = countReservations(h);
      h.runtimeTruth.networkProvidersEnabled = false;
      await expect(
        h.live.liveJobsEnqueue(
          {
            scriptId: first.seed.script.id,
            approvalRequestId: second.id,
            clientRequestId: newClientRequestId(),
            intent: second.intent,
            retry: { ofJobId: first.job.id, snapshotDigest: plan!.snapshotDigest },
          },
          { origin: 'studio' },
        ),
      ).rejects.toMatchObject({
        code: PREFLIGHT_BLOCKED,
        message: 'network_provider_policy_disabled',
      });
      expect(h.store.listJobs({ limit: 100 })).toHaveLength(jobsBefore);
      expect(countReservations(h)).toBe(reservationsBefore);
      expect(h.store.getJob(first.job.id)).toEqual(predecessor);
      expect(h.store.getApprovalRequest(first.approval.id)).toEqual(predecessorApproval);
      expect(h.store.getLiveJobAuthorization(first.job.id)).toEqual(authorization);
      expect(h.store.getApprovalRequest(second.id)?.state).toBe('approved');
      const session = scriptedSession();
      expect(await liveWorkerFor(h, session).processOne()).toBe(false);
      expect(session.submissions).toEqual([]);
    });

    it.each([
      ['project link', 'provider_project_not_linked'],
      ['retired model', 'model:Omni 1.2 Flash'],
      ['explicit not_ready', 'provider_not_ready:account_unavailable'],
      ['paid policy', 'billable_action_policy_disabled'],
    ] as const)('refuses a changed %s at authoritative enqueue', async (change, reason) => {
      const h = harness();
      const seed = await seededScript(h, `Execution ${change}`);
      const approval = await approvedRequest(h, seed);
      expect(
        (
          await h.application.studioGenerationPreflight({
            projectId: seed.project.id,
            providerId: 'google_flow',
            request: approval.intent.settings,
            authorizedBudget: approval.intent.authorizedCreditBudget,
          })
        ).canSubmit,
      ).toBe(true);
      const jobsBefore = h.store.listJobs({ limit: 100 }).length;
      if (change === 'project link') {
        const link = h.store.getProjectProviderLink(seed.project.id)!;
        h.store.setProjectProviderLink(
          { ...link, providerId: 'other', expectedRevision: link.revision },
          'corr_change_execution_link',
        );
      } else if (change === 'retired model') {
        h.runtimeTruth.providerCapabilities[0]!.capabilities[1]!.models = ['Replacement model'];
      } else if (change === 'explicit not_ready') {
        h.runtimeTruth.providerCapabilities[0]!.readiness = {
          state: 'not_ready',
          reason: 'account_unavailable',
          checkedAt: '2026-09-28T00:00:00.000Z',
        };
      } else {
        h.runtimeTruth.billableActionsEnabled = false;
      }
      await expect(
        h.live.liveJobsEnqueue(
          {
            scriptId: seed.script.id,
            approvalRequestId: approval.id,
            clientRequestId: newClientRequestId(),
            intent: approval.intent,
          },
          { origin: 'studio' },
        ),
      ).rejects.toMatchObject({ code: PREFLIGHT_BLOCKED, message: reason });
      expect(h.store.listJobs({ limit: 100 })).toHaveLength(jobsBefore);
      expect(h.store.getApprovalRequest(approval.id)?.state).toBe('approved');
      const session = scriptedSession();
      expect(await liveWorkerFor(h, session).processOne()).toBe(false);
      expect(session.submissions).toEqual([]);
    });

    it('accepts unknown readiness at enqueue and ignores disabled billable policy for a free route', async () => {
      const h = harness();
      const seed = await seededScript(h, 'Free image execution');
      const intent = generationIntent(h, seed, {
        settings: {
          mediaType: 'image',
          model: 'Nano Banana Pro',
          aspectRatio: '9:16',
          batchCount: 1,
        },
      });
      const approval = await approvedRequest(h, seed, intent);
      expect(h.runtimeTruth.providerCapabilities[0]?.readiness).toEqual({
        state: 'unknown',
        reason: 'not_checked',
        checkedAt: null,
      });
      h.runtimeTruth.billableActionsEnabled = false;
      const job = await h.live.liveJobsEnqueue(
        {
          scriptId: seed.script.id,
          approvalRequestId: approval.id,
          clientRequestId: newClientRequestId(),
          intent,
        },
        { origin: 'studio' },
      );
      expect(job.state).toBe('queued');
      expect(h.store.getLiveJobAuthorization(job.id)?.approvalRequestId).toBe(approval.id);
    });

    it('creates a new job with its own approval, writes lineage, and touches the predecessor never', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const first = await predecessorJob(h);
      const before = h.store.getJob(first.job.id);
      const beforeAuthorization = h.store.getLiveJobAuthorization(first.job.id);
      const digest = snapshotDigest(h, first.job.id, first.seed);

      // A retry walks the whole chain again: a **new** approval over the same intent, backed by a
      // **new** presence proof. Nothing about the predecessor's authorization is reused.
      const second = await approvedRequest(h, first.seed, first.approval.intent);
      const retried = await h.live.liveJobsEnqueue(
        {
          scriptId: first.seed.script.id,
          approvalRequestId: second.id,
          clientRequestId: newClientRequestId(),
          intent: second.intent,
          retry: { ofJobId: first.job.id, snapshotDigest: digest },
        },
        { origin: 'studio' },
      );

      expect(retried.id).not.toBe(first.job.id);
      expect(retried.retryOfJobId).toBe(first.job.id);
      // Both rows are true at once. The predecessor is the evidence, so it is byte-identical.
      expect(h.store.getJob(first.job.id)).toEqual(before);
      expect(h.store.getJob(first.job.id)?.retryOfJobId).toBeNull();

      // One approval, one job. The new job's authorization names the new approval and a different
      // presence proof; releasing or reusing the predecessor's would be the rebinding §5 item 3a
      // forbids.
      const retriedAuthorization = h.store.getLiveJobAuthorization(retried.id);
      expect(retriedAuthorization?.approvalRequestId).toBe(second.id);
      expect(retriedAuthorization?.approvalRequestId).not.toBe(
        beforeAuthorization?.approvalRequestId,
      );
      expect(retriedAuthorization?.presenceProofId).not.toBe(beforeAuthorization?.presenceProofId);
      // A presence proof is single-use and never reused across two jobs.
      expect(h.store.getLiveJobAuthorization(first.job.id)).toEqual(beforeAuthorization);
    });

    it('refuses when the snapshot the card displayed is no longer the current one', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const first = await predecessorJob(h);
      const stale = snapshotDigest(h, first.job.id, first.seed);
      const jobsBefore = h.store.listJobs({ limit: 100 }).length;

      // The content moves between the card rendering and the click: exactly the case where running
      // the clone anyway would mean the person confirmed A and the system ran B.
      await h.application.kocScriptsUpdate({
        scriptId: first.seed.script.id,
        expectedRevision: 1,
        profileId: first.seed.profile.id,
        title: first.seed.script.title,
        brief: 'A materially different brief',
        burnSubtitles: false,
        scenes: [scene(1), scene(2), scene(3)],
        referenceIds: [],
      });
      await h.application.preflightRun(first.seed.script.id);
      const second = await approvedRequest(h, first.seed, first.approval.intent);

      await expect(
        h.live.liveJobsEnqueue(
          {
            scriptId: first.seed.script.id,
            approvalRequestId: second.id,
            clientRequestId: newClientRequestId(),
            intent: second.intent,
            retry: { ofJobId: first.job.id, snapshotDigest: stale },
          },
          { origin: 'studio' },
        ),
      ).rejects.toMatchObject({ code: STUDIO_RETRY_SNAPSHOT_MOVED });
      // Nothing was created. A refusal that had already written a job would be the worse outcome.
      expect(h.store.listJobs({ limit: 100 })).toHaveLength(jobsBefore);
    });

    it('refuses a retry that names a job from another project', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const first = await predecessorJob(h, 'Retry A');
      const other = await predecessorJob(h, 'Retry B');
      const approval = await approvedRequest(h, first.seed, first.approval.intent);
      await expect(
        h.live.liveJobsEnqueue(
          {
            scriptId: first.seed.script.id,
            approvalRequestId: approval.id,
            clientRequestId: newClientRequestId(),
            intent: approval.intent,
            retry: {
              ofJobId: other.job.id,
              snapshotDigest: snapshotDigest(h, other.job.id, other.seed),
            },
          },
          { origin: 'studio' },
        ),
      ).rejects.toMatchObject({ code: STUDIO_RETRY_PREDECESSOR_INVALID });
    });

    /**
     * §5.1. The release exists, it is what a pre-submit retry uses, and it does not touch the
     * reservation. Nothing here weakens, deletes from, or widens `live_generation_reservations`.
     */
    it('releases an unspent authorization without deleting or bypassing the reservation row', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const first = await predecessorJob(h);
      const reservationsBefore = countReservations(h);

      const release = await h.live.liveAuthorizationRelease(
        { jobId: first.job.id },
        { origin: 'studio' },
      );
      expect(release.releasedJobId).toBe(first.job.id);
      expect(release.releaseEpoch).toBe(1);
      // A release makes an approval spendable again and stops. It creates no job and starts nothing.
      expect(h.store.getJob(first.job.id)?.state).toBe('queued');
      expect(countReservations(h)).toBe(reservationsBefore);
      // Releasing twice is refused: the epoch moves once per proven-clean release, never per ask.
      await expect(
        h.live.liveAuthorizationRelease({ jobId: first.job.id }, { origin: 'studio' }),
      ).rejects.toMatchObject({ code: LIVE_RELEASE_ALREADY_RELEASED });
    });

    it('refuses to release an authorization whose job reached the provider', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const first = await liveJob(h, 'Submitted');
      const worker = liveWorkerFor(
        h,
        scriptedSession({
          outcome: () => completedBatch(['fe_id_cccccccc-3333-4333-8333-cccccccccccc']),
        }),
      );
      expect(await worker.processOne()).toBe(true);
      // The guard is fail-closed on evidence, not on a state name: a provider result exists, so the
      // authorization was genuinely spent and there is nothing unspent to release.
      await expect(
        h.live.liveAuthorizationRelease({ jobId: first.job.id }, { origin: 'studio' }),
      ).rejects.toMatchObject({ code: LIVE_RELEASE_PROVIDER_RESULT_PRESENT });
    });

    function countReservations(h: Harness): number {
      const database = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
      try {
        return (
          database.prepare('SELECT COUNT(*) AS total FROM live_generation_reservations').get() as {
            total: number;
          }
        ).total;
      } finally {
        database.close();
      }
    }
  });

  /**
   * §6. Cancel means different things on each side of the submit checkpoint, and it never lies.
   *
   * It routes through the existing `requestCancellation`; there is no second cancellation path and no
   * new terminal state. These assertions pin the three behaviours the Job Center's Stop button
   * depends on being true.
   */
  describe('cancel is boundary-correct (M06-1k §6)', () => {
    it('reaches a real Đã huỷ before the submit checkpoint', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const live = await liveJob(h, 'Cancel early');
      expect(h.store.getJob(live.job.id)?.state).toBe('queued');
      const cancelled = h.store.requestCancellation(live.job.id, 'corr_cancel_early');
      expect(cancelled?.state).toBe('cancelled');
      expect(projectStudioJob(cancelled!).status).toBe('cancelled');
    });

    it('records the request without claiming the provider stopped, after the boundary', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const live = await liveJob(h, 'Cancel late');
      const claim = claimLiveForTest(
        h.store,
        'worker_cancel',
        LEASE_MILLISECONDS,
        'corr_claim_cancel',
        LIVE_GOOGLE_FLOW,
      );
      expect(claim?.jobId).toBe(live.job.id);
      const running = h.store.requestCancellation(live.job.id, 'corr_cancel_late');
      // Still running, with the request recorded. Echoo stops what it can and keeps reconciling; it
      // does not relabel a job the provider may be working on.
      expect(running?.state).toBe('running');
      expect(running?.cancelRequested).toBe(true);
      expect(projectStudioJob(running!).status).not.toBe('cancelled');
    });

    it('never relabels an unestablished outcome as cancelled', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const live = await liveJob(h, 'Cancel uncertain');
      const claim = claimLiveForTest(
        h.store,
        'worker_uncertain',
        LEASE_MILLISECONDS,
        'corr_claim_uncertain',
        LIVE_GOOGLE_FLOW,
      );
      if (!claim) throw new Error('the live job must be claimable');
      h.store.transitionWithLease(claim, 'uncertain', 'corr_uncertain');
      const after = h.store.requestCancellation(live.job.id, 'corr_cancel_uncertain');
      // `requestCancellation` does nothing at all here, which is the whole point: a cancelled label
      // over a generation nobody observed the outcome of is the untruth that stops anyone looking.
      expect(after?.state).toBe('uncertain');
      expect(projectStudioJob({ ...after!, terminal: true }).status).toBe('unknown');
      // And the same once it has been filed for a person to look at.
      h.store.transitionWithLease(claim, 'manual_review', 'corr_manual_review');
      const filed = h.store.requestCancellation(live.job.id, 'corr_cancel_manual_review');
      expect(filed?.state).toBe('manual_review');
      expect(projectStudioJob({ ...filed!, terminal: true }).status).toBe('unknown');
    });
  });

  describe('the Job Center reads everything and places it (M06-1k §3)', () => {
    it('returns every durable job with what places it, losing none', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const live = await liveJob(h, 'Centre');
      // A deterministic fake job, created through the ordinary path, with no Studio target at all.
      const fake = await h.application.fakeJobsEnqueue(kocFixture(live.project.id));

      const view = await h.application.studioJobCenter();
      expect(view.contractVersion).toBe(1);
      expect(view.totalJobCount).toBe(2);
      expect(view.truncated).toBe(false);
      const ids = view.entries.map((entry) => entry.generation.jobId).sort();
      expect(ids).toEqual([fake.id, live.job.id].sort());
      // Both jobs carry their project even though neither has a scene link in this fixture, so the
      // tree places them under that project as untargeted rather than losing them.
      for (const entry of view.entries) {
        expect(entry.projectId).toBe(live.project.id);
        expect(entry.contentId).toBeNull();
        expect(entry.sceneOrder).toBeNull();
      }
    });

    it('carries each job’s own attempts, so a duration is never the age of the row', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const live = await liveJob(h, 'Timing');
      const view = await h.application.studioJobCenter();
      const entry = view.entries.find((item) => item.generation.jobId === live.job.id);
      // A queued job has its run row and no `started_at` yet: nothing to time, and nothing invented.
      expect(entry?.generation.runs).toEqual([
        { attemptNumber: 1, startedAt: null, finishedAt: null },
      ]);
      expect(studioJobDuration(entry?.generation.runs ?? [])).toEqual({
        milliseconds: null,
        attemptCount: 1,
        neverStarted: true,
      });
    });

    it('plans a retry from the predecessor’s own intent and binds it to a digest', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const live = await liveJob(h, 'Plan');
      const plan = await h.application.studioJobRetryPlan(live.job.id);
      expect(plan?.jobId).toBe(live.job.id);
      expect(plan?.snapshotDigest).toHaveLength(64);
      // The card shows what the first-run confirmation card shows, read from the immutable intent.
      expect(plan?.display?.prompt).toBe(live.approval.intent.prompt);
      expect(plan?.display?.settings.model).toBe('Omni 1.2 Flash');
      expect(plan?.display?.authorizedCreditBudget).toBe(
        live.approval.intent.authorizedCreditBudget,
      );
      // A queued job is not retryable, and the plan says so rather than offering the button.
      expect(plan?.eligible).toBe(false);
      expect(plan?.degrade).toBe('not_retryable');
      // Its unspent authorization is releasable, and the plan reports the guard's own answer.
      expect(plan?.release).toEqual({ required: true, permitted: true, refusalCode: null });
    });

    it('answers null for a job that does not exist rather than inventing a plan', async () => {
      const h = harness();
      expect(await h.application.studioJobRetryPlan('job_missing')).toBeNull();
    });
  });

  // ---------------------------------------------------------------- BATCH-UNCERTAIN-01 (D-194)

  /**
   * A batch whose results Echoo cannot own is a manual-review outcome and never a success, and a
   * success always carries at least one attached output. The old worker turned an uncertain batch
   * into `succeeded` with nothing attached.
   */
  describe('an unattributable batch goes to manual review, never to succeeded (BATCH-UNCERTAIN-01)', () => {
    const OBSERVED = 'fe_id_aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
    /** The key the session produced in the overlapping-submit case LAUNCH-STAGGER-01 first hit. */
    const WINDOW_UNPROVABLE =
      'flow.compose.result:outcome=uncertain:cohort=not_observed:expected=2:usable=0:failed=0:slots=0:attribution=window_unprovable:corroborated=1:rereads=0:percent=none:ms=30051';
    const UNCORROBORATED =
      'flow.compose.result:outcome=completed:cohort=bound:expected=2:usable=1:failed=1:slots=2:attribution=ambiguous:corroborated=0:rereads=0:percent=100:ms=41000';
    /** A bound, corroborated cohort that simply ran out of time: not an attribution problem. */
    const TIMEOUT =
      'flow.compose.result:outcome=uncertain:cohort=bound:expected=2:usable=0:failed=0:slots=2:attribution=none:corroborated=1:rereads=3:percent=80:ms=1080000';
    /** A refused download appends a bare suffix to an otherwise attributed key. */
    const DOWNLOAD_REFUSED =
      'flow.compose.result:outcome=completed:cohort=bound:expected=2:usable=2:failed=0:slots=2:attribution=attributed:corroborated=1:rereads=0:percent=100:ms=39000:download_unavailable';
    const FRAME_MISMATCH = 'flow.compose.result_frame:expected=1280x720:observed=640x360';

    function batch(
      overrides: Partial<Extract<LiveGenerationOutcome, { kind: 'batch' }>>,
    ): LiveGenerationOutcome {
      return {
        kind: 'batch',
        outcome: ADAPTER_UNCERTAIN,
        batchOutcome: 'uncertain',
        candidates: [
          {
            ordinal: 1,
            disposition: 'completed' as const,
            providerResultId: OBSERVED,
            failureCopy: null,
            pageSessionOrdinal: 0,
          },
          {
            ordinal: 2,
            disposition: 'provider_failed' as const,
            providerResultId: null,
            failureCopy: 'provider_failure',
            pageSessionOrdinal: 0,
          },
        ],
        outputs: [],
        diagnosticKey: WINDOW_UNPROVABLE,
        accepted: true,
        ...overrides,
      };
    }

    async function x2(h: Harness, label: string) {
      promoteLiveSubmitLocator(h.store);
      return liveJob(h, label, {
        authorizedCreditBudget: 10,
        settings: {
          mediaType: 'video',
          model: 'Omni 1.2 Flash',
          aspectRatio: '9:16',
          resolution: '360p',
          duration: '8s',
          batchCount: 2,
        },
      });
    }

    async function run(h: Harness, label: string, outcome: LiveGenerationOutcome) {
      const authorized = await x2(h, label);
      const session = scriptedSession({ quotedCredits: 6, outcome: () => outcome });
      expect(await liveWorkerFor(h, session).processOne()).toBe(true);
      return { authorized, session, jobId: authorized.job.id };
    }

    function diagnostics(h: Harness, jobId: string) {
      return h.store
        .listJobEvents(jobId)
        .filter((event) => event.eventType === 'browser_operation_failed')
        .map((event) => event.payload);
    }

    function assertNothingOwned(h: Harness, jobId: string) {
      expect(h.store.listProviderResults(jobId)).toEqual([]);
      expect(h.store.listUsableProviderResults(jobId)).toEqual([]);
      expect(h.store.getJob(jobId)?.assetIds).toEqual([]);
      expect(h.store.listAssets().filter((asset) => asset.jobId === jobId)).toEqual([]);
    }

    it('uncertain_batch_goes_to_manual_review', async () => {
      const h = harness();
      const { jobId } = await run(h, 'Unprovable batch', batch({}));

      const job = h.store.getJob(jobId);
      expect(job?.state).toBe('manual_review');
      expect(job?.error).toMatchObject({
        code: 'LIVE_RESULT_ATTRIBUTION_UNCERTAIN',
        category: 'uncertain_side_effect',
        message:
          'The provider may have produced results, but Echoo could not prove which ones belong to this job',
        retryable: false,
      });
      expect(h.store.getProviderExecution(jobId)?.state).toBe('uncertain');
      // The slots survive: the observed-but-unowned one as `uncertain`, which asserts nothing, with
      // its evidence still saying an identity was seen; the failed sibling exactly as observed.
      const candidates = h.store.listProviderCandidates(jobId);
      expect(candidates.map((candidate) => candidate.disposition)).toEqual([
        'uncertain',
        'provider_failed',
      ]);
      expect(candidates.every((candidate) => candidate.providerResultId === null)).toBe(true);
      expect(candidates.map((candidate) => candidate.evidence)).toEqual([
        { providerResultObserved: true, failureCopy: null, providerResultIdentity: OBSERVED },
        { providerResultObserved: false, failureCopy: 'provider_failure', providerResultIdentity: null },
      ]);
      assertNothingOwned(h, jobId);
      // The session's own diagnostic, through the existing vocabulary.
      expect(diagnostics(h, jobId)).toEqual([
        { failureKind: 'batch_partial', elementKey: WINDOW_UNPROVABLE },
      ]);
      expect(classifyLiveExposure(h.store.liveExposureFacts(jobId))).toEqual({ kind: 'hold' });
      expect(h.store.getLiveCreditExposure(jobId)?.heldAmount).toBe(6);
      expect(h.store.lease(jobId)).toBeNull();
    });

    it('names attribution for an uncorroborated cohort too', async () => {
      const h = harness();
      const { jobId } = await run(
        h,
        'Uncorroborated batch',
        batch({
          outcome: ADAPTER_DEFINITE_SUCCESS,
          batchOutcome: 'uncertain',
          diagnosticKey: UNCORROBORATED,
        }),
      );
      expect(h.store.getJob(jobId)?.state).toBe('manual_review');
      expect(h.store.getJob(jobId)?.error?.code).toBe('LIVE_RESULT_ATTRIBUTION_UNCERTAIN');
    });

    it('completed_batch_without_outputs_is_not_success', async () => {
      for (const [label, outcome] of [
        [
          'Empty completed',
          batch({
            outcome: ADAPTER_DEFINITE_SUCCESS,
            batchOutcome: 'completed',
            candidates: [],
            diagnosticKey: 'flow.compose.result:outcome=completed',
          }),
        ],
        [
          'Partial without owned output',
          batch({
            outcome: ADAPTER_DEFINITE_SUCCESS,
            batchOutcome: 'partial_success',
            candidates: [
              {
                ordinal: 1,
                disposition: 'provider_failed' as const,
                providerResultId: null,
                failureCopy: 'provider_failure',
                pageSessionOrdinal: 0,
              },
            ],
            diagnosticKey: 'flow.compose.result:outcome=partial_success:usable=0:failed=1',
          }),
        ],
      ] as const) {
        const h = harness();
        const { jobId } = await run(h, label, outcome);
        expect(h.store.getJob(jobId)?.state, label).toBe('manual_review');
        expect(h.store.getJob(jobId)?.error?.code, label).toBe('LIVE_BATCH_OUTCOME_UNCERTAIN');
        expect(h.store.getProviderExecution(jobId)?.state, label).toBe('uncertain');
        expect(
          h.store.requestLedgerForTesting(jobId).map((row) => row.state),
          label,
        ).toEqual([REQUEST_UNCERTAIN]);
        assertNothingOwned(h, jobId);
      }
    });

    it('non_attribution_uncertain_keeps_its_cause', async () => {
      for (const key of [TIMEOUT, DOWNLOAD_REFUSED, FRAME_MISMATCH]) {
        const h = harness();
        const { jobId } = await run(h, `Cause ${key.slice(-12)}`, batch({ diagnosticKey: key }));
        const job = h.store.getJob(jobId);
        expect(job?.state, key).toBe('manual_review');
        expect(job?.error?.code, key).toBe('LIVE_BATCH_OUTCOME_UNCERTAIN');
        expect(job?.error?.code, key).not.toBe('LIVE_RESULT_ATTRIBUTION_UNCERTAIN');
        expect(job?.error?.message, key).not.toMatch(/prove which ones belong/u);
        // The session's own diagnostic identity is what is recorded, unchanged.
        expect(diagnostics(h, jobId), key).toEqual([
          { failureKind: 'batch_partial', elementKey: key },
        ]);
        const uncertain = h.store
          .listJobEvents(jobId)
          .find((event) => event.eventType === 'job_uncertain');
        expect(JSON.stringify(uncertain?.payload), key).toContain(key);
        assertNothingOwned(h, jobId);
      }
    });

    it('decides attribution only from window, cohort or corroboration failures in the key', () => {
      expect(batchAttributionUnproven(WINDOW_UNPROVABLE)).toBe(true);
      expect(batchAttributionUnproven(UNCORROBORATED)).toBe(true);
      for (const cohort of ['ambiguous', 'detached', 'wrong_size'])
        expect(batchAttributionUnproven(TIMEOUT.replace('cohort=bound', `cohort=${cohort}`))).toBe(
          true,
        );
      for (const kind of ['ambiguous', 'cross_page_session'])
        expect(
          batchAttributionUnproven(TIMEOUT.replace('attribution=none', `attribution=${kind}`)),
        ).toBe(true);
      // Not attribution evidence: a timeout, a refused download, a frame mismatch, a cohort that
      // was simply never observed, and anything that is not the session's own result key.
      expect(batchAttributionUnproven(TIMEOUT)).toBe(false);
      expect(batchAttributionUnproven(DOWNLOAD_REFUSED)).toBe(false);
      expect(
        batchAttributionUnproven(
          `${WINDOW_UNPROVABLE.replace('attribution=window_unprovable', 'attribution=attributed')}:download_unavailable`,
        ),
      ).toBe(false);
      expect(batchAttributionUnproven(FRAME_MISMATCH)).toBe(false);
      expect(batchAttributionUnproven(TIMEOUT.replace('cohort=bound', 'cohort=not_observed'))).toBe(
        false,
      );
      expect(batchAttributionUnproven('flow.compose.result:outcome=completed')).toBe(false);
      expect(batchAttributionUnproven('')).toBe(false);
    });

    it('uncertain_batch_creates_no_provider_result_or_asset', async () => {
      for (const outcome of [
        batch({}),
        batch({ diagnosticKey: TIMEOUT }),
        batch({
          outcome: ADAPTER_DEFINITE_SUCCESS,
          batchOutcome: 'completed',
          candidates: [],
          diagnosticKey: 'flow.compose.result:outcome=completed',
        }),
      ]) {
        const h = harness();
        const { jobId } = await run(h, 'No result', outcome);
        assertNothingOwned(h, jobId);
        expect(
          h.store
            .listJobEvents(jobId)
            .some((event) =>
              ['provider_results_attributed', 'asset_registered', 'job_succeeded'].includes(
                event.eventType,
              ),
            ),
        ).toBe(false);
      }
    });

    it('uncertain_routing_keeps_exposure_and_single_submit', async () => {
      const h = harness();
      const { jobId, session } = await run(h, 'Held and single', batch({}));
      expect(session.submissions).toHaveLength(1);
      expect(classifyLiveExposure(h.store.liveExposureFacts(jobId))).toEqual({ kind: 'hold' });
      expect(h.store.getLiveCreditExposure(jobId)).toMatchObject({ heldAmount: 6 });
      expect(h.store.getLiveCreditExposure(jobId)?.disposition).not.toBe('released');
      // One ledger row, settled once as uncertain: the state that refuses a replay.
      const ledger = h.store.requestLedgerForTesting(jobId);
      expect(ledger.map((row) => row.state)).toEqual([REQUEST_UNCERTAIN]);
      expect(canReexecuteRequest(ledger[0]!.state)).toBe(false);
      // Nothing resubmits: the job is not runnable, so a later worker pass claims nothing.
      const again = scriptedSession({ quotedCredits: 6, outcome: () => batch({}) });
      expect(await liveWorkerFor(h, again).processOne()).toBe(false);
      expect(again.launches).toBe(0);
      expect(h.store.listProviderExecutions(jobId)).toHaveLength(1);
      expect(h.store.getJob(jobId)?.state).toBe('manual_review');
    });

    it('settlement_order_never_commits_success_first', async () => {
      const h = harness();
      const { jobId } = await run(h, 'Ordered settlement', batch({}));
      const events = h.store.listJobEvents(jobId);
      const durable = events
        .map((event) => {
          if (event.eventType === 'provider_candidates_recorded') return 'candidates';
          // The event allowlist keeps no payload for this event, so it marks the write itself.
          if (event.eventType === 'provider_execution_state') return 'execution';
          if (event.eventType === 'browser_operation_failed')
            return `diagnostic:${String(event.payload.failureKind)}`;
          if (event.eventType === 'external_request_settled')
            return `ledger:${String(event.payload.requestState)}`;
          if (/^job_(succeeded|failed|uncertain|reconciling|manual_review)$/u.test(event.eventType))
            return event.eventType;
          return null;
        })
        .filter((label): label is string => label !== null);
      const after = durable.slice(durable.indexOf('candidates'));
      expect(after).toEqual([
        'candidates',
        'execution',
        'diagnostic:batch_partial',
        'ledger:uncertain',
        'job_uncertain',
        'job_reconciling',
        'job_manual_review',
      ]);
      // Never a definite outcome first, never a second settlement, nothing after the terminal state.
      // The one execution write after the outcome is the one that left it `uncertain`.
      expect(h.store.getProviderExecution(jobId)?.state).toBe('uncertain');
      expect(durable).not.toContain('ledger:succeeded');
      expect(durable).not.toContain('job_succeeded');
      expect(durable.filter((label) => label.startsWith('ledger:'))).toHaveLength(1);
      expect(events.at(-1)?.eventType).toBe('job_manual_review');
      expect(h.store.lease(jobId)).toBeNull();
    });

    it('partial_success_with_outputs_still_succeeds', async () => {
      const h = harness();
      const completed = completedBatch([OBSERVED]);
      if (completed.kind !== 'batch') throw new Error('the fixture must build a batch outcome');
      const { jobId } = await run(h, 'Partial with output', {
        ...completed,
        batchOutcome: 'partial_success',
        candidates: [
          ...completed.candidates,
          {
            ordinal: 2,
            disposition: 'provider_failed' as const,
            providerResultId: null,
            failureCopy: 'provider_failure',
            pageSessionOrdinal: 0,
          },
        ],
        diagnosticKey: 'flow.compose.result:outcome=partial_success:usable=1:failed=1',
      });
      expect(h.store.getJob(jobId)?.state).toBe('succeeded');
      expect(h.store.getProviderExecution(jobId)?.state).toBe('completed');
      expect(
        h.store.listUsableProviderResults(jobId).map((result) => result.providerResultId),
      ).toEqual([OBSERVED]);
      expect(h.store.getJob(jobId)?.assetIds).toHaveLength(1);
    });

    it('all_failed_batch_still_fails', async () => {
      const h = harness();
      const { jobId } = await run(
        h,
        'All failed',
        batch({
          outcome: ADAPTER_DEFINITE_SUCCESS,
          batchOutcome: 'failed',
          candidates: [1, 2].map((ordinal) => ({
            ordinal,
            disposition: 'provider_failed' as const,
            providerResultId: null,
            failureCopy: 'provider_failure',
            pageSessionOrdinal: 0,
          })),
          diagnosticKey: 'flow.compose.result:outcome=failed:usable=0:failed=2',
        }),
      );
      expect(h.store.getJob(jobId)?.state).toBe('failed');
      expect(h.store.getJob(jobId)?.error?.code).toBe('LIVE_BATCH_ALL_CANDIDATES_FAILED');
      expect(h.store.getProviderExecution(jobId)?.state).toBe('rejected');
      assertNothingOwned(h, jobId);
    });
  });

  // ---------------------------------------------------------------- M06-2a scene shots

  /**
   * M06-2a on the live path (design §1.8, Amendment A02 §2–§3).
   *
   * In 2a a Studio target carries no `shotId`: an explicit scene is generated as its primary shot,
   * found by its flag inside the enqueue transaction, and the job records that shot's content
   * revision. Retry reads the same resolved shot and degrades rather than silently reusing an old
   * prompt over changed or archived shot content. Every assertion reads durable rows.
   */
  describe('M06-2a scene shots on the live path', () => {
    async function studioScenes(h: Harness, label: string, sceneCount = 1) {
      const workspace = await h.application.studioWorkspacesCreate({
        name: `${label} workspace`,
        description: '',
        providerLink: {
          providerId: 'google_flow',
          value: 'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
        },
      });
      const content = await h.application.studioWorkspaceContentsCreate({
        projectId: workspace.projectId,
        contentDate: '2026-10-14',
        title: `${label} content`,
        format: { kind: 'image', aspect: '9:16', duration: null, resolution: null },
      });
      const empty = h.store.getKocScript(content.scriptId);
      if (!empty) throw new Error('Studio content script missing');
      await h.application.kocScriptsUpdate({
        scriptId: empty.id,
        expectedRevision: empty.revision,
        profileId: empty.profileId,
        title: empty.title,
        brief: '',
        burnSubtitles: false,
        scenes: Array.from({ length: sceneCount }, (_, index) => ({
          order: index + 1,
          description: `Cảnh ${String(index + 1)} của ${label}`,
          durationSeconds: 8,
        })),
        referenceIds: [],
      });
      const report = await h.application.preflightRun(content.scriptId);
      return { workspace, content, report };
    }
    type StudioSeed = Awaited<ReturnType<typeof studioScenes>>;

    const imageIntent = (prompt: string, batchCount: 1 | 2 = 1): GenerationIntent => ({
      prompt,
      settings: { mediaType: 'image', model: 'Nano Banana 2', aspectRatio: '9:16', batchCount },
      references: [],
      outputDelivery: 'provider_original',
      // A positive ceiling, as the existing Retry fixtures carry: a zero ceiling degrades a Retry.
      authorizedCreditBudget: 40,
    });

    async function approve(h: Harness, seed: StudioSeed, intent: GenerationIntent) {
      const script = h.store.getKocScript(seed.content.scriptId);
      if (!script) throw new Error('Studio content script missing');
      const request = await h.application.approvalsPrepare({
        scriptId: script.id,
        kind: 'live_google_flow',
        summary: {
          scriptRevision: script.revision,
          profileRevision: seed.report.profileRevision,
          sceneCount: script.scenes.length,
          referenceCount: intent.references.length,
          capabilityCount: seed.report.requiredCapabilities.length,
          estimatedCredits: seed.report.estimatedCredits,
          preflightVerdict: seed.report.verdict,
          preflightReportId: seed.report.id,
        },
        generationIntent: intent,
      });
      const challenge = await h.decisions.presenceChallengeCreate({
        purpose: 'approval_decision',
        subjectId: request.id,
        subjectRevision: request.revision,
        decision: 'approve',
      });
      return h.decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: request.revision,
        decision: 'approve',
        note: '',
        presence: { proofId: challenge.proofId, code: h.presence.codeFor(challenge.proofId) },
      });
    }

    async function enqueueScene(
      h: Harness,
      seed: StudioSeed,
      intent: GenerationIntent,
      options: {
        kind?: 'storyboard' | 'content_result';
        retry?: { ofJobId: string; snapshotDigest: string };
      } = {},
    ) {
      const approval = await approve(h, seed, intent);
      return h.live.liveJobsEnqueue(
        {
          scriptId: seed.content.scriptId,
          approvalRequestId: approval.id,
          clientRequestId: newClientRequestId(),
          intent,
          studioTarget: {
            kind: options.kind ?? 'storyboard',
            projectId: seed.workspace.projectId,
            contentId: seed.content.id,
            sceneOrder: 1,
          },
          ...(options.retry ? { retry: options.retry } : {}),
        },
        { origin: 'studio' },
      );
    }

    let marker = 700;
    /** Runs the next queued job to completion with `count` usable images. */
    async function completeWith(h: Harness, count: number) {
      const ids = Array.from(
        { length: count },
        (_, index) =>
          `fe_id_${String(marker + index).padStart(8, '0')}-5555-4555-8555-666666666666`,
      );
      const bytes = ids.map((_, index) => marker + index);
      marker += count;
      const session = scriptedSession({
        outcome: () => ({
          kind: 'batch',
          outcome: ADAPTER_DEFINITE_SUCCESS,
          batchOutcome: 'completed',
          candidates: ids.map((providerResultId, index) => ({
            ordinal: index + 1,
            disposition: 'completed' as const,
            providerResultId,
            failureCopy: null,
            pageSessionOrdinal: 0,
          })),
          outputs: ids.map((providerResultId, index) => ({
            candidateOrdinal: index + 1,
            providerResultId,
            bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, (bytes[index] ?? 0) % 256]),
            mimeType: 'image/jpeg',
            canonicalMediaUrl: `https://provider.invalid/media/${providerResultId}`,
          })),
          diagnosticKey: 'flow.compose.result:outcome=completed',
          accepted: true,
        }),
      });
      expect(await liveWorkerFor(h, session).processOne()).toBe(true);
    }

    /** Runs the next queued job into a technical failure before anything is submitted. */
    async function failBeforeSubmit(h: Harness) {
      const session = scriptedSession({ throwBeforeSubmit: true });
      expect(await liveWorkerFor(h, session).processOne()).toBe(true);
      expect(session.submissions).toEqual([]);
    }

    function targetRow(h: Harness, jobId: string) {
      const db = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
      try {
        return db
          .prepare(
            'SELECT shot_id, shot_content_revision FROM studio_generation_targets WHERE job_id = ?',
          )
          .get(jobId);
      } finally {
        db.close();
      }
    }

    function legacyRows(h: Harness) {
      const db = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
      try {
        return Object.fromEntries(
          [
            'studio_scene_creative_details',
            'studio_storyboard_frames',
            'studio_generation_drafts',
            'studio_generation_targets',
            'studio_workspace_generation_links',
            'provider_results',
            'assets',
            'jobs',
          ].map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()]),
        );
      } finally {
        db.close();
      }
    }

    const shotFields = (visualDescription: string, overrides: Record<string, unknown> = {}) => ({
      visualDescription,
      durationSeconds: 8,
      camera: '',
      dialogue: '',
      voiceOver: '',
      onScreenText: '',
      storyboardPrompt: '',
      generationNotes: '',
      ...overrides,
    });

    async function convert(h: Harness, seed: StudioSeed) {
      const written = await h.application.studioShotSave({
        contentId: seed.content.id,
        sceneOrder: 1,
        fields: shotFields('Shot thêm sau'),
      });
      const primary = written.shots.find((item) => item.isPrimary);
      const added = written.shots.find((item) => item.shotId === written.shotId);
      if (!primary || !added) throw new Error('conversion did not produce two shots');
      return { primary, added };
    }

    async function editPrimary(h: Harness, seed: StudioSeed, shotId: string) {
      const current = h.store.getStudioShot(shotId);
      if (!current) throw new Error('shot missing');
      return h.application.studioShotSave({
        contentId: seed.content.id,
        sceneOrder: 1,
        shotId,
        expectedRevision: current.revision,
        fields: shotFields(`${current.visualDescription}, sửa lại`, {
          durationSeconds: current.durationSeconds,
        }),
      });
    }

    async function archive(h: Harness, seed: StudioSeed, shotId: string) {
      const current = h.store.getStudioShot(shotId);
      if (!current) throw new Error('shot missing');
      return h.application.studioShotRemove({
        contentId: seed.content.id,
        sceneOrder: 1,
        shotId,
        expectedRevision: current.revision,
      });
    }

    it('conversion keeps the draft, frame, jobs and results under the primary shot', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const seed = await studioScenes(h, 'Conversion');
      const draft = await h.application.studioGenerationDraftSave({
        contentId: seed.content.id,
        sceneOrder: 1,
        targetKind: 'storyboard',
        expectedRevision: 0,
        configuration: {
          providerId: 'google_flow',
          model: 'Nano Banana 2',
          aspect: '9:16',
          resolution: '',
          duration: '',
          batchCount: 1,
          budget: 0,
          promptOverride: null,
          pickedReferenceKeys: [],
          detachedKeys: [],
        },
      });
      // Two legacy storyboard jobs on the implicit scene: one adopts its sole image as the frame,
      // the other leaves two images to choose from.
      const first = await enqueueScene(h, seed, imageIntent('Cảnh một, khung hình'));
      await completeWith(h, 1);
      // `#k` and `jobsOf` order by (createdAt, jobId); a second later makes the order the story's.
      (h.clock as FakeClock).advance(1_000);
      const second = await enqueueScene(h, seed, imageIntent('Cảnh một, thêm', 2), {
        kind: 'content_result',
      });
      await completeWith(h, 2);
      const frameBefore = h.store.getStudioContent(seed.content.id)?.sceneDetails?.['1']
        ?.storyboardFrame;
      expect(frameBefore).toMatchObject({ chosenBy: 'generation', jobId: first.id });
      const resultsBefore = [first.id, second.id].map((jobId) =>
        h.store.listUsableProviderResults(jobId),
      );
      expect(resultsBefore.map((results) => results.length)).toEqual([1, 2]);
      const rowsBefore = legacyRows(h);

      const { primary, added } = await convert(h, seed);

      // No legacy row changed: the conversion added shot rows and nothing else.
      expect(legacyRows(h)).toEqual(rowsBefore);
      expect(h.store.frameOf(primary.shotId)).toEqual(frameBefore);
      expect(h.store.draftOf(primary.shotId, 'storyboard')).toEqual(
        h.store.getStudioGenerationDraft({
          contentId: seed.content.id,
          sceneOrder: 1,
          targetKind: 'storyboard',
        }),
      );
      expect(h.store.draftOf(primary.shotId, 'storyboard')?.revision).toBe(draft.revision);
      expect(h.store.jobsOf(primary.shotId)).toEqual([first.id, second.id]);
      expect(
        h.store.jobsOf(primary.shotId).map((jobId) => h.store.listUsableProviderResults(jobId)),
      ).toEqual(resultsBefore);
      // The new shot owns nothing of the scene's history.
      expect(h.store.jobsOf(added.shotId)).toEqual([]);
      expect(h.store.frameOf(added.shotId)).toBeNull();
      expect(h.store.draftOf(added.shotId, 'storyboard')).toBeNull();
      // And the scene view still shows the frame on the scene, now with its shots beside it.
      const view = h.store.getStudioContent(seed.content.id)?.sceneDetails?.['1'];
      expect(view?.storyboardFrame).toEqual(frameBefore);
      expect(view?.shots?.map((item) => item.shotId)).toEqual([primary.shotId, added.shotId]);
    });

    it('enqueue on an implicit scene leaves both shot columns null', async () => {
      const h = harness();
      const seed = await studioScenes(h, 'Implicit enqueue');
      const job = await enqueueScene(h, seed, imageIntent('Cảnh một'));
      expect(targetRow(h, job.id)).toEqual({ shot_id: null, shot_content_revision: null });
      expect(h.store.listStudioShots(seed.content.id, 1)).toEqual([]);
    });

    it("enqueue on an explicit scene records the primary's content revision", async () => {
      const h = harness();
      const seed = await studioScenes(h, 'Explicit enqueue');
      const { primary } = await convert(h, seed);
      const atOne = await enqueueScene(h, seed, imageIntent('Lần một'));
      expect(targetRow(h, atOne.id)).toEqual({ shot_id: null, shot_content_revision: 1 });
      await editPrimary(h, seed, primary.shotId);
      expect(h.store.getStudioShot(primary.shotId)?.contentRevision).toBe(2);
      const atTwo = await enqueueScene(h, seed, imageIntent('Lần hai'));
      expect(targetRow(h, atTwo.id)).toEqual({ shot_id: null, shot_content_revision: 2 });
      // The column is immutable, by the same rule as `shot_id`.
      const db = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
      try {
        expect(() =>
          db
            .prepare(
              'UPDATE studio_generation_targets SET shot_content_revision = 9 WHERE job_id = ?',
            )
            .run(atTwo.id),
        ).toThrow(/STUDIO_SHOT_TARGET_IMMUTABLE/u);
      } finally {
        db.close();
      }
    });

    it('a null target on an explicit scene with an archived primary is refused', async () => {
      const h = harness();
      const seed = await studioScenes(h, 'Archived primary');
      const { primary } = await convert(h, seed);
      await archive(h, seed, primary.shotId);
      const intent = imageIntent('Không được tạo');
      const approval = await approve(h, seed, intent);
      const jobsBefore = h.store.listJobs({ limit: 100 }).length;
      await expect(
        h.live.liveJobsEnqueue(
          {
            scriptId: seed.content.scriptId,
            approvalRequestId: approval.id,
            clientRequestId: newClientRequestId(),
            intent,
            studioTarget: {
              kind: 'content_result',
              projectId: seed.workspace.projectId,
              contentId: seed.content.id,
              sceneOrder: 1,
            },
          },
          { origin: 'studio' },
        ),
      ).rejects.toMatchObject({ code: 'STUDIO_SHOT_TARGET_CONFLICT' });
      expect(h.store.listJobs({ limit: 100 })).toHaveLength(jobsBefore);
      expect(h.store.getApprovalRequest(approval.id)?.state).toBe('approved');
    });

    /** A failed explicit-scene job whose Retry is eligible, with the plan it rendered. */
    async function failedExplicit(h: Harness, label: string) {
      promoteLiveSubmitLocator(h.store);
      const seed = await studioScenes(h, label);
      const shots = await convert(h, seed);
      const job = await enqueueScene(h, seed, imageIntent(`${label} prompt`));
      await failBeforeSubmit(h);
      const plan = await h.application.studioJobRetryPlan(job.id);
      expect(plan?.eligible, 'the predecessor must be retryable before the shot moves').toBe(true);
      return { seed, job, plan: plan!, ...shots };
    }

    it('retry after editing the shot degrades (shot_changed)', async () => {
      const h = harness();
      const first = await failedExplicit(h, 'Edited shot');
      await editPrimary(h, first.seed, first.primary.shotId);
      const plan = await h.application.studioJobRetryPlan(first.job.id);
      expect(plan).toMatchObject({ eligible: false, degrade: 'shot_changed' });
      // The card that rendered before the edit cannot be confirmed: the click is a different request.
      const intent = h.store.getGenerationIntent(first.job.id);
      if (!intent) throw new Error('intent missing');
      await expect(
        enqueueScene(h, first.seed, imageIntent(intent.prompt), {
          retry: { ofJobId: first.job.id, snapshotDigest: first.plan.snapshotDigest },
        }),
      ).rejects.toMatchObject({ code: STUDIO_RETRY_SNAPSHOT_MOVED });
    });

    it('retry after a reorder only stays eligible', async () => {
      const h = harness();
      const first = await failedExplicit(h, 'Reordered shot');
      await h.application.studioShotReorder({
        contentId: first.seed.content.id,
        sceneOrder: 1,
        shotIds: [first.added.shotId, first.primary.shotId],
      });
      expect(h.store.getStudioShot(first.primary.shotId)).toMatchObject({
        shotOrder: 2,
        revision: 2,
        contentRevision: 1,
      });
      const plan = await h.application.studioJobRetryPlan(first.job.id);
      expect(plan).toMatchObject({ eligible: true, degrade: null });
      expect(plan?.snapshotDigest).toBe(first.plan.snapshotDigest);
      // The job still resolves to the same shot id — not to the shot now sitting at position 1.
      expect(h.store.resolvedShotOfJob(first.job.id)?.shot?.shotId).toBe(first.primary.shotId);
    });

    it('retry after archiving degrades (shot_archived)', async () => {
      const h = harness();
      const first = await failedExplicit(h, 'Archived shot');
      await archive(h, first.seed, first.primary.shotId);
      const plan = await h.application.studioJobRetryPlan(first.job.id);
      expect(plan).toMatchObject({ eligible: false, degrade: 'shot_archived' });
    });

    it('retry of a legacy job after conversion follows the primary', async () => {
      const h = harness();
      promoteLiveSubmitLocator(h.store);
      const seed = await studioScenes(h, 'Legacy retry');
      const job = await enqueueScene(h, seed, imageIntent('Trước khi có shot'));
      expect(targetRow(h, job.id)).toEqual({ shot_id: null, shot_content_revision: null });
      await failBeforeSubmit(h);
      const implicitPlan = await h.application.studioJobRetryPlan(job.id);
      expect(implicitPlan?.eligible).toBe(true);
      const { primary } = await convert(h, seed);
      // Eligible while the primary is unedited: it was materialized from this job's own values.
      expect(await h.application.studioJobRetryPlan(job.id)).toMatchObject({
        eligible: true,
        degrade: null,
      });
      // Degraded while the primary is archived, and eligible again once it is restored unedited.
      await archive(h, seed, primary.shotId);
      expect(await h.application.studioJobRetryPlan(job.id)).toMatchObject({
        eligible: false,
        degrade: 'shot_archived',
      });
      const archived = h.store.getStudioShot(primary.shotId)!;
      await h.application.studioShotRestore({
        contentId: seed.content.id,
        sceneOrder: 1,
        shotId: primary.shotId,
        expectedRevision: archived.revision,
      });
      expect((await h.application.studioJobRetryPlan(job.id))?.eligible).toBe(true);
      // Degraded once the primary is edited: the old prompt is never reused over new shot content.
      await editPrimary(h, seed, primary.shotId);
      expect(await h.application.studioJobRetryPlan(job.id)).toMatchObject({
        eligible: false,
        degrade: 'shot_changed',
      });
    });

    // -------------------------------------------------------------- M06-2c1 per-shot storyboard

    /**
     * M06-2c1 on the live path (prompt §3–§4, design §1.4.2, §1.7).
     *
     * The storyboard board names the shot on every target of an explicit scene, with the content
     * revision its request was built from. Everything here goes through the real enqueue, the real
     * store and the scripted worker, and reads durable rows: which shot a job, a frame and a result
     * belong to is the claim under test.
     */
    describe('M06-2c1 per-shot storyboard on the live path', () => {
      type Shot = NonNullable<ReturnType<SqliteStore['getStudioShot']>>;

      /** Scene 1 with three shots: the primary (materialized), Shot 2 and Shot 3. */
      async function threeShots(h: Harness, seed: StudioSeed) {
        const { primary, added } = await convert(h, seed);
        const written = await h.application.studioShotSave({
          contentId: seed.content.id,
          sceneOrder: 1,
          fields: shotFields('Shot ba, hoàng hôn'),
        });
        const third = h.store.getStudioShot(written.shotId!);
        if (!third) throw new Error('third shot missing');
        return { primary, second: added, third };
      }

      const shotTarget = (
        seed: StudioSeed,
        shot: Pick<Shot, 'shotId' | 'sceneOrder' | 'contentRevision'>,
        expected: number | null = shot.contentRevision,
      ) => ({
        kind: 'storyboard' as const,
        projectId: seed.workspace.projectId,
        contentId: seed.content.id,
        sceneOrder: shot.sceneOrder,
        shotId: shot.shotId,
        ...(expected === null ? {} : { expectedShotContentRevision: expected }),
      });

      /** One approval, one intent and one client request id per shot — the batch's own unit. */
      async function enqueueShot(
        h: Harness,
        seed: StudioSeed,
        intent: GenerationIntent,
        studioTarget: ReturnType<typeof shotTarget>,
        retry?: { ofJobId: string; snapshotDigest: string },
      ) {
        const approval = await approve(h, seed, intent);
        return h.live.liveJobsEnqueue(
          {
            scriptId: seed.content.scriptId,
            approvalRequestId: approval.id,
            clientRequestId: newClientRequestId(),
            intent,
            studioTarget,
            ...(retry ? { retry } : {}),
          },
          { origin: 'studio' },
        );
      }

      const modelIntent = (prompt: string, model: string, batchCount: 1 | 2 = 1) => ({
        ...imageIntent(prompt, batchCount),
        settings: { ...imageIntent(prompt, batchCount).settings, model },
      });

      function lanes(h: Harness, count: number) {
        const current = h.store.getSystemSettings();
        h.store.setSystemSettings(
          {
            providerLibraryReconEnabled: current.providerLibraryReconEnabled,
            defaultMediaOutputParent: current.defaultMediaOutputParent,
            maxConcurrentJobs: count,
            maxInFlightCredits: current.maxInFlightCredits,
            liveLaunchStaggerMs: current.liveLaunchStaggerMs,
            expectedRevision: current.revision,
          },
          'corr_lanes_2c1',
        );
      }

      function gate() {
        let release!: () => void;
        const promise = new Promise<void>((resolve) => {
          release = resolve;
        });
        return { promise, release };
      }

      /** A session that completes with `count` usable images, held inside processing on request. */
      function imageSession(count: number, hold?: { entered: () => void; resume: Promise<void> }) {
        const ids = Array.from(
          { length: count },
          (_, index) =>
            `fe_id_${String(marker + index).padStart(8, '0')}-5555-4555-8555-666666666666`,
        );
        const seedByte = marker;
        marker += count;
        const session = scriptedSession({
          outcome: () => ({
            kind: 'batch',
            outcome: ADAPTER_DEFINITE_SUCCESS,
            batchOutcome: 'completed',
            candidates: ids.map((providerResultId, index) => ({
              ordinal: index + 1,
              disposition: 'completed' as const,
              providerResultId,
              failureCopy: null,
              pageSessionOrdinal: 0,
            })),
            outputs: ids.map((providerResultId, index) => ({
              candidateOrdinal: index + 1,
              providerResultId,
              bytes: Uint8Array.from([
                0xff,
                0xd8,
                0xff,
                0xe0,
                0x00,
                0x10,
                (seedByte + index) % 256,
              ]),
              mimeType: 'image/jpeg',
              canonicalMediaUrl: `https://provider.invalid/media/${providerResultId}`,
            })),
            diagnosticKey: 'flow.compose.result:outcome=completed',
            accepted: true,
          }),
        });
        if (hold) {
          const original = session.runGeneration.bind(session);
          session.runGeneration = async (input) =>
            original({
              ...input,
              onReconciliationObservation: async () => {
                hold.entered();
                await hold.resume;
                await input.onReconciliationObservation();
              },
            });
        }
        return session;
      }

      const usableAsset = (h: Harness, jobId: string) =>
        h.store.listUsableProviderResults(jobId)[0]?.assetId ?? null;

      describe('M06-2c2 video attribution and exports', () => {
        const videoIntent = (prompt: string): GenerationIntent => ({
          prompt,
          settings: {
            mediaType: 'video',
            model: 'Omni 1.2 Flash',
            aspectRatio: '9:16',
            resolution: '720p',
            duration: '8s',
            batchCount: 1,
          },
          references: [],
          outputDelivery: 'provider_original',
          authorizedCreditBudget: 40,
        });
        async function enqueueVideo(h: Harness, seed: StudioSeed, shot: Shot) {
          const intent = videoIntent(shot.visualDescription);
          const approval = await approve(h, seed, intent);
          return h.live.liveJobsEnqueue(
            {
              scriptId: seed.content.scriptId,
              approvalRequestId: approval.id,
              clientRequestId: newClientRequestId(),
              intent,
              studioTarget: { ...shotTarget(seed, shot), kind: 'content_result' },
            },
            { origin: 'studio' },
          );
        }
        function videoSession(hold?: { entered: () => void; resume: Promise<void> }) {
          const resultId =
            'fe_id_' + String(marker++).padStart(8, '0') + '-5555-4555-8555-666666666666';
          const session = scriptedSession({ outcome: () => completedBatch([resultId]) });
          if (hold) {
            const original = session.runGeneration.bind(session);
            session.runGeneration = async (input) =>
              original({
                ...input,
                onReconciliationObservation: async () => {
                  hold.entered();
                  await hold.resume;
                  await input.onReconciliationObservation();
                },
              });
          }
          return session;
        }
        it("a Shot 2 video job records Shot 2's shot_id and content revision", async () => {
          const h = harness();
          const seed = await studioScenes(h, 'Video shot two');
          const { second } = await threeShots(h, seed);
          const job = await enqueueVideo(h, seed, second);
          expect(targetRow(h, job.id)).toEqual({
            shot_id: second.shotId,
            shot_content_revision: 1,
          });
          expect(h.store.jobsOf(second.shotId)).toEqual([job.id]);
        });
        it('each video result lands on its own shot (reverse completion)', async () => {
          const h = harness();
          lanes(h, 2);
          promoteLiveSubmitLocator(h.store);
          const seed = await studioScenes(h, 'Reverse videos');
          const { primary, second } = await threeShots(h, seed);
          const first = await enqueueVideo(h, seed, primary);
          (h.clock as FakeClock).advance(1000);
          const next = await enqueueVideo(h, seed, second);
          const entered = gate();
          const resume = gate();
          const running = liveWorkerFor(
            h,
            videoSession({ entered: entered.release, resume: resume.promise }),
          ).processOne();
          await entered.promise;
          await liveWorkerFor(h, videoSession()).processOne();
          expect(h.store.getJob(next.id)?.state).toBe('succeeded');
          expect(h.store.getJob(first.id)?.state).toBe('running');
          resume.release();
          await running;
          expect(
            (await h.application.studioContentResults(seed.content.id))[0]?.generations.map(
              (job) => [job.jobId, job.shotId],
            ),
          ).toEqual([
            [first.id, primary.shotId],
            [next.id, second.shotId],
          ]);
          expect(h.store.frameOf(primary.shotId)).toBeNull();
          expect(h.store.frameOf(second.shotId)).toBeNull();
        });
        it('an active shot keeps scene01-shot02', async () => {
          const h = harness();
          promoteLiveSubmitLocator(h.store);
          const seed = await studioScenes(h, 'Export shot');
          const { second } = await threeShots(h, seed);
          const job = await enqueueVideo(h, seed, second);
          await liveWorkerFor(h, videoSession()).processOne();
          expect(
            h.store
              .listStudioMediaExports(seed.workspace.projectId)
              .find((record) => record.jobId === job.id),
          ).toMatchObject({
            shotOrdinal: 2,
            generationOrdinal: 1,
            relativePath: 'Videos\\scene01-shot02-video_001-candidate01.mp4',
          });
        });
        it('a result captured into a shot archived during its job is exported under the archived name', async () => {
          const h = harness();
          promoteLiveSubmitLocator(h.store);
          const seed = await studioScenes(h, 'Archived while running');
          const { second } = await threeShots(h, seed);
          configureExport(h, seed);
          const job = await enqueueVideo(h, seed, second);
          const entered = gate();
          const resume = gate();
          const running = liveWorkerFor(
            h,
            videoSession({ entered: entered.release, resume: resume.promise }),
          ).processOne();
          await entered.promise;
          expect(h.store.getJob(job.id)?.state).toBe('running');
          await archive(h, seed, second.shotId);
          resume.release();
          await running;
          expect(h.store.getJob(job.id)?.state).toBe('succeeded');
          const relativePath =
            'Videos\\scene01-shot-archived-' +
            second.shotId.slice(0, 6) +
            '-video_001-candidate01.mp4';
          expect(
            h.store
              .listStudioMediaExports(seed.workspace.projectId)
              .find((record) => record.jobId === job.id),
          ).toMatchObject({ shotOrdinal: null, status: 'pending', relativePath });
          expect(await new ProjectMediaExporter(h.store, h.assets).processNext()).toBe(true);
          const exported = h.store
            .listStudioMediaExports(seed.workspace.projectId)
            .find((record) => record.jobId === job.id)!;
          expect(exported).toMatchObject({ status: 'exported', shotOrdinal: null, relativePath });
          expect(readFileSync(path.join(h.root, 'export', relativePath)).length).toBeGreaterThan(0);
        });
        const configureExport = (h: Harness, seed: StudioSeed) => {
          mkdirSync(path.join(h.root, 'export'), { recursive: true });
          const storage = h.store.getStudioProjectStorage(seed.workspace.projectId)!;
          return h.store.setStudioProjectStorage({
            projectId: seed.workspace.projectId,
            expectedRevision: storage.revision,
            mediaOutputFolder: path.join(h.root, 'export'),
            autoExportGeneratedMedia: true,
          });
        };
        it("backfill exports an archived shot's history", async () => {
          const h = harness();
          promoteLiveSubmitLocator(h.store);
          const seed = await studioScenes(h, 'Archive backfill');
          const { second } = await threeShots(h, seed);
          const job = await enqueueVideo(h, seed, second);
          await liveWorkerFor(h, videoSession()).processOne();
          await archive(h, seed, second.shotId);
          const storage = configureExport(h, seed);
          expect(
            h.store.exportExistingStudioMedia({
              projectId: seed.workspace.projectId,
              expectedRevision: storage.revision,
            }),
          ).toEqual({ queued: 1, failed: 0, skipped: 0 });
          expect(
            h.store
              .listStudioMediaExports(seed.workspace.projectId)
              .find(
                (record) =>
                  record.jobId === job.id &&
                  record.projectStorageRevision === storage.destinationRevision,
              ),
          ).toMatchObject({
            shotOrdinal: null,
            status: 'pending',
            relativePath:
              'Videos\\scene01-shot-archived-' +
              second.shotId.slice(0, 6) +
              '-video_001-candidate01.mp4',
          });
        });
        it('a legacy job resolves to an archived primary and still exports', async () => {
          const h = harness();
          promoteLiveSubmitLocator(h.store);
          const seed = await studioScenes(h, 'Legacy archived primary');
          const intent = videoIntent('Legacy video');
          const approval = await approve(h, seed, intent);
          const job = await h.live.liveJobsEnqueue(
            {
              scriptId: seed.content.scriptId,
              approvalRequestId: approval.id,
              clientRequestId: newClientRequestId(),
              intent,
              studioTarget: {
                kind: 'content_result',
                projectId: seed.workspace.projectId,
                contentId: seed.content.id,
                sceneOrder: 1,
              },
            },
            { origin: 'studio' },
          );
          await liveWorkerFor(h, videoSession()).processOne();
          const { primary } = await threeShots(h, seed);
          await archive(h, seed, primary.shotId);
          const storage = configureExport(h, seed);
          h.store.exportExistingStudioMedia({
            projectId: seed.workspace.projectId,
            expectedRevision: storage.revision,
          });
          expect(
            h.store
              .listStudioMediaExports(seed.workspace.projectId)
              .find(
                (record) =>
                  record.jobId === job.id &&
                  record.projectStorageRevision === storage.destinationRevision,
              ),
          ).toMatchObject({
            shotOrdinal: null,
            status: 'pending',
            relativePath:
              'Videos\\scene01-shot-archived-' +
              primary.shotId.slice(0, 6) +
              '-video_001-candidate01.mp4',
          });
        });
        it.each(['reconcile', 'backfill', 'explicit'] as const)(
          'a failed export_name_unavailable record is retried (%s)',
          async (route) => {
            const h = harness();
            promoteLiveSubmitLocator(h.store);
            const seed = await studioScenes(h, 'Retry archived name');
            const { second } = await threeShots(h, seed);
            const storage = configureExport(h, seed);
            const job = await enqueueVideo(h, seed, second);
            await liveWorkerFor(h, videoSession()).processOne();
            await archive(h, seed, second.shotId);
            const record = h.store
              .listStudioMediaExports(seed.workspace.projectId)
              .find((item) => item.jobId === job.id)!;
            const db = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
            db.prepare(
              "UPDATE studio_media_exports SET status='failed', safe_error_code='export_name_unavailable', relative_path=NULL, shot_ordinal=NULL WHERE id=?",
            ).run(record.id);
            db.close();
            const archived = h.store.getStudioShot(second.shotId)!;
            await h.application.studioShotRestore({
              contentId: seed.content.id,
              sceneOrder: 1,
              shotId: second.shotId,
              expectedRevision: archived.revision,
            });
            if (route === 'reconcile') expect(h.store.reconcileStudioMediaExports()).toBe(1);
            else if (route === 'backfill')
              expect(
                h.store.exportExistingStudioMedia({
                  projectId: seed.workspace.projectId,
                  expectedRevision: storage.revision,
                }).queued,
              ).toBe(1);
            else expect(h.store.retryStudioMediaExport(record.id)?.status).toBe('pending');
            const current = h.store.getStudioShot(second.shotId)!;
            expect(h.store.getStudioMediaExport(record.id)).toMatchObject({
              status: 'pending',
              safeErrorCode: null,
              shotOrdinal: current.shotOrder,
              relativePath:
                'Videos\\scene01-shot' +
                String(current.shotOrder).padStart(2, '0') +
                '-video_001-candidate01.mp4',
              createdAt: record.createdAt,
            });
            const claimed = h.store.claimNextStudioMediaExport()!;
            h.store.completeStudioMediaExport(claimed.id, claimed.relativePath!);
            const succeeded = h.store.getStudioMediaExport(record.id);
            h.store.reconcileStudioMediaExports();
            h.store.exportExistingStudioMedia({
              projectId: seed.workspace.projectId,
              expectedRevision: storage.revision,
            });
            expect(h.store.getStudioMediaExport(record.id)).toEqual(succeeded);
          },
        );
        it('a reorder after export does not rename the file', async () => {
          const h = harness();
          promoteLiveSubmitLocator(h.store);
          const seed = await studioScenes(h, 'Export reorder');
          const { primary, second, third } = await threeShots(h, seed);
          const job = await enqueueVideo(h, seed, second);
          await liveWorkerFor(h, videoSession()).processOne();
          const before = h.store.listStudioMediaExports(seed.workspace.projectId);
          await h.application.studioShotReorder({
            contentId: seed.content.id,
            sceneOrder: 1,
            shotIds: [second.shotId, primary.shotId, third.shotId],
          });
          h.store.reconcileStudioMediaExports();
          expect(h.store.listStudioMediaExports(seed.workspace.projectId)).toEqual(before);
          expect(before.find((record) => record.jobId === job.id)?.shotOrdinal).toBe(2);
        });
        it('export ordinals count per shot', async () => {
          const h = harness();
          promoteLiveSubmitLocator(h.store);
          const seed = await studioScenes(h, 'Export ordinals');
          const { primary, second } = await threeShots(h, seed);
          const first = await enqueueVideo(h, seed, primary);
          await liveWorkerFor(h, videoSession()).processOne();
          (h.clock as FakeClock).advance(1000);
          const other = await enqueueVideo(h, seed, second);
          await liveWorkerFor(h, videoSession()).processOne();
          (h.clock as FakeClock).advance(1000);
          const again = await enqueueVideo(h, seed, second);
          await liveWorkerFor(h, videoSession()).processOne();
          const exports = h.store.listStudioMediaExports(seed.workspace.projectId);
          expect(
            [first, other, again].map(
              (job) => exports.find((record) => record.jobId === job.id)?.generationOrdinal,
            ),
          ).toEqual([1, 1, 2]);
        });
        it('legacy exports are byte-identical', async () => {
          const h = harness();
          promoteLiveSubmitLocator(h.store);
          const seed = await studioScenes(h, 'Implicit video');
          const intent = videoIntent('Legacy video');
          const job = await enqueueScene(h, seed, intent, { kind: 'content_result' });
          await liveWorkerFor(h, videoSession()).processOne();
          expect(
            h.store
              .listStudioMediaExports(seed.workspace.projectId)
              .find((record) => record.jobId === job.id),
          ).toMatchObject({
            shotOrdinal: null,
            relativePath: 'Videos\\scene01-video_001-candidate01.mp4',
          });
        });
        it('library generated-for metadata identifies the resolved shot', async () => {
          const h = harness();
          promoteLiveSubmitLocator(h.store);
          const seed = await studioScenes(h, 'Shot library');
          const { second } = await threeShots(h, seed);
          const job = await enqueueVideo(h, seed, second);
          await liveWorkerFor(h, videoSession()).processOne();
          h.store.linkStudioProjectLibraryAsset(
            seed.workspace.projectId,
            usableAsset(h, job.id)!,
            undefined,
            'corr_shot_library',
          );
          expect(
            h.store
              .listStudioProjectLibrary(seed.workspace.projectId)
              .find((item) => item.assetId === usableAsset(h, job.id))?.generatedFor,
          ).toMatchObject({ sceneOrder: 1, shotOrder: 2 });
        });
      });

      // ---------------------------------------------------------------------------- target

      it("a storyboard job for Shot 2 records Shot 2's shot_id and content revision", async () => {
        const h = harness();
        const seed = await studioScenes(h, 'Shot two target');
        const { second } = await threeShots(h, seed);
        // A content edit moves the revision the request is built from, and the target records it.
        const edited = await h.application.studioShotSave({
          contentId: seed.content.id,
          sceneOrder: 1,
          shotId: second.shotId,
          expectedRevision: second.revision,
          fields: shotFields('Cận cảnh, bản sửa'),
        });
        const now = edited.shots.find((item) => item.shotId === second.shotId)!;
        expect(now.contentRevision).toBe(2);
        const job = await enqueueShot(
          h,
          seed,
          imageIntent('Cận cảnh, bản sửa'),
          shotTarget(seed, now),
        );
        expect(targetRow(h, job.id)).toEqual({ shot_id: second.shotId, shot_content_revision: 2 });
        expect(h.store.resolvedShotOfJob(job.id)?.shot?.shotId).toBe(second.shotId);
        expect(h.store.jobsOf(second.shotId)).toEqual([job.id]);
        // The job never lands on the primary by default.
        const primary = h.store.listStudioShots(seed.content.id, 1).find((item) => item.isPrimary)!;
        expect(h.store.jobsOf(primary.shotId)).toEqual([]);
        // The primary is named too when the board targets it, and resolves to itself.
        const onPrimary = await enqueueShot(h, seed, imageIntent('Gốc'), shotTarget(seed, primary));
        expect(targetRow(h, onPrimary.id)).toEqual({
          shot_id: primary.shotId,
          shot_content_revision: 1,
        });
        expect(h.store.jobsOf(primary.shotId)).toEqual([onPrimary.id]);
      });

      it('enqueue refuses a shot from another scene, an archived shot, or a stale expected content revision', async () => {
        const h = harness();
        const seed = await studioScenes(h, 'Shot refusals', 2);
        const { primary, second, third } = await threeShots(h, seed);
        const otherScene = await h.application.studioShotSave({
          contentId: seed.content.id,
          sceneOrder: 2,
          fields: shotFields('Cảnh hai, shot thêm'),
        });
        const foreign = otherScene.shots.find((item) => item.shotId === otherScene.shotId)!;
        const jobsBefore = h.store.listJobs({ limit: 100 }).length;
        // A shot of scene 2 named on a scene-1 target.
        await expect(
          enqueueShot(h, seed, imageIntent('Sai cảnh'), {
            ...shotTarget(seed, foreign),
            sceneOrder: 1,
          }),
        ).rejects.toMatchObject({ code: STUDIO_SHOT_TARGET_CONFLICT });
        // An archived shot: the primary, archived while other shots remain (A02 §5).
        await archive(h, seed, primary.shotId);
        expect(h.store.getStudioShot(primary.shotId)?.archived).toBe(true);
        await expect(
          enqueueShot(h, seed, imageIntent('Đã lưu trữ'), shotTarget(seed, primary, null)),
        ).rejects.toMatchObject({ code: STUDIO_SHOT_TARGET_CONFLICT });
        // A request built from an older content revision of the shot. (Archiving renumbered the
        // shots, which moves `revision` and never `content_revision`.)
        expect(h.store.getStudioShot(second.shotId)?.contentRevision).toBe(1);
        await h.application.studioShotSave({
          contentId: seed.content.id,
          sceneOrder: 1,
          shotId: second.shotId,
          expectedRevision: h.store.getStudioShot(second.shotId)!.revision,
          fields: shotFields('Đã sửa sau khi xem lại'),
        });
        await expect(
          enqueueShot(h, seed, imageIntent('Bản cũ'), shotTarget(seed, second, 1)),
        ).rejects.toMatchObject({ code: STUDIO_SHOT_TARGET_CONFLICT });
        expect(h.store.listJobs({ limit: 100 })).toHaveLength(jobsBefore);
        // The current revision is accepted.
        const accepted = await enqueueShot(
          h,
          seed,
          imageIntent('Bản mới'),
          shotTarget(seed, h.store.getStudioShot(second.shotId)!),
        );
        expect(targetRow(h, accepted.id)).toEqual({
          shot_id: second.shotId,
          shot_content_revision: 2,
        });
        expect(h.store.jobsOf(third.shotId)).toEqual([]);
      });

      it("a shot target's request digest names the shot last; a legacy target's stays byte-identical", async () => {
        const h = harness();
        const seed = await studioScenes(h, 'Digest');
        const { second } = await threeShots(h, seed);
        const target = shotTarget(seed, second);
        const job = await enqueueShot(h, seed, imageIntent('Shot hai'), target);
        const db = new DatabaseSync(path.join(h.root, 'echoo.sqlite'));
        let digest: string;
        try {
          digest = (
            db
              .prepare('SELECT request_digest FROM client_requests WHERE job_id = ?')
              .get(job.id) as {
              request_digest: string;
            }
          ).request_digest;
        } finally {
          db.close();
        }
        // The parsed target in its declared key order: the 2a keys first, the shot keys last.
        expect(digest.split('|')[6]).toBe(
          JSON.stringify({
            kind: 'storyboard',
            projectId: seed.workspace.projectId,
            contentId: seed.content.id,
            sceneOrder: 1,
            shotId: second.shotId,
            expectedShotContentRevision: 1,
          }),
        );
        const normalized = digest
          .replaceAll(seed.workspace.projectId, 'project_<1>')
          .replaceAll(seed.content.scriptId, 'koc_script_<1>')
          .replaceAll(seed.content.id, 'studio_content_<1>')
          .replaceAll(second.shotId, 'studio_shot_<2>')
          .replace(
            /\|approval_[^|]+\|presence_[^|]+\|[0-9a-f]{64}\|/u,
            '|<approval>|<proof>|<intent>|',
          );
        const golden = JSON.parse(
          readFileSync(
            path.resolve('tests/fixtures/m06-2c1/shot-target-client-request-digest.json'),
            'utf8',
          ),
        ) as { requestDigest: string };
        expect(normalized).toBe(golden.requestDigest);
      });

      it("a sole-candidate storyboard result becomes its own shot's frame (primary and non-primary)", async () => {
        const h = harness();
        promoteLiveSubmitLocator(h.store);
        const seed = await studioScenes(h, 'Adoption');
        const { primary, second } = await threeShots(h, seed);
        const onSecond = await enqueueShot(
          h,
          seed,
          imageIntent('Shot hai'),
          shotTarget(seed, second),
        );
        await completeWith(h, 1);
        const secondAsset = usableAsset(h, onSecond.id);
        expect(h.store.frameOf(second.shotId)).toMatchObject({
          assetId: secondAsset,
          chosenBy: 'generation',
          jobId: onSecond.id,
        });
        // Never the scene row: the primary's frame is untouched by Shot 2's output.
        expect(h.store.frameOf(primary.shotId)).toBeNull();
        const onPrimary = await enqueueShot(h, seed, imageIntent('Gốc'), shotTarget(seed, primary));
        await completeWith(h, 1);
        expect(h.store.frameOf(primary.shotId)).toMatchObject({
          assetId: usableAsset(h, onPrimary.id),
          jobId: onPrimary.id,
        });
        // The primary's frame is the scene row; Shot 2 keeps its own.
        expect(
          h.store.getStudioContent(seed.content.id)?.sceneDetails?.['1']?.storyboardFrame?.assetId,
        ).toBe(usableAsset(h, onPrimary.id));
        expect(h.store.frameOf(second.shotId)?.assetId).toBe(secondAsset);
      });

      it('capture into a shot archived during its job does not throw', async () => {
        const h = harness();
        promoteLiveSubmitLocator(h.store);
        const seed = await studioScenes(h, 'Archived during job');
        const { second } = await threeShots(h, seed);
        const job = await enqueueShot(h, seed, imageIntent('Shot hai'), shotTarget(seed, second));
        const entered = gate();
        const resume = gate();
        const running = liveWorkerFor(
          h,
          imageSession(1, { entered: entered.release, resume: resume.promise }),
        ).processOne();
        await entered.promise;
        // The paid generation is in flight when the person archives the shot.
        await archive(h, seed, second.shotId);
        expect(h.store.getStudioShot(second.shotId)?.archived).toBe(true);
        resume.release();
        await expect(running).resolves.toBe(true);
        expect(h.store.getJob(job.id)?.state).toBe('succeeded');
        // History is kept on the archived shot: its frame, its job, its result.
        expect(h.store.frameOf(second.shotId)?.assetId).toBe(usableAsset(h, job.id));
        expect(h.store.jobsOf(second.shotId)).toEqual([job.id]);
        const results = await h.application.studioContentResults(seed.content.id);
        expect(
          results[0]?.generations.map((item) => [item.jobId, item.shotId, item.shotOrder]),
        ).toEqual([[job.id, second.shotId, null]]);
      });

      it('retry enqueue refuses when the shot changed since the card rendered', async () => {
        const h = harness();
        promoteLiveSubmitLocator(h.store);
        const seed = await studioScenes(h, 'Retry shot');
        const { second } = await threeShots(h, seed);
        const intent = imageIntent('Shot hai, lần đầu');
        const job = await enqueueShot(h, seed, intent, shotTarget(seed, second));
        await failBeforeSubmit(h);
        const card = await h.application.studioJobRetryPlan(job.id);
        expect(card).toMatchObject({ eligible: true, target: { shotId: second.shotId } });
        // The shot is edited after the card rendered: the click confirmed a different request.
        await h.application.studioShotSave({
          contentId: seed.content.id,
          sceneOrder: 1,
          shotId: second.shotId,
          expectedRevision: second.revision,
          fields: shotFields('Shot hai, đã sửa'),
        });
        const retryTarget = shotTarget(seed, second, null);
        await expect(
          enqueueShot(h, seed, intent, retryTarget, {
            ofJobId: job.id,
            snapshotDigest: card!.snapshotDigest,
          }),
        ).rejects.toMatchObject({ code: STUDIO_RETRY_SNAPSHOT_MOVED });
        // A card rendered after the change is degraded; its digest matches, and the click is still
        // refused on the shot's state (2a review L2).
        const degraded = await h.application.studioJobRetryPlan(job.id);
        expect(degraded).toMatchObject({ eligible: false, degrade: 'shot_changed' });
        const jobsBefore = h.store.listJobs({ limit: 100 }).length;
        await expect(
          enqueueShot(h, seed, intent, retryTarget, {
            ofJobId: job.id,
            snapshotDigest: degraded!.snapshotDigest,
          }),
        ).rejects.toMatchObject({ code: STUDIO_SHOT_TARGET_CONFLICT });
        expect(h.store.listJobs({ limit: 100 })).toHaveLength(jobsBefore);
      });

      it("retry lands on the predecessor's own shot, never on the primary by default", async () => {
        const h = harness();
        promoteLiveSubmitLocator(h.store);
        const seed = await studioScenes(h, 'Retry target');
        const { second } = await threeShots(h, seed);
        const intent = imageIntent('Shot hai');
        const job = await enqueueShot(h, seed, intent, shotTarget(seed, second));
        await failBeforeSubmit(h);
        const card = (await h.application.studioJobRetryPlan(job.id))!;
        const retry = { ofJobId: job.id, snapshotDigest: card.snapshotDigest };
        const { shotId: _named, ...withoutShot } = shotTarget(seed, second, null);
        void _named;
        await expect(
          enqueueShot(h, seed, intent, withoutShot as ReturnType<typeof shotTarget>, retry),
        ).rejects.toMatchObject({ code: STUDIO_SHOT_TARGET_CONFLICT });
        (h.clock as FakeClock).advance(1_000);
        const retried = await enqueueShot(
          h,
          seed,
          intent,
          { ...withoutShot, shotId: card.target!.shotId! },
          retry,
        );
        expect(h.store.jobsOf(second.shotId)).toEqual([job.id, retried.id]);
      });

      // --------------------------------------------------------------------------- results

      it('#k is local to the shot; pre-conversion jobs keep their numbers', async () => {
        const h = harness();
        promoteLiveSubmitLocator(h.store);
        const seed = await studioScenes(h, 'Ordinals');
        const legacyOne = await enqueueScene(h, seed, imageIntent('Trước một'));
        await failBeforeSubmit(h);
        (h.clock as FakeClock).advance(1_000);
        const legacyTwo = await enqueueScene(h, seed, imageIntent('Trước hai'));
        await failBeforeSubmit(h);
        const before = projectSceneJobs(await h.application.studioContentResults(seed.content.id));
        expect(before[0]!.jobs.map((node) => [node.job.jobId, node.ordinal])).toEqual([
          [legacyOne.id, 1],
          [legacyTwo.id, 2],
        ]);
        const { primary, second } = await threeShots(h, seed);
        (h.clock as FakeClock).advance(1_000);
        const shotTwoFirst = await enqueueShot(
          h,
          seed,
          imageIntent('Shot hai'),
          shotTarget(seed, second),
        );
        await failBeforeSubmit(h);
        (h.clock as FakeClock).advance(1_000);
        const primaryThird = await enqueueShot(
          h,
          seed,
          imageIntent('Gốc'),
          shotTarget(seed, primary),
        );
        await failBeforeSubmit(h);
        const after = projectSceneJobs(await h.application.studioContentResults(seed.content.id));
        expect(
          after[0]!.jobs.map((node) => [node.job.jobId, node.job.shotId, node.ordinal]),
        ).toEqual([
          [legacyOne.id, primary.shotId, 1],
          [legacyTwo.id, primary.shotId, 2],
          [shotTwoFirst.id, second.shotId, 1],
          [primaryThird.id, primary.shotId, 3],
        ]);
      });

      // ----------------------------------------------------------------------------- batch

      it('maxConcurrentJobs and the launch stagger apply to a shot batch', async () => {
        const h = harness();
        lanes(h, 2);
        const seed = await studioScenes(h, 'Lanes');
        const shots = Object.values(await threeShots(h, seed));
        const jobs = [];
        for (const shot of shots) {
          jobs.push(
            await enqueueShot(h, seed, imageIntent(shot.visualDescription), shotTarget(seed, shot)),
          );
          (h.clock as FakeClock).advance(1_000);
        }
        // Three shot jobs, two lanes: the third claim waits, exactly as for any live job.
        const first = claimLiveForTest(
          h.store,
          'shot-lanes',
          LEASE_MILLISECONDS,
          'corr_a',
          LIVE_GOOGLE_FLOW,
        );
        const second = claimLiveForTest(
          h.store,
          'shot-lanes',
          LEASE_MILLISECONDS,
          'corr_b',
          LIVE_GOOGLE_FLOW,
        );
        expect([first?.jobId, second?.jobId]).toEqual([jobs[0]!.id, jobs[1]!.id]);
        expect(
          claimLiveForTest(h.store, 'shot-lanes', LEASE_MILLISECONDS, 'corr_c', LIVE_GOOGLE_FLOW),
        ).toBeNull();
        // The stagger the settings hold spaces each shot's tab opening, read through the same gate.
        const stagger = h.store.getSystemSettings().liveLaunchStaggerMs;
        expect(stagger).toBeGreaterThan(0);
        let now = 0;
        const launchGate = new LiveLaunchGate(
          () => h.store.getSystemSettings().liveLaunchStaggerMs,
          {
            now: () => now,
            sleep: async (milliseconds) => {
              now += milliseconds;
            },
          },
        );
        const opened: Array<{ jobId: string; at: number }> = [];
        const hold = gate();
        await Promise.all([
          ...jobs.map((job) =>
            launchGate.run(async () => {
              opened.push({ jobId: job.id, at: now });
              await hold.promise;
            }),
          ),
          (async () => {
            while (opened.length < jobs.length)
              await new Promise((resolve) => setImmediate(resolve));
            hold.release();
          })(),
        ]);
        expect(opened.map((item) => item.jobId)).toEqual(jobs.map((job) => job.id));
        expect(opened.map((item) => item.at)).toEqual([0, stagger, stagger * 2]);
      });

      // ---------------------------------------------------------------- coordinated scenarios

      it('reverse completion: Shot 3 finishes before Shot 1, and each frame and result lands on its own shot', async () => {
        const h = harness();
        lanes(h, 2);
        promoteLiveSubmitLocator(h.store);
        const seed = await studioScenes(h, 'Reverse');
        const { primary, third } = await threeShots(h, seed);
        const onFirst = await enqueueShot(
          h,
          seed,
          imageIntent('Shot một'),
          shotTarget(seed, primary),
        );
        (h.clock as FakeClock).advance(1_000);
        const onThird = await enqueueShot(h, seed, imageIntent('Shot ba'), shotTarget(seed, third));
        const entered = gate();
        const resume = gate();
        const firstRunning = liveWorkerFor(
          h,
          imageSession(1, { entered: entered.release, resume: resume.promise }),
        ).processOne();
        await entered.promise;
        await liveWorkerFor(h, imageSession(1)).processOne();
        expect(h.store.getJob(onThird.id)?.state).toBe('succeeded');
        expect(h.store.getJob(onFirst.id)?.state).toBe('running');
        expect(h.store.frameOf(third.shotId)?.assetId).toBe(usableAsset(h, onThird.id));
        expect(h.store.frameOf(primary.shotId)).toBeNull();
        resume.release();
        await firstRunning;
        expect(h.store.getJob(onFirst.id)?.state).toBe('succeeded');
        expect(h.store.frameOf(primary.shotId)?.assetId).toBe(usableAsset(h, onFirst.id));
        expect(h.store.frameOf(third.shotId)?.assetId).toBe(usableAsset(h, onThird.id));
        const results = await h.application.studioContentResults(seed.content.id);
        expect(results[0]?.generations.map((item) => [item.jobId, item.shotId]).sort()).toEqual(
          [
            [onFirst.id, primary.shotId],
            [onThird.id, third.shotId],
          ].sort(),
        );
      });

      it('a shot archived while its job runs keeps the result in its history, and capture does not fail', async () => {
        const h = harness();
        promoteLiveSubmitLocator(h.store);
        const seed = await studioScenes(h, 'Archive mid-run');
        const { second } = await threeShots(h, seed);
        const job = await enqueueShot(
          h,
          seed,
          imageIntent('Shot hai', 2),
          shotTarget(seed, second),
        );
        const entered = gate();
        const resume = gate();
        const running = liveWorkerFor(
          h,
          imageSession(2, { entered: entered.release, resume: resume.promise }),
        ).processOne();
        await entered.promise;
        await archive(h, seed, second.shotId);
        resume.release();
        await expect(running).resolves.toBe(true);
        expect(h.store.getJob(job.id)?.state).toBe('succeeded');
        // Two candidates: nothing is adopted, and both results stay under the archived shot.
        expect(h.store.frameOf(second.shotId)).toBeNull();
        expect(h.store.listUsableProviderResults(job.id)).toHaveLength(2);
        const tree = projectSceneJobs(await h.application.studioContentResults(seed.content.id));
        expect(
          tree[0]!.jobs.map((node) => [node.job.shotId, node.job.shotOrder, node.ordinal]),
        ).toEqual([[second.shotId, null, 1]]);
        // An archived shot takes no new frame, even from its own output.
        await expect(
          h.application.studioSceneFrameChoose({
            contentId: seed.content.id,
            sceneOrder: 1,
            assetId: usableAsset(h, job.id)!,
            shotId: second.shotId,
          }),
        ).rejects.toMatchObject({ code: STUDIO_SHOT_TARGET_CONFLICT });
      });

      it('reordering shots after generation moves no frame or result', async () => {
        const h = harness();
        promoteLiveSubmitLocator(h.store);
        const seed = await studioScenes(h, 'Reorder after');
        const { primary, second, third } = await threeShots(h, seed);
        const onSecond = await enqueueShot(
          h,
          seed,
          imageIntent('Shot hai'),
          shotTarget(seed, second),
        );
        await completeWith(h, 1);
        (h.clock as FakeClock).advance(1_000);
        const onThird = await enqueueShot(h, seed, imageIntent('Shot ba'), shotTarget(seed, third));
        await completeWith(h, 1);
        const frames = [primary, second, third].map((shot) => h.store.frameOf(shot.shotId));
        const jobs = [primary, second, third].map((shot) => h.store.jobsOf(shot.shotId));
        await h.application.studioShotReorder({
          contentId: seed.content.id,
          sceneOrder: 1,
          shotIds: [third.shotId, primary.shotId, second.shotId],
        });
        expect([primary, second, third].map((shot) => h.store.frameOf(shot.shotId))).toEqual(
          frames,
        );
        expect([primary, second, third].map((shot) => h.store.jobsOf(shot.shotId))).toEqual(jobs);
        const results = await h.application.studioContentResults(seed.content.id);
        expect(
          results[0]?.generations.map((item) => [item.jobId, item.shotId, item.shotOrder]),
        ).toEqual([
          [onSecond.id, second.shotId, 3],
          [onThird.id, third.shotId, 1],
        ]);
      });

      it("cross-shot isolation: Shot 1's output cannot become Shot 2's frame, by adoption or by choice", async () => {
        const h = harness();
        promoteLiveSubmitLocator(h.store);
        const seed = await studioScenes(h, 'Isolation');
        const { primary, second } = await threeShots(h, seed);
        const onFirst = await enqueueShot(
          h,
          seed,
          imageIntent('Shot một'),
          shotTarget(seed, primary),
        );
        await completeWith(h, 1);
        const asset = usableAsset(h, onFirst.id)!;
        // Adoption: the sole candidate went to Shot 1, and only there.
        expect(h.store.frameOf(primary.shotId)?.assetId).toBe(asset);
        expect(h.store.frameOf(second.shotId)).toBeNull();
        // Choice: the store refuses Shot 1's output as Shot 2's frame.
        await expect(
          h.application.studioSceneFrameChoose({
            contentId: seed.content.id,
            sceneOrder: 1,
            assetId: asset,
            shotId: second.shotId,
          }),
        ).rejects.toMatchObject({ code: 'STUDIO_CONTENT_GENERATION_CONFLICT' });
        expect(h.store.frameOf(second.shotId)).toBeNull();
      });

      it('a batch with one shot edited after review: that shot is refused as stale, the others run', async () => {
        const h = harness();
        promoteLiveSubmitLocator(h.store);
        const seed = await studioScenes(h, 'Stale batch');
        const shots = Object.values(await threeShots(h, seed));
        // The review freezes each shot's request and the content revision it was built from.
        const frozen = shots.map((shot) => ({
          shot,
          intent: imageIntent(shot.visualDescription),
          target: shotTarget(seed, shot),
        }));
        // Shot 2 is edited after the review.
        await h.application.studioShotSave({
          contentId: seed.content.id,
          sceneOrder: 1,
          shotId: shots[1]!.shotId,
          expectedRevision: shots[1]!.revision,
          fields: shotFields('Đã sửa sau khi xem lại'),
        });
        const outcomes: Array<string> = [];
        for (const entry of frozen) {
          try {
            const job = await enqueueShot(h, seed, entry.intent, entry.target);
            outcomes.push(`queued:${entry.shot.shotId}:${job.id}`);
          } catch (error) {
            outcomes.push(`refused:${entry.shot.shotId}:${(error as { code: string }).code}`);
          }
        }
        expect(outcomes.map((item) => item.split(':').slice(0, 2).join(':'))).toEqual([
          `queued:${shots[0]!.shotId}`,
          `refused:${shots[1]!.shotId}`,
          `queued:${shots[2]!.shotId}`,
        ]);
        expect(outcomes[1]).toContain(STUDIO_SHOT_TARGET_CONFLICT);
        await completeWith(h, 1);
        await completeWith(h, 1);
        expect(h.store.jobsOf(shots[1]!.shotId)).toEqual([]);
        expect(shots.map((shot) => h.store.jobsOf(shot.shotId).length)).toEqual([1, 0, 1]);
        expect(h.store.frameOf(shots[0]!.shotId)).not.toBeNull();
        expect(h.store.frameOf(shots[2]!.shotId)).not.toBeNull();
      });

      it('a batch with a model that became unavailable after review: that shot is refused, nothing is remapped', async () => {
        const h = harness();
        promoteLiveSubmitLocator(h.store);
        const seed = await studioScenes(h, 'Model gone');
        const shots = Object.values(await threeShots(h, seed));
        const frozen = shots.map((shot, index) => ({
          shot,
          intent: modelIntent(
            shot.visualDescription,
            index === 1 ? 'Nano Banana Pro' : 'Nano Banana 2',
          ),
          target: shotTarget(seed, shot),
        }));
        // After the review, the provider stops offering Shot 2's model.
        const image = h.runtimeTruth.providerCapabilities[0]!.capabilities.find(
          (capability) => capability.mediaType === 'image',
        )!;
        image.models = image.models.filter((model) => model !== 'Nano Banana Pro');
        const outcomes: string[] = [];
        for (const entry of frozen) {
          try {
            await enqueueShot(h, seed, entry.intent, entry.target);
            outcomes.push('queued');
          } catch {
            outcomes.push('refused');
          }
        }
        expect(outcomes).toEqual(['queued', 'refused', 'queued']);
        // Nothing was remapped: no job carries another model in Shot 2's place.
        const models = h.store
          .listJobs({ limit: 100 })
          .map((job) => h.store.getGenerationIntent(job.id)?.settings.model);
        expect(models.sort()).toEqual(['Nano Banana 2', 'Nano Banana 2']);
        expect(h.store.jobsOf(shots[1]!.shotId)).toEqual([]);
      });
    });
  });
});
