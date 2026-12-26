import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  EditorAssemblyPin,
  TimelineDocumentV1,
  EditorOperation,
  EditorProbe,
} from '../../packages/contracts/src/studio-editor';
import {
  parseFfprobeDocument,
  MEDIA_PROBE_PROFILE_DIGEST,
} from '../../packages/domain/src/media-probe';
import { RenderG1 } from './render-g1';
import { filmRenderFixture } from './film-render';
import { emptyEditorDocument, multitrackEditorDocument } from './editor';
import { setupOperations } from './editor-commands';

/** Fully offline fixture data, real ffprobe timestamps, existing fixture import gate and all
 * normal editor commands. No provider, browser session, import service or alternate DB opener. */
export async function realFilmFixture(
  directory: string,
  fps: number,
  count = 2,
  footageFile?: string,
) {
  const f = await filmRenderFixture(),
    h = await RenderG1.create(directory);
  try {
    let sequence = 0;
    const create = (input: Record<string, unknown>) =>
      f.h.store.editorCreate(
        { ...f.h.base, ...input, commandId: `real_film_create_${++sequence}` } as never,
        'real_film_fixture',
      );
    const sources: Array<{
      segmentId: string;
      probe: EditorProbe;
      end: string;
      firstFrameEnd: string;
      frameCount: number;
      variant: number;
    }> = [];
    for (let variant = 0; variant < Math.min(3, count); variant++) {
      const name = `real-film-${fps}-${variant}`,
        file =
          footageFile ??
          (await h.ffmpeg(
            [
              '-f',
              'lavfi',
              '-i',
              `nullsrc=s=320x180:r=${fps}:d=1,format=gbrp,geq=r='16+30*mod(N,8)':g='16+30*floor(N/8)':b=${80 + 40 * variant},scale=out_color_matrix=bt709:out_range=tv,format=yuv420p`,
              '-f',
              'lavfi',
              '-i',
              `aevalsrc='0.035*sin(2*PI*${330 + 220 * variant}*t)+if(lt(t,0.02),0.08*sin(2*PI*2200*t),0)':s=48000:d=1`,
              '-c:v',
              'libx264',
              '-preset',
              'medium',
              '-crf',
              '18',
              '-g',
              String(2 * fps),
              '-pix_fmt',
              'yuv420p',
              '-colorspace',
              'bt709',
              '-color_primaries',
              'bt709',
              '-color_trc',
              'bt709',
              '-color_range',
              'tv',
              '-c:a',
              'aac',
              '-ar',
              '48000',
              '-ac',
              '2',
              '-shortest',
            ],
            `${name}.mp4`,
          ));
      const raw = await h.run('ffprobe', [
          '-v',
          'error',
          '-show_streams',
          '-show_format',
          '-show_frames',
          '-of',
          'json',
          `file:${file}`,
        ]),
        outcome = parseFfprobeDocument(JSON.parse(raw.stdout), {
          profileDigest: MEDIA_PROBE_PROFILE_DIGEST,
          toolDigest: 'b'.repeat(64),
        });
      if (outcome.status !== 'supported' || !outcome.probe)
        throw Error(`Real Film source probe: ${outcome.status}`);
      const probe: EditorProbe = {
          ...outcome.probe,
          evidence: 'trusted_fixture',
          streams: outcome.probe.streams.map((s) => ({
            ...s,
            durationEvidence: 'fixture_verified',
          })),
        },
        video = probe.streams.find((s) => s.kind === 'video')!,
        bytes = await readFile(file),
        sha256 = createHash('sha256').update(bytes).digest('hex');
      const sourceId = `real_film_source_${variant}`,
        segmentId = `real_film_segment_${variant}`;
      f.h.store.editorImportFixture(
        {
          ...f.h.base,
          commandId: sourceId,
          id: sourceId,
          kind: 'importFixture',
          workspaceId: 'workspace',
          contentId: f.h.content.id,
          importedAssetId: `real_film_asset_${variant}`,
          sha256,
          mediaKind: 'video',
          mimeType: 'video/mp4',
          sizeBytes: bytes.length,
          originalBasename: `${name}.mp4`,
          provenance: { origin: 'synthetic_fixture', fixtureId: name },
          probe,
        },
        'real_film_fixture',
      );
      await mkdir(path.join(f.h.dir, 'assets', 'fixtures'), { recursive: true });
      await writeFile(path.join(f.h.dir, 'assets', 'fixtures', sha256), bytes);
      create({
        kind: 'segment',
        id: segmentId,
        ownerId: 'owner',
        sourceId,
        sha256,
        probeProfileDigest: probe.profileDigest,
        inPTS: '0',
        outPTS: video.endPTS,
        timebase: video.timebase,
        streams: probe.streams.map((s) => s.index),
      });
      sources.push({
        segmentId,
        probe,
        end: video.endPTS!,
        firstFrameEnd: video.framePTS[1]!,
        frameCount: video.framePTS.length,
        variant,
      });
    }
    const pins: EditorAssemblyPin[] = [],
      documents: TimelineDocumentV1[] = [];
    for (let i = 0; i < count; i++) {
      const source = sources[i % sources.length]!,
        id = `real_film_${fps}_${i}`,
        document = emptyEditorDocument(),
        template = multitrackEditorDocument(1);
      document.output.fps = { num: fps, den: 1 };
      document.tracks = [template.tracks[0]!];
      document.clips = [
        {
          ...template.clips[0]!,
          segmentId: source.segmentId,
          sourceInPTS: '0',
          sourceOutPTS: source.end,
          durationFrames: String(source.frameCount),
          streams: source.probe.streams.map((s) => s.index),
          lanes: ['video', 'audio'],
        },
      ];
      const owner = f.h.store.editorRead({ kind: 'owner', id: 'film_render_scene_owner' })!;
      create({
        kind: 'assembly',
        id: `a_${id}`,
        ownerId: owner.id,
        expectedOwnerRevision: owner.revision,
        title: `Scene ${i + 1}`,
      });
      create({
        kind: 'timeline',
        id: `t_${id}`,
        assemblyId: `a_${id}`,
        expectedAssemblyRevision: 1,
        document: { ...emptyEditorDocument(), output: document.output },
      });
      f.edit(`t_${id}`, setupOperations(document));
      pins.push({
        assemblyId: `a_${id}`,
        assemblyRevision: 1,
        timelineId: `t_${id}`,
        timelineRevision: 2,
      });
      documents.push(document);
    }
    const owner = f.h.store.editorRead({ kind: 'owner', id: 'film_render_scene_owner' })!;
    f.h.root({
      kind: 'setActiveAssembly',
      ownerId: owner.id,
      expectedOwnerRevision: owner.revision,
      assemblyId: pins[0]!.assemblyId,
      expectedAssemblyRevision: 1,
    });
    const film = f.h.root({
      kind: 'createFilmFromScenes',
      workspaceId: 'workspace',
      contentId: f.h.content.id,
      title: `Real Film ${fps}`,
      output: documents[0]!.output,
    }).filmAssembly!;
    for (let start = 1; start < count; start += 16) {
      const operations: EditorOperation[] = pins.slice(start, start + 16).map((pin, index) => ({
        kind: 'insertSceneRef',
        refId: `real_ref_${start + index}`,
        pin,
        startFrame: String((start + index) * fps),
      }));
      f.edit(film.timelineId, operations);
    }
    return {
      ...f,
      harness: h,
      film,
      request: () => f.request(film),
      pins,
      documents,
      sources,
      close: async () => {
        await h.cleanup();
        f.h.close();
      },
    };
  } catch (error) {
    await h.cleanup();
    f.h.close();
    throw error;
  }
}
