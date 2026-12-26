import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  buildPromptBatch,
  validatePromptBatch,
  type PreparedBatchShot,
} from './studio-prompt-batch';
import {
  promptEngineAssist,
  runPromptAssist,
  type PromptAssistConfig,
} from './prompt-engine-service';
import { PROMPT_ASSIST_TIMEOUT_MS, type PromptPackageV1 } from '../../contracts/src/prompt-package';
import type { SupplierCliPort, SupplierCliRequest } from '../../contracts/src/supplier-cli';
import {
  studioPromptAssistRequestSchema,
  promptAssistSettingsSchema,
  PROMPT_BATCH_SHOT_ID,
  PROMPT_BATCH_TIMEOUT_MS,
  promptLessonAppendSchema,
  promptLessonDraftSchema,
  type PromptLessonDraft,
  type PromptLessonRecord,
  type StudioPromptAssistJob,
  type StudioPromptAssistRequest,
  type PromptAssistSettings,
  type PromptAssistPreset,
  type PromptShotContext,
  type PromptReferenceImage,
  type PromptRepairEvidence,
  type PromptImageVersion,
} from '../../contracts/src/studio-prompt-assist';

export type PreparedPromptShot = {
  package: PromptPackageV1;
  context: PromptShotContext;
  images?: PromptReferenceImage[];
};
export type PromptAssistStage = {
  files: string[];
  images: PromptImageVersion[];
  diagnostics: string[];
  port: SupplierCliPort;
  contextDirectory?: string;
  close(): Promise<void>;
};

export type PromptAssistBatchHooks = {
  selectImages?(images: PromptReferenceImage[]): PromptReferenceImage[];
  beforeStage(input: {
    settings: PromptAssistSettings;
    files: readonly string[];
    images: readonly PromptReferenceImage[];
    shotCount: number;
  }): Promise<void> | void;
  beforeDispatch?(input: {
    request: SupplierCliRequest;
    stage: PromptAssistStage | undefined;
  }): Promise<void> | void;
};

export interface PromptAssistStorage {
  settings(): PromptAssistSettings;
  setSettings(input: PromptAssistSettings): PromptAssistSettings;
  preset(projectId: string): PromptAssistPreset;
  setPreset(projectId: string, preset: PromptAssistPreset): void;
  context(
    settings: PromptAssistSettings,
    preset: PromptAssistPreset,
    model: string,
  ): Promise<{ files: string[]; missingFiles: string[] }>;
  saveJob(job: StudioPromptAssistJob): void;
  readJob(id: string): StudioPromptAssistJob | null;
  latest(key: {
    projectId: string;
    contentId: string;
    shotId: string;
    repairQcJobId?: string | undefined;
  }): StudioPromptAssistJob | null;
  redact(text: string): string;
}

export function promptAssistError(detail: string): string {
  if (/ASSIST_PARENT_INVALID|INVALID_INPUT/iu.test(detail))
    return 'Chưa ghép được dữ liệu shot — kiểm tra mô tả và tư liệu rồi thử lại';
  if (/auth|login/iu.test(detail))
    return 'agy chưa đăng nhập — mở terminal chạy `agy` một lần để đăng nhập';
  if (/version_failed: timeout/iu.test(detail)) return 'agy khởi động quá lâu — thử Viết lại';
  if (/not_configured|unavailable|not_found|no_port/iu.test(detail))
    return 'Chưa tìm thấy agy — đặt đường dẫn trong Cài đặt';
  if (/timeout/iu.test(detail)) return 'AI viết quá lâu — thử Viết lại';
  if (/cancel/iu.test(detail)) return 'Đã huỷ viết prompt';
  return 'AI trả về không dùng được — thử Viết lại';
}

