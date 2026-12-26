import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRuntime } from '../../apps/control-plane/src/runtime';
import {
  commandFixture,
  coreDocument,
  seedEditorTake,
  setupOperations,
} from '../helpers/editor-commands';
import { importDirectorQcShot } from '../helpers/director-qc-shot';
import type { EditorProbe } from '../../packages/contracts/src/studio-editor';
import { MediaToolingError } from '../../packages/contracts/src/media-tooling';
import { FfmpegToolchain } from '../../packages/adapters/src/media-tooling';
import { FfmpegQCProbeAdapter } from '../../packages/adapters/src/media-tooling/qc-probes';

const directory = process.env.ECHOO_FFMPEG_DIR ?? process.env.ECHOO_FFMPEG_BIN;
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

// Seed only durable ownership in an isolated database; no fake workflow/probe is composed.
async function fixture() {
  const initial = await commandFixture();
  cleanup.push(() => initial.close());
  const content = await initial.app.studioWorkspaceContentsCreate({
    projectId: initial.project.projectId,
    contentDate: '2026-11-06',
    title: 'Real QC composition',
    format: { kind: 'video', aspect: '9:16', duration: '2s', resolution: '720p' },
  });
  const h = { ...initial, content };
  const shot = await importDirectorQcShot(h, 2, 'primary_single');
  const assetId = seedEditorTake(h, 'tooling', shot.shotId);
  const assetRoot = path.join(h.dir, 'managed');
  mkdirSync(assetRoot);
  const file = path.join(assetRoot, 'take.mp4');
  const generated = spawnSync(
    path.join(directory!, 'ffmpeg.exe'),
    [
      '-hide_banner',
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=360x640:rate=24',
      '-t',
      '2',
      '-an',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-threads',
      '1',
      file,
    ],
    { shell: false, windowsHide: true, timeout: 30_000 },
  );
  expect(generated.error).toBeUndefined();
  expect(generated.status, generated.stderr?.toString()).toBe(0);
  const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
  h.run(
    'UPDATE assets SET sha256=?,size_bytes=?,internal_relative_path=? WHERE id=?',
    sha256,
    statSync(file).size,
    'take.mp4',
    assetId,
  );
  h.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const stateRoot = path.join(h.dir, 'runtime-state');
  mkdirSync(stateRoot);
  copyFileSync(h.dbFile, path.join(stateRoot, 'echoo-studio.sqlite'));
  const runtime = createRuntime({
    stateRoot,
    assetRoot,
    runtimeRoot: path.join(h.dir, 'private-runtime'),
  });
  cleanup.push(() => runtime.close());
  expect(runtime.live).toBeUndefined();
  expect(runtime.browserWorker).toBeUndefined();
  const store = runtime.store;
  const setDirectory = (value: string | null) =>
    store.setMediaToolingDirectory(
      {
        expectedRevision: store.getSystemSettings().revision,
        ffmpegBinDirectory: value,
      },
      'tooling-test',
    );
  setDirectory(directory!);
  const base = {
    schemaVersion: 1 as const,
    actorKind: 'person' as const,
    expectedRevision: 0 as const,
  };
  store.editorCreate(
    {
      ...base,
      kind: 'owner',
      id: 'qc_owner',
      commandId: 'qc_owner',
      workspaceId: 'workspace',
      contentId: h.content.id,
      scope: 'shot',
      sceneOrder: 1,
      shotId: shot.shotId,
    },
    'tooling-test',
  );
  await runtime.media.registerGeneratedSource(
    {
      ...base,
      id: 'qc_source',
      commandId: 'qc_source',
      workspaceId: 'workspace',
      ownerId: 'qc_owner',
      assetId,
    },
    'tooling-test',
  );
  const source = store.editorRead({ kind: 'source', id: 'qc_source' })!;
  const probe = (source.data.probes as EditorProbe[])[0]!;
  expect(probe.evidence).toBe('ffprobe');
  const video = probe.streams.find((s) => s.kind === 'video')!;
  expect(video.framePTS).toHaveLength(48);
  store.editorCreate(
    {
      ...base,
      kind: 'segment',
      id: 'qc_segment',
      commandId: 'qc_segment',
      ownerId: 'qc_owner',
      sourceId: 'qc_source',
      sha256,
      probeProfileDigest: probe.profileDigest,
      inPTS: '0',
      outPTS: video.endPTS!,
      timebase: video.timebase,
      streams: [video.index],
    },
    'tooling-test',
  );
  store.editorCreate(
    {
      ...base,
      kind: 'assembly',
      id: 'qc_assembly',
      commandId: 'qc_assembly',
      ownerId: 'qc_owner',
      expectedOwnerRevision: 1,
      title: 'Real composition QC',
    },
    'tooling-test',
  );
  const doc = coreDocument(1);
  doc.output.fps = { num: 24, den: 1 };
  Object.assign(doc.clips[0]!, {
    segmentId: 'qc_segment',
    sourceOutPTS: video.endPTS!,
    durationFrames: '48',
  });
  store.editorCreate(
    {
      ...base,
      kind: 'timeline',
      id: 'qc_timeline',
      commandId: 'qc_timeline',
      assemblyId: 'qc_assembly',
      expectedAssemblyRevision: 1,
      document: { ...doc, tracks: [], clips: [] },
    },
    'tooling-test',
  );
  store.editorCommand(
    {
      schemaVersion: 1,
      actorKind: 'person',
      commandId: 'qc_insert',
      timelineId: 'qc_timeline',
      expectedTimelineRevision: 1,
      expectedHistoryCursorId: null,
      operations: setupOperations(doc),
    },
    'tooling-test',
  );
  const input = {
    contentId: h.content.id,
    assemblyId: 'qc_assembly',
    segmentId: 'qc_segment',
    clientRequestId: 'real_qc',
  };
  return { runtime, input, setDirectory, workRoot: h.dir };
}

