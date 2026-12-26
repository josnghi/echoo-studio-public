import type { AiCutJob, AiCutProposal } from '../../contracts/src/ai-cut';
import type { DraftBatchPort } from '../../contracts/src/ai-draft-cut';
import {
  EditorError,
  type EditorAssemblyPin,
  type EditorCommandResult,
  type EditorLibraryView,
  type EditorOperation,
  type FilmDocumentV1,
  type TimelineDocumentV1,
} from '../../contracts/src/studio-editor';
import type { DraftEvidencePort, DraftTakeEvidence } from './ai-draft-cut';
import { AiDraftCutService } from './ai-draft-cut';
import { editorSha256 } from '../../domain/src/editor-canonical';
import { timelineExtent } from '../../domain/src/editor';
import { applyFilmOperations } from '../../domain/src/editor-film';

export function cutRequired<T>(value: T | undefined | null): T {
  if (value == null) throw new EditorError('EDITOR_NOT_FOUND');
  return value;
}
export async function applyAiCut(
  port: DraftBatchPort,
  evidence: DraftEvidencePort,
  job: AiCutJob,
  p: AiCutProposal,
): Promise<EditorCommandResult> {
  const commandId = `aicut_apply_${job.id}`;
  const library = cutRequired(port.editorLibrary?.(job.contentId));
  const scene = cutRequired(library.scenes.find((s) => s.sceneOrder === job.shot.sceneOrder));
  const shot = cutRequired(scene.shots.find((s) => s.key === job.shot.key && !s.archived));
  const take = cutRequired(shot.takes.find((t) => t.available && t.assetId === p.takeId));
  const item = await evidence.take(job.contentId, take);
  if (!job.filmAssemblyId) {
    const output =
      library.scenes.flatMap((s) =>
        s.shots.flatMap((sh) =>
          sh.assemblies.filter((a) => !a.archived && a.assemblyId === sh.owner?.activeAssemblyId),
        ),
      )[0]?.timelineId ?? shot.assemblies.find((a) => !a.archived && a.timelineId)?.timelineId;
    const aspect = job.evidence?.candidates.find((t) => t.takeId === p.takeId)?.facts.context.fixed
      .aspectRatio;
    const document = output
      ? (port.editorRead({ kind: 'timeline', id: output })?.data.document as TimelineDocumentV1)
      : null;
    return new AiDraftCutService(port, evidence).create(
      {
        schemaVersion: 1,
        actorKind: 'person',
        kind: 'createAiDraft',
        commandId,
        contentId: job.contentId,
        output: document?.output ?? {
          presetId:
            aspect === '16:9'
              ? 'content_landscape'
              : aspect === '1:1'
                ? 'content_square'
                : 'content_vertical',
          presetVersion: 1,
          width: aspect === '16:9' ? 1920 : 1080,
          height: aspect === '16:9' ? 1080 : aspect === '1:1' ? 1080 : 1920,
          fps: { num: 30, den: 1 },
          sampleRate: 48000,
          quantization: 'first_frame_at_or_after',
        },
      },
      'ai-cut',
      { shot: job.shot, proposal: p },
    );
  }
  return applyAiCutToFilm(port, job, p, item, library, /^Nháp AI \d+$/u);
}

type FilmCutJob = Pick<AiCutJob, 'id' | 'contentId' | 'shot' | 'filmAssemblyId'>;
type FilmCutBatch = { commandId: string; document: FilmDocumentV1; operations: EditorOperation[] };