/** Studio-only short-lived work. Its log survives restarts; no generation or approval service. */
export class StudioPromptAssistService {
  private readonly jobs = new Map<
    string,
    { job: StudioPromptAssistJob; abort: AbortController; done: Promise<void>; production: boolean }
  >();
  public constructor(
    private readonly storage: PromptAssistStorage,
    private readonly packageForShot: (
      input: StudioPromptAssistRequest,
    ) => Promise<PromptPackageV1 | PreparedPromptShot>,
    private readonly port: (settings: PromptAssistSettings) => SupplierCliPort,
    private readonly stage?: (input: {
      settings: PromptAssistSettings;
      files: string[];
      images: PromptReferenceImage[];
      job: StudioPromptAssistJob;
      signal: AbortSignal;
      production?: boolean;
    }) => Promise<PromptAssistStage>,
    private readonly lessons?: {
      next(folder: string, preset: PromptAssistPreset): string;
      append(
        folder: string,
        preset: PromptAssistPreset,
        lesson: PromptLessonDraft,
      ): PromptLessonRecord;
    },
  ) {}
  public settingsGet() {
    return this.storage.settings();
  }
  public settingsSet(input: unknown) {
    return this.storage.setSettings(promptAssistSettingsSchema.parse(input));
  }
  public presetGet(input: unknown) {
    const { projectId } = z
      .object({ projectId: z.string().min(1).max(200) })
      .strict()
      .parse(input);
    return { preset: this.storage.preset(projectId) };
  }
  public request(input: unknown, repair?: PromptRepairEvidence): StudioPromptAssistJob {
    const parsed = studioPromptAssistRequestSchema.parse(input);
    if (parsed.shotId === PROMPT_BATCH_SHOT_ID) throw new Error('INVALID_INPUT');
    return structuredClone(this.start(parsed, repair).job);
  }
  public requestBatch(inputs: StudioPromptAssistRequest[]): StudioPromptAssistJob {
    if (!inputs[0]) throw new Error('INVALID_INPUT');
    return structuredClone(
      this.start({ ...inputs[0], shotId: PROMPT_BATCH_SHOT_ID }, undefined, inputs).job,
    );
  }
  public async runBatchForProduction(
    inputs: StudioPromptAssistRequest[],
    hooks: PromptAssistBatchHooks,
    signal?: AbortSignal,
  ): Promise<StudioPromptAssistJob> {
    if (!inputs[0]) throw new Error('INVALID_INPUT');
    const entry = this.start(
      { ...inputs[0], shotId: PROMPT_BATCH_SHOT_ID },
      undefined,
      inputs,
      hooks,
    );
    const cancel = () => entry.abort.abort('cancelled');
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    try {
      await entry.done;
      return structuredClone(entry.job);
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }
  private start(
    parsed: StudioPromptAssistRequest,
    repair?: PromptRepairEvidence,
    batch?: StudioPromptAssistRequest[],
    hooks?: PromptAssistBatchHooks,
  ) {
    const existing =
      !hooks &&
      [...this.jobs.values()].find(
        ({ job, production }) =>
          !production &&
          job.state === 'running' &&
          job.projectId === parsed.projectId &&
          job.contentId === parsed.contentId &&
          job.shotId === parsed.shotId &&
          JSON.stringify(job.repair ?? null) === JSON.stringify(repair ?? null),
      );
    if (existing) return existing;
    if (!hooks) this.storage.setPreset(parsed.projectId, parsed.preset);
    const job: StudioPromptAssistJob = {
      id: `assist_${randomUUID().replaceAll('-', '')}`,
      projectId: parsed.projectId,
      contentId: parsed.contentId,
      shotId: parsed.shotId,
      input: structuredClone(parsed),
      ...(repair ? { repair } : {}),
      ...(batch ? { batch: { shots: [] } } : {}),
      instructionVersion: 'm09c-ai-context-v3',
      timings: {},
      state: 'running',
      startedAt: new Date().toISOString(),
      durationMs: 0,
      message: null,
      missingFiles: [],
      rawSupplierText: '',
      deterministic: null,
      assisted: null,
    };
    const abort = new AbortController();
    if (!hooks) this.storage.saveJob(job);
    const entry = { job, abort, done: Promise.resolve(), production: Boolean(hooks) };
    this.jobs.set(job.id, entry);
    entry.done = this.run(job, parsed, abort, batch, hooks).finally(() => this.jobs.delete(job.id));
    return entry;
  }
  public latest(input: unknown): StudioPromptAssistJob | null {
    const key = z
      .object({
        projectId: z.string().min(1).max(200),
        contentId: z.string().min(1).max(200),
        shotId: z.string().min(1).max(200),
        repairQcJobId: z.string().optional(),
      })
      .strict()
      .parse(input);
    const active = [...this.jobs.values()].find(
      ({ job }) =>
        job.state === 'running' &&
        job.projectId === key.projectId &&
        job.contentId === key.contentId &&
        job.shotId === key.shotId &&
        job.repair?.qcJobId === key.repairQcJobId,
    );
    const job = active?.job ?? this.storage.latest(key);
    return job ? this.get({ id: job.id }) : null;
  }
  public get(input: unknown): StudioPromptAssistJob {
    const { id } = z
      .object({ id: z.string().regex(/^assist_[a-f0-9]{32}$/u) })
      .strict()
      .parse(input);
    const running = this.jobs.get(id);
    const job = running?.job ?? this.storage.readJob(id);
    if (!job) throw new Error('INVALID_INPUT');
    if (!running && job.state === 'running') {
      job.state = 'failed';
      job.message = 'Phiên viết đã dừng — thử Viết lại';
      this.storage.saveJob(job);
    }
    return structuredClone(job);
  }
  public appendLesson(input: unknown): StudioPromptAssistJob {
    const { jobId, lesson } = promptLessonAppendSchema.parse(input);
    const job = this.get({ id: jobId });
    if (!job.repair || !job.input || !job.lesson || !this.lessons || job.state !== 'completed')
      throw new Error('INVALID_INPUT');
    if (job.lessonAppended) return job;
    job.lessonAppended = this.lessons.append(
      this.storage.settings().skillsFolder,
      job.input.preset,
      lesson,
    );
    this.storage.saveJob(job);
    return job;
  }
  public cancel(input: unknown): StudioPromptAssistJob {
    const job = this.get(input);
    const entry = this.jobs.get(job.id);
    entry?.abort.abort('cancelled');
    return this.get(input);
  }
  public async close() {
    for (const entry of this.jobs.values()) entry.abort.abort();
    await Promise.all([...this.jobs.values()].map((entry) => entry.done));
  }
  private async run(
    job: StudioPromptAssistJob,
    input: StudioPromptAssistRequest,
    abort: AbortController,
    batch?: StudioPromptAssistRequest[],
    hooks?: PromptAssistBatchHooks,
  ) {
    const started = performance.now();
    const signal = abort.signal;
    let finished = false;
    let saveAllowed = !hooks;
    const finish = () => {
      if (finished) return;
      finished = true;
      job.durationMs = Math.round(performance.now() - started);
      if (saveAllowed) this.storage.saveJob(job);
    };
    const interrupted = () => {
      if (finished) return;
      const timedOut = signal.reason === 'timeout';
      job.state = timedOut ? 'failed' : 'cancelled';
      job.message = promptAssistError(timedOut ? 'timeout' : 'cancelled');
      if (timedOut) job.refusal = { code: 'ASSIST_TIMEOUT', detail: 'end_to_end_timeout' };
      finish();
    };
    signal.addEventListener('abort', interrupted, { once: true });
    const timer = setTimeout(
      () => abort.abort('timeout'),
      batch ? PROMPT_BATCH_TIMEOUT_MS : PROMPT_ASSIST_TIMEOUT_MS,
    );
    let stage: PromptAssistStage | undefined;
    try {
      const settings = this.storage.settings();
      const models = [...new Set((batch ?? [input]).map((shot) => shot.target.model))];
      const contexts = await Promise.all(
        models.map((model) => this.storage.context(settings, input.preset, model)),
      );
      if (signal.aborted) return;
      job.missingFiles = [...new Set(contexts.flatMap((context) => context.missingFiles))];
      const files = [...new Set(contexts.flatMap((context) => context.files))];
      const preparedBatch: PreparedBatchShot[] | undefined = batch
        ? await Promise.all(
            batch.map(async (shot, index) => {
              const row = { input: shot, key: 'shot-' + String(index + 1) };
              try {
                const result = await this.packageForShot(shot);
                return 'package' in result
                  ? { ...row, prepared: result }
                  : { ...row, refusal: 'ASSIST_PARENT_INVALID' };
              } catch (error) {
                return {
                  ...row,
                  refusal: this.storage.redact(
                    error instanceof Error ? error.message : 'ASSIST_PARENT_INVALID',
                  ),
                };
              }
            }),
          )
        : undefined;
      const prepared = batch ? undefined : await this.packageForShot(input);
      if (signal.aborted) return;
      if (prepared) {
        job.deterministic = 'package' in prepared ? prepared.package : prepared;
        if ('context' in prepared) job.context = prepared.context;
      }
      const images = preparedBatch
        ? preparedBatch.flatMap(({ key, prepared }) =>
            (prepared?.images ?? []).map((image) => ({ ...image, shotKey: key })),
          )
        : prepared && 'images' in prepared
          ? (prepared.images ?? [])
          : [];
      const eligibleImages = hooks?.selectImages?.(images) ?? images;
      if (hooks) {
        await hooks.beforeStage({
          settings,
          files,
          images: eligibleImages,
          shotCount: preparedBatch?.length ?? 0,
        });
        if (signal.aborted) return;
        saveAllowed = true;
        this.storage.saveJob(job);
      }
      stage = await this.stage?.({
        settings,
        files,
        images: eligibleImages,
        job,
        signal,
        ...(hooks ? { production: true } : {}),
      });
      if (stage) {
        job.images = stage.images;
        job.imageDiagnostics = stage.diagnostics;
      }
      this.storage.saveJob(job);
      if (signal.aborted) return;
      const port = stage?.port ?? this.port(settings);
      const ports: SupplierCliPort[] = hooks?.beforeDispatch
        ? [
            {
              supplierId: port.supplierId,
              check: () => port.check(),
              resetAuthState: () => port.resetAuthState(),
              run: async (request, options) => {
                await hooks.beforeDispatch?.({ request, stage });
                return port.run(request, options);
              },
            },
          ]
        : [port];
      const config: PromptAssistConfig = {
        enabled: true,
        mode: 'live',
        preferredSupplier: 'agy',
        acceptFinalJsonLine: true,
        ...(job.repair
          ? {
              repair: job.repair,
              onRepair: (changes: string[], lesson: PromptLessonDraft) => {
                job.changes = changes.map((change) => this.storage.redact(change));
                const safe = promptLessonDraftSchema.parse(
                  Object.fromEntries(
                    Object.entries(lesson).map(([key, value]) => [key, this.storage.redact(value)]),
                  ),
                );
                let id = null;
                try {
                  id = this.lessons?.next(settings.skillsFolder, input.preset) ?? null;
                } catch {
                  /* The append action reports a missing or invalid ledger. */
                }
                job.lesson = { ...safe, id };
              },
            }
          : {}),
        note: input.note,
        currentPrompt: input.currentPrompt,
        attachedReferenceKeys: input.attachedReferenceKeys,
        files: stage?.files ?? files,
        ...(stage ? { images: stage.images } : {}),
        ...(job.context ? { shotContext: job.context } : {}),
        runOptions: { signal },
        redactOutput: (text) => this.storage.redact(text),
        onReadiness: (readiness) => {
          if (signal.aborted) return;
          job.supplier = {
            status: readiness.state,
            error: readiness.state === 'ready' ? null : readiness.state,
            diagnostics: readiness.diagnostics.map((line) => this.storage.redact(line)),
          };
        },
        onResult: (result) => {
          if (signal.aborted) return;
          job.skills = [...(result.contextFiles ?? [])].filter(
            (file) =>
              file.file !== 'echoo-shot-facts.json' &&
              !/^shot-[0-9]+\.json$/u.test(file.file) &&
              !stage?.images.some((image) => image.file === file.file),
          );
          job.rawSupplierText =
            result.status === 'completed' ? this.storage.redact(result.text ?? '') : '';
          job.supplier = {
            status: result.status,
            error: result.error,
            diagnostics: result.diagnostics.map((line) => this.storage.redact(line)),
          };
        },
      };
      const outcome = preparedBatch
        ? await runPromptAssist(ports, config, (maxBytes) =>
            buildPromptBatch(
              job.id,
              preparedBatch,
              stage?.files ?? files,
              stage?.images ?? [],
              maxBytes,
            ),
          ).then((result) =>
            result.ok
              ? validatePromptBatch(preparedBatch, result.value.json, result.value.meta)
              : result,
          )
        : await promptEngineAssist(job.deterministic, ports, config);
      if (signal.aborted) return;
      if (outcome.ok) {
        if ('shots' in outcome.value) job.batch = outcome.value;
        else job.assisted = outcome.value;
        job.state = 'completed';
      } else {
        job.state = 'failed';
        job.message = promptAssistError(
          outcome.detail + ':' + (job.supplier?.diagnostics.join(';') ?? ''),
        );
        job.refusal = { code: outcome.refusal, detail: outcome.detail };
      }
    } catch (error) {
      if (finished) return;
      job.state = 'failed';
      job.message = promptAssistError(error instanceof Error ? error.message : 'invalid');
      job.refusal = {
        code: 'ASSIST_EXCEPTION',
        detail: this.storage.redact(error instanceof Error ? error.message : 'invalid'),
      };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', interrupted);
      finish();
      await stage?.close();
    }
  }
}
