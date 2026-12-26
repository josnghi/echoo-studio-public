import { describe, expect, it } from 'vitest';
import { operationDiagnostic } from '../../packages/loopback-transport/src/server/operation-diagnostic';

describe('local operation diagnostics', () => {
  it('keeps one JSON line, safe identifiers and repository stack frames without arbitrary message/body/credential text', () => {
    const error = new Error('BODY_MARKER token=TOKEN_MARKER C:\\private\\data.sqlite');
    error.stack =
      'Error: BODY_MARKER\n at run (D:\\repo\\packages\\application\\src\\qc.ts:12:3)\n at user (C:\\private\\cookies.txt:9:4)\n at fs (node:fs:1:2)';
    const line = operationDiagnostic({
      timestamp: '2026-11-06T00:00:00.000Z',
      operation: 'studioTechnicalQcStart',
      requestId: 'ecf34d07-b129-4b81-b5a1-5c9f805d0e5f',
      error,
      repositoryRoot: 'D:\\repo',
    });
    expect(JSON.parse(line)).toMatchObject({
      operation: 'studioTechnicalQcStart',
      requestId: 'ecf34d07-b129-4b81-b5a1-5c9f805d0e5f',
      errorClass: 'Error',
      stack: ['packages/application/src/qc.ts:12:3'],
    });
    expect(line.trim().split('\n')).toHaveLength(1);
    expect(line).not.toMatch(/BODY_MARKER|TOKEN_MARKER|private|cookies|D:|C:/u);
  });
  it('retains safe structural runtime messages and hashes free-form request ids', () => {
    const error = new TypeError('Do not know how to serialize a BigInt');
    const line = operationDiagnostic({
      timestamp: '2026-11-06T00:00:00.000Z',
      operation: 'studioTechnicalQcStart',
      requestId: 'BODY_MARKER token=TOKEN_MARKER',
      error,
      repositoryRoot: 'D:\\repo',
    });
    expect(JSON.parse(line)).toMatchObject({
      errorClass: 'TypeError',
      message: 'Do not know how to serialize a BigInt',
      requestId: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
    });
    expect(line).not.toMatch(/BODY_MARKER|TOKEN_MARKER/u);
  });
});
