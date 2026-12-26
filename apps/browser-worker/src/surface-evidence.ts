import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isForbiddenPayloadKey } from '../../../packages/observability/src/index';

/** The dedicated, non-domain diagnostic area beneath the control-plane state root. */
export const SURFACE_EVIDENCE_DIRECTORY = path.join('diagnostics', 'surface-evidence');

/** Hard observation bounds. They are product limits, not caller-controlled tuning knobs. */
export const SURFACE_EVIDENCE_MAX_ELEMENTS = 128;
export const SURFACE_EVIDENCE_MAX_FIELD_LENGTH = 128;
/**
 * Hard bound over the complete serialized evidence document, including summary metadata.
 *
 * The former 64-element cap has been proven insufficient: the current provider page already has
 * approximately 65–66 interactive controls, with the composer and submit near the retained tail.
 * A bound of 128 doubles that failed headroom while remaining explicit and small. Complete
 * historical 58-element live captures were already approximately 16 KiB, and project
 * growth pushed the same bounded evidence model beyond that limit. The element count remains
 * independently capped at 128, every captured string remains sanitized and individually bounded,
 * and M04H removed the expensive per-element browser round trips. Recent observations cost tens of
 * milliseconds rather than the earlier 1.5–6 second range; that performance change is separate
 * from serialized size. Sixty-four KiB provides four times the historical complete-document size
 * while remaining a small hard local diagnostic bound.
 */
export const SURFACE_EVIDENCE_MAX_OUTPUT_BYTES = 64 * 1024;

/**
 * Maximum number of reachable open-shadow boundaries crossed by one atomic snapshot.
 *
 * Four covers ordinary nested web-component composition (shell, surface, composer, control) while
 * keeping a hostile or accidentally recursive component tree from creating unbounded diagnostic
 * work. Light-DOM depth is not limited; only crossings into open shadow roots consume this budget.
 */
export const SURFACE_EVIDENCE_OPEN_SHADOW_DEPTH_LIMIT = 4;

/** Poll cadence for a bounded surface-settle observation. */
export const SURFACE_EVIDENCE_SETTLE_INTERVAL_MILLISECONDS = 250;

/**
 * Primary deterministic settle bound. Six polls preserve room for hydration changes while making
 * the same capture perform identically on machines whose accessibility observations have different
 * wall-clock costs.
 */
export const SURFACE_EVIDENCE_SETTLE_MAX_POLLS = 6;

/**
 * Number of identical consecutive observations required before evidence may report `stable`.
 *
 * Two live captures of the same Flow project showed why two is insufficient: the 03:46 run needed
 * three polls and captured the complete composer, while the 10:03 run repeated an identical
 * half-mounted 53-element tree twice and stopped before five following composer controls appeared.
 * Three is the smallest observed window that rejects the incomplete run and accepts the complete
 * one; keeping it named lets later evidence change the rule deliberately.
 */
export const SURFACE_EVIDENCE_SETTLE_REQUIRED_CONSECUTIVE_POLLS = 3;

/**
 * Hard outer safety stop, deliberately not the normal settle bound.
 *
 * Three live runs measured individual observations from 1.48 to 3.14 seconds. Six observations at
 * the slowest measured cost plus five intervals need about 20.1 seconds. Sixty seconds leaves nearly
 * three times that measured cost, so the poll bound normally decides while this still prevents an
 * unexpectedly wedged observer from extending the diagnostic loop indefinitely.
 */
export const SURFACE_EVIDENCE_SETTLE_OUTER_TIMEOUT_MILLISECONDS = 60_000;

/** Persist only the first four poll durations; aggregate settle fields still report all six polls. */
export const SURFACE_EVIDENCE_MAX_POLL_TIMINGS = 4;

const INTERACTIVE_ROLES = [
  'button',
  'checkbox',
  'combobox',
  'link',
  'menuitem',
  'option',
  'radio',
  'searchbox',
  'slider',
  'spinbutton',
  'switch',
  'tab',
  'textbox',
] as const;

/** A fixed query: interactive controls only, never an open page-content sweep. */
export const SURFACE_EVIDENCE_INTERACTIVE_SELECTOR = [
  'button',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  'a[href]',
  '[contenteditable="true"]',
  ...INTERACTIVE_ROLES.map((role) => `[role="${role}"]`),
].join(', ');

const ELEMENT_STABLE_ATTRIBUTES = [
  'aria-checked',
  'aria-disabled',
  'aria-expanded',
  'aria-haspopup',
  'aria-multiline',
  'aria-required',
  'contenteditable',
  'class',
  'role',
  'type',
] as const;

const ANCESTOR_STABLE_ATTRIBUTES = ['aria-modal', 'aria-orientation', 'role'] as const;
const STABLE_ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>> = {
  'aria-checked': ['false', 'mixed', 'true'],
  'aria-disabled': ['false', 'true'],
  'aria-expanded': ['false', 'true'],
  'aria-haspopup': ['dialog', 'false', 'grid', 'listbox', 'menu', 'true', 'tree'],
  'aria-modal': ['false', 'true'],
  'aria-multiline': ['false', 'true'],
  'aria-orientation': ['horizontal', 'vertical'],
  'aria-required': ['false', 'true'],
  contenteditable: ['false', 'true'],
  /** Current Flow's source-owned editor marker; every other class remains discarded as build noise. */
  class: ['prosemirror'],
  role: [...INTERACTIVE_ROLES, 'aside', 'dialog', 'form', 'group', 'main', 'navigation', 'region'],
  type: [
    'button',
    'checkbox',
    'color',
    'date',
    'datetime-local',
    'email',
    'file',
    'month',
    'number',
    'password',
    'radio',
    'range',
    'reset',
    'search',
    'submit',
    'tel',
    'text',
    'time',
    'url',
    'week',
  ],
};
const EMAIL_SHAPE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/iu;
const URL_SHAPE = /(?:https?:\/\/|www\.)\S+/iu;
const TOKEN_SHAPE =
  /(?:\b(?:bearer|token|secret|api[-_]?key)\s*[:=]?\s*[a-z0-9._~-]{8,}|\b(?:sk|pk)[-_][a-z0-9_-]{8,})/iu;

