import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export type MigrationDatabaseFacts = {
  integrity: string;
  migrations: Array<{ version: number; name: string }>;
  migrationLedgerDigest: string;
  schemaDigest: string;
  tables: Array<{ name: string; count: number; digest: string }>;
};

function quoted(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function stableValue(value: unknown): unknown {
  if (typeof value === 'bigint') return { bigint: value.toString() };
  if (value instanceof Uint8Array) return { bytes: Buffer.from(value).toString('base64') };
  if (typeof value === 'number' && !Number.isFinite(value)) return { number: String(value) };
  return value;
}

export function appliedMigrationIdentity(
  databasePath: string,
): Array<{ version: number; name: string }> | null {
  if (!existsSync(databasePath)) return null;
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(databasePath, { readOnly: true });
    const ledger = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
      .get();
    if (ledger === undefined) return null;
    return database
      .prepare('SELECT version, name FROM schema_migrations ORDER BY version')
      .all() as Array<{ version: number; name: string }>;
  } catch {
    return null;
  } finally {
    database?.close();
  }
}

export function migrationDatabaseFacts(database: DatabaseSync): MigrationDatabaseFacts {
  const integrityRows = database.prepare('PRAGMA integrity_check').all() as Array<{
    integrity_check: string;
  }>;
  const tables = (
    database
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as Array<{ name: string }>
  ).map(({ name }) => {
    const columns = database.prepare(`PRAGMA table_info(${quoted(name)})`).all() as Array<{
      name: string;
      pk: number;
    }>;
    const columnNames = columns.map((column) => column.name);
    const primary = columns
      .filter((column) => column.pk > 0)
      .sort((left, right) => left.pk - right.pk)
      .map((column) => column.name);
    const ordering = primary.length > 0 ? primary : columnNames;
    const sql = `SELECT ${columnNames.map(quoted).join(', ')} FROM ${quoted(name)}${ordering.length > 0 ? ` ORDER BY ${ordering.map(quoted).join(', ')}` : ''}`;
    const rows = database.prepare(sql).all() as Array<Record<string, unknown>>;
    const hash = createHash('sha256');
    for (const row of rows) {
      hash.update(
        `${JSON.stringify(columnNames.map((column) => stableValue(row[column])))}\n`,
        'utf8',
      );
    }
    return { name, count: rows.length, digest: hash.digest('hex') };
  });
  const migrations = database
    .prepare('SELECT version, name FROM schema_migrations ORDER BY version')
    .all() as Array<{ version: number; name: string }>;
  const schema = database
    .prepare('SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name')
    .all() as Array<{ type: string; name: string; tbl_name: string; sql: string | null }>;
  return {
    integrity: integrityRows.map((row) => row.integrity_check).join('\n'),
    migrations,
    migrationLedgerDigest: createHash('sha256')
      .update(JSON.stringify(migrations), 'utf8')
      .digest('hex'),
    schemaDigest: createHash('sha256').update(JSON.stringify(schema), 'utf8').digest('hex'),
    tables,
  };
}

export function readMigrationDatabaseFacts(databasePath: string): MigrationDatabaseFacts {
  const database = new DatabaseSync(databasePath);
  try {
    return migrationDatabaseFacts(database);
  } finally {
    database.close();
  }
}
