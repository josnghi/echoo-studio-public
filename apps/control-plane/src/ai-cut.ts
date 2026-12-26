import path from 'node:path';
import type { EchooRuntime } from './runtime';
import type { StudioAiQcService } from '../../../packages/application/src/studio-ai-qc';
import type { PromptAssistSettings } from '../../../packages/contracts/src/studio-prompt-assist';
import type { AiCutEvidence, AiCutJob } from '../../../packages/contracts/src/ai-cut';
import type {
  EditorLibraryAssemblyView,
  EditorLibraryShotView,
  FilmDocumentV1,
} from '../../../packages/contracts/src/studio-editor';
import { StudioAiCutService } from '../../../packages/application/src/ai-cut';
import { applyAiCut, cutRequired } from '../../../packages/application/src/ai-cut-editor';
import { createDraftEvidence } from './ai-draft-cut';
import {
  AI_CUT_DATA_DIRECTORY,
  FileAiCutStorage,
} from '../../../packages/adapters/src/ai-cut-storage';
import { prepareAiCutEvidence } from '../../../packages/adapters/src/ai-cut';
import { createAiQcSupplier } from '../../../packages/adapters/src/studio-ai-qc';
import { createSupplierRedactor } from '../../../packages/adapters/src/supplier-cli/runner';
import { planAiDraft } from '../../../packages/domain/src/ai-draft-cut';

