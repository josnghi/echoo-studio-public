import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { appliedMigrationIdentity } from '../../../persistence/src/sqlite-inspection';

export const ECHOO_DATA_MARKER = '.echoo-layout.json';
export const ECHOO_DATA_LAYOUT_VERSION = 1;
export const LEGACY_MIGRATION_COMMAND = 'npm run storage:migrate';

const LEGACY_DATABASE_FILES = [
  'echoo-studio.sqlite',
  'echoo-studio.sqlite-wal',
  'echoo-studio.sqlite-shm',
] as const;
/**
 * Legacy media-tool scratch (hotfix DATA-ROOT-01). Slice 2a wrote per-run work directories under
 * `<data root>/media-tooling`; they now live under the private runtime root. A leftover is accepted
 * only as a plain directory, and its contents are never read, followed or deleted.
 */
export const LEGACY_MEDIA_SCRATCH_ENTRY = 'media-tooling';
const RECOGNIZED_ENTRIES = new Set([
  ECHOO_DATA_MARKER,
  'echoo-studio.sqlite',
  'echoo-studio.sqlite-wal',
  'echoo-studio.sqlite-shm',
  'm01-assets',
  'diagnostics',
  'prompt-assist',
  'ai-qc',
  'ai-cut',
  LEGACY_MEDIA_SCRATCH_ENTRY,
  'staging',
]);
const CURRENT_MIGRATION_NAMES = [
  '001_initial',
  '002_koc_channel_profiles',
  '003_koc_scripts',
  '004_job_script_bindings',
  '005_koc_references',
  '006_preflight_reports',
  '007_approval_requests',
  '008_preflight_provenance',
  '009_attempt_deadlines',
  '010_request_ledger',
  '011_locator_registry',
  '012_human_presence_proofs',
  '013_client_requests',
  '014_live_execution',
  '015_generation_intent_and_results',
  '016_m05_lineage_constraints',
  '017_live_authorization_release',
  '018_batch_candidates',
  '019_studio_product_state',
  '020_studio_content_and_characters',
  '021_studio_workspace',
  '022_studio_creation_inputs',
  '023_generation_intent_media_shape',
  '024_presence_sessions_and_policy',
  '025_storyboard_frame_choice',
  '026_storyboard_frame_choice_constraint',
  '027_scene_records_and_generated_library',
  '028_generation_drafts_and_retry_lineage',
  '029_project_storage_and_exports',
  '030_project_export_corrections',
  '031_system_settings',
  '032_live_concurrency',
  '033_live_launch_stagger',
  '034_studio_shots',
  '035_studio_editor_core',
  '036_studio_editor_proposals',
  '037_studio_media_tooling',
  '038_studio_local_render',
  '039_studio_film_documents',
  '040_studio_media_analysis',
  '041_studio_workflow_runs',
  '042_studio_director_sources',
  '043_studio_segment_intelligence',
  '044_generation_video_mode',
  '045_generation_preparations',
  '046_chrome_headless_setting',
  '047_studio_ai_qc_decisions',
  '048_result_download_recovery',
  '049_production_runs',
] as const;

export type EchooRootSource = 'environment' | 'repository-default' | 'injected';

export type ResolvedEchooRoots = {
  repositoryRoot: string;
  repositoryIdentity: string;
  stateRoot: string;
  stateRootSource: EchooRootSource;
  runtimeRoot: string;
  legacyRoot: string;
};

export type LegacyDatabaseFingerprint = Record<
  (typeof LEGACY_DATABASE_FILES)[number],
  { sizeBytes: number; modifiedAtMilliseconds: number } | null
>;

export type EchooMigrationCompletion = {
  legacySourcePath: string;
  completedAt: string;
  databaseLogicalDigest: string;
  assets: { files: number; bytes: number; aggregateDigest: string };
  legacyDatabaseFingerprint: LegacyDatabaseFingerprint;
};

