import { projectStudioJob } from '../../../packages/loopback-transport/src/contracts/studio';
/* ------------------------------------------------------------------------------------------------
 * The Studio's pure rules: decisions that are about the product rather than about React.
 *
 * Everything here is a function of its arguments — no hooks, no DOM, no client. It lives outside
 * `M06Studio.tsx` so the rules are read and tested on their own, the way `packages/contracts` holds
 * the rules the core shares. A rule that only exists inside a component can only be tested by
 * rendering one, which is how a rule ends up asserted by the markup that happens to show it.
 * ---------------------------------------------------------------------------------------------- */

// Pure generation-input rules now shared with the server's Prepare resolver (WS-B1-GEN E2); the
// Studio keeps importing them from here, so behaviour and call sites are unchanged.
export {
  effectiveProviderInputPlan,
  automaticReferenceOrigins,
  sceneCharacterAttachments,
  composeGenerationPrompt,
  type ProviderInputSourceRole,
  type PlannedProviderInput,
  type AutomaticReferenceOrigin,
} from '../../../packages/loopback-transport/src/contracts/generation';

import type { JobEventView } from '../../../packages/loopback-transport/src/contracts/index';
import type {
  ProviderCapabilityView,
  StudioGenerationResultView,
  StudioSceneResultView,
} from '../../../packages/loopback-transport/src/contracts/studio';

/**
 * One shot's own share of a scene's results (M06-2c1, design §1.6.4).
 *
 * On an explicit scene every generation carries the shot the store resolved it to, and a shot's
 * frame context — its choice owed, its newer results, its latest run — reads that shot's generations
 * only: one shot's output never decides anything about another. A null `shotId` is the implicit
 * shot, which owns the whole scene's results exactly as before.
 */
export function shotSceneResult(
  result: StudioSceneResultView | undefined,
  shotId: string | null,
): StudioSceneResultView | undefined {
  if (!result || shotId === null) return result;
  const generations = result.generations.filter((generation) => generation.shotId === shotId);
  return {
    ...result,
    requestedOutputCount: generations.reduce(
      (total, generation) => total + generation.requestedOutputCount,
      0,
    ),
    usableOutputCount: generations.reduce(
      (total, generation) => total + generation.usableOutputCount,
      0,
    ),
    generations,
  };
}

/**
 * Whether this scene owes somebody a decision about which image it uses (M06-1f §3).
 *
 * One definition, read by the surface that asks for the choice and by the surface that refuses
 * without it. A batch of four contains a choice; taking the first would put an image nobody picked
 * into a paid video generation, and a scene whose generation produced exactly one usable image
 * contains no choice at all, so nothing is owed.
 *
 * Only image candidates count, because a scene's frame is what the next step attaches as a
 * reference.
 */
export function sceneFrameChoiceOwed(
  result: StudioSceneResultView | undefined,
  frame: { assetId: string } | null | undefined,
): boolean {
  if (frame) return false;
  const choosable = (result?.generations ?? []).flatMap((generation) =>
    generation.candidates.filter(
      (candidate) => candidate.usable && (candidate.mimeType ?? '').startsWith('image/'),
    ),
  );
  return choosable.length > 1;
}

/* ------------------------------------------------------------------------------------------------
 * A scene has two states, and neither may overwrite the other (M06-1i §3).
 *
 * Scene 1 of "Debut Tiểu Hoa" read *0 trong 9 dùng được* over a stack of red blocks — failures a
 * later run had already superseded. The fix is not "the scene's status is its latest run": a scene
 * with a chosen, usable result whose newest experiment was refused is not a failed scene.
 *
 *   usability           from the frame chosen for the scene, or the usable results it has
 *   latest run outcome  from the newest generation of the scene, and nothing older
 *
 * Both are derived here, from the durable results, and neither gates anything. Starting a run
 * depends on the request's own prerequisites and nothing in a scene's history.
 * ---------------------------------------------------------------------------------------------- */

export type SceneUsability = 'frame_chosen' | 'usable' | 'none';

export function sceneUsability(
  result: StudioSceneResultView | undefined,
  frame: { assetId: string } | null | undefined,
): SceneUsability {
  if (frame) return 'frame_chosen';
  const usable = (result?.generations ?? []).some((generation) =>
    generation.candidates.some((candidate) => candidate.usable),
  );
  return usable ? 'usable' : 'none';
}

export type SceneRunOutcome =
  | 'running'
  | 'success'
  | 'partial'
  | 'refused'
  | 'failed'
  | 'uncertain'
  | 'attention'
  | 'cancelled';

export function generationOutcome(generation: StudioGenerationResultView): SceneRunOutcome {
  const projection = projectStudioJob(generation);
  if (projection.moving) return 'running';
  switch (projection.status) {
    case 'completed':
      return 'success';
    case 'unknown':
      return 'uncertain';
    case 'attention':
      return 'attention';
    case 'cancelled':
      return 'cancelled';
    case 'partial':
      return 'partial';
    case 'refused':
      return 'refused';
    default:
      return 'failed';
  }
}

/** The newest generation's outcome, or null for a scene nobody has run. */
export function sceneLatestRunOutcome(
  result: StudioSceneResultView | undefined,
): SceneRunOutcome | null {
  const latest = result?.generations.at(-1);
  return latest ? generationOutcome(latest) : null;
}

/**
 * Whether a generation is history a later run has already answered: it produced nothing usable,
 * and a generation after it did. Shown collapsed and marked, never removed.
 */
