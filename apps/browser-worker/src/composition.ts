import type { CdpConnectionPort } from './cdp-broker';
import type { CdpConnectionBroker } from './cdp-broker';
import type { PreparationStageFactory } from './generation-preparation-worker';
import { PreparationError } from '../../../packages/contracts/src/generation-preparation';
import { randomUUID } from 'node:crypto';
import type { LaunchGatePort } from './launch-gate';
/**
 * How the control plane obtains a browser session without paying for one it never uses (KI-109).
 *
 * M03G settled the shape of the browser worker: **in process**, beside the fake worker, rather than
 * out of process behind an IPC boundary (D-085). The consequence is that `createRuntime` can compose
 * it — and the consequence of *that* is that the default runtime, which is still
 * `deterministic_fake_only`, must not drag a browser-automation library into memory on every start.
 *
 * So the library is loaded on first use, not on import. The `import()` below is the only reference
 * to `./playwright-session` outside the zone's own tests: a runtime that never enables the browser
 * worker never evaluates that module, and the capability is absent from the process rather than
 * present and unused.
 */

import type { BrowserSession, CountingBrowserSession } from './session';
import type { CountingLiveProviderSession } from './live-session';
import type { SurfaceEvidenceRecorder, SurfaceSettingsControlDescriptor } from './surface-evidence';

export type BrowserSessionOptions = {
  headless?: boolean;
  surfaceEvidence?: SurfaceEvidenceRecorder;
  captureSettingsEvidence?: boolean;
  settingsControl?: SurfaceSettingsControlDescriptor;
};

export type LiveProviderSessionOptions = {
  cdpBroker?: CdpConnectionPort;
  captureSettingsEvidence?: boolean;
  armComposerEvidence?: boolean;
  /** The process's one launch gate (D-193). Absent, every generation opens its tab at once. */
  launchGate?: LaunchGatePort;
};

/**
 * A `BrowserSession` that binds to the real implementation the first time a composition actually
 * runs.
 *
 * The delegate is cached, so per-session state stays on one object across calls, exactly as it
 * would if the session had been constructed eagerly. `launches` is counted here rather than read
 * off the delegate so it is answerable before the library has ever been loaded.
 *
 * `origin` is a resource binding, not an identity (§23.2): it says where this session drives, and
 * nothing durable records it. There is deliberately no parameter through which a caller could
 * supply a profile path, stored state, or a credential — the session behind this has none either.
 */
export function lazyBrowserSession(
  origin: string,
  options: BrowserSessionOptions = {},
): CountingBrowserSession {
  let delegate: BrowserSession | undefined;
  return {
    launches: 0,
    async runComposition(input) {
      this.launches += 1;
      // `.js` because this file compiles to CommonJS under Node16 resolution: the specifier names
      // the emitted module, and both the built runtime and the TypeScript test runner resolve it.
      const { PlaywrightBrowserSession } = await import('./playwright-session.js');
      delegate ??= new PlaywrightBrowserSession(origin, options);
      return delegate.runComposition(input);
    },
  };
}

/**
 * The same deferred binding for the **live** provider session (M04B, D-093).
 *
 * A separate function reaching a separate module, for the reason `./live-session` gives: a fixture
 * run and a paid run must not share a code path with the difference expressed as a parameter. The
 * deferral itself is the D-085 reason unchanged — the default runtime, whose declared execution
 * mode is still `deterministic_fake_only`, must not load a browser-automation library on start.
 *
 * Both parameters are resource bindings, never durable identity (§23.2): where the provider surface
 * is, and where the operator's already-running Chrome is listening. There is deliberately no
 * parameter through which a caller could supply a profile path, stored state, or a credential — the
 * session behind this has none either, and the source scan asserts the capability is absent.
 *
 * `launches` stays named as it is because `CountingLiveProviderSession` is what the tests assert on,
 * and the number it now counts is attachments rather than launches. Nothing in the live path
 * launches anything; a source scan asserts `chromium.launch` appears only in the offline fixture
 * session.
 */
export function lazyLiveProviderSession(
  composeUrl: string,
  debugPort: number,
  surfaceEvidence?: SurfaceEvidenceRecorder,
  options: LiveProviderSessionOptions = {},
): CountingLiveProviderSession {
  const { launchGate, ...sessionOptions } = options;
  return {
    launches: 0,
    async recoverResult(target) {
      const { AttachedChromeSession } = await import('./attached-chrome-session.js');
      return new AttachedChromeSession(
        target.project.providerProjectUrl,
        debugPort,
        surfaceEvidence,
        { ...sessionOptions },
      ).recoverResult(target);
    },
    async runGeneration(input) {
      this.launches += 1;
      // `.js` because this file compiles to CommonJS under Node16 resolution: the specifier names
      // the emitted module, and both the built runtime and the TypeScript test runner resolve it.
      // Loaded before the launch gate, so a module load never sits between a pass and the tab.
      const { AttachedChromeSession } = await import('./attached-chrome-session.js');
      const open = () =>
        new AttachedChromeSession(composeUrl, debugPort, surfaceEvidence, {
          ...sessionOptions,
        }).runGeneration(input);
      // The gate spaces the tab opening and nothing after it: the session acquires its connection
      // and opens its one tab as the first thing it does once the gate lets it through.
      return launchGate ? launchGate.run(open) : open();
    },
  };
}

/** Prepare loads the existing read/select adapter only after explicit Studio Request. */
export function lazyPreparationStages(
  broker: CdpConnectionBroker,
  resolveProjectUrl: (projectId: string) => string | null,
  now: () => string,
  debugPort: number,
): PreparationStageFactory {
  return {
    async open(frozen) {
      const url = resolveProjectUrl(frozen.request.target.projectId);
      if (!url) throw new PreparationError('PREPARATION_PROJECT_MISMATCH');
      let reservation: Awaited<ReturnType<CdpConnectionBroker['reservePreparation']>>;
      try {
        reservation = await broker.reservePreparation();
      } catch (error) {
        // Another owner still holds the Echoo Chrome (e.g. the previous Studio process for up to
        // its 30 s lease after a restart): wait in the queue rather than fail (live 2026-11-13).
        const message = error instanceof Error ? error.message : '';
        if (message === 'CHROME_OWNER_BUSY' || message === 'CHROME_OWNER_FENCED')
          throw new PreparationError('PREPARATION_BUSY');
        throw error;
      }
      if (!reservation) throw new PreparationError('PREPARATION_BUSY');
      try {
        const { AttachedChromeSession } = await import('./attached-chrome-session.js');
        const session = new AttachedChromeSession(url, debugPort);
        const port = session.preparationComposer(reservation.browser, frozen);
        return {
          chrome: reservation.ownership,
          ownedTabNonce: `tab_${randomUUID().replaceAll('-', '')}`,
          port,
          async release() {
            return (await reservation.releaseAcknowledged())
              ? { kind: 'released' as const, token: reservation.ownership, confirmedAt: now() }
              : { kind: 'unconfirmed' as const };
          },
        };
      } catch (error) {
        await reservation.releaseAcknowledged();
        throw error;
      }
    },
  };
}
