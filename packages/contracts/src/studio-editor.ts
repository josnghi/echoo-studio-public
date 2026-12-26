import type { DraftShotSummary } from './ai-draft-cut';
import type { PreviewAudioSource } from './preview-audio';
import { z } from 'zod';
import { audioLoudnessSchema } from './studio-render';
import type { EditorLibraryImportedSourceView } from './editor-import';

export const EDITOR_LIMITS = {
  documentBytes: 1_048_576,
  tracks: 32,
  clips: 512,
  markers: 256,
  operations: 64,
  routes: 64,
} as const;
export const editorId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);
export const editorDigest = z.string().regex(/^[a-f0-9]{64}$/u);
export const editorInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const editorRevision = editorInteger.min(1);
// Decimal strings preserve all SQLite signed INTEGER bits across JSON and JS boundaries.
export const editorTicks = z.string().regex(/^(0|[1-9][0-9]{0,18})$/u);
export const editorSignedTicks = z.string().regex(/^(0|-?[1-9][0-9]{0,18})$/u);
export const editorRational = z.object({ num: editorRevision, den: editorRevision }).strict();
export const editorAudioRoleSchema = z.enum(['source', 'dialogue', 'music', 'sfx']);
const role = editorAudioRoleSchema;
const fade = z
  .object({
    length: editorTicks,
    unit: z.enum(['frames', 'samples']),
    curve: z.enum(['linear', 'equal_power']),
  })
  .strict();
const mix = {
  gainDb: z.number().finite().min(-96).max(24),
  muted: z.boolean(),
  fades: z.object({ in: fade.nullable(), out: fade.nullable() }).strict(),
  audioRole: role,
  opacityFades: z.object({ in: fade.nullable(), out: fade.nullable() }).strict(),
};
export const editorMixSchema = z
  .object({
    gainDb: mix.gainDb,
    muted: mix.muted,
    fades: mix.fades,
    opacityFades: mix.opacityFades,
  })
  .strict();
const item = { id: editorId, revision: editorRevision, archived: z.boolean() };
export const editorTrackSchema = z
  .object({
    ...item,
    kind: z.enum(['video', 'audio']),
    order: editorInteger,
    enabled: z.boolean(),
    locked: z.boolean(),
    compositionGroupId: editorId.nullable(),
    ...mix,
  })
  .strict();
export const editorClipSchema = z
  .object({
    ...item,
    trackId: editorId,
    segmentId: editorId,
    segmentRevision: editorRevision,
    sourceInPTS: editorTicks,
    sourceOutPTS: editorTicks,
    startFrame: editorTicks,
    durationFrames: editorTicks,
    streams: z.array(editorInteger).min(1).max(16),
    lanes: z
      .array(z.enum(['video', 'audio']))
      .min(1)
      .max(2),
    linkedGroupId: editorId.nullable(),
    splitFromClipId: editorId.nullable(),
    compositionGroupId: editorId.nullable(),
    enabled: z.boolean(),
    locked: z.boolean(),
    speed: editorRational,
    ...mix,
    fit: z
      .object({
        mode: z.enum(['contain', 'crop']),
        crop: z
          .object({
            x: z.number().min(0).max(1),
            y: z.number().min(0).max(1),
            width: z.number().positive().max(1),
            height: z.number().positive().max(1),
          })
          .strict(),
        background: z.string().regex(/^#[0-9a-fA-F]{6}$/u),
      })
      .strict(),
    voiceLine: z
      .object({ refId: editorId, shotKey: editorId, kind: z.enum(['dialogue', 'voice_over']) })
      .strict()
      .optional(),
    origin: z
      .object({
        assemblyId: editorId,
        assemblyRevision: editorRevision,
        timelineId: editorId,
        timelineRevision: editorRevision,
        clipId: editorId,
      })
      .strict()
      .nullable(),
  })
  .strict();
const endpoint = z.object({ kind: z.enum(['clip', 'track']), id: editorId }).strict();
export const timelineDocumentV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    output: z
      .object({
        presetId: editorId,
        presetVersion: editorRevision,
        fps: editorRational,
        width: editorRevision.max(16384),
        height: editorRevision.max(16384),
        sampleRate: editorRevision.max(384000),
        quantization: z.literal('first_frame_at_or_after'),
        // Absent on pre-1b-ii-b snapshots; their policy is contain.
        fitPolicy: z.enum(['contain', 'crop']).optional(),
      })
      .strict(),
    tracks: z.array(editorTrackSchema).max(EDITOR_LIMITS.tracks),
    clips: z.array(editorClipSchema).max(EDITOR_LIMITS.clips),
    linkedGroups: z
      .array(
        z
          .object({ id: editorId, clipIds: z.array(editorId).min(2).max(EDITOR_LIMITS.clips) })
          .strict(),
      )
      .max(EDITOR_LIMITS.clips),
    markers: z
      .array(
        z
          .object({
            ...item,
            frame: editorTicks,
            endFrame: editorTicks.nullable(),
            label: z.string().max(256),
            category: z.enum(['edit', 'review', 'qc']),
            reservesTime: z.literal(true).optional(),
          })
          .strict(),
      )
      .max(EDITOR_LIMITS.markers),
    ducking: z
      .array(
        z
          .object({
            id: editorId,
            enabled: z.boolean(),
            destinations: z.array(endpoint).min(1).max(32),
            dialogueSources: z.array(endpoint).max(32),
            profile: z
              .object({
                id: editorId,
                version: editorRevision,
                thresholdDb: z.number().finite().min(-96).max(0),
                ratio: z.number().finite().min(1).max(100),
                attackMs: z.number().finite().min(0).max(10000),
                releaseMs: z.number().finite().min(0).max(10000),
                rangeDb: z.number().finite().min(0).max(96),
              })
              .strict(),
          })
          .strict(),
      )
      .max(EDITOR_LIMITS.routes),
    transitions: z
      .array(
        z.discriminatedUnion('kind', [
          z
            .object({
              id: editorId,
              kind: z.literal('video'),
              fromClipId: editorId,
              toClipId: editorId,
              presetId: editorId,
              presetVersion: editorRevision,
              verificationDigest: editorDigest,
              durationFrames: editorTicks,
              fromHandleFrames: editorTicks,
              toHandleFrames: editorTicks,
              parameters: z
                .object({
                  direction: z.enum(['left', 'right', 'up', 'down']).nullable(),
                  softness: z.number().finite().min(0).max(1).nullable(),
                })
                .strict(),
            })
            .strict(),
          z
            .object({
              id: editorId,
              kind: z.literal('audio_crossfade'),
              fromClipId: editorId,
              toClipId: editorId,
              durationSamples: editorTicks,
              fromHandleSamples: editorTicks,
              toHandleSamples: editorTicks,
              curve: z.enum(['linear', 'equal_power']),
            })
            .strict(),
        ]),
      )
      .max(EDITOR_LIMITS.clips),
    compositionGroups: z
      .array(
        z
          .object({
            id: editorId,
            offsetFrames: editorTicks,
            childAssemblyId: editorId,
            childAssemblyRevision: editorRevision,
            childTimelineId: editorId,
            childTimelineRevision: editorRevision,
            mapping: z
              .object({
                clips: z.array(z.tuple([editorId, editorId])),
                tracks: z.array(z.tuple([editorId, editorId])),
                links: z.array(z.tuple([editorId, editorId])),
                transitions: z.array(z.tuple([editorId, editorId])),
                markers: z.array(z.tuple([editorId, editorId])).optional(),
                ducking: z.array(z.tuple([editorId, editorId])).optional(),
                groups: z.array(z.tuple([editorId, editorId])).optional(),
              })
              .strict(),
          })
          .strict(),
      )
      .max(EDITOR_LIMITS.clips),
  })
  .strict();
