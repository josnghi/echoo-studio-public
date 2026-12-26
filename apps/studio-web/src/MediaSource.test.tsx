import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  BrowserApplicationError,
  type StudioBrowserClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  MediaSourceInfoView,
  MediaToolingView,
  SystemSettingsView,
} from '../../../packages/loopback-transport/src/contracts/index';
import { I18nProvider } from './i18n';
import { MediaSourceInfoAction, MediaToolingCard, formatMicroseconds } from './MediaSource';

const settings: SystemSettingsView = {
  providerLibraryReconEnabled: false,
  maxConcurrentJobs: 1,
  maxInFlightCredits: 100000,
  liveLaunchStaggerMs: 500,
  defaultMediaOutputParent: null,
  ffmpegBinDirectory: null,
  revision: 3,
  presence: { required: false, sessionTtlSeconds: 900, revision: 1 },
};
const notConfigured: MediaToolingView = {
  contractVersion: 1,
  state: 'not_configured',
  reason: 'not_configured',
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
};
const ready: MediaToolingView = {
  ...notConfigured,
  state: 'ready',
  reason: null,
  checkedAt: '2026-10-17T00:00:00.000Z',
  ffmpegVersion: '2026-10-15-git',
  ffprobeVersion: '2026-10-15-git',
  ffmpegShortHash: '50dfc366945c',
  ffprobeShortHash: '21c751468892',
  architecture: 'x64',
  licence: 'gpl_v3',
  encoderCount: 243,
  filterCount: 583,
};
const stream = {
  codec: 'h264',
  timebase: { num: 1, den: 15360 },
  fps: { num: 30, den: 1 },
  width: 320,
  height: 240,
  sampleRate: null,
  channels: null,
};
const supported: MediaSourceInfoView = {
  contractVersion: 1,
  assetId: 'asset_take',
  mimeType: 'video/mp4',
  tooling: ready,
  probe: {
    status: 'supported',
    reason: null,
    profileDigest: 'a'.repeat(64),
    resultDigest: 'b'.repeat(64),
    toolDigest: 'c'.repeat(64),
    containerDurationMicroseconds: '2000000',
    streams: [
      {
        index: 0,
        kind: 'video',
        ...stream,
        originPTS: '0',
        endPTS: '30720',
        frameCount: 60,
        keyframeCount: 4,
        durationMicroseconds: '2000000',
      },
    ],
  },
};

function renderVi(node: React.ReactNode) {
  return render(<I18nProvider locale="vi">{node}</I18nProvider>);
}

