import { injectedChromeBroker } from './live-ownership';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  EchooApplication,
  HumanDecisionApplication,
  LiveExecutionApplication,
} from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { SqliteStore, type SqliteStoreOptions } from '../../packages/persistence/src/index';
import {
  studioMediaTypeFromMime,
  LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS,
  LIVE_PROVIDER,
  LIVE_SURFACE,
  LIVE_TARGET_SUBMIT,
  newClientRequestId,
  type GenerationIntent,
  type ProviderCapabilityView,
  type ApprovalSummary,
} from '../../packages/contracts/src/index';
import {
  LiveGoogleFlowWorker,
  type LiveWorkerPolicyPort,
} from '../../apps/browser-worker/src/live-worker';
import type { CdpConnectionBroker } from '../../apps/browser-worker/src/cdp-broker';
import type { CountingLiveProviderSession } from '../../apps/browser-worker/src/live-session';
import {
  nextGoogleFlowCandidateVersion,
  seedGoogleFlowLocatorCandidate,
} from '../../apps/browser-worker/src/google-flow-bootstrap';
import { FakeClock, RecordingPresenceChannel } from './runtime';

const LEASE_MILLISECONDS = LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS * 4;
// Offline reference-bearing lab requests deliberately choose the real Lite route.
// This selected-route fixture does not publish hypothetical Omni 1.2 references.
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
export function liveEngineTestKit() {
  const cleanups: Array<() => void> = [];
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
    const close = () => {
      if (closed) return;
      closed = true;
      store.close();
    };
    cleanups.push(close);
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
      close,
      presence,
      assets,
      runtimeTruth,
      application: new EchooApplication(store, assets, runtimeTruth),
      decisions: new HumanDecisionApplication(store, clock, presence),
      live: new LiveExecutionApplication(store, runtimeTruth),
    };
  }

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
        model: 'Veo 3.1 - Lite',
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
    if (report.verdict !== 'ready') throw new Error('Offline seeded script is not ready');
    return { project, profile, script, report };
  }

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
    if (decided.state !== 'approved') throw new Error('Offline approval was not accepted');
    return { ...decided, intent };
  }

  async function preparedLiveJob(
    h: Harness,
    label = 'Live',
    intentOverrides: Partial<GenerationIntent> = {},
  ) {
    const seed = await seededScript(h, label);
    const approval = await approvedRequest(h, seed, generationIntent(h, seed, intentOverrides));
    const enqueueRequest = {
      scriptId: seed.script.id,
      approvalRequestId: approval.id,
      clientRequestId: newClientRequestId(),
      intent: approval.intent,
    };
    return { ...seed, approval, enqueueRequest };
  }
  async function liveJob(
    h: Harness,
    label = 'Live',
    intentOverrides: Partial<GenerationIntent> = {},
  ) {
    const prepared = await preparedLiveJob(h, label, intentOverrides);
    const job = await h.live.liveJobsEnqueue(prepared.enqueueRequest, { origin: 'studio' });
    return { ...prepared, job };
  }
  type Harness = ReturnType<typeof harness>;
  return {
    harness,
    liveJob,
    preparedLiveJob,
    liveWorkerFor,
    promoteLiveSubmitLocator,
    cleanup() {
      for (const close of cleanups.splice(0).reverse()) close();
    },
  };
}
