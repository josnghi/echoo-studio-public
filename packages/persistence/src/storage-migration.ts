import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  statfsSync,
} from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  completeEchooStorageMigration,
  fingerprintLegacyDatabaseFiles,
  hasRecognizedEchooData,
  type ResolvedEchooRoots,
} from '../../loopback-transport/src/bootstrap/index';
import { readMigrationDatabaseFacts, type MigrationDatabaseFacts } from './sqlite-inspection';

export type StorageMigrationOptions = {
  sourceRoot: string;
  destinationRoots: ResolvedEchooRoots;
  includeDiagnostics?: boolean;
  runtimeIsLive(): Promise<boolean>;
  /** Test-only mutation hook used to prove verification detects a moving source. */
  beforeFinalSourceVerification?: () => void;
  /** Test-only fault hook for database verification negative controls. */
  afterDatabaseBackupForTesting?: (temporaryDatabasePath: string) => void;
  /** Test-only fault hook for copied-file verification negative controls. */
  afterFileCopyForTesting?: (sourcePath: string, destinationPath: string) => void;
  /** Injectable only for the negative control that models an unavailable exclusive source. */
  sqliteExclusivityProbe?: (sourceRoot: string) => void;
  /** Test-only boundary hook immediately after the command snapshots the stopped source. */
  afterInitialSourceSnapshotForTesting?: () => void;
  /** Test-only hook between the two Windows exclusivity probes. */
  afterSourceCopyForTesting?: () => void;
};

export type StorageMigrationReport = {
  sourceRoot: string;
  destinationRoot: string;
  database: {
    integrity: 'ok';
    tables: number;
    rows: number;
    schemaDigest: string;
    migrationLedgerDigest: string;
    logicalDigest: string;
  };
  assets: { files: number; bytes: number; aggregateDigest: string };
  diagnostics: { copied: boolean; files: number; bytes: number; aggregateDigest: string | null };
};

export class StorageMigrationError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
    public readonly stagingPath?: string,
  ) {
    super(message);
    this.name = 'StorageMigrationError';
  }
}

type FileSnapshot = { relativePath: string; size: number; digest: string | null; modified: number };

function digestFile(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function walkFiles(root: string, relative = ''): string[] {
  const directory = path.join(root, relative);
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(relative, entry.name);
    if (entry.isSymbolicLink())
      throw new StorageMigrationError(
        'MIGRATION_REPARSE_REFUSED',
        'Migration refuses reparse points',
      );
    return entry.isDirectory() ? walkFiles(root, child) : [child];
  });
}

function sourceSnapshot(root: string): FileSnapshot[] {
  return walkFiles(root)
    .sort((left, right) => left.localeCompare(right))
    .map((relativePath) => {
      const absolute = path.join(root, relativePath);
      const stats = statSync(absolute);
      // Discovery content is never opened. Its metadata still participates in the source-change
      // guard, and migration never copies it.
      const runtimeFile = relativePath.split(path.sep)[0]?.toLowerCase() === 'runtime';
      return {
        relativePath,
        size: stats.size,
        digest: runtimeFile ? null : digestFile(absolute),
        modified: stats.mtimeMs,
      };
    });
}

