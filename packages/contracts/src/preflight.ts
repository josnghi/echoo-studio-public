/* ------------------------------------------------------------------------------------------------
 * Capability and credit preflight: pure, dependency-free contract logic (D-059, D-060, D-061).
 *
 * This module deliberately imports nothing — not even Zod. The Studio needs `referenceFingerprint`
 * and the capability registry at run time to decide whether the Enqueue button may be enabled, and
 * it must reach them without dragging the rest of `contracts` (or, through the transport barrel,
 * the discovery schema and its service-token field) into the browser bundle. Keeping this file
 * free of imports is what lets the browser and the control plane share one implementation of these
 * rules rather than two that can drift.
 * ---------------------------------------------------------------------------------------------- */

export const CAPABILITY_REGISTRY_VERSION = 1 as const;

export const capabilityIds = [
  'text_to_video',
  'image_to_video',
  'voice_synthesis',
  'subtitle_burn',
] as const;
export type CapabilityId = (typeof capabilityIds)[number];

export type CapabilityDefinition = {
  id: CapabilityId;
  label: string;
  /**
   * `false` means the whole system, which is still `deterministic_fake_only`, cannot perform this
   * capability. A script needing one is blocked rather than enqueued and discovered at run time.
   *
   * `subtitle_burn` is the one that is `false` today: the deterministic fake adapter emits a
   * synthetic artifact and burns nothing into it, so a script that asks for burned-in subtitles
   * genuinely cannot be produced. That is what makes the fake-mode gate a rule that runs rather
   * than one that only exists on paper.
   */
  availableInFakeMode: boolean;
};

export const CAPABILITY_REGISTRY: readonly CapabilityDefinition[] = [
  { id: 'text_to_video', label: 'Text to video', availableInFakeMode: true },
  { id: 'image_to_video', label: 'Image to video', availableInFakeMode: true },
  { id: 'voice_synthesis', label: 'Voice synthesis', availableInFakeMode: true },
  { id: 'subtitle_burn', label: 'Burned-in subtitles', availableInFakeMode: false },
];

/**
 * The capabilities the **first real-provider slice** covers (M04). Machine-readable on purpose.
 *
 * M04 is a text-to-video slice. `image_to_video` — the reference path — is deliberately outside it,
 * and that is the enforceable half of KI-091's deferral: reference bytes still ride as base64 in the
 * JSON loopback body under a cap of roughly 512 KB of raw image, which is too small for the
 * full-resolution product and face stills a live provider needs. Deferring the streaming upload is
 * only safe while nothing in the slice reaches that path, so the boundary is written where a test
 * and a preflight can read it rather than left as a sentence in a plan.
 *
 * The condition on KI-091 is therefore not "M05" or "later": it is **before the reference path is
 * opened to a real provider**. Adding `image_to_video` here is what makes that moment arrive, and
 * the test beside this list is what makes adding it a deliberate act.
 *
 * This is a scope declaration, not a capability gate. `availableInFakeMode` still decides what the
 * current execution mode can produce; this says which capabilities the first live slice will admit.
 */
export const FIRST_PROVIDER_SLICE_CAPABILITIES: readonly CapabilityId[] = ['text_to_video'];

export function isInFirstProviderSlice(id: CapabilityId): boolean {
  return FIRST_PROVIDER_SLICE_CAPABILITIES.includes(id);
}

/** M05 opens the reference-bearing KOC path after the three durable reference gates are closed. */
export const M05_PROVIDER_SLICE_CAPABILITIES: readonly CapabilityId[] = [
  'text_to_video',
  'image_to_video',
];

export function isInCurrentProviderSlice(id: CapabilityId): boolean {
  return M05_PROVIDER_SLICE_CAPABILITIES.includes(id);
}

/**
 * Who may originate a live consequential action in the first live slice.
 *
 * The Studio and nothing else. It is a list rather than a boolean because the question a later
 * milestone will ask is "which originators", not "is the Studio allowed" — and because an
 * originator that is absent from a list is refused by default, while a boolean per caller has to be
 * remembered for each new one.
 */
