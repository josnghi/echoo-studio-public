import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { startStudio } from '../../apps/control-plane/src/studio';
import {
  ECHOO_DATA_MARKER,
  prepareEchooDataRoot,
  resolveEchooRoots,
} from '../../packages/loopback-transport/src/bootstrap/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import {
  migrateEchooStorage,
  StorageMigrationError,
} from '../../packages/persistence/src/storage-migration';

describe('PROJECT-STORAGE-01 one-shot migration', { timeout: 30_000 }, () => {
  const cleanups: string[] = [];
  afterEach(() => {
    for (const root of cleanups.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function temporary(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-storage-migration-'));
    cleanups.push(root);
    return root;
  }

  function destinationRoots(root: string, legacyRoot = path.join(root, 'legacy-unused')) {
    return resolveEchooRoots({
      modulePath: path.resolve('scripts', 'migrate-storage.ts'),
      stateRoot: path.join(root, 'destination'),
      stateRootSource: 'injected',
      runtimeRoot: path.join(root, 'runtime'),
      legacyRoot,
      environment: { LOCALAPPDATA: root },
    });
  }

  function sourceFixture(root: string): string {
    const source = path.join(root, 'source');
    mkdirSync(path.join(source, 'm01-assets', 'aa'), { recursive: true });
    writeFileSync(path.join(source, 'm01-assets', 'aa', 'asset.bin'), 'asset-bytes', 'utf8');
    mkdirSync(path.join(source, 'diagnostics'), { recursive: true });
    writeFileSync(path.join(source, 'diagnostics', 'evidence.json'), '{"safe":true}', 'utf8');
    mkdirSync(path.join(source, 'runtime'), { recursive: true });
    writeFileSync(
      path.join(source, 'runtime', 'control-plane.discovery.json'),
      'synthetic-discovery-never-copied',
      'utf8',
    );
    const store = new SqliteStore(path.join(source, 'echoo-studio.sqlite'));
    store.createProject('base', 'corr_base');
    store.close();
    return source;
  }

  async function leaveCommittedWal(databasePath: string): Promise<void> {
    const stagingPath = `${databasePath}.staging`;
    copyFileSync(databasePath, stagingPath);
    const script = [
      "const { DatabaseSync } = require('node:sqlite')",
      'const db = new DatabaseSync(process.argv[1])',
      "db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0')",
      "db.exec(\"INSERT INTO projects (id, contract_version, name, created_at, updated_at) VALUES ('project_wal', 1, 'WAL row', '2026-09-22T00:00:00.000Z', '2026-09-22T00:00:00.000Z')\")",
      "db.exec(\"INSERT INTO studio_project_storage (project_id, media_output_folder, auto_export_generated_media, revision, created_at, updated_at) VALUES ('project_wal', NULL, 1, 1, '2026-09-22T00:00:00.000Z', '2026-09-22T00:00:00.000Z')\")",
      "process.stdout.write('ready\\n')",
      'setInterval(() => {}, 1000)',
    ].join(';');
    const child = spawn(process.execPath, ['-e', script, stagingPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.stderr?.once('data', (chunk: Buffer) => reject(new Error(chunk.toString('utf8'))));
      child.stdout?.once('data', () => resolve());
    });
    child.kill();
    await new Promise<void>((resolve) => child.once('close', () => resolve()));
    copyFileSync(stagingPath, databasePath);
    copyFileSync(`${stagingPath}-wal`, `${databasePath}-wal`);
    copyFileSync(`${stagingPath}-shm`, `${databasePath}-shm`);
    rmSync(stagingPath, { force: true });
    rmSync(`${stagingPath}-wal`, { force: true });
    rmSync(`${stagingPath}-shm`, { force: true });
  }

  function fileDigests(root: string, relative = ''): Record<string, string> {
    const result: Record<string, string> = {};
    const directory = path.join(root, relative);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) Object.assign(result, fileDigests(root, child));
      else {
        const file = path.join(root, child);
        const stats = statSync(file);
        const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
        result[child] = `${String(stats.size)}:${String(stats.mtimeMs)}:${digest}`;
      }
    }
    return result;
  }

  async function stableFileDigests(root: string): Promise<Record<string, string>> {
    let previous = fileDigests(root);
    for (let pass = 0; pass < 20; pass += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const current = fileDigests(root);
      if (JSON.stringify(current) === JSON.stringify(previous)) return current;
      previous = current;
    }
    throw new Error('Synthetic WAL fixture did not settle');
  }

  it('backs up committed WAL rows, verifies assets, leaves discovery/diagnostics, and never mutates source', async () => {
    const root = temporary();
    const source = sourceFixture(root);
    await leaveCommittedWal(path.join(source, 'echoo-studio.sqlite'));
    const mainOnly = path.join(root, 'main-only.sqlite');
    copyFileSync(path.join(source, 'echoo-studio.sqlite'), mainOnly);
    const mainOnlyDatabase = new DatabaseSync(mainOnly, { readOnly: true });
    expect(
      mainOnlyDatabase.prepare("SELECT id FROM projects WHERE id = 'project_wal'").get(),
      'negative control: copying only the main DB loses the committed WAL row',
    ).toBeUndefined();
    mainOnlyDatabase.close();
    const roots = destinationRoots(root);
    await stableFileDigests(source);
    for (const suffix of ['', '-wal', '-shm']) {
      const file = path.join(source, `echoo-studio.sqlite${suffix}`);
      if (existsSync(file)) chmodSync(file, 0o444);
    }
    let commandBefore: Record<string, string> | undefined;
    const report = await migrateEchooStorage({
      sourceRoot: source,
      destinationRoots: roots,
      runtimeIsLive: async () => false,
      afterInitialSourceSnapshotForTesting() {
        commandBefore = fileDigests(source);
      },
    });
    expect(fileDigests(source)).toEqual(commandBefore);
    expect(existsSync(path.join(roots.stateRoot, 'echoo-studio.sqlite-shm'))).toBe(false);
    expect(existsSync(path.join(roots.stateRoot, '.source-copy'))).toBe(false);
    const destination = new DatabaseSync(path.join(roots.stateRoot, 'echoo-studio.sqlite'), {
      readOnly: true,
    });
    expect(destination.prepare("SELECT id FROM projects WHERE id = 'project_wal'").get()).toEqual({
      id: 'project_wal',
    });
    destination.close();
    expect(report.database.integrity).toBe('ok');
    expect(report.assets.files).toBe(1);
    expect(report.diagnostics.copied).toBe(false);
    expect(existsSync(path.join(roots.stateRoot, 'diagnostics'))).toBe(false);
    expect(existsSync(path.join(roots.stateRoot, 'runtime'))).toBe(false);
    const marker = JSON.parse(
      readFileSync(path.join(roots.stateRoot, ECHOO_DATA_MARKER), 'utf8'),
    ) as {
      migrationCompletion?: {
        legacySourcePath: string;
        databaseLogicalDigest: string;
        assets: { files: number; bytes: number; aggregateDigest: string };
      };
    };
    expect(marker.migrationCompletion).toMatchObject({
      legacySourcePath: realpathSync.native(source),
      databaseLogicalDigest: report.database.logicalDigest,
      assets: report.assets,
    });
  });

  it('starts after verified migration while the exact unchanged legacy root remains', async () => {
    const root = temporary();
    const source = sourceFixture(root);
    const roots = destinationRoots(root, source);
    await migrateEchooStorage({
      sourceRoot: source,
      destinationRoots: roots,
      runtimeIsLive: async () => false,
    });
    const webRoot = path.join(root, 'web');
    mkdirSync(webRoot);
    const notices: string[] = [];
    const running = await startStudio({
      stateRoot: roots.stateRoot,
      runtimeRoot: roots.runtimeRoot,
      legacyRoot: source,
      webRoot,
      port: 0,
      runtimeAcl: { establishAndVerify: () => undefined },
      legacyDataNotice: (message) => notices.push(message),
    });
    await running.close();
    expect(notices).toEqual([
      `Legacy data root still present at ${realpathSync.native(source)}; remove it manually after acceptance.`,
    ]);
  });

  it('refuses legacy coexistence when the destination marker has no completion record', async () => {
    const root = temporary();
    const source = sourceFixture(root);
    const roots = destinationRoots(root, source);
    mkdirSync(roots.stateRoot, { recursive: true });
    const destination = new SqliteStore(path.join(roots.stateRoot, 'echoo-studio.sqlite'));
    destination.close();
    prepareEchooDataRoot({ ...roots, legacyRoot: roots.stateRoot });
    await expect(
      startStudio({
        stateRoot: roots.stateRoot,
        runtimeRoot: roots.runtimeRoot,
        legacyRoot: source,
        webRoot: root,
        port: 0,
        runtimeAcl: { establishAndVerify: () => undefined },
      }),
    ).rejects.toMatchObject({ code: 'ECHOO_LEGACY_MIGRATION_UNVERIFIED' });
  });

  it('refuses a completion record made for a different legacy source', async () => {
    const root = temporary();
    const source = sourceFixture(path.join(root, 'original'));
    const roots = destinationRoots(root, source);
    await migrateEchooStorage({
      sourceRoot: source,
      destinationRoots: roots,
      runtimeIsLive: async () => false,
    });
    const wrongSource = sourceFixture(path.join(root, 'wrong'));
    await expect(
      startStudio({
        stateRoot: roots.stateRoot,
        runtimeRoot: roots.runtimeRoot,
        legacyRoot: wrongSource,
        webRoot: root,
        port: 0,
        runtimeAcl: { establishAndVerify: () => undefined },
      }),
    ).rejects.toMatchObject({ code: 'ECHOO_LEGACY_SOURCE_MISMATCH' });
  });

  it('refuses when the verified legacy database fingerprint changes after migration', async () => {
    const root = temporary();
    const source = sourceFixture(root);
    const roots = destinationRoots(root, source);
    await migrateEchooStorage({
      sourceRoot: source,
      destinationRoots: roots,
      runtimeIsLive: async () => false,
    });
    const databasePath = path.join(source, 'echoo-studio.sqlite');
    const before = statSync(databasePath);
    const modified = new Date(before.mtimeMs + 2_000);
    utimesSync(databasePath, before.atime, modified);
    await expect(
      startStudio({
        stateRoot: roots.stateRoot,
        runtimeRoot: roots.runtimeRoot,
        legacyRoot: source,
        webRoot: root,
        port: 0,
        runtimeAcl: { establishAndVerify: () => undefined },
      }),
    ).rejects.toMatchObject({ code: 'ECHOO_LEGACY_CHANGED_AFTER_MIGRATION' });
  });

  it('refuses live or non-exclusive sources', async () => {
    const root = temporary();
    const liveFixture = sourceFixture(path.join(root, 'live'));
    await expect(
      migrateEchooStorage({
        sourceRoot: liveFixture,
        destinationRoots: destinationRoots(path.join(root, 'live')),
        runtimeIsLive: async () => true,
      }),
    ).rejects.toMatchObject({ code: 'MIGRATION_RUNTIME_LIVE' });
    const lockedFixture = sourceFixture(path.join(root, 'locked'));
    await expect(
      migrateEchooStorage({
        sourceRoot: lockedFixture,
        destinationRoots: destinationRoots(path.join(root, 'locked')),
        runtimeIsLive: async () => false,
        sqliteExclusivityProbe() {
          throw new StorageMigrationError(
            'MIGRATION_SQLITE_EXCLUSIVITY_UNAVAILABLE',
            'locked mutant',
          );
        },
      }),
    ).rejects.toMatchObject({ code: 'MIGRATION_SQLITE_EXCLUSIVITY_UNAVAILABLE' });
  });

  it('refuses database, asset, or final source verification mismatches', async () => {
    const root = temporary();
    const databaseFixture = sourceFixture(path.join(root, 'database-mismatch'));
    await expect(
      migrateEchooStorage({
        sourceRoot: databaseFixture,
        destinationRoots: destinationRoots(path.join(root, 'database-mismatch')),
        runtimeIsLive: async () => false,
        afterDatabaseBackupForTesting(databasePath) {
          const database = new DatabaseSync(databasePath);
          database.prepare("UPDATE projects SET name = 'mutant'").run();
          database.close();
        },
      }),
    ).rejects.toMatchObject({ code: 'MIGRATION_DATABASE_VERIFICATION_FAILED' });
    const schemaFixture = sourceFixture(path.join(root, 'schema-mismatch'));
    await expect(
      migrateEchooStorage({
        sourceRoot: schemaFixture,
        destinationRoots: destinationRoots(path.join(root, 'schema-mismatch')),
        runtimeIsLive: async () => false,
        afterDatabaseBackupForTesting(databasePath) {
          const database = new DatabaseSync(databasePath);
          database.exec('DROP INDEX idx_studio_media_exports_status');
          database.close();
        },
      }),
    ).rejects.toMatchObject({ code: 'MIGRATION_DATABASE_VERIFICATION_FAILED' });
    const assetFixture = sourceFixture(path.join(root, 'asset-mismatch'));
    await expect(
      migrateEchooStorage({
        sourceRoot: assetFixture,
        destinationRoots: destinationRoots(path.join(root, 'asset-mismatch')),
        runtimeIsLive: async () => false,
        afterFileCopyForTesting(_source, destination) {
          writeFileSync(destination, 'mutant', 'utf8');
        },
      }),
    ).rejects.toMatchObject({ code: 'MIGRATION_ASSET_VERIFICATION_FAILED' });
    const movingFixture = sourceFixture(path.join(root, 'moving'));
    await expect(
      migrateEchooStorage({
        sourceRoot: movingFixture,
        destinationRoots: destinationRoots(path.join(root, 'moving')),
        runtimeIsLive: async () => false,
        beforeFinalSourceVerification() {
          writeFileSync(path.join(movingFixture, 'm01-assets', 'late.bin'), 'late', 'utf8');
        },
      }),
    ).rejects.toMatchObject({ code: 'MIGRATION_SOURCE_CHANGED' });
  }, 30_000);

  it('keeps failed staging for forensics, names it, and a new run succeeds', async () => {
    const root = temporary();
    const source = sourceFixture(root);
    const roots = destinationRoots(root);
    let refusal: StorageMigrationError | undefined;
    try {
      await migrateEchooStorage({
        sourceRoot: source,
        destinationRoots: roots,
        runtimeIsLive: async () => false,
        afterFileCopyForTesting() {
          throw new Error('injected mid-copy failure');
        },
      });
    } catch (error) {
      refusal = error as StorageMigrationError;
    }
    expect(refusal).toMatchObject({ code: 'MIGRATION_STAGING_FAILED' });
    expect(refusal?.message).toContain('legacy source is untouched and re-running is safe');
    expect(refusal?.stagingPath).toMatch(/\.staging-/u);
    expect(existsSync(refusal?.stagingPath ?? '')).toBe(true);
    expect(existsSync(roots.stateRoot)).toBe(false);

    const report = await migrateEchooStorage({
      sourceRoot: source,
      destinationRoots: roots,
      runtimeIsLive: async () => false,
    });
    expect(report.database.integrity).toBe('ok');
  });

  it('refuses a source change between exclusivity probes without creating final destination', async () => {
    const root = temporary();
    const source = sourceFixture(root);
    const roots = destinationRoots(root);
    await expect(
      migrateEchooStorage({
        sourceRoot: source,
        destinationRoots: roots,
        runtimeIsLive: async () => false,
        afterSourceCopyForTesting() {
          writeFileSync(path.join(source, 'm01-assets', 'changed.bin'), 'changed', 'utf8');
        },
      }),
    ).rejects.toMatchObject({ code: 'MIGRATION_SOURCE_CHANGED' });
    expect(existsSync(roots.stateRoot)).toBe(false);
  });

  it('refuses partial and already-populated destinations', async () => {
    const root = temporary();
    const partialFixture = sourceFixture(path.join(root, 'partial'));
    const partialRoots = destinationRoots(path.join(root, 'partial'));
    mkdirSync(partialRoots.stateRoot, { recursive: true });
    writeFileSync(path.join(partialRoots.stateRoot, 'partial.tmp'), 'partial', 'utf8');
    await expect(
      migrateEchooStorage({
        sourceRoot: partialFixture,
        destinationRoots: partialRoots,
        runtimeIsLive: async () => false,
      }),
    ).rejects.toMatchObject({ code: 'MIGRATION_PARTIAL_DESTINATION' });
    const bothFixture = sourceFixture(path.join(root, 'both'));
    const bothRoots = destinationRoots(path.join(root, 'both'));
    mkdirSync(bothRoots.stateRoot, { recursive: true });
    copyFileSync(
      path.join(bothFixture, 'echoo-studio.sqlite'),
      path.join(bothRoots.stateRoot, 'echoo-studio.sqlite'),
    );
    await expect(
      migrateEchooStorage({
        sourceRoot: bothFixture,
        destinationRoots: bothRoots,
        runtimeIsLive: async () => false,
      }),
    ).rejects.toMatchObject({ code: 'MIGRATION_BOTH_ROOTS_POPULATED' });
  });

  it('names typed refusals without leaking row or media content', () => {
    const error = new StorageMigrationError('MIGRATION_TEST', 'safe aggregate refusal');
    expect(error.code).toBe('MIGRATION_TEST');
    expect(JSON.stringify(error)).not.toMatch(/WAL row|asset-bytes|synthetic-discovery/iu);
  });

  it('requires absolute known CLI paths and explains a non-default destination', () => {
    const root = temporary();
    const script = path.resolve('scripts', 'migrate-storage.ts');
    const loader = pathToFileURL(path.resolve('node_modules', 'tsx', 'dist', 'loader.mjs')).href;
    const run = (arguments_: string[]) =>
      spawnSync(process.execPath, ['--import', loader, script, ...arguments_], {
        cwd: path.resolve('.'),
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, LOCALAPPDATA: path.join(root, 'local-app-data') },
      });
    const relative = run(['--source', 'relative-source']);
    expect(relative.status).toBe(1);
    expect(relative.stderr).toContain('MIGRATION_PATH_NOT_ABSOLUTE');
    const unknown = run(['--unknown']);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('MIGRATION_FLAG_UNKNOWN');

    const source = sourceFixture(path.join(root, 'cli'));
    const helper = spawnSync(
      process.execPath,
      [
        '--import',
        loader,
        path.resolve('scripts', 'storage-migration-sqlite-helper.ts'),
        path.join(source, 'echoo-studio.sqlite'),
        path.join(root, 'forbidden-backup.sqlite'),
        path.join(root, 'forbidden-facts.json'),
        source,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(helper.status).toBe(1);
    expect(helper.stderr).toContain('MIGRATION_HELPER_LEGACY_SOURCE_REFUSED');
    const destination = path.join(root, 'cli-destination');
    const migrated = run([
      '--source',
      source,
      '--destination',
      destination,
      '--runtime-root',
      path.join(root, 'cli-runtime'),
    ]);
    expect(migrated.status, migrated.stderr).toBe(0);
    expect(migrated.stdout).toContain('database integrity=ok');
    expect(migrated.stdout).toContain('migrationLedgerDigest=');
    expect(migrated.stdout).toContain(
      'Echoo will use this destination only with ECHOO_STATE_ROOT=',
    );
  });
});
