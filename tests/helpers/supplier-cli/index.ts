import { EventEmitter } from 'node:events';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { agyDialect } from '../../../packages/adapters/src/supplier-cli/agy';
import type { SupplierCliDialect } from '../../../packages/adapters/src/supplier-cli/dialect';
import type {
  SupplierProcessRequest,
  SupplierProcessResult,
  SupplierProcessRunner,
} from '../../../packages/adapters/src/supplier-cli/process';
import {
  nodeSupplierCliFiles,
  type SupplierCliFiles,
} from '../../../packages/adapters/src/supplier-cli/runner';

const repositoryRoot = path.resolve(__dirname, '..', '..', '..');
export const MOCK_CLI = path.join(__dirname, 'mock-cli.ts');
const TSX_LOADER = pathToFileURL(
  path.join(repositoryRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs'),
).href;

/**
 * The agy dialect, unchanged, run through node + the mock script. Only the argv prefix differs, so
 * the real argument array, stdin, parser, environment allowlist and kill path are all exercised.
 */
export function mockAgyDialect(
  pidFile?: string,
  inner: SupplierCliDialect = agyDialect,
): SupplierCliDialect {
  const prefix = [
    '--import',
    TSX_LOADER,
    MOCK_CLI,
    ...(pidFile ? ['--pid-file', pidFile] : []),
    '--',
  ];
  return {
    ...inner,
    versionArgs: [...prefix, ...inner.versionArgs],
    buildArgs: (input) => [...prefix, ...inner.buildArgs(input)],
  };
}

/** Records every path the adapter's own filesystem layer touches. */
export function spyFiles(inner: SupplierCliFiles = nodeSupplierCliFiles) {
  const touched: { op: string; target: string }[] = [];
  const note = (op: string, target: string) => touched.push({ op, target });
  const files: SupplierCliFiles = {
    lstat: (t) => (note('lstat', t), inner.lstat(t)),
    realpath: (t) => (note('realpath', t), inner.realpath(t)),
    sha256: (t) => (note('sha256', t), inner.sha256(t)),
    makeRunDirectory: async (root) => {
      const created = await inner.makeRunDirectory(root);
      note('makeRunDirectory', created);
      return created;
    },
    mkdir: (t) => (note('mkdir', t), inner.mkdir(t)),
    writeFile: (t, d) => (note('writeFile', t), inner.writeFile(t, d)),
    copyFile: (s, d) => (
      note('copyFile:source', s),
      note('copyFile:destination', d),
      inner.copyFile(s, d)
    ),
    remove: (t) => (note('remove', t), inner.remove(t)),
  };
  return { files, touched };
}

/** A scripted process runner: no process at all. */
export function scriptedRunner(
  script: (
    request: SupplierProcessRequest,
  ) => SupplierProcessResult | Promise<SupplierProcessResult>,
) {
  const requests: SupplierProcessRequest[] = [];
  const runner: SupplierProcessRunner = async (request) => {
    requests.push(request);
    request.onSpawn?.();
    return script(request);
  };
  return { runner, requests };
}

export const exited = (
  request: SupplierProcessRequest,
  lines: readonly (string | object)[],
  exitCode = 0,
  stderr = '',
): SupplierProcessResult => {
  for (const line of lines) request.onLine(typeof line === 'string' ? line : JSON.stringify(line));
  return { kind: 'exited', exitCode, stderr, stdoutBytes: 0 };
};

/** A fake ChildProcess for the spawn-level process-rule tests. */
export class FakeChild extends EventEmitter {
  public readonly stdout = new PassThrough();
  public readonly stderr = new PassThrough();
  public readonly stdin = new PassThrough();
  public readonly pid = 4242;
  public stdinText = '';
  public constructor() {
    super();
    this.stdin.on('data', (chunk: Buffer) => (this.stdinText += chunk.toString('utf8')));
  }
  public close(code: number | null): void {
    this.emit('close', code);
  }
}

export function fakeSpawn() {
  const calls: {
    executable: string;
    args: readonly string[];
    options: SpawnOptions;
    child: FakeChild;
  }[] = [];
  const spawnImpl = (executable: string, args: readonly string[], options: SpawnOptions) => {
    const child = new FakeChild();
    calls.push({ executable, args, options, child });
    queueMicrotask(() => child.emit('spawn'));
    return child as unknown as ChildProcess;
  };
  return { spawnImpl, calls };
}

/** Keys whose string values are enum-like labels (shown only when they look like an identifier). */
const LABEL_KEYS = new Set([
  'event',
  'type',
  'kind',
  'subtype',
  'status',
  'role',
  'state',
  'step_type',
  'stepType',
  'tool',
  'finished_reason',
]);
const LABEL_VALUE = /^[A-Za-z][A-Za-z0-9_.:-]{0,39}$/u;

/**
 * A value-free description of one JSON record for the PO smoke test: key names, value types, array
 * lengths and the labels of enum-like keys. Free text, ids and numbers are never included.
 */
export function describeShape(value: unknown, depth = 0): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    if (depth >= 4) return `array(${String(value.length)})`;
    const items = [...new Set(value.slice(0, 20).map((item) => describeShape(item, depth + 1)))];
    return `[${String(value.length)}: ${items.slice(0, 3).join(' | ')}]`;
  }
  if (typeof value !== 'object') return typeof value;
  if (depth >= 4) return 'object';
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, 24)
    .map(([key, child]) => {
      const name = key.replace(/[^A-Za-z0-9_.:-]/gu, '').slice(0, 40) || '?';
      return LABEL_KEYS.has(key) && typeof child === 'string' && LABEL_VALUE.test(child)
        ? `${name}="${child}"`
        : `${name}:${describeShape(child, depth + 1)}`;
    });
  return `{${entries.join(',')}}`;
}
