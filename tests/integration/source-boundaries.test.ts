import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import {
  clientOnlyForbiddenRoots,
  extractSourceModuleReferences,
  findClientOnlyBoundaryViolations,
  findForbiddenImportViolations,
  forbiddenRuntimeImportReason,
  resolveModuleReference,
  isSceneTimeHelperImport,
} from '../helpers/source-imports';

const repositoryRoot = path.resolve(__dirname, '..', '..');

/**
 * M03B principle 5. The shape `Promise.race` invites is a timer winning while the real work
 * carries on unobserved, and abandoned work can still reach outside afterwards with nothing
 * watching — the exact failure a deadline exists to prevent. Declared once so the rule and its
 * negative control cannot drift apart.
 */
const abandoningRace = /\bPromise\s*\.\s*race\b/u;

/**
 * The single directory where a browser-automation library may be imported (M03D, D-076).
 *
 * Everywhere else in `apps/` and `packages/` the import is forbidden, and `tests/e2e` keeps its own
 * long-standing permission. Granting a named zone rather than relaxing the rule means a second
 * browser-driving path cannot appear quietly: it has to be added here, in this file, on purpose.
 */
const BROWSER_AUTOMATION_ZONE = 'apps/browser-worker/src/';

const WINDOWS_PROCESS_BOUNDARIES = new Set([
  'apps/control-plane/src/project-export.ts',
  'apps/control-plane/src/project-folder-picker.ts',
  // M07 2a: the one ffmpeg/ffprobe boundary (hidden, timed, fixed argument arrays, no shell).
  'packages/adapters/src/media-tooling.ts',
  // WS-SUP: the one AI supplier CLI boundary (hidden, timed, stdin prompt, fixed argument arrays).
  'packages/adapters/src/supplier-cli/process.ts',
  'packages/loopback-transport/src/bootstrap/index.ts',
  'packages/persistence/src/storage-migration.ts',
]);

/**
 * Detects a browser profile, stored session, or credential being read, written, or accepted.
 *
 * `localStorage` and `sessionStorage` joined the list at M04B. Once the zone attaches to a browser a
 * person is actually signed into, reading web storage stops being a pointless thing to do and starts
 * being a way to take the session out of the browser rather than working inside it (D-093).
 */