function snapshotsEqual(left: FileSnapshot[], right: FileSnapshot[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function factsMatch(source: MigrationDatabaseFacts, destination: MigrationDatabaseFacts): boolean {
  return (
    destination.integrity === 'ok' &&
    JSON.stringify(source.migrations) === JSON.stringify(destination.migrations) &&
    source.migrationLedgerDigest === destination.migrationLedgerDigest &&
    source.schemaDigest === destination.schemaDigest &&
    JSON.stringify(source.tables) === JSON.stringify(destination.tables)
  );
}

function aggregateTableDigest(facts: MigrationDatabaseFacts): string {
  return createHash('sha256').update(JSON.stringify(facts.tables), 'utf8').digest('hex');
}

function copyTreeVerified(
  source: string,
  destination: string,
  afterCopy?: (sourcePath: string, destinationPath: string) => void,
): {
  files: number;
  bytes: number;
  aggregateDigest: string;
} {
  const files = walkFiles(source).sort((left, right) => left.localeCompare(right));
  const aggregate = createHash('sha256');
  let bytes = 0;
  for (const relative of files) {
    const from = path.join(source, relative);
    const to = path.join(destination, relative);
    mkdirSync(path.dirname(to), { recursive: true });
    copyFileSync(from, to, constants.COPYFILE_EXCL);
    afterCopy?.(from, to);
    const sourceSize = statSync(from).size;
    const destinationSize = statSync(to).size;
    const sourceDigest = digestFile(from);
    const destinationDigest = digestFile(to);
    if (sourceSize !== destinationSize || sourceDigest !== destinationDigest) {
      throw new StorageMigrationError(
        'MIGRATION_ASSET_VERIFICATION_FAILED',
        'A copied file failed length or SHA-256 verification',
      );
    }
    bytes += sourceSize;
    aggregate.update(`${relative.replaceAll('\\', '/')}\0${String(sourceSize)}\0${sourceDigest}\n`);
  }
  return { files: files.length, bytes, aggregateDigest: aggregate.digest('hex') };
}

function ensureEmptyDestination(destination: string): void {
  if (!existsSync(destination)) return;
  const entries = readdirSync(destination);
  if (entries.length > 0 || hasRecognizedEchooData(destination)) {
    throw new StorageMigrationError(
      hasRecognizedEchooData(destination)
        ? 'MIGRATION_BOTH_ROOTS_POPULATED'
        : 'MIGRATION_PARTIAL_DESTINATION',
      'The migration destination is not empty',
    );
  }
}

function assertDestinationCapacity(destination: string, requiredBytes: number): void {
  let probe = destination;
  while (!existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  const stats = statfsSync(probe);
  const available = stats.bavail * stats.bsize;
  if (available < requiredBytes) {
    throw new StorageMigrationError(
      'MIGRATION_SPACE_INSUFFICIENT',
      'The destination does not have enough free space for a verified copy',
    );
  }
}

function copySqliteSourceFiles(sourceRoot: string, copyRoot: string): void {
  mkdirSync(copyRoot, { recursive: true });
  // Node cannot hold a Windows exclusive lock across the copy. The command therefore brackets
  // this byte copy with FileShare.None probes and proves the whole source snapshot unchanged.
  for (const name of ['echoo-studio.sqlite', 'echoo-studio.sqlite-wal']) {
    const source = path.join(sourceRoot, name);
    if (!existsSync(source)) continue;
    const destination = path.join(copyRoot, name);
    copyFileSync(source, destination, constants.COPYFILE_EXCL);
    if (
      statSync(source).size !== statSync(destination).size ||
      digestFile(source) !== digestFile(destination)
    ) {
      throw new StorageMigrationError(
        'MIGRATION_DATABASE_COPY_VERIFICATION_FAILED',
        'A staged SQLite source copy failed length or SHA-256 verification',
      );
    }
  }
}

function assertSqliteFilesExclusive(sourceRoot: string): void {
  if (process.platform !== 'win32') {
    throw new StorageMigrationError(
      'MIGRATION_SQLITE_EXCLUSIVITY_UNAVAILABLE',
      'SQLite exclusivity can be verified only on Windows',
    );
  }
  const script =
    '$stream=[System.IO.File]::Open($env:ECHOO_MIGRATION_PROBE_PATH,[System.IO.FileMode]::Open,[System.IO.FileAccess]::Read,[System.IO.FileShare]::None);$stream.Dispose()';
  for (const name of [
    'echoo-studio.sqlite',
    'echoo-studio.sqlite-wal',
    'echoo-studio.sqlite-shm',
  ]) {
    const file = path.join(sourceRoot, name);
    if (!existsSync(file)) continue;
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        windowsHide: true,
        stdio: 'pipe',
        env: { ...process.env, ECHOO_MIGRATION_PROBE_PATH: file },
      });
    } catch {
      throw new StorageMigrationError(
        'MIGRATION_SQLITE_EXCLUSIVITY_UNAVAILABLE',
        'SQLite exclusivity is unavailable',
      );
    }
  }
}

