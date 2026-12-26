import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  allowlistAuditPayload,
  allowlistEventPayload,
  isForbiddenPayloadKey,
} from '../../packages/observability/src/index';
import {
  redactCapturedStructure,
  sanitizeCapturedString,
} from '../../apps/browser-worker/src/surface-evidence';
import { DISCOVERY_FILENAME } from '../../packages/loopback-transport/src/contracts/index';

/**
 * KI-132. An agent read the control plane's runtime discovery file and saw the local service token
 * it carries. Reporting that was right; the token was never used and the process it belonged to was
 * already dead. This is the structural half of the answer: whatever an agent happens to read, a
 * token-shaped value may not come back out through a journal, an evidence file, or a report.
 *
 * The token here is minted exactly the way the loopback server mints its own —
 * `randomBytes(32).toString('base64url')` — rather than being a hand-written constant, so the rule
 * is exercised against the real value space and not against one convenient example.
 */
describe('the service-token boundary', () => {
  const serviceToken = (): string => randomBytes(32).toString('base64url');

  it('redacts every token the real generator can produce, not almost every one', () => {
    // A hundred independent tokens. The previous rule required two digits in the run and would have
    // let roughly one in a hundred and seventy through, which is exactly the kind of "almost always"
    // that is not a boundary.
    const survivors = Array.from({ length: 100 }, () => serviceToken()).filter(
      (token) => sanitizeCapturedString(token) !== '[redacted:token]',
    );
    expect(survivors).toEqual([]);
  });

  it('keeps the token out of an evidence structure however deeply it is nested', () => {
    const token = serviceToken();
    const redacted = redactCapturedStructure({
      accessibleName: token,
      nested: { list: [token, 'Start generation'], count: 3 },
      serviceToken: token,
    }) as Record<string, unknown>;
    expect(JSON.stringify(redacted)).not.toContain(token);
    // The positive control beside it: ordinary observed provider text survives untouched, so the
    // redaction proves the shape rule rather than proving everything is erased.
    expect(JSON.stringify(redacted)).toContain('Start generation');
    // And a forbidden key does not survive at all, whatever its value.
    expect(redacted).not.toHaveProperty('serviceToken');
  });

  /**
   * The three sinks §9 names — a journal, an evidence file, and a report — are all written by code
   * that has no way to obtain the token in the first place. That is the guarantee, and it is
   * asserted rather than described: durable files carry machine identities that must round-trip, so
   * blanket-redacting them would break the code that reads them back, and the boundary that matters
   * is the one below.
   */
  it('never reads a captured page string into a file without the shape rules (mutation-sensitive)', () => {
    const evidence = readFileSync(
      path.resolve(__dirname, '../../apps/browser-worker/src/surface-evidence.ts'),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gmu, '');
    // Every captured field reaches a document through the sanitizer, and the deny-key rule runs
    // beside it. Both are asserted here so that removing either one fails a test rather than
    // quietly widening what a durable file may contain.
    expect(evidence).toMatch(/accessibleName: sanitizeCapturedString\(/u);
    expect(evidence).toMatch(/isForbiddenPayloadKey\(/u);
  });

  it('keeps the token out of every durable event and audit payload', () => {
    const token = serviceToken();
    // By key: any key naming a credential is stripped before a value is even looked at.
    expect(isForbiddenPayloadKey('serviceToken')).toBe(true);
    expect(isForbiddenPayloadKey('sessionToken')).toBe(true);
    expect(isForbiddenPayloadKey('candidateOrdinal')).toBe(false);
    const event = allowlistEventPayload('browser_operation_failed', {
      failureKind: 'surface_changed',
      serviceToken: token,
    });
    expect(JSON.stringify(event)).not.toContain(token);
    expect(event).toMatchObject({ failureKind: 'surface_changed', strippedFieldCount: 1 });
    const audit = allowlistAuditPayload('projects_create', { serviceToken: token });
    expect(JSON.stringify(audit)).not.toContain(token);
  });

  it('persists only bounded KI-194 reconciliation and TOCTOU measurements', () => {
    const event = allowlistEventPayload('generation_step', {
      step: 'create_attempt',
      stepDeadlineMilliseconds: 0,
      reconciliationReads: 2,
      reconciliationAbsorbed: 1,
      finalBaselineAt: '2026-09-18T14:00:00.000Z',
      createAttemptAt: '2026-09-18T14:00:00.125Z',
      toctouGapMilliseconds: 125,
      rawProviderUrl: 'https://provider.invalid/media?KeyName=secret',
    });
    expect(event).toMatchObject({
      step: 'create_attempt',
      reconciliationReads: 2,
      reconciliationAbsorbed: 1,
      toctouGapMilliseconds: 125,
      strippedFieldCount: 1,
    });
    expect(JSON.stringify(event)).not.toMatch(/provider\.invalid|KeyName|secret/u);
  });

  /**
   * The other half of KI-132: the file is excluded from what an agent reads by default. A deny rule
   * is a configuration fact, so it is asserted rather than described.
   */
  it('excludes the runtime discovery file from what an agent reads by default', () => {
    const settings = JSON.parse(
      readFileSync(path.resolve(__dirname, '../../.claude/settings.json'), 'utf8'),
    ) as { permissions?: { deny?: string[] } };
    const deny = settings.permissions?.deny ?? [];
    expect(deny.some((rule) => rule.includes(DISCOVERY_FILENAME))).toBe(true);
    expect(DISCOVERY_FILENAME).toBe('control-plane.discovery.json');
  });

  /**
   * Only the transport client may read the discovery file at all. Everything else — the worker, the
   * adapters, the application layer — reaches the control plane through that client.
   */
  it('reads the discovery file from exactly one module (mutation-sensitive)', () => {
    const readers = ['packages/loopback-transport/src/service-client/index.ts'];
    const scan = ['apps', 'packages'].flatMap((root) =>
      listSourceFiles(path.resolve(__dirname, '../../', root)),
    );
    const offenders = scan.filter((file) => {
      const relative = path.relative(path.resolve(__dirname, '../../'), file).replaceAll('\\', '/');
      if (readers.includes(relative)) return false;
      const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gmu, '');
      return /readFileSync\([^)]*DISCOVERY_FILENAME/u.test(source);
    });
    expect(offenders).toEqual([]);
  });
});

function listSourceFiles(root: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) out.push(full);
  }
  return out;
}
