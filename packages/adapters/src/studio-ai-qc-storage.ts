import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AiQcJob, AiQcKey } from '../../contracts/src/studio-ai-qc';

export const AI_QC_DATA_DIRECTORY = 'ai-qc';

const evaluationId = /^aiqc_[a-f0-9]{32}$/u;
const digest = /^[a-f0-9]{64}$/u;
/** Each evaluation owns new files. Admission and terminal result are written once, never replaced. */
export class FileAiQcStorage {
  public constructor(private readonly root: string) {
    mkdirSync(root, { recursive: true });
  }
  public directory(takeDigest: string, id: string) {
    if (!digest.test(takeDigest) || !evaluationId.test(id)) throw new Error('INVALID_INPUT');
    return path.join(this.root, takeDigest, id);
  }
  public admit(job: AiQcJob) {
    if (!job.takeDigest) throw new Error('AI_QC_TAKE_MISSING');
    const dir = this.directory(job.takeDigest, job.id);
    mkdirSync(path.join(dir, 'context'), { recursive: true });
    writeFileSync(path.join(dir, 'request.json'), JSON.stringify(job), { flag: 'wx' });
    return dir;
  }
  public complete(job: AiQcJob) {
    if (!job.takeDigest) return;
    writeFileSync(
      path.join(this.directory(job.takeDigest, job.id), 'evaluation.json'),
      JSON.stringify(job),
      { flag: 'wx' },
    );
  }
  public get(id: string): AiQcJob | null {
    if (!evaluationId.test(id)) throw new Error('INVALID_INPUT');
    for (const sha of readdirSync(this.root).filter((n) => digest.test(n))) {
      const dir = this.directory(sha, id);
      if (!existsSync(path.join(dir, 'request.json'))) continue;
      if (existsSync(path.join(dir, 'evaluation.json')))
        return JSON.parse(readFileSync(path.join(dir, 'evaluation.json'), 'utf8')) as AiQcJob;
      const job = JSON.parse(readFileSync(path.join(dir, 'request.json'), 'utf8')) as AiQcJob;
      return { ...job, state: 'failed', message: 'Lượt QC bị gián đoạn — bấm Đánh giá lại' };
    }
    return null;
  }
  public history(key: AiQcKey): AiQcJob[] {
    const jobs: AiQcJob[] = [];
    for (const sha of readdirSync(this.root).filter((n) => digest.test(n))) {
      for (const id of readdirSync(path.join(this.root, sha)).filter((n) => evaluationId.test(n))) {
        const job = this.get(id);
        if (job?.input.assetId === key.assetId && job.input.contentId === key.contentId)
          jobs.push(job);
      }
    }
    return jobs.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));
  }
  public async frame(id: string, file: string): Promise<Uint8Array | null> {
    if (!/^f(?:[1-9]|10)\.(?:jpg|png)$/u.test(file)) return null;
    const job = this.get(id);
    if (!job?.takeDigest || !job.frames.some((f) => f.file === file)) return null;
    return readFile(path.join(this.directory(job.takeDigest, id), 'context', file));
  }
}
