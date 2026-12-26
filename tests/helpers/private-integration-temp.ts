import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestProject } from 'vitest/node' with { 'resolution-mode': 'import' };

const aclOptions = { encoding: 'utf8', windowsHide: true } as const;

export default function setup(project: TestProject) {
  if (process.platform !== 'win32') return;

  const base = realpathSync(tmpdir());
  const root = realpathSync(mkdtempSync(path.join(base, 'echoo-integration-')));
  const verifyRoot = () => {
    const resolved = realpathSync(root);
    if (resolved !== root || path.dirname(resolved) !== base)
      throw new Error(
        'Integration fixture temp directory no longer resolves under its original root',
      );
  };
  const cleanup = () => {
    verifyRoot();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  };

  try {
    verifyRoot();
    const identity = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], aclOptions);
    const sid = /"(S-1-[0-9-]+)"/u.exec(identity)?.[1];
    if (!sid) throw new Error('Cannot identify the Windows user for integration fixture ACLs');
    execFileSync(
      'icacls.exe',
      [root, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '/grant:r', '*S-1-5-18:(OI)(CI)F'],
      aclOptions,
    );
    // Some temp hosts start with explicit broad grants, which /inheritance:r leaves in place.
    execFileSync(
      'icacls.exe',
      [root, '/remove', '*S-1-1-0', '*S-1-5-11', '*S-1-5-32-545'],
      aclOptions,
    );
    project.config.env = { ...project.config.env, TEMP: root, TMP: root };
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}
