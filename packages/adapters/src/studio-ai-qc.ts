import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { AiQcPrepared, AiQcSource, AiQcRunMetrics } from '../../application/src/studio-ai-qc';
import type {
  PromptAssistSettings,
  PromptAssistPreset,
} from '../../contracts/src/studio-prompt-assist';
import { aiQcTimecode } from '../../domain/src/studio-ai-qc';
import type { FfmpegToolchain } from './media-tooling';
import { createSupplierCli, nodeSupplierCliFiles } from './supplier-cli/runner';
import { createSupplierProcessRunner } from './supplier-cli/process';
import { agyDialect } from './supplier-cli/agy';
import { aiQcBrief } from '../../application/src/studio-ai-qc-brief';

const visual = '05_Prompt_Engine_And_12Gate_Visual_QC/visual-qc/SKILL.md';
const film = '03_Cinematic_3D_Film_And_Series_Storytelling';
export const AI_QC_SKILLS = {
  film: [
    visual,
    '08_Local_AI_Video_MinimaxH3_And_Master_QC/echoo-7gate-video-and-temporal-qc/SKILL.md',
  ],
  product: [
    '02_Commercial_FnB_Mixology_And_Product_Video/commercial-product-video-qc/SKILL.md',
    visual,
  ],
  koc: ['04_Viral_KOC_And_Virtual_Influencer/koc-frame-qc/SKILL.md', visual],
} as const;

export async function prepareAiQcEvidence(
  source: AiQcSource | Pick<AiQcSource, 'absoluteMediaPath'>,
  directory: string,
  count: number,
  preset: PromptAssistPreset,
  settings: PromptAssistSettings,
  signal: AbortSignal,
  tooling: Pick<FfmpegToolchain, 'extractAiQcFrames'>,
  ffmpegDirectory: string,
  fullSkills = false,
  longSide?: 512,
): Promise<AiQcPrepared> {
  const context = path.join(directory, 'context');
  const times = await tooling.extractAiQcFrames(
    ffmpegDirectory,
    source.absoluteMediaPath,
    context,
    count,
    signal,
    longSide ? { longSide, label: false } : undefined,
  );
  const frames = await Promise.all(
    times.map((seconds, index) => describeAiQcFrame(context, `f${String(index + 1)}.jpg`, seconds)),
  );
  const files = frames.map((frame) => frame.file),
    missingFiles: string[] = [];
  if (!fullSkills) {
    await writeFile(path.join(context, 'qc-brief.md'), aiQcBrief(preset), { flag: 'wx' });
    return { frames, files: [...files, 'qc-brief.md'], missingFiles };
  }
  const model = ('facts' in source ? source.facts.model : null) ?? '';
  const wanted = [
    ...AI_QC_SKILLS[preset],
    ...(/omni/iu.test(model)
      ? [`${film}/shot-production/references/omni-1.2-flash.md`]
      : /veo/iu.test(model)
        ? [`${film}/cinematic-video-director-qc/references/veo.md`]
        : []),
  ];
  for (const file of wanted) {
    if (signal.aborted) throw new Error('AI_QC_CANCELLED');
    if (!(await stat(path.join(settings.skillsFolder, file)).catch(() => null))?.isFile()) {
      missingFiles.push(file);
      continue;
    }
    const relative = 'skills/' + file;
    await mkdir(path.dirname(path.join(context, relative)), { recursive: true });
    await copyFile(path.join(settings.skillsFolder, file), path.join(context, relative));
    files.push(relative);
  }
  return { frames, files, missingFiles };
}

/** Instrument the existing runner; no separate agy process implementation or shared parser change. */
export async function describeAiQcFrame(directory: string, file: string, seconds: number) {
  const bytes = await readFile(path.join(directory, file));
  return {
    file,
    seconds,
    timecode: aiQcTimecode(seconds),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
  };
}

export function createAiQcSupplier(
  settings: PromptAssistSettings,
  directory: string,
  metrics: AiQcRunMetrics,
  maxContextFiles?: number,
  scratchRoot?: string,
) {
  const runner = createSupplierProcessRunner();
  let stageStart = 0;
  const port = createSupplierCli({
    dialect: agyDialect,
    executablePath: settings.agyPath,
    contextRoot: path.join(directory, 'context'),
    ...(scratchRoot ? { scratchRoot } : {}),
    files: nodeSupplierCliFiles,
    ...(maxContextFiles === undefined ? {} : { maxContextFiles }),
    processRunner: async (request) => {
      if (!request.args.some((arg) => arg.startsWith('--print='))) return runner(request);
      let start = performance.now();
      let first: number | null = null;
      return runner({
        ...request,
        onSpawn: () => {
          start = performance.now();
          metrics.stagingMs = Math.round(start - stageStart);
          metrics.agyStartedAt = new Date().toISOString();
          metrics.stagingFinishedAt = metrics.agyStartedAt;
          request.onSpawn?.();
        },
        onLine: (line) => {
          try {
            const event = JSON.parse(line) as { event?: string } & Record<string, unknown>;
            const payload = event.event ? event[event.event] : null;
            if (
              payload &&
              typeof payload === 'object' &&
              'model' in payload &&
              typeof payload.model === 'string' &&
              /^[A-Za-z0-9._:/ -]{1,100}$/u.test(payload.model)
            )
              metrics.model = payload.model;
            if (first === null) {
              first = performance.now();
              metrics.startupMs = Math.round(first - start);
              metrics.firstEventAt = new Date().toISOString();
            }
            if (event.event === 'result') {
              metrics.processingMs = Math.round(performance.now() - first);
              metrics.resultAt = new Date().toISOString();
            }
          } catch {
            /* Existing parser handles malformed stream lines. */
          }
          request.onLine(line);
        },
      });
    },
  });
  return {
    supplierId: port.supplierId,
    check: () => port.check(),
    resetAuthState: () => port.resetAuthState(),
    run: (...args: Parameters<typeof port.run>) => {
      stageStart = performance.now();
      metrics.stagingStartedAt = new Date().toISOString();
      return port.run(...args);
    },
  };
}
