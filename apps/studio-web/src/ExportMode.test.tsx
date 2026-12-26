import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  EditorLibraryView,
  RenderJobView,
  RenderReadiness,
  RenderPreflight,
} from '../../../packages/loopback-transport/src/contracts/index';
import { ExportMode } from './ExportMode';
import { I18nProvider } from './i18n';
import { renderErrorText } from './render-status';
afterEach(() => vi.useRealTimers());
const library = {
  scenes: [
    {
      sceneOrder: 1,
      owner: null,
      assemblies: [],
      shots: [
        {
          shotOrder: 1,
          archived: false,
          owner: { ownerId: 'owner' },
          assemblies: [
            {
              assemblyId: 'assembly',
              title: 'Bản đã chọn',
              revision: 2,
              timelineId: 'timeline',
              timelineRevision: 4,
              archived: false,
              ordinal: 1,
              clips: [
                {
                  clipId: 'clip',
                  revision: 1,
                  trackId: 'track',
                  segmentId: 'segment',
                  segmentRevision: 1,
                  sourceInPTS: '0',
                  sourceOutPTS: '48',
                  startFrame: '0',
                  durationFrames: '48',
                },
              ],
            },
          ],
        },
      ],
    },
  ],
} as unknown as EditorLibraryView;
const job: RenderJobView = {
  id: 'render_1',
  projectId: 'project',
  ownerId: 'owner',
  specDigest: 'd'.repeat(64),
  ordinal: 1,
  state: 'rendering',
  revision: 2,
  cancelRequested: false,
  progressFrame: 30,
  frameCount: '60',
  timelineRevision: 4,
  outputRole: 'muxed',
  exportName: 'frozen.mp4',
  safeErrorCode: null,
  assetId: null,
  exports: [],
  createdAt: 'now',
  updatedAt: 'now',
};
function fixture() {
  let jobs: RenderJobView[] = [];
  const api = {
    preflight: vi.fn(async (): Promise<RenderPreflight> => ({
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
        fitPolicy: 'contain',
        durationFrames: '48',
      },
      destination: { configured: true, folder: 'D:\\output' },
      blockers: [],
    })),
    readiness: vi.fn(async () => ({ ready: true, reason: null })),
    prepare: vi.fn(async () => ({ specDigest: job.specDigest })),
    submit: vi.fn(async () => {
      jobs = [structuredClone(job)];
      return job;
    }),
    list: vi.fn(async (_input: unknown, _signal?: AbortSignal) => structuredClone(jobs)),
    get: vi.fn(),
    cancel: vi.fn(async () => {
      jobs = [{ ...job, state: 'cancelled' }];
      return jobs[0]!;
    }),
    retry: vi.fn(async () => job),
    exportRetry: vi.fn(async () => {
      jobs = [
        {
          ...job,
          state: 'completed',
          exports: [{ id: 'export_1', state: 'exported', safeErrorCode: null, revision: 3 }],
        },
      ];
      return jobs[0]!.exports[0]!;
    }),
    openFile: vi.fn(async () => ({ opened: true })),
    openFolder: vi.fn(async () => ({ opened: true })),
  };
  return {
    api,
    client: { render: api } as unknown as StudioBrowserClient,
    set: (next: RenderJobView[]) => {
      jobs = next;
    },
  };
}
function view(
  f: ReturnType<typeof fixture>,
  ready = true,
  reason: NonNullable<RenderReadiness['reason']> = 'not_configured',
) {
  if (!ready)
    f.api.preflight.mockImplementation(async () => ({
      ready: false,
      preset: null,
      timeline: null,
      destination: { configured: false, folder: null },
      blockers: [{ code: reason, severity: 'error' }],
    }));
  return render(
    <I18nProvider locale="vi">
      <ExportMode
        client={f.client}
        library={library}
        readiness={{ ready, reason: ready ? null : reason }}
      />
    </I18nProvider>,
  );
}
describe('M07 Xuất', () => {
  it('defaults loudness on and submits the explicit off setting', async () => {
    const f = fixture();
    view(f);
    const setting = screen.getByRole('checkbox', { name: 'Chuẩn hoá âm lượng (−14 LUFS)' });
    expect(setting).toBeChecked();
    fireEvent.click(setting);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Kết xuất' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Kết xuất' }));
    await waitFor(() =>
      expect(f.api.prepare).toHaveBeenCalledWith(
        expect.objectContaining({ normalizeLoudness: false }),
      ),
    );
  });
  it('aborts a hung history poll after 5 s and shows completion on the next poll', async () => {
    vi.useFakeTimers();
    const f = fixture();
    let resolveHung!: (rows: RenderJobView[]) => void;
    let hungSignal: AbortSignal | undefined;
    const completed: RenderJobView = {
      ...job,
      state: 'completed',
      exports: [{ id: 'export_done', state: 'exported', safeErrorCode: null, revision: 3 }],
    };
    f.api.list
      .mockResolvedValueOnce([job])
      .mockImplementationOnce((_input, signal) => {
        hungSignal = signal;
        return new Promise<RenderJobView[]>((resolve, reject) => {
          resolveHung = resolve;
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      })
      .mockResolvedValue([completed]);
    const ui = view(f);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('Đang kết xuất')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(f.api.list).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4999);
    });
    expect(f.api.list).toHaveBeenCalledTimes(2);
    expect(hungSignal?.aborted).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(hungSignal?.aborted).toBe(true);
    expect(screen.getByRole('alert')).toHaveTextContent('Echoo sẽ tự kiểm tra lại.');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(f.api.list).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Hoàn tất')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mở tệp' })).toBeInTheDocument();
    await act(async () => {
      resolveHung([job]);
    });
    expect(screen.getByText('Hoàn tất')).toBeInTheDocument();
    ui.unmount();
  });
  it('shows the written MP4 and SRT names and opens that export', async () => {
    const f = fixture();
    f.api.list.mockResolvedValue([
      {
        ...job,
        state: 'completed',
        exports: [
          {
            id: 'collision-export',
            state: 'exported',
            safeErrorCode: null,
            revision: 3,
            fileName: 'Film r6-conflict02.mp4',
            subtitleFileName: 'Film r6-conflict02.srt',
          },
        ],
      },
    ]);
    view(f);
    expect(await screen.findByText('Film r6-conflict02.mp4')).toBeVisible();
    expect(screen.getByText('Film r6-conflict02.srt')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /^Mở tệp$/u }));
    expect(f.api.openFile).toHaveBeenCalledWith({ id: 'collision-export' });
  });
  it('a historical copy not_configured error links to storage and retains its raw technical code', async () => {
    const f = fixture(),
      fix = vi.fn();
    f.set([
      {
        ...job,
        state: 'completed',
        exports: [
          {
            id: 'missing_destination',
            state: 'failed',
            safeErrorCode: 'not_configured',
            revision: 1,
          },
        ],
      },
    ]);
    render(
      <I18nProvider locale="vi">
        <ExportMode
          client={f.client}
          library={library}
          readiness={{ ready: true, reason: null }}
          onFix={fix}
        />
      </I18nProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở Lưu trữ dự án' }));
    expect(fix).toHaveBeenCalledWith('storage', undefined);
    expect(screen.queryByRole('button', { name: 'Mở Hệ thống → FFmpeg' })).not.toBeInTheDocument();
    expect(screen.getByText('not_configured', { selector: 'code' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Thử xuất lại' })).toBeInTheDocument();
  });
  it('a destination warning keeps export enabled and offers the real storage action', async () => {
    const f = fixture(),
      fix = vi.fn(),
      result = await f.api.preflight();
    f.api.preflight.mockResolvedValue({
      ...result,
      destination: { configured: false, folder: null },
      blockers: [{ code: 'export_destination_not_configured', severity: 'warning' }],
    });
    render(
      <I18nProvider locale="vi">
        <ExportMode
          client={f.client}
          library={library}
          readiness={{ ready: true, reason: null }}
          onFix={fix}
        />
      </I18nProvider>,
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Kết xuất' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    expect(screen.getByText(/Vẫn kết xuất được vào thư viện của Echoo/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mở Lưu trữ dự án' }));
    expect(fix).toHaveBeenCalledWith('storage', undefined);
  });
  it('automatically rechecks on return and an error disables a previously green export', async () => {
    const f = fixture();
    view(f);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Kết xuất' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    const result = await f.api.preflight();
    f.api.preflight.mockResolvedValue({
      ...result,
      ready: false,
      blockers: [
        {
          code: 'render_fps_unsupported',
          severity: 'error',
          actual: '24000/1001',
          required: '24, 25, 30, 50, 60',
        },
      ],
    });
    fireEvent(window, new Event('focus'));
    await screen.findByText(/Khung hình phân số/u);
    expect(screen.getByRole('button', { name: 'Kết xuất' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Kết xuất' }));
    expect(f.api.prepare).not.toHaveBeenCalled();
  });
  it('shows the latest destination status and opens only its recorded export', async () => {
    const f = fixture();
    f.set([
      {
        ...job,
        state: 'completed',
        exports: [
          { id: 'new_destination', state: 'pending', safeErrorCode: null, revision: 1 },
          { id: 'old_destination', state: 'exported', safeErrorCode: null, revision: 4 },
        ],
      },
    ]);
    view(f);
    await screen.findByText('Đang xuất tệp');
    expect(screen.queryByRole('button', { name: 'Mở tệp' })).not.toBeInTheDocument();
    f.set([
      {
        ...job,
        state: 'completed',
        exports: [
          { id: 'new_destination', state: 'exported', safeErrorCode: null, revision: 3 },
          { id: 'old_destination', state: 'exported', safeErrorCode: null, revision: 4 },
        ],
      },
    ]);
    await screen.findByText('Hoàn tất');
    fireEvent.click(screen.getByRole('button', { name: 'Mở tệp' }));
    await waitFor(() => expect(f.api.openFile).toHaveBeenCalledWith({ id: 'new_destination' }));
  });
  it('defaults to the active assembly of the current owner and submits its exact pin', async () => {
    const f = fixture(),
      updated = structuredClone(library),
      shot = updated.scenes[0]!.shots[0]!;
    shot.owner!.activeAssemblyId = 'active';
    shot.assemblies.push({
      ...shot.assemblies[0]!,
      assemblyId: 'active',
      title: 'Bản đang dùng',
      revision: 8,
      timelineRevision: 9,
    });
    render(
      <I18nProvider locale="vi">
        <ExportMode
          client={f.client}
          library={updated}
          preferredOwnerId="owner"
          readiness={{ ready: true, reason: null }}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole('combobox')).toHaveValue('active');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Kết xuất' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Kết xuất' }));
    await waitFor(() =>
      expect(f.api.prepare).toHaveBeenCalledWith(
        expect.objectContaining({
          pin: {
            assemblyId: 'active',
            assemblyRevision: 8,
            timelineId: 'timeline',
            timelineRevision: 9,
          },
        }),
      ),
    );
  });
  it('refuses a Film context with the reserved message and no submission', () => {
    const f = fixture();
    render(
      <I18nProvider locale="vi">
        <ExportMode
          client={f.client}
          library={{
            ...library,
            filmOwner: { ownerId: 'film', revision: 1, activeAssemblyId: null },
          }}
          preferredOwnerId="film"
          readiness={{ ready: true, reason: null }}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Xuất Phim' })).toBeInTheDocument();
    expect(f.api.prepare).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Kết xuất' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
  it.each([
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
  ] as const)('disables with named readiness %s', async (reason) => {
    const f = fixture();
    view(f, false, reason);
    expect(screen.getByRole('button', { name: 'Kết xuất' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await waitFor(() =>
      expect(screen.getByText(/"code":/u, { selector: 'pre' })).toHaveTextContent(reason),
    );
    expect(screen.getByRole('button', { name: 'Mở Hệ thống → FFmpeg' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Kết xuất' }));
    expect(f.api.submit).not.toHaveBeenCalled();
    expect(renderErrorText(reason)).not.toMatch(/^Không thể hoàn thành/u);
  });
  it('submits exact pin/preset/muxed, progresses then opens recorded identities', async () => {
    const f = fixture();
    view(f);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Kết xuất' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Kết xuất' }));
    await screen.findByText('Đang kết xuất');
    expect(f.api.prepare).toHaveBeenCalledWith({
      pin: {
        assemblyId: 'assembly',
        assemblyRevision: 2,
        timelineId: 'timeline',
        timelineRevision: 4,
      },
      presetId: 'auto',
      presetVersion: 1,
      outputRole: 'muxed',
      normalizeLoudness: true,
    });
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '30');
    f.set([
      {
        ...job,
        state: 'completed',
        exports: [{ id: 'export_record', state: 'exported', safeErrorCode: null, revision: 2 }],
      },
    ]);
    await screen.findByText('Hoàn tất');
    fireEvent.click(screen.getByRole('button', { name: 'Mở tệp' }));
    await waitFor(() => expect(f.api.openFile).toHaveBeenCalledWith({ id: 'export_record' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mở thư mục' }));
    await waitFor(() => expect(f.api.openFolder).toHaveBeenCalledWith({ id: 'export_record' }));
  });
  it('cancels by current revision and export retry never prepares/encodes', async () => {
    const f = fixture();
    f.set([job]);
    view(f);
    fireEvent.click(await screen.findByRole('button', { name: 'Hủy' }));
    await screen.findByText('Đã hủy');
    expect(f.api.cancel).toHaveBeenCalledWith({ id: 'render_1', expectedRevision: 2 });
    f.set([
      {
        ...job,
        state: 'completed',
        exports: [
          { id: 'export_1', state: 'failed', safeErrorCode: 'folder_unavailable', revision: 2 },
        ],
      },
    ]);
    fireEvent.click(await screen.findByRole('button', { name: 'Thử xuất lại' }));
    await screen.findByText('Hoàn tất');
    expect(f.api.exportRetry).toHaveBeenCalledWith({ id: 'export_1' });
    expect(f.api.prepare).not.toHaveBeenCalled();
    expect(f.api.submit).not.toHaveBeenCalled();
  });
  it('retains owner/revision/actions at laptop width', async () => {
    const f = fixture();
    f.set([
      {
        ...job,
        state: 'completed',
        exports: [{ id: 'e', state: 'exported', safeErrorCode: null, revision: 1 }],
      },
    ]);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    view(f);
    await screen.findByRole('button', { name: 'Mở thư mục' });
    expect(screen.getByRole('combobox')).toHaveValue('assembly');
    expect(screen.getByText(/Timeline r4/u)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Kết xuất' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
});
