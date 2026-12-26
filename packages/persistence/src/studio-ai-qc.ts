import { randomUUID } from 'node:crypto';
import type { StudioEditorRepository } from './studio-editor';
import type { AiQcDecision } from '../../contracts/src/studio-ai-qc';
import { validateQCPass0Report } from '../../domain/src/cinematic-qc';
type Database = ConstructorParameters<typeof StudioEditorRepository>[0];

/** AI JSON is advisory. Only the operator's explicit browser action writes these decisions. */
export class StudioAiQcRepository {
  public constructor(private readonly db: Database) {}
  public decide(input: Omit<AiQcDecision, 'id'>): AiQcDecision {
    const value = { ...input, id: 'qcd_' + randomUUID().replaceAll('-', '') };
    this.db
      .prepare(
        'INSERT INTO studio_ai_qc_decisions (id,take_digest,evaluation_id,verdict,decided_at) VALUES (?,?,?,?,?)',
      )
      .run(value.id, value.takeDigest, value.evaluationId, value.verdict, value.decidedAt);
    return value;
  }
  public latest(takeDigest: string): AiQcDecision | null {
    const row = this.db
      .prepare(
        'SELECT id,take_digest,evaluation_id,verdict,decided_at FROM studio_ai_qc_decisions WHERE take_digest=? ORDER BY decided_at DESC,rowid DESC LIMIT 1',
      )
      .get(takeDigest) as
      | {
          id: string;
          take_digest: string;
          evaluation_id: string;
          verdict: AiQcDecision['verdict'];
          decided_at: string;
        }
      | undefined;
    return row
      ? {
          id: row.id,
          takeDigest: row.take_digest,
          evaluationId: row.evaluation_id,
          verdict: row.verdict,
          decidedAt: row.decided_at,
        }
      : null;
  }
  public pass0(takeDigest: string): unknown {
    const row = this.db
      .prepare(
        "SELECT r.report_json FROM studio_qc_pass0_reports r JOIN studio_qc_analysis_attempts a ON a.id=r.attempt_id WHERE r.asset_sha256=? AND a.state='completed' ORDER BY r.rowid DESC LIMIT 1",
      )
      .get(takeDigest) as { report_json: string } | undefined;
    if (!row) return null;
    return validateQCPass0Report(JSON.parse(row.report_json) as unknown);
  }
}
