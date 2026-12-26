import { DirectorBlueprintError } from '../../contracts/src/director-blueprint';
import type { ProviderCapabilityView } from '../../contracts/src/index';
import {
  MaterialEngineError,
  type MaterialCatalogV1,
  type MaterialFindingV1,
  type MaterialManifestV1,
  type MaterialPlanV1,
  type MaterialSlotFitV1,
} from '../../contracts/src/material-manifest';
import { validateDirectorBlueprintSidecar } from '../../domain/src/director-sidecar';
import {
  buildMaterialCatalog,
  fitManifestToCapability,
  planMaterials,
  type MaterialCatalogInput,
  type MaterialFitTarget,
} from '../../domain/src/material-planner';

/*
 * WS-M09B Slice 1 Material Engine. Standalone: not wired into `ApplicationService`, loopback, MCP
 * or UI. It reads no store: the caller supplies the project's materials as plain views, and says
 * whether the library list is complete (the 100-row `studioProjectLibraryList` page is not). Nothing
 * is persisted, generated or sent; paid steps are plan items for a later, individually approved
 * generation (AGENTS.md Rule 12).
 */

export type MaterialEngineOptions = {
  /** Project each manifest onto one provider route's D-196 slots (PO Q-B5). */
  fit?: MaterialFitTarget & { providers: readonly ProviderCapabilityView[] };
};

export type MaterialEngineResult = {
  catalog: MaterialCatalogV1;
  plan: MaterialPlanV1;
  /** One per usable shot spec, in playback order. */
  manifests: MaterialManifestV1[];
  /** The plan's own findings (covered by `planDigest`). */
  findings: MaterialFindingV1[];
  fits: MaterialSlotFitV1[] | null;
};

/** Re-validates the WS-M09A sidecar (schema and every digest), then plans its materials. */
export function materialEnginePlan(
  sidecar: unknown,
  catalogInput: MaterialCatalogInput,
  options: MaterialEngineOptions = {},
): MaterialEngineResult {
  let blueprint;
  try {
    blueprint = validateDirectorBlueprintSidecar(sidecar);
  } catch (error) {
    if (error instanceof DirectorBlueprintError)
      throw new MaterialEngineError([
        { reason: 'BLUEPRINT_INVALID', ids: error.reasons.map((r) => r.reason) },
      ]);
    throw error;
  }
  const catalog = buildMaterialCatalog(catalogInput);
  const { plan, manifests } = planMaterials(blueprint, catalog);
  const { fit } = options;
  return {
    catalog,
    plan,
    manifests,
    findings: plan.findings,
    fits: fit
      ? manifests.map((manifest) =>
          fitManifestToCapability(manifest, fit.providers, {
            providerId: fit.providerId,
            model: fit.model,
            mediaType: fit.mediaType,
          }),
        )
      : null,
  };
}