describe('M07 2a FFmpeg settings card', () => {
  for (const mode of ['metadata', 'full_hash_fallback'] as const)
    it('shows the full-verification fallback only when needed: ' + mode, async () => {
      const client = {
        mediaToolingStatus: vi.fn(async () => ({ ...ready, identityVerification: mode })),
      } as unknown as StudioBrowserClient;
      renderVi(
        <MediaToolingCard
          client={client}
          icon={null}
          settings={settings}
          loading={false}
          onSettings={() => undefined}
        />,
      );
      await screen.findByText('Sẵn sàng');
      const fallback = screen.queryByText(/Xác minh đầy đủ trước và sau mỗi lượt chạy/);
      if (mode === 'full_hash_fallback') expect(fallback).toBeInTheDocument();
      else expect(fallback).not.toBeInTheDocument();
    });
  it('saves the directory with the settings revision and shows "Sẵn sàng" with versions and short hashes after Kiểm tra', async () => {
    const onSettings = vi.fn();
    const client = {
      mediaToolingStatus: vi.fn(async () => notConfigured),
      mediaToolingCheck: vi.fn(async () => ready),
      systemSettingsSetMediaTooling: vi.fn(
        async (input: { ffmpegBinDirectory: string | null }) => ({
          ...settings,
          ffmpegBinDirectory: input.ffmpegBinDirectory,
          revision: 4,
        }),
      ),
    } as unknown as StudioBrowserClient;
    renderVi(
      <MediaToolingCard
        client={client}
        icon={null}
        settings={settings}
        loading={false}
        onSettings={onSettings}
      />,
    );
    expect(await screen.findByText('Chưa cấu hình FFmpeg')).toBeInTheDocument();
    expect(
      screen.getByText('Bản build do anh tự cài; Echoo không phân phối ffmpeg.'),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Thư mục FFmpeg'), {
      target: { value: '  D:\\Application\\ffmpeg\\bin  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thư mục FFmpeg' }));
    await waitFor(() =>
      expect(client.systemSettingsSetMediaTooling).toHaveBeenCalledWith({
        ffmpegBinDirectory: 'D:\\Application\\ffmpeg\\bin',
        expectedRevision: 3,
      }),
    );
    expect(onSettings).toHaveBeenCalledWith(expect.objectContaining({ revision: 4 }));
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra' }));
    expect(await screen.findByText('Sẵn sàng')).toBeInTheDocument();
    expect(
      screen.getByText('Phiên bản: ffmpeg 2026-10-15-git · ffprobe 2026-10-15-git · x64'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Mã băm: ffmpeg 50dfc366945c… · ffprobe 21c751468892…'),
    ).toBeInTheDocument();
  });

  it('names a refused path and an unsupported build in Vietnamese', async () => {
    const client = {
      mediaToolingStatus: vi.fn(async () => ({
        ...notConfigured,
        state: 'unsupported_build' as const,
        reason: 'version_unrecognized' as const,
      })),
      mediaToolingCheck: vi.fn(async () => notConfigured),
      systemSettingsSetMediaTooling: vi.fn(async () => {
        throw new BrowserApplicationError('path_unc_refused', false, 'refused');
      }),
    } as unknown as StudioBrowserClient;
    renderVi(
      <MediaToolingCard
        client={client}
        icon={null}
        settings={settings}
        loading={false}
        onSettings={vi.fn()}
      />,
    );
    expect(await screen.findByText('Bản FFmpeg không được hỗ trợ')).toBeInTheDocument();
    expect(screen.getByText('Không nhận ra phiên bản ffmpeg/ffprobe.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Thư mục FFmpeg'), {
      target: { value: '\\\\nas\\ffmpeg' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thư mục FFmpeg' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Không hỗ trợ đường dẫn mạng UNC.');
  });
});

describe('M07 2a "Thông tin nguồn"', () => {
  const clientWith = (info: MediaSourceInfoView) =>
    ({
      mediaSourceInfo: vi.fn(async () => info),
      studioManagedAssetUrl: (id: string) => `/__echoo/ui/assets/${id}`,
    }) as unknown as StudioBrowserClient;

  // M07 2b-i (Product Owner direction): plain player wording replaces the persistent
  // "Tua gần đúng" label; the panel is a roomy floating panel with its own close control.
  it('shows verified bounds as time and frames, and a range-URL player in plain wording', async () => {
    const client = clientWith(supported);
    const { container } = renderVi(<MediaSourceInfoAction client={client} assetId="asset_take" />);
    fireEvent.click(screen.getByRole('button', { name: 'Thông tin nguồn' }));
    expect(
      await screen.findByText('Hỗ trợ — giới hạn đã xác minh bằng ffprobe'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Luồng #0 · video h264 · 320×240 · 30/1 fps · timebase 1/15360'),
    ).toBeInTheDocument();
    expect(screen.getByText('Gốc PTS 0 · [0, 30720) tick · 2.000000 s')).toBeInTheDocument();
    expect(screen.getByText('60 khung hình · 4 khung hình khóa')).toBeInTheDocument();
    expect(screen.queryByText('Tua gần đúng')).toBeNull();
    expect(screen.getByText('Xem trước video')).toBeInTheDocument();
    expect(container.querySelector('video')?.getAttribute('src')).toBe(
      '/__echoo/ui/assets/asset_take',
    );
    expect(client.mediaSourceInfo).toHaveBeenCalledWith('asset_take');
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(container.querySelector('video')).toBeNull();
  });

  it('shows the unsupported reason and no bounds', async () => {
    const client = clientWith({
      ...supported,
      probe: {
        ...supported.probe!,
        status: 'unsupported',
        reason: 'vfr',
        containerDurationMicroseconds: null,
        streams: [
          {
            index: 0,
            kind: 'video',
            ...stream,
            fps: null,
            originPTS: null,
            endPTS: null,
            frameCount: null,
            keyframeCount: null,
            durationMicroseconds: null,
          },
        ],
      },
    });
    renderVi(<MediaSourceInfoAction client={client} assetId="asset_take" />);
    fireEvent.click(screen.getByRole('button', { name: 'Thông tin nguồn' }));
    expect(
      await screen.findByText('Không hỗ trợ: tốc độ khung hình thay đổi (VFR)'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Gốc PTS/u)).toBeNull();
    expect(screen.queryByText(/khung hình khóa/u)).toBeNull();
  });

  it('is honest when FFmpeg is not configured: no fake bounds', async () => {
    const client = clientWith({ ...supported, tooling: notConfigured, probe: null });
    renderVi(<MediaSourceInfoAction client={client} assetId="asset_take" />);
    fireEvent.click(screen.getByRole('button', { name: 'Thông tin nguồn' }));
    expect(await screen.findByText(/Chưa cấu hình FFmpeg/u)).toBeInTheDocument();
    expect(screen.queryByText(/Gốc PTS/u)).toBeNull();
    expect(screen.queryByText(/Hỗ trợ —/u)).toBeNull();
  });

  it('renders nothing without the browser-principal route', () => {
    const { container } = renderVi(
      <MediaSourceInfoAction client={{} as StudioBrowserClient} assetId="asset_take" />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('formats microseconds exactly', () => {
    expect(formatMicroseconds('2000000')).toBe('2.000000 s');
    expect(formatMicroseconds('66667')).toBe('0.066667 s');
  });
});