type EchooLayoutMarker = {
  product: 'echoo-studio';
  layoutVersion: typeof ECHOO_DATA_LAYOUT_VERSION;
  migrationCompletion?: EchooMigrationCompletion;
};

export class EchooBootstrapError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
    public readonly expectedPath: string,
  ) {
    super(`${message}: ${expectedPath}`);
    this.name = 'EchooBootstrapError';
  }
}

function packageMarker(directory: string): boolean {
  const packagePath = path.join(directory, 'package.json');
  if (!existsSync(packagePath)) return false;
  try {
    const parsed = JSON.parse(readFileSync(packagePath, 'utf8')) as { name?: unknown };
    return parsed.name === 'echoo-studio';
  } catch {
    return false;
  }
}

/** Finds the repository from a module location, never from the process working directory. */
export function findEchooRepositoryRoot(modulePath: string): string {
  let cursor = path.resolve(modulePath);
  if (existsSync(cursor) && !statSync(cursor).isDirectory()) cursor = path.dirname(cursor);
  for (;;) {
    if (packageMarker(cursor)) return realpathSync.native(cursor);
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      throw new EchooBootstrapError(
        'ECHOO_REPOSITORY_NOT_FOUND',
        'The echoo-studio repository marker was not found from the executing module',
        path.resolve(modulePath),
      );
    }
    cursor = parent;
  }
}

function normalized(pathname: string): string {
  return path.resolve(pathname);
}

