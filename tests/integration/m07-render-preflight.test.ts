import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderFixture } from '../helpers/studio-render';
import { profileTimeline } from '../helpers/render-profile';
import { emptyEditorDocument } from '../helpers/editor';
import { seedEditorTake } from '../helpers/editor-commands';
import { fakeToolIdentity } from '../helpers/media-tooling';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import type { EditorProbe, TimelineDocumentV1 } from '../../packages/contracts/src/studio-editor';
import { editorSha256, canonicalEditorJson } from '../../packages/domain/src/editor-canonical';

describe('M07 U2 read-only render preflight', () => {
  it('a newly verified replacement FFmpeg identity cannot authorize an old spec, even an existing job', async () => {
    const f = await renderFixture();
    try {
      const prepared = await f.service.prepare(f.request());
      const job = await f.service.submit({ specDigest: prepared.specDigest });
      f.tools.readinessFor = () => ({
        state: 'ready',
        reason: null,
        identity: {
          ...fakeToolIdentity,
          ffmpeg: { ...fakeToolIdentity.ffmpeg, sha256: '7'.repeat(64) },
        },
        checkedAt: null,
        diagnostic: null,
      });
      await f.tools.check('D:\\configured-tools');
      expect((await f.service.preflight({ pin: f.request().pin })).ready).toBe(true);
      await expect(f.service.submit({ specDigest: prepared.specDigest })).rejects.toMatchObject({
        code: 'render_toolchain_changed',
        details: [{ code: 'render_toolchain_changed', severity: 'error' }],
      });
      expect(f.service.get({ id: job.id }).specDigest).toBe(prepared.specDigest);
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_render_jobs').get()).toEqual({ n: 1 });
    } finally {
      f.h.close();
    }
  });
  it('maps the actual missing encoder condition without changing probe readiness', async () => {
    const f = await renderFixture();
    try {
      f.tools.readinessFor = () => ({
        state: 'ready',
        reason: null,
        identity: { ...fakeToolIdentity, encoders: ['aac'] },
        checkedAt: null,
        diagnostic: null,
      });
      const result = await f.service.preflight({ pin: f.request().pin });
      expect(f.tools.cached('D:\\configured-tools')?.state).toBe('ready');
      expect(result.blockers).toContainEqual({ code: 'render_encoder_missing', severity: 'error' });
      await expect(f.service.prepare(f.request())).rejects.toMatchObject({
        code: 'render_encoder_missing',
        details: result.blockers,
      });
    } finally {
      f.h.close();
    }
  });
  it('quarantining a generated take after green preflight and prepare refuses submit with clip ids', async () => {
    const f = await renderFixture();
    try {
      seedEditorTake(f.h, 'preflight_generated');
      const stored = f.port.renderInput('render_source')!;
      f.h.run(
        "UPDATE assets SET sha256=?,size_bytes=?,internal_relative_path=? WHERE id='take_preflight_generated'",
        stored.sha256,
        stored.sizeBytes,
        stored.internalRelativePath,
      );
      const probe = (
        f.h.store.editorRead({ kind: 'source', id: 'render_source' })!.data.probes as EditorProbe[]
      )[0]!;
      const base = {
        schemaVersion: 1 as const,
        expectedRevision: 0 as const,
        actorKind: 'fixture' as const,
      };
      f.h.store.editorCreate(
        {
          ...base,
          commandId: 'preflight_generated_source',
          id: 'preflight_generated_source',
          kind: 'generatedSource',
          workspaceId: 'workspace',
          ownerId: 'owner',
          assetId: 'take_preflight_generated',
          sha256: f.sha,
          probe,
        },
        'test',
      );
      f.h.store.editorCreate(
        {
          ...base,
          commandId: 'preflight_generated_segment',
          id: 'preflight_generated_segment',
          kind: 'segment',
          ownerId: 'owner',
          sourceId: 'preflight_generated_source',
          probeProfileDigest: probe.profileDigest,
          sha256: f.sha,
          inPTS: '0',
          outPTS: '60',
          timebase: { num: 1, den: 30 },
          streams: [0],
        },
        'test',
      );
      f.h.command([
        {
          kind: 'replaceTake',
          clipId: 'clip_0',
          segmentId: 'preflight_generated_segment',
          segmentRevision: 1,
          sourceInPTS: '0',
          preservePositionAndDuration: true,
        },
      ]);
      const request = f.request();
      expect((await f.service.preflight({ pin: request.pin })).ready).toBe(true);
      const prepared = await f.service.prepare(request);
      f.h.run(
        "INSERT INTO acquisition_corrections VALUES ('preflight_quarantine','job_preflight_generated','take_preflight_generated',NULL,'acquisition_invalidated','fixture','{}','test',?)",
        f.editorNow,
      );
      const observation = await f.service.preflight({ pin: request.pin }),
        before = f.h.snapshot();
      expect(observation).toMatchObject({
        ready: false,
        blockers: expect.arrayContaining([
          { code: 'EDITOR_SOURCE_UNAVAILABLE', severity: 'error', ids: ['clip_0'] },
        ]),
      });
      await expect(f.service.submit({ specDigest: prepared.specDigest })).rejects.toMatchObject({
        code: 'EDITOR_SOURCE_UNAVAILABLE',
        details: observation.blockers,
      });
      expect(f.h.snapshot()).toEqual(before);
    } finally {
      f.h.close();
    }
  });
  for (const reason of [
    'not_configured',
    'directory_missing',
    'ffmpeg_missing',
    'ffprobe_missing',
    'not_regular_file',
    'not_windows_executable',
    'architecture_mismatch',
    'version_unrecognized',
    'pair_mismatch',
    'capability_missing',
    'tool_timeout',
    'tool_failed',
    'identity_changed',
  ] as const)
    it(`maps tooling ${reason} identically at preflight and prepare`, async () => {
      const f = await renderFixture();
      try {
        f.tools.readinessFor = () => ({
          state: 'missing',
          reason,
          identity: null,
          diagnostic: null,
          checkedAt: null,
        });
        const result = await f.service.preflight({ pin: f.request().pin });
        expect(result).toMatchObject({
          ready: false,
          blockers: expect.arrayContaining([{ code: reason, severity: 'error' }]),
        });
        await expect(f.service.prepare(f.request())).rejects.toMatchObject({
          code: reason,
          details: result.blockers,
        });
      } finally {
        f.h.close();
      }
    });
  it('a placeholder in a newer head never changes an old pin; its own revision refuses with marker ids', async () => {
    const f = await renderFixture();
    try {
      const pinned = f.request();
      expect((await f.service.preflight({ pin: pinned.pin })).ready).toBe(true);
      const prepared = await f.service.prepare(pinned);
      f.h.command([
        {
          kind: 'addMarker',
          marker: {
            id: 'reserved',
            revision: 1,
            archived: false,
            frame: '60',
            endFrame: '90',
            label: 'Reserved',
            category: 'edit',
            reservesTime: true,
          },
        },
      ]);
      const newer = await f.service.preflight({ pin: f.request().pin });
      expect(newer).toMatchObject({
        ready: false,
        blockers: expect.arrayContaining([
          { code: 'EDITOR_DRAFT_INCOMPLETE', severity: 'error', ids: ['reserved'] },
        ]),
      });
      await expect(f.service.prepare(f.request())).rejects.toMatchObject({
        details: newer.blockers,
      });
      const job = await f.service.submit({ specDigest: prepared.specDigest });
      expect(job.timelineRevision).toBe(pinned.pin.timelineRevision);
      await f.supervisor().processNext();
      expect(f.service.get({ id: job.id }).state).toBe('completed');
    } finally {
      f.h.close();
    }
  });
  for (const feature of ['video_transition', 'speed'] as const)
    it(`refuses stored external ${feature} with element ids`, async () => {
      const f = await renderFixture();
      try {
        const request = f.request(),
          doc = structuredClone(f.h.head().data.document as TimelineDocumentV1);
        if (feature === 'speed') doc.clips[0]!.speed = { num: 2, den: 1 };
        else
          doc.transitions.push({
            id: 'transition_external',
            kind: 'video',
            fromClipId: 'clip_0',
            toClipId: 'clip_0',
            presetId: 'external',
            presetVersion: 1,
            verificationDigest: 'a'.repeat(64),
            durationFrames: '2',
            fromHandleFrames: '1',
            toHandleFrames: '1',
            parameters: { direction: null, softness: null },
          });
        // External/older document fixture: append an immutable snapshot, never alter an existing row.
        f.h.run(
          'INSERT INTO studio_timeline_revisions VALUES (?,?,?,?,?,?,?)',
          request.pin.timelineId,
          999,
          request.pin.assemblyId,
          request.pin.assemblyRevision,
          canonicalEditorJson(doc),
          editorSha256(doc),
          '2026-10-23T00:00:00.000Z',
        );
        f.h.run(
          'INSERT INTO studio_timeline_revision_sources SELECT timeline_id,999,clip_id,segment_id,segment_revision,source_id,source_kind,asset_digest FROM studio_timeline_revision_sources WHERE timeline_id=? AND timeline_revision=?',
          request.pin.timelineId,
          request.pin.timelineRevision,
        );
        const pin = { ...request.pin, timelineRevision: 999 };
        const result = await f.service.preflight({ pin });
        expect(result).toMatchObject({
          ready: false,
          blockers: expect.arrayContaining([
            {
              code: 'EDITOR_FEATURE_UNSUPPORTED',
              severity: 'error',
              ids: [feature === 'speed' ? 'clip_0' : 'transition_external'],
            },
          ]),
        });
        await expect(f.service.prepare({ ...request, pin })).rejects.toMatchObject({
          code: 'EDITOR_FEATURE_UNSUPPORTED',
          details: result.blockers,
        });
      } finally {
        f.h.close();
      }
    });
  it('has prepare parity, writes no rows or files, and destination warnings never block', async () => {
    const f = await renderFixture();
    try {
      const rows = f.h.snapshot(),
        files = await readdir(f.h.dir, { recursive: true });
      const result = await f.service.preflight({ pin: f.request().pin });
      expect(result).toMatchObject({
        ready: true,
        preset: { id: 'delivery_vertical_9x16' },
        blockers: [{ code: 'export_destination_not_configured', severity: 'warning' }],
      });
      expect(f.h.snapshot()).toEqual(rows);
      expect(await readdir(f.h.dir, { recursive: true })).toEqual(files);
      expect(f.tools.renderCalls).toBe(0);
      expect(await f.service.prepare(f.request())).toMatchObject({
        specDigest: expect.any(String),
      });
      f.h.run(
        "UPDATE studio_imported_assets SET archived_at='now',revision=revision+1 WHERE id='render_input'",
      );
      const unavailable = await f.service.preflight({ pin: f.request().pin });
      expect(unavailable).toMatchObject({
        ready: false,
        blockers: expect.arrayContaining([
          { code: 'EDITOR_SOURCE_UNAVAILABLE', severity: 'error', ids: ['clip_0'] },
        ]),
      });
      const before = f.h.snapshot(),
        listing = await readdir(f.h.dir, { recursive: true });
      await expect(f.service.prepare(f.request())).rejects.toMatchObject({
        code: 'EDITOR_SOURCE_UNAVAILABLE',
        details: unavailable.blockers,
      });
      expect(f.h.snapshot()).toEqual(before);
      expect(await readdir(f.h.dir, { recursive: true })).toEqual(listing);
    } finally {
      f.h.close();
    }
  });
  for (const fps of [
    { num: 24, den: 1 },
    { num: 24000, den: 1001 },
  ] as const)
    it(`the PO Scene case at ${fps.num}/${fps.den} reports the real timeline`, async () => {
      const f = await renderFixture();
      try {
        const d = f.h.head().data.document as TimelineDocumentV1;
        // An authored empty shot timeline first establishes the profile, then its source clips.
        const shot = profileTimeline(f, { ...d.output, fps });
        // Scene fixture pins that exact Shot revision through the real composition command.
        const old = f.request;
        const scene = profileTimeline({ ...f, request: () => shot }, { ...d.output, fps }, 'scene');
        expect(old().pin.timelineId).toBe('timeline');
        const result = await f.service.preflight({ pin: scene.pin });
        expect(result.timeline?.fps).toEqual(fps);
        expect(result.ready).toBe(fps.den === 1);
        if (fps.den === 1)
          expect(await f.service.prepare(scene)).toMatchObject({ specDigest: expect.any(String) });
        else
          expect(result.blockers).toContainEqual({
            code: 'render_fps_unsupported',
            severity: 'error',
            actual: '24000/1001',
            required: '24, 25, 30, 50, 60',
          });
      } finally {
        f.h.close();
      }
    });
  for (const [change, code] of [
    [{ width: 720, height: 1280 }, 'render_geometry_unsupported'],
    [{ sampleRate: 44100 }, 'render_sample_rate_unsupported'],
  ] as const)
    it(`returns ${code} and prepare refuses identically`, async () => {
      const f = await renderFixture();
      try {
        const request = profileTimeline(f, { ...emptyEditorDocument().output, ...change });
        const result = await f.service.preflight({ pin: request.pin });
        expect(result.blockers).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              code,
              actual: expect.any(String),
              required: expect.any(String),
            }),
          ]),
        );
        await expect(f.service.prepare(request)).rejects.toMatchObject({
          code,
          details: result.blockers,
        });
      } finally {
        f.h.close();
      }
    });
  for (const scope of ['shot', 'film'] as const)
    it(`reports ${scope === 'film' ? 'Film' : 'empty'} from repository state`, async () => {
      const f = await renderFixture();
      try {
        const request = profileTimeline(f, emptyEditorDocument().output, scope, false);
        const result = await f.service.preflight({ pin: request.pin });
        expect(result.ready).toBe(false);
        expect(result.blockers.map((b) => b.code)).toContain(
          scope === 'film' ? 'render_scope_unsupported' : 'render_timeline_empty',
        );
        await expect(f.service.prepare(request)).rejects.toMatchObject({
          details: result.blockers,
        });
      } finally {
        f.h.close();
      }
    });
  for (const change of ['source', 'identity', 'unconfigured'] as const)
    it(`green preflight cannot authorize submit after ${change} changes`, async () => {
      const f = await renderFixture();
      let configured = true;
      const service = new StudioRenderService(
        f.port,
        new StudioEditorService(f.h.store),
        f.tools,
        () => (configured ? 'D:\\configured-tools' : null),
        f.assets,
      );
      try {
        expect((await service.preflight({ pin: f.request().pin })).ready).toBe(true);
        const prepared = await service.prepare(f.request());
        if (change === 'source')
          f.h.run(
            "UPDATE studio_imported_assets SET archived_at='now',revision=revision+1 WHERE id='render_input'",
          );
        else if (change === 'identity') f.tools.changed = true;
        else configured = false;
        await expect(service.submit({ specDigest: prepared.specDigest })).rejects.toMatchObject({
          code:
            change === 'source'
              ? 'EDITOR_SOURCE_UNAVAILABLE'
              : change === 'identity'
                ? 'identity_changed'
                : 'not_configured',
          details: expect.arrayContaining([expect.objectContaining({ severity: 'error' })]),
        });
        expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_render_jobs').get()).toEqual({ n: 0 });
      } finally {
        f.h.close();
      }
    });
  it('reads the configured project destination without writing storage', async () => {
    const f = await renderFixture();
    try {
      f.h.store.setStudioProjectStorage({
        projectId: f.h.project.projectId,
        mediaOutputFolder: path.join(f.h.dir, 'output'),
        autoExportGeneratedMedia: false,
        expectedRevision: 1,
      });
      const before = f.h.snapshot();
      expect(await f.service.preflight({ pin: f.request().pin })).toMatchObject({
        ready: true,
        destination: { configured: true, folder: path.join(f.h.dir, 'output') },
        blockers: [],
      });
      expect(f.h.snapshot()).toEqual(before);
    } finally {
      f.h.close();
    }
  });
});
