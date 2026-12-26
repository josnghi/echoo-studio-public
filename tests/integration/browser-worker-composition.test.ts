import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BROWSER_WORKER_TARGET_REQUIRED,
  createRuntime,
  LIVE_COMPOSE_URL_REQUIRED,
  type EchooRuntime,
} from '../../apps/control-plane/src/runtime';
import { BrowserWorker } from '../../apps/browser-worker/src/worker';
import type { BrowserSession } from '../../apps/browser-worker/src/session';
import {
  capabilityIds,
  CAPABILITY_REGISTRY,
  chromeDebugEndpoint,
  FIRST_PROVIDER_SLICE_CAPABILITIES,
  isInFirstProviderSlice,
  isUsableDebugPort,
  LIVE_ATTACH_NOT_CONFIGURED,
} from '../../packages/contracts/src/index';
import { extractSourceModuleReferences } from '../helpers/source-imports';

const repositoryRoot = path.resolve(__dirname, '..', '..');

/**
 * M03G. The browser worker is composed, behind a flag, and the flag is off (KI-109); and the M04
 * capability scope is written where a machine can read it (KI-091).
 */
describe('browser worker composition and the first provider slice', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  /** A session that would drive nothing. Enabling the worker must not require a real browser. */
  const inertSession: BrowserSession = {
    async runComposition() {
      throw new Error('this test never runs a composition');
    },
  };

  function runtimeWith(
    browserWorker?: Parameters<typeof createRuntime>[0]['browserWorker'],
    liveExecution?: Parameters<typeof createRuntime>[0]['liveExecution'],
  ) {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-browser-composition-'));
    cleanups.push(() => {
      rmSync(root, { recursive: true, force: true });
    });
    const runtime: EchooRuntime = createRuntime({
      stateRoot: path.join(root, 'state'),
      assetRoot: path.join(root, 'assets'),
      ...(browserWorker ? { browserWorker } : {}),
      ...(liveExecution ? { liveExecution } : {}),
    });
    cleanups.push(() => runtime.close());
    return runtime;
  }

  // ---------------------------------------------------------------- AC 1

  it('composes no browser worker by default', () => {
    const runtime = runtimeWith();
    // Absent, not idle. A disabled worker sitting in the runtime would be one `start()` away from
    // driving a browser in a process whose declared execution mode is `deterministic_fake_only`.
    expect(runtime.browserWorker).toBeUndefined();
    expect(runtime.browserSupervisor).toBeUndefined();
    // And the fake worker is still composed, so the absence above is about the browser worker
    // rather than about a runtime that composed nothing.
    expect(runtime.worker).toBeDefined();
    expect(runtime.supervisor).toBeDefined();
  });

  it('composes no browser worker when the flag is explicitly false', () => {
    // Negative control for the flag itself: supplying the option is not the same as enabling it,
    // so a caller cannot turn the worker on by mentioning it.
    const runtime = runtimeWith({ enabled: false, session: inertSession });
    expect(runtime.browserWorker).toBeUndefined();
    expect(runtime.browserSupervisor).toBeUndefined();
  });

  it('composes the browser worker and its supervisor when explicitly enabled', () => {
    // Positive control beside the two above: with the flag on, the same call does compose it, so
    // the absences prove the flag rather than a composition that never works.
    const runtime = runtimeWith({ enabled: true, session: inertSession });
    expect(runtime.browserWorker).toBeInstanceOf(BrowserWorker);
    expect(runtime.browserSupervisor).toBeDefined();
  });

  it('refuses to enable the browser worker with nothing to drive', () => {
    expect(() => runtimeWith({ enabled: true })).toThrow(BROWSER_WORKER_TARGET_REQUIRED);
  });

  // ---------------------------------------------------------------- AC 2

  /**
   * Playwright is a runtime dependency now, and the point of the lazy binding is that the default
   * runtime still does not load it. Asserted structurally: the control plane reaches the browser
   * session only through a dynamic import inside the zone, so a runtime that never enables the
   * worker never evaluates the module that imports the library.
   */
  it('reaches the browser library only through a deferred import', () => {
    const runtimeSource = readFileSync(
      path.join(repositoryRoot, 'apps/control-plane/src/runtime.ts'),
      'utf8',
    );
    const staticIntoSession = extractSourceModuleReferences(runtimeSource).filter(
      (reference) =>
        reference.syntax !== 'dynamic-import' && reference.module.includes('playwright-session'),
    );
    expect(staticIntoSession, 'the control plane must not statically load the session').toEqual([]);

    const compositionSource = readFileSync(
      path.join(repositoryRoot, 'apps/browser-worker/src/composition.ts'),
      'utf8',
    );
    const references = extractSourceModuleReferences(compositionSource).filter((reference) =>
      reference.module.includes('playwright-session'),
    );
    expect(references).toEqual([{ module: './playwright-session.js', syntax: 'dynamic-import' }]);
  });

  // ---------------------------------------------------------------- M04B (D-093)

  /**
   * The live slice is a separate flag from the browser worker, and it is off by default.
   *
   * Two flags rather than one because they enable different things: the browser worker drives a
   * local fixture offline and free, and the live slice reaches a provider and spends money. One
   * switch covering both would mean enabling the offline worker also enabled being charged.
   */
  it('composes no live slice by default, and none when the flag is explicitly false', () => {
    const off = runtimeWith();
    expect(off.live, 'absent, not idle').toBeUndefined();
    expect(off.liveWorker).toBeUndefined();
    expect(off.liveSupervisor).toBeUndefined();

    const explicitlyOff = runtimeWith(undefined, {
      enabled: false,
      composeUrl: 'https://example.invalid/compose',
      chromeDebugPort: 9222,
    });
    expect(explicitlyOff.live).toBeUndefined();
    expect(explicitlyOff.liveWorker).toBeUndefined();
  });

  /**
   * AC 5. No debug port configured is a typed refusal, and nothing is started or probed.
   *
   * Since M04B Echoo never opens a browser (D-093), so "I could not find one" cannot fall back to
   * "I will make one". It also must not fall back to searching the usual ports: probing would mean
   * attaching to whatever browser happened to be listening, in a design whose entire premise is that
   * the browser belongs to the person and they decided to share it.
   *
   * The refusal happens in `createRuntime`, before a database is opened, so an unusable live slice
   * cannot exist half-built.
   */
  it('refuses to enable the live slice without a Chrome debug port', () => {
    expect(() =>
      runtimeWith(undefined, { enabled: true, composeUrl: 'https://example.invalid/compose' }),
    ).toThrow(LIVE_ATTACH_NOT_CONFIGURED);

    // A port that is not a usable one is the same refusal, not a silent coercion.
    for (const chromeDebugPort of [0, -1, 80, 70_000, 1024]) {
      expect(
        () =>
          runtimeWith(undefined, {
            enabled: true,
            composeUrl: 'https://example.invalid/compose',
            chromeDebugPort,
          }),
        String(chromeDebugPort),
      ).toThrow(LIVE_ATTACH_NOT_CONFIGURED);
      expect(isUsableDebugPort(chromeDebugPort), String(chromeDebugPort)).toBe(false);
    }

    // And a missing provider surface is still its own separate refusal, so the two configuration
    // errors stay distinguishable to whoever is reading them.
    expect(() => runtimeWith(undefined, { enabled: true, chromeDebugPort: 9222 })).toThrow(
      LIVE_COMPOSE_URL_REQUIRED,
    );

    // Positive control: with both configured, the same call composes the slice. So the refusals
    // above prove the configuration rule rather than a composition that never works.
    const configured = runtimeWith(undefined, {
      enabled: true,
      composeUrl: 'https://example.invalid/compose',
      chromeDebugPort: 9222,
    });
    expect(configured.live).toBeDefined();
    expect(configured.liveWorker).toBeDefined();
    expect(isUsableDebugPort(9222)).toBe(true);
  });

  /**
   * The endpoint is loopback and is built in one place.
   *
   * `127.0.0.1` rather than `localhost` deliberately: `localhost` can resolve to `::1` first while
   * Chrome's debug listener binds IPv4, so the friendlier spelling is the one that intermittently
   * fails. Chrome also refuses remote-debugging connections whose `Host` is not a loopback literal,
   * which is a control worth keeping rather than working around.
   */
  it('builds the debug endpoint on loopback', () => {
    expect(chromeDebugEndpoint(9222)).toBe('http://127.0.0.1:9222');
    expect(chromeDebugEndpoint(9222)).not.toContain('localhost');
  });

  /**
   * The live path reaches the browser only through a deferred import, exactly as the browser worker
   * does (D-085): a runtime that never enables the live slice never evaluates the module that
   * imports the automation library.
   */
  it('reaches the attached session only through a deferred import', () => {
    const compositionSource = readFileSync(
      path.join(repositoryRoot, 'apps/browser-worker/src/composition.ts'),
      'utf8',
    );
    const references = extractSourceModuleReferences(compositionSource).filter((reference) =>
      reference.module.includes('attached-chrome-session'),
    );
    // Existing launch, Chrome admission and verified download recovery all load on demand.
    expect(references).toHaveLength(3);
    for (const reference of references)
      expect(reference).toEqual({
        module: './attached-chrome-session.js',
        syntax: 'dynamic-import',
      });

    // The launching live session is gone rather than parked beside the attached one, so there is no
    // module left that could start a browser for the provider.
    expect(
      existsSync(path.join(repositoryRoot, 'apps/browser-worker/src/google-flow-session.ts')),
      'the launching live session must not exist',
    ).toBe(false);
  });

  it('declares Playwright as a runtime dependency', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'),
    ) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    expect(manifest.dependencies['@playwright/test']).toBe('1.62.1');
    expect(manifest.devDependencies['@playwright/test']).toBeUndefined();
  });

  // ---------------------------------------------------------------- AC 3

  /**
   * KI-091's deferral condition, made checkable. The reference path stays shut for the first live
   * slice, so the 512 KB base64 cap is not on M04's critical path; adding `image_to_video` to the
   * slice is what makes the streaming upload due, and this test is what makes adding it deliberate.
   */
  it('keeps image_to_video out of the first provider slice', () => {
    expect(FIRST_PROVIDER_SLICE_CAPABILITIES).not.toContain('image_to_video');
    expect(isInFirstProviderSlice('image_to_video')).toBe(false);
    // Positive control: the slice is not simply empty, so the exclusion above says something.
    expect(FIRST_PROVIDER_SLICE_CAPABILITIES).toContain('text_to_video');
    expect(isInFirstProviderSlice('text_to_video')).toBe(true);
    // And every entry names a capability the registry actually knows, so the declaration cannot
    // drift into a list of strings nothing resolves.
    for (const capability of FIRST_PROVIDER_SLICE_CAPABILITIES) {
      expect(capabilityIds).toContain(capability);
      expect(CAPABILITY_REGISTRY.map((entry) => entry.id)).toContain(capability);
    }
  });
});
