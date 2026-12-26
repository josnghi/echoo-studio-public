import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import { TakeTimeline } from './TakeTimeline';
import { CutTimeline } from './CutTimeline';
import { I18nProvider } from './i18n';
import type { EditorLibraryShotView } from '../../../packages/contracts/src/studio-editor';
import { multitrackEditorDocument } from '../../../tests/helpers/editor';
const label = 'Video nhập · Run7.mp4';
describe('WS-P10 imported timeline display', () => {
  it('TakeTimeline shows the imported filename and an I/O hint for unsupported preview strips', () => {
    render(
      <I18nProvider locale="vi">
        <TakeTimeline
          take={{ assetId: 'import', available: true, source: null, unavailableReason: null }}
          label={label}
          segments={[]}
          list={null}
          selection={null}
          selectedId={null}
          playhead={null}
          pins={[]}
          onOpen={() => true}
          onSelect={() => undefined}
          onRange={() => undefined}
          loading={false}
          color={0}
          strip={{
            status: 'unavailable',
            reason: 'unsupported_source',
            tileWidth: 0,
            tileHeight: 0,
            tiles: [],
          }}
        />
      </I18nProvider>,
    );
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByText('Không có hình xem trước — dùng I/O')).toBeInTheDocument();
    expect(screen.queryByText('Thử lại')).not.toBeInTheDocument();
    expect(screen.queryByText('Take 1')).not.toBeInTheDocument();
  });
  it('CutTimeline labels imports and reports the document extent, including a head gap', () => {
    const document = multitrackEditorDocument(1);
    Object.assign(document.clips[0]!, {
      segmentId: 'segment',
      startFrame: '12',
      durationFrames: '192',
    });
    document.output.fps = { num: 24, den: 1 };
    const shot: EditorLibraryShotView = {
      key: 'shot',
      shotId: 'shot',
      shotOrder: 1,
      isPrimary: true,
      archived: false,
      targetSeconds: 8,
      owner: null,
      choice: null,
      takes: [],
      assemblies: [],
      segments: [
        {
          segmentId: 'segment',
          revision: 1,
          archived: false,
          sourceId: 'source',
          assetId: 'import',
          probeProfileDigest: 'a'.repeat(64),
          sha256: 'a'.repeat(64),
          inPTS: '0',
          outPTS: '98304',
          timebase: { num: 1, den: 12288 },
          streams: [0],
          createdAt: '',
          updatedAt: '',
        },
      ],
    };
    render(
      <I18nProvider locale="vi">
        <CutTimeline
          document={document}
          shot={shot}
          history={{}}
          entries={[{ segmentId: 'segment', segmentRevision: 1 }]}
          onUpdate={() => undefined}
          selectedId={null}
          onSelect={() => true}
          savedId={null}
          onPreview={() => undefined}
          takeLabel={() => label}
          pending={false}
          client={{} as StudioBrowserClient}
        />
      </I18nProvider>,
    );
    expect(screen.getByText('r0 · 1 clip · 8.500 s')).toBeInTheDocument();
    expect(screen.getByText('1 · ' + label + ' · Đoạn 1')).toBeInTheDocument();
    expect(screen.queryByText(/Take 1 · Đoạn/)).not.toBeInTheDocument();
  });
});
