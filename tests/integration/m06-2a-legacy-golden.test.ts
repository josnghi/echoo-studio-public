import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import {
  ADAPTER_DEFINITE_FAILURE,
  ADAPTER_DEFINITE_SUCCESS,
  LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS,
  LIVE_PROVIDER,
  LIVE_SURFACE,
  LIVE_TARGET_SUBMIT,
  canonicalStudioRetrySnapshot,
  newClientRequestId,
  type CandidateObservation,
  type GenerationIntent,
  type ProviderCapabilityView,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { LiveGoogleFlowWorker } from '../../apps/browser-worker/src/live-worker';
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
import { injectedChromeBroker } from '../helpers/live-ownership';
import { FakeClock, RecordingPresenceChannel } from '../helpers/runtime';

/**
 * M06-2a legacy goldens: what an implicit scene reads, writes and retries, **before and after**.
 *
 * Each fixture under `tests/fixtures/m06-2a/` was written by running this very file against the
 * baseline `f19f601` (before M06-2a) with `ECHOO_M06_2A_GOLDEN_WRITE=1`, from a clean extract of that
 * commit. This file therefore uses only APIs that existed at the baseline, and run normally it
 * compares today's output with the baseline's, byte for byte after id normalization.
 *
 * Normalization replaces each generated `prefix_<32 hex>` identifier with `prefix_<n>` in order of
 * first appearance, so two runs that did the same things in the same order compare equal, and a run
 * that wrote one more row, one different column or one value in another order does not.
 */

const GOLDEN_DIRECTORY = path.resolve('tests', 'fixtures', 'm06-2a');
const WRITE = process.env.ECHOO_M06_2A_GOLDEN_WRITE === '1';

/** Columns and tables M06-2a adds. A baseline database has none of them; today's are excluded. */
const M06_2A_TABLES = new Set([
  'studio_shots',
  'studio_shot_frames',
  'studio_shot_generation_drafts',
]);
const M06_2A_COLUMNS = new Set(['shot_id', 'shot_content_revision']);
/** Additive editor tables have no counterpart in the pre-034 golden. Keep every old table/column. */
const M07_TABLES = new Set([
  'studio_edit_workspace_kinds',
  'studio_edit_workspaces',
  'studio_edit_project_workspaces',
  'studio_edit_owner_kinds',
  'studio_edit_owners',
  'studio_edit_content_owners',
  'studio_editor_sources',
  'studio_editor_generated_sources',
  'studio_imported_assets',
  'studio_editor_imported_sources',
  'studio_import_content_bindings',
  'studio_import_receipts',
  'studio_take_choices',
  'studio_media_probes',
  'studio_segments',
  'studio_segment_revisions',
  'studio_assemblies',
  'studio_timelines',
  'studio_timeline_revisions',
  'studio_timeline_revision_sources',
  'studio_assembly_revision_origins',
  'studio_edit_receipts',
  'studio_edit_history',
  'studio_edit_proposals',
  'studio_proposal_reviews',
  'studio_proposal_applications',
  // C1: additive 038 tables have no pre-034 counterpart; keep every historical table/column.
  'studio_render_specs',
  'studio_render_spec_sources',
  'studio_transition_verifications',
  'studio_render_jobs',
  'studio_render_attempts',
  'studio_render_leases',
  'studio_render_events',
  'studio_derived_assets',
  'studio_derived_asset_sources',
  'studio_render_exports',
  // Additive 039 Film tables have no pre-034 counterpart.
  'studio_film_revision_refs',
  'studio_film_render_spec_parts',
  // Additive 040 QC tables have no pre-034 counterpart.
  'studio_qc_analysis_identities',
  'studio_qc_analysis_attempts',
  'studio_qc_pass0_reports',
  'studio_qc_signal_findings',
  'studio_qc_feedback_envelopes',
  // Exact seven empty additive 041 keys observed in the unmodified golden comparison.
  'studio_workflow_runs',
  'studio_workflow_items',
  'studio_workflow_steps',
  'studio_workflow_attempts',
  'studio_workflow_leases',
  'studio_workflow_checkpoints',
  'studio_workflow_outputs',
  // Observed pre-exclusion diff: exactly one empty additive 042 table.
  'studio_director_sources',
  'studio_segment_intelligence_evaluations',
  'studio_director_repair_briefs',
  // Later additive feature tables are outside the historical v1 write projection.
  'generation_preparations',
  'studio_ai_qc_decisions',
  'production_briefs',
  'production_credit_evidence',
  'production_cut_results',
  'production_decisions',
  'production_events',
  'production_items',
  'production_job_approvals',
  'production_jobs',
  'production_prompt_batches',
  'production_qc_results',
  'production_repair_proposals',
  'production_run_leases',
  'production_runs',
]);
/** The migration ledger names the migrations, so it differs by construction and is not compared. */
const LEDGER_TABLES = new Set(['schema_migrations', 'schema_reconciliations']);

function normalizer() {
  const seen = new Map<string, string>();
  const counters = new Map<string, number>();
  const pattern = /\b([a-z][a-z0-9]*(?:_[a-z][a-z0-9]*)*)_([0-9a-f]{32})\b/gu;
  // Every store write here runs on the fake clock. The managed asset store does not: a character's
  // canonical image is stamped with the real time. Only timestamps within a day of the real clock
  // are replaced, so fake-clock times and fixed literals still compare exactly.
  const timestamp = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/gu;
  const now = Date.now();
  return (value: unknown): unknown =>
    JSON.parse(
      JSON.stringify(value)
        .replace(timestamp, (iso: string) =>
          Math.abs(Date.parse(iso) - now) < 24 * 60 * 60 * 1000 ? '<wall clock>' : iso,
        )
        .replace(pattern, (whole: string, prefix: string) => {
          const known = seen.get(whole);
          if (known) return known;
          const next = (counters.get(prefix) ?? 0) + 1;
          counters.set(prefix, next);
          const replacement = `${prefix}_<${String(next)}>`;
          seen.set(whole, replacement);
          return replacement;
        }),
    ) as unknown;
}

function golden(name: string, value: unknown): void {
  const file = path.join(GOLDEN_DIRECTORY, `${name}.json`);
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (WRITE) {
    mkdirSync(GOLDEN_DIRECTORY, { recursive: true });
    writeFileSync(file, text, 'utf8');
    return;
  }
  // Re-serialized rather than compared as raw bytes: the repository formatter may lay the fixture's
  // whitespace out differently, but parsing preserves every key, its order and every value, so the
  // comparison is still exact on content.
  const recorded = `${JSON.stringify(JSON.parse(readFileSync(file, 'utf8')), null, 2)}\n`;
  expect(text, `${name} differs from the baseline golden`).toBe(recorded);
}

const FLOW_CAPABILITY: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    {
      mediaType: 'image',
      aspectRatios: ['9:16', '16:9', '1:1'],
      durations: [],
      resolutions: [],
      models: ['Nano Banana 2'],
      batchCounts: [1, 2, 3, 4],
      spendsMoney: false,
      referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
      referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 10 }],
      allowsMixedReferenceMedia: false,
    },
    {
      mediaType: 'video',
      aspectRatios: ['9:16'],
      durations: ['8s'],
      resolutions: ['720p'],
      models: ['Veo 3.1 - Lite'],
      batchCounts: [1],
      spendsMoney: true,
      referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
      referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 3 }],
      allowsMixedReferenceMedia: false,
    },
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};