/** Explicit, stopped, verified migration. It never deletes or modifies the source root. */
export async function migrateEchooStorage(
  options: StorageMigrationOptions,
): Promise<StorageMigrationReport> {
  const sourceRoot = path.resolve(options.sourceRoot);
  const destinationRoot = path.resolve(options.destinationRoots.stateRoot);
  if (sourceRoot === destinationRoot)
    throw new StorageMigrationError(
      'MIGRATION_ROOTS_IDENTICAL',
      'Source and destination are identical',
    );
  if (!hasRecognizedEchooData(sourceRoot)) {
    throw new StorageMigrationError(
      'MIGRATION_SOURCE_UNRECOGNIZED',
      'The source does not contain recognized Echoo data',
    );
  }
  if (await options.runtimeIsLive()) {
    throw new StorageMigrationError(
      'MIGRATION_RUNTIME_LIVE',
      'Echoo Studio is running; stop it before migration',
    );
  }
  ensureEmptyDestination(destinationRoot);
  const before = sourceSnapshot(sourceRoot);
  const requiredBytes = before
    .filter(
      (file) =>
        options.includeDiagnostics === true ||
        file.relativePath.split(path.sep)[0]?.toLowerCase() !== 'diagnostics',
    )
    .reduce((total, file) => total + file.size, 0);
  assertDestinationCapacity(destinationRoot, requiredBytes);
  const stagingRoot = `${destinationRoot}.staging-${randomUUID()}`;
  mkdirSync(stagingRoot, { recursive: false });
  const sourceCopyRoot = path.join(stagingRoot, '.source-copy');
  const stagedSourceDatabasePath = path.join(sourceCopyRoot, 'echoo-studio.sqlite');
  const finalDatabasePath = path.join(stagingRoot, 'echoo-studio.sqlite');
  const factsPath = path.join(stagingRoot, '.echoo-migration-facts.json');
  const exclusivityProbe = options.sqliteExclusivityProbe ?? assertSqliteFilesExclusive;
  try {
    try {
      exclusivityProbe(sourceRoot);
    } catch {
      throw new StorageMigrationError(
        'MIGRATION_SQLITE_EXCLUSIVITY_UNAVAILABLE',
        'SQLite exclusivity is unavailable',
      );
    }
    options.afterInitialSourceSnapshotForTesting?.();
    copySqliteSourceFiles(sourceRoot, sourceCopyRoot);
    options.afterSourceCopyForTesting?.();
    try {
      exclusivityProbe(sourceRoot);
    } catch {
      throw new StorageMigrationError(
        'MIGRATION_SQLITE_EXCLUSIVITY_UNAVAILABLE',
        'SQLite exclusivity is unavailable',
      );
    }
    if (!snapshotsEqual(before, sourceSnapshot(sourceRoot))) {
      throw new StorageMigrationError(
        'MIGRATION_SOURCE_CHANGED',
        'The source changed while its SQLite bytes were copied',
      );
    }
    const helper = path.resolve(
      __dirname,
      '..',
      '..',
      '..',
      'scripts',
      'storage-migration-sqlite-helper.ts',
    );
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        helper,
        stagedSourceDatabasePath,
        finalDatabasePath,
        factsPath,
        sourceRoot,
      ],
      { encoding: 'utf8', windowsHide: true, stdio: 'pipe' },
    );
    const sourceFacts = JSON.parse(readFileSync(factsPath, 'utf8')) as MigrationDatabaseFacts;
    rmSync(factsPath, { force: true });
    if (sourceFacts.integrity !== 'ok') {
      throw new StorageMigrationError(
        'MIGRATION_SOURCE_INTEGRITY_FAILED',
        'The source database failed integrity_check',
      );
    }
    options.afterDatabaseBackupForTesting?.(finalDatabasePath);
    const destinationFacts = readMigrationDatabaseFacts(finalDatabasePath);
    // Inspecting a WAL-mode backup may create empty connection-local sidecars. They are not part of
    // the logical backup and must not survive as migration temp content or be promoted.
    rmSync(`${finalDatabasePath}-wal`, { force: true });
    rmSync(`${finalDatabasePath}-shm`, { force: true });
    if (!factsMatch(sourceFacts, destinationFacts)) {
      throw new StorageMigrationError(
        'MIGRATION_DATABASE_VERIFICATION_FAILED',
        'Database integrity, migration identity, counts, or logical digests differ',
      );
    }
    // The staged WAL was only backup input. Promote one self-contained main database; otherwise a
    // read-only validation open would legitimately rebuild a new -shm beside the backup.
    const promoted = new DatabaseSync(finalDatabasePath);
    try {
      promoted.exec('PRAGMA journal_mode = DELETE');
    } finally {
      promoted.close();
    }
    rmSync(`${finalDatabasePath}-wal`, { force: true });
    rmSync(`${finalDatabasePath}-shm`, { force: true });
    rmSync(sourceCopyRoot, { recursive: true, force: true });
    const assets = copyTreeVerified(
      path.join(sourceRoot, 'm01-assets'),
      path.join(stagingRoot, 'm01-assets'),
      options.afterFileCopyForTesting,
    );
    const diagnostics = options.includeDiagnostics
      ? copyTreeVerified(
          path.join(sourceRoot, 'diagnostics'),
          path.join(stagingRoot, 'diagnostics'),
          options.afterFileCopyForTesting,
        )
      : { files: 0, bytes: 0, aggregateDigest: null };
    options.beforeFinalSourceVerification?.();
    const after = sourceSnapshot(sourceRoot);
    if (!snapshotsEqual(before, after)) {
      throw new StorageMigrationError(
        'MIGRATION_SOURCE_CHANGED',
        'The source changed during migration verification',
      );
    }
    const completion = {
      legacySourcePath: realpathSync.native(sourceRoot),
      completedAt: new Date().toISOString(),
      databaseLogicalDigest: aggregateTableDigest(sourceFacts),
      assets,
      legacyDatabaseFingerprint: fingerprintLegacyDatabaseFiles(sourceRoot),
    };
    completeEchooStorageMigration(stagingRoot, completion);
    if (existsSync(destinationRoot)) rmdirSync(destinationRoot);
    renameSync(stagingRoot, destinationRoot);
    return {
      sourceRoot,
      destinationRoot,
      database: {
        integrity: 'ok',
        tables: sourceFacts.tables.length,
        rows: sourceFacts.tables.reduce((total, table) => total + table.count, 0),
        schemaDigest: sourceFacts.schemaDigest,
        migrationLedgerDigest: sourceFacts.migrationLedgerDigest,
        logicalDigest: aggregateTableDigest(sourceFacts),
      },
      assets,
      diagnostics: {
        copied: options.includeDiagnostics === true,
        files: diagnostics.files,
        bytes: diagnostics.bytes,
        aggregateDigest: diagnostics.aggregateDigest,
      },
    };
  } catch (error) {
    const code = error instanceof StorageMigrationError ? error.code : 'MIGRATION_STAGING_FAILED';
    const message = error instanceof Error ? error.message : 'Storage migration failed';
    throw new StorageMigrationError(
      code,
      `${message}. Staging is disposable at ${stagingRoot}; the legacy source is untouched and re-running is safe`,
      stagingRoot,
    );
  }
}

/** Writes a report without rows, media, tokens, or discovery content. */
export function formatStorageMigrationReport(report: StorageMigrationReport): string {
  return [
    `source=${report.sourceRoot}`,
    `destination=${report.destinationRoot}`,
    `database integrity=${report.database.integrity} tables=${String(report.database.tables)} rows=${String(report.database.rows)} schemaDigest=${report.database.schemaDigest} migrationLedgerDigest=${report.database.migrationLedgerDigest} logicalDigest=${report.database.logicalDigest}`,
    `assets files=${String(report.assets.files)} bytes=${String(report.assets.bytes)} digest=${report.assets.aggregateDigest}`,
    report.diagnostics.copied
      ? `diagnostics files=${String(report.diagnostics.files)} bytes=${String(report.diagnostics.bytes)} digest=${report.diagnostics.aggregateDigest ?? ''}`
      : 'diagnostics=left-behind',
  ].join('\n');
}