/** Three long dot-separated URL-safe runs remain JWT-shaped regardless of their decoded content. */
const JWT_SECRET_SHAPE = /\b[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b/iu;

/** A long base64 alphabet run, with or without optional padding, remains token-shaped. */
const BASE64_ALPHABET_SECRET_SHAPE = /\b[a-z0-9+/]{24,}={0,2}\b/iu;

/**
 * Redaction is the one place in this codebase where the safe default is to over-apply, so narrowing
 * it is a deliberate, tested exception, not a cleanup. A bare word run is opaque only when it also
 * contains at least two digits: that preserves observed Material Symbol + label strings while
 * retaining random IDs, hex digests, and API-key-like runs. Anyone widening the surviving set
 * later must add the corresponding negative control first.
 */
const BARE_OPAQUE_SECRET_SHAPE = /\b(?=[a-z0-9_-]{24,}\b)(?=(?:[a-z_-]*\d){2})[a-z0-9_-]+\b/iu;

/**
 * A long URL-safe run is token-shaped whatever it contains.
 *
 * Added after an agent read a runtime discovery file and saw the control plane's own service token
 * (KI-132). That token is `randomBytes(32).toString('base64url')` — forty-three characters from
 * `[A-Za-z0-9_-]` — and the digit-bearing rule above catches it only *probably*: roughly one token in
 * a hundred and seventy carries fewer than two digits and would have survived redaction. "Almost
 * always redacted" is not a boundary, so the shape is stated by length and alphabet instead.
 *
 * Deliberately wider than the rule beside it, and widening redaction is the safe direction. Its
 * negative control is `tests/unit/m05-service-token-boundary.test.ts`, which drives a real generated
 * token through every sink.
 */
const URL_SAFE_SECRET_SHAPE = /[a-z0-9_-]{32,}/iu;

const OPAQUE_SECRET_SHAPES = [
  JWT_SECRET_SHAPE,
  BASE64_ALPHABET_SECRET_SHAPE,
  BARE_OPAQUE_SECRET_SHAPE,
  URL_SAFE_SECRET_SHAPE,
] as const;
const IDENTIFIER_SHAPE =
  /(?:\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b|\b[0-9a-f]{24,}\b)/iu;
const UUID_IDENTIFIER_SHAPE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/iu;

export type RawAncestorObservation = {
  role: string;
  stableAttributes: Record<string, string>;
};

export type RawInteractiveElementObservation = {
  role: string;
  accessibleName: string;
  placeholder: string;
  stableAttributes: Record<string, string>;
  ancestorSignature: RawAncestorObservation[];
  interactionType: string;
};

/** Fixed request shape for one synchronous, page-side interactive-element snapshot. */
export type InteractiveSnapshotRequest = {
  kind: 'interactive_snapshot';
  selector: typeof SURFACE_EVIDENCE_INTERACTIVE_SELECTOR;
  limit: number;
  shadowDepthLimit: typeof SURFACE_EVIDENCE_OPEN_SHADOW_DEPTH_LIMIT;
};

export type InteractiveSnapshotObservation = {
  elements: RawInteractiveElementObservation[];
  totalInteractiveElements: number;
  shadowRootsTraversed: number;
  shadowDepthBoundReached: boolean;
};

export type SurfaceDescriptorProbeObservation = {
  descriptor: 'prompt_control' | 'settings_control';
  candidateCount: number;
  resolved: boolean;
  agreesWithElements: boolean;
  /** Present only for a uniquely resolved production descriptor. */
  agreementLostToByteCapTrimming?: boolean;
};

export type SurfaceDescriptorProbeEvaluation = Omit<
  SurfaceDescriptorProbeObservation,
  'agreesWithElements'
> & {
  agreesWithElements(elements: readonly SurfaceEvidenceElementObservation[]): boolean;
};

export type SurfaceDescriptorProbeSummary = {
  /** Descriptor queries run after the final elements snapshot and are not atomic with it. */
  ordering: 'after_elements_snapshot';
  atomicWithElements: false;
  descriptors: SurfaceDescriptorProbeObservation[];
};

/**
 * Compares the later production probe with the earlier emitted, sanitized snapshot.
 *
 * This is deliberately observation-only. A mismatch is retained as evidence; it never changes
 * execution resolution or repairs either side of the contradiction.
 */
export function descriptorProbeAgreesWithElements(
  probe: Pick<SurfaceDescriptorProbeObservation, 'candidateCount' | 'resolved'>,
  elements: readonly SurfaceEvidenceElementObservation[],
  matches: (element: SurfaceEvidenceElementObservation) => boolean,
): boolean {
  const compatibleCount = elements.filter(matches).length;
  return compatibleCount === probe.candidateCount && (compatibleCount === 1) === probe.resolved;
}

export type SurfaceEvidenceProbe = {
  pageUrl(): string;
  observe(limit: number): Promise<InteractiveSnapshotObservation>;
  probeDescriptors?(): Promise<SurfaceDescriptorProbeEvaluation[]>;
};

/**
 * Binds the evidence port to exactly one page-side evaluation per observation poll.
 *
 * The callback boundary is explicit so both browser sessions use the same request and E2E tests can
 * prove that one observation invokes the page once rather than once per matching element.
 */
export function createAtomicSurfaceEvidenceProbe(input: {
  pageUrl: () => string;
  evaluateSnapshot: (
    request: InteractiveSnapshotRequest,
  ) => Promise<InteractiveSnapshotObservation>;
  probeDescriptors?: () => Promise<SurfaceDescriptorProbeEvaluation[]>;
}): SurfaceEvidenceProbe {
  const probeDescriptors = input.probeDescriptors;
  return {
    pageUrl: () => input.pageUrl(),
    observe: (limit) =>
      input.evaluateSnapshot({
        kind: 'interactive_snapshot',
        selector: SURFACE_EVIDENCE_INTERACTIVE_SELECTOR,
        limit,
        shadowDepthLimit: SURFACE_EVIDENCE_OPEN_SHADOW_DEPTH_LIMIT,
      }),
    ...(probeDescriptors ? { probeDescriptors: () => probeDescriptors() } : {}),
  };
}

export type SurfaceEvidenceOutcome = 'surface_changed' | 'unresolved';

export type SurfaceEvidenceContext = {
  candidateClassifications?: Array<{
    ordinal: number;
    matchedClassTokens: string[];
    mediaPresent: boolean;
    identityResolved: boolean;
    failureCopy: 'provider_failure' | 'policy_refusal' | null;
  }>;
  provider: string;
  surface: string;
  ladderOutcome: SurfaceEvidenceOutcome;
  /**
   * The durable job the capture belongs to, when there is one (M06-1i §11).
   *
   * It names the file and nothing else. Every diagnosis so far was made by reading this directory in
   * order, and two runs writing the same labels at once would interleave into one unreadable
   * sequence; the job id is what separates them. Absent for captures no job owns — a rehearsal or a
   * read-only observation — whose files keep the old name.
   */
  jobId?: string;
};

export type SurfaceEvidenceSettle = {
  outcome: 'stable' | 'timeout';
  endedBy: 'stable' | 'poll_limit' | 'outer_wall_clock';
  polls: number;
  requiredConsecutivePolls: number;
  elapsedMilliseconds: number;
  pollElapsedMilliseconds: number[];
  pollTimingsTruncated: boolean;
};

export type ExactSurfaceControlDescriptor = {
  role: 'textbox';
  requiredStableAttributes: Readonly<Record<string, string>>;
  accessibleName?: string;
  placeholder?: string;
};

type SurfaceSettingsDescriptorBase = {
  role: 'button';
  requiredPresentAttributes?: readonly string[];
};

export type SurfaceSettingsControlDescriptor =
  | (SurfaceSettingsDescriptorBase & {
      accessibleName: string;
      accessibleNamePattern?: never;
      requiredStableAttributes?: Readonly<Record<string, string>>;
    })
  | (SurfaceSettingsDescriptorBase & {
      accessibleName?: never;
      accessibleNamePattern: RegExp;
      requiredStableAttributes: Readonly<Record<string, string>>;
    });

/** More matches than this is an automatic ambiguity refusal, never an invitation to scan farther. */
export const SURFACE_SETTINGS_CONTROL_CANDIDATE_LIMIT = 16;

export type SurfaceSettingsSkipReason =
  'control_not_configured' | 'control_not_found' | 'control_refused' | 'control_interaction_failed';

export type SurfaceEvidenceRecorder = {
  record(context: SurfaceEvidenceContext, probe: SurfaceEvidenceProbe): Promise<string | undefined>;
  recordSettingsSkip(
    context: SurfaceEvidenceContext,
    pageUrl: string,
    reason: SurfaceSettingsSkipReason,
  ): Promise<string | undefined>;
  recordComposerArmSkip(
    context: SurfaceEvidenceContext,
    pageUrl: string,
    reason: SurfaceComposerArmSkipReason,
  ): Promise<string | undefined>;
};

export type SurfaceComposerArmSkipReason = 'prompt_not_found' | 'interaction_failed';

export type SurfaceEvidenceElementObservation = {
  role: string;
  accessibleName: string;
  placeholder: string;
  stableAttributes: Record<string, string>;
  ancestorSignature?: Array<{ role: string; stableAttributes: Record<string, string> }>;
  interactionType: string;
};

type EvidenceSummary = {
  url: { origin: string; path: string };
  roleCounts: Record<string, number>;
  elementCount: number;
  ladderOutcome: SurfaceEvidenceOutcome;
  elementCap: number;
  elementCapDroppedCount: number;
  byteCap: number;
  byteCapElementsDropped: number;
  ancestorSignaturesDroppedForByteCap: boolean;
  settle: SurfaceEvidenceSettle;
  descriptorProbe: SurfaceDescriptorProbeSummary;
  shadowRootsTraversed: number;
  shadowDepthBoundReached: boolean;
};

type SurfaceEvidenceDocument = {
  candidateClassifications?: Array<{
    ordinal: number;
    matchedClassTokens: string[];
    mediaPresent: boolean;
    identityResolved: boolean;
    failureCopy: 'provider_failure' | 'policy_refusal' | null;
  }>;
  schemaVersion: 3;
  provider: string;
  surface: string;
  capturedAt: string;
  summary: EvidenceSummary;
  elements: SurfaceEvidenceElementObservation[];
};

type SurfaceSettingsSkipDocument = {
  schemaVersion: 3;
  provider: string;
  surface: string;
  capturedAt: string;
  summary: {
    url: { origin: string; path: string };
    ladderOutcome: SurfaceEvidenceOutcome;
    settingsCapture: { outcome: 'skipped'; reason: SurfaceSettingsSkipReason };
  };
};

type SurfaceComposerArmSkipDocument = {
  schemaVersion: 3;
  provider: string;
  surface: string;
  capturedAt: string;
  summary: {
    url: { origin: string; path: string };
    ladderOutcome: SurfaceEvidenceOutcome;
    composerArm: { outcome: 'skipped'; reason: SurfaceComposerArmSkipReason };
  };
};

export type SurfaceEvidencePollScheduler = {
  wait(milliseconds: number): Promise<void>;
};

export type SurfaceEvidenceStoreOptions = {
  clock?: { now(): Date };
  pollScheduler?: SurfaceEvidencePollScheduler;
  /** Injectable terminal sink: tests assert one successful write emits exactly one path. */
  writeLine?: (line: string) => void;
  /** A fixed machine code only. Diagnostic failure cannot alter execution truth. */
  writeFailure?: (code: 'SURFACE_EVIDENCE_WRITE_FAILED') => void;
};

/**
 * Collects, redacts, bounds, and persists observation-only surface evidence.
 *
 * This class has no database port and returns no value that a worker needs in order to classify an
 * execution. A diagnostic write may fail, but that failure is deliberately swallowed after a fixed
 * machine code: whether the provider acted is still determined exclusively by the session outcome.
 */
export class SurfaceEvidenceStore implements SurfaceEvidenceRecorder {
  private readonly root: string;
  private readonly clock: { now(): Date };
  private readonly pollScheduler: SurfaceEvidencePollScheduler;
  private readonly writeLine: (line: string) => void;
  private readonly writeFailure: (code: 'SURFACE_EVIDENCE_WRITE_FAILED') => void;

  public constructor(stateRoot: string, options: SurfaceEvidenceStoreOptions = {}) {
    this.root = path.join(path.resolve(stateRoot), SURFACE_EVIDENCE_DIRECTORY);
    this.clock = options.clock ?? { now: () => new Date() };
    this.pollScheduler =
      options.pollScheduler ??
      ({
        wait: (milliseconds) =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, milliseconds);
          }),
      } satisfies SurfaceEvidencePollScheduler);
    this.writeLine = options.writeLine ?? ((line) => process.stdout.write(`${line}\n`));
    this.writeFailure = options.writeFailure ?? (() => undefined);
  }

  public async record(
    context: SurfaceEvidenceContext,
    probe: SurfaceEvidenceProbe,
  ): Promise<string | undefined> {
    try {
      const settled = await this.settle(probe);
      const capturedAt = this.clock.now().toISOString();
      const url = sanitizeEvidenceUrl(probe.pageUrl());
      const preByteTrimElements = settled.elements;
      let elements = [...preByteTrimElements];
      const descriptorEvaluations = (await probe.probeDescriptors?.()) ?? [];
      let ancestorSignaturesDroppedForByteCap = false;
      let byteCapElementsDropped = 0;
      const rebuild = (): string => {
        const descriptorProbe = summarizeDescriptorProbes(
          descriptorEvaluations,
          preByteTrimElements,
          elements,
        );
        return serialize(
          buildEvidenceDocument(
            context,
            capturedAt,
            url,
            elements,
            settled.elementCapDroppedCount,
            byteCapElementsDropped,
            ancestorSignaturesDroppedForByteCap,
            settled.settle,
            descriptorProbe,
            settled.shadowRootsTraversed,
            settled.shadowDepthBoundReached,
          ),
        );
      };
      let serialized = rebuild();

      // Preserve complete observations before preserving their lowest-value structural detail.
      if (
        Buffer.byteLength(serialized, 'utf8') > SURFACE_EVIDENCE_MAX_OUTPUT_BYTES &&
        elements.some((element) => 'ancestorSignature' in element)
      ) {
        elements = elements.map(omitAncestorSignature);
        ancestorSignaturesDroppedForByteCap = true;
        serialized = rebuild();
      }
      while (
        Buffer.byteLength(serialized, 'utf8') > SURFACE_EVIDENCE_MAX_OUTPUT_BYTES &&
        elements.length > 0
      ) {
        elements.pop();
        byteCapElementsDropped += 1;
        serialized = rebuild();
      }
      if (Buffer.byteLength(serialized, 'utf8') > SURFACE_EVIDENCE_MAX_OUTPUT_BYTES) {
        throw new Error('Bounded surface evidence document exceeded its fixed output limit');
      }

      mkdirSync(this.root, { recursive: true });
      const filePath = this.writeOnce(context, capturedAt, serialized);
      this.writeLine(filePath);
      return filePath;
    } catch {
      this.reportFailure();
      return undefined;
    }
  }

  public async recordSettingsSkip(
    context: SurfaceEvidenceContext,
    pageUrl: string,
    reason: SurfaceSettingsSkipReason,
  ): Promise<string | undefined> {
    try {
      const capturedAt = this.clock.now().toISOString();
      const document: SurfaceSettingsSkipDocument = {
        schemaVersion: 3,
        provider: sanitizeSystemName(context.provider),
        surface: sanitizeSystemName(context.surface),
        capturedAt,
        summary: {
          url: sanitizeEvidenceUrl(pageUrl),
          ladderOutcome: context.ladderOutcome,
          settingsCapture: { outcome: 'skipped', reason },
        },
      };
      const serialized = serialize(document);
      if (Buffer.byteLength(serialized, 'utf8') > SURFACE_EVIDENCE_MAX_OUTPUT_BYTES) {
        throw new Error('Bounded settings-capture skip exceeded its fixed output limit');
      }
      mkdirSync(this.root, { recursive: true });
      const filePath = this.writeOnce(context, capturedAt, serialized);
      this.writeLine(filePath);
      return filePath;
    } catch {
      this.reportFailure();
      return undefined;
    }
  }

  public async recordComposerArmSkip(
    context: SurfaceEvidenceContext,
    pageUrl: string,
    reason: SurfaceComposerArmSkipReason,
  ): Promise<string | undefined> {
    try {
      const capturedAt = this.clock.now().toISOString();
      const document: SurfaceComposerArmSkipDocument = {
        schemaVersion: 3,
        provider: sanitizeSystemName(context.provider),
        surface: sanitizeSystemName(context.surface),
        capturedAt,
        summary: {
          url: sanitizeEvidenceUrl(pageUrl),
          ladderOutcome: context.ladderOutcome,
          composerArm: { outcome: 'skipped', reason },
        },
      };
      const serialized = serialize(document);
      if (Buffer.byteLength(serialized, 'utf8') > SURFACE_EVIDENCE_MAX_OUTPUT_BYTES) {
        throw new Error('Bounded composer-arm skip exceeded its fixed output limit');
      }
      mkdirSync(this.root, { recursive: true });
      const filePath = this.writeOnce(context, capturedAt, serialized);
      this.writeLine(filePath);
      return filePath;
    } catch {
      this.reportFailure();
      return undefined;
    }
  }

  private async settle(probe: SurfaceEvidenceProbe): Promise<{
    elements: SurfaceEvidenceElementObservation[];
    elementCapDroppedCount: number;
    settle: SurfaceEvidenceSettle;
    shadowRootsTraversed: number;
    shadowDepthBoundReached: boolean;
  }> {
    const startedAt = this.clock.now().getTime();
    let previousSignature: string | undefined;
    let consecutiveMatchingPolls = 0;
    const pollElapsedMilliseconds: number[] = [];
    let lastElements: SurfaceEvidenceElementObservation[] = [];
    let lastElementCapDroppedCount = 0;
    let lastShadowRootsTraversed = 0;
    let lastShadowDepthBoundReached = false;

    for (let polls = 1; polls <= SURFACE_EVIDENCE_SETTLE_MAX_POLLS; polls += 1) {
      const elapsedBeforePoll = elapsedSince(this.clock, startedAt);
      if (elapsedBeforePoll >= SURFACE_EVIDENCE_SETTLE_OUTER_TIMEOUT_MILLISECONDS) {
        return {
          elements: lastElements,
          elementCapDroppedCount: lastElementCapDroppedCount,
          shadowRootsTraversed: lastShadowRootsTraversed,
          shadowDepthBoundReached: lastShadowDepthBoundReached,
          settle: {
            outcome: 'timeout',
            endedBy: 'outer_wall_clock',
            polls: polls - 1,
            requiredConsecutivePolls: SURFACE_EVIDENCE_SETTLE_REQUIRED_CONSECUTIVE_POLLS,
            elapsedMilliseconds: elapsedBeforePoll,
            pollElapsedMilliseconds,
            pollTimingsTruncated: polls - 1 > SURFACE_EVIDENCE_MAX_POLL_TIMINGS,
          },
        };
      }
      const pollStartedAt = this.clock.now().getTime();
      const snapshot = await probe.observe(SURFACE_EVIDENCE_MAX_ELEMENTS);
      const pollElapsed = elapsedSince(this.clock, pollStartedAt);
      if (pollElapsedMilliseconds.length < SURFACE_EVIDENCE_MAX_POLL_TIMINGS) {
        pollElapsedMilliseconds.push(pollElapsed);
      }
      const elementCapDroppedCount = Math.max(
        0,
        snapshot.totalInteractiveElements - SURFACE_EVIDENCE_MAX_ELEMENTS,
      );
      const elements = snapshot.elements
        .slice(0, SURFACE_EVIDENCE_MAX_ELEMENTS)
        .map(sanitizeElement);
      lastElements = elements;
      lastElementCapDroppedCount = elementCapDroppedCount;
      lastShadowRootsTraversed = snapshot.shadowRootsTraversed;
      lastShadowDepthBoundReached = snapshot.shadowDepthBoundReached;
      const signature = settleSignature(
        elements,
        elementCapDroppedCount,
        snapshot.shadowRootsTraversed,
        snapshot.shadowDepthBoundReached,
      );
      const elapsedMilliseconds = elapsedSince(this.clock, startedAt);
      // The outer safety stop wins even when this just-completed observation matches the previous
      // signature. Once the hard bound is crossed, neither stability nor the poll limit may
      // reclassify the result.
      if (elapsedMilliseconds >= SURFACE_EVIDENCE_SETTLE_OUTER_TIMEOUT_MILLISECONDS) {
        return {
          elements,
          elementCapDroppedCount,
          shadowRootsTraversed: snapshot.shadowRootsTraversed,
          shadowDepthBoundReached: snapshot.shadowDepthBoundReached,
          settle: {
            outcome: 'timeout',
            endedBy: 'outer_wall_clock',
            polls,
            requiredConsecutivePolls: SURFACE_EVIDENCE_SETTLE_REQUIRED_CONSECUTIVE_POLLS,
            elapsedMilliseconds,
            pollElapsedMilliseconds,
            pollTimingsTruncated: polls > SURFACE_EVIDENCE_MAX_POLL_TIMINGS,
          },
        };
      }
      consecutiveMatchingPolls = previousSignature === signature ? consecutiveMatchingPolls + 1 : 1;
      if (consecutiveMatchingPolls >= SURFACE_EVIDENCE_SETTLE_REQUIRED_CONSECUTIVE_POLLS) {
        return {
          elements,
          elementCapDroppedCount,
          shadowRootsTraversed: snapshot.shadowRootsTraversed,
          shadowDepthBoundReached: snapshot.shadowDepthBoundReached,
          settle: {
            outcome: 'stable',
            endedBy: 'stable',
            polls,
            requiredConsecutivePolls: SURFACE_EVIDENCE_SETTLE_REQUIRED_CONSECUTIVE_POLLS,
            elapsedMilliseconds,
            pollElapsedMilliseconds,
            pollTimingsTruncated: polls > SURFACE_EVIDENCE_MAX_POLL_TIMINGS,
          },
        };
      }
      if (polls === SURFACE_EVIDENCE_SETTLE_MAX_POLLS) {
        return {
          elements,
          elementCapDroppedCount,
          shadowRootsTraversed: snapshot.shadowRootsTraversed,
          shadowDepthBoundReached: snapshot.shadowDepthBoundReached,
          settle: {
            outcome: 'timeout',
            endedBy: 'poll_limit',
            polls,
            requiredConsecutivePolls: SURFACE_EVIDENCE_SETTLE_REQUIRED_CONSECUTIVE_POLLS,
            elapsedMilliseconds,
            pollElapsedMilliseconds,
            pollTimingsTruncated: polls > SURFACE_EVIDENCE_MAX_POLL_TIMINGS,
          },
        };
      }
      previousSignature = signature;
      await this.pollScheduler.wait(SURFACE_EVIDENCE_SETTLE_INTERVAL_MILLISECONDS);
    }

    throw new Error('Surface evidence settle poll bound was not enforced');
  }

  private reportFailure(): void {
    // Persisted diagnostics are useful observations, never execution truth. In particular, an
    // unwritable diagnostics directory must not turn a definite provider observation into an
    // exception that the worker would classify differently.
    try {
      this.writeFailure('SURFACE_EVIDENCE_WRITE_FAILED');
    } catch {
      // Even a diagnostic reporter supplied by a later composition cannot become execution truth.
      // There is intentionally no second escalation channel from this boundary.
    }
  }

  private writeOnce(
    context: SurfaceEvidenceContext,
    capturedAt: string,
    serialized: string,
  ): string {
    const stem = [
      safeFilePart(context.provider),
      ...(context.jobId === undefined ? [] : [safeFilePart(context.jobId)]),
      safeFilePart(context.surface),
      capturedAt.replaceAll(':', '-').replaceAll('.', '-'),
    ].join('--');
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const suffix = attempt === 0 ? '' : `--${String(attempt)}`;
      const candidate = path.join(this.root, `${stem}${suffix}.json`);
      try {
        writeFileSync(candidate, serialized, { encoding: 'utf8', flag: 'wx' });
        return candidate;
      } catch (error) {
        if (!isAlreadyExists(error)) throw error;
      }
    }
    throw new Error('Surface evidence filename collision limit reached');
  }
}

