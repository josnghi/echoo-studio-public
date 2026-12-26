import { describe, expect, it } from 'vitest';
import {
  CAPABILITY_REGISTRY,
  CAPABILITY_REGISTRY_VERSION,
  capabilityDefinition,
  capabilityIds,
  estimatePreflightCredits,
  FIRST_LIVE_SLICE_SCOPE,
  FIRST_PROVIDER_SLICE_CAPABILITIES,
  isInFirstProviderSlice,
  isInCurrentProviderSlice,
  LIVE_ACTION_ORIGINATORS,
  M05_LIVE_SLICE_SCOPE,
  M05_PROVIDER_SLICE_CAPABILITIES,
  mayOriginateLiveAction,
  evaluatePreflight,
  preflightBlockingCodes,
  preflightListOptionsSchema,
  preflightVerdict,
  referenceFingerprint,
  requiredCapabilitiesFor,
  MAX_SCRIPT_REFERENCES,
  PREFLIGHT_CAPABILITY_UNAVAILABLE,
  PREFLIGHT_CREDIT_BASE,
  PREFLIGHT_CREDITS_PER_CAPABILITY,
  PREFLIGHT_CREDITS_PER_SCENE_SECOND,
  PREFLIGHT_NO_SCENES,
  PREFLIGHT_REFERENCE_MISSING,
  REFERENCE_FINGERPRINT_EMPTY,
  REFERENCE_FINGERPRINT_MISSING,
  type CapabilityId,
} from '../../packages/contracts/src/index';

const scene = (durationSeconds: number) => ({ durationSeconds });

describe('capability registry', () => {
  it('is versioned static data with unique ids and a label for every capability', () => {
    expect(CAPABILITY_REGISTRY_VERSION).toBe(1);
    expect(CAPABILITY_REGISTRY.map((capability) => capability.id)).toEqual([...capabilityIds]);
    expect(new Set(capabilityIds).size).toBe(capabilityIds.length);
    for (const capability of CAPABILITY_REGISTRY) {
      expect(capability.label.length, `${capability.id} needs a label`).toBeGreaterThan(0);
      expect(typeof capability.availableInFakeMode).toBe('boolean');
    }
  });

  it('declares only capabilities a derivation rule can require', () => {
    // A capability no rule can ever require would be a dead entry whose behaviour no test could
    // exercise honestly. Every id here is reachable through `requiredCapabilitiesFor` (D-059).
    expect([...capabilityIds]).toEqual([
      'text_to_video',
      'image_to_video',
      'voice_synthesis',
      'subtitle_burn',
    ]);
    const reachable = new Set(
      [false, true].flatMap((hasReferences) =>
        [false, true].flatMap((hasSpeakingVoice) =>
          [false, true].flatMap((burnSubtitles) =>
            requiredCapabilitiesFor({ hasReferences, hasSpeakingVoice, burnSubtitles }),
          ),
        ),
      ),
    );
    expect([...reachable].sort()).toEqual([...capabilityIds].sort());
  });

  it('marks exactly the capability the fake runtime cannot perform', () => {
    // The deterministic fake adapter emits a synthetic artifact and burns nothing into it, so
    // `subtitle_burn` genuinely cannot be produced today. That is what makes the fake-mode gate a
    // rule that runs rather than one that only exists on paper (KI-097).
    expect(
      CAPABILITY_REGISTRY.filter((capability) => !capability.availableInFakeMode).map(
        (capability) => capability.id,
      ),
    ).toEqual(['subtitle_burn']);
    expect(capabilityDefinition('text_to_video')?.availableInFakeMode).toBe(true);
    expect(capabilityDefinition('subtitle_burn')?.availableInFakeMode).toBe(false);
  });
});

