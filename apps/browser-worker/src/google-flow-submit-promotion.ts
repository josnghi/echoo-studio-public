import {
  LIVE_PROVIDER,
  LIVE_SURFACE,
  LIVE_TARGET_SUBMIT,
  LOCATOR_MAX_CANDIDATES,
  type CandidateObservation,
} from '../../../packages/contracts/src/index';
import type { SqliteStore } from '../../../packages/persistence/src/index';
import {
  nextGoogleFlowCandidateVersion,
  seedGoogleFlowIconLocatorCandidate,
  seedGoogleFlowLocatorCandidate,
} from './google-flow-bootstrap';
import {
  GOOGLE_FLOW_EXPECTED_ICON_SUBMIT,
  GOOGLE_FLOW_EXPECTED_SUBMIT,
} from './google-flow-surface';
import { resolveTarget, type DomProbe } from './resolution';

export const GOOGLE_FLOW_SUBMIT_POSITIVE_FIXTURE = 'm04l_submit_observed_positive';
export const GOOGLE_FLOW_SUBMIT_NEAR_MISS_FIXTURE = 'm04l_submit_absent_add_2_create_present';
export const GOOGLE_FLOW_SUBMIT_AMBIGUITY_FIXTURE = 'm04l_submit_ambiguity';
export const GOOGLE_FLOW_ICON_SUBMIT_POSITIVE_FIXTURE = 'm04m_icon_submit_translated_positive';
export const GOOGLE_FLOW_ICON_SUBMIT_ADD_NEAR_MISS_FIXTURE = 'm04m_icon_submit_add_2_negative';
export const GOOGLE_FLOW_ICON_SUBMIT_WRONG_ICON_FIXTURE = 'm04m_icon_submit_wrong_icon_negative';
export const GOOGLE_FLOW_ICON_SUBMIT_ABSENT_FIXTURE = 'm04m_icon_submit_absent_negative';
export const GOOGLE_FLOW_ICON_SUBMIT_AMBIGUITY_FIXTURE = 'm04m_icon_submit_ambiguity_negative';

const observedSubmit = (elementKey: string): CandidateObservation => ({
  elementKey,
  role: 'button',
  accessibleName: 'arrow_forwardCreate',
  stableAttributes: { 'aria-disabled': 'false' },
  nearbyLabels: [],
  ancestorSignature: [],
  interactionType: 'click',
});

const addCreateNearMiss: CandidateObservation = {
  elementKey: 'observed_add_2_create_near_miss',
  role: 'button',
  accessibleName: 'add_2Create',
  stableAttributes: { 'aria-haspopup': 'dialog' },
  nearbyLabels: [],
  ancestorSignature: [],
  interactionType: 'click',
};

const iconSubmit = (
  elementKey: string,
  accessibleName = 'arrow_forwardCréer',
): CandidateObservation => ({
  elementKey,
  role: 'button',
  accessibleName,
  stableAttributes: { 'aria-disabled': 'false' },
  nearbyLabels: [],
  ancestorSignature: [],
  interactionType: 'click',
  descendantTexts: ['arrow_forward', 'Créer'],
});

const wrongIconSubmit: CandidateObservation = {
  ...iconSubmit('wrong_icon_submit', 'sendCréer'),
  descendantTexts: ['send', 'Créer'],
};

function probeFor(observations: readonly CandidateObservation[]): DomProbe {
  return {
    probeExact: async (_selector, limit) =>
      observations
        .filter((observation) => 'aria-disabled' in observation.stableAttributes)
        .slice(0, limit),
    probeDescriptor: async (_rung, _descriptor, limit) => observations.slice(0, limit),
  };
}

export type GoogleFlowSubmitPromotionReport = {
  version: number;
  positive: { fixtureKey: string; selectedElementKey: string | null; outcome: string };
  negativeNearMiss: { fixtureKey: string; selectedElementKey: string | null; outcome: string };
  negativeAmbiguity: { fixtureKey: string; selectedElementKey: string | null; outcome: string };
  promoted: boolean;
};

