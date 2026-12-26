import { useRef, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  EditorCommandResult,
  EditorLibraryView,
  TimelineDocumentV1,
} from '../../../packages/loopback-transport/src/contracts/index';
import { newEditorId, shotCutOutput } from './editor-model';
import { Button } from './ui';
import { AiCutSuggestions } from './AiCutSuggestions';
import { PreviewTile } from './PreviewTile';

export function AiDraftCut({
  client,
  library,
  aspect,
  reload,
  onOpenShot,
}: {
  client: StudioBrowserClient;
  library: EditorLibraryView;
  aspect: string | undefined;
  reload: () => Promise<unknown>;
  onOpenShot: (sceneOrder: number, key: string) => void;
}) {
  const [busy, setBusy] = useState(false),
    lock = useRef(false);
  const [result, setResult] = useState<EditorCommandResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (undo: boolean) => {
    if (lock.current || !client.studioEditorRootCommand) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      if (undo && result) {
        await client.studioEditorRootCommand({
          schemaVersion: 1,
          actorKind: 'person',
          commandId: newEditorId('draft_undo'),
          kind: 'undoAiDraft',
          draftCommandId: result.commandId,
        });
        setResult(null);
      } else {
        const completed = library.scenes.flatMap((s) =>
          s.shots.flatMap((shot) =>
            shot.assemblies.filter(
              (a) => a.assemblyId === shot.owner?.activeAssemblyId && !a.archived,
            ),
          ),
        )[0];
        const record = completed?.timelineId
          ? await client.studioEditorRead?.({ kind: 'timeline', id: completed.timelineId })
          : null;
        const output =
          (record?.data.document as TimelineDocumentV1 | undefined)?.output ??
          shotCutOutput(aspect, null);
        setResult(
          await client.studioEditorRootCommand({
            schemaVersion: 1,
            actorKind: 'person',
            commandId: newEditorId('draft_cut'),
            kind: 'createAiDraft',
            contentId: library.contentId,
            output,
          }),
        );
      }
      await reload();
    } catch (e) {
      setError((e as { code?: string }).code ?? 'Không dựng được bản nháp');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="ai-draft-cut">
      <Button disabled={busy} onClick={() => void run(false)}>
        {busy ? 'Đang dựng nháp…' : 'Dựng nháp'}
      </Button>
      {error && <p role="alert">{error}</p>}
      {result?.draftCut && (
        <details open>
          <summary>{result.draftCut.title} · Bản nháp để kiểm tra</summary>
          {result.filmAssembly && (
            <Button disabled={busy} onClick={() => void run(true)}>
              Undo toàn bộ bản nháp
            </Button>
          )}
          <ul>
            {result.draftCut.shots.map((shot) => (
              <li key={`${String(shot.sceneOrder)}:${shot.key}`}>
                <Button onClick={() => onOpenShot(shot.sceneOrder, shot.key)}>
                  Cảnh {shot.sceneOrder} · Shot{' '}
                  {library.scenes
                    .find((s) => s.sceneOrder === shot.sceneOrder)
                    ?.shots.find((s) => s.key === shot.key)?.shotOrder ?? 1}{' '}
                  — Chọn footage
                </Button>
                {shot.assetId &&
                  (() => {
                    const takes =
                      library.scenes
                        .find((s) => s.sceneOrder === shot.sceneOrder)
                        ?.shots.find((s) => s.key === shot.key)?.takes ?? [];
                    const index = takes.findIndex((t) => t.assetId === shot.assetId);
                    const video = takes[index]?.source?.probes.find((p) => p.video)?.video;
                    const imported = library.importedSources?.find(
                      (source) => source.importedAssetId === shot.assetId,
                    );
                    const duration = imported
                      ? imported.durationMs / 1000
                      : video
                        ? (Number(video.endPTS) * video.timebase.num) / video.timebase.den
                        : undefined;
                    const label = imported
                      ? `Video nhập · ${imported.originalBasename}`
                      : index >= 0
                        ? `Take ${String(index + 1)}`
                        : 'Không tìm thấy footage';
                    return (
                      <>
                        <PreviewTile client={client} assetId={shot.assetId} />
                        <span>
                          {' '}
                          · {label}
                          {duration === undefined ? '' : ` · ${duration.toFixed(2)} s`}
                        </span>
                      </>
                    );
                  })()}
                {shot.inSeconds !== null && shot.outSeconds !== null && (
                  <span>
                    {' '}
                    · {shot.inSeconds.toFixed(2)}–{shot.outSeconds.toFixed(2)} s
                  </span>
                )}
                <p>{shot.reasons.join('; ')}</p>
                <AiCutSuggestions
                  client={client}
                  library={library}
                  shots={[{ sceneOrder: shot.sceneOrder, key: shot.key }]}
                  filmAssemblyId={result.filmAssembly?.assemblyId ?? null}
                  reload={reload}
                />
              </li>
            ))}
          </ul>
        </details>
      )}
      <AiCutSuggestions
        client={client}
        library={library}
        shots={library.scenes.flatMap((s) =>
          s.shots
            .filter((sh) => !sh.archived)
            .map((sh) => ({ sceneOrder: s.sceneOrder, key: sh.key })),
        )}
        filmAssemblyId={result?.filmAssembly?.assemblyId ?? null}
        reload={reload}
        showResults={!result?.draftCut}
        label="Nhờ AI chọn điểm cắt tất cả Shot"
      />
    </div>
  );
}