describe('capability derivation', () => {
  // AC 4, including the converse: absence of an input must remove the capability, not merely
  // fail to add a second one.
  it.each([
    [{ hasReferences: false, hasSpeakingVoice: false, burnSubtitles: false }, ['text_to_video']],
    [
      { hasReferences: true, hasSpeakingVoice: false, burnSubtitles: false },
      ['text_to_video', 'image_to_video'],
    ],
    [
      { hasReferences: false, hasSpeakingVoice: true, burnSubtitles: false },
      ['text_to_video', 'voice_synthesis'],
    ],
    [
      { hasReferences: false, hasSpeakingVoice: false, burnSubtitles: true },
      ['text_to_video', 'subtitle_burn'],
    ],
    [
      { hasReferences: true, hasSpeakingVoice: true, burnSubtitles: true },
      ['text_to_video', 'image_to_video', 'voice_synthesis', 'subtitle_burn'],
    ],
  ] as const)('derives %j into %j', (input, expected) => {
    expect(requiredCapabilitiesFor(input)).toEqual(expected);
  });

  it('only ever derives capabilities the registry declares', () => {
    const declared = new Set<string>(capabilityIds);
    for (const hasReferences of [false, true]) {
      for (const hasSpeakingVoice of [false, true]) {
        for (const burnSubtitles of [false, true]) {
          for (const capability of requiredCapabilitiesFor({
            hasReferences,
            hasSpeakingVoice,
            burnSubtitles,
          })) {
            expect(declared.has(capability)).toBe(true);
          }
        }
      }
    }
  });
});

describe('credit estimation', () => {
  it('is assembled only from the named contract constants', () => {
    expect(estimatePreflightCredits(11, 2)).toEqual({
      base: PREFLIGHT_CREDIT_BASE,
      sceneSeconds: 11,
      sceneSecondsCredits: 11 * PREFLIGHT_CREDITS_PER_SCENE_SECOND,
      capabilityCount: 2,
      capabilityCredits: 2 * PREFLIGHT_CREDITS_PER_CAPABILITY,
      total:
        PREFLIGHT_CREDIT_BASE +
        11 * PREFLIGHT_CREDITS_PER_SCENE_SECOND +
        2 * PREFLIGHT_CREDITS_PER_CAPABILITY,
    });
  });

  it('grows with duration and with capability count, and is never zero', () => {
    const short = estimatePreflightCredits(5, 1);
    expect(short.total).toBeGreaterThan(0);
    expect(estimatePreflightCredits(10, 1).total).toBeGreaterThan(short.total);
    expect(estimatePreflightCredits(5, 2).total).toBeGreaterThan(short.total);
    expect(estimatePreflightCredits(0, 0).total).toBe(PREFLIGHT_CREDIT_BASE);
  });
});

describe('reference fingerprint', () => {
  const entry = (id: string, revision: number | null) => ({ id, revision });

  it('is deterministic: the same input always produces the same string', () => {
    const entries = [entry('koc_reference_b', 2), entry('koc_reference_a', 7)];
    expect(referenceFingerprint(entries)).toBe(referenceFingerprint(entries));
    expect(referenceFingerprint(entries)).toBe('refs:v1:koc_reference_a:7,koc_reference_b:2');
  });

  it('ignores order but not membership', () => {
    expect(referenceFingerprint([])).toBe(REFERENCE_FINGERPRINT_EMPTY);
    expect(referenceFingerprint([entry('koc_reference_b', 1), entry('koc_reference_a', 1)])).toBe(
      referenceFingerprint([entry('koc_reference_a', 1), entry('koc_reference_b', 1)]),
    );
    expect(referenceFingerprint([entry('koc_reference_a', 1)])).not.toBe(
      referenceFingerprint([entry('koc_reference_b', 1)]),
    );
    expect(referenceFingerprint([entry('koc_reference_a', 1)])).not.toBe(
      referenceFingerprint([entry('koc_reference_a', 1), entry('koc_reference_b', 1)]),
    );
    expect(referenceFingerprint([entry('koc_reference_a', 1)])).not.toBe(
      REFERENCE_FINGERPRINT_EMPTY,
    );
  });

  /**
   * The reason the revision is in the fingerprint at all: a reference update is a full replacement
   * that keeps the id. Without this, changing what a reference holds would leave an approved
   * preflight report looking current, and the job would run against material the report never
   * described.
   */
  it('changes when an attached reference changes revision without changing id', () => {
    expect(referenceFingerprint([entry('koc_reference_a', 1)])).not.toBe(
      referenceFingerprint([entry('koc_reference_a', 2)]),
    );
  });

  it('distinguishes a deleted reference from any real revision', () => {
    const missing = referenceFingerprint([entry('koc_reference_a', null)]);
    expect(missing).toContain(REFERENCE_FINGERPRINT_MISSING);
    for (const revision of [1, 2, 99]) {
      expect(missing).not.toBe(referenceFingerprint([entry('koc_reference_a', revision)]));
    }
  });

  it('stays bounded at the maximum attachable reference count', () => {
    const entries = Array.from({ length: MAX_SCRIPT_REFERENCES }, (_, index) =>
      entry('koc_reference_' + String(index).padStart(32, '0'), 999),
    );
    expect(referenceFingerprint(entries).length).toBeLessThan(1000);
  });
});