function summarizeDescriptorProbes(
  evaluations: readonly SurfaceDescriptorProbeEvaluation[],
  preByteTrimElements: readonly SurfaceEvidenceElementObservation[],
  emittedElements: readonly SurfaceEvidenceElementObservation[],
): SurfaceDescriptorProbeSummary {
  return {
    ordering: 'after_elements_snapshot',
    atomicWithElements: false,
    descriptors: evaluations.map((evaluation) => {
      const agreesWithElements = evaluation.agreesWithElements(emittedElements);
      return {
        descriptor: evaluation.descriptor,
        candidateCount: evaluation.candidateCount,
        resolved: evaluation.resolved,
        agreesWithElements,
        ...(evaluation.resolved
          ? {
              agreementLostToByteCapTrimming:
                evaluation.agreesWithElements(preByteTrimElements) && !agreesWithElements,
            }
          : {}),
      };
    }),
  };
}

function omitAncestorSignature(
  element: SurfaceEvidenceElementObservation,
): SurfaceEvidenceElementObservation {
  return {
    role: element.role,
    accessibleName: element.accessibleName,
    placeholder: element.placeholder,
    stableAttributes: element.stableAttributes,
    interactionType: element.interactionType,
  };
}

export type SurfaceSettingsControl = {
  role: string;
  accessibleName: string;
  stableAttributes: Record<string, string>;
  click(): Promise<void>;
};

