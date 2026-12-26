import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type {
  GoogleFlowSmokeConfiguration,
  GoogleFlowSmokeResult,
} from './google-flow-zero-cost-smoke';
import type { GoogleFlowLifecycleTransition } from './google-flow-reconciliation';

export const ZERO_COST_SMOKE_JOURNAL_DIRECTORY = path.join(
  'diagnostics',
  'm04-finalization-zero-cost-smoke',
);

type PreparedRecord = {
  schemaVersion: 3;
  requestId: string;
  configurationId: GoogleFlowSmokeConfiguration['id'];
  configurationDigest: string;
  createdAt: string;
};

type StartedRecord = PreparedRecord & {
  checkpoint: 'external_side_effect_started';
  providerCredits: 0;
  submitAriaDisabled: 'false';
};

function requestId(configuration: GoogleFlowSmokeConfiguration): string {
  return `m04_finalization_zero_cost:${configuration.id}`;
}

function configurationDigest(configuration: GoogleFlowSmokeConfiguration): string {
  const canonical = JSON.stringify({
    id: configuration.id,
    mode: configuration.mode,
    model: configuration.model,
    aspect: configuration.aspect,
    batch: configuration.batch,
    resolution: configuration.resolution ?? null,
    duration: configuration.duration ?? null,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function safeDirectoryName(configuration: GoogleFlowSmokeConfiguration): string {
  if (!/^[a-z0-9_]{1,80}$/u.test(configuration.id)) {
    throw new Error('ZERO_COST_SMOKE_CONFIGURATION_ID_INVALID');
  }
  return configuration.id;
}

/**
 * Append-only durable checkpoints for the diagnostic smoke.
 *
 * This is deliberately not product/domain state: Image mode remains outside the first live product
 * slice. Each logical configuration has a stable request identity and a directory of write-once
 * facts. Once `external_side_effect_started.json` exists the request is never replayable, including
 * after a crash between the Create click and its acknowledgement record.
 */
export class ZeroCostSmokeJournal {
  private readonly root: string;
  private readonly clock: { now(): Date };

  public constructor(stateRoot: string, options: { clock?: { now(): Date } } = {}) {
    this.root = path.join(path.resolve(stateRoot), ZERO_COST_SMOKE_JOURNAL_DIRECTORY);
    this.clock = options.clock ?? { now: () => new Date() };
  }

  public prepare(configuration: GoogleFlowSmokeConfiguration): void {
    const directory = this.directory(configuration);
    mkdirSync(directory, { recursive: true });
    const record: PreparedRecord = this.preparedRecord(configuration);
    const preparedPath = path.join(directory, 'prepared.json');
    if (existsSync(preparedPath)) {
      const existing = JSON.parse(readFileSync(preparedPath, 'utf8')) as PreparedRecord;
      if (
        existing.requestId !== record.requestId ||
        existing.configurationDigest !== record.configurationDigest
      ) {
        throw new Error('ZERO_COST_SMOKE_REQUEST_DIGEST_MISMATCH');
      }
    } else {
      this.writeOnce(preparedPath, record);
    }
    if (existsSync(path.join(directory, 'external_side_effect_started.json'))) {
      throw new Error('ZERO_COST_SMOKE_REQUEST_NOT_REPLAYABLE');
    }
  }

  public markExternalSideEffectStarted(configuration: GoogleFlowSmokeConfiguration): void {
    const directory = this.directory(configuration);
    const record: StartedRecord = {
      ...this.preparedRecord(configuration),
      checkpoint: 'external_side_effect_started',
      providerCredits: 0,
      submitAriaDisabled: 'false',
    };
    this.writeOnce(path.join(directory, 'external_side_effect_started.json'), record);
  }

  public recordClick(configuration: GoogleFlowSmokeConfiguration): void {
    this.writeOnce(path.join(this.directory(configuration), 'create_clicked.json'), {
      ...this.preparedRecord(configuration),
      createClicks: 1,
      clickedAt: this.clock.now().toISOString(),
    });
  }

  public recordLifecycle(
    configuration: GoogleFlowSmokeConfiguration,
    transition: GoogleFlowLifecycleTransition,
  ): void {
    this.writeOnce(path.join(this.directory(configuration), `lifecycle_${transition.state}.json`), {
      ...this.preparedRecord(configuration),
      ...transition,
      recordedAt: this.clock.now().toISOString(),
    });
  }

  public recordOutcome(
    configuration: GoogleFlowSmokeConfiguration,
    result: GoogleFlowSmokeResult,
  ): void {
    const directory = this.directory(configuration);
    const baseRefusalPath = path.join(directory, 'pre_side_effect_refusal.json');
    const filename = result.clicked
      ? 'provider_outcome.json'
      : existsSync(baseRefusalPath)
        ? `pre_side_effect_refusal_${randomUUID()}.json`
        : 'pre_side_effect_refusal.json';
    this.writeOnce(path.join(directory, filename), {
      ...this.preparedRecord(configuration),
      providerCredits: result.providerCredits,
      promptSlateEditor: result.promptSlateEditor,
      promptClearVerified: result.promptClearVerified,
      nativeClearControlObserved: result.nativeClearControlObserved,
      nativeClearClicks: result.nativeClearClicks,
      promptTypingVerified: result.promptTypingVerified,
      preSubmitPromptVerified: result.preSubmitPromptVerified,
      placeholderSupported: result.placeholderSupported,
      placeholderPresentBefore: result.placeholderPresentBefore,
      placeholderPresentAfterClear: result.placeholderPresentAfterClear,
      placeholderPresentAfterType: result.placeholderPresentAfterType,
      expectedCharacterCount: result.expectedCharacterCount,
      observedCharacterCount: result.observedCharacterCount,
      exactVisibleTextMatch: result.exactVisibleTextMatch,
      clicked: result.clicked,
      submitArrowForwardIconObserved: result.submitArrowForwardIconObserved,
      submitAriaDisabledBeforeClick: result.submitAriaDisabledBeforeClick,
      immediateAcknowledgement: result.immediateAcknowledgement,
      generationIdAppeared: result.generationIdAppeared,
      mediaIdAppeared: result.mediaIdAppeared,
      mediaTileAppeared: result.mediaTileAppeared,
      acceptanceOutcome: result.acceptanceOutcome,
      providerLifecycle: result.providerLifecycle,
      providerResultId: result.providerResultId,
      refusalReason: result.refusalReason ?? null,
      elapsedMilliseconds: result.elapsedMilliseconds,
      acknowledgementMilliseconds: result.acknowledgementMilliseconds,
      processingMilliseconds: result.processingMilliseconds,
      reloadCount: result.reloadCount,
      inventoryBeforeCount: result.inventoryBeforeCount,
      inventoryAfterCount: result.inventoryAfterCount,
      newResultCount: result.newResultCount,
      attributionAmbiguous: result.attributionAmbiguous,
      lifecycleTransitions: result.lifecycleTransitions,
      promptDisposition: result.promptDisposition,
      network: result.network,
      recordedAt: this.clock.now().toISOString(),
    });
  }

  private preparedRecord(configuration: GoogleFlowSmokeConfiguration): PreparedRecord {
    return {
      schemaVersion: 3,
      requestId: requestId(configuration),
      configurationId: configuration.id,
      configurationDigest: configurationDigest(configuration),
      createdAt: this.clock.now().toISOString(),
    };
  }

  private directory(configuration: GoogleFlowSmokeConfiguration): string {
    return path.join(this.root, safeDirectoryName(configuration));
  }

  private writeOnce(filePath: string, value: object): void {
    writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
  }
}
