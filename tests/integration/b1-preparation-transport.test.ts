import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverySchema } from '../../packages/loopback-transport/src/contracts/index';
import { newClientRequestId } from '../../packages/contracts/src/client-request';
import { rawLoopbackRequest, temporaryStudio, type TestStudio } from '../helpers/studio';

const operations = [
  'studioGenerationPreparationRequest',
  'studioGenerationPreparationGet',
  'studioGenerationPreparationCancel',
] as const;

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function studio(): Promise<TestStudio> {
  const holder = await temporaryStudio(0);
  cleanups.push(holder.cleanup);
  return holder;
}

async function browserSession(holder: TestStudio) {
  const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
  return {
    cookie: session.headers['set-cookie']![0]!.split(';', 1)[0]!,
    csrf: (JSON.parse(session.body) as { csrfToken: string }).csrfToken,
    origin: `http://127.0.0.1:${holder.server.port}`,
  };
}

const envelope = (input: unknown) =>
  JSON.stringify({ contractVersion: 1, requestId: 'corr_prepare_transport', input });

describe('E2 Prepare operations on the loopback transport (temporary data root)', () => {
  it.each(operations)(
    '%s refuses a valid service bearer before reading the body',
    async (operation) => {
      const holder = await studio();
      const discovery = discoverySchema.parse(
        JSON.parse(readFileSync(holder.server.discoveryPath, 'utf8')) as unknown,
      );
      const response = await rawLoopbackRequest(holder.server, {
        path: `/__echoo/api/v1/${operation}`,
        method: 'POST',
        headers: { Authorization: `Bearer ${discovery.serviceToken}` },
        body: '{not json',
      });
      expect(response.status).toBe(403);
      expect(JSON.parse(response.body)).toMatchObject({
        ok: false,
        error: { code: 'PREPARATION_PRINCIPAL_REJECTED' },
      });
    },
  );

  it.each(operations)(
    '%s, Get included, requires the browser Origin and CSRF token',
    async (operation) => {
      const holder = await studio();
      const session = await browserSession(holder);
      for (const headers of [
        { Cookie: session.cookie, 'X-Echoo-CSRF': session.csrf },
        { Cookie: session.cookie, Origin: session.origin },
        { Cookie: session.cookie, Origin: 'http://evil.example', 'X-Echoo-CSRF': session.csrf },
      ]) {
        const rejected = await rawLoopbackRequest(holder.server, {
          path: `/__echoo/api/v1/${operation}`,
          method: 'POST',
          headers,
          body: envelope({ id: 'prep_synthetic' }),
        });
        expect(rejected.status).toBe(403);
      }
      const noSession = await rawLoopbackRequest(holder.server, {
        path: `/__echoo/api/v1/${operation}`,
        method: 'POST',
        headers: { Origin: session.origin, 'X-Echoo-CSRF': session.csrf },
        body: envelope({ id: 'prep_synthetic' }),
      });
      expect(noSession.status).toBe(401);
    },
  );

  it('an unknown preparation uses the existing not-found envelope; malformed input is refused', async () => {
    const holder = await studio();
    const session = await browserSession(holder);
    const headers = {
      Cookie: session.cookie,
      Origin: session.origin,
      'X-Echoo-CSRF': session.csrf,
    };
    const missing = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/studioGenerationPreparationGet',
      method: 'POST',
      headers,
      body: envelope({ id: 'prep_unknown_row' }),
    });
    expect(missing.status).toBe(404);
    expect(JSON.parse(missing.body)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    const unknownField = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/studioGenerationPreparationGet',
      method: 'POST',
      headers,
      body: envelope({ id: 'prep_unknown_row', extra: true }),
    });
    expect(unknownField.status).toBe(400);
    // No live capability is composed in this temporary Studio: Request refuses by name and writes
    // nothing, never falling back to a provider or a different route.
    const request = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/studioGenerationPreparationRequest',
      method: 'POST',
      headers,
      body: envelope({
        clientRequestId: newClientRequestId(),
        expectedIntentDigest: 'a'.repeat(64),
        target: {
          projectId: 'project_missing',
          contentId: 'content_missing',
          scriptId: 'script_missing',
          sceneOrder: 1,
          kind: 'content_result',
          shot: { kind: 'implicit' },
          contentRevision: 1,
          scriptRevision: 1,
          profileRevision: 1,
          draftRevision: 1,
        },
      }),
    });
    expect(request.status).toBe(409);
    expect(JSON.parse(request.body)).toMatchObject({
      ok: false,
      error: { code: 'PREPARATION_UNAVAILABLE' },
    });
  });
});
