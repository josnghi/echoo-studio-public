import { readdirSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import {
  referenceFingerprint,
  PREFLIGHT_BLOCKED,
  PREFLIGHT_CREDIT_BASE,
  PREFLIGHT_CREDITS_PER_CAPABILITY,
  PREFLIGHT_CREDITS_PER_SCENE_SECOND,
  CAPABILITY_REGISTRY_VERSION,
  PREFLIGHT_CAPABILITY_UNAVAILABLE,
  PREFLIGHT_NO_SCENES,
  PREFLIGHT_REFERENCE_MISSING,
  PREFLIGHT_REQUIRED,
  PREFLIGHT_STALE,
  REFERENCE_FINGERPRINT_EMPTY,
  type ApplicationPersistencePort,
  type PreflightReportFields,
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

/** A one-pixel PNG header is enough: only the digest, size, and MIME type are stored. */
const referenceBytes = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');

describe('capability and credit preflight', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-preflight-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  function harness(clock?: FakeClock) {
    const root = temporaryRoot();
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'), clock);
    cleanups.push(() => store.close());
    const referenceStore = {
      putReferenceBytes: async (bytes: Uint8Array, mimeType: string, timestamp: string) => ({
        sha256: 'a'.repeat(64),
        sizeBytes: bytes.byteLength,
        mimeType,
        createdAt: timestamp,
      }),
    };
    return { root, store, application: new EchooApplication(store, referenceStore) };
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

  const scene = (order: number, durationSeconds = 5) => ({
    order,
    description: `Scene ${String(order)} action`,
    durationSeconds,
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
    scenes: [scene(1), scene(2, 6)],
    referenceIds: [],
    ...overrides,
  });

  async function seeded(clock?: FakeClock, profileOverrides: Record<string, unknown> = {}) {
    const h = harness(clock);
    const project = await h.application.projectsCreate('Preflight project');
    const profile = await h.application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields('Beauty channel', profileOverrides),
    });
    const script = await h.application.kocScriptsCreate({
      projectId: project.id,
      ...scriptFields('Launch script', profile.id),
    });
    return { ...h, project, profile, script };
  }

  const addReference = async (
    application: EchooApplication,
    projectId: string,
    profileId: string,
    label: string,
  ) =>
    application.kocReferencesCreate({
      projectId,
      profileId,
      label,
      mimeType: 'image/png',
      bytesBase64: referenceBytes,
    });

  /**
   * M03A. Every update now carries the revision it was read at. These tests are about preflight,
   * not about the precondition, so they read the current revision and pass it — the single writer
   * here can never lose a race. The precondition itself has its own dedicated coverage in
   * `tests/integration/revision-preconditions.test.ts`, including the case where this read is
   * deliberately stale.
   */
  const updateScript = async (
    application: EchooApplication,
    scriptId: string,
    fields: Record<string, unknown>,
  ) =>
    application.kocScriptsUpdate({
      scriptId,
      expectedRevision: (await application.kocScriptsGet(scriptId))?.revision ?? 1,
      ...fields,
    });

  const updateProfile = async (
    application: EchooApplication,
    profileId: string,
    fields: Record<string, unknown>,
  ) =>
    application.kocProfilesUpdate({
      profileId,
      expectedRevision: (await application.kocProfilesGet(profileId))?.revision ?? 1,
      ...fields,
    });

  const updateReference = async (
    application: EchooApplication,
    referenceId: string,
    fields: Record<string, unknown>,
  ) =>
    application.kocReferencesUpdate({
      referenceId,
      expectedRevision: (await application.kocReferencesGet(referenceId))?.revision ?? 1,
      ...fields,
    });

  // AC 1
  it('applies migration 006 and upgrades a version-5 database in place exactly once', () => {
    const { store } = harness();
    expect(store.migrationVersions()).toEqual(currentMigrationVersions);

    const root = temporaryRoot();
    const databasePath = path.join(root, 'legacy.sqlite');
    const upTo005 = path.join(root, 'migrations-001-005');
    mkdirSync(upTo005);
    for (const name of [
      '001_initial.sql',
      '002_koc_channel_profiles.sql',
      '003_koc_scripts.sql',
      '004_job_script_bindings.sql',
      '005_koc_references.sql',
    ]) {
      copyFileSync(path.join(canonicalMigrations, name), path.join(upTo005, name));
    }

    const legacy = new SqliteStore(databasePath, undefined, { migrationsDirectory: upTo005 });
    expect(legacy.migrationVersions()).toEqual([1, 2, 3, 4, 5]);
    const project = legacy.createProject('Pre-existing project', 'corr_legacy');
    const profile = legacy.createKocProfile(
      project.id,
      profileFields('Pre-existing profile'),
      'corr_legacy',
    );
    legacy.close();
    const script = insertLegacyScript(databasePath, project.id, profile.id, 'Pre-existing script');

    const upgraded = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
    expect(upgraded.migrationVersions().filter((version) => version === 6)).toHaveLength(1);
    expect(upgraded.getProject(project.id)).toEqual(project);
    expect(upgraded.getKocProfile(profile.id)).toEqual(profile);
    expect(upgraded.getKocScript(script.id)?.title).toBe('Pre-existing script');
    expect(
      upgraded.getKocScript(script.id)?.burnSubtitles,
      'a row written before the column existed reads as the column default',
    ).toBe(false);
    expect(upgraded.getLatestPreflightReport(script.id)).toBeNull();
    upgraded.close();

    const reopened = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    cleanups.push(() => reopened.close());
    expect(reopened.migrationVersions(), 'migration 006 must not reapply').toEqual(
      currentMigrationVersions,
    );
    expect(reopened.getKocScript(script.id)?.title).toBe('Pre-existing script');
    expect(reopened.tableColumnsForTesting('job_script_bindings')).toContain('preflight_report_id');
  });

  // AC 2
  it('produces a ready report with the right capabilities and a positive credit estimate', async () => {
    const clock = new FakeClock(new Date('2026-08-23T00:00:00.000Z'));
    const { application, script } = await seeded(clock);
    const first = await application.preflightRun(script.id);

    expect(first).toMatchObject({
      contractVersion: 1,
      scriptId: script.id,
      sequence: 1,
      scriptRevision: 1,
      profileRevision: 1,
      referenceFingerprint: REFERENCE_FINGERPRINT_EMPTY,
      verdict: 'ready',
      // No references attached, so `image_to_video` must be absent; the profile has a speaking
      // voice, so `voice_synthesis` must be present.
      requiredCapabilities: ['text_to_video', 'voice_synthesis'],
      blockingReasons: [],
    });
    expect(first.estimatedCredits).toBeGreaterThan(0);
    expect(first.estimatedCredits).toBe(
      PREFLIGHT_CREDIT_BASE +
        11 * PREFLIGHT_CREDITS_PER_SCENE_SECOND +
        2 * PREFLIGHT_CREDITS_PER_CAPABILITY,
    );
    expect(first.estimateBreakdown.sceneSeconds).toBe(11);

    // KI-098: an unchanged input reuses the existing report rather than appending a row that says
    // the same thing. A user holding the button would otherwise grow the table without bound.
    const second = await application.preflightRun(script.id);
    expect(second).toEqual(first);
    expect(await application.preflightList(script.id)).toHaveLength(1);

    expect((await application.preflightLatest(script.id))?.id).toBe(first.id);
    expect(await application.preflightList(script.id, { limit: 1 })).toHaveLength(1);
    expect(await application.preflightLatest('koc_script_missing')).toBeNull();
    expect(await application.preflightList('koc_script_missing')).toEqual([]);
  });

  // AC 3
  it('blocks a script with no scenes under its own reason code', async () => {
    const { application, project, profile } = await seeded();
    const empty = await application.kocScriptsCreate({
      projectId: project.id,
      ...scriptFields('No scenes', profile.id, { scenes: [] }),
    });
    const report = await application.preflightRun(empty.id);
    expect(report.verdict).toBe('blocked');
    expect(report.blockingReasons).toEqual([{ code: PREFLIGHT_NO_SCENES, subjectIds: [] }]);
  });

  // AC 4
  it('derives image_to_video only from references and voice_synthesis only from a speaking voice', async () => {
    const withVoice = await seeded();
    const attached = await addReference(
      withVoice.application,
      withVoice.project.id,
      withVoice.profile.id,
      'Front of bottle',
    );
    const withReference = await updateScript(
      withVoice.application,
      withVoice.script.id,
      scriptFields('Launch script', withVoice.profile.id, { referenceIds: [attached.id] }),
    );
    const attachedReport = await withVoice.application.preflightRun(withReference!.id);
    expect(attachedReport.requiredCapabilities).toEqual([
      'text_to_video',
      'image_to_video',
      'voice_synthesis',
    ]);
    expect(attachedReport.referenceFingerprint).toBe(
      referenceFingerprint([{ id: attached.id, revision: attached.revision }]),
    );
    expect(attachedReport.verdict).toBe('ready');

    // The converse: detaching the reference removes the capability again.
    const detached = await updateScript(
      withVoice.application,
      withVoice.script.id,
      scriptFields('Launch script', withVoice.profile.id, { referenceIds: [] }),
    );
    const detachedReport = await withVoice.application.preflightRun(detached!.id);
    expect(detachedReport.requiredCapabilities).not.toContain('image_to_video');
    expect(detachedReport.requiredCapabilities).toEqual(['text_to_video', 'voice_synthesis']);

    // A profile with no speaking voice must not require voice synthesis.
    const silent = await seeded(undefined, { speakingVoice: '' });
    const silentReport = await silent.application.preflightRun(silent.script.id);
    expect(silentReport.requiredCapabilities).toEqual(['text_to_video']);
    expect(silentReport.requiredCapabilities).not.toContain('voice_synthesis');
  });

  it('blocks a reference that was deleted after it was attached', async () => {
    const { application, project, profile, script } = await seeded();
    const reference = await addReference(application, project.id, profile.id, 'Front of bottle');
    await updateScript(
      application,
      script.id,
      scriptFields('Launch script', profile.id, { referenceIds: [reference.id] }),
    );
    expect((await application.preflightRun(script.id)).verdict).toBe('ready');

    // The reference was never used by a job, so it is still deletable.
    expect(await application.kocReferencesDelete(reference.id)).toBe(true);

    const blocked = await application.preflightRun(script.id);
    expect(blocked.verdict).toBe('blocked');
    expect(blocked.blockingReasons).toEqual([
      { code: PREFLIGHT_REFERENCE_MISSING, subjectIds: [reference.id] },
    ]);
  });

  // AC 5
  it('refuses to enqueue a script that has never been preflighted, and creates no job', async () => {
    const { application, project, script } = await seeded();
    await expect(application.kocScriptsEnqueue(script.id)).rejects.toMatchObject({
      name: 'ApplicationError',
      code: PREFLIGHT_REQUIRED,
      category: 'validation',
    });
    expect(await application.jobsList({ projectId: project.id })).toHaveLength(0);
    expect(await application.kocScriptsBindings(script.id)).toEqual([]);

    // Positive control: the same script enqueues once a report exists, so the refusal above is
    // about the gate rather than about a broken script.
    await application.preflightRun(script.id);
    const job = await application.kocScriptsEnqueue(script.id);
    expect(job.projectId).toBe(project.id);
  });

  // AC 6
  it('refuses to enqueue while the latest report is blocked, and creates no job', async () => {
    const { application, project, profile, script } = await seeded();
    const reference = await addReference(application, project.id, profile.id, 'Front of bottle');
    await updateScript(
      application,
      script.id,
      scriptFields('Launch script', profile.id, { referenceIds: [reference.id] }),
    );
    await application.kocReferencesDelete(reference.id);
    expect((await application.preflightRun(script.id)).verdict).toBe('blocked');

    await expect(application.kocScriptsEnqueue(script.id)).rejects.toMatchObject({
      code: PREFLIGHT_BLOCKED,
      category: 'validation',
    });
    expect(await application.jobsList({ projectId: project.id })).toHaveLength(0);

    // A newer ready report supersedes the blocked one: only the latest report decides.
    await updateScript(
      application,
      script.id,
      scriptFields('Launch script', profile.id, { referenceIds: [] }),
    );
    expect((await application.preflightRun(script.id)).verdict).toBe('ready');
    expect((await application.kocScriptsEnqueue(script.id)).projectId).toBe(project.id);
  });

  // AC 7 — case 1: the script changed.
  it('refuses a stale report after the script is edited', async () => {
    const { application, project, profile, script } = await seeded();
    await application.preflightRun(script.id);
    await updateScript(
      application,
      script.id,
      scriptFields('Launch script', profile.id, { brief: 'Rewritten brief' }),
    );

    await expect(application.kocScriptsEnqueue(script.id)).rejects.toMatchObject({
      code: PREFLIGHT_STALE,
      category: 'validation',
    });
    expect(await application.jobsList({ projectId: project.id })).toHaveLength(0);

    await application.preflightRun(script.id);
    expect((await application.kocScriptsEnqueue(script.id)).projectId).toBe(project.id);
  });

  // AC 7 — case 2: the channel profile changed.
  it('refuses a stale report after the channel profile is edited', async () => {
    const { application, project, profile, script } = await seeded();
    await application.preflightRun(script.id);
    const edited = await updateProfile(
      application,
      profile.id,
      profileFields('Beauty channel', { brandRules: ['A different rule'] }),
    );
    expect(edited?.revision).toBe(2);

    await expect(application.kocScriptsEnqueue(script.id)).rejects.toMatchObject({
      code: PREFLIGHT_STALE,
    });
    expect(await application.jobsList({ projectId: project.id })).toHaveLength(0);

    await application.preflightRun(script.id);
    expect((await application.kocScriptsEnqueue(script.id)).projectId).toBe(project.id);
  });

  // AC 7 — case 3: the attached reference list changed.
  it('refuses a stale report after the reference list changes', async () => {
    const { application, project, profile, script } = await seeded();
    const reference = await addReference(application, project.id, profile.id, 'Front of bottle');
    await application.preflightRun(script.id);
    await updateScript(
      application,
      script.id,
      scriptFields('Launch script', profile.id, { referenceIds: [reference.id] }),
    );

    await expect(application.kocScriptsEnqueue(script.id)).rejects.toMatchObject({
      code: PREFLIGHT_STALE,
    });
    expect(await application.jobsList({ projectId: project.id })).toHaveLength(0);

    await application.preflightRun(script.id);
    expect((await application.kocScriptsEnqueue(script.id)).projectId).toBe(project.id);
  });

  /**
   * AC 7 — case 4: the attached id list is untouched, but the reference behind it was replaced.
   *
   * This is the case a fingerprint over ids alone cannot see. A reference update is a full
   * replacement that keeps the id and bumps `revision`, so without the revision in the fingerprint
   * the report would still look current and the job would run against material nobody preflighted.
   */
  it('refuses a stale report after an attached reference itself changes', async () => {
    const { application, project, profile, script } = await seeded();
    const reference = await addReference(application, project.id, profile.id, 'Front of bottle');
    const attached = await updateScript(
      application,
      script.id,
      scriptFields('Launch script', profile.id, { referenceIds: [reference.id] }),
    );
    const ready = await application.preflightRun(attached!.id);
    expect(ready.verdict).toBe('ready');

    // The script is untouched and the attached id list is identical; only the reference changed.
    const replaced = await updateReference(application, reference.id, {
      profileId: profile.id,
      label: 'Front of bottle, new photo',
      kind: 'product',
      notes: '',
      orchestratorVisibility: 'private',
    });
    expect(replaced?.revision).toBe(2);
    expect((await application.kocScriptsGet(script.id))?.referenceIds).toEqual([reference.id]);
    expect((await application.kocScriptsGet(script.id))?.revision).toBe(attached!.revision);

    await expect(application.kocScriptsEnqueue(script.id)).rejects.toMatchObject({
      code: PREFLIGHT_STALE,
      category: 'validation',
    });
    expect(await application.jobsList({ projectId: project.id })).toHaveLength(0);

    // Positive control: a fresh report over the new revision is accepted.
    const rerun = await application.preflightRun(script.id);
    expect(rerun.referenceFingerprint).not.toBe(ready.referenceFingerprint);
    expect((await application.kocScriptsEnqueue(script.id)).projectId).toBe(project.id);
  });

  /**
   * The staleness comparisons, isolated. Editing a script bumps its revision *and* its
   * fingerprint, so the product-level cases above cannot show which comparison fired. These
   * reports are written directly with exactly one field wrong.
   */
  it('treats each of the three comparisons as independently sufficient to be stale', async () => {
    const { application, store, project, profile, script } = await seeded();
    const current: PreflightReportFields = {
      capabilityRegistryVersion: CAPABILITY_REGISTRY_VERSION,
      scriptRevision: script.revision,
      profileRevision: profile.revision,
      referenceFingerprint: referenceFingerprint([]),
      verdict: 'ready',
      requiredCapabilities: ['text_to_video', 'voice_synthesis'],
      estimatedCredits: 42,
      estimateBreakdown: {
        base: PREFLIGHT_CREDIT_BASE,
        sceneSeconds: 11,
        sceneSecondsCredits: 22,
        capabilityCount: 2,
        capabilityCredits: 10,
        total: 42,
      },
      blockingReasons: [],
    };

    for (const [label, drift] of [
      ['script revision', { scriptRevision: script.revision + 1 }],
      ['profile revision', { profileRevision: profile.revision + 1 }],
      ['reference fingerprint', { referenceFingerprint: 'refs:v1:koc_reference_other:1' }],
    ] as const) {
      store.createPreflightReport(script.id, { ...current, ...drift }, `corr_${label}`);
      await expect(
        application.kocScriptsEnqueue(script.id),
        `${label} alone must make the report stale`,
      ).rejects.toMatchObject({ code: PREFLIGHT_STALE });
      expect(await application.jobsList({ projectId: project.id })).toHaveLength(0);
    }

    // Positive control: an otherwise identical report that matches on all three is accepted.
    store.createPreflightReport(script.id, current, 'corr_matching');
    expect((await application.kocScriptsEnqueue(script.id)).projectId).toBe(project.id);
  });

  // AC 8
  it('writes the preflight report id onto the binding inside the job transaction', async () => {
    const { application, store, project, profile, script } = await seeded();
    const report = await application.preflightRun(script.id);
    const job = await application.kocScriptsEnqueue(script.id);
    const binding = await application.kocScriptsJobBinding(job.id);
    expect(binding?.preflightReportId).toBe(report.id);
    expect(store.getPreflightReport(report.id)?.verdict).toBe('ready');

    // The binding and the job are one logical fact: a binding that cannot be written must take
    // the job down with it. Here the report id does not exist, so the foreign key aborts.
    const workflow = await application.kocScriptsBuildWorkflow(script.id);
    const before = (await application.jobsList({ projectId: project.id })).length;
    expect(() =>
      store.enqueue(
        {
          workflowId: `${workflow.workflowId}_atomic`,
          orderedNodeIds: ['node_artifact'],
          inputHash: 'hash_preflight_atomic',
          snapshot: workflow,
        },
        {
          kind: 'free',
          confidence: 'exact',
          estimatedAt: '2026-08-23T00:00:00.000Z',
          source: 'fake',
        },
        'corr_atomic',
        {
          scriptId: script.id,
          workflow,
          profileRevision: profile.revision,
          referenceIds: [],
          preflightReportId: 'preflight_does_not_exist',
          expectation: {
            scriptRevision: script.revision,
            profileRevision: profile.revision,
            referenceFingerprint: REFERENCE_FINGERPRINT_EMPTY,
          },
        },
      ),
    ).toThrow();

    const after = await application.jobsList({ projectId: project.id });
    expect(after, 'no job may survive a failed binding write').toHaveLength(before);
    expect(after.some((item) => item.inputHash === 'hash_preflight_atomic')).toBe(false);
  });

  // AC 9
  it('writes only allowlisted preflight audit payloads and never script or reference content', async () => {
    const marker = 'do-not-persist-this-brief';
    const { application, store, project, profile } = await seeded();
    const reference = await addReference(application, project.id, profile.id, 'Front of bottle');
    const script = await application.kocScriptsCreate({
      projectId: project.id,
      ...scriptFields('Audited script', profile.id, {
        brief: marker,
        referenceIds: [reference.id],
      }),
    });
    const report = await application.preflightRun(script.id);
    await application.preflightLatest(script.id);
    await application.preflightList(script.id);

    expect(store.auditPayloads('preflight_run')).toEqual([
      {
        scriptRevision: 1,
        profileRevision: 1,
        capabilityCount: 3,
        blockingReasonCount: 0,
        estimatedCredits: report.estimatedCredits,
        verdict: 'ready',
      },
    ]);
    expect(store.auditPayloads('preflight_latest')).toEqual([{}]);
    expect(store.auditPayloads('preflight_list')).toEqual([{}]);

    for (const operation of ['preflight_run', 'preflight_latest', 'preflight_list']) {
      const serialized = JSON.stringify(store.auditPayloads(operation));
      expect(serialized).not.toContain(marker);
      expect(serialized).not.toContain('Front of bottle');
      expect(serialized).not.toContain('Scene 1 action');
      expect(serialized).not.toMatch(/[A-Z]:\\/u);
      for (const key of Object.keys(store.auditPayloads(operation)[0] ?? {})) {
        expect(key.toLowerCase(), `${operation}.${key} must not name a path`).not.toContain('path');
      }
    }
  });

  it('strips an unregistered preflight audit field and still commits the row', () => {
    const { store } = harness();
    store.recordAudit('corr_strip', 'preflight_run', 'preflight_x', {
      verdict: 'ready',
      capabilityCount: 2,
      briefText: 'must not survive',
    });
    const payloads = store.auditPayloads('preflight_run');
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ verdict: 'ready', capabilityCount: 2 });
    expect(payloads[0]).not.toHaveProperty('briefText');
    expect(payloads[0]?.strippedFieldCount).toBe(1);
  });

  it('reports a missing script with its own code rather than a driver error', async () => {
    const { application, store, project, profile, script } = await seeded();
    await expect(application.preflightRun('koc_script_missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      category: 'not_found',
    });
    await expect(application.preflightList('koc_script_missing')).resolves.toEqual([]);

    // A script cannot point at a profile that does not exist: `koc_scripts.profile_id` is a
    // foreign key, so the database refuses it before the application is asked. The
    // KOC_SCRIPT_PROFILE_NOT_FOUND branch in preflight is therefore defensive, not reachable.
    expect(() =>
      store.updateKocScript(
        script.id,
        {
          profileId: 'koc_profile_does_not_exist',
          title: 'Orphan script',
          brief: '',
          burnSubtitles: false,
          scenes: [scene(1)],
          referenceIds: [],
        },
        script.revision,
        'corr_orphan',
      ),
    ).toThrow(/FOREIGN KEY/u);
    expect(store.getKocScript(script.id)?.profileId).toBe(profile.id);
    expect(await application.jobsList({ projectId: project.id })).toHaveLength(0);
  });

  // KI-098, the other direction: a genuinely changed input must still write a new row, or the
  // reuse rule would be indistinguishable from never running preflight again.
  it('writes a new report only when the inputs actually changed', async () => {
    const clock = new FakeClock(new Date('2026-08-23T00:00:00.000Z'));
    const { application, project, profile, script } = await seeded(clock);
    const first = await application.preflightRun(script.id);
    expect(await application.preflightList(script.id)).toHaveLength(1);

    // Reuse: nothing moved.
    expect((await application.preflightRun(script.id)).id).toBe(first.id);
    expect(await application.preflightList(script.id)).toHaveLength(1);

    // A script edit is a real change, so a second row is written.
    await updateScript(
      application,
      script.id,
      scriptFields('Launch script', profile.id, { brief: 'Rewritten' }),
    );
    const afterScriptEdit = await application.preflightRun(script.id);
    expect(afterScriptEdit.id).not.toBe(first.id);
    expect(afterScriptEdit.sequence).toBe(2);
    expect(await application.preflightList(script.id)).toHaveLength(2);

    // A profile edit is a real change too.
    await updateProfile(
      application,
      profile.id,
      profileFields('Beauty channel', { tone: 'Punchier' }),
    );
    const afterProfileEdit = await application.preflightRun(script.id);
    expect(afterProfileEdit.id).not.toBe(afterScriptEdit.id);
    expect(await application.preflightList(script.id)).toHaveLength(3);

    // And a reference change, which moves only the fingerprint.
    const reference = await addReference(application, project.id, profile.id, 'Front of bottle');
    await updateScript(
      application,
      script.id,
      scriptFields('Launch script', profile.id, {
        brief: 'Rewritten',
        referenceIds: [reference.id],
      }),
    );
    await application.preflightRun(script.id);
    expect(await application.preflightList(script.id)).toHaveLength(4);

    // Every row is still readable and ordered newest first.
    const all = await application.preflightList(script.id);
    expect(all.map((report) => report.sequence)).toEqual([4, 3, 2, 1]);
  });

  // KI-097: the fake-mode gate now fires from real product input, end to end.
  it('blocks a script that asks for a capability the fake runtime cannot perform', async () => {
    const { application, project, profile, script } = await seeded();
    const ready = await application.preflightRun(script.id);
    expect(ready.verdict, 'positive control: the same script is ready without it').toBe('ready');
    expect(ready.requiredCapabilities).not.toContain('subtitle_burn');

    await updateScript(
      application,
      script.id,
      scriptFields('Launch script', profile.id, { burnSubtitles: true }),
    );
    const blocked = await application.preflightRun(script.id);
    expect(blocked.requiredCapabilities).toContain('subtitle_burn');
    expect(blocked.verdict).toBe('blocked');
    expect(blocked.blockingReasons).toEqual([
      { code: PREFLIGHT_CAPABILITY_UNAVAILABLE, subjectIds: ['subtitle_burn'] },
    ]);

    // And the gate actually stops the enqueue.
    await expect(application.kocScriptsEnqueue(script.id)).rejects.toMatchObject({
      code: PREFLIGHT_BLOCKED,
    });
    expect(await application.jobsList({ projectId: project.id })).toHaveLength(0);

    // Turning it back off restores a runnable script, so the block was the rule and not a wedge.
    await updateScript(
      application,
      script.id,
      scriptFields('Launch script', profile.id, { burnSubtitles: false }),
    );
    expect((await application.preflightRun(script.id)).verdict).toBe('ready');
    expect((await application.kocScriptsEnqueue(script.id)).projectId).toBe(project.id);
  });

  // D-065: a report records which registry produced its capabilities and estimate.
  it('records the capability registry version on every report, and 1 on pre-existing rows', () => {
    const root = temporaryRoot();
    const databasePath = path.join(root, 'legacy.sqlite');
    const upTo007 = path.join(root, 'migrations-001-007');
    mkdirSync(upTo007);
    for (const name of [
      '001_initial.sql',
      '002_koc_channel_profiles.sql',
      '003_koc_scripts.sql',
      '004_job_script_bindings.sql',
      '005_koc_references.sql',
      '006_preflight_reports.sql',
      '007_approval_requests.sql',
    ]) {
      copyFileSync(path.join(canonicalMigrations, name), path.join(upTo007, name));
    }

    const legacy = new SqliteStore(databasePath, undefined, { migrationsDirectory: upTo007 });
    expect(legacy.migrationVersions()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const project = legacy.createProject('Legacy project', 'corr_legacy');
    const profile = legacy.createKocProfile(project.id, profileFields('Legacy profile'), 'corr_x');
    legacy.close();
    const script = insertLegacyScript(databasePath, project.id, profile.id, 'Legacy script');
    // A report written before migration 008 existed, through the raw column list of that era.
    const database = new DatabaseSync(databasePath);
    database
      .prepare(
        `INSERT INTO preflight_reports (
           id, script_id, contract_version, sequence, script_revision, profile_revision,
           reference_fingerprint, verdict, required_capabilities_json, estimated_credits,
           estimate_breakdown_json, blocking_reasons_json, created_at
         ) VALUES ('preflight_legacyrow', ?, 1, 1, 1, 1, 'refs:v1:none', 'ready', '[]', 20, '{}', '[]', '2026-08-23T00:00:00.000Z')`,
      )
      .run(script.id);
    database.close();

    const upgraded = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    cleanups.push(() => upgraded.close());
    expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
    expect(
      upgraded.getPreflightReport('preflight_legacyrow')?.capabilityRegistryVersion,
      'a pre-existing row records the version that actually produced it',
    ).toBe(1);

    // A new report records the constant in force when it ran, and it reaches the view.
    const fresh = upgraded.createPreflightReport(
      script.id,
      {
        capabilityRegistryVersion: CAPABILITY_REGISTRY_VERSION,
        scriptRevision: 1,
        profileRevision: 1,
        referenceFingerprint: REFERENCE_FINGERPRINT_EMPTY,
        verdict: 'ready',
        requiredCapabilities: ['text_to_video'],
        estimatedCredits: 20,
        estimateBreakdown: {
          base: 10,
          sceneSeconds: 5,
          sceneSecondsCredits: 10,
          capabilityCount: 1,
          capabilityCredits: 5,
          total: 25,
        },
        blockingReasons: [],
      },
      'corr_fresh',
    );
    expect(fresh.capabilityRegistryVersion).toBe(CAPABILITY_REGISTRY_VERSION);
    expect(upgraded.getLatestPreflightReport(script.id)?.capabilityRegistryVersion).toBe(
      CAPABILITY_REGISTRY_VERSION,
    );
  });

  /**
   * D-066. The application-layer gate runs before the job transaction opens, so on its own it is
   * correct only because no `await` currently separates it from the commit. This proves the
   * invariant is enforced inside the transaction: the port is wrapped so the script changes at the
   * moment `enqueue` is called — after every outer check has already passed.
   */
  it('refuses a stale enqueue from inside the job transaction, leaving no job', async () => {
    const { application, store, project, profile, script } = await seeded();
    await application.preflightRun(script.id);

    let mutateOnEnqueue = true;
    const racingStore = new Proxy<ApplicationPersistencePort>(store, {
      get(target, property, receiver) {
        if (property === 'enqueue') {
          return ((plan, estimate, correlationId, binding) => {
            if (mutateOnEnqueue) {
              mutateOnEnqueue = false;
              // Every outer check has passed by this point. This is the window the in-transaction
              // check closes.
              // The racing writer holds the current revision, so its own write succeeds: the
              // point of this test is the enqueue that follows, not the precondition.
              const current = store.getKocScript(script.id);
              store.updateKocScript(
                script.id,
                {
                  profileId: profile.id,
                  title: 'Launch script',
                  brief: 'Changed inside the window',
                  burnSubtitles: false,
                  scenes: [scene(1), scene(2, 6)],
                  referenceIds: [],
                },
                current?.revision ?? script.revision,
                'corr_race',
              );
            }
            return store.enqueue(plan, estimate, correlationId, binding);
          }) satisfies ApplicationPersistencePort['enqueue'];
        }
        const value = Reflect.get(target, property, receiver) as unknown;
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    const racing = new EchooApplication(racingStore);

    await expect(racing.kocScriptsEnqueue(script.id)).rejects.toMatchObject({
      name: 'ApplicationError',
      code: PREFLIGHT_STALE,
    });
    expect(
      await application.jobsList({ projectId: project.id }),
      'a stale enqueue may not leave a job behind',
    ).toHaveLength(0);
    expect(await application.kocScriptsBindings(script.id)).toEqual([]);

    // Positive control: with nothing changing inside the window, the same path enqueues.
    await application.preflightRun(script.id);
    const job = await racing.kocScriptsEnqueue(script.id);
    expect(job.projectId).toBe(project.id);
    expect((await application.kocScriptsBindings(script.id))[0]?.jobId).toBe(job.id);
  });

  /**
   * KI-099. The Studio compares revisions client-side to decide whether to enable its Enqueue
   * button, which is a display convenience. This calls the control plane directly, exactly as a
   * script or a second tab would, and shows the refusal does not depend on the UI having checked.
   */
  it('refuses a stale enqueue that bypasses the Studio entirely', async () => {
    const { application, project, profile, script } = await seeded();
    await application.preflightRun(script.id);
    await updateProfile(
      application,
      profile.id,
      profileFields('Beauty channel', { tone: 'Changed behind the UI' }),
    );

    // No UI involved: a direct service call with a report that is now stale.
    await expect(application.kocScriptsEnqueue(script.id)).rejects.toMatchObject({
      code: PREFLIGHT_STALE,
    });
    expect(await application.jobsList({ projectId: project.id })).toHaveLength(0);
  });
});

/**
 * Inserts a `koc_scripts` row using the column list that existed before migration `008`. A store
 * built from current source always writes today's columns, so it cannot write into a database that
 * is still at an older migration — which is exactly the situation these upgrade tests reproduce.
 */
function insertLegacyScript(
  databasePath: string,
  projectId: string,
  profileId: string,
  title: string,
): { id: string } {
  const database = new DatabaseSync(databasePath);
  const id = `koc_script_${title.replaceAll(/[^a-z0-9]/giu, '').toLowerCase()}`;
  database
    .prepare(
      `INSERT INTO koc_scripts (
         id, project_id, profile_id, contract_version, title, brief, scenes_json,
         reference_ids_json, revision, created_at, updated_at
       ) VALUES (?, ?, ?, 1, ?, '', ?, '[]', 1, '2026-08-23T00:00:00.000Z', '2026-08-23T00:00:00.000Z')`,
    )
    .run(
      id,
      projectId,
      profileId,
      title,
      JSON.stringify([{ order: 1, description: 'Scene 1 action', durationSeconds: 5 }]),
    );
  database.close();
  return { id };
}
