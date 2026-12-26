import {
  LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
  LIVE_REFERENCE_UNRESOLVED,
} from '../../../packages/contracts/src/index';

/**
 * Every sub-step at which attaching a generation reference can refuse, as a closed vocabulary.
 *
 * The session writes one of these into `flow.compose.reference:<stage>`, and the worker reads it
 * back to choose the failure code. A value, not only a type, so the worker can recognise the key
 * without trusting its shape.
 */
export const GOOGLE_FLOW_REFERENCE_ATTACH_STAGES = [
  'composer_missing',
  'picker_not_opened',
  // REFERENCE-UPLOAD-EMPTY-LIBRARY-01: the picker's own surface said something other than open or
  // closed within the bound, Escape did not close it, or the trigger could not be clicked.
  'picker_state_unknown',
  'picker_not_closed',
  'picker_trigger_blocked',
  'upload_control_missing',
  'file_chooser_absent',
  'uploaded_asset_not_observed',
  'uploaded_asset_ambiguous',
  'uploaded_asset_not_unique',
  'picker_unstable',
  'option_not_found',
  'composer_not_empty',
  'chip_count_mismatch',
  'selection_not_observed',
  'add_to_prompt_missing',
  'chip_not_observed',
] as const;

export type GoogleFlowReferenceAttachStage = (typeof GOOGLE_FLOW_REFERENCE_ATTACH_STAGES)[number];

export type GoogleFlowReferenceAttachFailureCode =
  typeof LIVE_REFERENCE_UNRESOLVED | typeof LIVE_PROVIDER_REFERENCE_ATTACH_FAILED;

/**
 * Which failure a refused attach stage is, decided once and exhaustively (D-183).
 *
 * Only `option_not_found` says the reference **source** is gone: an exact provider-library identity
 * the approval named is no longer in the library. Every other stage happened to a valid source
 * inside the provider's attach pipeline. A stage added to the vocabulary above does not compile
 * until it is classified here.
 */
export function referenceAttachFailureCode(
  stage: GoogleFlowReferenceAttachStage,
): GoogleFlowReferenceAttachFailureCode {
  switch (stage) {
    case 'option_not_found':
      return LIVE_REFERENCE_UNRESOLVED;
    case 'composer_missing':
    case 'picker_not_opened':
    case 'picker_state_unknown':
    case 'picker_not_closed':
    case 'picker_trigger_blocked':
    case 'upload_control_missing':
    case 'file_chooser_absent':
    case 'uploaded_asset_not_observed':
    case 'uploaded_asset_ambiguous':
    case 'uploaded_asset_not_unique':
    case 'picker_unstable':
    case 'composer_not_empty':
    case 'chip_count_mismatch':
    case 'selection_not_observed':
    case 'add_to_prompt_missing':
    case 'chip_not_observed':
      return LIVE_PROVIDER_REFERENCE_ATTACH_FAILED;
    default:
      return unclassifiedStage(stage);
  }
}

function unclassifiedStage(stage: never): never {
  throw new Error(`Unclassified reference attach stage: ${String(stage)}`);
}

/** The stage inside `flow.compose.reference:<stage>[:observed=<n>]`, or nothing if it is not one. */
export function referenceAttachStageFromElementKey(
  elementKey: string,
): GoogleFlowReferenceAttachStage | undefined {
  const stage = /^flow\.compose\.reference:([a-z_]+)(?::|$)/u.exec(elementKey)?.[1];
  return GOOGLE_FLOW_REFERENCE_ATTACH_STAGES.find((candidate) => candidate === stage);
}
