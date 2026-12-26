import { describe, expect, it } from 'vitest';
import {
  LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
  LIVE_REFERENCE_UNRESOLVED,
  liveExecutionRefusalCodes,
} from '../../packages/contracts/src/index';
import {
  GOOGLE_FLOW_REFERENCE_ATTACH_STAGES,
  referenceAttachFailureCode,
  referenceAttachStageFromElementKey,
  type GoogleFlowReferenceAttachStage,
} from '../../apps/browser-worker/src/google-flow-reference-attach';

/**
 * D-183. Which failure a refused reference attach is, over the whole stage vocabulary.
 *
 * The table is written out rather than derived, and it must name exactly the stages the vocabulary
 * has: a stage added without a decision fails here as well as at compile time.
 */
describe('reference attach failure classification', () => {
  const expected: Record<GoogleFlowReferenceAttachStage, string> = {
    composer_missing: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    picker_not_opened: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    picker_state_unknown: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    picker_not_closed: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    picker_trigger_blocked: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    upload_control_missing: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    file_chooser_absent: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    uploaded_asset_not_observed: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    uploaded_asset_ambiguous: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    uploaded_asset_not_unique: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    picker_unstable: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    // The only stage that says the reference source itself is gone from the library.
    option_not_found: LIVE_REFERENCE_UNRESOLVED,
    composer_not_empty: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    chip_count_mismatch: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    selection_not_observed: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    add_to_prompt_missing: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
    chip_not_observed: LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
  };

  it('classifies every stage in the vocabulary, and nothing else', () => {
    expect(Object.keys(expected).sort()).toEqual([...GOOGLE_FLOW_REFERENCE_ATTACH_STAGES].sort());
    for (const stage of GOOGLE_FLOW_REFERENCE_ATTACH_STAGES) {
      expect(referenceAttachFailureCode(stage), stage).toBe(expected[stage]);
    }
  });

  it('keeps only option_not_found as a reference-source failure', () => {
    expect(
      GOOGLE_FLOW_REFERENCE_ATTACH_STAGES.filter(
        (stage) => referenceAttachFailureCode(stage) === LIVE_REFERENCE_UNRESOLVED,
      ),
    ).toEqual(['option_not_found']);
  });

  it('reads the stage from the session key, including an observed count, and nothing else', () => {
    expect(referenceAttachStageFromElementKey('flow.compose.reference:picker_not_opened')).toBe(
      'picker_not_opened',
    );
    expect(
      referenceAttachStageFromElementKey(
        'flow.compose.reference:uploaded_asset_ambiguous:observed=2',
      ),
    ).toBe('uploaded_asset_ambiguous');
    // REFERENCE-UPLOAD-EMPTY-LIBRARY-01A: the count-only picker diagnostic rides the same suffix.
    expect(
      referenceAttachStageFromElementKey(
        'flow.compose.reference:picker_state_unknown:markers=3:options=0:emptyLine=0',
      ),
    ).toBe('picker_state_unknown');
    for (const key of [
      'flow.compose.reference:not_a_stage',
      'flow.compose.reference',
      'flow.compose.settings:picker_not_opened',
      'prefix flow.compose.reference:picker_not_opened',
    ]) {
      expect(referenceAttachStageFromElementKey(key), key).toBeUndefined();
    }
  });

  it('declares the provider attach code beside the reference-source code', () => {
    expect(liveExecutionRefusalCodes).toContain(LIVE_PROVIDER_REFERENCE_ATTACH_FAILED);
    expect(liveExecutionRefusalCodes).toContain(LIVE_REFERENCE_UNRESOLVED);
  });
});
