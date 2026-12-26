import { readdirSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import {
  kocWorkflowSchema,
  KOC_SCRIPT_PROFILE_NOT_FOUND,
  KOC_SCRIPT_TITLE_CONFLICT,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { FakeClock } from '../helpers/runtime';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

const repositoryRoot = path.resolve(__dirname, '..', '..');
const canonicalMigrations = path.join(repositoryRoot, 'packages', 'persistence', 'migrations');

describe('KOC scripts and workflow compilation', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-koc-script-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  function harness(clock?: FakeClock) {
    const root = temporaryRoot();
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'), clock);
    cleanups.push(() => store.close());
    return { root, store, application: new EchooApplication(store) };
  }

  const profileFields = (profileName: string, overrides: Record<string, unknown> = {}) => ({
    profileName,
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
    ...overrides,
  });

  const scene = (order: number) => ({
    order,
    description: `Scene ${String(order)} action`,
    durationSeconds: 5,
  });

  const scriptFields = (
    title: string,
    profileId: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    profileId,
    title,
    brief: 'Introduce the bottle and show it in use',
    burnSubtitles: false,
    scenes: [scene(1), scene(2)],
    // Update is a full replacement, so the helper spells out every field rather than leaning on
    // the create-side defaults.
    referenceIds: [],
    ...overrides,
  });

  async function seeded(clock?: FakeClock) {
    const h = harness(clock);
    const project = await h.application.projectsCreate('Script project');
    const profile = await h.application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields('Beauty channel'),
    });
    return { ...h, project, profile };
  }

  // AC 1
  it('applies migrations 003 to 005 and upgrades a 001+002 database in place exactly once', () => {
    const { store } = harness();
    expect(store.migrationVersions()).toEqual(currentMigrationVersions);

    const root = temporaryRoot();
    const databasePath = path.join(root, 'legacy.sqlite');
    const upTo002 = path.join(root, 'migrations-001-002');
    mkdirSync(upTo002);
    for (const name of ['001_initial.sql', '002_koc_channel_profiles.sql']) {
      copyFileSync(path.join(canonicalMigrations, name), path.join(upTo002, name));
    }

    const legacy = new SqliteStore(databasePath, undefined, { migrationsDirectory: upTo002 });
    expect(legacy.migrationVersions()).toEqual([1, 2]);
    const project = legacy.createProject('Pre-existing project', 'corr_legacy');
    const profile = legacy.createKocProfile(
      project.id,
      profileFields('Pre-existing profile'),
      'corr_legacy',
    );
    legacy.close();

    const upgraded = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
    expect(upgraded.getProject(project.id)).toEqual(project);
    expect(upgraded.getKocProfile(profile.id)).toEqual(profile);
    expect(upgraded.migrationVersions().filter((version) => version === 5)).toHaveLength(1);
    upgraded.close();

    const reopened = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    cleanups.push(() => reopened.close());
    expect(reopened.migrationVersions(), 'migrations must not reapply').toEqual(
      currentMigrationVersions,
    );
    expect(reopened.getKocProfile(profile.id)).toEqual(profile);
  });

  // AC 2
  it('creates, lists, reads, and fully replaces a script', async () => {
    const { application, project, profile } = await seeded();
    const created = await application.kocScriptsCreate({
      projectId: project.id,
      ...scriptFields('Launch script', profile.id),
    });
    expect(created).toMatchObject({
      contractVersion: 1,
      projectId: project.id,
      profileId: profile.id,
      title: 'Launch script',
      revision: 1,
      referenceIds: [],
    });
    expect(created.scenes).toHaveLength(2);

    expect(await application.kocScriptsList({ projectId: project.id })).toEqual([created]);
    expect(await application.kocScriptsGet(created.id)).toEqual(created);
    expect(await application.kocScriptsGet('koc_script_missing')).toBeNull();
    expect(
      await application.kocScriptsUpdate({
        scriptId: 'koc_script_missing',
        expectedRevision: 1,
        ...scriptFields('Nothing', profile.id),
      }),
    ).toBeNull();

    const updated = await application.kocScriptsUpdate({
      scriptId: created.id,
      expectedRevision: created.revision,
      ...scriptFields('Launch script', profile.id, { brief: 'Revised brief' }),
    });
    expect(updated).toMatchObject({ id: created.id, brief: 'Revised brief', revision: 2 });

    for (const partial of [
      { scriptId: created.id, expectedRevision: 2, title: 'Only title' },
      {
        scriptId: created.id,
        expectedRevision: 2,
        profileId: profile.id,
        title: 'No scenes or brief',
      },
    ]) {
      await expect(application.kocScriptsUpdate(partial)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        category: 'validation',
      });
    }
  });

  it('increments revision by exactly one and never moves created_at', async () => {
    const clock = new FakeClock(new Date('2026-08-22T00:00:00.000Z'));
    const { application, project, profile } = await seeded(clock);
    const created = await application.kocScriptsCreate({
      projectId: project.id,
      ...scriptFields('Revisioned', profile.id),
    });
    let previous = created;
    for (const expected of [2, 3]) {
      clock.advance(60_000);
      const next = await application.kocScriptsUpdate({
        scriptId: created.id,
        expectedRevision: previous.revision,
        ...scriptFields('Revisioned', profile.id, { brief: `Brief ${String(expected)}` }),
      });
      expect(next?.revision).toBe(expected);
      expect(next?.revision).toBe(previous.revision + 1);
      expect(next?.createdAt).toBe(created.createdAt);
      expect(new Date(next?.updatedAt ?? 0).getTime()).toBeGreaterThan(
        new Date(previous.updatedAt).getTime(),
      );
      previous = next!;
    }
  });

  // AC 3
  it('rejects a duplicate title in a project and accepts it in another', async () => {
    const { application, project, profile, store } = await seeded();
    await application.kocScriptsCreate({
      projectId: project.id,
      ...scriptFields('Shared title', profile.id),
    });
    await expect(
      application.kocScriptsCreate({
        projectId: project.id,
        ...scriptFields('Shared title', profile.id),
      }),
    ).rejects.toMatchObject({
      name: 'ApplicationError',
      code: KOC_SCRIPT_TITLE_CONFLICT,
      category: 'validation',
    });

    const other = await application.projectsCreate('Other project');
    const otherProfile = store.createKocProfile(
      other.id,
      profileFields('Other profile'),
      'corr_other',
    );
    const accepted = await application.kocScriptsCreate({
      projectId: other.id,
      ...scriptFields('Shared title', otherProfile.id),
    });
    expect(accepted.title).toBe('Shared title');
  });

  // AC 5
  it('compiles a workflow the workflow contract accepts, using the profile for platform fields', async () => {
    const { application, project, profile } = await seeded();
    const script = await application.kocScriptsCreate({
      projectId: project.id,
      ...scriptFields('Compiled', profile.id),
    });
    const workflow = await application.kocScriptsBuildWorkflow(script.id);

    expect(kocWorkflowSchema.safeParse(workflow).success).toBe(true);
    expect(workflow).toMatchObject({
      projectId: project.id,
      name: 'Compiled',
      platform: profile.platform,
      language: profile.language,
      aspectRatio: profile.aspectRatio,
    });
    expect(workflow.scenes.map((item) => item.order)).toEqual([1, 2]);
    expect(workflow.scenes[0]?.action).toBe('Scene 1 action');
    expect(workflow.channelConstraints.brandRules).toEqual(profile.brandRules);
  });

  /**
   * KI-118. A KOC channel profile has always been able to declare `16:9`, and until M05 the compiled
   * workflow contract accepted only `9:16` — so the product let a person build a horizontal channel,
   * write a script for it, preflight it `ready`, approve a horizontal generation with a presence
   * code, and then refused it with a generic `WORKFLOW_INVALID`. That contradiction is the negative
   * control here; the positive control beside it is the same compile succeeding.
   */
  it('compiles a horizontal profile into a workflow the contract accepts', async () => {
    const { application, project } = await seeded();
    const horizontal = await application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields('Horizontal channel'),
      aspectRatio: '16:9',
    });
    const script = await application.kocScriptsCreate({
      projectId: project.id,
      ...scriptFields('Horizontal', horizontal.id),
    });

    const workflow = await application.kocScriptsBuildWorkflow(script.id);
    expect(kocWorkflowSchema.safeParse(workflow).success).toBe(true);
    expect(workflow).toMatchObject({ aspectRatio: '16:9', targetFamily: 'short_horizontal' });

    // The family is derived, so the two fields cannot disagree — and a caller-supplied workflow that
    // pairs them differently is refused on the exact field rather than generically.
    const contradiction = kocWorkflowSchema.safeParse({
      ...workflow,
      targetFamily: 'short_vertical',
    });
    expect(contradiction.success).toBe(false);
    expect(contradiction.error?.issues[0]?.path).toEqual(['targetFamily']);
  });

  // AC 6
  it('reports a missing profile with a dedicated code rather than a driver error', async () => {
    const { application, project, profile, store } = await seeded();
    await expect(
      application.kocScriptsCreate({
        projectId: project.id,
        ...scriptFields('Orphan', 'koc_profile_22222222222222222222222222222222'),
      }),
    ).rejects.toMatchObject({ code: KOC_SCRIPT_PROFILE_NOT_FOUND, category: 'not_found' });

    // A profile that exists but belongs to a different project is equally invalid here.
    const other = await application.projectsCreate('Other project');
    await expect(
      application.kocScriptsCreate({
        projectId: other.id,
        ...scriptFields('Cross project', profile.id),
      }),
    ).rejects.toMatchObject({ code: KOC_SCRIPT_PROFILE_NOT_FOUND });

    // Compiling a script whose script id does not exist is a plain NOT_FOUND, distinct from the
    // profile-specific code above.
    await expect(application.kocScriptsBuildWorkflow('koc_script_missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      category: 'not_found',
    });

    // A script with no scenes cannot compile: the workflow contract requires at least one.
    const empty = await application.kocScriptsCreate({
      projectId: project.id,
      ...scriptFields('No scenes', profile.id, { scenes: [] }),
    });
    await expect(application.kocScriptsBuildWorkflow(empty.id)).rejects.toMatchObject({
      code: 'WORKFLOW_INVALID',
      category: 'validation',
    });
    expect(store.getKocScript(empty.id)?.scenes).toEqual([]);
  });

  // AC 7 / H1 / H2: the snapshot belongs to the job, one row per execution.
  it('binds an immutable workflow snapshot to each job and never overwrites an earlier one', async () => {
    const { application, project, profile, store } = await seeded();
    const script = await application.kocScriptsCreate({
      projectId: project.id,
      ...scriptFields('Snapshot script', profile.id),
    });

    const firstReport = await application.preflightRun(script.id);
    const firstJob = await application.kocScriptsEnqueue(script.id);
    const firstBinding = await application.kocScriptsJobBinding(firstJob.id);
    expect(firstBinding).toMatchObject({
      jobId: firstJob.id,
      scriptId: script.id,
      profileRevision: 1,
      preflightReportId: firstReport.id,
    });
    expect(firstBinding?.workflow.channelConstraints.brandRules).toEqual(['No medical claims']);

    // Editing the profile between the two enqueues must not reach back into the first binding.
    const edited = await application.kocProfilesUpdate({
      profileId: profile.id,
      expectedRevision: profile.revision,
      ...profileFields('Beauty channel', { brandRules: ['Completely different rule'] }),
    });
    expect(edited?.revision).toBe(2);

    // The profile edit invalidated the first report, so a second one is required.
    const secondReport = await application.preflightRun(script.id);
    const secondJob = await application.kocScriptsEnqueue(script.id);
    expect(secondJob.id).not.toBe(firstJob.id);

    const firstAfterSecond = await application.kocScriptsJobBinding(firstJob.id);
    expect(
      firstAfterSecond?.workflow.channelConstraints.brandRules,
      'a second enqueue must not overwrite the first execution snapshot',
    ).toEqual(['No medical claims']);
    expect(firstAfterSecond?.profileRevision).toBe(1);

    const secondBinding = await application.kocScriptsJobBinding(secondJob.id);
    expect(secondBinding?.workflow.channelConstraints.brandRules).toEqual([
      'Completely different rule',
    ]);
    expect(secondBinding?.profileRevision).toBe(2);
    expect(secondBinding?.preflightReportId).toBe(secondReport.id);
    expect(
      (await application.kocScriptsJobBinding(firstJob.id))?.preflightReportId,
      'the first binding keeps the report it was gated by',
    ).toBe(firstReport.id);

    // Both executions are listed, newest first.
    const bindings = await application.kocScriptsBindings(script.id);
    expect(bindings).toHaveLength(2);
    expect(bindings.map((item) => item.jobId).sort()).toEqual([firstJob.id, secondJob.id].sort());

    expect(await application.kocScriptsJobBinding('job_missing')).toBeNull();
    expect(store.getJobScriptBinding(firstJob.id)?.jobId).toBe(firstJob.id);
  });

  // H2: the job and its binding are one transaction.
  it('rolls the job back when the binding cannot be written', async () => {
    const { application, project, profile, store } = await seeded();
    const script = await application.kocScriptsCreate({
      projectId: project.id,
      ...scriptFields('Atomic script', profile.id),
    });
    const workflow = await application.kocScriptsBuildWorkflow(script.id);
    const report = await application.preflightRun(script.id);
    const before = (await application.jobsList({ projectId: project.id })).length;

    // A binding row whose script_id violates the foreign key aborts the whole transaction.
    expect(() =>
      store.enqueue(
        {
          workflowId: workflow.workflowId,
          orderedNodeIds: ['node_artifact'],
          inputHash: 'hash_atomic',
          snapshot: workflow,
        },
        {
          kind: 'free',
          confidence: 'exact',
          estimatedAt: '2026-08-22T00:00:00.000Z',
          source: 'fake',
        },
        'corr_atomic',
        {
          scriptId: 'koc_script_does_not_exist',
          workflow,
          profileRevision: 1,
          referenceIds: [],
          preflightReportId: report.id,
          expectation: {
            scriptRevision: report.scriptRevision,
            profileRevision: report.profileRevision,
            referenceFingerprint: report.referenceFingerprint,
          },
        },
      ),
    ).toThrow();

    const after = await application.jobsList({ projectId: project.id });
    expect(after, 'no job may survive a failed binding write').toHaveLength(before);
    expect(after.some((job) => job.inputHash === 'hash_atomic')).toBe(false);
  });

  // AC 5: no enqueued_* sentinel columns remain on koc_scripts.
  it('keeps no enqueue state on the script row', () => {
    const { store } = harness();
    const columns = store.tableColumnsForTesting('koc_scripts');
    expect(columns.filter((column) => column.startsWith('enqueued_'))).toEqual([]);
    expect(columns.sort()).toEqual([
      'brief',
      'burn_subtitles',
      'contract_version',
      'created_at',
      'id',
      'profile_id',
      'project_id',
      'reference_ids_json',
      'revision',
      'scenes_json',
      'title',
      'updated_at',
    ]);
  });

  // AC 9
  it('writes only allowlisted audit payloads and never script free text', async () => {
    const { application, project, profile, store } = await seeded();
    const marker = 'do-not-persist-this-brief';
    const script = await application.kocScriptsCreate({
      projectId: project.id,
      ...scriptFields('Audited', profile.id, { brief: marker }),
    });
    await application.kocScriptsUpdate({
      scriptId: script.id,
      expectedRevision: script.revision,
      ...scriptFields('Audited', profile.id, { brief: `${marker} again` }),
    });
    await application.kocScriptsList({ projectId: project.id });
    await application.kocScriptsGet(script.id);
    const report = await application.preflightRun(script.id);
    await application.kocScriptsEnqueue(script.id);

    expect(store.auditPayloads('koc_scripts_create')).toEqual([{ revision: 1 }]);
    expect(store.auditPayloads('koc_scripts_update')).toEqual([{ revision: 2 }]);
    expect(store.auditPayloads('koc_scripts_list')).toEqual([{}]);
    expect(store.auditPayloads('koc_scripts_get')).toEqual([{}]);
    expect(store.auditPayloads('koc_scripts_enqueue')).toEqual([
      {
        profileRevision: 1,
        sceneCount: 2,
        referenceCount: 0,
        preflightReportId: report.id,
      },
    ]);

    for (const operation of [
      'koc_scripts_create',
      'koc_scripts_update',
      'koc_scripts_list',
      'koc_scripts_get',
      'koc_scripts_enqueue',
    ]) {
      const serialized = JSON.stringify(store.auditPayloads(operation));
      expect(serialized).not.toContain(marker);
      expect(serialized).not.toMatch(/Scene 1 action|[A-Z]:\\/u);
    }
  });

  it('strips an unregistered script audit field and still commits the row', () => {
    const { store } = harness();
    store.recordAudit('corr_strip', 'koc_scripts_enqueue', 'koc_script_x', {
      profileRevision: 3,
      sceneCount: 2,
      briefText: 'must not survive',
    });
    const payloads = store.auditPayloads('koc_scripts_enqueue');
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ profileRevision: 3, sceneCount: 2 });
    expect(payloads[0]).not.toHaveProperty('briefText');
    expect(payloads[0]?.strippedFieldCount).toBe(1);
  });
});