export type ExactSurfaceControlObservation = {
  role: string;
  accessibleName: string;
  placeholder: string;
  stableAttributes: Record<string, string>;
};

export type SurfaceSettingsCapturePort = {
  locate(descriptor: SurfaceSettingsControlDescriptor): Promise<{
    controls: SurfaceSettingsControl[];
    truncated: boolean;
  }>;
  pressEscape(): Promise<void>;
  probe: SurfaceEvidenceProbe;
};

export type SurfaceSettingsCaptureResult =
  | { outcome: 'disabled' }
  | { outcome: 'captured'; filePath?: string }
  | { outcome: 'skipped'; reason: SurfaceSettingsSkipReason; filePath?: string };

const CONSEQUENTIAL_CONTROL_NAME = /(?:generate|create|submit|send)/iu;

/** Matches only the descriptor's role, name form, and complete required stable-attribute set. */
export function matchesSettingsControlDescriptor(
  control: Pick<SurfaceSettingsControl, 'role' | 'accessibleName' | 'stableAttributes'>,
  descriptor: SurfaceSettingsControlDescriptor,
): boolean {
  if (control.role !== descriptor.role) return false;
  for (const [key, expected] of Object.entries(descriptor.requiredStableAttributes ?? {})) {
    if (control.stableAttributes[key]?.trim().toLowerCase() !== expected) return false;
  }
  for (const key of descriptor.requiredPresentAttributes ?? []) {
    if (!(key in control.stableAttributes)) return false;
  }
  if ('accessibleName' in descriptor && descriptor.accessibleName !== undefined) {
    return (
      normalizeAccessibleName(control.accessibleName) ===
      normalizeAccessibleName(descriptor.accessibleName)
    );
  }
  if (
    control.accessibleName.length > SURFACE_EVIDENCE_MAX_FIELD_LENGTH ||
    /[\r\n]/u.test(control.accessibleName)
  ) {
    return false;
  }
  descriptor.accessibleNamePattern.lastIndex = 0;
  return descriptor.accessibleNamePattern.test(normalizeAccessibleName(control.accessibleName));
}

