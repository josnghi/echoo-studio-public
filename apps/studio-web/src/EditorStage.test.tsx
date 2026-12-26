import { simulateEditorCommands } from '../../../packages/domain/src/editor-commands';
import { shotCutTrack, shotCutClips } from '../../../packages/contracts/src/editor-shot-cut';
import { duplicateAssemblyDocument } from '../../../packages/domain/src/editor-duplicate';
import type {
  TimelineDocumentV1,
  EditorOperation,
} from '../../../packages/contracts/src/studio-editor';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BrowserApplicationError,
  type StudioBrowserClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import { ControlPlaneTransportError } from '../../../packages/loopback-transport/src/contracts/errors';
import type { MediaToolingView } from '../../../packages/loopback-transport/src/contracts/index';
import type { StudioContentView } from '../../../packages/loopback-transport/src/contracts/studio';
import type {
  EditorLibrarySegmentView,
  EditorLibraryTakeView,
  EditorLibraryView,
  EditorProbe,
} from '../../../packages/loopback-transport/src/contracts/index';
import { EditorStage } from './EditorStage';
import { editorPendingStorageKey } from './editor-commands';
import { I18nProvider } from './i18n';

/**
 * M07 2b-i component tests. The fake below plays the server: it applies each shared command to its
 * own library and answers with receipts, so the UI can only show what the "server" acknowledged.
 */
const digest = (c: string) => c.repeat(64);
const tooling = (state: MediaToolingView['state']): MediaToolingView => ({
  contractVersion: 1,
  state,
  reason: state === 'ready' ? null : 'not_configured',
  checkedAt: null,
  ffmpegVersion: null,
  ffprobeVersion: null,
  ffmpegShortHash: null,
  ffprobeShortHash: null,
  architecture: null,
  licence: null,
  encoderCount: null,
  filterCount: null,
  diagnostic: null,
});
/** 30 fps in a 1/15360 timebase: frame k starts at k × 512 ticks. */
function probe(frames = 300, status: 'supported' | 'unsupported' = 'supported'): EditorProbe {
  const supported = status === 'supported';
  return {
    profileDigest: digest('p'),
    resultDigest: digest('r'),
    toolDigest: digest('t'),
    evidence: 'ffprobe',
    status,
    ...(supported ? {} : { unsupportedReason: 'vfr' as const }),
    containerDuration: supported ? String(frames * 33333) : null,
    streams: [
      {
        index: 0,
        kind: 'video',
        originPTS: supported ? '0' : null,
        timebase: { num: 1, den: 15360 },
        endPTS: supported ? String(frames * 512) : null,
        framePTS: supported ? Array.from({ length: frames }, (_, i) => String(i * 512)) : [],
        keyframePTS: supported ? ['0'] : [],
        indexRef: null,
        durationEvidence: supported ? 'probe_verified' : 'unknown',
        fps: { num: 30, den: 1 },
        codec: 'h264',
        width: 720,
        height: 1280,
      },
    ],
  };
}
function sourceOf(id: string, p: EditorProbe) {
  const video = p.streams[0]!;
  return {
    sourceId: id,
    probes: [
      {
        profileDigest: p.profileDigest,
        evidence: p.evidence,
        status: p.status,
        unsupportedReason: p.unsupportedReason ?? null,
        video:
          p.status === 'supported'
            ? {
                endPTS: video.endPTS!,
                timebase: video.timebase,
                frameCount: video.framePTS.length,
                fps: video.fps ?? null,
              }
            : null,
      },
    ],
  };
}
function take(key: string, options: Partial<EditorLibraryTakeView> = {}): EditorLibraryTakeView {
  return {
    assetId: `take_${key}`,
    sha256: digest(key === 'b' ? 'b' : 'a'),
    mimeType: 'video/mp4',
    jobId: `job_${key}`,
    jobCreatedAt: '2026-10-18T00:00:00.000Z',
    candidateOrdinal: 1,
    available: true,
    unavailableReason: null,
    source: null,
    ...options,
  };
}