export const LIVE_ACTION_ORIGINATORS = ['studio'] as const;
export type LiveActionOriginator = (typeof LIVE_ACTION_ORIGINATORS)[number];

export function mayOriginateLiveAction(originator: string): boolean {
  return (LIVE_ACTION_ORIGINATORS as readonly string[]).includes(originator);
}

/**
 * The full scope of M04A — the first milestone in which a real provider may be called — written
 * where a test and a preflight can read it (D-087).
 *
 * This extends {@link FIRST_PROVIDER_SLICE_CAPABILITIES} rather than replacing it: that list said
 * which capabilities the first live slice admits, and this says the rest of what "first live slice"
 * means. All of it is a **scope declaration**, not yet a gate. Declaring it here at M03 closeout is
 * what makes M04A's structural work checkable against something written before the work started,
 * instead of against whatever the implementation turned out to do.
 *
 * The four boundaries, each stated so that widening one is an edit to this file:
 *
 *  - `originators` — live generation is reachable from the Studio and from nowhere else;
 *  - `capabilities` — `text_to_video` only;
 *  - `excludedCapabilities` and `referencesEnabled` — no reference path and no `image_to_video`,
 *    which is the condition KI-091's deferral rides on;
 *  - `mcpMayTriggerLiveAction` — MCP may prepare, and may never trigger, a live consequential
 *    action. This restates AGENTS.md rule 11 as a value rather than a sentence.
 *
 * **The structural invariant this implies is an M04A acceptance criterion, not a closeout task.** A
 * job created by `fake_jobs_enqueue` must be structurally incapable of reaching the live path, and
 * the live path must be selected by a discriminator MCP v1 cannot produce — never by a runtime flag
 * that both paths pass through. D-087 states why, and it is deliberately unimplemented here.
 */
export const FIRST_LIVE_SLICE_SCOPE = {
  milestone: 'M04A',
  originators: LIVE_ACTION_ORIGINATORS,
  capabilities: FIRST_PROVIDER_SLICE_CAPABILITIES,
  excludedCapabilities: ['image_to_video'] as readonly CapabilityId[],
  referencesEnabled: false,
  mcpMayTriggerLiveAction: false,
} as const;

/** Current live scope. The M04 declaration above remains immutable historical evidence. */
export const M05_LIVE_SLICE_SCOPE = {
  milestone: 'M05',
  originators: LIVE_ACTION_ORIGINATORS,
  capabilities: M05_PROVIDER_SLICE_CAPABILITIES,
  excludedCapabilities: ['voice_synthesis', 'subtitle_burn'] as readonly CapabilityId[],
  referencesEnabled: true,
  mcpMayTriggerLiveAction: false,
} as const;

const capabilityById = new Map<CapabilityId, CapabilityDefinition>(
  CAPABILITY_REGISTRY.map((capability) => [capability.id, capability]),
);

export function capabilityDefinition(id: CapabilityId): CapabilityDefinition | undefined {
  return capabilityById.get(id);
}

/**
 * Credit constants live here as named values so no estimate is assembled from numbers scattered
 * through the application layer. Changing an estimate is a contract change, visible in one place.
 */
export const PREFLIGHT_CREDIT_BASE = 10;
export const PREFLIGHT_CREDITS_PER_SCENE_SECOND = 2;
export const PREFLIGHT_CREDITS_PER_CAPABILITY = 5;

export type PreflightEstimateBreakdown = {
  base: number;
  sceneSeconds: number;
  sceneSecondsCredits: number;
  capabilityCount: number;
  capabilityCredits: number;
  total: number;
};

export const PREFLIGHT_NO_SCENES = 'PREFLIGHT_NO_SCENES';
export const PREFLIGHT_CAPABILITY_UNAVAILABLE = 'PREFLIGHT_CAPABILITY_UNAVAILABLE';
export const PREFLIGHT_REFERENCE_MISSING = 'PREFLIGHT_REFERENCE_MISSING';

