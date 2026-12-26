import { createHash } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import type {
  PromptImageVersion,
  PromptReferenceImage,
} from '../../contracts/src/studio-prompt-assist';
import type { FfmpegToolchain } from './media-tooling';

export const promptImageDigest = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');

export async function preparePromptEvidence(
  root: string,
  skillsFolder: string,
  skills: string[],
  references: PromptReferenceImage[],
  readReference: (source: NonNullable<PromptReferenceImage['source']>) => Promise<Uint8Array>,
  tooling: Pick<FfmpegToolchain, 'extractAiQcFrames'>,
  ffmpeg: string | null | undefined,
  signal: AbortSignal,
) {
  const directory = await mkdtemp(path.join(root, 'prompt-evidence-'));
  const context = path.join(directory, 'context');
  const close = () =>
    rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  try {
    await mkdir(context);
    const files: string[] = [];
    const diagnostics: string[] = [];
    const sourceRoot = skills.length ? await realpath(skillsFolder) : '';
    for (const file of skills) {
      signal.throwIfAborted();
      const source = await realpath(path.join(sourceRoot, file));
      const relative = path.relative(sourceRoot, source);
      if (relative.startsWith('..') || path.isAbsolute(relative))
        throw new Error('SKILL_OUTSIDE_FOLDER');
      const target = path.join(context, file);
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(source, target);
      files.push(file);
    }
    const images: PromptImageVersion[] = [];
    const staged = new Map<string, Pick<PromptImageVersion, 'file' | 'sha256' | 'bytes'>>();
    for (const [index, reference] of references.entries()) {
      signal.throwIfAborted();
      const { label, role, source } = reference;
      if (!source || !ffmpeg) {
        diagnostics.push(label + (source ? ' · Chưa cấu hình FFmpeg' : ' · Không tìm thấy ảnh'));
        continue;
      }
      try {
        const sourceKey = [source.kind, source.id, source.sha256].join(':');
        let image = staged.get(sourceKey);
        if (!image) {
          const bytes = await readReference(source);
          if (promptImageDigest(bytes) !== source.sha256) throw new Error('REFERENCE_CHANGED');
          const input = path.join(directory, 'image-input');
          const output = path.join(context, 'f1.jpg');
          const file = 'reference-' + String(index + 1) + '.jpg';
          await writeFile(input, bytes);
          await tooling.extractAiQcFrames(ffmpeg, input, context, 1, signal, { still: true });
          const jpeg = await readFile(output);
          await rename(output, path.join(context, file));
          image = { file, sha256: promptImageDigest(jpeg), bytes: jpeg.length };
          staged.set(sourceKey, image);
          files.push(file);
        }
        images.push({
          ...image,
          label,
          role,
          ...(reference.shotKey ? { shotKey: reference.shotKey } : {}),
        });
      } catch {
        signal.throwIfAborted();
        await rm(path.join(context, 'f1.jpg'), { force: true });
        diagnostics.push(label + ' · Ảnh không còn khả dụng hoặc không đọc được');
      }
    }
    return { directory, context, files, images, diagnostics, close };
  } catch (error) {
    await close();
    throw error;
  }
}
