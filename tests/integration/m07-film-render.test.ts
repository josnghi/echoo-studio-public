import { readFile, writeFile, readdir } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { filmRenderFixture } from '../helpers/film-render';
import {
  isFilmRenderSpec,
  type FilmRenderSpecV1,
} from '../../packages/contracts/src/editor-render';
import { StudioRenderError } from '../../packages/contracts/src/studio-render';
import { canonicalEditorJson, editorSha256 } from '../../packages/domain/src/editor-canonical';

type Fixture = Awaited<ReturnType<typeof filmRenderFixture>>;
const fixtures: Fixture[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) f.h.close();
});
async function fixture() {
  const f = await filmRenderFixture();
  fixtures.push(f);
  return f;
}
const count = (f: Fixture, table: string) =>
  (f.h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
async function finish(f: Fixture) {
  const supervisor = f.supervisor();
  for (let i = 0; i < 30; i++) if (!(await supervisor.processNext())) return;
  throw Error('Unbounded synthetic render queue');
}
describe('M07 staged Film repository and supervisor (synthetic media tooling, real SQLite/assets)', () => {
  it('preflight writes nothing; prepare atomically persists normal Scene parts and exact immutable associations', async () => {
    const f = await fixture(),
      before = f.h.snapshot(),
      preflight = await f.service.preflight({ pin: f.pin() });
    expect(preflight.ready).toBe(true);
    expect(Number(preflight.estimatedDiskBytes)).toBeGreaterThan(0);
    expect(f.h.snapshot()).toEqual(before);
    const prepared = await f.service.prepare(f.request()),
      spec = f.port.getRenderSpec(prepared.specDigest)!;
    expect(isFilmRenderSpec(spec)).toBe(true);
    const film = spec as FilmRenderSpecV1;
    expect(film.parts.map((p) => p.role)).toEqual(['video_only', 'audio_bed']);
    expect(count(f, 'studio_render_specs')).toBe(3);
    const rows = f.h.db
      .prepare(
        'SELECT part_role,part_spec_digest FROM studio_film_render_spec_parts ORDER BY ordinal',
      )
      .all();
    expect(rows).toEqual(
      film.parts.map((p) => ({ part_role: p.role, part_spec_digest: p.digest })),
    );
    expect(() =>
      f.h.db.prepare('UPDATE studio_film_render_spec_parts SET ordinal=ordinal+10').run(),
    ).toThrow();
    expect(() => f.h.db.prepare('DELETE FROM studio_film_render_spec_parts').run()).toThrow();
    const after = f.h.snapshot();
    await f.service.prepare(f.request());
    expect(f.h.snapshot()).toEqual(after);
    for (const part of film.parts) {
      const stored = f.port.getRenderSpec(part.digest)!;
      expect(stored.ownerScope).toBe('scene');
      expect(stored.renderRange).toEqual({ startFrame: '0', endFrame: '60' });
      expect(editorSha256(stored)).toBe(part.digest);
    }
  });
  it('a Film stays queued while parts run, then promotes with exact derived lineage and only the final export', async () => {
    const f = await fixture(),
      job = await f.submit(),
      supervisor = f.supervisor();
    expect(job.partProgress).toEqual({
      completedFrames: 0,
      totalFrames: 120,
      completedParts: 0,
      totalParts: 2,
    });
    expect(await supervisor.processNext()).toBe(true);
    expect(f.port.getRenderJob(job.id)!.state).toBe('queued');
    expect(f.port.getRenderJob(job.id)!.partProgress!.completedParts).toBe(1);
    expect(await supervisor.processNext()).toBe(true);
    expect(f.port.getRenderJob(job.id)!.state).toBe('queued');
    expect(f.port.getRenderJob(job.id)!.partProgress!.completedParts).toBe(2);
    expect(await supervisor.processNext()).toBe(true);
    const completed = f.port.getRenderJob(job.id)!;
    expect(completed.state).toBe('completed');
    expect(completed.progressFrame).toBe(180);
    expect(completed.frameCount).toBe('180');
    expect(f.tools.renderRequests).toHaveLength(3);
    const lineage = f.h.db
      .prepare(
        'SELECT source_kind,source_derived_asset_id FROM studio_derived_asset_sources WHERE derived_asset_id=? ORDER BY use_id',
      )
      .all(completed.assetId);
    expect(lineage).toHaveLength(2);
    expect(
      lineage.every((r) => r.source_kind === 'derived_asset' && r.source_derived_asset_id !== null),
    ).toBe(true);
    const exported = f.h.db
      .prepare(
        'SELECT DISTINCT d.render_job_id FROM studio_render_exports e JOIN studio_derived_assets d ON d.id=e.asset_id',
      )
      .all();
    expect(exported.every((r) => r.render_job_id === job.id)).toBe(true);
    expect(f.port.listRenderJobs('film_render_scene_owner')).toEqual([]);
    expect(await readdir(f.workRoot)).toEqual([]);
  });
  it('a different Film reuses every completed matching part and only runs its own final stage', async () => {
    const f = await fixture();
    await f.submit();
    await finish(f);
    const second = f.createFilm('Another Film'),
      job = await f.submit(second);
    expect(job.partProgress!.completedParts).toBe(2);
    await finish(f);
    expect(f.tools.renderRequests).toHaveLength(4);
    expect(f.port.getRenderJob(job.id)!.state).toBe('completed');
    expect(count(f, 'studio_render_jobs')).toBe(4);
  });
  it('Film cancellation keeps shared parts, cancels unshared parts and retry requeues only incomplete dependencies', async () => {
    const f = await fixture(),
      one = await f.submit(),
      other = f.createFilm('Shared'),
      two = await f.submit(other),
      spec = f.port.getRenderSpec(one.specDigest) as FilmRenderSpecV1;
    f.service.cancel({ id: one.id, expectedRevision: one.revision });
    for (const part of spec.parts)
      expect(f.port.findRenderJob(part.digest, 'part')!.state).toBe('queued');
    f.service.cancel({ id: two.id, expectedRevision: two.revision });
    for (const part of spec.parts)
      expect(f.port.findRenderJob(part.digest, 'part')!.state).toBe('cancelled');
    const cancelled = f.port.getRenderJob(two.id)!;
    f.service.retryLocal({ id: two.id, expectedRevision: cancelled.revision });
    for (const part of spec.parts)
      expect(f.port.findRenderJob(part.digest, 'part')!.state).toBe('queued');
    await finish(f);
    expect(f.port.getRenderJob(one.id)!.state).toBe('cancelled');
    expect(f.port.getRenderJob(two.id)!.state).toBe('completed');
    expect(f.tools.renderRequests).toHaveLength(3);
  });
  it('part failure fails the queued Film with render_part_failed; explicit retry preserves good parts', async () => {
    const f = await fixture(),
      job = await f.submit(),
      supervisor = f.supervisor();
    f.tools.beforeRender = async () => {
      throw new StudioRenderError('render_process_failed');
    };
    await supervisor.processNext();
    f.port.recoverRenders();
    expect(f.port.getRenderJob(job.id)!.state).toBe('failed');
    expect(f.port.getRenderJob(job.id)!.safeErrorCode).toBe('render_part_failed');
    f.tools.beforeRender = undefined;
    const failed = f.port.getRenderJob(job.id)!;
    f.service.retryLocal({ id: job.id, expectedRevision: failed.revision });
    await finish(f);
    expect(f.port.getRenderJob(job.id)!.state).toBe('completed');
  });
  it('re-hashes part bytes after beforePromotion and refuses tampering without final asset or lineage', async () => {
    const f = await fixture(),
      job = await f.submit(),
      spec = f.port.getRenderSpec(job.specDigest) as FilmRenderSpecV1,
      supervisor = f.supervisor();
    await supervisor.processNext();
    await supervisor.processNext();
    const part = f.port.renderPartAsset(spec.parts[0]!.digest, spec.parts[0]!.role)!,
      file = await f.assets.managedAssetPath(part.internalRelativePath),
      bytes = await readFile(file);
    const final = f.supervisor({
      barrierForTesting: async (phase, claim) => {
        if (phase === 'beforePromotion' && claim.jobId === job.id)
          await writeFile(file, Buffer.from('corrupted fixture'));
      },
    });
    await final.processNext();
    const failed = f.port.getRenderJob(job.id)!;
    expect(failed.state).toBe('failed');
    expect(failed.safeErrorCode).toBe('render_part_failed');
    expect(failed.assetId).toBeNull();
    expect(count(f, 'studio_derived_assets')).toBe(2);
    await writeFile(file, bytes);
    f.service.retryLocal({ id: job.id, expectedRevision: failed.revision });
    await finish(f);
    expect(f.port.getRenderJob(job.id)!.state).toBe('completed');
    expect(f.tools.renderRequests).toHaveLength(4);
  });
  it('missing association rows are refused rather than repaired', async () => {
    const f = await fixture(),
      prepared = await f.service.prepare(f.request()),
      spec = f.port.getRenderSpec(prepared.specDigest) as FilmRenderSpecV1,
      altered = { ...spec, qcProfileDigest: 'c'.repeat(64) },
      digest = editorSha256(altered);
    f.h.db
      .prepare('INSERT INTO studio_render_specs VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        digest,
        spec.projectId,
        spec.workspaceId,
        spec.ownerId,
        spec.contentId,
        spec.assemblyId,
        spec.assemblyRevision,
        spec.timelineId,
        spec.timelineRevision,
        spec.outputRole,
        canonicalEditorJson(altered),
        '2026-10-24T00:00:00.000Z',
      );
    expect(() => f.port.getRenderSpec(digest)).toThrowError(
      expect.objectContaining({ code: 'render_spec_invalid' }),
    );
    expect(() => f.port.prepareRender(altered, canonicalEditorJson(altered), digest)).toThrowError(
      expect.objectContaining({ code: 'render_spec_invalid' }),
    );
  });
  it('the lease fence rejects an expired Film attempt and unlisted part assets before any promotion write', async () => {
    const f = await fixture(),
      job = await f.submit(),
      supervisor = f.supervisor();
    await supervisor.processNext();
    await supervisor.processNext();
    const claim = f.port.claimRender('first', 1000)!;
    expect(claim.jobId).toBe(job.id);
    f.port.renderValidating(claim);
    const asset = {
        assetId: 'unpromoted',
        sha256: 'a'.repeat(64),
        mimeType: 'video/mp4',
        sizeBytes: 24,
        internalRelativePath: 'synthetic/unpromoted.mp4',
        createdAt: '2026-10-24T00:00:00.000Z',
      },
      before = count(f, 'studio_derived_assets');
    expect(() => f.port.promoteRender(claim, asset, () => undefined, [])).toThrowError(
      expect.objectContaining({ code: 'render_part_failed' }),
    );
    expect(count(f, 'studio_derived_assets')).toBe(before);
    f.clock.advance(1001);
    f.port.recoverRenders();
    expect(() => f.port.promoteRender(claim, asset, () => undefined, [])).toThrowError(
      expect.objectContaining({ code: 'render_lease_lost' }),
    );
    expect(count(f, 'studio_derived_assets')).toBe(before);
  });
});
