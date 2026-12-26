export type GoogleFlowProviderLifecycle =
  'submitted' | 'processing' | 'completed' | 'rejected' | 'uncertain';

/**
 * The provider-authored class tokens a tile carries **while it is still becoming a result**.
 *
 * MACHINE-OBSERVED, 2026-09-05, across one complete zero-cost x2 video generation sampled every
 * ~1.4 s from the Create click to five minutes past completion:
 *
 * | phase       | at      | provider markup                                       | media element |
 * | ----------- | ------- | ----------------------------------------------------- | ------------- |
 * | placeholder | +1.0 s  | `perlin-container`, `perlin-layer*`, `reuse-button`   | none          |
 * | processing  | +12.4 s | the same, plus `loading-percentage`                   | none          |
 * | settling    | +49.5 s | the same, plus `thumbnail` and a **transient** poster | `img`         |
 * | completed   | +54.2 s | no `perlin-*`, no `loading-percentage`; final poster   | `img`         |
 *
 * The settling row is why this list exists. A tile acquires a poster **before** it stops being a
 * placeholder, and that first poster is not the one it keeps: the identity read at +49.5 s differed
 * from the identity the same tile held from +54.2 s onwards and for every one of the next 120
 * samples. Reading identity from a tile in that state is how a run attributes a result to a URL that
 * no longer exists moments later.
 */
export const GOOGLE_FLOW_GENERATING_TILE_CLASS_TOKENS = [
  'perlin-container',
  'perlin-layer',
  'perlin-layer-1',
  'perlin-layer-2',
  'loading-percentage',
  'always-show-tile-details',
] as const;

export type GoogleFlowResultInventoryItem = {
  providerResultId: string;
  imageReady: boolean;
  videoReady: boolean;
  /**
   * Whether this tile has finished becoming itself, and may therefore be asked for its identity.
   *
   * Fail-closed: a tile is settled only when the provider's own generating markup is absent **and**
   * it carries a media element to take an identity from. An unreadable tile is not settled.
   */
  settled: boolean;
  /** The provider's own media UUID when it renders one. Absent on video tiles; never synthesized. */
  providerMediaId?: string;
  /** Positive proof from a settled flow-image-tile, never a thumbnail fallback. */
  providerTypedImage?: true;
  /** Requires this exact typed identity to remain present through final pre-Create read-back. */
  canonicalImageReference?: true;
};

export type GoogleFlowResultInventory = {
  /**
   * Which page session this observation was read in. Zero is the session that clicked Create.
   *
   * The field exists so that "identities observed before a reload and after a reload are never
   * comparable" is a property every comparison can check, rather than a rule every caller has to
   * remember. A reload replaces the page's JavaScript context, and with it every provider
   * presentation URL the grid was rendering; a set difference taken across that boundary is not a
   * set difference, it is two different vocabularies subtracted from each other. That is how two
   * paid runs each attributed an earlier free video to a job that never produced it.
   */
  pageSessionOrdinal: number;
  items: GoogleFlowResultInventoryItem[];
  rejectedCount: number;
  /**
   * How many tiles are currently mid-generation.
   *
   * Corroboration, and a guard: a grid that grows more generating tiles than this job asked for is
   * a grid with somebody else's generation in it, and attribution refuses rather than guessing which
   * results are ours.
   */
  generatingCount: number;
  /** Whether this read covered the rendered DOM range it observed, within the named read bound. */
  readComplete: boolean;
  /** A rendered DOM census does not establish coverage of Flow's virtualized result inventory. */
  inventoryCoverage: 'full' | 'window_or_unknown';
  renderedTileCount?: number;
  legacyTileCount?: number;
  readWindow?: number;
  /** Settled canonical identities in DOM order, used only to prove insertion before a read window. */
  orderedIds?: string[];
  /**
   * Whether the production DOM read accounted for every relevant rendered tile it observed.
   *
   * Older fixtures omit this field and therefore describe a valid synthetic read. Production
   * always supplies it. A tile with media that cannot be canonicalised, or two current tiles that
   * collapse to one identity, makes the read invalid instead of disappearing from the inventory.
   */
  readDiagnostics?: GoogleFlowInventoryReadDiagnostics;
};

