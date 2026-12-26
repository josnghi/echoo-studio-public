import { copyFile, mkdir, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  MAX_IMPORTED_SCENES,
  studioScriptV2DocumentSchema,
} from '../../../../packages/application/src/studio-script-import';
import { MAX_SHOTS_PER_SCENE } from '../../../../packages/contracts/src/studio';
import { ECHOO_SCRIPT_V2_PROMPT_VI } from '../../../../packages/contracts/src/studio-templates';
import { productionQcRisks } from './qc-risk';
import {
  PRESET_PRODUCER_SKILLS,
  PRODUCT_LESSON_RULES,
  promptLessonFile,
} from '../../../../packages/adapters/src/supplier-cli/prompt-assist-storage';
import { agyDialect, createSupplierCli } from '../../../../packages/adapters/src/supplier-cli';
import {
  OutboundPolicyError,
  requireOutboundPlan,
  type ProductionOutboundPlan,
  type ProductionOutboundStage,
} from '../../../../packages/adapters/src/supplier-cli/outbound-manifest';
import type { PromptAssistBatchHooks } from '../../../../packages/application/src/studio-prompt-assist';
import type { OutboundDispatchManifest } from '../../../../packages/contracts/src/production-run';
import type {
  PromptAssistPreset,
  PromptAssistSettings,
  PromptReferenceImage,
} from '../../../../packages/contracts/src/studio-prompt-assist';
import type {
  SupplierCliPort,
  SupplierCliRequest,
} from '../../../../packages/contracts/src/supplier-cli';

const filmSkills = '03_Cinematic_3D_Film_And_Series_Storytelling';
const briefSkills = ['creative-director', 'production-router'] as const;
const jpegReference = { mimeType: 'image/jpeg', longSidePixels: 1024 };
export const productionBriefTimeoutMs = 600_000;
const v2 = studioScriptV2DocumentSchema.shape;
const v2Scene = v2.scenes.element;
const briefJsonSchema = z.toJSONSchema(
  studioScriptV2DocumentSchema
    .extend({
      schema_version: z.literal('echoo-script-v2'),
      content: v2.content.strict(),
      scenes: z
        .array(
          v2Scene
            .extend({
              shots: z
                .array(v2Scene.shape.shots.element.extend({ qc_risks: productionQcRisks }).strict())
                .min(1)
                .max(MAX_SHOTS_PER_SCENE),
            })
            .strict(),
        )
        .min(1)
        .max(MAX_IMPORTED_SCENES),
    })
    .strict(),
  { io: 'input' },
);
const briefPrompt = [
  ECHOO_SCRIPT_V2_PROMPT_VI.replace('[VIẾT YÊU CẦU Ở ĐÂY]', 'Đọc yêu cầu trong context/brief.txt.'),
  'Đọc context/creative-director.md, context/production-router.md, context/preset-producer.md và context/preset-lessons.md. Tuân theo sổ bài học của preset khi chọn và mô tả hành động. Dùng Script v2 làm chuẩn đầu ra.',
  'Chỉ soạn kịch bản. Không tạo media hoặc thực hiện thao tác bên ngoài.',
  'Trong mỗi shot, qc_risks có tối đa 6 mục với kind là door, pour, eat, hand_prop, text hoặc other.',
  'Nếu biết thời điểm, thêm span với start_sec và end_sec tính từ đầu shot và nằm trong duration_sec.',
  'Sau khi áp dụng sổ bài học, ghi một mục có cấu trúc cho từng hành động rủi ro còn lại. Dùng qc_risks: [] khi không còn hành động rủi ro trong shot.',
].join('\n');

export async function productionBriefPlan(
  runtimeRoot: string,
  settings: PromptAssistSettings,
  brief: string,
  preset: PromptAssistPreset,
  requestId: string = randomUUID(),
) {
  const skillsRoot = await realpath(settings.skillsFolder);
  const lesson =
    promptLessonFile(skillsRoot, preset) ??
    (preset === 'product' ? PRODUCT_LESSON_RULES : undefined);
  if (!lesson) throw new Error('PRODUCTION_PRESET_LEDGER_MISSING');
  const skills = await Promise.all([
    ...briefSkills.map((skill) => realpath(path.join(skillsRoot, filmSkills, skill, 'SKILL.md'))),
    realpath(path.join(skillsRoot, PRESET_PRODUCER_SKILLS[preset])),
  ]);
  const ledgers = [await realpath(path.join(skillsRoot, lesson))];
  const contextDirectory = path.join(runtimeRoot, 'production-brief-' + randomUUID());
  const counts = { brief_text: 1, skills: skills.length, ledgers: ledgers.length };
  const plan: ProductionOutboundPlan = {
    runtimeRoot,
    contextDirectory,
    skillsRoot,
    skills,
    ledgers,
    references: [],
    manifest: { step: 'brief', categories: ['brief_text', 'skills', 'ledgers'], counts },
  };
  const request: SupplierCliRequest = {
    requestId,
    prompt: briefPrompt,
    context: {
      files: [
        ...briefSkills.map((skill) => skill + '.md'),
        'preset-producer.md',
        'preset-lessons.md',
      ],
      documents: [{ name: 'brief.txt', text: brief }],
    },
    responseFormat: 'json',
    jsonSchema: briefJsonSchema,
    timeoutMs: productionBriefTimeoutMs,
  };
  const stage: ProductionOutboundStage<SupplierCliRequest> = async (directory) => {
    await mkdir(directory);
    const close = () => rm(directory, { recursive: true, force: true });
    try {
      const sizes = await Promise.all(
        [...skills, ...ledgers].map(async (source, index) => {
          const destination = path.join(directory, request.context.files![index]!);
          await copyFile(source, destination);
          return (await stat(destination)).size;
        }),
      );
      const bytes = sizes.reduce(
        (sum, size) => sum + size,
        Buffer.byteLength(brief) +
          Buffer.byteLength(request.prompt) +
          Buffer.byteLength(JSON.stringify(briefJsonSchema)),
      );
      return { context: request, bytes, counts, references: [], close };
    } catch (error) {
      await close();
      throw error;
    }
  };
  return { plan, stage, requestId: request.requestId };
}

