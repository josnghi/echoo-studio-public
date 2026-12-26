import {
  ADAPTER_DEFINITE_FAILURE,
  ADAPTER_DEFINITE_SUCCESS,
  ADAPTER_UNCERTAIN,
} from '../../contracts/src/index';
import type { AdapterOutcome, FakeScenario, KocWorkflow } from '../../contracts/src/index';

export type FakeExecutionContext = {
  inputHash: string;
  attemptNumber: number;
  scenario: FakeScenario;
  workflow: KocWorkflow;
};

/**
 * Every result carries `outcome`: what the adapter **observed**, in the typed vocabulary (KI-108).
 *
 * It is a required field on every variant rather than something the worker derives from `kind`,
 * because the adapter is the only layer that knows whether an external effect had already started
 * when it stopped. A worker inferring that from a label would be guessing, and the guess that costs
 * money is the one that reads `failure` and writes `failed`.
 *
 * `timeout` here is a `definite_failure` and that is not a contradiction: this is a deterministic
 * fake whose "timeout" is injected before any effect exists, so the adapter genuinely observed a
 * definite negative. A **transport** timeout against a real provider is the opposite case, and the
 * vocabulary is exactly what makes the two distinguishable instead of both being called `failed`.
 */
export type FakeExecutionResult =
  | { kind: 'success'; outcome: AdapterOutcome; callbacks: unknown[] }
  | { kind: 'retryable_failure'; outcome: AdapterOutcome; code: string }
  | { kind: 'non_retryable_failure'; outcome: AdapterOutcome; code: string }
  | { kind: 'timeout'; outcome: AdapterOutcome; code: string }
  | { kind: 'uncertain'; outcome: AdapterOutcome };

export class FakeWorkerCrash extends Error {
  public constructor() {
    super('Deterministic fake worker crash');
    this.name = 'FakeWorkerCrash';
  }
}

export class FakeCancelled extends Error {
  public constructor() {
    super('Fake work cancelled cooperatively');
    this.name = 'FakeCancelled';
  }
}

export type FakeAdapterOptions = {
  stepDelayMilliseconds?: number;
  /** Test-only progress barrier. Production composition leaves this unset. */
  afterProgressForTesting?: (progress: number) => void | Promise<void>;
};

export class DeterministicFakeAdapter {
  private readonly stepDelayMilliseconds: number;
  private readonly afterProgressForTesting:
    ((progress: number) => void | Promise<void>) | undefined;

  public constructor(options: FakeAdapterOptions = {}) {
    this.stepDelayMilliseconds = options.stepDelayMilliseconds ?? 5;
    this.afterProgressForTesting = options.afterProgressForTesting;
  }

  public capabilities(): Record<string, unknown> {
    return {
      adapter: 'echoo.fake.v1',
      executionMode: 'fake',
      targetFamilies: ['short_vertical'],
      platforms: ['TikTok'],
      aspectRatios: ['9:16'],
      languages: ['vi'],
      maximumSceneDurationSeconds: 10,
      networkAccess: false,
      billable: false,
    };
  }

  public async execute(
    context: FakeExecutionContext,
    onProgress: (progress: number) => void,
    isCancelled: () => boolean,
  ): Promise<FakeExecutionResult> {
    // A crash before anything observable has happened. This scenario exists to model the *safe*
    // recovery case — the worker died having reached no further than `before_external` — and every
    // test that uses it asserts safe-recovery lineage. It therefore has to crash before the first
    // `progress` checkpoint: once a progress checkpoint exists, the checkpoint no longer proves
    // where the worker got to, and the unified safety classification correctly refuses to requeue
    // it (D-069). Crashing here keeps the fixture honest about what it is named for.
    if (context.scenario === 'crash_interruption') throw new FakeWorkerCrash();
    for (const progress of [10, 35, 65, 90]) {
      if (isCancelled()) throw new FakeCancelled();
      await new Promise<void>((resolve) => setTimeout(resolve, this.stepDelayMilliseconds));
      if (isCancelled()) throw new FakeCancelled();
      onProgress(progress);
      await this.afterProgressForTesting?.(progress);
    }
    switch (context.scenario) {
      case 'retryable_failure':
        if (context.attemptNumber === 1)
          return {
            kind: 'retryable_failure',
            outcome: ADAPTER_DEFINITE_FAILURE,
            code: 'FAKE_RETRYABLE',
          };
        break;
      case 'non_retryable_failure':
        return {
          kind: 'non_retryable_failure',
          outcome: ADAPTER_DEFINITE_FAILURE,
          code: 'FAKE_NON_RETRYABLE',
        };
      case 'timeout':
        return { kind: 'timeout', outcome: ADAPTER_DEFINITE_FAILURE, code: 'FAKE_TIMEOUT' };
      case 'uncertain_side_effect':
        return { kind: 'uncertain', outcome: ADAPTER_UNCERTAIN };
      case 'validation_failure':
        return {
          kind: 'non_retryable_failure',
          outcome: ADAPTER_DEFINITE_FAILURE,
          code: 'FAKE_VALIDATION_SHOULD_NOT_ENQUEUE',
        };
      case 'success':
      case 'duplicate_callback':
        break;
    }
    const artifact = {
      contractVersion: 1,
      kind: 'echoo.synthetic.fake.result',
      inputHash: context.inputHash,
      target: {
        family: context.workflow.targetFamily,
        platform: context.workflow.platform,
        aspectRatio: context.workflow.aspectRatio,
        language: context.workflow.language,
      },
      orderedScenes: [...context.workflow.scenes]
        .sort((left, right) => left.order - right.order)
        .map((scene) => ({
          id: scene.id,
          order: scene.order,
          durationSeconds: scene.durationSeconds,
        })),
    };
    return {
      kind: 'success',
      outcome: ADAPTER_DEFINITE_SUCCESS,
      callbacks: context.scenario === 'duplicate_callback' ? [artifact, artifact] : [artifact],
    };
  }
}