function applyAiCutToFilm(
  port: DraftBatchPort,
  job: FilmCutJob,
  p: AiCutProposal,
  item: DraftTakeEvidence,
  library: EditorLibraryView,
  title: RegExp,
  batch?: FilmCutBatch,
): EditorCommandResult {
  const commandId = batch
    ? `aicut_apply_${editorSha256([batch.commandId, job.id])}`
    : `aicut_apply_${job.id}`;
  const scene = cutRequired(library.scenes.find((s) => s.sceneOrder === job.shot.sceneOrder));
  const shot = cutRequired(scene.shots.find((s) => s.key === job.shot.key && !s.archived));
  const take = cutRequired(shot.takes.find((t) => t.available && t.assetId === p.takeId));
  const film = cutRequired(
    library.filmAssemblies?.find(
      (f) => f.assemblyId === job.filmAssemblyId && !f.archived && title.test(f.title),
    ),
  );
  const filmTimelineId = cutRequired(film.timelineId);
  const filmHead = cutRequired(port.editorRead({ kind: 'timeline', id: filmTimelineId }));
  const filmDoc = batch?.document ?? (filmHead.data.document as FilmDocumentV1);
  const oldScene = scene.assemblies.find((a) =>
    filmDoc.refs.some((r) => r.pin.assemblyId === a.assemblyId),
  );
  const oldRef = filmDoc.refs.find((r) => r.pin.assemblyId === oldScene?.assemblyId);
  const oldShot = oldScene?.blocks.find((b) => b.shotKey === job.shot.key);
  const probe = cutRequired(item.probe),
    video = cutRequired(probe.streams.find((s) => s.kind === 'video'));
  const fps = video.fps ? video.fps.num / video.fps.den : video.timebase.den / video.timebase.num;
  const rate = video.timebase.den / video.timebase.num;
  const start = Math.ceil(p.inSec * fps - 1e-7) / fps,
    end = Math.floor(p.outSec * fps + 1e-7) / fps;
  if (end - start < 2) throw new Error('AI_CUT_TOO_SHORT_AFTER_QUANTIZATION');
  return port.editorDraftBatch(
    {
      schemaVersion: 1,
      actorKind: 'person',
      kind: 'applyAiCut',
      commandId,
      contentId: job.contentId,
      proposalId: job.id,
    },
    (editor) => {
      if (
        editor.editorRead({ kind: 'timeline', id: filmTimelineId })?.revision !== filmHead.revision
      )
        throw new EditorError('EDITOR_REVISION_CONFLICT');
      const base = { schemaVersion: 1 as const, actorKind: 'person' as const };
      const id = (label: string) => `${label}_${editorSha256([commandId, label]).slice(0, 40)}`;
      const ensureOwner = (scope: 'shot' | 'scene') => {
        const existing = scope === 'shot' ? shot.owner : scene.owner;
        if (existing) return existing.ownerId;
        const ownerId = id(scope + '_owner');
        editor.editorCreate(
          {
            ...base,
            kind: 'owner',
            commandId: id(scope + '_owner_create'),
            id: ownerId,
            expectedRevision: 0,
            workspaceId: cutRequired(library.workspaceId),
            contentId: job.contentId,
            scope,
            sceneOrder: scene.sceneOrder,
            shotId: scope === 'shot' ? shot.shotId : null,
          },
          'ai-cut',
        );
        return ownerId;
      };
      const ownerId = ensureOwner('shot');
      const owner = () => cutRequired(editor.editorRead({ kind: 'owner', id: ownerId }));
      let sourceId = item.sourceId;
      if (!sourceId) {
        sourceId = id('source');
        if (!editor.editorRegisterProbedSource) throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
        editor.editorRegisterProbedSource(
          {
            ...base,
            kind: 'generatedSource',
            commandId: id('register'),
            id: sourceId,
            expectedRevision: 0,
            workspaceId: cutRequired(library.workspaceId),
            ownerId,
            assetId: take.assetId,
            sha256: take.sha256,
            probe,
          },
          'ai-cut',
        );
      }
      const segmentId = id('segment');
      editor.editorCreate(
        {
          ...base,
          kind: 'segment',
          commandId: id('segment_create'),
          id: segmentId,
          expectedRevision: 0,
          ownerId,
          sourceId,
          probeProfileDigest: probe.profileDigest,
          sha256: take.sha256,
          inPTS: String(Math.ceil(start * rate - 1e-7)),
          outPTS: String(Math.floor(end * rate + 1e-7)),
          timebase: video.timebase,
          streams: probe.streams.map((s) => s.index),
        },
        'ai-cut',
      );
      const created = cutRequired(
        editor.editorRootCommand(
          {
            ...base,
            kind: 'createShotAssemblyFromSegments',
            commandId: id('shot_create'),
            ownerId,
            expectedOwnerRevision: owner().revision,
            title: 'AI đề xuất · Shot',
            output: filmDoc.output,
            segments: [{ segmentId, segmentRevision: 1 }],
          },
          'ai-cut',
        ).shotAssembly,
      );
      const pin: EditorAssemblyPin = {
        assemblyId: created.assemblyId,
        assemblyRevision: 1,
        timelineId: created.timelineId,
        timelineRevision: created.timelineRevision,
      };
      // Completed Shots remain completed, now with the explicitly accepted revision.
      if (shot.owner?.activeAssemblyId)
        editor.editorRootCommand(
          {
            ...base,
            kind: 'setActiveAssembly',
            commandId: id('shot_active'),
            ownerId,
            expectedOwnerRevision: owner().revision,
            assemblyId: pin.assemblyId,
            expectedAssemblyRevision: 1,
          },
          'ai-cut',
        );
      const sceneOwnerId = ensureOwner('scene');
      let newPin: EditorAssemblyPin;
      if (oldRef && oldShot) {
        const copy = cutRequired(
          editor.editorRootCommand(
            {
              ...base,
              kind: 'duplicateAssembly',
              commandId: id('scene_copy'),
              ownerId: sceneOwnerId,
              expectedOwnerRevision: cutRequired(
                editor.editorRead({ kind: 'owner', id: sceneOwnerId }),
              ).revision,
              title: 'Nháp AI · Cảnh · điểm cắt AI',
              source: {
                assemblyId: oldRef.pin.assemblyId,
                timelineId: oldRef.pin.timelineId,
                timelineRevision: oldRef.pin.timelineRevision,
              },
            },
            'ai-cut',
          ).shotAssembly,
        );
        const head = cutRequired(editor.editorRead({ kind: 'timeline', id: copy.timelineId }));
        const doc = head.data.document as TimelineDocumentV1;
        const group = cutRequired(
          doc.compositionGroups.find((g) => g.childAssemblyId === oldShot.pin.assemblyId),
        );
        const edited = editor.editorCommand(
          {
            ...base,
            commandId: id('scene_edit'),
            timelineId: copy.timelineId,
            expectedTimelineRevision: head.revision,
            expectedHistoryCursorId: head.data.history_cursor_id as string | null,
            operations: [
              {
                kind: 'updateFromShot',
                compositionGroupId: group.id,
                oldChild: oldShot.pin,
                newChild: pin,
                ripple: {
                  rippleTrackIds: doc.tracks.map((t) => t.id),
                  linkedClipIds: doc.clips.map((c) => c.id),
                  reservedMarkerIds: doc.markers.filter((m) => m.reservesTime).map((m) => m.id),
                },
              },
            ],
          },
          'ai-cut',
        );
        newPin = {
          assemblyId: copy.assemblyId,
          assemblyRevision: 1,
          timelineId: copy.timelineId,
          timelineRevision: edited.revision,
        };
      } else {
        const assemblyId = id('scene'),
          timelineId = id('scene_timeline');
        editor.editorCreate(
          {
            ...base,
            kind: 'assembly',
            commandId: id('scene_create'),
            id: assemblyId,
            expectedRevision: 0,
            ownerId: sceneOwnerId,
            expectedOwnerRevision: cutRequired(
              editor.editorRead({ kind: 'owner', id: sceneOwnerId }),
            ).revision,
            title: 'Nháp AI · Cảnh · điểm cắt AI',
          },
          'ai-cut',
        );
        editor.editorCreate(
          {
            ...base,
            kind: 'timeline',
            commandId: id('scene_timeline_create'),
            id: timelineId,
            expectedRevision: 0,
            assemblyId,
            expectedAssemblyRevision: 1,
            document: {
              schemaVersion: 1,
              output: filmDoc.output,
              tracks: [],
              clips: [],
              linkedGroups: [],
              compositionGroups: [],
              transitions: [],
              markers: [],
              ducking: [],
            },
          },
          'ai-cut',
        );
        let frame = 0n,
          order = 0;
        const operations: EditorOperation[] = scene.shots.flatMap((s) => {
          const child =
            s.key === shot.key ? pin : oldScene?.blocks.find((b) => b.shotKey === s.key)?.pin;
          if (!child) return [];
          const document = cutRequired(
            editor.editorRead({
              kind: 'timeline',
              id: child.timelineId,
              revision: child.timelineRevision,
            }),
          ).data.document as TimelineDocumentV1;
          const operation: EditorOperation = {
            kind: 'insertAssemblyRevision',
            child,
            destinationFrame: String(frame),
            targetTracks: document.tracks.map((t) => ({ childTrackId: t.id, order: order++ })),
          };
          frame += timelineExtent(document);
          return [operation];
        });
        const edited = editor.editorCommand(
          {
            ...base,
            commandId: id('scene_fill'),
            timelineId,
            expectedTimelineRevision: 1,
            expectedHistoryCursorId: null,
            operations,
          },
          'ai-cut',
        );
        newPin = { assemblyId, assemblyRevision: 1, timelineId, timelineRevision: edited.revision };
      }
      editor.editorRootCommand(
        {
          ...base,
          kind: 'setActiveAssembly',
          commandId: id('scene_active'),
          ownerId: sceneOwnerId,
          expectedOwnerRevision: cutRequired(editor.editorRead({ kind: 'owner', id: sceneOwnerId }))
            .revision,
          assemblyId: newPin.assemblyId,
          expectedAssemblyRevision: 1,
        },
        'ai-cut',
      );
      const placeholder = filmDoc.markers.find(
        (m) => !m.archived && m.reservesTime && m.sceneOrder === scene.sceneOrder,
      );
      const nextRef = filmDoc.refs.find((r) =>
        library.scenes.some(
          (s) =>
            s.sceneOrder > scene.sceneOrder &&
            s.assemblies.some((a) => a.assemblyId === r.pin.assemblyId),
        ),
      );
      const filmEnd = filmDoc.refs.reduce((n, r) => {
        const doc = cutRequired(
          editor.editorRead({
            kind: 'timeline',
            id: r.pin.timelineId,
            revision: r.pin.timelineRevision,
          }),
        ).data.document as TimelineDocumentV1;
        const at = BigInt(r.startFrame) + timelineExtent(doc);
        return at > n ? at : n;
      }, 0n);
      const filmOperation: EditorOperation = oldRef
        ? { kind: 'replaceSceneRef', refId: oldRef.refId, oldPin: oldRef.pin, newPin }
        : placeholder
          ? {
              kind: 'replaceFilmPlaceholder',
              markerId: placeholder.id,
              refId: id('film_ref'),
              pin: newPin,
            }
          : {
              kind: 'insertSceneRef',
              refId: id('film_ref'),
              pin: newPin,
              startFrame: nextRef?.startFrame ?? String(filmEnd),
            };
      // Keep Scene edits visible to the next cut, including a second cut in the same Scene.
      // Stage the matching Film operations in memory for one Film revision at group commit.
      if (batch) {
        const readScene = (pin: EditorAssemblyPin) =>
          cutRequired(
            editor.editorRead({
              kind: 'timeline',
              id: pin.timelineId,
              revision: pin.timelineRevision,
            }),
          ).data.document as TimelineDocumentV1;
        const unexpectedAudioOperation = () => {
          throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
        };
        batch.document = applyFilmOperations(
          batch.document,
          [filmOperation],
          readScene,
          unexpectedAudioOperation,
          unexpectedAudioOperation,
        ).document;
        batch.operations.push(filmOperation);
      }
      const changed = batch
        ? {
            revision: filmHead.revision,
            historyCursorId: filmHead.data.history_cursor_id as string | null,
          }
        : editor.editorCommand(
            {
              ...base,
              commandId: id('film_edit'),
              timelineId: filmTimelineId,
              expectedTimelineRevision: filmHead.revision,
              expectedHistoryCursorId: filmHead.data.history_cursor_id as string | null,
              operations: [filmOperation],
            },
            'ai-cut',
          );
      return {
        ...base,
        commandId,
        kind: 'applyAiCut',
        id: film.assemblyId,
        revision: changed.revision,
        historyCursorId: changed.historyCursorId,
        allocated: [],
        shotAssembly: created,
        filmAssembly: {
          ownerId: cutRequired(library.filmOwner?.ownerId),
          assemblyId: film.assemblyId,
          timelineId: filmTimelineId,
          timelineRevision: changed.revision,
        },
      };
    },
    'ai-cut',
  );
}