const credentialShaped =
  /storageState|userDataDir|launchPersistentContext|\bcookies?\b|['"`]?Authorization['"`]?\s*:|setExtraHTTPHeaders|addCookies|--user-data-dir|localStorage|sessionStorage/iu;

/**
 * Detects code that could reach a tab the zone did not open (M04B, D-093).
 *
 * `context.pages()` is the API that lists the operator's tabs, and `bringToFront` is how one that is
 * not ours gets used. The zone holds exactly one `Page` — the one it created — and never looks any
 * other up, so both of these are absent rather than merely unused. The operator may have their bank
 * open in the next tab; "we do not currently read it" is not the guarantee worth having.
 *
 * `browser.contexts()` is deliberately **not** here. It answers "which browsing context do I open a
 * tab in", which is a handle rather than a listing, and attaching to the operator's session is
 * impossible without it.
 */
const otherTabAccess = /\.\s*pages\s*\(|bringToFront|\.\s*targets\s*\(/u;

/**
 * Detects any attempt to look like something other than what this is (M04B, D-093).
 *
 * Patching `navigator.webdriver`, forging a user agent, injecting a script before page load, or
 * pulling in a stealth plugin are all ways of telling a provider that a person is doing something a
 * program is doing. This project does not do that, and the reason is not that it would be
 * ineffective: the whole premise of attaching to the operator's own signed-in Chrome is that the
 * automation is disclosed by construction. Faking the disclosure away would make every honest claim
 * in D-092 and D-093 worthless.
 */
const impersonationShaped =
  /navigator\s*\.\s*webdriver|addInitScript|userAgent|user-agent|stealth|puppeteer-extra/iu;

/** The armed-composer diagnostic may fill and clear, but can express no click or keyboard action. */
const composerArmForbiddenCapability =
  /\.\s*(?:click|press|type)\s*\(|\bkeyboard\b|keyboard(?:Down|Up|Press)/iu;

/** Live submission may use one ordinary click, but never bypass readiness or submit by keyboard. */
const liveSubmitBypass =
  /\.\s*click\s*\(\s*\{[^}]*force\s*:\s*true|\.\s*press\s*\(\s*['"]Enter['"]|keyboard\s*\.\s*press\s*\(\s*['"]Enter['"]/iu;

/** The M04M smoke never opens a media context surface or right-clicks anything. */
const smokeMediaContextInteraction =
  /(?:contextmenu|\.\s*click\s*\(\s*\{[^}]*button\s*:\s*['"]right['"]|\.\s*dblclick\s*\()/iu;

/**
 * Removes comments before a source scan. The files that explain why there is no `storageState` and
 * no persistent profile say those words, and a scan that flagged its own documentation would push
 * authors toward deleting the explanation rather than the capability.
 */
function stripComments(source: string): string {
  return source.replaceAll(/\/\*[\s\S]*?\*\//gu, '').replaceAll(/\/\/[^\n]*/gu, '');
}

/** PO-approved CDP metadata: one read-only headless check; never permit an override or another read. */
function hasBrowserImpersonation(relative: string, source: string): boolean {
  const code = stripComments(source);
  const metadata = "const version = await bounded(() => session.send('Browser.getVersion'));";
  const read = '/headless/iu.test(version.userAgent)';
  const checked =
    relative === 'apps/browser-worker/src/chrome-visibility.ts' && code.includes(metadata)
      ? code.replace(read, 'false')
      : code;
  return impersonationShaped.test(checked);
}

function allTypeScriptFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return allTypeScriptFiles(absolute);
    return entry.isFile() && /\.tsx?$/u.test(entry.name) ? [absolute] : [];
  });
}

function runtimeTypeScriptFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (/^(?:test|tests|__tests__)$/u.test(entry.name)) return [];
      return runtimeTypeScriptFiles(absolute);
    }
    if (
      !entry.isFile() ||
      !/\.tsx?$/u.test(entry.name) ||
      /\.(?:test|spec)\.tsx?$/u.test(entry.name) ||
      !absolute.replaceAll('\\', '/').includes('/src/')
    )
      return [];
    return [absolute];
  });
}

describe('runtime source safety and dependency boundaries', () => {
  it('keeps persistence independent of application, including type-only imports', () => {
    const violations = (source: string, file: string) =>
      extractSourceModuleReferences(source).filter((r) => {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), r.module));
        return target.startsWith('packages/application/');
      });
    for (const absolute of allTypeScriptFiles(
      path.join(repositoryRoot, 'packages/persistence/src'),
    )) {
      const file = path.relative(repositoryRoot, absolute).replaceAll('\\', '/');
      expect(violations(readFileSync(absolute, 'utf8'), file), file).toEqual([]);
    }
    const file = 'packages/persistence/src/index.ts';
    expect(
      violations("import type { Pins } from '../../application/src/service';", file),
    ).toHaveLength(1);
    expect(
      violations("export type { Pins } from '../../application/src/service';", file),
    ).toHaveLength(1);
    expect(
      violations(
        "import type { Pins } from '../../contracts/src/studio-segment-intelligence';",
        file,
      ),
    ).toEqual([]);
  });
  /**
   * PROVIDER-LIBRARY-RECON-01 narrowed D-178's "inert" rule to exactly one read path: System
   * Settings → `liveWorkerPolicyFor` in the composition root → the worker's read-only policy port →
   * a neutral session callback. Each layer is scanned for the names of the layer above it.
   */
  it('lets browser workers see system settings only through the read-only policy port, never in intent or digests', () => {
    // Browser workers know the port and nothing behind it: no table, no store read, no setting name.
    const settingsForbidden = /system_?settings|providerLibraryReconEnabled/iu;
    // The session knows a neutral callback and nothing about where its answer comes from.
    const policyForbidden = /LiveWorkerPolicyPort|providerLibraryScanEnabled/u;
    // What was approved never carries the setting, the port or the callback.
    const intentForbidden =
      /system_?settings|providerLibraryReconEnabled|LiveWorkerPolicyPort|providerLibraryScanEnabled|shouldScanProviderLibrary/iu;
    const browserWorkerSources = allTypeScriptFiles(
      path.join(repositoryRoot, 'apps', 'browser-worker'),
    );
    const liveContract = path.join(
      repositoryRoot,
      'packages',
      'contracts',
      'src',
      'live-execution.ts',
    );
    for (const file of [...browserWorkerSources, liveContract]) {
      expect(stripComments(readFileSync(file, 'utf8')), file).not.toMatch(settingsForbidden);
    }
    const source = (relative: string): string =>
      stripComments(readFileSync(path.join(repositoryRoot, relative), 'utf8'));
    for (const relative of [
      'apps/browser-worker/src/attached-chrome-session.ts',
      'apps/browser-worker/src/live-session.ts',
    ]) {
      expect(source(relative), relative).not.toMatch(policyForbidden);
    }
    expect(source('packages/contracts/src/live-execution.ts')).not.toMatch(intentForbidden);

    // Positive controls: the one permitted path exists at each layer, so no scan passes vacuously.
    expect(source('apps/control-plane/src/runtime.ts')).toMatch(
      /store\.getSystemSettings\(\)\.providerLibraryReconEnabled/u,
    );
    expect(source('apps/browser-worker/src/live-worker.ts')).toMatch(
      /this\.policy\?\.providerLibraryScanEnabled\(\)/u,
    );
    expect(source('apps/browser-worker/src/attached-chrome-session.ts')).toMatch(
      /input\.shouldScanProviderLibrary\?\.\(\)/u,
    );

    const liveSource = stripComments(readFileSync(liveContract, 'utf8'));
    const intentStart = liveSource.indexOf('export type GenerationIntent =');
    const intentEnd = liveSource.indexOf('export type GenerationIntentView', intentStart);
    const intentSerialization = liveSource.slice(intentStart, intentEnd);
    expect(intentStart).toBeGreaterThan(-1);
    expect(intentSerialization).toContain('canonicalGenerationIntent');
    expect(intentSerialization).not.toMatch(intentForbidden);

    const application = stripComments(
      readFileSync(path.join(repositoryRoot, 'packages/application/src/index.ts'), 'utf8'),
    );
    const approvalStart = application.indexOf('function approvalPresenceSubject(');
    const approvalEnd = application.indexOf('\nexport type CompiledScript', approvalStart);
    const approvalDigestInput = application.slice(approvalStart, approvalEnd);
    expect(approvalStart).toBeGreaterThan(-1);
    expect(approvalDigestInput).toContain('summaryGenerationIntentDigest');
    expect(approvalDigestInput).not.toMatch(intentForbidden);

    // Named negative controls keep each scan capable of catching the prohibited wiring.
    for (const mutation of [
      'if (providerLibraryReconEnabled) await providerAssetInventory();',
      "const row = db.prepare('SELECT * FROM system_settings').get();",
      'const scan = this.store.getSystemSettings().providerLibraryReconEnabled;',
      "import type { SystemSettingsRecord } from '../../../packages/contracts/src/index';",
    ]) {
      expect(mutation).toMatch(settingsForbidden);
    }
    for (const mutation of [
      'if (this.policy.providerLibraryScanEnabled()) await this.providerAssetInventory(page);',
      'private readonly policy: LiveWorkerPolicyPort;',
    ]) {
      expect(mutation).toMatch(policyForbidden);
    }
    for (const mutation of [
      'providerLibraryReconEnabled: boolean;',
      'providerLibraryScanEnabled: policy.providerLibraryScanEnabled(),',
      'shouldScanProviderLibrary: true,',
      'systemSettingsRevision: settings.revision,',
    ]) {
      expect(mutation).toMatch(intentForbidden);
    }
  });

  it('keeps the armed-composer module fill-only and proves the capability scan catches mutations', () => {
    const source = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/composer-evidence.ts'),
        'utf8',
      ),
    );
    expect(source).toMatch(/\.\s*fill\s*\(/u);
    expect(source).not.toMatch(composerArmForbiddenCapability);

    for (const mutation of [
      "await control.press('Enter')",
      "await control.type('diagnostic')",
      'await control.click()',
      "await page.keyboard.press('Enter')",
      'type GenericKeyboardPort = { keyboardDown(): void }',
    ]) {
      expect(mutation).toMatch(composerArmForbiddenCapability);
    }
  });

  /**
   * The named mutation check for the KI-122 read-only diagnostic.
   *
   * Two paid generations sit in `manual_review` with media the Product Owner paid for. The question
   * "would those outputs now be attributable?" has to be answerable **without** the answering code
   * being able to acquire them, spend anything, or move a job. So the diagnostic's own body is
   * scanned: it may read the grid and open a scoped menu, and it may not resolve the consequential
   * control, click a delivery variant, or touch the durable store at all.
   *
   * Every forbidden shape is asserted to be caught, so the scan cannot pass vacuously.
   */
  it('keeps the uncertain-result diagnostic incapable of a Create or a durable transition', () => {
    const source = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/attached-chrome-session.ts'),
        'utf8',
      ),
    );
    const start = source.indexOf('public async observeProviderResultAttributionReadOnly(');
    expect(start, 'the diagnostic must exist to be scanned').toBeGreaterThan(-1);
    const next = source.indexOf('\n  public ', start + 1);
    const body = source.slice(start, next === -1 ? source.length : next);

    const forbiddenInDiagnostic =
      /resolveSubmit|beforeConsequentialAction|onConsequentialActionStarting|acquireProviderOriginal|transitionWithLease|this\s*\.\s*store|completeExternalRequest|checkpointWithLease/u;
    expect(body).not.toMatch(forbiddenInDiagnostic);

    // It is allowed to observe, and asserting that keeps the scan from passing because the method
    // was accidentally emptied.
    expect(body).toMatch(/readResultInventory/u);
    expect(body).toMatch(/settleProjectContext/u);

    for (const mutation of [
      'const evidence = await input.resolveSubmit(probe);',
      'await input.beforeConsequentialAction(undefined);',
      'await this.acquireProviderOriginal(page, providerResultId);',
      'this.store.transitionWithLease(claim, "succeeded", correlationId);',
      'await input.onConsequentialActionStarting();',
    ]) {
      expect(mutation, mutation).toMatch(forbiddenInDiagnostic);
    }
  });

  /**
   * The named mutation check for the zero-cost rehearsal.
   *
   * The rehearsal drives everything a paid run drives and must stop one step short. If it could
   * resolve the consequential control, or reach `onConsequentialActionStarting`, or complete an
   * external request, it would not be a rehearsal — it would be the run, and the whole point of
   * finding defects for free would be gone.
   */
  it('keeps the pre-submit rehearsal incapable of resolving or clicking the consequential control', () => {
    const source = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/attached-chrome-session.ts'),
        'utf8',
      ),
    );
    const start = source.indexOf('public async rehearseReferencedGenerationReadOnly(');
    expect(start, 'the rehearsal must exist to be scanned').toBeGreaterThan(-1);
    const next = source.indexOf('\n  public ', start + 1);
    const body = source.slice(start, next === -1 ? source.length : next);

    const forbiddenInRehearsal =
      /resolveSubmit|resolveTarget|beforeConsequentialAction|onConsequentialActionStarting|completeExternalRequest|transitionWithLease|this\s*\.\s*store|currentSubmit|locatorFor/u;
    expect(body).not.toMatch(forbiddenInRehearsal);

    // It must still be a real rehearsal: settings, reference, quote, and the grid measurement.
    expect(body).toMatch(/configureSmokeSurface/u);
    expect(body).toMatch(/attachGenerationReferences/u);
    expect(body).toMatch(/parseGoogleFlowCreditQuote/u);
    expect(body).toMatch(/googleFlowInventoryReadIsValid/u);

    for (const mutation of [
      'const evidence = await input.resolveSubmit(probe);',
      'await input.onConsequentialActionStarting();',
      'this.store.transitionWithLease(claim, "succeeded", correlationId);',
      'const currentSubmit = finalProbe.locatorFor(evidence.elementKey);',
      'await input.beforeConsequentialAction(undefined);',
    ]) {
      expect(mutation, mutation).toMatch(forbiddenInRehearsal);
    }
  });

  it('keeps both KI-194 observation paths incapable of resolving or clicking Create', () => {
    const source = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/attached-chrome-session.ts'),
        'utf8',
      ),
    );
    const forbidden =
      /resolveSubmit|resolveTarget|beforeConsequentialAction|onConsequentialActionStarting|completeExternalRequest|transitionWithLease|currentSubmit|locatorFor/u;
    for (const method of [
      'public async observeReferenceSettlementReadOnly(',
      'public async observeIdleGridReadOnly(',
    ]) {
      const start = source.indexOf(method);
      expect(start, `${method} must exist to be scanned`).toBeGreaterThan(-1);
      const next = source.indexOf('\n  public ', start + 1);
      const body = source.slice(start, next === -1 ? source.length : next);
      expect(body).not.toMatch(forbidden);
      expect(body).toMatch(/readResultInventory/u);
    }
  });

  /**
   * REFERENCE-UPLOAD-EMPTY-LIBRARY-01. The reopen path once spent 95 seconds on three trigger clicks
   * that each waited Playwright's 30-second default and were then swallowed. Every click and wait in
   * it is bounded by a named constant, and no failure on it is hidden.
   */
  it('bounds every click and wait in the picker reopen, and hides no failure there', () => {
    const source = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/attached-chrome-session.ts'),
        'utf8',
      ),
    );
    const bodyOf = (signature: string): string => {
      const start = source.indexOf(signature);
      expect(start, `${signature} must exist to be scanned`).toBeGreaterThan(-1);
      return source.slice(start, source.indexOf('\n  private ', start + 1));
    };
    const reopen = bodyOf('private async reopenIngredientPickerAtTop(');
    const wait = bodyOf('private async waitForIngredientPickerState(');
    const swallowed = /\.catch\(\s*\(\)\s*=>/u;
    const unboundedClick =
      /\.click\((?!\{\s*timeout:\s*GOOGLE_FLOW_PICKER_TRIGGER_CLICK_TIMEOUT_MILLISECONDS\s*\})/u;
    const unboundedTimeout = /waitForTimeout\((?!GOOGLE_FLOW_PICKER_STATE_POLL_MILLISECONDS\))/u;

    expect(reopen).toMatch(/\.click\(/u);
    for (const body of [reopen, wait]) {
      expect(body).not.toMatch(swallowed);
      expect(body).not.toMatch(unboundedClick);
      expect(body).not.toMatch(unboundedTimeout);
    }
    expect(wait).toMatch(/GOOGLE_FLOW_PICKER_STATE_TIMEOUT_MILLISECONDS/u);

    // Named negative controls: each pattern catches the shape it exists to refuse.
    expect('await trigger.click().catch(() => undefined);').toMatch(swallowed);
    expect('await trigger.click();').toMatch(unboundedClick);
    expect('await trigger.click({ timeout: 30_000 });').toMatch(unboundedClick);
    expect('await page.waitForTimeout(1_500);').toMatch(unboundedTimeout);
    expect(
      'await trigger.click({ timeout: GOOGLE_FLOW_PICKER_TRIGGER_CLICK_TIMEOUT_MILLISECONDS });',
    ).not.toMatch(unboundedClick);
  });

  it('marks bytes supplied before waiting for the picker identity', () => {
    const source = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/attached-chrome-session.ts'),
        'utf8',
      ),
    );
    const uploadStart = source.indexOf('private async uploadReferenceFile(');
    const uploadEnd = source.indexOf('\n  private async ', uploadStart + 1);
    const upload = source.slice(uploadStart, uploadEnd);
    const setInputFiles = upload.indexOf('.setInputFiles(');
    const bytesSupplied = upload.indexOf('onBytesSupplied?.()');
    const pickerPoll = upload.indexOf('let lastStage: GoogleFlowReferenceAttachStage');
    expect(setInputFiles).toBeGreaterThan(-1);
    expect(bytesSupplied).toBeGreaterThan(setInputFiles);
    expect(pickerPoll).toBeGreaterThan(bytesSupplied);

    const attachStart = source.indexOf('private async attachGenerationReferences(');
    const attachEnd = source.indexOf('\n  private async ', attachStart + 1);
    const attach = source.slice(attachStart, attachEnd);
    expect(attach).toMatch(/'supplying_bytes'/u);
    expect(attach).toMatch(/'resolving_picker_identity'/u);
    expect(attach.indexOf('_bytes_supplied`')).toBeLessThan(
      attach.indexOf('_picker_identity_resolved`'),
    );
    expect(attach).not.toMatch(/_source_selected/u);
  });

  it('uses the reconciled monotonic inventory as the last DOM baseline before Create', () => {
    const source = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/attached-chrome-session.ts'),
        'utf8',
      ),
    );
    const start = source.indexOf('public async runGeneration(');
    const end = source.indexOf('\n  public async runZeroCostSmoke(', start);
    const run = source.slice(start, end);
    const evidence = run.indexOf("captureLabeledSmokeEvidence(page, 'compose_baseline_stable')");
    const cohort = run.indexOf('captureCohortBaseline(page)', evidence);
    const reconcile = run.indexOf('reconcileGoogleFlowPrecreateInventory(', cohort);
    const finalBaseline = run.indexOf('const finalBaselineMilliseconds', reconcile);
    const durableBoundary = run.indexOf('onConsequentialActionStarting()', finalBaseline);
    const createAttempt = run.indexOf('const createAttemptMilliseconds', durableBoundary);
    const click = run.indexOf('currentSubmit.click()', createAttempt);
    expect(evidence).toBeGreaterThan(-1);
    expect(cohort).toBeGreaterThan(evidence);
    expect(reconcile).toBeGreaterThan(cohort);
    expect(finalBaseline).toBeGreaterThan(reconcile);
    expect(durableBoundary).toBeGreaterThan(finalBaseline);
    expect(createAttempt).toBeGreaterThan(durableBoundary);
    expect(click).toBeGreaterThan(createAttempt);
    const criticalWindow = run.slice(finalBaseline, click);
    expect(criticalWindow).not.toMatch(/captureCohortBaseline|waitForTimeout|scroll|diagnostics/u);
  });

  it('forbids forced or keyboard submission in the attached live session', () => {
    const source = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/attached-chrome-session.ts'),
        'utf8',
      ),
    );
    expect(source).not.toMatch(liveSubmitBypass);
    for (const mutation of [
      'await submit.click({ force: true })',
      "await submit.press('Enter')",
      "await page.keyboard.press('Enter')",
    ]) {
      expect(mutation).toMatch(liveSubmitBypass);
    }
  });

  it('closes KI-116 only from the exact post-M04K attached-Chrome evidence', () => {
    const knownIssues = readFileSync(path.join(repositoryRoot, 'docs/KNOWN_ISSUES.md'), 'utf8');
    const row = knownIssues.split(/\r?\n/u).find((line) => line.startsWith('| KI-116 |'));
    expect(row).toBeDefined();
    expect(row).toContain('| KI-116 | Resolved |');
    expect(row).toMatch(/(?:Resolved|Closed)/u);
    expect(row).toContain('post-M04K attached-Chrome');
    expect(row).toContain('candidateCount: 1');
    expect(row).toContain('resolved: true');
    expect(row).toContain('agreesWithElements: true');
    expect(row).not.toContain('pending attached-Chrome live verification');
  });

  it('keeps Enter, forced clicks, right-click, and media context actions out of the M04M path', () => {
    const sources = [
      'apps/browser-worker/src/attached-chrome-session.ts',
      'apps/browser-worker/src/google-flow-zero-cost-smoke.ts',
    ].map((relative) =>
      stripComments(
        readFileSync(path.join(repositoryRoot, relative.replaceAll('/', path.sep)), 'utf8'),
      ),
    );
    for (const source of sources) {
      expect(source).not.toMatch(liveSubmitBypass);
      expect(source).not.toMatch(smokeMediaContextInteraction);
    }
    for (const mutation of [
      "await page.keyboard.press('Enter')",
      "await submit.click({ button: 'right' })",
      "await tile.dispatchEvent('contextmenu')",
      'await tile.dblclick()',
    ]) {
      expect(
        liveSubmitBypass.test(mutation) || smokeMediaContextInteraction.test(mutation),
        mutation,
      ).toBe(true);
    }
  });

  it('keeps native clear to one ordinary click with no keyboard or internal fallback', () => {
    const attached = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/attached-chrome-session.ts'),
        'utf8',
      ),
    );
    const diagnosticInput = attached.slice(
      attached.indexOf('export async function observeSlatePrompt'),
      attached.indexOf('export class AttachedChromeSession'),
    );
    const clearPath = diagnosticInput.slice(
      diagnosticInput.indexOf('export async function clearSlatePrompt'),
      diagnosticInput.indexOf('export async function typeSlatePromptOnce'),
    );
    expect(clearPath.match(/await clear\.click\(\)/gu)).toHaveLength(1);
    expect(clearPath).not.toMatch(
      /keyboard|Control\+A|Backspace|\.fill\s*\(|\.type\s*\(|__react(?:Fiber|Props)|\.insertData\s*\(|editor\.(?:apply|insertText)\s*\(/iu,
    );
    expect(diagnosticInput).toContain('page.keyboard.insertText(value)');
    expect(diagnosticInput.match(/page\.keyboard\.insertText\(value\)/gu)).toHaveLength(1);
    expect(diagnosticInput).not.toMatch(
      /\.fill\s*\(|\.type\s*\(|\.press\s*\(\s*['"]Enter['"]|__react(?:Fiber|Props)|\.insertData\s*\(|editor\.(?:apply|insertText)\s*\(/iu,
    );

    const orchestration = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/google-flow-zero-cost-smoke.ts'),
        'utf8',
      ),
    );
    expect(orchestration.match(/port\.clickCreate\(configuration\)/gu)).toHaveLength(1);
    expect(orchestration).not.toMatch(/press\s*\(\s*['"]Enter['"]|__react(?:Fiber|Props)/iu);
  });

  it('keeps reconciliation read-only and incapable of Create or provider-internal requests', () => {
    const reconciliation = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/google-flow-reconciliation.ts'),
        'utf8',
      ),
    );
    const attached = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/attached-chrome-session.ts'),
        'utf8',
      ),
    );
    const consequentialMutation = /\b(?:clickCreate|submit|press|fill|type)\s*\(|\.click\s*\(/u;
    expect(reconciliation).not.toMatch(consequentialMutation);
    expect(`${reconciliation}\nawait port.clickCreate();`).toMatch(consequentialMutation);
    expect(attached).not.toMatch(/context\.request|page\.request|request\.get\s*\(/u);
    expect('await context.request.get(url)').toMatch(
      /context\.request|page\.request|request\.get\s*\(/u,
    );
  });

  it('confines M04L promotion to the observed submit target', () => {
    const source = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/google-flow-submit-promotion.ts'),
        'utf8',
      ),
    );
    expect(source).toContain('targetKey: LIVE_TARGET_SUBMIT');
    expect(source).not.toMatch(/targetKey\s*:\s*(?!LIVE_TARGET_SUBMIT)[A-Za-z_$][\w$]*/u);
    expect('targetKey: LIVE_TARGET_SETTINGS').toMatch(
      /targetKey\s*:\s*(?!LIVE_TARGET_SUBMIT)[A-Za-z_$][\w$]*/u,
    );
  });

  it('keeps the real M04M driver behind its own exact default-off flag', () => {
    const sessionSource = stripComments(
      readFileSync(
        path.join(repositoryRoot, 'apps/browser-worker/src/attached-chrome-session.ts'),
        'utf8',
      ),
    );
    const liveSpec = stripComments(
      readFileSync(path.join(repositoryRoot, 'tests/e2e/live-google-flow.e2e.spec.ts'), 'utf8'),
    );
    expect(sessionSource).toContain("process.env[GOOGLE_FLOW_ZERO_COST_SMOKE_FLAG] !== '1'");
    expect(liveSpec).toContain("process.env[GOOGLE_FLOW_ZERO_COST_SMOKE_FLAG] === '1'");
    expect(liveSpec).toMatch(/test\.skip\(\s*!zeroCostSmokeEnabled/gu);
    expect(liveSpec.indexOf('promoteObservedGoogleFlowIconSubmit(store)')).toBeGreaterThan(
      liveSpec.indexOf("test.describe('live Google Flow M04M zero-cost smoke'"),
    );
  });
  const files = [
    ...runtimeTypeScriptFiles(path.join(repositoryRoot, 'apps')),
    ...runtimeTypeScriptFiles(path.join(repositoryRoot, 'packages')),
  ];

  it('scans every required runtime source root and representative entry point', () => {
    const relativeFiles = new Set(
      files.map((file) => path.relative(repositoryRoot, file).replaceAll('\\', '/')),
    );
    for (const required of [
      'apps/control-plane/src/runtime.ts',
      'apps/mcp-server/src/server.ts',
      'apps/worker/src/worker.ts',
      'packages/domain/src/index.ts',
      'packages/application/src/index.ts',
      'packages/persistence/src/index.ts',
      'packages/mcp-contracts/src/index.ts',
      'packages/loopback-transport/src/server/index.ts',
      'packages/loopback-transport/src/service-client/index.ts',
      'packages/loopback-transport/src/browser-client/index.ts',
      'apps/studio-web/src/App.tsx',
    ]) {
      expect(relativeFiles, `missing runtime source ${required}`).toContain(required);
    }
    expect(files.every((file) => file.startsWith(repositoryRoot))).toBe(true);
  });

  it('extracts every supported module-reference syntax', () => {
    const references = extractSourceModuleReferences(`
      import http from 'node:http';
      import 'node:https';
      const dynamicModule = import('node:net');
      const requiredModule = require('child_process');
      export { connect } from 'node:tls';
      export * from 'cross-spawn';
      import legacyHttp = require('node:http2');
    `);
    expect(references).toEqual([
      { module: 'node:http', syntax: 'static-import' },
      { module: 'node:https', syntax: 'static-import' },
      { module: 'node:net', syntax: 'dynamic-import' },
      { module: 'child_process', syntax: 'require' },
      { module: 'node:tls', syntax: 'export-from' },
      { module: 'cross-spawn', syntax: 'export-from' },
      { module: 'node:http2', syntax: 'import-equals' },
    ]);
  });

  it('detects forbidden imports in inline negative controls and permits STDIO MCP', () => {
    for (const [source, forbiddenModule] of [
      ["import http from 'node:http';", 'node:http'],
      ["import 'node:http';", 'node:http'],
      ["import spawn from 'cross-spawn';", 'cross-spawn'],
      ["require('child_process');", 'child_process'],
      [
        "import('@modelcontextprotocol/sdk/server/streamableHttp.js');",
        '@modelcontextprotocol/sdk/server/streamableHttp.js',
      ],
      [
        "import x from '@modelcontextprotocol/sdk/server/streamableHttp.js';",
        '@modelcontextprotocol/sdk/server/streamableHttp.js',
      ],
      ["export * from 'node:https';", 'node:https'],
    ] as const) {
      expect(findForbiddenImportViolations(source)).toEqual([
        expect.objectContaining({
          module: forbiddenModule,
          reason: expect.stringMatching(/forbidden/u),
        }),
      ]);
    }
    expect(
      findForbiddenImportViolations(`
        import path from 'node:path';
        import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
        export type { KocWorkflow } from '../../packages/contracts/src/index';
      `),
    ).toEqual([]);
  });

  it('contains no reachable network, child-process, provider, browser, or remote MCP transport', () => {
    const violations: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      const relative = path.relative(repositoryRoot, file);
      for (const violation of findForbiddenImportViolations(source)) {
        const normalized = relative.replaceAll('\\', '/');
        const approvedLocalHttp =
          violation.module === 'node:http' &&
          (normalized === 'packages/loopback-transport/src/server/index.ts' ||
            normalized === 'packages/loopback-transport/src/service-client/index.ts');
        if (approvedLocalHttp) continue;
        const approvedWindowsProcess =
          violation.reason.includes('child-process') && WINDOWS_PROCESS_BOUNDARIES.has(normalized);
        if (approvedWindowsProcess) continue;
        // M03D. Browser automation is permitted in one named zone and nowhere else. The exception
        // is written as a path prefix rather than a module test so that adding the same import in
        // any other file is still a violation.
        if (
          violation.reason.includes('browser automation') &&
          normalized.startsWith(BROWSER_AUTOMATION_ZONE)
        ) {
          continue;
        }
        violations.push(`${relative}: import ${violation.module}: ${violation.reason}`);
      }
      if (
        /\bfetch\s*\(|\bfetchImplementation\s*\(|\bXMLHttpRequest\b|\bWebSocket\s*\(/u.test(
          source,
        ) &&
        relative.replaceAll('\\', '/') !== 'packages/loopback-transport/src/browser-client/index.ts'
      )
        violations.push(`${relative}: network client usage`);
      if (
        /process\.env\.(?:.*(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|COOKIE|PROFILE|API_KEY).*)/iu.test(
          source,
        )
      )
        violations.push(`${relative}: sensitive environment access`);
      if (
        /(?:readFile|readFileSync|readdir|readdirSync|open|createReadStream)\s*\([^)]*(?:browser-profile|browser_profile|cookies?|credentials?)/iu.test(
          source,
        )
      )
        violations.push(`${relative}: sensitive filesystem access`);
    }
    expect(violations).toEqual([]);
  });

  it('confines Windows process execution to six argument-array boundaries without a shell', () => {
    const importers = files
      .filter((file) =>
        extractSourceModuleReferences(readFileSync(file, 'utf8')).some(
          (reference) => reference.module === 'node:child_process',
        ),
      )
      .map((file) => path.relative(repositoryRoot, file).replaceAll('\\', '/'));
    expect(new Set(importers)).toEqual(WINDOWS_PROCESS_BOUNDARIES);
    for (const relative of importers) {
      const source = stripComments(readFileSync(path.join(repositoryRoot, relative), 'utf8'));
      expect(source).not.toMatch(
        /import\s*\{[^}]*(?:\bexec\b|\bexecSync\b|\bspawnSync\b)[^}]*\}\s*from\s*['"]node:child_process['"]/u,
      );
      expect(source).not.toMatch(/shell\s*:\s*true/u);
      if (relative === 'apps/control-plane/src/project-export.ts') {
        expect(source).toMatch(/\bspawn\s*\(\s*['"]explorer\.exe['"]\s*,\s*\[\.\.\.arguments_\]/u);
      } else if (relative === 'packages/adapters/src/media-tooling.ts') {
        // Every media-tool spawn takes its options from one function: no shell, hidden window.
        expect(source).toMatch(/shell:\s*false,\s*windowsHide:\s*true/u);
        expect(source.match(/\bspawn\(/gu)?.length).toBe(2);
        expect(source).toMatch(/spawn\(e,\s*\[\.\.\.a\],\s*o\)/u);
      } else if (relative === 'packages/adapters/src/supplier-cli/process.ts') {
        // WS-SUP: one options function (no shell, hidden), the CLI spawn and the taskkill spawn.
        expect(source).toMatch(/shell:\s*false,\s*windowsHide:\s*true/u);
        expect(source.match(/\bspawn\(/gu)?.length).toBe(2);
        expect(source).toMatch(/spawn\(e,\s*\[\.\.\.a\],\s*o\)/u);
        expect(source).not.toMatch(/\bexecFile\b/u);
      } else if (relative === 'apps/control-plane/src/project-folder-picker.ts') {
        expect(source).toMatch(
          /\bspawn\s*\(\s*['"]powershell\.exe['"]\s*,\s*\[\.\.\.arguments_\]/u,
        );
      } else {
        expect(source).not.toMatch(/\bspawn\b/u);
        expect(source).toMatch(/\bexecFile(?:Sync)?\b/u);
      }
    }
    expect(WINDOWS_PROCESS_BOUNDARIES.has('packages/domain/src/index.ts')).toBe(false);
    const pickerScript = readFileSync(
      path.join(repositoryRoot, 'apps/control-plane/native/select-folder.ps1'),
      'utf8',
    );
    expect(pickerScript).toContain(
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    );
    expect(pickerScript).toContain('$owner.TopMost = $true');
    expect(pickerScript).toContain('$dialog.ShowDialog($owner)');
  });

  it('keeps the browser app on contracts/browser-client and keeps MCP client-only', () => {
    const violations: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      const relative = path.relative(repositoryRoot, file).replaceAll('\\', '/');
      const imported = extractSourceModuleReferences(source).map((reference) => reference.module);
      if (relative.startsWith('apps/studio-web/src/')) {
        const forbidden = imported.filter(
          (item) =>
            item.includes('/packages/') &&
            !/loopback-transport\/src\/(?:contracts|browser-client)/u.test(item) &&
            !isSceneTimeHelperImport(relative, source, item),
        );
        violations.push(...forbidden.map((item) => `${relative}: browser -> ${item}`));
      }
      if (relative.startsWith('packages/loopback-transport/src/server/')) {
        const forbidden = imported.filter((item) => /persistence|SqliteStore/iu.test(item));
        violations.push(...forbidden.map((item) => `${relative}: transport -> ${item}`));
      }
      if (relative.startsWith('apps/mcp-server/')) {
        violations.push(
          ...findClientOnlyBoundaryViolations(relative, source).map(
            (violation) => `${relative}: MCP client-only -> ${violation.module}`,
          ),
        );
      }
    }
    expect(violations).toEqual([]);
  });

  it('limits the Scene time-helper exception to the exact importer, module and named exports', () => {
    const file = 'apps/studio-web/src/scene-model.ts',
      module = '../../../packages/domain/src/editor.js';
    const good = `import { editorTime, convertEditorTicks, timelineExtent } from '${module}';`;
    expect(isSceneTimeHelperImport(file, good, module)).toBe(true);
    expect(
      isSceneTimeHelperImport(
        file,
        `import { nextTrackOrder, editorFrame, editorDuration, compositionItems } from '${module}';`,
        module,
      ),
    ).toBe(true);
    expect(
      isSceneTimeHelperImport(file, `import { editorTime as time } from '${module}';`, module),
    ).toBe(true);
    for (const source of [
      `import { validateTimelineDocument } from '${module}';`,
      `import * as editor from '${module}';`,
      `import editor from '${module}';`,
      `export { editorTime } from '${module}';`,
      `const editor = import('${module}');`,
      `import { editorTime } from '${module}'; export { timelineExtent } from '${module}';`,
      `import { editorTime } from '${module}'; import { validateTimelineDocument } from '${module}';`,
    ])
      expect(isSceneTimeHelperImport(file, source, module)).toBe(false);
    expect(isSceneTimeHelperImport('apps/studio-web/src/Other.ts', good, module)).toBe(false);
    expect(
      isSceneTimeHelperImport(
        file,
        good.replaceAll('/editor.js', '/editor-commands.js'),
        module.replace('/editor.js', '/editor-commands.js'),
      ),
    ).toBe(false);
  });

  /**
   * The two dependency-free contract modules exist so the Studio can reach the preflight registry,
   * the fingerprint, and the approval rules at run time without dragging Zod — and through the
   * transport barrel, `discoverySchema` and its service-token field — into the browser bundle. That
   * was previously only a comment. Any import at all in these files reintroduces the risk, so the
   * rule is zero imports rather than a list of allowed ones.
   */
  it('keeps the browser-reachable contract modules free of every import', () => {
    for (const relative of [
      'packages/contracts/src/preflight.ts',
      'packages/contracts/src/approvals.ts',
      'packages/contracts/src/revisions.ts',
      'packages/contracts/src/execution.ts',
      'packages/contracts/src/idempotency.ts',
      'packages/contracts/src/locators.ts',
    ]) {
      const source = readFileSync(path.join(repositoryRoot, relative), 'utf8');
      expect(extractSourceModuleReferences(source), `${relative} must import nothing`).toEqual([]);
      // The file must also actually exist and have content, so the assertion above cannot pass by
      // reading an empty or missing file.
      expect(source.length).toBeGreaterThan(500);
    }
  });

  it('detects an import added to those modules rather than passing vacuously', () => {
    // Negative control for the rule above: the same detector, run over each real module with one
    // import prepended, must report exactly that import.
    for (const relative of [
      'packages/contracts/src/preflight.ts',
      'packages/contracts/src/approvals.ts',
      'packages/contracts/src/revisions.ts',
      'packages/contracts/src/execution.ts',
      'packages/contracts/src/idempotency.ts',
      'packages/contracts/src/locators.ts',
    ]) {
      const source = readFileSync(path.join(repositoryRoot, relative), 'utf8');
      for (const added of [
        "import { z } from 'zod';",
        "import { discoverySchema } from '../../loopback-transport/src/contracts/index';",
        "export * from './index';",
      ]) {
        const references = extractSourceModuleReferences(`${added}\n${source}`);
        expect(references, `${relative} with ${added}`).not.toEqual([]);
        expect(references).toHaveLength(1);
      }
    }
  });

  /**
   * M03B principle 5. `Promise.race` is banned in runtime source because the shape it invites is a
   * timer winning a race while the real work carries on unobserved. Abandoned work can still reach
   * outside afterwards, and by then nothing is watching — which is precisely the failure a deadline
   * exists to prevent, reintroduced by the mechanism meant to enforce it.
   *
   * The deadline is enforced by a durable row and a control-plane sweep instead, so no runtime file
   * needs this at all.
   */
  it('contains no Promise.race in runtime source', () => {
    const offenders = files
      .filter((file) => abandoningRace.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(repositoryRoot, file).replaceAll('\\', '/'));
    expect(offenders).toEqual([]);
  });

  it('detects Promise.race rather than passing vacuously', () => {
    // Negative control for the rule above: the same detector, over sources that do contain it.
    for (const source of [
      'await Promise.race([work(), timer()]);',
      'const winner = Promise . race ([a, b]);',
    ]) {
      expect(abandoningRace.test(source), source).toBe(true);
    }
    expect(abandoningRace.test('await Promise.all([a, b]);')).toBe(false);
  });

  // ---------------------------------------------------------------- M03D browser worker

  /**
   * AC 7. Browser automation is confined to one named zone. The rule was not widened for M03D; a
   * zone was added, so this assertion is the thing that keeps the zone from spreading.
   */
  it('confines browser automation to the named zone and tests/e2e', () => {
    const offenders = files
      .filter((file) => {
        const relative = path.relative(repositoryRoot, file).replaceAll('\\', '/');
        if (relative.startsWith(BROWSER_AUTOMATION_ZONE)) return false;
        return extractSourceModuleReferences(readFileSync(file, 'utf8')).some(
          (reference) =>
            forbiddenRuntimeImportReason(reference.module)?.includes('browser automation') ?? false,
        );
      })
      .map((file) => path.relative(repositoryRoot, file).replaceAll('\\', '/'));
    expect(offenders).toEqual([]);
  });

  it('detects a Playwright import added outside the zone rather than passing vacuously', () => {
    // Negative control. The same detector the rule above uses, over sources that do import it.
    for (const specifier of ['playwright', '@playwright/test', 'playwright-core', 'puppeteer']) {
      expect(forbiddenRuntimeImportReason(specifier), specifier).toMatch(/browser automation/u);
    }
    // And a file inside `packages/` really is scanned, so the filter above is not skipping the
    // repository it is supposed to be guarding.
    expect(
      files.map((file) => path.relative(repositoryRoot, file).replaceAll('\\', '/')),
    ).toContain('packages/persistence/src/index.ts');
  });

  /**
   * The zone's width is an upper bound, not a description. Only the session bindings use the
   * library; the workers beside them depend on narrow ports, which is what keeps an agent from
   * being substitutable for the deterministic code later (D-057, D-074).
   *
   * **The list grew from one file to two at M04A, and that is the mechanism working rather than
   * failing.** D-076 says a second browser-driving path has to be added *deliberately, in the
   * config and in the boundary test, where a reviewer will see it* — so adding the Google Flow
   * session meant editing this assertion, on purpose, in a diff. A third would mean editing it
   * again. What is not permitted is the list growing by itself.
   *
   * The two are separate files rather than one parameterized session for the reason
   * `./live-session` gives: a fixture run and a paid run must not share a code path with the
   * difference expressed as a value on it.
   */
  it('uses the browser library only in the two adapters and the authorized CDP broker', () => {
    const inZone = files
      .map((file) => ({
        file,
        relative: path.relative(repositoryRoot, file).replaceAll('\\', '/'),
      }))
      .filter((entry) => entry.relative.startsWith(BROWSER_AUTOMATION_ZONE));
    expect(inZone.length, 'the zone must actually contain files').toBeGreaterThan(1);
    const importers = inZone
      .filter(({ file }) =>
        extractSourceModuleReferences(readFileSync(file, 'utf8')).some(
          (reference) =>
            forbiddenRuntimeImportReason(reference.module)?.includes('browser automation') ?? false,
        ),
      )
      .map((entry) => entry.relative);
    expect(importers.sort()).toEqual([
      'apps/browser-worker/src/attached-chrome-session.ts',
      'apps/browser-worker/src/cdp-broker.ts',
      'apps/browser-worker/src/playwright-session.ts',
    ]);
    // And the workers beside them do not: each depends on its port, so the zone is not a directory
    // of browser-driving code even though the rule permits the whole directory.
    for (const worker of [
      'apps/browser-worker/src/worker.ts',
      'apps/browser-worker/src/live-worker.ts',
    ]) {
      expect(importers, `${worker} must reach the browser only through its port`).not.toContain(
        worker,
      );
    }
  });

  it('keeps surface evidence outside persistence and execution-decision ports', () => {
    const evidenceFile = path.join(repositoryRoot, 'apps/browser-worker/src/surface-evidence.ts');
    const source = readFileSync(evidenceFile, 'utf8');
    const forbiddenReference = (candidate: string): boolean =>
      /(?:persistence|sqlite|recordLocator|recordBrowserDiagnostic|approval|preflight|audit)/iu.test(
        stripComments(candidate),
      );

    expect(
      extractSourceModuleReferences(source).filter((reference) =>
        forbiddenReference(reference.module),
      ),
    ).toEqual([]);
    expect(forbiddenReference(source)).toBe(false);
    // Negative control: the detector fires if the diagnostic module is given a durable-state port.
    expect(
      forbiddenReference(
        "import { SqliteStore } from '../../../packages/persistence/src/index';\nstore.recordBrowserDiagnostic();",
      ),
    ).toBe(true);
  });

  it('binds both browser sessions to the atomic evidence probe and rejects per-node round trips', () => {
    const sessionSources = [
      'apps/browser-worker/src/attached-chrome-session.ts',
      'apps/browser-worker/src/playwright-session.ts',
    ].map((relative) =>
      readFileSync(path.join(repositoryRoot, relative.replaceAll('/', path.sep)), 'utf8'),
    );
    for (const source of sessionSources) {
      expect(stripComments(source)).toMatch(/createAtomicSurfaceEvidenceProbe\s*\(/u);
      expect(stripComments(source)).not.toMatch(
        /nth\s*\([^)]*\)\s*\.\s*evaluate\s*\(\s*observeInteractiveElement/u,
      );
    }

    // Negative control: the detector fires on the exact old implementation shape, so the absence
    // above cannot pass because the expression overlooks a per-element browser round trip.
    expect(
      /nth\s*\([^)]*\)\s*\.\s*evaluate\s*\(\s*observeInteractiveElement/u.test(
        'interactive.nth(index).evaluate(observeInteractiveElement)',
      ),
    ).toBe(true);
  });

  /**
   * AC: the live path cannot start a browser (M04B, D-093).
   *
   * M04A's live session launched Chromium and asked the person to sign in inside it. Google refuses
   * that, which is why M04B replaced it — and the replacement is only meaningful if the launching
   * implementation is **gone** rather than sitting beside it one composition change from being
   * reachable. `chromium.launch` therefore appears in the offline fixture session and nowhere else.
   *
   * The fixture session keeps it deliberately: it drives a local page over loopback with two
   * independent egress blocks and no credential anywhere, which is a different activity that happens
   * to use the same API.
   */
  it('launches a browser only in the offline fixture session', () => {
    const launchers = files
      .map((file) => ({
        file,
        relative: path.relative(repositoryRoot, file).replaceAll('\\', '/'),
      }))
      .filter(({ file }) =>
        /chromium\s*\.\s*launch/u.test(stripComments(readFileSync(file, 'utf8'))),
      )
      .map((entry) => entry.relative);
    expect(launchers).toEqual(['apps/browser-worker/src/playwright-session.ts']);

    // And the live session really does attach instead, so the absence above is about how it works
    // rather than about a file that does nothing.
    const attached = readFileSync(
      path.join(repositoryRoot, 'apps/browser-worker/src/attached-chrome-session.ts'),
      'utf8',
    );
    expect(stripComments(attached)).not.toMatch(/connectOverCDP/u);
    const broker = readFileSync(
      path.join(repositoryRoot, 'apps/browser-worker/src/cdp-broker.ts'),
      'utf8',
    );
    expect(stripComments(broker)).toMatch(/chromium\.connectOverCDP/u);
    expect(stripComments(attached)).toMatch(/this\.options\.cdpBroker\.acquire/u);
  });

  it('detects a launch added to the live path rather than passing vacuously', () => {
    for (const source of [
      'const browser = await chromium.launch({ headless: false });',
      'await chromium . launch()',
    ]) {
      expect(/chromium\s*\.\s*launch/u.test(source), source).toBe(true);
    }
    expect(/chromium\s*\.\s*launch/u.test('await chromium.connectOverCDP(endpoint);')).toBe(false);
  });

  /**
   * AC 2, as a source property rather than only a behaviour.
   *
   * The E2E spec proves a real run left the operator's tabs alone. This proves the code has no way
   * to reach them at all, which is the stronger statement and the one that survives a refactor
   * nobody ran the browser tests against.
   */
  it('cannot reach a tab it did not open', () => {
    const offenders = files
      .map((file) => ({
        file,
        relative: path.relative(repositoryRoot, file).replaceAll('\\', '/'),
      }))
      .filter((entry) => entry.relative.startsWith(BROWSER_AUTOMATION_ZONE))
      .filter(({ file }) => otherTabAccess.test(stripComments(readFileSync(file, 'utf8'))))
      .map((entry) => entry.relative);
    expect(offenders).toEqual([]);
  });

  it('detects tab enumeration rather than passing vacuously', () => {
    for (const source of [
      'const tabs = context.pages();',
      'await context . pages ()[0].close();',
      'await page.bringToFront();',
      'const found = browser.targets();',
    ]) {
      expect(otherTabAccess.test(source), source).toBe(true);
    }
    // The handle the zone legitimately needs must not trip it, or the rule would forbid attaching
    // to the operator's session at all.
    expect(otherTabAccess.test('const context = browser.contexts()[0];')).toBe(false);
    expect(otherTabAccess.test('const page = await context.newPage();')).toBe(false);
  });

  /**
   * AC: nothing in the zone pretends to be something else (M04B, D-093).
   *
   * A stop condition rather than an obstacle: if any of this were needed to make something work, the
   * answer is to stop and report, not to add it. The whole safety story of attaching to the
   * operator's own signed-in browser rests on the automation being disclosed by construction.
   */
  it('impersonates nothing', () => {
    const offenders = files
      .map((file) => ({
        file,
        relative: path.relative(repositoryRoot, file).replaceAll('\\', '/'),
      }))
      .filter((entry) => entry.relative.startsWith(BROWSER_AUTOMATION_ZONE))
      .filter(({ file, relative }) => hasBrowserImpersonation(relative, readFileSync(file, 'utf8')))
      .map((entry) => entry.relative);
    expect(offenders).toEqual([]);
  });

  it('allows only the approved read-only CDP headless expression in its one file', () => {
    const file = 'apps/browser-worker/src/chrome-visibility.ts';
    const metadata = "const version = await bounded(() => session.send('Browser.getVersion'));";
    const read = '/headless/iu.test(version.userAgent)';
    const allowed = metadata + read;
    expect(hasBrowserImpersonation(file, allowed)).toBe(false);
    expect(hasBrowserImpersonation('apps/browser-worker/src/live-worker.ts', allowed)).toBe(true);
    expect(hasBrowserImpersonation(file, read)).toBe(true);
    expect(hasBrowserImpersonation(file, allowed + read)).toBe(true);
  });

  it('still rejects every user-agent override in the guard and in another file', () => {
    const guard = 'apps/browser-worker/src/chrome-visibility.ts';
    const allowed =
      "const version = await bounded(() => session.send('Browser.getVersion'));" +
      '/headless/iu.test(version.userAgent)';
    for (const override of [
      "await session.send('Emulation.setUserAgentOverride', { userAgent: 'forged' });",
      "await session.send('Network.setUserAgentOverride', { userAgent: 'forged' });",
      "await browser.newContext({ userAgent: 'forged' });",
      "version.userAgent = 'forged';",
      "await page.setUserAgent('forged');",
      "args: ['--user-agent=forged'];",
      'navigator.webdriver = false;',
      'await page.addInitScript(() => undefined);',
    ]) {
      for (const file of [guard, 'apps/browser-worker/src/live-worker.ts']) {
        expect(hasBrowserImpersonation(file, override), file + override).toBe(true);
      }
      expect(hasBrowserImpersonation(guard, allowed + override), override).toBe(true);
    }
  });

  it('detects impersonation rather than passing vacuously', () => {
    for (const source of [
      'await page.addInitScript(() => { delete navigator.webdriver; });',
      "await browser.newContext({ userAgent: 'Mozilla/5.0 ...' });",
      "args: ['--user-agent=Mozilla/5.0']",
      "import stealth from 'puppeteer-extra-plugin-stealth';",
    ]) {
      expect(impersonationShaped.test(source), source).toBe(true);
    }
    expect(impersonationShaped.test('await submit.click();')).toBe(false);
  });

  /**
   * AC 3. The control plane is the only process that opens SQLite. The browser worker is a worker
   * holding a store the control plane opened, exactly as the fake worker is.
   */
  it('keeps node:sqlite in the persistence package alone', () => {
    const openers = files
      .filter((file) =>
        extractSourceModuleReferences(readFileSync(file, 'utf8')).some((reference) =>
          /^(?:node:)?sqlite$/u.test(reference.module),
        ),
      )
      .map((file) => path.relative(repositoryRoot, file).replaceAll('\\', '/'));
    expect(openers).toEqual([
      'packages/persistence/src/editor-import.ts',
      'packages/persistence/src/index.ts',
      'packages/persistence/src/production-assembly.ts',
      'packages/persistence/src/sqlite-inspection.ts',
      'packages/persistence/src/storage-migration.ts',
      'packages/persistence/src/studio-editor.ts',
      'packages/persistence/src/studio-render.ts',
    ]);
  });

  it('detects a second SQLite opener rather than passing vacuously', () => {
    // Negative control: the same detector over sources that do open a database.
    for (const source of [
      "import { DatabaseSync } from 'node:sqlite';",
      "const { DatabaseSync } = require('sqlite');",
    ]) {
      expect(
        extractSourceModuleReferences(source).some((reference) =>
          /^(?:node:)?sqlite$/u.test(reference.module),
        ),
        source,
      ).toBe(true);
    }
    expect(
      extractSourceModuleReferences("import path from 'node:path';").some((reference) =>
        /^(?:node:)?sqlite$/u.test(reference.module),
      ),
    ).toBe(false);
  });

  /**
   * AC 8. No credential, cookie, stored session, or browser profile anywhere in the new code. The
   * check is on the source rather than on behaviour, because the guarantee wanted here is that the
   * capability is absent, not that the current code path happens not to use it.
   */
  it('keeps credentials, cookies, and browser profiles out of the browser worker', () => {
    const zoneFiles = files
      .map((file) => ({
        file,
        relative: path.relative(repositoryRoot, file).replaceAll('\\', '/'),
      }))
      .filter((entry) => entry.relative.startsWith(BROWSER_AUTOMATION_ZONE));
    expect(zoneFiles.length).toBeGreaterThan(0);
    const offenders = zoneFiles
      .filter(({ file }) => credentialShaped.test(stripComments(readFileSync(file, 'utf8'))))
      .map((entry) => entry.relative);
    expect(offenders).toEqual([]);
  });

  it('detects credential-shaped code rather than passing vacuously', () => {
    // Negative control: every form the rule above is meant to catch.
    for (const source of [
      "await browser.newContext({ storageState: 'auth.json' });",
      'await chromium.launchPersistentContext(userDataDir, {});',
      "await context.addCookies([{ name: 'session', value: 'x' }]);",
      "await page.setExtraHTTPHeaders({ Authorization: 'Bearer x' });",
      "args: ['--user-data-dir=/home/user/.config/chrome']",
      // M04B. Taking the session out of a browser the person is signed into.
      "await page.evaluate(() => localStorage.getItem('token'));",
      "await page.evaluate(() => sessionStorage.getItem('token'));",
    ]) {
      expect(credentialShaped.test(source), source).toBe(true);
    }
    expect(credentialShaped.test('const page = await context.newPage();')).toBe(false);
  });

  /**
   * AC 10. No model is consulted about what to do. The zone removes only the browser-automation
   * entries from the forbidden list, so every provider SDK is still refused there — this asserts
   * that directly rather than trusting the filter to have been written correctly.
   */
  it('reaches no model from the browser worker', () => {
    const zoneFiles = files.filter((file) =>
      path.relative(repositoryRoot, file).replaceAll('\\', '/').startsWith(BROWSER_AUTOMATION_ZONE),
    );
    const offenders = zoneFiles.flatMap((file) =>
      extractSourceModuleReferences(readFileSync(file, 'utf8'))
        .filter((reference) =>
          (forbiddenRuntimeImportReason(reference.module) ?? '').includes('live provider SDK'),
        )
        .map((reference) => reference.module),
    );
    expect(offenders).toEqual([]);
    for (const specifier of [
      'openai',
      '@anthropic-ai/sdk',
      'googleapis',
      '@google/generative-ai',
    ]) {
      expect(forbiddenRuntimeImportReason(specifier), specifier).toMatch(/live provider SDK/u);
    }
  });

  it('permits Playwright only in E2E tests', () => {
    const ordinaryTests = [
      ...allTypeScriptFiles(path.join(repositoryRoot, 'tests', 'unit')),
      ...allTypeScriptFiles(path.join(repositoryRoot, 'tests', 'integration')),
    ];
    expect(
      ordinaryTests.flatMap((file) =>
        extractSourceModuleReferences(readFileSync(file, 'utf8')).filter((reference) =>
          /playwright|puppeteer|selenium|webdriver/iu.test(reference.module),
        ),
      ),
    ).toEqual([]);
    const e2e = readFileSync(path.join(repositoryRoot, 'tests/e2e/studio.e2e.spec.ts'), 'utf8');
    expect(extractSourceModuleReferences(e2e)).toContainEqual({
      module: '@playwright/test',
      syntax: 'static-import',
    });
  });

  it('keeps domain, application, MCP handlers, and ordinary packages in the allowed direction', () => {
    const violations: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      const relative = path.relative(repositoryRoot, file).replaceAll('\\', '/');
      const imported = extractSourceModuleReferences(source).map((reference) => reference.module);
      if (relative.startsWith('packages/domain/')) {
        const forbidden = imported.filter((item) =>
          /(?:apps|persistence|mcp-contracts|asset-store)|^@modelcontextprotocol\/sdk\/|^(?:node:)?(?:fs(?:\/promises)?|sqlite|http|https|net|tls|child_process)$/u.test(
            item,
          ),
        );
        violations.push(...forbidden.map((item) => `${relative}: domain -> ${item}`));
      }
      if (relative.startsWith('packages/application/')) {
        const forbidden = imported.filter((item) =>
          /packages\/persistence|persistence\/src/u.test(item),
        );
        violations.push(...forbidden.map((item) => `${relative}: application -> ${item}`));
      }
      if (relative === 'apps/mcp-server/src/server.ts') {
        const forbidden = imported.filter((item) =>
          /packages\/(?:persistence|asset-store|adapters)|apps\/worker/u.test(item),
        );
        violations.push(...forbidden.map((item) => `${relative}: MCP handler -> ${item}`));
      }
      if (relative.startsWith('packages/')) {
        const forbidden = imported.filter((item) => /(?:^|\/)apps\//u.test(item));
        violations.push(...forbidden.map((item) => `${relative}: package -> ${item}`));
      }
    }
    expect(violations).toEqual([]);
  });

  // Type-aware linting is expensive to initialize, so one instance is shared by both probe tests
  // and each is given a budget well above the default.
  let sharedEslint: ESLint | undefined;
  const lintProbe = async (
    file: string,
    source: string,
  ): Promise<ESLint.LintResult | undefined> => {
    sharedEslint ??= new ESLint({ cwd: repositoryRoot });
    const [result] = await sharedEslint.lintText(source, {
      filePath: path.join(repositoryRoot, file),
    });
    return result;
  };
  const ESLINT_PROBE_TIMEOUT = 120_000;

  it(
    'proves ESLint import restrictions fire for representative project-owned paths',
    async () => {
      const probes = [
        ['packages/domain/src/index.ts', "import fs from 'node:fs';", 'node:fs'],
        [
          'packages/domain/src/index.ts',
          "import '@modelcontextprotocol/sdk/server/stdio.js';",
          '@modelcontextprotocol/sdk/server/stdio.js',
        ],
        [
          'packages/application/src/index.ts',
          "import '../../persistence/src/index';",
          '../../persistence/src/index',
        ],
        [
          'apps/mcp-server/src/server.ts',
          "import '../../../packages/persistence/src/index';",
          '../../../packages/persistence/src/index',
        ],
        [
          'packages/contracts/src/index.ts',
          "import '../../../apps/control-plane/src/runtime';",
          '../../../apps/control-plane/src/runtime',
        ],
      ] as const;
      for (const [file, source, forbiddenModule] of probes) {
        const result = await lintProbe(file, source);
        expect(
          result?.messages.some(
            (message) =>
              message.ruleId === 'no-restricted-imports' &&
              message.message.includes(forbiddenModule),
          ),
          `ESLint did not restrict ${forbiddenModule} for ${file}`,
        ).toBe(true);
      }
    },
    ESLINT_PROBE_TIMEOUT,
  );

  it('rejects a runtime import into the MCP client by resolved path, not by exported symbol name', () => {
    const file = 'apps/mcp-server/src/main.ts';
    expect(clientOnlyForbiddenRoots).toContain('apps/control-plane');
    expect(resolveModuleReference(file, '../../control-plane/src/runtime')).toBe(
      'apps/control-plane/src/runtime',
    );

    const violations = [
      "import { createRuntime } from '../../control-plane/src/runtime';",
      "import { SqliteStore } from '../../../packages/persistence/src/index';",
      "import { FakeWorker } from '../../worker/src/worker';",
      "import { ManagedAssetStore } from '../../../packages/asset-store/src/index';",
      "import { DeterministicFakeAdapter } from '../../../packages/adapters/src/index';",
      "export { createRuntime } from '../../control-plane/src/runtime';",
      "const runtime = require('../../control-plane/src/runtime');",
      "const runtime = await import('../../control-plane/src/runtime');",
      "import runtime = require('../../control-plane/src/runtime');",
    ];
    for (const source of violations) {
      const found = findClientOnlyBoundaryViolations(file, source);
      expect(found, `client-only boundary did not reject: ${source}`).toHaveLength(1);
      expect(found[0]?.reason).toMatch(/client-only boundary violated/u);
    }

    // The exact violation the previous name-based detector could not catch: `createRuntime` is a
    // named export, so the module specifier never contained the word it was matching on.
    const missedByLegacyDetector =
      "import { createRuntime } from '../../control-plane/src/runtime';";
    expect(
      extractSourceModuleReferences(missedByLegacyDetector).some((reference) =>
        /createRuntime|persistence|worker/iu.test(reference.module),
      ),
      'the legacy name-based detector is expected to miss this violation',
    ).toBe(false);
    expect(findClientOnlyBoundaryViolations(file, missedByLegacyDetector)).toHaveLength(1);

    for (const allowed of [
      "import path from 'node:path';",
      "import { connectStdio, createMcpServer } from './server';",
      "import { LoopbackServiceClient } from '../../../packages/loopback-transport/src/service-client/index';",
      "import type { ControlPlaneServices } from '../../../packages/application/src/index';",
    ]) {
      expect(
        findClientOnlyBoundaryViolations(file, allowed),
        `wrongly rejected: ${allowed}`,
      ).toEqual([]);
    }
  });

  it(
    'proves the M02a ESLint zones fire for the MCP client, browser app, browser client, and ordinary tests',
    async () => {
      const probes = [
        [
          'apps/mcp-server/src/main.ts',
          "import '../../control-plane/src/runtime';",
          '../../control-plane/src/runtime',
        ],
        [
          'apps/studio-web/src/App.tsx',
          "import '../../../packages/loopback-transport/src/service-client/index';",
          '../../../packages/loopback-transport/src/service-client/index',
        ],
        [
          'apps/studio-web/src/App.tsx',
          "import '../../../packages/persistence/src/index';",
          '../../../packages/persistence/src/index',
        ],
        [
          'packages/loopback-transport/src/browser-client/index.ts',
          "import 'node:http';",
          'node:http',
        ],
        ['tests/integration/ui-queries.test.ts', "import '@playwright/test';", '@playwright/test'],
        ['tests/unit/migrations.test.ts', "import '@playwright/test';", '@playwright/test'],
      ] as const;
      for (const [file, source, forbiddenModule] of probes) {
        const result = await lintProbe(file, source);
        expect(
          result?.messages.some(
            (message) =>
              message.ruleId === 'no-restricted-imports' &&
              message.message.includes(forbiddenModule),
          ),
          `ESLint did not restrict ${forbiddenModule} for ${file}`,
        ).toBe(true);
      }
    },
    ESLINT_PROBE_TIMEOUT,
  );
});
