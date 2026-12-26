import type { StudioEditorRepository } from './studio-editor';
import { validateQCPass0Report } from '../../domain/src/cinematic-qc';
import type { QCPass0ReportV1 } from '../../contracts/src/cinematic-qc';
import { editorId } from '../../contracts/src/studio-editor';

type Database = ConstructorParameters<typeof StudioEditorRepository>[0];
export type TechnicalQcResultQuery =
  { runId: string } | { ownerId: string; sourceId: string; limit?: number };
export type TechnicalQcStoredResult = {
  runId: string;
  itemId: string;
  runState: string;
  itemState: string;
  stepState: string | null;
  segmentId: string | null;
  segmentRevision: number | null;
  assetSha256: string;
  assemblyId: string | null;
  clipRange: QCPass0ReportV1['coverage']['clipRange'];
  result:
    | null
    | { state: 'report_corrupt'; attemptId: string }
    | {
        state: 'published';
        attemptId: string;
        attemptState: string;
        reportDigest: string;
        outcome: QCPass0ReportV1['technicalOutcome'];
        coverage: Pick<QCPass0ReportV1['coverage'], 'coverageComplete' | 'clipRange'>;
        findings: Array<
          Pick<
            QCPass0ReportV1['findings'][number],
            'kind' | 'severity' | 'inPTS' | 'outPTS' | 'timebase'
          >
        >;
      };
};

/** Historical published metadata only. The caller holds the store's read transaction. */
export function readTechnicalQcResults(
  db: Database,
  input: TechnicalQcResultQuery,
): TechnicalQcStoredResult[] {
  const byRun = 'runId' in input;
  const rows = db
    .prepare(
      'SELECT i.id AS item_id,i.run_id,i.state AS item_state,i.input_pins_json,' +
        'r.state AS run_state,s.state AS step_state,o.qc_attempt_id,o.result_digest,' +
        'a.state AS attempt_state,q.report_json,q.report_digest ' +
        'FROM studio_workflow_items i JOIN studio_workflow_runs r ON r.id=i.run_id ' +
        "LEFT JOIN studio_workflow_steps s ON s.item_id=i.id AND s.kind='technical_analysis' " +
        "LEFT JOIN studio_workflow_outputs o ON o.step_id=s.id AND o.result_kind='qc_pass0' " +
        'LEFT JOIN studio_qc_analysis_attempts a ON a.id=o.qc_attempt_id ' +
        'LEFT JOIN studio_qc_pass0_reports q ON q.attempt_id=o.qc_attempt_id WHERE ' +
        (byRun ? 'i.run_id=?' : 'i.owner_id=? AND i.source_id=?') +
        ' ORDER BY r.created_at DESC,r.rowid DESC,i.ordinal LIMIT ?',
    )
    .all(
      ...(byRun
        ? [editorId.parse(input.runId), 64]
        : [
            editorId.parse(input.ownerId),
            editorId.parse(input.sourceId),
            Number.isFinite(input.limit ?? 10)
              ? Math.max(1, Math.min(10, Math.trunc(input.limit ?? 10)))
              : 10,
          ]),
    );
  return rows.map((row) => {
    const pins = JSON.parse(String(row.input_pins_json)) as {
      sourceId: string;
      asset: { sha256: string };
      clipId?: string;
      clipRange: TechnicalQcStoredResult['clipRange'];
      target?: {
        assemblyId: string;
        document: { clips: Array<{ id: string; segmentId: string; segmentRevision: number }> };
      };
    };
    const clip = pins.target?.document.clips.find((c) => c.id === pins.clipId);
    let result: TechnicalQcStoredResult['result'] = null;
    if (row.qc_attempt_id !== null) {
      const attemptId = String(row.qc_attempt_id);
      try {
        const report = validateQCPass0Report(JSON.parse(String(row.report_json)) as unknown);
        if (
          report.attemptId !== attemptId ||
          report.reportDigest !== row.result_digest ||
          report.reportDigest !== row.report_digest ||
          report.assetSha256 !== pins.asset.sha256
        )
          throw Error('mismatch');
        result = {
          state: 'published',
          attemptId,
          attemptState: String(row.attempt_state),
          reportDigest: report.reportDigest,
          outcome: report.technicalOutcome,
          coverage: {
            coverageComplete: report.coverage.coverageComplete,
            clipRange: report.coverage.clipRange,
          },
          findings: report.findings.map(({ kind, severity, inPTS, outPTS, timebase }) => ({
            kind,
            severity,
            inPTS,
            outPTS,
            timebase,
          })),
        };
      } catch {
        result = { state: 'report_corrupt', attemptId };
      }
    }
    return {
      runId: String(row.run_id),
      itemId: String(row.item_id),
      runState: String(row.run_state),
      itemState: String(row.item_state),
      stepState: row.step_state === null ? null : String(row.step_state),
      segmentId: clip?.segmentId ?? null,
      segmentRevision: clip?.segmentRevision ?? null,
      assetSha256: pins.asset.sha256,
      assemblyId: pins.target?.assemblyId ?? null,
      clipRange: pins.clipRange,
      result,
    };
  });
}
