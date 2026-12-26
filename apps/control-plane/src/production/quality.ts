import { cp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deepQcCoverage, planDeepQcWindows } from '../../../../packages/domain/src/production-run';
import {
  WorkflowRuntimeError,
  type WorkflowAiClaim,
  type WorkflowAiQcResult,
} from '../../../../packages/contracts/src/workflow-runtime';
import type { PromptAssistSettings } from '../../../../packages/contracts/src/studio-prompt-assist';
import type { ProductionOutboundPlan } from '../../../../packages/adapters/src/supplier-cli/outbound-manifest';
import {
  AiQcOutputError,
  runAiQcSupplier,
  type AiQcRunMetrics,
} from '../../../../packages/application/src/studio-ai-qc';
import {
  createAiQcSupplier,
  describeAiQcFrame,
  prepareAiQcEvidence,
} from '../../../../packages/adapters/src/studio-ai-qc';
import type {
  AiQcFrame,
  AiQcResult,
  AiQcTemporalWindow,
} from '../../../../packages/contracts/src/studio-ai-qc';
import { aiQcBrief } from '../../../../packages/application/src/studio-ai-qc-brief';
import type { SupplierCliResult } from '../../../../packages/contracts/src/supplier-cli';
import { redactBriefDiagnostic } from './brief-job';
import type { DeepQcSpan, DeepQcWindow } from '../../../../packages/contracts/src/production-run';
import type { EchooRuntime } from '../runtime';
import type { ProductionRunService } from '../production-run-service';
import { productionBriefSupplier } from './planning';

const deepWindowSeconds = 1.25;
const maxDeepWindows = 6;
/** Nine regularly spaced samples in a full window. Short takes leave the remaining tiles blank. */
const deepSampleFps = 7.2;

async function prepareDeepQcEvidence(
  tools: Pick<EchooRuntime['aiQcTools'], 'extractAiQcFrames' | 'tileAiQcFrames'>,
  ffmpeg: string,
  media: string,
  directory: string,
  ranges: readonly DeepQcSpan[],
  signal: AbortSignal,
) {
  const context = path.join(directory, 'context');
  const frames: AiQcFrame[] = [];
  const windows: AiQcTemporalWindow[] = [];
  for (const [index, range] of ranges.entries()) {
    const prefix = 'window-' + (index + 1);
    const scratch = path.join(directory, prefix);
    await mkdir(scratch);
    const count = Math.min(9, Math.ceil((range.endSeconds - range.startSeconds) * deepSampleFps));
    const times = Array.from({ length: count }, (_, i) => range.startSeconds + i / deepSampleFps);
    const samples = await tools.extractAiQcFrames(ffmpeg, media, scratch, count, signal, {
      times,
      longSide: 512,
      clampLastFrame: true,
    });
    if (samples.length !== count) throw new WorkflowRuntimeError('WORKFLOW_AI_QC_FRAME_MISSING');
    await tools.tileAiQcFrames(ffmpeg, scratch, signal);

    const endFolder = path.join(scratch, 'end');
    await mkdir(endFolder);
    const [last] = await tools.extractAiQcFrames(ffmpeg, media, endFolder, 1, signal, {
      times: [range.endSeconds],
      longSide: 512,
      clampLastFrame: true,
    });
    if (last === undefined) throw new WorkflowRuntimeError('WORKFLOW_AI_QC_FRAME_MISSING');
    const grid = prefix + '-grid.jpg',
      start = prefix + '-start.jpg',
      end = prefix + '-end.jpg';
    const images = [
      {
        source: path.join(scratch, 'grid.jpg'),
        file: grid,
        seconds: samples[Math.floor(count / 2)]!,
      },
      { source: path.join(scratch, 'f1.jpg'), file: start, seconds: samples[0]! },
      { source: path.join(endFolder, 'f1.jpg'), file: end, seconds: last },
    ];
    frames.push(
      ...(await Promise.all(
        images.map(async ({ source, file, seconds }) => {
          await cp(source, path.join(context, file));
          return describeAiQcFrame(context, file, seconds);
        }),
      )),
    );
    windows.push({ ...range, grid, start, end, samples });
    await rm(scratch, { recursive: true, force: true });
  }
  return { frames, windows };
}

function assessDeepQc(
  span: DeepQcSpan,
  windows: readonly AiQcTemporalWindow[],
  result: AiQcResult,
) {
  const reviewed = new Set(result.criteria.continuity.frameFiles);
  const inspected = windows.map(({ startSeconds, endSeconds, grid, start, end }) => {
    const files = new Set([grid, start, end]);
    const findings = result.findings.filter(({ frameFile }) => files.has(frameFile));
    const primary = findings.find(({ certainty }) => certainty === 'clear') ?? findings[0];
    const verdict: DeepQcWindow['verdict'] =
      primary?.certainty === 'clear' ? 'defect_clear' : primary ? 'defect_possible' : 'consistent';
    return {
      range: { startSeconds, endSeconds },
      verdict: reviewed.has(grid) || primary ? verdict : ('insufficient' as const),
      primary,
    };
  });
  const coverage = deepQcCoverage(
    span,
    inspected.map(({ range, verdict }) => ({ range, verdict })),
    maxDeepWindows,
  );
  const primary = inspected.find(({ verdict }) => verdict === coverage.verdict)?.primary;
  return { coverage, primary };
}