/** Every blocking reason is one of these stable codes. Free text is never a blocking reason. */
export const preflightBlockingCodes = [
  PREFLIGHT_NO_SCENES,
  PREFLIGHT_CAPABILITY_UNAVAILABLE,
  PREFLIGHT_REFERENCE_MISSING,
] as const;
export type PreflightBlockingCode = (typeof preflightBlockingCodes)[number];

/**
 * `subjectIds` names what the code is about — capability ids, or reference ids — and is always an
 * array, empty when the code needs no subject. There is deliberately no message field: a reviewer
 * or a later provider adapter must be able to branch on the code alone.
 */
export type PreflightBlockingReason = { code: PreflightBlockingCode; subjectIds: string[] };

export type PreflightVerdict = 'ready' | 'blocked';

export const PREFLIGHT_REQUIRED = 'PREFLIGHT_REQUIRED';
export const PREFLIGHT_BLOCKED = 'PREFLIGHT_BLOCKED';
export const PREFLIGHT_STALE = 'PREFLIGHT_STALE';

/**
 * One attached reference as the fingerprint sees it. `revision` is `null` when the id no longer
 * resolves to a reference row, which is a distinct state from any real revision — revisions start
 * at `1` — so a deleted reference cannot be confused with an unchanged one.
 */
export type ReferenceFingerprintEntry = { id: string; revision: number | null };

export const REFERENCE_FINGERPRINT_EMPTY = 'refs:v1:none';
export const REFERENCE_FINGERPRINT_MISSING = 'missing';

/**
 * A deterministic string over the attached references, **sorted by id** and carrying each
 * reference's `revision`.
 *
 * The revision is not optional. A reference update is a full replacement that keeps the id and
 * bumps `revision`, so a fingerprint over ids alone would stay identical after the reference behind
 * an approved preflight changed. The job would then run against material the report never
 * described. Including the revision makes any change to an attached reference invalidate the
 * report, exactly as changing the attached set does.
 *
 * It is plain text rather than a digest so a stale-report refusal can be explained by reading the
 * row. `referenceIds` is capped at {@link MAX_SCRIPT_REFERENCES}, which bounds this string.
 */
export function referenceFingerprint(entries: readonly ReferenceFingerprintEntry[]): string {
  if (entries.length === 0) return REFERENCE_FINGERPRINT_EMPTY;
  const rendered = [...entries]
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map(
      (entry) =>
        `${entry.id}:${entry.revision === null ? REFERENCE_FINGERPRINT_MISSING : String(entry.revision)}`,
    )
    .join(',');
  return `refs:v1:${rendered}`;
}

/**
 * Which capabilities the script content implies. Deterministic and total: the same inputs always
 * produce the same list, in registry order.
 */
export function requiredCapabilitiesFor(input: {
  hasReferences: boolean;
  hasSpeakingVoice: boolean;
  burnSubtitles: boolean;
}): CapabilityId[] {
  const required = new Set<CapabilityId>(['text_to_video']);
  if (input.hasReferences) required.add('image_to_video');
  if (input.hasSpeakingVoice) required.add('voice_synthesis');
  if (input.burnSubtitles) required.add('subtitle_burn');
  return CAPABILITY_REGISTRY.filter((capability) => required.has(capability.id)).map(
    (capability) => capability.id,
  );
}

export function estimatePreflightCredits(
  sceneSeconds: number,
  capabilityCount: number,
): PreflightEstimateBreakdown {
  const sceneSecondsCredits = sceneSeconds * PREFLIGHT_CREDITS_PER_SCENE_SECOND;
  const capabilityCredits = capabilityCount * PREFLIGHT_CREDITS_PER_CAPABILITY;
  return {
    base: PREFLIGHT_CREDIT_BASE,
    sceneSeconds,
    sceneSecondsCredits,
    capabilityCount,
    capabilityCredits,
    total: PREFLIGHT_CREDIT_BASE + sceneSecondsCredits + capabilityCredits,
  };
}

/**
 * The verdict rule, isolated from where its inputs came from so each blocking reason can be driven
 * directly by a negative control. Reason order is fixed and `subjectIds` are sorted, so two runs on
 * the same input produce identical rows.
 *
 * The capability check fails closed: a required capability passes only when the registry declares
 * it **and** declares it available in fake mode. A capability the registry does not know about is
 * blocked rather than assumed runnable, so the first entry added to the registry cannot slip
 * through this gate by being new.
 */