export function generationSuperseded(
  result: StudioSceneResultView,
  generation: StudioGenerationResultView,
): boolean {
  const index = result.generations.indexOf(generation);
  if (index < 0 || generation.candidates.some((candidate) => candidate.usable)) return false;
  return result.generations
    .slice(index + 1)
    .some((later) => later.candidates.some((candidate) => candidate.usable));
}

/**
 * Whether this scene has produced media since the frame it is using was decided (M06-1g §1).
 *
 * The machine no longer overwrites a frame a person chose, which is the fix; declining quietly
 * would be a smaller version of the same defect. So the surface says when a later generation has
 * produced a usable image the current frame is not, and the person decides whether to switch.
 *
 * Derived, not stored. The frame carries the job that produced it and the moment it was written,
 * and the scene's generations carry theirs — a usable image from a **different** job that finished
 * **after** the frame was written is, exactly, a result nobody has acted on. Nothing new is
 * persisted for this, because nothing new was learned.
 *
 * A frame with no `jobId` is a row written before M06-1f, which cannot say which job produced it.
 * Its timestamp still can, so the comparison stays honest: an older frame with newer results says
 * so, and a frame written after everything says nothing.
 */
export function sceneHasUnreviewedResults(
  result: StudioSceneResultView | undefined,
  frame: { createdAt: string; jobId: string | null } | null | undefined,
): boolean {
  if (!frame) return false;
  return (result?.generations ?? []).some(
    (generation) =>
      generation.jobId !== frame.jobId &&
      generation.updatedAt > frame.createdAt &&
      generation.candidates.some(
        (candidate) => candidate.usable && (candidate.mimeType ?? '').startsWith('image/'),
      ),
  );
}

/**
 * What the attachment step is waiting for right now, read from the job's own events (M06-1g §3).
 *
 * M06-1f made the silent step write evidence, and it wrote it to disk. The half a person actually
 * experiences was still a spinner: up to 180 seconds per reference with nothing on screen, which is
 * exactly what 2026-09-10 looked like. The durable events were already there and nothing read them.
 *
 * The latest `reference_attach_progress` event is the answer, because the events are appended in
 * order and each one supersedes the last. The bound comes **from the event**, not from a constant
 * in the browser: the adapter reports the deadline it is enforcing, so a person sees how long this
 * run will wait rather than how long some build once waited.
 *
 * `elapsedMilliseconds` is clamped at zero. A clock that disagrees with the core's by a second is
 * ordinary; a progress bar that runs backwards is not.
 */
export type ReferenceAttachWait = {
  ordinal: number;
  of: number;
  step: string;
  elapsedMilliseconds: number;
  deadlineMilliseconds: number;
};

export function referenceAttachWait(
  events: readonly JobEventView[],
  jobId: string,
  nowMilliseconds: number,
): ReferenceAttachWait | null {
  let latest: JobEventView | undefined;
  for (const event of events) {
    if (event.jobId !== jobId || event.eventType !== 'reference_attach_progress') continue;
    if (!latest || event.sequence > latest.sequence) latest = event;
  }
  if (!latest) return null;
  const { referenceOrdinal, referenceCount, step, stepDeadlineMilliseconds } = latest.payload;
  if (
    typeof referenceOrdinal !== 'number' ||
    typeof referenceCount !== 'number' ||
    typeof step !== 'string'
  )
    return null;
  const startedAt = Date.parse(latest.createdAt);
  return {
    ordinal: referenceOrdinal,
    of: referenceCount,
    step,
    elapsedMilliseconds: Number.isFinite(startedAt) ? Math.max(0, nowMilliseconds - startedAt) : 0,
    // A build whose worker predates the field reports no bound rather than a made-up one, and the
    // surface shows the step without a remaining time.
    deadlineMilliseconds:
      typeof stepDeadlineMilliseconds === 'number' ? stepDeadlineMilliseconds : 0,
  };
}

/** A filled Director proposal is usable only with the reference metadata and slot order it read. */
export function directorPromptOverride(
  text: string | undefined,
  filledContext: string | undefined,
  currentContext: string,
): string | undefined {
  return filledContext !== undefined && filledContext !== currentContext ? undefined : text;
}

/**
 * Which frame shapes a person may choose, for one media type (M06-1f §7).
 *
 * Derived from the providers' own declared capabilities, never a literal in a component. The Studio
 * used to offer `9:16`, `16:9` and `1:1` from a hardcoded list against a contract that accepted only
 * the first two, so one of the three options it showed could not be sent at all — while Flow's image
 * composer was offering five and its video composer two.
 *
 * The union across compatible providers is what a person may pick here; whether the **chosen**
 * provider admits the ratio they picked is checked again against that provider's own capability
 * before anything is sent. An empty answer means no capability declares one, and spec §9.1 is
 * explicit that unknown is not supported: the caller says so rather than falling back to a default.
 */
export function supportedAspectRatios(
  providers: readonly ProviderCapabilityView[],
  mediaType: 'image' | 'video',
): string[] {
  const ordered: string[] = [];
  for (const provider of providers) {
    if (!provider.supported) continue;
    for (const capability of provider.capabilities) {
      if (capability.mediaType !== mediaType) continue;
      for (const ratio of capability.aspectRatios)
        if (!ordered.includes(ratio)) ordered.push(ratio);
    }
  }
  return ordered;
}
