import { migrationOwners, migrationOwnershipViolations } from '../helpers/migration-ownership';
import { StudioEditorRepository } from '../../packages/persistence/src/studio-editor';
import { TechnicalTrimProposalProducer } from '../../packages/domain/src/cinematic-qc';
import {
  workflowProposalCreateSchema,
  editorProposalCreateSchema,
} from '../../packages/contracts/src/studio-editor';
import type { WorkflowClaim } from '../../packages/contracts/src/workflow-runtime';
import { spawnSync } from 'node:child_process';
import {
  FfmpegToolchain,
  createSpawnRunner,
  nodeMediaToolingFiles,
} from '../../packages/adapters/src/media-tooling';
import { FfmpegQCProbeAdapter } from '../../packages/adapters/src/media-tooling/qc-probes';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '../../packages/persistence/src/index';
import { workflowFixture, workflowProbeResult } from '../helpers/workflow-runtime-crash-worker';
import { validateWorkflowRunStart } from '../../packages/domain/src/workflow-runtime';
import { workflowManifestDigest } from '../../packages/domain/src/workflow-manifest';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { computeQCAnalysisIdentityDigest } from '../../packages/domain/src/cinematic-qc';
import { QCError } from '../../packages/contracts/src/cinematic-qc';
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});
const fixture = async (options: Parameters<typeof workflowFixture>[0] = {}) => {
  const f = await workflowFixture(options);
  cleanup.push(() => f.close());
  return f;
};
const signal = () => new AbortController().signal;
function pendingProposal(f: Awaited<ReturnType<typeof workflowFixture>>, c: WorkflowClaim) {
  const i = c.input,
    e = f.repo.analysisFor(c),
    result = new TechnicalTrimProposalProducer({
      report: e.report,
      evidence: e.evidence,
      clipId: i.clipId!,
      segmentTimebase: i.segmentTimebase!,
      requiredDuration: i.requiredDuration!,
      profileId: c.trimProfile.id,
      profileVersion: c.trimProfile.version,
      createdAt: c.createdAt,
    }).produce({
      requestId: c.operationKey,
      targetSnapshot: i.target!,
      sourceBindings: i.sourceBindings,
      profileDigest: i.identity.profileDigest,
      findingsRefs: [e.report.attemptId],
      cancellation: { cancelled: false },
    });
  if (result.kind !== 'proposal') throw Error('Expected proposal');
  const { proposalDigest, ...body } = result.proposal;
  expect(proposalDigest).toHaveLength(64);
  const unsigned = { ...body, workflowRunId: c.runId, workflowItemId: c.itemId };
  return { ...unsigned, proposalDigest: editorSha256(unsigned) };
}