export type ProductionFilmCut = {
  id: string;
  shot: AiCutJob['shot'];
  digest: string;
  proposal: AiCutProposal;
};

/** Read candidate evidence first, then apply every selected proposal in one undoable editor batch. */
export async function applyProductionFilmCuts(
  port: DraftBatchPort,
  evidence: DraftEvidencePort,
  input: {
    commandId: string;
    contentId: string;
    filmAssemblyId: string;
    timelineId: string;
    expectedRevision: number;
    cuts: readonly ProductionFilmCut[];
    commit(write: () => EditorCommandResult): EditorCommandResult;
  },
): Promise<EditorCommandResult> {
  const library = cutRequired(port.editorLibrary?.(input.contentId));
  const prepared = await Promise.all(
    input.cuts.map(async (cut) => {
      const shot = cutRequired(
        library.scenes
          .find(({ sceneOrder }) => sceneOrder === cut.shot.sceneOrder)
          ?.shots.find(({ key, archived }) => key === cut.shot.key && !archived),
      );
      const take = cutRequired(
        shot.takes.find(
          ({ assetId, sha256, available }) =>
            available && assetId === cut.proposal.takeId && sha256 === cut.digest,
        ),
      );
      const item = await evidence.take(input.contentId, take);
      if (item.sha256 !== cut.digest || cut.proposal.outSec > item.duration)
        throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
      return { cut, item: { ...item, sourceId: item.sourceId ?? take.source?.sourceId ?? null } };
    }),
  );
  return input.commit(() =>
    port.editorDraftBatch(
      {
        schemaVersion: 1,
        actorKind: 'person',
        kind: 'applyAiCut',
        commandId: input.commandId,
        contentId: input.contentId,
        proposalId: input.commandId,
      },
      (editor) => {
        const head = editor.editorRead({ kind: 'timeline', id: input.timelineId });
        if (head?.revision !== input.expectedRevision)
          throw new EditorError('EDITOR_REVISION_CONFLICT');
        const batch: FilmCutBatch = {
          commandId: input.commandId,
          document: head.data.document as FilmDocumentV1,
          operations: [],
        };
        const scoped: DraftBatchPort = {
          ...editor,
          editorDraftBatch: (_command, apply) => apply(editor),
        };
        let result: EditorCommandResult | undefined;
        for (const { cut, item } of prepared) {
          const current = cutRequired(editor.editorLibrary?.(input.contentId));
          result = applyAiCutToFilm(
            scoped,
            {
              id: cut.id,
              contentId: input.contentId,
              shot: cut.shot,
              filmAssemblyId: input.filmAssemblyId,
            },
            cut.proposal,
            item,
            current,
            /^Nháp sản xuất \d+$/u,
            batch,
          );
        }
        const latest = cutRequired(result);
        const changed = editor.editorCommand(
          {
            schemaVersion: 1,
            actorKind: 'person',
            commandId: `production_film_edit_${editorSha256(input.commandId)}`,
            timelineId: head.id,
            expectedTimelineRevision: head.revision,
            expectedHistoryCursorId: head.data.history_cursor_id as string | null,
            operations: batch.operations,
          },
          input.commandId,
        );
        return {
          ...latest,
          commandId: input.commandId,
          revision: changed.revision,
          historyCursorId: changed.historyCursorId,
          filmAssembly: { ...cutRequired(latest.filmAssembly), timelineRevision: changed.revision },
        };
      },
      input.commandId,
    ),
  );
}
