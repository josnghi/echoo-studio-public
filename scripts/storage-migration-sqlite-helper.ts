import { writeFileSync } from 'node:fs';
import { backup, DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { migrationDatabaseFacts } from '../packages/persistence/src/sqlite-inspection';

const [sourcePath, destinationPath, factsPath, legacySourceRoot] = process.argv.slice(2);
if (!sourcePath || !destinationPath || !factsPath || !legacySourceRoot)
  throw new Error('MIGRATION_HELPER_INPUT_REQUIRED');

const relativeToLegacy = path.relative(path.resolve(legacySourceRoot), path.resolve(sourcePath));
if (
  relativeToLegacy === '' ||
  (!relativeToLegacy.startsWith(`..${path.sep}`) &&
    relativeToLegacy !== '..' &&
    !path.isAbsolute(relativeToLegacy))
) {
  throw new Error('MIGRATION_HELPER_LEGACY_SOURCE_REFUSED');
}

async function main(): Promise<void> {
  const source = new DatabaseSync(sourcePath as string, { readOnly: true });
  try {
    const facts = migrationDatabaseFacts(source);
    await backup(source, destinationPath as string);
    writeFileSync(factsPath as string, `${JSON.stringify(facts)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
  } finally {
    source.close();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'MIGRATION_HELPER_FAILED'}\n`);
  process.exitCode = 1;
});