describe('preflight verdict rules', () => {
  const ready = {
    sceneCount: 2,
    requiredCapabilities: ['text_to_video'] as readonly CapabilityId[],
    missingReferenceIds: [] as readonly string[],
  };

  /** Positive control: the rules must let a good input through, or every rejection below is moot. */
  it('returns ready with no blocking reasons when nothing is wrong', () => {
    expect(preflightVerdict(ready)).toEqual({ verdict: 'ready', blockingReasons: [] });
  });

  it('blocks a script with no scenes', () => {
    expect(preflightVerdict({ ...ready, sceneCount: 0 })).toEqual({
      verdict: 'blocked',
      blockingReasons: [{ code: PREFLIGHT_NO_SCENES, subjectIds: [] }],
    });
  });

  /**
   * Negative control for the fake-mode gate. `subtitle_burn` is a declared capability the fake
   * runtime cannot perform, so this rule now fires from real derived input rather than only from a
   * synthetic one (KI-097). The gate also fails closed for an id the registry does not declare at
   * all, covered separately below.
   */
  it('blocks a capability the registry does not declare available, and names it', () => {
    expect(
      preflightVerdict({ ...ready, requiredCapabilities: ['text_to_video', 'subtitle_burn'] }),
    ).toEqual({
      verdict: 'blocked',
      blockingReasons: [{ code: PREFLIGHT_CAPABILITY_UNAVAILABLE, subjectIds: ['subtitle_burn'] }],
    });
  });

  it('blocks a reference that no longer resolves and names it', () => {
    expect(preflightVerdict({ ...ready, missingReferenceIds: ['koc_reference_gone'] })).toEqual({
      verdict: 'blocked',
      blockingReasons: [{ code: PREFLIGHT_REFERENCE_MISSING, subjectIds: ['koc_reference_gone'] }],
    });
  });

  it('fails closed for a capability the registry does not declare at all', () => {
    // The shape a future capability has before it is added to the registry. The cast is
    // deliberate: the gate must not trust an id merely because it arrived.
    const undeclared = 'holographic_render' as CapabilityId;
    expect(preflightVerdict({ ...ready, requiredCapabilities: [undeclared] })).toMatchObject({
      verdict: 'blocked',
      blockingReasons: [
        { code: PREFLIGHT_CAPABILITY_UNAVAILABLE, subjectIds: ['holographic_render'] },
      ],
    });
  });

  it('reports every reason at once, in a fixed order, with sorted subjects', () => {
    const result = preflightVerdict({
      sceneCount: 0,
      requiredCapabilities: ['subtitle_burn'],
      missingReferenceIds: ['koc_reference_b', 'koc_reference_a'],
    });
    expect(result.verdict).toBe('blocked');
    expect(result.blockingReasons.map((reason) => reason.code)).toEqual([
      PREFLIGHT_NO_SCENES,
      PREFLIGHT_CAPABILITY_UNAVAILABLE,
      PREFLIGHT_REFERENCE_MISSING,
    ]);
    expect(result.blockingReasons[2]?.subjectIds).toEqual(['koc_reference_a', 'koc_reference_b']);
  });

  it('uses only declared blocking codes', () => {
    const codes = new Set<string>(preflightBlockingCodes);
    const result = preflightVerdict({
      sceneCount: 0,
      requiredCapabilities: ['subtitle_burn'],
      missingReferenceIds: ['koc_reference_gone'],
    });
    for (const reason of result.blockingReasons) expect(codes.has(reason.code)).toBe(true);
  });
});