/**
 * Promotes only the M04K machine-observed submit version through the production D-079 store path.
 * The caller supplies no verdict: each stored outcome is derived by `judgeRegressionRun`.
 */
export async function promoteObservedGoogleFlowSubmit(
  store: SqliteStore,
): Promise<GoogleFlowSubmitPromotionReport> {
  const version = nextGoogleFlowCandidateVersion(store);
  seedGoogleFlowLocatorCandidate(store, version);
  const rungs = store.locatorCandidateRungs(
    LIVE_PROVIDER,
    LIVE_SURFACE,
    LIVE_TARGET_SUBMIT,
    version,
  );
  const plan = {
    provider: LIVE_PROVIDER,
    surface: LIVE_SURFACE,
    targetKey: LIVE_TARGET_SUBMIT,
    version,
    rungs,
    expected: GOOGLE_FLOW_EXPECTED_SUBMIT,
  };
  const positiveResolution = await resolveTarget(
    plan,
    probeFor([observedSubmit('observed_submit')]),
    LOCATOR_MAX_CANDIDATES,
  );
  const nearMissResolution = await resolveTarget(
    plan,
    probeFor([addCreateNearMiss]),
    LOCATOR_MAX_CANDIDATES,
  );
  const ambiguityResolution = await resolveTarget(
    plan,
    probeFor([observedSubmit('observed_submit_one'), observedSubmit('observed_submit_two')]),
    LOCATOR_MAX_CANDIDATES,
  );
  const selectedPositive = positiveResolution.resolved ? positiveResolution.elementKey : null;
  const selectedNearMiss = nearMissResolution.resolved ? nearMissResolution.elementKey : null;
  const selectedAmbiguity = ambiguityResolution.resolved ? ambiguityResolution.elementKey : null;
  const positiveOutcome = store.recordLocatorRegression({
    provider: LIVE_PROVIDER,
    surface: LIVE_SURFACE,
    targetKey: LIVE_TARGET_SUBMIT,
    candidateVersion: version,
    fixtureKey: GOOGLE_FLOW_SUBMIT_POSITIVE_FIXTURE,
    controlKind: 'positive',
    intendedElementKey: 'observed_submit',
    selectedElementKey: selectedPositive,
  });
  const nearMissOutcome = store.recordLocatorRegression({
    provider: LIVE_PROVIDER,
    surface: LIVE_SURFACE,
    targetKey: LIVE_TARGET_SUBMIT,
    candidateVersion: version,
    fixtureKey: GOOGLE_FLOW_SUBMIT_NEAR_MISS_FIXTURE,
    controlKind: 'negative',
    intendedElementKey: 'observed_submit',
    selectedElementKey: selectedNearMiss,
  });
  const ambiguityOutcome = store.recordLocatorRegression({
    provider: LIVE_PROVIDER,
    surface: LIVE_SURFACE,
    targetKey: LIVE_TARGET_SUBMIT,
    candidateVersion: version,
    fixtureKey: GOOGLE_FLOW_SUBMIT_AMBIGUITY_FIXTURE,
    controlKind: 'negative',
    intendedElementKey: 'observed_submit',
    selectedElementKey: selectedAmbiguity,
  });
  store.promoteLocator({
    provider: LIVE_PROVIDER,
    surface: LIVE_SURFACE,
    targetKey: LIVE_TARGET_SUBMIT,
    version,
    correlationId: 'corr_m04l_submit_promotion',
  });
  return {
    version,
    positive: {
      fixtureKey: GOOGLE_FLOW_SUBMIT_POSITIVE_FIXTURE,
      selectedElementKey: selectedPositive,
      outcome: positiveOutcome,
    },
    negativeNearMiss: {
      fixtureKey: GOOGLE_FLOW_SUBMIT_NEAR_MISS_FIXTURE,
      selectedElementKey: selectedNearMiss,
      outcome: nearMissOutcome,
    },
    negativeAmbiguity: {
      fixtureKey: GOOGLE_FLOW_SUBMIT_AMBIGUITY_FIXTURE,
      selectedElementKey: selectedAmbiguity,
      outcome: ambiguityOutcome,
    },
    promoted: store.hasPromotedLocator(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT),
  };
}

