import { resetImmutableEditorRevisions } from '../../packages/persistence/src/editor-revision-cache';
import { measureFilmResponsiveness } from '../helpers/film-heartbeat';
import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SQLInputValue } from 'node:sqlite';
import { describe, it, expect } from 'vitest';
import { filmRenderFixture } from '../helpers/film-render';
import type { EditorAssemblyPin, FilmDocumentV1 } from '../../packages/contracts/src/studio-editor';
import { canonicalEditorJson, editorSha256 } from '../../packages/domain/src/editor-canonical';
import { evaluateRenderProfile } from '../../packages/domain/src/render-profile';
import { LOCAL_RENDER_COMPILER_VERSION } from '../../packages/domain/src/local-render-compiler';
import { compileFilmRender } from '../../packages/domain/src/film-render-compiler';
import {
  FILM_STRUCTURAL_CANDIDATE_MAX,
  FILM_PUBLISHED_RENDER_REF_LIMIT,
} from '../../packages/domain/src/film-render';

describe('M07 Film structural scale on the real repository (no encoding)', () => {
  const count = Number(process.env.ECHOO_FILM_STRUCTURAL_REFS ?? FILM_STRUCTURAL_CANDIDATE_MAX);
  it(`${count} distinct pins: cold plan bounds, one live attempt, complete lineage and bounded restart recovery`, async () => {
    const f = await filmRenderFixture(),
      db = f.h.db;
    try {
      const copy = (
        table: string,
        where: string,
        values: SQLInputValue[],
        overrides: Record<string, SQLInputValue>,
      ) => {
        const rows = db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...values) as Array<
          Record<string, SQLInputValue>
        >;
        if (!rows.length) throw Error(`Missing scale seed ${table}`);
        for (const row of rows) {
          const record = { ...row, ...overrides },
            columns = Object.keys(record);
          db.prepare(
            `INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
          ).run(...columns.map((c) => record[c]!));
        }
      };
      const pins: EditorAssemblyPin[] = [];
      // Clone valid immutable fixture snapshots with FK/039 triggers enabled. Each Scene pin is
      // distinct; media content is intentionally shared. The product builder/supervisor remain unchanged;
      // above published readiness the structural fixture uses private persistence prepare/submit/retry.
      db.exec('BEGIN IMMEDIATE');
      try {
        for (let i = 0; i < count; i++) {
          const assemblyId = `scale_a_${i}`,
            timelineId = `scale_t_${i}`;
          copy('studio_assemblies', 'id=?', ['film_render_scene_assembly'], {
            id: assemblyId,
            ordinal: i + 2,
            title: `Scale Scene ${i}`,
          });
          copy('studio_timelines', 'id=?', ['film_render_scene_timeline'], {
            id: timelineId,
            assembly_id: assemblyId,
            history_cursor_id: null,
          });
          copy(
            'studio_timeline_revisions',
            'timeline_id=? AND revision=2',
            ['film_render_scene_timeline'],
            { timeline_id: timelineId, assembly_id: assemblyId },
          );
          copy(
            'studio_timeline_revision_sources',
            'timeline_id=? AND timeline_revision=2',
            ['film_render_scene_timeline'],
            { timeline_id: timelineId },
          );
          pins.push({ assemblyId, assemblyRevision: 1, timelineId, timelineRevision: 2 });
        }
        const document = f.h.store.editorRead({ kind: 'film', id: f.film.timelineId })!.data
          .document as FilmDocumentV1;
        document.refs = pins.map((pin, i) => ({
          refId: `scale_ref_${i}`,
          pin,
          startFrame: String(i * 60),
        }));
        db.prepare('INSERT INTO studio_timeline_revisions VALUES (?,2,?,1,?,?,?)').run(
          f.film.timelineId,
          f.film.assemblyId,
          canonicalEditorJson(document),
          editorSha256(document),
          '2026-10-25T00:00:00.000Z',
        );
        const insert = db.prepare(
          'INSERT INTO studio_film_revision_refs VALUES (?,2,?,?,?,?,?,?,?)',
        );
        for (const [i, ref] of document.refs.entries())
          insert.run(
            f.film.timelineId,
            ref.refId,
            i,
            Number(ref.startFrame),
            ref.pin.assemblyId,
            1,
            ref.pin.timelineId,
            2,
          );
        db.prepare('UPDATE studio_timelines SET revision=2 WHERE id=?').run(f.film.timelineId);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      const document = f.h.store.editorRead({ kind: 'timeline', id: f.film.timelineId })!.data
          .document as FilmDocumentV1,
        profile = evaluateRenderProfile(document.output, 'auto').preset!;
      await f.tools.checkReadOnly('D:\\configured-tools');
      const identity = await f.tools.verify('D:\\configured-tools');
      const toolchain = {
        compilerVersion: LOCAL_RENDER_COMPILER_VERSION,
        ffmpegVersion: identity.ffmpeg.version,
        ffprobeVersion: identity.ffprobe.version,
        binaryDigests: { ffmpeg: identity.ffmpeg.sha256, ffprobe: identity.ffprobe.sha256 },
        buildConfiguration: [`configuration_${editorSha256(identity.buildConfiguration)}`],
        encoderImplementation: 'libx264',
        platformProfile: 'windows_x64_software',
      };
      const readTimes: Record<string, { ms: number; calls: number }> = {},
        read = f.h.store.editorRead.bind(f.h.store);
      f.h.store.editorRead = (input) => {
        const t = performance.now();
        try {
          return read(input);
        } finally {
          const v = (readTimes[input.kind] ??= { ms: 0, calls: 0 });
          v.ms += performance.now() - t;
          v.calls++;
        }
      };
      const pin = f.pin();
      resetImmutableEditorRevisions();
      (f.port as unknown as { statements: Map<string, unknown> }).statements.clear();
      const started = performance.now(),
        built = await f.editor.buildFilmRenderSpec(
          pin,
          toolchain,
          profile,
          editorSha256({ profile: 'm07_structural_qc', version: 1 }),
        ),
        plan = compileFilmRender(
          built.spec,
          Object.fromEntries(built.spec.parts.map((p, i) => [p.digest, i])),
          {},
        ),
        planMs = performance.now() - started;
      const metrics = {
        refs: count,
        documentBytes: Buffer.byteLength(canonicalEditorJson(document)),
        specBytes: built.canonicalBytes.length,
        partAssociations: built.spec.parts.length,
        planMs,
        readTimes,
        identityStats: built.identityStats,
        cold: true,
        argvChars: plan.arguments.join(' ').length,
        inputCount: plan.inputCount,
        estimatedDiskBytes: built.estimatedDiskBytes,
      };
      await writeFile(
        path.resolve('tmp/wave2-structural-repository.json'),
        JSON.stringify(metrics, null, 2),
      );
      expect([300, 500, 1000, 2000]).toContain(count);
      expect(FILM_STRUCTURAL_CANDIDATE_MAX).toBeGreaterThanOrEqual(count);
      expect(planMs).toBeLessThanOrEqual(2000);
      expect(built.canonicalBytes.length).toBeLessThanOrEqual(1048576);
      expect(built.spec.parts).toHaveLength(count * 2);
      expect(plan.arguments.join(' ').length).toBeLessThanOrEqual(8000);
      expect(plan.inputCount).toBe(2);
      // Above published readiness this is deliberately a structural persistence/scheduler fixture.
      // The same application builder above validates every pin; public preflight is proven to refuse
      // these Films in m07-film-render-readiness. No product route bypasses the limit.
      const prepared =
        count <= FILM_PUBLISHED_RENDER_REF_LIMIT
          ? await f.service.prepare(f.request())
          : (() => {
              f.port.prepareRender(
                built.spec,
                new TextDecoder().decode(built.canonicalBytes),
                built.digest,
                built.partSpecs,
                built.preparedPartBytes,
                built.canonicalIdentity,
              );
              return { specDigest: built.digest };
            })();
      expect(prepared.specDigest).toBe(built.digest);
      const job =
        count <= FILM_PUBLISHED_RENDER_REF_LIMIT
          ? await f.service.submit({ specDigest: prepared.specDigest })
          : f.port.submitRender(prepared.specDigest, () => f.service.assertSources(built.spec));
      expect(
        (
          db.prepare('SELECT COUNT(*) AS n FROM studio_film_render_spec_parts').get() as {
            n: number;
          }
        ).n,
      ).toBe(count * 2);
      expect(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM studio_render_jobs WHERE purpose='part' AND state='queued'",
            )
            .get() as { n: number }
        ).n,
      ).toBe(count * 2);
      const claimAtFullQueue = await measureFilmResponsiveness(async () =>
        f.port.claimRender('full_queue_measurement', 1000),
      );
      expect(claimAtFullQueue.result).not.toBeNull();
      expect(claimAtFullQueue.metrics.longestSyncMs).toBeLessThanOrEqual(250);
      f.clock.advance(1001);
      expect(f.port.recoverRenders()).toBe(1);
      let cancelledPart = false;
      const cancellation = f.supervisor({
        barrierForTesting: async (phase, claim) => {
          if (phase === 'beforeSpawn' && !cancelledPart) {
            expect((await readdir(f.workRoot)).length).toBe(1);
            const part = f.port.getRenderJob(claim.jobId)!;
            f.port.cancelRender(part.id, part.revision);
            cancelledPart = true;
          }
        },
      });
      await cancellation.processNext();
      expect(cancelledPart).toBe(true);
      expect(await readdir(f.workRoot)).toEqual([]);
      f.port.recoverRenders();
      const failedForPart = f.port.getRenderJob(job.id)!;
      expect(failedForPart.state).toBe('failed');
      if (count <= FILM_PUBLISHED_RENDER_REF_LIMIT)
        f.service.retryLocal({ id: job.id, expectedRevision: failedForPart.revision });
      else f.port.retryRender(job.id, failedForPart.revision);
      let liveMax = 0;
      f.tools.beforeRender = async () => {
        const live = (await readdir(f.workRoot)).length;
        liveMax = Math.max(liveMax, live);
        expect(live).toBe(1);
      };
      const supervisor = f.supervisor();
      await supervisor.processNext();
      expect(await readdir(f.workRoot)).toEqual([]);
      const measuredClaim = await measureFilmResponsiveness(async () =>
        f.port.claimRender('before_restart', 1000),
      );
      const claim = measuredClaim.result!;
      expect(measuredClaim.metrics.longestSyncMs).toBeLessThanOrEqual(250);
      expect(f.port.claimRender('cannot_share_lane', 1000)).toBeNull();
      f.clock.advance(1001);
      const recoveryStart = performance.now();
      expect(f.port.recoverRenders()).toBe(1);
      const recoveryMs = performance.now() - recoveryStart;
      expect(recoveryMs).toBeLessThanOrEqual(5000);
      for (let i = 0; i < count * 2 + 2; i++) {
        if (!(await supervisor.processNext())) break;
      }
      const completed = f.port.getRenderJob(job.id)!;
      expect(completed.state).toBe('completed');
      expect(liveMax).toBe(1);
      expect(await readdir(f.workRoot)).toEqual([]);
      const rows = db
        .prepare('SELECT source_kind FROM studio_derived_asset_sources WHERE derived_asset_id=?')
        .all(completed.assetId);
      expect(rows).toHaveLength(count * 2);
      expect(rows.every((r) => r.source_kind === 'derived_asset')).toBe(true);
      expect(f.port.getRenderJob(claim.jobId)!.state).toBe('completed');
      await writeFile(
        path.resolve('tmp/wave2-structural-repository.json'),
        JSON.stringify(
          {
            ...metrics,
            claim: measuredClaim.metrics,
            claimAtFullQueue: claimAtFullQueue.metrics,
            queuedPartsAtClaim: count * 2,
            cancellationDirectoryRemoved: true,
            listFileSizes: f.tools.listFileSizes,
            recoveryMs,
            liveMax,
            lineageRows: rows.length,
            completed: true,
            encoded: false,
            tooling: 'synthetic',
          },
          null,
          2,
        ),
      );
    } finally {
      f.h.close();
    }
  }, 600000);
});