function contained(root: string, candidate: string): boolean {
  const relative = path.relative(normalized(root), normalized(candidate));
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

export function repositoryIdentity(repositoryRoot: string): string {
  const canonical = realpathSync.native(repositoryRoot);
  return createHash('sha256').update(canonical.toLowerCase(), 'utf8').digest('hex').slice(0, 24);
}

export function resolveEchooRoots(options: {
  modulePath: string;
  environment?: NodeJS.ProcessEnv;
  stateRoot?: string;
  stateRootSource?: EchooRootSource;
  runtimeRoot?: string;
  legacyRoot?: string;
}): ResolvedEchooRoots {
  const environment = options.environment ?? process.env;
  const repositoryRoot = findEchooRepositoryRoot(options.modulePath);
  const configured = options.stateRoot ?? environment.ECHOO_STATE_ROOT;
  const source =
    options.stateRootSource ??
    (options.stateRoot ? 'injected' : configured ? 'environment' : 'repository-default');
  let stateRoot: string;
  if (configured) {
    stateRoot = path.isAbsolute(configured)
      ? normalized(configured)
      : normalized(path.join(repositoryRoot, configured));
    if (!path.isAbsolute(configured) && !contained(repositoryRoot, stateRoot)) {
      throw new EchooBootstrapError(
        'ECHOO_STATE_ROOT_ESCAPE',
        'A relative ECHOO_STATE_ROOT may not escape the repository',
        stateRoot,
      );
    }
  } else stateRoot = path.join(repositoryRoot, '.echoo-data');
  const localAppData = environment.LOCALAPPDATA;
  if (!localAppData && (!options.runtimeRoot || !options.legacyRoot)) {
    throw new EchooBootstrapError(
      'LOCALAPPDATA_REQUIRED',
      'LOCALAPPDATA is required to resolve Echoo runtime paths',
      stateRoot,
    );
  }
  const identity = repositoryIdentity(repositoryRoot);
  return {
    repositoryRoot,
    repositoryIdentity: identity,
    stateRoot,
    stateRootSource: source,
    runtimeRoot:
      options.runtimeRoot ?? path.join(localAppData as string, 'EchooStudioRuntime', identity),
    legacyRoot: options.legacyRoot ?? path.join(localAppData as string, 'EchooStudio'),
  };
}

function refuse(code: string, message: string, expectedPath: string): never {
  throw new EchooBootstrapError(code, message, normalized(expectedPath));
}

function rejectReparsePath(target: string): void {
  const resolved = normalized(target);
  let cursor = path.parse(resolved).root;
  for (const segment of resolved.slice(cursor.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    if (!existsSync(cursor)) continue;
    const entry = lstatSync(cursor);
    if (entry.isSymbolicLink()) {
      refuse(
        'ECHOO_ROOT_REPARSE_POINT',
        'Echoo refuses a reparse or symbolic-link data root',
        resolved,
      );
    }
  }
}

/** Scratch, staging and QC artifact entries must be real directories; never traverse them. */
function onlyRecognizedEntries(root: string, entries: readonly string[]): boolean {
  if (entries.some((entry) => !RECOGNIZED_ENTRIES.has(entry))) return false;
  return [LEGACY_MEDIA_SCRATCH_ENTRY, 'staging', 'ai-qc', 'ai-cut'].every((entry) => {
    if (!entries.includes(entry)) return true;
    const scratch = lstatSync(path.join(root, entry));
    return scratch.isDirectory() && !scratch.isSymbolicLink();
  });
}

function recognizedDatabase(databasePath: string): boolean {
  return appliedMigrationIdentity(databasePath) !== null;
}

function recognizedCurrentDatabase(databasePath: string): boolean {
  const rows = appliedMigrationIdentity(databasePath);
  if (!rows) return false;
  // Allow only known layouts. The migration runner upgrades supported older layouts after adoption.
  if (
    rows.length !== 28 &&
    rows.length !== 29 &&
    rows.length !== 34 &&
    rows.length !== 37 &&
    rows.length !== 38 &&
    rows.length !== 48 &&
    rows.length !== CURRENT_MIGRATION_NAMES.length
  )
    return false;
  return rows.every(
    (row, index) => row.version === index + 1 && row.name === CURRENT_MIGRATION_NAMES[index],
  );
}

export function hasRecognizedEchooData(root: string): boolean {
  return (
    recognizedDatabase(path.join(root, 'echoo-studio.sqlite')) ||
    existsSync(path.join(root, 'm01-assets'))
  );
}

function legacyLayoutPresent(root: string): boolean {
  return (
    existsSync(path.join(root, 'echoo-studio.sqlite')) || existsSync(path.join(root, 'm01-assets'))
  );
}

export function fingerprintLegacyDatabaseFiles(root: string): LegacyDatabaseFingerprint {
  return Object.fromEntries(
    LEGACY_DATABASE_FILES.map((name) => {
      const file = path.join(root, name);
      if (!existsSync(file)) return [name, null];
      const stats = statSync(file);
      if (!stats.isFile()) {
        refuse('ECHOO_LEGACY_FINGERPRINT_INVALID', 'A legacy database path is not a file', root);
      }
      return [name, { sizeBytes: stats.size, modifiedAtMilliseconds: stats.mtimeMs }];
    }),
  ) as LegacyDatabaseFingerprint;
}

function writeMarker(root: string, migrationCompletion?: EchooMigrationCompletion): void {
  const marker = path.join(root, ECHOO_DATA_MARKER);
  const temporary = `${marker}.tmp-${randomUUID()}`;
  const payload: EchooLayoutMarker = {
    product: 'echoo-studio',
    layoutVersion: ECHOO_DATA_LAYOUT_VERSION,
    ...(migrationCompletion ? { migrationCompletion } : {}),
  };
  writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    flag: 'wx',
  });
  renameSync(temporary, marker);
}

function validFingerprint(value: unknown): value is LegacyDatabaseFingerprint {
  if (!value || typeof value !== 'object') return false;
  return LEGACY_DATABASE_FILES.every((name) => {
    const entry = (value as Record<string, unknown>)[name];
    if (entry === null) return true;
    if (!entry || typeof entry !== 'object') return false;
    const typed = entry as { sizeBytes?: unknown; modifiedAtMilliseconds?: unknown };
    return (
      typeof typed.sizeBytes === 'number' &&
      Number.isSafeInteger(typed.sizeBytes) &&
      typed.sizeBytes >= 0 &&
      typeof typed.modifiedAtMilliseconds === 'number' &&
      Number.isFinite(typed.modifiedAtMilliseconds) &&
      typed.modifiedAtMilliseconds >= 0
    );
  });
}