export type GoogleFlowInventoryReadDiagnostics = {
  observedRelevantCount: number;
  uncanonicalisableCount: number;
  ambiguousIdentityCount: number;
  unsettledRelevantCount: number;
};

export type GoogleFlowPrecreateRefusalReason =
  'reference_not_settled' | 'identity_not_canonicalisable' | 'reconciliation_bound_exhausted';

export type GoogleFlowPrecreateAbsorbInput = {
  createAttempted: boolean;
  inventoryReadValid: boolean;
  identityCanonicalisable: boolean;
  identitySettled: boolean;
  consequentialSubmissionStarted: boolean;
};

/** The five-condition Phase-2 rule for absorbing an identity observed before Create. */
export function canAbsorbGoogleFlowPrecreateIdentity(
  input: GoogleFlowPrecreateAbsorbInput,
): boolean {
  return (
    !input.createAttempted &&
    input.inventoryReadValid &&
    input.identityCanonicalisable &&
    input.identitySettled &&
    !input.consequentialSubmissionStarted
  );
}

export type GoogleFlowInventoryAttribution =
  | { kind: 'none'; newResultCount: 0 }
  | { kind: 'ambiguous'; newResultCount: number }
  | { kind: 'window_unprovable'; newResultCount: number }
  /** The two observations belong to different page sessions and are not comparable at all. */
  | { kind: 'cross_page_session'; newResultCount: 0 }
  | {
      kind: 'attributed';
      newResultCount: number;
      results: Array<{ providerResultId: string; mediaReady: boolean }>;
    };

export type GoogleFlowLifecycleTransition = {
  state: GoogleFlowProviderLifecycle;
  elapsedMilliseconds: number;
  providerResultId?: string;
  providerResultIds?: string[];
};

export const GOOGLE_FLOW_PROVIDER_RESULT_ID =
  /^(?:fe_id_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|flow_media_id_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|flow_media_sha256_[0-9a-f]{64})$/u;

export function isGoogleFlowProviderResultId(value: string): boolean {
  return GOOGLE_FLOW_PROVIDER_RESULT_ID.test(value);
}

/**
 * Whether a tile has finished becoming itself.
 *
 * Pure, so the rule can be exercised without a browser, and stated once so the DOM reader and the
 * attribution cannot disagree about it. See {@link GOOGLE_FLOW_GENERATING_TILE_CLASS_TOKENS}.
 */
export function isSettledProviderResultTile(input: {
  classTokens: readonly string[];
  hasMedia: boolean;
}): boolean {
  if (!input.hasMedia) return false;
  const tokens = new Set(input.classTokens);
  return !GOOGLE_FLOW_GENERATING_TILE_CLASS_TOKENS.some((token) => tokens.has(token));
}

/** Whether a tile is currently mid-generation: the provider's own generating markup is present. */
export function isGeneratingProviderResultTile(classTokens: readonly string[]): boolean {
  const tokens = new Set(classTokens);
  return GOOGLE_FLOW_GENERATING_TILE_CLASS_TOKENS.some((token) => tokens.has(token));
}

/**
 * The settled, identity-bearing tiles of one observation, keyed by provider identity.
 *
 * Unsettled tiles are dropped rather than counted, because an identity read from one is not an
 * identity: it is a value that tile is about to stop having.
 */
