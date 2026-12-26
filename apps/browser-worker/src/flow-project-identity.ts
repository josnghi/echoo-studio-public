/**
 * The authorized-project boundary for the Google Flow surface.
 *
 * ## Why this exists
 *
 * A live run must happen inside one exact, already-created provider project. The first paid attempt
 * proved what happens without that assertion: the owned tab opened Flow, the provider served a
 * surface that was not the authorized project, and the adapter fell into the long composer
 * hydration wait. The job looked like it had hung. A hang is the worst possible presentation of a
 * refusal, because nothing in the durable record names what actually went wrong.
 *
 * So project context is asserted explicitly, and a page that is not the authorized project is a
 * **typed pre-consequential refusal** rather than a timeout.
 *
 * ## Why the guard is keyed on the project id and not the configured URL
 *
 * MACHINE-OBSERVED, 2026-09-03: navigation started at
 * `https://labs.google/fx/tools/flow/project/<id>` resolves to `https://flow.google.com/project/<id>`.
 * The provider rewrites both host and path prefix and keeps the project id. A guard that compared
 * `page.url()` to the configured string would therefore refuse the correct page on every run.
 *
 * The stable identity across that rewrite is the project id itself, so that is what is compared.
 * Host, path prefix, trailing path, query, and fragment are all presentation and are normalized
 * away. What is *not* normalized away is the absence of a project id: a generic Flow landing page
 * and a project chooser both fail to name one, and both are refusals.
 *
 * ## What this module deliberately cannot do
 *
 * It cannot create a project, choose one, or infer one. There is no "first project", no "most
 * recent project", and no fallback: the authorized id comes from configuration, and every other
 * page is refused. Linking an Echoo project to a provider project is a separate first-class action
 * with a person behind it, and it is not in M05.
 */

/** The provider's project identity shape. Machine-observed as a lowercase RFC 4122-style UUID. */
const FLOW_PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * The exact path segment that introduces a project id.
 *
 * Singular, and the singularity matters: the provider's chooser lives under `/projects`, which must
 * never satisfy this guard. Comparing whole segments rather than searching the path for a substring
 * is what keeps those two apart.
 */
const PROJECT_SEGMENT = 'project';

/**
 * The authorized project id carried by a configured or observed URL, or `null`.
 *
 * Tolerant of everything that is presentation — `labs.google/fx/tools/flow/project/<id>` and
 * `flow.google.com/project/<id>` both yield the same id, as do trailing path segments, a query
 * string, and a fragment. Intolerant of everything that is identity: no segment named exactly
 * `project`, no id after it, or an id that is not the observed provider shape all yield `null`.
 */
export function parseFlowProjectId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
  // The last `project` segment, so a longer provider path prefix cannot shadow the real one.
  const index = segments.lastIndexOf(PROJECT_SEGMENT);
  if (index === -1) return null;
  const candidate = segments[index + 1];
  if (candidate === undefined) return null;
  const decoded = decodeURIComponent(candidate);
  return FLOW_PROJECT_ID.test(decoded) ? decoded.toLowerCase() : null;
}

/** Why a page was refused. Each is a distinct diagnosis a person can act on, never a timeout. */
export const flowProjectContextRefusalReasons = [
  /** The configured compose URL names no project, so no live run has an authorized project at all. */
  'authorized_project_not_configured',
  /** The current page names no project: a generic Flow landing page, or the project chooser. */
  'no_project_in_current_url',
  /** The current page names a project, and it is not the authorized one. */
  'different_project',
  /** The page's own project references name some other project, never the authorized one. */
  'page_evidence_contradicts_project',
  /**
   * The page never stated a project identity of its own within the bound.
   *
   * MACHINE-OBSERVED, 2026-09-04: the authorized project's hydrated page emits its own
   * `/project/<id>` hrefs, and it does so before the composer resolves. A well-formed URL for a
   * project that is not really there keeps its id in the address bar and never produces that
   * evidence — so silence here is a refusal, arrived at in seconds, rather than the composer
   * hydration timeout it used to be.
   */
  'no_project_evidence_on_page',
] as const;
export type FlowProjectContextRefusalReason = (typeof flowProjectContextRefusalReasons)[number];

export type FlowProjectContextEvaluation =
  | { ok: true; projectId: string }
  | {
      ok: false;
      reason: FlowProjectContextRefusalReason;
      /** The project the page actually represents, when it represents one at all. */
      observedProjectId: string | null;
    };

/**
 * Whether the observed page still represents the exact authorized project.
 *
 * `pageProjectIds` is corroboration from the page itself — project references the surface owns,
 * such as its own navigation links. It is used the fail-closed way round: when the page states a
 * project identity of its own, one of those statements must be the authorized project.
 *
 * Whether *silence* is a refusal depends on `pageEvidenceSettled`, and that distinction was settled
 * by running the cheapest experiment rather than by reasoning (ENGINEERING_STANDARDS §13). Two live
 * observations on 2026-09-04: the authorized project's page does emit its own `/project/<id>`
 * hrefs, and a well-formed URL naming a project that is not there keeps its id in the address bar
 * while never emitting them. So a settled empty read is a refusal — it is the only signal that
 * separates "the right project" from "a URL that merely looks right".
 */
export function evaluateFlowProjectContext(input: {
  authorizedProjectId: string | null;
  currentUrl: string;
  pageProjectIds?: readonly string[];
  /**
   * Whether the page has finished stating what it is.
   *
   * The corroboration is read twice: once while the surface may still be hydrating, when an empty
   * list means "not yet", and once when the bound has passed, when an empty list means "never". Only
   * the second is a refusal, and it exists because a URL alone was observed to be satisfiable by a
   * project that is not there.
   */
  pageEvidenceSettled?: boolean;
}): FlowProjectContextEvaluation {
  const authorized = input.authorizedProjectId?.toLowerCase() ?? null;
  if (!authorized || !FLOW_PROJECT_ID.test(authorized)) {
    return { ok: false, reason: 'authorized_project_not_configured', observedProjectId: null };
  }
  const observed = parseFlowProjectId(input.currentUrl);
  if (!observed) {
    return { ok: false, reason: 'no_project_in_current_url', observedProjectId: null };
  }
  if (observed !== authorized) {
    return { ok: false, reason: 'different_project', observedProjectId: observed };
  }
  const pageIds = (input.pageProjectIds ?? []).map((value) => value.toLowerCase());
  if (pageIds.length > 0 && !pageIds.includes(authorized)) {
    return { ok: false, reason: 'page_evidence_contradicts_project', observedProjectId: observed };
  }
  if (pageIds.length === 0 && input.pageEvidenceSettled === true) {
    return { ok: false, reason: 'no_project_evidence_on_page', observedProjectId: observed };
  }
  return { ok: true, projectId: authorized };
}

/** The project ids a page states about itself, extracted from its own project-bearing hrefs. */
export function flowProjectIdsFromHrefs(
  hrefs: readonly (string | null)[],
  baseUrl: string,
): string[] {
  const ids = new Set<string>();
  for (const href of hrefs) {
    if (!href) continue;
    let absolute: string;
    try {
      absolute = new URL(href, baseUrl).toString();
    } catch {
      continue;
    }
    const id = parseFlowProjectId(absolute);
    if (id) ids.add(id);
  }
  return [...ids];
}

/** A one-line, content-free diagnostic key. Carries ids and a reason, never page text. */
export function flowProjectContextDiagnostic(evaluation: FlowProjectContextEvaluation): string {
  return evaluation.ok
    ? `flow.project:${evaluation.projectId}`
    : `flow.project:${evaluation.reason}:${evaluation.observedProjectId ?? 'none'}`;
}
