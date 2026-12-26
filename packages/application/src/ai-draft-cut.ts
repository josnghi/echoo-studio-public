import type { FilmDocumentV1 } from '../../contracts/src/studio-editor';
import {
  EditorError,
  type EditorProbe,
  type EditorRootCommand,
  type EditorAssemblyPin,
  type EditorCommandResult,
  type EditorLibraryTakeView,
  type EditorLibraryView,
  type StudioEditorPersistencePort,
  type TimelineDocumentV1,
} from '../../contracts/src/studio-editor';
import type { DraftBatchPort } from '../../contracts/src/ai-draft-cut';
import type { DraftTake } from '../../domain/src/ai-draft-cut';
import { planAiDraft } from '../../domain/src/ai-draft-cut';
import { editorSha256 } from '../../domain/src/editor-canonical';
import { timelineExtent } from '../../domain/src/editor';
import { removeFilmBlock } from '../../contracts/src/film-block';
import type { AiCutProposal, AiCutShotKey } from '../../contracts/src/ai-cut';
function draftRequired<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new EditorError('EDITOR_NOT_FOUND');
  return value;
}
export type DraftTakeEvidence = DraftTake & {
  probe: EditorProbe | null;
  sourceId: string | null;
  sha256: string;
};
export type DraftEvidencePort = {
  take(contentId: string, take: EditorLibraryTakeView): Promise<DraftTakeEvidence>;
};
type Command = Extract<
  EditorRootCommand,
  {
    kind: 'createAiDraft';
  }
>;
const identity = (library: EditorLibraryView) =>
  editorSha256({ scenes: library.scenes, films: library.filmAssemblies ?? [] });
