import type { FilmDocumentV1, TimelineDocumentV1 } from '../../contracts/src/studio-editor';

/** Structural edits retire references, never silently retarget a mix to another clip. */
export function cleanupAudioReferences(d: TimelineDocumentV1 | FilmDocumentV1): void {
  const clips = new Map(d.clips.filter((c) => !c.archived).map((c) => [c.id, c]));
  const tracks = new Map(d.tracks.filter((t) => !t.archived).map((t) => [t.id, t]));
  if ('transitions' in d)
    d.transitions = d.transitions.filter((tr) => {
      const a = clips.get(tr.fromClipId),
        b = clips.get(tr.toClipId);
      return (
        a &&
        b &&
        BigInt(a.startFrame) + BigInt(a.durationFrames) === BigInt(b.startFrame) &&
        (a.trackId === b.trackId ||
          (a.compositionGroupId !== null &&
            b.compositionGroupId !== null &&
            a.compositionGroupId !== b.compositionGroupId)) &&
        (tr.kind !== 'video' ||
          (BigInt(tr.durationFrames) <= BigInt(a.durationFrames) &&
            BigInt(tr.durationFrames) <= BigInt(b.durationFrames) &&
            BigInt(tr.durationFrames) / 2n <= BigInt(b.startFrame)))
      );
    });
  d.ducking = d.ducking.flatMap((route) => {
    const valid = (e: { kind: 'track' | 'clip'; id: string }) =>
      (e.kind === 'clip' ? clips : tracks).has(e.id);
    const dialogueSources = route.dialogueSources.filter(valid),
      destinations = route.destinations.filter(valid);
    const sceneDialogueRefIds =
      'refs' in d && 'sceneDialogueRefIds' in route
        ? route.sceneDialogueRefIds?.filter((id) => d.refs.some((r) => r.refId === id))
        : undefined;
    return destinations.length && (dialogueSources.length || sceneDialogueRefIds?.length)
      ? [
          {
            ...route,
            dialogueSources,
            destinations,
            ...(sceneDialogueRefIds !== undefined ? { sceneDialogueRefIds } : {}),
          },
        ]
      : [];
  });
}
