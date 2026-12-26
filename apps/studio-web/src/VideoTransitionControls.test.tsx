import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoTransitionControls, maxVideoTransitionFrames } from './VideoTransitionControls';
import { multitrackEditorDocument } from '../../../tests/helpers/editor';
function chainedDocument() {
  const d = multitrackEditorDocument(1),
    template = d.clips[0]!;
  d.clips = Array.from({ length: 4 }, (_, i) => ({
    ...structuredClone(template),
    id: 'v' + String(i),
    startFrame: String(i * 12),
    durationFrames: '12',
    sourceInPTS: '20',
    sourceOutPTS: '32',
  }));
  return d;
}
import { editorFixtureProbe } from '../../../tests/helpers/editor';
import { videoTransitionVerificationDigest } from '../../../packages/domain/src/local-render-compiler';
import type { EditorOperation } from '../../../packages/contracts/src/studio-editor';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
const client = {
  studioEditorRead: async (input: { kind: string }) =>
    input.kind === 'segment'
      ? {
          data: {
            snapshot: {
              source_id: 'source',
              timebase_num: 1,
              timebase_den: 30,
              probe_profile_digest: 'a'.repeat(64),
            },
          },
        }
      : { data: { probes: [editorFixtureProbe()] } },
} as unknown as StudioBrowserClient;
beforeEach(() => vi.stubGlobal('crypto', webcrypto));
describe('Gate T Shot and Scene transition authoring', () => {
  for (const scope of ['shot', 'scene'] as const)
    it(`${scope}: presets, directions, bounded handles, honest seek and removal`, async () => {
      const d = chainedDocument();
      d.transitions = [];
      const onEdit = vi.fn<(ops: EditorOperation[]) => void>(),
        onSeek = vi.fn();
      const view = render(
        <VideoTransitionControls
          document={d}
          client={client}
          disabled={false}
          onEdit={onEdit}
          onSeek={onSeek}
          scope={scope}
        />,
      );
      const id = (part: string) => `${scope}-video-transition-${part}-0`;
      await waitFor(() => expect(screen.getByTestId(id('apply'))).toBeEnabled());
      fireEvent.change(screen.getByTestId(id('preset')), { target: { value: 'wipe' } });
      fireEvent.change(screen.getByTestId(id('direction')), { target: { value: 'down' } });
      fireEvent.change(screen.getByTestId(id('duration')), { target: { value: '500' } });
      expect(screen.getByTestId(id('apply'))).toBeDisabled();
      fireEvent.click(
        screen.getAllByRole('button', { name: /Dùng thời lượng tối đa khả dụng/ })[0]!,
      );
      expect(screen.getByTestId(id('duration'))).toHaveValue(12);
      fireEvent.click(screen.getByTestId(id('apply')));
      await waitFor(() => expect(onEdit).toHaveBeenCalledOnce());
      const operation = onEdit.mock.calls[0]![0][0]!;
      if (operation.kind !== 'setTransition' || operation.transition.kind !== 'video')
        throw Error('expected video transition');
      const tr = operation.transition;
      expect(tr).toMatchObject({
        kind: 'video',
        presetId: 'wipe',
        parameters: { direction: 'down', softness: null },
        durationFrames: '12',
      });
      expect(tr.verificationDigest).toBe(videoTransitionVerificationDigest(tr));
      d.transitions = [tr];
      view.rerender(
        <VideoTransitionControls
          document={d}
          client={client}
          disabled={false}
          onEdit={onEdit}
          onSeek={onSeek}
          scope={scope}
        />,
      );
      fireEvent.click(screen.getByTestId(id('remove')));
      expect(onEdit).toHaveBeenLastCalledWith([{ kind: 'removeTransition', transitionId: tr.id }]);
      fireEvent.click(screen.getByTestId(id('seek')));
      expect(onSeek).toHaveBeenCalledWith(12 / 30);
      expect(screen.getByTestId(id('seek'))).toHaveTextContent('Xem điểm cắt');
      expect(screen.getByTestId(id('preview'))).toHaveTextContent(
        'Hiệu ứng chuyển cảnh hình chỉ được kết xuất đầy đủ trong bản Xuất MP4.',
      );
    });
  it('retains adjacent window capacity and refuses unknown source handles', async () => {
    const d = chainedDocument();
    expect(maxVideoTransitionFrames(d, d.clips[1]!, d.clips[2]!, { pre: 1n, post: 2n })).toBe(3n);
    const absent = { studioEditorRead: async () => null } as unknown as StudioBrowserClient;
    render(
      <VideoTransitionControls
        document={d}
        client={absent}
        disabled={false}
        onEdit={vi.fn()}
        onSeek={vi.fn()}
        scope="scene"
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId('scene-video-transition-apply-0')).toBeDisabled(),
    );
    expect(screen.getAllByText(/Cần thu ngắn điểm cắt/).length).toBe(3);
  });
});
