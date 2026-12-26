import path from 'node:path';
import { resolveEchooRoots } from '../packages/loopback-transport/src/bootstrap/index';
import { ControlPlaneTransportError } from '../packages/loopback-transport/src/contracts/index';
import { LoopbackServiceClient } from '../packages/loopback-transport/src/service-client/index';
import {
  formatStorageMigrationReport,
  migrateEchooStorage,
  StorageMigrationError,
} from '../packages/persistence/src/storage-migration';

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--'))
    throw new StorageMigrationError('MIGRATION_PATH_REQUIRED', `${name} requires a path`);
  if (!path.isAbsolute(value)) {
    throw new StorageMigrationError(
      'MIGRATION_PATH_NOT_ABSOLUTE',
      `${name} must be an absolute path`,
    );
  }
  return value;
}

function assertKnownFlags(): void {
  const valued = new Set(['--source', '--destination', '--runtime-root']);
  const switches = new Set(['--include-diagnostics']);
  for (let index = 2; index < process.argv.length; index += 1) {
    const argument = process.argv[index];
    if (!argument?.startsWith('--')) continue;
    if (!valued.has(argument) && !switches.has(argument)) {
      throw new StorageMigrationError('MIGRATION_FLAG_UNKNOWN', `Unknown flag: ${argument}`);
    }
    if (valued.has(argument)) index += 1;
  }
}

async function main(): Promise<void> {
  assertKnownFlags();
  const initial = resolveEchooRoots({ modulePath: __dirname });
  const destination = option('--destination');
  const runtimeRoot = option('--runtime-root');
  const roots = resolveEchooRoots({
    modulePath: __dirname,
    ...(destination
      ? {
          stateRoot: destination,
          stateRootSource: 'injected',
        }
      : {}),
    ...(runtimeRoot ? { runtimeRoot } : {}),
  });
  const report = await migrateEchooStorage({
    sourceRoot: option('--source') ?? initial.legacyRoot,
    destinationRoots: roots,
    includeDiagnostics: process.argv.includes('--include-diagnostics'),
    runtimeIsLive: async () => {
      try {
        await new LoopbackServiceClient({ runtimeRoot: roots.runtimeRoot }).systemStatus();
        return true;
      } catch (error) {
        if (
          error instanceof ControlPlaneTransportError &&
          (error.code === 'CONTROL_PLANE_UNAVAILABLE' || error.code === 'CONTROL_PLANE_TIMEOUT')
        )
          return false;
        throw error;
      }
    },
  });
  process.stdout.write(`${formatStorageMigrationReport(report)}\n`);
  if (
    destination &&
    path.resolve(destination).toLowerCase() !== path.resolve(initial.stateRoot).toLowerCase()
  ) {
    process.stdout.write(
      `startup-note=Echoo will use this destination only with ECHOO_STATE_ROOT=${destination}\n`,
    );
  }
}

void main().catch((error: unknown) => {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'MIGRATION_FAILED';
  const staging =
    error &&
    typeof error === 'object' &&
    'stagingPath' in error &&
    typeof error.stagingPath === 'string'
      ? ` staging=${error.stagingPath} (disposable); legacy source untouched; re-running is safe`
      : '';
  process.stderr.write(`${code}: storage migration refused safely${staging}\n`);
  process.exitCode = 1;
});
