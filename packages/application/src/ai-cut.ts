import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  aiCutRequestSchema,
  AI_CUT_JSON_SCHEMA,
  type AiCutEvidence,
  type AiCutJob,
} from '../../contracts/src/ai-cut';
import type { SupplierCliPort, SupplierCliResult } from '../../contracts/src/supplier-cli';
import type { PromptAssistSettings } from '../../contracts/src/studio-prompt-assist';
import type { AiQcRunMetrics } from './studio-ai-qc';
import { aiCutPrompt, parseAiCut, validateAiCut } from '../../domain/src/ai-cut';
import { editorSha256 } from '../../domain/src/editor-canonical';
import type { EditorCommandResult } from '../../contracts/src/studio-editor';

export interface AiCutStorage {
  all(): AiCutJob[];
  save(job: AiCutJob): void;
  directory(id: string): string;
}
export type AiCutPrepared = {
  evidence: AiCutEvidence;
  frames: AiCutJob['frames'];
  skills: AiCutJob['skills'];
  files: string[];
};
const idSchema = z.object({ id: z.string().regex(/^aicut_[a-f0-9]{32}$/u) }).strict();
const agyUpdated = (result: SupplierCliResult) =>
  result.error === 'supplier_identity_changed' &&
  result.diagnostics.includes('identity_changed_during_run');