function normalizedInventory(
  inventory: GoogleFlowResultInventory,
): Map<string, GoogleFlowResultInventoryItem> {
  const normalized = new Map<string, GoogleFlowResultInventoryItem>();
  for (const item of inventory.items) {
    if (!item.settled) continue;
    if (!isGoogleFlowProviderResultId(item.providerResultId)) continue;
    const current = normalized.get(item.providerResultId);
    normalized.set(item.providerResultId, {
      providerResultId: item.providerResultId,
      imageReady: (current?.imageReady ?? false) || item.imageReady,
      videoReady: (current?.videoReady ?? false) || item.videoReady,
      settled: true,
      ...(item.providerMediaId ? { providerMediaId: item.providerMediaId } : {}),
    });
  }
  return normalized;
}

/** A production read is valid only when every relevant rendered item received one canonical name. */
export function googleFlowInventoryReadIsValid(inventory: GoogleFlowResultInventory): boolean {
  const diagnostics = inventory.readDiagnostics;
  return (
    diagnostics === undefined ||
    (diagnostics.uncanonicalisableCount === 0 && diagnostics.ambiguousIdentityCount === 0)
  );
}

export type GoogleFlowPrecreateTransition = {
  valid: boolean;
  windowUnprovable?: boolean;
  additions: GoogleFlowResultInventoryItem[];
  removals: string[];
  replacementShapedChurn: boolean;
  unsettledRelevantCount: number;
};

/**
 * Classifies one canonical production-inventory transition before Create.
 *
 * `additions = settled(current) - monotonicKnown`; `removals = settled(previous) -
 * settled(current)`. A remove-plus-add is named explicitly because that was the historical poster /
 * inline-video identity hazard. A short unknown window without a cohort may remain stable or gain
 * this job's settled references, but cannot interpret any other provider transition.
 */
export function classifyGoogleFlowPrecreateTransition(
  previous: GoogleFlowResultInventory,
  current: GoogleFlowResultInventory,
  monotonicKnown: ReadonlySet<string>,
  ownedReferenceIds: ReadonlySet<string> = new Set(),
): GoogleFlowPrecreateTransition {
  const previousItems = normalizedInventory(previous);
  const currentItems = normalizedInventory(current);
  const additions = [...currentItems.values()]
    .filter((item) => !monotonicKnown.has(item.providerResultId))
    .sort((left, right) => left.providerResultId.localeCompare(right.providerResultId));
  const removals = [...previousItems.keys()]
    .filter((identity) => !currentItems.has(identity))
    .sort();
  const shortUnknownWindow =
    !googleFlowInventoriesHaveFullCoverage(previous, current) &&
    (previous.orderedIds?.length ?? 0) < GOOGLE_FLOW_WINDOW_ANCHOR_LENGTH;
  const baselineOrder = previous.orderedIds;
  const currentOrder = current.orderedIds;
  const unexplainedNewIdentity = [...currentItems.keys()].some(
    (identity) => !previousItems.has(identity) && !ownedReferenceIds.has(identity),
  );
  const comparableCurrentOrder = currentOrder?.filter(
    (identity) => !ownedReferenceIds.has(identity) || baselineOrder?.includes(identity),
  );
  const shortWindowChanged =
    shortUnknownWindow &&
    (baselineOrder === undefined ||
      currentOrder === undefined ||
      removals.length > 0 ||
      unexplainedNewIdentity ||
      comparableCurrentOrder?.length !== baselineOrder.length ||
      baselineOrder.some((identity, index) => comparableCurrentOrder?.[index] !== identity));
  const windowUnprovable =
    shortWindowChanged ||
    (additions.length > 0 &&
      !googleFlowWindowFrontInsertionIsProven(
        previous,
        current,
        new Set(additions.map((item) => item.providerResultId)),
      ));
  const unsettledFromItems = current.items.filter((item) => !item.settled).length;
  const unsettledRelevantCount = Math.max(
    current.generatingCount,
    current.readDiagnostics?.unsettledRelevantCount ?? unsettledFromItems,
  );
  return {
    valid:
      previous.pageSessionOrdinal === current.pageSessionOrdinal &&
      googleFlowInventoryReadIsValid(current) &&
      !windowUnprovable,
    ...(windowUnprovable ? { windowUnprovable: true } : {}),
    additions: windowUnprovable ? [] : additions,
    removals,
    replacementShapedChurn: !windowUnprovable && additions.length > 0 && removals.length > 0,
    unsettledRelevantCount,
  };
}