describe('041 bounded durable local workflows', () => {
  const appliedMigrationNames = (directory: string) =>
    readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^\d{3}_.+\.sql$/u.test(entry.name))
      .map((entry) => entry.name);

  it('accepts M08 040–041, excludes 041 from M09, and directly blocks hypothetical 042', () => {
    const names = appliedMigrationNames('packages/persistence/migrations'),
      name = '041_studio_workflow_runs.sql';
    expect(names).toContain(name);
    expect(migrationOwners[name]).toBe('M08');
    expect(migrationOwners['042_studio_director_sources.sql']).toBe('M09-I2');
    for (const stream of ['M09C', 'M09D', 'M09D-S2']) {
      expect(migrationOwnershipViolations(names, [stream])).toEqual([]);
      expect(migrationOwnershipViolations([...names, '044_hypothetical.sql'], [stream])).toEqual([
        '044_hypothetical.sql',
      ]);
    }
  });
  it('upgrades 040 once/reopen, preserves old rows and migration bytes, and exposes all seven STRICT tables', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'echoo-041-upgrade-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const oldDir = path.join(dir, 'migrations');
    mkdirSync(oldDir);
    const source = path.resolve('packages/persistence/migrations');
    const names = appliedMigrationNames(source).filter((n) => Number(n.slice(0, 3)) <= 40);
    const digest = (n: string) =>
      createHash('sha256')
        .update(readFileSync(path.join(source, n)))
        .digest('hex');
    const before = names.map(digest);
    for (const n of names) copyFileSync(path.join(source, n), path.join(oldDir, n));
    const file = path.join(dir, 'db.sqlite');
    let store = new SqliteStore(file, undefined, { migrationsDirectory: oldDir });
    expect(store.migrationVersions().at(-1)).toBe(40);
    store.close();
    let db = new DatabaseSync(file);
    const old = db.prepare('SELECT * FROM system_settings').all();
    db.close();
    store = new SqliteStore(file);
    expect(store.migrationVersions().at(-1)).toBe(
      Math.max(...appliedMigrationNames(source).map((n) => Number(n.slice(0, 3)))),
    );
    store.close();
    store = new SqliteStore(file);
    store.close();
    db = new DatabaseSync(file);
    try {
      expect(db.prepare('SELECT * FROM system_settings').all()).toEqual(old);
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=41').get()!.n).toBe(
        1,
      );
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(
        db
          .prepare(
            "SELECT count(*) n FROM pragma_table_list WHERE name LIKE 'studio_workflow_%' AND strict=1",
          )
          .get()!.n,
      ).toBe(7);
    } finally {
      db.close();
    }
    expect(names.map(digest)).toEqual(before);
  });
  it('deduplicates complete intention before capacity and refuses changed payload; a deliberate new id is distinct', async () => {
    const f = await fixture(),
      a = await f.service.start(f.request);
    expect(f.repo.start(f.request).runId).toBe(a.runId);
    const changed = structuredClone(f.request);
    changed.manifest.requestedBy = 'other';
    changed.manifest.manifestDigest = workflowManifestDigest(changed.manifest);
    expect(() => f.repo.start(changed)).toThrow('WORKFLOW_REQUEST_DIGEST_MISMATCH');
    for (let n = 1; n < 16; n++)
      f.repo.start({ ...f.request, clientRequestId: 'intention_' + String(n) });
    expect(f.repo.start(f.request).runId).toBe(a.runId);
    expect(() => f.repo.start({ ...f.request, clientRequestId: 'overflow' })).toThrow(
      'WORKFLOW_QUEUE_FULL',
    );
  });
  it('settles analysis and exactly one pending workflow proposal with receipt, preserving timeline/history', async () => {
    const f = await fixture();
    const run = await f.service.start(f.request),
      head = f.h.head(),
      history = f.h.db.prepare('SELECT * FROM studio_edit_history').all();
    const analysis = f.repo.claim('worker')!;
    expect(analysis.kind).toBe('technical_analysis');
    await f.service.execute(analysis, signal());
    const proposal = f.repo.claim('worker')!;
    expect(proposal.kind).toBe('technical_trim_proposal');
    await f.service.execute(proposal, signal());
    const view = f.repo.get(run.runId);
    expect(view.state).toBe('completed');
    expect(view.outputs.map((o) => o.kind).sort()).toEqual(['editor_proposal', 'qc_pass0']);
    expect(f.calls).toBe(1);
    expect(f.h.head()).toEqual(head);
    expect(f.h.db.prepare('SELECT * FROM studio_edit_history').all()).toEqual(history);
    const pending = f.h.db.prepare('SELECT * FROM studio_proposal_reviews').all();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.actor_kind).toBe('workflow');
    expect(pending[0]!.state).toBe('pending');
    expect(f.repo.claim('worker')).toBeNull();
    expect(f.repo.start(f.request).outputs).toEqual(view.outputs);
    expect(f.h.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    const envelope = f.h.db
      .prepare('SELECT cinematic_verdict,release_eligible FROM studio_qc_feedback_envelopes')
      .get()!;
    expect(envelope.cinematic_verdict).toBe('UNVERIFIED_TECHNICAL_ONLY');
    expect(envelope.release_eligible).toBe(0);
  });
  it('keeps fixture create gated in a production store and refuses workflow producer impersonation', async () => {
    const f = await fixture();
    expect(() => f.store.editorProposalSourceBinding('wf_segment', 1)).toThrow(
      'EDITOR_FEATURE_UNSUPPORTED',
    );
    const run = f.repo.start(f.request),
      c = f.repo.claim('worker')!;
    expect(run.state).toBe('queued');
    expect(() => f.repo.checkpoint({ ...c, epoch: 99 }, 'before_local_work')).toThrow(
      'WORKFLOW_LEASE_FENCED',
    );
    expect(() =>
      f.repo
        .qcFor({ ...c, epoch: 99 })
        .registerIdentity(c.input.identity, f.clock.now().toISOString()),
    ).toThrow('QC_LEASE_FENCED');
  });
  it('enforces independent connection claims and never steals an unexpired live lease', async () => {
    const f = await fixture();
    f.repo.start(f.request);
    const other = new SqliteStore(f.h.dbFile, f.clock);
    cleanup.push(() => other.close());
    const b = other.workflowRepository({ verifyEvidenceArtifact: () => true });
    const c = f.repo.claim('a')!;
    expect(b.claim('b')).toBeNull();
    b.recover();
    f.repo.heartbeat(c);
    expect(b.claim('b')).toBeNull();
    const deadline = c.deadlineAt;
    f.clock.advance(5000);
    f.repo.heartbeat(c);
    expect(
      f.h.db
        .prepare('SELECT deadline_at FROM studio_workflow_attempts WHERE id=?')
        .get(c.attemptId)!.deadline_at,
    ).toBe(deadline);
  });
  it('fences old heartbeat/checkpoint/results after expiry and preserves ABA epochs and 250/1000ms backoff', async () => {
    const f = await fixture();
    f.repo.start(f.request);
    const c = f.repo.claim('a')!;
    f.clock.advance(30000);
    f.repo.recover();
    expect(() => f.repo.heartbeat(c)).toThrow('WORKFLOW_LEASE_FENCED');
    expect(() => f.repo.checkpoint(c, 'before_local_work')).toThrow('WORKFLOW_LEASE_FENCED');
    expect(() => f.repo.publishOutcome(c, 'completed', 'LOCAL')).toThrow('WORKFLOW_LEASE_FENCED');
    expect(f.repo.claim('b')).toBeNull();
    f.clock.advance(249);
    expect(f.repo.claim('b')).toBeNull();
    f.clock.advance(1);
    const b = f.repo.claim('b')!;
    expect(b.epoch).toBe(2);
    expect(b.ordinal).toBe(2);
    f.repo.fail(b, 'WORKFLOW_LOCAL_TRANSIENT', true);
    f.clock.advance(999);
    expect(f.repo.claim('c')).toBeNull();
    f.clock.advance(1);
    const c3 = f.repo.claim('c')!;
    expect(c3.epoch).toBe(3);
    f.repo.fail(c3, 'WORKFLOW_LOCAL_TRANSIENT', true);
    expect(f.repo.claim('d')).toBeNull();
    expect(() => f.h.db.prepare('DELETE FROM studio_workflow_leases').run()).toThrow(
      'WORKFLOW_IMMUTABLE',
    );
  });
  it('refuses stale frozen content before dispatch without rebasing the snapshot', async () => {
    const f = await fixture();
    const r = f.repo.start(f.request);
    const before = f.h.db.prepare('SELECT execution_input_json FROM studio_workflow_runs').get();
    f.h.db
      .prepare('UPDATE studio_workspace_content_items SET revision=revision+1 WHERE id=?')
      .run(f.h.content.id);
    expect(f.repo.claim('worker')).toBeNull();
    expect(f.repo.get(r.runId).state).toBe('needs_review');
    expect(f.h.db.prepare('SELECT execution_input_json FROM studio_workflow_runs').get()).toEqual(
      before,
    );
    expect(f.calls).toBe(0);
  });
  it('cancels queued and running work, retains committed QC, and never starts a dependent proposal', async () => {
    const f = await fixture();
    const r = f.repo.start(f.request);
    f.repo.cancel(r.runId);
    expect(f.repo.claim('worker')).toBeNull();
    expect(f.calls).toBe(0);
    const r2 = f.repo.start({ ...f.request, clientRequestId: 'second' }),
      c = f.repo.claim('worker')!;
    await f.service.execute(c, signal());
    f.repo.cancel(r2.runId);
    expect(f.repo.claim('worker')).toBeNull();
    expect(f.repo.get(r2.runId).outputs).toHaveLength(1);
    expect(f.h.db.prepare('SELECT count(*) n FROM studio_edit_proposals').get()!.n).toBe(0);
  });
  for (const phase of [
    'before_proposal',
    'after_proposal_insert',
    'after_receipt',
    'before_output',
    'before_commit',
  ])
    it('rolls back proposal/review/receipt/output/settlement at ' + phase, async () => {
      let armed = false;
      const f = await fixture({
        barrier: (p) => {
          if (armed && p === phase) throw new Error('injected');
        },
      });
      const r = f.repo.start(f.request),
        a = f.repo.claim('worker')!;
      await f.service.execute(a, signal());
      const p = f.repo.claim('worker')!;
      const receipts = f.h.db.prepare('SELECT count(*) n FROM studio_edit_receipts').get()!.n;
      armed = true;
      await f.service.execute(p, signal());
      expect(f.h.db.prepare('SELECT count(*) n FROM studio_edit_proposals').get()!.n).toBe(0);
      expect(f.h.db.prepare('SELECT count(*) n FROM studio_proposal_reviews').get()!.n).toBe(0);
      expect(f.h.db.prepare('SELECT count(*) n FROM studio_edit_receipts').get()!.n).toBe(receipts);
      expect(f.repo.get(r.runId).outputs).toHaveLength(1);
      expect(f.repo.get(r.runId).state).toBe('needs_review');
    });
  it('fences both late QC success and failure before any stale child write, then allocates a newer QC epoch', async () => {
    for (const failure of [false, true]) {
      let release!: () => void, entered!: () => void;
      const ready = new Promise<void>((r) => (entered = r)),
        hold = new Promise<void>((r) => (release = r));
      const f = await fixture({
        probe: async (p) => {
          entered();
          await hold;
          if (failure) throw new QCError('QC_PROBE_FAILED');
          return workflowProbeResult(p);
        },
      });
      const r = f.repo.start(f.request),
        c = f.repo.claim('old')!,
        work = f.service.execute(c, signal());
      await ready;
      const old = f.h.db.prepare('SELECT * FROM studio_qc_analysis_attempts').get()!;
      f.clock.advance(30000);
      f.repo.recover();
      release();
      await work;
      expect(f.h.db.prepare('SELECT count(*) n FROM studio_qc_pass0_reports').get()!.n).toBe(0);
      expect(
        f.h.db.prepare('SELECT state FROM studio_qc_analysis_attempts WHERE id=?').get(old.id!)!
          .state,
      ).toBe('fenced_out');
      f.repo.cancel(r.runId);
      f.repo.start({ ...f.request, clientRequestId: 'new' });
      const next = f.repo.claim('new')!;
      expect(next.epoch).toBe(1);
      const q = f.repo.qcFor(next);
      q.registerIdentity(next.input.identity, f.clock.now().toISOString());
      const child = q.startAttempt({
        identityId: next.input.identity.identityId,
        workerId: next.owner,
        leaseEpoch: next.epoch,
        now: f.clock.now().toISOString(),
      });
      expect(child.leaseEpoch).toBeGreaterThan(Number(old.lease_epoch));
    }
  });
  it('keeps insufficient evidence and no-edge outcomes honest', async () => {
    const f = await fixture({
      probe: async (p) => ({
        ...workflowProbeResult(p),
        inspected: [],
        evidence: workflowProbeResult(p).evidence.map((e) => ({
          ...e,
          coverage: 'range' as const,
        })),
      }),
    });
    const r = f.repo.start(f.request);
    await f.service.execute(f.repo.claim('worker')!, signal());
    expect(f.repo.get(r.runId).state).toBe('needs_review');
    expect(f.repo.claim('worker')).toBeNull();
  });
  it('rejects invalid direct SQL and immutable JSON while valid adjacent inserts succeed', async () => {
    const f = await fixture();
    f.repo.start(f.request);
    const c = f.repo.claim('worker')!;
    expect(() =>
      f.h.db.prepare("UPDATE studio_workflow_runs SET state='paid',revision=revision+1").run(),
    ).toThrow();
    expect(() =>
      f.h.db
        .prepare("UPDATE studio_workflow_runs SET execution_input_json='{}',revision=revision+1")
        .run(),
    ).toThrow('WORKFLOW_IMMUTABLE');
    expect(() =>
      f.h.db
        .prepare(
          "INSERT INTO studio_workflow_checkpoints VALUES (?,?,2,1,'before_local_work','{}',NULL,?)",
        )
        .run(c.stepId, c.attemptId, f.clock.now().toISOString()),
    ).toThrow();
    f.repo.checkpoint(c, 'before_local_work');
    expect(f.h.db.prepare('SELECT count(*) n FROM studio_workflow_checkpoints').get()!.n).toBe(2);
    expect(() =>
      f.h.db
        .prepare(
          "INSERT INTO studio_workflow_checkpoints VALUES (?,?,3,1,'before_local_work',?,NULL,?)",
        )
        .run(
          c.stepId,
          c.attemptId,
          JSON.stringify({ schemaVersion: 1, text: '中'.repeat(1500) }),
          f.clock.now().toISOString(),
        ),
    ).toThrow();
    expect(f.h.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
  it('continues independent items after a review outcome and blocks only that item descendants', async () => {
    const f = await fixture({
      probe: async (p) =>
        p.clipRange.sourceId === 'wf_source'
          ? {
              ...workflowProbeResult(p),
              inspected: [],
              evidence: workflowProbeResult(p).evidence.map((e) => ({
                ...e,
                coverage: 'range' as const,
              })),
            }
          : workflowProbeResult(p),
    });
    f.h.store.editorImportFixture(
      {
        ...f.h.base,
        commandId: 'second_source',
        id: 'second_source',
        kind: 'importFixture',
        workspaceId: 'workspace',
        contentId: f.h.content.id,
        importedAssetId: 'second_asset',
        sha256: 'a'.repeat(64),
        mediaKind: 'video',
        mimeType: 'video/mp4',
        sizeBytes: 100,
        originalBasename: 'second',
        provenance: { origin: 'synthetic_fixture', fixtureId: 'workflow' },
        probe: f.probe,
      },
      'corr',
    );
    const r = structuredClone(f.request),
      m = r.manifest,
      second = structuredClone(r.executionInput.items[0]!);
    second.itemId = 'second';
    second.sourceId = 'second_source';
    second.stepIds = ['second_analysis'];
    second.identity = {
      ...second.identity,
      identityId: 'second_identity',
      sourceId: 'second_source',
      assetId: 'second_asset',
    };
    second.identity.identityDigest = computeQCAnalysisIdentityDigest(second.identity);
    second.asset.assetId = 'second_asset';
    second.clipRange.sourceId = 'second_source';
    second.sourceBindings = [];
    delete second.target;
    delete second.clipId;
    delete second.segmentTimebase;
    delete second.requiredDuration;
    const analysis = { ...structuredClone(m.steps[0]!), stepId: 'second_analysis' };
    analysis.inputBindings[0]!.from = {
      kind: 'snapshot',
      collection: 'sources',
      ids: ['second_source'],
    };
    m.steps.push(analysis);
    m.scope.orderedSourceIds.push('second_source');
    m.inputSnapshot.sources.push({
      ...m.inputSnapshot.sources[0]!,
      sourceId: 'second_source',
      assetId: 'second_asset',
    });
    m.inputSnapshot.orderDigest = editorSha256({
      orderedOwnerIds: m.scope.orderedOwnerIds,
      orderedSourceIds: m.scope.orderedSourceIds,
    });
    r.executionInput.items.push(second);
    m.manifestDigest = workflowManifestDigest(m);
    const run = f.repo.start(r);
    for (let n = 0; n < 3; n++) {
      const c = f.repo.claim('worker');
      if (c) await f.service.execute(c, signal());
    }
    const view = f.repo.get(run.runId);
    expect(view.state).toBe('needs_review');
    expect(view.items.map((i) => i.state).sort()).toEqual(['completed', 'needs_review']);
    expect(view.steps.some((s) => s.state === 'blocked')).toBe(true);
    expect(f.calls).toBe(2);
  });
  it('rejects unsupported kinds/policies before rows exist, with a valid counterpart', async () => {
    const f = await fixture();
    const good = validateWorkflowRunStart(f.request);
    expect(good.clientRequestId).toBe(f.request.clientRequestId);
    for (const mode of ['apply_valid_technical', 'unsupported']) {
      const bad = structuredClone(f.request);
      Reflect.set(bad.manifest.applyPolicy, 'mode', mode);
      bad.manifest.manifestDigest = workflowManifestDigest(bad.manifest);
      expect(() => f.repo.start(bad)).toThrow();
    }
    expect(f.h.db.prepare('SELECT count(*) n FROM studio_workflow_runs').get()!.n).toBe(0);
  });

  it('rejects forged immutable claim metadata while the unchanged claim still heartbeats', async () => {
    const f = await fixture();
    f.repo.start(f.request);
    const c = f.repo.claim('worker')!;
    f.repo.heartbeat(c);
    for (const forged of [
      { ...c, operationKey: 'f'.repeat(64) },
      { ...c, ordinal: 2 },
      { ...c, kind: 'technical_trim_proposal' as const },
      { ...c, createdAt: '2026-10-17T00:00:00.000Z' },
    ])
      expect(() => f.repo.heartbeat(forged)).toThrow('WORKFLOW_CLAIM_MISMATCH');
    f.repo.heartbeat(c);
  });
  for (const [name, end, reason, state] of [
    ['no edge', '0', 'QC_NO_EDGE_DEFECT', 'needs_review'],
    ['insufficient', '90', 'INSUFFICIENT_FOOTAGE', 'completed_with_issues'],
  ] as const)
    it('publishes a named ' + name + ' outcome without fabricating a proposal', async () => {
      const f = await fixture({
          probe: async (p) => {
            const r = workflowProbeResult(p);
            r.findings = end === '0' ? [] : r.findings.map((x) => ({ ...x, outPTS: end }));
            return r;
          },
        }),
        run = f.repo.start(f.request);
      await f.service.execute(f.repo.claim('worker')!, signal());
      await f.service.execute(f.repo.claim('worker')!, signal());
      const view = f.repo.get(run.runId);
      expect(view.state).toBe(state);
      expect(view.outputs).toContainEqual(expect.objectContaining({ kind: 'outcome', reason }));
      expect(f.h.db.prepare('SELECT count(*) n FROM studio_edit_proposals').get()!.n).toBe(0);
    });
  it('enforces an immutable attempt deadline despite a live renewed lease', async () => {
    const f = await fixture();
    const r = f.repo.start(f.request),
      c = f.repo.claim('worker')!;
    const deadline = f.h.db.prepare('SELECT deadline_at FROM studio_workflow_runs').get()!
      .deadline_at;
    for (let n = 0; n < 59; n++) {
      f.clock.advance(5000);
      f.repo.heartbeat(c);
    }
    f.clock.advance(5000);
    f.repo.recover();
    expect(() => f.repo.heartbeat(c)).toThrow('WORKFLOW_LEASE_FENCED');
    expect(
      f.h.db.prepare('SELECT fence_state FROM studio_workflow_attempts').get()!.fence_state,
    ).toBe('expired');
    expect(f.h.db.prepare('SELECT deadline_at FROM studio_workflow_runs').get()!.deadline_at).toBe(
      deadline,
    );
    expect(f.repo.get(r.runId).state).toBe('running');
  });
  it('lets durable cancellation win at an in-flight probe barrier and rejects late QC writes', async () => {
    let release!: () => void, entered!: () => void;
    const hold = new Promise<void>((r) => (release = r)),
      ready = new Promise<void>((r) => (entered = r));
    const f = await fixture({
      probe: async (p) => {
        entered();
        await hold;
        return workflowProbeResult(p);
      },
    });
    const r = f.repo.start(f.request),
      c = f.repo.claim('worker')!,
      abort = new AbortController(),
      work = f.service.execute(c, abort.signal);
    await ready;
    f.repo.cancel(r.runId);
    abort.abort();
    release();
    await work;
    expect(f.repo.get(r.runId).state).toBe('cancelled');
    expect(f.h.db.prepare('SELECT count(*) n FROM studio_qc_pass0_reports').get()!.n).toBe(0);
    expect(f.repo.claim('worker')).toBeNull();
  });
  it('refuses a second live child for one QC identity without stealing or incrementing its epoch', async () => {
    const f = await fixture();
    f.repo.start(f.request);
    const c = f.repo.claim('worker')!,
      q = f.repo.qcFor(c);
    q.registerIdentity(c.input.identity, f.clock.now().toISOString());
    const input = {
        identityId: c.input.identity.identityId,
        workerId: c.owner,
        leaseEpoch: c.epoch,
        now: f.clock.now().toISOString(),
      },
      child = q.startAttempt(input);
    expect(child.leaseEpoch).toBe(1);
    expect(() => q.startAttempt(input)).toThrow('QC_WORKFLOW_CHILD_BUSY');
    expect(f.h.db.prepare('SELECT count(*) n FROM studio_qc_analysis_attempts').get()!.n).toBe(1);
  });
  it('retains all seven immutable ledgers and refuses terminal lease epoch reset', async () => {
    const f = await fixture();
    f.repo.start(f.request);
    await f.service.execute(f.repo.claim('worker')!, signal());
    await f.service.execute(f.repo.claim('worker')!, signal());
    for (const suffix of ['runs', 'items', 'steps', 'attempts', 'leases', 'checkpoints', 'outputs'])
      expect(() => f.h.db.prepare('DELETE FROM studio_workflow_' + suffix).run()).toThrow(
        'WORKFLOW_IMMUTABLE',
      );
    expect(() =>
      f.h.db.prepare('UPDATE studio_workflow_leases SET epoch=0,revision=revision+1').run(),
    ).toThrow('WORKFLOW_LEASE_FENCED');
    expect(() =>
      f.h.db
        .prepare(
          "UPDATE studio_workflow_steps SET state='ready',revision=revision+1 WHERE state='completed'",
        )
        .run(),
    ).toThrow('WORKFLOW_TRANSITION_INVALID');
    expect(f.h.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    const claimPlan = f.h.db
      .prepare(
        "EXPLAIN QUERY PLAN SELECT id FROM studio_workflow_steps WHERE state='ready' AND next_eligible_at IS NULL ORDER BY run_id,item_id,id",
      )
      .all();
    expect(JSON.stringify(claimPlan)).toContain('studio_workflow_steps_schedule');
    const deadlinePlan = f.h.db
      .prepare(
        "EXPLAIN QUERY PLAN SELECT id FROM studio_workflow_attempts WHERE fence_state='open' AND deadline_at<=?",
      )
      .all(f.clock.now().toISOString());
    expect(JSON.stringify(deadlinePlan)).toContain('studio_workflow_attempt_deadline');
  });

  it('admits only the registered technical workflow producer and preserves fixture actor/schema gates', async () => {
    const f = await fixture();
    f.repo.start(f.request);
    await f.service.execute(f.repo.claim('worker')!, signal());
    const c = f.repo.claim('worker')!,
      p = pendingProposal(f, c);
    for (const mutate of [
      (v: typeof p) => {
        v.producer.name = 'unregistered';
      },
      (v: typeof p) => {
        v.assessments = v.assessments.map((a) => ({ ...a, basis: 'semantic' }));
      },
      (v: typeof p) => {
        v.sourceBindings[0]!.sourceId = 'source_video';
      },
    ]) {
      const bad = structuredClone(p);
      mutate(bad);
      const { proposalDigest, ...body } = bad;
      expect(proposalDigest).toHaveLength(64);
      bad.proposalDigest = editorSha256(body);
      expect(() => f.repo.publishProposal(c, bad)).toThrow('EDITOR_PROPOSAL_INVALID');
    }
    const command = {
      schemaVersion: 1 as const,
      commandId: 'actor_control',
      kind: 'createProposal' as const,
      expectedReviewRevision: 0 as const,
      proposal: p,
    };
    const wrongWorkflow = workflowProposalCreateSchema.safeParse({
      ...command,
      actorKind: 'fixture',
      producerId: 'm08_qc_pass0:technical_trim_producer:1',
    });
    expect(wrongWorkflow.success).toBe(false);
    if (!wrongWorkflow.success) expect(wrongWorkflow.error.issues[0]!.path).toEqual(['actorKind']);
    const wrongFixture = editorProposalCreateSchema.safeParse({
      ...command,
      actorKind: 'workflow',
    });
    expect(wrongFixture.success).toBe(false);
    if (!wrongFixture.success) expect(wrongFixture.error.issues[0]!.path).toEqual(['actorKind']);
    expect(() =>
      f.store.editorProposalCreate({ ...command, actorKind: 'fixture' }, 'corr'),
    ).toThrow('EDITOR_FEATURE_UNSUPPORTED');
    expect(() =>
      f.h.store.editorProposalCreate({ ...command, actorKind: 'fixture' }, 'corr'),
    ).toThrow('EDITOR_PROPOSAL_INVALID');
    f.repo.publishProposal(c, p);
    expect(f.h.db.prepare('SELECT count(*) n FROM studio_edit_proposals').get()!.n).toBe(1);
  });
  it('requires matching receipt/body and uses one existing transaction for pending create and output', async () => {
    const f = await fixture();
    f.repo.start(f.request);
    await f.service.execute(f.repo.claim('worker')!, signal());
    const c = f.repo.claim('worker')!,
      p = pendingProposal(f, c),
      db = (f.store as unknown as { db: DatabaseSync }).db;
    const editor = new StudioEditorRepository(
      db,
      f.store,
      () => {
        throw Error('NESTED_TRANSACTION');
      },
      () => f.clock.now().toISOString(),
    );
    db.exec('BEGIN IMMEDIATE');
    try {
      editor.createWorkflowProposalInTransaction(
        {
          schemaVersion: 1,
          commandId: 'receipt_control',
          actorKind: 'workflow',
          producerId: 'm08_qc_pass0:technical_trim_producer:1',
          kind: 'createProposal',
          expectedReviewRevision: 0,
          proposal: p,
        },
        'corr',
      );
      const wrong = db
        .prepare("SELECT command_id FROM studio_edit_receipts WHERE target_kind<>'review' LIMIT 1")
        .get()!.command_id!;
      const insert = (receipt: string) =>
        db.prepare('INSERT INTO studio_workflow_outputs VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(
          'output_control',
          c.stepId,
          'proposal',
          c.attemptId,
          'editor_proposal',
          'completed',
          p.proposalDigest,
          null,
          p.proposalId,
          receipt,
          JSON.stringify({
            kind: 'editor_proposal',
            outcome: 'completed',
            proposalId: p.proposalId,
            receiptId: receipt,
            digest: p.proposalDigest,
          }),
          f.clock.now().toISOString(),
        );
      expect(() => insert(String(wrong))).toThrow('WORKFLOW_RECEIPT_MISMATCH');
      insert('receipt_control');
      expect(
        db.prepare('SELECT count(*) n FROM studio_workflow_outputs WHERE step_id=?').get(c.stepId)!
          .n,
      ).toBe(1);
    } finally {
      db.exec('ROLLBACK');
    }
    expect(db.prepare('SELECT count(*) n FROM studio_edit_proposals').get()!.n).toBe(0);
    f.repo.publishProposal(c, p);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('preflights scope, composite-parent and retry FKs, strict counters and UTF-8 JSON bounds', async () => {
    const f = await fixture();
    f.repo.start(f.request);
    const c = f.repo.claim('worker')!,
      db = f.h.db;
    const row = (table: string, id: string) =>
      db.prepare('SELECT * FROM studio_workflow_' + table + ' WHERE id=?').get(id) as Record<
        string,
        SQLInputValue
      >;
    const copy = (
      table: string,
      base: Record<string, SQLInputValue>,
      patch: Record<string, SQLInputValue>,
    ) => {
      const v = { ...base, ...patch };
      db.prepare(
        'INSERT INTO studio_workflow_' +
          table +
          ' (' +
          Object.keys(v).join(',') +
          ') VALUES (' +
          Object.keys(v)
            .map(() => '?')
            .join(',') +
          ')',
      ).run(...Object.values(v));
    };
    const run = row('runs', c.runId),
      step = row('steps', c.stepId),
      attempt = row('attempts', c.attemptId);
    expect(() =>
      copy('runs', run, {
        id: 'wrong_scope',
        client_request_id: 'wrong_scope',
        project_id: 'unrelated',
      }),
    ).toThrow('WORKFLOW_SCOPE_MISMATCH');
    expect(() =>
      copy('runs', run, {
        id: 'null_version',
        client_request_id: 'null_version',
        manifest_json: '{"schemaVersion":null}',
      }),
    ).toThrow('CHECK constraint');
    expect(() =>
      copy('runs', run, {
        id: 'null_input',
        client_request_id: 'null_input',
        execution_input_json: '{}',
      }),
    ).toThrow('CHECK constraint');
    const blob = (text: string) => JSON.stringify({ schemaVersion: 1, text });
    expect(() =>
      copy('runs', run, {
        id: 'utf8_overflow',
        client_request_id: 'utf8_overflow',
        execution_input_json: blob('中'.repeat(350000)),
      }),
    ).toThrow('CHECK constraint');
    copy('runs', run, {
      id: 'ascii_control',
      client_request_id: 'ascii_control',
      execution_input_json: blob('a'.repeat(350000)),
    });
    expect(() =>
      copy('steps', step, {
        id: 'wrong_parent',
        manifest_step_id: 'wrong_parent',
        operation_key: 'd'.repeat(64),
        run_id: 'ascii_control',
      }),
    ).toThrow('FOREIGN KEY constraint');
    expect(() =>
      copy('steps', step, {
        id: 'bad_integer',
        manifest_step_id: 'bad_integer',
        operation_key: 'd'.repeat(64),
        attempt_count: 1.5,
      }),
    ).toThrow('INTEGER');
    expect(() =>
      copy('steps', step, {
        id: 'bad_counter',
        manifest_step_id: 'bad_counter',
        operation_key: 'd'.repeat(64),
        attempt_count: 4,
      }),
    ).toThrow('CHECK constraint');
    expect(() =>
      copy('attempts', attempt, {
        id: 'bad_retry',
        ordinal: 2,
        retry_of_attempt_id: null,
        state: 'interrupted',
        fence_state: 'expired',
      }),
    ).toThrow('WORKFLOW_RETRY_MISMATCH');
    expect(() =>
      copy('attempts', attempt, {
        id: 'wrong_attempt_parent',
        item_id: 'missing',
        state: 'interrupted',
        fence_state: 'expired',
        ordinal: 2,
        retry_of_attempt_id: c.attemptId,
      }),
    ).toThrow('WORKFLOW_RETRY_MISMATCH');
    copy('steps', step, {
      id: 'valid_parent',
      manifest_step_id: 'valid_parent',
      operation_key: 'e'.repeat(64),
      state: 'ready',
      attempt_count: 0,
    });
    expect(
      db.prepare('SELECT id FROM studio_workflow_steps WHERE id=?').get('valid_parent')!.id,
    ).toBe('valid_parent');
    f.repo.fail(c, 'WORKFLOW_LOCAL_TRANSIENT', true);
    expect(() =>
      copy('attempts', attempt, {
        id: 'wrong_composite_parent',
        run_id: 'ascii_control',
        ordinal: 2,
        retry_of_attempt_id: c.attemptId,
        state: 'interrupted',
        fence_state: 'expired',
      }),
    ).toThrow('FOREIGN KEY constraint');
    copy('attempts', attempt, {
      id: 'valid_retry_control',
      ordinal: 2,
      retry_of_attempt_id: c.attemptId,
      state: 'interrupted',
      fence_state: 'expired',
    });

    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
  it.skipIf(!(process.env.ECHOO_FFMPEG_DIR ?? process.env.ECHOO_FFMPEG_BIN))(
    'opt-in real FFmpeg exact ALAC boundary persists a workflow pending proposal',
    async () => {
      const directory = process.env.ECHOO_FFMPEG_DIR ?? process.env.ECHOO_FFMPEG_BIN!;
      const dir = mkdtempSync(path.join(tmpdir(), 'echoo-041-real-'));
      cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
      const file = path.join(dir, 'real.mp4');
      const generated = spawnSync(
        path.join(directory, 'ffmpeg.exe'),
        [
          '-hide_banner',
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc=size=320x240:rate=30',
          '-f',
          'lavfi',
          '-i',
          "aevalsrc='if(lt(t,0.5),0,0.25*cos(2*PI*440*t))':s=48000:c=mono",
          '-t',
          '10',
          '-vf',
          "drawbox=color=black:t=fill:enable='lt(t,0.5)'",
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-g',
          '15',
          '-c:a',
          'alac',
          file,
        ],
        { shell: false, windowsHide: true, timeout: 120000 },
      );
      expect(generated.error).toBeUndefined();
      expect(generated.status, generated.stderr?.toString()).toBe(0);
      const runner = createSpawnRunner(),
        files = nodeMediaToolingFiles(path.join(dir, 'scratch')),
        toolchain = new FfmpegToolchain({ runner, files, now: () => new Date() });
      const ready = await toolchain.check(directory);
      expect(ready.state).toBe('ready');
      const probed = await toolchain.probe(directory, file);
      expect(probed.status).toBe('supported');
      const probe = probed.probe!;
      expect(probe.evidence).toBe('ffprobe');
      const bytes = readFileSync(file),
        sha256 = createHash('sha256').update(bytes).digest('hex');
      const adapter = new FfmpegQCProbeAdapter({ runner, files, toolchain });
      const f = await fixture({
        media: { file, probe, sha256, sizeBytes: bytes.length },
        probe: (p) => adapter.probe(p),
      });
      const run = f.repo.start(f.request),
        head = f.h.head();
      await f.service.execute(f.repo.claim('real_worker')!, signal());
      await f.service.execute(f.repo.claim('real_worker')!, signal());
      expect(f.repo.get(run.runId).state).toBe('completed');
      expect(
        f.h.db.prepare('SELECT actor_kind,state FROM studio_proposal_reviews').get(),
      ).toMatchObject({ actor_kind: 'workflow', state: 'pending' });
      expect(
        f.h.db.prepare('SELECT is_simulated_fixture FROM studio_qc_analysis_attempts').get()!
          .is_simulated_fixture,
      ).toBe(0);
      expect(f.h.head()).toEqual(head);
      console.info(
        'M08_041_REAL_TOOLCHAIN',
        JSON.stringify({
          ffmpeg: ready.identity!.ffmpeg,
          ffprobe: ready.identity!.ffprobe,
          toolDigest: ready.identity!.toolDigest,
        }),
      );
    },
    120000,
  );
});
