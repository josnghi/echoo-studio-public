import { BrowserApplicationError } from '../../../packages/loopback-transport/src/browser-client/index';
import { useEditorCutActions } from './useEditorCutActions';
import { mediaQueue } from './media-queue';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  StudioBrowserClient,
  MediaRegisterSourceInput,
} from '../../../packages/loopback-transport/src/browser-client/index';
import {
  projectSceneJobs,
  type StudioContentView,
  type StudioSceneResultView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import type {
  EditorLibrarySegmentView,
  EditorLibraryShotView,
  EditorLibraryTakeView,
  EditorLibraryImportedSourceView,
  EditorLibraryView,
  EditorProbe,
  EditorSourceRegistrationResult,
  MediaToolingView,
} from '../../../packages/loopback-transport/src/contracts/index';
import {
  EditorCommandOffline,
  EditorCommandRefused,
  useEditorCommands,
  sendEditorEnvelope,
  type EditorEnvelope,
} from './editor-commands';
import { boundaryPTS, frameList, newEditorId } from './editor-model';
import { useI18n } from './i18n';
import {
  bucketOf,
  findShot,
  codeOf,
  type Slot,
  type ViewerState,
  type SourceLoad,
  type Notice,
} from './editor-stage-state';

/** Shared acknowledged state and existing command paths; mode components hold no durable copy. */
export function useEditorStage({
  client,
  content,
  sceneResults,
}: {
  client: StudioBrowserClient;
  content: StudioContentView;
  sceneResults: StudioSceneResultView[];
}) {
  const { t } = useI18n();
  const [library, setLibrary] = useState<EditorLibraryView>();
  const [loadError, setLoadError] = useState<string>();
  const [tooling, setTooling] = useState<MediaToolingView | null>(null);
  const [bucket, setBucket] = useState<string | null>(null);
  const [target, setTarget] = useState<Slot>('A');
  const [viewers, setViewers] = useState<Record<Slot, ViewerState | null>>({ A: null, B: null });
  const [sources, setSources] = useState<Record<string, SourceLoad>>({});
  const [feedback, setFeedback] = useState('');
  const [savingRange, setSavingRange] = useState(false);
  const rangeLock = useRef(false);
  const pendingRange = useRef<{
    slot: Slot;
    bucket: string;
    sourceId: string;
    inPTS: string;
    outPTS: string;
  } | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [expandedCut, setExpandedCut] = useState<string | null>(null);
  const [previewCut, setPreviewCut] = useState<string | null>(null);
  const libraryRef = useRef<EditorLibraryView | undefined>(undefined);
  const inflight = useRef(
    new Map<string, { envelope: EditorEnvelope; promise?: Promise<unknown> }>(),
  );

  const reload = useCallback(async (): Promise<EditorLibraryView | undefined> => {
    if (!client.studioEditorLibrary) {
      setLoadError('EDITOR_FEATURE_UNSUPPORTED');
      return undefined;
    }
    try {
      const next = await client.studioEditorLibrary({ contentId: content.id });
      libraryRef.current = next;
      setLibrary(next);
      setLoadError(undefined);
      return next;
    } catch (error) {
      setLoadError(codeOf(error));
      return undefined;
    }
  }, [client, content.id]);
  const commands = useEditorCommands(client, content.id, async () => {
    await reload();
  });

  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    if (!client.mediaToolingStatus) return;
    void client
      .mediaToolingStatus()
      .then(setTooling)
      .catch(() => setTooling(null));
  }, [client]);
  // The first shot with takes is the default scope; a person's choice is kept across reloads.
  useEffect(() => {
    if (!library || (bucket && findShot(library, bucket))) return;
    const scenes = library.scenes;
    const withTakes = scenes
      .flatMap((s) => s.shots.map((shot) => ({ s, shot })))
      .find(({ shot }) => shot.takes.length > 0 && !shot.archived);
    const first = withTakes ?? scenes.flatMap((s) => s.shots.map((shot) => ({ s, shot })))[0];
    if (first) setBucket(bucketOf(first.s.sceneOrder, first.shot.key));
  }, [library, bucket]);

  const labels = useMemo(() => {
    const map = new Map<string, { job: number; candidate: number }>();
    for (const scene of projectSceneJobs(sceneResults))
      for (const node of scene.jobs)
        for (const candidate of node.job.candidates)
          if (candidate.assetId)
            map.set(candidate.assetId, { job: node.ordinal, candidate: candidate.ordinal });
    return map;
  }, [sceneResults]);
  const takeLabel = useCallback(
    (shot: EditorLibraryShotView, assetId: string | null) => {
      const imported = library?.importedSources?.find((s) => s.importedAssetId === assetId);
      if (imported) return 'Video nhập · ' + imported.originalBasename;
      const known = assetId ? labels.get(assetId) : undefined;
      if (known) return t('editor.take.label', known);
      const index = shot.takes.findIndex((take) => take.assetId === assetId);
      const take = shot.takes[index];
      return t('editor.take.label', {
        job: index + 1,
        candidate: take?.candidateOrdinal ?? 1,
      });
    },
    [labels, t, library?.importedSources],
  );

  const current = findShot(library, bucket);
  const shot = current?.shot ?? null;

  /**
   * One envelope per action key. A repeat click while it is in flight joins that same request; after
   * a lost connection the next click re-sends the same command id. Only an answer clears it.
   */
  const runOnce = (key: string, build: () => EditorEnvelope): Promise<unknown> => {
    const entry = inflight.current.get(key);
    if (entry?.promise) return entry.promise;
    const envelope = entry?.envelope ?? build();
    // Background preparation must not occupy the durable edit queue: a slow probe on another
    // take cannot block saving an already-ready range. The media queue owns its concurrency.
    const execution =
      envelope.route === 'register'
        ? sendEditorEnvelope(client, envelope).then(async (result) => {
            await reload();
            return result;
          })
        : commands.run(envelope);
    const promise = execution.then(
      (result) => {
        inflight.current.delete(key);
        return result;
      },
      (error: unknown) => {
        if (error instanceof EditorCommandRefused) inflight.current.delete(key);
        else inflight.current.set(key, { envelope });
        throw error;
      },
    );
    inflight.current.set(key, { envelope, promise });
    return promise;
  };

  /** Lazy creation (design §9.1): the project's workspace and this shot's owner, once each. */
  const ensureOwner = async (sceneOrder: number, shotKey: string) => {
    let lib = libraryRef.current;
    if (!lib) throw new EditorCommandRefused('EDITOR_NOT_FOUND');
    if (!lib.workspaceId) {
      try {
        await runOnce(`workspace:${lib.projectId}`, () => ({
          route: 'create',
          input: {
            schemaVersion: 1,
            commandId: newEditorId('create'),
            id: newEditorId('workspace'),
            expectedRevision: 0,
            actorKind: 'person',
            kind: 'workspace',
            projectId: lib?.projectId ?? '',
          },
        }));
      } catch (error) {
        // Another tab created it first: the library read below finds that one.
        if (!(error instanceof EditorCommandRefused && error.code === 'EDITOR_REVISION_CONFLICT'))
          throw error;
      }
      lib = (await reload()) ?? lib;
    }
    const workspaceId = lib.workspaceId;
    if (!workspaceId) throw new EditorCommandRefused('EDITOR_NOT_FOUND');
    let found = findShot(lib, bucketOf(sceneOrder, shotKey));
    if (!found) throw new EditorCommandRefused('EDITOR_NOT_FOUND');
    if (!found.shot.owner) {
      const shotId = found.shot.shotId;
      try {
        await runOnce(`owner:${bucketOf(sceneOrder, shotKey)}`, () => ({
          route: 'create',
          input: {
            schemaVersion: 1,
            commandId: newEditorId('create'),
            id: newEditorId('owner'),
            expectedRevision: 0,
            actorKind: 'person',
            kind: 'owner',
            workspaceId,
            contentId: content.id,
            scope: 'shot',
            sceneOrder,
            shotId,
          },
        }));
      } catch (error) {
        if (!(error instanceof EditorCommandRefused && error.code === 'EDITOR_REVISION_CONFLICT'))
          throw error;
      }
      lib = (await reload()) ?? lib;
      found = findShot(lib, bucketOf(sceneOrder, shotKey));
    }
    const owner = found?.shot.owner;
    if (!owner) throw new EditorCommandRefused('EDITOR_NOT_FOUND');
    return { workspaceId, owner };
  };

  const loadProbe = async (assetId: string, sourceId: string) => {
    if (!client.studioEditorRead) return;
    try {
      const record = await client.studioEditorRead({ kind: 'source', id: sourceId });
      const probes = (record?.data.probes ?? []) as EditorProbe[];
      const probe =
        [...probes].reverse().find((p) => p.evidence === 'ffprobe') ??
        [...probes].reverse().find((p) => p.evidence === 'trusted_fixture');
      setSources((all) => ({
        ...all,
        [assetId]: probe
          ? { status: 'ready', sourceId, probe }
          : { status: 'error', code: 'EDITOR_SOURCE_UNAVAILABLE' },
      }));
    } catch (error) {
      setSources((all) => ({
        ...all,
        [assetId]: {
          status: 'error',
          code: codeOf(error),
          ...(error instanceof BrowserApplicationError ? { detail: error.message } : {}),
        },
      }));
    }
  };

  /** Opening a take that is not yet an editor source registers it through the 2a path. */
  const prepareSource = async (
    sceneOrder: number,
    theShot: EditorLibraryShotView,
    take: EditorLibraryTakeView,
  ) => {
    if (take.source) {
      setSources((all) => ({ ...all, [take.assetId]: { status: 'loading' } }));
      await loadProbe(take.assetId, take.source.sourceId);
      return;
    }
    const readiness = tooling ?? (await client.mediaToolingStatus?.());
    if (readiness?.state !== 'ready' || !client.mediaRegisterSource) {
      setSources((all) => ({ ...all, [take.assetId]: { status: 'blocked' } }));
      return;
    }
    setSources((all) => ({ ...all, [take.assetId]: { status: 'loading' } }));
    try {
      const { workspaceId, owner } = await ensureOwner(sceneOrder, theShot.key);
      const input: MediaRegisterSourceInput = {
        schemaVersion: 1,
        commandId: newEditorId('register'),
        id: newEditorId('source'),
        expectedRevision: 0,
        actorKind: 'person',
        workspaceId,
        ownerId: owner.ownerId,
        assetId: take.assetId,
      };
      const result = (await runOnce(`register:${take.assetId}`, () => ({
        route: 'register',
        input,
      }))) as EditorSourceRegistrationResult;
      await loadProbe(take.assetId, result.sourceId);
    } catch (error) {
      setSources((all) => ({
        ...all,
        [take.assetId]: {
          status: 'error',
          code: codeOf(error),
          ...(error instanceof BrowserApplicationError ? { detail: error.message } : {}),
        },
      }));
    }
  };

  const openTake = (take: EditorLibraryTakeView, slot: Slot = target) => {
    const selected = libraryRef.current?.scenes
      .flatMap((scene) => scene.shots.map((shot) => ({ scene, shot })))
      .find(({ shot }) => shot.takes.some((item) => item.assetId === take.assetId));
    if (!selected) return;
    setBucket(bucketOf(selected.scene.sceneOrder, selected.shot.key));
    const view: ViewerState = {
      bucket: bucketOf(selected.scene.sceneOrder, selected.shot.key),
      assetId: take.assetId,
      playhead: 0,
      inIndex: null,
      outIndex: null,
      edit: { kind: 'idle' },
      revising: null,
    };
    setViewers((all) => ({ ...all, [slot]: view }));
    setNotice(null);
    if (!sources[take.assetId] || sources[take.assetId]?.status === 'error')
      void mediaQueue(client)
        .request('open:' + take.assetId, take.assetId, () =>
          prepareSource(selected.scene.sceneOrder, selected.shot, take),
        )
        .catch(() => undefined);
  };

  const openImported = (source: EditorLibraryImportedSourceView, slot: Slot = target) => {
    if (!current || source.archivedAt || source.mediaKind !== 'video') return;
    setSources((all) => ({
      ...all,
      [source.importedAssetId]: { status: 'ready', sourceId: source.sourceId, probe: source.probe },
    }));
    setViewers((all) => ({
      ...all,
      [slot]: {
        bucket: bucketOf(current.scene.sceneOrder, current.shot.key),
        assetId: source.importedAssetId,
        playhead: 0,
        inIndex: null,
        outIndex: null,
        edit: { kind: 'idle' },
        revising: null,
      },
    }));
    setNotice(null);
  };

  const updateViewer = (slot: Slot) => (update: (view: ViewerState) => ViewerState) =>
    setViewers((all) => {
      const view = all[slot];
      return view ? { ...all, [slot]: update(view) } : all;
    });

  useEffect(() => {
    const attempt = pendingRange.current;
    if (!attempt || commands.state.kind !== 'saved') return;
    const found = findShot(library, attempt.bucket);
    const saved = found?.shot.segments.find(
      (s) =>
        !s.archived &&
        s.sourceId === attempt.sourceId &&
        s.inPTS === attempt.inPTS &&
        s.outPTS === attempt.outPTS,
    );
    if (!saved || !found) return;
    pendingRange.current = null;
    updateViewer(attempt.slot)((v) => ({
      ...v,
      edit: { kind: 'idle' },
      revising: { segmentId: saved.segmentId, revision: saved.revision },
    }));
    setFeedback(
      t('editor.ux.saved', {
        n:
          found.shot.segments
            .filter((s) => !s.archived && s.sourceId === saved.sourceId)
            .findIndex((s) => s.segmentId === saved.segmentId) + 1,
        take: takeLabel(found.shot, saved.assetId),
      }),
    );
  }, [library, commands.state.kind, t, takeLabel]);

  const handle = (error: unknown) => {
    // An unanswered command stays pending in the save indicator; it is not a refusal.
    if (error instanceof EditorCommandOffline) return;
    setNotice({ code: codeOf(error) });
  };

  const saveRange = async (slot: Slot) => {
    const view = viewers[slot];
    const found = view ? findShot(libraryRef.current, view.bucket) : null;
    const load = view ? sources[view.assetId] : undefined;
    const take = found?.shot.takes.find((t) => t.assetId === view?.assetId);
    const imported = libraryRef.current?.importedSources?.find(
      (s) => s.importedAssetId === view?.assetId && !s.archivedAt,
    );
    const sha256 = take?.sha256 ?? imported?.sha256;
    if (!view || !found || !sha256 || load?.status !== 'ready') return;
    const list = frameList(load.probe);
    if (!list || view.inIndex === null || view.outIndex === null) return;
    const range = {
      sourceId: load.sourceId,
      probeProfileDigest: load.probe.profileDigest,
      sha256,
      inPTS: boundaryPTS(list, view.inIndex),
      outPTS: boundaryPTS(list, view.outIndex),
      timebase: list.timebase,
      streams: list.streams,
    };
    if (rangeLock.current) return;
    const duplicate = found.shot.segments.find(
      (s) =>
        !s.archived &&
        s.sourceId === range.sourceId &&
        s.inPTS === range.inPTS &&
        s.outPTS === range.outPTS &&
        s.segmentId !== (view.edit.kind === 'edit' ? view.edit.segmentId : null),
    );
    if (duplicate) {
      reviseInViewer(duplicate, slot);
      setFeedback(t('editor.ux.exists'));
      return duplicate;
    }
    pendingRange.current = {
      slot,
      bucket: view.bucket,
      sourceId: range.sourceId,
      inPTS: range.inPTS,
      outPTS: range.outPTS,
    };
    rangeLock.current = true;
    setSavingRange(true);
    setFeedback('');
    setNotice(null);
    try {
      const { owner } = await ensureOwner(found.scene.sceneOrder, found.shot.key);
      const revising = view.edit.kind === 'edit' ? view.edit : null;
      const key = `range:${slot}:${revising?.segmentId ?? 'new'}:${range.inPTS}:${range.outPTS}`;
      const result = (await runOnce(key, () =>
        revising
          ? {
              route: 'root',
              input: {
                schemaVersion: 1,
                commandId: newEditorId('revise'),
                actorKind: 'person',
                kind: 'reviseSegment',
                segmentId: revising.segmentId,
                expectedSegmentRevision: revising.revision,
                ...range,
              },
            }
          : {
              route: 'create',
              input: {
                schemaVersion: 1,
                commandId: newEditorId('create'),
                id: newEditorId('segment'),
                expectedRevision: 0,
                actorKind: 'person',
                kind: 'segment',
                ownerId: owner.ownerId,
                ...range,
              },
            },
      )) as { id: string; revision: number };
      const id = revising?.segmentId ?? result.id;
      const fresh = findShot(libraryRef.current, view.bucket)?.shot;
      const saved = fresh?.segments.find((s) => s.segmentId === id);
      if (saved && fresh) {
        updateViewer(slot)((v) => ({
          ...v,
          edit: { kind: 'idle' },
          revising: { segmentId: id, revision: saved.revision },
          inIndex: list.frames.indexOf(saved.inPTS),
          outIndex:
            saved.outPTS === list.endPTS ? list.frames.length : list.frames.indexOf(saved.outPTS),
        }));
        setFeedback(
          t('editor.ux.saved', {
            n:
              fresh.segments
                .filter((s) => !s.archived && s.sourceId === saved.sourceId)
                .findIndex((s) => s.segmentId === id) + 1,
            take: takeLabel(found.shot, view.assetId),
          }),
        );
      }
      pendingRange.current = null;
      return saved;
    } catch (error) {
      if (!(error instanceof EditorCommandOffline)) pendingRange.current = null;
      handle(error);
    } finally {
      rangeLock.current = false;
      setSavingRange(false);
    }
  };

  const chooseTake = async (slot: Slot) => {
    const view = viewers[slot];
    const found = view ? findShot(libraryRef.current, view.bucket) : null;
    const take = found?.shot.takes.find((t) => t.assetId === view?.assetId);
    if (!view || !found || !take) return;
    setNotice(null);
    try {
      const { owner } = await ensureOwner(found.scene.sceneOrder, found.shot.key);
      const fresh = findShot(libraryRef.current, view.bucket)?.shot ?? found.shot;
      const expected = fresh.choice?.revision ?? 0;
      await runOnce(`choose:${view.bucket}:${take.assetId}:${String(expected)}`, () => ({
        route: 'root',
        input: {
          schemaVersion: 1,
          commandId: newEditorId('choose'),
          actorKind: 'person',
          kind: 'chooseTake',
          ownerId: owner.ownerId,
          assetId: take.assetId,
          sha256: take.sha256,
          expectedChoiceRevision: expected,
        },
      }));
    } catch (error) {
      handle(error);
    }
  };
  const segmentRoot = async (
    segment: EditorLibrarySegmentView,
    kind: 'archiveSegment' | 'restoreSegment',
  ) => {
    setNotice(null);
    try {
      await runOnce(`${kind}:${segment.segmentId}:${String(segment.revision)}`, () => ({
        route: 'root',
        input: {
          schemaVersion: 1,
          commandId: newEditorId(kind === 'archiveSegment' ? 'archive' : 'restore'),
          actorKind: 'person',
          kind,
          segmentId: segment.segmentId,
          expectedSegmentRevision: segment.revision,
        },
      }));
      if (kind === 'restoreSegment') {
        const restored = libraryRef.current?.scenes
          .flatMap((s) => s.shots)
          .flatMap((s) => s.segments)
          .find((s) => s.segmentId === segment.segmentId);
        if (restored)
          setViewers(
            (old) =>
              Object.fromEntries(
                Object.entries(old).map(([slot, view]) => [
                  slot,
                  view?.revising?.segmentId === restored.segmentId
                    ? { ...view, revising: { ...view.revising, revision: restored.revision } }
                    : view,
                ]),
              ) as typeof old,
          );
      }
      return true;
    } catch (error) {
      handle(error);
      return false;
    }
  };

  const reviseSavedRange = async (snapshot: EditorLibrarySegmentView, expectedRevision: number) => {
    const fresh = libraryRef.current?.scenes
      .flatMap((s) => s.shots)
      .flatMap((s) => s.segments)
      .find((s) => s.segmentId === snapshot.segmentId);
    if (!fresh || fresh.archived) return false;
    if (fresh.revision !== expectedRevision) {
      setNotice({ code: 'EDITOR_REVISION_CONFLICT' });
      return false;
    }
    try {
      await runOnce(`range-history:${fresh.segmentId}:${String(fresh.revision)}`, () => ({
        route: 'root',
        input: {
          schemaVersion: 1,
          commandId: newEditorId('revise'),
          actorKind: 'person',
          kind: 'reviseSegment',
          segmentId: fresh.segmentId,
          expectedSegmentRevision: expectedRevision,
          sourceId: snapshot.sourceId,
          sha256: snapshot.sha256,
          probeProfileDigest: snapshot.probeProfileDigest,
          timebase: snapshot.timebase,
          streams: snapshot.streams,
          inPTS: snapshot.inPTS,
          outPTS: snapshot.outPTS,
        },
      }));
      return true;
    } catch (error) {
      handle(error);
      return false;
    }
  };

  const reviseInViewer = (segment: EditorLibrarySegmentView, slot: Slot = target) => {
    if (!current || !segment.assetId) return;
    const load = sources[segment.assetId];
    const take = current.shot.takes.find((t) => t.assetId === segment.assetId);
    const imported = libraryRef.current?.importedSources?.find(
      (s) => s.importedAssetId === segment.assetId && !s.archivedAt,
    );
    if (imported)
      setSources((all) => ({
        ...all,
        [imported.importedAssetId]: {
          status: 'ready',
          sourceId: imported.sourceId,
          probe: imported.probe,
        },
      }));
    const list = load?.status === 'ready' ? frameList(load.probe) : null;
    const inIndex = list ? list.frames.indexOf(segment.inPTS) : -1;
    const outIndex = list
      ? segment.outPTS === list.endPTS
        ? list.frames.length
        : list.frames.indexOf(segment.outPTS)
      : -1;
    setViewers((all) => ({
      ...all,
      [slot]: {
        bucket: bucketOf(current.scene.sceneOrder, current.shot.key),
        assetId: segment.assetId as string,
        playhead: Math.max(inIndex, 0),
        inIndex: inIndex >= 0 ? inIndex : null,
        outIndex: outIndex >= 0 ? outIndex : null,
        edit: { kind: 'idle' },
        revising: { segmentId: segment.segmentId, revision: segment.revision },
      },
    }));
    if (take && (!load || load.status === 'error'))
      void mediaQueue(client)
        .request('open:' + take.assetId, take.assetId, () =>
          prepareSource(current.scene.sceneOrder, current.shot, take),
        )
        .catch(() => undefined);
  };
  // A revise opened before its frame list was loaded picks up its range once the list arrives.
  useEffect(() => {
    for (const slot of ['A', 'B'] as const) {
      const view = viewers[slot];
      if (!view?.revising || view.inIndex !== null) continue;
      const load = sources[view.assetId];
      const list = load?.status === 'ready' ? frameList(load.probe) : null;
      const segment = findShot(library, view.bucket)?.shot.segments.find(
        (s) => s.segmentId === view.revising?.segmentId,
      );
      if (!list || !segment) continue;
      const inIndex = list.frames.indexOf(segment.inPTS);
      const outIndex =
        segment.outPTS === list.endPTS ? list.frames.length : list.frames.indexOf(segment.outPTS);
      updateViewer(slot)((v) => ({
        ...v,
        playhead: Math.max(inIndex, 0),
        inIndex: inIndex >= 0 ? inIndex : null,
        outIndex: outIndex >= 0 ? outIndex : null,
      }));
    }
  }, [sources, library]);

  const { buildCut, setActive, replaceTake } = useEditorCutActions({
    current,
    importedSources: library?.importedSources ?? [],
    content,
    runOnce,
    setNotice,
    handle,
    setExpandedCut,
  });
  const toolingBlocked = tooling !== null && tooling.state !== 'ready';
  return {
    library,
    loadError,
    tooling,
    bucket,
    setBucket,
    target,
    setTarget,
    viewers,
    setViewers,
    sources,
    notice,
    setNotice,
    expandedCut,
    setExpandedCut,
    previewCut,
    setPreviewCut,
    reload,
    commands,
    takeLabel,
    current,
    shot,
    preparePreview: async (assetId: string) => {
      const imported = libraryRef.current?.importedSources?.find(
        (s) => s.importedAssetId === assetId && !s.archivedAt,
      );
      if (imported) {
        setSources((all) => ({
          ...all,
          [assetId]: { status: 'ready', sourceId: imported.sourceId, probe: imported.probe },
        }));
        return;
      }
      const context = libraryRef.current?.scenes
        .flatMap((scene) => scene.shots.map((shot) => ({ scene, shot })))
        .find((x) => x.shot.takes.some((t) => t.assetId === assetId));
      const take = context?.shot.takes.find((t) => t.assetId === assetId);
      if (context && take?.available && (!take.source || sources[assetId]?.status !== 'ready'))
        await prepareSource(context.scene.sceneOrder, context.shot, take);
    },
    openTake,
    openImported,
    updateViewer,
    saveRange,
    chooseTake,
    segmentRoot,
    reviseSavedRange,
    getSegment: (id: string) =>
      libraryRef.current?.scenes
        .flatMap((s) => s.shots)
        .flatMap((s) => s.segments)
        .find((s) => s.segmentId === id),
    reviseInViewer,
    buildCut,
    setActive,
    replaceTake,
    toolingBlocked,
    feedback,
    savingRange,
  };
}
export type EditorStageController = ReturnType<typeof useEditorStage>;
