/**
 * Browser-safe generation contracts for the Studio (WS-B1-GEN E2).
 *
 * The Studio may import only from the transport's contracts and browser client. These modules are
 * dependency-free (no Zod, no Node, no secret-bearing barrel): the shared saved-plan composition
 * that the server's Prepare resolver also uses, the historical intent serializer the Prepare digest
 * is computed over, and the Prepare view/request types and operations.
 */
export {
  REQUIREMENT_SLOT_ROLE,
  pickableProjectReferences,
  generationCompatibleProviders,
  providerMediaCapabilities,
  planSceneGeneration,
  createSceneGenerationInputs,
  type AttachedReference,
  type PickableReference,
  type ReferenceSlot,
  type SceneRequirement,
  type SceneGenerationInputs,
  type SceneGenerationRefusal,
  type SceneGenerationPlan,
} from '../../../contracts/src/studio-generation-plan';
export {
  effectiveProviderInputPlan,
  automaticReferenceOrigins,
  sceneCharacterAttachments,
  composeGenerationPrompt,
  type ProviderInputSourceRole,
  type PlannedProviderInput,
  type AutomaticReferenceOrigin,
} from '../../../contracts/src/generation-input-rules';
export { canonicalGenerationIntent } from '../../../contracts/src/live-execution';
export type {
  GenerationPreparationView,
  PreparationBinding,
  PreparationRequest,
  StudioGenerationPreparationServices,
} from '../../../contracts/src/generation-preparation';