const agyUpdatedMessage = 'agy vừa tự cập nhật — bấm Tiếp tục';
export class StudioAiCutService {
  private jobs = new Map<string, AiCutJob>();
  private queue: Promise<void> = Promise.resolve();
  private aborts = new Map<string, AbortController>();
  private reviewing = new Set<string>();
  private closed = false;
  constructor(
    private readonly options: {
      storage: AiCutStorage;
      settings(): PromptAssistSettings;
      prepare(
        job: AiCutJob,
        directory: string,
        settings: PromptAssistSettings,
        signal: AbortSignal,
      ): Promise<AiCutPrepared>;
      evidence(job: AiCutJob): Promise<AiCutEvidence>;
      port(
        settings: PromptAssistSettings,
        directory: string,
        metrics: AiQcRunMetrics,
      ): SupplierCliPort;
      apply(job: AiCutJob): Promise<EditorCommandResult>;
      undo(job: AiCutJob): Promise<void>;
      redact(text: string): string;
      timeoutMs?: number;
    },
  ) {
    for (const job of options.storage.all()) {
      if (job.state === 'running' || job.state === 'queued') {
        job.state = 'paused';
        job.message = 'Lượt chọn điểm cắt bị gián đoạn — Tiếp tục';
        options.storage.save(job);
      }
      this.jobs.set(job.id, job);
    }
  }
  public list(input: unknown): AiCutJob[] {
    const { contentId } = z
      .object({ contentId: z.string().min(1).max(200) })
      .strict()
      .parse(input);
    return structuredClone(
      [...this.jobs.values()]
        .filter((j) => j.contentId === contentId)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
    );
  }
  public request(input: unknown): AiCutJob[] {
    if (this.closed) throw new Error('AI_CUT_CLOSED');
    const parsed = aiCutRequestSchema.parse(input);
    const jobs: AiCutJob[] = [];
    for (const shot of parsed.shots) {
      const active = [...this.jobs.values()].find(
        (j) =>
          j.contentId === parsed.contentId &&
          j.shot.sceneOrder === shot.sceneOrder &&
          j.shot.key === shot.key &&
          ['queued', 'running'].includes(j.state),
      );
      if (active) {
        jobs.push(active);
        continue;
      }
      const job: AiCutJob = {
        id: `aicut_${randomUUID().replaceAll('-', '')}`,
        contentId: parsed.contentId,
        preset: parsed.preset,
        shot,
        filmAssemblyId: parsed.filmAssemblyId,
        state: 'queued',
        review: 'pending',
        startedAt: new Date().toISOString(),
        evidenceHash: null,
        evidence: null,
        frames: [],
        skills: [],
        model: null,
        proposal: null,
        message: null,
        application: null,
        timings: {
          evidenceMs: 0,
          contextStagingMs: 0,
          startupMs: null,
          processingMs: null,
          totalMs: 0,
        },
      };
      this.jobs.set(job.id, job);
      this.options.storage.save(job);
      this.enqueue(job);
      jobs.push(job);
    }
    return structuredClone(jobs);
  }
  private job(input: unknown): AiCutJob {
    const { id } = idSchema.parse(input);
    const job = this.jobs.get(id);
    if (!job) throw new Error('AI_CUT_NOT_FOUND');
    return job;
  }
  public cancel(input: unknown): AiCutJob {
    const job = this.job(input);
    if (job.state === 'running') this.aborts.get(job.id)?.abort('cancelled');
    if (['queued', 'paused'].includes(job.state)) {
      job.state = 'cancelled';
      this.options.storage.save(job);
    }
    return structuredClone(job);
  }
  public resume(input: unknown): AiCutJob {
    if (this.closed) throw new Error('AI_CUT_CLOSED');
    const job = this.job(input);
    if (this.aborts.has(job.id)) return structuredClone(job);
    if (['paused', 'failed', 'cancelled'].includes(job.state)) {
      job.state = 'queued';
      job.message = null;
      this.options.storage.save(job);
      this.enqueue(job);
    }
    return structuredClone(job);
  }
  public async review(input: unknown): Promise<AiCutJob> {
    const { id, action } = idSchema
      .extend({ action: z.enum(['apply', 'reject', 'undo']) })
      .parse(input);
    const job = this.job({ id });
    if (this.reviewing.has(id)) throw new Error('AI_CUT_REVIEW_RUNNING');
    if (job.state !== 'completed' || !job.proposal) throw new Error('AI_CUT_PROPOSAL_REQUIRED');
    this.reviewing.add(id);
    try {
      if (action === 'reject' && job.review === 'pending') job.review = 'rejected';
      else if (action === 'apply' && job.review === 'pending') {
        // Re-read candidates/human verdicts before accepting an old suggestion.
        validateAiCut(job.proposal, await this.options.evidence(job));
        job.application = await this.options.apply(job);
        job.review = 'applied';
      } else if (action === 'undo' && job.review === 'applied') {
        await this.options.undo(job);
        job.review = 'undone';
      }
      this.options.storage.save(job);
      return structuredClone(job);
    } finally {
      this.reviewing.delete(id);
    }
  }
  private enqueue(job: AiCutJob) {
    this.queue = this.queue.then(() => this.run(job)).catch(() => undefined);
  }
  private async run(job: AiCutJob) {
    if (job.state !== 'queued' || this.closed) return;
    job.state = 'running';
    this.options.storage.save(job);
    const start = performance.now(),
      abort = new AbortController();
    this.aborts.set(job.id, abort);
    const interrupted = () => {
      job.state = abort.signal.reason === 'cancelled' ? 'cancelled' : 'failed';
      job.message =
        abort.signal.reason === 'timeout'
          ? 'AI chọn điểm cắt quá 600 giây — Tiếp tục'
          : 'Đã huỷ chọn điểm cắt';
      job.timings.totalMs = Math.round(performance.now() - start);
      this.options.storage.save(job);
    };
    abort.signal.addEventListener('abort', interrupted, { once: true });
    const timer = setTimeout(() => abort.abort('timeout'), this.options.timeoutMs ?? 600_000);
    const metrics: AiQcRunMetrics = { stagingMs: 0, startupMs: null, processingMs: null };
    const check = () => {
      if (abort.signal.aborted) throw new Error(String(abort.signal.reason));
    };
    try {
      const directory =
          this.options.storage.directory(job.id) + '/run_' + randomUUID().replaceAll('-', ''),
        settings = this.options.settings();
      const prepared = await this.options.prepare(job, directory, settings, abort.signal);
      check();
      job.evidence = prepared.evidence;
      job.frames = prepared.frames;
      job.skills = prepared.skills;
      job.evidenceHash = editorSha256({
        evidence: prepared.evidence,
        frames: prepared.frames,
        skills: prepared.skills,
        preset: job.preset,
        instruction: 2,
      });
      job.timings.evidenceMs = Math.round(performance.now() - start);
      const cached = [...this.jobs.values()].find(
        (j) =>
          j.id !== job.id &&
          j.state === 'completed' &&
          j.evidenceHash === job.evidenceHash &&
          j.contentId === job.contentId &&
          j.shot.key === job.shot.key &&
          j.shot.sceneOrder === job.shot.sceneOrder,
      );
      if (cached?.proposal) {
        job.proposal = structuredClone(cached.proposal);
        job.model = cached.model;
        if (cached.supplierIdentity) job.supplierIdentity = cached.supplierIdentity;
        else delete job.supplierIdentity;
        job.state = 'completed';
        return;
      }
      this.options.storage.save(job);
      const port = this.options.port(settings, directory, metrics);
      const ready = await port.check();
      check();
      if (ready.state !== 'ready' || !ready.identity) throw new Error(`AI_CUT_AGY_${ready.state}`);
      job.model = 'agy/default (CLI does not report resolved model)';
      job.supplierIdentity = ready.identity;
      const remaining = () => (this.options.timeoutMs ?? 600_000) - (performance.now() - start);
      const runSupplier = () =>
        port.run(
          {
            requestId: job.id,
            prompt: aiCutPrompt(prepared.evidence),
            context: {
              files: prepared.files,
              documents: [
                {
                  name: 'evidence.json',
                  text: JSON.stringify({
                    ...prepared.evidence,
                    frames: prepared.frames,
                    skills: prepared.skills,
                  }),
                },
              ],
            },
            responseFormat: 'json',
            jsonTextMode: 'fenced',
            jsonSchema: AI_CUT_JSON_SCHEMA,
            timeoutMs: Math.max(1000, Math.floor(remaining())),
          },
          { signal: abort.signal },
        );
      let result = await runSupplier();
      check();
      if (agyUpdated(result)) {
        const verified = await port.check().catch(() => null);
        check();
        if (verified?.state !== 'ready' || !verified.identity || remaining() < 1000)
          throw new Error(agyUpdatedMessage);
        job.supplierIdentity = verified.identity;
        this.options.storage.save(job);
        delete metrics.model;
        result = await runSupplier();
        check();
        if (agyUpdated(result)) throw new Error(agyUpdatedMessage);
      }
      if (result.status !== 'completed' || result.error !== null)
        throw new Error(result.error ?? result.status);
      job.model = metrics.model ?? job.model;
      job.proposal = parseAiCut(
        result.json === undefined ? (result.text ?? '') : JSON.stringify(result.json),
        prepared.evidence,
      );
      job.state = 'completed';
    } catch (error) {
      job.proposal = null;
      job.state =
        abort.signal.aborted && abort.signal.reason === 'cancelled' ? 'cancelled' : 'failed';
      job.message =
        abort.signal.reason === 'timeout'
          ? 'AI chọn điểm cắt quá 600 giây — Tiếp tục'
          : this.options.redact(error instanceof Error ? error.message : 'AI_CUT_FAILED');
    } finally {
      clearTimeout(timer);
      abort.signal.removeEventListener('abort', interrupted);
      this.aborts.delete(job.id);
      job.timings = {
        ...job.timings,
        contextStagingMs: metrics.stagingMs,
        startupMs: metrics.startupMs,
        processingMs: metrics.processingMs,
        totalMs: Math.round(performance.now() - start),
        stagingStartedAt: metrics.stagingStartedAt ?? null,
        stagingFinishedAt: metrics.stagingFinishedAt ?? null,
        agyStartedAt: metrics.agyStartedAt ?? null,
        firstEventAt: metrics.firstEventAt ?? null,
        resultAt: metrics.resultAt ?? null,
      };
      this.options.storage.save(job);
    }
  }
  public async idle() {
    await this.queue;
  }
  public async close() {
    this.closed = true;
    for (const a of this.aborts.values()) a.abort('cancelled');
    await this.queue;
  }
}