describe.skipIf(!directory)(
  'FIX-05 real control-plane QC tooling composition (Windows FFmpeg)',
  () => {
    it('starts through the real application and completes Pass 0 on an exact-duration primary take', async () => {
      const { runtime, input } = await fixture();
      const admission = await runtime.application.studioTechnicalQcStart(input).then(
        (run) => ({ run, error: null }),
        (error: unknown) => ({ run: null, error }),
      );
      // Successful application admission cannot take the dispatcher's unexpected-error/500 path.
      expect(
        admission.error,
        'QC start must return a run, without 500 / MEDIA_TOOLING_MISSING',
      ).toBeNull();
      expect(admission.run).toMatchObject({ runId: expect.any(String), state: 'queued' });
      const run = admission.run!;
      const port = runtime.store.workflowRepository({ verifyEvidenceArtifact: () => false });
      const analysis = port.claim('composition-test');
      expect(analysis?.kind).toBe('technical_analysis');
      await runtime.workflow.execute(analysis!, new AbortController().signal);
      const proposal = port.claim('composition-test');
      expect(proposal?.kind).toBe('technical_trim_proposal');
      await runtime.workflow.execute(proposal!, new AbortController().signal);
      const view = await runtime.application.studioTechnicalQcRead({
        contentId: input.contentId,
        assemblyId: input.assemblyId,
        segmentId: input.segmentId,
        runId: run.runId,
      });
      // PO clarification of FIX-05 §3: a clean clip completes analysis, then correctly has no trim.
      expect(view.run?.steps).toContainEqual(
        expect.objectContaining({
          stepId: analysis!.stepId,
          state: 'completed',
          reason: null,
        }),
      );
      expect(view.run?.outputs).toContainEqual(
        expect.objectContaining({
          kind: 'qc_pass0',
          outcome: 'completed',
        }),
      );
      expect(view.results).toContainEqual(
        expect.objectContaining({
          result: expect.objectContaining({
            state: 'published',
            outcome: 'TECHNICAL_PASS',
            coverage: expect.objectContaining({ coverageComplete: true }),
          }),
        }),
      );
      expect(view.run?.state).toBe('needs_review');
      expect(view.run?.steps).toContainEqual(
        expect.objectContaining({
          stepId: proposal!.stepId,
          state: 'needs_review',
          reason: 'QC_NO_EDGE_DEFECT',
        }),
      );
      expect(view.run?.outputs).toContainEqual(
        expect.objectContaining({
          kind: 'outcome',
          outcome: 'needs_review',
          reason: 'QC_NO_EDGE_DEFECT',
        }),
      );
      expect(view.run?.steps.map((step) => step.reason)).not.toContain('MEDIA_TOOLING_MISSING');
      expect(view.run?.steps.map((step) => step.reason)).not.toContain('WORKFLOW_TOOLING_MISSING');
    }, 90_000);

    it.each([null, 'missing'] as const)(
      'names an unavailable directory (%s) without admitting a run',
      async (value) => {
        const { runtime, input, setDirectory } = await fixture();
        setDirectory(value === 'missing' ? path.join(directory!, 'not-present-fix-05') : null);
        await expect(runtime.application.studioTechnicalQcStart(input)).rejects.toMatchObject({
          name: 'ApplicationError',
          code: 'WORKFLOW_TOOLING_MISSING',
          category: 'validation',
        });
      },
      30_000,
    );

    it('names an unsupported build after exactly one readiness check', async () => {
      const { runtime, input, setDirectory, workRoot } = await fixture();
      const unsupported = path.join(workRoot, 'unsupported-build');
      mkdirSync(unsupported);
      for (const name of ['ffmpeg.exe', 'ffprobe.exe'])
        writeFileSync(path.join(unsupported, name), Buffer.alloc(128));
      setDirectory(unsupported);
      const check = vi.spyOn(FfmpegToolchain.prototype, 'check');
      await expect(runtime.application.studioTechnicalQcStart(input)).rejects.toMatchObject({
        code: 'WORKFLOW_TOOLING_UNSUPPORTED',
        category: 'validation',
      });
      expect(check).toHaveBeenCalledTimes(1);
    }, 30_000);

    it.each([
      ['MEDIA_TOOLING_NOT_CONFIGURED', 'WORKFLOW_TOOLING_MISSING'],
      ['MEDIA_TOOLING_MISSING', 'WORKFLOW_TOOLING_MISSING'],
      ['MEDIA_TOOLING_UNSUPPORTED', 'WORKFLOW_TOOLING_UNSUPPORTED'],
      ['MEDIA_TOOLING_CHANGED', 'WORKFLOW_TOOLING_CHANGED'],
    ])(
      'maps adapter admission error %s to %s',
      async (mediaCode, workflowCode) => {
        const { runtime, input } = await fixture();
        vi.spyOn(FfmpegToolchain.prototype, 'verify').mockRejectedValue(
          new MediaToolingError(mediaCode),
        );
        await expect(runtime.application.studioTechnicalQcStart(input)).rejects.toMatchObject({
          name: 'ApplicationError',
          code: workflowCode,
          category: 'validation',
        });
      },
      30_000,
    );

    it('preserves a named tooling failure from the execution probe', async () => {
      const { runtime, input } = await fixture();
      const run = await runtime.application.studioTechnicalQcStart(input);
      vi.spyOn(FfmpegQCProbeAdapter.prototype, 'probe').mockRejectedValue(
        new MediaToolingError('MEDIA_TOOLING_CHANGED'),
      );
      const port = runtime.store.workflowRepository({ verifyEvidenceArtifact: () => false });
      await runtime.workflow.execute(port.claim('composition-test')!, new AbortController().signal);
      expect(runtime.workflow.get(run.runId).steps).toContainEqual(
        expect.objectContaining({
          state: 'needs_review',
          reason: 'WORKFLOW_TOOLING_CHANGED',
        }),
      );
    }, 30_000);
  },
);
