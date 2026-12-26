/** Gated Windows process-kill fixture. No production wiring, browser, provider or user data. */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { SqliteStore } from '../../packages/persistence/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import {
  FfmpegToolchain,
  createRenderRunner,
  createSpawnRunner,
  nodeMediaToolingFiles,
} from '../../packages/adapters/src/media-tooling';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { LocalRenderSupervisor } from '../../apps/control-plane/src/local-render';

async function main() {
  const args = JSON.parse(process.argv[2] ?? '{}') as {
    db: string;
    assets: string;
    work: string;
    directory: string;
    now: string;
  };
  const clock = { now: () => new Date(args.now) },
    store = new SqliteStore(args.db, clock),
    assets = new ManagedAssetStore(args.assets);
  let renderPid = 0,
    sent = false;
  const tools = new FfmpegToolchain({
    runner: createSpawnRunner(),
    files: nodeMediaToolingFiles(path.join(args.work, 'tools')),
    now: () => clock.now(),
    renderRunner: createRenderRunner({
      spawnImpl: (executable, argv, options) => {
        const child = spawn(executable, ['-readrate', '0.5', ...argv], options);
        renderPid = child.pid ?? 0;
        return child;
      },
    }),
  });
  await tools.check(args.directory);
  const port = store.renderRepository(),
    service = new StudioRenderService(
      port,
      new StudioEditorService(store),
      tools,
      () => args.directory,
      assets,
    );
  const original = tools.render.bind(tools);
  tools.render = (request) =>
    original({
      ...request,
      progress: (frame) => {
        request.progress(frame);
        if (frame >= 1 && !sent) {
          sent = true;
          process.send?.({ type: 'rendering', renderPid });
        }
      },
    });
  try {
    await new LocalRenderSupervisor(
      port,
      service,
      tools,
      assets,
      path.join(args.work, 'render-work'),
      { clock },
    ).processNext();
    process.send?.({ type: 'finished' });
  } finally {
    store.close();
    process.disconnect?.();
  }
}
void main().catch(() => {
  process.send?.({ type: 'failed' });
  process.exitCode = 1;
  process.disconnect?.();
});