export type GoogleFlowPrecreateReconciliation =
  | {
      kind: 'reconciled';
      baseline: GoogleFlowResultInventory;
      reads: number;
      absorbed: number;
      transitions: GoogleFlowPrecreateTransition[];
    }
  | {
      kind: 'refused';
      reason: Extract<
        GoogleFlowPrecreateRefusalReason,
        'identity_not_canonicalisable' | 'reconciliation_bound_exhausted'
      >;
      reads: number;
      absorbed: number;
      transitions: GoogleFlowPrecreateTransition[];
    };

/**
 * Reconciles the pre-Create grid by condition, never by elapsed quiet time.
 *
 * One complete valid pass with no additions, removals or unsettled item succeeds. A transition is
 * absorbed into a monotonic known set and requires another read; removals never delete from that
 * set. `maximumReads` bounds active churn, while `wait` merely gives the provider a render turn and
 * is not a stability guarantee. The ports make every path testable without a browser or wall clock.
 */
export async function reconcileGoogleFlowPrecreateInventory(
  ports: {
    read: () => Promise<GoogleFlowResultInventory>;
    wait: () => Promise<void>;
  },
  input: {
    initialInventory: GoogleFlowResultInventory;
    accountedReferenceItems?: readonly GoogleFlowResultInventoryItem[];
    maximumReads: number;
  },
): Promise<GoogleFlowPrecreateReconciliation> {
  const known = normalizedInventory(input.initialInventory);
  const ownedReferenceIds = new Set<string>();
  for (const item of input.accountedReferenceItems ?? []) {
    if (item.settled && isGoogleFlowProviderResultId(item.providerResultId)) {
      known.set(item.providerResultId, { ...item, settled: true });
      ownedReferenceIds.add(item.providerResultId);
    }
  }
  if (!googleFlowInventoryReadIsValid(input.initialInventory)) {
    return {
      kind: 'refused',
      reason: 'identity_not_canonicalisable',
      reads: 0,
      absorbed: 0,
      transitions: [],
    };
  }

  let previous = input.initialInventory;
  let absorbed = 0;
  const transitions: GoogleFlowPrecreateTransition[] = [];
  for (let readNumber = 1; readNumber <= input.maximumReads; readNumber += 1) {
    const current = await ports.read();
    // Newly bridged IMAGE references cannot disappear or change type and be absorbed as unrelated churn.
    for (const reference of input.accountedReferenceItems ?? []) {
      if (!reference.canonicalImageReference) continue;
      const matches = current.items.filter(
        (item) => item.providerResultId === reference.providerResultId,
      );
      const [item] = matches;
      if (
        matches.length !== 1 ||
        !item?.settled ||
        item.providerTypedImage !== true ||
        !item.imageReady ||
        item.videoReady
      )
        return {
          kind: 'refused',
          reason: 'identity_not_canonicalisable',
          reads: readNumber,
          absorbed,
          transitions,
        };
    }
    const transition = classifyGoogleFlowPrecreateTransition(
      previous,
      current,
      new Set(known.keys()),
      ownedReferenceIds,
    );
    transitions.push(transition);
    if (!transition.valid) {
      return {
        kind: 'refused',
        reason: 'identity_not_canonicalisable',
        reads: readNumber,
        absorbed,
        transitions,
      };
    }

    for (const item of transition.additions) {
      if (
        !canAbsorbGoogleFlowPrecreateIdentity({
          createAttempted: false,
          inventoryReadValid: transition.valid,
          identityCanonicalisable: isGoogleFlowProviderResultId(item.providerResultId),
          identitySettled: item.settled,
          consequentialSubmissionStarted: false,
        })
      ) {
        return {
          kind: 'refused',
          reason: 'identity_not_canonicalisable',
          reads: readNumber,
          absorbed,
          transitions,
        };
      }
      known.set(item.providerResultId, { ...item, settled: true });
      absorbed += 1;
    }

    const requiresAnotherRead =
      transition.additions.length > 0 ||
      transition.removals.length > 0 ||
      transition.unsettledRelevantCount > 0;
    if (!requiresAnotherRead) {
      return {
        kind: 'reconciled',
        baseline: {
          pageSessionOrdinal: current.pageSessionOrdinal,
          items: [...known.values()].sort((left, right) =>
            left.providerResultId.localeCompare(right.providerResultId),
          ),
          rejectedCount: current.rejectedCount,
          generatingCount: current.generatingCount,
          readComplete: current.readComplete,
          inventoryCoverage: current.inventoryCoverage,
          ...(current.renderedTileCount !== undefined
            ? { renderedTileCount: current.renderedTileCount }
            : {}),
          ...(current.legacyTileCount !== undefined
            ? { legacyTileCount: current.legacyTileCount }
            : {}),
          ...(current.readWindow !== undefined ? { readWindow: current.readWindow } : {}),
          ...(current.orderedIds ? { orderedIds: current.orderedIds } : {}),
          ...(current.readDiagnostics ? { readDiagnostics: current.readDiagnostics } : {}),
        },
        reads: readNumber,
        absorbed,
        transitions,
      };
    }
    previous = current;
    if (readNumber < input.maximumReads) await ports.wait();
  }
  return {
    kind: 'refused',
    reason: 'reconciliation_bound_exhausted',
    reads: input.maximumReads,
    absorbed,
    transitions,
  };
}