export function productionQualityExecutor(
  runtime: {
    assets: Pick<EchooRuntime['assets'], 'openManagedAsset'>;
    aiQcTools: Pick<EchooRuntime['aiQcTools'], 'extractAiQcFrames' | 'tileAiQcFrames'>;
    store: Pick<
      EchooRuntime['store'],
      'getSystemSettings' | 'getAssetStorage' | 'getImportedManagedAssetStorage'
    >;
    workflow: Pick<EchooRuntime['workflow'], 'verifyAiDispatch'>;
  },
  root: string,
  settings: () => PromptAssistSettings,
  production: Pick<ProductionRunService, 'get' | 'dispatchOutbound'>,
  supplier?: typeof productionBriefSupplier,
  diagnosticRoot?: string,
) {
  return async (claim: WorkflowAiClaim, signal: AbortSignal): Promise<WorkflowAiQcResult> => {
    const { input } = claim;
    const config = settings();
    const redact = (output: string, limit: number) =>
      redactBriefDiagnostic(output, [root, config.agyPath, config.skillsFolder], limit);
    const started = performance.now();
    const remainingMs = () => Math.floor(Date.parse(claim.deadlineAt) - Date.now());
    const timeoutMs = Math.max(0, remainingMs());
    const metrics: AiQcRunMetrics = { stagingMs: 0, startupMs: null, processingMs: null };
    let stagedBytes: number | undefined;
    let evidenceMs: number | undefined;
    let supplierResult: SupplierCliResult | undefined;
    let failure: string | undefined;
    let parseError: string | undefined;
    const capture = (result: SupplierCliResult) => {
      supplierResult = result;
    };
    const deep = input.kind === 'ai_qc_deep';
    const ranges = deep ? planDeepQcWindows(input.span, deepWindowSeconds, maxDeepWindows) : [];
    const counts = { take_frames: deep ? ranges.length : input.frameCount };
    const directory = path.join(root, claim.attemptId);
    const plan: ProductionOutboundPlan = {
      runtimeRoot: root,
      contextDirectory: directory,
      skillsRoot: root,
      skills: [],
      ledgers: [],
      references: [],
      manifest: { step: deep ? 'deep_qc' : 'quick_qc', categories: ['take_frames'], counts },
    };
    const ffmpeg = runtime.store.getSystemSettings().ffmpegBinDirectory;
    const asset =
      runtime.store.getAssetStorage(input.assetId) ??
      runtime.store.getImportedManagedAssetStorage(input.assetId);
    if (!ffmpeg || asset?.sha256 !== input.fileSha256)
      throw new WorkflowRuntimeError('WORKFLOW_AI_QC_SOURCE_UNAVAILABLE');
    try {
      return await production.dispatchOutbound(
        input.productionRunId,
        production.get(input.productionRunId).revision,
        plan,
        async () => {
          const stagingStarted = performance.now();
          const file = await runtime.assets.openManagedAsset(asset.internalRelativePath);
          let created = false;
          try {
            if ((await file.sha256()) !== input.fileSha256)
              throw new WorkflowRuntimeError('WORKFLOW_INPUT_STALE');
            await mkdir(directory);
            created = true;
            await mkdir(path.join(directory, 'context'));
            let names: string[];
            let frames: AiQcFrame[];
            let windows: AiQcTemporalWindow[] | undefined;
            if (deep) {
              ({ frames, windows } = await prepareDeepQcEvidence(
                runtime.aiQcTools,
                ffmpeg,
                file.absolutePath,
                directory,
                ranges,
                signal,
              ));
              await writeFile(
                path.join(directory, 'context', 'qc-brief.md'),
                aiQcBrief(input.preset),
                { flag: 'wx' },
              );
              names = [...frames.map(({ file }) => file), 'qc-brief.md'];
            } else {
              const evidence = await prepareAiQcEvidence(
                { absoluteMediaPath: file.absolutePath },
                directory,
                input.frameCount,
                input.preset,
                config,
                signal,
                runtime.aiQcTools,
                ffmpeg,
                false,
                512,
              );
              frames = evidence.frames;
              if (frames.length !== input.frameCount)
                throw new WorkflowRuntimeError('WORKFLOW_AI_QC_FRAME_MISSING');
              names = evidence.files;
            }
            stagedBytes = (
              await Promise.all(
                names.map(async (name) => {
                  const info = await stat(path.join(directory, 'context', name));
                  if (!info.isFile() || info.size <= 0)
                    throw new WorkflowRuntimeError('WORKFLOW_AI_QC_FRAME_MISSING');
                  return info.size;
                }),
              )
            ).reduce((total, size) => total + size, 0);
            evidenceMs = Math.round(performance.now() - stagingStarted);
            return {
              context: { names, stagedBytes, frames, windows },
              bytes: stagedBytes,
              counts,
              references: [],
              close: () => rm(directory, { recursive: true, force: true }),
            };
          } catch (error) {
            if (created) await rm(directory, { recursive: true, force: true });
            throw error;
          } finally {
            await file.close();
          }
        },
        async ({ names, stagedBytes, frames, windows }) => {
          if (remainingMs() < 1_000 || signal.aborted)
            throw new WorkflowRuntimeError('WORKFLOW_AI_QC_TIMEOUT');
          const result = await runAiQcSupplier({
            port:
              supplier?.(config, directory) ??
              createAiQcSupplier(config, directory, metrics, undefined, directory),
            id: claim.attemptId,
            frames,
            files: names,
            preset: input.preset,
            fullSkills: false,
            // D-268 limits production QC to take images and their generated timing.
            ...(windows ? { windows } : {}),
            facts: { savedPrompt: '', maxPromptChars: 4_000 },
            remainingMs: () => Math.max(1_000, remainingMs()),
            signal,
            capture,
          });
          const assessment = windows ? assessDeepQc(input.span, windows, result) : undefined;
          const clear = result.findings.find(({ certainty }) => certainty === 'clear');
          const primary = assessment ? assessment.primary : (clear ?? result.findings[0]);
          const frame = primary && frames.find(({ file }) => file === primary.frameFile);
          const finding = primary && redact(primary.observed, 400).trim();
          const verdict =
            assessment?.coverage.verdict ??
            (clear
              ? 'defect_clear'
              : primary
                ? 'defect_possible'
                : Object.values(result.criteria).every(
                      ({ status }) => status === 'insufficient_evidence',
                    )
                  ? 'insufficient_evidence'
                  : 'consistent');
          const visibleFrames = windows
            ? frames.filter(({ file }) => file.endsWith('-grid.jpg'))
            : frames;
          return {
            verdict,
            ...(assessment ? { coverage: assessment.coverage } : {}),
            escalate: !deep && (input.riskTagged || Boolean(primary)),
            latencyMs: Math.round(performance.now() - started),
            stagedBytes,
            frames: visibleFrames.map(({ file, timecode }) => ({ file, timecode })),
            ...(finding ? { finding } : {}),
            ...(frame
              ? {
                  findingAtSeconds: frame.seconds,
                  findingFrame: { file: frame.file, timecode: frame.timecode },
                }
              : {}),
          };
        },
        () => {
          if (signal.aborted) throw new WorkflowRuntimeError('WORKFLOW_AI_QC_TIMEOUT');
          runtime.workflow.verifyAiDispatch(claim);
        },
      );
    } catch (error) {
      const result = supplierResult as SupplierCliResult | undefined;
      parseError =
        error instanceof AiQcOutputError
          ? redact(error.parseError, 400)
          : result?.diagnostics.find((line) => line.startsWith('output:'));
      if (error instanceof WorkflowRuntimeError) {
        failure = error.code;
        throw error;
      }
      failure =
        signal.aborted || result?.status === 'timeout'
          ? 'WORKFLOW_AI_QC_TIMEOUT'
          : parseError
            ? 'WORKFLOW_AI_QC_PARSE_FAILED'
            : 'WORKFLOW_AI_QC_SUPPLIER_FAILED';
      throw new WorkflowRuntimeError(failure);
    } finally {
      if (diagnosticRoot) {
        const result = supplierResult as SupplierCliResult | undefined;
        const output =
          result?.error === 'supplier_auth_required' ||
          result?.error === 'supplier_identity_changed'
            ? ''
            : redact(
                result?.status === 'completed'
                  ? (result.text ?? '')
                  : (result?.diagnostics.join('\n') ?? ''),
                2_048,
              );
        await mkdir(diagnosticRoot, { recursive: true });
        await writeFile(
          path.join(diagnosticRoot, claim.attemptId + '.json'),
          JSON.stringify({
            attemptId: claim.attemptId,
            workflowRunId: claim.runId,
            status: failure ? 'failed' : 'completed',
            supplierStatus: result?.status ?? null,
            supplierError: result?.error ?? null,
            exitCode: result?.exitCode ?? null,
            timeoutMs,
            timedOut: failure === 'WORKFLOW_AI_QC_TIMEOUT',
            durationMs: Math.round(performance.now() - started),
            stagedBytes: stagedBytes ?? null,
            evidenceMs: evidenceMs ?? null,
            supplierContextBytes:
              result?.contextFiles?.reduce((total, file) => total + file.bytes, 0) ?? null,
            timings: metrics,
            outputPreview: output,
            parseError: parseError ?? null,
            failure: failure ?? null,
          }),
          { flag: 'wx' },
        );
      }
    }
  };
}