function validMigrationCompletion(value: unknown): value is EchooMigrationCompletion {
  if (!value || typeof value !== 'object') return false;
  const completion = value as Partial<EchooMigrationCompletion>;
  return (
    typeof completion.legacySourcePath === 'string' &&
    path.isAbsolute(completion.legacySourcePath) &&
    typeof completion.completedAt === 'string' &&
    Number.isFinite(Date.parse(completion.completedAt)) &&
    typeof completion.databaseLogicalDigest === 'string' &&
    /^[a-f0-9]{64}$/u.test(completion.databaseLogicalDigest) &&
    !!completion.assets &&
    typeof completion.assets === 'object' &&
    Number.isSafeInteger(completion.assets.files) &&
    completion.assets.files >= 0 &&
    Number.isSafeInteger(completion.assets.bytes) &&
    completion.assets.bytes >= 0 &&
    /^[a-f0-9]{64}$/u.test(completion.assets.aggregateDigest) &&
    validFingerprint(completion.legacyDatabaseFingerprint)
  );
}

function verifyMarker(root: string): EchooLayoutMarker {
  const markerPath = path.join(root, ECHOO_DATA_MARKER);
  let marker: unknown;
  try {
    marker = JSON.parse(readFileSync(markerPath, 'utf8')) as unknown;
  } catch {
    refuse('ECHOO_ROOT_MARKER_INVALID', 'Echoo data-root marker is missing or invalid', root);
  }
  if (
    !marker ||
    typeof marker !== 'object' ||
    (marker as { product?: unknown }).product !== 'echoo-studio' ||
    (marker as { layoutVersion?: unknown }).layoutVersion !== ECHOO_DATA_LAYOUT_VERSION
  ) {
    refuse('ECHOO_ROOT_LAYOUT_UNSUPPORTED', 'Echoo data-root layout is unsupported', root);
  }
  const typed = marker as EchooLayoutMarker;
  if (
    typed.migrationCompletion !== undefined &&
    !validMigrationCompletion(typed.migrationCompletion)
  ) {
    refuse('ECHOO_ROOT_MARKER_INVALID', 'Echoo data-root migration completion is invalid', root);
  }
  return typed;
}

function verifyWritableAtomicRename(root: string): void {
  const first = path.join(root, `.echoo-write-probe-${randomUUID()}`);
  const second = `${first}.renamed`;
  try {
    writeFileSync(first, 'echoo-root-probe\n', { encoding: 'utf8', flag: 'wx' });
    renameSync(first, second);
    rmSync(second);
  } catch {
    try {
      rmSync(first, { force: true });
      rmSync(second, { force: true });
    } catch {
      // The original failure remains the refusal reason.
    }
    refuse('ECHOO_ROOT_NOT_WRITABLE', 'Echoo data root failed its atomic-rename probe', root);
  }
}

export type DataRootProbePort = { verify(root: string): void };
const defaultDataRootProbe: DataRootProbePort = { verify: verifyWritableAtomicRename };

function sameCanonicalPath(left: string, right: string): boolean {
  const normalizeForComparison = (value: string): string => {
    const resolved = normalized(value);
    const canonical = existsSync(resolved) ? realpathSync.native(resolved) : resolved;
    return process.platform === 'win32'
      ? path.normalize(canonical).toLowerCase()
      : path.normalize(canonical);
  };
  return normalizeForComparison(left) === normalizeForComparison(right);
}

