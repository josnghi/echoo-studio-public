import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AiCutJob } from '../../contracts/src/ai-cut';
import { replacePromptFile } from './supplier-cli/prompt-assist-storage';

export const AI_CUT_DATA_DIRECTORY = 'ai-cut';

export class FileAiCutStorage {
  constructor(private readonly root: string) {
    mkdirSync(root, { recursive: true });
  }
  directory(id: string) {
    if (!/^aicut_[a-f0-9]{32}$/u.test(id)) throw new Error('INVALID_INPUT');
    const dir = path.join(this.root, id);
    mkdirSync(path.join(dir, 'context'), { recursive: true });
    return dir;
  }
  save(job: AiCutJob) {
    const file = path.join(this.directory(job.id), 'proposal.json');
    writeFileSync(file + '.tmp', JSON.stringify(job));
    replacePromptFile(file + '.tmp', file);
  }
  all(): AiCutJob[] {
    return readdirSync(this.root)
      .filter((n) => /^aicut_[a-f0-9]{32}$/u.test(n))
      .flatMap((id) => {
        try {
          return [
            JSON.parse(readFileSync(path.join(this.root, id, 'proposal.json'), 'utf8')) as AiCutJob,
          ];
        } catch {
          return [];
        }
      });
  }
}
