import { readdirSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import { KOC_PROFILE_NAME_CONFLICT } from '../../packages/contracts/src/index';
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

describe('KOC channel profiles through the application boundary', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    // LIFO: every store must be closed before the directory holding its file is removed, or
    // Windows reports EBUSY on the still-open SQLite handle.
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-koc-profile-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  function harness(clock?: FakeClock) {
    const root = temporaryRoot();
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'), clock);
    cleanups.push(() => store.close());
    return { root, store, application: new EchooApplication(store) };
  }

  // Update is a full replacement, so every caller must supply all eleven fields. This helper spells
  // them out rather than leaning on the create-side defaults, which is exactly the gap that let an
  // incomplete update look valid.
  const fields = (profileName: string, overrides: Record<string, unknown> = {}) => ({
    profileName,
    platform: 'TikTok',
    language: 'vi',
    aspectRatio: '9:16',
    speakingVoice: 'Warm and direct',
    targetAudience: 'Vietnamese women 20-30',
    channelTopics: ['skincare', 'haircare'],
    tone: 'Friendly',
    callToAction: 'Follow for more',
    brandRules: ['Never promise medical results'],
    prohibitedClaims: ['Cures acne'],
    ...overrides,
  });

  it('applies migration 002 through the unmodified general runner', () => {
    const { store } = harness();
    expect(store.migrationVersions()).toEqual(currentMigrationVersions);
  });

  // AC 4: a database created before this task carries only migration 001.
  it('upgrades an existing migration-001 database exactly once and preserves its rows', () => {
    const root = temporaryRoot();
    const databasePath = path.join(root, 'legacy.sqlite');
    const onlyFirst = path.join(root, 'migrations-001-only');
    mkdirSync(onlyFirst);
    copyFileSync(
      path.join(canonicalMigrations, '001_initial.sql'),
      path.join(onlyFirst, '001_initial.sql'),
    );

    const legacy = new SqliteStore(databasePath, undefined, { migrationsDirectory: onlyFirst });
    expect(legacy.migrationVersions()).toEqual([1]);
    const project = legacy.createProject('Pre-existing project', 'corr_legacy');
    legacy.close();

    const upgraded = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
    expect(upgraded.getProject(project.id), 'rows written before the upgrade must survive').toEqual(
      project,
    );

    const appliedCount = upgraded.migrationVersions().filter((version) => version === 2).length;
    expect(appliedCount, 'migration 002 must be recorded exactly once').toBe(1);
    upgraded.close();

    const reopened = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    cleanups.push(() => reopened.close());
    expect(
      reopened.migrationVersions(),
      'reopening must not apply migration 002 a second time',
    ).toEqual(currentMigrationVersions);
    expect(reopened.getProject(project.id)).toEqual(project);
  });

  it('creates, lists, reads, and updates a profile through ControlPlaneServices', async () => {
    const { application } = harness();
    const project = await application.projectsCreate('Profile project');

    const created = await application.kocProfilesCreate({
      projectId: project.id,
      ...fields('Beauty channel'),
    });
    expect(created).toMatchObject({
      contractVersion: 1,
      projectId: project.id,
      profileName: 'Beauty channel',
      platform: 'TikTok',
      language: 'vi',
      aspectRatio: '9:16',
      revision: 1,
      channelTopics: ['skincare', 'haircare'],
    });

    expect(await application.kocProfilesList({ projectId: project.id })).toEqual([created]);
    expect(await application.kocProfilesGet(created.id)).toEqual(created);
    expect(await application.kocProfilesGet('koc_profile_missing')).toBeNull();
    expect(
      await application.kocProfilesUpdate({
        profileId: 'koc_profile_missing',
        expectedRevision: 1,
        ...fields('Nothing'),
      }),
    ).toBeNull();

    const updated = await application.kocProfilesUpdate({
      profileId: created.id,
      expectedRevision: created.revision,
      ...fields('Beauty channel', { tone: 'Playful' }),
    });
    expect(updated).toMatchObject({ id: created.id, tone: 'Playful', revision: 2 });
    expect(await application.kocProfilesGet(created.id)).toEqual(updated);
  });

  // AC 6: proven with the injectable clock, never a wall-clock sleep.
  it('increments revision by exactly one per update and advances updated_at', async () => {
    const clock = new FakeClock(new Date('2026-08-22T00:00:00.000Z'));
    const { application } = harness(clock);
    const project = await application.projectsCreate('Revision project');
    const created = await application.kocProfilesCreate({
      projectId: project.id,
      ...fields('Revisioned'),
    });
    expect(created.revision).toBe(1);
    expect(created.createdAt).toBe(created.updatedAt);

    let previous = created;
    for (const expectedRevision of [2, 3, 4]) {
      clock.advance(60_000);
      const next = await application.kocProfilesUpdate({
        profileId: created.id,
        expectedRevision: previous.revision,
        ...fields('Revisioned', { tone: `Tone ${String(expectedRevision)}` }),
      });
      expect(next?.revision).toBe(expectedRevision);
      expect(next?.revision).toBe(previous.revision + 1);
      expect(new Date(next?.updatedAt ?? 0).getTime()).toBeGreaterThan(
        new Date(previous.updatedAt).getTime(),
      );
      expect(next?.createdAt, 'created_at must never move').toBe(created.createdAt);
      previous = next!;
    }
  });

  // AC 7
  it('rejects a duplicate profile name inside a project and accepts it in another project', async () => {
    const { application } = harness();
    const first = await application.projectsCreate('First project');
    const second = await application.projectsCreate('Second project');
    await application.kocProfilesCreate({ projectId: first.id, ...fields('Shared name') });

    await expect(
      application.kocProfilesCreate({ projectId: first.id, ...fields('Shared name') }),
    ).rejects.toMatchObject({
      name: 'ApplicationError',
      code: KOC_PROFILE_NAME_CONFLICT,
      category: 'validation',
      retryable: false,
    });

    const other = await application.kocProfilesCreate({
      projectId: second.id,
      ...fields('Shared name'),
    });
    expect(other.profileName).toBe('Shared name');
    expect(other.projectId).toBe(second.id);
  });

  it('rejects renaming a profile onto a sibling name but allows keeping its own', async () => {
    const { application } = harness();
    const project = await application.projectsCreate('Rename project');
    const alpha = await application.kocProfilesCreate({
      projectId: project.id,
      ...fields('Alpha'),
    });
    await application.kocProfilesCreate({ projectId: project.id, ...fields('Beta') });

    await expect(
      application.kocProfilesUpdate({
        profileId: alpha.id,
        expectedRevision: alpha.revision,
        ...fields('Beta'),
      }),
    ).rejects.toMatchObject({ code: KOC_PROFILE_NAME_CONFLICT });

    // The refused rename left the revision alone, so the same precondition still holds.
    const kept = await application.kocProfilesUpdate({
      profileId: alpha.id,
      expectedRevision: alpha.revision,
      ...fields('Alpha', { tone: 'Unchanged name' }),
    });
    expect(kept).toMatchObject({ profileName: 'Alpha', revision: 2 });
  });

  it('rejects an unknown project and invalid input with typed errors', async () => {
    const { application } = harness();
    await expect(
      application.kocProfilesCreate({
        projectId: 'project_11111111111111111111111111111111',
        ...fields('Orphan'),
      }),
    ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND', category: 'not_found' });

    const project = await application.projectsCreate('Validation project');
    for (const bad of [
      { projectId: project.id, profileName: '' },
      { projectId: project.id, profileName: 'ok', unexpectedField: 1 },
      { projectId: project.id, profileName: 'a'.repeat(121) },
    ]) {
      await expect(application.kocProfilesCreate(bad)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        category: 'validation',
      });
    }
    await expect(application.kocProfilesList({ limit: 0 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('bounds the list and orders newest first', async () => {
    const clock = new FakeClock(new Date('2026-08-22T00:00:00.000Z'));
    const { application } = harness(clock);
    const project = await application.projectsCreate('List project');
    for (let index = 0; index < 5; index += 1) {
      clock.advance(1_000);
      await application.kocProfilesCreate({
        projectId: project.id,
        ...fields(`Profile ${String(index)}`),
      });
    }
    const limited = await application.kocProfilesList({ projectId: project.id, limit: 2 });
    expect(limited).toHaveLength(2);
    expect(limited[0]?.profileName).toBe('Profile 4');
    expect(limited[1]?.profileName).toBe('Profile 3');
    expect(await application.kocProfilesList({ projectId: project.id })).toHaveLength(5);
  });

  // CR-M02B01-005: every other list test advances the clock, so `created_at DESC` alone decided the
  // order and the `id DESC` tie-break was never exercised. Here the clock never moves.
  it('breaks a created_at tie deterministically by id descending', async () => {
    const clock = new FakeClock(new Date('2026-08-22T00:00:00.000Z'));
    const { application } = harness(clock);
    const project = await application.projectsCreate('Tie-break project');

    const first = await application.kocProfilesCreate({
      projectId: project.id,
      ...fields('Same tick A'),
    });
    const second = await application.kocProfilesCreate({
      projectId: project.id,
      ...fields('Same tick B'),
    });
    expect(second.createdAt, 'the clock must not have moved').toBe(first.createdAt);

    const listed = await application.kocProfilesList({ projectId: project.id });
    expect(listed).toHaveLength(2);
    expect(listed.map((profile) => profile.id)).toEqual(
      [first.id, second.id].sort((left, right) => (left < right ? 1 : -1)),
    );
  });

  // AC 11 and AC 12
  it('writes only allowlisted audit payloads and never profile free text', async () => {
    const { store, application } = harness();
    const project = await application.projectsCreate('Audit project');
    const secretish = 'do-not-persist-this-free-text';
    const created = await application.kocProfilesCreate({
      projectId: project.id,
      ...fields('Audited', { tone: secretish }),
    });
    await application.kocProfilesUpdate({
      profileId: created.id,
      expectedRevision: created.revision,
      ...fields('Audited', { tone: `${secretish} again` }),
    });
    await application.kocProfilesList({ projectId: project.id });
    await application.kocProfilesGet(created.id);

    expect(store.auditPayloads('koc_profiles_create')).toEqual([{ revision: 1 }]);
    expect(store.auditPayloads('koc_profiles_update')).toEqual([{ revision: 2 }]);
    expect(store.auditPayloads('koc_profiles_list')).toEqual([{}]);
    expect(store.auditPayloads('koc_profiles_get')).toEqual([{}]);

    for (const operation of [
      'koc_profiles_create',
      'koc_profiles_update',
      'koc_profiles_list',
      'koc_profiles_get',
    ]) {
      expect(JSON.stringify(store.auditPayloads(operation))).not.toContain(secretish);
      expect(JSON.stringify(store.auditPayloads(operation))).not.toMatch(
        /skincare|Warm and direct|Cures acne|[A-Z]:\\/u,
      );
    }
  });

  // AC 11 negative control: an unregistered field must be stripped without breaking the write.
  it('strips an unregistered audit field and still commits the durable row', () => {
    const { store } = harness();
    store.recordAudit('corr_strip', 'koc_profiles_create', 'koc_profile_x', {
      revision: 7,
      unregisteredField: 'must not survive',
      secretValue: 'must not survive',
    });
    const payloads = store.auditPayloads('koc_profiles_create');
    expect(payloads, 'the durable audit row must still commit').toHaveLength(1);
    expect(payloads[0]).toMatchObject({ revision: 7 });
    expect(payloads[0]).not.toHaveProperty('unregisteredField');
    expect(payloads[0]).not.toHaveProperty('secretValue');
    expect(payloads[0]?.strippedFieldCount).toBe(2);
  });
});
