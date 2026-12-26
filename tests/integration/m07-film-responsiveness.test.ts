import { filmPhase } from '../../packages/application/src/film-work';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { filmScaleFixture } from '../helpers/film-render-scale';
import { measureFilmResponsiveness } from '../helpers/film-heartbeat';
import { resetImmutableEditorRevisions } from '../../packages/persistence/src/editor-revision-cache';
import type { RenderClaim } from '../../packages/contracts/src/studio-render';

describe('M07 completion independent Film heartbeat', () => {
  it('detects a deliberate 400 ms synchronous block', async () => {
    const measured = await measureFilmResponsiveness(async () =>
      filmPhase('control.sync400', () => {
        const until = performance.now() + 400;
        while (performance.now() < until) {
          /* negative control */
        }
      }),
    );
    await writeFile(
      path.resolve('tmp/wave2-b1-meter-control.json'),
      JSON.stringify(measured.metrics, null, 2),
    );
    expect(measured.metrics.longestSyncMs).toBeGreaterThanOrEqual(390);
    expect(measured.metrics.monitorMaxMs).toBeGreaterThanOrEqual(390);
  });
  const count = Number(process.env.ECHOO_FILM_STRUCTURAL_REFS ?? 300);
  it(`${count} refs: prepare cold in an independent fixture`, async () => {
    const f = await filmScaleFixture(count);
    try {
      const request = f.request();
      resetImmutableEditorRevisions();
      const measured = await measureFilmResponsiveness(() => f.service.prepare(request));
      await writeFile(
        path.resolve(`tmp/wave2-b1-prepare-cold-${count}.json`),
        JSON.stringify(measured.metrics, null, 2),
      );
      expect(measured.metrics.longestSyncMs).toBeLessThanOrEqual(250);
    } finally {
      f.h.close();
    }
  }, 120000);
  for (const mode of ['cold', 'ui_order'] as const)
    it(`${count} refs ${mode}: preflight/prepare/submit/read/claim/promotion yield to the independent heartbeat`, async () => {
      const f = await filmScaleFixture(count),
        rows: Record<string, unknown> = {};
      const cold = () => {
        if (mode === 'cold') {
          resetImmutableEditorRevisions();
          (f.port as unknown as { statements: Map<string, unknown> }).statements.clear();
        }
      };
      try {
        const request = f.request();
        resetImmutableEditorRevisions();
        const preflight = await measureFilmResponsiveness(() =>
          f.service.preflight({ pin: request.pin, outputRole: request.outputRole }),
        );
        rows.preflight = preflight.metrics;
        expect(preflight.result.ready).toBe(true);
        cold();
        const prepared = await measureFilmResponsiveness(() => f.service.prepare(request));
        rows.prepare = prepared.metrics;
        cold();
        const submit = await measureFilmResponsiveness(() =>
          f.service.submit({ specDigest: prepared.result.specDigest }),
        );
        rows.submit = submit.metrics;
        cold();
        const read = await measureFilmResponsiveness(() =>
          f.editor.read({ kind: 'film', id: f.film.timelineId }),
        );
        rows.read = read.metrics;
        cold();
        const claim = await measureFilmResponsiveness(async () =>
          f.port.claimRender('responsiveness', 1000),
        );
        rows.claim = claim.metrics;
        expect(claim.result).not.toBeNull();
        f.clock.advance(1001);
        f.port.recoverRenders();
        const promote = f.port.promoteRender.bind(f.port);
        f.port.promoteRender = (...args) => {
          const start = performance.now();
          try {
            return promote(...args);
          } finally {
            if (args[0].jobId === submit.result.id)
              rows.promotionTransaction = { wallMs: performance.now() - start };
          }
        };
        let finalClaim: RenderClaim | undefined;
        const supervisor = f.supervisor({
          barrierForTesting: (_phase, claim) => {
            if (claim.jobId === submit.result.id) finalClaim = claim;
          },
        });
        for (let i = 0; i < count * 2; i++) expect(await supervisor.processNext()).toBe(true);
        cold();
        const promotion = await measureFilmResponsiveness(() => supervisor.processNext());
        rows.promotion = promotion.metrics;
        expect(finalClaim?.jobId).toBe(submit.result.id);
        expect(f.port.getRenderJob(submit.result.id)!.state).toBe('completed');
        await writeFile(
          path.resolve(`tmp/wave2-b2-heartbeat-${mode}-${count}.json`),
          JSON.stringify({ refs: count, operations: rows }, null, 2),
        );
        for (const [name, row] of Object.entries(rows))
          if (name !== 'promotionTransaction') {
            expect((row as { longestSyncMs: number }).longestSyncMs, name).toBeLessThanOrEqual(250);
            if (count === 300)
              for (const phase of (row as { phases: Array<{ label: string; ms: number }> }).phases)
                if (phase.label === 'film.canonical')
                  expect(phase.ms, 'final Film canonical serialization').toBeLessThan(100);
          }
      } finally {
        await writeFile(
          path.resolve(`tmp/wave2-b2-heartbeat-${mode}-${count}.json`),
          JSON.stringify({ refs: count, operations: rows }, null, 2),
        );
        f.h.close();
      }
    }, 600000);
});
