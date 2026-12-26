// `@playwright/test` rather than `playwright`: it is the package this repository declares, and the
// bare `playwright` package is only present as its transitive dependency. Depending on something
// nobody declared would be reproducible today and a surprise the first time the lockfile moves.
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import {
  ADAPTER_DEFINITE_FAILURE,
  ADAPTER_DEFINITE_SUCCESS,
  ADAPTER_UNCERTAIN,
} from '../../../packages/contracts/src/index';
import type { CandidateObservation, LocatorRung } from '../../../packages/contracts/src/index';
import type { DomProbe, ResolutionEvidence } from './resolution';
import {
  captureSettingsEvidence,
  createAtomicSurfaceEvidenceProbe,
  observeInteractiveElement,
  SURFACE_SETTINGS_CONTROL_CANDIDATE_LIMIT,
  type InteractiveSnapshotRequest,
  type RawInteractiveElementObservation,
  type SurfaceEvidenceProbe,
  type SurfaceEvidenceRecorder,
  type SurfaceSettingsControlDescriptor,
} from './surface-evidence';

/**
 * The slice of a DOM element this file reads, declared locally.
 *
 * The repository compiles against Node's type library and not the DOM's, because nothing in the
 * runtime is supposed to touch a document. This code does — inside a callback that Playwright ships
 * to the browser — so it states exactly which members it uses instead of pulling the whole DOM
 * library into every Node build to satisfy one function.
 */
type ProbeElement = {
  getAttribute(name: string): string | null;
  closest(selector: string): ProbeElement | null;
  querySelectorAll(selector: string): ArrayLike<ProbeElement>;
  readonly parentElement: ProbeElement | null;
  readonly tagName: string;
  readonly textContent: string | null;
};
import type { BrowserOperationOutcome, BrowserSession } from './session';

/**
 * The only file in the repository outside `tests/e2e` that imports a browser-automation library.
 *
 * Playwright is forbidden everywhere by ESLint and by the runtime boundary test. That rule is not
 * relaxed for this task; a named zone is added for exactly this directory, the same shape as the
 * narrow `node:http` exceptions granted to `loopback-transport/src/server` and `service-client`.
 * Keeping the actual import in one file means the zone's width is an upper bound rather than a
 * description, and a test asserts that this remains the only file inside it that uses the library.
 *
 * ## Egress isolation
 *
 * Two independent mechanisms, because one of them alone would be a claim rather than a control:
 *
 * 1. **Chromium host resolution is broken for everything except loopback.**
 *    `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1` makes DNS fail for every name the
 *    browser tries to resolve, including anything the browser initiates on its own rather than on
 *    behalf of the page. Background networking, first-run probes, and component updates are
 *    disabled alongside it.
 * 2. **A context route aborts every request whose origin is not exactly the fixture's.** Loopback
 *    is not enough: a second loopback origin on a different port is still somewhere else, and the
 *    tests use exactly that as a trap to prove this is enforced rather than assumed.
 *
 * ## No credential, cookie, or profile
 *
 * `chromium.launch()` with `browser.newContext()` and no arguments creates an ephemeral context:
 * no `storageState`, no persistent user-data directory, no inherited cookies or storage. It is
 * created for one execution and closed in a `finally`, so nothing survives to be reused. There is
 * deliberately no parameter through which a caller could supply a profile path or stored state.
 */
export class PlaywrightBrowserSession implements BrowserSession {
  public launches = 0;

  public constructor(
    private readonly fixtureOrigin: string,
    private readonly options: {
      headless?: boolean;
      surfaceEvidence?: SurfaceEvidenceRecorder;
      captureSettingsEvidence?: boolean;
      settingsControl?: SurfaceSettingsControlDescriptor;
    } = {},
  ) {}

