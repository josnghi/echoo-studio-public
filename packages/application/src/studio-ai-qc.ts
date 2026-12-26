import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  AI_QC_JSON_SCHEMA,
  AI_QC_TIMEOUT_MS,
  aiQcKeySchema,
  aiQcRequestSchema,
  type AiQcDecision,
  type AiQcFrame,
  type AiQcJob,
  type AiQcKey,
  type AiQcSourceKey,
  type AiQcTakeFacts,
  type AiQcTemporalWindow,
  type AiQcView,
} from '../../contracts/src/studio-ai-qc';
import type { PromptAssistSettings } from '../../contracts/src/studio-prompt-assist';
import type { SupplierCliPort, SupplierCliResult } from '../../contracts/src/supplier-cli';
import { aiQcPrompt, parseAiQcResult } from '../../domain/src/studio-ai-qc';

export interface AiQcStorage {
  admit(job: AiQcJob): string;
  complete(job: AiQcJob): void;
  get(id: string): AiQcJob | null;
  history(key: AiQcKey): AiQcJob[];
  frame(id: string, file: string): Promise<Uint8Array | null>;
}
export interface AiQcDecisionPort {
  decide(input: Omit<AiQcDecision, 'id'>): AiQcDecision;
  latest(takeDigest: string): AiQcDecision | null;
}
export type AiQcSource = {
  digest: string;
  facts: AiQcTakeFacts;
  absoluteMediaPath: string;
  release(): Promise<void>;
};
export type AiQcPrepared = { frames: AiQcFrame[]; files: string[]; missingFiles: string[] };
export type AiQcRunMetrics = {
  model?: string;
  stagingMs: number;
  startupMs: number | null;
  processingMs: number | null;
  stagingStartedAt?: string;
  stagingFinishedAt?: string;
  agyStartedAt?: string;
  firstEventAt?: string;
  resultAt?: string;
};

export class AiQcOutputError extends Error {
  public constructor(public readonly parseError: string) {
    super(parseError);
  }
}

export async function runAiQcSupplier(args: {
  port: SupplierCliPort;
  id: string;
  frames: AiQcFrame[];
  files: string[];
  facts: Pick<AiQcTakeFacts, 'maxPromptChars' | 'savedPrompt'>;
  preset: AiQcJob['input']['preset'];
  fullSkills: boolean;
  windows?: readonly AiQcTemporalWindow[];
  remainingMs: () => number;
  signal: AbortSignal;
  capture(result: SupplierCliResult): void;
}) {
  const { port, id, frames, files, facts, preset, fullSkills, signal } = args;
  const ready = await port.check();
  signal.throwIfAborted();
  if (ready.state !== 'ready') throw new Error('AI_QC_AGY_' + ready.state);
  const result = await port.run(
    {
      requestId: id,
      prompt: aiQcPrompt(frames, facts, fullSkills, args.windows),
      context: {
        files,
        documents: [
          {
            name: 'shot.json',
            text: JSON.stringify({
              ...facts,
              preset,
              lastFrameSeconds: frames.at(-1)?.seconds,
              frames: frames.map(({ file, timecode }) => ({ file, timecode })),
              ...(args.windows ? { windows: args.windows } : {}),
            }),
          },
        ],
      },
      responseFormat: 'json',
      jsonTextMode: 'fenced',
      jsonSchema: AI_QC_JSON_SCHEMA,
      timeoutMs: args.remainingMs(),
    },
    { signal },
  );
  args.capture(result);
  signal.throwIfAborted();
  if (result.status !== 'completed' || result.error !== null)
    throw new Error(result.error ?? result.status);
  try {
    return parseAiQcResult(
      result.json === undefined ? (result.text ?? '') : JSON.stringify(result.json),
      frames,
      facts,
    );
  } catch (error) {
    const reason =
      error instanceof z.ZodError
        ? 'AI_QC_SCHEMA_INVALID at ' + (error.issues[0]?.path.join('.') || 'result')
        : error instanceof SyntaxError
          ? 'AI_QC_JSON_INVALID'
          : error instanceof Error
            ? error.message
            : 'AI_QC_PARSE_FAILED';
    throw new AiQcOutputError(reason);
  }
}

