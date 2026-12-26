import { filmPhase, filmYield } from './film-work';
import {
  EditorError,
  editorCreateSchema,
  editorReadSchema,
  editorCommandSchema,
  editorRootCommandSchema,
  editorDeferredRootKindSchema,
  isFilmDocument,
  type StudioEditorPersistencePort,
  type EditorRecord,
  type EditorRead,
  type EditorFilmReadBundle,
  type FilmView,
  type EditProposalProducerV1,
  type EditProposalProducerRequestV1,
} from '../../contracts/src/studio-editor';
import { assertEditorCreationFeatures, validateTimelineDocument } from '../../domain/src/editor';
import type {
  EditorAssemblyPin,
  EditorProbe,
  TimelineDocumentV1,
} from '../../contracts/src/studio-editor';
import type {
  RenderOutputPreset,
  RenderTimelineSnapshot,
  RenderToolchainDescriptor,
  RenderSourcePin,
  RenderWindow,
} from '../../contracts/src/editor-render';
import { buildRenderSpec } from '../../domain/src/editor-render';
import type { buildFilmRenderSpec } from '../../domain/src/film-render';
import {
  prepareFilmRenderSpec,
  finishFilmRenderSpec,
  filmHasDialogue,
  type FilmRenderRoot,
  type FilmSceneParts,
} from '../../domain/src/film-render';
import { filmPinKey } from '../../domain/src/editor-film';
import { timelineExtent } from '../../domain/src/editor';
import {
  editorSha256,
  canonicalEditorJson,
  ImmutableEditorIdentity,
} from '../../domain/src/editor-canonical';

type RenderReader = (
  kind: 'assembly' | 'timeline' | 'owner' | 'workspace' | 'segment' | 'source',
  id: string,
  revision?: number,
) => EditorRecord;
function renderSourcePins(timeline: EditorRecord, read: RenderReader): RenderSourcePin[] {
  return (timeline.data.sourcePins as Array<Record<string, unknown>>).map(
    (pin): RenderSourcePin => {
      const segment = read('segment', String(pin.segment_id), Number(pin.segment_revision)).data
        .snapshot as Record<string, unknown>;
      const source = read('source', String(pin.source_id));
      const binding = source.data.binding as Record<string, unknown>;
      const probes = source.data.probes as EditorProbe[];
      const probe = probes.find((probe) => probe.profileDigest === segment.probe_profile_digest);
      const availability = timeline.data.sourceAvailability as Array<{
        clipId: string;
        sourceUnavailable: boolean;
      }>;
      if (!probe) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [String(pin.clip_id)]);
      return {
        clipId: String(pin.clip_id),
        segmentId: String(pin.segment_id),
        segmentRevision: Number(pin.segment_revision),
        sourceId: String(pin.source_id),
        sourceKind: pin.source_kind as RenderSourcePin['sourceKind'],
        assetId: String(binding.asset_id),
        sha256: String(pin.asset_digest),
        length: String(binding.size_bytes),
        probeDigest: probe.resultDigest,
        sourceTimebase: {
          num: Number(segment.timebase_num),
          den: Number(segment.timebase_den),
        },
        streams: probe.streams.map((s) => {
          // Unknown origin is never invented for a render pin (M07 2a nullable timing).
          if (s.originPTS === null)
            throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [String(pin.clip_id)]);
          return { index: s.index, kind: s.kind, originPTS: s.originPTS, timebase: s.timebase };
        }),
        available:
          source.data.sha256 === pin.asset_digest &&
          availability.some((v) => v.clipId === pin.clip_id && !v.sourceUnavailable),
      };
    },
  );
}

