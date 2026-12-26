import { readdirSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import {
  createKocReferenceSchema,
  updateKocReferenceSchema,
  KOC_REFERENCE_IN_USE,
  KOC_REFERENCE_LABEL_CONFLICT,
  KOC_REFERENCE_NOT_IN_PROFILE,
  KOC_REFERENCE_PROFILE_NOT_FOUND,
  KOC_REFERENCE_STORE_UNAVAILABLE,
  MAX_REFERENCE_BASE64_LENGTH,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { MCP_TOOL_SPECS } from '../../packages/mcp-contracts/src/index';
import { temporaryRuntime } from '../helpers/runtime';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

const repositoryRoot = path.resolve(__dirname, '..', '..');
const canonicalMigrations = path.join(repositoryRoot, 'packages', 'persistence', 'migrations');
const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

describe('KOC reference library', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-koc-reference-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  function harness() {
    const root = temporaryRoot();
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'));
    cleanups.push(() => store.close());
    const assets = new ManagedAssetStore(path.join(root, 'assets'));
    return { root, store, assets, application: new EchooApplication(store, assets) };
  }

  const profileFields = (profileName: string) => ({
    profileName,
    platform: 'TikTok',
    language: 'vi',
    aspectRatio: '9:16',
    speakingVoice: 'Warm',
    targetAudience: 'Women 20-30',
    channelTopics: ['skincare'],
    tone: 'Friendly',
    callToAction: 'Follow',
    brandRules: [],
    prohibitedClaims: [],
  });

  const referenceInput = (
    projectId: string,
    profileId: string,
    label: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    projectId,
    profileId,
    label,
    kind: 'product',
    notes: 'Front of the bottle',
    mimeType: 'image/png',
    bytesBase64: pngBytes.toString('base64'),
    ...overrides,
  });

  async function seeded() {
    const h = harness();
    const project = await h.application.projectsCreate('Reference project');
    const profile = await h.application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields('Beauty channel'),
    });
    return { ...h, project, profile };
  }

  // AC 1
  it('applies migration 005 and upgrades a 004 database in place exactly once', () => {
    const { store } = harness();
    expect(store.migrationVersions()).toEqual(currentMigrationVersions);

    const root = temporaryRoot();
    const databasePath = path.join(root, 'legacy.sqlite');
    const upTo004 = path.join(root, 'migrations-001-004');
    mkdirSync(upTo004);
    for (const name of [
      '001_initial.sql',
      '002_koc_channel_profiles.sql',
      '003_koc_scripts.sql',
      '004_job_script_bindings.sql',
    ]) {
      copyFileSync(path.join(canonicalMigrations, name), path.join(upTo004, name));
    }

    const legacy = new SqliteStore(databasePath, undefined, { migrationsDirectory: upTo004 });
    expect(legacy.migrationVersions()).toEqual([1, 2, 3, 4]);
    const project = legacy.createProject('Pre-existing project', 'corr_legacy');
    const profile = legacy.createKocProfile(
      project.id,
      profileFields('Kept profile'),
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
    expect(reopened.migrationVersions(), 'migration 005 must not reapply').toEqual(
      currentMigrationVersions,
    );
    expect(reopened.getKocProfile(profile.id)).toEqual(profile);
  });

  // AC 2
  it('creates, lists, reads, replaces, and deletes a reference', async () => {
    const { application, project, profile } = await seeded();
    const created = await application.kocReferencesCreate(
      referenceInput(project.id, profile.id, 'Bottle front'),
    );
    expect(created).toMatchObject({
      contractVersion: 1,
      projectId: project.id,
      profileId: profile.id,
      label: 'Bottle front',
      kind: 'product',
      mimeType: 'image/png',
      sizeBytes: pngBytes.byteLength,
      orchestratorVisibility: 'private',
      revision: 1,
    });
    expect(created.assetSha256).toMatch(/^[0-9a-f]{64}$/u);

    expect(await application.kocReferencesList({ profileId: profile.id })).toEqual([created]);
    expect(await application.kocReferencesGet(created.id)).toEqual(created);
    expect(await application.kocReferencesGet('koc_reference_missing')).toBeNull();

    const updated = await application.kocReferencesUpdate({
      referenceId: created.id,
      expectedRevision: created.revision,
      profileId: profile.id,
      label: 'Bottle front',
      kind: 'style',
      notes: 'Updated notes',
      orchestratorVisibility: 'private',
    });
    expect(updated).toMatchObject({ kind: 'style', notes: 'Updated notes', revision: 2 });
    expect(updated?.assetSha256, 'bytes are immutable once stored').toBe(created.assetSha256);

    expect(await application.kocReferencesDelete(created.id)).toBe(true);
    expect(await application.kocReferencesDelete(created.id)).toBe(false);
    expect(await application.kocReferencesGet(created.id)).toBeNull();
  });

  it('rejects a duplicate label in a profile and accepts it in another profile', async () => {
    const { application, project, profile } = await seeded();
    await application.kocReferencesCreate(referenceInput(project.id, profile.id, 'Shared label'));
    await expect(
      application.kocReferencesCreate(referenceInput(project.id, profile.id, 'Shared label')),
    ).rejects.toMatchObject({
      name: 'ApplicationError',
      code: KOC_REFERENCE_LABEL_CONFLICT,
      category: 'validation',
    });

    const second = await application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields('Second channel'),
    });
    const accepted = await application.kocReferencesCreate(
      referenceInput(project.id, second.id, 'Shared label'),
    );
    expect(accepted.profileId).toBe(second.id);
  });

  // AC 3
  it('reports a missing or cross-project profile with a dedicated code', async () => {
    const { application, project, profile } = await seeded();
    await expect(
      application.kocReferencesCreate(
        referenceInput(project.id, 'koc_profile_22222222222222222222222222222222', 'Orphan'),
      ),
    ).rejects.toMatchObject({ code: KOC_REFERENCE_PROFILE_NOT_FOUND, category: 'not_found' });

    const other = await application.projectsCreate('Other project');
    await expect(
      application.kocReferencesCreate(referenceInput(other.id, profile.id, 'Cross project')),
    ).rejects.toMatchObject({ code: KOC_REFERENCE_PROFILE_NOT_FOUND });
  });

  it('fails with a typed error when the runtime cannot store reference media', async () => {
    const root = temporaryRoot();
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'));
    cleanups.push(() => store.close());
    const application = new EchooApplication(store);
    const project = await application.projectsCreate('No asset store');
    const profile = await application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields('Profile'),
    });
    await expect(
      application.kocReferencesCreate(referenceInput(project.id, profile.id, 'Nowhere to put it')),
    ).rejects.toMatchObject({ code: KOC_REFERENCE_STORE_UNAVAILABLE, category: 'internal' });
  });

  // AC 4
  it('rejects a script whose referenceIds belong to another profile', async () => {
    const { application, project, profile } = await seeded();
    const other = await application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields('Other channel'),
    });
    const foreign = await application.kocReferencesCreate(
      referenceInput(project.id, other.id, 'Foreign reference'),
    );
    const script = await application.kocScriptsCreate({
      projectId: project.id,
      profileId: profile.id,
      title: 'Borrowed reference',
      brief: 'Brief',
      burnSubtitles: false,
      scenes: [{ order: 1, description: 'Only scene', durationSeconds: 5 }],
      referenceIds: [foreign.id],
    });

    await expect(application.kocScriptsBuildWorkflow(script.id)).rejects.toMatchObject({
      code: KOC_REFERENCE_NOT_IN_PROFILE,
      category: 'validation',
    });
    // Preflight passes: the reference still exists, it just belongs to another profile. The
    // compiler is what refuses, so the gate does not mask the more specific error.
    expect((await application.preflightRun(script.id)).verdict).toBe('ready');
    await expect(application.kocScriptsEnqueue(script.id)).rejects.toMatchObject({
      code: KOC_REFERENCE_NOT_IN_PROFILE,
    });
    expect(await application.jobsList({ projectId: project.id })).toHaveLength(0);
  });

  // AC 5
  it('records the reference list on the binding, in the same transaction as the job', async () => {
    const { application, project, profile } = await seeded();
    const first = await application.kocReferencesCreate(
      referenceInput(project.id, profile.id, 'Front'),
    );
    const second = await application.kocReferencesCreate(
      referenceInput(project.id, profile.id, 'Back'),
    );
    const script = await application.kocScriptsCreate({
      projectId: project.id,
      profileId: profile.id,
      title: 'With references',
      brief: 'Brief',
      burnSubtitles: false,
      scenes: [{ order: 1, description: 'Only scene', durationSeconds: 5 }],
      referenceIds: [first.id, second.id],
    });

    await application.preflightRun(script.id);
    const job = await application.kocScriptsEnqueue(script.id);
    const binding = await application.kocScriptsJobBinding(job.id);
    expect(binding?.referenceIds, 'order is preserved').toEqual([first.id, second.id]);

    // A reference a job used is part of that job's provenance, so deleting it is refused.
    await expect(application.kocReferencesDelete(second.id)).rejects.toMatchObject({
      name: 'ApplicationError',
      code: KOC_REFERENCE_IN_USE,
      category: 'validation',
    });
    expect((await application.kocScriptsJobBinding(job.id))?.referenceIds).toEqual([
      first.id,
      second.id,
    ]);

    // An unused reference is still deletable, so the refusal above proves the rule.
    const unused = await application.kocReferencesCreate(
      referenceInput(project.id, profile.id, 'Never used'),
    );
    expect(await application.kocReferencesDelete(unused.id)).toBe(true);
  });

  it('archives and restores a used reference without deleting its historical job binding', async () => {
    const { application, project, profile } = await seeded();
    const reference = await application.kocReferencesCreate(
      referenceInput(project.id, profile.id, 'Historical reference'),
    );
    const script = await application.kocScriptsCreate({
      projectId: project.id,
      profileId: profile.id,
      title: 'Historical binding',
      brief: 'Brief',
      burnSubtitles: false,
      scenes: [{ order: 1, description: 'Only scene', durationSeconds: 5 }],
      referenceIds: [reference.id],
    });
    await application.preflightRun(script.id);
    const job = await application.kocScriptsEnqueue(script.id);

    const archived = await application.kocReferencesArchive({
      referenceId: reference.id,
      expectedRevision: reference.revision,
      archived: true,
    });
    expect(archived).toMatchObject({ id: reference.id, revision: 2, archived: true });
    expect(await application.kocReferencesList({ profileId: profile.id })).toEqual([]);
    expect(
      await application.kocReferencesList({ profileId: profile.id, includeArchived: true }),
    ).toEqual([archived]);
    expect((await application.kocScriptsJobBinding(job.id))?.referenceIds).toEqual([reference.id]);
    await expect(application.kocReferencesDelete(reference.id)).rejects.toMatchObject({
      code: KOC_REFERENCE_IN_USE,
    });

    const restored = await application.kocReferencesArchive({
      referenceId: reference.id,
      expectedRevision: archived!.revision,
      archived: false,
    });
    expect(restored).toMatchObject({ id: reference.id, revision: 3, archived: false });
    expect(await application.kocReferencesList({ profileId: profile.id })).toEqual([restored]);
    expect((await application.kocScriptsJobBinding(job.id))?.referenceIds).toEqual([reference.id]);
  });

  // AC 6
  it('never exposes reference bytes, paths, or notes through MCP', () => {
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    const serialized = JSON.stringify(MCP_TOOL_SPECS);
    for (const forbidden of ['kocReference', 'koc_references', 'bytesBase64', 'assetSha256']) {
      expect(serialized, `${forbidden} must not appear in the MCP surface`).not.toContain(
        forbidden,
      );
    }
    expect(MCP_TOOL_SPECS.some((spec) => /reference/iu.test(spec.name))).toBe(false);
  });

  // AC 7
  it('writes only allowlisted audit payloads and never reference free text', async () => {
    const { application, project, profile, store } = await seeded();
    const marker = 'do-not-persist-these-notes';
    const created = await application.kocReferencesCreate(
      referenceInput(project.id, profile.id, 'Audited label', { notes: marker }),
    );
    await application.kocReferencesUpdate({
      referenceId: created.id,
      expectedRevision: created.revision,
      profileId: profile.id,
      label: 'Audited label',
      kind: 'face',
      notes: `${marker} again`,
      orchestratorVisibility: 'private',
    });
    await application.kocReferencesList({ profileId: profile.id });
    await application.kocReferencesGet(created.id);
    await application.kocReferencesDelete(created.id);

    expect(store.auditPayloads('koc_references_create')).toEqual([
      { revision: 1, sizeBytes: pngBytes.byteLength },
    ]);
    expect(store.auditPayloads('koc_references_update')).toEqual([{ revision: 2 }]);
    expect(store.auditPayloads('koc_references_list')).toEqual([{}]);
    expect(store.auditPayloads('koc_references_get')).toEqual([{}]);
    expect(store.auditPayloads('koc_references_delete')).toEqual([{}]);

    for (const operation of [
      'koc_references_create',
      'koc_references_update',
      'koc_references_list',
      'koc_references_get',
      'koc_references_delete',
    ]) {
      const serialized = JSON.stringify(store.auditPayloads(operation));
      expect(serialized).not.toContain(marker);
      expect(serialized).not.toMatch(/Audited label|[A-Z]:\\|assets/u);
    }
  });

  it('strips an unregistered reference audit field and still commits the row', () => {
    const { store } = harness();
    store.recordAudit('corr_strip', 'koc_references_create', 'koc_reference_x', {
      revision: 1,
      sizeBytes: 10,
      // A key containing "path" is stripped by the forbidden-key rule before the allowlist even
      // looks at it, so it must never be used to carry meaning.
      notesText: 'must not survive',
    });
    const payloads = store.auditPayloads('koc_references_create');
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ revision: 1, sizeBytes: 10 });
    expect(payloads[0]).not.toHaveProperty('notesText');
    expect(payloads[0]?.strippedFieldCount).toBe(1);
  });

  describe('schema negative controls', () => {
    const base = {
      projectId: 'project_11111111111111111111111111111111',
      profileId: 'koc_profile_11111111111111111111111111111111',
      label: 'Label',
      mimeType: 'image/png',
      bytesBase64: 'AAAA',
    };
    const rejected: Array<[string, Record<string, unknown>, string]> = [
      ['unknown field', { ...base, unexpectedField: 1 }, ''],
      ['missing label', { ...base, label: undefined }, 'label'],
      ['empty label', { ...base, label: '   ' }, 'label'],
      ['oversized label', { ...base, label: 'a'.repeat(121) }, 'label'],
      ['oversized notes', { ...base, notes: 'a'.repeat(1001) }, 'notes'],
      ['invalid kind', { ...base, kind: 'Face' }, 'kind'],
      ['unsupported media type', { ...base, mimeType: 'application/pdf' }, 'mimeType'],
      ['executable media type', { ...base, mimeType: 'text/html' }, 'mimeType'],
      ['empty bytes', { ...base, bytesBase64: '' }, 'bytesBase64'],
      [
        'oversized bytes',
        { ...base, bytesBase64: 'A'.repeat(MAX_REFERENCE_BASE64_LENGTH + 1) },
        'bytesBase64',
      ],
      [
        'invalid visibility',
        { ...base, orchestratorVisibility: 'public' },
        'orchestratorVisibility',
      ],
      ['invalid profile id', { ...base, profileId: 'Not An Id' }, 'profileId'],
    ];

    for (const [label, input, expectedPath] of rejected) {
      it(`rejects ${label} on the expected field`, () => {
        const result = createKocReferenceSchema.safeParse(input);
        expect(result.success, `${label} should not have been accepted`).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.error.issues.map((issue) => issue.path.join('.'))).toContain(expectedPath);
      });
    }

    it('accepts a well formed reference, so the rejections above prove the rules', () => {
      expect(createKocReferenceSchema.safeParse(base).success).toBe(true);
    });

    it('defaults visibility to private and requires every field on update', () => {
      const parsed = createKocReferenceSchema.parse(base);
      expect(parsed.orchestratorVisibility).toBe('private');
      expect(parsed.kind).toBe('product');

      const partial = updateKocReferenceSchema.safeParse({
        referenceId: 'koc_reference_11111111111111111111111111111111',
        label: 'Only the label',
      });
      expect(partial.success).toBe(false);
      if (partial.success) throw new Error('unreachable');
      expect(
        partial.error.issues.map((issue) => issue.path.join('.')).sort(),
        'every field the update omitted must be named',
      ).toEqual(['expectedRevision', 'kind', 'notes', 'orchestratorVisibility', 'profileId']);
    });

    /**
     * M03A. A reference revision is part of the preflight reference fingerprint (D-061), so this
     * update is a snapshot input. The precondition is mandatory here for the same reason it is on
     * a profile and a script: omitting it must be refused, not defaulted.
     */
    it('rejects an otherwise complete reference update that omits expectedRevision', () => {
      const result = updateKocReferenceSchema.safeParse({
        referenceId: 'koc_reference_11111111111111111111111111111111',
        profileId: 'koc_profile_11111111111111111111111111111111',
        label: 'Complete',
        kind: 'product',
        notes: '',
        orchestratorVisibility: 'private',
      });
      expect(result.success, 'an update without expectedRevision must not be accepted').toBe(false);
      if (result.success) throw new Error('unreachable');
      expect(result.error.issues.map((issue) => issue.path.join('.'))).toEqual([
        'expectedRevision',
      ]);

      expect(
        updateKocReferenceSchema.safeParse({
          referenceId: 'koc_reference_11111111111111111111111111111111',
          expectedRevision: 1,
          profileId: 'koc_profile_11111111111111111111111111111111',
          label: 'Complete',
          kind: 'product',
          notes: '',
          orchestratorVisibility: 'private',
        }).success,
        'the same payload with the precondition must be accepted, or the rejection proves nothing',
      ).toBe(true);
    });
  });

  /**
   * `EchooApplication` takes its reference-bytes store as an **optional** constructor argument, so
   * a composition that simply forgot to pass it would still typecheck, still start, and only fail
   * the first time a user tried to upload a reference. This exercises the real production
   * composition — `createRuntime`, the same call `startStudio` makes — rather than a test fixture,
   * and proves the port is actually connected.
   */
  it('wires the reference byte store into the production runtime composition', async () => {
    const holder = temporaryRuntime();
    cleanups.push(() => {
      void holder.cleanup();
    });
    const application = holder.runtime.application;
    const project = await application.projectsCreate('Wiring project');
    const profile = await application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields('Wiring profile'),
    });

    const created = await application.kocReferencesCreate(
      referenceInput(project.id, profile.id, 'Wired reference'),
    );
    expect(created.assetSha256, 'the bytes were hashed by a real store').toMatch(/^[a-f0-9]{64}$/u);
    expect(created.sizeBytes).toBeGreaterThan(0);

    // Negative control: the same call against a composition built without the port fails with the
    // typed error instead of silently dropping the bytes, so the assertion above is about wiring
    // rather than about a call that always succeeds.
    const unwired = new EchooApplication(holder.runtime.store);
    await expect(
      unwired.kocReferencesCreate(referenceInput(project.id, profile.id, 'Unwired reference')),
    ).rejects.toMatchObject({ code: KOC_REFERENCE_STORE_UNAVAILABLE, category: 'internal' });
  });
});
