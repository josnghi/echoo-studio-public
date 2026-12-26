import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { ApplicationError, EchooApplication } from '../../packages/application/src/index';
import {
  CLIENT_REQUEST_DIGEST_MISMATCH,
  CLIENT_REQUEST_ID_PATTERN,
  isClientRequestId,
  newClientRequestId,
} from '../../packages/contracts/src/index';
import { operationInputSchemas } from '../../packages/loopback-transport/src/contracts/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { FakeClock } from '../helpers/runtime';
import { seedLegacyJob } from '../helpers/legacy-jobs';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

const repositoryRoot = path.resolve(__dirname, '..', '..');
const canonicalMigrations = path.join(repositoryRoot, 'packages', 'persistence', 'migrations');

/**
 * M03G. Client request identity (KI-107).
 *
 * This is **not** KI-077, which M03C closed. That was idempotency between attempts inside one job:
 * every attempt at the same work reproduces one key, and the ledger answers a replay from the
 * recorded result. The layer in front of it was missing. Two separate enqueues of the same
 * *intention* — a double-click, a network retransmit, a resend after a timeout, a client
 * reconnecting and re-POSTing — produced two `jobId`s, therefore two ledger keys, therefore two
 * provider calls and two charges, and nothing noticed, because at the level the ledger looks these
 * genuinely are two different jobs.
 *
 * The invariants these tests pin:
 *
 *   * one intention produces at most one job, durably, across a restart;
 *   * the identity is **not** derived from the payload, so two deliberate enqueues of identical
 *     content are still two jobs — the case a content hash would have destroyed;
 *   * identity and digest are two independent things, so "same identity, different work" is a
 *     representable state and a hard refusal rather than a silent choice;
 *   * the wire requires an identity on every job-creation operation.
 */
