import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  EditorLibraryView,
  EditorAssemblyPin,
  RenderJobView,
  RenderPreflight,
} from '../../../packages/loopback-transport/src/contracts/index';
import { ExportMode } from './ExportMode';
import { I18nProvider } from './i18n';
const pinA: EditorAssemblyPin = {
  assemblyId: 'film_a',
  assemblyRevision: 1,
  timelineId: 'film_t_a',
  timelineRevision: 2,
};
const pinB: EditorAssemblyPin = {
  assemblyId: 'film_b',
  assemblyRevision: 1,
  timelineId: 'film_t_b',
  timelineRevision: 3,
};
const library = {
  scenes: [],
  filmOwner: { ownerId: 'film_owner', revision: 1, activeAssemblyId: 'film_a' },
  filmAssemblies: [
    {
      assemblyId: 'film_a',
      revision: 1,
      title: 'Film A',
      timelineId: 'film_t_a',
      timelineRevision: 2,
      archived: false,
      ordinal: 1,
      clips: [],
      legacyFlat: false,
    },
    {
      assemblyId: 'film_b',
      revision: 1,
      title: 'Film B',
      timelineId: 'film_t_b',
      timelineRevision: 5,
      archived: false,
      ordinal: 2,
      clips: [],
      legacyFlat: false,
    },
  ],
} as unknown as EditorLibraryView;
const job: RenderJobView = {
  id: 'render_film',
  ownerId: 'film_owner',
  projectId: 'project',
  specDigest: 'd'.repeat(64),
  ordinal: 1,
  state: 'queued',
  revision: 7,
  cancelRequested: false,
  progressFrame: 0,
  frameCount: '180',
  assemblyId: 'film_b',
  timelineId: 'film_t_b',
  timelineRevision: 3,
  outputRole: 'muxed',
  exportName: 'Film.mp4',
  safeErrorCode: null,
  assetId: null,
  exports: [],
  createdAt: 'now',
  updatedAt: 'now',
  partProgress: { completedParts: 0, totalParts: 2, completedFrames: 0, totalFrames: 120 },
};
function fixture() {
  let jobs: RenderJobView[] = [];
  const green: RenderPreflight = {
    ready: true,
    preset: {
      id: 'delivery_vertical_9x16',
      width: 1080,
      height: 1920,
      fps: { num: 30, den: 1 },
      sampleRate: 48000,
    },
    timeline: {
      width: 1080,
      height: 1920,
      fps: { num: 30, den: 1 },
      sampleRate: 48000,
      durationFrames: '60',
      fitPolicy: 'contain',
    },
    destination: { configured: true, folder: 'D:/output' },
    blockers: [],
  };
  const api = {
    preflight: vi.fn(async () => green),
    prepare: vi.fn(async () => ({ specDigest: job.specDigest })),
    submit: vi.fn(async () => {
      jobs = [structuredClone(job)];
      return job;
    }),
    list: vi.fn(async () => structuredClone(jobs)),
    cancel: vi.fn(async () => {
      jobs = [{ ...job, state: 'cancelled' }];
      return jobs[0]!;
    }),
    retry: vi.fn(async () => {
      jobs = [{ ...job, revision: 9 }];
      return jobs[0]!;
    }),
    exportRetry: vi.fn(),
    openFile: vi.fn(async () => ({ opened: true })),
    openFolder: vi.fn(async () => ({ opened: true })),
  };
  return {
    api,
    green,
    client: {
      render: api,
      studioManagedAssetUrl: (id: string) => '/managed/' + id,
    } as unknown as StudioBrowserClient,
    set: (v: RenderJobView[]) => {
      jobs = v;
    },
  };
}
function ui(
  f: ReturnType<typeof fixture>,
  lib = library,
  pin: EditorAssemblyPin | null = pinB,
  onFix = vi.fn(),
) {
  return (
    <I18nProvider locale="vi">
      <ExportMode
        client={f.client}
        library={lib}
        preferredOwnerId="film_owner"
        preferredFilmPin={pin}
        filmScope
        readiness={{ ready: true, reason: null }}
        onFix={onFix}
      />
    </I18nProvider>
  );
}
async function ready() {
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Kết xuất' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    ),
  );
}
describe('M07 Film Xuất selected versions and exact mux audition', () => {
  it('preserves the selected immutable Film pin across library head/active changes and submits that same pin', async () => {
    const f = fixture(),
      v = render(ui(f));
    await ready();
    expect(screen.getByRole('combobox')).toHaveValue('film_b');
    expect(f.api.preflight).toHaveBeenLastCalledWith({ pin: pinB });
    const next = structuredClone(library);
    next.filmAssemblies![1]!.timelineRevision = 6;
    v.rerender(ui(f, next));
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Kết xuất' }));
    await waitFor(() =>
      expect(f.api.prepare).toHaveBeenCalledWith({
        pin: pinB,
        presetId: 'auto',
        presetVersion: 1,
        outputRole: 'muxed',
        normalizeLoudness: true,
      }),
    );
    expect(f.api.submit).toHaveBeenCalledWith({ specDigest: job.specDigest });
    expect(f.api.list).toHaveBeenCalledWith({ ownerId: 'film_owner' }, expect.any(AbortSignal));
  });
  it('an explicit version selection changes the pin; choosing latest is explicit too', async () => {
    const f = fixture();
    render(ui(f));
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Chọn bản mới nhất' }));
    await waitFor(() =>
      expect(f.api.preflight).toHaveBeenLastCalledWith({ pin: { ...pinB, timelineRevision: 5 } }),
    );
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'film_a' } });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Kết xuất' }));
    await waitFor(() =>
      expect(f.api.prepare).toHaveBeenCalledWith(expect.objectContaining({ pin: pinA })),
    );
  });
  it('uses the backend limit in the exact refusal copy while leaving the Dựng action available', async () => {
    const f = fixture(),
      fix = vi.fn();
    f.api.preflight.mockResolvedValue({
      ...f.green,
      ready: false,
      blockers: [
        { code: 'render_film_too_large', severity: 'error', actual: '301', required: '300' },
      ],
    });
    render(ui(f, library, pinB, fix));
    await screen.findAllByText(
      'Phim này lưu và dựng được, nhưng chưa kết xuất được ở quy mô này (tối đa 300 Cảnh)',
    );
    expect(screen.getByRole('button', { name: 'Kết xuất' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Kết xuất' }));
    expect(f.api.prepare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Mở Dựng Phim' }));
    expect(fix).toHaveBeenCalledWith('scene', undefined);
  });
  it('shows part then mux progress and uses current revisions for cancel/retry', async () => {
    const f = fixture();
    f.set([
      {
        ...job,
        partProgress: { completedParts: 1, totalParts: 2, completedFrames: 60, totalFrames: 120 },
        progressFrame: 60,
      },
    ]);
    render(ui(f));
    await screen.findByText('Đang dựng phần 2/2');
    f.set([
      {
        ...job,
        state: 'rendering',
        partProgress: { completedParts: 2, totalParts: 2, completedFrames: 120, totalFrames: 120 },
        progressFrame: 140,
      },
    ]);
    await screen.findByText('Ghép và trộn tiếng');
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    await screen.findByText('Đã hủy');
    expect(f.api.cancel).toHaveBeenCalledWith({ id: job.id, expectedRevision: 7 });
    fireEvent.click(screen.getByRole('button', { name: 'Thử kết xuất lại' }));
    await waitFor(() =>
      expect(f.api.retry).toHaveBeenCalledWith({ id: job.id, expectedRevision: 7 }),
    );
  });
  it('opens recorded export identities and auditions the derived mux URL, with cross-version history marked old', async () => {
    const f = fixture();
    f.set([
      {
        ...job,
        state: 'completed',
        assemblyId: 'film_a',
        timelineId: 'film_t_a',
        assetId: 'derived_mux',
        exports: [{ id: 'recorded_export', state: 'exported', revision: 2, safeErrorCode: null }],
      },
    ]);
    render(ui(f));
    await screen.findByText('Hoàn tất');
    expect(screen.getByText('· Bản cũ')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Xem bản kết xuất' }));
    const video = screen.getByLabelText('Bản kết xuất hoàn chỉnh');
    expect(video).toHaveAttribute('src', '/managed/derived_mux');
    expect(video).toHaveAttribute('controls');
    fireEvent.click(screen.getByRole('button', { name: 'Mở tệp' }));
    await waitFor(() => expect(f.api.openFile).toHaveBeenCalledWith({ id: 'recorded_export' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mở thư mục' }));
    await waitFor(() => expect(f.api.openFolder).toHaveBeenCalledWith({ id: 'recorded_export' }));
  });
  it('legacy flat Film remains blocked by structured preflight', async () => {
    const f = fixture();
    f.api.preflight.mockResolvedValue({
      ...f.green,
      ready: false,
      blockers: [{ code: 'render_scope_unsupported', severity: 'error' }],
    });
    const old = structuredClone(library);
    old.filmAssemblies![1]!.legacyFlat = true;
    render(ui(f, old));
    await screen.findAllByText('Bản Phim dạng cũ chỉ xem. Tạo Phim mới để kết xuất.');
    expect(screen.getByRole('button', { name: 'Kết xuất' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(f.api.prepare).not.toHaveBeenCalled();
  });
});
