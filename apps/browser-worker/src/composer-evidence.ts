import type {
  SurfaceEvidenceContext,
  SurfaceEvidenceProbe,
  SurfaceEvidenceRecorder,
} from './surface-evidence';

/** Fixed inert text used only to reveal controls that hydrate after the composer becomes non-empty. */
export const COMPOSER_DIAGNOSTIC_TEXT = '[Echoo diagnostic only; do not submit]';

export type ComposerArmControl = {
  fill(value: string): Promise<void>;
};

export type ComposerArmPort = {
  locatePrompt(): Promise<ComposerArmControl | undefined>;
  probe: SurfaceEvidenceProbe;
};

export type ComposerArmResult =
  | { outcome: 'disabled' }
  | {
      outcome: 'captured';
      filePaths?: { before?: string; after?: string };
    }
  | { outcome: 'skipped'; reason: 'prompt_not_found' | 'interaction_failed'; filePath?: string };

/**
 * Observes the non-empty composer without exposing click or keyboard capabilities.
 *
 * The diagnostic text is fixed in this module, and clearing is attempted after every fill attempt
 * so a partial or failed observation cannot leave Echoo's text in the operator's composer.
 */
export async function captureArmedComposerEvidence(input: {
  enabled: boolean;
  context: Omit<SurfaceEvidenceContext, 'surface'>;
  recorder: SurfaceEvidenceRecorder;
  port: ComposerArmPort;
}): Promise<ComposerArmResult> {
  if (!input.enabled) return { outcome: 'disabled' };
  const skipContext: SurfaceEvidenceContext = { ...input.context, surface: 'compose_armed' };
  const skip = async (
    reason: 'prompt_not_found' | 'interaction_failed',
  ): Promise<ComposerArmResult> => {
    const filePath = await input.recorder.recordComposerArmSkip(
      skipContext,
      input.port.probe.pageUrl(),
      reason,
    );
    return { outcome: 'skipped', reason, ...(filePath ? { filePath } : {}) };
  };

  let control: ComposerArmControl | undefined;
  try {
    control = await input.port.locatePrompt();
  } catch {
    return await skip('interaction_failed');
  }
  if (!control) return skip('prompt_not_found');

  let fillAttempted = false;
  try {
    const beforePath = await input.recorder.record(
      { ...input.context, surface: 'compose_armed_before' },
      input.port.probe,
    );
    fillAttempted = true;
    await control.fill(COMPOSER_DIAGNOSTIC_TEXT);
    const afterPath = await input.recorder.record(
      { ...input.context, surface: 'compose_armed_after' },
      input.port.probe,
    );
    const filePaths = {
      ...(beforePath ? { before: beforePath } : {}),
      ...(afterPath ? { after: afterPath } : {}),
    };
    return {
      outcome: 'captured',
      ...(Object.keys(filePaths).length > 0 ? { filePaths } : {}),
    };
  } catch {
    return await skip('interaction_failed');
  } finally {
    if (fillAttempted) await control.fill('').catch(() => undefined);
  }
}