function verifyLegacyCompletion(
  root: string,
  legacyRoot: string,
  marker: EchooLayoutMarker,
  notice: (message: string) => void,
): void {
  const completion = marker.migrationCompletion;
  if (!completion) {
    refuse(
      'ECHOO_LEGACY_MIGRATION_UNVERIFIED',
      `Legacy Echoo data exists without a verified migration; stop Echoo and run ${LEGACY_MIGRATION_COMMAND}`,
      root,
    );
  }
  const canonicalLegacy = realpathSync.native(legacyRoot);
  if (!sameCanonicalPath(completion.legacySourcePath, canonicalLegacy)) {
    refuse(
      'ECHOO_LEGACY_SOURCE_MISMATCH',
      'The migration completion belongs to a different legacy root',
      root,
    );
  }
  const currentFingerprint = fingerprintLegacyDatabaseFiles(canonicalLegacy);
  if (JSON.stringify(currentFingerprint) !== JSON.stringify(completion.legacyDatabaseFingerprint)) {
    refuse(
      'ECHOO_LEGACY_CHANGED_AFTER_MIGRATION',
      'The old root was modified after migration; Echoo will not merge or choose a root',
      root,
    );
  }
  notice(
    `Legacy data root still present at ${canonicalLegacy}; remove it manually after acceptance.`,
  );
}

/** Writes the verified completion record as the final migration operation. */
export function completeEchooStorageMigration(
  root: string,
  completion: EchooMigrationCompletion,
  probe: DataRootProbePort = defaultDataRootProbe,
): void {
  const destination = normalized(root);
  rejectReparsePath(destination);
  if (!existsSync(destination) || !statSync(destination).isDirectory()) {
    refuse('ECHOO_ROOT_UNAVAILABLE', 'The migration destination is unavailable', destination);
  }
  const entries = readdirSync(destination);
  if (
    entries.includes(ECHOO_DATA_MARKER) ||
    !onlyRecognizedEntries(destination, entries) ||
    !recognizedCurrentDatabase(path.join(destination, 'echoo-studio.sqlite'))
  ) {
    refuse(
      'ECHOO_MIGRATION_DESTINATION_INVALID',
      'The verified migration destination does not match the current Echoo layout',
      destination,
    );
  }
  if (!validMigrationCompletion(completion)) {
    refuse(
      'ECHOO_MIGRATION_COMPLETION_INVALID',
      'The migration completion record is invalid',
      destination,
    );
  }
  probe.verify(destination);
  writeMarker(destination, completion);
}

/** Creates or adopts the data root. Call before bind, SQLite, workers, or discovery. */
export function prepareEchooDataRoot(
  roots: ResolvedEchooRoots,
  probe: DataRootProbePort = defaultDataRootProbe,
  notice: (message: string) => void = (message) => process.stdout.write(`${message}\n`),
): void {
  const root = normalized(roots.stateRoot);
  rejectReparsePath(root);
  const legacyRoot = normalized(roots.legacyRoot);
  const separateLegacyRoot = !sameCanonicalPath(legacyRoot, root);
  const legacyPresent =
    separateLegacyRoot && existsSync(legacyRoot) && legacyLayoutPresent(legacyRoot);
  if (!existsSync(root)) {
    if (legacyPresent) {
      refuse(
        'ECHOO_LEGACY_MIGRATION_REQUIRED',
        `Legacy Echoo data exists; stop Echoo and run ${LEGACY_MIGRATION_COMMAND}`,
        root,
      );
    }
    mkdirSync(root, { recursive: true });
    rejectReparsePath(root);
    probe.verify(root);
    writeMarker(root);
    return;
  }
  if (!statSync(root).isDirectory())
    refuse('ECHOO_ROOT_NOT_DIRECTORY', 'Echoo data root is not a directory', root);
  const entries = readdirSync(root);
  if (legacyPresent && !entries.includes(ECHOO_DATA_MARKER)) {
    refuse(
      'ECHOO_LEGACY_MIGRATION_UNVERIFIED',
      `Legacy Echoo data exists without a verified migration; stop Echoo and run ${LEGACY_MIGRATION_COMMAND}`,
      root,
    );
  }
  if (entries.includes(ECHOO_DATA_MARKER)) {
    const marker = verifyMarker(root);
    if (!onlyRecognizedEntries(root, entries)) {
      refuse('ECHOO_ROOT_UNKNOWN_CONTENT', 'Echoo data root contains unknown content', root);
    }
    if (legacyPresent) verifyLegacyCompletion(root, legacyRoot, marker, notice);
    probe.verify(root);
    return;
  }
  if (entries.length === 0) {
    probe.verify(root);
    writeMarker(root);
    return;
  }
  if (
    roots.stateRootSource !== 'repository-default' &&
    !legacyPresent &&
    onlyRecognizedEntries(root, entries) &&
    recognizedCurrentDatabase(path.join(root, 'echoo-studio.sqlite'))
  ) {
    probe.verify(root);
    writeMarker(root);
    return;
  }
  refuse('ECHOO_ROOT_UNKNOWN_CONTENT', 'Echoo refuses an unmarked non-empty data root', root);
}

