import { temporaryStudio } from '../helpers/studio';
import { LoopbackServiceClient } from '../../packages/loopback-transport/src/service-client/index';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import { directorShotProposal } from '../../packages/application/src/director-shot-proposal-service';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { toShotIntentSnapshotRef } from '../../packages/domain/src/director-sidecar';
import {
  loopbackOperations,
  mutationOperations,
} from '../../packages/loopback-transport/src/contracts/index';
import { MCP_TOOL_SPECS } from '../../packages/mcp-contracts/src/index';
import { FLOW } from '../fixtures/m09c/materials';
import { FakeClock } from '../helpers/runtime';
const target = {
  providerId: 'google_flow',
  model: 'Omni 1.2 Flash',
  targetKind: 'shot_video' as const,
  aspectRatio: '9:16',
  generationDuration: '8s',
};
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});
async function harness() {
  const dir = mkdtempSync(path.join(tmpdir(), 'echoo-m09-i3-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = path.join(dir, 'state.sqlite');
  const store = new SqliteStore(databasePath, new FakeClock());
  cleanup.push(() => store.close());
  const app = new EchooApplication(store, new ManagedAssetStore(path.join(dir, 'assets')), {
    liveProviderSupported: false,
    billableActionsSupported: false,
    networkProvidersEnabled: false,
    billableActionsEnabled: false,
    providerCapabilities: [FLOW],
  });
  const project = await app.studioWorkspacesCreate({
    name: 'I3',
    description: '',
    providerLink: {
      providerId: 'google_flow',
      value: 'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
    },
  });
  const content = await app.studioWorkspaceContentsCreate({
    projectId: project.projectId,
    contentDate: '2026-11-04',
    title: 'I3',
    format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
  });
  const character = await app.studioCharactersCreate({
    projectId: project.projectId,
    name: 'Tiểu Hoa',
    invariantTraits: 'Black hair',
    mimeType: 'image/png',
    bytesBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
  });
  const ref = store.getKocReference(character.canonicalReferenceId)!;
  await app.kocReferencesUpdate({
    referenceId: ref.id,
    expectedRevision: ref.revision,
    profileId: ref.profileId,
    label: ref.label,
    kind: ref.kind,
    notes: 'PRIVATE_NOTE_I3',
    orchestratorVisibility: 'private',
  });
  const doc = JSON.parse(readFileSync('docs/ECHOO_SCRIPT_V2.template.json', 'utf8')) as {
    content: { target_duration_sec: number };
    scenes: Array<{
      director?: unknown;
      reference_requirements: unknown[];
      shots: Array<{ duration_sec: number }>;
    }>;
  };
  doc.scenes = doc.scenes.slice(0, 1);
  doc.scenes[0]!.shots = doc.scenes[0]!.shots.slice(0, 1);
  doc.scenes[0]!.shots[0]!.duration_sec = 7;
  doc.scenes[0]!.reference_requirements = [];
  doc.scenes[0]!.director = { intent_flags: ['location_flexible'] };
  doc.content.target_duration_sec = 7;
  await app.studioScriptImport({
    mode: 'commit',
    contentId: content.id,
    sourceText: JSON.stringify(doc),
    strategy: 'replace',
    expectedScriptRevision: store.getKocScript(content.scriptId)!.revision,
    acceptedCharacterIdsBySceneOrder: { '1': [character.id] },
  });
  const shot = store.listStudioShots(content.id, 1)[0]!;
  const db = new DatabaseSync(databasePath);
  cleanup.push(() => db.close());
  const snapshot = () =>
    Object.fromEntries(
      (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all() as Array<{ name: string }>
      ).map(({ name }) => [name, JSON.stringify(db.prepare('SELECT * FROM "' + name + '"').all())]),
    );
  return { app, store, project, content, shot, db, snapshot };
}
describe('WS-M09-I3 durable single-shot proposal', () => {
  it('reads one current shot without any product or audit write and leaks no private metadata', async () => {
    const h = await harness();
    const before = h.snapshot();
    const result = await h.app.studioDirectorShotProposal({
      contentId: h.content.id,
      shotId: h.shot.shotId,
      target,
    });
    expect(result.shotStatus).toBe('ready');
    expect(result.prompt.state).toBe('ready');
    expect(h.snapshot()).toEqual(before); // zero audit rows: capped reads use the store read port directly
    expect(JSON.stringify(result)).not.toMatch(
      /PRIVATE_NOTE_I3|localOnly|source_text|sidecar|assetPath/u,
    );
    expect(result.material?.requirements.length).toBeGreaterThan(0);
    expect(
      result.material?.items
        .filter((i) => i.paid)
        .every(
          (i) => i.approval === 'rule12_individual' && i.executionBoundary === 'm09b_plan_only',
        ),
    ).toBe(true);
    const noTarget = await h.app.studioDirectorShotProposal({
      contentId: h.content.id,
      shotId: h.shot.shotId,
    });
    expect(noTarget.prompt.state).toBe('no_target');
    expect(
      (
        await h.app.studioDirectorShotProposal({
          contentId: h.content.id,
          shotId: 'manual_unbound',
        })
      ).shotStatus,
    ).toBe('unbound');
    await expect(
      h.app.studioDirectorShotProposal({
        contentId: h.content.id,
        shotId: h.shot.shotId,
        extra: true,
      }),
    ).rejects.toMatchObject({ code: 'STUDIO_DIRECTOR_SHOT_PROPOSAL_INVALID' });
  });
  it('names each source, binding, shot and usability state and never offers a stale prompt', async () => {
    const h = await harness();
    const source = await h.app.directorSourceRead(h.content.id);
    const context = {
      source,
      projectId: h.project.projectId,
      characters: h.store.listStudioCharacters(h.project.projectId),
      providers: [FLOW],
      library: h.store.listStudioProjectLibrary(h.project.projectId, 2001),
      references: h.store.listKocReferences({ projectId: h.project.projectId }),
      libraryComplete: true,
    };
    const input = { contentId: h.content.id, shotId: h.shot.shotId, target };
    for (const state of ['source_absent', 'source_corrupt', 'binding_inconsistent'] as const) {
      const changed = structuredClone(source);
      changed.state = state;
      changed.batches[0]!.state = state;
      changed.batches[0]!.specs = [];
      const view = directorShotProposal(input, { ...context, source: changed });
      expect(view.shotStatus).toBe(state);
      expect(view.prompt.state).not.toBe('ready');
    }
    for (const state of ['edited', 'moved', 'archived', 'implicit'] as const) {
      const changed = structuredClone(source);
      changed.batches[0]!.specs[0]!.shotState = state;
      const view = directorShotProposal(input, { ...context, source: changed });
      expect(view.shotStatus).toBe(state);
      expect(view.prompt.state).not.toBe('ready');
    }
    const changed = structuredClone(source);
    const spec = changed.batches[0]!.sidecar!.scenes[0]!.shots[0]!;
    changed.batches[0]!.sidecar!.findings.push({
      code: 'DURATION_PROVIDER_UNSUPPORTED',
      severity: 'ERROR',
      originalSeverity: 'ERROR',
      downgradedByFlag: null,
      shotSpecId: spec.shotSpecId,
      sceneOrder: 1,
      shotOrder: 1,
      facts: {},
    });
    expect(directorShotProposal(input, { ...context, source: changed }).shotStatus).toBe(
      'unusable',
    );
  });
  it('fills and saves a 7s editorial shot draft at 8s and prepares only the unchanged immutable approval snapshot', async () => {
    const h = await harness();
    const before = h.snapshot();
    const proposal = await h.app.studioDirectorShotProposal({
      contentId: h.content.id,
      shotId: h.shot.shotId,
      target,
    });
    expect(proposal.prompt.state).toBe('ready');
    if (proposal.prompt.state !== 'ready') throw Error('Expected prompt');
    const draft = await h.app.studioGenerationDraftSave({
      contentId: h.content.id,
      sceneOrder: 1,
      targetKind: 'content_result',
      shotId: h.shot.shotId,
      expectedRevision: 0,
      configuration: {
        providerId: target.providerId,
        model: target.model,
        aspect: '9:16',
        resolution: '720p',
        duration: '8s',
        batchCount: 1,
        budget: 40,
        promptOverride: proposal.prompt.renderedText,
        pickedReferenceKeys: [],
        detachedKeys: [],
      },
    });
    expect(draft.configuration.duration).toBe('8s');
    expect(draft.configuration.promptOverride).toBe(
      proposal.prompt.renderedText.replace(/(?:\r?\n)+/gu, ' '),
    );
    const script = h.store.getKocScript(h.content.scriptId)!;
    const preflight = await h.app.preflightRun(script.id);
    const approval = await h.app.approvalsPrepare({
      scriptId: script.id,
      kind: 'live_google_flow',
      summary: {
        scriptRevision: script.revision,
        profileRevision: 1,
        sceneCount: script.scenes.length,
        referenceCount: 0,
        capabilityCount: 0,
        estimatedCredits: 0,
        preflightVerdict: preflight.verdict,
        preflightReportId: preflight.id,
      },
      generationIntent: {
        prompt: draft.configuration.promptOverride,
        settings: {
          mediaType: 'video',
          model: target.model,
          aspectRatio: '9:16',
          resolution: '720p',
          duration: '8s',
          batchCount: 1,
        },
        references: [],
        outputDelivery: 'provider_original',
        authorizedCreditBudget: 40,
      },
    });
    expect(approval.summary.requestedDuration).toBe('8s');
    expect(approval.state).toBe('pending');
    const source = await h.app.directorSourceRead(h.content.id);
    const spec = source.batches[0]!.sidecar!.scenes[0]!.shots[0]!;
    const intent = toShotIntentSnapshotRef(
      spec,
      {
        schemaVersion: 1,
        workspaceId: h.project.projectId,
        projectId: h.project.projectId,
        contentId: h.content.id,
        scopeKind: 'shot',
        scriptRevision: script.revision,
        contentRevision: h.content.revision,
        sceneOrder: 1,
        shotId: h.shot.shotId,
        takeAssetId: null,
        assemblyId: null,
      },
      { aspectRatio: '9:16', fps: 24 },
    );
    expect(intent.targetDurationTicks).toBe('7000000');
    expect(spec.durationSeconds).toBe(7);
    const after = h.snapshot();
    for (const [table, rows] of Object.entries(before))
      if (/qc|editor|timeline|studio_shots/u.test(table)) expect(after[table], table).toBe(rows);
  });
  it('adds exactly one loopback read and no MCP tool or consequential path (with negative controls)', () => {
    // I-5 added the two segment-intelligence routes; I-6 adds none.
    expect(loopbackOperations.filter((o) => /director|material|prompt|segment/iu.test(o))).toEqual([
      'studioDirectorPreview',
      'studioDirectorShotProposal',
      'studioSegmentIntelligenceEvaluate',
      'studioSegmentIntelligenceRead',
    ]);
    expect(mutationOperations.has('studioDirectorShotProposal')).toBe(false);
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    const forbidden =
      /approvalsPrepare|approvalsDecide|liveJobsEnqueue|studioGenerationDraftSave|studioShotSave|promptEngineAssist/u;
    for (const p of [
      'packages/application/src/director-shot-proposal-service.ts',
      'apps/studio-web/src/DirectorShotPanel.tsx',
    ])
      expect(readFileSync(p, 'utf8')).not.toMatch(forbidden);
    expect('client.approvalsPrepare({})').toMatch(forbidden);
  });
});

it.runIf(process.platform === 'win32')(
  'serves the new shot proposal read over the real composed loopback',
  async () => {
    const holder = await temporaryStudio();
    try {
      const client = new LoopbackServiceClient({ stateRoot: holder.stateRoot });
      const project = await client.studioWorkspacesCreate({
        name: 'Shot route',
        description: '',
        providerLink: null,
      });
      const content = await client.studioWorkspaceContentsCreate({
        projectId: project.projectId,
        contentDate: '2026-11-04',
        title: 'Shot route',
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      expect(
        await client.studioDirectorShotProposal({ contentId: content.id, shotId: 'manual_shot' }),
      ).toMatchObject({ contractVersion: 1, shotStatus: 'source_absent' });
    } finally {
      await holder.cleanup();
    }
  },
);
