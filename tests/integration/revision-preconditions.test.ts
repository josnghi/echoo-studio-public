import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import {
  KOC_PROFILE_REVISION_CONFLICT,
  KOC_REFERENCE_REVISION_CONFLICT,
  KOC_SCRIPT_REVISION_CONFLICT,
  updateKocProfileSchema,
  updateKocReferenceSchema,
  updateKocScriptSchema,
  type ApplicationPersistencePort,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { FakeClock } from '../helpers/runtime';

/**
 * M03A. `revision` existed on profiles, scripts, and references from their first migration, but
 * nothing ever compared it before writing. Two Studio tabs both read revision 5, one saved 6, the
 * other saved 7, and the first edit was gone with both writers told they had succeeded (KI-089,
 * KI-090).
 *
 * These tests pin the invariant on all three editable content types: an update must carry the
 * revision it was read at, the comparison is made by the durable write itself, and a refusal leaves
 * nothing behind that looks like a successful update.
 */
describe('optimistic revision preconditions on content updates', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function harness(clock?: FakeClock) {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-revision-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'), clock);
    cleanups.push(() => store.close());
    const referenceBytes = {
      putReferenceBytes: async (bytes: Uint8Array, mimeType: string, timestamp: string) => ({
        sha256: 'a'.repeat(64),
        sizeBytes: bytes.byteLength,
        mimeType,
        createdAt: timestamp,
      }),
    };
    return { store, application: new EchooApplication(store, referenceBytes) };
  }

  const profileFields = (overrides: Record<string, unknown> = {}) => ({
    profileName: 'Beauty channel',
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

  const scriptFields = (profileId: string, overrides: Record<string, unknown> = {}) => ({
    profileId,
    title: 'Launch script',
    brief: 'A brief',
    burnSubtitles: false,
    scenes: [scene(1), scene(2)],
    referenceIds: [],
    ...overrides,
  });

  const referenceFields = (profileId: string, overrides: Record<string, unknown> = {}) => ({
    profileId,
    label: 'Front of bottle',
    kind: 'product',
    notes: 'Original notes',
    orchestratorVisibility: 'private',
    ...overrides,
  });

  /** A one-pixel PNG header is enough: only digest, size, and MIME type are stored. */
  const pngBase64 = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');

  async function seeded(clock?: FakeClock) {
    const h = harness(clock);
    const project = await h.application.projectsCreate('Precondition project');
    const profile = await h.application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields(),
    });
    const reference = await h.application.kocReferencesCreate({
      projectId: project.id,
      profileId: profile.id,
      label: 'Front of bottle',
      mimeType: 'image/png',
      bytesBase64: pngBase64,
    });
    const script = await h.application.kocScriptsCreate({
      projectId: project.id,
      ...scriptFields(profile.id, { referenceIds: [reference.id] }),
    });
    return { ...h, project, profile, reference, script };
  }

  // ---------------------------------------------------------------- AC 1

  /**
   * AC 1. The precondition is mandatory. The schema names the offending path, and the application
   * turns that into the same `INVALID_INPUT` refusal every other malformed payload gets — so a
   * caller that never learned about the precondition is refused rather than silently defaulted back
   * into last-writer-wins.
   */
  it('refuses an update that omits expectedRevision, naming that exact path', async () => {
    const { application, profile, script, reference } = await seeded();

    const cases = [
      {
        label: 'profile',
        schema: updateKocProfileSchema,
        payload: { profileId: profile.id, ...profileFields() },
        call: () => application.kocProfilesUpdate({ profileId: profile.id, ...profileFields() }),
      },
      {
        label: 'script',
        schema: updateKocScriptSchema,
        payload: { scriptId: script.id, ...scriptFields(profile.id) },
        call: () =>
          application.kocScriptsUpdate({ scriptId: script.id, ...scriptFields(profile.id) }),
      },
      {
        label: 'reference',
        schema: updateKocReferenceSchema,
        payload: { referenceId: reference.id, ...referenceFields(profile.id) },
        call: () =>
          application.kocReferencesUpdate({
            referenceId: reference.id,
            ...referenceFields(profile.id),
          }),
      },
    ] as const;

    for (const { label, schema, payload, call } of cases) {
      const parsed = schema.safeParse(payload);
      expect(parsed.success, `${label}: a payload without expectedRevision must be rejected`).toBe(
        false,
      );
      if (parsed.success) throw new Error('unreachable');
      expect(
        parsed.error.issues.map((issue) => issue.path.join('.')),
        `${label}: the only failing path must be expectedRevision`,
      ).toEqual(['expectedRevision']);

      await expect(call(), `${label} through the application boundary`).rejects.toMatchObject({
        name: 'ApplicationError',
        code: 'INVALID_INPUT',
        category: 'validation',
      });
    }

    // Positive control: the identical payloads with the precondition attached all succeed, so the
    // three rejections above prove the rule rather than a broken schema or a broken route.
    expect(
      await application.kocProfilesUpdate({
        profileId: profile.id,
        expectedRevision: profile.revision,
        ...profileFields(),
      }),
    ).toMatchObject({ revision: 2 });
    expect(
      await application.kocScriptsUpdate({
        scriptId: script.id,
        expectedRevision: script.revision,
        ...scriptFields(profile.id),
      }),
    ).toMatchObject({ revision: 2 });
    expect(
      await application.kocReferencesUpdate({
        referenceId: reference.id,
        expectedRevision: reference.revision,
        ...referenceFields(profile.id),
      }),
    ).toMatchObject({ revision: 2 });
  });

  // ---------------------------------------------------------------- AC 2

  /**
   * AC 2. The original defect, reproduced for each of the three types: two tabs load the same
   * record at revision 5, tab A saves, tab B saves the draft it loaded before A's write existed.
   *
   * B must be refused with the code for its own entity, B's content must be absent from the stored
   * row, and the revision must still be the one A wrote. The positive control follows immediately:
   * B reloads, saves against the revision it now holds, and succeeds at 7 — so the refusal is the
   * precondition and not a generally broken update path.
   */
  it('refuses the second tab on a profile and keeps the first tab edit intact', async () => {
    const { application, profile } = await seeded();

    // Advance to revision 5, the state both tabs are about to read.
    let current = profile;
    for (let next = 2; next <= 5; next += 1) {
      current = (await application.kocProfilesUpdate({
        profileId: profile.id,
        expectedRevision: current.revision,
        ...profileFields({ tone: `Tone ${String(next)}` }),
      }))!;
    }
    expect(current.revision).toBe(5);

    const tabA = await application.kocProfilesGet(profile.id);
    const tabB = await application.kocProfilesGet(profile.id);
    expect(tabA?.revision).toBe(5);
    expect(tabB?.revision).toBe(5);

    const savedByA = await application.kocProfilesUpdate({
      profileId: profile.id,
      expectedRevision: tabA!.revision,
      ...profileFields({ tone: 'Tab A wrote this' }),
    });
    expect(savedByA?.revision).toBe(6);

    await expect(
      application.kocProfilesUpdate({
        profileId: profile.id,
        expectedRevision: tabB!.revision,
        ...profileFields({ tone: 'Tab B would have destroyed A' }),
      }),
    ).rejects.toMatchObject({
      name: 'ApplicationError',
      code: KOC_PROFILE_REVISION_CONFLICT,
      category: 'conflict',
      retryable: false,
    });

    const afterConflict = await application.kocProfilesGet(profile.id);
    expect(afterConflict?.tone, "tab B's content must not have been written").toBe(
      'Tab A wrote this',
    );
    expect(afterConflict?.revision, 'the refusal must not advance the revision').toBe(6);

    // Positive control: reload, then save against what the record actually is.
    const reloaded = await application.kocProfilesGet(profile.id);
    const savedByB = await application.kocProfilesUpdate({
      profileId: profile.id,
      expectedRevision: reloaded!.revision,
      ...profileFields({ tone: 'Tab B after reloading' }),
    });
    expect(savedByB).toMatchObject({ revision: 7, tone: 'Tab B after reloading' });
  });

  it('refuses the second tab on a script and keeps the first tab edit intact', async () => {
    const { application, profile, script } = await seeded();

    let current = script;
    for (let next = 2; next <= 5; next += 1) {
      current = (await application.kocScriptsUpdate({
        scriptId: script.id,
        expectedRevision: current.revision,
        ...scriptFields(profile.id, { brief: `Brief ${String(next)}` }),
      }))!;
    }
    expect(current.revision).toBe(5);

    const tabA = await application.kocScriptsGet(script.id);
    const tabB = await application.kocScriptsGet(script.id);
    expect(tabA?.revision).toBe(5);
    expect(tabB?.revision).toBe(5);

    const savedByA = await application.kocScriptsUpdate({
      scriptId: script.id,
      expectedRevision: tabA!.revision,
      ...scriptFields(profile.id, { brief: 'Tab A wrote this' }),
    });
    expect(savedByA?.revision).toBe(6);

    await expect(
      application.kocScriptsUpdate({
        scriptId: script.id,
        expectedRevision: tabB!.revision,
        ...scriptFields(profile.id, { brief: 'Tab B would have destroyed A' }),
      }),
    ).rejects.toMatchObject({
      name: 'ApplicationError',
      code: KOC_SCRIPT_REVISION_CONFLICT,
      category: 'conflict',
      retryable: false,
    });

    const afterConflict = await application.kocScriptsGet(script.id);
    expect(afterConflict?.brief).toBe('Tab A wrote this');
    expect(afterConflict?.revision).toBe(6);

    const reloaded = await application.kocScriptsGet(script.id);
    expect(
      await application.kocScriptsUpdate({
        scriptId: script.id,
        expectedRevision: reloaded!.revision,
        ...scriptFields(profile.id, { brief: 'Tab B after reloading' }),
      }),
    ).toMatchObject({ revision: 7, brief: 'Tab B after reloading' });
  });

  it('refuses the second tab on a reference and keeps the first tab edit intact', async () => {
    const { application, profile, reference } = await seeded();

    let current = reference;
    for (let next = 2; next <= 5; next += 1) {
      current = (await application.kocReferencesUpdate({
        referenceId: reference.id,
        expectedRevision: current.revision,
        ...referenceFields(profile.id, { notes: `Notes ${String(next)}` }),
      }))!;
    }
    expect(current.revision).toBe(5);

    const tabA = await application.kocReferencesGet(reference.id);
    const tabB = await application.kocReferencesGet(reference.id);
    expect(tabA?.revision).toBe(5);
    expect(tabB?.revision).toBe(5);

    const savedByA = await application.kocReferencesUpdate({
      referenceId: reference.id,
      expectedRevision: tabA!.revision,
      ...referenceFields(profile.id, { notes: 'Tab A wrote this' }),
    });
    expect(savedByA?.revision).toBe(6);

    await expect(
      application.kocReferencesUpdate({
        referenceId: reference.id,
        expectedRevision: tabB!.revision,
        ...referenceFields(profile.id, { notes: 'Tab B would have destroyed A' }),
      }),
    ).rejects.toMatchObject({
      name: 'ApplicationError',
      code: KOC_REFERENCE_REVISION_CONFLICT,
      category: 'conflict',
      retryable: false,
    });

    const afterConflict = await application.kocReferencesGet(reference.id);
    expect(afterConflict?.notes).toBe('Tab A wrote this');
    expect(afterConflict?.revision).toBe(6);

    const reloaded = await application.kocReferencesGet(reference.id);
    expect(
      await application.kocReferencesUpdate({
        referenceId: reference.id,
        expectedRevision: reloaded!.revision,
        ...referenceFields(profile.id, { notes: 'Tab B after reloading' }),
      }),
    ).toMatchObject({ revision: 7, notes: 'Tab B after reloading' });
  });

  // ---------------------------------------------------------------- AC 3

  /**
   * AC 3. The application layer is not the authority.
   *
   * The persistence port is wrapped so that a competing write lands **after** the application has
   * finished every check and has already called through — the exact window an application-layer
   * pre-check cannot close. The store's own transaction compares `expectedRevision` and refuses,
   * so the stale write never becomes a mutation.
   *
   * This is the same fault-injection shape the D-066 enqueue test uses, for the same reason: a
   * check that runs before the transaction opens can only be an early error, never the guarantee.
   */
  it('refuses a stale write inside the store even when every outer check has passed', async () => {
    const { store, application, profile, script, reference } = await seeded();

    for (const injected of [
      {
        label: 'profile',
        method: 'updateKocProfile' as const,
        code: KOC_PROFILE_REVISION_CONFLICT,
        // The competing write the racing tab lands in the window.
        race: () =>
          store.updateKocProfile(
            profile.id,
            profileFields({ tone: 'Landed inside the window' }),
            store.getKocProfile(profile.id)!.revision,
            'corr_race_profile',
          ),
        write: (target: EchooApplication, expectedRevision: number) =>
          target.kocProfilesUpdate({
            profileId: profile.id,
            expectedRevision,
            ...profileFields({ tone: 'Stale writer' }),
          }),
        read: () => store.getKocProfile(profile.id),
        changed: (row: Record<string, unknown>) => row.tone,
        winner: 'Landed inside the window',
      },
      {
        label: 'script',
        method: 'updateKocScript' as const,
        code: KOC_SCRIPT_REVISION_CONFLICT,
        race: () =>
          store.updateKocScript(
            script.id,
            scriptFields(profile.id, {
              brief: 'Landed inside the window',
              referenceIds: [reference.id],
            }),
            store.getKocScript(script.id)!.revision,
            'corr_race_script',
          ),
        write: (target: EchooApplication, expectedRevision: number) =>
          target.kocScriptsUpdate({
            scriptId: script.id,
            expectedRevision,
            ...scriptFields(profile.id, { brief: 'Stale writer', referenceIds: [reference.id] }),
          }),
        read: () => store.getKocScript(script.id),
        changed: (row: Record<string, unknown>) => row.brief,
        winner: 'Landed inside the window',
      },
      {
        label: 'reference',
        method: 'updateKocReference' as const,
        code: KOC_REFERENCE_REVISION_CONFLICT,
        race: () =>
          store.updateKocReference(
            reference.id,
            referenceFields(profile.id, { notes: 'Landed inside the window' }),
            store.getKocReference(reference.id)!.revision,
            'corr_race_reference',
          ),
        write: (target: EchooApplication, expectedRevision: number) =>
          target.kocReferencesUpdate({
            referenceId: reference.id,
            expectedRevision,
            ...referenceFields(profile.id, { notes: 'Stale writer' }),
          }),
        read: () => store.getKocReference(reference.id),
        changed: (row: Record<string, unknown>) => row.notes,
        winner: 'Landed inside the window',
      },
    ]) {
      const before = injected.read();
      const staleRevision = before!.revision;

      let raced = false;
      const racingStore = new Proxy<ApplicationPersistencePort>(store, {
        get(target, property, receiver) {
          if (property === injected.method) {
            return ((...args: unknown[]) => {
              if (!raced) {
                raced = true;
                // Every application-layer check has already passed for the stale caller. This is
                // the window that only an in-transaction comparison can close.
                injected.race();
              }
              return (
                Reflect.get(target, property, receiver) as (...inner: unknown[]) => unknown
              ).apply(target, args);
            }) as unknown;
          }
          const value = Reflect.get(target, property, receiver) as unknown;
          return typeof value === 'function'
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value;
        },
      });
      const racing = new EchooApplication(racingStore, {
        putReferenceBytes: async () => {
          throw new Error('not used');
        },
      });

      await expect(
        injected.write(racing, staleRevision),
        `${injected.label}: the store must refuse`,
      ).rejects.toMatchObject({
        name: 'ApplicationError',
        code: injected.code,
      });
      expect(raced, `${injected.label}: the competing write must actually have run`).toBe(true);

      const after = injected.read() as unknown as Record<string, unknown>;
      expect(
        injected.changed(after),
        `${injected.label}: the stale content must not have been written`,
      ).toBe(injected.winner);
      expect(
        after.revision,
        `${injected.label}: only the competing write may have advanced the revision`,
      ).toBe(staleRevision + 1);

      // Positive control on the unwrapped application: the same writer succeeds once it holds the
      // revision the row actually has, so the refusal above was the precondition and not the proxy.
      await expect(injected.write(application, staleRevision + 1)).resolves.toMatchObject({
        revision: staleRevision + 2,
      });
    }
  });

  // ---------------------------------------------------------------- AC 4

  /**
   * AC 4. A refused update must leave no trace that looks like a successful one. The durable
   * `koc_*_update` audit rows carry `revision`, and a conflict must not append one: an audit trail
   * that records writes which never happened is worse than no audit trail.
   */
  it('leaves no entity change, no revision bump, and no update audit row behind a conflict', async () => {
    const clock = new FakeClock(new Date('2026-08-24T00:00:00.000Z'));
    const { store, application, profile, script, reference } = await seeded(clock);

    // One legitimate update each, so the audit tables are non-empty and a spurious extra row would
    // be visible rather than hidden among zero rows.
    await application.kocProfilesUpdate({
      profileId: profile.id,
      expectedRevision: profile.revision,
      ...profileFields({ tone: 'Legitimate' }),
    });
    await application.kocScriptsUpdate({
      scriptId: script.id,
      expectedRevision: script.revision,
      ...scriptFields(profile.id, { brief: 'Legitimate', referenceIds: [reference.id] }),
    });
    await application.kocReferencesUpdate({
      referenceId: reference.id,
      expectedRevision: reference.revision,
      ...referenceFields(profile.id, { notes: 'Legitimate' }),
    });

    expect(store.auditPayloads('koc_profiles_update')).toEqual([{ revision: 2 }]);
    expect(store.auditPayloads('koc_scripts_update')).toEqual([{ revision: 2 }]);
    expect(store.auditPayloads('koc_references_update')).toEqual([{ revision: 2 }]);

    const profileBefore = await application.kocProfilesGet(profile.id);
    const scriptBefore = await application.kocScriptsGet(script.id);
    const referenceBefore = await application.kocReferencesGet(reference.id);

    clock.advance(60_000);

    // Three stale writes, one per type, all carrying the now-superseded revision 1.
    await expect(
      application.kocProfilesUpdate({
        profileId: profile.id,
        expectedRevision: 1,
        ...profileFields({ tone: 'Must not appear' }),
      }),
    ).rejects.toMatchObject({ code: KOC_PROFILE_REVISION_CONFLICT });
    await expect(
      application.kocScriptsUpdate({
        scriptId: script.id,
        expectedRevision: 1,
        ...scriptFields(profile.id, { brief: 'Must not appear', referenceIds: [reference.id] }),
      }),
    ).rejects.toMatchObject({ code: KOC_SCRIPT_REVISION_CONFLICT });
    await expect(
      application.kocReferencesUpdate({
        referenceId: reference.id,
        expectedRevision: 1,
        ...referenceFields(profile.id, { notes: 'Must not appear' }),
      }),
    ).rejects.toMatchObject({ code: KOC_REFERENCE_REVISION_CONFLICT });

    // Nothing moved: not a field, not `revision`, not even `updated_at`, though the clock did.
    expect(await application.kocProfilesGet(profile.id)).toEqual(profileBefore);
    expect(await application.kocScriptsGet(script.id)).toEqual(scriptBefore);
    expect(await application.kocReferencesGet(reference.id)).toEqual(referenceBefore);

    // And no audit row claims an update that never happened.
    expect(store.auditPayloads('koc_profiles_update')).toEqual([{ revision: 2 }]);
    expect(store.auditPayloads('koc_scripts_update')).toEqual([{ revision: 2 }]);
    expect(store.auditPayloads('koc_references_update')).toEqual([{ revision: 2 }]);
  });

  // ---------------------------------------------------------------- AC 5

  /**
   * AC 5. A conflict must not damage anything downstream. A preflight report is an immutable row
   * and a job binding is the provenance of an execution that already happened; a refused edit is
   * the one thing that must be least able to disturb either.
   */
  it('leaves an existing preflight report and job binding intact after a conflict', async () => {
    const { application, project, profile, reference, script } = await seeded();

    const report = await application.preflightRun(script.id);
    expect(report.verdict).toBe('ready');
    const job = await application.kocScriptsEnqueue(script.id);
    const binding = await application.kocScriptsJobBinding(job.id);
    expect(binding).toMatchObject({ jobId: job.id, scriptId: script.id, profileRevision: 1 });

    // Move both the profile and the reference forward once, so a second writer holding revision 1
    // is genuinely stale for each of them.
    await application.kocProfilesUpdate({
      profileId: profile.id,
      expectedRevision: profile.revision,
      ...profileFields({ tone: 'Moved on' }),
    });
    await application.kocReferencesUpdate({
      referenceId: reference.id,
      expectedRevision: reference.revision,
      ...referenceFields(profile.id, { notes: 'Moved on' }),
    });

    await expect(
      application.kocProfilesUpdate({
        profileId: profile.id,
        expectedRevision: 1,
        ...profileFields({ tone: 'Stale profile write' }),
      }),
    ).rejects.toMatchObject({ code: KOC_PROFILE_REVISION_CONFLICT });
    await expect(
      application.kocReferencesUpdate({
        referenceId: reference.id,
        expectedRevision: 1,
        ...referenceFields(profile.id, { notes: 'Stale reference write' }),
      }),
    ).rejects.toMatchObject({ code: KOC_REFERENCE_REVISION_CONFLICT });

    expect(await application.preflightList(script.id), 'the report list must be untouched').toEqual(
      [report],
    );
    expect(await application.kocScriptsJobBinding(job.id)).toEqual(binding);
    expect(await application.jobsList({ projectId: project.id })).toHaveLength(1);
  });
});