export function createStudioAiCut(
  runtime: EchooRuntime,
  qc: StudioAiQcService,
  stateRoot: string,
  settings: () => PromptAssistSettings,
) {
  const drafts = createDraftEvidence(runtime, qc);
  const evidence = async (job: AiCutJob): Promise<AiCutEvidence> => {
    const library = runtime.store.editorLibrary(job.contentId);
    const shots = library.scenes.flatMap((s) =>
      s.shots
        .filter((shot) => !shot.archived)
        .map((shot) => ({ sceneOrder: s.sceneOrder, key: shot.key, shot, scene: s })),
    );
    const at = shots.findIndex(
      (s) => s.sceneOrder === job.shot.sceneOrder && s.key === job.shot.key,
    );
    const current = cutRequired(shots[at]),
      shot = current.shot;
    job.filmAssemblyId ??=
      library.filmAssemblies?.filter((f) => !f.archived && /^Nháp AI \d+$/u.test(f.title)).at(-1)
        ?.assemblyId ?? null;
    const film = library.filmAssemblies?.find(
      (f) => f.assemblyId === job.filmAssemblyId && !f.archived,
    );
    const filmDoc = film?.timelineId
      ? (runtime.store.editorRead({ kind: 'timeline', id: film.timelineId })?.data
          .document as FilmDocumentV1)
      : undefined;
    const chosen = (s: typeof current): EditorLibraryAssemblyView | undefined => {
      const scene =
        s.scene.assemblies.find((a) =>
          filmDoc?.refs.some((r) => r.pin.assemblyId === a.assemblyId),
        ) ?? s.scene.assemblies.find((a) => a.assemblyId === s.scene.owner?.activeAssemblyId);
      const block = scene?.blocks.find((b) => b.shotKey === s.key);
      return s.shot.assemblies.find(
        (a) => a.assemblyId === (block?.pin.assemblyId ?? s.shot.owner?.activeAssemblyId),
      );
    };
    const window = (
      sh: EditorLibraryShotView,
      a: EditorLibraryAssemblyView,
      edge: 'first' | 'last',
    ) => {
      const clips = [...a.clips].sort((a, b) => Number(a.startFrame) - Number(b.startFrame));
      const clip = edge === 'first' ? clips[0] : clips.at(-1);
      if (!clip) return { reason: 'no_chosen_window' } as const;
      const segment = runtime.store.editorRead({
        kind: 'segment',
        id: clip.segmentId,
        revision: clip.segmentRevision,
      })?.data.snapshot as
        | { timebase_num: number; timebase_den: number; source_id: string; asset_digest: string }
        | undefined;
      if (!segment) return { reason: 'segment_unavailable' } as const;
      const takeId = sh.segments.find(
        (s) => s.segmentId === clip.segmentId && s.sourceId === segment.source_id,
      )?.assetId;
      const generated = sh.takes.find(
        (t) => t.available && (t.assetId === takeId || t.source?.sourceId === segment.source_id),
      );
      const imported = library.importedSources?.find(
        (t) => t.sourceId === segment.source_id && t.hasVideo && !t.archivedAt,
      );
      const assetId = generated?.assetId ?? imported?.importedAssetId;
      if (!assetId || (generated?.sha256 ?? imported?.sha256) !== segment.asset_digest)
        return { reason: 'take_unavailable' } as const;
      const rate = segment.timebase_num / segment.timebase_den;
      return {
        takeId: assetId,
        digest: segment.asset_digest,
        start: Number(clip.sourceInPTS) * rate,
        end: Number(clip.sourceOutPTS) * rate,
        fps: a.fps ? a.fps.num / a.fps.den : 24,
      };
    };
    const candidates = [];
    const draftTakes = [];
    for (const take of shot.takes.filter((t) => t.available)) {
      const item = await drafts.take(job.contentId, take);
      if (item.unavailableReason) throw new Error('AI_CUT_PROBE_UNAVAILABLE');
      const facts = await runtime.application.studioAiQcTakeFacts({
        contentId: job.contentId,
        assetId: take.assetId,
        shot: { sceneOrder: job.shot.sceneOrder, shotId: shot.shotId ?? shot.key },
      });
      const latest = qc.latestCompleted({ contentId: job.contentId, assetId: take.assetId });
      candidates.push({
        takeId: take.assetId,
        digest: take.sha256,
        duration: item.duration,
        human: item.human,
        ai: item.ai,
        edges: item.edges,
        clear: item.clear,
        facts: {
          ...facts,
          promptSource: facts.jobId ? runtime.store.getStudioPromptSource(facts.jobId) : null,
          pass0: runtime.store.aiQcRepository().pass0(take.sha256),
        },
        findings: latest?.takeDigest === take.sha256 ? (latest.result?.findings ?? []) : [],
      });
      draftTakes.push(item);
    }
    const continuity: AiCutEvidence['continuity'] = [];
    const continuityOmissions: NonNullable<AiCutEvidence['continuityOmissions']> = [];
    for (const [index, role, edge] of [
      [at - 1, 'previous', 'last'],
      [at + 1, 'next', 'first'],
    ] as const) {
      const s = shots[index];
      if (!s) continue;
      try {
        const a = chosen(s);
        const w = a ? window(s.shot, a, edge) : { reason: 'no_chosen_window' as const };
        if (w.reason) {
          continuityOmissions.push({ role, reason: w.reason });
          continue;
        }
        continuity.push({
          role,
          takeId: w.takeId,
          digest: w.digest,
          seconds: edge === 'last' ? Math.max(w.start, w.end - 1 / w.fps) : w.start,
        });
      } catch {
        continuityOmissions.push({ role, reason: 'segment_unavailable' });
      }
    }
    let partA =
      planAiDraft([
        { ...job.shot, completed: false, targetSeconds: shot.targetSeconds, takes: draftTakes },
      ])[0] ?? null;
    const selected = chosen(current);
    if (selected?.clips.length) {
      const w = window(shot, selected, 'first');
      if (!w.reason) {
        partA = {
          ...job.shot,
          status: 'cut',
          assetId: w.takeId,
          inSeconds: w.start,
          outSeconds: w.end,
          reasons: ['Cửa sổ bản nháp hiện tại'],
        };
      }
    }
    if (!shot.targetSeconds) throw new Error('AI_CUT_EDITORIAL_DURATION_REQUIRED');
    return {
      shot: job.shot,
      editorialDuration: shot.targetSeconds,
      candidates,
      continuity,
      ...(continuityOmissions.length ? { continuityOmissions } : {}),
      partA,
    };
  };
  return new StudioAiCutService({
    storage: new FileAiCutStorage(path.join(stateRoot, AI_CUT_DATA_DIRECTORY)),
    settings,
    evidence,
    prepare: async (job, directory, config, signal) =>
      prepareAiCutEvidence({
        job,
        evidence: await evidence(job),
        directory,
        settings: config,
        signal,
        tooling: runtime.aiQcTools,
        ffmpegDirectory: cutRequired(runtime.store.getSystemSettings().ffmpegBinDirectory),
        open: async (takeId, digest) => {
          const stored = cutRequired(
            runtime.store.getAssetStorage(takeId) ??
              runtime.store.getImportedManagedAssetStorage(takeId),
          );
          if (stored.sha256 !== digest) throw new Error('AI_CUT_TAKE_CHANGED');
          const file = await runtime.assets.openManagedAsset(stored.internalRelativePath);
          try {
            if ((await file.sha256()) !== digest) throw new Error('AI_CUT_TAKE_CHANGED');
            return file;
          } catch (error) {
            await file.close();
            throw error;
          }
        },
      }),
    port: (config, directory, metrics) => createAiQcSupplier(config, directory, metrics, 512),
    apply: (job) => applyAiCut(runtime.store, drafts, job, cutRequired(job.proposal)),
    undo: async (job) => {
      await runtime.application.studioEditorRootCommand({
        schemaVersion: 1,
        actorKind: 'person',
        kind: 'undoAiDraft',
        commandId: `aicut_undo_${job.id}`,
        draftCommandId: cutRequired(job.application).commandId,
      });
    },
    redact: (text) =>
      createSupplierRedactor([stateRoot, settings().skillsFolder, settings().agyPath])(text),
  });
}
