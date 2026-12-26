import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { PlaywrightBrowserSession } from '../../apps/browser-worker/src/playwright-session';
import {
  createAtomicSurfaceEvidenceProbe,
  observeInteractiveElement,
  SurfaceEvidenceStore,
  SURFACE_EVIDENCE_DIRECTORY,
  SURFACE_EVIDENCE_MAX_ELEMENTS,
  SURFACE_EVIDENCE_MAX_OUTPUT_BYTES,
  SURFACE_EVIDENCE_OPEN_SHADOW_DEPTH_LIMIT,
} from '../../apps/browser-worker/src/surface-evidence';
import { BrowserWorker } from '../../apps/browser-worker/src/worker';
import { createRuntime } from '../../apps/control-plane/src/runtime';
import { EchooApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { startBrowserLab, type ComposeVariant } from '../helpers/browser-lab';
import { promoteFixtureSubmitLocator } from '../helpers/locator-fixtures';

const EMAIL = 'owner@example.com';
const TOKEN = 'token=sk_live_1234567890abcdefghijkl';
const PRIVATE_URL = 'https://provider.invalid/projects/project_873459817234?account=99182734';
const LONG_TEXT =
  'This deliberately long accessible name contains ordinary free-form page prose that must never be preserved merely because it is attached to an interactive control and exceeds the deterministic evidence field limit by a wide margin.';

type Evidence = {
  schemaVersion: number;
  summary: {
    elementCount: number;
    ladderOutcome: string;
    roleCounts: Record<string, number>;
    elementCap: number;
    elementCapDroppedCount: number;
    byteCap: number;
    byteCapElementsDropped: number;
    ancestorSignaturesDroppedForByteCap: boolean;
    shadowRootsTraversed: number;
    shadowDepthBoundReached: boolean;
    settle: {
      outcome: 'stable' | 'timeout';
      endedBy: 'stable' | 'poll_limit' | 'outer_wall_clock';
      polls: number;
      requiredConsecutivePolls: number;
      elapsedMilliseconds: number;
    };
    descriptorProbe: {
      ordering: 'after_elements_snapshot';
      atomicWithElements: false;
      descriptors: Array<{
        descriptor: 'prompt_control' | 'settings_control';
        candidateCount: number;
        resolved: boolean;
        agreesWithElements: boolean;
        agreementLostToByteCapTrimming?: boolean;
      }>;
    };
  };
  elements: Array<{
    role: string;
    accessibleName: string;
    placeholder: string;
    stableAttributes: Record<string, string>;
    ancestorSignature?: Array<{ role: string; stableAttributes: Record<string, string> }>;
    interactionType: string;
  }>;
};

type ShadowFixtureRoot = { append(...nodes: ShadowFixtureElement[]): void };
type ShadowFixtureElement = {
  attachShadow(init: { mode: 'open' }): ShadowFixtureRoot;
  textContent: string | null;
};
type ShadowFixtureDocument = {
  querySelector(selector: string): ShadowFixtureElement | null;
  createElement(tagName: string): ShadowFixtureElement;
};

test.describe('persisted surface evidence', () => {
  test('one interactive capture is exactly one page-side evaluation over a fixed ordered snapshot', async ({
    page,
  }) => {
    await page.setContent(`
      <button type="button">First control</button>
      <input type="text" aria-label="Second control" />
      <div role="checkbox" aria-label="Third control"></div>
    `);
    let pageEvaluations = 0;
    const probe = createAtomicSurfaceEvidenceProbe({
      pageUrl: () => page.url(),
      evaluateSnapshot: async (request) => {
        pageEvaluations += 1;
        return page.evaluate(observeInteractiveElement, request);
      },
    });

    const observations = await probe.observe(SURFACE_EVIDENCE_MAX_ELEMENTS + 1);

    expect(pageEvaluations, 'one capture must cross into the page exactly once').toBe(1);
    expect(
      observations.elements.map(({ role, accessibleName }) => ({ role, accessibleName })),
    ).toEqual([
      { role: 'button', accessibleName: 'First control' },
      { role: 'textbox', accessibleName: 'Second control' },
      { role: 'checkbox', accessibleName: 'Third control' },
    ]);
    expect(observations.shadowRootsTraversed).toBe(0);
    expect(observations.shadowDepthBoundReached).toBe(false);
  });

  test('walks non-interactive open-shadow hosts in deterministic order without slot duplicates', async ({
    page,
  }, testInfo) => {
    await page.setContent(`
      <button>Before host</button>
      <flow-composer id="composer"><button slot="actions">Slotted action</button></flow-composer>
      <button>After host</button>
      <script>
        const composer = document.querySelector('#composer');
        const composerRoot = composer.attachShadow({ mode: 'open' });
        composerRoot.innerHTML = '<button>Shadow action</button><nested-surface></nested-surface>';
        const nested = composerRoot.querySelector('nested-surface');
        const nestedRoot = nested.attachShadow({ mode: 'open' });
        nestedRoot.innerHTML =
          '<div role="textbox" aria-multiline="true"></div><slot name="actions"></slot>';
      </script>
    `);
    let pageEvaluations = 0;
    const probe = createAtomicSurfaceEvidenceProbe({
      pageUrl: () => page.url(),
      evaluateSnapshot: async (request) => {
        pageEvaluations += 1;
        return page.evaluate(observeInteractiveElement, request);
      },
    });

    const captureStartedAt = process.hrtime.bigint();
    const snapshot = await probe.observe(SURFACE_EVIDENCE_MAX_ELEMENTS + 1);
    const captureMilliseconds = Number(process.hrtime.bigint() - captureStartedAt) / 1_000_000;
    testInfo.annotations.push({
      type: 'atomic-shadow-capture-ms',
      description: captureMilliseconds.toFixed(3),
    });

    expect(pageEvaluations).toBe(1);
    expect(snapshot.shadowRootsTraversed).toBe(2);
    expect(snapshot.shadowDepthBoundReached).toBe(false);
    expect(snapshot.elements.map((element) => element.accessibleName)).toEqual([
      'Before host',
      'Shadow action',
      '',
      'Slotted action',
      'After host',
    ]);
    expect(
      snapshot.elements.filter((element) => element.accessibleName === 'Slotted action'),
    ).toHaveLength(1);
    expect(snapshot.elements[2]).toMatchObject({
      role: 'textbox',
      stableAttributes: { 'aria-multiline': 'true', role: 'textbox' },
    });
  });

  for (const scenario of [
    {
      name: 'reports a deeper open root beyond the traversal bound',
      rootCount: SURFACE_EVIDENCE_OPEN_SHADOW_DEPTH_LIMIT + 1,
      expectedBoundReached: true,
    },
    {
      name: 'does not report the bound when maximum depth has no deeper open root',
      rootCount: SURFACE_EVIDENCE_OPEN_SHADOW_DEPTH_LIMIT,
      expectedBoundReached: false,
    },
  ]) {
    test(scenario.name, async ({ page }) => {
      await page.setContent('<shadow-level id="root-host"></shadow-level>');
      await page.evaluate(
        ({ rootCount }) => {
          const pageDocument = (globalThis as unknown as { document: ShadowFixtureDocument })
            .document;
          let host = pageDocument.querySelector('#root-host');
          if (!host) throw new Error('missing root host');
          for (let depth = 1; depth <= rootCount; depth += 1) {
            const root = host.attachShadow({ mode: 'open' });
            const button = pageDocument.createElement('button');
            button.textContent = `Depth ${String(depth)}`;
            root.append(button);
            if (depth < rootCount) {
              const next = pageDocument.createElement('shadow-level');
              root.append(next);
              host = next;
            }
          }
        },
        { rootCount: scenario.rootCount },
      );
      const probe = createAtomicSurfaceEvidenceProbe({
        pageUrl: () => page.url(),
        evaluateSnapshot: (request) => page.evaluate(observeInteractiveElement, request),
      });

      const snapshot = await probe.observe(SURFACE_EVIDENCE_MAX_ELEMENTS + 1);

      expect(snapshot.shadowRootsTraversed).toBe(SURFACE_EVIDENCE_OPEN_SHADOW_DEPTH_LIMIT);
      expect(snapshot.shadowDepthBoundReached).toBe(scenario.expectedBoundReached);
      expect(snapshot.elements).toHaveLength(SURFACE_EVIDENCE_OPEN_SHADOW_DEPTH_LIMIT);
    });
  }

  async function runAgainst(
    variant: ComposeVariant,
    settings?: { enabled: boolean; accessibleName: string },
  ) {
    const lab = await startBrowserLab();
    lab.serveVariant(variant);
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-surface-evidence-e2e-'));
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'));
    const outputLines: string[] = [];
    promoteFixtureSubmitLocator(store);
    const application = new EchooApplication(store);
    const project = await application.projectsCreate(`Surface evidence ${variant}`);
    const job = await application.fakeJobsEnqueue(kocFixture(project.id));
    const session = new PlaywrightBrowserSession(lab.origin, {
      surfaceEvidence: new SurfaceEvidenceStore(root, {
        clock: { now: () => new Date('2026-08-27T03:04:05.006Z') },
        pollScheduler: { wait: async () => undefined },
        writeLine: (line) => outputLines.push(line),
      }),
      ...(settings
        ? {
            captureSettingsEvidence: settings.enabled,
            settingsControl: { role: 'button' as const, accessibleName: settings.accessibleName },
          }
        : {}),
    });
    const worker = new BrowserWorker(
      store,
      new ManagedAssetStore(path.join(root, 'assets')),
      session,
      { owner: `surface-evidence-${variant}`, leaseMilliseconds: 60_000 },
    );
    await worker.processOne();
    return {
      root,
      lab,
      store,
      job,
      outputLines,
      databaseDump: store.dumpAllRowsForTesting(),
      evidence: outputLines[0]
        ? (JSON.parse(readFileSync(outputLines[0], 'utf8')) as Evidence)
        : undefined,
      cleanup: async () => {
        store.close();
        await lab.close();
        rmSync(root, { recursive: true, force: true });
      },
    };
  }

  test('writes the exact interactive observations when the ladder stops unresolved', async () => {
    const run = await runAgainst('ambiguous');
    try {
      expect(run.store.getJob(run.job.id)?.state).toBe('waiting_for_user');
      expect(run.store.getJob(run.job.id)?.error?.code).toBe('BROWSER_TARGET_UNRESOLVED');
      expect(run.outputLines).toHaveLength(1);
      expect(run.evidence?.schemaVersion).toBe(3);
      expect(run.evidence?.summary).toEqual({
        url: expect.any(Object),
        elementCount: 4,
        ladderOutcome: 'unresolved',
        roleCounts: { button: 3, textbox: 1 },
        settle: {
          outcome: 'stable',
          endedBy: 'stable',
          polls: 3,
          requiredConsecutivePolls: 3,
          elapsedMilliseconds: 0,
          pollElapsedMilliseconds: [0, 0, 0],
          pollTimingsTruncated: false,
        },
        descriptorProbe: {
          ordering: 'after_elements_snapshot',
          atomicWithElements: false,
          descriptors: [],
        },
        shadowRootsTraversed: 0,
        shadowDepthBoundReached: false,
        elementCap: SURFACE_EVIDENCE_MAX_ELEMENTS,
        elementCapDroppedCount: 0,
        byteCap: SURFACE_EVIDENCE_MAX_OUTPUT_BYTES,
        byteCapElementsDropped: 0,
        ancestorSignaturesDroppedForByteCap: false,
      });
      expect(run.evidence?.elements).toEqual([
        {
          role: 'textbox',
          accessibleName: 'Prompt',
          placeholder: '',
          stableAttributes: {},
          ancestorSignature: [{ role: 'form', stableAttributes: {} }],
          interactionType: 'fill',
        },
        ...Array.from({ length: 3 }, () => ({
          role: 'button',
          accessibleName: 'Submit',
          placeholder: '',
          stableAttributes: { type: 'submit' },
          ancestorSignature: [{ role: 'form', stableAttributes: {} }],
          interactionType: 'click',
        })),
      ]);

      // Persisted diagnostic data is not domain state: neither its directory nor its file identity
      // appears in any durable row produced by the execution.
      const durableText = JSON.stringify(run.databaseDump);
      expect(durableText).not.toContain(SURFACE_EVIDENCE_DIRECTORY.replaceAll('\\', '/'));
      expect(durableText).not.toContain(path.basename(run.outputLines[0]!));
    } finally {
      await run.cleanup();
    }
  });

  test('writes on surface_changed even when the ladder itself resolved exactly', async () => {
    const run = await runAgainst('missing_prompt');
    try {
      expect(run.store.getJob(run.job.id)?.state).toBe('failed');
      expect(run.store.getJob(run.job.id)?.error?.code).toBe('BROWSER_SURFACE_CHANGED');
      expect(run.outputLines).toHaveLength(1);
      expect(run.evidence?.summary).toMatchObject({
        elementCount: 1,
        ladderOutcome: 'surface_changed',
        roleCounts: { button: 1 },
        elementCapDroppedCount: 0,
        byteCapElementsDropped: 0,
        ancestorSignaturesDroppedForByteCap: false,
      });
      expect(run.evidence?.elements.map((element) => element.accessibleName)).toEqual(['Submit']);
      expect(run.lab.submissions).toEqual([]);
    } finally {
      await run.cleanup();
    }
  });

  test('writes nothing when the exact rung succeeds and the operation completes', async () => {
    const run = await runAgainst('original');
    try {
      expect(run.store.getJob(run.job.id)?.state).toBe('succeeded');
      expect(run.outputLines, 'success must not produce surface evidence').toEqual([]);
      expect(existsSync(path.join(run.root, SURFACE_EVIDENCE_DIRECTORY))).toBe(false);
      expect(run.lab.submissions).toHaveLength(1);
    } finally {
      await run.cleanup();
    }
  });

  test('redacts hostile fixture values and persists no locator judgement fields', async () => {
    const run = await runAgainst('sensitive');
    try {
      expect(run.store.getJob(run.job.id)?.error?.code).toBe('BROWSER_TARGET_UNRESOLVED');
      expect(run.outputLines).toHaveLength(1);
      const serialized = readFileSync(run.outputLines[0]!, 'utf8');

      // Negative control: every literal is present in the fixture source, so this detector would
      // catch a removed filtering step rather than passing because the fixture never carried it.
      const fixtureSource = readFileSync(
        path.join(__dirname, '..', 'fixtures', 'browser-lab', 'sensitive-surface.html'),
        'utf8',
      );
      for (const literal of [EMAIL, TOKEN, PRIVATE_URL, LONG_TEXT]) {
        expect(fixtureSource, `fixture must contain ${literal}`).toContain(literal);
        expect(serialized, `evidence must redact ${literal}`).not.toContain(literal);
      }
      expect(run.evidence?.elements.map((element) => element.accessibleName)).toEqual([
        '[redacted:email]',
        '[redacted:token]',
        '[redacted:url]',
        '[redacted:long_text]',
      ]);
      expect(serialized).not.toMatch(/locator|selector|suggest|rank|confidence|promotion|judg/iu);
      expect(serialized).not.toMatch(/raw-session-container|private-project|data-token/iu);
    } finally {
      await run.cleanup();
    }
  });

  test('uses ARIA name sources for value-bearing controls instead of reporting their values', async () => {
    const run = await runAgainst('name_sources');
    try {
      expect(run.evidence?.elements).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: 'textbox',
            accessibleName: '',
            placeholder: 'What do you want to create?',
          }),
          expect.objectContaining({
            role: 'textbox',
            accessibleName: 'Real prompt label',
            placeholder: 'Labelled placeholder',
          }),
          expect.objectContaining({
            role: 'button',
            accessibleName: 'Button content name',
            placeholder: '',
          }),
        ]),
      );
      expect(run.evidence?.elements).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ accessibleName: 'Editable text' })]),
      );
    } finally {
      await run.cleanup();
    }
  });

  test('never persists the contenteditable prompt text in any evidence field', async () => {
    const run = await runAgainst('flow');
    try {
      const promptText = 'What do you want to create?';
      const fixtureSource = readFileSync(
        path.join(__dirname, '..', 'fixtures', 'browser-lab', 'flow-compose.html'),
        'utf8',
      );
      expect(fixtureSource, 'negative control must contain the rendered prompt text').toContain(
        promptText,
      );
      expect(readFileSync(run.outputLines[0]!, 'utf8')).not.toContain(promptText);
      expect(run.evidence?.elements).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: 'textbox',
            accessibleName: '',
            placeholder: '',
            stableAttributes: {
              'aria-multiline': 'true',
              class: 'prosemirror',
              contenteditable: 'true',
              role: 'textbox',
            },
          }),
        ]),
      );
    } finally {
      await run.cleanup();
    }
  });

  test('keeps an oversized fixture bounded with summary derived from emitted elements', async () => {
    const run = await runAgainst('oversized');
    try {
      expect(run.evidence?.summary).toMatchObject({
        ladderOutcome: 'unresolved',
        elementCap: SURFACE_EVIDENCE_MAX_ELEMENTS,
        byteCap: SURFACE_EVIDENCE_MAX_OUTPUT_BYTES,
        byteCapElementsDropped: 0,
        ancestorSignaturesDroppedForByteCap: false,
      });
      expect(run.evidence?.summary).toMatchObject({ elementCap: 128, elementCapDroppedCount: 2 });
      expect(run.evidence?.elements.length).toBeGreaterThan(0);
      expect(run.evidence?.elements.length).toBeLessThanOrEqual(SURFACE_EVIDENCE_MAX_ELEMENTS);
      expect(run.evidence?.summary.elementCount).toBe(run.evidence?.elements.length);
      expect(run.evidence?.summary.roleCounts).toEqual({
        button: run.evidence?.elements.length,
      });
      expect(statSync(run.outputLines[0]!).size).toBeLessThanOrEqual(
        SURFACE_EVIDENCE_MAX_OUTPUT_BYTES,
      );
    } finally {
      await run.cleanup();
    }
  });

  test('captures an opt-in fixture settings popover separately and restores it with Escape', async () => {
    const run = await runAgainst('settings', {
      enabled: true,
      accessibleName: 'Open composer settings',
    });
    try {
      expect(run.outputLines).toHaveLength(2);
      const settings = JSON.parse(readFileSync(run.outputLines[1]!, 'utf8')) as Evidence & {
        surface: string;
      };
      expect(settings.surface).toBe('compose_settings');
      expect(settings.summary.settle).toMatchObject({
        outcome: 'stable',
        polls: 3,
        requiredConsecutivePolls: 3,
      });
      expect(settings.elements.map((element) => element.accessibleName)).toEqual(
        expect.arrayContaining(['9:16', 'Nano Banana 2', 'Generating will use 24 credits']),
      );
      expect(run.lab.submissions).toEqual([]);
      const durableText = JSON.stringify(run.databaseDump);
      for (const filePath of run.outputLines) {
        expect(durableText).not.toContain(path.basename(filePath));
      }
    } finally {
      await run.cleanup();
    }
  });

  test('binds the production runtime writer to its state root', async () => {
    const lab = await startBrowserLab();
    lab.serveVariant('ambiguous');
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-surface-evidence-runtime-e2e-'));
    const runtime = createRuntime({
      stateRoot: root,
      browserWorker: {
        enabled: true,
        targetOrigin: lab.origin,
        headless: true,
        worker: { owner: 'surface-evidence-runtime', leaseMilliseconds: 60_000 },
      },
      surfaceEvidencePollScheduler: { wait: async () => undefined },
    });
    try {
      promoteFixtureSubmitLocator(runtime.store);
      const project = await runtime.application.projectsCreate('Runtime evidence binding');
      const job = await runtime.application.fakeJobsEnqueue(kocFixture(project.id));
      expect(await runtime.browserWorker?.processOne()).toBe(true);
      expect(runtime.store.getJob(job.id)?.error?.code).toBe('BROWSER_TARGET_UNRESOLVED');

      const directory = path.join(root, SURFACE_EVIDENCE_DIRECTORY);
      const files = readdirSync(directory);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^echoo\.fixture--compose--.+\.json$/u);
    } finally {
      await runtime.close();
      await lab.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
