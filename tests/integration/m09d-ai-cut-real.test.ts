import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { prepareAiCutEvidence } from '../../packages/adapters/src/ai-cut';
import { createAiQcSupplier } from '../../packages/adapters/src/studio-ai-qc';
import {
  FfmpegToolchain,
  createSpawnRunner,
  nodeMediaToolingFiles,
} from '../../packages/adapters/src/media-tooling';
import { AI_CUT_JSON_SCHEMA, type AiCutJob } from '../../packages/contracts/src/ai-cut';
import { aiCutPrompt, parseAiCut } from '../../packages/domain/src/ai-cut';
import { cutEvidence } from '../helpers/ai-cut';
import type { AiQcRunMetrics } from '../../packages/application/src/studio-ai-qc';
it.skipIf(process.env.ECHOO_AICUT_REAL !== '1')(
  'parses one real agy cut proposal from dense stamped short-fixture frames',
  async () => {
    const root = path.resolve('tmp/m09d-aicut-real', String(Date.now()));
    mkdirSync(root, { recursive: true });
    const ffmpeg = process.env.ECHOO_FFMPEG_DIR ?? 'D:\\Application\\ffmpeg\\bin';
    const settings = (
      JSON.parse(readFileSync(path.resolve('.echoo-data/prompt-assist/settings.json'), 'utf8')) as {
        settings: { skillsFolder: string; agyPath: string };
      }
    ).settings;
    const media = path.join(root, 'fixture.mp4');
    execFileSync(
      path.join(ffmpeg, 'ffmpeg.exe'),
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x180:rate=24:duration=4',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        media,
      ],
      { windowsHide: true },
    );
    const tooling = new FfmpegToolchain({
      runner: createSpawnRunner(),
      files: nodeMediaToolingFiles(path.join(root, 'tools')),
      now: () => new Date(),
    });
    expect((await tooling.check(ffmpeg)).state).toBe('ready');
    const evidence = cutEvidence();
    evidence.editorialDuration = 4;
    evidence.candidates[0]!.duration = 4;
    evidence.candidates[0]!.clear = [];
    evidence.candidates[0]!.facts = {
      ...evidence.candidates[0]!.facts,
      savedPrompt:
        'Synthetic test pattern with moving coloured shapes. Choose a continuous 2–4 second cut.',
    };
    const job = { id: 'aicut_' + '1'.repeat(32), preset: 'film' } as AiCutJob;
    const signal = new AbortController().signal;
    const prepared = await prepareAiCutEvidence({
      job,
      evidence,
      directory: root,
      settings,
      signal,
      tooling,
      ffmpegDirectory: ffmpeg,
      open: async () => ({ absolutePath: media, close: async () => undefined }),
    });
    expect(prepared.frames.map((f) => f.seconds)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]);
    const metrics: AiQcRunMetrics = { stagingMs: 0, startupMs: null, processingMs: null };
    const port = createAiQcSupplier(settings, root, metrics, 512);
    expect((await port.check()).state).toBe('ready');
    const result = await port.run(
      {
        requestId: job.id,
        prompt: aiCutPrompt(evidence),
        context: {
          files: prepared.files,
          documents: [
            {
              name: 'evidence.json',
              text: JSON.stringify({
                ...evidence,
                frames: prepared.frames,
                skills: prepared.skills,
              }),
            },
          ],
        },
        responseFormat: 'json',
        jsonSchema: AI_CUT_JSON_SCHEMA,
        timeoutMs: 600_000,
      },
      { signal },
    );
    expect(
      result.status,
      JSON.stringify({ error: result.error, diagnostics: result.diagnostics }),
    ).toBe('completed');
    const proposal = parseAiCut(
      result.json === undefined ? (result.text ?? '') : JSON.stringify(result.json),
      evidence,
    );
    expect(proposal.takeId).toBe('take_a');
    expect(proposal.outSec - proposal.inSec).toBeGreaterThanOrEqual(2);
    console.info('M09D real agy fixture', {
      status: result.status,
      window: [proposal.inSec, proposal.outSec],
      confidence: proposal.confidence,
      frames: prepared.frames.length,
      skills: prepared.skills.length,
      durationMs: result.durationMs,
      metrics,
    });
  },
  660_000,
);