/** One application operation shared by the UI and any future transport. Only local metadata/probes. */
export class AiDraftCutService {
  constructor(
    private readonly port: DraftBatchPort,
    private readonly evidence: DraftEvidencePort,
  ) {}
  public async create(
    input: Command,
    correlationId: string,
    suggested?: { shot: AiCutShotKey; proposal: AiCutProposal },
  ): Promise<EditorCommandResult> {
    const library = this.port.editorLibrary?.(input.contentId);
    if (!library) throw new EditorError('EDITOR_NOT_FOUND');
    const evidence = new Map<string, DraftTakeEvidence>();
    const shots = [];
    for (const scene of library.scenes)
      for (const shot of scene.shots.filter((s) => !s.archived)) {
        const completed =
          !(suggested?.shot.sceneOrder === scene.sceneOrder && suggested.shot.key === shot.key) &&
          shot.assemblies.some((a) => !a.archived && a.assemblyId === shot.owner?.activeAssemblyId);
        const takes: DraftTakeEvidence[] = [];
        if (!completed)
          for (const take of shot.takes.filter((t) => t.available)) {
            const item = await this.evidence.take(input.contentId, take);
            evidence.set(take.assetId, item);
            takes.push(item);
          }
        shots.push({
          sceneOrder: scene.sceneOrder,
          key: shot.key,
          completed,
          targetSeconds: shot.targetSeconds,
          takes,
        });
      }
    const plan = planAiDraft(shots);
    if (suggested) {
      const row = plan.find(
        (p) => p.sceneOrder === suggested.shot.sceneOrder && p.key === suggested.shot.key,
      );
      if (!row || !evidence.has(suggested.proposal.takeId))
        throw new EditorError('EDITOR_NOT_FOUND');
      Object.assign(row, {
        status: 'cut',
        assetId: suggested.proposal.takeId,
        inSeconds: suggested.proposal.inSec,
        outSeconds: suggested.proposal.outSec,
        reasons: suggested.proposal.reasons,
      });
    }
    // Quantize inwards to the actual source grid before writing or displaying the plan.
    for (const p of plan)
      if (p.status === 'cut' && p.assetId) {
        const video = draftRequired(
          draftRequired(draftRequired(evidence.get(p.assetId)).probe).streams.find(
            (s) => s.kind === 'video',
          ),
        );
        const rate = video.timebase.den / video.timebase.num;
        if (video.fps) {
          const fps = video.fps.num / video.fps.den;
          p.inSeconds = Math.ceil(draftRequired(p.inSeconds) * fps - 1e-7) / fps;
          p.outSeconds = Math.floor(draftRequired(p.outSeconds) * fps + 1e-7) / fps;
        }
        p.inSeconds = Math.max(0, Math.ceil(draftRequired(p.inSeconds) * rate - 1e-7) / rate);
        p.outSeconds = Math.floor(draftRequired(p.outSeconds) * rate + 1e-7) / rate;
        if (p.outSeconds - p.inSeconds < 2) {
          p.status = 'manual';
          p.reasons.push('cần chọn tay: cửa sổ sau lượng tử hoá dưới 2 s');
        }
      }
    if (!plan.some((p) => p.status === 'cut' || p.status === 'completed'))
      return {
        schemaVersion: 1,
        commandId: input.commandId,
        kind: input.kind,
        id: input.contentId,
        revision: 1,
        historyCursorId: null,
        allocated: [],
        draftCut: { title: 'Chưa có take để dựng nháp', shots: plan },
      };
    return this.port.editorDraftBatch(
      input,
      (editor) => {
        const current = draftRequired(editor.editorLibrary?.(input.contentId));
        if (identity(current) !== identity(library))
          throw new EditorError('EDITOR_REVISION_CONFLICT');
        const child = (kind: string, key: unknown) =>
          `${kind}_${editorSha256([input.commandId, kind, key]).slice(0, 48)}`;
        const base = { schemaVersion: 1 as const, actorKind: input.actorKind };
        const create = (v: Parameters<StudioEditorPersistencePort['editorCreate']>[0]) =>
          editor.editorCreate(v, correlationId);
        const root = (v: EditorRootCommand) => editor.editorRootCommand(v, correlationId);
        const read = (kind: 'owner' | 'timeline', id: string) =>
          draftRequired(editor.editorRead({ kind, id }));
        const edit = (
          timelineId: string,
          operations: Parameters<StudioEditorPersistencePort['editorCommand']>[0]['operations'],
        ) => {
          const head = read('timeline', timelineId);
          return editor.editorCommand(
            {
              ...base,
              commandId: child('edit', [timelineId, head.revision]),
              timelineId,
              expectedTimelineRevision: head.revision,
              expectedHistoryCursorId: head.data.history_cursor_id as string | null,
              operations,
            },
            correlationId,
          );
        };
        const workspaceId = current.workspaceId ?? child('workspace', current.projectId);
        if (!current.workspaceId)
          create({
            ...base,
            kind: 'workspace',
            commandId: child('create', workspaceId),
            id: workspaceId,
            expectedRevision: 0,
            projectId: current.projectId,
          });
        const ensureOwner = (scope: 'shot' | 'scene', sceneOrder: number, shotKey?: string) => {
          const scene = draftRequired(current.scenes.find((s) => s.sceneOrder === sceneOrder));
          const shot = scene.shots.find((s) => s.key === shotKey);
          const existing = scope === 'scene' ? scene.owner : shot?.owner;
          if (existing) return existing.ownerId;
          const id = child('owner', [scope, sceneOrder, shotKey ?? null]);
          create({
            ...base,
            kind: 'owner',
            commandId: child('create', id),
            id,
            expectedRevision: 0,
            workspaceId,
            contentId: input.contentId,
            scope,
            sceneOrder,
            shotId: scope === 'shot' ? (shot?.shotId ?? null) : null,
          });
          return id;
        };
        const activate = (ownerId: string, assemblyId: string) =>
          root({
            ...base,
            kind: 'setActiveAssembly',
            commandId: child('activate', assemblyId),
            ownerId,
            expectedOwnerRevision: read('owner', ownerId).revision,
            assemblyId,
            expectedAssemblyRevision: 1,
          });
        const pins = new Map<string, EditorAssemblyPin>();
        for (const p of plan) {
          const shot = draftRequired(
            draftRequired(current.scenes.find((s) => s.sceneOrder === p.sceneOrder)).shots.find(
              (s) => s.key === p.key,
            ),
          );
          const key = `${String(p.sceneOrder)}:${p.key}`;
          if (p.status === 'completed') {
            const a = draftRequired(
              shot.assemblies.find((a) => a.assemblyId === shot.owner?.activeAssemblyId),
            );
            if (!a.timelineId || !a.timelineRevision) throw new EditorError('EDITOR_NOT_FOUND');
            pins.set(key, {
              assemblyId: a.assemblyId,
              assemblyRevision: a.revision,
              timelineId: a.timelineId,
              timelineRevision: a.timelineRevision,
            });
            const document = read('timeline', a.timelineId).data.document as TimelineDocumentV1;
            const clips = document.clips.filter((c) => !c.archived && c.lanes.includes('video'));
            if (clips.length === 1) {
              const clip = draftRequired(clips[0]),
                segment = editor.editorRead({
                  kind: 'segment',
                  id: clip.segmentId,
                  revision: clip.segmentRevision,
                })?.data.snapshot as
                  | {
                      timebase_num: number;
                      timebase_den: number;
                    }
                  | undefined;
              p.assetId =
                shot.segments.find((s) => s.segmentId === clip.segmentId)?.assetId ?? null;
              if (segment) {
                p.inSeconds =
                  (Number(clip.sourceInPTS) * segment.timebase_num) / segment.timebase_den;
                p.outSeconds =
                  (Number(clip.sourceOutPTS) * segment.timebase_num) / segment.timebase_den;
              }
            }
            continue;
          }
          if (p.status !== 'cut' || !p.assetId) continue;
          const take = draftRequired(evidence.get(p.assetId)),
            ownerId = ensureOwner('shot', p.sceneOrder, p.key);
          let sourceId = take.sourceId;
          if (!sourceId) {
            sourceId = child('source', p.assetId);
            if (!editor.editorRegisterProbedSource)
              throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
            editor.editorRegisterProbedSource(
              {
                ...base,
                kind: 'generatedSource',
                commandId: child('register', p.assetId),
                id: sourceId,
                expectedRevision: 0,
                workspaceId,
                ownerId,
                assetId: p.assetId,
                sha256: take.sha256,
                probe: draftRequired(take.probe),
              },
              correlationId,
            );
          }
          const video = draftRequired(
              draftRequired(take.probe).streams.find((s) => s.kind === 'video'),
            ),
            rate = video.timebase.den / video.timebase.num;
          const segmentId = child('segment', key);
          create({
            ...base,
            kind: 'segment',
            commandId: child('create', segmentId),
            id: segmentId,
            expectedRevision: 0,
            ownerId,
            sourceId,
            probeProfileDigest: draftRequired(take.probe).profileDigest,
            sha256: take.sha256,
            inPTS: String(Math.round(draftRequired(p.inSeconds) * rate)),
            outPTS: String(Math.round(draftRequired(p.outSeconds) * rate)),
            timebase: video.timebase,
            streams: draftRequired(take.probe).streams.map((s) => s.index),
          });
          const built = draftRequired(
            root({
              ...base,
              kind: 'createShotAssemblyFromSegments',
              commandId: child('cut', key),
              ownerId,
              expectedOwnerRevision: read('owner', ownerId).revision,
              title: 'Nháp AI · Shot',
              output: input.output,
              segments: [{ segmentId, segmentRevision: 1 }],
            }).shotAssembly,
          );
          pins.set(key, {
            assemblyId: built.assemblyId,
            assemblyRevision: 1,
            timelineId: built.timelineId,
            timelineRevision: built.timelineRevision,
          });
          // Draft cuts are reviewable, and do not mark an unfinished Shot as human-completed.
        }
        const usedScenes = new Set<number>();
        for (const scene of current.scenes) {
          const children = scene.shots.flatMap((s) => {
            const pin = pins.get(`${String(scene.sceneOrder)}:${s.key}`);
            return pin ? [pin] : [];
          });
          if (!children.length) continue;
          usedScenes.add(scene.sceneOrder);
          const ownerId = ensureOwner('scene', scene.sceneOrder),
            assemblyId = child('scene', scene.sceneOrder),
            timelineId = child('timeline', scene.sceneOrder);
          create({
            ...base,
            kind: 'assembly',
            commandId: child('create', assemblyId),
            id: assemblyId,
            expectedRevision: 0,
            ownerId,
            expectedOwnerRevision: read('owner', ownerId).revision,
            title: `Nháp AI · Cảnh ${String(scene.sceneOrder)}`,
          });
          create({
            ...base,
            kind: 'timeline',
            commandId: child('create', timelineId),
            id: timelineId,
            expectedRevision: 0,
            assemblyId,
            expectedAssemblyRevision: 1,
            document: {
              schemaVersion: 1,
              output: input.output,
              tracks: [],
              clips: [],
              compositionGroups: [],
              transitions: [],
              linkedGroups: [],
              markers: [],
              ducking: [],
            },
          });
          let frame = 0n,
            order = 0;
          const operations = children.map((pin) => {
            const document = read('timeline', pin.timelineId).data.document as TimelineDocumentV1;
            if (editorSha256(document.output) !== editorSha256(input.output))
              throw new EditorError('EDITOR_SCOPE_MISMATCH', [pin.timelineId]);
            const placement = {
              kind: 'insertAssemblyRevision' as const,
              child: pin,
              destinationFrame: String(frame),
              targetTracks: document.tracks.map((t) => ({ childTrackId: t.id, order: order++ })),
            };
            frame += timelineExtent(document);
            return placement;
          });
          edit(timelineId, operations);
          activate(ownerId, assemblyId);
        }
        const n =
          Math.max(
            0,
            ...(current.filmAssemblies ?? [])
              .map((f) => /^Nháp AI (\d+)$/u.exec(f.title))
              .filter(Boolean)
              .map((m) => Number(draftRequired(m)[1])),
          ) + 1;
        const title = `Nháp AI ${String(n)}`;
        const film = draftRequired(
          root({
            ...base,
            kind: 'createFilmFromScenes',
            commandId: child('film', input.contentId),
            workspaceId,
            contentId: input.contentId,
            title,
            output: input.output,
          }).filmAssembly,
        );
        const filmDocument = read('timeline', film.timelineId).data.document as FilmDocumentV1;
        const operations: Parameters<typeof edit>[1] = [];
        // Remove every unused scene, including an old active Scene that this draft skipped.
        for (const scene of current.scenes.filter((s) => !usedScenes.has(s.sceneOrder))) {
          const marker = filmDocument.markers.find((m) => m.sceneOrder === scene.sceneOrder);
          const old = scene.owner?.activeAssemblyId;
          const ref = old ? filmDocument.refs.find((r) => r.pin.assemblyId === old) : undefined;
          if (marker || ref) operations.push(...removeFilmBlock(marker ?? draftRequired(ref)));
        }
        if (operations.length) film.timelineRevision = edit(film.timelineId, operations).revision;
        return {
          schemaVersion: 1,
          commandId: input.commandId,
          kind: input.kind,
          id: film.assemblyId,
          revision: 1,
          historyCursorId: null,
          allocated: [],
          filmAssembly: film,
          draftCut: { shots: plan, title },
        };
      },
      correlationId,
    );
  }
}
