import { webcrypto } from 'node:crypto';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ImportedMediaBin } from './ImportedMediaBin';
import { EditorUiScope } from './ui';
import { I18nProvider } from './i18n';
import type {
  EditorLibraryImportedSourceView,
  EditorLibraryView,
  TimelineDocumentV1,
} from '../../../packages/loopback-transport/src/contracts/index';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { EditorStageController } from './useEditorStage';
afterEach(() => vi.unstubAllGlobals());
const source = (video = false): EditorLibraryImportedSourceView => ({
  sourceId: video ? 'video_source' : 'audio_source',
  importedAssetId: video ? 'video_asset' : 'audio_asset',
  revision: 1,
  commandId: 'import_command',
  originalBasename: video ? 'Video.mp4' : 'Nhạc.wav',
  mimeType: video ? 'video/mp4' : 'audio/wav',
  mediaKind: video ? 'video' : 'audio',
  durationMs: 1000,
  hasAudio: !video,
  hasVideo: video,
  probeStatus: 'supported',
  archivedAt: null,
  sha256: 'a'.repeat(64),
  sizeBytes: 100,
  isPinnedInTimelines: false,
  segments: [],
  probe: {
    profileDigest: 'b'.repeat(64),
    toolDigest: 'c'.repeat(64),
    resultDigest: 'd'.repeat(64),
    evidence: 'ffprobe',
    status: 'supported',
    containerDuration: '1000000',
    containerTimebase: { num: 1, den: 1000000 },
    streams: [
      {
        index: 0,
        kind: video ? 'video' : 'audio',
        originPTS: '0',
        endPTS: video ? '30' : '48000',
        timebase: { num: 1, den: video ? 30 : 48000 },
        framePTS: [],
        keyframePTS: [],
        indexRef: null,
        durationEvidence: 'probe_verified',
      },
    ],
  },
});
function mount(videoOnly = false, filmBedFrames?: string) {
  vi.stubGlobal('crypto', webcrypto);
  const run = vi.fn(async (input: { route: string; input: Record<string, unknown> }) =>
      input.route === 'create' ? { id: input.input.id, revision: 1 } : {},
    ),
    reload = vi.fn(async () => undefined),
    onChanged = vi.fn(async () => undefined);
  const document = {
    output: { fps: { num: 30, den: 1 } },
    tracks: [
      {
        id: 'existing_music',
        kind: 'audio',
        audioRole: 'music',
        order: 0,
        archived: false,
        locked: false,
        enabled: true,
        muted: false,
        gainDb: 0,
        compositionGroupId: null,
      },
    ],
    clips: [],
  } as unknown as TimelineDocumentV1;
  const client = {
    uploadImportedMedia: vi.fn(),
    studioEditorRead: vi.fn(async () => ({
      id: 'timeline',
      kind: 'timeline',
      revision: 3,
      data: { document, history_cursor_id: null },
    })),
    archiveImportedMedia: vi.fn(),
  } as unknown as StudioBrowserClient;
  const controller = { commands: { run, pending: false }, reload } as unknown as Pick<
    EditorStageController,
    'commands' | 'reload'
  >;
  const library = {
    projectId: 'project',
    contentId: 'content',
    importedSources: [source(), source(true)],
  } as EditorLibraryView;
  render(
    <I18nProvider locale="vi">
      <EditorUiScope>
        <ImportedMediaBin
          videoOnly={videoOnly}
          client={client}
          controller={controller}
          library={library}
          ownerId="scene_owner"
          timelineId="timeline"
          document={document}
          time={0}
          extent={filmBedFrames ?? '30'}
          film={filmBedFrames !== undefined}
          filmBedFrames={filmBedFrames}
          onChanged={onChanged}
        />
      </EditorUiScope>
    </I18nProvider>,
  );
  return { run, onChanged, document, client };
}
it('shot video picker refuses audio before upload and reuses content-bound video ingestion', async () => {
  const f = mount(true),
    picker = screen.getByLabelText('Chọn video nhập');
  expect(screen.getByRole('button', { name: 'Nhập video' })).toBeInTheDocument();
  expect(screen.queryByText('Video.mp4')).not.toBeInTheDocument();
  fireEvent.change(picker, {
    target: { files: [new File(['audio'], 'Audio.wav', { type: 'audio/wav' })] },
  });
  await screen.findByText(/EDITOR_IMPORT_MIME_UNSUPPORTED/u);
  expect(f.client.uploadImportedMedia).not.toHaveBeenCalled();
  fireEvent.change(picker, {
    target: { files: [new File(['video'], 'Video.mp4', { type: 'video/mp4' })] },
  });
  await waitFor(() => expect(f.onChanged).toHaveBeenCalledOnce());
  expect(f.client.uploadImportedMedia).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: 'project',
      contentId: 'content',
      originalBasename: 'Video.mp4',
      mimeType: 'video/mp4',
    }),
    expect.any(File),
  );
  expect(f.run).not.toHaveBeenCalled();
});
it('keeps video library-only and offers exactly three audio roles with reusable-track notice', () => {
  mount();
  const video = screen.getByText('Video.mp4').closest('article')!;
  expect(video).toHaveTextContent('Đã lưu trong thư viện');
  expect(video.querySelector('select')).toBeNull();
  expect(video.textContent).not.toContain('Đưa vào');
  expect(screen.getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual([
    'music',
    'dialogue',
    'sfx',
  ]);
  expect(screen.getByText('Dùng lại track cùng vai trò, không chồng clip.')).toBeVisible();
  expect(screen.getByText('Track riêng: 2/32 · còn chỗ cho 15 Shot có tiếng')).toBeVisible();
});
it('reuses the same full-duration segment receipt and track, while explicit new-track insertion is one batch', async () => {
  const f = mount(),
    before = structuredClone(f.document);
  fireEvent.click(screen.getByRole('button', { name: '+ Đưa vào Cảnh' }));
  await waitFor(() => expect(f.onChanged).toHaveBeenCalledTimes(1));
  expect(f.run.mock.calls[0]![0].input).toMatchObject({
    kind: 'segment',
    ownerId: 'scene_owner',
    sourceId: 'audio_source',
    inPTS: '0',
    outPTS: '48000',
  });
  expect(f.run.mock.calls[1]![0].input).toMatchObject({
    timelineId: 'timeline',
    expectedTimelineRevision: 3,
    operations: [
      {
        kind: 'insert',
        clip: {
          trackId: 'existing_music',
          audioRole: 'music',
          startFrame: '0',
          durationFrames: '30',
        },
      },
    ],
  });
  fireEvent.click(screen.getByRole('button', { name: '+ Thêm track âm thanh' }));
  await waitFor(() => expect(f.onChanged).toHaveBeenCalledTimes(2));
  expect(f.run.mock.calls[2]![0].input.commandId).toBe(f.run.mock.calls[0]![0].input.commandId);
  const operations = f.run.mock.calls[3]![0].input.operations as Array<{ kind: string }>;
  expect(operations.map((o) => o.kind)).toEqual(['addTrack', 'insert']);
  expect(f.document).toEqual(before);
});

it('explains the repeat limit and leaves the editor untouched when a BGM file is too short', async () => {
  const f = mount(false, '1861');
  fireEvent.click(screen.getByRole('button', { name: 'Phủ nhạc nền hết Phim' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /Bản nhạc quá ngắn.*tối đa 62 đoạn lặp/u,
  );
  expect(f.run).not.toHaveBeenCalled();
  expect(f.onChanged).not.toHaveBeenCalled();
});