  public async runComposition(input: {
    prompt: string;
    beforeConsequentialAction: () => Promise<void>;
    onSurfaceReady: () => Promise<void>;
    resolveSubmit: (probe: DomProbe) => Promise<ResolutionEvidence>;
  }): Promise<BrowserOperationOutcome> {
    this.launches += 1;
    const browser: Browser = await chromium.launch({
      headless: this.options.headless ?? true,
      args: [
        // Everything except loopback fails to resolve, including requests the browser makes for
        // itself. This is the half of the isolation a page-level interceptor cannot provide.
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-default-apps',
        '--no-first-run',
        '--no-default-browser-check',
      ],
    });
    let context: BrowserContext | undefined;
    try {
      // Ephemeral by construction: a fresh context with no state, discarded below.
      context = await browser.newContext();
      const allowed = this.fixtureOrigin;
      await context.route('**/*', async (route) => {
        const target = new URL(route.request().url());
        if (target.origin !== allowed) {
          await route.abort('blockedbyclient');
          return;
        }
        await route.continue();
      });

      const page = await context.newPage();
      await page.goto(`${allowed}/compose`, { waitUntil: 'domcontentloaded' });
      await input.onSurfaceReady();

      // The consequential control is resolved *before* anything is typed, and that ordering is the
      // point rather than a detail. If the ladder cannot identify the control this page's submit
      // button is, the page is not one anybody verified, and filling a field on it is already an
      // interaction with something unknown. Resolving first means a refusal leaves the page exactly
      // as it was found: nothing clicked, nothing typed, nothing sent.
      //
      // Which element is chosen, and whether one may be chosen at all, is decided by a pure
      // function over the registry plan. This method contributes a bounded probe and nothing else.
      const evidence = await input.resolveSubmit(this.probeFor(page));
      if (!evidence.resolved) {
        // Nothing was typed and nothing was clicked; the page is exactly as it was found. A
        // definite negative, and the resolution happens first precisely so this stays true.
        await this.recordSurfaceEvidence(page, 'unresolved');
        return { kind: 'unresolved', outcome: ADAPTER_DEFINITE_FAILURE, evidence };
      }

      const field = page.locator('[data-echoo-field="prompt"]');
      if ((await field.count()) === 0) {
        await this.recordSurfaceEvidence(page, 'surface_changed');
        return {
          kind: 'surface_changed',
          outcome: ADAPTER_DEFINITE_FAILURE,
          missingElementKey: 'compose.prompt',
        };
      }
      await field.fill(input.prompt);

      const submit = page.locator(`[data-echoo-element-key="${evidence.elementKey}"]`);
      if ((await submit.count()) !== 1) {
        // Still before the click: the prompt was filled, which the fixture can see, but nothing
        // consequential has happened. A definite negative.
        await this.recordSurfaceEvidence(page, 'surface_changed');
        return {
          kind: 'surface_changed',
          outcome: ADAPTER_DEFINITE_FAILURE,
          missingElementKey: 'compose.submit',
        };
      }

      // The safety boundary. Committed durably before the click, never after: if this rejects, the
      // consequential action does not happen.
      await input.beforeConsequentialAction();
      await submit.click();
      await page.waitForLoadState('domcontentloaded');

      const rejection = page.locator('[data-echoo-error-code]');
      if ((await rejection.count()) > 0) {
        // The surface stated a refusal. That is an observation, so it is a definite negative even
        // though it happened after the click.
        return {
          kind: 'rejected',
          outcome: ADAPTER_DEFINITE_FAILURE,
          errorCode: (await rejection.first().getAttribute('data-echoo-error-code')) ?? 'UNKNOWN',
        };
      }
      const result = page.locator('[data-echoo-result-id]');
      if ((await result.count()) === 0) {
        // **After** the submit, with neither a result nor a refusal on the page. The consequential
        // action happened and nobody saw what it did, so this is `uncertain` rather than a failure
        // — the exact case KI-108 exists for, and the reason the classification cannot be derived
        // from `kind`: the two `surface_changed` returns above are definite negatives.
        await this.recordSurfaceEvidence(page, 'surface_changed');
        return {
          kind: 'surface_changed',
          outcome: ADAPTER_UNCERTAIN,
          missingElementKey: 'result.id',
        };
      }
      return {
        kind: 'result',
        outcome: ADAPTER_DEFINITE_SUCCESS,
        resultId: (await result.first().getAttribute('data-echoo-result-id')) ?? '',
      };
    } finally {
      // Discarded whatever happened, so no context outlives the execution that created it.
      await context?.close();
      await browser.close();
    }
  }