/** One authoring entry point. Receipts and all durable invariants are checked in the repository transaction. */
export class StudioEditorService {
  public constructor(
    private readonly port: StudioEditorPersistencePort,
    private readonly producers: ReadonlyMap<string, EditProposalProducerV1> = new Map(),
  ) {}
  public filmViewForRender(pin: EditorAssemblyPin): FilmView {
    const view = this.port.editorRead({
      kind: 'film',
      id: pin.timelineId,
      revision: pin.timelineRevision,
    });
    if (!view) throw new EditorError('EDITOR_NOT_FOUND', [pin.timelineId]);
    return view.data as unknown as FilmView;
  }
  public async readFilmBundle(input: EditorRead): Promise<EditorFilmReadBundle | null> {
    if (this.port.editorReadFilmPaged)
      return this.port.editorReadFilmPaged(input, { phase: filmPhase, yield: filmYield });
    const timeline = this.port.editorRead(input);
    return timeline
      ? {
          timeline,
          film: input.kind === 'film' ? timeline : null,
          sceneRecords: [],
          assemblyRecords: [],
        }
      : null;
  }
  public async buildFilmRenderSpec(
    pin: EditorAssemblyPin,
    toolchain: RenderToolchainDescriptor,
    preset: RenderOutputPreset,
    qcProfileDigest: string,
    window: RenderWindow = {},
    loaded?: EditorFilmReadBundle,
  ): Promise<
    ReturnType<typeof buildFilmRenderSpec> & {
      identityStats: { canonicalizations: number; hashes: number; hits: number };
      preparedPartBytes: Array<{ digest: string; canonical: string; identity: object }>;
    }
  > {
    let scopedRead: ((input: EditorRead) => EditorRecord | null) | undefined;
    const batch = <T>(operation: () => T): T =>
      this.port.editorRenderRead
        ? this.port.editorRenderRead((reader) => {
            scopedRead = reader;
            try {
              return operation();
            } finally {
              scopedRead = undefined;
            }
          })
        : operation();
    const records = new Map<string, EditorRecord>(),
      identities = new ImmutableEditorIdentity(),
      preparedPartBytes: Array<{ digest: string; canonical: string; identity: object }> = [];
    const bundle =
      loaded ??
      (await this.readFilmBundle({
        kind: 'timeline',
        id: pin.timelineId,
        revision: pin.timelineRevision,
      }));
    if (bundle)
      for (const record of [bundle.timeline, ...bundle.sceneRecords, ...bundle.assemblyRecords])
        records.set(JSON.stringify([record.kind, record.id, record.revision]), record);
    const read: RenderReader = (kind, id, revision) => {
      const key = JSON.stringify([kind, id, revision ?? null]),
        old = records.get(key);
      if (old) return old;
      const record = (scopedRead ?? this.port.editorRead.bind(this.port))({
        kind,
        id,
        ...(revision === undefined ? {} : { revision }),
      });
      if (!record) throw new EditorError('EDITOR_NOT_FOUND', [id]);
      records.set(key, record);
      return record;
    };
    const timeline = filmPhase('film.timeline.read', () =>
        batch(() => read('timeline', pin.timelineId, pin.timelineRevision)),
      ),
      snapshot = timeline.data.snapshot as Record<string, unknown>;
    if (
      snapshot.assembly_id !== pin.assemblyId ||
      Number(snapshot.assembly_revision) !== pin.assemblyRevision
    )
      throw new EditorError('EDITOR_REVISION_CONFLICT');
    const assembly = read('assembly', pin.assemblyId, pin.assemblyRevision),
      owner = read('owner', String(assembly.data.owner_id)),
      binding = owner.data.binding as Record<string, unknown>,
      workspace = read('workspace', String(owner.data.workspace_id));
    const document = timeline.data.document;
    if (binding.scope !== 'film' || !isFilmDocument(document))
      throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    const root: FilmRenderRoot = {
      ...pin,
      workspaceId: workspace.id,
      projectId: String((workspace.data.binding as Record<string, unknown>).project_id),
      contentId: String(binding.content_id),
      ownerId: owner.id,
      ownerKind: 'film',
      document,
      sourcePins: renderSourcePins(timeline, read),
    };
    const scenes = new Map<string, FilmSceneParts>(),
      compiled = new Map<string, ReturnType<typeof buildRenderSpec>>(),
      useKeys = document.ducking.some((r) => r.enabled && r.sceneDialogueRefIds?.length);
    for (let offset = 0; offset < document.refs.length; offset += 12) {
      await filmYield(`film.scene.before[${String(offset)}]`);
      filmPhase(`film.scene.chunk[${String(offset)}]`, () =>
        batch(() => {
          for (const ref of document.refs.slice(offset, offset + 12)) {
            const key = filmPinKey(ref.pin);
            if (scenes.has(key)) continue;
            const sceneTimeline = read('timeline', ref.pin.timelineId, ref.pin.timelineRevision),
              sceneDocument = sceneTimeline.data.document as TimelineDocumentV1;
            const sceneAssembly = read('assembly', ref.pin.assemblyId, ref.pin.assemblyRevision);
            read('owner', String(sceneAssembly.data.owner_id));
            if (isFilmDocument(sceneDocument)) throw new EditorError('EDITOR_ASSEMBLY_CYCLE');
            const video = this.buildRenderSpec(
              ref.pin,
              toolchain,
              preset,
              qcProfileDigest,
              {
                outputRole: 'video_only',
                renderRange: { startFrame: '0', endFrame: String(timelineExtent(sceneDocument)) },
              },
              records,
              compiled,
              identities,
            );
            const roles = [
              'video_only',
              'audio_bed',
              ...(useKeys && filmHasDialogue(sceneDocument) ? ['dialogue_key' as const] : []),
            ] as const;
            // The normal builder carries the same graph for all stem roles. Only the immutable role
            // changes; assertSources independently rebuilds each role before execution/promotion.
            const parts = roles.map((outputRole) => {
              if (outputRole === 'video_only') return { spec: video.spec, digest: video.digest };
              const spec = { ...video.spec, outputRole };
              return { spec, digest: identities.identity(spec).digest };
            });
            for (const part of parts) {
              const identity = identities.identity(part.spec);
              preparedPartBytes.push({
                digest: part.digest,
                canonical: identity.canonical,
                identity,
              });
            }
            scenes.set(key, { pin: ref.pin, document: sceneDocument, parts });
          }
        }),
      );
    }
    await filmYield('film.domain.before');
    const steps = prepareFilmRenderSpec(
      root,
      [...scenes.values()],
      toolchain,
      preset,
      qcProfileDigest,
      window,
      filmPhase,
      identities,
    );
    let result: ReturnType<typeof steps.next>,
      page = 0;
    do {
      result = filmPhase(`film.domain.chunk[${String(page++)}]`, () => {
        let step = steps.next();
        for (let i = 1; i < 32 && !step.done; i++) step = steps.next();
        return step;
      });
      await filmYield('film.domain.chunk.after');
    } while (!result.done);
    const finished = finishFilmRenderSpec(result.value, identities, filmPhase);
    await filmYield('film.canonical.after');
    return { ...finished, identityStats: { ...identities.stats }, preparedPartBytes };
  }
  /** Application/domain entry only. No render route, job, tool discovery or process execution. */
  public buildRenderSpec(
    pin: EditorAssemblyPin,
    toolchain: RenderToolchainDescriptor,
    preset: RenderOutputPreset,
    qcProfileDigest: string,
    window: RenderWindow = {},
    readCache?: Map<string, EditorRecord>,
    compiledCache?: Map<string, ReturnType<typeof buildRenderSpec>>,
    identities?: ImmutableEditorIdentity,
  ) {
    const snapshots = new Map<string, RenderTimelineSnapshot>();
    const key = (v: EditorAssemblyPin) =>
      JSON.stringify([v.assemblyId, v.assemblyRevision, v.timelineId, v.timelineRevision]);
    const read = (
      kind: 'assembly' | 'timeline' | 'owner' | 'workspace' | 'segment' | 'source',
      id: string,
      revision?: number,
    ) => {
      const cached = readCache?.get(JSON.stringify([kind, id, revision ?? null]));
      if (cached) return cached;
      const record = this.port.editorRead({
        kind,
        id,
        ...(revision === undefined ? {} : { revision }),
      });
      if (!record) throw new EditorError('EDITOR_NOT_FOUND', [id]);
      readCache?.set(JSON.stringify([kind, id, revision ?? null]), record);
      return record;
    };
    const load = (p: EditorAssemblyPin): RenderTimelineSnapshot => {
      const existing = snapshots.get(key(p));
      if (existing) return existing;
      if (snapshots.size >= 512) throw new EditorError('EDITOR_DOCUMENT_LIMIT');
      const timeline = read('timeline', p.timelineId, p.timelineRevision);
      const snapshot = timeline.data.snapshot as Record<string, unknown>;
      if (
        snapshot.assembly_id !== p.assemblyId ||
        Number(snapshot.assembly_revision) !== p.assemblyRevision
      )
        throw new EditorError('EDITOR_REVISION_CONFLICT', [p.assemblyId]);
      const assembly = read('assembly', p.assemblyId, p.assemblyRevision);
      const owner = read('owner', String(assembly.data.owner_id));
      const ownerBinding = owner.data.binding as Record<string, unknown>;
      const workspace = read('workspace', String(owner.data.workspace_id));
      const document = timeline.data.document as TimelineDocumentV1;
      if (isFilmDocument(document)) throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
      const sourcePins = renderSourcePins(timeline, read);
      const result: RenderTimelineSnapshot = {
        ...p,
        workspaceId: workspace.id,
        projectId: String((workspace.data.binding as Record<string, unknown>).project_id),
        contentId: String(ownerBinding.content_id),
        ownerId: owner.id,
        ownerKind: ownerBinding.scope as RenderTimelineSnapshot['ownerKind'],
        document,
        sourcePins,
      };
      snapshots.set(key(p), result);
      for (const g of document.compositionGroups)
        load({
          assemblyId: g.childAssemblyId,
          assemblyRevision: g.childAssemblyRevision,
          timelineId: g.childTimelineId,
          timelineRevision: g.childTimelineRevision,
        });
      return result;
    };
    const root = load(pin);
    const children = [...snapshots.values()].filter((s) => s !== root);
    // A request-local cache may share only a byte-equivalent validated graph/context. Every
    // distinct pin is still loaded and checked above; no lifecycle result survives this call.
    const {
      assemblyId: _assemblyId,
      assemblyRevision: _assemblyRevision,
      timelineId: _timelineId,
      timelineRevision: _timelineRevision,
      ...context
    } = root;
    void _assemblyId;
    void _assemblyRevision;
    void _timelineId;
    void _timelineRevision;
    const cacheKey = compiledCache
      ? canonicalEditorJson({ context, children, window, toolchain, preset, qcProfileDigest })
      : '';
    const cached = compiledCache?.get(cacheKey);
    if (cached) {
      const spec = { ...cached.spec, ...pin },
        identity = identities?.identity(spec);
      return {
        spec,
        canonicalBytes: identity?.bytes ?? new TextEncoder().encode(canonicalEditorJson(spec)),
        digest: identity?.digest ?? editorSha256(spec),
      };
    }
    const result = buildRenderSpec(
      { ...root, pinnedChildren: children },
      toolchain,
      preset,
      qcProfileDigest,
      window,
      identities,
    );
    compiledCache?.set(cacheKey, result);
    return result;
  }
  /** No transport route; production composition supplies no producers. */
  public produceProposal(
    producerKey: string,
    request: EditProposalProducerRequestV1,
    correlationId: string,
  ) {
    const producer = this.producers.get(producerKey);
    if (!producer || !this.port.editorProposalCreate)
      throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    const result = producer.produce(request);
    if (result.kind !== 'proposal') return result;
    if (
      !(['kind', 'name', 'version', 'model', 'analysisRunId'] as const).every(
        (key) => result.proposal.producer[key] === producer.identity[key],
      ) ||
      result.proposal.assessments.some((a) => a.basis !== producer.basis)
    )
      throw new EditorError('EDITOR_PROPOSAL_INVALID');
    return {
      kind: 'proposal' as const,
      proposal: result.proposal,
      receipt: this.port.editorProposalCreate(
        {
          schemaVersion: 1,
          kind: 'createProposal',
          commandId: request.requestId,
          actorKind: 'fixture',
          expectedReviewRevision: 0,
          proposal: result.proposal,
        },
        correlationId,
      ),
    };
  }
  public async command(raw: unknown, correlationId: string) {
    const parsed = editorCommandSchema.safeParse(raw);
    if (!parsed.success)
      throw new EditorError(
        parsed.error.issues.some((i) => i.code === 'too_big')
          ? 'EDITOR_DOCUMENT_LIMIT'
          : 'EDITOR_DOCUMENT_INVALID',
      );
    return this.port.editorCommand(parsed.data, correlationId);
  }
  public async rootCommand(raw: unknown, correlationId: string) {
    if (
      raw &&
      typeof raw === 'object' &&
      'kind' in raw &&
      editorDeferredRootKindSchema.safeParse(raw.kind).success
    )
      throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    const parsed = editorRootCommandSchema.safeParse(raw);
    if (!parsed.success) throw new EditorError('EDITOR_DOCUMENT_INVALID');
    return this.port.editorRootCommand(parsed.data, correlationId);
  }
  public async create(raw: unknown, correlationId: string) {
    const parsed = editorCreateSchema.safeParse(raw);
    if (!parsed.success) throw new EditorError('EDITOR_DOCUMENT_INVALID');
    if (parsed.data.kind === 'timeline')
      assertEditorCreationFeatures(validateTimelineDocument(parsed.data.document));
    return this.port.editorCreate(parsed.data, correlationId);
  }
  public async read(raw: unknown) {
    const parsed = editorReadSchema.safeParse(raw);
    if (!parsed.success) throw new EditorError('EDITOR_DOCUMENT_INVALID');
    if (
      this.port.editorReadFilmPaged &&
      (parsed.data.kind === 'film' || parsed.data.kind === 'timeline')
    ) {
      const bundle = await this.readFilmBundle(parsed.data);
      return parsed.data.kind === 'film' ? (bundle?.film ?? null) : (bundle?.timeline ?? null);
    }
    return filmPhase(
      parsed.data.kind === 'film'
        ? 'film.readModel'
        : parsed.data.kind === 'timeline'
          ? 'film.timeline.read'
          : `editor.${parsed.data.kind}.read`,
      () => this.port.editorRead(parsed.data),
    );
  }
}
