import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';

const migrationRoot = path.resolve('packages/persistence/migrations');
export const migration049Name = '049_production_runs.sql';

export function copyMigration048Prefix(directory: string): void {
  mkdirSync(directory);
  for (const file of readdirSync(migrationRoot)) {
    if (/^\d{3}_.+\.sql$/u.test(file) && Number(file.slice(0, 3)) <= 48) {
      copyFileSync(path.join(migrationRoot, file), path.join(directory, file));
    }
  }
}

export function addMigration049Candidate(directory: string): void {
  const candidate = path.join(migrationRoot, 'pending', migration049Name);
  const source = existsSync(candidate) ? candidate : path.join(migrationRoot, migration049Name);
  copyFileSync(source, path.join(directory, migration049Name));
}