const submitObservation = (elementKey: string): CandidateObservation => ({
  elementKey,
  role: GOOGLE_FLOW_EXPECTED_SUBMIT.role,
  accessibleName: GOOGLE_FLOW_EXPECTED_SUBMIT.accessibleName,
  stableAttributes: { 'aria-disabled': 'false' },
  nearbyLabels: GOOGLE_FLOW_EXPECTED_SUBMIT.nearbyLabels,
  ancestorSignature: GOOGLE_FLOW_EXPECTED_SUBMIT.ancestorSignature,
  interactionType: GOOGLE_FLOW_EXPECTED_SUBMIT.interactionType,
});
const probe: DomProbe = {
  probeExact: async () => [submitObservation('flow_submit')],
  probeDescriptor: async () => [submitObservation('flow_submit')],
};

/** A scripted session: `complete` returns one image per id; `fail` stops before anything is sent. */
function session(mode: 'complete' | 'fail', providerResultIds: string[] = []) {
  const counted: CountingLiveProviderSession & { submissions: number } = {
    launches: 0,
    submissions: 0,
    async runGeneration(input) {
      this.launches += 1;
      input.shouldScanProviderLibrary?.();
      await input.onSurfaceReady([]);
      if (mode === 'fail') throw new Error('local session failed before submission');
      const evidence = await input.resolveSubmit(probe);
      if (!evidence.resolved)
        return { kind: 'unresolved', outcome: ADAPTER_DEFINITE_FAILURE, evidence };
      await input.beforeConsequentialAction({
        appliedSettings: input.settings!,
        appliedReferences: [],
        quotedCredits: 0,
      });
      await input.resolveSubmit(probe);
      await input.onConsequentialActionStarting();
      counted.submissions += 1;
      await input.onCreateAttemptMeasured?.({
        finalBaselineAt: '2026-09-18T14:00:00.000Z',
        createAttemptAt: '2026-09-18T14:00:00.125Z',
        toctouGapMilliseconds: 125,
        reconciliationReads: 1,
        reconciliationAbsorbed: 0,
      });
      await input.onProviderLifecycle({ state: 'submitted', elapsedMilliseconds: 10 });
      await input.onReconciliationObservation();
      await input.onProviderLifecycle({ state: 'processing', elapsedMilliseconds: 20 });
      await input.onProviderLifecycle({ state: 'completed', elapsedMilliseconds: 30 });
      const outcome: LiveGenerationOutcome = {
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
          bytes: Uint8Array.from([
            0xff,
            0xd8,
            0xff,
            0xe0,
            ...createHash('sha256').update(providerResultId).digest().subarray(0, 4),
          ]),
          mimeType: 'image/jpeg' as const,
          canonicalMediaUrl: `https://provider.invalid/media/${providerResultId}`,
        })),
        diagnosticKey: 'flow.compose.result:outcome=completed',
        accepted: true,
      };
      return outcome;
    },
  };
  return counted;
}

