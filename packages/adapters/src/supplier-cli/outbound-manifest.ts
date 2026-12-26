import path from 'node:path';
import {
  outboundDispatchManifestSchema,
  type OutboundDispatchManifest,
} from '../../../contracts/src/production-run';

type Category = OutboundDispatchManifest['categories'][number];
type Step = OutboundDispatchManifest['step'];

// D-268. For Deep QC, take_frames counts windows, each with its grid and boundary frames.
const policy: Record<Step, Partial<Record<Category, number>>> = {
  brief: { brief_text: 1, reference_images: Infinity, skills: Infinity, ledgers: 1 },
  prompts: {
    shot_facts: Infinity,
    prompts: Infinity,
    reference_images: Infinity,
    skills: Infinity,
    ledgers: Infinity,
  },
  quick_qc: { take_frames: 10 },
  deep_qc: { take_frames: 6 },
  repair: { prompts: Infinity, qc_findings: Infinity, take_frames: Infinity },
  ai_cut: { take_frames: Infinity },
};

export function outboundAllowed(input: unknown): boolean {
  const parsed = outboundDispatchManifestSchema.safeParse(input);
  if (!parsed.success) return false;
  const { step, categories, counts } = parsed.data;
  return (
    new Set(categories).size === categories.length &&
    Object.keys(counts).length === categories.length &&
    categories.every((category) => {
      const count = counts[category] ?? 0;
      return count > 0 && count <= (policy[step][category] ?? 0);
    })
  );
}

type Reference = { contentOwned: boolean; mimeType: string; longSidePixels: number };
export type ProductionOutboundPlan = {
  manifest: Pick<OutboundDispatchManifest, 'step' | 'categories' | 'counts'>;
  runtimeRoot: string;
  contextDirectory: string;
  skillsRoot: string;
  /** Canonical source paths supplied by the host that resolved the configured Skills folder. */
  skills: readonly string[];
  ledgers: readonly string[];
  references: readonly Reference[];
};
export type ProductionOutboundStage<Context> = (directory: string) => Promise<{
  context: Context;
  bytes: number;
  counts: OutboundDispatchManifest['counts'];
  references: readonly Reference[];
  close(): Promise<void>;
}>;

function relativeChild(root: string, target: string): string | null {
  if (!path.isAbsolute(root) || !path.isAbsolute(target)) return null;
  const relative = path.relative(root, target);
  return relative &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
    ? relative
    : null;
}

function referencesAllowed(references: readonly Reference[]): boolean {
  return references.every(
    ({ contentOwned, mimeType, longSidePixels }) =>
      contentOwned &&
      mimeType === 'image/jpeg' &&
      Number.isInteger(longSidePixels) &&
      longSidePixels > 0 &&
      longSidePixels <= 1024,
  );
}

export class OutboundPolicyError extends Error {
  public readonly code = 'PRODUCTION_OUTBOUND_POLICY_REFUSED';

  public constructor() {
    super('PRODUCTION_OUTBOUND_POLICY_REFUSED');
  }
}

export function requireOutboundPlan(plan: ProductionOutboundPlan): OutboundDispatchManifest {
  const contextRoot = relativeChild(plan.runtimeRoot, plan.contextDirectory);
  const manifest = {
    ...plan.manifest,
    supplier: 'agy',
    policyVersion: 1,
    contextRoot: contextRoot ?? '',
    bytes: 0,
  } as const;
  const { counts } = manifest;
  if (
    !outboundAllowed(manifest) ||
    plan.references.length !== (counts.reference_images ?? 0) ||
    !referencesAllowed(plan.references) ||
    plan.skills.length !== (counts.skills ?? 0) ||
    plan.ledgers.length !== (counts.ledgers ?? 0) ||
    [...plan.skills, ...plan.ledgers].some((source) => !relativeChild(plan.skillsRoot, source))
  ) {
    throw new OutboundPolicyError();
  }
  return manifest;
}

/** Check the plan before invoking staging, then record the measured byte count before dispatch. */
export async function dispatchProductionOutbound<Context, Result>(
  plan: ProductionOutboundPlan,
  stage: ProductionOutboundStage<Context>,
  record: (manifest: OutboundDispatchManifest) => void,
  dispatch: (context: Context) => Promise<Result>,
): Promise<Result> {
  const manifest = requireOutboundPlan(plan);
  const { counts } = manifest;
  const staged = await stage(plan.contextDirectory);
  try {
    const measured = { ...manifest, bytes: staged.bytes, counts: staged.counts };
    if (
      !outboundAllowed(measured) ||
      manifest.categories.some((category) => measured.counts[category] !== counts[category]) ||
      staged.references.length !== plan.references.length ||
      !referencesAllowed(staged.references)
    ) {
      throw new OutboundPolicyError();
    }
    record(measured);
    return await dispatch(staged.context);
  } finally {
    await staged.close();
  }
}