export type GoogleFlowIconSubmitPromotionReport = {
  version: number;
  positiveLocale: { fixtureKey: string; selectedElementKey: string | null; outcome: string };
  negativeAddCreate: { fixtureKey: string; selectedElementKey: string | null; outcome: string };
  negativeWrongIcon: { fixtureKey: string; selectedElementKey: string | null; outcome: string };
  negativeAbsent: { fixtureKey: string; selectedElementKey: string | null; outcome: string };
  negativeAmbiguity: { fixtureKey: string; selectedElementKey: string | null; outcome: string };
  promoted: boolean;
};

/** Promotes the independently versioned M04M icon identity through D-079's real store gates. */
export async function promoteObservedGoogleFlowIconSubmit(
  store: SqliteStore,
): Promise<GoogleFlowIconSubmitPromotionReport> {
  const version = nextGoogleFlowCandidateVersion(store);
  seedGoogleFlowIconLocatorCandidate(store, version);
  const plan = {
    provider: LIVE_PROVIDER,
    surface: LIVE_SURFACE,
    targetKey: LIVE_TARGET_SUBMIT,
    version,
    rungs: store.locatorCandidateRungs(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT, version),
    expected: GOOGLE_FLOW_EXPECTED_ICON_SUBMIT,
  };
  const cases = {
    positiveLocale: {
      fixtureKey: GOOGLE_FLOW_ICON_SUBMIT_POSITIVE_FIXTURE,
      controlKind: 'positive' as const,
      intendedElementKey: 'translated_submit',
      observations: [iconSubmit('translated_submit')],
    },
    negativeAddCreate: {
      fixtureKey: GOOGLE_FLOW_ICON_SUBMIT_ADD_NEAR_MISS_FIXTURE,
      controlKind: 'negative' as const,
      intendedElementKey: 'translated_submit',
      observations: [{ ...addCreateNearMiss, descendantTexts: ['add_2', 'Create'] }],
    },
    negativeWrongIcon: {
      fixtureKey: GOOGLE_FLOW_ICON_SUBMIT_WRONG_ICON_FIXTURE,
      controlKind: 'negative' as const,
      intendedElementKey: 'translated_submit',
      observations: [wrongIconSubmit],
    },
    negativeAbsent: {
      fixtureKey: GOOGLE_FLOW_ICON_SUBMIT_ABSENT_FIXTURE,
      controlKind: 'negative' as const,
      intendedElementKey: 'translated_submit',
      observations: [],
    },
    negativeAmbiguity: {
      fixtureKey: GOOGLE_FLOW_ICON_SUBMIT_AMBIGUITY_FIXTURE,
      controlKind: 'negative' as const,
      intendedElementKey: 'translated_submit',
      observations: [iconSubmit('translated_submit'), iconSubmit('second_submit')],
    },
  };
  const reports = Object.fromEntries(
    await Promise.all(
      Object.entries(cases).map(async ([key, regression]) => {
        const resolution = await resolveTarget(
          plan,
          probeFor(regression.observations),
          LOCATOR_MAX_CANDIDATES,
        );
        const selectedElementKey = resolution.resolved ? resolution.elementKey : null;
        const outcome = store.recordLocatorRegression({
          provider: LIVE_PROVIDER,
          surface: LIVE_SURFACE,
          targetKey: LIVE_TARGET_SUBMIT,
          candidateVersion: version,
          fixtureKey: regression.fixtureKey,
          controlKind: regression.controlKind,
          intendedElementKey: regression.intendedElementKey,
          selectedElementKey,
        });
        return [key, { fixtureKey: regression.fixtureKey, selectedElementKey, outcome }];
      }),
    ),
  ) as Omit<GoogleFlowIconSubmitPromotionReport, 'version' | 'promoted'>;
  store.promoteLocator({
    provider: LIVE_PROVIDER,
    surface: LIVE_SURFACE,
    targetKey: LIVE_TARGET_SUBMIT,
    version,
    correlationId: 'corr_m04m_icon_submit_promotion',
  });
  return {
    version,
    ...reports,
    promoted: store.hasPromotedLocator(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT),
  };
}
