import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const migrations = path.resolve('packages/persistence/migrations');
const root = mkdtempSync(path.join(tmpdir(), 'echoo-fixture-'));
const file = path.join(root, 'drifted.sqlite');
const db = new DatabaseSync(file);

db.exec(
  'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)',
);

for (const name of readdirSync(migrations)
  .filter((entry) => entry.endsWith('.sql'))
  .sort()) {
  const version = Number(/^(\d+)_/u.exec(name)![1]);
  if (version > 22) continue;
  let sql = readFileSync(path.join(migrations, name), 'utf8');
  if (version === 15) {
    sql = sql.replace(
      /CREATE TABLE media_operations \([\s\S]*?\n\);/u,
      `CREATE TABLE media_operations (
  id TEXT PRIMARY KEY,
  source_generation_job_id TEXT NOT NULL REFERENCES jobs(id),
  source_provider_result_id TEXT NOT NULL REFERENCES provider_results(id),
  source_asset_id TEXT NOT NULL REFERENCES assets(id),
  operation TEXT NOT NULL,
  authorized_credit_budget INTEGER NOT NULL,
  result_asset_id TEXT REFERENCES assets(id),
  created_at TEXT NOT NULL,
  CHECK (authorized_credit_budget >= 0)
);`,
    );
    const before = sql;
    sql = sql.replace(
      /(CREATE TABLE assets_m05 \([\s\S]*?metadata_json TEXT NOT NULL)\n\);/u,
      '$1,\n  UNIQUE (action_attempt_id, sha256)\n);',
    );
    if (sql === before) throw new Error('the assets_m05 drift was not injected');
  }
  db.exec('BEGIN IMMEDIATE');
  db.exec(sql);
  db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
    version,
    name.replace(/\.sql$/u, ''),
    '2026-01-01T00:00:00.000Z',
  );
  db.exec('COMMIT');
}

const assetsSql = (
  db.prepare("SELECT sql FROM sqlite_master WHERE name='assets'").get() as { sql: string }
).sql;
const mediaSql = (
  db.prepare("SELECT sql FROM sqlite_master WHERE name='media_operations'").get() as { sql: string }
).sql;
const linksSql = (
  db.prepare("SELECT sql FROM sqlite_master WHERE name='artifact_links'").get() as { sql: string }
).sql;
if (!assetsSql.includes('UNIQUE (action_attempt_id, sha256)'))
  throw new Error('assets drift missing');
if (mediaSql.includes('provider_execution_id')) throw new Error('media_operations drift missing');
if (!linksSql.includes('REFERENCES "assets"(id)'))
  throw new Error('artifact_links was expected to be quoted before the fixture unquotes it');

const statements: string[] = [];
for (const row of db
  .prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'")
  .all() as Array<{ name: string; sql: string }>) {
  // `artifact_links` on the live database spells its foreign key unquoted. Today's migration 015
  // renames `assets`, and SQLite rewrites references during a rename, so a database built from
  // today's files has the quoted form. Restoring the unquoted spelling here is what makes the
  // fixture carry the third measured difference rather than only the first two.
  statements.push(
    `${row.name === 'artifact_links' ? row.sql.replaceAll('REFERENCES "assets"(id)', 'REFERENCES assets(id)') : row.sql};`,
  );
}
for (const row of db
  .prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version')
  .all() as Array<{ version: number; name: string; applied_at: string }>) {
  statements.push(
    `INSERT INTO schema_migrations (version, name, applied_at) VALUES (${String(row.version)}, '${row.name}', '${row.applied_at}');`,
  );
}
db.close();

const header = `-- A version-22 Echoo Studio schema in the exact shape the Product Owner's database was
-- measured to be on 2026-09-10, dumped object by object.
--
-- ## Why this file exists rather than a git revision
--
-- \`git show <rev>:packages/persistence/migrations/015_generation_intent_and_results.sql\` cannot
-- produce it. The edit that caused the drift happened **before** that file was first committed, so
-- no revision of the repository has ever held the text his database actually applied. The honest
-- source is therefore the measured shape of the database itself, which is what this is.
--
-- ## What differs from what today's migrations 001-022 produce
--
--   * \`media_operations\` lacks \`requested_variant\`, \`provider_execution_id\`, \`quoted_credits\`,
--     \`reserved_credits\`, \`actual_charged_credits\`, \`state\` and \`updated_at\`, and the three credit
--     CHECKs that go with them. This is the one that blocks: migration 016 creates a trigger whose
--     WHEN clause names \`NEW.provider_execution_id\`, and a WHEN clause is not validated until
--     SQLite re-parses the schema.
--   * \`assets\` carries an extra table-level \`UNIQUE (action_attempt_id, sha256)\`, which today's
--     migration 015 does not create and migration 018 replaces with a trigger.
--   * \`artifact_links\` spells its foreign key \`REFERENCES "assets"(id)\` with the name quoted,
--     because migration 015 renames \`assets\` and SQLite rewrites references during a rename.
--
-- Everything else matches exactly: every other table, every index, every trigger. The Studio's own
-- creative tables from migrations 019-022 are identical, which is why no project, character, content
-- item or script was ever at risk.
--
-- Regenerate with \`tests/fixtures/schema-drift/build.ts\` if the canonical migrations move.

`;

writeFileSync(
  path.resolve('tests/fixtures/schema-drift/product-owner-v22.sql'),
  header + statements.join('\n') + '\n',
  'utf8',
);
console.log('written, statements:', statements.length);
