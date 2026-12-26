import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveStudioWebRoot, startStudio } from '../../apps/control-plane/src/studio';
import {
  ECHOO_DATA_MARKER,
  EchooBootstrapError,
  findEchooRepositoryRoot,
  prepareEchooDataRoot,
  preparePrivateRuntimeRoot,
  resolveEchooRoots,
  validateEchooDataRootForMcp,
} from '../../packages/loopback-transport/src/bootstrap/index';
import { DISCOVERY_FILENAME } from '../../packages/loopback-transport/src/contracts/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { AI_CUT_DATA_DIRECTORY } from '../../packages/adapters/src/ai-cut-storage';
import { AI_QC_DATA_DIRECTORY } from '../../packages/adapters/src/studio-ai-qc-storage';

describe('PROJECT-STORAGE-01 bootstrap roots', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function temporary(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-storage-bootstrap-'));
    roots.push(root);
    return root;
  }

  const modulePath = path.resolve('apps', 'control-plane', 'src', 'runtime.ts');

  function expectCode(operation: () => void, code: string): EchooBootstrapError {
    try {
      operation();
    } catch (error) {
      expect(error).toMatchObject({ code });
      return error as EchooBootstrapError;
    }
    throw new Error(`Expected ${code}`);
  }

  it('resolves production state, runtime and web roots identically from two real child cwds', () => {
    const localAppData = temporary();
    const cwdOne = path.join(localAppData, 'one');
    const cwdTwo = path.join(localAppData, 'two');
    mkdirSync(cwdOne);
    mkdirSync(cwdTwo);
    const bootstrap = path.resolve(
      'packages',
      'loopback-transport',
      'src',
      'bootstrap',
      'index.ts',
    );
    const studio = path.resolve('apps', 'control-plane', 'src', 'studio.ts');
    const tsxLoader = pathToFileURL(path.resolve('node_modules', 'tsx', 'dist', 'loader.mjs')).href;
    const entries = [
      path.resolve('apps', 'control-plane', 'src', 'main.ts'),
      path.resolve('apps', 'mcp-server', 'src', 'main.ts'),
    ];
    const script = `
      const { resolveEchooRoots } = require(${JSON.stringify(bootstrap)});
      const { resolveStudioWebRoot } = require(${JSON.stringify(studio)});
      const entries = ${JSON.stringify(entries)};
      const values = entries.map((modulePath) => {
        const roots = resolveEchooRoots({ modulePath, environment: process.env });
        return { stateRoot: roots.stateRoot, runtimeRoot: roots.runtimeRoot,
          webRoot: resolveStudioWebRoot(roots, undefined) };
      });
      process.stdout.write(JSON.stringify(values));
    `;
    const run = (cwd: string) => {
      const child = spawnSync(process.execPath, ['--import', tsxLoader, '-e', script], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          LOCALAPPDATA: localAppData,
          ECHOO_STATE_ROOT: '',
          ECHOO_WEB_ROOT: '',
        },
      });
      expect(child.status, child.stderr).toBe(0);
      return JSON.parse(child.stdout) as Array<{
        stateRoot: string;
        runtimeRoot: string;
        webRoot: string;
      }>;
    };
    const first = run(cwdOne);
    const second = run(cwdTwo);
    expect(first).toEqual(second);
    expect(new Set(first.map((value) => JSON.stringify(value))).size).toBe(1);
    expect(first[0]?.stateRoot).toBe(path.join(findEchooRepositoryRoot(modulePath), '.echoo-data'));
    expect(first[0]?.webRoot).toBe(path.join(findEchooRepositoryRoot(modulePath), 'dist-web'));
  });

  it('honors absolute and repository-relative overrides and refuses an escaping relative mutant', () => {
    const localAppData = temporary();
    const absolute = path.join(localAppData, 'absolute');
    expect(
      resolveEchooRoots({
        modulePath,
        environment: { LOCALAPPDATA: localAppData, ECHOO_STATE_ROOT: absolute },
      }).stateRoot,
    ).toBe(path.resolve(absolute));
    const relative = resolveEchooRoots({
      modulePath,
      environment: { LOCALAPPDATA: localAppData, ECHOO_STATE_ROOT: 'state-relative' },
    });
    expect(relative.stateRoot).toBe(
      path.join(findEchooRepositoryRoot(modulePath), 'state-relative'),
    );
    expectCode(
      () =>
        resolveEchooRoots({
          modulePath,
          environment: { LOCALAPPDATA: localAppData, ECHOO_STATE_ROOT: '..\\escape' },
        }),
      'ECHOO_STATE_ROOT_ESCAPE',
    );
    expect(resolveStudioWebRoot(relative, 'web-build')).toBe(
      path.join(relative.repositoryRoot, 'web-build'),
    );
    expect(() => resolveStudioWebRoot(relative, '..\\escape')).toThrow('ECHOO_WEB_ROOT_ESCAPE');
  });

  it('creates a clean marked root but refuses recognized legacy data and unknown content', () => {
    const localAppData = temporary();
    const legacyRoot = path.join(localAppData, 'legacy');
    const clean = resolveEchooRoots({
      modulePath,
      environment: { LOCALAPPDATA: localAppData },
      stateRoot: path.join(localAppData, 'clean'),
      stateRootSource: 'repository-default',
      legacyRoot,
      runtimeRoot: path.join(localAppData, 'runtime'),
    });
    prepareEchooDataRoot(clean);
    expect(existsSync(path.join(clean.stateRoot, ECHOO_DATA_MARKER))).toBe(true);

    mkdirSync(legacyRoot, { recursive: true });
    const database = new DatabaseSync(path.join(legacyRoot, 'echoo-studio.sqlite'));
    database.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT)');
    database.close();
    const destination = { ...clean, stateRoot: path.join(localAppData, 'destination') };
    expect(
      expectCode(() => prepareEchooDataRoot(destination), 'ECHOO_LEGACY_MIGRATION_REQUIRED'),
    ).toMatchObject({ expectedPath: path.resolve(destination.stateRoot) });

    mkdirSync(path.join(legacyRoot, 'm01-assets'));
    expect(
      expectCode(() => prepareEchooDataRoot(clean), 'ECHOO_LEGACY_MIGRATION_UNVERIFIED').message,
    ).toContain('npm run storage:migrate');

    const unknown = {
      ...clean,
      stateRoot: path.join(localAppData, 'unknown'),
      legacyRoot: path.join(localAppData, 'no-legacy'),
    };
    mkdirSync(unknown.stateRoot);
    writeFileSync(path.join(unknown.stateRoot, 'foreign.txt'), 'foreign', 'utf8');
    expectCode(() => prepareEchooDataRoot(unknown), 'ECHOO_ROOT_UNKNOWN_CONTENT');
  });

  it('adopts only an explicit override with the exact current Echoo migration identity', () => {
    const localAppData = temporary();
    const stateRoot = path.join(localAppData, 'explicit-current');
    mkdirSync(stateRoot);
    const store = new SqliteStore(path.join(stateRoot, 'echoo-studio.sqlite'));
    store.close();
    const current = resolveEchooRoots({
      modulePath,
      environment: { LOCALAPPDATA: localAppData },
      stateRoot,
      stateRootSource: 'environment',
      runtimeRoot: path.join(localAppData, 'runtime-current'),
      legacyRoot: path.join(localAppData, 'legacy-current'),
    });
    prepareEchooDataRoot(current);
    expect(existsSync(path.join(stateRoot, ECHOO_DATA_MARKER))).toBe(true);
    expect(() => prepareEchooDataRoot({ ...current, legacyRoot: stateRoot })).not.toThrow();

    const foreignRoot = path.join(localAppData, 'explicit-foreign');
    mkdirSync(foreignRoot);
    const foreign = new DatabaseSync(path.join(foreignRoot, 'echoo-studio.sqlite'));
    foreign.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL);' +
        "INSERT INTO schema_migrations VALUES (1, 'foreign_migration')",
    );
    foreign.close();
    const foreignRoots = { ...current, stateRoot: foreignRoot };
    expectCode(() => prepareEchooDataRoot(foreignRoots), 'ECHOO_ROOT_UNKNOWN_CONTENT');
    expect(existsSync(path.join(foreignRoot, ECHOO_DATA_MARKER))).toBe(false);
  });

  it.each([AI_QC_DATA_DIRECTORY, AI_CUT_DATA_DIRECTORY])(
    'starts a marked root with a %s directory and refuses a file or symlink at that entry',
    async (directory) => {
      const localAppData = temporary();
      const resolved = resolveEchooRoots({
        modulePath,
        environment: { LOCALAPPDATA: localAppData },
        stateRoot: path.join(localAppData, 'state'),
        runtimeRoot: path.join(localAppData, 'runtime'),
        legacyRoot: path.join(localAppData, 'legacy'),
      });
      const options = {
        ...resolved,
        webRoot: localAppData,
        port: 0,
        runtimeAcl: {
          establishAndVerify() {
            return undefined;
          },
        },
      };
      prepareEchooDataRoot(resolved);
      mkdirSync(path.join(resolved.stateRoot, directory));
      const artifact = path.join(resolved.stateRoot, directory, 'existing-evaluation.json');
      writeFileSync(artifact, 'existing artifact');
      const server = await startStudio(options);
      try {
        expect(server.port).toBeGreaterThan(0);
        expect(readFileSync(artifact, 'utf8')).toBe('existing artifact');
      } finally {
        await server.close();
      }

      const target = path.join(localAppData, 'qc-target');
      mkdirSync(target);
      for (const kind of ['file', 'symlink'] as const) {
        const roots = { ...resolved, stateRoot: path.join(localAppData, kind) };
        prepareEchooDataRoot(roots);
        const entry = path.join(roots.stateRoot, directory);
        if (kind === 'file') writeFileSync(entry, 'not a directory');
        else symlinkSync(target, entry, process.platform === 'win32' ? 'junction' : 'dir');
        await expect(startStudio({ ...options, stateRoot: roots.stateRoot })).rejects.toMatchObject(
          {
            code: 'ECHOO_ROOT_UNKNOWN_CONTENT',
          },
        );
      }
    },
  );

  it('fails the injected write probe and private ACL before either root can be accepted', () => {
    const localAppData = temporary();
    const resolved = resolveEchooRoots({
      modulePath,
      environment: { LOCALAPPDATA: localAppData },
      stateRoot: path.join(localAppData, 'state'),
      runtimeRoot: path.join(localAppData, 'runtime'),
      legacyRoot: path.join(localAppData, 'legacy'),
    });
    expectCode(
      () =>
        prepareEchooDataRoot(resolved, {
          verify(root) {
            throw new EchooBootstrapError('ECHOO_ROOT_NOT_WRITABLE', 'probe refused', root);
          },
        }),
      'ECHOO_ROOT_NOT_WRITABLE',
    );

    expectCode(
      () =>
        preparePrivateRuntimeRoot(resolved.runtimeRoot, {
          establishAndVerify() {
            throw new Error('ACL mutant');
          },
        }),
      'ECHOO_RUNTIME_ACL_FAILED',
    );
  });

  it('refuses unknown data and ACL failure before SQLite, bind, or discovery side effects', async () => {
    const localAppData = temporary();
    const unknownState = path.join(localAppData, 'unknown-startup');
    const unknownRuntime = path.join(localAppData, 'unknown-runtime');
    mkdirSync(unknownState);
    writeFileSync(path.join(unknownState, 'foreign.txt'), 'foreign', 'utf8');
    let aclReached = false;
    await expect(
      startStudio({
        stateRoot: unknownState,
        runtimeRoot: unknownRuntime,
        legacyRoot: path.join(localAppData, 'legacy'),
        webRoot: unknownState,
        port: 0,
        runtimeAcl: {
          establishAndVerify() {
            aclReached = true;
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'ECHOO_ROOT_UNKNOWN_CONTENT' });
    expect(aclReached).toBe(false);
    expect(existsSync(path.join(unknownState, 'echoo-studio.sqlite'))).toBe(false);
    expect(existsSync(path.join(unknownRuntime, DISCOVERY_FILENAME))).toBe(false);

    const aclState = path.join(localAppData, 'acl-state');
    const aclRuntime = path.join(localAppData, 'acl-runtime');
    await expect(
      startStudio({
        stateRoot: aclState,
        runtimeRoot: aclRuntime,
        legacyRoot: path.join(localAppData, 'legacy'),
        webRoot: localAppData,
        port: 0,
        runtimeAcl: {
          establishAndVerify() {
            throw new Error('ACL mutant');
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'ECHOO_RUNTIME_ACL_FAILED' });
    expect(existsSync(path.join(aclState, 'echoo-studio.sqlite'))).toBe(false);
    expect(existsSync(path.join(aclRuntime, DISCOVERY_FILENAME))).toBe(false);
  });

  it('rejects discovery under the data root without opening its content', () => {
    const localAppData = temporary();
    const resolved = resolveEchooRoots({
      modulePath,
      environment: { LOCALAPPDATA: localAppData },
      stateRoot: path.join(localAppData, 'state'),
      runtimeRoot: path.join(localAppData, 'private-runtime'),
      legacyRoot: path.join(localAppData, 'legacy'),
    });
    prepareEchooDataRoot(resolved);
    mkdirSync(path.join(resolved.stateRoot, 'runtime'));
    writeFileSync(
      path.join(resolved.stateRoot, 'runtime', DISCOVERY_FILENAME),
      'content-must-not-be-parsed',
      'utf8',
    );
    expectCode(
      () => validateEchooDataRootForMcp(resolved, DISCOVERY_FILENAME),
      'ECHOO_DISCOVERY_IN_DATA_ROOT',
    );
  });
});