/** Exact observed bindings fail closed on role, name, and every required stable attribute. */
export function matchesExactSurfaceControlDescriptor(
  control: ExactSurfaceControlObservation,
  descriptor: ExactSurfaceControlDescriptor,
): boolean {
  if (control.role !== descriptor.role) return false;
  if (
    descriptor.accessibleName !== undefined &&
    normalizeAccessibleName(control.accessibleName) !==
      normalizeAccessibleName(descriptor.accessibleName)
  ) {
    return false;
  }
  if (
    descriptor.placeholder !== undefined &&
    sanitizeCapturedString(control.placeholder) !== sanitizeCapturedString(descriptor.placeholder)
  ) {
    return false;
  }
  return Object.entries(descriptor.requiredStableAttributes).every(([key, expected]) => {
    const observed = control.stableAttributes[key];
    if (observed === undefined) return false;
    // `class` is a token set, not a value, and treating it as a value made the binding depend on
    // transient state. MACHINE-OBSERVED, 2026-09-04: the live composer carries `class="ProseMirror"`
    // until it has focus and `class="ProseMirror ProseMirror-focused"` afterwards. A whole-attribute
    // comparison therefore resolved the composer before anything was typed and stopped resolving it
    // immediately after — which is exactly how the first paid run failed, at the read-back that
    // exists to prove the prompt arrived.
    //
    // Token membership is the correct reading and it is not a relaxation: the descriptor still names
    // one exact allowlisted token, `ProseMirror-focused` is a different token and does not satisfy
    // it, a bare contenteditable still fails, and the caller still requires exactly one match.
    if (key === 'class') {
      return observed.split(/\s+/u).some((token) => token.trim().toLowerCase() === expected);
    }
    return observed.trim().toLowerCase() === expected;
  });
}

