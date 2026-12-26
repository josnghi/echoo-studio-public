import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioMixControls, AudioMixer, AudioDucking } from './AudioMixControls';
import { AudioLanes, AudioTrackSummary } from './EditorShell';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  EditorOperation,
  TimelineDocumentV1,
} from '../../../packages/loopback-transport/src/contracts/index';
import { sceneNativeAudioEligible } from './editor-guidance';

const mix = {
  gainDb: 0,
  muted: false,
  audioRole: 'source' as const,
  fades: { in: null, out: null },
  opacityFades: { in: null, out: null },
};
const track = {
  ...mix,
  id: 'track',
  revision: 1,
  archived: false,
  kind: 'audio' as const,
  order: 0,
  enabled: true,
  locked: false,
  compositionGroupId: null,
};
const clip = {
  ...mix,
  id: 'clip',
  revision: 1,
  archived: false,
  trackId: 'track',
  segmentId: 'segment',
  segmentRevision: 1,
  sourceInPTS: '0',
  sourceOutPTS: '48000',
  startFrame: '0',
  durationFrames: '30',
  streams: [0],
  lanes: ['audio' as const],
  linkedGroupId: 'linked',
  splitFromClipId: null,
  compositionGroupId: null,
  enabled: true,
  locked: false,
  speed: { num: 1, den: 1 },
  fit: {
    mode: 'contain' as const,
    crop: { x: 0, y: 0, width: 1, height: 1 },
    background: '#000000',
  },
  origin: null,
};
const doc: TimelineDocumentV1 = {
  schemaVersion: 1,
  output: {
    presetId: 'p',
    presetVersion: 1,
    width: 320,
    height: 180,
    fps: { num: 30, den: 1 },
    sampleRate: 48000,
    quantization: 'first_frame_at_or_after',
  },
  tracks: [track],
  clips: [clip],
  linkedGroups: [],
  transitions: [],
  compositionGroups: [],
  ducking: [],
  markers: [],
};
afterEach(cleanup);
describe('Gate M canonical audio controls', () => {
  it('Shot clip controls preserve mute and opacity, dispatch frames and canonical sfx', () => {
    const onEdit = vi.fn<(operations: EditorOperation[]) => void>();
    render(
      <AudioMixControls
        item={clip}
        target={{ kind: 'clip', id: 'linked_audio' }}
        length="30"
        disabled={false}
        onEdit={onEdit}
      />,
    );
    fireEvent.change(screen.getByLabelText('Gain (dB)'), { target: { value: '-6' } });
    fireEvent.change(screen.getByLabelText('Fade vào (khung)'), { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText('Đường cong vào'), { target: { value: 'equal_power' } });
    fireEvent.change(screen.getByLabelText('Vai trò âm thanh'), { target: { value: 'sfx' } });
    fireEvent.click(screen.getByText('Lưu âm thanh'));
    expect(onEdit).toHaveBeenCalledWith([
      {
        kind: 'setMix',
        target: { kind: 'clip', id: 'linked_audio' },
        mix: {
          gainDb: -6,
          muted: false,
          opacityFades: mix.opacityFades,
          fades: { in: { length: '6', unit: 'frames', curve: 'equal_power' }, out: null },
        },
      },
      { kind: 'setAudioRole', target: { kind: 'clip', id: 'linked_audio' }, audioRole: 'sfx' },
    ]);
    fireEvent.change(screen.getByLabelText('Fade ra (khung)'), { target: { value: '29' } });
    expect(screen.getByText('Lưu âm thanh')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Fade ra (khung)'), { target: { value: '24' } });
    expect(screen.getByText('Lưu âm thanh')).toBeEnabled();
  });
  it('Shot audio summary and timeline mute buttons are interactive and respect locks', () => {
    const onMute = vi.fn();
    const view = render(<AudioTrackSummary document={doc} onMute={onMute} />);
    expect(screen.queryByLabelText('Gain (dB)')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tắt tiếng track' }));
    expect(onMute).toHaveBeenCalledWith(track);
    view.rerender(
      <AudioLanes
        document={{ ...doc, tracks: [{ ...track, locked: true }] }}
        timeX={0}
        mapTime={(n) => n * 10}
        onMute={onMute}
      />,
    );
    expect(screen.getByRole('button', { name: 'Tắt tiếng track' })).toBeDisabled();
  });
  it('Scene inherited clips have only track controls; local clips have a separate editor and delete', () => {
    const onEdit = vi.fn<(operations: EditorOperation[]) => void>();
    const view = render(
      <AudioMixer
        document={{ ...doc, clips: [{ ...clip, compositionGroupId: 'shot' }] }}
        disabled={false}
        onEdit={onEdit}
        client={{} as StudioBrowserClient}
      />,
    );
    expect(screen.getAllByLabelText('Gain (dB)')).toHaveLength(1);
    expect(screen.getByText(/Kế thừa Shot đã ghim/)).toBeInTheDocument();
    expect(screen.queryByText('Xóa clip')).toBeNull();
    view.rerender(
      <AudioMixer
        document={doc}
        disabled={false}
        onEdit={onEdit}
        client={{} as StudioBrowserClient}
      />,
    );
    expect(screen.getAllByLabelText('Gain (dB)')).toHaveLength(2);
    fireEvent.click(screen.getByText('Xóa clip'));
    expect(onEdit).toHaveBeenCalledWith([
      { kind: 'delete', clipIds: ['clip'], linkedClipIds: ['clip'] },
    ]);
  });
  it('Film ducking can select pinned Scene dialogue without Film dialogue', () => {
    const onEdit = vi.fn<(operations: EditorOperation[]) => void>();
    render(
      <AudioDucking
        document={{ ...doc, tracks: [{ ...track, audioRole: 'music' }] }}
        sceneOptions={[{ id: 'pinned', label: 'Cảnh 1 · thoại đã ghim' }]}
        onEdit={onEdit}
        disabled={false}
      />,
    );
    fireEvent.click(screen.getByText('Thêm ducking'));
    expect(screen.getByText('Lưu ducking')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Track 1 · Nhạc nền'));
    fireEvent.click(screen.getByLabelText('Cảnh 1 · thoại đã ghim'));
    expect(screen.getByText('Lưu ducking')).toBeEnabled();
    fireEvent.click(screen.getByText('Lưu ducking'));
    expect(onEdit.mock.calls[0]![0][0]).toMatchObject({
      kind: 'setDucking',
      route: {
        dialogueSources: [],
        sceneDialogueRefIds: ['pinned'],
        destinations: [{ kind: 'track', id: 'track' }],
      },
    });
  });
  it('selects a whole dialogue track or its clips without counting an endpoint twice', () => {
    const onEdit = vi.fn<(operations: EditorOperation[]) => void>();
    const d = {
      ...doc,
      tracks: [
        { ...track, audioRole: 'dialogue' as const },
        { ...track, id: 'music', order: 1, audioRole: 'music' as const },
      ],
      clips: [{ ...clip, audioRole: 'dialogue' as const }],
    };
    render(<AudioDucking document={d} onEdit={onEdit} disabled={false} />);
    fireEvent.click(screen.getByText('Thêm ducking'));
    fireEvent.click(screen.getByLabelText('Track 1 · Thoại'));
    fireEvent.click(screen.getByLabelText('Clip 1 · Thoại'));
    expect(screen.getByLabelText('Track 1 · Thoại')).not.toBeChecked();
    expect(screen.getByLabelText('Clip 1 · Thoại')).toBeChecked();
    fireEvent.click(screen.getByLabelText('Track 1 · Thoại'));
    expect(screen.getByLabelText('Clip 1 · Thoại')).not.toBeChecked();
    expect(screen.getByLabelText('Track 1 · Thoại')).toBeChecked();
    fireEvent.click(screen.getByLabelText('Clip 1 · Thoại'));
    fireEvent.click(screen.getByLabelText('Track 1 · Nhạc nền'));
    fireEvent.click(screen.getByText('Lưu ducking'));
    expect(onEdit.mock.calls[0]![0][0]).toMatchObject({
      kind: 'setDucking',
      route: { dialogueSources: [{ kind: 'clip', id: clip.id }] },
    });
  });
  it('requires an existing overlapping ducking route to choose one scope before saving', () => {
    const d = {
      ...doc,
      tracks: [
        { ...track, audioRole: 'dialogue' as const },
        { ...track, id: 'music', order: 1, audioRole: 'music' as const },
      ],
      clips: [{ ...clip, audioRole: 'dialogue' as const }],
      ducking: [
        {
          id: 'existing',
          enabled: true,
          dialogueSources: [
            { kind: 'track' as const, id: track.id },
            { kind: 'clip' as const, id: clip.id },
          ],
          destinations: [{ kind: 'track' as const, id: 'music' }],
          profile: {
            id: 'p',
            version: 1,
            thresholdDb: -30,
            ratio: 4,
            attackMs: 20,
            releaseMs: 250,
            rangeDb: 12,
          },
        },
      ],
    };
    render(<AudioDucking document={d} onEdit={vi.fn()} disabled={false} />);
    expect(screen.getByRole('alert')).toHaveTextContent('chọn trùng track và clip');
    expect(screen.getByText('Lưu ducking')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Clip 1 · Thoại'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Lưu ducking')).toBeEnabled();
  });
  it('default linked Shot audio stays native; edits switch it to the single Web Audio pipeline', () => {
    const d = { ...doc, clips: [clip, { ...clip, id: 'video', lanes: ['video' as const] }] };
    expect(sceneNativeAudioEligible(d)).toBe(true);
    expect(
      sceneNativeAudioEligible({
        ...d,
        clips: [clip, { ...d.clips[1]!, segmentId: 'different_source' }],
      }),
    ).toBe(false);
    expect(sceneNativeAudioEligible({ ...d, clips: [{ ...clip, gainDb: -6 }, d.clips[1]!] })).toBe(
      false,
    );
    expect(sceneNativeAudioEligible({ ...d, clips: [{ ...clip, muted: true }, d.clips[1]!] })).toBe(
      false,
    );
  });
});
