import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type {
  EditorLibraryView,
  RenderPreflight,
  RenderBlocker,
  TimelineDocumentV1,
} from '../../../packages/loopback-transport/src/contracts/index';
import { nextEditorStep, collectScenePreviewDifferences } from './editor-guidance';
import { RenderPreflightPanel } from './RenderPreflightPanel';
import { renderBlockerCopy } from './render-status';
import { SceneInspectorTabs, type SceneInspectorTab } from './SceneInspectorTabs';
import { FilmSkeleton } from './FilmSkeleton';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import { I18nProvider } from './i18n';
import { EditorUiScope } from './ui';

function libraryFixture() {
  const library = {
    projectId: 'project',
    scenes: [
      {
        sceneOrder: 1,
        owner: { activeAssemblyId: 'scene' },
        shots: [
          {
            key: 'shot',
            shotOrder: 1,
            archived: false,
            owner: { activeAssemblyId: 'shot_build' },
            assemblies: [
              {
                assemblyId: 'shot_build',
                revision: 2,
                timelineRevision: 2,
                timelineId: 'shot_timeline',
                archived: false,
                ordinal: 1,
                clips: [{ clipId: 'clip' }],
              },
            ],
          },
        ],
        assemblies: [
          {
            assemblyId: 'scene',
            title: 'Cảnh chính',
            archived: false,
            revision: 1,
            timelineRevision: 1,
            durationFrames: '48',
            fps: { num: 24, den: 1 },
            reservations: [],
            blocks: [],
          },
        ],
      },
    ],
  } as unknown as EditorLibraryView;
  return { library, scene: library.scenes[0]!, assembly: library.scenes[0]!.assemblies[0]! };
}
const value: RenderPreflight = {
  ready: true,
  preset: {
    id: 'delivery_vertical_9x16',
    width: 1080,
    height: 1920,
    fps: { num: 24, den: 1 },
    sampleRate: 48000,
  },
  timeline: {
    width: 1080,
    height: 1920,
    fps: { num: 24, den: 1 },
    sampleRate: 48000,
    durationFrames: '48',
    fitPolicy: 'contain',
  },
  destination: { configured: true, folder: 'D:\\output' },
  blockers: [],
};
describe('M07 honest stage guidance', () => {
  it('discloses every unpreviewed Scene feature and excludes archived audio', () => {
    const base = {
      archived: false,
      enabled: true,
      muted: false,
      gainDb: 0,
      fades: { in: null, out: null },
      opacityFades: { in: null, out: null },
    };
    const document = {
      clips: [],
      tracks: [],
      ducking: [],
      transitions: [],
      markers: [],
    } as unknown as TimelineDocumentV1;
    expect(collectScenePreviewDifferences(document)).toEqual([]);
    document.clips = [
      {
        ...base,
        id: 'music',
        lanes: ['audio'],
        audioRole: 'music',
        gainDb: -3,
        fades: { in: { duration: '2' }, out: null },
      },
      { ...base, id: 'old', lanes: ['audio'], audioRole: 'sfx', archived: true },
    ] as unknown as TimelineDocumentV1['clips'];
    document.ducking = [{ id: 'duck', enabled: true }] as TimelineDocumentV1['ducking'];
    document.transitions = [{ id: 'crossfade' }] as TimelineDocumentV1['transitions'];
    document.markers = [
      { id: 'placeholder', archived: false, reservesTime: true },
    ] as TimelineDocumentV1['markers'];
    const result = collectScenePreviewDifferences(document, new Map([['music', 'Nhạc của tôi']]));
    expect(result.map((d) => d.kind)).toEqual([
      'scene_audio',
      'gain_mute',
      'fades',
      'ducking',
      'crossfades',
      'placeholders',
      'limiter',
    ]);
    expect(result[0]?.label).toContain('Nhạc của tôi');
    expect(result.flatMap((d) => d.ids)).not.toContain('old');
  });
  it('asks to complete an unpromoted valid draft using the shared Shot status', () => {
    const f = libraryFixture();
    f.scene.shots[0]!.owner!.activeAssemblyId = null;
    expect(nextEditorStep(f.scene, f.library)).toMatchObject({
      text: 'Hoàn tất Shot 1',
      target: 'footage',
      id: 'shot',
    });
    f.scene.shots[0]!.assemblies[0]!.archived = true;
    expect(nextEditorStep(f.scene, f.library).text).toBe('Chọn footage cho Shot 1');
  });
  it('points to the old Scene pin after a different Shot build is promoted', () => {
    const f = libraryFixture();
    const old = f.scene.shots[0]!.assemblies[0]!;
    f.scene.shots[0]!.assemblies.push({ ...old, assemblyId: 'new', ordinal: 2 });
    f.scene.shots[0]!.owner!.activeAssemblyId = 'new';
    f.assembly.blocks = [
      {
        groupId: 'group',
        shotKey: 'shot',
        pin: {
          assemblyId: old.assemblyId,
          assemblyRevision: old.revision,
          timelineId: old.timelineId!,
          timelineRevision: old.timelineRevision!,
        },
        startFrame: '0',
        endFrame: '48',
        childExtentFrames: '48',
        localEditIds: [],
        pinnedAssemblyArchived: false,
      },
    ];
    expect(nextEditorStep(f.scene, f.library)).toMatchObject({
      text: 'Cập nhật Shot 1',
      target: 'scene',
      id: 'group',
    });
    expect(f.assembly.blocks[0]!.pin.assemblyId).toBe('shot_build');
  });
  it('first chooses a Shot without an active build', () => {
    const f = libraryFixture();
    f.scene.shots[0]!.owner!.activeAssemblyId = null;
    f.scene.shots[0]!.assemblies = [];
    expect(nextEditorStep(f.scene, f.library)).toMatchObject({
      text: 'Chọn footage cho Shot 1',
      target: 'footage',
      id: 'shot',
    });
  });
  it('then asks to create the Scene', () => {
    const f = libraryFixture();
    f.scene.owner!.activeAssemblyId = null;
    expect(nextEditorStep(f.scene, f.library)).toMatchObject({
      text: 'Tạo bản dựng Cảnh',
      target: 'create',
    });
  });
  it('then selects the first placeholder', () => {
    const f = libraryFixture();
    f.assembly.reservations = [
      { markerId: 'marker', revision: 1, frame: '48', endFrame: '72', label: 'Reserved' },
    ];
    expect(nextEditorStep(f.scene, f.library)).toMatchObject({
      text: 'Thay 1 vị trí giữ chỗ',
      target: 'marker',
      id: 'marker',
    });
  });
  it('then points at a Shot newer than the pinned build', () => {
    const f = libraryFixture();
    f.assembly.blocks = [
      {
        groupId: 'group',
        pin: {
          assemblyId: 'shot_build',
          assemblyRevision: 1,
          timelineId: 'shot_timeline',
          timelineRevision: 1,
        },
        shotKey: 'shot',
        pinnedAssemblyArchived: false,
        startFrame: '0',
        endFrame: '48',
        childExtentFrames: '48',
        localEditIds: [],
      },
    ];
    expect(nextEditorStep(f.scene, f.library)).toMatchObject({
      text: 'Cập nhật Shot 1',
      id: 'group',
    });
  });
  it('then gives the real blocker action, skipping warnings', () => {
    const f = libraryFixture();
    expect(
      nextEditorStep(f.scene, f.library, [
        { code: 'export_destination_not_configured', severity: 'warning' },
        { code: 'not_configured', severity: 'error' },
      ]),
    ).toMatchObject({ target: 'system', action: 'Mở Hệ thống → FFmpeg' });
  });
  it('only offers export after a ready observation', () => {
    const f = libraryFixture();
    expect(nextEditorStep(f.scene, f.library, [], true)).toMatchObject({
      text: 'Kết xuất Cảnh 1',
      target: 'export',
    });
    expect(nextEditorStep(f.scene, f.library).target).toBe('scene');
  });
  it('Film lists active Scene builds and offers the real create command (wave 2)', () => {
    const f = libraryFixture();
    render(
      <FilmSkeleton
        library={f.library}
        client={{} as StudioBrowserClient}
        controller={{
          reload: vi.fn(async () => undefined),
          commands: {
            run: vi.fn(async () => undefined),
            retry: vi.fn(async () => undefined),
            refuseIntent: vi.fn(),
            state: { kind: 'idle' },
            pending: false,
          },
        }}
      />,
    );
    expect(screen.getByText(/Cảnh chính · r1 · 2.000 s · Đang dùng được/u)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Tạo Phim từ các Cảnh đang dùng' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Sắp có — Đợt 2')).not.toBeInTheDocument();
  });
});
describe('M07 preflight copy and inspector levels', () => {
  const codes = [
    'not_configured',
    'directory_missing',
    'ffmpeg_missing',
    'ffprobe_missing',
    'not_regular_file',
    'not_windows_executable',
    'architecture_mismatch',
    'version_unrecognized',
    'pair_mismatch',
    'capability_missing',
    'tool_timeout',
    'tool_failed',
    'identity_changed',
    'render_encoder_missing',
    'render_not_supported',
    'render_geometry_unsupported',
    'render_fps_unsupported',
    'render_sample_rate_unsupported',
    'EDITOR_DRAFT_INCOMPLETE',
    'EDITOR_SOURCE_UNAVAILABLE',
    'render_timeline_empty',
    'EDITOR_FEATURE_UNSUPPORTED',
    'render_scope_unsupported',
    'export_destination_not_configured',
    'future_reason',
  ];
  it.each(codes)('explains %s with values, a working action and technical disclosure', (code) => {
    const blocker: RenderBlocker = {
      code,
      severity: code === 'export_destination_not_configured' ? 'warning' : 'error',
      actual: '24000/1001',
      required: '24, 25, 30, 50, 60',
      ids: ['marker'],
    };
    const fix = vi.fn(),
      copy = renderBlockerCopy(blocker);
    render(
      <I18nProvider locale="vi">
        <RenderPreflightPanel
          value={{ ...value, ready: blocker.severity === 'warning', blockers: [blocker] }}
          loading={false}
          failure={null}
          onFix={fix}
        />
      </I18nProvider>,
    );
    expect(screen.getByText(copy.cause)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: copy.action }));
    expect(fix).toHaveBeenCalledWith(copy.target, 'marker');
    expect(screen.getByText(/"code":/u, { selector: 'pre' })).toHaveTextContent(code);
    expect(screen.getByText('Chi tiết kỹ thuật')).toBeInTheDocument();
  });
  it('shows crossfade guidance and a read-only summary when no audio editor is supplied', () => {
    function Inspector() {
      const [tab, setTab] = useState<SceneInspectorTab>('properties');
      return (
        <I18nProvider locale="vi">
          <EditorUiScope>
            <SceneInspectorTabs
              tab={tab}
              onTab={setTab}
              document={
                {
                  clips: [],
                  ducking: [],
                  transitions: [],
                  tracks: [
                    {
                      id: 'track',
                      kind: 'audio',
                      order: 0,
                      audioRole: 'dialogue',
                      archived: false,
                      enabled: true,
                      muted: false,
                      gainDb: 0,
                    },
                  ],
                } as unknown as TimelineDocumentV1
              }
              preflight={{ value, loading: false, failure: null }}
              onFix={vi.fn()}
            >
              <p>Thuộc tính thật</p>
            </SceneInspectorTabs>
          </EditorUiScope>
        </I18nProvider>
      );
    }
    render(<Inspector />);
    expect(screen.getByText('Đang dùng được')).toBeInTheDocument();
    expect(screen.queryByText(/Sắp có/u)).not.toBeInTheDocument();
    for (const name of ['Chuyển cảnh', 'Âm thanh']) {
      fireEvent.click(screen.getByRole('tab', { name }));
      if (name === 'Chuyển cảnh')
        expect(screen.getByText(/Chỉnh crossfade âm thanh tại Âm thanh/u)).toBeInTheDocument();
      else expect(screen.getByText('Track âm thanh')).toBeInTheDocument();
      expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('tab', { name: 'Âm thanh' }));
    expect(screen.getByText(/Thoại/u)).toBeInTheDocument();
    expect(screen.getByLabelText('Đang có tiếng')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getAllByRole('tab').map((t) => t.getAttribute('aria-label'))).toEqual([
      'Thuộc tính',
      'Âm thanh',
      'Chuyển cảnh',
      'Bản dựng',
      'Kiểm tra',
    ]);
    fireEvent.click(screen.getByRole('tab', { name: 'Kiểm tra' }));
    expect(
      screen.getByText(/Timeline: 1080×1920 · 24\/1 fps · 48000 Hz · contain/u),
    ).toBeInTheDocument();
    expect(screen.getByText('Sắp có — Đợt 4')).toBeInTheDocument();
  });
});