/** Returns a control only when one and exactly one final observation satisfies the descriptor. */
export function selectUniqueExactSurfaceControl<T extends ExactSurfaceControlObservation>(
  controls: readonly T[],
  descriptor: ExactSurfaceControlDescriptor,
): T | undefined {
  const matches = controls.filter((control) =>
    matchesExactSurfaceControlDescriptor(control, descriptor),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/** One descriptor match, with a second fail-closed guard over the resolved live name. */
export function isAllowedSettingsControl(
  control: Pick<SurfaceSettingsControl, 'role' | 'accessibleName' | 'stableAttributes'>,
  descriptor: SurfaceSettingsControlDescriptor,
): boolean {
  return (
    matchesSettingsControlDescriptor(control, descriptor) &&
    !CONSEQUENTIAL_CONTROL_NAME.test(control.accessibleName)
  );
}

/**
 * Runs the optional settings pass through narrow browser callbacks.
 *
 * This function can express one exact click and one Escape only. It has no text-entry, upload,
 * submit, or arbitrary-keyboard port. A provider may supply only its fixed source-owned exact or
 * pattern descriptor; no request input can construct one.
 */
export async function captureSettingsEvidence(input: {
  enabled: boolean;
  descriptor?: SurfaceSettingsControlDescriptor;
  context: Omit<SurfaceEvidenceContext, 'surface'>;
  recorder: SurfaceEvidenceRecorder;
  port: SurfaceSettingsCapturePort;
}): Promise<SurfaceSettingsCaptureResult> {
  if (!input.enabled) return { outcome: 'disabled' };
  const context: SurfaceEvidenceContext = { ...input.context, surface: 'compose_settings' };
  const skip = async (reason: SurfaceSettingsSkipReason): Promise<SurfaceSettingsCaptureResult> => {
    const filePath = await input.recorder.recordSettingsSkip(
      context,
      input.port.probe.pageUrl(),
      reason,
    );
    return { outcome: 'skipped', reason, ...(filePath ? { filePath } : {}) };
  };

  if (!input.descriptor) return skip('control_not_configured');
  const descriptor = input.descriptor;

  let located: { controls: SurfaceSettingsControl[]; truncated: boolean };
  try {
    located = await input.port.locate(descriptor);
  } catch {
    return await skip('control_interaction_failed');
  }
  if (located.truncated) return skip('control_not_found');
  const matches = located.controls.filter((control) =>
    matchesSettingsControlDescriptor(control, descriptor),
  );
  if (matches.length !== 1) return skip('control_not_found');
  const control = matches[0];
  if (!control) return skip('control_not_found');
  if (!isAllowedSettingsControl(control, descriptor)) return skip('control_refused');

  let interactionAttempted = false;
  try {
    interactionAttempted = true;
    await control.click();
    const filePath = await input.recorder.record(context, input.port.probe);
    return { outcome: 'captured', ...(filePath ? { filePath } : {}) };
  } catch {
    return await skip('control_interaction_failed');
  } finally {
    if (interactionAttempted) await input.port.pressEscape().catch(() => undefined);
  }
}

function buildEvidenceDocument(
  context: SurfaceEvidenceContext,
  capturedAt: string,
  url: { origin: string; path: string },
  elements: SurfaceEvidenceElementObservation[],
  elementCapDroppedCount: number,
  byteCapElementsDropped: number,
  ancestorSignaturesDroppedForByteCap: boolean,
  settle: SurfaceEvidenceSettle,
  descriptorProbe: SurfaceDescriptorProbeSummary,
  shadowRootsTraversed: number,
  shadowDepthBoundReached: boolean,
): SurfaceEvidenceDocument {
  return {
    ...(context.candidateClassifications
      ? {
          candidateClassifications: context.candidateClassifications.slice(0, 4).map((item) => ({
            ordinal: Number.isInteger(item.ordinal) ? item.ordinal : 0,
            // These tokens have already been selected from the adapter's closed classifier vocabulary.
            // Keep the matched values themselves so evidence can explain the classification; generic
            // words such as "generating" are not the provider class tokens that made the decision.
            matchedClassTokens: item.matchedClassTokens
              .map((token) => sanitizeCapturedString(token))
              .filter(Boolean)
              .slice(0, 8),
            mediaPresent: item.mediaPresent,
            identityResolved: item.identityResolved,
            failureCopy:
              item.failureCopy === 'policy_refusal' || item.failureCopy === 'provider_failure'
                ? item.failureCopy
                : null,
          })),
        }
      : {}),
    schemaVersion: 3,
    provider: sanitizeSystemName(context.provider),
    surface: sanitizeSystemName(context.surface),
    capturedAt,
    summary: {
      url,
      roleCounts: tallyRoles(elements),
      elementCount: elements.length,
      ladderOutcome: context.ladderOutcome,
      elementCap: SURFACE_EVIDENCE_MAX_ELEMENTS,
      elementCapDroppedCount,
      byteCap: SURFACE_EVIDENCE_MAX_OUTPUT_BYTES,
      byteCapElementsDropped,
      ancestorSignaturesDroppedForByteCap,
      settle,
      descriptorProbe,
      shadowRootsTraversed,
      shadowDepthBoundReached,
    },
    elements,
  };
}

function tallyRoles(elements: SurfaceEvidenceElementObservation[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const element of elements) counts[element.role] = (counts[element.role] ?? 0) + 1;
  return Object.fromEntries(
    Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)),
  );
}

