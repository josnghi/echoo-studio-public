import path from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { EditorProbe } from '../../packages/contracts/src/studio-editor';
import {
  commandFixture,
  coreDocument,
  setupOperations,
  editorNow,
  seedEditorTake,
} from './editor-commands';
import { editorFixtureProbe } from './editor';
import { manifestFixture } from './workflow-manifest';
import { FakeClock } from './runtime';
import { SqliteStore } from '../../packages/persistence/src/index';
import { WorkflowRunService } from '../../packages/application/src/workflow-runtime-service';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import {
  computeQCAnalysisIdentityDigest,
  computeQCProfileDigest,
} from '../../packages/domain/src/cinematic-qc';
import { shotIntentSnapshotDigest } from '../../packages/domain/src/production-boundary';
import { workflowManifestDigest } from '../../packages/domain/src/workflow-manifest';
import type { WorkflowRunStartV1 } from '../../packages/contracts/src/workflow-runtime';
import type { QCProbeResult, QCProbeRequest } from '../../packages/contracts/src/cinematic-qc';
export const workflowConfig = {
  blackdetect: { minDurationSec: 0.1, pictureBlackRatioTh: 0.98, pixelBlackTh: 0.1 },
  freezedetect: { noiseToleranceDb: -60, minDurationSec: 0.5 },
  silencedetect: { noiseFloorDb: -50, minDurationSec: 0.5 },
  cropdetect: { limit: 0.1, round: 2, resetCount: 0 },
  ebur128: { targetIntegratedLufs: -16, truePeakCeilingDb: -1, maxLoudnessRangeLu: 12 },
};
export function workflowProbeResult(probe: QCProbeRequest): QCProbeResult {
  return {
    findings: [
      {
        findingId: 'head',
        kind: 'black_segment',
        detector: 'blackdetect',
        inPTS: '0',
        outPTS: '15',
        timebase: probe.clipRange.timebase,
        severity: 'FAIL',
        metrics: {},
      },
    ],
    ebur128: null,
    cropBox: { x: 0, y: 0, width: 1080, height: 1920 },
    inspected: [probe.clipRange],
    evidence: [
      {
        evidenceId: 'workflow_synthetic',
        assetId: probe.asset.assetId,
        sha256: probe.asset.sha256,
        sizeBytes: probe.asset.sizeBytes,
        sourceRange: probe.clipRange,
        coverage: 'full_motion',
        detectorName: 'ffmpeg_signal_v1',
        detectorVersion: 2,
      },
    ],
    isSimulatedFixture: true,
  };
}
export async function workflowFixture(
  options: {
    barrier?: (phase: string) => void;
    probe?: (p: QCProbeRequest) => Promise<QCProbeResult>;
    media?: { file: string; probe: EditorProbe; sha256: string; sizeBytes: number };
    migrationsDirectory?: string;
  } = {},
) {
  const storeOptions = options.migrationsDirectory
    ? { migrationsDirectory: options.migrationsDirectory }
    : {};
  const h = await commandFixture(storeOptions);
  let opened: SqliteStore | undefined;
  try {
    const clock = new FakeClock(new Date(editorNow));
    const probe = options.media?.probe ?? editorFixtureProbe();
    if (!options.media) {
      probe.streams[0]!.width = 1080;
      probe.streams[0]!.height = 1920;
      probe.streams[0]!.fps = { num: 30, den: 1 };
      probe.containerTimebase = { num: 1, den: 30 };
    }
    const assetId = options.media ? 'take_workflow_real' : 'wf_asset',
      sha256 = options.media?.sha256 ?? 'a'.repeat(64),
      sizeBytes = options.media?.sizeBytes ?? 100;
    const video = probe.streams.find((s) => s.kind === 'video')!;
    if (options.media) {
      seedEditorTake(h, 'workflow_real');
      h.run(
        'UPDATE assets SET sha256=?,size_bytes=?,internal_relative_path=? WHERE id=?',
        sha256,
        sizeBytes,
        'workflow-real.mp4',
        assetId,
      );
      h.store.editorRegisterProbedSource(
        {
          ...h.base,
          commandId: 'wf_source',
          id: 'wf_source',
          kind: 'generatedSource',
          workspaceId: 'workspace',
          ownerId: 'owner',
          assetId,
          sha256,
          probe,
        },
        'corr',
      );
    } else
      h.store.editorImportFixture(
        {
          ...h.base,
          commandId: 'wf_source',
          id: 'wf_source',
          kind: 'importFixture',
          workspaceId: 'workspace',
          contentId: h.content.id,
          importedAssetId: 'wf_asset',
          sha256: sha256,
          mediaKind: 'video',
          mimeType: 'video/mp4',
          sizeBytes,
          originalBasename: 'workflow_synthetic',
          provenance: { origin: 'synthetic_fixture', fixtureId: 'workflow' },
          probe,
        },
        'corr',
      );
    h.store.editorCreate(
      {
        ...h.base,
        commandId: 'wf_segment',
        id: 'wf_segment',
        kind: 'segment',
        ownerId: 'owner',
        sourceId: 'wf_source',
        probeProfileDigest: probe.profileDigest,
        sha256: sha256,
        inPTS: '0',
        outPTS: '300',
        timebase: { num: 1, den: 30 },
        streams: [0],
      },
      'corr',
    );
    const d = coreDocument(1);
    d.clips[0]!.segmentId = 'wf_segment';
    d.clips[0]!.sourceOutPTS = '300';
    d.clips[0]!.durationFrames = '300';
    h.command(setupOperations(d));
    const store = new SqliteStore(h.dbFile, clock, storeOptions);
    opened = store;
    const content = store.getStudioContent(h.content.id)!,
      script = store.getKocScript(content.scriptId)!;
    const m = manifestFixture('review');
    m.steps = m.steps.slice(0, 2);
    m.executionPolicy.maxLocalConcurrency = 1;
    m.workspaceId = 'workspace';
    m.projectId = h.project.projectId;
    m.contentId = h.content.id;
    m.scope.orderedSourceIds = ['wf_source'];
    m.inputSnapshot.contentRevision = content.revision;
    m.inputSnapshot.scriptRevision = script.revision;
    m.inputSnapshot.shotChoiceRevisions = [];
    const snapshot = {
      durationSeconds: script.scenes[0]!.durationSeconds,
      visualDescription: script.scenes[0]!.description,
      dialogue: content.sceneDetails?.['1']?.dialogue ?? '',
    };
    m.inputSnapshot.shotSpecs = [
      {
        ownerId: 'owner',
        shotSpecRevision: script.revision,
        scriptRevision: script.revision,
        snapshot,
        snapshotDigest: editorSha256(snapshot),
      },
    ];
    const binding = h.store.editorProposalSourceBinding('wf_segment', 1),
      head = h.head(),
      document = head.data.document as typeof d;
    m.inputSnapshot.sources = [
      {
        sourceId: 'wf_source',
        sourceKind: options.media ? 'generated_take' : 'imported_media',
        assetId,
        sha256: sha256,
        probeDigest: probe.resultDigest,
      },
    ];
    m.inputSnapshot.segments = [
      { segmentId: 'wf_segment', revision: 1, digest: editorSha256(binding) },
    ];
    m.inputSnapshot.assemblies = [
      {
        assemblyId: 'assembly',
        revision: store.editorRead({ kind: 'assembly', id: 'assembly' })!.revision,
        timelineId: 'timeline',
        timelineRevision: head.revision,
        documentDigest: editorSha256(document),
      },
    ];
    m.inputSnapshot.orderDigest = editorSha256({
      orderedOwnerIds: m.scope.orderedOwnerIds,
      orderedSourceIds: m.scope.orderedSourceIds,
    });
    const profileDigest = computeQCProfileDigest(workflowConfig);
    m.profiles.technicalAnalysis.digest = profileDigest;
    m.profiles.technicalAnalysis.id = 'wf_profile';
    m.profiles.trim.digest = profileDigest;
    for (const s of m.steps) {
      if (s.kind === 'technical_analysis')
        s.parameters = {
          profileDigest,
          toolDigest: probe.toolDigest,
          range: { inPTS: '0', outPTS: video.endPTS! },
        };
      else if (s.kind === 'technical_trim_proposal') s.parameters = { profileDigest };
      for (const b of s.inputBindings)
        if (b.from.kind === 'snapshot')
          b.from.ids = [
            b.type === 'source' ? 'wf_source' : b.type === 'assembly' ? 'assembly' : 'wf_segment',
          ];
    }
    m.manifestDigest = workflowManifestDigest(m);
    const scope = {
      schemaVersion: 1 as const,
      workspaceId: 'workspace',
      projectId: h.project.projectId,
      contentId: h.content.id,
      scopeKind: 'shot' as const,
      sceneOrder: 1,
      shotId: 'legacy_primary',
      takeAssetId: null,
      assemblyId: null,
      contentRevision: content.revision,
      scriptRevision: script.revision,
    };
    const intentBody = {
      schemaVersion: 1 as const,
      scope,
      shotSpecId: 'legacy_primary',
      shotSpecRevision: script.revision,
      targetDurationTicks: String(snapshot.durationSeconds * 1000000),
      aspectRatio: '9:16' as const,
      fps: 30 as const,
      audioConstraint: 'silent_visual_only' as const,
      intentFlags: [],
    };
    const intent = { ...intentBody, intentDigest: shotIntentSnapshotDigest(intentBody) };
    const ib = {
      identityId: 'wf_identity',
      workspaceId: 'workspace',
      sourceId: 'wf_source',
      assetId,
      assetSha256: sha256,
      probeDigest: probe.resultDigest,
      scope,
      intentSnapshotDigest: intent.intentDigest,
      evaluationScope: 'shot_clip' as const,
      profileId: 'wf_profile',
      profileVersion: 1,
      profileDigest,
      toolDigest: probe.toolDigest,
    };
    const request: WorkflowRunStartV1 = {
      schemaVersion: 1,
      clientRequestId: 'workflow_intention',
      manifest: m,
      executionInput: {
        schemaVersion: 1,
        items: [
          {
            itemId: 'item',
            ownerId: 'owner',
            sourceId: 'wf_source',
            stepIds: m.steps.map((s) => s.stepId),
            identity: { ...ib, identityDigest: computeQCAnalysisIdentityDigest(ib) },
            intent,
            asset: {
              schemaVersion: 1,
              assetId,
              sha256: sha256,
              assetRole: options.media ? 'generated_take' : 'imported_media',
              mimeType: 'video/mp4',
              sizeBytes,
              probeDigest: probe.resultDigest,
            },
            clipRange: {
              sourceId: 'wf_source',
              inPTS: '0',
              outPTS: video.endPTS!,
              timebase: video.timebase,
            },
            config: workflowConfig,
            target: {
              contentId: h.content.id,
              assemblyId: 'assembly',
              assemblyRevision: m.inputSnapshot.assemblies[0]!.revision,
              timelineId: 'timeline',
              timelineRevision: head.revision,
              documentDigest: editorSha256(document),
              document,
            },
            sourceBindings: [binding],
            clipId: 'clip_0',
            segmentTimebase: { num: 1, den: 30 },
            requiredDuration: {
              frames: String(snapshot.durationSeconds * 30),
              fps: { num: 30, den: 1 },
            },
          },
        ],
      },
    };
    const repo = store.workflowRepository({
      verifyEvidenceArtifact: (e) =>
        !options.media ||
        (e.sha256 === sha256 &&
          e.sizeBytes === statSync(options.media.file).size &&
          createHash('sha256').update(readFileSync(options.media.file)).digest('hex') === sha256),
      ...(options.barrier ? { barrier: options.barrier } : {}),
    });
    let calls = 0;
    const host = {
      resolveProbe: async (
        i: (typeof request.executionInput.items)[number],
        signal?: AbortSignal,
      ): Promise<QCProbeRequest> => ({
        directory: options.media
          ? (process.env.ECHOO_FFMPEG_DIR ?? process.env.ECHOO_FFMPEG_BIN ?? 'missing')
          : 'synthetic',
        absoluteMediaPath: options.media?.file ?? 'synthetic',
        managedRoot: options.media ? path.dirname(options.media.file) : 'synthetic',
        asset: i.asset,
        clipRange: i.clipRange,
        config: i.config,
        expectedToolDigest: i.identity.toolDigest,
        expectedWidth: video.width ?? 1080,
        expectedHeight: video.height ?? 1920,
        hasVideo: true,
        hasAudio: probe.streams.some((s) => s.kind === 'audio'),
        sourceProbe: probe,
        ...(signal ? { signal } : {}),
      }),
    };
    const service = new WorkflowRunService(
      repo,
      host,
      {
        probe: async (p) => {
          calls++;
          return options.probe ? options.probe(p) : workflowProbeResult(p);
        },
      },
      clock,
    );
    return {
      h,
      clock,
      store,
      repo,
      service,
      request,
      host,
      probe,
      get calls() {
        return calls;
      },
      close() {
        store.close();
        h.close();
      },
    };
  } catch (error) {
    opened?.close();
    h.close();
    throw error;
  }
}
// IPC-only crash driver. The parent owns scratch, fixture DB and all cleanup.
if (process.argv[2] === '--workflow-crash') {
  process.once(
    'message',
    (m: { database: string; request: WorkflowRunStartV1; mode: string; now: string }) => {
      void (async () => {
        const clock = { now: () => new Date(m.now) },
          store = new SqliteStore(m.database, clock);
        const block = (phase: string) => {
          process.send?.({ phase });
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
        };
        const repo = store.workflowRepository({
          verifyEvidenceArtifact: () => true,
          barrier: (phase) => {
            if (phase === m.mode) block(phase);
          },
        });
        try {
          if (m.mode === 'start' || m.mode === 'claim') {
            const result =
              m.mode === 'start'
                ? repo.start(m.request)
                : repo.claim('crash_worker_' + String(process.pid));
            process.send?.({ phase: 'committed', result });
          } else {
            const c = repo.claim('crash_worker_' + String(process.pid));
            if (!c) throw Error('no_claim');
            const service = new WorkflowRunService(
              repo,
              {
                resolveProbe: async (i) => ({
                  directory: 'synthetic',
                  absoluteMediaPath: 'synthetic',
                  managedRoot: 'synthetic',
                  asset: i.asset,
                  clipRange: i.clipRange,
                  config: i.config,
                  expectedToolDigest: i.identity.toolDigest,
                  expectedWidth: 1080,
                  expectedHeight: 1920,
                  hasVideo: true,
                  hasAudio: false,
                }),
              },
              {
                probe: async (p) => {
                  if (m.mode === 'qc_bound') block('qc_bound');
                  return workflowProbeResult(p);
                },
              },
              clock,
            );
            await service.execute(c, new AbortController().signal);
            if (m.mode === 'drop_reply') block('after_commit');
            process.send?.({ phase: 'committed', result: repo.get(c.runId) });
          }
        } catch (e) {
          process.send?.({ phase: 'error', code: e instanceof Error ? e.message : 'error' });
        } finally {
          store.close();
          process.disconnect();
        }
      })();
    },
  );
  process.send?.({ phase: 'ready' });
}