  /**
   * The browser-specific adapter for the shared observation and persistence mechanism.
   *
   * The module behind `surfaceEvidence` owns every allowlist, redaction rule, and output bound.
   * This method only binds that narrow port to the one fixture page this session created.
   */
  private async recordSurfaceEvidence(
    page: Page,
    ladderOutcome: 'surface_changed' | 'unresolved',
  ): Promise<void> {
    const recorder = this.options.surfaceEvidence;
    if (!recorder) return;
    const probe = this.evidenceProbeFor(page);
    await recorder.record({ provider: 'echoo.fixture', surface: 'compose', ladderOutcome }, probe);
    await captureSettingsEvidence({
      enabled: this.options.captureSettingsEvidence === true,
      ...(this.options.settingsControl ? { descriptor: this.options.settingsControl } : {}),
      context: { provider: 'echoo.fixture', ladderOutcome },
      recorder,
      port: {
        probe,
        locate: async (descriptor) => {
          const named =
            'accessibleName' in descriptor && descriptor.accessibleName !== undefined
              ? page.getByRole(descriptor.role, {
                  name: descriptor.accessibleName,
                  exact: true,
                })
              : page.getByRole(descriptor.role);
          const structuralSelector = [
            ...Object.entries(descriptor.requiredStableAttributes ?? {}).map(
              ([name, value]) =>
                `[${name}="${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"]`,
            ),
            ...(descriptor.requiredPresentAttributes ?? []).map((name) => `[${name}]`),
          ].join('');
          const locator = structuralSelector ? named.and(page.locator(structuralSelector)) : named;
          const total = await locator.count();
          const controls = [];
          for (
            let index = 0;
            index < Math.min(total, SURFACE_SETTINGS_CONTROL_CANDIDATE_LIMIT);
            index += 1
          ) {
            const candidate = locator.nth(index);
            const observation = (await candidate.evaluate(
              observeInteractiveElement,
            )) as unknown as RawInteractiveElementObservation;
            controls.push({
              role: observation.role,
              accessibleName: observation.accessibleName,
              stableAttributes: observation.stableAttributes,
              click: () => candidate.click(),
            });
          }
          return { controls, truncated: total > SURFACE_SETTINGS_CONTROL_CANDIDATE_LIMIT };
        },
        pressEscape: () => page.keyboard.press('Escape'),
      },
    });
  }

  private evidenceProbeFor(page: Page): SurfaceEvidenceProbe {
    return createAtomicSurfaceEvidenceProbe({
      pageUrl: () => page.url(),
      evaluateSnapshot: (request: InteractiveSnapshotRequest) =>
        page.evaluate(observeInteractiveElement, request),
    });
  }

  /**
   * The bounded probe the ladder is given.
   *
   * Both methods answer a stated question about a stated number of elements. There is deliberately
   * no method that means "look around for something suitable": §23.2 forbids searching
   * indefinitely, and a probe that could express an open search would leave that a matter of
   * discipline rather than of structure.
   *
   * Observations carry the adapter's own element key and the allowlisted structural facts, never a
   * Playwright handle, a DOM path, or anything the page said — those are resource bindings and
   * session content respectively, and neither leaves this file.
   */
  private probeFor(page: Page): DomProbe {
    const observe = async (locator: Locator, limit: number): Promise<CandidateObservation[]> => {
      const total = Math.min(await locator.count(), limit);
      const observations: CandidateObservation[] = [];
      for (let index = 0; index < total; index += 1) {
        observations.push(
          await locator.nth(index).evaluate((element: ProbeElement): CandidateObservation => {
            const attributes: Record<string, string> = {};
            for (const name of [
              'aria-label',
              'aria-labelledby',
              'aria-disabled',
              'data-echoo-action',
              'data-echoo-field',
              'data-echoo-form',
              'data-testid',
              'name',
              'role',
              'type',
            ]) {
              const value = element.getAttribute(name);
              if (value !== null) attributes[name] = value;
            }
            const ancestors: string[] = [];
            for (let node = element.parentElement; node; node = node.parentElement) {
              ancestors.unshift(node.getAttribute('role') ?? node.tagName.toLowerCase());
            }
            const container = element.closest('form') ?? element.parentElement;
            const found = container?.querySelectorAll('label');
            const labels: string[] = [];
            for (let position = 0; position < (found?.length ?? 0); position += 1) {
              labels.push(found?.[position]?.textContent ?? '');
            }
            const descendantTexts = Array.from(element.querySelectorAll('*'))
              .slice(0, 16)
              .map((descendant) => (descendant.textContent ?? '').trim())
              .filter((text) => text.length > 0 && text.length <= 64);
            return {
              elementKey: element.getAttribute('data-echoo-element-key') ?? '',
              role:
                element.getAttribute('role') ??
                (element.tagName === 'BUTTON'
                  ? 'button'
                  : element.tagName === 'INPUT'
                    ? 'textbox'
                    : element.tagName.toLowerCase()),
              accessibleName:
                element.getAttribute('aria-label') ?? (element.textContent ?? '').trim(),
              stableAttributes: attributes,
              nearbyLabels: labels,
              ancestorSignature: ancestors,
              interactionType: element.tagName === 'BUTTON' ? 'click' : 'fill',
              descendantTexts,
            };
          }),
        );
      }
      return observations;
    };

    return {
      probeExact: async (selector, limit) => observe(page.locator(selector), limit),
      probeDescriptor: async (_rung: LocatorRung, _descriptor, limit) =>
        // One bounded sweep of the interactive controls, scored by the pure decider. The rung and
        // descriptor are not used to narrow the query, because narrowing by them here would move
        // part of the decision into this file, where it could not be tested without a browser.
        observe(page.locator('button, input, select, textarea, a[href], [role]'), limit),
    };
  }
}