/**
 * Whether two inventory reads describe the same set of settled provider identities.
 *
 * The predicate behind "stability before attribution". A before/after set difference is only
 * meaningful once the *before* has stopped changing, and an uploaded reference was observed to join
 * the grid roughly fourteen seconds after its file was supplied — long enough to land inside a
 * reconciliation window and be counted as a result.
 *
 * Set semantics, not order and not length alone: the same identities in a different order agree, and
 * a swap that happens to preserve the count does not. Tiles that are still generating are outside
 * the comparison entirely, so a placeholder arriving or leaving never makes a baseline "unstable".
 */
export function resultInventoryIdentitiesAgree(
  left: GoogleFlowResultInventory,
  right: GoogleFlowResultInventory,
): boolean {
  // Two observations from different page sessions never agree, and never disagree either: they are
  // not comparable. `false` is the fail-closed answer, because every caller of this predicate uses
  // agreement to decide that it is safe to proceed.
  if (left.pageSessionOrdinal !== right.pageSessionOrdinal) return false;
  if (!left.readComplete || !right.readComplete) return false;
  if (!googleFlowInventoriesHaveFullCoverage(left, right)) {
    if (!left.orderedIds || !right.orderedIds) return false;
    if (
      left.orderedIds.length !== right.orderedIds.length ||
      left.orderedIds.some((identity, index) => right.orderedIds?.[index] !== identity)
    )
      return false;
  }
  const before = new Set(normalizedInventory(left).keys());
  const after = new Set(normalizedInventory(right).keys());
  return before.size === after.size && [...after].every((id) => before.has(id));
}

/** Three leading identities make a small reorder/removal visible; shorter windows need a cohort. */
export const GOOGLE_FLOW_WINDOW_ANCHOR_LENGTH = 3;

/** Only positive provider evidence may set both observations to full; production has none today. */
function googleFlowInventoriesHaveFullCoverage(
  before: GoogleFlowResultInventory,
  current: GoogleFlowResultInventory,
): boolean {
  return (
    before.readComplete &&
    current.readComplete &&
    before.inventoryCoverage === 'full' &&
    current.inventoryCoverage === 'full'
  );
}

