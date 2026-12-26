import { spawn } from 'node:child_process';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FfmpegToolchain,
  createSpawnRunner,
  nodeMediaToolingFiles,
  mediaSpawnOptions,
} from '../../packages/adapters/src/media-tooling';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { LocalRenderSupervisor } from '../../apps/control-plane/src/local-render';
import { RENDER_POLICY } from '../../packages/domain/src/local-render-compiler';
import { emptyEditorDocument } from '../helpers/editor';
import { renderFixture } from '../helpers/studio-render';

const directory = process.env.ECHOO_FFMPEG_DIR;
if (!directory) console.info('M07_RENDER_G3 SKIPPED: ECHOO_FFMPEG_DIR is not set');
const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});
async function realFixture() {
  const f = await renderFixture();
  closers.push(() => f.h.close());
  const tools = new FfmpegToolchain({
    runner: createSpawnRunner(),
    files: nodeMediaToolingFiles(path.join(f.h.dir, 'tooling')),
    now: () => f.clock.now(),
  });
  await tools.check(directory!);
  const service = new StudioRenderService(
    f.port,
    new StudioEditorService(f.h.store),
    tools,
    () => directory!,
    f.assets,
  );
  const supervisor = new LocalRenderSupervisor(
    f.port,
    service,
    tools,
    f.assets,
    path.join(f.h.dir, 'runtime', 'render-work'),
    { clock: f.clock, scheduler: f.scheduler },
  );
  return { ...f, tools, service, supervisor };
}
describe.skipIf(!directory)('M07 G3 real local render', () => {
  for (const outputRole of ['video_only', 'audio_bed', 'dialogue_key'] as const)
    it(`application renders ${outputRole} as a managed derived asset`, async () => {
      const f = await realFixture();
      const prepared = await f.service.prepare({ ...f.request(), outputRole }),
        job = await f.service.submit({ specDigest: prepared.specDigest });
      await f.supervisor.processNext();
      const complete = f.service.get({ id: job.id });
      expect(complete.state).toBe('completed');
      const asset = f.h.store.getDerivedManagedAssetStorage(complete.assetId!);
      expect(asset?.mimeType).toBe(outputRole === 'video_only' ? 'video/mp4' : 'audio/wav');
      expect(complete.exportName.endsWith(outputRole === 'video_only' ? '.mp4' : '.wav')).toBe(
        true,
      );
    }, 120000);
  for (const scope of ['shot', 'scene'] as const)
    it(`renders and promotes a real ${scope} end to end`, async () => {
      const f = await realFixture();
      let request = f.request();
      if (scope === 'scene') {
        const base = {
          schemaVersion: 1 as const,
          expectedRevision: 0 as const,
          actorKind: 'fixture' as const,
        };
        f.h.store.editorCreate(
          {
            ...base,
            commandId: 'scene_owner',
            id: 'scene_owner',
            kind: 'owner',
            workspaceId: 'workspace',
            contentId: f.h.content.id,
            scope: 'scene',
            sceneOrder: 1,
            shotId: null,
          },
          'test',
        );
        f.h.store.editorCreate(
          {
            ...base,
            commandId: 'scene_assembly',
            id: 'scene_assembly',
            kind: 'assembly',
            ownerId: 'scene_owner',
            expectedOwnerRevision: 1,
            title: 'Scene',
          },
          'test',
        );
        f.h.store.editorCreate(
          {
            ...base,
            commandId: 'scene_timeline',
            id: 'scene_timeline',
            kind: 'timeline',
            assemblyId: 'scene_assembly',
            expectedAssemblyRevision: 1,
            document: emptyEditorDocument(),
          },
          'test',
        );
        f.h.store.editorCommand(
          {
            schemaVersion: 1,
            commandId: 'scene_insert',
            actorKind: 'fixture',
            timelineId: 'scene_timeline',
            expectedTimelineRevision: 1,
            expectedHistoryCursorId: null,
            operations: [
              {
                kind: 'insertAssemblyRevision',
                child: request.pin,
                destinationFrame: '0',
                targetTracks: [0, 1, 2, 3].map((i) => ({ childTrackId: `track_${i}`, order: i })),
              },
            ],
          },
          'test',
        );
        const head = f.h.store.editorRead({ kind: 'timeline', id: 'scene_timeline' })!,
          snap = head.data.snapshot as Record<string, unknown>;
        request = {
          ...request,
          pin: {
            assemblyId: 'scene_assembly',
            assemblyRevision: Number(snap.assembly_revision),
            timelineId: 'scene_timeline',
            timelineRevision: head.revision,
          },
        };
      }
      const prepared = await f.service.prepare(request),
        job = await f.service.submit({ specDigest: prepared.specDigest });
      await f.supervisor.processNext();
      const complete = f.service.get({ id: job.id });
      expect(complete.state).toBe('completed');
      expect(complete.assetId).not.toBeNull();
      expect(complete.exports).toHaveLength(1);
      const row = f.h.db
        .prepare('SELECT internal_relative_path,sha256 FROM studio_derived_assets WHERE id=?')
        .get(complete.assetId)!;
      const file = await f.assets.managedAssetPath(String(row.internal_relative_path)),
        inspection = await f.tools.inspectRender(directory!, file);
      expect(inspection).toMatchObject({ decodedSamples: 96000, firstAudioTime: 0 });
      expect(inspection.streams[0]?.frames).toBe('60');
      console.info(
        'M07_RENDER_G3_REAL',
        JSON.stringify({
          scope,
          frames: inspection.streams[0]?.frames,
          samples: inspection.decodedSamples,
          assetCount: 1,
        }),
      );
    }, 120000);
  it.skipIf(process.platform !== 'win32')(
    'control-plane process kill leaves fenced private orphan output and one recovery attempt',
    async () => {
      const f = await realFixture();
      const prepared = await f.service.prepare(f.request()),
        job = await f.service.submit({ specDigest: prepared.specDigest });
      const child = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          path.resolve('tests/helpers/render-crash-worker.ts'),
          JSON.stringify({
            db: f.h.dbFile,
            assets: path.join(f.h.dir, 'assets'),
            work: path.join(f.h.dir, 'runtime'),
            directory,
            now: f.clock.now().toISOString(),
          }),
        ],
        { ...mediaSpawnOptions(process.cwd()), stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
      );
      let pid = 0;
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', () => {
          if (!pid) reject(new Error('render worker exited before barrier'));
        });
        child.on('message', (value: unknown) => {
          const m = value as { type: string; renderPid?: number };
          if (m.type === 'rendering' && m.renderPid) {
            pid = m.renderPid;
            resolve();
          } else if (m.type === 'failed' || m.type === 'finished')
            reject(new Error('render worker did not reach kill barrier'));
        });
      });
      const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      child.kill('SIGKILL');
      await ended;
      const alive = () => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      const orphanAliveAfterControlPlaneExit = alive();
      f.clock.advance(RENDER_POLICY.leaseMs + 1);
      await f.supervisor.processNext();
      expect(f.service.get({ id: job.id }).state).toBe('completed');
      expect(
        f.h.db
          .prepare(
            'SELECT state FROM studio_render_attempts WHERE render_job_id=? ORDER BY ordinal',
          )
          .all(job.id),
      ).toEqual([{ state: 'interrupted' }, { state: 'completed' }]);
      expect(
        f.h.db
          .prepare('SELECT COUNT(*) n FROM studio_derived_assets WHERE render_job_id=?')
          .get(job.id),
      ).toEqual({ n: 1 });
      // The orphan is not our child after restart. Observe exit without killing by a stored PID.
      const deadline = Date.now() + 45000;
      await new Promise<void>((resolve, reject) => {
        const observe = () => {
          if (!alive()) {
            resolve();
            return;
          }
          if (Date.now() > deadline) {
            reject(new Error('orphan did not exit within fixture bound'));
            return;
          }
          setImmediate(observe);
        };
        observe();
      });
      console.info(
        'M07_RENDER_G3_CRASH',
        JSON.stringify({
          platform: process.platform,
          orphanAliveAfterControlPlaneExit,
          automaticAttempts: 1,
          derivedRows: 1,
          killedStoredPid: false,
        }),
      );
    },
    120000,
  );
});
