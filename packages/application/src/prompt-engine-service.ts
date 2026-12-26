import type {
  PromptImageVersion,
  PromptLessonDraft,
  PromptRepairEvidence,
  PromptShotContext,
} from '../../contracts/src/studio-prompt-assist';
import type { DirectorBlueprintSidecarV1 } from '../../contracts/src/director-blueprint';
import type { KocReferenceView } from '../../contracts/src/index';
import type {
  ProductionScopeRefV1,
  ShotIntentSnapshotRefV1,
} from '../../contracts/src/production-boundary';
import {
  PROMPT_ASSIST_DEFAULT_PREFERRED_SUPPLIER,
  PROMPT_ASSIST_SUPPLIER_POLICY,
  type PromptFindingV1,
  type PromptPackageV1,
  type PromptRepairDeltaV1,
  type PromptRepairRoutingV1,
} from '../../contracts/src/prompt-package';
import type { ProviderCapabilityView, StudioCharacterView } from '../../contracts/src/studio';
import {
  SupplierCliError,
  type SupplierCliPort,
  type SupplierCliRunOptions,
  type SupplierCliResult,
  type SupplierCliReadiness,
} from '../../contracts/src/supplier-cli';
import {
  assistParentAllowed,
  buildAssistRequest,
  parseRepairAssistOutput,
  type PromptAssistBuilt,
  type PromptAssistMeta,
  validateAssistOutput,
  type PromptAssistOutcome,
} from '../../domain/src/prompt-assist';
import {
  compilePromptPackages,
  validatePromptPackage,
  type PromptCompileResult,
  type PromptCompileTarget,
} from '../../domain/src/prompt-compiler';
import {
  applyRepairDelta,
  derivePromptRepairDelta,
  routeRepairActions,
} from '../../domain/src/prompt-repair-delta';

/*
 * Prompt Engine entry points. They read no store, write no draft and start no generation.
 * The Studio assist job injects a supplier port and offers an assisted sibling for explicit draft
 * adoption. This module never imports an adapter; approval and paid execution stay unchanged.
 */

/** What `materialEnginePlan` (WS-M09B) returns, as plain data; every part is re-validated. */
export type PromptMaterialInput = {
  catalog: unknown;
  plan: unknown;
  manifests: readonly unknown[];
  fits: readonly unknown[];
};

export type PromptEngineCompileOptions = {
  providers: readonly ProviderCapabilityView[];
  target: PromptCompileTarget;
  characters: readonly StudioCharacterView[];
  references: readonly KocReferenceView[];
  /** Per shot spec id: a scope for a materialized shot, so QC envelopes can refer to the package. */
  snapshots?: Readonly<
    Record<string, { scope: ProductionScopeRefV1; fps: ShotIntentSnapshotRefV1['fps'] }>
  >;
};

/**
 * One package per manifest, paired with the fit of the same `manifestDigest`. A usable shot with no
 * manifest is not compiled (WS-M09B made none); a shot whose spec is unusable is reported by name.
 */
export function promptEngineCompile(
  /** A WS-M09A `DirectorBlueprintSidecarV1`; re-validated before anything is read from it. */
  sidecar: unknown,
  material: PromptMaterialInput,
  options: PromptEngineCompileOptions,
): PromptCompileResult {
  const fitOf = new Map<string, unknown>();
  for (const fit of material.fits) {
    const digest = (fit as { manifestDigest?: unknown } | null)?.manifestDigest;
    if (typeof digest === 'string' && !fitOf.has(digest)) fitOf.set(digest, fit);
  }
  const shots = material.manifests.map((manifest) => {
    const m = manifest as { manifestDigest?: unknown; shotSpecId?: unknown } | null;
    const snapshot =
      typeof m?.shotSpecId === 'string' ? options.snapshots?.[m.shotSpecId] : undefined;
    return {
      manifest,
      fit: typeof m?.manifestDigest === 'string' ? fitOf.get(m.manifestDigest) : undefined,
      ...(snapshot ? { snapshot } : {}),
    };
  });
  const result = compilePromptPackages({
    sidecar,
    plan: material.plan,
    catalog: material.catalog,
    shots,
    providers: options.providers,
    target: options.target,
    characters: options.characters,
    references: options.references,
  });
  // Unusable specs have no manifest; name them so a caller never mistakes silence for success.
  const compiled = new Set([
    ...result.packages.map((p) => p.lineage.shotSpecId),
    ...result.refusals.map((r) => r.shotSpecId),
  ]);
  const blueprint = sidecar as DirectorBlueprintSidecarV1;
  const unusable = blueprint.findings
    .filter((f) => f.severity === 'ERROR' && f.shotSpecId !== null && !compiled.has(f.shotSpecId))
    .map((f) => f.shotSpecId as string);
  return {
    packages: result.packages,
    refusals: [
      ...result.refusals,
      ...[...new Set(unusable)].map((shotSpecId) => ({
        shotSpecId,
        reasons: [{ reason: 'SHOT_SPEC_UNUSABLE' as const, ids: [shotSpecId] }],
      })),
    ],
  };
}

export type PromptEngineRepairResult = {
  routing: PromptRepairRoutingV1;
  deltas: PromptRepairDeltaV1[];
  /** The last child, or the parent unchanged when nothing applied. */
  package: PromptPackageV1;
  findings: PromptFindingV1[];
};

/** Routes every action; applies each `prompt_constraint_patch` in order, each to the latest child. */
export function promptEngineRepair(parent: unknown, envelope: unknown): PromptEngineRepairResult {
  let current = validatePromptPackage(parent);
  const routing = routeRepairActions(envelope);
  const deltas: PromptRepairDeltaV1[] = [];
  const findings: PromptFindingV1[] = [];
  for (const route of routing.routes) {
    if (route.route !== 'm09c') continue;
    const delta = derivePromptRepairDelta(current, envelope, route.actionId);
    deltas.push(delta);
    const applied = applyRepairDelta(current, delta);
    current = applied.package;
    findings.push(...applied.findings);
  }
  return { routing, deltas, package: current, findings };
}