describe('preflight evaluation', () => {
  it('is deterministic for the same input', () => {
    const input = {
      scenes: [scene(5), scene(6)],
      hasSpeakingVoice: true,
      burnSubtitles: false,
      attachedReferences: [
        { id: 'koc_reference_b', revision: 2 },
        { id: 'koc_reference_a', revision: 1 },
      ],
    };
    expect(evaluatePreflight(input)).toEqual(evaluatePreflight(input));
    expect(evaluatePreflight(input)).toMatchObject({
      verdict: 'ready',
      requiredCapabilities: ['text_to_video', 'image_to_video', 'voice_synthesis'],
      estimatedCredits:
        PREFLIGHT_CREDIT_BASE +
        11 * PREFLIGHT_CREDITS_PER_SCENE_SECOND +
        3 * PREFLIGHT_CREDITS_PER_CAPABILITY,
    });
  });

  it('treats an attached but unresolved reference as missing', () => {
    expect(
      evaluatePreflight({
        scenes: [scene(5)],
        hasSpeakingVoice: false,
        burnSubtitles: false,
        attachedReferences: [{ id: 'koc_reference_gone', revision: null }],
      }),
    ).toMatchObject({
      verdict: 'blocked',
      blockingReasons: [{ code: PREFLIGHT_REFERENCE_MISSING, subjectIds: ['koc_reference_gone'] }],
    });
  });
});

describe('preflight list options', () => {
  it('bounds the limit exactly as every other list operation does', () => {
    expect(preflightListOptionsSchema.parse({}).limit).toBe(50);
    for (const limit of [0, -1, 101, 1.5]) {
      expect(
        preflightListOptionsSchema.safeParse({ limit }).success,
        `limit ${String(limit)} must be rejected`,
      ).toBe(false);
    }
    expect(preflightListOptionsSchema.safeParse({ unexpectedField: 1 }).success).toBe(false);
  });
});

describe('capability registry version', () => {
  it('is a whole number a report can record', () => {
    // A report stores this so its capabilities and credit estimate stay explainable after the
    // rules change (D-065). If it were not recorded, a historical estimate could not be traced to
    // the rules that produced it.
    expect(Number.isInteger(CAPABILITY_REGISTRY_VERSION)).toBe(true);
    expect(CAPABILITY_REGISTRY_VERSION).toBeGreaterThanOrEqual(1);
  });
});

/**
 * The declared scope of M04A, the first milestone in which a real provider may be called (D-087).
 *
 * These assertions are not a gate — nothing live exists to gate — they are what keeps the scope
 * declaration honest between now and M04A. Each one widens only by an edit to
 * `contracts/src/preflight`, which is the point: the boundary was written down before the work
 * started, so M04A can be reviewed against it rather than against whatever it turned out to build.
 */
