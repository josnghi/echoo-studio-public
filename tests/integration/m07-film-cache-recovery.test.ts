import { readdir } from 'node:fs/promises';
import { describe, it, expect } from 'vitest';
import { filmRenderFixture } from '../helpers/film-render';
import { emptyEditorDocument } from '../helpers/editor';
import type {
  TimelineDocumentV1,
  EditorAssemblyPin,
} from '../../packages/contracts/src/studio-editor';
import type { FilmRenderSpecV1 } from '../../packages/contracts/src/editor-render';
import { LocalRenderTestCrash } from '../../apps/control-plane/src/local-render';
import { StudioRenderError } from '../../packages/contracts/src/studio-render';

describe('M07 Film exact cache lineage and D8 recovery', () => {
  it('a Shot edit changes nothing until Scene and Film pins update; only that Scene gets new part digests', async () => {
    const f = await filmRenderFixture();
    try {
      const shot = f.h.head(),
        shotPin: EditorAssemblyPin = {
          assemblyId: 'assembly',
          assemblyRevision: 1,
          timelineId: 'timeline',
          timelineRevision: shot.revision,
        },
        shotDoc = shot.data.document as TimelineDocumentV1;
      const owner = f.h.store.editorRead({ kind: 'owner', id: 'film_render_scene_owner' })!;
      f.h.store.editorCreate(
        {
          ...f.h.base,
          kind: 'assembly',
          id: 'cache_scene',
          commandId: 'cache_scene',
          ownerId: owner.id,
          expectedOwnerRevision: owner.revision,
          title: 'Pinned Shot Scene',
        },
        'cache_fixture',
      );
      f.h.store.editorCreate(
        {
          ...f.h.base,
          kind: 'timeline',
          id: 'cache_scene_timeline',
          commandId: 'cache_scene_timeline',
          assemblyId: 'cache_scene',
          expectedAssemblyRevision: 1,
          document: emptyEditorDocument(),
        },
        'cache_fixture',
      );
      f.edit('cache_scene_timeline', [
        {
          kind: 'insertAssemblyRevision',
          child: shotPin,
          destinationFrame: '0',
          targetTracks: shotDoc.tracks.map((track, index) => ({
            childTrackId: track.id,
            order: index,
          })),
        },
      ]);
      const scenePin: EditorAssemblyPin = {
        assemblyId: 'cache_scene',
        assemblyRevision: 1,
        timelineId: 'cache_scene_timeline',
        timelineRevision: 2,
      };
      f.edit(f.film.timelineId, [
        { kind: 'insertSceneRef', refId: 'cache_ref', pin: scenePin, startFrame: '60' },
      ]);
      const first = await f.service.prepare(f.request()),
        initial = f.port.getRenderSpec(first.specDigest) as FilmRenderSpecV1,
        job = await f.service.submit({ specDigest: first.specDigest });
      expect((await f.service.submit({ specDigest: first.specDigest })).id).toBe(job.id);
      expect((await f.service.prepare(f.request())).specDigest).toBe(first.specDigest);
      f.h.command([
        {
          kind: 'setFit',
          clipId: shotDoc.clips[0]!.id,
          fit: { mode: 'crop', crop: { x: 0, y: 0, width: 0.8, height: 1 }, background: '#000000' },
        },
      ]);
      expect((await f.service.prepare(f.request())).specDigest).toBe(first.specDigest);
      const scene = f.h.store.editorRead({ kind: 'timeline', id: scenePin.timelineId })!.data
        .document as TimelineDocumentV1;
      f.edit(scenePin.timelineId, [
        {
          kind: 'updateFromShot',
          compositionGroupId: scene.compositionGroups[0]!.id,
          oldChild: shotPin,
          newChild: { ...shotPin, timelineRevision: f.h.head().revision },
        },
      ]);
      expect((await f.service.prepare(f.request())).specDigest).toBe(first.specDigest);
      f.edit(f.film.timelineId, [
        {
          kind: 'updateSceneRefPin',
          refId: 'cache_ref',
          oldPin: scenePin,
          newPin: { ...scenePin, timelineRevision: 3 },
        },
      ]);
      const changed = await f.service.prepare(f.request()),
        next = f.port.getRenderSpec(changed.specDigest) as FilmRenderSpecV1;
      expect(changed.specDigest).not.toBe(first.specDigest);
      expect(next.parts.slice(0, 2)).toEqual(initial.parts.slice(0, 2));
      expect(
        next.parts.slice(2).every((part, i) => part.digest !== initial.parts[i + 2]!.digest),
      ).toBe(true);
    } finally {
      f.h.close();
    }
  });
  for (const stage of ['part', 'final'] as const)
    it(`restart after ${stage} blob write reuses the verified D8 output and cannot pre-promote a Film`, async () => {
      const f = await filmRenderFixture();
      try {
        const job = await f.submit(),
          worker = f.supervisor();
        if (stage === 'final') {
          await worker.processNext();
          await worker.processNext();
        }
        const crash = f.supervisor({
          barrierForTesting: (phase, claim) => {
            if (phase === 'afterBlob' && (stage === 'part' || claim.jobId === job.id))
              throw new LocalRenderTestCrash('synthetic D8 crash');
          },
        });
        await expect(crash.processNext()).rejects.toBeInstanceOf(LocalRenderTestCrash);
        expect(
          f.h.db.prepare('SELECT id FROM studio_derived_assets WHERE render_job_id=?').all(job.id),
        ).toEqual([]);
        expect(
          f.h.db
            .prepare(
              'SELECT e.* FROM studio_render_exports e JOIN studio_derived_assets d ON d.id=e.asset_id WHERE d.render_job_id=?',
            )
            .all(job.id),
        ).toEqual([]);
        const encoded = f.tools.renderRequests.length;
        f.clock.advance(600000);
        expect(f.port.recoverRenders()).toBe(1);
        const resume = f.supervisor();
        expect(await resume.processNext()).toBe(true);
        expect(f.tools.renderRequests).toHaveLength(encoded);
        for (let i = 0; i < 5 && f.port.getRenderJob(job.id)!.state !== 'completed'; i++)
          await resume.processNext();
        expect(f.port.getRenderJob(job.id)!.state).toBe('completed');
        expect(await readdir(f.workRoot)).toEqual([]);
        const asset = f.port.getRenderJob(job.id)!.assetId!;
        expect(
          f.h.db
            .prepare('SELECT use_id FROM studio_derived_asset_sources WHERE derived_asset_id=?')
            .all(asset),
        ).toHaveLength(2);
      } finally {
        f.h.close();
      }
    });
  it('a later part failure retains the completed first part on explicit retry', async () => {
    const f = await filmRenderFixture();
    try {
      const job = await f.submit(),
        spec = f.port.getRenderSpec(job.specDigest) as FilmRenderSpecV1,
        worker = f.supervisor();
      await worker.processNext();
      const good = f.port.renderPartAsset(spec.parts[0]!.digest, 'video_only')!;
      f.tools.beforeRender = async () => {
        throw new StudioRenderError('render_process_failed');
      };
      await worker.processNext();
      f.port.recoverRenders();
      const failed = f.port.getRenderJob(job.id)!;
      expect(failed.state).toBe('failed');
      f.tools.beforeRender = undefined;
      f.service.retryLocal({ id: job.id, expectedRevision: failed.revision });
      await worker.processNext();
      await worker.processNext();
      expect(f.port.getRenderJob(job.id)!.state).toBe('completed');
      expect(f.port.renderPartAsset(spec.parts[0]!.digest, 'video_only')!.assetId).toBe(
        good.assetId,
      );
      expect(f.tools.renderRequests).toHaveLength(4);
    } finally {
      f.h.close();
    }
  });
  for (const stage of ['part', 'final'] as const)
    it(
      'Film cancellation during ' + stage + ' encoding prevents promotion and removes the attempt',
      async () => {
        const f = await filmRenderFixture();
        try {
          const job = await f.submit(),
            worker = f.supervisor();
          if (stage === 'final') {
            await worker.processNext();
            await worker.processNext();
          }
          f.tools.beforeRender = async () => {
            const current = f.port.getRenderJob(job.id)!;
            f.service.cancel({ id: job.id, expectedRevision: current.revision });
          };
          await worker.processNext();
          expect(f.port.getRenderJob(job.id)!.state).toBe('cancelled');
          expect(f.port.getRenderJob(job.id)!.assetId).toBeNull();
          expect(await readdir(f.workRoot)).toEqual([]);
          expect(
            f.h.db
              .prepare('SELECT id FROM studio_derived_assets WHERE render_job_id=?')
              .all(job.id),
          ).toEqual([]);
        } finally {
          f.h.close();
        }
      },
    );
  it('cancelling one Film during a shared running part preserves the other Film dependency', async () => {
    const f = await filmRenderFixture();
    try {
      const one = await f.submit(),
        other = f.createFilm('Shared running part'),
        two = await f.submit(other),
        worker = f.supervisor();
      let cancelled = false;
      f.tools.beforeRender = async () => {
        if (cancelled) return;
        cancelled = true;
        const current = f.port.getRenderJob(one.id)!;
        f.service.cancel({ id: one.id, expectedRevision: current.revision });
      };
      for (let i = 0; i < 5; i++) if (!(await worker.processNext())) break;
      expect(f.port.getRenderJob(one.id)!.state).toBe('cancelled');
      expect(f.port.getRenderJob(two.id)!.state).toBe('completed');
      expect(f.tools.renderRequests).toHaveLength(3);
      expect(await readdir(f.workRoot)).toEqual([]);
    } finally {
      f.h.close();
    }
  });
});
