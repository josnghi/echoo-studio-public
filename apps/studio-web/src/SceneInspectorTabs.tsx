import type { ReactNode } from 'react';
import type {
  TimelineDocumentV1,
  RenderPreflight,
} from '../../../packages/loopback-transport/src/contracts/index';
import { RenderPreflightPanel, type RenderFix } from './RenderPreflightPanel';
import { InspectorTabs, AudioTrackSummary, type InspectorTab } from './EditorShell';
export type SceneInspectorTab = InspectorTab;
export function SceneInspectorTabs({
  tab,
  onTab,
  document,
  preflight,
  onFix,
  children,
  versions,
  diagnostics,
  audio,
  transitions,
}: {
  tab: SceneInspectorTab;
  onTab: (tab: SceneInspectorTab) => void;
  document: TimelineDocumentV1 | null;
  preflight: { value: RenderPreflight | null; loading: boolean; failure: string | null };
  onFix: RenderFix;
  children: ReactNode;
  versions?: ReactNode;
  diagnostics?: ReactNode;
  audio?: ReactNode;
  transitions?: ReactNode;
}) {
  return (
    <InspectorTabs tab={tab} onTab={onTab}>
      {tab === 'properties' ? (
        <>
          <small>Đang dùng được</small>
          {children}
        </>
      ) : tab === 'audio' ? (
        (audio ?? (document && <AudioTrackSummary document={document} />))
      ) : tab === 'versions' ? (
        versions
      ) : tab === 'diagnostics' ? (
        <>
          <RenderPreflightPanel {...preflight} onFix={onFix} />
          {diagnostics}
          <h4>Kiểm tra kỹ thuật</h4>
          <p>Sắp có — Đợt 4</p>
        </>
      ) : (
        <>
          <p>{document?.transitions.length ?? 0} chuyển cảnh trong bản dựng</p>
          <p>
            Chỉnh crossfade âm thanh tại Âm thanh
            {transitions ? ' hoặc ngay bên dưới.' : '.'}
          </p>
          {transitions}
        </>
      )}
    </InspectorTabs>
  );
}
