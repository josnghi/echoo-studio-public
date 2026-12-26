import { describe, it, expect } from 'vitest';
import { renderBrowserOperations } from '../../packages/contracts/src/studio-render';
import { BrowserControlPlaneClient } from '../../packages/loopback-transport/src/browser-client/index';
import { renderBrowserFixture } from '../helpers/render-browser';
import { rawLoopbackRequest } from '../helpers/studio';

describe('M07 render browser principal routes', () => {
  it('rejects bearer before body parsing, missing session, Origin or CSRF for every operation', async () => {
    const f = await renderBrowserFixture();
    try {
      for (const operation of renderBrowserOperations) {
        const bearer = await rawLoopbackRequest(f.server, {
          path: `/__echoo/local/v1/render/${operation}`,
          method: 'POST',
          headers: { Authorization: 'Bearer nonsecret_fixture' },
          body: '{malformed',
        });
        expect(bearer.status).toBe(403);
        expect((JSON.parse(bearer.body) as { error: { code: string } }).error.code).toBe(
          'LOCAL_ACTION_PRINCIPAL_REJECTED',
        );
        for (const headers of [
          { Cookie: '' },
          { Origin: 'http://untrusted.invalid' },
          { 'X-Echoo-CSRF': '' },
        ])
          expect((await f.post(operation, {}, headers)).status).toBe(403);
      }
      expect(f.calls).toBe(0);
    } finally {
      await f.close();
    }
  });
  it('aborts the render list fetch and preserves the abort reason', async () => {
    const controller = new AbortController();
    const reason = new Error('history request timed out');
    const client = new BrowserControlPlaneClient({
      fetchImplementation: async (url, init) => {
        expect(init?.signal).toBe(controller.signal);
        if (url === '/__echoo/ui/session') {
          return Response.json({
            contractVersion: 1,
            csrfToken: 'render-fixture'.repeat(4),
            expiresAt: '2030-01-01T00:00:00Z',
          });
        }
        expect(url).toBe('/__echoo/local/v1/render/list');
        controller.abort(reason);
        init?.signal?.throwIfAborted();
        throw new Error('expected an aborted fetch');
      },
    });
    await expect(client.render.list({ ownerId: 'film_fixture' }, controller.signal)).rejects.toBe(
      reason,
    );
  });

  it('browser client prepares/submits/reads/cancels/retries with opaque identities only', async () => {
    const f = await renderBrowserFixture();
    try {
      const client = new BrowserControlPlaneClient({
        fetchImplementation: async (input, init) => {
          const headers = new Headers(init?.headers);
          headers.set('Cookie', f.cookie);
          headers.set('Origin', f.origin);
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          return fetch(new URL(url, f.origin), { ...init, headers });
        },
      });
      expect(await client.render.readiness({})).toEqual({ ready: true, reason: null });
      expect(await client.render.preflight({ pin: f.request().pin })).toMatchObject({
        ready: true,
        preset: { id: 'delivery_vertical_9x16' },
      });
      const prepared = await client.render.prepare(f.request()),
        job = await client.render.submit({ specDigest: prepared.specDigest });
      expect(await client.render.get({ id: job.id })).toEqual(job);
      expect(await client.render.list({ ownerId: job.ownerId })).toEqual([job]);
      const cancelled = await client.render.cancel({ id: job.id, expectedRevision: job.revision });
      expect(cancelled.state).toBe('cancelled');
      const retry = await client.render.retry({ id: job.id, expectedRevision: cancelled.revision });
      expect(retry.state).toBe('queued');
      const text = JSON.stringify(retry);
      expect(text).not.toContain(f.h.dir);
      expect(text).not.toContain('internalRelativePath');
      f.h.run(
        "UPDATE studio_imported_assets SET archived_at='now',revision=revision+1 WHERE id='render_input'",
      );
      const preflight = await client.render.preflight({ pin: f.request().pin });
      await expect(client.render.prepare(f.request())).rejects.toMatchObject({
        code: 'EDITOR_SOURCE_UNAVAILABLE',
        details: preflight.blockers,
      });
      await expect(client.render.openFile({ id: 'D:\\arbitrary.mp4' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      expect((await f.post('unknown', {})).status).toBe(400);
    } finally {
      await f.close();
    }
  });
});
