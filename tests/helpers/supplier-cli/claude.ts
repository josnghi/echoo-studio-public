import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { claudeDialect } from '../../../packages/adapters/src/supplier-cli/claude';
import type { SupplierCliDialect } from '../../../packages/adapters/src/supplier-cli/dialect';

const repositoryRoot = path.resolve(__dirname, '..', '..', '..');
export const MOCK_CLAUDE_CLI = path.join(__dirname, 'mock-claude-cli.ts');
const TSX_LOADER = pathToFileURL(
  path.join(repositoryRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs'),
).href;

/**
 * The Claude Code dialect, unchanged, run through node + the mock Claude script. Only the argv
 * prefix differs, so the real argument array, stdin prompt, parser, environment allowlist and kill
 * path are all exercised.
 */
export function mockClaudeDialect(
  pidFile?: string,
  inner: SupplierCliDialect = claudeDialect,
): SupplierCliDialect {
  const prefix = [
    '--import',
    TSX_LOADER,
    MOCK_CLAUDE_CLI,
    ...(pidFile ? ['--pid-file', pidFile] : []),
    '--',
  ];
  return {
    ...inner,
    versionArgs: [...prefix, ...inner.versionArgs],
    buildArgs: (input) => [...prefix, ...inner.buildArgs(input)],
  };
}