export function productionBriefSupplier(
  settings: PromptAssistSettings,
  directory: string,
): SupplierCliPort {
  return createSupplierCli({
    dialect: agyDialect,
    executablePath: settings.agyPath,
    contextRoot: directory,
    scratchRoot: directory,
  });
}

/** M09C resolves content and skill metadata before staging, then reports the actual request. */
export function productionPromptHooks(
  runtimeRoot: string,
  ownsReference: (source: NonNullable<PromptReferenceImage['source']>) => boolean,
  record: (manifest: OutboundDispatchManifest) => void,
): PromptAssistBatchHooks {
  let approvedPlans: Map<string, { source: string; ledger: boolean }>;
  let skillsRoot = '';
  let shotLimit = 0;
  return {
    selectImages: (images) => images.filter(({ source }) => source && ownsReference(source)),
    beforeStage: async ({ settings, files, images, shotCount }) => {
      skillsRoot = files.length ? await realpath(settings.skillsFolder) : '';
      approvedPlans = new Map(
        await Promise.all(
          files.map(
            async (file) =>
              [
                file,
                {
                  source: await realpath(path.join(skillsRoot, file)),
                  ledger: /ledger\.md$/iu.test(file),
                },
              ] as const,
          ),
        ),
      );
      const references = Array.from(
        new Map(
          images.flatMap(({ source }) =>
            source
              ? [
                  [
                    `${source.kind}:${source.id}:${source.sha256}`,
                    { ...jpegReference, contentOwned: ownsReference(source) },
                  ] as const,
                ]
              : [],
          ),
        ).values(),
      );
      if (references.some(({ contentOwned }) => !contentOwned))
        throw new Error('PRODUCTION_PROMPT_REFERENCE_SCOPE');
      const sources = [...approvedPlans.values()];
      shotLimit = shotCount;
      requireOutboundPlan(
        promptPlan(
          runtimeRoot,
          path.join(runtimeRoot, 'prompt-evidence'),
          skillsRoot,
          sources,
          references,
          shotCount,
        ),
      );
    },
    beforeDispatch: async ({ request, stage }) => {
      if (!stage?.contextDirectory) throw new OutboundPolicyError();
      const contextDirectory = stage.contextDirectory;
      const files = [...new Set(request.context.files ?? [])];
      const references = [],
        sources = [];
      for (const file of files) {
        const source = approvedPlans.get(file);
        if (source) sources.push(source);
        else if (file.endsWith('.jpg') && stage.images.some((image) => image.file === file)) {
          // The production stager transcodes all reference images to JPEG at a maximum of 1024 px.
          references.push({ ...jpegReference, contentOwned: true });
        } else throw new OutboundPolicyError();
      }
      const documents = request.context.documents ?? [];
      if (
        documents.length > shotLimit ||
        documents.some(({ name }) => !/^shot-[1-9]\d*\.json$/u.test(name))
      ) {
        throw new OutboundPolicyError();
      }
      const manifest = requireOutboundPlan(
        promptPlan(
          runtimeRoot,
          contextDirectory,
          skillsRoot,
          sources,
          references,
          documents.length,
        ),
      );
      const filesBytes = await Promise.all(
        files.map(async (file) => (await stat(path.join(contextDirectory, file))).size),
      );
      const textBytes = [
        request.prompt,
        request.context.text ?? '',
        ...documents.map(({ text }) => text),
      ].reduce((total, text) => total + Buffer.byteLength(text), 0);
      record({ ...manifest, bytes: filesBytes.reduce((total, bytes) => total + bytes, textBytes) });
    },
  };
}

function promptPlan(
  runtimeRoot: string,
  contextDirectory: string,
  skillsRoot: string,
  sources: readonly { source: string; ledger: boolean }[],
  references: ProductionOutboundPlan['references'],
  shotCount: number,
): ProductionOutboundPlan {
  const skills = sources.filter(({ ledger }) => !ledger).map(({ source }) => source);
  const ledgers = sources.filter(({ ledger }) => ledger).map(({ source }) => source);
  const counts: OutboundDispatchManifest['counts'] = { prompts: 1 };
  if (shotCount) counts.shot_facts = shotCount;
  if (references.length) counts.reference_images = references.length;
  if (skills.length) counts.skills = skills.length;
  if (ledgers.length) counts.ledgers = ledgers.length;
  return {
    runtimeRoot,
    contextDirectory,
    skillsRoot,
    skills,
    ledgers,
    references,
    manifest: {
      step: 'prompts',
      categories: Object.keys(counts) as OutboundDispatchManifest['categories'],
      counts,
    },
  };
}