/** The composition root selects the mode and port; supplier policy decides eligibility. */
export type PromptAssistConfig = {
  enabled: boolean;
  mode: 'replay' | 'live';
  preferredSupplier?: string;
  note?: string;
  currentPrompt?: string;
  shotContext?: PromptShotContext;
  files?: readonly string[];
  images?: readonly PromptImageVersion[];
  repair?: PromptRepairEvidence;
  onRepair?(changes: string[], lesson: PromptLessonDraft): void;
  attachedReferenceKeys?: readonly string[];
  runOptions?: SupplierCliRunOptions;
  acceptFinalJsonLine?: boolean;
  onResult?: (result: SupplierCliResult) => void;
  onReadiness?: (readiness: SupplierCliReadiness) => void;
  redactOutput?: (text: string) => string;
};

/** Steps 0–3 here, 4–9 in the domain (report §6.4). Never throws for a supplier problem. */
export async function promptEngineAssist(
  parent: unknown,
  ports: readonly SupplierCliPort[],
  config: PromptAssistConfig,
): Promise<PromptAssistOutcome<PromptPackageV1>> {
  const pkg = validatePromptPackage(parent);
  if (!assistParentAllowed(pkg))
    return { ok: false, refusal: 'ASSIST_PARENT_INVALID', detail: pkg.origin };
  const result = await runPromptAssist(ports, config, (maxBytes) =>
    buildAssistRequest(pkg, maxBytes, config),
  );
  if (!result.ok) return result;
  let { json } = result.value;
  if (config.repair) {
    const parsed = parseRepairAssistOutput(json);
    if (!parsed.success)
      return { ok: false, refusal: 'ASSIST_OUTPUT_SCHEMA_INVALID', detail: 'repair' };
    const { changes, lesson, ...prompt } = parsed.data;
    config.onRepair?.(changes, lesson);
    json = prompt;
  }
  return validateAssistOutput(pkg, json, result.value.meta, config.mode);
}

/** Supplier policy, readiness and provenance shared by shot and whole-content assist. */
export async function runPromptAssist(
  ports: readonly SupplierCliPort[],
  config: PromptAssistConfig,
  build: (maxBytes: number) => PromptAssistOutcome<PromptAssistBuilt>,
): Promise<PromptAssistOutcome<{ json: unknown; meta: PromptAssistMeta }>> {
  if (!config.enabled) return { ok: false, refusal: 'ASSIST_DISABLED', detail: 'config' };
  const supplierId = config.preferredSupplier ?? PROMPT_ASSIST_DEFAULT_PREFERRED_SUPPLIER;
  if (!Object.hasOwn(PROMPT_ASSIST_SUPPLIER_POLICY, supplierId))
    return { ok: false, refusal: 'ASSIST_SUPPLIER_NOT_ALLOWED', detail: supplierId };
  if (
    config.mode === 'live' &&
    PROMPT_ASSIST_SUPPLIER_POLICY[supplierId as keyof typeof PROMPT_ASSIST_SUPPLIER_POLICY].live !==
      'allowed'
  )
    return { ok: false, refusal: 'ASSIST_LIVE_NOT_AUTHORIZED', detail: supplierId };
  const port = ports.find((p) => p.supplierId === supplierId);
  if (!port)
    return { ok: false, refusal: 'ASSIST_SUPPLIER_NOT_ALLOWED', detail: `no_port:${supplierId}` };
  const readiness = await port.check();
  if (config.runOptions?.signal?.aborted)
    return { ok: false, refusal: 'ASSIST_SUPPLIER_FAILED', detail: 'supplier_cancelled' };
  config.onReadiness?.(readiness);
  if (
    readiness.state !== 'ready' ||
    !readiness.identity ||
    readiness.capabilities?.supplierId !== supplierId
  )
    return { ok: false, refusal: 'ASSIST_SUPPLIER_NOT_READY', detail: readiness.state };
  const built = build(readiness.capabilities.maxPromptBytes);
  if (!built.ok) return built;

  let result: SupplierCliResult;
  try {
    result = await port.run(
      config.acceptFinalJsonLine && supplierId === 'agy'
        ? { ...built.value.request, jsonTextMode: 'final_line' }
        : built.value.request,
      config.runOptions,
    );
    config.onResult?.(result);
  } catch (error) {
    if (error instanceof SupplierCliError)
      return { ok: false, refusal: 'ASSIST_SUPPLIER_FAILED', detail: error.code };
    throw error;
  }
  if (result.requestId !== built.value.request.requestId || result.supplierId !== supplierId)
    return { ok: false, refusal: 'ASSIST_SUPPLIER_FAILED', detail: 'result_mismatch' };
  if (result.status !== 'completed' || result.error !== null)
    return {
      ok: false,
      refusal: 'ASSIST_SUPPLIER_FAILED',
      detail: result.error ?? result.status,
    };
  // Validate the parsed JSON; retain the raw answer only as inspectable provenance.
  return {
    ok: true,
    value: {
      json: result.json,
      meta: {
        supplierId,
        identity: { sha256: readiness.identity.sha256, version: readiness.identity.version },
        fileContext: readiness.capabilities.fileContext,
        requestId: built.value.request.requestId,
        requestDigest: built.value.requestDigest,
        ...(result.text
          ? { rawSupplierText: config.redactOutput?.(result.text) ?? result.text }
          : {}),
      },
    },
  };
}
