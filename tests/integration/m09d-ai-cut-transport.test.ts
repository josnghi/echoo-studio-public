import { expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { startStudio } from '../../apps/control-plane/src/studio';
import { rawLoopbackRequest } from '../helpers/studio';
it('routes AI cut operations through the existing browser session and CSRF boundary', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-aicut-http-')),
    webRoot = path.join(root, 'web');
  mkdirSync(webRoot);
  const server = await startStudio({
    stateRoot: path.join(root, 'state'),
    webRoot,
    port: 0,
    runtimeAcl: { establishAndVerify: () => undefined },
  });
  try {
    const session = await rawLoopbackRequest(server, { path: '/__echoo/ui/session' });
    const headers = {
      Cookie: session.headers['set-cookie']![0]!.split(';', 1)[0]!,
      Origin: `http://127.0.0.1:${server.port}`,
      'X-Echoo-CSRF': (JSON.parse(session.body) as { csrfToken: string }).csrfToken,
    };
    const call = (operation: string, input: unknown, supplied = headers) =>
      rawLoopbackRequest(server, {
        path: '/__echoo/local/v1/ai-cut/' + operation,
        method: 'POST',
        headers: supplied,
        body: JSON.stringify(input),
      });
    expect(
      (await call('list', { contentId: 'missing' }, { ...headers, 'X-Echoo-CSRF': 'wrong' }))
        .status,
    ).toBe(403);
    expect(
      (
        await call(
          'list',
          { contentId: 'missing' },
          { ...headers, ...{ Authorization: 'Bearer service' } },
        )
      ).status,
    ).toBe(403);
    expect((await call('list', { contentId: 'missing' })).status).toBe(200);
    const request = await call('request', {
      contentId: 'missing',
      preset: 'film',
      shots: [{ sceneOrder: 1, key: 'legacy_primary' }],
      filmAssemblyId: null,
    });
    expect(request.status).toBe(200);
    const [job] = (JSON.parse(request.body) as { data: { id: string }[] }).data;
    expect(job!.id).toMatch(/^aicut_/u);
    expect((await call('cancel', { id: job!.id })).status).toBe(200);
    expect((await call('review', { id: job!.id, action: 'apply' })).status).toBe(400);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