type FakeOptions = {
  registered?: boolean;
  nativeAudio?: boolean;
  tooling?: MediaToolingView['state'];
  unsupported?: boolean;
  takes?: EditorLibraryTakeView[];
};
function fakeEditor(options: FakeOptions = {}) {
  const makeProbe = () => {
    const p = probe(300, options.unsupported ? 'unsupported' : 'supported');
    if (options.nativeAudio)
      p.streams.push({
        ...p.streams[0]!,
        index: 1,
        kind: 'audio',
        codec: 'aac',
        timebase: { num: 1, den: 48000 },
        endPTS: '480000',
        framePTS: [],
        keyframePTS: [],
        fps: undefined,
        sampleRate: 48000,
        channels: 2,
      });
    return p;
  };
  const probes = new Map<string, EditorProbe>();
  const segmentHistory = new Map<string, EditorLibrarySegmentView>();
  const takes = options.takes ?? [
    take('a'),
    take('b'),
    take('q', { available: false, unavailableReason: 'quarantined' }),
  ];
  if (options.registered)
    for (const t of takes.filter((x) => x.available)) {
      const p = makeProbe();
      probes.set(`src_${t.assetId}`, p);
      t.source = sourceOf(`src_${t.assetId}`, p);
    }
  const library: EditorLibraryView = {
    contractVersion: 1,
    contentId: 'content_1',
    projectId: 'project_1',
    workspaceId: null,
    filmOwner: null,
    scenes: [
      {
        sceneOrder: 1,
        title: 'Bắt đầu',
        targetSeconds: 8,
        owner: null,
        assemblies: [],
        shots: [
          {
            key: 'legacy_primary',
            shotId: null,
            shotOrder: 1,
            isPrimary: true,
            archived: false,
            targetSeconds: 8,
            owner: null,
            choice: null,
            takes,
            segments: [],
            assemblies: [],
          },
        ],
      },
      {
        sceneOrder: 2,
        title: 'Kết',
        targetSeconds: 4,
        owner: null,
        assemblies: [],
        shots: [
          {
            key: 'legacy_primary',
            shotId: null,
            shotOrder: 1,
            isPrimary: true,
            archived: false,
            targetSeconds: 4,
            owner: null,
            choice: null,
            takes: [],
            segments: [],
            assemblies: [],
          },
        ],
      },
    ],
  };
  const shot = () => library.scenes[0]!.shots[0]!;
  const sent: Array<{ route: string; input: Record<string, unknown> }> = [];
  const failures = new Map<string, BrowserApplicationError | 'after-commit'>();
  const receipts = new Map<string, unknown>();
  const timelines = new Map<
    string,
    { document: TimelineDocumentV1; history: TimelineDocumentV1[]; cursor: number }
  >();
  const synchronize = (id: string) => {
    const state = timelines.get(id)!,
      cut = shot().assemblies.find((a) => a.timelineId === id)!;
    cut.clips = state.document.clips
      .filter((c) => !c.archived)
      .sort((a, b) => Number(BigInt(a.startFrame) - BigInt(b.startFrame)))
      .map((c) => ({ ...c, clipId: c.id }));
    cut.durationFrames = state.document.clips
      .reduce(
        (n, c) =>
          BigInt(c.startFrame) + BigInt(c.durationFrames) > n
            ? BigInt(c.startFrame) + BigInt(c.durationFrames)
            : n,
        0n,
      )
      .toString();
    cut.historyCursorId = 'history_' + String(state.cursor);
  };
  const answer = <T,>(input: Record<string, unknown>, apply: () => T): T => {
    const id = String(input.commandId);
    if (receipts.has(id)) return receipts.get(id) as T;
    const kind = typeof input.kind === 'string' ? input.kind : 'edit';
    const failure = failures.get(kind);
    if (failure) {
      failures.delete(kind);
      if (failure instanceof BrowserApplicationError) throw failure;
      // The server committed; the answer never arrived.
      receipts.set(id, apply());
      throw new ControlPlaneTransportError('CONTROL_PLANE_UNAVAILABLE', 'lost', true);
    }
    const result = apply();
    receipts.set(id, result);
    return result;
  };
  const refuse = (code: string) => new BrowserApplicationError(code, false, code);
  const client = {
    studioEditorLibrary: vi.fn(async () => structuredClone(library)),
    studioEditorRead: vi.fn(async (input: { id: string; kind?: string; revision?: number }) => {
      if (input.kind === 'timeline') {
        const state = timelines.get(input.id)!,
          cut = shot().assemblies.find((a) => a.timelineId === input.id)!;
        return {
          id: input.id,
          kind: 'timeline',
          revision: cut.timelineRevision,
          data: {
            document: structuredClone(state.document),
            history_cursor_id: cut.historyCursorId,
            redoAvailable: state.cursor < state.history.length - 1,
          },
        };
      }
      if (input.kind === 'segment') {
        const s = segmentHistory.get(input.id + ':' + String(input.revision))!;
        return {
          id: input.id,
          kind: 'segment',
          revision: input.revision,
          data: {
            snapshot: {
              source_id: s.sourceId,
              in_pts: s.inPTS,
              out_pts: s.outPTS,
              timebase_num: s.timebase.num,
              timebase_den: s.timebase.den,
            },
          },
        };
      }
      return {
        id: input.id,
        kind: 'source',
        revision: 1,
        data: {
          probes: [
            probes.get(input.id) ??
              library.importedSources?.find((s) => s.sourceId === input.id)?.probe,
          ],
        },
      };
    }),
    studioEditorCreate: vi.fn(async (input: Record<string, unknown>) => {
      sent.push({ route: 'create', input });
      return answer(input, () => {
        if (input.kind === 'workspace') library.workspaceId = String(input.id);
        if (input.kind === 'owner')
          shot().owner = { ownerId: String(input.id), revision: 1, activeAssemblyId: null };
        if (input.kind === 'segment')
          shot().segments.push({
            segmentId: String(input.id),
            revision: 1,
            archived: false,
            sourceId: String(input.sourceId),
            assetId: String(input.sourceId).replace(/^src_/u, ''),
            probeProfileDigest: String(input.probeProfileDigest),
            sha256: String(input.sha256),
            inPTS: String(input.inPTS),
            outPTS: String(input.outPTS),
            timebase: input.timebase as { num: number; den: number },
            streams: input.streams as number[],
            createdAt: '2026-10-18T00:00:00.000Z',
            updatedAt: '2026-10-18T00:00:00.000Z',
          });
        if (input.kind === 'segment') {
          const s = shot().segments.at(-1)!;
          segmentHistory.set(s.segmentId + ':' + String(s.revision), structuredClone(s));
        }
        return {
          schemaVersion: 1,
          commandId: input.commandId,
          kind: input.kind,
          id: input.id,
          revision: 1,
        };
      });
    }),
    studioEditorRootCommand: vi.fn(async (input: Record<string, unknown>) => {
      sent.push({ route: 'root', input });
      return answer(input, () => {
        const s = shot();
        if (input.kind === 'chooseTake') {
          if ((s.choice?.revision ?? 0) !== input.expectedChoiceRevision)
            throw refuse('EDITOR_REVISION_CONFLICT');
          s.choice = { assetId: String(input.assetId), revision: (s.choice?.revision ?? 0) + 1 };
          return { kind: 'chooseTake', revision: s.choice.revision };
        }
        if (
          input.kind === 'reviseSegment' ||
          input.kind === 'archiveSegment' ||
          input.kind === 'restoreSegment'
        ) {
          const segment = s.segments.find((x) => x.segmentId === input.segmentId)!;
          if (segment.revision !== input.expectedSegmentRevision)
            throw refuse('EDITOR_REVISION_CONFLICT');
          if (
            input.kind === 'archiveSegment' &&
            s.assemblies.some(
              (a) => !a.archived && a.clips.some((c) => c.segmentId === segment.segmentId),
            )
          )
            throw refuse('EDITOR_SOURCE_PINNED');
          segment.revision += 1;
          if (input.kind === 'reviseSegment') {
            segment.inPTS = String(input.inPTS);
            segment.outPTS = String(input.outPTS);
          } else segment.archived = input.kind === 'archiveSegment';
          segmentHistory.set(
            segment.segmentId + ':' + String(segment.revision),
            structuredClone(segment),
          );
          return { kind: input.kind, id: segment.segmentId, revision: segment.revision };
        }
        if (input.kind === 'createShotAssemblyFromSegments') {
          const id = `assembly_${String(s.assemblies.length + 1)}`;
          let frame = 0n;
          const clips = (
            input.segments as Array<{ segmentId: string; segmentRevision: number }>
          ).map((ref, i) => {
            const segment = s.segments.find((x) => x.segmentId === ref.segmentId)!;
            const frames = (BigInt(segment.outPTS) - BigInt(segment.inPTS)) / 512n;
            const clip = {
              clipId: `clip_${String(i)}`,
              revision: 1,
              trackId: 'track',
              segmentId: segment.segmentId,
              segmentRevision: ref.segmentRevision,
              sourceInPTS: segment.inPTS,
              sourceOutPTS: segment.outPTS,
              startFrame: frame.toString(),
              durationFrames: frames.toString(),
            };
            frame += frames;
            return clip;
          });
          s.assemblies.push({
            assemblyId: id,
            title: String(input.title),
            ordinal: s.assemblies.length + 1,
            revision: 1,
            archived: false,
            createdBy: 'shot_cut',
            timelineId: `timeline_${id}`,
            timelineRevision: 2,
            historyCursorId: 'history',
            fps: { num: 30, den: 1 },
            durationFrames: frame.toString(),
            clips,
          });
          const d: TimelineDocumentV1 = {
            schemaVersion: 1,
            output: input.output as TimelineDocumentV1['output'],
            tracks: [
              shotCutTrack('track', 'video', 0),
              ...(options.nativeAudio ? [shotCutTrack('audio_track', 'audio', 1)] : []),
            ],
            clips: [],
            linkedGroups: [],
            transitions: [],
            markers: [],
            ducking: [],
            compositionGroups: [],
          };
          for (const c of clips) {
            const segment = s.segments.find((x) => x.segmentId === c.segmentId)!;
            d.clips.push(
              ...shotCutClips({
                ...segment,
                segmentRevision: c.segmentRevision,
                fps: d.output.fps,
                startFrame: c.startFrame,
                streams: [
                  { index: 0, kind: 'video' },
                  ...(options.nativeAudio ? [{ index: 1, kind: 'audio' as const }] : []),
                ],
                videoTrackId: 'track',
                audioTrackId: options.nativeAudio ? 'audio_track' : '',
                ids: {
                  video: c.clipId,
                  audio: c.clipId + '_audio',
                  link: options.nativeAudio ? c.clipId + '_av' : '',
                },
              }),
            );
          }
          if (options.nativeAudio)
            for (const c of d.clips.filter((c) => c.lanes.includes('video'))) {
              d.linkedGroups.push({
                id: c.linkedGroupId!,
                clipIds: d.clips
                  .filter((x) => x.linkedGroupId === c.linkedGroupId)
                  .map((x) => x.id),
              });
            }
          timelines.set(`timeline_${id}`, {
            document: d,
            history: [structuredClone(d)],
            cursor: 0,
          });
          synchronize(`timeline_${id}`);
          return {
            kind: input.kind,
            id,
            revision: 1,
            shotAssembly: { assemblyId: id, timelineId: `timeline_${id}`, timelineRevision: 2 },
          };
        }
        if (input.kind === 'duplicateAssembly') {
          const source = input.source as {
            assemblyId: string;
            timelineId: string;
            timelineRevision: number;
          };
          const original = s.assemblies.find((a) => a.assemblyId === source.assemblyId)!;
          if (original.timelineRevision !== source.timelineRevision)
            throw refuse('EDITOR_REVISION_CONFLICT');
          const id = `assembly_${s.assemblies.length + 1}`,
            timelineId = `timeline_${id}`;
          const d = duplicateAssemblyDocument(
            timelines.get(source.timelineId)!.document,
            (_kind, old) => id + '_' + old,
          );
          s.assemblies.push({
            ...structuredClone(original),
            assemblyId: id,
            timelineId,
            title: String(input.title),
            ordinal: s.assemblies.length + 1,
            timelineRevision: 2,
          });
          timelines.set(timelineId, { document: d, history: [structuredClone(d)], cursor: 0 });
          synchronize(timelineId);
          return { shotAssembly: { assemblyId: id, timelineId, timelineRevision: 2 } };
        }
        if (input.kind === 'setActiveAssembly') {
          const owner = s.owner;
          if (!owner || owner.revision !== input.expectedOwnerRevision)
            throw refuse('EDITOR_REVISION_CONFLICT');
          s.owner = {
            ...owner,
            revision: owner.revision + 1,
            activeAssemblyId: String(input.assemblyId),
          };
          return { kind: input.kind, revision: owner.revision + 1 };
        }
        throw refuse('EDITOR_FEATURE_UNSUPPORTED');
      });
    }),
    studioEditorCommand: vi.fn(async (input: Record<string, unknown>) => {
      sent.push({ route: 'command', input });
      return answer(input, () => {
        const operations = input.operations as EditorOperation[],
          op = operations[0]!;
        const cut = shot().assemblies.find((a) => a.timelineId === input.timelineId)!;
        if (
          cut.timelineRevision !== input.expectedTimelineRevision ||
          cut.historyCursorId !== input.expectedHistoryCursorId
        )
          throw refuse('EDITOR_REVISION_CONFLICT');
        const state = timelines.get(cut.timelineId!)!;
        if (op.kind === 'undo' || op.kind === 'redo') {
          state.cursor = Math.max(
            0,
            Math.min(state.history.length - 1, state.cursor + (op.kind === 'undo' ? -1 : 1)),
          );
          state.document = structuredClone(state.history[state.cursor]!);
        } else {
          try {
            state.document = simulateEditorCommands(
              state.document,
              operations,
              (c) => segmentHistory.get(c.segmentId + ':' + String(c.segmentRevision))!.timebase,
              (id) => id + '_split',
              (_c, id, revision) => segmentHistory.get(id + ':' + String(revision))!,
            ).document;
          } catch (error) {
            throw refuse((error as { code: string }).code);
          }
          state.history = state.history.slice(0, state.cursor + 1);
          state.history.push(structuredClone(state.document));
          state.cursor++;
        }
        cut.timelineRevision = (cut.timelineRevision ?? 0) + 1;
        synchronize(cut.timelineId!);
        return { kind: 'edit', id: cut.timelineId, revision: cut.timelineRevision };
      });
    }),
    mediaRegisterSource: vi.fn(async (input: Record<string, unknown>) => {
      sent.push({ route: 'register', input });
      return answer(input, () => {
        const t = shot().takes.find((x) => x.assetId === input.assetId)!;
        const p = makeProbe();
        probes.set(`src_${t.assetId}`, p);
        t.source = sourceOf(`src_${t.assetId}`, p);
        return {
          schemaVersion: 1,
          sourceId: `src_${t.assetId}`,
          probeProfileDigest: p.profileDigest,
          status: p.status,
          created: 'source',
        };
      });
    }),
    mediaToolingStatus: vi.fn(async () => tooling(options.tooling ?? 'ready')),
    studioManagedAssetUrl: (id: string) => `/__echoo/ui/assets/${id}`,
  };
  return {
    client: client as unknown as StudioBrowserClient,
    raw: client,
    library,
    shot,
    sent,
    failures,
    kinds: () => sent.map((s) => (typeof s.input.kind === 'string' ? s.input.kind : s.route)),
  };
}
const content = {
  contractVersion: 1,
  id: 'content_1',
  projectId: 'project_1',
  title: 'Chuyến đi biển',
  defaultFormat: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
} as unknown as StudioContentView;
function renderStage(fake: ReturnType<typeof fakeEditor>, onOpenSystem?: () => void) {
  return render(
    <I18nProvider locale="vi">
      <EditorStage
        client={fake.client}
        content={content}
        sceneResults={[]}
        {...(onOpenSystem ? { onOpenSystem } : {})}
      />
    </I18nProvider>,
  );
}
const button = (name: string | RegExp) => {
  if (
    typeof name === 'string' &&
    ['Đoạn mới', 'Chọn take này', 'Take đang dùng của shot'].includes(name)
  ) {
    fireEvent.keyDown(screen.getByRole('button', { name: 'Thao tác đoạn' }), { key: 'Enter' });
    return screen.getByRole('menuitem', { name });
  }
  const region =
    typeof name === 'string'
      ? ['khung ▶', '◀ khung', 'Đặt điểm vào', 'Đặt điểm ra'].includes(name)
        ? document.querySelector('.monitor-toolbar')
        : /^(Lưu đoạn|Lưu thay đổi|Vào [+-]1 khung|Ra [+-]1 khung)$/u.test(name) &&
            !document.querySelector('[role="alertdialog"]')
          ? document.querySelector('.segment-inspector')
          : null
      : null;
  return (region ? within(region as HTMLElement) : screen).getByRole('button', {
    name: name === 'Thêm vào bản dựng' ? /＋ Thêm vào bản dựng/u : name,
  });
};
async function openTake(label = '#1 · Phương án 1') {
  const library =
    document.querySelector('.editor-library') ??
    (await screen.findByRole('navigation', { name: 'Thư viện footage' }));
  const takeButton = await within(library as HTMLElement).findByRole('button', { name: label });
  takeButton.focus();
  fireEvent.click(takeButton);
  await screen.findByText(/^Khung 1$/u);
  await waitFor(() => expect(button('khung ▶')).not.toHaveAttribute('aria-disabled', 'true'));
}
function step(name: 'khung ▶' | '◀ khung', times: number) {
  const target = button(name);
  for (let i = 0; i < times; i++) fireEvent.click(target);
}
async function mark(from = 0, length = 30) {
  fireEvent.click(button('Đoạn mới'));
  // Set up the range through the numeric UI; exact stepping and I/O have dedicated coverage.
  fireEvent.blur(screen.getByRole('spinbutton', { name: 'Ra (s)' }), {
    target: { value: String((from + length) / 30) },
  });
  fireEvent.blur(screen.getByRole('spinbutton', { name: 'Vào (s)' }), {
    target: { value: String(from / 30) },
  });
}
async function save(from = 0, length = 30) {
  const count = document.querySelectorAll('.source-block').length;
  // Exercise the new numeric inspector for range setup; the dedicated exact-PTS test above
  // retains frame stepping and I/O coverage. All saved-boundary assertions remain unchanged.
  fireEvent.click(button('Đoạn mới'));
  fireEvent.blur(screen.getByRole('spinbutton', { name: 'Ra (s)' }), {
    target: { value: String((from + length) / 30) },
  });
  fireEvent.blur(screen.getByRole('spinbutton', { name: 'Vào (s)' }), {
    target: { value: String(from / 30) },
  });
  fireEvent.click(button('Lưu đoạn'));
  await screen.findByText(/Đã lưu đoạn/u);
  await waitFor(() => expect(document.querySelectorAll('.source-block')).toHaveLength(count + 1));
}
const rows = () =>
  screen.getAllByRole('region').filter((r) => r.classList.contains('take-timeline'));
