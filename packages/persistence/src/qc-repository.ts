import type { StudioEditorRepository } from './studio-editor';
// Reuse the host-owned DatabaseSync type; this module cannot construct a database.
type DatabaseSync = ConstructorParameters<typeof StudioEditorRepository>[0];
import {
  QCError,
  qcEvidenceArtifactV1Schema,
  type QCAnalysisIdentityV1,
  type QCEvidenceArtifactV1,
  type QCEvaluation,
  type QCRepositoryPort,
  type QCAttempt,
} from '../../contracts/src/cinematic-qc';
import {
  editorId,
  editorRevision,
  editorProbeSchema,
  type EditorProbe,
  type EditorProposalSourceBinding,
} from '../../contracts/src/studio-editor';
import { canonicalEditorJson, editorSha256 } from '../../domain/src/editor-canonical';
import {
  validateQCAnalysisIdentity,
  validateQCPass0Report,
  buildPass0QCFeedbackEnvelope,
  hasQCRequiredSummaries,
  qcEvidenceCoversRange,
} from '../../domain/src/cinematic-qc';
import { validateEditorProbe } from '../../domain/src/editor';
import { validateQCFeedbackEnvelope } from '../../domain/src/production-boundary';

type IdentityRow = {
  id: string;
  workspace_id: string;
  source_id: string;
  asset_id: string;
  asset_sha256: string;
  probe_digest: string;
  scope_json: string;
  intent_snapshot_digest: string;
  evaluation_scope: QCAnalysisIdentityV1['evaluationScope'];
  profile_id: string;
  profile_version: number;
  profile_digest: string;
  tool_digest: string;
  identity_digest: string;
  cache_state: string;
  latest_valid_attempt_id: string | null;
};
type AttemptRow = {
  id: string;
  identity_id: string;
  attempt_ordinal: number;
  worker_id: string;
  lease_epoch: number;
  state: string;
  evidence_manifest_json: string;
  is_simulated_fixture: number;
};
function identityFromRow(r: IdentityRow): QCAnalysisIdentityV1 {
  return validateQCAnalysisIdentity({
    identityId: r.id,
    workspaceId: r.workspace_id,
    sourceId: r.source_id,
    assetId: r.asset_id,
    assetSha256: r.asset_sha256,
    probeDigest: r.probe_digest,
    scope: JSON.parse(r.scope_json) as unknown,
    intentSnapshotDigest: r.intent_snapshot_digest,
    evaluationScope: r.evaluation_scope,
    profileId: r.profile_id,
    profileVersion: r.profile_version,
    profileDigest: r.profile_digest,
    toolDigest: r.tool_digest,
    identityDigest: r.identity_digest,
  });
}
export class StudioQCRepository implements QCRepositoryPort {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly options: {
      verifyEvidenceArtifact?: (artifact: QCEvidenceArtifactV1) => boolean;
      /** Trusted host collaborator, checked inside every QC write transaction. */
      workflow?: {
        assert(): void;
        assertIdentityAvailable(identityId: string): void;
        bind(attempt: QCAttempt): void;
      };
    } = {},
  ) {}
  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.options.workflow?.assert();
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  private getIdentity(id: string) {
    const row = this.db
      .prepare('SELECT * FROM studio_qc_analysis_identities WHERE id=?')
      .get(id) as IdentityRow | undefined;
    if (!row) throw new QCError('QC_IDENTITY_NOT_FOUND');
    return row;
  }
  private invalidate(id: string) {
    this.db
      .prepare(
        "UPDATE studio_qc_analysis_identities SET cache_state='invalidated',latest_valid_attempt_id=NULL WHERE id=?",
      )
      .run(id);
    this.db
      .prepare(
        "UPDATE studio_qc_analysis_attempts SET state='invalidated' WHERE identity_id=? AND state<>'fenced_out'",
      )
      .run(id);
  }
  public getVerifiedSourceProbe(value: QCAnalysisIdentityV1): EditorProbe {
    const v = validateQCAnalysisIdentity(value);
    const source = this.db
      .prepare(
        `SELECT p.document_json FROM studio_editor_sources s
        JOIN studio_edit_project_workspaces w ON w.workspace_id=s.workspace_id
        JOIN studio_workspace_content_items c ON c.project_id=w.project_id
        JOIN studio_media_probes p ON p.source_id=s.id AND p.source_digest=s.sha256
        LEFT JOIN studio_editor_imported_sources i ON i.source_id=s.id
        LEFT JOIN studio_editor_generated_sources g ON g.source_id=s.id
        WHERE s.id=? AND s.workspace_id=? AND s.sha256=? AND coalesce(i.imported_asset_id,g.asset_id)=?
          AND w.project_id=? AND c.id=? AND p.result_digest=? AND p.status='supported'
          AND (EXISTS(SELECT 1 FROM studio_import_content_bindings b WHERE b.source_id=s.id AND b.content_id=c.id)
            OR EXISTS(SELECT 1 FROM studio_edit_content_owners o WHERE o.owner_id=g.owner_id AND o.content_id=c.id))
      `,
      )
      .get(
        v.sourceId,
        v.workspaceId,
        v.assetSha256,
        v.assetId,
        v.scope.projectId,
        v.scope.contentId,
        v.probeDigest,
      ) as { document_json: string } | undefined;
    if (!source) throw new QCError('QC_SOURCE_BINDING_MISMATCH');
    try {
      const probe = editorProbeSchema.parse(JSON.parse(source.document_json) as unknown);
      validateEditorProbe(probe);
      if (probe.status !== 'supported' || probe.resultDigest !== v.probeDigest)
        throw new QCError('QC_SOURCE_PROBE_MISMATCH');
      return probe;
    } catch {
      throw new QCError('QC_SOURCE_PROBE_MISMATCH');
    }
  }
  public getVerifiedSegmentTimebase(binding: EditorProposalSourceBinding) {
    const row = this.db
      .prepare(
        'SELECT timebase_num,timebase_den FROM studio_segment_revisions WHERE segment_id=? AND revision=? AND source_id=? AND asset_digest=?',
      )
      .get(
        binding.segmentId ?? '',
        binding.segmentRevision ?? 0,
        binding.sourceId,
        binding.sha256,
      ) as { timebase_num: number; timebase_den: number } | undefined;
    if (!row) throw new QCError('QC_TARGET_MISMATCH');
    return { num: row.timebase_num, den: row.timebase_den };
  }
  public registerIdentity(value: QCAnalysisIdentityV1, now: string): QCAnalysisIdentityV1 {
    const v = validateQCAnalysisIdentity(value);
    return this.transaction(() => {
      this.getVerifiedSourceProbe(v);
      const row = this.db
        .prepare(
          'SELECT * FROM studio_qc_analysis_identities WHERE source_id=? AND asset_sha256=? AND profile_digest=? AND tool_digest=? AND intent_snapshot_digest=? AND evaluation_scope=?',
        )
        .get(
          v.sourceId,
          v.assetSha256,
          v.profileDigest,
          v.toolDigest,
          v.intentSnapshotDigest,
          v.evaluationScope,
        ) as IdentityRow | undefined;
      if (row) {
        const old = identityFromRow(row);
        const normalized = { ...v, identityId: old.identityId, identityDigest: old.identityDigest };
        if (canonicalEditorJson(normalized) !== canonicalEditorJson(old))
          throw new QCError('QC_IDENTITY_MISMATCH');
        return old;
      }
      // Refuse before invalidating another live workflow child.
      const activeIdentities = this.db
        .prepare(
          "SELECT DISTINCT identity_id FROM studio_qc_analysis_attempts WHERE state='running'",
        )
        .all() as { identity_id: string }[];
      for (const other of activeIdentities)
        this.options.workflow?.assertIdentityAvailable(other.identity_id);
      // A new binding/tool/profile/intent cannot reuse a superseded valid evaluation.
      const prior = this.db
        .prepare(
          "SELECT id FROM studio_qc_analysis_identities WHERE source_id=? AND cache_state='valid'",
        )
        .all(v.sourceId) as { id: string }[];
      for (const p of prior) this.invalidate(p.id);
      this.db
        .prepare(
          `INSERT INTO studio_qc_analysis_identities
        (id,workspace_id,source_id,asset_id,asset_sha256,probe_digest,scope_json,intent_snapshot_digest,evaluation_scope,profile_id,profile_version,profile_digest,tool_digest,identity_digest,cache_state,latest_valid_attempt_id,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',NULL,?,?)`,
        )
        .run(
          v.identityId,
          v.workspaceId,
          v.sourceId,
          v.assetId,
          v.assetSha256,
          v.probeDigest,
          canonicalEditorJson(v.scope),
          v.intentSnapshotDigest,
          v.evaluationScope,
          v.profileId,
          v.profileVersion,
          v.profileDigest,
          v.toolDigest,
          v.identityDigest,
          now,
          now,
        );
      return v;
    });
  }
  public findValidCachedEvaluation(value: QCAnalysisIdentityV1): QCEvaluation | null {
    const identity = validateQCAnalysisIdentity(value);
    return this.transaction(() => {
      const row = this.getIdentity(identity.identityId);
      if (row.cache_state !== 'valid' || !row.latest_valid_attempt_id) return null;
      try {
        if (
          canonicalEditorJson(identityFromRow(row)) !== canonicalEditorJson(identity) ||
          identity.identityDigest !== row.identity_digest ||
          identity.profileDigest !== row.profile_digest ||
          identity.toolDigest !== row.tool_digest ||
          identity.assetSha256 !== row.asset_sha256
        )
          throw new QCError('QC_CACHE_MISMATCH');
        const a = this.db
          .prepare('SELECT * FROM studio_qc_analysis_attempts WHERE id=?')
          .get(row.latest_valid_attempt_id) as AttemptRow | undefined;
        const r = this.db
          .prepare(
            'SELECT report_json FROM studio_qc_pass0_reports WHERE attempt_id=? AND identity_id=?',
          )
          .get(row.latest_valid_attempt_id, row.id) as { report_json: string } | undefined;
        const e = this.db
          .prepare(
            'SELECT envelope_json FROM studio_qc_feedback_envelopes WHERE attempt_id=? AND identity_id=?',
          )
          .get(row.latest_valid_attempt_id, row.id) as { envelope_json: string } | undefined;
        if (a?.state !== 'completed' || !r || !e) throw new QCError('QC_CACHE_MISMATCH');
        const evidence = qcEvidenceArtifactV1Schema
          .array()
          .min(1)
          .max(512)
          .parse(JSON.parse(a.evidence_manifest_json) as unknown);
        if (
          !this.options.verifyEvidenceArtifact ||
          !evidence.every(this.options.verifyEvidenceArtifact)
        )
          throw new QCError('QC_EVIDENCE_UNAVAILABLE');
        const report = validateQCPass0Report(JSON.parse(r.report_json) as unknown),
          envelope = validateQCFeedbackEnvelope(JSON.parse(e.envelope_json) as unknown);
        const probe = this.getVerifiedSourceProbe(identity);
        if (
          (report.coverage.coverageComplete && !hasQCRequiredSummaries(report, probe)) ||
          !evidence.some((item) =>
            qcEvidenceCoversRange(item, report.coverage.clipRange, envelope.evaluatedAsset),
          )
        )
          throw new QCError('QC_CACHE_MISMATCH');
        const expected = buildPass0QCFeedbackEnvelope(
          identity,
          report,
          envelope.recommendedActions,
          envelope.createdAt,
          envelope.evaluatedAsset,
        );
        if (canonicalEditorJson(expected) !== canonicalEditorJson(envelope))
          throw new QCError('QC_CACHE_MISMATCH');
        return { report, envelope, evidence };
      } catch {
        this.invalidate(row.id);
        return null;
      }
    });
  }
  public startAttempt(input: {
    identityId: string;
    workerId: string;
    leaseEpoch: number;
    now: string;
  }): QCAttempt {
    editorId.parse(input.workerId);
    editorRevision.parse(input.leaseEpoch);
    return this.transaction(() => {
      const identity = this.getIdentity(input.identityId);
      this.options.workflow?.assertIdentityAvailable(input.identityId);
      const latest = this.db
        .prepare(
          'SELECT * FROM studio_qc_analysis_attempts WHERE identity_id=? ORDER BY attempt_ordinal DESC LIMIT 1',
        )
        .get(input.identityId) as AttemptRow | undefined;
      const leaseEpoch = this.options.workflow ? (latest?.lease_epoch ?? 0) + 1 : input.leaseEpoch;
      if (
        latest &&
        (leaseEpoch < latest.lease_epoch ||
          (latest.state === 'running' && leaseEpoch <= latest.lease_epoch))
      )
        throw new QCError('QC_LEASE_FENCED');
      this.db
        .prepare(
          "UPDATE studio_qc_analysis_attempts SET state='fenced_out',completed_at=? WHERE identity_id=? AND state='running' AND lease_epoch<?",
        )
        .run(input.now, input.identityId, leaseEpoch);
      const ordinal = (latest?.attempt_ordinal ?? 0) + 1;
      const attemptId = `qca_${editorSha256([input.identityId, ordinal])}`;
      this.db
        .prepare(
          `INSERT INTO studio_qc_analysis_attempts (id,identity_id,attempt_ordinal,worker_id,lease_epoch,state,coverage_json,sampling_plan_json,evidence_manifest_json,started_at) VALUES (?,?,?,?,?,'running','{}','{}','[]',?)`,
        )
        .run(attemptId, input.identityId, ordinal, input.workerId, leaseEpoch, input.now);
      this.db
        .prepare(
          "UPDATE studio_qc_analysis_identities SET cache_state='pending',latest_valid_attempt_id=NULL,updated_at=? WHERE id=?",
        )
        .run(input.now, identity.id);
      const attempt = {
        attemptId,
        identityId: input.identityId,
        attemptOrdinal: ordinal,
        workerId: input.workerId,
        leaseEpoch,
      };
      this.options.workflow?.bind(attempt);
      return attempt;
    });
  }
  private fenced(attemptId: string, leaseEpoch: number): AttemptRow {
    const a = this.db
      .prepare('SELECT * FROM studio_qc_analysis_attempts WHERE id=?')
      .get(attemptId) as AttemptRow | undefined;
    if (a?.state !== 'running' || a.lease_epoch !== leaseEpoch)
      throw new QCError('QC_LEASE_FENCED');
    const latest = this.db
      .prepare(
        'SELECT max(attempt_ordinal) AS ordinal FROM studio_qc_analysis_attempts WHERE identity_id=?',
      )
      .get(a.identity_id) as { ordinal: number };
    if (latest.ordinal !== a.attempt_ordinal) throw new QCError('QC_LEASE_FENCED');
    return a;
  }
  public markAttemptFailedRetryable(input: {
    attemptId: string;
    leaseEpoch: number;
    now: string;
    safeErrorCode: string;
  }): void {
    editorId.parse(input.safeErrorCode);
    this.transaction(() => {
      const a = this.fenced(input.attemptId, input.leaseEpoch);
      this.db
        .prepare(
          "UPDATE studio_qc_analysis_attempts SET state='failed_retryable',safe_error_code=?,completed_at=? WHERE id=?",
        )
        .run(input.safeErrorCode, input.now, a.id);
      this.db
        .prepare(
          "UPDATE studio_qc_analysis_identities SET cache_state='failed_retryable',latest_valid_attempt_id=NULL,updated_at=? WHERE id=?",
        )
        .run(input.now, a.identity_id);
    });
  }
  public completePass0Attempt(
    input: QCEvaluation & {
      attemptId: string;
      leaseEpoch: number;
      now: string;
      isSimulatedFixture: boolean;
    },
  ): void {
    const report = validateQCPass0Report(input.report),
      envelope = validateQCFeedbackEnvelope(input.envelope),
      evidence = qcEvidenceArtifactV1Schema.array().min(1).max(512).parse(input.evidence);
    this.transaction(() => {
      const a = this.fenced(input.attemptId, input.leaseEpoch),
        identity = identityFromRow(this.getIdentity(a.identity_id));
      if (
        report.attemptId !== a.id ||
        canonicalEditorJson(envelope) !==
          canonicalEditorJson(
            buildPass0QCFeedbackEnvelope(
              identity,
              report,
              envelope.recommendedActions,
              envelope.createdAt,
              envelope.evaluatedAsset,
            ),
          ) ||
        !evidence.some((e) =>
          qcEvidenceCoversRange(e, report.coverage.clipRange, envelope.evaluatedAsset),
        ) ||
        (report.coverage.coverageComplete &&
          !hasQCRequiredSummaries(report, this.getVerifiedSourceProbe(identity)))
      )
        throw new QCError('QC_IDENTITY_MISMATCH');
      this.db
        .prepare(
          'UPDATE studio_qc_analysis_attempts SET coverage_complete=?,coverage_json=?,sampling_plan_json=?,evidence_manifest_json=?,is_simulated_fixture=? WHERE id=?',
        )
        .run(
          Number(report.coverage.coverageComplete),
          canonicalEditorJson(report.coverage),
          canonicalEditorJson(report.samplingPlan),
          canonicalEditorJson(evidence),
          Number(input.isSimulatedFixture),
          a.id,
        );
      this.db
        .prepare('INSERT INTO studio_qc_pass0_reports VALUES (?,?,?,?,?,?,?,?,?)')
        .run(
          a.id,
          identity.identityId,
          report.profileDigest,
          report.toolDigest,
          report.assetSha256,
          report.technicalOutcome,
          canonicalEditorJson(report),
          report.reportDigest,
          input.now,
        );
      for (const f of report.findings)
        this.db
          .prepare('INSERT INTO studio_qc_signal_findings VALUES (?,?,?,?,?,?,?,?,?,?,?)')
          .run(
            `${a.id}_${f.findingId}`,
            a.id,
            f.kind,
            f.detector,
            BigInt(f.inPTS),
            BigInt(f.outPTS),
            f.timebase.num,
            f.timebase.den,
            f.severity,
            canonicalEditorJson(f.metrics),
            input.now,
          );
      const p = envelope.evaluatorProvenance;
      this.db
        .prepare(
          'INSERT INTO studio_qc_feedback_envelopes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        )
        .run(
          envelope.envelopeId,
          a.id,
          identity.identityId,
          envelope.evaluationScope,
          envelope.highestCompletedPass,
          p.evaluatorKind,
          Number(p.independentFromGenerator),
          Number(report.coverage.coverageComplete),
          envelope.technicalOutcome,
          envelope.cinematicVerdict,
          Number(envelope.releaseEligible),
          0,
          0,
          canonicalEditorJson(envelope),
          envelope.envelopeDigest,
          input.now,
        );
      this.db
        .prepare(
          "UPDATE studio_qc_analysis_attempts SET state='completed',completed_at=? WHERE id=?",
        )
        .run(input.now, a.id);
      this.db
        .prepare(
          "UPDATE studio_qc_analysis_identities SET cache_state='valid',latest_valid_attempt_id=?,updated_at=? WHERE id=?",
        )
        .run(a.id, input.now, identity.identityId);
    });
  }
  public invalidateBySource(sourceId: string): void {
    this.transaction(() => {
      const rows = this.db
        .prepare('SELECT id FROM studio_qc_analysis_identities WHERE source_id=?')
        .all(sourceId) as { id: string }[];
      for (const r of rows) this.invalidate(r.id);
    });
  }
}
