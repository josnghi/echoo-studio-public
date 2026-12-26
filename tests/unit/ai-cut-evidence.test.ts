import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { prepareAiCutEvidence, AI_CUT_SKILLS } from '../../packages/adapters/src/ai-cut';
import { validateSupplierRequest } from '../../packages/adapters/src/supplier-cli/runner';
import type { AiCutJob } from '../../packages/contracts/src/ai-cut';
import { cutEvidence } from '../helpers/ai-cut';
it('stages all eligible takes, labelled timestamps, continuity boundaries and call-time preset skills', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-cut-evidence-'));
  try {
    const skillsFolder = path.join(root, 'skills');
    for (const file of [AI_CUT_SKILLS.montage, AI_CUT_SKILLS.editor, AI_CUT_SKILLS.koc]) {
      mkdirSync(path.dirname(path.join(skillsFolder, file)), { recursive: true });
      writeFileSync(path.join(skillsFolder, file), 'skill version 1');
    }
    const evidence = cutEvidence();
    evidence.candidates.push(
      { ...evidence.candidates[0]!, takeId: 'take_b' },
      { ...evidence.candidates[0]!, takeId: 'excluded', human: 'Loại' },
    );
    evidence.continuity = [
      { role: 'previous', takeId: 'previous', digest: 'b'.repeat(64), seconds: 7.9 },
      { role: 'next', takeId: 'next', digest: 'c'.repeat(64), seconds: 2 },
    ];
    const opened: string[] = [],
      closed: string[] = [],
      modes: unknown[] = [];
    const options = {
      job: { preset: 'koc' } as AiCutJob,
      evidence,
      directory: path.join(root, 'run'),
      settings: { skillsFolder, agyPath: '' },
      signal: new AbortController().signal,
      ffmpegDirectory: 'fixture',
      open: async (id: string) => {
        opened.push(id);
        return {
          absolutePath: id,
          close: async () => {
            closed.push(id);
          },
        };
      },
      tooling: {
        extractAiQcFrames: async (
          _dir: string,
          _media: string,
          out: string,
          _count: number,
          _signal: AbortSignal,
          cut?: { times?: number[]; dense?: boolean },
        ) => {
          modes.push(cut);
          const times = cut?.times ?? [0, 0.5, 1];
          for (const [i, time] of times.entries())
            await writeFile(path.join(out, `f${String(i + 1)}.jpg`), Buffer.from(String(time)));
          return times;
        },
      },
    };
    const result = await prepareAiCutEvidence(options);
    expect(opened).toEqual(['take_a', 'take_b', 'previous', 'next']);
    expect(closed).toEqual(opened);
    expect(modes).toEqual([
      { dense: true },
      { dense: true },
      { dense: false, times: [7.9] },
      { dense: false, times: [2] },
    ]);
    expect(
      result.frames.filter((f) => f.role === 'candidate').map((f) => [f.takeId, f.seconds]),
    ).toEqual([
      ['take_a', 0],
      ['take_a', 0.5],
      ['take_a', 1],
      ['take_b', 0],
      ['take_b', 0.5],
      ['take_b', 1],
    ]);
    expect(result.skills).toHaveLength(3);
    expect(result.skills[2]!.file).toContain('koc-frame-qc');
    expect(result.evidence.continuity).toEqual(evidence.continuity);
    writeFileSync(path.join(skillsFolder, AI_CUT_SKILLS.editor), 'skill version 2');
    const second = await prepareAiCutEvidence({
      ...options,
      directory: path.join(root, 'run2'),
      open: async (id) => {
        if (id === 'next') throw new Error('fixture neighbour is missing');
        return options.open(id);
      },
    });
    expect(second.skills[1]!.sha256).not.toBe(result.skills[1]!.sha256);
    expect(second.evidence.continuity).toEqual([evidence.continuity[0]]);
    expect(second.evidence.continuityOmissions).toEqual([
      { role: 'next', reason: 'frame_unavailable' },
    ]);
    expect(second.frames.map((frame) => frame.role)).toEqual([
      'candidate',
      'candidate',
      'candidate',
      'candidate',
      'candidate',
      'candidate',
      'previous',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('allows dense evidence past the prompt default count while retaining default runner validation', () => {
  const request = {
    requestId: 'cut',
    prompt: 'Inspect frames',
    context: { files: Array.from({ length: 40 }, (_, i) => `t1/f${String(i + 1)}.jpg`) },
    responseFormat: 'json' as const,
    timeoutMs: 600_000,
  };
  expect(() => validateSupplierRequest(request)).toThrow('supplier_request_invalid');
  expect(validateSupplierRequest(request, 512)).toHaveLength(40);
});