describe('M06-2a legacy goldens (an implicit scene before and after shots)', () => {
  it('migration boundary: excludes the two additive I5 tables from the historical golden projection', () => {
    expect(M07_TABLES.has('studio_segment_intelligence_evaluations')).toBe(true);
    expect(M07_TABLES.has('studio_director_repair_briefs')).toBe(true);
    // Existing generation and audit facts must still participate in exact golden comparison.
    for (const table of ['jobs', 'runs', 'assets', 'audit_events'])
      expect(M07_TABLES.has(table)).toBe(false);
  });
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function harness() {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-2a-golden-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const databasePath = path.join(root, 'echoo.sqlite');
    const clock = new FakeClock();
    const store = new SqliteStore(databasePath, clock);
    cleanups.push(() => store.close());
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
      databasePath,
      clock,
      store,
      presence,
      assets,
      application: new EchooApplication(store, assets, runtimeTruth),
      decisions: new HumanDecisionApplication(store, clock, presence),
      live: new LiveExecutionApplication(store, runtimeTruth),
    };
  }
  type Harness = ReturnType<typeof harness>;

  function promoteSubmitLocator(store: SqliteStore): void {
    const version = nextGoogleFlowCandidateVersion(store);
    seedGoogleFlowLocatorCandidate(store, version);
    for (const [fixtureKey, controlKind, selected] of [
      ['observed_compose', 'positive', 'flow_submit'],
      ['observed_ambiguous', 'negative', null],
    ] as const)
      store.recordLocatorRegression({
        provider: LIVE_PROVIDER,
        surface: LIVE_SURFACE,
        targetKey: LIVE_TARGET_SUBMIT,
        candidateVersion: version,
        fixtureKey,
        controlKind,
        intendedElementKey: 'flow_submit',
        selectedElementKey: selected,
      });
    store.promoteLocator({
      provider: LIVE_PROVIDER,
      surface: LIVE_SURFACE,
      targetKey: LIVE_TARGET_SUBMIT,
      version,
      correlationId: 'corr_promote_golden',
    });
  }

  async function runNext(h: Harness, mode: 'complete' | 'fail', ids: string[] = []) {
    const scripted = session(mode, ids);
    const worker = new LiveGoogleFlowWorker(h.store, h.assets, scripted, {
      cdpBroker: injectedChromeBroker(h.store),
      owner: 'live-worker',
      leaseMilliseconds: LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS * 4,
      providerCapability: FLOW_CAPABILITY,
    });
    expect(await worker.processOne()).toBe(true);
    return scripted;
  }

  /** A Studio workspace, a character, and a content item with two Studio-built scenes. */
  async function legacyContent(h: Harness) {
    const workspace = await h.application.studioWorkspacesCreate({
      name: 'Golden KOC',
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
      contentDate: '2026-10-14',
      title: 'Golden content',
      format: { kind: 'image', aspect: '9:16', duration: null, resolution: null },
    });
    const empty = h.store.getKocScript(content.scriptId);
    if (!empty) throw new Error('content script missing');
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
    await h.application.studioSceneCharactersSet({
      contentId: content.id,
      scenes: [{ sceneOrder: 1, characterIds: [character.id] }],
    });
    const report = await h.application.preflightRun(content.scriptId);
    return { workspace, character, content, report };
  }
  type Legacy = Awaited<ReturnType<typeof legacyContent>>;

  const imageIntent = (prompt: string, batchCount: 1 | 2 = 1): GenerationIntent => ({
    prompt,
    settings: { mediaType: 'image', model: 'Nano Banana 2', aspectRatio: '9:16', batchCount },
    references: [],
    outputDelivery: 'provider_original',
    authorizedCreditBudget: 40,
  });

  async function enqueue(
    h: Harness,
    seed: Legacy,
    intent: GenerationIntent,
    kind: 'storyboard' | 'content_result',
  ) {
    const script = h.store.getKocScript(seed.content.scriptId);
    if (!script) throw new Error('content script missing');
    const request = await h.application.approvalsPrepare({
      scriptId: script.id,
      kind: 'live_google_flow',
      summary: {
        scriptRevision: script.revision,
        profileRevision: seed.report.profileRevision,
        sceneCount: script.scenes.length,
        referenceCount: 0,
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
    const approval = await h.decisions.approvalsDecide({
      requestId: request.id,
      expectedRevision: request.revision,
      decision: 'approve',
      note: '',
      presence: { proofId: challenge.proofId, code: h.presence.codeFor(challenge.proofId) },
    });
    const studioTarget = {
      kind,
      projectId: seed.workspace.projectId,
      contentId: seed.content.id,
      sceneOrder: 1,
    };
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
    return { job, approval, studioTarget };
  }

  /** Every row of every table, in insertion order, without what M06-2a adds. */
  function databaseRows(databasePath: string): Record<string, unknown[]> {
    const db = new DatabaseSync(databasePath);
    try {
      const tables = (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all() as Array<{ name: string }>
      )
        .map((row) => row.name)
        .filter(
          (name) => !M06_2A_TABLES.has(name) && !M07_TABLES.has(name) && !LEDGER_TABLES.has(name),
        );
      return Object.fromEntries(
        tables.map((table) => {
          const columns = (
            db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>
          )
            .map((column) => column.name)
            .filter((name) => !M06_2A_COLUMNS.has(name));
          return [
            table,
            db
              .prepare(
                `SELECT ${columns.map((column) => `"${column}"`).join(', ')} FROM "${table}" ORDER BY rowid`,
              )
              .all(),
          ];
        }),
      );
    } finally {
      db.close();
    }
  }

  it('a scene without shot rows reads exactly as before', async () => {
    const h = harness();
    promoteSubmitLocator(h.store);
    const seed = await legacyContent(h);
    await h.application.studioGenerationDraftSave({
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
        budget: 40,
        promptOverride: null,
        pickedReferenceKeys: [],
        detachedKeys: [],
      },
    });
    await enqueue(h, seed, imageIntent('Khung hình cảnh một'), 'storyboard');
    await runNext(h, 'complete', ['fe_id_00000901-7777-4777-8777-888888888888']);
    h.clock.advance(1_000);
    await enqueue(h, seed, imageIntent('Kết quả cảnh một', 2), 'content_result');
    await runNext(h, 'complete', [
      'fe_id_00000902-7777-4777-8777-888888888888',
      'fe_id_00000903-7777-4777-8777-888888888888',
    ]);
    const normalize = normalizer();
    golden(
      'legacy-content-view',
      normalize({
        content: await h.application.studioContentsGet(seed.content.id),
        list: await h.application.studioContentsList(seed.workspace.projectId),
        results: await h.application.studioContentResults(seed.content.id),
        draft: await h.application.studioGenerationDraftGet({
          contentId: seed.content.id,
          sceneOrder: 1,
          targetKind: 'storyboard',
        }),
      }),
    );
  });

  it('a v1 import writes the same rows before and after M06-2a', async () => {
    const h = harness();
    const seed = await legacyContent(h);
    const source = JSON.stringify({
      schema_version: 'echoo-script-v1',
      content: {
        title: 'Golden import',
        summary: 'Hai cảnh',
        media_type: 'video',
        default_aspect_ratio: '9:16',
        target_duration_sec: 16,
        mystery: true,
      },
      scenes: [
        {
          order: 1,
          title: 'Ra biển',
          duration_sec: 8,
          visual_description: 'Tiểu Hoa bước ra biển.',
          character_hints: ['Tiểu Hoa'],
          reference_requirements: [{ type: 'product', label: 'Túi cói', description: 'Sáng màu' }],
          dialogue: 'Chào',
          voice_over: 'Biển',
          on_screen_text: 'Vũng Tàu',
          camera: 'Wide',
          audio_notes: 'Sóng',
          storyboard_prompt: 'Seaside, vertical',
          generation_notes: 'Giữ mặt',
        },
        { order: 2, duration_sec: 30, visual_description: 'Hoàng hôn.', shots: [] },
      ],
    });
    const script = h.store.getKocScript(seed.content.scriptId)!;
    const replaced = await h.application.studioScriptImport({
      mode: 'commit',
      contentId: seed.content.id,
      sourceText: source,
      strategy: 'replace',
      expectedScriptRevision: script.revision,
      acceptedCharacterIdsBySceneOrder: { '1': [seed.character.id] },
    });
    const appended = await h.application.studioScriptImport({
      mode: 'commit',
      contentId: seed.content.id,
      sourceText: source,
      strategy: 'append',
      expectedScriptRevision: replaced.scriptRevision!,
      acceptedCharacterIdsBySceneOrder: {},
    });
    const normalize = normalizer();
    golden(
      'v1-import-rows',
      normalize({
        previews: [replaced.preview, appended.preview],
        rows: databaseRows(h.databasePath),
      }),
    );
  });

  it('retry of a job on a still-implicit scene is unchanged', async () => {
    const h = harness();
    promoteSubmitLocator(h.store);
    const seed = await legacyContent(h);
    const first = await enqueue(h, seed, imageIntent('Lần đầu'), 'content_result');
    const failed = await runNext(h, 'fail');
    expect(failed.submissions).toBe(0);
    const plan = await h.application.studioJobRetryPlan(first.job.id);
    if (!plan) throw new Error('plan missing');
    // The snapshot digest hashes ids, so it is checked here against the baseline formula itself —
    // the six lines, nothing appended — and only then replaced by a placeholder in the golden.
    const intent = h.store.getGenerationIntent(first.job.id)!;
    const script = h.store.getKocScript(seed.content.scriptId)!;
    const authorization = h.store.getLiveJobAuthorization(first.job.id)!;
    const profile = h.store.getKocProfile(script.profileId)!;
    const baselineSnapshot = [
      `job=${first.job.id}`,
      `intent=${intent.intentDigest}`,
      `script=${script.id}@${String(script.revision)}`,
      `profile=${script.profileId}@${String(profile.revision)}`,
      `references=${authorization.referenceFingerprint}`,
      `budget=${String(intent.authorizedCreditBudget)}`,
    ].join('\n');
    expect(
      canonicalStudioRetrySnapshot({
        jobId: first.job.id,
        intentDigest: intent.intentDigest,
        scriptId: script.id,
        scriptRevision: script.revision,
        profileId: script.profileId,
        profileRevision: profile.revision,
        referenceFingerprint: authorization.referenceFingerprint,
        authorizedCreditBudget: intent.authorizedCreditBudget,
      }),
    ).toBe(baselineSnapshot);
    expect(plan.snapshotDigest).toBe(
      createHash('sha256').update(baselineSnapshot, 'utf8').digest('hex'),
    );
    expect(plan.eligible).toBe(true);
    const normalize = normalizer();
    golden('legacy-retry-plan', normalize({ ...plan, snapshotDigest: '<baseline formula>' }));
  });

  it('the legacy clientRequestId digest is byte-identical', async () => {
    const h = harness();
    const seed = await legacyContent(h);
    const { job, approval, studioTarget } = await enqueue(
      h,
      seed,
      imageIntent('Một lần'),
      'storyboard',
    );
    const db = new DatabaseSync(h.databasePath);
    let stored: { request_digest: string; client_request_id: string };
    try {
      stored = db
        .prepare('SELECT request_digest, client_request_id FROM client_requests WHERE job_id = ?')
        .get(job.id) as { request_digest: string; client_request_id: string };
    } finally {
      db.close();
    }
    // The literal composition: the target serialized in its declared key order, with no shot.
    const proof = h.store.getConsumedApprovalPresenceProof(approval.id)!;
    const intentDigest = h.store.getGenerationIntent(job.id)!.intentDigest;
    expect(stored.request_digest).toBe(
      [
        'creq:v2',
        seed.workspace.projectId,
        seed.content.scriptId,
        approval.id,
        proof.id,
        intentDigest,
        JSON.stringify({
          kind: 'storyboard',
          projectId: seed.workspace.projectId,
          contentId: seed.content.id,
          sceneOrder: 1,
        }),
        'null',
      ].join('|'),
    );
    expect(JSON.stringify(studioTarget)).toContain('"sceneOrder":1}');
    const normalize = normalizer();
    golden('legacy-client-request-digest', normalize({ requestDigest: stored.request_digest }));
  });
});