function source(n: number, take = 1) {
  return within(document.querySelector('.source-timeline-panel') as HTMLElement).getByRole(
    'button',
    {
      name: 'Đoạn ' + String(n) + ' · #' + String(take) + ' · Phương án 1',
    },
  );
}
const pending = () => screen.getByRole('region', { name: 'Bản dựng shot' });
async function add() {
  const count = pending().querySelectorAll('.cut-block').length;
  fireEvent.click(button('Thêm vào bản dựng'));
  await waitFor(() => expect(pending().querySelectorAll('.cut-block')).toHaveLength(count + 1));
}

describe('M07 explicit Shot completion', () => {
  it.each([false, true])(
    'completes in the Scene row with CAS refusal=%s and no Scene mutation',
    async (refused) => {
      const f = fakeEditor({ registered: true });
      renderStage(f);
      await openTake();
      await save();
      await add();
      fireEvent.click(button('Dựng'));
      const row = await screen.findByText('Có bản dựng, chưa hoàn tất Shot');
      const card = within(row.closest('article')!);
      const before = structuredClone(f.library.scenes[0]!.assemblies);
      const count = f.sent.length;
      if (refused)
        f.failures.set(
          'setActiveAssembly',
          new BrowserApplicationError('EDITOR_REVISION_CONFLICT', false, 'conflict'),
        );
      fireEvent.click(card.getByRole('button', { name: 'Hoàn tất Shot' }));
      if (refused) {
        expect(await screen.findByRole('alert')).toHaveTextContent(
          'Dữ liệu đã thay đổi ở nơi khác',
        );
        expect(card.getByText('Có bản dựng, chưa hoàn tất Shot')).toBeVisible();
        expect(f.shot().owner!.activeAssemblyId).toBeNull();
      } else {
        await card.findByText('Sẵn sàng thêm vào Cảnh');
        expect(f.shot().owner!.activeAssemblyId).toBe(f.shot().assemblies[0]!.assemblyId);
      }
      expect(f.sent.slice(count).map((s) => s.input.kind)).toEqual(['setActiveAssembly']);
      expect(f.library.scenes[0]!.assemblies).toEqual(before);
      expect(document.querySelector('.scene-workspace')).toBeVisible();
    },
  );
  it('offers the next unarchived Shot in the same Scene after explicit completion', async () => {
    const f = fakeEditor({ registered: true });
    const next = structuredClone(f.shot());
    next.key = 'next_shot';
    next.shotOrder = 2;
    next.takes = [];
    const archived = structuredClone(next);
    archived.key = 'archived';
    archived.archived = true;
    f.library.scenes[0]!.shots.push(archived, next);
    renderStage(f);
    await openTake();
    await save();
    await add();
    fireEvent.click(await screen.findByRole('button', { name: 'Hoàn tất Shot & dùng bản này' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Shot tiếp theo →' }));
    await waitFor(() =>
      expect(document.querySelector('.editor-scope')).toHaveTextContent('Cảnh 1 ▸ Shot 2'),
    );
    expect(f.sent.filter((s) => s.input.kind === 'setActiveAssembly')).toHaveLength(1);
    expect(f.library.scenes[0]!.shots.at(-1)!.owner).toBeNull();
  });
  it('switches the primary action only after promotion and keeps editing separate from active', async () => {
    const f = fakeEditor({ registered: true });
    renderStage(f);
    await openTake();
    await save();
    await add();
    const complete = await screen.findByRole('button', { name: 'Hoàn tất Shot & dùng bản này' });
    expect(f.shot().owner!.activeAssemblyId).toBeNull();
    expect(screen.getByText(/Hoàn tất = dùng bản đang chỉnh/u)).toBeVisible();
    fireEvent.click(complete);
    await screen.findByText('Shot sẵn sàng dựng Cảnh');
    expect(f.shot().owner!.activeAssemblyId).toBe(f.shot().assemblies[0]!.assemblyId);
    expect(screen.getByText('Shot sẵn sàng dựng Cảnh')).toBeVisible();
    const request = f.sent.find((s) => s.input.kind === 'setActiveAssembly')!.input;
    expect(request).toMatchObject({ expectedOwnerRevision: 1, expectedAssemblyRevision: 1 });
    fireEvent.keyDown(button('Thêm thao tác'), { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Nhân bản bản dựng' }));
    await screen.findByRole('button', { name: 'Hoàn tất Shot & dùng bản này' });
    expect(f.shot().owner!.activeAssemblyId).toBe(f.shot().assemblies[0]!.assemblyId);
    expect(screen.getByText(/Bản đang chỉnh chưa phải bản đang dùng/u)).toBeVisible();
    expect(f.sent.filter((s) => s.input.kind === 'setActiveAssembly')).toHaveLength(1);
  });
  it('shows the CAS refusal and reload action without claiming the Shot is completed', async () => {
    const f = fakeEditor({ registered: true });
    renderStage(f);
    await openTake();
    await save();
    await add();
    f.failures.set(
      'setActiveAssembly',
      new BrowserApplicationError('EDITOR_REVISION_CONFLICT', false, 'conflict'),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Hoàn tất Shot & dùng bản này' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Dữ liệu đã thay đổi ở nơi khác');
    expect(alert).toHaveTextContent('tải lại để xem bản mới rồi thử lại');
    expect(within(alert).getByRole('button', { name: 'Tải lại' })).toBeVisible();
    expect(f.shot().owner!.activeAssemblyId).toBeNull();
    expect(screen.getByRole('button', { name: 'Hoàn tất Shot & dùng bản này' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Tiếp: Dựng Cảnh →' })).toBeNull();
  });
  it('switching modes without completing keeps the draft unpromoted', async () => {
    const f = fakeEditor({ registered: true });
    renderStage(f);
    await openTake();
    await save();
    await add();
    fireEvent.click(button('Dựng'));
    await screen.findByText('Có bản dựng, chưa hoàn tất Shot');
    expect(f.sent.filter((s) => s.input.kind === 'setActiveAssembly')).toHaveLength(0);
    fireEvent.click(button('Chọn footage'));
    await screen.findByRole('button', { name: 'Hoàn tất Shot & dùng bản này' });
    expect(f.shot().owner!.activeAssemblyId).toBeNull();
  });
});
beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

describe('M07 footage timelines', () => {
  it('filters the library tree and does not prefetch strips from collapsed scenes', async () => {
    const fake = fakeEditor({ registered: true });
    const request = vi.fn(async () => ({
      status: 'unavailable' as const,
      reason: 'unsupported_source' as const,
      tileWidth: 0,
      tileHeight: 0,
      tiles: [],
    }));
    Object.assign(fake.client, { mediaPreviewStrip: request });
    const other = structuredClone(fake.library.scenes[0]!);
    other.sceneOrder = 99;
    other.title = 'Cảnh ẩn';
    other.shots[0]!.takes = [{ ...other.shots[0]!.takes[0]!, assetId: 'take_hidden' }];
    fake.library.scenes.push(other);
    renderStage(fake);
    await screen.findByRole('searchbox', { name: 'Tìm cảnh, shot, take…' });
    expect(screen.getByRole('toolbar', { name: 'Điều khiển xem' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Tập trung dựng' })).toHaveLength(1);
    const emptyPlay = screen.getByRole('button', { name: 'Phát' });
    expect(emptyPlay).toHaveAttribute('aria-disabled', 'true');
    const beforePlay = fake.sent.length;
    fireEvent.click(emptyPlay);
    expect(fake.sent).toHaveLength(beforePlay);
    expect(request.mock.calls.flat()).not.toContain('take_hidden');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Cảnh ẩn' } });
    await waitFor(() => expect(request).toHaveBeenCalledWith('take_hidden'));
    expect(document.querySelectorAll('.editor-tree > li')).toHaveLength(1);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'không có cảnh này' } });
    expect(document.querySelectorAll('.editor-tree > li')).toHaveLength(0);
    expect(fake.sent).toEqual([]);
  });
  it('collapses the library by default, preserves expansion and checks takes without writes', async () => {
    const fake = fakeEditor();
    const { container } = renderStage(fake);
    await screen.findByText(/Cảnh 1 · Bắt đầu/u);
    const tree = screen.getByRole('navigation', { name: 'Thư viện footage' });
    const details = tree.querySelectorAll('details');
    expect(details[0]).toHaveAttribute('open');
    expect(details[1]).toHaveAttribute('open');
    expect(details[2]).not.toHaveAttribute('open');
    expect(tree.querySelector('.editor-tree-shot summary')).toHaveTextContent('3 take · 0 đoạn');
    expect(rows()).toHaveLength(2);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hiện trên timeline #2 · Phương án 1' }));
    expect(rows()).toHaveLength(1);
    fireEvent.click(button('L'));
    fireEvent.click(button('S'));
    expect(fake.sent).toEqual([]);
    fireEvent.click(details[0]!.querySelector('summary')!);
    expect(details[0]).not.toHaveAttribute('open');
    fireEvent.click(details[0]!.querySelector('summary')!);
    expect(details[0]).toHaveAttribute('open');
    expect(fake.sent).toEqual([]);
    expect(container.querySelector('.editor-stage')).toHaveClass('editor-size-S');
    // Stored checkbox convenience survives a remount, without touching the editor service.
    expect(window.localStorage.getItem('echoo.editor.checked.content_1')).toContain('take_a');
    fireEvent.click(details[2]!.querySelector('summary')!);
    // Collapsed scene children mount lazily; query the newly expanded branch.
    await waitFor(() => expect(tree.querySelectorAll('details')).toHaveLength(4));
    fireEvent.click(tree.querySelectorAll('details')[3]!.querySelector('summary')!);
    expect(
      screen.queryByRole('checkbox', { name: 'Hiện trên timeline #2 · Phương án 1' }),
    ).toBeNull();
    fireEvent.click(tree.querySelectorAll('details')[1]!.querySelector('summary')!);
    expect(
      screen.getByRole('checkbox', { name: 'Hiện trên timeline #2 · Phương án 1' }),
    ).not.toBeChecked();
    expect(fake.sent).toEqual([]);
    if (!tree.querySelectorAll('details')[1]!.open)
      fireEvent.click(tree.querySelectorAll('details')[1]!.querySelector('summary')!);
    tree.scrollTop = 99;
    await openTake();
    expect(tree.scrollTop).toBe(99);
    expect(details[1]).toHaveAttribute('open');
  });
  it('registers each opened take once under one workspace and owner, with a single player', async () => {
    const fake = fakeEditor();
    renderStage(fake);
    await openTake();
    expect(fake.kinds()).toEqual(['workspace', 'owner', 'register']);
    await openTake('#2 · Phương án 1');
    expect(fake.kinds()).toEqual(['workspace', 'owner', 'register', 'register']);
    expect(document.querySelectorAll('video')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Nguồn B' })).toBeNull();
  });
  it('shows unready and unsupported sources honestly, with playback available and no authoring', async () => {
    const fake = fakeEditor({ tooling: 'not_configured' });
    const system = vi.fn();
    const mounted = renderStage(fake, system);
    fireEvent.click(await screen.findByRole('button', { name: '#1 · Phương án 1' }));
    await screen.findAllByText(/FFmpeg chưa sẵn sàng/u);
    expect(screen.queryByRole('button', { name: 'Lưu đoạn' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Mở Hệ thống → FFmpeg' })[0]!);
    expect(system).toHaveBeenCalledOnce();
    expect(fake.sent).toEqual([]);
    expect(document.querySelector('video')).toHaveAttribute('src', '/__echoo/ui/assets/take_a');
    mounted.unmount();
    const other = fakeEditor({ registered: true, unsupported: true });
    renderStage(other);
    fireEvent.click(await screen.findByRole('button', { name: '#1 · Phương án 1' }));
    await screen.findAllByText(/Nguồn này chưa xác minh được thời gian/u);
    expect(screen.getByRole('button', { name: 'Đặt điểm vào' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Đặt điểm vào' }));
    expect(other.sent).toEqual([]);
  });
  it('keeps exact verified PTS, friendly timing, the tooltip and collapsed technical data', async () => {
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    step('khung ▶', 2);
    fireEvent.click(button('Đặt điểm vào'));
    step('khung ▶', 3);
    step('◀ khung', 1);
    step('khung ▶', 1);
    fireEvent.click(button('Đặt điểm ra'));
    expect(screen.getByText('Vào: khung 3 · 0.066 s')).toBeInTheDocument();
    expect(screen.getByText('Ra: khung 6 · 0.200 s')).toBeInTheDocument();
    expect(screen.getByText('Độ dài: 0.133 s · 4 khung')).toBeInTheDocument();
    fireEvent.focus(button('Đặt điểm vào'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Vị trí xem trước có thể lệch một vài khung hình. Điểm cắt khi dựng được xác định theo khung hình.',
    );
    fireEvent.blur(button('Đặt điểm vào'));
    expect(screen.queryByText(/Tua gần đúng/u)).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Thông tin kỹ thuật' })).toBeNull();
    expect(button('Thông tin kỹ thuật')).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(button('Lưu đoạn'));
    await waitFor(() => expect(fake.shot().segments).toHaveLength(1));
    expect(fake.sent.find((s) => s.input.kind === 'segment')!.input).toMatchObject({
      inPTS: '1024',
      outPTS: '3072',
      timebase: { num: 1, den: 15360 },
      streams: [0],
      sourceId: 'src_take_a',
      sha256: digest('a'),
      probeProfileDigest: digest('p'),
    });
  });
  it('acknowledges one rapid save, selects the new block and prevents an unchanged second save', async () => {
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    await mark();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const original = fake.raw.studioEditorCreate.getMockImplementation()!;
    fake.raw.studioEditorCreate.mockImplementation(async (input) => {
      await gate;
      return original(input);
    });
    const saveButton = button('Lưu đoạn');
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);
    await waitFor(() => expect(saveButton).toHaveAttribute('aria-disabled', 'true'));
    expect(screen.queryAllByRole('button', { name: /^Đoạn 1 · #/u })).toHaveLength(0);
    await act(async () => release());
    await screen.findByText('Đã lưu đoạn 1 của #1 · Phương án 1');
    expect(source(1)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Lưu thay đổi' })).toBeNull();
    expect(fake.sent.filter((s) => s.input.kind === 'segment')).toHaveLength(1);
    // Repeating the identical provisional range selects the acknowledged block without a write.
    await openTake();
    await mark();
    const before = fake.sent.length;
    fireEvent.click(button('Lưu đoạn'));
    await screen.findByText('Đoạn này đã có');
    expect(fake.sent).toHaveLength(before);
    expect(source(1)).toHaveAttribute('aria-pressed', 'true');
  });
  it('retains a failed provisional range and allows an explicit successful retry', async () => {
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    await mark(3, 12);
    fake.failures.set('segment', new BrowserApplicationError('EDITOR_RANGE_INVALID', false, 'bad'));
    fireEvent.click(button('Lưu đoạn'));
    await screen.findAllByRole('alert');
    expect(screen.getByText('Vào: khung 4 · 0.100 s')).toBeInTheDocument();
    expect(document.querySelector('.provisional')).not.toBeNull();
    fireEvent.click(button('Lưu đoạn'));
    await screen.findByText(/Đã lưu đoạn 1/u);
    expect(fake.shot().segments).toHaveLength(1);
  });
  it('renders three independent ranges in a ten-second take, revising only the middle one', async () => {
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    await save(0, 30);
    await openTake();
    await save(90, 30);
    await openTake();
    await save(210, 30);
    const first = structuredClone(fake.shot().segments[0]);
    const last = structuredClone(fake.shot().segments[2]);
    expect(source(1).style.left).toBe('0%');
    expect(source(2).style.left).toBe('30%');
    expect(source(3).style.left).toBe('70%');
    fireEvent.click(source(2));
    fireEvent.click(button('Ra +1 khung'));
    fireEvent.click(button('Lưu thay đổi'));
    await waitFor(() => expect(fake.shot().segments[1]!.revision).toBe(2));
    expect(fake.shot().segments[0]).toEqual(first);
    expect(fake.shot().segments[2]).toEqual(last);
    expect(Number.parseFloat(source(2).style.width)).toBeCloseTo(10.333333, 5);
  });
  it('draws overlaps on one filmstrip with separate bracket targets and supports archive and restore', async () => {
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    await save(0, 60);
    await openTake();
    await save(30, 60);
    expect(source(1).style.top).toBe(source(2).style.top);
    const brackets = rows()[0]!.querySelectorAll<HTMLElement>('.range-bracket');
    expect(brackets).toHaveLength(2);
    expect(brackets[0]!.style.top).not.toBe(brackets[1]!.style.top);
    expect(rows()).toHaveLength(2);
    fireEvent.click(source(1));
    expect(source(1)).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(source(2));
    fireEvent.click(button('Xóa'));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Xóa đoạn' }),
    );
    await waitFor(() => expect(fake.shot().segments[1]!.archived).toBe(true));
    fireEvent.click(screen.getByText('Đoạn đã xóa (1)'));
    fireEvent.click(await screen.findByRole('button', { name: 'Khôi phục' }));
    await waitFor(() => expect(fake.shot().segments[1]!.archived).toBe(false));
  });
  it('links sources to durable repeated clips and persists reorder/removal with CAS', async () => {
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    await save();
    await add();
    await add();
    await openTake('#2 · Phương án 1');
    await save(30, 60);
    await add();
    const blocks = () => pending().querySelectorAll('.cut-block');
    expect(blocks()).toHaveLength(3);
    fireEvent.keyDown(blocks()[2]!.querySelector('.cut-select')!, { key: 'ArrowLeft' });
    await waitFor(() =>
      expect(fake.shot().assemblies[0]!.clips[1]!.segmentId).toBe(
        fake.shot().segments[1]!.segmentId,
      ),
    );
    fireEvent.click(source(1));
    expect(blocks()[0]).toHaveAttribute('data-selected', 'true');
    expect(blocks()[2]).toHaveAttribute('data-selected', 'true');
    fireEvent.click(blocks()[1]!.querySelector('.cut-select')!);
    fireEvent.click(button('Bỏ khỏi bản dựng'));
    await waitFor(() => expect(blocks()).toHaveLength(2));
    expect(fake.shot().segments).toHaveLength(2);
    const commands = fake.sent.filter((s) => s.route === 'command');
    expect(commands).toHaveLength(4);
    for (const command of commands)
      expect(command.input).toMatchObject({
        expectedTimelineRevision: expect.any(Number),
        expectedHistoryCursorId: expect.any(String),
      });
    expect(fake.sent.some((s) => s.input.kind === 'setActiveAssembly')).toBe(false);
  });
  it('previews durable order without writes and sets active only through the explicit menu', async () => {
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    await save();
    await add();
    await openTake('#2 · Phương án 1');
    await save(30, 60);
    await add();
    fireEvent.keyDown(pending().querySelectorAll('.cut-select')[1]!, { key: 'ArrowLeft' });
    await waitFor(() =>
      expect(fake.shot().assemblies[0]!.clips[0]!.segmentId).toBe(
        fake.shot().segments[1]!.segmentId,
      ),
    );
    const before = fake.sent.length;
    fireEvent.click(button('Xem thử bản dựng'));
    expect(document.querySelector('.editor-sequence video:not([hidden])')).toHaveAttribute(
      'src',
      '/__echoo/ui/assets/take_b',
    );
    expect(fake.sent).toHaveLength(before);
    fireEvent.click(button('Bản dựng đang chỉnh'));
    fireEvent.click(screen.getByRole('button', { name: 'Đặt làm bản đang dùng' }));
    await waitFor(() => expect(fake.shot().owner?.activeAssemblyId).toBe('assembly_1'));
    expect(fake.sent.filter((s) => s.input.kind === 'createShotAssemblyFromSegments')).toHaveLength(
      1,
    );
  });
  it('keeps old pins, refuses archive visibly, and duplicates through one root command', async () => {
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    await save();
    await add();
    fireEvent.click(source(1));
    fireEvent.click(button('Ra +1 khung'));
    fireEvent.click(button('Lưu thay đổi'));
    await waitFor(() => expect(fake.shot().segments[0]!.revision).toBe(2));
    await waitFor(() => expect(document.querySelector('.pinned-range')).not.toBeNull());
    expect(document.querySelector('.pinned-range')).toHaveAttribute('data-out-pts', '15360');
    const remove = button('Xóa');
    expect(remove).toHaveAttribute('aria-disabled', 'true');
    fireEvent.focus(remove);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/ghim/u);
    fireEvent.click(remove);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(fake.shot().segments[0]!.archived).toBe(false);
    const before = structuredClone(fake.shot().assemblies[0]);
    fireEvent.keyDown(button('Thêm thao tác'), { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Nhân bản bản dựng' }));
    await waitFor(() => expect(fake.shot().assemblies).toHaveLength(2));
    expect(fake.shot().assemblies[0]).toEqual(before);
    expect(fake.shot().assemblies[1]!.clips[0]!.segmentRevision).toBe(1);
    expect(fake.sent.filter((s) => s.input.kind === 'duplicateAssembly')).toHaveLength(1);
  });
  it('refuses an insert with mixed fps and keeps the intent for retry', async () => {
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    await save();
    await add();
    await openTake('#2 · Phương án 1');
    await save();
    fake.shot().takes[1]!.source!.probes[0]!.video!.fps = { num: 24, den: 1 };
    fireEvent.click(button('Chọn take này'));
    await waitFor(() => expect(fake.raw.studioEditorLibrary.mock.calls.length).toBeGreaterThan(3));
    fireEvent.click(button('Thêm vào bản dựng'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('EDITOR_FPS_MISMATCH'));
    expect(pending().querySelectorAll('.cut-block')).toHaveLength(1);
    expect(button('Thử lại')).toBeInTheDocument();
  });
  it('reloads durable repeated clips and never silently prunes archived source entries', async () => {
    const fake = fakeEditor({ registered: true });
    const first = renderStage(fake);
    await openTake();
    await save();
    await add();
    await add();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hiện trên timeline #2 · Phương án 1' }));
    first.unmount();
    const second = renderStage(fake);
    await waitFor(() => expect(pending().querySelectorAll('.cut-block')).toHaveLength(2));
    expect(rows()).toHaveLength(1);
    second.unmount();
    fake.shot().segments[0]!.archived = true;
    renderStage(fake);
    await waitFor(() => expect(pending().querySelectorAll('.cut-block')).toHaveLength(2));
    expect(fake.shot().assemblies[0]!.clips).toHaveLength(2);
  });
  it('preserves source input on a second-tab conflict and on a mode switch', async () => {
    const fake = fakeEditor({ registered: true });
    fake.library.workspaceId = 'workspace_1';
    fake.shot().owner = { ownerId: 'owner_1', revision: 1, activeAssemblyId: null };
    renderStage(fake);
    await openTake();
    step('khung ▶', 4);
    fireEvent.click(button('Đặt điểm vào'));
    fake.shot().choice = { assetId: 'take_b', revision: 1 };
    fireEvent.click(button('Chọn take này'));
    await screen.findByText(/Dữ liệu đã thay đổi ở nơi khác/u, { selector: '.editor-notice' });
    expect(screen.getByText('Vào: khung 5 · 0.133 s')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Tải lại' }));
    await waitFor(() => expect(fake.raw.studioEditorLibrary.mock.calls.length).toBeGreaterThan(1));
    expect(screen.getByText('Vào: khung 5 · 0.133 s')).toBeInTheDocument();
    fireEvent.click(button('Chọn take này'));
    await waitFor(() => expect(fake.shot().choice?.revision).toBe(2));
    fireEvent.click(button('Dựng'));
    expect(screen.getByRole('heading', { name: /Tạo bản dựng cảnh/u })).toBeInTheDocument();
    expect(button('Xuất')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.focus(button('Xuất'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Chưa cấu hình FFmpeg');
    fireEvent.click(button('Xuất'));
    expect(screen.getByRole('heading', { name: /Tạo bản dựng cảnh/u })).toBeInTheDocument();
    fireEvent.click(button('Chọn footage'));
    expect(screen.getByText('Vào: khung 5 · 0.133 s')).toBeInTheDocument();
  });
  it('keeps coverage honest with equal-byte sources and repeated cut ranges', async () => {
    const fake = fakeEditor({ registered: true, takes: [take('a'), take('a2')] });
    renderStage(fake);
    await openTake();
    await save(0, 60);
    await add();
    fireEvent.click(screen.getByText('Thời lượng', { selector: 'summary' }));
    const coverage = screen.getByRole('region', { name: 'Thời lượng' });
    expect(within(coverage).getByText('Mục tiêu kịch bản: 8.000 s')).toBeInTheDocument();
    expect(within(coverage).getByText('Đã chọn: 2.000 s (1 đoạn)')).toBeInTheDocument();
    expect(within(coverage).getByText('Nguồn đã xác minh: 10.000 s (2 take)')).toBeInTheDocument();
    expect(
      within(coverage).getByText(
        'Đủ thời lượng nguồn có thể chọn — chưa kiểm tra chất lượng kỹ thuật',
      ),
    ).toBeInTheDocument();
    expect(coverage.textContent).not.toMatch(/ứng viên kỹ thuật|đủ footage|dùng được về kỹ thuật/u);
  });
  it('edits with storage blocked and uses the M size and up-to-four available-take fallback', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw Error('blocked');
    });
    const fake = fakeEditor({
      registered: true,
      takes: ['a', 'b', 'c', 'd', 'e'].map((key) => take(key)),
    });
    const { container } = renderStage(fake);
    await screen.findByText(/Cảnh 1 · Bắt đầu/u);
    expect(container.querySelector('.editor-stage')).toHaveClass('editor-size-M');
    expect(rows()).toHaveLength(4);
    fireEvent.click(button('L'));
    fireEvent.click(button('S'));
    expect(fake.sent).toEqual([]);
    await openTake();
    await save(0, 15);
    expect(fake.shot().segments).toHaveLength(1);
  });
  it('retains one unanswered envelope and replays its identical id after a lost save answer', async () => {
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    fake.failures.set('segment', 'after-commit');
    await mark();
    fireEvent.click(button('Lưu đoạn'));
    await screen.findByText(/Mất kết nối/u);
    const first = fake.sent.filter((s) => s.input.kind === 'segment');
    expect(first).toHaveLength(1);
    fireEvent.click(button('Chọn take này'));
    await screen.findByText(/Còn một thao tác chưa được xác nhận/u);
    expect(fake.sent.filter((s) => s.input.kind === 'chooseTake')).toHaveLength(0);
    fireEvent.click(button('Gửi lại'));
    await screen.findByText('Đã lưu', { exact: true });
    const all = fake.sent.filter((s) => s.input.kind === 'segment');
    expect(all).toHaveLength(2);
    expect(all[1]!.input.commandId).toBe(all[0]!.input.commandId);
    expect(fake.shot().segments).toHaveLength(1);
    expect(window.sessionStorage.getItem(editorPendingStorageKey('content_1'))).toBeNull();
  });
  it('replays a pending envelope with its own id on mount', async () => {
    const fake = fakeEditor({ registered: true });
    fake.library.workspaceId = 'workspace_1';
    fake.shot().owner = { ownerId: 'owner_1', revision: 1, activeAssemblyId: null };
    window.sessionStorage.setItem(
      editorPendingStorageKey('content_1'),
      JSON.stringify({
        route: 'root',
        input: {
          schemaVersion: 1,
          commandId: 'choose_pending',
          actorKind: 'person',
          kind: 'chooseTake',
          ownerId: 'owner_1',
          assetId: 'take_a',
          sha256: digest('a'),
          expectedChoiceRevision: 0,
        },
      }),
    );
    renderStage(fake);
    await waitFor(() => expect(fake.shot().choice).toEqual({ assetId: 'take_a', revision: 1 }));
    expect(fake.sent.map((s) => s.input.commandId)).toEqual(['choose_pending']);
    expect(window.sessionStorage.getItem(editorPendingStorageKey('content_1'))).toBeNull();
  });
  it('drags provisional ranges onto verified boundaries without writes, then saves explicitly', async () => {
    vi.stubGlobal('PointerEvent', MouseEvent);
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    const rail = rows()[0]!.querySelector('.take-rail')!;
    vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 300,
      width: 300,
      top: 0,
      bottom: 30,
      height: 30,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(rail, { clientX: 90, pointerId: 1 });
    fireEvent.pointerMove(rail, { clientX: 120, pointerId: 1 });
    fireEvent.pointerUp(rail, { clientX: 120, pointerId: 1 });
    expect(fake.sent).toEqual([]);
    expect(document.querySelector('.provisional')).not.toBeNull();
    fireEvent.click(button('Lưu đoạn'));
    await waitFor(() => expect(fake.shot().segments).toHaveLength(1));
    expect(fake.shot().segments[0]).toMatchObject({ inPTS: '46080', outPTS: '61440' });
    await save(80, 10);
    const first = source(1);
    fireEvent.pointerDown(first, { pointerId: 2, clientX: 90 });
    fireEvent.pointerUp(rail, { pointerId: 2, clientX: 90 });
    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-pressed', 'true');
    vi.unstubAllGlobals();
  });
  it('trims handles and slips by verified frames, locks drags, and undoes through new revisions', async () => {
    vi.stubGlobal('PointerEvent', MouseEvent);
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    await save();
    const rail = rows()[0]!.querySelector('.take-rail')!;
    vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 300,
      width: 300,
      top: 0,
      bottom: 58,
      height: 58,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const before = fake.sent.length;
    const out = document.querySelector('.range-handle.out')!;
    fireEvent.pointerDown(out, { clientX: 30, pointerId: 1 });
    fireEvent.pointerMove(rail, { clientX: 60, pointerId: 1 });
    fireEvent.pointerUp(rail, { clientX: 60, pointerId: 1 });
    expect(fake.sent).toHaveLength(before);
    fireEvent.click(button('Lưu thay đổi'));
    await waitFor(() => expect(fake.shot().segments[0]!.revision).toBe(2));
    expect(fake.shot().segments[0]).toMatchObject({ inPTS: '0', outPTS: '30720' });
    const selection = document.querySelector('.range-selection')!;
    fireEvent.pointerDown(selection, { clientX: 30, pointerId: 2 });
    fireEvent.pointerMove(rail, { clientX: 60, pointerId: 2 });
    fireEvent.pointerUp(rail, { clientX: 60, pointerId: 2 });
    fireEvent.click(button('Lưu thay đổi'));
    await waitFor(() => expect(fake.shot().segments[0]!.revision).toBe(3));
    expect(fake.shot().segments[0]).toMatchObject({ inPTS: '15360', outPTS: '46080' });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'z', ctrlKey: true });
    await waitFor(() => expect(fake.shot().segments[0]!.revision).toBe(4));
    expect(fake.shot().segments[0]).toMatchObject({ inPTS: '0', outPTS: '30720' });
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'z',
      ctrlKey: true,
      shiftKey: true,
    });
    await waitFor(() => expect(fake.shot().segments[0]!.revision).toBe(5));
    fireEvent.click(screen.getByRole('button', { name: 'Khóa #1 · Phương án 1' }));
    fireEvent.pointerDown(document.querySelector('.range-handle.out')!, {
      clientX: 90,
      pointerId: 3,
    });
    fireEvent.pointerMove(rail, { clientX: 150, pointerId: 3 });
    fireEvent.pointerUp(rail, { clientX: 150, pointerId: 3 });
    expect(screen.queryByRole('button', { name: 'Lưu thay đổi' })).toBeNull();
    expect(fake.sent.filter((e) => e.input.kind === 'reviseSegment')).toHaveLength(4);
    vi.unstubAllGlobals();
  });
  it('guards unsaved navigation with stay, discard and save choices', async () => {
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    await save();
    fireEvent.click(button('Ra +1 khung'));
    fireEvent.click(button('#2 · Phương án 1'));
    const dialog = screen.getByRole('alertdialog', { name: /Đoạn .* chưa lưu/u });
    expect(
      within(dialog).getByRole('heading', { name: 'Đoạn 1 · Take 1 chưa lưu' }),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent(
      'Đoạn 1 · Take 1 có thay đổi chưa lưu (điểm vào/ra). Bản dựng shot đã được lưu tự động.',
    );
    expect(within(dialog).queryByRole('button', { name: 'Đóng' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ở lại' }));
    expect(button('Lưu thay đổi')).toBeEnabled();
    fireEvent.click(button('#2 · Phương án 1'));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Bỏ thay đổi' }),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(fake.sent.filter((e) => e.input.kind === 'reviseSegment')).toHaveLength(0);
    fireEvent.click(source(1));
    fireEvent.click(button('Ra +1 khung'));
    fireEvent.click(button('#2 · Phương án 1'));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Lưu thay đổi' }),
    );
    await waitFor(() => expect(fake.shot().segments[0]!.revision).toBe(2));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });
  it('always confirms source deletion and restores through the toast', async () => {
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    await save();
    fireEvent.click(button('Xóa'));
    expect(fake.sent.filter((e) => e.input.kind === 'archiveSegment')).toHaveLength(0);
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Xóa đoạn' }),
    );
    await waitFor(() => expect(fake.shot().segments[0]!.archived).toBe(true));
    const toast = (await screen.findByText('Đã xóa đoạn')).closest('[role="status"]')!;
    fireEvent.click(within(toast as HTMLElement).getByRole('button', { name: 'Hoàn tác' }));
    await waitFor(() => expect(fake.shot().segments[0]!.archived).toBe(false));
    expect(fake.sent.filter((e) => e.input.kind === 'restoreSegment')).toHaveLength(1);
  });
  it.each([false, true])(
    'P9 manual linked replacement moves both members or explains refusal (refused=%s)',
    async (refused) => {
      const fake = fakeEditor({ registered: true, nativeAudio: true });
      renderStage(fake);
      await openTake();
      await save();
      await add();
      await waitFor(() => expect(fake.shot().assemblies[0]?.clips).toHaveLength(2));
      await openTake('#2 · Phương án 1');
      await save(40, 40);
      const before = structuredClone(fake.shot().assemblies[0]!.clips);
      fireEvent.click(document.querySelector('.cut-select')!);
      fireEvent.click(button('Đổi sang đoạn khác…'));
      expect(screen.getByRole('alertdialog')).toHaveTextContent(
        'Thay cả hình và âm thanh gốc của nhóm',
      );
      if (refused)
        fake.failures.set(
          'edit',
          new BrowserApplicationError('EDITOR_LINKED_GROUP_DIVERGED', false, 'private details'),
        );
      fireEvent.click(button('Dùng đoạn này'));
      if (refused) {
        await screen.findByText(
          'Hình và âm thanh gốc không còn đồng bộ. Chưa thay đoạn nào. Hãy hoàn tác về nhóm đồng bộ rồi thử lại.',
        );
        expect(fake.shot().assemblies[0]!.clips).toEqual(before);
      } else
        await waitFor(() =>
          expect(fake.shot().assemblies[0]!.clips.map((c) => c.segmentId)).toEqual([
            fake.shot().segments[1]!.segmentId,
            fake.shot().segments[1]!.segmentId,
          ]),
        );
    },
  );
  it('retains replace-take in the footage inspector, including the too-short refusal', async () => {
    const fake = fakeEditor({ registered: true });
    renderStage(fake);
    await openTake();
    await save();
    await add();
    await waitFor(() => expect(fake.shot().assemblies).toHaveLength(1));
    await openTake('#2 · Phương án 1');
    await save(0, 10);
    fireEvent.click(document.querySelector('.cut-select')!);
    fireEvent.click(button('Đổi sang đoạn khác…'));
    expect(document.querySelector('.editor-modes button')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Đổi sang đoạn khác…');
    fireEvent.click(button('Dùng đoạn này'));
    await screen.findByText(
      'Đoạn thay thế quá ngắn: cần 30 khung, đoạn này có 10 khung. Bản dựng giữ nguyên.',
    );
    expect(fake.shot().assemblies[0]!.clips[0]!.segmentId).toBe(fake.shot().segments[0]!.segmentId);
    fireEvent.click(button('Chọn footage'));
    await openTake('#2 · Phương án 1');
    await save(40, 40);
    fireEvent.click(document.querySelector('.cut-select')!);
    fireEvent.click(button('Đổi sang đoạn khác…'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Dùng đoạn này' }).at(-1)!);
    await waitFor(() =>
      expect(fake.shot().assemblies[0]!.clips[0]!.segmentId).toBe(
        fake.shot().segments[2]!.segmentId,
      ),
    );
    expect(fake.shot().assemblies[0]!.clips[0]).toMatchObject({
      startFrame: '0',
      durationFrames: '30',
      sourceInPTS: fake.shot().segments[2]!.inPTS,
    });
  });
});

describe('PO editor-fix regression', () => {
  for (const gesture of ['drag', 'keys', 'buttons'] as const)
    it(
      'keeps five consecutive ranges through ' + gesture + ' and trims only the selected one',
      async () => {
        vi.stubGlobal('PointerEvent', MouseEvent);
        const f = fakeEditor({ registered: true });
        renderStage(f);
        await openTake();
        const rail = rows()[0]!.querySelector('.take-rail')!;
        vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 300 } as DOMRect);
        const forwardButton = button('khung ▶');
        const inButton = button('Đặt điểm vào');
        const outButton = button('Đặt điểm ra');
        for (let i = 0; i < 5; i++) {
          const from = 10 + i * 45,
            to = from + 20;
          if (gesture === 'drag') {
            fireEvent.pointerDown(rail, { clientX: from, pointerId: 1 });
            fireEvent.pointerMove(rail, { clientX: to, pointerId: 1 });
            fireEvent.pointerUp(rail, { clientX: to, pointerId: 1 });
          } else {
            // Position the preview through the same seek-completion event as the browser.
            const media = document.querySelector('.editor-player') as HTMLVideoElement;
            media.currentTime = (from - 1 + 0.5) / 30;
            fireEvent.seeked(media);
            fireEvent.click(forwardButton);
            if (gesture === 'keys')
              fireEvent.keyDown(document.activeElement ?? document.body, { key: 'i' });
            else fireEvent.click(inButton);
            media.currentTime = (to - 1 + 0.5) / 30;
            fireEvent.seeked(media);
            if (gesture === 'keys')
              fireEvent.keyDown(document.activeElement ?? document.body, { key: 'o' });
            else fireEvent.click(outButton);
          }
          fireEvent.click(
            within(document.querySelector('.segment-inspector') as HTMLElement).getByRole(
              'button',
              { name: /^(Lưu đoạn|Lưu thay đổi)$/u },
            ),
          );
          await waitFor(() => expect(f.shot().segments).toHaveLength(i + 1));
          await waitFor(() =>
            expect(document.querySelectorAll('.source-block')).toHaveLength(i + 1),
          );
          expect(f.shot().segments.every((s) => s.revision === 1)).toBe(true);
        }
        expect(f.sent.filter((s) => s.input.kind === 'segment')).toHaveLength(5);
        expect(f.sent.filter((s) => s.input.kind === 'reviseSegment')).toHaveLength(0);
        const before = structuredClone(f.shot().segments);
        fireEvent.pointerDown(source(1), { button: 0, pointerId: 3 });
        fireEvent.click(source(1));
        const out = document.querySelector('.range-handle.out')!;
        fireEvent.pointerDown(out, { clientX: 30, pointerId: 2 });
        fireEvent.pointerMove(rail, { clientX: 33, pointerId: 2 });
        fireEvent.pointerUp(rail, { clientX: 33, pointerId: 2 });
        fireEvent.click(button('Lưu thay đổi'));
        await waitFor(() => expect(f.shot().segments[0]!.revision).toBe(2));
        expect(f.shot().segments.slice(1)).toEqual(before.slice(1));
        expect(f.sent.filter((s) => s.input.kind === 'reviseSegment')).toHaveLength(1);
        vi.unstubAllGlobals();
      },
    );
  it('limits checkboxes to the active shot, restores checked sets, and retains unavailable rows', async () => {
    const f = fakeEditor({
      registered: true,
      takes: [
        take('a'),
        take('b'),
        take('c'),
        take('q', { available: false, unavailableReason: 'quarantined' }),
      ],
    });
    const other = structuredClone(f.shot());
    other.key = 'other';
    other.shotOrder = 2;
    other.takes = [take('other')];
    const third = structuredClone(other);
    third.key = 'third';
    third.shotOrder = 3;
    third.takes = [take('third')];
    f.library.scenes[0]!.shots.push(other, third);
    renderStage(f);
    await screen.findByText(/Cảnh 1 · Bắt đầu/u);
    for (const summary of document.querySelectorAll<HTMLDetailsElement>('.editor-tree details')) {
      summary.open = true;
      fireEvent(summary, new Event('toggle'));
    }
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(4));
    expect(rows()).toHaveLength(3);
    expect(rows().map((r) => r.getAttribute('aria-label'))).toEqual([
      '#1 · Phương án 1',
      '#2 · Phương án 1',
      '#3 · Phương án 1',
    ]);
    fireEvent.click(screen.getAllByRole('checkbox')[1]!);
    expect(rows()).toHaveLength(2);
    expect(rows().map((r) => r.getAttribute('aria-label'))).toEqual([
      '#1 · Phương án 1',
      '#3 · Phương án 1',
    ]);
    fireEvent.click(screen.getAllByRole('checkbox')[1]!);
    fireEvent.click(screen.getAllByRole('checkbox')[3]!);
    expect(rows()).toHaveLength(4);
    expect(rows().map((r) => r.getAttribute('aria-label'))).toEqual([
      '#1 · Phương án 1',
      '#2 · Phương án 1',
      '#3 · Phương án 1',
      '#4 · Phương án 1',
    ]);
    expect(rows()[3]).toHaveTextContent('quarantined');
    fireEvent.click(screen.getAllByRole('button', { name: 'Mở shot này' })[0]!);
    await screen.findByText('Đang dựng: Cảnh 1 › Shot 2');
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  });
  it('adds from the selected overlay and double-click with visible usage and feedback', async () => {
    const f = fakeEditor({ registered: true });
    renderStage(f);
    await openTake();
    await save();
    fireEvent.doubleClick(source(1));
    await waitFor(() =>
      expect(within(pending()).getAllByRole('button', { name: /Clip 1/u })).toHaveLength(1),
    );
    expect(screen.getByText('trong bản dựng ×1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /＋ Thêm vào bản dựng$/u }));
    await waitFor(() => expect(document.querySelectorAll('.cut-block')).toHaveLength(2));
    expect(screen.getAllByText(/Đã thêm đoạn vào bản dựng/u).length).toBeGreaterThan(0);
  });
});

it('PO F2: New is secondary, idle hides Save, and Escape discards a visible provisional selection', async () => {
  const f = fakeEditor({ registered: true });
  renderStage(f);
  await openTake();
  expect(button('Thao tác đoạn')).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('menuitem', { name: 'Đoạn mới' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Lưu đoạn' })).toBeNull();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'i' });
  step('khung ▶', 10);
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'o' });
  expect(screen.getByText('Đoạn mới (chưa lưu)')).toBeInTheDocument();
  expect(button('Bỏ chọn')).toBeInTheDocument();
  expect(document.querySelector('.provisional')).not.toBeNull();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  expect(document.querySelector('.provisional')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Lưu đoạn' })).toBeNull();
  expect(f.sent).toEqual([]);
});

it('keeps prototype-based browser client methods when preparing preview strips', async () => {
  const f = fakeEditor({ registered: true });
  f.client = Object.create(f.client) as StudioBrowserClient;
  renderStage(f);
  await openTake();
  await save();
  await add();
  fireEvent.click(button('Xem thử bản dựng'));
  expect(document.querySelector('.editor-sequence video:not([hidden])')).toHaveAttribute(
    'src',
    '/__echoo/ui/assets/take_a',
  );
});

it('inserts through pointer capture, rejects outside/locked drops, and keeps the saved trim after a guarded drop', async () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  const f = fakeEditor({ registered: true });
  renderStage(f);
  await openTake();
  await save();
  const region = pending();
  vi.spyOn(region, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    right: 300,
    top: 300,
    bottom: 450,
    width: 300,
    height: 150,
  } as DOMRect);
  const grip = () => screen.getByRole('button', { name: 'Kéo đoạn vào bản dựng' });
  const drop = (x: number, y: number) => {
    const source = grip();
    fireEvent.pointerDown(source, {
      clientX: 100,
      clientY: 100,
      pointerId: 1,
      pointerType: 'mouse',
    });
    fireEvent.pointerMove(source, { clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerUp(source, { clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse' });
  };
  drop(500, 500);
  expect(region.querySelectorAll('.cut-block')).toHaveLength(0);
  drop(150, 350);
  await waitFor(() => expect(region.querySelectorAll('.cut-block')).toHaveLength(1));
  fireEvent.click(button('Khóa #1 · Phương án 1'));
  drop(150, 350);
  expect(region.querySelectorAll('.cut-block')).toHaveLength(1);
  fireEvent.click(button('Khóa #1 · Phương án 1'));
  fireEvent.click(button('Ra +1 khung'));
  drop(150, 350);
  const dialog = screen.getByRole('alertdialog', { name: /Đoạn .* chưa lưu/u });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thay đổi' }));
  await waitFor(() => expect(region.querySelectorAll('.cut-block')).toHaveLength(2));
  await waitFor(() =>
    expect(
      [...region.querySelectorAll('.cut-block')].map((e) => e.getAttribute('data-out-pts')),
    ).toEqual(['15360', '15872']),
  );
  expect(f.sent.filter((s) => s.input.kind === 'reviseSegment')).toHaveLength(1);
  fireEvent.click(region.querySelector('.cut-select')!);
  await screen.findByRole('button', { name: 'Bỏ khỏi bản dựng' });
  fireEvent.click(button('Hoàn tác'));
  await waitFor(() => expect(region.querySelectorAll('.cut-block')).toHaveLength(1));
  expect(region.querySelector('.cut-block')).toHaveAttribute('data-out-pts', '15360');
  vi.unstubAllGlobals();
});

it('REWORK: every editor interactive label renders icons as SVG rather than emoji glyphs', async () => {
  renderStage(fakeEditor({ registered: true }));
  await openTake();
  const interactive = document.querySelectorAll(
    '.editor-stage button, .editor-stage summary, [role="menuitem"]',
  );
  expect(interactive.length).toBeGreaterThan(20);
  for (const element of interactive)
    expect(element.textContent, element.getAttribute('aria-label') ?? '').not.toMatch(
      /[🔒🔓◉⠿＋▶‖ⓘ⌨⛶↶↷☷⋯🗑]/u,
    );
  expect(document.querySelectorAll('.editor-stage svg.lucide').length).toBeGreaterThan(10);
});

it('REWORK: offers legacy pending entries once, creates a durable cut, and never changes active', async () => {
  const f = fakeEditor({ registered: true });
  const first = renderStage(f);
  await openTake();
  await save();
  const refs = f
    .shot()
    .segments.map((s) => ({ segmentId: s.segmentId, segmentRevision: s.revision }));
  first.unmount();
  sessionStorage.setItem(
    'echoo.editor.cut.content_1',
    JSON.stringify({ '1:legacy_primary': [...refs, ...refs] }),
  );
  const second = renderStage(f);
  await screen.findByText(/Tìm thấy lựa chọn tạm chưa lưu \(2 đoạn\)/u);
  fireEvent.click(button('Tạo bản dựng từ đó'));
  await waitFor(() => expect(pending().querySelectorAll('.cut-block')).toHaveLength(2));
  expect(JSON.parse(sessionStorage.getItem('echoo.editor.cut.content_1')!) as unknown).toEqual({});
  expect(f.sent.filter((s) => s.input.kind === 'setActiveAssembly')).toHaveLength(0);
  second.unmount();
  renderStage(f);
  await waitFor(() => expect(pending().querySelectorAll('.cut-block')).toHaveLength(2));
  expect(screen.queryByText(/Tìm thấy lựa chọn tạm/u)).toBeNull();
});

it('REWORK: skip explicitly clears a legacy selection, and Delete outside the editor does nothing', async () => {
  const f = fakeEditor({ registered: true });
  sessionStorage.setItem(
    'echoo.editor.cut.content_1',
    JSON.stringify({ '1:legacy_primary': [{ segmentId: 'missing', segmentRevision: 1 }] }),
  );
  renderStage(f);
  await screen.findByText(/Tìm thấy lựa chọn tạm/u);
  fireEvent.click(button('Bỏ qua'));
  expect(JSON.parse(sessionStorage.getItem('echoo.editor.cut.content_1')!) as unknown).toEqual({});
  await openTake();
  await save();
  document.body.focus();
  fireEvent.keyDown(window, { key: 'Delete' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(f.sent.filter((s) => s.input.kind === 'archiveSegment')).toHaveLength(0);
  source(1).focus();
  fireEvent.keyDown(source(1), { key: 'Delete' });
  expect(screen.getByRole('alertdialog', { name: 'Xóa đoạn' })).toBeInTheDocument();
  expect(f.sent.filter((s) => s.input.kind === 'archiveSegment')).toHaveLength(0);
});

it.each([false, true])(
  'REWORK: a received save receipt followed by a failed read retries only the read (replay: %s)',
  async (replay) => {
    const f = fakeEditor({ registered: true });
    renderStage(f);
    await openTake();
    await save();
    await add();
    const read = f.raw.studioEditorRead.getMockImplementation()!,
      command = f.raw.studioEditorCommand.getMockImplementation()!;
    let failRead = false;
    f.raw.studioEditorRead.mockImplementation(async (input) => {
      if (failRead && input.kind === 'timeline')
        throw new ControlPlaneTransportError(
          'CONTROL_PLANE_UNAVAILABLE',
          'synthetic read loss',
          true,
        );
      return read(input);
    });
    f.raw.studioEditorCommand.mockImplementation(async (input) => {
      const result = await command(input);
      failRead = true;
      return result;
    });
    if (replay) f.failures.set('edit', 'after-commit');
    fireEvent.click(button('Thêm vào bản dựng'));
    if (replay) {
      await screen.findByText(/Thao tác «thêm đoạn vào bản dựng» chưa được áp dụng/u);
      fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Thử lại' }));
    }
    await screen.findByText(/đã được server lưu; chưa tải lại được/u);
    expect(f.shot().assemblies[0]!.clips).toHaveLength(2);
    const writes = f.sent.filter((s) => s.route === 'command').length;
    expect(writes).toBe(replay ? 2 : 1);
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Thử lại' }));
    await screen.findByText(/đã được server lưu; chưa tải lại được/u);
    expect(f.sent.filter((s) => s.route === 'command')).toHaveLength(writes);
    failRead = false;
    fireEvent.click(button('Thử lại'));
    await waitFor(() => expect(pending().querySelectorAll('.cut-block')).toHaveLength(2));
    await waitFor(() =>
      expect(screen.queryByText(/đã được server lưu; chưa tải lại được/u)).toBeNull(),
    );
    expect(f.sent.filter((s) => s.route === 'command')).toHaveLength(writes);
    const ids = f.sent.filter((s) => s.route === 'command').map((s) => s.input.commandId);
    expect(new Set(ids).size).toBe(1);
  },
);

it('REWORK: duplicate retry uses the reloaded owner revision and keeps the original unchanged', async () => {
  const f = fakeEditor({ registered: true });
  renderStage(f);
  await openTake();
  await save();
  await add();
  const before = structuredClone(f.shot().assemblies[0]),
    original = f.raw.studioEditorRootCommand.getMockImplementation()!;
  const revisions: unknown[] = [];
  f.raw.studioEditorRootCommand.mockImplementation(async (input) => {
    if (input.kind === 'duplicateAssembly') {
      revisions.push(input.expectedOwnerRevision);
      if (revisions.length === 1) f.shot().owner!.revision = 2;
      if (input.expectedOwnerRevision !== f.shot().owner!.revision)
        throw new BrowserApplicationError('EDITOR_REVISION_CONFLICT', false, 'synthetic conflict');
    }
    return original(input);
  });
  fireEvent.keyDown(button('Thêm thao tác'), { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitem', { name: 'Nhân bản bản dựng' }));
  await screen.findByText(/Không nhân bản được:/u);
  fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Thử lại' }));
  await waitFor(() => expect(f.shot().assemblies).toHaveLength(2));
  expect(revisions).toEqual([1, 2]);
  expect(f.shot().assemblies[0]).toEqual(before);
  await waitFor(() => expect(pending().querySelectorAll('.cut-block')).toHaveLength(1));
  f.failures.set('duplicateAssembly', 'after-commit');
  fireEvent.keyDown(button('Thêm thao tác'), { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitem', { name: 'Nhân bản bản dựng' }));
  await screen.findByText(/Chưa nhận được phản hồi nhân bản/u);
  expect(f.shot().assemblies).toHaveLength(3);
  fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Thử lại' }));
  await waitFor(() => expect(screen.queryByText(/Chưa nhận được phản hồi nhân bản/u)).toBeNull());
  expect(f.shot().assemblies).toHaveLength(3);
  const duplicateIds = f.sent
    .filter((s) => s.input.kind === 'duplicateAssembly')
    .map((s) => s.input.commandId);
  expect(duplicateIds.at(-1)).toBe(duplicateIds.at(-2));
  expect(f.shot().assemblies[0]).toEqual(before);
});

it('WAVE3A navigation opens Scene without promoting the editable Shot or changing its revision', async () => {
  const f = fakeEditor({ registered: true });
  renderStage(f);
  await openTake();
  await save();
  await add();
  const before = structuredClone(f.shot());
  fireEvent.click(button('Mở Dựng Cảnh →'));
  await screen.findByText('Có bản dựng, chưa hoàn tất Shot');
  expect(f.shot()).toEqual(before);
  expect(f.sent.filter((s) => s.input.kind === 'setActiveAssembly')).toHaveLength(0);
});

describe('P1 shot imported footage', () => {
  it('uploads through the existing import service, shows Video nhập separately, saves a shot segment and inserts linked AV without choosing a take', async () => {
    const f = fakeEditor({ takes: [], nativeAudio: true });
    const p = probe(240);
    p.streams.push({
      ...p.streams[0]!,
      index: 1,
      kind: 'audio',
      codec: 'aac',
      timebase: { num: 1, den: 48000 },
      endPTS: '384000',
      framePTS: [],
      keyframePTS: [],
    });
    const imported = {
      sourceId: 'src_imported_video',
      importedAssetId: 'imported_video',
      revision: 1,
      commandId: 'import_ui',
      originalBasename: 'Video Test.mp4',
      mimeType: 'video/mp4',
      mediaKind: 'video' as const,
      durationMs: 8000,
      hasVideo: true,
      hasAudio: true,
      probeStatus: 'supported' as const,
      archivedAt: null,
      sha256: digest('a'),
      sizeBytes: 100,
      probe: p,
      isPinnedInTimelines: false,
      segments: [],
    };
    const upload = vi.fn(async () => {
      f.library.importedSources = [imported];
      return {
        sourceId: imported.sourceId,
        importedAssetId: imported.importedAssetId,
        revision: 1,
        commandId: 'import_ui',
      };
    });
    Object.assign(f.raw, { uploadImportedMedia: upload });
    renderStage(f);
    const picker = await screen.findByLabelText('Chọn video nhập');
    expect(screen.getByRole('button', { name: 'Nhập video' })).toBeInTheDocument();
    fireEvent.change(picker, {
      target: { files: [new File(['video'], 'Video Test.mp4', { type: 'video/mp4' })] },
    });
    const importedButton = await screen.findByRole('button', {
      name: 'Video nhập · Video Test.mp4',
    });
    expect(upload.mock.calls).toHaveLength(1);
    expect(f.shot().takes).toEqual([]);
    expect(
      within(screen.getByRole('region', { name: 'Video nhập' })).getByRole('button', {
        name: 'Video nhập · Video Test.mp4',
      }),
    ).toBe(importedButton);
    fireEvent.click(importedButton);
    await screen.findByText(/^Khung 1$/u);
    expect(importedButton.ownerDocument.querySelector('.take-timeline header')).toHaveTextContent(
      'Video nhập · Video Test.mp4',
    );
    await save();
    const segmentCommand = f.sent.find((s) => s.input.kind === 'segment')!.input;
    expect(segmentCommand).toMatchObject({
      sourceId: imported.sourceId,
      ownerId: f.shot().owner!.ownerId,
      streams: [0, 1],
    });
    await add();
    const clips = f.shot().assemblies[0]!.clips;
    expect(importedButton.ownerDocument.querySelector('.cut-label')).toHaveTextContent(
      'Video nhập · Video Test.mp4',
    );
    expect(clips).toHaveLength(2);
    const record = await f.client.studioEditorRead!({
      kind: 'timeline',
      id: f.shot().assemblies[0]!.timelineId!,
    });
    const document = record!.data.document as TimelineDocumentV1;
    expect(document.linkedGroups).toHaveLength(1);
    expect(document.linkedGroups[0]!.clipIds).toHaveLength(2);
    await save(60, 30);
    await add();
    expect(f.shot().assemblies[0]!.clips).toHaveLength(4);
    expect(f.kinds()).not.toContain('chooseTake');
    expect(f.raw.mediaRegisterSource).not.toHaveBeenCalled();
    expect(f.shot().takes).toEqual([]);
  });
});