/** Data from the already bound request cohort; DOM handles never enter pure attribution. */
export type GoogleFlowAttributionCohort = {
  bound: boolean;
  completedResultIds: readonly string[];
};

/**
 * An unknown provider-inventory window can show a new identity only at the front, followed by the
 * baseline's leading identities. A short baseline also needs an independently bound cohort with
 * exactly the same completed identities; a partial anchor alone never proves ownership.
 */
function googleFlowWindowFrontInsertionIsProven(
  before: GoogleFlowResultInventory,
  current: GoogleFlowResultInventory,
  addedIds: ReadonlySet<string>,
  cohort?: GoogleFlowAttributionCohort,
): boolean {
  if (googleFlowInventoriesHaveFullCoverage(before, current)) return true;
  const baseline = before.orderedIds;
  const observed = current.orderedIds;
  if (!baseline || !observed || addedIds.size === 0) return false;
  if (baseline.length < GOOGLE_FLOW_WINDOW_ANCHOR_LENGTH) {
    const cohortIds = cohort?.completedResultIds;
    if (!cohort?.bound || !cohortIds) return false;
    if (cohortIds.length !== addedIds.size) return false;
    if (new Set(cohortIds).size !== addedIds.size || cohortIds.some((id) => !addedIds.has(id)))
      return false;
  }
  const addedCount = addedIds.size;
  if (observed.length < addedCount + Math.min(GOOGLE_FLOW_WINDOW_ANCHOR_LENGTH, baseline.length)) {
    return false;
  }
  const front = observed.slice(0, addedCount);
  if (new Set(front).size !== addedCount || front.some((id) => !addedIds.has(id))) return false;
  if (observed.slice(addedCount).some((id) => addedIds.has(id))) return false;
  const anchorLength = Math.min(GOOGLE_FLOW_WINDOW_ANCHOR_LENGTH, baseline.length);
  return baseline.slice(0, anchorLength).every((id, index) => observed[addedCount + index] === id);
}

/**
 * Attributes provider results only when the before/after set difference over **settled** tiles
 * contains exactly the expected number of provider-owned identities. Count alone, document order,
 * labels, and first-match selection do not participate.
 */
export function attributeGoogleFlowInventory(
  before: GoogleFlowResultInventory,
  current: GoogleFlowResultInventory,
  expectedMedia: 'image' | 'video',
  expectedResultCount = 1,
  cohort?: GoogleFlowAttributionCohort,
): GoogleFlowInventoryAttribution {
  // The page-session invariant, stated where the set difference is actually taken. No code path may
  // treat an identity read before a reload and one read after it as the same kind of thing.
  if (before.pageSessionOrdinal !== current.pageSessionOrdinal) {
    return { kind: 'cross_page_session', newResultCount: 0 };
  }
  const beforeIds = new Set(normalizedInventory(before).keys());
  const added = [...normalizedInventory(current).values()]
    .filter((item) => !beforeIds.has(item.providerResultId))
    // DOM/grid order is presentation state and can change between the two stability reads. A
    // provider-owned identity sort makes the job's output indexes deterministic without invoking
    // any global "latest tile" semantics.
    .sort((left, right) => left.providerResultId.localeCompare(right.providerResultId));
  if (added.length === 0) return { kind: 'none', newResultCount: 0 };
  if (
    !googleFlowWindowFrontInsertionIsProven(
      before,
      current,
      new Set(added.map((item) => item.providerResultId)),
      cohort,
    )
  ) {
    return { kind: 'window_unprovable', newResultCount: added.length };
  }
  if (added.length > expectedResultCount)
    return { kind: 'ambiguous', newResultCount: added.length };
  return {
    kind: 'attributed',
    newResultCount: added.length,
    results: added.map((item) => ({
      providerResultId: item.providerResultId,
      mediaReady: expectedMedia === 'image' ? item.imageReady : item.videoReady,
    })),
  };
}
