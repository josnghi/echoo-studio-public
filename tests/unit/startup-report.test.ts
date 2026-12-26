import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { startupFailureReport } from '../../apps/control-plane/src/startup-report';

/**
 * M06-1d §3. The control plane must not discard the reason it failed.
 *
 * The defect this replaces was not a missing feature. It was a `catch` that took a precise,
 * actionable SQLite error and printed one sentence containing none of it, at the one place that runs
 * before every other error surface in the product.
 */
describe('control-plane startup failure reporting', () => {
  const sqliteFailure = (): Error => {
    const error = new Error(
      'error in trigger media_operations_provider_execution_match_insert: no such column: NEW.provider_execution_id',
    );
    (error as { code?: string }).code = 'ERR_SQLITE_ERROR';
    return error;
  };

  it('prints the message and the code, which is what makes the failure actionable', () => {
    const report = startupFailureReport(sqliteFailure(), {});
    expect(report).toContain('ERR_SQLITE_ERROR');
    expect(report).toContain('media_operations_provider_execution_match_insert');
    expect(report).toContain('no such column: NEW.provider_execution_id');
  });

  it('keeps the stack behind a flag, and says how to ask for it', () => {
    const withoutFlag = startupFailureReport(sqliteFailure(), {});
    expect(withoutFlag).not.toContain('at ');
    expect(withoutFlag).toContain('ECHOO_DEBUG_STARTUP=1');

    const withFlag = startupFailureReport(sqliteFailure(), { ECHOO_DEBUG_STARTUP: '1' });
    expect(withFlag).toContain('at ');
    // The invitation is pointless once it has been accepted.
    expect(withFlag).not.toContain('Run again with');
  });

  it('reports a thrown non-error rather than printing nothing', () => {
    // The negative control for the shape the old handler had: whatever arrives, something true
    // about it is printed.
    expect(startupFailureReport('a plain string', {})).toContain('a plain string');
  });

  it('no longer claims the control plane failed safely and leaves it there', () => {
    // The exact sentence the Product Owner read. Asserted against the source, because the defect was
    // that this string was the *entire* output, and a test that only checked the new function would
    // not notice the old handler still being wired up.
    const source = readFileSync(
      path.resolve(__dirname, '..', '..', 'apps', 'control-plane', 'src', 'main.ts'),
      'utf8',
    );
    expect(source).not.toContain('Echoo Studio control plane failed safely');
    expect(source).toContain('startupFailureReport(error)');
  });
});
