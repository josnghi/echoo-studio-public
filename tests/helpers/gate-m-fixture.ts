import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { recoveryFixture } from './gate-p-recovery';
import { seedEditorTake } from './editor-commands';
import type {
  EditorProbe,
  TimelineDocumentV1,
  FilmDocumentV1,
} from '../../packages/contracts/src/studio-editor';

export const mixScratch = path.resolve(process.env.ECHOO_GATE_M_EVIDENCE ?? 'tmp/gate-m');
export async function gateMixFixture(directory: string, web: string) {
  const f = await recoveryFixture(directory, web, 30, 8, 16, { videoClipSeconds: 8 });
  try {
    const file = f.harness.file('recovery-video.mp4'),
      bytes = await readFile(file);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const assetId = seedEditorTake(f.h, 'gate_m');
    await mkdir(path.join(f.h.dir, 'assets', 'fixtures'), { recursive: true });
    await copyFile(file, path.join(f.h.dir, 'assets', 'fixtures', sha256));
    f.h.run(
      'UPDATE assets SET sha256=?,size_bytes=?,internal_relative_path=? WHERE id=?',
      sha256,
      bytes.length,
      `fixtures/${sha256}`,
      assetId,
    );
    const source = f.h.store.editorRead({
      kind: 'source',
      id: (
        f.h.store.editorRead({ kind: 'segment', id: 'recovery_video_segment' })!.data.snapshot as {
          source_id: string;
        }
      ).source_id,
    })!;
    const measured = (source.data.probes as EditorProbe[])[0]!;
    const probe: EditorProbe = {
      ...measured,
      evidence: 'trusted_fixture',
      streams: measured.streams.map((s) => ({ ...s, durationEvidence: 'fixture_verified' })),
    };
    f.h.store.editorCreate(
      {
        ...f.h.base,
        commandId: 'mix_source',
        id: 'mix_source',
        kind: 'generatedSource',
        workspaceId: 'workspace',
        ownerId: 'owner',
        assetId,
        sha256,
        probe,
      },
      'gate_m_fixture',
    );
    const video = probe.streams.find((s) => s.kind === 'video')!;
    f.h.store.editorCreate(
      {
        ...f.h.base,
        commandId: 'mix_segment',
        id: 'mix_segment',
        kind: 'segment',
        ownerId: 'owner',
        sourceId: 'mix_source',
        sha256,
        probeProfileDigest: probe.profileDigest,
        inPTS: '0',
        outPTS: video.endPTS!,
        timebase: video.timebase,
        streams: probe.streams.map((s) => s.index),
      },
      'gate_m_fixture',
    );
    const owner = f.h.store.editorRead({ kind: 'owner', id: 'owner' })!;
    const shot = f.h.root({
      kind: 'createShotAssemblyFromSegments',
      ownerId: 'owner',
      expectedOwnerRevision: owner.revision,
      title: 'Shot Gate M',
      output: f.documents[0]!.output,
      segments: [
        { segmentId: 'mix_segment', segmentRevision: 1 },
        { segmentId: 'mix_segment', segmentRevision: 1 },
      ],
    }).shotAssembly!;
    const shotDoc = () =>
      f.h.store.editorRead({ kind: 'timeline', id: shot.timelineId })!.data
        .document as TimelineDocumentV1;
    const audio = () =>
      shotDoc()
        .clips.filter((c) => c.lanes.includes('audio'))
        .sort((a, b) => Number(a.startFrame) - Number(b.startFrame));
    const transition = () => ({
      id: 'mix_shot_crossfade',
      kind: 'audio_crossfade' as const,
      fromClipId: audio()[0]!.id,
      toClipId: audio()[1]!.id,
      durationSamples: '4800',
      fromHandleSamples: '4800',
      toHandleSamples: '4800',
      curve: 'equal_power' as const,
    });
    const ticks = (seconds: number) => String((seconds * video.timebase.den) / video.timebase.num);
    const trimHandles = () => {
      const videos = shotDoc()
        .clips.filter((c) => c.lanes.includes('video'))
        .sort((a, b) => Number(a.startFrame) - Number(b.startFrame));
      for (const [i, c] of videos.entries()) {
        f.edit(shot.timelineId, [
          {
            kind: 'trim',
            clipId: c.id,
            edge: 'out',
            sourceInPTS: c.sourceInPTS,
            sourceOutPTS: ticks(i ? 6 : 3),
            rippleTrackIds: shotDoc().tracks.map((t) => t.id),
          },
        ]);
        const now = shotDoc().clips.find((v) => v.id === c.id)!;
        f.edit(shot.timelineId, [
          {
            kind: 'trim',
            clipId: c.id,
            edge: 'in',
            sourceInPTS: ticks(i ? 4 : 1),
            sourceOutPTS: now.sourceOutPTS,
            rippleTrackIds: shotDoc().tracks.map((t) => t.id),
          },
        ]);
      }
    };
    const sceneId = f.pins[0]!.timelineId;
    const sceneDoc = () =>
      f.h.store.editorRead({ kind: 'timeline', id: sceneId })!.data.document as TimelineDocumentV1;
    const pinShot = () => {
      f.edit(sceneId, [
        {
          kind: 'delete',
          clipIds: sceneDoc().clips.map((c) => c.id),
          linkedClipIds: sceneDoc().clips.map((c) => c.id),
        },
      ]);
      for (let i = 0; i < 2; i++)
        f.edit(sceneId, [
          {
            kind: 'insertAssemblyRevision',
            child: f.pinFor(shot.timelineId),
            destinationFrame: String(i * 120),
            targetTracks: shotDoc().tracks.map((t, j) => ({
              childTrackId: t.id,
              order: sceneDoc().tracks.length + j,
            })),
          },
        ]);
    };
    return {
      ...f,
      shot,
      shotDoc,
      audio,
      transition,
      trimHandles,
      pinShot,
      sceneId,
      sceneDoc,
      filmDoc: () =>
        f.h.store.editorRead({ kind: 'timeline', id: f.film.timelineId })!.data
          .document as FilmDocumentV1,
      saveEvidence: async () => {
        await mkdir(mixScratch, { recursive: true });
        const out = path.join(mixScratch, 'real-tool-commands.json');
        await writeFile(
          out,
          JSON.stringify(
            {
              commands: f.harness.commands.map((c) => ({
                ...c,
                args: c.args.map((a) =>
                  a.startsWith('file:') ? `file:${path.basename(a.slice(5))}` : a,
                ),
              })),
            },
            null,
            2,
          ),
        );
      },
    };
  } catch (error) {
    await f.close();
    throw error;
  }
}