describe('first live slice scope', () => {
  it('admits text_to_video only, and keeps the reference path out', () => {
    expect(FIRST_LIVE_SLICE_SCOPE.milestone).toBe('M04A');
    expect(FIRST_LIVE_SLICE_SCOPE.capabilities).toEqual(['text_to_video']);
    expect(FIRST_LIVE_SLICE_SCOPE.capabilities).toBe(FIRST_PROVIDER_SLICE_CAPABILITIES);
    // Negative controls: the reference path is shut in both of the ways it could be opened —
    // by admitting the capability, and by enabling references beside it.
    expect(FIRST_LIVE_SLICE_SCOPE.capabilities).not.toContain('image_to_video');
    expect(FIRST_LIVE_SLICE_SCOPE.excludedCapabilities).toContain('image_to_video');
    expect(FIRST_LIVE_SLICE_SCOPE.referencesEnabled).toBe(false);
    expect(isInFirstProviderSlice('image_to_video')).toBe(false);
    // Positive control beside them: the slice is not simply empty.
    expect(isInFirstProviderSlice('text_to_video')).toBe(true);
    // Every named capability resolves in the registry, so neither list can drift into strings
    // nothing recognizes.
    for (const capability of [
      ...FIRST_LIVE_SLICE_SCOPE.capabilities,
      ...FIRST_LIVE_SLICE_SCOPE.excludedCapabilities,
    ]) {
      expect(capabilityIds).toContain(capability);
    }
    // The two lists are disjoint, so the scope can never both admit and exclude one capability.
    for (const capability of FIRST_LIVE_SLICE_SCOPE.excludedCapabilities) {
      expect(FIRST_LIVE_SLICE_SCOPE.capabilities).not.toContain(capability);
    }
  });

  it('lets the Studio originate a live action and nothing else', () => {
    expect(LIVE_ACTION_ORIGINATORS).toEqual(['studio']);
    expect(FIRST_LIVE_SLICE_SCOPE.originators).toBe(LIVE_ACTION_ORIGINATORS);
    // Positive control first, so the refusals below prove the rule rather than a broken list.
    expect(mayOriginateLiveAction('studio')).toBe(true);
    // Negative controls: an originator absent from the list is refused by default, including the
    // ones a later milestone is most likely to be asked for.
    for (const refused of ['mcp', 'chatgpt', 'worker', 'browser-worker', 'system', '', 'STUDIO']) {
      expect(mayOriginateLiveAction(refused), refused).toBe(false);
    }
  });

  it('states that MCP may never trigger a live consequential action', () => {
    // AGENTS.md rule 11 as a value rather than a sentence: MCP may prepare a consequential action
    // and may never confirm one. M04A must express this structurally — a job from
    // `fake_jobs_enqueue` unable to reach the live path, and a discriminator MCP v1 cannot produce
    // (D-087) — and this assertion is the declaration that will be checked against.
    expect(FIRST_LIVE_SLICE_SCOPE.mcpMayTriggerLiveAction).toBe(false);
    expect(mayOriginateLiveAction('mcp')).toBe(false);
  });
});

describe('M05 live slice scope', () => {
  it('opens the reference-bearing capability without rewriting the M04 declaration', () => {
    expect(M05_LIVE_SLICE_SCOPE.milestone).toBe('M05');
    expect(M05_LIVE_SLICE_SCOPE.capabilities).toBe(M05_PROVIDER_SLICE_CAPABILITIES);
    expect(M05_LIVE_SLICE_SCOPE.capabilities).toEqual(['text_to_video', 'image_to_video']);
    expect(M05_LIVE_SLICE_SCOPE.referencesEnabled).toBe(true);
    expect(M05_LIVE_SLICE_SCOPE.mcpMayTriggerLiveAction).toBe(false);
    expect(isInCurrentProviderSlice('text_to_video')).toBe(true);
    expect(isInCurrentProviderSlice('image_to_video')).toBe(true);
    expect(isInCurrentProviderSlice('voice_synthesis')).toBe(false);
    expect(FIRST_LIVE_SLICE_SCOPE.referencesEnabled).toBe(false);
  });
});
