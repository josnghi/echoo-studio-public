import { detectAgyPath } from './process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  readdirSync,
} from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { PromptAssistStorage } from '../../../application/src/studio-prompt-assist';
import type {
  PromptAssistPreset,
  PromptAssistSettings,
  StudioPromptAssistJob,
} from '../../../contracts/src/studio-prompt-assist';
import { createSupplierRedactor } from './runner';

export const DEFAULT_SKILLS_FOLDER = 'D:\\Application\\antigravity automate\\projects\\Skills';
export const PROMPT_ASSIST_DATA_DIRECTORY = 'prompt-assist';
const FILM = '03_Cinematic_3D_Film_And_Series_Storytelling';
export const PRODUCT_SKILL =
  '02_Commercial_FnB_Mixology_And_Product_Video/muse-ai-prompt-engine-and-raccord-qc';
const ledgers = {
  film: [
    '05_Prompt_Engine_And_12Gate_Visual_QC/prompt-engine-qc/references/prompt-lessons-ledger.md',
  ],
  koc: [
    '04_Viral_KOC_And_Virtual_Influencer/viral-koc-ai-producer/references/koc-lessons-ledger.md',
  ],
  product: [
    PRODUCT_SKILL + '/references/muse-ai-lessons-ledger.md',
    PRODUCT_SKILL + '/references/prompt-lessons-ledger.md',
    PRODUCT_SKILL + '/muse-ai-lessons-ledger.md',
  ],
} as const;
export function promptLessonFile(folder: string, preset: PromptAssistPreset) {
  return ledgers[preset].find((file) => existsSync(path.join(folder, file)));
}

export const PRODUCT_LESSON_RULES =
  '02_Commercial_FnB_Mixology_And_Product_Video/commercial-product-video-qc/references/sitcom-and-tiktok-prompt-laws.md';

export const PRESET_PRODUCER_SKILLS = {
  film: `${FILM}/cinematic-video-director-qc/SKILL.md`,
  koc: '04_Viral_KOC_And_Virtual_Influencer/viral-koc-ai-producer/SKILL.md',
  product: '02_Commercial_FnB_Mixology_And_Product_Video/lean-commercial-video-producer/SKILL.md',
} as const;

export const PROMPT_SKILL_FILES = {
  film: [
    '05_Prompt_Engine_And_12Gate_Visual_QC/prompt-engine-qc/SKILL.md',
    ...ledgers.film,
    `${FILM}/cinematic-video-director-qc/references/universal-rules.md`,
  ],
  product: [PRODUCT_SKILL + '/SKILL.md', PRODUCT_LESSON_RULES],
  koc: [PRESET_PRODUCER_SKILLS.koc, ...ledgers.koc],
} as const;
export async function promptSkillContext(
  settings: PromptAssistSettings,
  preset: PromptAssistPreset,
  model: string,
) {
  const productLedger =
    preset === 'product' ? promptLessonFile(settings.skillsFolder, preset) : undefined;
  const wanted = [
    ...PROMPT_SKILL_FILES[preset],
    ...(productLedger ? [productLedger] : []),
    ...(/omni/iu.test(model)
      ? [`${FILM}/shot-production/references/omni-1.2-flash.md`]
      : /veo/iu.test(model)
        ? [`${FILM}/cinematic-video-director-qc/references/veo.md`]
        : []),
    `${FILM}/cinematic-video-director-qc/standards/FLOW_CAPABILITY_PROFILE.md`,
  ];
  const files: string[] = [],
    missingFiles: string[] = [];
  for (const file of wanted) {
    try {
      if ((await stat(path.join(settings.skillsFolder, file))).isFile()) {
        files.push(file);
        continue;
      }
    } catch {
      /* Missing skill is advisory. */
    }
    missingFiles.push(file);
  }
  return { files, missingFiles };
}

/** Windows scanners may briefly hold the old JSON without delete sharing.
 * Retain atomic replacement and tolerate only that observed transient lock. */
export function replacePromptFile(
  source: string,
  destination: string,
  io: { rename(source: string, destination: string): void; wait(milliseconds: number): void } = {
    rename: renameSync,
    wait: (milliseconds) => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
    },
  },
) {
  for (let attempt = 0; ; attempt++) {
    try {
      io.rename(source, destination);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code !== 'EPERM' && code !== 'EBUSY') || attempt >= 6) throw error;
      io.wait(50);
    }
  }
}

/** Only this feature's non-secret settings and job logs, never CLI login/configuration. */
export class FilePromptAssistStorage implements PromptAssistStorage {
  private readonly settingsFile: string;
  private data: { settings: PromptAssistSettings; presets: Record<string, PromptAssistPreset> };
  public constructor(
    private readonly root: string,
    private readonly detect = detectAgy,
  ) {
    mkdirSync(root, { recursive: true });
    this.settingsFile = path.join(root, 'settings.json');
    this.data = existsSync(this.settingsFile)
      ? (JSON.parse(readFileSync(this.settingsFile, 'utf8')) as typeof this.data)
      : { settings: { skillsFolder: DEFAULT_SKILLS_FOLDER, agyPath: this.detect() }, presets: {} };
    if (!existsSync(this.settingsFile)) {
      this.saveSettings();
    }
  }
  public settings() {
    return { ...this.data.settings };
  }
  public setSettings(input: PromptAssistSettings) {
    this.data.settings = {
      skillsFolder: input.skillsFolder.trim(),
      agyPath: input.agyPath.trim() || this.detect(),
    };
    this.saveSettings();
    return this.settings();
  }
  public preset(projectId: string) {
    return this.data.presets[projectId] ?? 'film';
  }
  public setPreset(projectId: string, preset: PromptAssistPreset) {
    this.data.presets[projectId] = preset;
    this.saveSettings();
  }
  public context = promptSkillContext;
  public redact(text: string) {
    return createSupplierRedactor([
      this.data.settings.skillsFolder,
      this.data.settings.agyPath,
      this.root,
    ])(text);
  }
  public saveJob(job: StudioPromptAssistJob) {
    // Keep the supplier answer including unusable output, using the runner's established redaction.
    const redactor = createSupplierRedactor([
      this.data.settings.skillsFolder,
      this.data.settings.agyPath,
      this.root,
    ]);
    const safe = { ...job, rawSupplierText: redactor(job.rawSupplierText) };
    this.write(path.join(this.root, `${job.id}.json`), safe);
  }
  public readJob(id: string): StudioPromptAssistJob | null {
    const file = path.join(this.root, `${id}.json`);
    return existsSync(file)
      ? (JSON.parse(readFileSync(file, 'utf8')) as StudioPromptAssistJob)
      : null;
  }
  public latest(key: {
    projectId: string;
    contentId: string;
    shotId: string;
    repairQcJobId?: string | undefined;
  }): StudioPromptAssistJob | null {
    const jobs = readdirSync(this.root)
      .filter((name) => /^assist_[a-f0-9]{32}\.json$/u.test(name))
      .flatMap((name) => {
        try {
          const job = this.readJob(name.slice(0, -5));
          return job?.projectId === key.projectId &&
            job.contentId === key.contentId &&
            job.shotId === key.shotId &&
            job.repair?.qcJobId === key.repairQcJobId
            ? [job]
            : [];
        } catch {
          return [];
        }
      });
    return (
      jobs.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))[0] ??
      null
    );
  }
  private saveSettings() {
    this.write(this.settingsFile, this.data);
  }
  private write(file: string, data: unknown) {
    writeFileSync(`${file}.tmp`, JSON.stringify(data), 'utf8');
    replacePromptFile(`${file}.tmp`, file);
  }
}
export const detectAgy = detectAgyPath;