function settleSignature(
  elements: SurfaceEvidenceElementObservation[],
  elementCapDroppedCount: number,
  shadowRootsTraversed: number,
  shadowDepthBoundReached: boolean,
): string {
  return JSON.stringify({
    elementCapDroppedCount,
    shadowRootsTraversed,
    shadowDepthBoundReached,
    elements: elements.map((element) => [
      element.role,
      element.accessibleName,
      element.placeholder,
      element.interactionType,
      element.stableAttributes,
    ]),
  });
}

function elapsedSince(clock: { now(): Date }, startedAt: number): number {
  return Math.max(0, clock.now().getTime() - startedAt);
}

/**
 * Browser-evaluated observation function shared by the offline and attached-Chrome sessions.
 *
 * Keep it self-contained: Playwright serializes this function into the page, so every helper and
 * allowlist it uses is declared inside the body. It never reads `innerHTML`, ids, classes, arbitrary
 * data attributes, or a DOM path. IDs are consulted only in memory to resolve accessible labels.
 */
export function observeInteractiveElement(
  element: EvidenceDomElement,
): RawInteractiveElementObservation;
export function observeInteractiveElement(
  request: InteractiveSnapshotRequest,
): InteractiveSnapshotObservation;
export function observeInteractiveElement(
  input: EvidenceDomElement | InteractiveSnapshotRequest,
): RawInteractiveElementObservation | InteractiveSnapshotObservation {
  if ((input as InteractiveSnapshotRequest).kind === 'interactive_snapshot') {
    const request = input as InteractiveSnapshotRequest;
    const pageDocument = (globalThis as unknown as { document: EvidenceDomDocument }).document;
    const fixedNodes: EvidenceDomElement[] = [];
    const visited = new Set<EvidenceDomElement>();
    let shadowRootsTraversed = 0;
    let shadowDepthBoundReached = false;

    /**
     * Deterministic pre-order structural walk: visit the element, then its open shadow descendants,
     * then its light-DOM children. Shadow descendants therefore appear at their host position while
     * light-DOM matches retain their original relative order. Slots are not followed as a composed
     * tree; their assigned light-DOM nodes are visited through their one structural parent. The
     * identity set is a second guard that makes one DOM node observable at most once.
     */
    const visit = (element: EvidenceDomElement, shadowDepth: number): void => {
      if (visited.has(element)) return;
      visited.add(element);
      if (element.matches(request.selector)) fixedNodes.push(element);

      const shadowRoot = element.shadowRoot;
      if (shadowRoot) {
        if (shadowDepth < request.shadowDepthLimit) {
          shadowRootsTraversed += 1;
          for (const child of Array.from(shadowRoot.children)) visit(child, shadowDepth + 1);
        } else {
          // True only because another reachable open root exists beyond the permitted crossings.
          shadowDepthBoundReached = true;
        }
      }
      for (const child of Array.from(element.children)) visit(child, shadowDepth);
    };

    visit(pageDocument.documentElement, 0);
    const boundedNodes = fixedNodes.slice(0, Math.max(0, request.limit));
    return {
      elements: boundedNodes.map((node) => observeInteractiveElement(node)),
      totalInteractiveElements: fixedNodes.length,
      shadowRootsTraversed,
      shadowDepthBoundReached,
    };
  }
  const element = input as EvidenceDomElement;
  const elementAttributeNames = [
    'aria-checked',
    'aria-disabled',
    'aria-expanded',
    'aria-haspopup',
    'aria-multiline',
    'aria-required',
    'contenteditable',
    'class',
    'role',
    'type',
  ];
  const ancestorAttributeNames = ['aria-modal', 'aria-orientation', 'role'];
  const structuralContainers = new Set(['FORM', 'MAIN', 'NAV', 'SECTION', 'ASIDE', 'DIALOG']);

  const attributesFrom = (node: EvidenceDomElement, names: string[]): Record<string, string> => {
    const attributes: Record<string, string> = {};
    for (const name of names) {
      const value = node.getAttribute(name);
      if (value !== null) attributes[name] = value;
    }
    return attributes;
  };
  const roleFor = (node: EvidenceDomElement): string => {
    const explicit = node.getAttribute('role');
    if (explicit) return explicit;
    const tag = node.tagName.toUpperCase();
    const type = (node.getAttribute('type') ?? '').toLowerCase();
    if (tag === 'BUTTON') return 'button';
    if (tag === 'A') return 'link';
    if (tag === 'SELECT') return 'combobox';
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'INPUT') {
      if (type === 'checkbox' || type === 'radio') return type;
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      if (type === 'search') return 'searchbox';
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      return 'textbox';
    }
    return node.getAttribute('contenteditable') === 'true' ? 'textbox' : 'other';
  };
  const interactionFor = (role: string): string => {
    if (role === 'textbox' || role === 'searchbox' || role === 'spinbutton') return 'fill';
    if (role === 'combobox' || role === 'option') return 'select';
    if (role === 'checkbox' || role === 'radio' || role === 'switch') return 'toggle';
    return 'click';
  };
  /**
   * ARIA roles whose element contents are a value, not an accessible-name source. Keeping this set
   * explicit prevents a textbox value from being reported as a queryable name again.
   */
  const VALUE_BEARING_CONTROL_ROLES = new Set(['textbox', 'searchbox', 'spinbutton', 'combobox']);
  const accessibleNameFor = (node: EvidenceDomElement, computedRole: string): string => {
    const ariaLabel = node.getAttribute('aria-label');
    if (ariaLabel) return ariaLabel;
    const labelledBy = node.getAttribute('aria-labelledby');
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/u)
        .map((id) => node.ownerDocument.getElementById(id)?.textContent ?? '')
        .join(' ')
        .trim();
      if (text) return text;
    }
    const id = node.getAttribute('id');
    if (id) {
      const labels = node.ownerDocument.querySelectorAll('label');
      for (const label of Array.from(labels)) {
        if (label?.getAttribute('for') === id) return (label.textContent ?? '').trim();
      }
    }
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      if (parent.tagName.toUpperCase() === 'LABEL') return (parent.textContent ?? '').trim();
    }
    return VALUE_BEARING_CONTROL_ROLES.has(computedRole) ? '' : (node.textContent ?? '').trim();
  };
  const placeholderFor = (node: EvidenceDomElement): string =>
    node.getAttribute('aria-placeholder') ?? node.getAttribute('placeholder') ?? '';

  const role = roleFor(element);
  const ancestorSignature: RawAncestorObservation[] = [];
  for (
    let node = element.parentElement;
    node && ancestorSignature.length < 3;
    node = node.parentElement
  ) {
    const explicitRole = node.getAttribute('role');
    if (explicitRole || structuralContainers.has(node.tagName.toUpperCase())) {
      ancestorSignature.unshift({
        role: explicitRole ?? node.tagName.toLowerCase(),
        stableAttributes: attributesFrom(node, ancestorAttributeNames),
      });
    }
  }
  return {
    role,
    accessibleName: accessibleNameFor(element, role),
    placeholder: placeholderFor(element),
    stableAttributes: attributesFrom(element, elementAttributeNames),
    ancestorSignature,
    interactionType: interactionFor(role),
  };
}