export function preflightVerdict(input: {
  sceneCount: number;
  requiredCapabilities: readonly CapabilityId[];
  missingReferenceIds: readonly string[];
}): { verdict: PreflightVerdict; blockingReasons: PreflightBlockingReason[] } {
  const blockingReasons: PreflightBlockingReason[] = [];
  if (input.sceneCount === 0) {
    blockingReasons.push({ code: PREFLIGHT_NO_SCENES, subjectIds: [] });
  }
  const unavailable = [...input.requiredCapabilities]
    .filter((id) => capabilityDefinition(id)?.availableInFakeMode !== true)
    .sort();
  if (unavailable.length > 0) {
    blockingReasons.push({ code: PREFLIGHT_CAPABILITY_UNAVAILABLE, subjectIds: unavailable });
  }
  const missing = [...input.missingReferenceIds].sort();
  if (missing.length > 0) {
    blockingReasons.push({ code: PREFLIGHT_REFERENCE_MISSING, subjectIds: missing });
  }
  return { verdict: blockingReasons.length === 0 ? 'ready' : 'blocked', blockingReasons };
}

export type PreflightEvaluationInput = {
  scenes: readonly { durationSeconds: number }[];
  hasSpeakingVoice: boolean;
  burnSubtitles: boolean;
  /** Every reference the script attaches, each with its current revision or `null` if deleted. */
  attachedReferences: readonly ReferenceFingerprintEntry[];
};

export type PreflightEvaluation = {
  verdict: PreflightVerdict;
  requiredCapabilities: CapabilityId[];
  estimatedCredits: number;
  estimateBreakdown: PreflightEstimateBreakdown;
  blockingReasons: PreflightBlockingReason[];
  referenceFingerprint: string;
};

export function evaluatePreflight(input: PreflightEvaluationInput): PreflightEvaluation {
  const sceneSeconds = input.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0);
  const requiredCapabilities = requiredCapabilitiesFor({
    hasReferences: input.attachedReferences.length > 0,
    hasSpeakingVoice: input.hasSpeakingVoice,
    burnSubtitles: input.burnSubtitles,
  });
  const missingReferenceIds = input.attachedReferences
    .filter((entry) => entry.revision === null)
    .map((entry) => entry.id);
  const estimateBreakdown = estimatePreflightCredits(sceneSeconds, requiredCapabilities.length);
  const { verdict, blockingReasons } = preflightVerdict({
    sceneCount: input.scenes.length,
    requiredCapabilities,
    missingReferenceIds,
  });
  return {
    verdict,
    requiredCapabilities,
    estimatedCredits: estimateBreakdown.total,
    estimateBreakdown,
    blockingReasons,
    referenceFingerprint: referenceFingerprint(input.attachedReferences),
  };
}

export type PreflightReportView = {
  id: string;
  contractVersion: 1;
  /**
   * Which capability registry produced `requiredCapabilities` and `estimatedCredits`. Stored so a
   * historical estimate stays explainable after the rules change (D-065).
   */
  capabilityRegistryVersion: number;
  scriptId: string;
  /** Per-script monotonic allocation. `createdAt` alone cannot order two reports in one tick. */
  sequence: number;
  scriptRevision: number;
  profileRevision: number;
  referenceFingerprint: string;
  verdict: PreflightVerdict;
  requiredCapabilities: CapabilityId[];
  estimatedCredits: number;
  estimateBreakdown: PreflightEstimateBreakdown;
  blockingReasons: PreflightBlockingReason[];
  createdAt: string;
};

export type PreflightReportFields = {
  capabilityRegistryVersion: number;
  scriptRevision: number;
  profileRevision: number;
  referenceFingerprint: string;
  verdict: PreflightVerdict;
  requiredCapabilities: CapabilityId[];
  estimatedCredits: number;
  estimateBreakdown: PreflightEstimateBreakdown;
  blockingReasons: PreflightBlockingReason[];
};
