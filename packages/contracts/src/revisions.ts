/**
 * Optimistic revision preconditions for editable content.
 *
 * Every entity that carries `revision` and can be edited from more than one surface must be written
 * with the revision the writer was shown. Without that precondition two Studio tabs both read
 * revision 5, one saves 6, the other saves 7, and the first edit is gone with both writers told
 * they succeeded. `revision` is the only strong ordering guarantee the schema has, so it is the
 * only thing a precondition may compare — never `updated_at`, which is monotonically
 * non-decreasing rather than strictly increasing.
 *
 * The precondition is mandatory, never optional. A caller that omits `expectedRevision` is refused
 * with `INVALID_INPUT` rather than defaulted to "overwrite whatever is there": defaulting would
 * make the safe behaviour opt-in, and every caller that forgot would silently keep the old
 * last-writer-wins semantics.
 *
 * This module imports nothing on purpose. The Studio reaches these codes through
 * `loopback-transport/src/contracts/revisions`, and any import here would pull Zod — and through
 * the transport barrel, `discoverySchema` and its service-token field — into the browser bundle.
 * The same rule already governs `preflight.ts` and `approvals.ts`.
 */

/** The first revision every entity is created at. A precondition below this cannot be honest. */
export const FIRST_REVISION = 1;

export const KOC_PROFILE_REVISION_CONFLICT = 'KOC_PROFILE_REVISION_CONFLICT';
export const KOC_SCRIPT_REVISION_CONFLICT = 'KOC_SCRIPT_REVISION_CONFLICT';
export const KOC_REFERENCE_REVISION_CONFLICT = 'KOC_REFERENCE_REVISION_CONFLICT';

/**
 * One code per entity rather than a single shared `REVISION_CONFLICT`. A surface that edits a
 * script must be able to tell a stale script from a stale profile without parsing a message, and a
 * shared code would make the two indistinguishable at exactly the moment the user has to decide
 * which draft to reload.
 */
export const revisionConflictCodes = [
  KOC_PROFILE_REVISION_CONFLICT,
  KOC_SCRIPT_REVISION_CONFLICT,
  KOC_REFERENCE_REVISION_CONFLICT,
] as const;

export type RevisionConflictCode = (typeof revisionConflictCodes)[number];

export function isRevisionConflict(code: string): code is RevisionConflictCode {
  return (revisionConflictCodes as readonly string[]).includes(code);
}

/**
 * What a surface tells the user when its draft lost the race. Stated once so the Studio screens
 * cannot drift into describing the same durable refusal three different ways.
 */
export const REVISION_CONFLICT_MESSAGE =
  'Someone else changed this record since you loaded it. Your draft is untouched. ' +
  'Load the latest version to see what changed, then reapply your edit.';
