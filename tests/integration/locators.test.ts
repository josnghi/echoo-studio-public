import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import {
  buildPageFingerprint,
  buildStructuralFingerprint,
  decideRung,
  LOCATOR_AMBIGUOUS,
  LOCATOR_BELOW_THRESHOLD,
  LOCATOR_MAX_CANDIDATES,
  LOCATOR_NO_CANDIDATES,
  LOCATOR_PROMOTION_UNVERIFIED,
  PersistenceConflictError,
  type CandidateObservation,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import {
  resolveTarget,
  type DomProbe,
  type LocatorPlan,
} from '../../apps/browser-worker/src/resolution';
import { seedLegacyJob } from '../helpers/legacy-jobs';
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

const PROVIDER = 'echoo.fixture';
const SURFACE = 'compose';
const TARGET = 'compose.submit';

/** What the registry says the submit control is, and what every candidate is scored against. */
const expectedSubmit = {
  role: 'button',
  accessibleName: 'Submit',
  stableAttributes: { 'data-echoo-action': 'submit', type: 'submit' },
  nearbyLabels: ['Prompt'],
  ancestorSignature: ['html', 'body', 'form'],
  interactionType: 'click',
};

/**
 * Candidate observations mirroring each fixture variant on disk.
 *
 * Each one is what a probe reports for that page: `original` still carries the `data-echoo-*` hooks,
 * `redesigned` lost them but kept the accessible name, `reworded` lost both and kept only its
 * structure, and `ambiguous` offers three controls nothing distinguishes. Keeping them here lets
 * every rung be decided without launching a browser — the ladder is a pure function, and the
 * end-to-end proof that the real pages produce these shapes lives in the Playwright suite.
 */
const observations = {
  original: (): CandidateObservation[] => [{ elementKey: 'compose.submit', ...expectedSubmit }],
  redesigned: (): CandidateObservation[] => [
    {
      elementKey: 'compose.submit',
      role: 'button',
      accessibleName: 'Submit',
      stableAttributes: { type: 'submit', 'aria-label': 'Submit' },
      nearbyLabels: ['Prompt'],
      ancestorSignature: ['html', 'body', 'form'],
      interactionType: 'click',
    },
  ],
  reworded: (): CandidateObservation[] => [
    {
      elementKey: 'compose.submit',
      role: 'button',
      accessibleName: 'Start generating',
      stableAttributes: { type: 'submit' },
      nearbyLabels: ['Prompt'],
      ancestorSignature: ['html', 'body', 'form'],
      interactionType: 'click',
    },
  ],
  ambiguous: (): CandidateObservation[] =>
    ['compose.submit.a', 'compose.submit.b', 'compose.submit.c'].map((elementKey) => ({
      elementKey,
      role: 'button',
      accessibleName: 'Submit',
      stableAttributes: { type: 'submit' },
      nearbyLabels: ['Prompt'],
      ancestorSignature: ['html', 'body', 'form'],
      interactionType: 'click',
    })),
  unresolvable: (): CandidateObservation[] => [],
};

/** The structural fingerprint the registry holds for the submit control. */
const submitStructuralFingerprint = buildStructuralFingerprint({
  provider: PROVIDER,
  surface: SURFACE,
  role: 'button',
  stableAttributes: { type: 'submit' },
  nearbyLabels: ['Prompt'],
  ancestorSignature: ['html', 'body', 'form'],
  interactionType: 'click',
});

/**
 * M03E. The locator registry, the semantic locator, and the page fingerprint
 * (SYSTEM_ARCHITECTURE §23.1 and §23.2).
 *
 * M03D's worker knew one way to find an element and died silently when the provider changed. What
 * these tests pin is the ladder that replaces it, and above all the two things that make it safe
 * rather than merely adaptive: it refuses rather than guessing, and a new locator cannot become the
 * trusted one without evidence gathered by observing fixtures.
 */
describe('locator registry and bounded resolution ladder', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-locators-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  function harness(clock: FakeClock) {
    const root = temporaryRoot();
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'), clock);
    cleanups.push(() => store.close());
    return { root, store, application: new EchooApplication(store) };
  }

  /** Records the three rungs of one candidate version. Promotion is a separate, verified step. */
  function recordVersion(store: SqliteStore, version: number): void {
    store.recordLocatorCandidate({
      provider: PROVIDER,
      surface: SURFACE,
      targetKey: TARGET,
      rung: 'exact',
      value: '[data-echoo-action="submit"]',
      fingerprint: 'fp-exact',
      version,
    });
    store.recordLocatorCandidate({
      provider: PROVIDER,
      surface: SURFACE,
      targetKey: TARGET,
      rung: 'semantic',
      value: JSON.stringify({ role: 'button', name: 'Submit' }),
      fingerprint: 'fp-semantic',
      version,
    });
    store.recordLocatorCandidate({
      provider: PROVIDER,
      surface: SURFACE,
      targetKey: TARGET,
      rung: 'fingerprint',
      value: submitStructuralFingerprint,
      fingerprint: submitStructuralFingerprint,
      version,
    });
  }

  function passBothControls(store: SqliteStore, version: number): void {
    store.recordLocatorRegression({
      provider: PROVIDER,
      surface: SURFACE,
      targetKey: TARGET,
      candidateVersion: version,
      fixtureKey: 'original',
      controlKind: 'positive',
      intendedElementKey: TARGET,
      selectedElementKey: TARGET,
    });
    store.recordLocatorRegression({
      provider: PROVIDER,
      surface: SURFACE,
      targetKey: TARGET,
      candidateVersion: version,
      fixtureKey: 'ambiguous',
      controlKind: 'negative',
      intendedElementKey: TARGET,
      selectedElementKey: null,
    });
  }

  function promotedStore(clock: FakeClock) {
    const h = harness(clock);
    recordVersion(h.store, 1);
    passBothControls(h.store, 1);
    h.store.promoteLocator({
      provider: PROVIDER,
      surface: SURFACE,
      targetKey: TARGET,
      version: 1,
      correlationId: 'corr_promote',
    });
    return h;
  }

  /**
   * A probe that reports what one fixture variant contains, and counts which rungs were asked.
   *
   * The counter is what makes "the ladder stopped early" an assertion rather than a hope: a ladder
   * that always ran every rung would be gathering opinions to compare, which is the guessing §23.2
   * forbids.
   */
  function probeFor(
    variant: keyof typeof observations,
    options: { reverse?: boolean } = {},
  ): DomProbe & { exactCalls: number; descriptorCalls: string[] } {
    const forVariant = (): CandidateObservation[] => {
      const found = observations[variant]();
      return options.reverse ? [...found].reverse() : found;
    };
    return {
      exactCalls: 0,
      descriptorCalls: [] as string[],
      async probeExact(selector) {
        this.exactCalls += 1;
        // The exact rung only matches while the `data-echoo-*` hooks are present.
        return selector.includes('data-echoo-action') && variant === 'original' ? forVariant() : [];
      },
      async probeDescriptor(rung) {
        this.descriptorCalls.push(rung);
        return forVariant();
      },
    };
  }

  function planFor(store: SqliteStore): LocatorPlan {
    const registryPlan = store.locatorPlanFor(PROVIDER, SURFACE, TARGET);
    expect(registryPlan, 'a promoted locator must exist').not.toBeNull();
    return {
      provider: PROVIDER,
      surface: SURFACE,
      targetKey: TARGET,
      version: registryPlan!.version,
      rungs: registryPlan!.rungs,
      expected: expectedSubmit,
    };
  }

  // ---------------------------------------------------------------- AC 1

  it('applies migration 011 in place exactly once and preserves existing rows', async () => {
    const clock = new FakeClock();
    const { store } = harness(clock);
    expect(store.migrationVersions()).toEqual(currentMigrationVersions);

    const root = temporaryRoot();
    const databasePath = path.join(root, 'legacy.sqlite');
    const upTo010 = path.join(root, 'migrations-001-010');
    mkdirSync(upTo010);
    for (const name of readdirSync(canonicalMigrations).filter(
      (file) => Number(file.slice(0, 3)) <= 10,
    )) {
      copyFileSync(path.join(canonicalMigrations, name), path.join(upTo010, name));
    }

    const legacy = new SqliteStore(databasePath, clock, { migrationsDirectory: upTo010 });
    expect(legacy.migrationVersions()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const legacyApplication = new EchooApplication(legacy);
    const project = await legacyApplication.projectsCreate('Pre-existing project');
    legacy.close();
    // Written in the shape the pre-`014` build produced, with no execution provenance at all.
    // Calling today's `enqueue` against an old schema would not be a simulation of an old build;
    // it would be the new build failing, which proves nothing about the upgrade.
    const job = seedLegacyJob(databasePath, { projectId: project.id });

    const upgraded = new SqliteStore(databasePath, clock, {
      migrationsDirectory: canonicalMigrations,
    });
    expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
    expect(upgraded.migrationVersions().filter((version) => version === 11)).toHaveLength(1);
    expect(upgraded.getProject(project.id)?.name).toBe('Pre-existing project');
    expect(upgraded.getJob(job.jobId)?.state, 'rows written before the upgrade must survive').toBe(
      'queued',
    );
    expect(upgraded.locatorRegistryForTesting(PROVIDER, SURFACE, TARGET)).toEqual([]);
    upgraded.close();

    const reopened = new SqliteStore(databasePath, clock, {
      migrationsDirectory: canonicalMigrations,
    });
    cleanups.push(() => reopened.close());
    expect(reopened.migrationVersions(), 'migration 011 must not reapply').toEqual(
      currentMigrationVersions,
    );
    expect(reopened.getProject(project.id)?.name).toBe('Pre-existing project');
  });

  // ---------------------------------------------------------------- AC 2

  /**
   * Rung 1 resolves and nothing below it is consulted. Stopping early is the design, not an
   * optimisation: a ladder that always ran every rung would be comparing weaker evidence against
   * stronger, and comparing them means choosing between them.
   */
  it('resolves on the exact rung and never tries a lower one', async () => {
    const clock = new FakeClock();
    const { store } = promotedStore(clock);
    const probe = probeFor('original');

    const evidence = await resolveTarget(planFor(store), probe, LOCATOR_MAX_CANDIDATES);

    expect(evidence.resolved).toBe(true);
    expect(evidence.resolved && evidence.rung).toBe('exact');
    expect(evidence.resolved && evidence.elementKey).toBe('compose.submit');
    expect(evidence.resolved && evidence.usedFallback).toBe(false);
    expect(probe.exactCalls).toBe(1);
    expect(probe.descriptorCalls, 'no rung below the first may be consulted').toEqual([]);
  });

  // ---------------------------------------------------------------- AC 3

  it('recovers on the semantic rung when the exact hooks are gone', async () => {
    const clock = new FakeClock();
    const { store } = promotedStore(clock);
    const probe = probeFor('redesigned');

    const evidence = await resolveTarget(planFor(store), probe, LOCATOR_MAX_CANDIDATES);

    expect(evidence.resolved).toBe(true);
    expect(evidence.resolved && evidence.rung).toBe('semantic');
    // The element, not merely an element: naming it is the difference between recovering and
    // finding something.
    expect(evidence.resolved && evidence.elementKey).toBe('compose.submit');
    expect(evidence.resolved && evidence.usedFallback).toBe(true);
    expect(probe.descriptorCalls, 'the fingerprint rung was never needed').toEqual(['semantic']);
  });

  // ---------------------------------------------------------------- AC 4

  it('recovers on the fingerprint rung when the name changed too', async () => {
    const clock = new FakeClock();
    const { store } = promotedStore(clock);
    const probe = probeFor('reworded');

    // The semantic rung genuinely cannot save this one: the name it leans on is gone.
    expect(decideRung(expectedSubmit, observations.reworded()).resolved).toBe(false);

    const evidence = await resolveTarget(planFor(store), probe, LOCATOR_MAX_CANDIDATES);

    expect(evidence.resolved).toBe(true);
    expect(evidence.resolved && evidence.rung).toBe('fingerprint');
    expect(evidence.resolved && evidence.elementKey).toBe('compose.submit');
    expect(probe.descriptorCalls).toEqual(['semantic', 'fingerprint']);
  });

  // ---------------------------------------------------------------- AC 5

  /**
   * **The most important criterion.** Nothing on the page is touched when no rung is confident.
   *
   * The refusal is returned rather than thrown, and the caller does nothing with it: there is no
   * element key to act on, which is the structural half of the guarantee. The behavioural half —
   * that the fixture receives no submission — is asserted in the browser-worker suite and in the
   * Playwright suite against the real page.
   */
  it('stops without interacting when no rung reaches the threshold', async () => {
    const clock = new FakeClock();
    const { store } = promotedStore(clock);
    const probe = probeFor('unresolvable');

    const evidence = await resolveTarget(planFor(store), probe, LOCATOR_MAX_CANDIDATES);

    expect(evidence.resolved).toBe(false);
    expect(!evidence.resolved && evidence.reason).toBe(LOCATOR_NO_CANDIDATES);
    expect(evidence).not.toHaveProperty('elementKey');
    // Every rung was tried, and every one refused. Bounded, and then it stops.
    expect(probe.descriptorCalls).toEqual(['semantic', 'fingerprint']);
  });

  it('stops when candidates exist but none is confident enough', async () => {
    const clock = new FakeClock();
    const { store } = promotedStore(clock);
    const distant: CandidateObservation[] = [
      {
        elementKey: 'nav.help',
        role: 'link',
        accessibleName: 'Help',
        stableAttributes: {},
        nearbyLabels: [],
        ancestorSignature: ['html', 'body', 'nav'],
        interactionType: 'click',
      },
    ];
    const probe: DomProbe = {
      probeExact: async () => [],
      probeDescriptor: async () => distant,
    };

    const evidence = await resolveTarget(planFor(store), probe, LOCATOR_MAX_CANDIDATES);
    expect(evidence.resolved).toBe(false);
    expect(!evidence.resolved && evidence.reason).toBe(LOCATOR_BELOW_THRESHOLD);
    expect(decideRung(expectedSubmit, distant)).toMatchObject({
      resolved: false,
      reason: LOCATOR_BELOW_THRESHOLD,
    });
  });

  // ---------------------------------------------------------------- AC 6

  it('refuses several indistinguishable candidates instead of taking the first', async () => {
    const clock = new FakeClock();
    const { store } = promotedStore(clock);

    const evidence = await resolveTarget(
      planFor(store),
      probeFor('ambiguous'),
      LOCATOR_MAX_CANDIDATES,
    );

    expect(evidence.resolved).toBe(false);
    expect(!evidence.resolved && evidence.reason).toBe(LOCATOR_AMBIGUOUS);
  });

  /**
   * Document order is not evidence. Reversing what the probe reports must change nothing, because
   * a tie broken by position is a decision made by the page's author about which button charges the
   * user — which is not a decision anyone made.
   */
  it('reaches the same refusal whichever order the candidates arrive in', async () => {
    const clock = new FakeClock();
    const { store } = promotedStore(clock);

    const forward = await resolveTarget(
      planFor(store),
      probeFor('ambiguous'),
      LOCATOR_MAX_CANDIDATES,
    );
    const reversed = await resolveTarget(
      planFor(store),
      probeFor('ambiguous', { reverse: true }),
      LOCATOR_MAX_CANDIDATES,
    );
    expect(forward).toEqual(reversed);

    // And the same holds one level down, at the pure decision itself.
    const candidates = observations.ambiguous();
    expect(decideRung(expectedSubmit, candidates)).toEqual(
      decideRung(expectedSubmit, [...candidates].reverse()),
    );
  });

  it('refuses a near-tie that is not an exact tie', async () => {
    // Two candidates both above the threshold, separated by less than the margin. Picking the
    // higher one would make the decision turn on a hair.
    const near: CandidateObservation[] = [
      { elementKey: 'compose.submit', ...expectedSubmit },
      {
        elementKey: 'compose.submit.secondary',
        ...expectedSubmit,
        ancestorSignature: ['html', 'body', 'section', 'form'],
      },
    ];
    const outcome = decideRung(expectedSubmit, near);
    expect(outcome.resolved).toBe(false);
    expect(!outcome.resolved && outcome.reason).toBe(LOCATOR_AMBIGUOUS);

    // Positive control: widen the gap and the same pair resolves, so the refusal above is the
    // margin firing rather than the scorer being unable to separate anything.
    const separated: CandidateObservation[] = [
      { elementKey: 'compose.submit', ...expectedSubmit },
      {
        elementKey: 'nav.help',
        role: 'link',
        accessibleName: 'Help',
        stableAttributes: {},
        nearbyLabels: [],
        ancestorSignature: ['html', 'body', 'nav'],
        interactionType: 'click',
      },
    ];
    expect(decideRung(expectedSubmit, separated)).toMatchObject({
      resolved: true,
      elementKey: 'compose.submit',
    });
  });

  // ---------------------------------------------------------------- AC 7

  it('records a durable row for every step down the ladder', async () => {
    const clock = new FakeClock();
    const { store } = promotedStore(clock);
    store.recordLocatorResolutionEvent({
      jobId: null,
      provider: PROVIDER,
      surface: SURFACE,
      targetKey: TARGET,
      rung: 'semantic',
      eventKind: 'fallback_used',
      confidence: 0.95,
      locatorVersion: 1,
    });
    expect(store.locatorResolutionEventsForTesting(TARGET)).toEqual([
      {
        rung: 'semantic',
        eventKind: 'fallback_used',
        reason: '',
        confidence: 0.95,
        locatorVersion: 1,
      },
    ]);
  });

  // ---------------------------------------------------------------- AC 8

  it('refuses promotion without both controls, and accepts it with them', () => {
    const clock = new FakeClock();
    const { store } = harness(clock);
    recordVersion(store, 1);

    const promote = (version: number) =>
      store.promoteLocator({
        provider: PROVIDER,
        surface: SURFACE,
        targetKey: TARGET,
        version,
        correlationId: 'corr_promote',
      });

    // No evidence at all.
    expect(() => promote(1)).toThrow(PersistenceConflictError);
    try {
      promote(1);
    } catch (error) {
      expect((error as PersistenceConflictError).code).toBe(LOCATOR_PROMOTION_UNVERIFIED);
    }

    // A positive control alone is not enough, and that is the point: a locator loose enough to
    // match anything passes every positive control ever written.
    store.recordLocatorRegression({
      provider: PROVIDER,
      surface: SURFACE,
      targetKey: TARGET,
      candidateVersion: 1,
      fixtureKey: 'original',
      controlKind: 'positive',
      intendedElementKey: TARGET,
      selectedElementKey: TARGET,
    });
    try {
      promote(1);
      throw new Error('a positive control alone must not be enough');
    } catch (error) {
      expect((error as PersistenceConflictError).code).toBe(LOCATOR_PROMOTION_UNVERIFIED);
    }
    expect(
      store.locatorRegistryForTesting(PROVIDER, SURFACE, TARGET).some((row) => row.isLastKnownGood),
      'a refused promotion must leave nothing trusted',
    ).toBe(false);

    // A negative control that *failed* is not evidence either: the verdict comes from what was
    // observed, not from the fact that a run happened.
    store.recordLocatorRegression({
      provider: PROVIDER,
      surface: SURFACE,
      targetKey: TARGET,
      candidateVersion: 1,
      fixtureKey: 'ambiguous',
      controlKind: 'negative',
      intendedElementKey: TARGET,
      selectedElementKey: 'compose.submit.b',
    });
    try {
      promote(1);
      throw new Error('a failed negative control must not be enough');
    } catch (error) {
      expect((error as PersistenceConflictError).code).toBe(LOCATOR_PROMOTION_UNVERIFIED);
    }

    // Positive control for the rule: both controls passing, and promotion succeeds.
    store.recordLocatorRegression({
      provider: PROVIDER,
      surface: SURFACE,
      targetKey: TARGET,
      candidateVersion: 1,
      fixtureKey: 'ambiguous',
      controlKind: 'negative',
      intendedElementKey: TARGET,
      selectedElementKey: null,
    });
    promote(1);
    expect(store.locatorPlanFor(PROVIDER, SURFACE, TARGET)?.version).toBe(1);
  });

  it('binds evidence to the version it was gathered for', () => {
    const clock = new FakeClock();
    const { store } = harness(clock);
    recordVersion(store, 1);
    recordVersion(store, 2);
    passBothControls(store, 1);

    // Version 1 is verified. Version 2 is not, and version 1's evidence does not carry it.
    store.promoteLocator({
      provider: PROVIDER,
      surface: SURFACE,
      targetKey: TARGET,
      version: 1,
      correlationId: 'corr_v1',
    });
    expect(() =>
      store.promoteLocator({
        provider: PROVIDER,
        surface: SURFACE,
        targetKey: TARGET,
        version: 2,
        correlationId: 'corr_v2',
      }),
    ).toThrow(PersistenceConflictError);
    expect(store.locatorPlanFor(PROVIDER, SURFACE, TARGET)?.version).toBe(1);
  });

  it('replaces last-known-good atomically and never leaves two', () => {
    const clock = new FakeClock();
    const { store } = promotedStore(clock);
    recordVersion(store, 2);
    passBothControls(store, 2);
    store.promoteLocator({
      provider: PROVIDER,
      surface: SURFACE,
      targetKey: TARGET,
      version: 2,
      correlationId: 'corr_v2',
    });

    const trusted = store
      .locatorRegistryForTesting(PROVIDER, SURFACE, TARGET)
      .filter((row) => row.isLastKnownGood);
    expect(trusted, 'exactly one row may be trusted at a time').toHaveLength(1);
    expect(trusted[0]?.version).toBe(2);
    expect(store.locatorPlanFor(PROVIDER, SURFACE, TARGET)?.version).toBe(2);
  });

  /**
   * The registry offers only what has been verified. A candidate awaiting promotion is visible to a
   * regression run and to nothing else, which is what stops an unverified locator from ever being
   * reachable by ordinary execution — including by a future repair process that can write
   * candidates freely (§23.3).
   */
  it('never offers an unpromoted candidate to execution', () => {
    const clock = new FakeClock();
    const { store } = promotedStore(clock);
    recordVersion(store, 2);
    expect(store.locatorPlanFor(PROVIDER, SURFACE, TARGET)?.version).toBe(1);
  });

  // ---------------------------------------------------------------- AC 9

  it('builds a deterministic fingerprint that changes when any field changes', () => {
    const base = {
      provider: PROVIDER,
      surface: SURFACE,
      role: 'button',
      accessibleName: 'Submit',
      stableAttributes: { type: 'submit' },
      nearbyLabels: ['Prompt', 'Reference'],
      ancestorSignature: ['html', 'body', 'form'],
      interactionType: 'click',
      locatorVersion: 1,
    };
    expect(buildPageFingerprint(base)).toBe(buildPageFingerprint(base));

    // Canonicalization: cosmetic differences must not move it.
    expect(
      buildPageFingerprint({
        ...base,
        accessibleName: '  SUBMIT\n',
        nearbyLabels: ['Reference', 'Prompt'],
      }),
      'whitespace, case, and label order are not differences',
    ).toBe(buildPageFingerprint(base));

    // Dynamic DOM noise and resource identities are ignored, so a redeploy that regenerates ids or
    // a fixture on a different ephemeral port produces the same fingerprint.
    expect(
      buildPageFingerprint({
        ...base,
        stableAttributes: {
          type: 'submit',
          id: 'ember-4821',
          class: 'btn btn--primary',
          href: 'http://127.0.0.1:53119/submit',
          'data-reactid': '.0.1.3',
        },
      }),
    ).toBe(buildPageFingerprint(base));

    // Every field that is part of the identity moves it.
    for (const changed of [
      { ...base, role: 'link' },
      { ...base, accessibleName: 'Start generating' },
      { ...base, stableAttributes: { type: 'button' } },
      { ...base, nearbyLabels: ['Prompt'] },
      { ...base, ancestorSignature: ['html', 'body', 'section', 'form'] },
      { ...base, interactionType: 'fill' },
      { ...base, requiredPresentAttributes: ['aria-disabled'] },
      { ...base, locatorVersion: 2 },
      { ...base, surface: 'result' },
    ]) {
      expect(buildPageFingerprint(changed), JSON.stringify(changed)).not.toBe(
        buildPageFingerprint(base),
      );
    }
  });

  it('keeps session content and raw paths out of the fingerprint', () => {
    const fingerprint = buildPageFingerprint({
      provider: PROVIDER,
      surface: SURFACE,
      role: 'button',
      accessibleName: 'Submit',
      stableAttributes: {
        type: 'submit',
        // Everything below is outside the allowlist and must not survive.
        'data-session-token': 'sess_9f3ca11e',
        href: 'C:/Users/someone/Downloads/result.mp4',
        src: 'http://127.0.0.1:53119/pixel',
      },
      nearbyLabels: ['Prompt'],
      ancestorSignature: ['html', 'body', 'form'],
      interactionType: 'click',
      locatorVersion: 1,
    });
    for (const secret of ['sess_9f3ca11e', 'C:/Users', 'Downloads', '53119', 'href', 'src']) {
      expect(fingerprint, `the fingerprint must not contain ${secret}`).not.toContain(secret);
    }
  });

  // ---------------------------------------------------------------- AC 10

  /**
   * No model is consulted anywhere on the resolution path. The boundary test forbids the SDKs by
   * import; this asserts the behaviour, by running the whole ladder with every network primitive
   * removed. A resolution that reached out would throw rather than quietly succeed.
   */
  it('resolves with every network primitive removed', async () => {
    const clock = new FakeClock();
    const { store } = promotedStore(clock);
    const refuse = () => {
      throw new Error('the resolution path must not reach anything');
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(refuse);
    try {
      const evidence = await resolveTarget(
        planFor(store),
        probeFor('redesigned'),
        LOCATOR_MAX_CANDIDATES,
      );
      expect(evidence.resolved).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  // ---------------------------------------------------------------- bounded

  it('considers no more candidates than the bound allows', () => {
    const many: CandidateObservation[] = Array.from({ length: 40 }, (_, index) => ({
      elementKey: `candidate.${String(index)}`,
      role: 'link',
      accessibleName: 'Help',
      stableAttributes: {},
      nearbyLabels: [],
      ancestorSignature: ['html', 'body', 'nav'],
      interactionType: 'click',
    }));
    // The intended target is placed beyond the bound, so a resolution that found it would prove the
    // search was not bounded at all.
    many.push({ elementKey: 'compose.submit', ...expectedSubmit });
    const outcome = decideRung(expectedSubmit, many);
    expect(outcome.resolved).toBe(false);
  });
});
