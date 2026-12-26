import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { EchooApplication, HumanDecisionApplication } from '../../packages/application/src/index';
import type { RenderBrowserServices } from '../../packages/contracts/src/studio-render';
import { editorId } from '../../packages/contracts/src/studio-editor';
import { z } from 'zod';
import {
  startLoopbackServer,
  type InitializedControlPlane,
} from '../../packages/loopback-transport/src/server/index';
import { RenderExporter } from '../../apps/control-plane/src/render-export';
import { renderFixture } from './studio-render';
import { rawLoopbackRequest } from './studio';
import type { EditorImportService } from '../../packages/application/src/editor-import';

export async function renderBrowserFixture(webRoot?: string, options: { fps?: 24 | 25 } = {}) {
  const f = await renderFixture(options);
  return renderBrowserForFixture(f, webRoot);
}
export async function renderBrowserForFixture<
  T extends Pick<Awaited<ReturnType<typeof renderFixture>>, 'h' | 'port' | 'assets' | 'service'>,
>(
  f: T,
  webRoot?: string,
  assetDelivery = false,
  imports?: EditorImportService,
  media?: InitializedControlPlane['media'],
) {
  const launched: string[][] = [];
  const exporter = new RenderExporter(f.port, f.service, f.assets, {
    launcher: async (args) => {
      launched.push([...args]);
    },
  });
  const app = new EchooApplication(
    f.h.store,
    f.assets,
    undefined,
    assetDelivery ? f.assets : undefined,
  );
  app.configureRender(f.service);
  let calls = 0;
  const observed = <T>(fn: () => T) => {
    calls++;
    return fn();
  };
  const render: RenderBrowserServices = {
    preflight: async (i) => observed(() => f.service.preflight(i)),
    readiness: async () => observed(() => f.service.readiness()),
    prepare: async (i) => observed(() => f.service.prepare(i)),
    submit: async (i) => observed(() => f.service.submit(i)),
    get: async (i) => observed(() => f.service.get(i)),
    list: async (i) => observed(() => f.service.list(i)),
    cancel: async (i) => observed(() => f.service.cancel(i)),
    retry: async (i) => observed(() => f.service.retryLocal(i)),
    exportRetry: async (i) => observed(() => f.service.exportRetry(i)),
    openFile: async (i) => {
      calls++;
      const { id } = z.object({ id: editorId }).strict().parse(i);
      await exporter.open(id, false);
      return { opened: true };
    },
    openFolder: async (i) => {
      calls++;
      const { id } = z.object({ id: editorId }).strict().parse(i);
      await exporter.open(id, true);
      return { opened: true };
    },
  };
  const web = webRoot ?? path.join(f.h.dir, 'web');
  if (!webRoot) {
    await mkdir(web);
    await writeFile(
      path.join(web, 'index.html'),
      '<!doctype html><title>Render offline fixture</title>',
    );
  }
  const server = await startLoopbackServer({
    stateRoot: path.join(f.h.dir, 'local-state'),
    runtimeRoot: path.join(f.h.dir, 'local-runtime'),
    webRoot: web,
    port: 0,
    initialize: () => ({
      ...(imports ? { imports } : {}),
      ...(media ? { media } : {}),
      services: app,
      decisions: new HumanDecisionApplication(f.h.store),
      render,
      projectStorage: {
        get: (projectId) => f.h.store.getStudioProjectStorage(projectId),
        exports: () => [],
        set: (input) => f.h.store.setStudioProjectStorage(input),
        retry: () => null,
        exportExistingPreview: () => ({
          eligible: 0,
          alreadyExportedAtCurrentRevision: 0,
          pendingAtCurrentRevision: 0,
          nonRetryableAtCurrentRevision: 0,
          willQueue: 0,
        }),
        exportExistingRun: () => ({ queued: 0, failed: 0, skipped: 0 }),
        suggestFolder: () => ({ suggestion: null }),
        pickFolder: async () => ({ status: 'cancelled' }),
        openFile: async () => {
          throw new Error('fixture_operation_unavailable');
        },
        openFolder: async () => {
          throw new Error('fixture_operation_unavailable');
        },
      },
      close: async () => undefined,
    }),
  });
  const session = await rawLoopbackRequest(server, { path: '/__echoo/ui/session' });
  const cookie = session.headers['set-cookie']![0]!.split(';', 1)[0]!,
    csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
  const origin = `http://127.0.0.1:${server.port}`;
  const post = (operation: string, input: unknown, headers: Record<string, string> = {}) =>
    rawLoopbackRequest(server, {
      path: `/__echoo/local/v1/render/${operation}`,
      method: 'POST',
      headers: { Cookie: cookie, Origin: origin, 'X-Echoo-CSRF': csrf, ...headers },
      body: JSON.stringify(input),
    });
  return {
    ...f,
    server,
    exporter,
    launched,
    origin,
    cookie,
    csrf,
    post,
    get calls() {
      return calls;
    },
    close: async () => {
      await server.close();
      f.h.close();
    },
  };
}