export function validateEchooDataRootForMcp(
  roots: ResolvedEchooRoots,
  discoveryFilename: string,
): void {
  const root = normalized(roots.stateRoot);
  rejectReparsePath(root);
  if (!existsSync(root) || !existsSync(path.join(root, ECHOO_DATA_MARKER))) {
    refuse('ECHOO_ROOT_UNAVAILABLE', 'The initialized Echoo data root is unavailable', root);
  }
  verifyMarker(root);
  if (existsSync(path.join(root, 'runtime', discoveryFilename))) {
    refuse('ECHOO_DISCOVERY_IN_DATA_ROOT', 'Discovery under EchooDataRoot is rejected', root);
  }
}

export type RuntimeAclPort = {
  establishAndVerify(root: string): void;
};

export const windowsRuntimeAcl: RuntimeAclPort = {
  establishAndVerify(root: string): void {
    if (process.platform !== 'win32') {
      refuse('ECHOO_RUNTIME_ACL_UNSUPPORTED', 'Private runtime ACLs require Windows', root);
    }
    const whoami = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    const sid = /"(S-1-[0-9-]+)"/u.exec(whoami)?.[1];
    if (!sid)
      refuse('ECHOO_RUNTIME_ACL_FAILED', 'The current Windows user SID is unavailable', root);
    const currentSid = sid;
    const currentAccount = execFileSync('whoami.exe', [], {
      encoding: 'utf8',
      windowsHide: true,
    })
      .trim()
      .toLowerCase();
    execFileSync(
      'icacls.exe',
      [
        root,
        '/inheritance:r',
        '/grant:r',
        `*${currentSid}:(OI)(CI)F`,
        '/grant:r',
        '*S-1-5-18:(OI)(CI)F',
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    const acl = execFileSync('icacls.exe', [root], {
      encoding: 'utf8',
      windowsHide: true,
    }).toLowerCase();
    if (
      (!acl.includes(currentAccount) && !acl.includes(currentSid.toLowerCase())) ||
      (!acl.includes('system') && !acl.includes('s-1-5-18')) ||
      acl.includes('(i)') ||
      acl.includes('everyone') ||
      acl.includes('authenticated users') ||
      acl.includes('builtin\\users')
    ) {
      refuse('ECHOO_RUNTIME_ACL_FAILED', 'The private runtime ACL could not be verified', root);
    }
  },
};

/** Establishes the secret-bearing runtime root before the loopback socket is bound. */
export function preparePrivateRuntimeRoot(
  runtimeRoot: string,
  acl: RuntimeAclPort = windowsRuntimeAcl,
): string {
  const root = normalized(runtimeRoot);
  rejectReparsePath(root);
  mkdirSync(root, { recursive: true });
  rejectReparsePath(root);
  try {
    acl.establishAndVerify(root);
  } catch (error) {
    if (error instanceof EchooBootstrapError) throw error;
    refuse('ECHOO_RUNTIME_ACL_FAILED', 'The private runtime ACL could not be established', root);
  }
  return root;
}
