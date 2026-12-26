import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { startStudio } from '../../apps/control-plane/src/studio';
import {
  prepareEchooDataRoot,
  resolveEchooRoots,
} from '../../packages/loopback-transport/src/bootstrap/index';
import type { RunningLoopbackServer } from '../../packages/loopback-transport/src/server/index';
import { studioDataDirectories } from '../helpers/studio-data-root';

it('cold-starts and restarts with every writer-owned data directory, preserving existing contents', async () => {
  const base = mkdtempSync(path.join(tmpdir(), 'echoo-p19-cold-start-'));
  const roots = resolveEchooRoots({
    modulePath: path.resolve('apps/control-plane/src/studio.ts'),
    environment: {},
    stateRoot: path.join(base, 'data'),
    stateRootSource: 'repository-default',
    runtimeRoot: path.join(base, 'runtime'),
    legacyRoot: path.join(base, 'legacy'),
  });
  let server: RunningLoopbackServer | undefined;
  try {
    prepareEchooDataRoot(roots);
    const retained = studioDataDirectories.map((entry) => {
      const directory = path.join(roots.stateRoot, entry);
      mkdirSync(directory, { recursive: true });
      const file = path.join(directory, 'p19-retained.txt');
      writeFileSync(file, 'keep existing data');
      return file;
    });
    const options = {
      ...roots,
      webRoot: base,
      port: 0,
      runtimeAcl: { establishAndVerify: () => undefined },
    };
    server = await startStudio(options);
    expect(server.port).toBeGreaterThan(0);
    await server.close();
    server = undefined;
    const entries = readdirSync(roots.stateRoot).sort();
    // A new eager writer is covered even if it has not yet been added to the fixture above:
    // the second real bootstrap sees every entry created by the first composition.
    server = await startStudio(options);
    expect(server.port).toBeGreaterThan(0);
    await server.close();
    server = undefined;
    expect(readdirSync(roots.stateRoot).sort()).toEqual(entries);
    for (const file of retained) expect(readFileSync(file, 'utf8')).toBe('keep existing data');
    const unknown = path.join(roots.stateRoot, 'p19-unregistered-writer');
    mkdirSync(unknown);
    const artifact = path.join(unknown, 'keep.txt');
    writeFileSync(artifact, 'foreign contents stay');
    await expect(startStudio(options)).rejects.toMatchObject({
      code: 'ECHOO_ROOT_UNKNOWN_CONTENT',
    });
    expect(readFileSync(artifact, 'utf8')).toBe('foreign contents stay');
  } finally {
    await server?.close();
    rmSync(base, { recursive: true, force: true });
  }
}, 30_000);
