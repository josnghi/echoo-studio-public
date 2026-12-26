import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AiCutEvidence, AiCutJob } from '../../contracts/src/ai-cut';
import type { PromptAssistSettings } from '../../contracts/src/studio-prompt-assist';
import type { FfmpegToolchain } from './media-tooling';
import { aiQcTimecode } from '../../domain/src/studio-ai-qc';

export const AI_CUT_SKILLS = {
  montage: '09_Auto_Edit_And_Montage_Assembly/auto-edit-montage-assembler/SKILL.md',
  editor:
    '03_Cinematic_3D_Film_And_Series_Storytelling/cinematic-film-editor-and-raccord-qc/SKILL.md',
  film: '05_Prompt_Engine_And_12Gate_Visual_QC/visual-qc/SKILL.md',
  koc: '04_Viral_KOC_And_Virtual_Influencer/koc-frame-qc/SKILL.md',
  product: '02_Commercial_FnB_Mixology_And_Product_Video/commercial-product-video-qc/SKILL.md',
} as const;
export async function prepareAiCutEvidence(options: {
  job: AiCutJob;
  evidence: AiCutEvidence;
  directory: string;
  settings: PromptAssistSettings;
  signal: AbortSignal;
  tooling: Pick<FfmpegToolchain, 'extractAiQcFrames'>;
  ffmpegDirectory: string;
  open(takeId: string, digest: string): Promise<{ absolutePath: string; close(): Promise<void> }>;
}) {
  const { job, evidence, directory, settings, signal, tooling, ffmpegDirectory } = options;
  const context = path.join(directory, 'context');
  await mkdir(context, { recursive: true });
  const skills: AiCutJob['skills'] = [],
    files: string[] = [],
    frames: AiCutJob['frames'] = [];
  for (const file of [AI_CUT_SKILLS.montage, AI_CUT_SKILLS.editor, AI_CUT_SKILLS[job.preset]]) {
    const data = await readFile(path.join(settings.skillsFolder, file));
    const relative = 'skills/' + file;
    await mkdir(path.dirname(path.join(context, relative)), { recursive: true });
    await writeFile(path.join(context, relative), data);
    skills.push({
      file: relative,
      sha256: createHash('sha256').update(data).digest('hex'),
      bytes: data.length,
    });
    files.push(relative);
  }
  const sources = [
    ...evidence.candidates
      .filter((t) => t.human !== 'Loại' && t.ai !== 'Loại')
      .map((t) => ({
        takeId: t.takeId,
        digest: t.digest,
        role: 'candidate' as const,
        times: undefined as number[] | undefined,
      })),
    ...evidence.continuity.map((c) => ({ ...c, times: [c.seconds] })),
  ];
  const continuity = [];
  const continuityOmissions = [...(evidence.continuityOmissions ?? [])];
  for (const [i, source] of sources.entries()) {
    signal.throwIfAborted();
    const relative = `t${String(i + 1)}`,
      dir = path.join(context, relative);
    try {
      await mkdir(dir, { recursive: true });
      const media = await options.open(source.takeId, source.digest);
      let times: number[];
      try {
        times = await tooling.extractAiQcFrames(
          ffmpegDirectory,
          media.absolutePath,
          dir,
          0,
          signal,
          {
            dense: source.role === 'candidate',
            ...(source.times ? { times: source.times } : {}),
          },
        );
      } finally {
        await media.close();
      }
      if (source.role !== 'candidate' && !times.length) throw new Error('AI_CUT_NO_EDGE_FRAME');
      const extracted = await Promise.all(
        times.map(async (seconds, index) => {
          const file = `${relative}/f${String(index + 1)}.jpg`;
          const data = await readFile(path.join(context, file));
          return {
            file,
            seconds,
            timecode: aiQcTimecode(seconds),
            sha256: createHash('sha256').update(data).digest('hex'),
            bytes: data.length,
            takeId: source.takeId,
            role: source.role,
          };
        }),
      );
      files.push(...extracted.map((frame) => frame.file));
      frames.push(...extracted);
      if (source.role !== 'candidate') {
        const { role, takeId, digest, seconds } = source;
        continuity.push({ role, takeId, digest, seconds });
      }
    } catch (error) {
      if (source.role === 'candidate' || signal.aborted) throw error;
      continuityOmissions.push({ role: source.role, reason: 'frame_unavailable' });
    }
  }
  return {
    evidence: {
      ...evidence,
      continuity,
      ...(continuityOmissions.length ? { continuityOmissions } : {}),
    },
    skills,
    files,
    frames,
  };
}
