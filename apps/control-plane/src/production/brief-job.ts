import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { replacePromptFile } from '../../../../packages/adapters/src/supplier-cli/prompt-assist-storage';
import {
  createSupplierRedactor,
  filterSupplierDiagnostic,
} from '../../../../packages/adapters/src/supplier-cli/runner';
import type {
  SupplierCliErrorCode,
  SupplierCliResult,
  SupplierCliStatus,
} from '../../../../packages/contracts/src/supplier-cli';
import { productionBriefTimeoutMs } from './planning';

export type BriefFailureCode =
  | 'PRODUCTION_SCRIPT_SUPPLIER_FAILED'
  | 'PRODUCTION_SCRIPT_NOT_JSON'
  | 'PRODUCTION_SCRIPT_SCHEMA_INVALID'
  | 'PRODUCTION_SCRIPT_CANCELLED';

export type BriefJobRecord = {
  id: string;
  startedAt: string;
  status: SupplierCliStatus;
  supplierStatus: SupplierCliStatus | null;
  supplierError: SupplierCliErrorCode | null;
  exitCode: number | null;
  timeoutMs: number;
  durationMs: number;
  outputPreview: string;
  code: string | null;
  importerError: string | null;
};

export class ProductionBriefJobStore {
  public constructor(private readonly root: string) {}

  public write(runId: string, revision: number, record: BriefJobRecord) {
    const file = this.file(runId, revision);
    mkdirSync(this.root, { recursive: true });
    writeFileSync(file + '.tmp', JSON.stringify(record), 'utf8');
    replacePromptFile(file + '.tmp', file);
  }

  public read(runId: string, revision: number): BriefJobRecord | null {
    try {
      return JSON.parse(readFileSync(this.file(runId, revision), 'utf8')) as BriefJobRecord;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  private file(runId: string, revision: number) {
    return path.join(this.root, `${runId}-${String(revision)}.json`);
  }
}

export function redactBriefDiagnostic(text: string, knownPaths: string[], byteLimit: number) {
  const safe = filterSupplierDiagnostic(createSupplierRedactor(knownPaths)(text));
  return new TextDecoder().decode(Buffer.from(safe).subarray(0, byteLimit), { stream: true });
}

export function briefJobRecord(
  job: { id: string; startedAt: string },
  result: SupplierCliResult | undefined,
  supplierError: SupplierCliErrorCode | null,
  failure: { code: string; importerError?: string } | undefined,
  now: string,
  knownPaths: string[],
): BriefJobRecord {
  const error = result?.error ?? supplierError;
  const text =
    error === 'supplier_auth_required' || error === 'supplier_identity_changed'
      ? ''
      : result?.status === 'completed'
        ? (result.text ?? (result.json === undefined ? '' : JSON.stringify(result.json)))
        : (result?.diagnostics.join('\n') ?? '');
  return {
    id: job.id,
    startedAt: job.startedAt,
    status:
      failure?.code === 'PRODUCTION_SCRIPT_CANCELLED'
        ? 'cancelled'
        : failure
          ? result?.status === 'timeout'
            ? 'timeout'
            : 'failed'
          : 'completed',
    supplierStatus: result?.status ?? null,
    supplierError: error,
    exitCode: result?.exitCode ?? null,
    timeoutMs: productionBriefTimeoutMs,
    durationMs: Math.max(0, Date.parse(now) - Date.parse(job.startedAt)),
    outputPreview: redactBriefDiagnostic(text, knownPaths, 2_048),
    code: failure?.code ?? null,
    importerError: failure?.importerError ?? null,
  };
}
