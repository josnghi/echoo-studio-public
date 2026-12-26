import type { CdpConnectionBroker } from '../../apps/browser-worker/src/cdp-broker';
import { ownedChromeOptions } from '../helpers/chrome-broker';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import {
  LIVE_GOOGLE_FLOW,
  LIVE_PROVIDER,
  LIVE_SURFACE,
  LIVE_TARGET_SUBMIT,
  isUsableDebugPort,
  REQUEST_SUCCEEDED,
  deriveIdempotencyKey,
  type GenerationSettings,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { LiveGoogleFlowWorker } from '../../apps/browser-worker/src/live-worker';
import { AttachedChromeSession } from '../../apps/browser-worker/src/attached-chrome-session';
import { SurfaceEvidenceStore } from '../../apps/browser-worker/src/surface-evidence';
import {
  nextGoogleFlowCandidateVersion,
  seedGoogleFlowLocatorCandidate,
} from '../../apps/browser-worker/src/google-flow-bootstrap';
import { googleFlowExpectedSubmitForVersion } from '../../apps/browser-worker/src/google-flow-surface';
import { promoteObservedGoogleFlowIconSubmit } from '../../apps/browser-worker/src/google-flow-submit-promotion';
import {
  GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS,
  GOOGLE_FLOW_ZERO_COST_SMOKE_FLAG,
} from '../../apps/browser-worker/src/google-flow-zero-cost-smoke';
import { resolveTarget, type DomProbe } from '../../apps/browser-worker/src/resolution';

/* ------------------------------------------------------------------------------------------------
 * Two layers, two opt-ins, and only the second one can spend money (M04A clarification 6).
 *
 * Every other test in this repository runs offline and free. These two do not, so each is skipped
 * unless its own environment variable is set — and the second is deliberately **not** implied by
 * the first.
 *
 *   ECHOO_LIVE_READINESS=1   Attaches to the operator's Chrome, opens one tab on the provider
 *                            surface, runs the real resolution ladder against it twice, records
 *                            what it selected each time, and promotes the locator only if both
 *                            controls pass. It never fills the prompt and never clicks submit.
 *                            Nothing here is billable.
 *
 *   ECHOO_LIVE_BILLABLE=1    Runs exactly one generation for an approval a person already made in
 *                            the Studio. **This spends the user's money.**
 *
 * Both additionally need `ECHOO_CHROME_DEBUG_PORT`, because since M04B Echoo does not open a
 * browser (D-093). The operator starts their own Chrome with remote debugging, signs in to Google
 * there through the ordinary flow, and Echoo attaches to that running session.
 *
 * Both operate on the operator's **real** state root, because both depend on durable state a
 * fixture cannot honestly manufacture: readiness writes a promotion that must survive the run, and
 * the billable smoke needs an approval a person made by reading a code off the operator console.
 * Manufacturing either inside a spec would mean manufacturing a promoted locator or a spent
 * presence proof — the two shortcuts D-079 and D-081 exist to prevent.
 * ---------------------------------------------------------------------------------------------- */

const readinessEnabled = process.env.ECHOO_LIVE_READINESS === '1';
const billableEnabled = process.env.ECHOO_LIVE_BILLABLE === '1';
const zeroCostSmokeEnabled = process.env[GOOGLE_FLOW_ZERO_COST_SMOKE_FLAG] === '1';
const m05QuoteMatrixEnabled = process.env.ECHOO_LIVE_M05_QUOTE_MATRIX === '1';

/** Where the composition surface lives. Overridable, because a provider may move its own page. */
const composeUrl = process.env.ECHOO_LIVE_COMPOSE_URL ?? 'https://labs.google/fx/tools/flow';

/**
 * The debug port the operator's Chrome is listening on.
 *
 * Read here rather than defaulted, for the same reason `createRuntime` refuses without it: Echoo
 * does not guess where a browser might be, and it never starts one.
 */
function operatorDebugPort(): number {
  const configured = Number(process.env.ECHOO_CHROME_DEBUG_PORT);
  if (!isUsableDebugPort(configured)) {
    throw new Error(
      'ECHOO_CHROME_DEBUG_PORT must name the port your own Chrome is listening on. ' +
        'Start Chrome with --remote-debugging-port=<port> and sign in to Google there first.',
    );
  }
  return configured;
}

/**
 * The operator's own Echoo Studio state root — the database the Studio uses.
 *
 * Required rather than defaulted, so neither of these can be pointed at a real database by
 * accident, and so a run that forgets it fails loudly instead of quietly operating on a temporary
 * one whose promotion would then evaporate.
 */
function operatorStore(): { store: SqliteStore; assetRoot: string; stateRoot: string } {
  const stateRoot = process.env.ECHOO_STATE_ROOT;
  if (!stateRoot) {
    throw new Error('ECHOO_STATE_ROOT must name the Echoo Studio state root for a live run');
  }
  return {
    store: new SqliteStore(path.join(path.resolve(stateRoot), 'echoo-studio.sqlite')),
    assetRoot: path.join(path.resolve(stateRoot), 'm01-assets'),
    stateRoot: path.resolve(stateRoot),
  };
}

/* ------------------------------------------------------------------------------------------------
 * Layer 1 — readiness. Non-consequential by construction.
 * ---------------------------------------------------------------------------------------------- */

test.describe('live Google Flow readiness', () => {
  test.skip(!readinessEnabled, 'set ECHOO_LIVE_READINESS=1 to run against the real provider');
  test.setTimeout(5 * 60 * 1000);

  /**
   * How a bootstrap hypothesis earns promotion (M04A clarification 4), now against the operator's
   * own signed-in Chrome.
   *
   * The candidate in `google-flow-surface.ts` was authored from a description, not from an
   * observation, so M03E's promotion rule refuses it. This pass opens one tab on the real surface,
   * runs the **real** ladder against it, and records what was selected. `judgeRegressionRun` derives
   * the verdicts; nothing here asserts its own success, which is what keeps a future repair process
   * able only to propose.
   *
   * The negative control is the half that matters. It runs the same ladder against an expectation
   * describing a control this adapter must never act on, and passes only by **refusing outright**. A
   * locator loose enough to match anything passes every positive control ever written, and it is
   * exactly the locator most likely to click the wrong thing on a page that spends money.
   *
   * ## What the first real run taught, and what this assertion now says
   *
   * The M04A version asserted `outcome.kind === 'unresolved'`. That was an assumption about *how*
   * the pass would end, not about what it must not do — and the first real run ended
   * `surface_changed` instead, because the browser Echoo had launched was shown a login wall rather
   * than the composition surface. The system behaved correctly and the test called it a failure.
   *
   * Three outcomes are honest here and this pass now distinguishes them by hand, records which one
   * happened, and promotes only from the one that carries evidence:
   *
   *   `unresolved`        the surface was recognised, the ladder ran, and this pass then refused on
   *                       purpose so nothing downstream could execute. **The only shape that can
   *                       promote**, and only when both controls also pass.
   *   `surface_changed`   the composition surface was not recognised. No evidence was gathered, so
   *                       nothing is recorded and nothing is promoted.
   *   `sign_in_required`  the attached Chrome is not signed in to Google. A precondition the
   *                       operator meets in their own browser, not something to wait through.
   *
   * The promotion rule itself is untouched. What changed is a test that assumed one failure shape.
   */
  test('observes the real surface and promotes only on both controls', async () => {
    const { store, stateRoot } = operatorStore();
    try {
      const version = nextGoogleFlowCandidateVersion(store);
      seedGoogleFlowLocatorCandidate(store, version);
      const candidateRungs = store.locatorCandidateRungs(
        LIVE_PROVIDER,
        LIVE_SURFACE,
        LIVE_TARGET_SUBMIT,
        version,
      );
      expect(candidateRungs.length, 'the candidate must have rungs to try').toBeGreaterThan(0);

      let ladderRan = false;
      let selectedByIntended: string | null = null;
      let selectedByWrong: string | null = null;

      const session = new AttachedChromeSession(
        composeUrl,
        operatorDebugPort(),
        new SurfaceEvidenceStore(stateRoot),
        {
          ...ownedChromeOptions(stateRoot, operatorDebugPort()),
          captureSettingsEvidence: process.env.ECHOO_LIVE_CAPTURE_SETTINGS === '1',
          armComposerEvidence: process.env.ECHOO_LIVE_ARM_COMPOSER === '1',
        },
      );
      const outcome = await session.runGeneration({
        prompt: '',
        // Readiness deliberately exercises the provider-library scan, independent of the operator's per-generation System Settings policy.
        shouldScanProviderLibrary: () => true,
        onSurfaceReady: async (providerAssets) => {
          if (providerAssets) store.upsertProviderAssetInventory(providerAssets);
        },
        beforeConsequentialAction: async () => {
          throw new Error('the readiness pass must never reach the consequential boundary');
        },
        onConsequentialActionStarting: async () => {
          throw new Error('the readiness pass must never reach the side-effect boundary');
        },
        onProviderLifecycle: async (transition) => {
          if (transition.state !== 'submitted') return;
          throw new Error('the readiness pass must never submit');
        },
        onReconciliationObservation: async () => undefined,
        resolveSubmit: async (probe: DomProbe) => {
          ladderRan = true;
          const intended = await resolveTarget(
            {
              provider: LIVE_PROVIDER,
              surface: LIVE_SURFACE,
              targetKey: LIVE_TARGET_SUBMIT,
              version,
              rungs: candidateRungs,
              expected: googleFlowExpectedSubmitForVersion(version),
            },
            probe,
            8,
          );
          selectedByIntended = intended.resolved ? intended.elementKey : null;

          const wrong = await resolveTarget(
            {
              provider: LIVE_PROVIDER,
              surface: LIVE_SURFACE,
              targetKey: LIVE_TARGET_SUBMIT,
              version,
              rungs: candidateRungs,
              expected: {
                ...googleFlowExpectedSubmitForVersion(version),
                role: 'link',
                accessibleName: 'Privacy',
                interactionType: 'read',
                nearbyLabels: [],
              },
            },
            probe,
            8,
          );
          selectedByWrong = wrong.resolved ? wrong.elementKey : null;

          return {
            resolved: false,
            rung: 'exact',
            reason: 'LOCATOR_NO_CANDIDATES',
            bestConfidence: 0,
            version,
          };
        },
      });

      // Recorded before anything is judged, so the run reports what actually happened even when it
      // happened to be a shape nobody promoted from.
      process.stdout.write(`\n[echoo] readiness outcome: ${outcome.kind}\n`);
      process.stdout.write(
        `[echoo] readiness controls intended=${String(selectedByIntended !== null)} wrong=${String(selectedByWrong !== null)} version=${String(version)} exact=${candidateRungs[0]?.value ?? 'missing'}\n`,
      );

      // Whatever else it did, it must not have submitted. That is the invariant; the rest is
      // evidence gathering. The two callbacks above throw, so reaching either would have failed the
      // run outright — this states the same thing about the returned value.
      expect(['unresolved', 'surface_changed', 'sign_in_required']).toContain(outcome.kind);
      expect(outcome.kind, 'a readiness pass must never produce a result').not.toBe('result');

      if (outcome.kind === 'sign_in_required') {
        throw new Error(
          'The attached Chrome is not signed in to Google. Sign in there, in your own browser, ' +
            'and run this again. Echoo never signs in for you.',
        );
      }
      if (!ladderRan || outcome.kind === 'surface_changed') {
        throw new Error(
          'The composition surface was not recognised, so no promotion evidence exists. The ' +
            'adapter reported this honestly rather than guessing; update the surface descriptors ' +
            'in google-flow-surface.ts to match what the page now looks like, then run this again.',
        );
      }

      // Observations, never verdicts. The store decides whether each control passed.
      store.recordLocatorRegression({
        provider: LIVE_PROVIDER,
        surface: LIVE_SURFACE,
        targetKey: LIVE_TARGET_SUBMIT,
        candidateVersion: version,
        fixtureKey: 'live_compose_observed',
        controlKind: 'positive',
        intendedElementKey: selectedByIntended ?? 'nothing_was_selected',
        selectedElementKey: selectedByIntended,
      });
      store.recordLocatorRegression({
        provider: LIVE_PROVIDER,
        surface: LIVE_SURFACE,
        targetKey: LIVE_TARGET_SUBMIT,
        candidateVersion: version,
        fixtureKey: 'live_compose_wrong_target',
        controlKind: 'negative',
        intendedElementKey: selectedByIntended ?? 'nothing_was_selected',
        selectedElementKey: selectedByWrong,
      });

      // Throws unless both controls passed. A candidate that could not identify the control, or one
      // loose enough to also match the wrong expectation, stays a candidate — and the live worker
      // then refuses to act, which is the right answer for a surface nobody could verify.
      store.promoteLocator({
        provider: LIVE_PROVIDER,
        surface: LIVE_SURFACE,
        targetKey: LIVE_TARGET_SUBMIT,
        version,
        correlationId: 'corr_live_readiness',
      });
      expect(store.hasPromotedLocator(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT)).toBe(true);
    } finally {
      store.close();
    }
  });
});

/* ------------------------------------------------------------------------------------------------
 * Layer 2 — the one billable smoke.
 * ---------------------------------------------------------------------------------------------- */

test.describe('live Google Flow billable smoke', () => {
  test.skip(
    !billableEnabled,
    'set ECHOO_LIVE_BILLABLE=1 to run ONE real generation that spends real credit',
  );
  test.setTimeout(30 * 60 * 1000);

  /**
   * Exactly one generation, through the whole chain, with nothing skipped.
   *
   * Every step is the production one: the same preflight gate, the same approval binding, the same
   * spent presence proof, the same durable reservation, the same worker, the same session. There is
   * deliberately no "smoke mode" that bypasses anything — a bypass would make this prove that the
   * bypass works rather than that the system does.
   *
   * **What the operator does first**, by hand:
   *
   *   1. start their own Chrome with remote debugging on the configured port and sign in to Google
   *      there, through the ordinary flow;
   *   2. run the readiness pass above, so a verified locator exists;
   *   3. run preflight on the script until it reads `ready`;
   *   4. prepare and approve the exact M05 intent, then create the live job in Studio;
   *   5. pass that durable job id as `ECHOO_LIVE_JOB_ID`.
   *
   * Only then does this spec have anything to run. It refuses rather than manufacturing any of it:
   * an approval this test could create for itself would be an approval no person made, and a
   * presence proof it could mint would be evidence of nobody's presence.
   */
  test('runs exactly one explicitly named approved job and acquires all owned outputs', async () => {
    const { store, assetRoot, stateRoot } = operatorStore();
    try {
      expect(
        store.hasPromotedLocator(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT),
        'run the readiness pass first: a live generation needs a verified locator',
      ).toBe(true);

      const jobId = process.env.ECHOO_LIVE_JOB_ID;
      expect(jobId, 'set ECHOO_LIVE_JOB_ID to the exact queued job created in Studio').toBeTruthy();
      if (!jobId) return;
      const job = store.getJob(jobId);
      expect(job, 'the explicitly named live job must exist').toBeDefined();
      if (!job) return;
      expect(job).toMatchObject({
        executionClass: LIVE_GOOGLE_FLOW,
        origin: 'studio',
        state: 'queued',
      });
      const authorization = store.getLiveJobAuthorization(job.id);
      expect(
        authorization,
        'the live job must carry its immutable approval binding',
      ).not.toBeNull();
      if (!authorization) return;
      const approval = store.getApprovalRequest(authorization.approvalRequestId);
      expect(approval?.state).toBe('approved');
      if (!approval) return;
      expect(
        store.getConsumedApprovalPresenceProof(approval.id),
        'the approval must have spent a human-presence proof',
      ).not.toBeNull();
      const intent = store.getGenerationIntent(job.id);
      expect(intent, 'the job must carry one immutable GenerationIntent').not.toBeNull();
      if (!intent) return;

      const worker = new LiveGoogleFlowWorker(
        store,
        new ManagedAssetStore(assetRoot),
        new AttachedChromeSession(
          composeUrl,
          operatorDebugPort(),
          new SurfaceEvidenceStore(stateRoot),
          {
            ...ownedChromeOptions(stateRoot, operatorDebugPort()),
            captureSettingsEvidence: process.env.ECHOO_LIVE_CAPTURE_SETTINGS === '1',
            armComposerEvidence: process.env.ECHOO_LIVE_ARM_COMPOSER === '1',
          },
        ),
        {
          owner: 'live-billable-smoke',
          cdpBroker: ownedChromeOptions(stateRoot, operatorDebugPort())
            .cdpBroker as CdpConnectionBroker,
        },
      );
      expect(await worker.processOne(), 'the live worker must claim the job it was given').toBe(
        true,
      );

      const finished = store.getJob(job.id);
      process.stdout.write(`\n[echoo] live job ${job.id} finished as ${String(finished?.state)}\n`);
      // Reported rather than asserted as success only. A generation that ended `uncertain` is a
      // correct outcome of this system meeting an ambiguous provider, and forcing the assertion to
      // `succeeded` would make an honest `uncertain` look like a bug.
      expect(['succeeded', 'uncertain', 'manual_review', 'waiting_for_user']).toContain(
        finished?.state,
      );

      // Exactly one generation was reserved, whatever the outcome. This is the assertion that
      // matters most in a run that spends money.
      expect(store.getLiveGenerationReservation(job.id)).not.toBeNull();

      if (finished?.state === 'succeeded') {
        const key = deriveIdempotencyKey({ jobId: job.id, scope: 'node_artifact' });
        expect(store.getLedgerRequest(key)?.state).toBe(REQUEST_SUCCEEDED);
        expect(store.requestLedgerForTesting(job.id)[0]?.resultRef).toMatch(
          /^provider_execution_[0-9a-f]{32}$/u,
        );
        const execution = store.getProviderExecution(job.id);
        expect(execution).toMatchObject({
          requestedSettings: intent.settings,
          appliedSettings: intent.settings,
          authorizedCreditBudget: intent.authorizedCreditBudget,
          actualChargedCredits: null,
          state: 'completed',
        });
        const results = store.listProviderResults(job.id);
        expect(results).toHaveLength(intent.settings.batchCount);
        expect(results.map((result) => result.outputIndex)).toEqual(
          Array.from({ length: intent.settings.batchCount }, (_, index) => index + 1),
        );
        expect(results.every((result) => result.assetId !== null)).toBe(true);
        const assets = store.listAssets(job.projectId, 10).filter((a) => a.jobId === job.id);
        expect(assets).toHaveLength(intent.settings.batchCount);
        process.stdout.write(
          `\n[echoo] quoted credits ${String(execution?.quotedCredits)}; actual provider charge unknown\n`,
        );
      }
    } finally {
      store.close();
    }
  });
});

/* ------------------------------------------------------------------------------------------------
 * M05 read-only quote matrix. It applies and verifies settings, reads the provider quote, then
 * deliberately stops at `beforeConsequentialAction`. No Create callback is reachable.
 * ---------------------------------------------------------------------------------------------- */

test.describe('live Google Flow M05 quote matrix', () => {
  test.skip(
    !m05QuoteMatrixEnabled,
    'set ECHOO_LIVE_M05_QUOTE_MATRIX=1 to observe exact settings and quotes without Create',
  );
  test.setTimeout(20 * 60 * 1000);

  test('observes every one-axis settings cell and never submits', async () => {
    const configuredStateRoot = process.env.ECHOO_STATE_ROOT;
    if (!configuredStateRoot) {
      throw new Error('ECHOO_STATE_ROOT must name the Echoo Studio state root for a live run');
    }
    const stateRoot = path.resolve(configuredStateRoot);
    const base: GenerationSettings = {
      mediaType: 'video',
      model: 'Omni 1.2 Flash',
      aspectRatio: '9:16',
      resolution: '360p',
      duration: '8s',
      batchCount: 1,
    };
    const cells: Array<{ id: string; settings: GenerationSettings }> = [
      { id: 'baseline_x1_360p_9x16', settings: base },
      { id: 'batch_x2', settings: { ...base, batchCount: 2 } },
      { id: 'resolution_720p', settings: { ...base, resolution: '720p' } },
      { id: 'aspect_16x9', settings: { ...base, aspectRatio: '16:9' } },
    ];
    const session = new AttachedChromeSession(
      composeUrl,
      operatorDebugPort(),
      new SurfaceEvidenceStore(stateRoot),
      ownedChromeOptions(stateRoot, operatorDebugPort()),
    );
    const results = await session.observeSettingsQuotesReadOnly(cells);
    process.stdout.write(`\n[echoo] M05 quote matrix ${JSON.stringify(results)}\n`);
    expect(session.attachments).toBe(1);
    expect(results.every((result) => result.applied)).toBe(true);
    expect(results.every((result) => Number.isSafeInteger(result.quotedCredits))).toBe(true);
  });
});

/* ------------------------------------------------------------------------------------------------
 * Layer 3 — M04M's exact zero-credit provider diagnostic.
 *
 * This flag does not widen the product slice. Image mode exists only inside this test harness, and
 * each configuration has a write-once diagnostic request journal. The harness promotes only the
 * observed submit version through D-079, drives only source-owned labels, and clicks only after the
 * current provider quote and current readiness both pass their final re-read.
 * ---------------------------------------------------------------------------------------------- */

test.describe('live Google Flow M04M zero-cost smoke', () => {
  test.skip(
    !zeroCostSmokeEnabled,
    `set ${GOOGLE_FLOW_ZERO_COST_SMOKE_FLAG}=1 to run the exact M04M zero-credit smoke`,
  );
  test.setTimeout(60 * 60 * 1000);

  test('promotes the observed submit and drives only current zero-credit configurations', async () => {
    const { store, stateRoot } = operatorStore();
    try {
      const session = new AttachedChromeSession(
        composeUrl,
        operatorDebugPort(),
        new SurfaceEvidenceStore(stateRoot),
        ownedChromeOptions(stateRoot, operatorDebugPort()),
      );
      const submitIconObservation = await session.observeSubmitIconReadOnly();
      expect(submitIconObservation).toMatchObject({
        arrowForwardCandidateCount: 1,
        exactPrefilterCandidateCount: 1,
        exactDescendantText: 'arrow_forward',
        unique: true,
      });
      expect(submitIconObservation.candidateCount).toBeGreaterThan(0);
      const alreadyPromoted = store.locatorPlanFor(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT);
      const promotion =
        alreadyPromoted && alreadyPromoted.version >= 20
          ? { version: alreadyPromoted.version, promoted: true, reused: true }
          : await promoteObservedGoogleFlowIconSubmit(store);
      const plan = store.locatorPlanFor(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT);
      expect(
        plan,
        'the production D-079 promotion must produce a trusted submit plan',
      ).not.toBeNull();
      if (!plan) return;
      process.stdout.write(
        `\n[echoo] M04M submit icon observation ${JSON.stringify(submitIconObservation)}\n` +
          `[echoo] M04M submit promotion ${JSON.stringify(promotion)}\n`,
      );
      if (process.env.ECHOO_M04M_OBSERVE_ONLY === '1') return;
      const selectedIds = new Set(
        (process.env.ECHOO_M04M_CONFIGURATION_IDS ?? '')
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
      );
      const configurations =
        selectedIds.size === 0
          ? GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS
          : GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS.filter((configuration) =>
              selectedIds.has(configuration.id),
            );
      expect(configurations).toHaveLength(selectedIds.size || 3);
      const smoke = await session.runZeroCostSmoke({
        stateRoot,
        configurations,
        resolveSubmit: (probe) =>
          resolveTarget(
            {
              provider: LIVE_PROVIDER,
              surface: LIVE_SURFACE,
              targetKey: LIVE_TARGET_SUBMIT,
              version: plan.version,
              rungs: plan.rungs,
              expected: googleFlowExpectedSubmitForVersion(plan.version),
            },
            probe,
            8,
          ),
      });
      process.stdout.write(
        `\n[echoo] M04M account settings ${JSON.stringify(smoke.accountSettings)}\n` +
          `[echoo] M04M smoke results ${JSON.stringify(smoke.results)}\n`,
      );
      expect(promotion.promoted).toBe(true);
      expect(smoke.results.length).toBeGreaterThan(0);
      expect(
        smoke.results.every((result) => result.providerCredits !== null || !result.clicked),
      ).toBe(true);
      expect(
        smoke.results.every(
          (result) => !result.clicked || result.submitAriaDisabledBeforeClick === 'false',
        ),
      ).toBe(true);
      expect(smoke.results).toHaveLength(configurations.length);
    } finally {
      store.close();
    }
  });
});