describe('client request identity', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-client-request-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  function closeOnce(store: SqliteStore): () => void {
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      store.close();
    };
  }

  function harness(clock: FakeClock, root = temporaryRoot()) {
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'), clock);
    const close = closeOnce(store);
    cleanups.push(close);
    return { root, store, close, application: new EchooApplication(store) };
  }

  function jobCount(store: SqliteStore): number {
    return store.tableCounts().jobs ?? 0;
  }

  /** A saved script with a current preflight report, which is what the enqueue gate requires. */
  async function preflightedScript(
    application: EchooApplication,
    projectId: string,
    title: string,
  ) {
    const profile = await application.kocProfilesCreate({
      projectId,
      profileName: `${title} channel`,
      platform: 'TikTok',
      language: 'vi',
      aspectRatio: '9:16',
      speakingVoice: 'Warm and direct',
      targetAudience: 'Vietnamese women 20-30',
      channelTopics: ['skincare'],
      tone: 'Friendly',
      callToAction: 'Follow for more',
      brandRules: ['No medical claims'],
      prohibitedClaims: ['Cures acne'],
    });
    const script = await application.kocScriptsCreate({
      projectId,
      profileId: profile.id,
      title,
      brief: 'Introduce the bottle and show it in use',
      burnSubtitles: false,
      scenes: [{ order: 1, description: 'Scene 1 action', durationSeconds: 5 }],
      referenceIds: [],
    });
    await application.preflightRun(script.id);
    return script;
  }

  // ---------------------------------------------------------------- AC 1

  it('applies migration 013 in place exactly once and preserves existing rows', async () => {
    const clock = new FakeClock();
    const { store } = harness(clock);
    expect(store.migrationVersions()).toEqual(currentMigrationVersions);

    const root = temporaryRoot();
    const databasePath = path.join(root, 'legacy.sqlite');
    const upTo012 = path.join(root, 'migrations-001-012');
    mkdirSync(upTo012);
    for (const name of readdirSync(canonicalMigrations).filter(
      (file) => Number(file.slice(0, 3)) <= 12,
    )) {
      copyFileSync(path.join(canonicalMigrations, name), path.join(upTo012, name));
    }

    const legacy = new SqliteStore(databasePath, clock, { migrationsDirectory: upTo012 });
    expect(legacy.migrationVersions()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const legacyApplication = new EchooApplication(legacy);
    const project = await legacyApplication.projectsCreate('Pre-existing project');
    legacy.close();
    // Written by a build that predates this layer entirely, so it carries no identity at all — and
    // no execution provenance either, which is what migration `014` then backfills.
    const job = seedLegacyJob(databasePath, { projectId: project.id });

    const upgraded = new SqliteStore(databasePath, clock, {
      migrationsDirectory: canonicalMigrations,
    });
    expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
    expect(upgraded.migrationVersions().filter((version) => version === 13)).toHaveLength(1);
    expect(upgraded.getProject(project.id)?.name).toBe('Pre-existing project');
    expect(upgraded.getJob(job.jobId)?.state, 'rows written before the upgrade must survive').toBe(
      'queued',
    );
    expect(upgraded.tableCounts().client_requests).toBe(0);
    upgraded.close();

    const reopened = new SqliteStore(databasePath, clock, {
      migrationsDirectory: canonicalMigrations,
    });
    cleanups.push(closeOnce(reopened));
    expect(reopened.migrationVersions(), 'migration 013 must not reapply').toEqual(
      currentMigrationVersions,
    );
    expect(reopened.getJob(job.jobId)?.state).toBe('queued');
  });

  // ---------------------------------------------------------------- AC 2

  it('creates exactly one job when the same identity and payload arrive twice', async () => {
    const h = harness(new FakeClock());
    const project = await h.application.projectsCreate('Double click project');
    const workflow = kocFixture(project.id);
    const clientRequestId = newClientRequestId();

    const first = await h.application.fakeJobsEnqueue(workflow, { clientRequestId });
    const second = await h.application.fakeJobsEnqueue(structuredClone(workflow), {
      clientRequestId,
    });

    expect(second.id, 'the resend must return the job the first request created').toBe(first.id);
    expect(jobCount(h.store), 'one intention must produce exactly one job').toBe(1);
    expect(h.store.tableCounts().client_requests).toBe(1);
    // The second request did not merely return the same view; it created nothing underneath it
    // either. A duplicated run or attempt row would mean the job was re-prepared.
    expect(h.store.tableCounts().runs).toBe(1);
    expect(h.store.tableCounts().action_attempts).toBe(1);
  });

  it('deduplicates the script enqueue path on the same identity', async () => {
    const h = harness(new FakeClock());
    const project = await h.application.projectsCreate('Script dedupe project');
    const script = await preflightedScript(h.application, project.id, 'Dedupe script');
    const clientRequestId = newClientRequestId();

    const first = await h.application.kocScriptsEnqueue(script.id, { clientRequestId });
    const second = await h.application.kocScriptsEnqueue(script.id, { clientRequestId });

    expect(second.id).toBe(first.id);
    expect(jobCount(h.store)).toBe(1);
    // The binding is provenance and would be the second durable duplicate if the replay had
    // reached the creation path at all.
    expect(h.store.tableCounts().job_script_bindings).toBe(1);
  });

  // ---------------------------------------------------------------- AC 3

  it('refuses the same identity describing different work, and creates no job', async () => {
    const h = harness(new FakeClock());
    const project = await h.application.projectsCreate('Mismatch project');
    const clientRequestId = newClientRequestId();
    const first = await h.application.fakeJobsEnqueue(kocFixture(project.id), { clientRequestId });

    const changed = kocFixture(project.id);
    changed.contentBrief.callToAction = 'Một lời kêu gọi hành động khác';

    // Negative control: the same identity, different work.
    await expect(h.application.fakeJobsEnqueue(changed, { clientRequestId })).rejects.toMatchObject(
      { code: CLIENT_REQUEST_DIGEST_MISMATCH },
    );
    expect(jobCount(h.store), 'a refused request must leave no job behind').toBe(1);
    expect(h.store.tableCounts().client_requests).toBe(1);

    // Positive control: the same identity with the work it was minted for still replays, so the
    // refusal above is about the digest and not about the identity having been seen.
    const replay = await h.application.fakeJobsEnqueue(kocFixture(project.id), { clientRequestId });
    expect(replay.id).toBe(first.id);
    expect(jobCount(h.store)).toBe(1);
  });

  it('refuses one identity reused across two different job-creation operations', async () => {
    const h = harness(new FakeClock());
    const project = await h.application.projectsCreate('Cross operation project');
    const script = await preflightedScript(h.application, project.id, 'Cross script');
    const clientRequestId = newClientRequestId();

    await h.application.kocScriptsEnqueue(script.id, { clientRequestId });
    await expect(
      h.application.fakeJobsEnqueue(kocFixture(project.id), { clientRequestId }),
    ).rejects.toMatchObject({ code: CLIENT_REQUEST_DIGEST_MISMATCH });
    expect(jobCount(h.store)).toBe(1);
  });

  // ---------------------------------------------------------------- AC 4

  it('creates two jobs for two identities carrying an identical payload', async () => {
    const h = harness(new FakeClock());
    const project = await h.application.projectsCreate('Deliberate repeat project');
    const workflow = kocFixture(project.id);

    const first = await h.application.fakeJobsEnqueue(workflow, {
      clientRequestId: newClientRequestId(),
    });
    const second = await h.application.fakeJobsEnqueue(structuredClone(workflow), {
      clientRequestId: newClientRequestId(),
    });

    // This is the case a payload-derived identity would have destroyed: enqueueing the same
    // content twice on purpose is a legitimate thing to want, and a content hash would have
    // silently returned the first job. If this test ever fails, the design is wrong, not the test.
    expect(second.id).not.toBe(first.id);
    expect(jobCount(h.store)).toBe(2);
    expect(h.store.tableCounts().client_requests).toBe(2);
    expect(h.store.getJob(first.id)?.inputHash).toBe(h.store.getJob(second.id)?.inputHash);
  });

  it('mints a fresh identity every time and never derives one from content', () => {
    const minted = new Set(Array.from({ length: 64 }, () => newClientRequestId()));
    expect(minted.size, 'two mints must never collide').toBe(64);
    for (const id of minted) expect(id).toMatch(CLIENT_REQUEST_ID_PATTERN);
    // Negative control for the shape rule: the ids the rest of the system uses are not accepted
    // here, so a caller cannot pass a job id or a correlation id as a request identity.
    for (const rejected of [
      '',
      'creq_',
      'job_1a1580949df94543a9ffdc39f82f6b2a',
      'corr_1a1580949df94543a9ffdc39f82f6b2a',
      'creq_1A1580949DF94543A9FFDC39F82F6B2A',
      'creq_1a1580949df94543a9ffdc39f82f6b2',
      42,
      null,
    ]) {
      expect(isClientRequestId(rejected), String(rejected)).toBe(false);
    }
  });

  // ---------------------------------------------------------------- AC 5

  it('deduplicates across a restart', async () => {
    const clock = new FakeClock();
    const root = temporaryRoot();
    const first = harness(clock, root);
    const project = await first.application.projectsCreate('Restart project');
    const workflow = kocFixture(project.id);
    const clientRequestId = newClientRequestId();
    const created = await first.application.fakeJobsEnqueue(workflow, { clientRequestId });
    first.close();

    const reopened = harness(clock, root);
    const replay = await reopened.application.fakeJobsEnqueue(structuredClone(workflow), {
      clientRequestId,
    });
    expect(replay.id, 'the identity must outlive the process that recorded it').toBe(created.id);
    expect(jobCount(reopened.store)).toBe(1);

    // And the refusal survives a restart too, not only the replay.
    const changed = kocFixture(project.id);
    changed.contentBrief.product = 'Một sản phẩm khác';
    await expect(
      reopened.application.fakeJobsEnqueue(changed, { clientRequestId }),
    ).rejects.toMatchObject({ code: CLIENT_REQUEST_DIGEST_MISMATCH });
  });

  it('keeps the recorded intention append-only in the database', async () => {
    const h = harness(new FakeClock());
    const project = await h.application.projectsCreate('Append only project');
    await h.application.fakeJobsEnqueue(kocFixture(project.id), {
      clientRequestId: newClientRequestId(),
    });
    // Negative control for migration 013's triggers, reached on a second connection so it is the
    // database refusing rather than application code declining. A row that could be edited or
    // removed is a mechanism a second job could be laundered through.
    const direct = new DatabaseSync(h.store.databasePathForTesting());
    cleanups.push(() => direct.close());
    expect(() => direct.prepare("UPDATE client_requests SET job_id = 'job_x'").run()).toThrow(
      /CLIENT_REQUESTS_APPEND_ONLY/u,
    );
    expect(() => direct.prepare('DELETE FROM client_requests').run()).toThrow(
      /CLIENT_REQUESTS_APPEND_ONLY/u,
    );
    expect(h.store.tableCounts().client_requests).toBe(1);
  });

  // ---------------------------------------------------------------- the wire boundary

  it('requires a client request identity on every job-creation operation', () => {
    const project = 'project_client_request_boundary';
    for (const [operation, valid] of [
      ['fakeJobsEnqueue', { workflow: kocFixture(project) }],
      ['kocScriptsEnqueue', { scriptId: 'koc_script_boundary' }],
    ] as const) {
      const schema = operationInputSchemas[operation];
      // Negative control: the body without an identity is rejected at the transport boundary, so
      // no networked client can reach job creation without one.
      const missing = schema.safeParse(valid);
      expect(missing.success, `${operation} must require an identity`).toBe(false);
      if (!missing.success) {
        expect(missing.error.issues[0]?.path).toEqual(['clientRequestId']);
      }
      const malformed = schema.safeParse({ ...valid, clientRequestId: 'not-a-request-id' });
      expect(malformed.success, `${operation} must validate the identity shape`).toBe(false);
      if (!malformed.success) {
        expect(malformed.error.issues[0]?.path).toEqual(['clientRequestId']);
      }
      // Positive control beside it: the same body with an identity parses, so the rejections
      // above prove the rule rather than a broken schema.
      expect(
        schema.safeParse({ ...valid, clientRequestId: newClientRequestId() }).success,
        `${operation} must accept a well-formed identity`,
      ).toBe(true);
    }
  });

  it('rejects a malformed identity at the application boundary too', async () => {
    const h = harness(new FakeClock());
    const project = await h.application.projectsCreate('Malformed identity project');
    await expect(
      h.application.fakeJobsEnqueue(kocFixture(project.id), {
        clientRequestId: 'job_not_a_client_request',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(jobCount(h.store)).toBe(0);
    // Positive control: the same call with a well-formed identity succeeds.
    await h.application.fakeJobsEnqueue(kocFixture(project.id), {
      clientRequestId: newClientRequestId(),
    });
    expect(jobCount(h.store)).toBe(1);
  });

  it('records the identity and whether it deduplicated in the audit trail', async () => {
    const h = harness(new FakeClock());
    const project = await h.application.projectsCreate('Audit project');
    const clientRequestId = newClientRequestId();
    await h.application.fakeJobsEnqueue(kocFixture(project.id), { clientRequestId });
    await h.application.fakeJobsEnqueue(kocFixture(project.id), { clientRequestId });

    const rows = h.store.auditPayloads('fake_jobs_enqueue');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ clientRequestId, deduplicated: false });
    expect(rows[1]).toMatchObject({ clientRequestId, deduplicated: true });
  });

  it('surfaces the refusal as a stable conflict rather than a driver message', async () => {
    const h = harness(new FakeClock());
    const project = await h.application.projectsCreate('Stable code project');
    const clientRequestId = newClientRequestId();
    await h.application.fakeJobsEnqueue(kocFixture(project.id), { clientRequestId });
    const changed = kocFixture(project.id);
    changed.contentBrief.tone = 'Một tông giọng khác';
    const caught = await h.application
      .fakeJobsEnqueue(changed, { clientRequestId })
      .then(() => undefined)
      .catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(ApplicationError);
    expect((caught as ApplicationError).code).toBe(CLIENT_REQUEST_DIGEST_MISMATCH);
    expect((caught as ApplicationError).category).toBe('conflict');
    expect((caught as ApplicationError).retryable).toBe(false);
  });
});