export type TimelineDocumentV1 = z.infer<typeof timelineDocumentV1Schema>;

export const editorAssemblyPinSchema = z
  .object({
    assemblyId: editorId,
    assemblyRevision: editorRevision,
    timelineId: editorId,
    timelineRevision: editorRevision,
  })
  .strict();
export type EditorAssemblyPin = z.infer<typeof editorAssemblyPinSchema>;
export const FILM_DOCUMENT_REF_LIMIT = 2_000;
export const filmDuckingRouteSchema = timelineDocumentV1Schema.shape.ducking.element
  .extend({
    sceneDialogueRefIds: z.array(editorId).max(FILM_DOCUMENT_REF_LIMIT).optional(),
  })
  .strict();
export const subtitleDocumentRefSchema = z
  .object({ filmTimelineId: editorId, filmRevision: editorRevision })
  .strict();
export const subtitleStateSchema = z.enum(['current', 'needs_reconform']);
export type SubtitleDocumentRef = z.infer<typeof subtitleDocumentRefSchema>;
export type SubtitleState = z.infer<typeof subtitleStateSchema>;
export const SUBTITLE_MINIMUM_MS = 500;
export const SUBTITLE_LINE_LENGTH = 42;
export const SUBTITLE_CUE_LIMIT = 1000;
export const subtitleHasBurnInBraces = (text: string) => /[{}]/u.test(text);
const subtitleCueSchema = z
  .object({
    id: editorId,
    startFrame: editorTicks,
    endFrame: editorTicks,
    text: z
      .string()
      .min(1)
      .max(512)
      .refine(
        (text) =>
          text
            .split('\n')
            .every(
              (line) =>
                !!line.trim() && Array.from(line.normalize('NFC')).length <= SUBTITLE_LINE_LENGTH,
            ) && !/[\u0000-\u0009\u000b-\u001f\u007f]/u.test(text),
      ),
  })
  .strict();
const subtitleCues = z.array(subtitleCueSchema).max(SUBTITLE_CUE_LIMIT);
const subtitleBody = z.object({ cues: subtitleCues, burnIn: z.boolean() }).strict();
export const subtitleDocumentSchema = subtitleBody
  .extend({
    schemaVersion: z.literal(1),
    documentKind: z.literal('subtitle'),
    ref: subtitleDocumentRefSchema,
  })
  .strict();
export type SubtitleCue = z.infer<typeof subtitleCueSchema>;
export type SubtitleDocument = z.infer<typeof subtitleDocumentSchema>;
export type SubtitleReconform = {
  cues: SubtitleCue[];
  dropped: Array<{
    cue: SubtitleCue;
    reason: 'source_removed' | 'ambiguous' | 'discontinuous' | 'overlap';
  }>;
};

const filmTransitionPreset = z.enum(['cut', 'dissolve', 'fadeblack']);
const filmAudioFinishing = z
  .object({
    defaultTransition: filmTransitionPreset,
    joins: z
      .array(
        z
          .object({
            fromRefId: editorId,
            toRefId: editorId,
            preset: filmTransitionPreset,
          })
          .strict(),
      )
      .max(FILM_DOCUMENT_REF_LIMIT),
    soloTrackIds: z.array(editorId).max(16),
  })
  .strict();
export type FilmAudioFinishing = z.infer<typeof filmAudioFinishing>;
export const filmDocumentV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    documentKind: z.literal('film'),
    output: timelineDocumentV1Schema.shape.output,
    refs: z
      .array(
        z
          .object({ refId: editorId, pin: editorAssemblyPinSchema, startFrame: editorTicks })
          .strict(),
      )
      .max(FILM_DOCUMENT_REF_LIMIT),
    tracks: z.array(editorTrackSchema).max(16),
    clips: timelineDocumentV1Schema.shape.clips,
    linkedGroups: timelineDocumentV1Schema.shape.linkedGroups,
    markers: z
      .array(
        timelineDocumentV1Schema.shape.markers.element
          .extend({
            provisional: z.literal(true).optional(),
            sceneOrder: editorRevision.optional(),
          })
          .strict(),
      )
      .max(FILM_DOCUMENT_REF_LIMIT),
    ducking: z.array(filmDuckingRouteSchema).max(EDITOR_LIMITS.routes),
    audioFinishing: filmAudioFinishing.optional(),
    subtitles: subtitleDocumentSchema.optional(),
  })
  .strict();
export type FilmDocumentV1 = z.infer<typeof filmDocumentV1Schema>;
export type EditorDocument = TimelineDocumentV1 | FilmDocumentV1;
export const isFilmDocument = (value: unknown): value is FilmDocumentV1 =>
  value !== null && typeof value === 'object' && 'documentKind' in value;
export type FilmSpan = {
  kind: 'scene' | 'gap' | 'placeholder';
  id: string;
  startFrame: string;
  endFrame: string;
  pin?: EditorAssemblyPin;
};
export type FilmRefStatus =
  | 'current'
  | 'newer_scene_build'
  | 'different_scene_build'
  | 'scene_archived'
  | 'source_unavailable'
  | 'profile_mismatch'
  | 'scene_ready_for_placeholder';
