import { LabAttachedChromeSession as AttachedChromeSession } from '../helpers/chrome-broker';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { chromium, expect, test, type Browser } from '@playwright/test';
import { EchooApplication } from '../../packages/application/src/index';
import {
  chromeDebugEndpoint,
  LIVE_ATTACH_NO_CONTEXT,
  LIVE_ATTACH_UNREACHABLE,
  LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
  LIVE_PROVIDER,
  LIVE_SURFACE,
  LIVE_TARGET_SUBMIT,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import {
  canonicalizeProviderMediaUrl,
  ChromeAttachError,
  clearSlatePrompt,
  observeSlatePrompt,
  exactSurfaceControlSelector,
  GOOGLE_FLOW_PICKER_REOPEN_BOUND_MILLISECONDS,
  locateExactSurfaceControl,
  locateSettingsControlCandidates,
  observeComposerAttachments,
  observeProviderReasonFragments,
  probeExactSurfaceControl,
  probeSettingsSurfaceControl,
  providerMediaIdentity,
  typeSlatePromptOnce,
} from '../../apps/browser-worker/src/attached-chrome-session';
import {
  nextGoogleFlowCandidateVersion,
  seedGoogleFlowLocatorCandidate,
} from '../../apps/browser-worker/src/google-flow-bootstrap';
import {
  GOOGLE_FLOW_EXPECTED_SUBMIT,
  GOOGLE_FLOW_PROMPT_CONTROL,
  GOOGLE_FLOW_SETTINGS_CONTROL,
} from '../../apps/browser-worker/src/google-flow-surface';
import {
  GOOGLE_FLOW_POLICY_REFUSAL_COPY_SHAPE,
  GOOGLE_FLOW_PROVIDER_FAILURE_COPY_SHAPE,
} from '../../apps/browser-worker/src/google-flow-batch-cohort';
import { providerReasonFromFragments } from '../../apps/browser-worker/src/google-flow-provider-reason';
import {
  attributeGoogleFlowInventory,
  classifyGoogleFlowPrecreateTransition,
  type GoogleFlowResultInventory,
} from '../../apps/browser-worker/src/google-flow-reconciliation';
import {
  referenceAttachFailureCode,
  referenceAttachStageFromElementKey,
} from '../../apps/browser-worker/src/google-flow-reference-attach';
import { resolveTarget, type DomProbe } from '../../apps/browser-worker/src/resolution';
import {
  isAllowedSettingsControl,
  SurfaceEvidenceStore,
} from '../../apps/browser-worker/src/surface-evidence';
import {
  BROWSER_LAB_LIBRARY_TOKENS,
  BROWSER_LAB_UPLOAD_TOKENS,
  BROWSER_LAB_PROJECT_ID,
  startBrowserLab,
  type BrowserLab,
} from '../helpers/browser-lab';

type SettingsFixtureElement = {
  setAttribute(name: string, value: string): void;
  textContent: string | null;
};

/**
 * M04B. Echoo attaches to a browser it did not start, works in one tab, and leaves everything else
 * exactly as it found it (D-093).
 *
 * ## Why this is an E2E test and not an integration one
 *
 * There is no honest way to fake this. The claims are about a **real** browser process with real
 * tabs: that the browser survives, that its other tabs are not navigated or closed, and that Echoo
 * never enumerates them. A scripted session asserting all three would be asserting its own script.
 *
 * So this spec plays the operator: it starts a Chromium with a debug port — the thing the person
 * does by hand — opens three tabs in it, and then hands Echoo nothing but the port number. Every
 * page in this spec is served by the offline fixture lab, so the whole thing runs with no network
 * and no provider.
 *
 * The one thing it deliberately does *not* reproduce is the sign-in, because Google blocks that in
 * an automated browser and that is the entire reason M04B exists. What is under test here is tab
 * hygiene and attachment, which are independent of who is signed in.
 */
test.describe('attached Chrome', () => {
  test('inventory reader names a bounded rendered-tile window instead of silently truncating', async ({
    page,
  }) => {
    const ids = Array.from(
      { length: 513 },
      (_, index) => `flow_media_sha256_${index.toString(16).padStart(64, '0')}`,
    );
    await page.setContent(
      ids
        .map(
          (id) =>
            `<div data-tile-id="${id}"><img src="data:image/png;base64,iVBORw0KGgo=" /></div>`,
        )
        .join(''),
    );
    const session = new AttachedChromeSession(
      `http://127.0.0.1/project/${BROWSER_LAB_PROJECT_ID}`,
      40_000,
    );
    const reader = session as unknown as {
      readResultInventory: (target: typeof page) => Promise<GoogleFlowResultInventory>;
    };
    const windowed = await reader.readResultInventory(page);
    expect(windowed).toMatchObject({
      readComplete: false,
      inventoryCoverage: 'window_or_unknown',
      renderedTileCount: 0,
      legacyTileCount: 513,
      readWindow: 512,
    });
    expect(windowed.items).toHaveLength(512);
    expect(windowed.orderedIds).toEqual(ids.slice(0, 512));

    await page.setContent(
      ids
        .slice(0, 512)
        .map(
          (id) =>
            `<div data-tile-id="${id}"><img src="data:image/png;base64,iVBORw0KGgo=" /></div>`,
        )
        .join(''),
    );
    const atLimit = await reader.readResultInventory(page);
    expect(atLimit).toMatchObject({
      readComplete: false,
      inventoryCoverage: 'window_or_unknown',
      legacyTileCount: 512,
      readWindow: 512,
    });
    await page.setContent(
      ids
        .slice(0, 511)
        .map(
          (id) =>
            `<div data-tile-id="${id}"><img src="data:image/png;base64,iVBORw0KGgo=" /></div>`,
        )
        .join(''),
    );
    const complete = await reader.readResultInventory(page);
    expect(complete).toMatchObject({
      readComplete: true,
      inventoryCoverage: 'window_or_unknown',
      legacyTileCount: 511,
      readWindow: 511,
    });
  });

  test('fully reads a virtualized DOM window and refuses a surfaced older tile', async ({
    page,
  }) => {
    const lab = await startBrowserLab();
    lab.serveVariant('flow');
    try {
      await page.goto(`${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}?grid=3&virtualOffscreen=1`);
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        40_000,
      );
      const reader = session as unknown as {
        readResultInventory: (target: typeof page) => Promise<GoogleFlowResultInventory>;
      };
      const before = await reader.readResultInventory(page);
      expect(before).toMatchObject({
        readComplete: true,
        inventoryCoverage: 'window_or_unknown',
        renderedTileCount: 3,
      });
      expect(
        await page.evaluate(() =>
          (
            globalThis as unknown as { surfaceVirtualOldTile: () => boolean }
          ).surfaceVirtualOldTile(),
        ),
      ).toBe(true);
      const after = await reader.readResultInventory(page);
      expect(after).toMatchObject({
        readComplete: true,
        inventoryCoverage: 'window_or_unknown',
        renderedTileCount: 3,
      });
      expect(attributeGoogleFlowInventory(before, after, 'video')).toEqual({
        kind: 'window_unprovable',
        newResultCount: 1,
      });
      expect(
        classifyGoogleFlowPrecreateTransition(
          before,
          after,
          new Set(before.items.map((item) => item.providerResultId)),
        ),
      ).toMatchObject({ valid: false, windowUnprovable: true, additions: [] });
    } finally {
      await lab.close();
    }
  });

  /** How the operator starts their own browser, reduced to what this spec needs. */
  async function operatorChrome(port: number): Promise<Browser> {
    return chromium.launch({
      args: [
        `--remote-debugging-port=${String(port)}`,
        '--no-first-run',
        '--no-default-browser-check',
      ],
    });
  }

  /**
   * An ephemeral port for the operator's Chrome.
   *
   * Chosen from the high range rather than fixed, so two runs of this suite on one machine cannot
   * collide. `isUsableDebugPort` requires above 1024; this stays well clear.
   */
  function debugPort(): number {
    return 40_000 + Math.floor(Math.random() * 20_000);
  }

  test('uses the unique native clear once, then keyboard input once against Slate', async ({
    page,
  }) => {
    await page.setContent(`
      <div role="textbox" aria-multiline="true" contenteditable="true" data-slate-editor="true">
        <span data-slate-node="text"><span>stale prompt</span></span>
      </div>
      <button id="clear-prompt" type="button"><span>close</span><span>Clear prompt</span></button>
      <script>
        const editor = document.querySelector('[data-slate-editor="true"]');
        document.querySelector('#clear-prompt').addEventListener('click', () => {
          const placeholder = document.createElement('span');
          placeholder.dataset.slatePlaceholder = 'true';
          placeholder.textContent = 'What do you want to create?';
          editor.replaceChildren(placeholder);
        });
        editor.addEventListener('beforeinput', () => {
          editor.querySelector('[data-slate-placeholder]')?.remove();
        });
        editor.addEventListener('input', () => {
          if ((editor.textContent || '').trim() === '') {
            const placeholder = document.createElement('span');
            placeholder.dataset.slatePlaceholder = 'true';
            placeholder.textContent = 'What do you want to create?';
            editor.replaceChildren(placeholder);
          }
        });
      </script>
    `);
    const editor = page.locator('[data-slate-editor="true"]');
    const cleared = await clearSlatePrompt(page, editor);
    expect(cleared).toMatchObject({
      slateEditor: true,
      placeholderSupported: true,
      placeholderPresentAfter: true,
      observedCharacterCount: 0,
      nativeClearControlObserved: true,
      nativeClearClicks: 1,
      verified: true,
    });

    const value = 'A simple red sphere on a plain white background.';
    const typed = await typeSlatePromptOnce(page, editor, value, cleared.placeholderSupported);
    expect(typed).toMatchObject({
      slateEditor: true,
      placeholderPresent: false,
      expectedCharacterCount: value.length,
      observedCharacterCount: value.length,
      exactVisibleTextMatch: true,
      nonEmpty: true,
      verified: true,
    });
    expect(await editor.textContent()).toBe(value);
  });

  /**
   * M06-1h §6. A prompt with a line break verifies as the prompt it is.
   *
   * On 2026-09-15 every refused run typed a prompt with exactly one newline, and both successes —
   * each with two ingredient chips already attached — typed prompts with none. Chromium renders the
   * inserted newline as a second `<p>`, and `textContent` joins paragraphs with nothing between them,
   * so the verifier read the prompt back one character short. Measured on this composer shape before
   * the fix: 63 expected, 62 observed, `exactVisibleTextMatch` false, `nonEmpty` true, placeholder
   * supported and present both false.
   *
   * The negative control is the second half: a composer that changes one character is still refused,
   * so restoring line boundaries did not loosen the character-for-character comparison.
   */
  test('verifies a multi-line prompt exactly, and still refuses one the editor changed', async ({
    page,
  }) => {
    const value = 'Tiểu Hoa đi dạo trong công viên.\nNhân vật Tiểu Hoa: tóc đen dài';
    await page.setContent(`
      <flow-base-prompt-box>
        <div class="ProseMirror" contenteditable="true"><p><br></p></div>
        <flow-ingredient-chip><button aria-label="Ingredient">cancel</button></flow-ingredient-chip>
      </flow-base-prompt-box>
    `);
    const editor = page.locator('.ProseMirror');
    const cleared = await clearSlatePrompt(page, editor);
    const typed = await typeSlatePromptOnce(page, editor, value, cleared.placeholderSupported);
    expect(
      await editor.evaluate(
        (element: { querySelectorAll(selector: string): { length: number } }) =>
          element.querySelectorAll('p').length,
      ),
      'the browser really did split the prompt into two paragraphs',
    ).toBe(2);
    expect(typed).toMatchObject({
      expectedCharacterCount: 63,
      observedCharacterCount: 63,
      exactVisibleTextMatch: true,
      nonEmpty: true,
      verified: true,
    });

    await editor.evaluate(
      (element: { lastElementChild: { append(text: string): void } | null }) => {
        element.lastElementChild?.append('!');
      },
    );
    expect(await observeSlatePrompt(editor, value, cleared.placeholderSupported)).toMatchObject({
      expectedCharacterCount: 63,
      observedCharacterCount: 64,
      exactVisibleTextMatch: false,
      verified: false,
    });
  });

  test('recognizes an already-empty Slate composer without issuing a clear keystroke', async ({
    page,
  }) => {
    await page.setContent(`
      <div role="textbox" aria-multiline="true" contenteditable="true" data-slate-editor="true">
        <span data-slate-placeholder="true">What do you want to create?</span>
      </div>
      <script>
        window.clearKeydownCount = 0;
        document.addEventListener('keydown', () => { window.clearKeydownCount += 1; });
      </script>
    `);
    const evidence = await clearSlatePrompt(page, page.locator('[data-slate-editor="true"]'));
    expect(evidence).toMatchObject({
      placeholderPresentBefore: true,
      placeholderPresentAfter: true,
      observedCharacterCount: 0,
      nativeClearControlObserved: false,
      nativeClearClicks: 0,
      verified: true,
    });
    expect(
      await page.evaluate(
        () => (globalThis as unknown as { clearKeydownCount: number }).clearKeydownCount,
      ),
    ).toBe(0);
  });

  /**
   * M06-1i §6. The provider's own words for a failed tile, read in the browser.
   *
   * The card is the shape M04 recorded: a warning icon, a `Failed` heading, the provider's message,
   * the no-charge line, and retry/undo/delete controls. Only the sentences come back; the heading,
   * the icon ligature and the controls do not. The sibling tile completed and has nothing to say.
   */
  test('reads a failed tile’s own sentences and nothing around them', async ({ page }) => {
    const policy =
      'This prompt might violate our policies about generating prominent people. Please try a different prompt or send feedback.';
    const noCharge = 'You have not been charged for this generation.';
    await page.setContent(`
      <div class="batch-container">
        <flow-grid-tile-container>
          <div class="failure-card">
            <i class="google-symbols">warning</i>
            <span>Failed</span>
            <p>${policy}</p>
            <p>${noCharge}</p>
            <button type="button">refresh Retry</button>
            <button type="button">undo Reuse prompt</button>
            <button type="button">delete Delete</button>
          </div>
        </flow-grid-tile-container>
        <flow-grid-tile-container>
          <flow-image-tile><img src="https://provider.invalid/media/one" alt="" /></flow-image-tile>
        </flow-grid-tile-container>
      </div>
    `);
    const fragments = await page
      .locator('.batch-container')
      .evaluate(observeProviderReasonFragments, {
        policyShape: GOOGLE_FLOW_POLICY_REFUSAL_COPY_SHAPE,
        failureShape: GOOGLE_FLOW_PROVIDER_FAILURE_COPY_SHAPE,
      });
    expect(fragments).toEqual({ 1: [policy, noCharge], 2: [] });
    expect(providerReasonFromFragments(fragments[1] ?? [], 'a calm shoreline at dawn')).toBe(
      `${policy} ${noCharge}`,
    );

    // Negative control: a card that quotes the prompt is read, and then withheld whole.
    const prompt = 'a calm shoreline at dawn with a red umbrella';
    await page.setContent(`
      <div class="batch-container">
        <flow-grid-tile-container>
          <span>Failed</span>
          <p>${policy} Your prompt: ${prompt}</p>
          <p>${noCharge}</p>
        </flow-grid-tile-container>
      </div>
    `);
    const quoting = await page
      .locator('.batch-container')
      .evaluate(observeProviderReasonFragments, {
        policyShape: GOOGLE_FLOW_POLICY_REFUSAL_COPY_SHAPE,
        failureShape: GOOGLE_FLOW_PROVIDER_FAILURE_COPY_SHAPE,
      });
    expect(quoting[1]?.length).toBe(2);
    expect(providerReasonFromFragments(quoting[1] ?? [], prompt)).toBeNull();
  });

  test('reads zero chips and an empty prompt when results exist outside an empty composer', async ({
    page,
  }) => {
    await page.setContent(`
      <section id="historical-batch">
        <flow-ingredient-chip><button aria-label="Ingredient">add</button></flow-ingredient-chip>
        <flow-ingredient-chip><button aria-label="Ingredient">add</button></flow-ingredient-chip>
      </section>
      <flow-base-prompt-box>
        <div class="ProseMirror" contenteditable="true"></div>
      </flow-base-prompt-box>
    `);

    const prompt = page.locator('.ProseMirror');
    const observed = await prompt.evaluate(observeComposerAttachments);
    expect(observed).toEqual({
      ingredientCount: 0,
      mediaCount: 0,
      mediaUrls: [],
    });
    expect(await prompt.textContent()).toBe('');
    expect(await page.locator('flow-ingredient-chip').count()).toBe(2);
  });

  /** The ladder wiring the readiness pass uses, reduced to what these tests need. */
  function resolver(store: SqliteStore, version: number) {
    return async (probe: DomProbe) =>
      resolveTarget(
        {
          provider: LIVE_PROVIDER,
          surface: LIVE_SURFACE,
          targetKey: LIVE_TARGET_SUBMIT,
          version,
          rungs: store.locatorCandidateRungs(
            LIVE_PROVIDER,
            LIVE_SURFACE,
            LIVE_TARGET_SUBMIT,
            version,
          ),
          expected: GOOGLE_FLOW_EXPECTED_SUBMIT,
        },
        probe,
        8,
      );
  }

  /**
   * The label of one evidence file: `<provider>--<job>--<label>--<time>.json`, or the older
   * `<provider>--<label>--<time>.json` for a capture no job owns.
   */
  function evidenceLabel(filePath: string): string {
    const parts = path.basename(filePath, '.json').split('--');
    return (parts.length >= 4 ? parts[2] : parts[1]) ?? '';
  }

  function temporaryStore(): { store: SqliteStore; root: string; version: number } {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-attach-'));
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'));
    const version = nextGoogleFlowCandidateVersion(store);
    seedGoogleFlowLocatorCandidate(store, version);
    return { store, root, version };
  }

  /** Three tabs the operator already had open. One of them is deliberately not the provider. */
  async function operatorTabs(browser: Browser, lab: BrowserLab): Promise<string[]> {
    const urls = [
      `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
      `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}?tab=2`,
      `${lab.origin}/media.mp4`,
    ];
    for (const url of urls) {
      const page = await browser.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded' });
    }
    return urls;
  }

  /**
   * The tab census, taken through the test's **own** connection.
   *
   * It has to be a separate connection and not the launched `Browser` handle. Playwright's handle
   * only lists pages that handle created, so a tab opened by a different CDP client is invisible to
   * it — and a census that could not see Echoo's tab would report "the count is unchanged" no matter
   * what Echoo did, which is the definition of a vacuous assertion. A fresh attachment sees the
   * browser as it actually is.
   *
   * Enumerating tabs is precisely what Echoo must never do, so the fact that only the test does it
   * is the shape of the whole claim rather than an inconvenience.
   */
  async function census(port: number): Promise<string[]> {
    const observer = await chromium.connectOverCDP(chromeDebugEndpoint(port));
    try {
      return observer.contexts().flatMap((context) => context.pages().map((page) => page.url()));
    } finally {
      await observer.close();
    }
  }

  /** Test-only observer used to simulate provider state changing while the final gates run. */
  async function setCurrentSubmitState(
    port: number,
    composeOrigin: string,
    value: string,
  ): Promise<void> {
    const observer = await chromium.connectOverCDP(chromeDebugEndpoint(port));
    try {
      const page = observer
        .contexts()
        .flatMap((context) => context.pages())
        .find((candidate) => candidate.url().startsWith(composeOrigin));
      if (!page) throw new Error('the test observer must find the attached-session tab');
      await page
        .getByRole('button', { name: 'arrow_forwardCreate', exact: true })
        .evaluate(
          (button: SettingsFixtureElement, state: string) =>
            button.setAttribute('aria-disabled', state),
          value,
        );
    } finally {
      await observer.close();
    }
  }

  // ---------------------------------------------------------------- AC 1 and AC 2

  /**
   * The whole hygiene claim in one run: attach, open one tab, do a complete generation in it, close
   * that tab, disconnect — and leave a browser that is still running with its three original tabs
   * untouched.
   *
   * The tab census is taken by this spec through its **own** connection, never through Echoo's:
   * enumerating tabs is precisely what Echoo must not do, so the test doing it is the point.
   */
  test('works in its own tab and leaves the operator browser untouched', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    const lines: string[] = [];
    try {
      const originalUrls = await operatorTabs(browser, lab);
      const before = await census(port);
      expect(
        before.length,
        'the operator has tabs open before Echoo attaches',
      ).toBeGreaterThanOrEqual(3);

      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        port,
        new SurfaceEvidenceStore(root, {
          pollScheduler: { wait: async () => undefined },
          writeLine: (line) => lines.push(line),
        }),
      );
      let boundaryCrossed = false;
      const outcome = await session.runGeneration({
        prompt: 'a calm shoreline at dawn',
        onSurfaceReady: async () => undefined,
        resolveSubmit: resolver(store, version),
        beforeConsequentialAction: async () => {
          boundaryCrossed = true;
        },
        onConsequentialActionStarting: async () => undefined,
        onProviderLifecycle: async () => undefined,
        onReconciliationObservation: async () => undefined,
      });

      // A complete run: the ladder resolved, the prompt was typed, the submit landed, and the
      // provider-owned result was attributed without opening a media menu or internal endpoint.
      expect(outcome.kind).toBe('batch');
      expect(boundaryCrossed, 'the consequential boundary must be crossed before the click').toBe(
        true,
      );
      expect(lab.submissions).toHaveLength(1);
      expect(lab.submissions[0]?.prompt).toBe('a calm shoreline at dawn');
      expect(session.attachments, 'exactly one attachment').toBe(1);
      if (outcome.kind === 'batch') {
        expect(outcome.batchOutcome).toBe('completed');
        expect(outcome.candidates.map((candidate) => candidate.ordinal)).toEqual([1]);
        expect(outcome.candidates[0]?.providerResultId).toMatch(/^fe_id_[0-9a-f-]{36}$/u);
        // Every terminal disposition was read in the page session that clicked Create.
        expect(outcome.candidates.every((candidate) => candidate.pageSessionOrdinal === 0)).toBe(
          true,
        );
      }
      const harvestLabels = lines
        .map(evidenceLabel)
        .filter((label) =>
          [
            'compose_baseline_stable',
            'compose_submitted',
            'compose_cohort_bound',
            'compose_candidates_settled',
            'compose_download_settled',
          ].includes(label),
        );
      expect(harvestLabels).toEqual([
        'compose_baseline_stable',
        'compose_submitted',
        'compose_cohort_bound',
        'compose_candidates_settled',
        'compose_download_settled',
      ]);
      const classifiedPath = lines.find((line) => line.includes('compose_candidates_settled'))!;
      expect(JSON.parse(readFileSync(classifiedPath, 'utf8'))).toMatchObject({
        candidateClassifications: [
          {
            ordinal: 1,
            mediaPresent: true,
            identityResolved: true,
            failureCopy: null,
          },
        ],
      });

      // AC 1. The browser is still running, and its tab count is back where it started.
      expect(browser.isConnected(), 'the operator browser must survive the run').toBe(true);
      const after = await census(port);
      expect(after.length, 'Echoo must close the tab it opened and no other').toBe(before.length);

      // AC 2. Every tab the operator had is still there and still where it was.
      for (const url of originalUrls) {
        expect(after, `the operator tab ${url} must be untouched`).toContain(url);
      }
      expect(after.sort(), 'the operator browser must be exactly as it was').toEqual(before.sort());
    } finally {
      store.close();
      await browser.close();
      await lab.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('attributes the new result in a rendered grid larger than the old inventory cap', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    try {
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}?grid=300&front=1`,
        port,
      );
      const outcome = await session.runGeneration({
        prompt: 'large rendered grid attribution',
        onSurfaceReady: async () => undefined,
        resolveSubmit: resolver(store, version),
        beforeConsequentialAction: async () => undefined,
        onConsequentialActionStarting: async () => undefined,
        onProviderLifecycle: async () => undefined,
        onReconciliationObservation: async () => undefined,
      });
      expect(outcome.kind).toBe('batch');
      if (outcome.kind === 'batch') {
        expect(outcome.batchOutcome).toBe('completed');
        expect(outcome.candidates).toHaveLength(1);
        expect(outcome.candidates[0]?.providerResultId).toMatch(/^fe_id_[0-9a-f-]{36}$/u);
        expect(outcome.outputs).toEqual([]);
      }
      expect(lab.submissions).toEqual([{ prompt: 'large rendered grid attribution' }]);
    } finally {
      store.close();
      await browser.close();
      await lab.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('routes a surfaced old tile and the real result to the uncertain path', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    try {
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}?grid=520&front=1&surfaceOld=515`,
        port,
      );
      const outcome = await session.runGeneration({
        prompt: 'surfaced old tile attribution',
        onSurfaceReady: async () => undefined,
        resolveSubmit: resolver(store, version),
        beforeConsequentialAction: async () => undefined,
        onConsequentialActionStarting: async () => undefined,
        onProviderLifecycle: async () => undefined,
        onReconciliationObservation: async () => undefined,
      });
      expect(outcome.kind).toBe('batch');
      if (outcome.kind === 'batch') {
        expect(outcome.batchOutcome).toBe('uncertain');
        expect(outcome.outputs).toEqual([]);
        expect(outcome.diagnosticKey).toContain('attribution=window_unprovable');
        expect(outcome.diagnosticKey).toContain('corroborated=0');
      }
      expect(lab.submissions).toEqual([{ prompt: 'surfaced old tile attribution' }]);
    } finally {
      store.close();
      await browser.close();
      await lab.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('download lookup reaches a rendered result beyond the old 256 tile cap', async ({
    page,
  }) => {
    const gridHtml = (count: number): string =>
      Array.from({ length: count }, (_, index) => {
        const token = `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, '0')}`;
        return `<flow-grid-tile-container><flow-video-tile><img data-media-id="${token}" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" /></flow-video-tile></flow-grid-tile-container>`;
      }).join('');
    await page.setContent(gridHtml(300));
    const session = new AttachedChromeSession('http://127.0.0.1/', 40_000);
    const lookup = session as unknown as {
      locateProviderResultTile: (
        target: typeof page,
        identity: string,
      ) => Promise<{ kind: string }>;
    };
    const token = '00000000-0000-4000-8000-00000000012c';
    await expect(
      lookup.locateProviderResultTile(page, `flow_media_id_${token}`),
    ).resolves.toMatchObject({ kind: 'found' });
    await page.setContent(gridHtml(520));
    const unrenderedToken = '00000000-0000-4000-8000-000000000208';
    await expect(
      lookup.locateProviderResultTile(page, `flow_media_id_${unrenderedToken}`),
    ).resolves.toMatchObject({ kind: 'result_tile_not_rendered' });
  });

  for (const refusal of [
    { label: 'disabled', query: '?submit=disabled', expectedKind: 'control_not_ready' },
    { label: 'missing aria-disabled', query: '?submit=missing', expectedKind: 'unresolved' },
    { label: 'unknown aria-disabled', query: '?submit=unknown', expectedKind: 'control_not_ready' },
    {
      label: 'unexpected aria-disabled casing',
      query: '?submit=casing',
      expectedKind: 'control_not_ready',
    },
  ] as const) {
    test(`refuses the ${refusal.label} submit with zero clicks`, async () => {
      const port = debugPort();
      const lab = await startBrowserLab();
      lab.serveVariant('flow');
      const browser = await operatorChrome(port);
      const { store, root, version } = temporaryStore();
      let sideEffectBoundaryCount = 0;
      try {
        const session = new AttachedChromeSession(
          `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}${refusal.query}`,
          port,
        );
        const outcome = await session.runGeneration({
          prompt: 'must not be submitted',
          onSurfaceReady: async () => undefined,
          resolveSubmit: resolver(store, version),
          beforeConsequentialAction: async () => undefined,
          onConsequentialActionStarting: async () => {
            sideEffectBoundaryCount += 1;
          },
          onProviderLifecycle: async () => undefined,
          onReconciliationObservation: async () => undefined,
        });
        expect(outcome.kind).toBe(refusal.expectedKind);
        expect(sideEffectBoundaryCount).toBe(0);
        expect(lab.submissions).toEqual([]);
      } finally {
        store.close();
        await browser.close();
        await lab.close();
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

  test('re-resolves readiness after the gates and refuses a false-to-true TOCTOU change', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    let sideEffectBoundaryCount = 0;
    try {
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        port,
      );
      const outcome = await session.runGeneration({
        prompt: 'must not be submitted after provider state changes',
        onSurfaceReady: async () => undefined,
        resolveSubmit: resolver(store, version),
        beforeConsequentialAction: () => setCurrentSubmitState(port, lab.origin, 'true'),
        onConsequentialActionStarting: async () => {
          sideEffectBoundaryCount += 1;
        },
        onProviderLifecycle: async () => undefined,
        onReconciliationObservation: async () => undefined,
      });
      expect(outcome.kind).toBe('control_not_ready');
      expect(sideEffectBoundaryCount).toBe(0);
      expect(lab.submissions).toEqual([]);
    } finally {
      store.close();
      await browser.close();
      await lab.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('proves every shipped observed Flow descriptor resolves through the live locator API', async () => {
    const port = debugPort();
    const browser = await operatorChrome(port);
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <div class="ProseMirror" contenteditable="true">What do you want to create?</div>
        <button type="button" aria-haspopup="menu" aria-expanded="false">more_vertMore options</button>
        <button type="button" aria-haspopup="menu" aria-expanded="false">filter_listSort & Filter</button>
        <button type="button" aria-haspopup="menu" aria-expanded="false">addAdd Media</button>
        <button type="button" aria-haspopup="menu" aria-expanded="false">settings_2View Settings</button>
        <button type="button" aria-haspopup="menu" aria-expanded="false">more_vertMore</button>
        <button id="composer-settings" type="button" aria-label="Settings trigger">
          Video · 720p · 8scrop_16_9x2
        </button>
      `);

      expect(exactSurfaceControlSelector(GOOGLE_FLOW_PROMPT_CONTROL)).toBe(
        '.ProseMirror[contenteditable="true"]',
      );
      const prompt = await locateExactSurfaceControl(page, GOOGLE_FLOW_PROMPT_CONTROL);
      expect(prompt).toBeDefined();
      expect(await prompt?.getAttribute('contenteditable')).toBe('true');
      expect(await prompt?.getAttribute('placeholder')).toBeNull();

      let settings = await locateSettingsControlCandidates(page, GOOGLE_FLOW_SETTINGS_CONTROL);
      expect(
        settings.controls.filter((control) =>
          isAllowedSettingsControl(control, GOOGLE_FLOW_SETTINGS_CONTROL),
        ),
      ).toHaveLength(1);
      expect(await probeSettingsSurfaceControl(page, GOOGLE_FLOW_SETTINGS_CONTROL)).toEqual({
        candidateCount: 1,
        resolved: true,
      });
      await page.locator('#composer-settings').evaluate((button: SettingsFixtureElement) => {
        button.textContent = '🍌 Nano Banana 2crop_16_9x2';
      });
      settings = await locateSettingsControlCandidates(page, GOOGLE_FLOW_SETTINGS_CONTROL);
      expect(settings.truncated).toBe(false);
      const imageMatches = settings.controls.filter((control) =>
        isAllowedSettingsControl(control, GOOGLE_FLOW_SETTINGS_CONTROL),
      );
      expect(imageMatches).toHaveLength(1);
      expect(imageMatches[0]?.accessibleName).toBe('Settings trigger');

      await page.locator('body').evaluate((body: SettingsFixtureElement) => {
        body.textContent = null;
      });
      await page.setContent(`
        <button type="button" aria-label="Settings trigger">Video · 720p · 8scrop_16_9x2</button>
        <button type="button" aria-label="Settings trigger">🍌 Nano Banana 2crop_16_9x2</button>
      `);
      expect(await probeSettingsSurfaceControl(page, GOOGLE_FLOW_SETTINGS_CONTROL)).toEqual({
        candidateCount: 2,
        resolved: false,
      });
    } finally {
      await page.close();
      await browser.close();
    }
  });

  test('counts only fully verified exact candidates for named and structural descriptors', async () => {
    const port = debugPort();
    const browser = await operatorChrome(port);
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <div class="ProseMirror" contenteditable="true" aria-label="Target prompt"></div>
        <div class="ProseMirror" contenteditable="false" aria-label="Competitor prompt"></div>
      `);
      const named = await probeExactSurfaceControl(page, {
        ...GOOGLE_FLOW_PROMPT_CONTROL,
        accessibleName: 'Target prompt',
      });
      const structural = await probeExactSurfaceControl(page, GOOGLE_FLOW_PROMPT_CONTROL);

      expect(
        await page.locator(exactSurfaceControlSelector(GOOGLE_FLOW_PROMPT_CONTROL)).count(),
      ).toBe(1);
      expect(named.candidateCount).toBe(1);
      expect(named.resolved).toBeDefined();
      expect(structural.candidateCount).toBe(1);
      expect(structural.resolved).toBeDefined();
    } finally {
      await page.close();
      await browser.close();
    }
  });

  test('rejects non-contenteditable textbox competitors and ambiguous editor pairs', async () => {
    const port = debugPort();
    const browser = await operatorChrome(port);
    const page = await browser.newPage();
    const competitors = [
      '<input type="text" value="Editable text" />',
      '<input type="text" />',
      '<input type="file" />',
      '<div role="textbox"></div>',
    ];
    try {
      for (const competitor of competitors) {
        await page.setContent(competitor);
        expect(await locateExactSurfaceControl(page, GOOGLE_FLOW_PROMPT_CONTROL)).toBeUndefined();
      }
      await page.setContent(competitors.join('\n'));
      expect(await locateExactSurfaceControl(page, GOOGLE_FLOW_PROMPT_CONTROL)).toBeUndefined();
      await page.setContent('<div contenteditable="true"></div>');
      expect(await locateExactSurfaceControl(page, GOOGLE_FLOW_PROMPT_CONTROL)).toBeUndefined();
      await page.setContent(
        '<div class="ProseMirror" contenteditable="true"></div><div class="ProseMirror" contenteditable="true"></div>',
      );
      expect(await locateExactSurfaceControl(page, GOOGLE_FLOW_PROMPT_CONTROL)).toBeUndefined();
    } finally {
      await page.close();
      await browser.close();
    }
  });

  /**
   * The negative control for the census above.
   *
   * A test that only ever observes well-behaved code proves nothing about its detector. This does
   * the forbidden thing on purpose — navigates and closes tabs that were not opened by the actor —
   * and asserts the same three checks catch it. Without this, the assertions above would pass just
   * as happily against a browser nothing had ever touched.
   */
  test('detects a run that touched the operator tabs rather than passing vacuously', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    const browser = await operatorChrome(port);
    try {
      const originalUrls = await operatorTabs(browser, lab);
      const before = await census(port);

      // Exactly what a careless implementation would do: enumerate the operator's tabs, navigate
      // one somewhere else, and close another. This is the code the previous test asserts Echoo
      // does not contain — written here on purpose so the assertions have something to catch.
      const intruder = await chromium.connectOverCDP(chromeDebugEndpoint(port));
      const intruderContext = intruder.contexts()[0];
      if (!intruderContext) throw new Error('the intruder must find a context');
      const theirTabs = intruderContext.pages();
      expect(theirTabs.length, 'the intruder must have found the operator tabs').toBeGreaterThan(2);
      await theirTabs[0]?.goto(`${lab.origin}/media.mp4`, { waitUntil: 'domcontentloaded' });
      await theirTabs[1]?.close();
      await intruder.close();

      const after = await census(port);

      // The count check fires.
      expect(after.length).not.toBe(before.length);
      // The whole-census check fires.
      expect(after.sort()).not.toEqual(before.sort());
      // And at least one named operator tab is gone or moved, which is the specific harm.
      expect(originalUrls.filter((url) => after.includes(url)).length).toBeLessThan(
        originalUrls.length,
      );
    } finally {
      await browser.close();
      await lab.close();
    }
  });

  // ---------------------------------------------------------------- AC 6

  /**
   * Nothing is reachable, and Echoo does not helpfully start something.
   *
   * The refusal is typed and its message tells the operator what to do. There is deliberately no
   * fallback: a design that launched a browser when it could not find one would silently reinstate
   * exactly the approach M04A proved cannot sign in.
   */
  test('refuses with a typed error when no Chrome is listening, and launches nothing', async () => {
    const lab = await startBrowserLab();
    try {
      // A port with nothing behind it. No browser is started anywhere in this test.
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        debugPort(),
      );
      const failure = await session
        .runGeneration({
          prompt: 'nothing should happen',
          onSurfaceReady: async () => undefined,
          resolveSubmit: async () => {
            throw new Error('resolution must never be reached without a browser');
          },
          beforeConsequentialAction: async () => {
            throw new Error('the consequential boundary must never be reached');
          },
          onConsequentialActionStarting: async () => {
            throw new Error('the side-effect boundary must never be reached');
          },
          onProviderLifecycle: async () => undefined,
          onReconciliationObservation: async () => undefined,
        })
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ChromeAttachError);
      expect((failure as ChromeAttachError).code).toBe(LIVE_ATTACH_UNREACHABLE);
      expect(
        (failure as ChromeAttachError).message,
        'the message must tell the operator what to do',
      ).toMatch(/Start your own Chrome with remote debugging/u);
      // Nothing was served, so nothing was driven: no browser was started to fall back on.
      expect(lab.requestCount, 'no page may be reached without a browser to attach to').toBe(0);
      expect(lab.submissions).toEqual([]);

      // The two attach refusals are distinct codes, because they mean different things to a person.
      expect(LIVE_ATTACH_NO_CONTEXT).not.toBe(LIVE_ATTACH_UNREACHABLE);
    } finally {
      await lab.close();
    }
  });

  test('distinguishes foreign ownership, fenced drain, and unreachable Chrome at acquisition', async () => {
    const cases = [
      {
        brokerError: 'CHROME_OWNER_BUSY',
        code: 'CHROME_OWNER_BUSY',
        message: /reserved by another Echoo process or its previous job leases have not drained/u,
      },
      {
        brokerError: 'CHROME_OWNER_FENCED',
        code: 'CHROME_OWNER_FENCED',
        message: /waiting for its previous browser operations and job leases to drain/u,
      },
      {
        brokerError: 'connection refused',
        code: LIVE_ATTACH_UNREACHABLE,
        message: /Start your own Chrome with remote debugging/u,
      },
    ] as const;
    for (const entry of cases) {
      const makeSession = () =>
        new AttachedChromeSession(
          `http://127.0.0.1:1234/project/${BROWSER_LAB_PROJECT_ID}`,
          debugPort(),
          undefined,
          {
            cdpBroker: {
              acquire: async () => {
                throw new Error(entry.brokerError);
              },
            },
          },
        );
      const operations = [
        () =>
          makeSession().runGeneration({
            prompt: 'acquisition must refuse before provider work',
            onSurfaceReady: async () => undefined,
            resolveSubmit: async () => {
              throw new Error('no submit after acquisition refusal');
            },
            beforeConsequentialAction: async () => {
              throw new Error('no consequential action after acquisition refusal');
            },
            onConsequentialActionStarting: async () => {
              throw new Error('no consequential action after acquisition refusal');
            },
            onProviderLifecycle: async () => undefined,
            onReconciliationObservation: async () => undefined,
          }),
        () => makeSession().observeProjectReadinessReadOnly(),
        () => makeSession().observeSubmitIconReadOnly(),
        () => makeSession().observeSettingsQuotesReadOnly([]),
      ];
      for (const operation of operations) {
        const failure = await operation().catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(ChromeAttachError);
        expect((failure as ChromeAttachError).code).toBe(entry.code);
        expect((failure as ChromeAttachError).message).toMatch(entry.message);
      }
    }
  });

  /**
   * The sign-in wall the first real readiness run actually met, reproduced offline.
   *
   * Echoo does not wait through it and does not attempt to get past it. The operator signs in to
   * their own browser through Google's ordinary flow; a wall here means that precondition was not
   * met, and the honest report is a definite negative with nothing typed and nothing clicked.
   */
  test('reports a sign-in wall without waiting, typing, or clicking', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow_signed_out');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    try {
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        port,
      );
      const outcome = await session.runGeneration({
        prompt: 'must not be typed',
        onSurfaceReady: async () => {
          throw new Error('the surface was never ready');
        },
        resolveSubmit: resolver(store, version),
        beforeConsequentialAction: async () => {
          throw new Error('the consequential boundary must never be reached');
        },
        onConsequentialActionStarting: async () => {
          throw new Error('the side-effect boundary must never be reached');
        },
        onProviderLifecycle: async () => undefined,
        onReconciliationObservation: async () => undefined,
      });

      expect(outcome.kind).toBe('sign_in_required');
      expect(lab.submissions, 'a sign-in wall must produce no submission').toEqual([]);
      // And the browser is still the operator's, unharmed, exactly as in the successful run.
      expect(browser.isConnected()).toBe(true);
    } finally {
      store.close();
      await browser.close();
      await lab.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * M06-1f §6. The attachment step has to be observable, not merely bounded.
   *
   * The Product Owner's video run sat for over two minutes and stopped. The evidence directory held
   * four files from before it — mode opened, models opened, model selected, settings read back —
   * and then nothing, ever. There was no error file to read because attachment was the only step on
   * the consequential path that wrote no evidence at all.
   *
   * So this guard is deliberately about the **file**. A test that asserted only the typed refusal
   * would have passed against the build that left him with nothing to diagnose, which is the whole
   * reason the section was written.
   *
   * It runs against a composer that has a drivable settings popover and no ingredient picker, so
   * the production path reaches attachment honestly — settings applied and read back first — and
   * then finds no control to open. The cause is not the Product Owner's cause; the shape is: a
   * sub-step that cannot proceed. What is under test is what the adapter leaves behind when that
   * happens, not why it happened.
   */
  /**
   * M06-1h §6. The prompt step writes evidence, and a refusal carries the verifier's six numbers.
   *
   * The Product Owner watched the prompt land in the composer and the run stop a tenth of a second
   * later, and the evidence directory held attachment's last capture and nothing after it. This drives
   * the production `runGeneration` to a genuine verification refusal — an editor that adds a character
   * to what was typed — and asserts the three things that were missing: a refusal key naming the
   * sub-step, the six fields, and the file.
   */
  test('a prompt the editor changed refuses by name, with its six numbers and an evidence file', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow_compose_settings_prompt_rewrite');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    const lines: string[] = [];
    const prompt = 'a calm shoreline at dawn';
    try {
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        port,
        new SurfaceEvidenceStore(root, {
          pollScheduler: { wait: async () => undefined },
          writeLine: (line) => lines.push(line),
        }),
      );
      const outcome = await session.runGeneration({
        prompt,
        settings: {
          mediaType: 'video',
          model: 'Veo 3.1 - Lite',
          aspectRatio: '16:9',
          resolution: '720p',
          duration: '8s',
          batchCount: 2,
        },
        references: [],
        onSurfaceReady: async () => undefined,
        resolveSubmit: resolver(store, version),
        beforeConsequentialAction: async () => {
          throw new Error('the consequential boundary must never be reached');
        },
        onConsequentialActionStarting: async () => {
          throw new Error('the side-effect boundary must never be reached');
        },
        onProviderLifecycle: async () => undefined,
        onReconciliationObservation: async () => undefined,
      });

      expect(outcome).toMatchObject({
        kind: 'surface_changed',
        missingElementKey: 'flow.compose.prompt:type_not_verified',
        accepted: false,
        // Observed one more than expected: extra text inside the editor, which is what this composer
        // does. The numbers name the cause without the prompt ever leaving the page.
        promptVerification: {
          expectedCharacterCount: prompt.length,
          observedCharacterCount: prompt.length + 1,
          exactVisibleTextMatch: false,
          nonEmpty: true,
          placeholderSupported: true,
          placeholderPresent: false,
        },
      });
      expect(lab.submissions, 'nothing may be submitted').toHaveLength(0);
      // Evidence of the step that succeeded, and of the step that refused, in that order.
      const cleared = lines.findIndex((line) => line.includes('compose_prompt_cleared'));
      const refused = lines.findIndex((line) =>
        line.includes('compose_prompt_refused_type_not_verified'),
      );
      expect(cleared, 'the cleared composer was captured').toBeGreaterThanOrEqual(0);
      expect(refused, 'the refusal left an evidence file').toBeGreaterThan(cleared);
      expect(readFileSync(lines[refused] as string, 'utf8').length).toBeGreaterThan(0);
    } finally {
      await browser.close();
      await lab.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * M06-1h §6, the fix end to end. A two-line prompt passes the prompt step, is captured as typed, and
   * is read once more after the quote — reaching the consequential boundary, which this test refuses
   * to cross.
   */
  test('a two-line prompt passes the prompt step, is re-verified, and reaches the boundary', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow_compose_settings');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    const lines: string[] = [];
    let reached = false;
    try {
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        port,
        new SurfaceEvidenceStore(root, {
          pollScheduler: { wait: async () => undefined },
          writeLine: (line) => lines.push(line),
        }),
      );
      await expect(
        session.runGeneration({
          prompt: 'Tiểu Hoa đi dạo trong công viên.\nNhân vật Tiểu Hoa: tóc đen dài',
          settings: {
            mediaType: 'video',
            model: 'Veo 3.1 - Lite',
            aspectRatio: '16:9',
            resolution: '720p',
            duration: '8s',
            batchCount: 2,
          },
          references: [],
          onSurfaceReady: async () => undefined,
          resolveSubmit: resolver(store, version),
          beforeConsequentialAction: async () => {
            reached = true;
            throw new Error('stop at the consequential boundary');
          },
          onConsequentialActionStarting: async () => {
            throw new Error('the side-effect boundary must never be reached');
          },
          onProviderLifecycle: async () => undefined,
          onReconciliationObservation: async () => undefined,
        }),
      ).rejects.toThrow('stop at the consequential boundary');
      expect(reached, 'the verified prompt reached the consequential boundary').toBe(true);
      expect(lines.map(evidenceLabel)).toContain('compose_settings_video_reference_mode_applied');
      expect(lab.submissions).toHaveLength(0);
      expect(lines.some((line) => line.includes('compose_prompt_typed'))).toBe(true);
      expect(lines.some((line) => line.includes('compose_prompt_refused'))).toBe(false);
    } finally {
      await browser.close();
      await lab.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * M06-1i §1. A model menu that accepts the click and keeps its old model. The settings step was
   * the last place on the consequential path that could refuse and write nothing; it now writes
   * `compose_settings_refused_<reason>` first, names the sub-step, and carries what it compared.
   */
  test('a settings sub-step that refuses names itself, says what it read, and leaves evidence', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow_compose_settings_model_ignored');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    const lines: string[] = [];
    try {
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        port,
        new SurfaceEvidenceStore(root, {
          pollScheduler: { wait: async () => undefined },
          writeLine: (line) => lines.push(line),
        }),
      );
      const outcome = await session.runGeneration({
        jobId: 'job_m06_1i_settings',
        prompt: 'a calm shoreline at dawn',
        settings: {
          mediaType: 'video',
          model: 'Veo 3.1 - Lite',
          aspectRatio: '16:9',
          resolution: '720p',
          duration: '8s',
          batchCount: 2,
        },
        references: [],
        onSurfaceReady: async () => undefined,
        resolveSubmit: resolver(store, version),
        beforeConsequentialAction: async () => {
          throw new Error('the consequential boundary must never be reached');
        },
        onConsequentialActionStarting: async () => {
          throw new Error('the side-effect boundary must never be reached');
        },
        onProviderLifecycle: async () => undefined,
        onReconciliationObservation: async () => undefined,
      });

      expect(outcome).toMatchObject({
        kind: 'surface_changed',
        missingElementKey: 'flow.compose.settings:model_selection_not_verified',
        accepted: false,
        settingsRefusal: {
          reason: 'model_selection_not_verified',
          step: 'model_verify',
          observed: 'volume_up Omni 1.1 Flash arrow_drop_down',
        },
      });
      // A sub-step refusal is not reported through the chip readback any more (§2).
      expect(outcome).not.toHaveProperty('readback');
      const refusal = outcome.kind === 'surface_changed' ? outcome.settingsRefusal : undefined;
      expect(refusal?.expected).toContain('volume_up Veo 3.1 - Lite');
      expect(refusal?.differences.length).toBeGreaterThan(0);
      expect(lab.submissions, 'nothing may be submitted').toHaveLength(0);

      const labels = lines.map(evidenceLabel);
      const opened = labels.indexOf('compose_settings_video_models_open');
      const refused = labels.indexOf('compose_settings_refused_model_selection_not_verified');
      expect(opened, 'the step that succeeded was captured').toBeGreaterThanOrEqual(0);
      expect(refused, 'the refusal left an evidence file after it').toBeGreaterThan(opened);
      expect(readFileSync(lines[refused] as string, 'utf8').length).toBeGreaterThan(0);
      // Nothing after the refusal: the run stopped where the file says it stopped.
      expect(labels.slice(refused + 1)).toEqual([]);
      // §11: every file this job wrote is filed under the job.
      for (const line of lines) {
        expect(path.basename(line)).toMatch(/^google\.flow--job_m06_1i_settings--/u);
      }
    } finally {
      await browser.close();
      await lab.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * M06-1i §2. The lab's chip always reads `x2`, so a request for `x1` applies every control and then
   * fails the readback. The failure says where the two signatures part, in code points, rather than
   * printing two strings and asking a person to find the difference.
   */
  test('a readback mismatch reports where the signatures part and leaves evidence', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow_compose_settings');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    const lines: string[] = [];
    try {
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        port,
        new SurfaceEvidenceStore(root, {
          pollScheduler: { wait: async () => undefined },
          writeLine: (line) => lines.push(line),
        }),
      );
      const outcome = await session.runGeneration({
        jobId: 'job_m06_1i_readback',
        prompt: 'a calm shoreline at dawn',
        settings: {
          mediaType: 'video',
          model: 'Veo 3.1 - Lite',
          aspectRatio: '16:9',
          resolution: '720p',
          duration: '8s',
          batchCount: 1,
        },
        references: [],
        onSurfaceReady: async () => undefined,
        resolveSubmit: resolver(store, version),
        beforeConsequentialAction: async () => {
          throw new Error('the consequential boundary must never be reached');
        },
        onConsequentialActionStarting: async () => {
          throw new Error('the side-effect boundary must never be reached');
        },
        onProviderLifecycle: async () => undefined,
        onReconciliationObservation: async () => undefined,
      });
      const expected = 'Video · 720p · 8s crop_16_9 x1';
      expect(outcome).toMatchObject({
        kind: 'surface_changed',
        missingElementKey: 'flow.compose.settings:readback_mismatch',
        readback: {
          expected: [expected],
          observed: 'Video · 720p · 8s crop_16_9 x2',
          differences: [
            { index: Array.from(expected).length - 1, expected: 'U+0031', observed: 'U+0032' },
          ],
        },
      });
      expect(outcome).not.toHaveProperty('settingsRefusal');
      expect(lab.submissions).toHaveLength(0);
      const labels = lines.map(evidenceLabel);
      expect(labels.at(-1)).toBe('compose_settings_refused_readback_mismatch');
      expect(labels).toContain('compose_settings_video_batch_applied');
    } finally {
      await browser.close();
      await lab.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * M06-1i §13. The Round 1 baseline Round 2 asserts against: the ordered evidence labels one job
   * writes on the single-job path, from its first capture to the consequential boundary. Every
   * labelled capture on that path is written before the boundary, so stopping there loses none.
   * Labels only — no job id, no timestamp, no directory bytes; the configuration hash in the final
   * settings label is replaced by a placeholder, because an equivalent run is what is compared.
   */
  test('records the single-job evidence label sequence (M06-1i baseline)', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow_compose_settings');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    const lines: string[] = [];
    try {
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        port,
        new SurfaceEvidenceStore(root, {
          pollScheduler: { wait: async () => undefined },
          writeLine: (line) => lines.push(line),
        }),
      );
      await expect(
        session.runGeneration({
          jobId: 'job_m06_1i_baseline',
          prompt: 'a calm shoreline at dawn',
          settings: {
            mediaType: 'video',
            model: 'Veo 3.1 - Lite',
            aspectRatio: '16:9',
            resolution: '720p',
            duration: '8s',
            batchCount: 2,
          },
          references: [],
          onSurfaceReady: async () => undefined,
          resolveSubmit: resolver(store, version),
          beforeConsequentialAction: async () => {
            throw new Error('stop at the consequential boundary');
          },
          onConsequentialActionStarting: async () => {
            throw new Error('the side-effect boundary must never be reached');
          },
          onProviderLifecycle: async () => undefined,
          onReconciliationObservation: async () => undefined,
        }),
      ).rejects.toThrow('stop at the consequential boundary');
      const fixture = JSON.parse(
        readFileSync(
          path.join(__dirname, '../fixtures/evidence-labels/m06-1i-single-job.json'),
          'utf8',
        ),
      ) as { labels: string[] };
      const labels = lines
        .map(evidenceLabel)
        .map((label) =>
          label.startsWith('compose_settings_final_')
            ? 'compose_settings_final_<configuration>'
            : label,
        );
      expect(labels).toEqual(fixture.labels);
      expect(lab.submissions).toHaveLength(0);
    } finally {
      await browser.close();
      await lab.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * PROVIDER-LIBRARY-RECON-01. The whole-library scan runs only when the caller says so, asked once
   * immediately before surface-ready; otherwise surface-ready still fires, with an empty list.
   *
   * The lab page reports each Ingredients-picker opening and each settings click, in order, so these
   * assertions rest on what the page saw rather than on a spy inside the session.
   */
  test.describe('the provider-library scan is the caller’s decision', () => {
    const LIBRARY_SETTINGS = {
      mediaType: 'video',
      model: 'Veo 3.1 - Lite',
      aspectRatio: '16:9',
      resolution: '720p',
      duration: '8s',
      batchCount: 2,
    } as const;
    const STOP = 'stop at the consequential boundary';

    function baselineLabels(): string[] {
      return (
        JSON.parse(
          readFileSync(
            path.join(__dirname, '../fixtures/evidence-labels/m06-1i-single-job.json'),
            'utf8',
          ),
        ) as { labels: string[] }
      ).labels;
    }

    async function runOnLibrary(input: {
      shouldScanProviderLibrary?: () => boolean;
      references?: Parameters<AttachedChromeSession['runGeneration']>[0]['references'];
    }) {
      const port = debugPort();
      const lab = await startBrowserLab();
      lab.serveVariant('flow_compose_settings_ingredients');
      const browser = await operatorChrome(port);
      const { store, root, version } = temporaryStore();
      const lines: string[] = [];
      const surfaceReady: Array<{ entries: unknown; eventsSoFar: string[] }> = [];
      try {
        const session = new AttachedChromeSession(
          `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
          port,
          new SurfaceEvidenceStore(root, {
            pollScheduler: { wait: async () => undefined },
            writeLine: (line) => lines.push(line),
          }),
        );
        let outcome: Awaited<ReturnType<AttachedChromeSession['runGeneration']>> | undefined;
        let stoppedAtBoundary = false;
        try {
          outcome = await session.runGeneration({
            jobId: 'job_provider_library_recon_01',
            prompt: 'a calm shoreline at dawn',
            settings: LIBRARY_SETTINGS,
            references: input.references ?? [],
            ...(input.shouldScanProviderLibrary
              ? { shouldScanProviderLibrary: input.shouldScanProviderLibrary }
              : {}),
            onSurfaceReady: async (providerAssets) => {
              surfaceReady.push({ entries: providerAssets, eventsSoFar: [...lab.events] });
            },
            resolveSubmit: resolver(store, version),
            beforeConsequentialAction: async () => {
              throw new Error(STOP);
            },
            onConsequentialActionStarting: async () => {
              throw new Error('the side-effect boundary must never be reached');
            },
            onProviderLifecycle: async () => undefined,
            onReconciliationObservation: async () => undefined,
          });
        } catch (error) {
          if (!(error instanceof Error) || error.message !== STOP) throw error;
          stoppedAtBoundary = true;
        }
        return {
          origin: lab.origin,
          outcome,
          stoppedAtBoundary,
          surfaceReady,
          events: [...lab.events],
          submissions: lab.submissions.length,
          labels: lines
            .map(evidenceLabel)
            .map((label) =>
              label.startsWith('compose_settings_final_')
                ? 'compose_settings_final_<configuration>'
                : label,
            ),
        };
      } finally {
        await browser.close();
        await lab.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
      }
    }

    for (const [variant, answer] of [
      ['callback absent', undefined],
      ['callback answers false', false],
    ] as const) {
      test(`OFF (${variant}): surface-ready gets an empty list and the library is never opened`, async () => {
        let asked = 0;
        const run = await runOnLibrary(
          answer === undefined
            ? {}
            : {
                shouldScanProviderLibrary: () => {
                  asked += 1;
                  return answer;
                },
              },
        );

        expect(run.stoppedAtBoundary).toBe(true);
        expect(asked).toBe(answer === undefined ? 0 : 1);
        expect(run.surfaceReady).toEqual([{ entries: [], eventsSoFar: [] }]);
        // The page did report settings, so the absence of a picker opening is an observation.
        expect(run.events).toContain('settings_clicked');
        expect(run.events).not.toContain('ingredients_opened');
        // Skipping the scan changed no other step and left no evidence of its own.
        expect(run.labels).toEqual(baselineLabels());
        expect(run.submissions).toBe(0);
      });
    }

    test('ON: the whole library is scanned once, before settings, and reaches surface-ready', async () => {
      let asked = 0;
      const run = await runOnLibrary({
        shouldScanProviderLibrary: () => {
          asked += 1;
          return true;
        },
      });

      expect(run.stoppedAtBoundary).toBe(true);
      expect(asked).toBe(1);
      const expected = BROWSER_LAB_LIBRARY_TOKENS.map((token) => {
        const canonicalMediaUrl = canonicalizeProviderMediaUrl(`${run.origin}/lab-media/${token}`)!;
        return {
          providerAssetId: providerMediaIdentity(canonicalMediaUrl),
          mediaKind: 'image',
          stableLabel: null,
          canonicalMediaUrl,
        };
      });
      expect(run.surfaceReady).toHaveLength(1);
      const entries = run.surfaceReady[0]!.entries as typeof expected;
      const byId = (a: { providerAssetId: string }, b: { providerAssetId: string }) =>
        a.providerAssetId.localeCompare(b.providerAssetId);
      expect([...entries].sort(byId)).toEqual([...expected].sort(byId));
      // Opened once, and the settings trigger had not yet been touched when surface-ready fired.
      expect(run.surfaceReady[0]!.eventsSoFar).toEqual(['ingredients_opened']);
      expect(run.events.filter((event) => event === 'ingredients_opened')).toHaveLength(1);
      expect(run.events.indexOf('ingredients_opened')).toBeLessThan(
        run.events.indexOf('settings_clicked'),
      );
      expect(run.labels).toEqual(baselineLabels());
      expect(run.submissions).toBe(0);
    });

    test('OFF with a provider reference: the picker opens only for the reference, after settings, and a missing asset fails closed', async () => {
      let asked = 0;
      const missing = providerMediaIdentity(
        'https://flow-content.google/image/0f0e0d0c-0b0a-4908-8706-050403020100',
      );
      const run = await runOnLibrary({
        shouldScanProviderLibrary: () => {
          asked += 1;
          return false;
        },
        references: [
          {
            intent: {
              kind: 'provider_asset',
              providerAssetId: missing,
              mediaType: 'image',
              role: 'reference',
            },
          },
        ],
      });

      expect(asked).toBe(1);
      expect(run.surfaceReady).toEqual([{ entries: [], eventsSoFar: [] }]);
      expect(run.outcome).toMatchObject({
        kind: 'surface_changed',
        missingElementKey: 'flow.compose.reference:option_not_found',
        accepted: false,
      });
      // One bounded observation, owned by the reference step, and only once settings had run.
      expect(run.events.filter((event) => event === 'ingredients_opened')).toHaveLength(1);
      expect(run.events.indexOf('settings_clicked')).toBeGreaterThan(-1);
      expect(run.events.indexOf('settings_clicked')).toBeLessThan(
        run.events.indexOf('ingredients_opened'),
      );
      expect(run.labels).toContain('compose_reference_1_picker_opened');
      expect(run.labels).toContain('compose_reference_1_refused_option_not_found');
      expect(run.submissions).toBe(0);
    });
  });

  /**
   * REFERENCE-UPLOAD-EMPTY-LIBRARY-01. A local reference uploaded into the Ingredients library, from
   * an empty library (every new Flow project) and from a populated one.
   *
   * The picker in these variants is an overlay that covers its own trigger while open, which is the
   * shape that turned three silent 30-second clicks into a 95-second hang. The run is stopped at the
   * consequential boundary, so nothing here can submit.
   */
  test.describe('a local reference into the Ingredients library', () => {
    const LIBRARY_SETTINGS = {
      mediaType: 'video',
      model: 'Veo 3.1 - Lite',
      aspectRatio: '16:9',
      resolution: '720p',
      duration: '8s',
      batchCount: 2,
    } as const;
    const STOP = 'stop at the consequential boundary';
    const referenceBytes = Buffer.from('89504e470d0a1a0a', 'hex');
    const SHA = createHash('sha256').update(referenceBytes).digest('hex');

    async function uploadInto(
      variant: Parameters<BrowserLab['serveVariant']>[0],
      options: ConstructorParameters<typeof AttachedChromeSession>[3] = {},
      stopAt: 'before-gates' | 'after-precreate' = 'before-gates',
    ) {
      const port = debugPort();
      const lab = await startBrowserLab();
      lab.serveVariant(variant);
      const browser = await operatorChrome(port);
      const { store, root, version } = temporaryStore();
      const lines: string[] = [];
      const steps: Array<{ step: string; at: number; providerResultId?: string }> = [];
      let applied: unknown[] | undefined;
      try {
        const session = new AttachedChromeSession(
          `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
          port,
          new SurfaceEvidenceStore(root, {
            pollScheduler: { wait: async () => undefined },
            writeLine: (line) => lines.push(line),
          }),
          options,
        );
        let outcome: Awaited<ReturnType<AttachedChromeSession['runGeneration']>> | undefined;
        let stoppedAtBoundary = false;
        let reachedCreateBoundary = false;
        try {
          outcome = await session.runGeneration({
            jobId: 'job_reference_upload_empty_library_01',
            prompt: 'a calm shoreline at dawn',
            settings: LIBRARY_SETTINGS,
            references: [
              {
                intent: {
                  kind: 'local_managed_asset',
                  referenceId: 'empty_library_reference',
                  referenceRevision: 1,
                  sha256: SHA,
                  mediaType: 'image',
                  role: 'reference',
                },
                file: {
                  name: 'reference.png',
                  mimeType: 'image/png',
                  buffer: referenceBytes,
                },
              },
            ],
            onSurfaceReady: async () => undefined,
            onReferenceAttachProgress: async (step) => {
              steps.push({
                step: step.step,
                at: Date.now(),
                ...(step.providerResultId ? { providerResultId: step.providerResultId } : {}),
              });
            },
            resolveSubmit: resolver(store, version),
            beforeConsequentialAction: async (evidence) => {
              applied = evidence?.appliedReferences;
              if (stopAt === 'before-gates') throw new Error(STOP);
            },
            onConsequentialActionStarting: async () => {
              if (stopAt !== 'after-precreate') {
                throw new Error('the side-effect boundary must never be reached');
              }
              reachedCreateBoundary = true;
              throw new Error(STOP);
            },
            onProviderLifecycle: async () => undefined,
            onReconciliationObservation: async () => undefined,
          });
        } catch (error) {
          if (!(error instanceof Error) || error.message !== STOP) throw error;
          stoppedAtBoundary = true;
        }
        const finishedAt = Date.now();
        const stepAt = (name: string) => steps.find((step) => step.step === name)?.at;
        return {
          outcome,
          stoppedAtBoundary,
          reachedCreateBoundary,
          applied,
          steps,
          stepAt,
          finishedAt,
          events: [...lab.events],
          submissions: lab.submissions.length,
          labels: lines.map(evidenceLabel),
        };
      } finally {
        await browser.close();
        await lab.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
      }
    }

    function codeFor(outcome: unknown): string | undefined {
      const key = (outcome as { missingElementKey?: string } | undefined)?.missingElementKey;
      const stage = key === undefined ? undefined : referenceAttachStageFromElementKey(key);
      return stage === undefined ? undefined : referenceAttachFailureCode(stage);
    }

    for (const [variant, label] of [
      ['flow_compose_settings_empty_library', 'an empty library'],
      [
        'flow_compose_settings_empty_library_no_period',
        'an empty library whose line has no period',
      ],
      ['flow_compose_settings_populated_library', 'a populated library'],
    ] as const) {
      test(`from ${label}: binds exactly the one uploaded identity and reaches the consequential boundary`, async () => {
        const run = await uploadInto(variant);

        expect(run.outcome).toBeUndefined();
        expect(run.stoppedAtBoundary).toBe(true);
        expect(run.applied).toEqual([
          expect.objectContaining({
            kind: 'local_managed_asset',
            providerAttachmentId: `upload_sha256_${SHA}`,
          }),
        ]);
        // The grid identity that settled is the uploaded token's, never an existing one.
        const settled = run.steps.find((step) => step.step === 'grid_identity_settled');
        expect(settled?.providerResultId).toBe(`flow_media_id_${BROWSER_LAB_UPLOAD_TOKENS[0]}`);
        for (const expected of [
          'compose_reference_1_picker_opened',
          'compose_reference_1_bytes_supplied',
          'compose_reference_1_picker_identity_resolved',
          'compose_reference_1_attached',
        ]) {
          expect(run.labels).toContain(expected);
        }
        expect(run.events.filter((event) => event === 'upload_received')).toHaveLength(1);
        // The reopen that took 95 seconds is bounded by the constants that enforce it, and so is the
        // whole attach sequence around it.
        const opening = run.stepAt('opening_picker')!;
        const supplying = run.stepAt('supplying_bytes')!;
        const resolving = run.stepAt('resolving_picker_identity')!;
        expect(resolving - supplying).toBeLessThan(GOOGLE_FLOW_PICKER_REOPEN_BOUND_MILLISECONDS);
        expect(run.stepAt('grid_identity_settled')! - opening).toBeLessThan(
          GOOGLE_FLOW_PICKER_REOPEN_BOUND_MILLISECONDS,
        );
        expect(run.submissions).toBe(0);
      });
    }

    test('an empty-library owned upload passes short-window pre-Create reconciliation', async () => {
      const run = await uploadInto('flow_compose_settings_empty_library', {}, 'after-precreate');
      expect(run.stoppedAtBoundary).toBe(true);
      expect(run.reachedCreateBoundary).toBe(true);
      expect(run.steps).toContainEqual(expect.objectContaining({ step: 'grid_identity_settled' }));
      expect(run.submissions).toBe(0);
    });

    /**
     * REFERENCE-UPLOAD-EMPTY-LIBRARY-01B. An only-item upload arrives selected, and a selected option
     * clicked again self-attaches. One activation, one outcome, one chip — and never a second click.
     */
    const clicks = (events: string[], name: string) =>
      events.filter((event) => event === name).length;

    test('a pre-selected upload is not clicked: Add to prompt is pressed once, one chip attaches', async () => {
      const run = await uploadInto('flow_compose_settings_empty_library');

      expect(run.stoppedAtBoundary).toBe(true);
      expect(run.applied).toHaveLength(1);
      expect(clicks(run.events, 'option_clicked')).toBe(0);
      expect(clicks(run.events, 'add_clicked')).toBe(1);
      expect(run.labels).toContain('compose_reference_1_attached');
      expect(run.submissions).toBe(0);
    });

    test('a pre-selection showing another asset is clicked once, then Add to prompt, and attaches', async () => {
      const run = await uploadInto('flow_compose_settings_empty_library_preview_mismatch');

      expect(run.stoppedAtBoundary).toBe(true);
      expect(run.applied).toHaveLength(1);
      expect(clicks(run.events, 'option_clicked')).toBe(1);
      expect(clicks(run.events, 'add_clicked')).toBe(1);
      expect(run.submissions).toBe(0);
    });

    test('a provider self-attach after the one click is accepted, with no second click', async () => {
      const run = await uploadInto('flow_compose_settings_empty_library_self_attach');

      expect(run.stoppedAtBoundary).toBe(true);
      expect(run.applied).toHaveLength(1);
      expect(clicks(run.events, 'option_clicked')).toBe(1);
      expect(clicks(run.events, 'add_clicked')).toBe(0);
      expect(run.labels).toContain('compose_reference_1_attached');
      expect(run.submissions).toBe(0);
    });

    test('a self-attach that adds two chips refuses, and nothing is recorded as attached', async () => {
      const run = await uploadInto('flow_compose_settings_empty_library_self_attach_two');

      expect(run.outcome).toMatchObject({
        kind: 'surface_changed',
        missingElementKey: expect.stringMatching(
          /^flow\.compose\.reference:(?:chip_count_mismatch|chip_not_observed)/u,
        ),
        accepted: false,
      });
      expect(codeFor(run.outcome)).toBe(LIVE_PROVIDER_REFERENCE_ATTACH_FAILED);
      expect(clicks(run.events, 'option_clicked')).toBe(1);
      expect(run.labels).not.toContain('compose_reference_1_attached');
      expect(run.submissions).toBe(0);
    });

    test('two new options after the upload refuse as ambiguous, with the provider attach code', async () => {
      const run = await uploadInto('flow_compose_settings_empty_library_upload_two');

      expect(run.outcome).toMatchObject({
        kind: 'surface_changed',
        missingElementKey: 'flow.compose.reference:uploaded_asset_ambiguous:observed=2',
        accepted: false,
      });
      expect(codeFor(run.outcome)).toBe(LIVE_PROVIDER_REFERENCE_ATTACH_FAILED);
      expect(run.labels).toContain('compose_reference_1_refused_uploaded_asset_ambiguous');
      expect(run.submissions).toBe(0);
    });

    test('no new option after the upload refuses as not observed, with the provider attach code', async () => {
      const run = await uploadInto('flow_compose_settings_empty_library_upload_none', {
        uploadVisibleTimeoutMilliseconds: 2_000,
      });

      expect(run.outcome).toMatchObject({
        kind: 'surface_changed',
        missingElementKey: 'flow.compose.reference:uploaded_asset_not_observed',
        accepted: false,
      });
      expect(codeFor(run.outcome)).toBe(LIVE_PROVIDER_REFERENCE_ATTACH_FAILED);
      expect(run.submissions).toBe(0);
    });

    test('an open picker with no options and no empty-state line is unknown, never empty', async () => {
      const run = await uploadInto('flow_compose_settings_half_drawn_library');

      expect(run.outcome).toMatchObject({
        kind: 'surface_changed',
        missingElementKey:
          'flow.compose.reference:picker_state_unknown:markers=3:options=0:emptyLine=0',
        accepted: false,
      });
      expect(codeFor(run.outcome)).toBe(LIVE_PROVIDER_REFERENCE_ATTACH_FAILED);
      expect(run.labels).toContain('compose_reference_1_refused_picker_state_unknown');
      expect(run.labels).not.toContain('compose_reference_1_bytes_supplied');
      expect(run.events).not.toContain('upload_received');
      expect(run.submissions).toBe(0);
    });

    test('a near-miss empty-state line is unknown, and the refusal says which count failed', async () => {
      const run = await uploadInto('flow_compose_settings_empty_library_near_miss');

      expect(run.outcome).toMatchObject({
        kind: 'surface_changed',
        missingElementKey:
          'flow.compose.reference:picker_state_unknown:markers=3:options=0:emptyLine=0',
        accepted: false,
      });
      expect(codeFor(run.outcome)).toBe(LIVE_PROVIDER_REFERENCE_ATTACH_FAILED);
      expect(run.events).not.toContain('upload_received');
      expect(run.submissions).toBe(0);
    });

    test('a trigger that cannot be clicked refuses by name within the bound, not after silent retries', async () => {
      const run = await uploadInto('flow_compose_settings_empty_library_trigger_covered');

      expect(run.outcome).toMatchObject({
        kind: 'surface_changed',
        missingElementKey: 'flow.compose.reference:picker_trigger_blocked',
        accepted: false,
      });
      expect(codeFor(run.outcome)).toBe(LIVE_PROVIDER_REFERENCE_ATTACH_FAILED);
      expect(run.finishedAt - run.stepAt('supplying_bytes')!).toBeLessThan(
        GOOGLE_FLOW_PICKER_REOPEN_BOUND_MILLISECONDS,
      );
      // One opening by the attach step, and none after the trigger was covered.
      expect(run.events.filter((event) => event === 'picker_opened')).toHaveLength(1);
      expect(run.submissions).toBe(0);
    });
  });

  /**
   * FLOW-MODEL-CATALOG-01. The renamed Lite, selected from the four-item menu Flow showed on
   * 2026-09-27 and read back from the trigger, on the same path the Omni baseline takes.
   */
  test('selects and reads back Veo 3.1 - Lite from the current four-item model menu', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow_compose_settings');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    const lines: string[] = [];
    try {
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        port,
        new SurfaceEvidenceStore(root, {
          pollScheduler: { wait: async () => undefined },
          writeLine: (line) => lines.push(line),
        }),
      );
      await expect(
        session.runGeneration({
          jobId: 'job_flow_model_catalog_01',
          prompt: 'a calm shoreline at dawn',
          settings: {
            mediaType: 'video',
            model: 'Veo 3.1 - Lite',
            aspectRatio: '16:9',
            resolution: '720p',
            duration: '8s',
            batchCount: 2,
          },
          references: [],
          onSurfaceReady: async () => undefined,
          resolveSubmit: resolver(store, version),
          beforeConsequentialAction: async () => {
            throw new Error('stop at the consequential boundary');
          },
          onConsequentialActionStarting: async () => {
            throw new Error('the side-effect boundary must never be reached');
          },
          onProviderLifecycle: async () => undefined,
          onReconciliationObservation: async () => undefined,
        }),
      ).rejects.toThrow('stop at the consequential boundary');
      const baseline = (
        JSON.parse(
          readFileSync(
            path.join(__dirname, '../fixtures/evidence-labels/m06-1i-single-job.json'),
            'utf8',
          ),
        ) as { labels: string[] }
      ).labels;
      const labels = lines
        .map(evidenceLabel)
        .map((label) =>
          label.startsWith('compose_settings_final_')
            ? 'compose_settings_final_<configuration>'
            : label,
        );
      // The Omni baseline, with the model step naming the model that was selected instead.
      expect(labels).toEqual(
        baseline.map((label) =>
          label === 'compose_settings_video_omni_1_2_flash'
            ? 'compose_settings_video_veo_3_1_lite'
            : label,
        ),
      );
      expect(lab.submissions).toHaveLength(0);
    } finally {
      await browser.close();
      await lab.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  for (const [variant, reason] of [
    ['flow_compose_settings_radio_absent', 'reference_mode_unresolved'],
    ['flow_compose_settings_trigger_absent', 'reference_mode_not_verified'],
    ['flow_compose_settings_flip_frames', 'reference_mode_not_verified'],
  ] as const) {
    test(`${variant} refuses settings before upload or submission`, async () => {
      const port = debugPort();
      const lab = await startBrowserLab();
      lab.serveVariant(variant);
      const browser = await operatorChrome(port);
      const { store, root, version } = temporaryStore();
      const lines: string[] = [];
      try {
        const session = new AttachedChromeSession(
          `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
          port,
          new SurfaceEvidenceStore(root, {
            pollScheduler: { wait: async () => undefined },
            writeLine: (line) => lines.push(line),
          }),
        );
        const outcome = await session.runGeneration({
          prompt: 'a calm shoreline at dawn',
          settings: {
            mediaType: 'video',
            model: 'Veo 3.1 - Lite',
            aspectRatio: '16:9',
            resolution: '720p',
            duration: '8s',
            batchCount: 2,
          },
          references: [],
          onSurfaceReady: async () => undefined,
          resolveSubmit: resolver(store, version),
          beforeConsequentialAction: async () => {
            throw new Error('consequential boundary must not be reached');
          },
          onConsequentialActionStarting: async () => {
            throw new Error('side effect boundary must not be reached');
          },
          onProviderLifecycle: async () => undefined,
          onReconciliationObservation: async () => undefined,
        });
        expect(outcome).toMatchObject({
          kind: 'surface_changed',
          accepted: false,
          missingElementKey: `flow.compose.settings:${reason}`,
          settingsRefusal: { reason, step: 'reference_mode' },
        });
        expect(lab.events).not.toContain('upload_received');
        expect(lab.submissions).toHaveLength(0);
        const refusal = lines.find((line) => line.includes(`compose_settings_refused_${reason}`));
        expect(refusal).toBeDefined();
        expect(readFileSync(refusal as string, 'utf8').length).toBeGreaterThan(0);
      } finally {
        await browser.close();
        await lab.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

  test('image settings do not require a reference-mode radio', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow_compose_settings_image_no_reference_mode');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    const lines: string[] = [];
    try {
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        port,
        new SurfaceEvidenceStore(root, {
          pollScheduler: { wait: async () => undefined },
          writeLine: (line) => lines.push(line),
        }),
      );
      await expect(
        session.runGeneration({
          prompt: 'a calm shoreline at dawn',
          settings: {
            mediaType: 'image',
            model: 'Nano Banana 2.1',
            aspectRatio: '9:16',
            batchCount: 1,
          },
          references: [],
          onSurfaceReady: async () => undefined,
          resolveSubmit: resolver(store, version),
          beforeConsequentialAction: async () => {
            throw new Error('stop at the consequential boundary');
          },
          onConsequentialActionStarting: async () => {
            throw new Error('side effect boundary must not be reached');
          },
          onProviderLifecycle: async () => undefined,
          onReconciliationObservation: async () => undefined,
        }),
      ).rejects.toThrow('stop at the consequential boundary');
      expect(lines.map(evidenceLabel)).not.toContain(
        'compose_settings_video_reference_mode_applied',
      );
      expect(lab.submissions).toHaveLength(0);
    } finally {
      await browser.close();
      await lab.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('a reference whose picker never appears refuses by name and leaves evidence behind', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow_compose_settings');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    const lines: string[] = [];
    const steps: Array<{ ordinal: number; of: number; step: string }> = [];
    try {
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        port,
        new SurfaceEvidenceStore(root, {
          pollScheduler: { wait: async () => undefined },
          writeLine: (line) => lines.push(line),
        }),
      );
      const outcome = await session.runGeneration({
        prompt: 'a calm shoreline at dawn',
        settings: {
          mediaType: 'video',
          model: 'Veo 3.1 - Lite',
          aspectRatio: '16:9',
          resolution: '720p',
          duration: '8s',
          batchCount: 2,
        },
        references: [
          {
            intent: {
              kind: 'local_managed_asset',
              referenceId: 'm06_1f_guard_reference',
              referenceRevision: 1,
              sha256: createHash('sha256')
                .update(Buffer.from('89504e470d0a1a0a', 'hex'))
                .digest('hex'),
              mediaType: 'image',
              role: 'reference',
            },
            file: {
              name: 'reference.png',
              mimeType: 'image/png',
              buffer: Buffer.from('89504e470d0a1a0a', 'hex'),
            },
          },
        ],
        onSurfaceReady: async () => undefined,
        resolveSubmit: resolver(store, version),
        beforeConsequentialAction: async () => {
          throw new Error('the consequential boundary must never be reached');
        },
        onConsequentialActionStarting: async () => {
          throw new Error('the side-effect boundary must never be reached');
        },
        onProviderLifecycle: async () => undefined,
        onReferenceAttachProgress: async (step) => {
          steps.push(step);
        },
        onReconciliationObservation: async () => undefined,
      });

      // The refusal names the sub-step it stopped at, so a person reads "which step" rather than
      // "it failed", and it refuses before anything is spent.
      expect(outcome).toMatchObject({
        kind: 'surface_changed',
        missingElementKey: 'flow.compose.reference:picker_not_opened',
        accepted: false,
      });
      expect(lab.submissions, 'nothing may be submitted').toHaveLength(0);
      // Reported while the step was still running, not only once it had stopped. This is what the
      // Studio shows a person who is watching a run that has gone quiet.
      expect(steps.map((step) => step.step)).toEqual(['composer_ready', 'opening_picker']);
      expect(steps.at(-1)).toMatchObject({ ordinal: 1, of: 1 });
      // And the file exists. This is the assertion the previous build would have failed.
      const refusal = lines.find((line) => line.includes('compose_reference_1_refused'));
      expect(refusal, 'a refusal must leave an evidence file naming the step').toBeDefined();
      expect(refusal).toContain('picker_not_opened');
      expect(readFileSync(refusal as string, 'utf8').length).toBeGreaterThan(0);
      // The sub-step that succeeded before it wrote its own file too, so the directory shows how far
      // the run got rather than only that it stopped.
      expect(lines.some((line) => line.includes('compose_reference_composer_ready'))).toBe(true);
    } finally {
      await browser.close();
      await lab.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  for (const variant of [
    'flow_prompt_absent',
    'flow_prompt_wrong',
    'flow_prompt_ambiguous',
  ] as const) {
    test(`fails closed with evidence for ${variant}`, async () => {
      const port = debugPort();
      const lab = await startBrowserLab();
      lab.serveVariant(variant);
      const browser = await operatorChrome(port);
      const { store, root } = temporaryStore();
      const lines: string[] = [];
      try {
        const session = new AttachedChromeSession(
          `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
          port,
          new SurfaceEvidenceStore(root, {
            pollScheduler: { wait: async () => undefined },
            writeLine: (line) => lines.push(line),
          }),
          { surfaceReadyTimeoutMilliseconds: 250 },
        );
        const outcome = await session.runGeneration({
          prompt: 'must not be typed',
          onSurfaceReady: async () => {
            throw new Error('an inexact or ambiguous prompt must not make the surface ready');
          },
          resolveSubmit: async () => {
            throw new Error('submit resolution must not run without the exact prompt');
          },
          beforeConsequentialAction: async () => {
            throw new Error('the consequential boundary must never be reached');
          },
          onConsequentialActionStarting: async () => {
            throw new Error('the side-effect boundary must never be reached');
          },
          onProviderLifecycle: async () => undefined,
          onReconciliationObservation: async () => undefined,
        });

        expect(outcome).toMatchObject({
          kind: 'surface_changed',
          missingElementKey: 'flow.compose.prompt',
          accepted: false,
        });
        expect(lines).toHaveLength(1);
        const evidence = JSON.parse(readFileSync(lines[0]!, 'utf8')) as {
          summary: {
            descriptorProbe: {
              descriptors: Array<{
                descriptor: string;
                candidateCount: number;
                resolved: boolean;
                agreesWithElements: boolean;
                agreementLostToByteCapTrimming?: boolean;
              }>;
            };
          };
        };
        if (variant === 'flow_prompt_absent') {
          expect(evidence.summary.descriptorProbe.descriptors).toEqual([
            {
              descriptor: 'prompt_control',
              candidateCount: 0,
              resolved: false,
              agreesWithElements: true,
            },
            {
              descriptor: 'settings_control',
              candidateCount: 0,
              resolved: false,
              agreesWithElements: true,
            },
          ]);
        }
        expect(lab.interactionCount, 'fail-closed prompt resolution must issue zero fills').toBe(0);
        expect(lab.submissions).toEqual([]);
      } finally {
        store.close();
        await browser.close();
        await lab.close();
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

  test('uses the shared redacted evidence store when the attached ladder stops', async () => {
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow');
    const browser = await operatorChrome(port);
    const { store, root } = temporaryStore();
    const lines: string[] = [];
    try {
      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        port,
        new SurfaceEvidenceStore(root, {
          clock: { now: () => new Date('2026-08-27T03:04:05.006Z') },
          pollScheduler: { wait: async () => undefined },
          writeLine: (line) => lines.push(line),
        }),
      );
      const outcome = await session.runGeneration({
        prompt: 'must not be typed',
        onSurfaceReady: async () => undefined,
        resolveSubmit: async () => ({
          resolved: false,
          rung: 'bounded_fallback',
          reason: 'LOCATOR_NO_CANDIDATES',
          bestConfidence: 0,
          version: 1,
        }),
        beforeConsequentialAction: async () => {
          throw new Error('the consequential boundary must never be reached');
        },
        onConsequentialActionStarting: async () => {
          throw new Error('the side-effect boundary must never be reached');
        },
        onProviderLifecycle: async () => undefined,
        onReconciliationObservation: async () => undefined,
      });

      expect(outcome.kind).toBe('unresolved');
      expect(lines).toHaveLength(1);
      const evidence = JSON.parse(readFileSync(lines[0]!, 'utf8')) as {
        provider: string;
        surface: string;
        elements: Array<{
          role: string;
          accessibleName: string;
          stableAttributes: Record<string, string>;
        }>;
        summary: {
          ladderOutcome: string;
          roleCounts: Record<string, number>;
          descriptorProbe: {
            ordering: string;
            atomicWithElements: boolean;
            descriptors: Array<{
              descriptor: string;
              candidateCount: number;
              resolved: boolean;
              agreesWithElements: boolean;
              agreementLostToByteCapTrimming?: boolean;
            }>;
          };
        };
      };
      expect(evidence).toMatchObject({
        provider: LIVE_PROVIDER,
        surface: LIVE_SURFACE,
        summary: {
          ladderOutcome: 'unresolved',
          roleCounts: { button: 4, textbox: 5 },
          descriptorProbe: {
            ordering: 'after_elements_snapshot',
            atomicWithElements: false,
            descriptors: [
              {
                descriptor: 'prompt_control',
                candidateCount: 1,
                resolved: true,
                agreesWithElements: true,
                agreementLostToByteCapTrimming: false,
              },
              {
                descriptor: 'settings_control',
                candidateCount: 1,
                resolved: true,
                agreesWithElements: true,
                agreementLostToByteCapTrimming: false,
              },
            ],
          },
        },
      });
      expect(JSON.stringify(evidence.summary.descriptorProbe)).not.toMatch(
        /(?:accessibleName|selector|content)/u,
      );
      expect(evidence.elements).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: 'textbox',
            stableAttributes: {
              'aria-multiline': 'true',
              class: 'prosemirror',
              contenteditable: 'true',
              role: 'textbox',
            },
          }),
          expect.objectContaining({
            role: 'button',
            accessibleName: 'Settings trigger',
            stableAttributes: {
              'aria-expanded': 'false',
              'aria-haspopup': 'menu',
              type: 'button',
            },
          }),
        ]),
      );
      expect(lab.submissions).toEqual([]);
      expect(JSON.stringify(store.dumpAllRowsForTesting())).not.toContain(path.basename(lines[0]!));
    } finally {
      store.close();
      await browser.close();
      await lab.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------- AC 4

  /**
   * Nothing from the operator's browser reaches the durable record.
   *
   * The sweep runs over a database that really did carry a job through to a stored asset, so it has
   * something to look at. What it looks for is anything a browser session could leak: a cookie, a
   * stored-state marker, a profile path, or the URL of a tab that was not ours.
   */
  test('writes nothing from the operator browser into the durable record', async () => {
    // This complete attached-session run includes the bounded project-context settle window.
    test.setTimeout(45_000);
    const port = debugPort();
    const lab = await startBrowserLab();
    lab.serveVariant('flow');
    const browser = await operatorChrome(port);
    const { store, root, version } = temporaryStore();
    try {
      const application = new EchooApplication(store);
      const project = await application.projectsCreate('Attached Chrome project');
      const otherTabUrls = await operatorTabs(browser, lab);

      const session = new AttachedChromeSession(
        `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`,
        port,
      );
      const outcome = await session.runGeneration({
        prompt: 'a calm shoreline at dawn',
        onSurfaceReady: async () => undefined,
        resolveSubmit: resolver(store, version),
        beforeConsequentialAction: async () => undefined,
        onConsequentialActionStarting: async () => undefined,
        onProviderLifecycle: async () => undefined,
        onReconciliationObservation: async () => undefined,
      });
      expect(outcome.kind, 'the sweep needs a run that actually happened').toBe('batch');
      expect(store.getProject(project.id)).not.toBeNull();

      const dump = store.dumpAllRowsForTesting();
      expect(dump.length, 'the sweep must have rows to look at').toBeGreaterThan(5);

      const browserShaped =
        /\b(?:cookie|storagestate|localstorage|sessionstorage|user-data-dir|userdatadir|profile[_-]?path|chrome:\/\/|devtools)\b/iu;
      expect(dump.filter((entry) => browserShaped.test(entry.text))).toEqual([]);

      // The sharpest case: a tab the operator had open, whose address must appear nowhere.
      for (const url of otherTabUrls) {
        expect(dump.filter((entry) => entry.text.includes(url))).toEqual([]);
      }

      // Negative control: the detector fires on every shape it is meant to catch, and does not fire
      // on ordinary durable content. Without this, a broken regex would pass silently.
      for (const sample of [
        'set-cookie: SID=abc',
        'storageState.json',
        'localStorage.getItem("token")',
        '--user-data-dir=/home/user/.config/chrome',
        'chrome://version',
      ]) {
        expect(browserShaped.test(sample), sample).toBe(true);
      }
      expect(browserShaped.test('job_49f2 succeeded with asset_1a2b')).toBe(false);
    } finally {
      store.close();
      await browser.close();
      await lab.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
