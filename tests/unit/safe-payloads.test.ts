import { describe, expect, it } from 'vitest';
import {
  allowlistAuditPayload,
  allowlistEventPayload,
  isForbiddenPayloadKey,
  MAX_SAFE_PAYLOAD_BYTES,
} from '../../packages/observability/src/index';

describe('central event and audit payload allowlisting', () => {
  it('exposes one deny-key rule for every persisted diagnostic boundary', () => {
    for (const key of ['apiToken', 'cookieJar', 'sessionPath', 'authorizationHeader']) {
      expect(isForbiddenPayloadKey(key), key).toBe(true);
    }
    expect(isForbiddenPayloadKey('interactionType')).toBe(false);
  });

  it('retains approved fields, lastRunId, and the reserved stripped count', () => {
    const payload = allowlistEventPayload('recovery_attempts_exhausted', {
      error: {
        code: 'RECOVERY_ATTEMPTS_EXHAUSTED',
        category: 'worker',
        message: 'Safe failure',
        retryable: false,
        stack: 'private stack',
      },
      lastRunId: 'run_safe',
      maximumTotalAttempts: 3,
      token: 'must never persist',
      nested: { cookie: 'private', path: 'C:\\private' },
      strippedFieldCount: 2,
    });
    expect(payload).toMatchObject({
      error: {
        code: 'RECOVERY_ATTEMPTS_EXHAUSTED',
        category: 'worker',
        message: 'Safe failure',
        retryable: false,
      },
      lastRunId: 'run_safe',
      maximumTotalAttempts: 3,
      strippedFieldCount: expect.any(Number),
    });
    expect(JSON.stringify(payload)).not.toMatch(/stack|token|cookie|private|C:\\/iu);
    expect(Number(payload.strippedFieldCount)).toBeGreaterThan(2);
  });

  it('bounds SafeError messages and total serialized size', () => {
    const payload = allowlistEventPayload('job_failed', {
      error: {
        code: 'FAILED',
        category: 'worker',
        message: 'x'.repeat(50_000),
        retryable: false,
      },
      blob: 'y'.repeat(50_000),
    });
    expect((payload.error as { message: string }).message.length).toBeLessThanOrEqual(512);
    expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).toBeLessThanOrEqual(
      MAX_SAFE_PAYLOAD_BYTES,
    );
    expect(payload.strippedFieldCount).toEqual(expect.any(Number));
  });

  it('reduces unknown event and audit types without throwing', () => {
    expect(
      allowlistEventPayload('future_unknown_event', { prompt: 'private', arbitrary: { a: 1 } }),
    ).toEqual({ strippedFieldCount: expect.any(Number) });
    expect(
      allowlistAuditPayload('future_unknown_audit', { providerBody: { raw: 'private' } }),
    ).toEqual({ strippedFieldCount: expect.any(Number) });
  });
});