/** Studio-only advisory jobs. The operator's SQLite verdict is a separate explicit action. */
export class StudioAiQcService {
  private readonly jobs = new Map<
    string,
    { job: AiQcJob; abort: AbortController; done: Promise<void> }
  >();
  public constructor(
    private readonly options: {
      storage: AiQcStorage;
      decisions: AiQcDecisionPort;
      settings(): PromptAssistSettings;
      source(input: AiQcSourceKey): Promise<AiQcSource>;
      prepare(
        source: AiQcSource,
        directory: string,
        count: number,
        preset: AiQcJob['input']['preset'],
        settings: PromptAssistSettings,
        signal: AbortSignal,
        fullSkills: boolean,
      ): Promise<AiQcPrepared>;
      port(
        settings: PromptAssistSettings,
        directory: string,
        metrics: AiQcRunMetrics,
      ): SupplierCliPort;
      redact(text: string): string;
      /** Short test timeout; production always uses the 600 s end-to-end budget. */
      timeoutMs?: number;
    },
  ) {}
  public request(input: unknown): AiQcView {
    const parsed = aiQcRequestSchema.parse(input);
    const active = [...this.jobs.values()].find(
      ({ job }) =>
        job.state === 'running' &&
        job.input.assetId === parsed.assetId &&
        job.input.contentId === parsed.contentId,
    );
    if (active) return this.view(active.job);
    const job: AiQcJob = {
      id: `aiqc_${randomUUID().replaceAll('-', '')}`,
      input: parsed,
      state: 'running',
      startedAt: new Date().toISOString(),
      durationMs: 0,
      message: null,
      takeDigest: null,
      facts: null,
      frames: [],
      contextFiles: [],
      rawText: '',
      result: null,
      missingFiles: [],
      supplier: null,
      timings: {
        evidenceMs: 0,
        contextStagingMs: 0,
        startupMs: null,
        processingMs: null,
        totalMs: 0,
        stagingStartedAt: null,
        stagingFinishedAt: null,
        agyStartedAt: null,
        firstEventAt: null,
        resultAt: null,
      },
    };
    const abort = new AbortController();
    const entry = { job, abort, done: Promise.resolve() };
    this.jobs.set(job.id, entry);
    entry.done = this.run(job, abort);
    return this.view(job);
  }
  public latest(input: unknown): AiQcView {
    const key = aiQcKeySchema.parse(input);
    const active = [...this.jobs.values()].find(
      ({ job }) =>
        job.state === 'running' &&
        job.input.contentId === key.contentId &&
        job.input.assetId === key.assetId,
    );
    const recent = [...this.jobs.values()]
      .map((entry) => entry.job)
      .filter((job) => job.input.contentId === key.contentId && job.input.assetId === key.assetId);
    const latest = [...recent, ...this.options.storage.history(key)].sort((a, b) =>
      b.startedAt.localeCompare(a.startedAt),
    )[0];
    return this.view(active?.job ?? latest ?? null);
  }
  /** Drafting reads the last completed verdict; a failed/running evaluation is not a new verdict. */
  public latestCompleted(input: AiQcKey): AiQcJob | null {
    const key = aiQcKeySchema.parse(input);
    return (
      [...this.options.storage.history(key), ...[...this.jobs.values()].map((v) => v.job)]
        .filter(
          (j) =>
            j.state === 'completed' &&
            j.result &&
            j.input.contentId === key.contentId &&
            j.input.assetId === key.assetId,
        )
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))[0] ??
      null
    );
  }
  public get(input: unknown): AiQcView {
    return this.view(this.job(input));
  }
  public cancel(input: unknown): AiQcView {
    const job = this.job(input);
    this.jobs.get(job.id)?.abort.abort('cancelled');
    return this.view(job);
  }
  public decide(input: unknown): AiQcView {
    const parsed = z
      .object({ id: z.string(), verdict: z.enum(['Đạt', 'Loại']) })
      .strict()
      .parse(input);
    const job = this.job({ id: parsed.id });
    if (!job.takeDigest || job.state !== 'completed') throw new Error('AI_QC_EVALUATION_REQUIRED');
    this.options.decisions.decide({
      takeDigest: job.takeDigest,
      evaluationId: job.id,
      verdict: parsed.verdict,
      decidedAt: new Date().toISOString(),
    });
    return this.view(job);
  }
  public frame(id: string, file: string) {
    return this.options.storage.frame(id, file);
  }
  private job(input: unknown) {
    const { id } = z
      .object({ id: z.string().regex(/^aiqc_[a-f0-9]{32}$/u) })
      .strict()
      .parse(input);
    const job = this.jobs.get(id)?.job ?? this.options.storage.get(id);
    if (!job) throw new Error('AI_QC_NOT_FOUND');
    return job;
  }
  private view(job: AiQcJob | null): AiQcView {
    const stored = job ? this.options.storage.history(job.input) : [];
    return structuredClone({
      job,
      historyCount: stored.length + (job && !stored.some((j) => j.id === job.id) ? 1 : 0),
      decision: job?.takeDigest ? this.options.decisions.latest(job.takeDigest) : null,
    });
  }
  private async run(job: AiQcJob, abort: AbortController) {
    const started = performance.now();
    const timeout = this.options.timeoutMs ?? AI_QC_TIMEOUT_MS;
    const signal = abort.signal;
    let source: AiQcSource | undefined;
    const metrics: AiQcRunMetrics = { stagingMs: 0, startupMs: null, processingMs: null };
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      job.durationMs = Math.round(performance.now() - started);
      job.timings = {
        ...job.timings,
        contextStagingMs: metrics.stagingMs,
        startupMs: metrics.startupMs,
        processingMs: metrics.processingMs,
        totalMs: job.durationMs,
        stagingStartedAt: metrics.stagingStartedAt ?? null,
        stagingFinishedAt: metrics.stagingFinishedAt ?? null,
        ...(metrics.agyStartedAt ? { agyStartedAt: metrics.agyStartedAt } : {}),
        ...(metrics.firstEventAt ? { firstEventAt: metrics.firstEventAt } : {}),
        ...(metrics.resultAt ? { resultAt: metrics.resultAt } : {}),
      };
      this.options.storage.complete(job);
    };
    const interrupted = () => {
      if (finished) return;
      job.state = signal.reason === 'cancelled' ? 'cancelled' : 'failed';
      job.message =
        signal.reason === 'timeout' ? 'AI QC quá 600 giây — bấm Đánh giá lại' : 'Đã huỷ đánh giá';
      finish();
    };
    signal.addEventListener('abort', interrupted, { once: true });
    const timer = setTimeout(() => abort.abort('timeout'), timeout);
    const check = () => {
      if (signal.aborted) throw new Error(String(signal.reason));
    };
    try {
      source = await this.options.source(job.input);
      check();
      job.takeDigest = source.digest;
      job.facts = source.facts;
      const directory = this.options.storage.admit(job);
      const settings = this.options.settings();
      const evidence = await this.options.prepare(
        source,
        directory,
        job.input.frameCount,
        job.input.preset,
        settings,
        signal,
        job.input.fullSkills,
      );
      check();
      job.frames = evidence.frames;
      job.missingFiles = evidence.missingFiles;
      job.timings.evidenceMs = Math.round(performance.now() - started);
      job.result = await runAiQcSupplier({
        port: this.options.port(settings, directory, metrics),
        id: job.id,
        frames: job.frames,
        files: evidence.files,
        facts: source.facts,
        preset: job.input.preset,
        fullSkills: job.input.fullSkills,
        signal,
        remainingMs: () => Math.max(1000, Math.floor(timeout - (performance.now() - started))),
        capture: (result) => {
          if (signal.aborted) return;
          job.rawText = result.status === 'completed' ? this.options.redact(result.text ?? '') : '';
          job.contextFiles = [...(result.contextFiles ?? [])];
          job.supplier = {
            status: result.status,
            error: result.error,
            diagnostics: result.diagnostics.map((line) => this.options.redact(line)),
          };
        },
      });
      job.state = 'completed';
    } catch (error) {
      if (finished) return;
      job.state = signal.aborted && signal.reason === 'cancelled' ? 'cancelled' : 'failed';
      job.message = signal.aborted
        ? signal.reason === 'timeout'
          ? 'AI QC quá 600 giây — bấm Đánh giá lại'
          : 'Đã huỷ đánh giá'
        : 'Chưa đánh giá được — ' +
          this.options.redact(error instanceof Error ? error.message : 'AI_QC_FAILED');
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', interrupted);
      finish();
      await source?.release().catch(() => undefined);
    }
  }
  public async close() {
    const jobs = [...this.jobs.values()];
    for (const job of jobs) job.abort.abort('cancelled');
    await Promise.allSettled(jobs.map((job) => job.done));
  }
}