export type FilmPreviewItem = {
  assetId: string | null;
  start: number;
  end: number;
  fps: number;
  label: string;
  refId: string;
  clipId: string | null;
};
export type FilmView = {
  document: FilmDocumentV1;
  subtitleStatus?: { state: SubtitleState; reconform?: SubtitleReconform };
  spans: FilmSpan[];
  refs: Array<{
    refId: string;
    sceneOrder: number;
    title: string;
    status: FilmRefStatus;
    head: EditorAssemblyPin;
    archived: boolean;
    pinningFilms?: Array<{ assemblyId: string; title: string; timelineRevision: number }>;
  }>;
  previewItems: FilmPreviewItem[];
  previewDifferences: Array<{
    kind: string;
    ids: string[];
    label: string;
    /** Original native disclosure stays intact; null means verified audio covers the item. */
    remainingWhenAudioActive?: { ids: string[]; label: string } | null;
  }>;
  overlapWarnings: Array<{ clipId: string; refIds: string[] }>;
  pinUpdatePreview?: {
    refId: string;
    oldPin: EditorAssemblyPin;
    newPin: EditorAssemblyPin;
    oldDurationFrames: string;
    newDurationFrames: string;
    deltaFrames: string;
    filmClipsMoved: [];
    overlapChanged: string[];
  };
};
const compositionPlacement = {
  child: editorAssemblyPinSchema,
  destinationFrame: editorTicks,
  // Every child track gets a new isolated bus, inserted at this order in the parent.
  targetTracks: z
    .array(z.object({ childTrackId: editorId, order: editorInteger }).strict())
    .max(EDITOR_LIMITS.tracks),
};

const commandBase = {
  schemaVersion: z.literal(1),
  commandId: editorId,
  actorKind: z.enum(['person', 'fixture']),
};
const ids = z.array(editorId).max(EDITOR_LIMITS.clips);
export const editorOperationSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('insertSceneRef'),
      refId: editorId,
      pin: editorAssemblyPinSchema,
      startFrame: editorTicks,
    })
    .strict(),
  z.object({ kind: z.literal('setFilmAudioFinishing'), settings: filmAudioFinishing }).strict(),
  z.object({ kind: z.literal('setFilmSubtitles'), subtitles: subtitleBody.nullable() }).strict(),
  z
    .object({
      kind: z.literal('reconformFilmSubtitles'),
      droppedCueIds: z.array(editorId).max(SUBTITLE_CUE_LIMIT),
      burnIn: z.boolean().optional(),
    })
    .strict(),
  z.object({ kind: z.literal('removeSceneRef'), refId: editorId }).strict(),
  z.object({ kind: z.literal('moveSceneRef'), refId: editorId, startFrame: editorTicks }).strict(),
  z
    .object({
      kind: z.literal('updateSceneRefPin'),
      refId: editorId,
      oldPin: editorAssemblyPinSchema,
      newPin: editorAssemblyPinSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('replaceSceneRef'),
      refId: editorId,
      oldPin: editorAssemblyPinSchema,
      newPin: editorAssemblyPinSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('addFilmPlaceholder'),
      marker: filmDocumentV1Schema.shape.markers.element,
    })
    .strict(),
  z
    .object({
      kind: z.literal('replaceFilmPlaceholder'),
      markerId: editorId,
      refId: editorId,
      pin: editorAssemblyPinSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('resizeFilmPlaceholder'),
      markerId: editorId,
      expectedFrames: editorTicks,
      newDurationFrames: editorTicks,
    })
    .strict(),
  z
    .object({
      kind: z.literal('setOutputProfile'),
      output: timelineDocumentV1Schema.shape.output.extend({
        fitPolicy: z.enum(['contain', 'crop']),
      }),
      conversionPlan: z
        .array(
          z
            .object({
              kind: z.enum([
                'clip',
                'track',
                'marker',
                'transition',
                'compositionGroup',
                'ducking',
              ]),
              id: editorId,
              field: z.enum([
                'startFrame',
                'durationFrames',
                'frame',
                'endFrame',
                'offsetFrames',
                'fromHandleFrames',
                'toHandleFrames',
                'fades.in',
                'fades.out',
                'opacityFades.in',
                'opacityFades.out',
              ]),
              from: editorTicks,
              to: editorTicks,
            })
            .strict(),
        )
        .max(8192)
        .optional(),
    })
    .strict(),
  z.object({ kind: z.literal('insertAssemblyRevision'), ...compositionPlacement }).strict(),
  z
    .object({
      kind: z.literal('updateFromShot'),
      compositionGroupId: editorId,
      oldChild: editorAssemblyPinSchema,
      newChild: editorAssemblyPinSchema,
      ripple: z
        .object({
          rippleTrackIds: ids,
          linkedClipIds: ids,
          reservedMarkerIds: ids.optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('insert'),
      clip: editorClipSchema,
      mode: z.enum(['insert', 'overwrite']),
      rippleTrackIds: ids,
      overwriteClipIds: ids,
    })
    .strict(),
  z
    .object({
      kind: z.literal('trim'),
      clipId: editorId,
      edge: z.enum(['in', 'out']),
      sourceInPTS: editorTicks,
      sourceOutPTS: editorTicks,
      rippleTrackIds: ids,
    })
    .strict(),
  z.object({ kind: z.literal('split'), clipId: editorId, frame: editorTicks }).strict(),
  z
    .object({
      kind: z.literal('move'),
      moves: z
        .array(z.object({ clipId: editorId, trackId: editorId, startFrame: editorTicks }).strict())
        .min(1)
        .max(EDITOR_LIMITS.clips),
      linkedClipIds: ids,
      rippleTrackIds: ids,
      rippleFromFrame: editorTicks,
      rippleDeltaFrames: editorSignedTicks,
    })
    .strict(),
  z
    .object({
      kind: z.literal('delete'),
      clipIds: ids.min(1).optional(),
      linkedClipIds: ids,
      interval: z
        .object({ trackIds: ids.min(1), startFrame: editorTicks, endFrame: editorTicks })
        .strict()
        .optional(),
    })
    .strict()
    .refine((value) => !!value.clipIds !== !!value.interval),
  z
    .object({
      kind: z.literal('rippleDelete'),
      reservedMarkerIds: ids.optional(),
      clipIds: ids.min(1).optional(),
      linkedClipIds: ids,
      trackIds: ids.min(1),
      startFrame: editorTicks,
      endFrame: editorTicks,
    })
    .strict(),
  z.object({ kind: z.literal('addTrack'), track: editorTrackSchema }).strict(),
  z.object({ kind: z.literal('archiveTrack'), trackId: editorId, removeClipIds: ids }).strict(),
  z.object({ kind: z.literal('reorderTracks'), trackIds: ids }).strict(),
  z
    .object({
      kind: z.literal('setTrackState'),
      trackId: editorId,
      locked: z.boolean(),
      enabled: z.boolean(),
      ...mix,
    })
    .strict(),
  z
    .object({
      kind: z.literal('replaceTake'),
      clipId: editorId,
      segmentId: editorId,
      segmentRevision: editorRevision,
      sourceInPTS: editorTicks,
      preservePositionAndDuration: z.literal(true),
    })
    .strict(),
  z
    .object({
      kind: z.literal('setTransition'),
      transition: timelineDocumentV1Schema.shape.transitions.element,
    })
    .strict(),
  z.object({ kind: z.literal('removeTransition'), transitionId: editorId }).strict(),
  z.object({ kind: z.literal('setMix'), target: endpoint, mix: editorMixSchema }).strict(),
  z.object({ kind: z.literal('setAudioRole'), target: endpoint, audioRole: role }).strict(),
  z
    .object({
      kind: z.literal('setDucking'),
      route: filmDuckingRouteSchema,
    })
    .strict(),
  z
    .object({ kind: z.literal('setFit'), clipId: editorId, fit: editorClipSchema.shape.fit })
    .strict(),
  z
    .object({
      kind: z.literal('addMarker'),
      marker: timelineDocumentV1Schema.shape.markers.element,
    })
    .strict(),
  z
    .object({
      kind: z.literal('updateMarker'),
      marker: timelineDocumentV1Schema.shape.markers.element,
      expectedItemRevision: editorRevision,
    })
    .strict(),
  z
    .object({
      kind: z.literal('archiveMarker'),
      markerId: editorId,
      expectedItemRevision: editorRevision,
    })
    .strict(),
  z.object({ kind: z.literal('undo') }).strict(),
  z.object({ kind: z.literal('redo') }).strict(),
  z.object({ kind: z.literal('restoreRevision'), revision: editorRevision }).strict(),
]);
export type EditorOperation = z.infer<typeof editorOperationSchema>;
// Keep operation payloads intact until the transaction checks the global receipt namespace.
export const editorCommandSchema = z
  .object({
    ...commandBase,
    timelineId: editorId,
    expectedTimelineRevision: editorRevision,
    expectedHistoryCursorId: editorId.nullable(),
    operations: z.array(z.record(z.string(), z.unknown())).min(1).max(EDITOR_LIMITS.operations),
  })
  .strict();