type EvidenceDomDocument = {
  readonly documentElement: EvidenceDomElement;
  getElementById(id: string): EvidenceDomElement | null;
  querySelectorAll(selector: string): ArrayLike<EvidenceDomElement>;
};

type EvidenceDomShadowRoot = {
  readonly children: ArrayLike<EvidenceDomElement>;
};

export type EvidenceDomElement = {
  readonly children: ArrayLike<EvidenceDomElement>;
  getAttribute(name: string): string | null;
  matches(selector: string): boolean;
  readonly ownerDocument: EvidenceDomDocument;
  readonly parentElement: EvidenceDomElement | null;
  readonly shadowRoot: EvidenceDomShadowRoot | null;
  readonly tagName: string;
  readonly textContent: string | null;
};

/** Canonical whitespace representation shared by evidence and descriptor matching. */
export function normalizeAccessibleName(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

export function sanitizeCapturedString(value: string): string {
  const normalized = normalizeAccessibleName(value);
  if (normalized === '') return '';
  if (EMAIL_SHAPE.test(normalized)) return '[redacted:email]';
  if (TOKEN_SHAPE.test(normalized)) return '[redacted:token]';
  if (URL_SHAPE.test(normalized)) return '[redacted:url]';
  if (UUID_IDENTIFIER_SHAPE.test(normalized)) return '[redacted:identifier]';
  if (OPAQUE_SECRET_SHAPES.some((shape) => shape.test(normalized))) return '[redacted:token]';
  if (IDENTIFIER_SHAPE.test(normalized)) return '[redacted:identifier]';
  if (normalized.length > SURFACE_EVIDENCE_MAX_FIELD_LENGTH) return '[redacted:long_text]';
  return normalized;
}

/**
 * Every string inside a structure, redacted by the same shape rules the evidence fields use.
 *
 * Used where a structure is built out of **captured** material, so that a nested string cannot
 * escape the shape rules by being one level further down than the field-by-field sanitizer looks.
 *
 * Deliberately not applied to whole durable documents: a journal record's request id and its
 * configuration digest are machine identities that must round-trip, and redacting those would make
 * the file unreadable by the code that wrote it. What keeps a credential out of those files is that
 * nothing which writes them can reach one — see `tests/unit/m05-service-token-boundary.test.ts`.
 */
export function redactCapturedStructure<T>(value: T): T {
  if (typeof value === 'string') return sanitizeCapturedString(value) as unknown as T;
  if (Array.isArray(value)) {
    return (value as unknown[]).map((entry) => redactCapturedStructure(entry)) as T;
  }
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (isForbiddenPayloadKey(key)) continue;
      result[key] = redactCapturedStructure(entry);
    }
    return result as T;
  }
  return value;
}

export function sanitizeEvidenceUrl(raw: string): { origin: string; path: string } {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { origin: '[redacted:invalid_url]', path: '/' };
  }
  const segments = parsed.pathname
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(sanitizePathSegment);
  return { origin: parsed.origin, path: segments.length === 0 ? '/' : `/${segments.join('/')}` };
}

function sanitizePathSegment(raw: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return ':opaque';
  }
  if (
    EMAIL_SHAPE.test(decoded) ||
    TOKEN_SHAPE.test(decoded) ||
    IDENTIFIER_SHAPE.test(decoded) ||
    /^\d+$/u.test(decoded) ||
    /^(?=.*[a-z])(?=.*\d)[a-z0-9_-]{12,}$/iu.test(decoded) ||
    decoded.length > 32
  ) {
    return ':id';
  }
  return /^[a-z][a-z0-9_-]{0,31}$/iu.test(decoded) ? decoded : ':opaque';
}

function sanitizeElement(raw: RawInteractiveElementObservation): SurfaceEvidenceElementObservation {
  return {
    role: sanitizeRole(raw.role),
    accessibleName: sanitizeCapturedString(raw.accessibleName),
    placeholder: sanitizeCapturedString(raw.placeholder),
    stableAttributes: sanitizeAttributes(raw.stableAttributes, ELEMENT_STABLE_ATTRIBUTES),
    ancestorSignature: raw.ancestorSignature.slice(-3).map((ancestor) => ({
      role: sanitizeStructuralRole(ancestor.role),
      stableAttributes: sanitizeAttributes(ancestor.stableAttributes, ANCESTOR_STABLE_ATTRIBUTES),
    })),
    interactionType: sanitizeInteractionType(raw.interactionType),
  };
}

function sanitizeAttributes(
  raw: Record<string, string>,
  allowlist: readonly string[],
): Record<string, string> {
  const allowed = new Set(allowlist);
  return Object.fromEntries(
    Object.entries(raw)
      .filter(
        ([key, value]) =>
          allowed.has(key) &&
          !isForbiddenPayloadKey(key) &&
          (key !== 'class' || value.split(/\s+/u).includes('ProseMirror')),
      )
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => [
        key,
        sanitizeStableAttributeValue(key, key === 'class' ? 'prosemirror' : value),
      ]),
  );
}

function sanitizeStableAttributeValue(key: string, raw: string): string {
  const normalized = raw.toLowerCase().trim();
  return STABLE_ATTRIBUTE_VALUES[key]?.includes(normalized)
    ? normalized
    : '[redacted:unrecognized]';
}

function sanitizeRole(raw: string): string {
  return (INTERACTIVE_ROLES as readonly string[]).includes(raw) ? raw : 'other';
}

function sanitizeStructuralRole(raw: string): string {
  const normalized = raw.toLowerCase();
  return [
    'aside',
    'dialog',
    'form',
    'group',
    'main',
    'navigation',
    'nav',
    'region',
    'section',
  ].includes(normalized)
    ? normalized
    : 'container';
}

function sanitizeInteractionType(raw: string): string {
  return ['click', 'fill', 'select', 'toggle'].includes(raw) ? raw : 'click';
}

function sanitizeSystemName(raw: string): string {
  return /^[a-z0-9._-]{1,64}$/iu.test(raw) ? raw : 'unknown';
}

function safeFilePart(raw: string): string {
  const safe = raw.replace(/[^a-z0-9._-]+/giu, '_').slice(0, 64);
  return safe.length > 0 ? safe : 'unknown';
}

/**
 * The one place an evidence document becomes bytes on disk, and therefore the one place the
 * shape rules are applied to the whole document rather than field by field (KI-132).
 *
 * Every captured field is already sanitized where it is read. This is the boundary that does not
 * depend on that having been remembered.
 */
function serialize(
  document: SurfaceEvidenceDocument | SurfaceSettingsSkipDocument | SurfaceComposerArmSkipDocument,
): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'EEXIST'
  );
}
