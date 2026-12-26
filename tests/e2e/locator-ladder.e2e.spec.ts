import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { EchooApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { BrowserWorker } from '../../apps/browser-worker/src/worker';
import { PlaywrightBrowserSession } from '../../apps/browser-worker/src/playwright-session';
import { startBrowserLab, type ComposeVariant } from '../helpers/browser-lab';
import { promoteFixtureSubmitLocator } from '../helpers/locator-fixtures';

const TARGET = 'compose.submit';

/**
 * M03E. The ladder against the real pages, in a real browser.
 *
 * The integration suite decides every rung as a pure function, which is where the reasoning is
 * tested. This is the other half: that the actual fixture variants on disk, probed by the actual
 * Playwright session, produce the observations those decisions were made about. Without it the
 * integration suite would be testing a model of the pages rather than the pages.
 *
 * The variants are one surface at four degrees of redesign. `original` keeps the `data-echoo-*`
 * hooks; `redesigned` loses them but keeps the accessible name; `reworded` loses both and keeps only
 * its structure; `ambiguous` offers three controls nothing distinguishes.
 */
test.describe('locator resolution ladder', () => {
  async function runAgainst(variant: ComposeVariant) {
    const lab = await startBrowserLab();
    lab.serveVariant(variant);
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-ladder-e2e-'));
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'));
    promoteFixtureSubmitLocator(store);
    const application = new EchooApplication(store);
    const project = await application.projectsCreate(`Ladder ${variant}`);
    const job = await application.fakeJobsEnqueue(kocFixture(project.id));
    const session = new PlaywrightBrowserSession(lab.origin);
    const worker = new BrowserWorker(
      store,
      new ManagedAssetStore(path.join(root, 'assets')),
      session,
      {
        owner: 'ladder-e2e',
        leaseMilliseconds: 60_000,
      },
    );
    await worker.processOne();
    return {
      lab,
      store,
      job,
      events: store.locatorResolutionEventsForTesting(TARGET),
      cleanup: async () => {
        store.close();
        await lab.close();
        rmSync(root, { recursive: true, force: true });
      },
    };
  }

  test('resolves on the exact rung against the original page, recording no fallback', async () => {
    const run = await runAgainst('original');
    try {
      expect(run.store.getJob(run.job.id)?.state).toBe('succeeded');
      expect(run.lab.submissions, 'the intended control was the one clicked').toHaveLength(1);
      // Positive control for the recording rule: a first-rung resolution writes nothing, so the
      // fallback rows below are a drift signal rather than one row per execution.
      expect(run.events, 'the exact rung must record no step down').toEqual([]);
    } finally {
      await run.cleanup();
    }
  });

  test('recovers on the semantic rung when the hooks are gone, and records the step down', async () => {
    const run = await runAgainst('redesigned');
    try {
      expect(run.store.getJob(run.job.id)?.state).toBe('succeeded');
      expect(run.lab.submissions, 'the right control was still the one clicked').toHaveLength(1);
      expect(run.events).toHaveLength(1);
      expect(run.events[0]).toMatchObject({ rung: 'semantic', eventKind: 'fallback_used' });
    } finally {
      await run.cleanup();
    }
  });

  test('recovers on the fingerprint rung when the name changed too', async () => {
    const run = await runAgainst('reworded');
    try {
      expect(run.store.getJob(run.job.id)?.state).toBe('succeeded');
      expect(run.lab.submissions).toHaveLength(1);
      expect(run.events).toHaveLength(1);
      expect(run.events[0]).toMatchObject({ rung: 'fingerprint', eventKind: 'fallback_used' });
    } finally {
      await run.cleanup();
    }
  });

  /**
   * The most important one. Three controls that nothing distinguishes, and the correct behaviour is
   * to touch none of them.
   *
   * The fixture is the witness: it received zero submissions, so nothing was clicked. The job waits
   * for a person rather than failing, because the adapter is not broken and the provider did not
   * refuse — a page changed in a way nobody has verified.
   */
  test('touches nothing when the page is ambiguous, and waits for a person', async () => {
    const run = await runAgainst('ambiguous');
    try {
      expect(run.lab.submissions, 'nothing may be submitted').toHaveLength(0);
      expect(run.store.getJob(run.job.id)?.state).toBe('waiting_for_user');
      expect(run.store.getJob(run.job.id)?.error?.code).toBe('BROWSER_TARGET_UNRESOLVED');
      expect(run.events).toHaveLength(1);
      expect(run.events[0]).toMatchObject({ eventKind: 'resolution_stopped' });
      // The checkpoint that would have preceded a click was never written.
      expect(run.store.checkpointPhases(run.job.id)).not.toContain('external_side_effect_started');
    } finally {
      await run.cleanup();
    }
  });

  test('touches nothing when the page is unrecognisable', async () => {
    const run = await runAgainst('unresolvable');
    try {
      expect(run.lab.submissions).toHaveLength(0);
      expect(run.store.getJob(run.job.id)?.state).toBe('waiting_for_user');
      expect(run.store.checkpointPhases(run.job.id)).not.toContain('external_side_effect_started');
    } finally {
      await run.cleanup();
    }
  });
});