export type EditorCommand = z.infer<typeof editorCommandSchema>;
const proposalBasis = z.enum(['technical', 'semantic']);
const proposalRange = z
  .object({ sourceId: editorId, inPTS: editorTicks, outPTS: editorTicks, timebase: editorRational })
  .strict();
const proposalReason = editorId; // Closed data tokens; never executable expressions or free text.
export const editorProposalSourceBindingSchema = z
  .object({
    sourceId: editorId,
    sourceKind: z.enum(['generated_take', 'imported_media']),
    assetId: editorId,
    sha256: editorDigest,
    probeDigest: editorDigest,
    segmentId: editorId.optional(),
    segmentRevision: editorRevision.optional(),
    scopeBindingDigest: editorDigest,
    generatedShotBinding: z
      .object({
        shotOwnerId: editorId,
        shotSpecRevision: editorRevision,
        scriptRevision: editorRevision.optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((v) => (v.segmentId === undefined) === (v.segmentRevision === undefined));
export const editProposalV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    proposalId: editorId,
    producer: z
      .object({
        kind: editorId,
        name: editorId,
        version: editorRevision,
        model: editorId.optional(),
        analysisRunId: editorId.optional(),
      })
      .strict(),
    contentId: editorId,
    assemblyId: editorId,
    timelineId: editorId,
    targetTimelineRevision: editorRevision,
    targetAssemblyRevision: editorRevision,
    targetDocumentDigest: editorDigest,
    profileId: editorId,
    profileVersion: editorRevision,
    profileDigest: editorDigest,
    workflowRunId: editorId.optional(),
    workflowItemId: editorId.optional(),
    technicalCoverage: z
      .object({
        inspected: z.array(proposalRange).max(512),
        unknown: z.array(proposalRange).max(512),
      })
      .strict()
      .optional(),
    sourceBindings: z.array(editorProposalSourceBindingSchema).max(EDITOR_LIMITS.clips),
    operations: z.array(editorOperationSchema).min(1).max(EDITOR_LIMITS.operations),
    evidence: z
      .array(
        z
          .object({
            evidenceId: editorId,
            assetId: editorId,
            sha256: editorDigest,
            sourceRange: proposalRange.optional(),
            framePTS: editorTicks.optional(),
            findingId: editorId.optional(),
            coverage: z.enum(['frame', 'range', 'full_motion']),
            detectorName: editorId,
            detectorVersion: editorRevision,
          })
          .strict(),
      )
      .max(512),
    assessments: z
      .array(
        z
          .object({
            range: proposalRange,
            basis: proposalBasis,
            verdict: z.enum(['USABLE', 'REJECT', 'UNCERTAIN']),
            confidence: z.number().finite().min(0).max(1).nullable(),
            calibrationId: editorId.optional(),
            reasons: z.array(proposalReason).max(32),
          })
          .strict(),
      )
      .max(512),
    uncertainty: z
      .object({
        categories: z.array(proposalReason).max(32),
        missingEvidence: z.array(editorId).max(64),
        assumptions: z.array(proposalReason).max(32),
      })
      .strict(),
    requiredValidation: z.array(proposalReason).max(32),
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime().optional(),
    proposalDigest: editorDigest,
  })
  .strict();
export type EditProposalV1 = z.infer<typeof editProposalV1Schema>;
export type EditorProposalSourceBinding = z.infer<typeof editorProposalSourceBindingSchema>;
export const editorApplyPolicySchema = z
  .object({
    id: editorId,
    version: editorRevision,
    digest: editorDigest,
    mode: z.enum(['review_each', 'apply_valid_technical']),
  })
  .strict();
const proposalReviewBase = {
  ...commandBase,
  proposalId: editorId,
  proposalDigest: editorDigest,
  expectedReviewRevision: editorRevision,
};
export const editorProposalCreateSchema = z
  .object({
    ...commandBase,
    actorKind: z.literal('fixture'),
    kind: z.literal('createProposal'),
    expectedReviewRevision: z.literal(0),
    proposal: editProposalV1Schema,
  })
  .strict();
export type EditorProposalCreate = z.infer<typeof editorProposalCreateSchema>;
/** Internal person-triggered M09D admission; never a transport create command. */
export const SEGMENT_INTELLIGENCE_PROPOSAL_REGISTRY = {
  'm09d_segment_intelligence:take_selection:1': {
    producer: { kind: 'm09d_segment_intelligence', name: 'take_selection', version: 1 },
    basis: 'technical',
  },
} as const;
export type SegmentIntelligenceProposalCreate = {
  schemaVersion: 1;
  commandId: string;
  actorKind: 'person';
  kind: 'createProposal';
  proposal: EditProposalV1;
  createdAt: string;
};
export class SegmentIntelligenceServiceError extends Error {
  public constructor(
    public readonly code: string,
    public readonly detail: string,
  ) {
    super(code + ': ' + detail);
    this.name = 'SegmentIntelligenceServiceError';
  }
}
/** Closed internal producer admission; transport fixture/create and Apply contracts stay unchanged. */
export const WORKFLOW_PROPOSAL_PRODUCERS = ['m08_qc_pass0:technical_trim_producer:1'] as const;
export const WORKFLOW_PROPOSAL_REGISTRY = {
  'm08_qc_pass0:technical_trim_producer:1': {
    producer: { kind: 'm08_qc_pass0', name: 'technical_trim_producer', version: 1 },
    basis: 'technical',
  },
} as const satisfies Record<
  (typeof WORKFLOW_PROPOSAL_PRODUCERS)[number],
  { producer: EditProposalV1['producer']; basis: 'technical' | 'semantic' }
>;

export const workflowProposalCreateSchema = z
  .object({
    ...commandBase,
    actorKind: z.literal('workflow'),
    producerId: z.enum(WORKFLOW_PROPOSAL_PRODUCERS),
    kind: z.literal('createProposal'),
    expectedReviewRevision: z.literal(0),
    proposal: editProposalV1Schema,
  })
  .strict();
export type WorkflowProposalCreate = z.infer<typeof workflowProposalCreateSchema>;

export type EditProposalProducerRequestV1 = {
  requestId: string;
  targetSnapshot: {
    contentId: string;
    assemblyId: string;
    assemblyRevision: number;
    timelineId: string;
    timelineRevision: number;
    documentDigest: string;
    document: TimelineDocumentV1;
  };
  sourceBindings: EditorProposalSourceBinding[];
  profileDigest: string;
  findingsRefs: string[];
  cancellation: { readonly cancelled: boolean };
};
export type EditProposalProducerResultV1 =
  | { kind: 'proposal'; proposal: EditProposalV1 }
  | {
      kind: 'insufficient';
      reason: 'INSUFFICIENT_FOOTAGE';
      requiredDuration: { frames: string; fps: { num: number; den: number } };
      availableDuration: { frames: string; fps: { num: number; den: number } };
    }
  | { kind: 'needs_review' | 'failed'; reasons: string[] };
/** Pure application port; production composition registers no producer in slice 1b-i. */
export interface EditProposalProducerV1 {
  readonly identity: EditProposalV1['producer'];
  readonly basis: 'technical' | 'semantic';
  produce(input: EditProposalProducerRequestV1): EditProposalProducerResultV1;
}
export const editorRootCommandSchema = z.discriminatedUnion('kind', [
  z
    .object({
      ...commandBase,
      kind: z.literal('createAiDraft'),
      contentId: editorId,
      output: timelineDocumentV1Schema.shape.output,
    })
    .strict(),
  z.object({ ...commandBase, kind: z.literal('undoAiDraft'), draftCommandId: editorId }).strict(),
  z
    .object({
      ...commandBase,
      kind: z.literal('createFilmFromScenes'),
      workspaceId: editorId,
      contentId: editorId,
      title: z.string().trim().min(1).max(256),
      output: timelineDocumentV1Schema.shape.output,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      kind: z.literal('createDraftFromShotOrder'),
      assemblyId: editorId,
      timelineId: editorId,
      expectedRevision: z.literal(0),
      title: z.string().trim().min(1).max(256),
      ownerId: editorId,
      expectedOwnerRevision: editorRevision,
      contentRevision: editorRevision,
      scriptRevision: editorRevision,
      output: timelineDocumentV1Schema.shape.output,
      allowIncomplete: z.boolean(),
      shots: z
        .array(
          z
            .object({
              ownerId: editorId,
              ownerRevision: editorRevision,
              shotRevision: editorRevision,
              shotSpecRevision: editorRevision,
              scriptRevision: editorRevision,
              choiceRevision: editorInteger,
              durationSeconds: editorRevision.max(86400),
              assembly: editorAssemblyPinSchema.optional(),
              source: z
                .object({
                  sourceId: editorId,
                  assetId: editorId,
                  sha256: editorDigest,
                  probeProfileDigest: editorDigest,
                  probeDigest: editorDigest,
                })
                .strict()
                .optional(),
            })
            .strict(),
        )
        .min(1)
        .max(EDITOR_LIMITS.clips),
    })
    .strict(),
  z
    .object({
      ...commandBase,
      // M07 2b-i: one atomic "Tạo bản dựng shot". Ids derive from the command id, so a replay or a
      // reload that lost client state can never create a sibling or an empty assembly.
      kind: z.literal('createShotAssemblyFromSegments'),
      ownerId: editorId,
      expectedOwnerRevision: editorRevision,
      title: z.string().trim().min(1).max(256),
      output: timelineDocumentV1Schema.shape.output,
      segments: z
        .array(z.object({ segmentId: editorId, segmentRevision: editorRevision }).strict())
        .min(1)
        .max(EDITOR_LIMITS.clips),
    })
    .strict(),
  z
    .object({
      ...commandBase,
      kind: z.literal('duplicateAssembly'),
      ownerId: editorId,
      expectedOwnerRevision: editorRevision,
      title: z.string().trim().min(1).max(256),
      source: z
        .object({ assemblyId: editorId, timelineId: editorId, timelineRevision: editorRevision })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...commandBase,
      kind: z.literal('promoteDraft'),
      ownerId: editorId,
      draft: editorAssemblyPinSchema,
      expectedOwnerRevision: editorRevision,
      expectedActiveAssembly: editorAssemblyPinSchema.nullable(),
    })
    .strict(),
  z
    .object({
      ...proposalReviewBase,
      kind: z.literal('applyProposal'),
      expectedTimelineRevision: editorRevision,
      applyPolicy: editorApplyPolicySchema,
    })
    .strict(),
  z
    .object({
      ...proposalReviewBase,
      kind: z.literal('modifyProposal'),
      newProposalId: editorId,
      operations: z.array(z.record(z.string(), z.unknown())).min(1).max(EDITOR_LIMITS.operations),
      reasons: z.array(proposalReason).max(32),
    })
    .strict(),
  z.object({ ...proposalReviewBase, kind: z.literal('rejectProposal') }).strict(),
  z
    .object({
      ...commandBase,
      kind: z.literal('setActiveAssembly'),
      ownerId: editorId,
      expectedOwnerRevision: editorRevision,
      assemblyId: editorId,
      expectedAssemblyRevision: editorRevision,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      kind: z.literal('chooseTake'),
      ownerId: editorId,
      assetId: editorId,
      sha256: editorDigest,
      expectedChoiceRevision: editorInteger,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      kind: z.literal('reviseSegment'),
      segmentId: editorId,
      expectedSegmentRevision: editorRevision,
      sourceId: editorId,
      probeProfileDigest: editorDigest,
      sha256: editorDigest,
      inPTS: editorTicks,
      outPTS: editorTicks,
      timebase: editorRational,
      streams: z.array(editorInteger).min(1).max(16),
    })
    .strict(),
  z
    .object({
      ...commandBase,
      kind: z.enum(['archiveSegment', 'restoreSegment']),
      segmentId: editorId,
      expectedSegmentRevision: editorRevision,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      kind: z.enum(['archiveAssembly', 'restoreAssembly']),
      assemblyId: editorId,
      expectedAssemblyRevision: editorRevision,
      expectedTimelineRevision: editorRevision,
    })
    .strict(),
]);
export type EditorRootCommand = z.infer<typeof editorRootCommandSchema>;
export const editorDeferredRootKindSchema = z.enum([
  'importMedia',
  'archiveImportedMedia',
  'createDraft',
  'replaceTake',
  'insertAssemblyRevision',
  'updateFromShot',
  'setOutputProfile',
]);
export const editorRootRequestSchema = z.union([
  editorRootCommandSchema,
  z.object({ kind: editorDeferredRootKindSchema }).passthrough(),
]);
export type EditorCommandResult = {
  draftCut?: { shots: DraftShotSummary[]; title: string };
  schemaVersion: 1;
  commandId: string;
  kind: 'edit' | 'createProposal' | 'applyAiCut' | EditorRootCommand['kind'];
  id: string;
  revision: number;
  historyCursorId: string | null;
  allocated: Array<{ splitFromClipId: string; clipIds: [string, string] }>;
  assemblySnapshot?: EditorAssemblySnapshot;
  previousAssemblySnapshot?: EditorAssemblySnapshot;
  proposalId?: string;
  proposalDigest?: string;
  compositionGroupIds?: string[];
  filmClipsMoved?: [];
  overlapChanged?: string[];
  filmAssembly?: {
    ownerId: string;
    assemblyId: string;
    timelineId: string;
    timelineRevision: number;
  };
  /** Shot-cut creation or duplication: the new cut and the populated timeline revision. */
  shotAssembly?: {
    assemblyId: string;
    timelineId: string;
    timelineRevision: number;
    editCommandId: string;
    clipIds: string[];
  };
  draft?: {
    assemblyId: string;
    timelineId: string;
    editCommandId: string;
    inputSnapshot: Pick<
      Extract<EditorRootCommand, { kind: 'createDraftFromShotOrder' }>,
      'ownerId' | 'expectedOwnerRevision' | 'contentRevision' | 'scriptRevision' | 'shots'
    >;
    choices: Array<{
      ownerId: string;
      selection: 'assembly' | 'take_choice' | 'tentative';
      assetId: string | null;
      assembly: EditorAssemblyPin | null;
    }>;
    gaps: Array<{
      ownerId: string;
      startFrame: string;
      durationFrames: string;
      reason: 'missing' | 'short';
    }>;
  };
};
export type EditorAssemblySnapshot = {
  id: string;
  ownerId: string;
  title: string;
  ordinal: number;
  revision: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/**
 * Why a probe is outside the supported timestamp profile (M07 2a, design §6). Unknown never becomes
 * a duration: an unsupported document keeps only what was observed, with unknown timing as null.
 */
export const editorProbeUnsupportedReasons = [
  'vfr',
  'irregular_pts',
  'contradictory_spans',
  'missing_duration',
  'too_many_frames',
  'unknown_codec_timing',
  'unknown_stream',
  'audio_timebase',
  'probe_timeout',
  'probe_killed',
  'probe_failed',
] as const;
export type EditorProbeUnsupportedReason = (typeof editorProbeUnsupportedReasons)[number];
export const EDITOR_PROBE_FRAME_CAP = 10000;
export const editorProbeSchema = z
  .object({
    profileDigest: editorDigest,
    resultDigest: editorDigest,
    toolDigest: editorDigest,
    evidence: z.enum(['trusted_fixture', 'ffprobe']),
    status: z.enum(['supported', 'unsupported']),
    unsupportedReason: z.enum(editorProbeUnsupportedReasons).optional(),
    containerDuration: editorTicks.nullable(),
    audioLoudness: audioLoudnessSchema.optional(),
    /** When present, the unit of `containerDuration` (ffprobe: microseconds). */
    containerTimebase: editorRational.optional(),
    streams: z
      .array(
        z
          .object({
            index: editorInteger,
            kind: z.enum(['video', 'audio']),
            /** First presented PTS in `timebase`; frame lists and `endPTS` are relative to it. */
            originPTS: editorSignedTicks.nullable(),
            timebase: editorRational,
            /** End-exclusive span relative to `originPTS`. */
            endPTS: editorTicks.nullable(),
            framePTS: z.array(editorTicks).max(EDITOR_PROBE_FRAME_CAP),
            keyframePTS: z.array(editorTicks).max(EDITOR_PROBE_FRAME_CAP),
            indexRef: editorId.nullable(),
            durationEvidence: z.enum(['fixture_verified', 'probe_verified', 'unknown']),
            fps: editorRational.nullable().optional(),
            codec: z
              .string()
              .regex(/^[a-z0-9_]{1,32}$/u)
              .nullable()
              .optional(),
            width: editorInteger.nullable().optional(),
            height: editorInteger.nullable().optional(),
            sampleRate: editorInteger.nullable().optional(),
            channels: editorInteger.nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(16),
  })
  .strict()
  .superRefine((probe, context) => {
    const issue = (message: string) => context.addIssue({ code: 'custom', message });
    // Evidence and per-stream verification come from the same producer; they never mix.
    const verified = probe.evidence === 'ffprobe' ? 'probe_verified' : 'fixture_verified';
    for (const stream of probe.streams) {
      if (stream.durationEvidence !== 'unknown' && stream.durationEvidence !== verified)
        issue('durationEvidence does not match evidence');
      if (
        stream.durationEvidence !== 'unknown' &&
        (stream.originPTS === null || stream.endPTS === null)
      )
        issue('verified stream timing is required');
    }
    if (probe.unsupportedReason !== undefined && probe.status !== 'unsupported')
      issue('a supported probe has no unsupported reason');
    if (probe.evidence === 'ffprobe') {
      if (probe.status === 'unsupported' && probe.unsupportedReason === undefined)
        issue('an unsupported ffprobe document names its reason');
      if (
        probe.status === 'supported' &&
        probe.streams.some((s) => s.durationEvidence === 'unknown')
      )
        issue('a supported ffprobe document verifies every stream');
    }
  });
export type EditorProbe = z.infer<typeof editorProbeSchema>;
const base = {
  schemaVersion: z.literal(1),
  commandId: editorId,
  id: editorId,
  expectedRevision: z.literal(0),
  actorKind: z.enum(['person', 'fixture']),
};
export const editorCreateSchema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('workspace'), projectId: editorId }).strict(),
  z
    .object({
      ...base,
      kind: z.literal('owner'),
      workspaceId: editorId,
      contentId: editorId,
      scope: z.enum(['shot', 'scene', 'film']),
      sceneOrder: editorRevision.nullable(),
      shotId: editorId.nullable(),
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('generatedSource'),
      workspaceId: editorId,
      ownerId: editorId,
      assetId: editorId,
      sha256: editorDigest,
      probe: editorProbeSchema,
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('segment'),
      ownerId: editorId,
      sourceId: editorId,
      probeProfileDigest: editorDigest,
      sha256: editorDigest,
      inPTS: editorTicks,
      outPTS: editorTicks,
      timebase: editorRational,
      streams: z.array(editorInteger).min(1).max(16),
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('assembly'),
      ownerId: editorId,
      expectedOwnerRevision: editorRevision,
      title: z.string().trim().min(1).max(256),
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('timeline'),
      assemblyId: editorId,
      expectedAssemblyRevision: editorRevision,
      document: timelineDocumentV1Schema,
    })
    .strict(),
]);
export type EditorCreate = z.infer<typeof editorCreateSchema>;
// Deliberately not part of the transport schema: synthetic imported media exists only in tests.
export const editorImportFixtureSchema = z
  .object({
    ...base,
    actorKind: z.literal('fixture'),
    kind: z.literal('importFixture'),
    workspaceId: editorId,
    contentId: editorId,
    importedAssetId: editorId,
    sha256: editorDigest,
    mediaKind: z.enum(['audio', 'video']),
    mimeType: z.enum(['audio/wav', 'audio/mpeg', 'audio/mp4', 'video/mp4', 'video/webm']),
    sizeBytes: editorRevision,
    originalBasename: z
      .string()
      .regex(/^[^\\/:*?"<>|]{1,128}$/u)
      .refine((value) => {
        for (const char of value) if (char.charCodeAt(0) < 32) return false;
        return true;
      }),
    provenance: z.object({ origin: z.literal('synthetic_fixture'), fixtureId: editorId }).strict(),
    probe: editorProbeSchema,
  })
  .strict();
export type EditorImportFixture = z.infer<typeof editorImportFixtureSchema>;
export const editorReadSchema = z
  .object({
    kind: z.enum([
      'workspace',
      'owner',
      'source',
      'segment',
      'assembly',
      'timeline',
      'receipt',
      'proposal',
      'proposals',
      'film',
    ]),
    id: editorId,
    revision: editorRevision.optional(),
    compareSceneRef: z
      .object({ refId: editorId, newPin: editorAssemblyPinSchema })
      .strict()
      .optional(),
    compareComposition: z
      .object({ compositionGroupId: editorId, newChild: editorAssemblyPinSchema })
      .strict()
      .optional(),
  })
  .strict();
export type EditorRead = z.infer<typeof editorReadSchema>;
export type EditorCreationResult = {
  schemaVersion: 1;
  commandId: string;
  kind: EditorCreate['kind'] | 'importFixture';
  id: string;
  revision: 1;
};
export type EditorRecord = {
  id: string;
  kind: EditorRead['kind'];
  revision: number;
  data: Record<string, unknown>;
};
export type EditorErrorCode =
  | 'EDITOR_IMPORT_INVALID'
  | 'EDITOR_IMPORT_SIZE_EXCEEDED'
  | 'EDITOR_IMPORT_MIME_UNSUPPORTED'
  | 'EDITOR_IMPORT_BUSY'
  | 'EDITOR_ASSEMBLY_PINNED'
  | 'EDITOR_FILM_INTEGRITY'
  | 'EDITOR_COMPOSITION_UNSUPPORTED_ELEMENT'
  | 'EDITOR_COMPOSITION_CONFLICT'
  | 'EDITOR_ASSEMBLY_CYCLE'
  | 'EDITOR_DRAFT_INCOMPLETE'
  | 'EDITOR_DRAFT_SOURCE_CHANGED'
  | 'EDITOR_PROMOTION_CONFLICT'
  | 'EDITOR_PROFILE_CONFLICT'
  | 'EDITOR_TRACK_LOCKED'
  | 'EDITOR_SOURCE_PINNED'
  | 'EDITOR_ACTIVE_ASSEMBLY'
  | 'EDITOR_REPLACEMENT_TOO_SHORT'
  | 'EDITOR_DUCKING_SOURCE_REQUIRED'
  | 'EDITOR_PROPOSAL_STALE'
  | 'EDITOR_PROPOSAL_INVALID'
  | 'EDITOR_OVERLAP'
  | 'EDITOR_SPLIT_AT_EDGE'
  | 'EDITOR_RIPPLE_SCOPE_REQUIRED'
  | 'EDITOR_TRACK_NOT_EMPTY'
  | 'EDITOR_HISTORY_CONFLICT'
  | 'EDITOR_OWNER_HAS_HISTORY'
  | 'EDITOR_ARCHIVED'
  | 'EDITOR_COMMAND_ID_REUSED'
  | 'EDITOR_DOCUMENT_INVALID'
  | 'EDITOR_BGM_REPEAT_LIMIT'
  | 'EDITOR_SUBTITLE_BURN_IN_BRACES'
  | 'EDITOR_SUBTITLE_INVALID'
  | 'EDITOR_SUBTITLE_NEEDS_RECONFORM'
  | 'EDITOR_DOCUMENT_LIMIT'
  | 'EDITOR_FADE_INVALID'
  | 'EDITOR_FEATURE_UNSUPPORTED'
  | 'EDITOR_GEOMETRY_INVALID'
  | 'EDITOR_HANDLE_TOO_SHORT'
  | 'EDITOR_MIX_INVALID'
  | 'EDITOR_NOT_FOUND'
  | 'EDITOR_NO_AUDIO'
  | 'EDITOR_ORDER_INVALID'
  | 'EDITOR_PROBE_UNSUPPORTED_TIMING'
  | 'EDITOR_RANGE_INVALID'
  | 'EDITOR_REVISION_CONFLICT'
  | 'EDITOR_SCOPE_MISMATCH'
  | 'EDITOR_SOURCE_UNAVAILABLE'
  | 'EDITOR_LINKED_GROUP_DIVERGED'
  | 'EDITOR_TAKE_NOT_FROM_SHOT'
  | 'EDITOR_TIME_OVERFLOW'
  | 'EDITOR_TRACK_MAP_INVALID';
export class EditorError extends Error {
  public constructor(
    public readonly code: EditorErrorCode,
    public readonly affectedIds: string[] = [],
  ) {
    super(affectedIds.length ? `${code}: ${affectedIds.join(', ')}` : code);
    this.name = 'EditorError';
  }
}
/**
 * M07 2b-i: the content editor's library read model (Cảnh → Shot → Take / Bản dựng shot). One read,
 * never a write. Ranges are decimal tick strings; nothing is converted to rounded seconds here.
 */
export const editorLibraryInputSchema = z.object({ contentId: editorId }).strict();
export type EditorLibraryOwnerView = {
  ownerId: string;
  revision: number;
  activeAssemblyId: string | null;
};
export type EditorLibraryProbeView = {
  profileDigest: string;
  evidence: 'trusted_fixture' | 'ffprobe';
  status: 'supported' | 'unsupported';
  unsupportedReason: EditorProbeUnsupportedReason | null;
  /** The verified video span; null unless the probe is supported and the span is verified. */
  video: {
    endPTS: string;
    timebase: { num: number; den: number };
    frameCount: number;
    fps: { num: number; den: number } | null;
  } | null;
};
export type EditorLibraryTakeView = {
  assetId: string;
  sha256: string;
  mimeType: string;
  jobId: string;
  jobCreatedAt: string;
  candidateOrdinal: number;
  /** Quarantined media stays listed with its reason; it is never offered for a new range. */
  available: boolean;
  unavailableReason: 'quarantined' | null;
  source: { sourceId: string; probes: EditorLibraryProbeView[] } | null;
};
export type EditorLibrarySegmentView = {
  segmentId: string;
  revision: number;
  archived: boolean;
  sourceId: string;
  assetId: string | null;
  probeProfileDigest: string;
  sha256: string;
  inPTS: string;
  outPTS: string;
  timebase: { num: number; den: number };
  streams: number[];
  createdAt: string;
  updatedAt: string;
};
export type EditorLibraryClipView = {
  clipId: string;
  revision: number;
  trackId: string;
  segmentId: string;
  segmentRevision: number;
  sourceInPTS: string;
  sourceOutPTS: string;
  startFrame: string;
  durationFrames: string;
};
export type EditorLibraryAssemblyView = {
  assemblyId: string;
  title: string;
  ordinal: number;
  revision: number;
  archived: boolean;
  createdBy: 'shot_cut' | 'draft' | 'manual';
  timelineId: string | null;
  timelineRevision: number | null;
  historyCursorId: string | null;
  fps: { num: number; den: number } | null;
  /** End-exclusive maximum active clip end or reserved range end, in output frames. */
  durationFrames: string;
  clips: EditorLibraryClipView[];
};
export type EditorLibraryShotView = {
  /** The canonical discriminator: `legacy_primary` for the implicit or primary shot, else its id. */
  key: string;
  shotId: string | null;
  shotOrder: number | null;
  isPrimary: boolean;
  archived: boolean;
  /** The script target in whole seconds; never stretched into source duration. */
  targetSeconds: number | null;
  owner: EditorLibraryOwnerView | null;
  choice: { assetId: string; revision: number } | null;
  takes: EditorLibraryTakeView[];
  segments: EditorLibrarySegmentView[];
  assemblies: EditorLibraryAssemblyView[];
};
export type EditorLibrarySceneAssemblyView = EditorLibraryAssemblyView & {
  isActive: boolean;
  blocks: Array<{
    groupId: string;
    pin: EditorAssemblyPin;
    shotKey: string | null;
    pinnedAssemblyArchived: boolean;
    startFrame: string;
    endFrame: string;
    childExtentFrames: string;
    localEditIds: string[];
  }>;
  reservations: Array<{
    markerId: string;
    revision: number;
    frame: string;
    endFrame: string;
    label: string;
  }>;
};
export type EditorLibrarySceneView = {
  sceneOrder: number;
  title: string;
  targetSeconds: number | null;
  owner: EditorLibraryOwnerView | null;
  shots: EditorLibraryShotView[];
  /** Includes archived assemblies, in ordinal order. */
  assemblies: EditorLibrarySceneAssemblyView[];
};
export type EditorLibraryView = {
  /** Present on production library reads; optional for older read-model consumers. */
  importedSources?: EditorLibraryImportedSourceView[];
  contractVersion: 1;
  contentId: string;
  projectId: string;
  workspaceId: string | null;
  filmOwner: EditorLibraryOwnerView | null;
  filmAssemblies?: Array<{
    assemblyId: string;
    title: string;
    ordinal: number;
    revision: number;
    archived: boolean;
    timelineId: string | null;
    timelineRevision: number | null;
    legacyFlat: boolean;
    durationFrames: string;
  }>;
  scenes: EditorLibrarySceneView[];
};
export type EditorFilmReadHooks = {
  phase: <T>(label: string, operation: () => T) => T;
  yield: (label: string) => Promise<void>;
};
/** Request-local data only. Mutable statuses/availability never enter the revision cache. */
export type EditorFilmReadBundle = {
  timeline: EditorRecord;
  film: EditorRecord | null;
  sceneRecords: EditorRecord[];
  assemblyRecords: EditorRecord[];
};
export interface StudioEditorPersistencePort {
  editorPreviewAudioSource?(contentId: string, sourceId: string): PreviewAudioSource | null;
  editorCreate(input: EditorCreate, correlationId: string): EditorCreationResult;
  editorLibrary?(contentId: string): EditorLibraryView;
  editorRead(input: EditorRead): EditorRecord | null;
  editorReadFilmPaged?(
    input: EditorRead,
    hooks: EditorFilmReadHooks,
  ): Promise<EditorFilmReadBundle | null>;
  /** Synchronous render planning read scope; caches never survive a request or a write. */
  editorRenderRead?<T>(operation: (read: (input: EditorRead) => EditorRecord | null) => T): T;
  editorCommand(input: EditorCommand, correlationId: string): EditorCommandResult;
  editorRootCommand(input: EditorRootCommand, correlationId: string): EditorCommandResult;
  editorProposalCreate?(input: EditorProposalCreate, correlationId: string): EditorCommandResult;
  /** M07 2a production registration; only the application's ready-adapter path reaches it. */
  editorRegisterProbedSource?(
    input: Extract<EditorCreate, { kind: 'generatedSource' }>,
    correlationId: string,
  ): EditorSourceRegistrationResult;
  /** The registered generated-take source for an asset, if any, and its probe profile digests. */
  editorGeneratedSourceForAsset?(assetId: string): {
    sourceId: string;
    sha256: string;
    probes: Array<{ profileDigest: string; status: 'supported' | 'unsupported' }>;
  } | null;
}
/**
 * Idempotent per asset and probe profile: `created` says whether this call wrote the source (with
 * its receipt and probe), only a new probe-profile row for an existing source, or nothing.
 */
export type EditorSourceRegistrationResult = {
  schemaVersion: 1;
  sourceId: string;
  probeProfileDigest: string;
  status: 'supported' | 'unsupported';
  created: 'source' | 'probe' | 'none';
};
