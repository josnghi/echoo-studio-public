import { describe, expect, it } from 'vitest';
import {
  evaluateFlowProjectContext,
  flowProjectContextDiagnostic,
  flowProjectIdsFromHrefs,
  parseFlowProjectId,
} from '../../apps/browser-worker/src/flow-project-identity';

/**
 * The authorized project for the M05 live matrix, and the only one any of these cases accepts.
 * It is written out rather than derived, because a guard tested against a value it computed itself
 * would only prove the computation agrees with itself.
 */
const AUTHORIZED = '8459e3ca-1f7b-42c5-b8d1-40dc3c0a1720';
const CONFIGURED = `https://labs.google/fx/tools/flow/project/${AUTHORIZED}`;
/** The observed post-redesign resolution of the same project. Same id, different host and path. */
const REDIRECTED = `https://flow.google.com/project/${AUTHORIZED}`;
const OTHER_PROJECT = '11111111-2222-4333-8444-555555555555';

describe('parseFlowProjectId', () => {
  it('reads the same project id from the configured URL and from the observed redirect target', () => {
    expect(parseFlowProjectId(CONFIGURED)).toBe(AUTHORIZED);
    expect(parseFlowProjectId(REDIRECTED)).toBe(AUTHORIZED);
  });

  it('normalizes away query, fragment, trailing path, and case', () => {
    expect(parseFlowProjectId(`${REDIRECTED}?utm_source=x&tab=1`)).toBe(AUTHORIZED);
    expect(parseFlowProjectId(`${REDIRECTED}#scene-2`)).toBe(AUTHORIZED);
    expect(parseFlowProjectId(`${REDIRECTED}/scene/3`)).toBe(AUTHORIZED);
    expect(parseFlowProjectId(`https://flow.google.com/project/${AUTHORIZED.toUpperCase()}`)).toBe(
      AUTHORIZED,
    );
  });

  it('reads no project from a generic landing page, the chooser, or a malformed id', () => {
    expect(parseFlowProjectId('https://labs.google/fx/tools/flow')).toBeNull();
    expect(parseFlowProjectId('https://flow.google.com/')).toBeNull();
    // The chooser lives under the plural segment. Substring matching would wrongly admit it.
    expect(parseFlowProjectId(`https://flow.google.com/projects/${AUTHORIZED}`)).toBeNull();
    expect(parseFlowProjectId('https://flow.google.com/project/not-a-uuid')).toBeNull();
    expect(parseFlowProjectId('https://flow.google.com/project/')).toBeNull();
    expect(parseFlowProjectId('not a url')).toBeNull();
  });
});

describe('the exact-project navigation guard', () => {
  const authorizedProjectId = parseFlowProjectId(CONFIGURED);

  it('accepts the exact authorized project', () => {
    expect(evaluateFlowProjectContext({ authorizedProjectId, currentUrl: CONFIGURED })).toEqual({
      ok: true,
      projectId: AUTHORIZED,
    });
  });

  /**
   * The case a naive guard fails. Comparing the final URL to the configured URL string would refuse
   * the correct page on every single run, because the provider rewrites host and path prefix.
   */
  it('accepts the observed labs.google to flow.google.com redirect for the same project id', () => {
    expect(evaluateFlowProjectContext({ authorizedProjectId, currentUrl: REDIRECTED })).toEqual({
      ok: true,
      projectId: AUTHORIZED,
    });
    expect(REDIRECTED).not.toBe(CONFIGURED);
  });

  it('accepts harmless query and trailing-path normalization on the authorized project', () => {
    expect(
      evaluateFlowProjectContext({
        authorizedProjectId,
        currentUrl: `${REDIRECTED}/scene/2?ref=nav#top`,
      }),
    ).toEqual({ ok: true, projectId: AUTHORIZED });
  });

  it('refuses a generic Flow landing page by name rather than by timing out', () => {
    expect(
      evaluateFlowProjectContext({
        authorizedProjectId,
        currentUrl: 'https://labs.google/fx/tools/flow',
      }),
    ).toEqual({ ok: false, reason: 'no_project_in_current_url', observedProjectId: null });
  });

  it('refuses the project chooser', () => {
    expect(
      evaluateFlowProjectContext({
        authorizedProjectId,
        currentUrl: 'https://flow.google.com/projects',
      }),
    ).toEqual({ ok: false, reason: 'no_project_in_current_url', observedProjectId: null });
  });

  it('refuses a different project and names the one it actually reached', () => {
    expect(
      evaluateFlowProjectContext({
        authorizedProjectId,
        currentUrl: `https://flow.google.com/project/${OTHER_PROJECT}`,
      }),
    ).toEqual({ ok: false, reason: 'different_project', observedProjectId: OTHER_PROJECT });
  });

  it('refuses when the configured URL names no project at all', () => {
    expect(
      evaluateFlowProjectContext({
        authorizedProjectId: parseFlowProjectId('https://labs.google/fx/tools/flow'),
        currentUrl: REDIRECTED,
      }),
    ).toEqual({
      ok: false,
      reason: 'authorized_project_not_configured',
      observedProjectId: null,
    });
  });

  it('refuses when the page states project identities and none of them is the authorized one', () => {
    expect(
      evaluateFlowProjectContext({
        authorizedProjectId,
        currentUrl: REDIRECTED,
        pageProjectIds: [OTHER_PROJECT],
      }),
    ).toEqual({
      ok: false,
      reason: 'page_evidence_contradicts_project',
      observedProjectId: AUTHORIZED,
    });
  });

  /**
   * Positive control for the rule above: the same corroboration path succeeds when the page does
   * name the authorized project, so the refusal proves the rule and not a broken evidence read.
   */
  it('accepts corroborating page evidence that names the authorized project', () => {
    expect(
      evaluateFlowProjectContext({
        authorizedProjectId,
        currentUrl: REDIRECTED,
        pageProjectIds: [OTHER_PROJECT, AUTHORIZED],
      }),
    ).toEqual({ ok: true, projectId: AUTHORIZED });
  });

  it('treats an empty page-evidence read as no contradiction', () => {
    expect(
      evaluateFlowProjectContext({
        authorizedProjectId,
        currentUrl: REDIRECTED,
        pageProjectIds: [],
      }),
    ).toEqual({ ok: true, projectId: AUTHORIZED });
  });
});

describe('page project evidence', () => {
  it('resolves relative and absolute project hrefs and ignores everything else', () => {
    expect(
      flowProjectIdsFromHrefs(
        [
          `/project/${AUTHORIZED}`,
          `https://flow.google.com/project/${OTHER_PROJECT}?x=1`,
          '/settings',
          null,
          'javascript:void(0)',
        ],
        REDIRECTED,
      ).sort(),
    ).toEqual([AUTHORIZED, OTHER_PROJECT].sort());
  });

  it('produces a content-free diagnostic carrying only ids and a reason', () => {
    expect(flowProjectContextDiagnostic({ ok: true, projectId: AUTHORIZED })).toBe(
      `flow.project:${AUTHORIZED}`,
    );
    expect(
      flowProjectContextDiagnostic({
        ok: false,
        reason: 'no_project_in_current_url',
        observedProjectId: null,
      }),
    ).toBe('flow.project:no_project_in_current_url:none');
  });
});
