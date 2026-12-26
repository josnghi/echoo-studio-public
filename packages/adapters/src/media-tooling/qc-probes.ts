import path from 'node:path';
import {
  FFMPEG_EXECUTABLE,
  MEDIA_TOOL_LIMITS,
  redactDiagnostic,
  type FfmpegToolchain,
  type MediaProcessRunner,
  type MediaToolingFiles,
} from '../media-tooling';
import { trustedMediaPath } from '../media-file-boundary';
import {
  QCError,
  QC_SIGNAL_DETECTOR_VERSION,
  qcTechnicalProbeConfigV1Schema,
  type QCProbePort,
  type QCProbeRequest,
  type QCProbeResult,
  type QCSignalFindingV1,
  qcSignalFindingV1Schema,
} from '../../../contracts/src/cinematic-qc';
import {
  matchesSerializedTick,
  parseCropdetectOutput,
  parseEbur128Output,
  qcSecondsToTicks,
  validateQCProbeSource,
} from '../../../domain/src/cinematic-qc';
import { editorSha256 } from '../../../domain/src/editor-canonical';
import { convertEditorTicks } from '../../../domain/src/editor';

/** Fixed graphs through the existing process boundary. Missing coverage telemetry fails closed. */
export class FfmpegQCProbeAdapter implements QCProbePort {
  public constructor(
    private readonly options: {
      toolchain: FfmpegToolchain;
      runner: MediaProcessRunner;
      files: MediaToolingFiles;
    },
  ) {}
  public async probe(input: QCProbeRequest): Promise<QCProbeResult> {
    if (!input.sourceProbe) throw new QCError('QC_SOURCE_PROBE_MISMATCH');
    const { video, audio } = validateQCProbeSource(input, input.sourceProbe);
    const config = qcTechnicalProbeConfigV1Schema.parse(input.config),
      range = input.clipRange;
    const source = await trustedMediaPath(input.absoluteMediaPath, [input.managedRoot]);
    const assertAsset = async () => {
      const stat = await this.options.files.stat(source);
      if (
        stat?.kind !== 'file' ||
        stat.size !== input.asset.sizeBytes ||
        (await this.options.files.sha256(source)) !== input.asset.sha256
      )
        throw new QCError('QC_ASSET_CHANGED');
    };
    await assertAsset();
    const cwd = await this.options.files.makeWorkDirectory();
    try {
      const run = async (filter: string, streamIndex: number, isVideo: boolean) => {
        const before = await this.options.toolchain.verify(input.directory);
        if (before.toolDigest !== input.expectedToolDigest)
          throw new QCError('MEDIA_TOOLING_CHANGED');
        const result = await this.options.runner({
          executable: path.win32.join(input.directory, FFMPEG_EXECUTABLE),
          args: [
            '-nostdin',
            '-hide_banner',
            '-nostats',
            '-copyts',
            '-protocol_whitelist',
            'file',
            '-i',
            'file:' + source,
            '-map',
            '0:' + String(streamIndex),
            ...(isVideo ? ['-an', '-vf'] : ['-vn', '-af']),
            filter,
            ...(isVideo ? ['-fps_mode', 'passthrough'] : []),
            '-sn',
            '-dn',
            '-progress',
            'pipe:1',
            '-f',
            'null',
            '-',
          ],
          cwd,
          timeoutMs: MEDIA_TOOL_LIMITS.probeTimeoutMs,
          maxOutputBytes: MEDIA_TOOL_LIMITS.probeOutputBytes,
          maxStderrBytes: MEDIA_TOOL_LIMITS.qcStderrBytes,
          ...(input.signal ? { signal: input.signal } : {}),
        });
        const after = await this.options.toolchain.verify(input.directory, false);
        if (after.toolDigest !== before.toolDigest) throw new QCError('MEDIA_TOOLING_CHANGED');
        if (result.kind !== 'exited' || result.exitCode !== 0) {
          redactDiagnostic(result.stderr.toString('utf8'), [source, input.directory, cwd]);
          throw new QCError(input.signal?.aborted ? 'QC_CANCELLED' : 'QC_PROBE_FAILED');
        }
        return { text: result.stderr.toString('utf8'), progress: result.stdout.toString('utf8') };
      };
      let videoText = '',
        audioText = '',
        videoProgress = '',
        audioProgress = '';
      if (video) {
        // EditorProbe PTS are relative to the first presented frame. Normalize BEFORE trim,
        // so a nonzero requested window never gets rebased to zero by the detector chain.
        const prefix =
          'settb=expr=' +
          String(video.timebase.num) +
          '/' +
          String(video.timebase.den) +
          ',setpts=PTS-STARTPTS,trim=start_pts=' +
          range.inPTS +
          ':end_pts=' +
          range.outPTS +
          ',';
        const result = await run(
          prefix +
            'blackdetect=d=' +
            String(config.blackdetect.minDurationSec) +
            ':pic_th=' +
            String(config.blackdetect.pictureBlackRatioTh) +
            ':pix_th=' +
            String(config.blackdetect.pixelBlackTh) +
            ',freezedetect=n=' +
            String(config.freezedetect.noiseToleranceDb) +
            'dB:d=' +
            String(config.freezedetect.minDurationSec) +
            ',cropdetect=limit=' +
            String(config.cropdetect.limit) +
            ':round=' +
            String(config.cropdetect.round) +
            ':reset_count=' +
            String(config.cropdetect.resetCount),
          video.index,
          true,
        );
        videoText = result.text;
        videoProgress = result.progress;
      }
      if (audio) {
        const a = convertEditorTicks(range.inPTS, range.timebase, audio.timebase),
          b = convertEditorTicks(range.outPTS, range.timebase, audio.timebase);
        const prefix =
          'asettb=expr=' +
          String(audio.timebase.num) +
          '/' +
          String(audio.timebase.den) +
          ',asetpts=PTS-STARTPTS,atrim=start_pts=' +
          a +
          ':end_pts=' +
          b +
          ',';
        const result = await run(
          prefix +
            'silencedetect=n=' +
            String(config.silencedetect.noiseFloorDb) +
            'dB:d=' +
            String(config.silencedetect.minDurationSec) +
            ',ebur128=peak=true:framelog=verbose,astats=metadata=0:reset=0:measure_perchannel=none:measure_overall=Number_of_samples',
          audio.index,
          false,
        );
        audioText = result.text;
        audioProgress = result.progress;
      }
      const crop = parseCropdetectOutput(
        videoText,
        input.expectedWidth,
        input.expectedHeight,
        range.timebase,
        range.outPTS,
      );
      const loudness = parseEbur128Output(audioText, config.ebur128, range.timebase, range.outPTS);
      const expectedFrames =
        video?.framePTS.filter(
          (p) => BigInt(p) >= BigInt(range.inPTS) && BigInt(p) < BigInt(range.outPTS),
        ) ?? [];
      const frameCount = [...videoProgress.matchAll(/^frame=(\d+)$/gmu)].at(-1)?.[1];
      const cropLines = videoText.split(/\r?\n/u).filter((line) => line.includes('crop='));
      const timesValid =
        cropLines.length > 0 &&
        cropLines.every((line) => {
          const pts = /\bpts:\s*(-?\d+)/u.exec(line)?.[1];
          const seconds = /\bt:\s*(-?\d+(?:\.\d+)?)/u.exec(line)?.[1];
          if (pts !== undefined && (pts.startsWith('-') || !video)) return false;
          if (pts === undefined && (seconds === undefined || seconds.startsWith('-'))) return false;
          const ticks =
            pts !== undefined && video
              ? BigInt(convertEditorTicks(pts, video.timebase, range.timebase))
              : qcSecondsToTicks(seconds ?? '', range.timebase);
          return ticks >= BigInt(range.inPTS) && ticks < BigInt(range.outPTS);
        });
      // Frame telemetry proves decoding independently of whether physical crop geometry exists.
      const videoDecoded =
        video?.indexRef === null &&
        expectedFrames.length > 0 &&
        timesValid &&
        frameCount !== undefined &&
        BigInt(frameCount) === BigInt(expectedFrames.length) &&
        /^progress=end$/mu.test(videoProgress);
      let expectedSamples: bigint | null = null;
      if (audio?.sampleRate) {
        const a = convertEditorTicks(range.inPTS, range.timebase, {
            num: 1,
            den: audio.sampleRate,
          }),
          b = convertEditorTicks(range.outPTS, range.timebase, { num: 1, den: audio.sampleRate });
        expectedSamples = BigInt(b) - BigInt(a);
      }
      const sampleCounts = [...audioText.matchAll(/Number of samples:\s*(\d+)(?:\.0+)?\s*$/gmu)];
      const sampleCount = sampleCounts.at(-1)?.[1];
      const audioInspected =
        loudness.summary.integratedLufs !== null &&
        loudness.summary.loudnessRangeLu !== null &&
        loudness.summary.truePeakDbtp !== null &&
        expectedSamples !== null &&
        expectedSamples > 0n &&
        sampleCount !== undefined &&
        BigInt(sampleCount) === expectedSamples &&
        /^progress=end$/mu.test(audioProgress);
      const rebuild = (f: Omit<QCSignalFindingV1, 'findingId'>): QCSignalFindingV1 => {
        const body = {
          kind: f.kind,
          detector: f.detector,
          inPTS: f.inPTS,
          outPTS: f.outPTS,
          timebase: f.timebase,
          severity: f.severity,
          metrics: f.metrics,
        };
        return qcSignalFindingV1Schema.parse({ findingId: 'qcf_' + editorSha256(body), ...body });
      };
      const localFindings: QCSignalFindingV1[] = [];
      let eventsInWindow = true;
      const number = '(-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)';
      const addEvent = (
        kind: QCSignalFindingV1['kind'],
        detector: QCSignalFindingV1['detector'],
        rawStart: string,
        rawEnd: string | null,
      ) => {
        if (rawStart.startsWith('-') || rawEnd?.startsWith('-')) {
          eventsInWindow = false;
          return;
        }
        const start = matchesSerializedTick(rawStart, BigInt(range.inPTS), range.timebase)
          ? BigInt(range.inPTS)
          : qcSecondsToTicks(rawStart, range.timebase);
        let end =
          rawEnd === null
            ? BigInt(range.outPTS)
            : matchesSerializedTick(rawEnd, BigInt(range.outPTS), range.timebase)
              ? BigInt(range.outPTS)
              : qcSecondsToTicks(rawEnd, range.timebase, true);
        const lastFrame = expectedFrames.at(-1);
        // Normalize a rounded final-frame start before outward integer rounding can add
        // an entire coarse tick. This alone never proves that the final frame was decoded.
        if (
          kind === 'black_segment' &&
          rawEnd !== null &&
          lastFrame !== undefined &&
          matchesSerializedTick(rawEnd, BigInt(lastFrame), range.timebase)
        )
          end = BigInt(lastFrame);
        // blackdetect flushes at the final frame START. Extend only with exact decode proof.
        if (
          kind === 'black_segment' &&
          videoDecoded &&
          rawEnd !== null &&
          lastFrame !== undefined &&
          (matchesSerializedTick(rawEnd, BigInt(lastFrame), range.timebase) ||
            (end >= BigInt(lastFrame) && end <= BigInt(range.outPTS)))
        )
          end = BigInt(range.outPTS);
        if (
          start < BigInt(range.inPTS) ||
          start >= BigInt(range.outPTS) ||
          end > BigInt(range.outPTS) ||
          end < start
        ) {
          eventsInWindow = false;
          return;
        }
        if (end > start)
          localFindings.push(
            rebuild({
              kind,
              detector,
              inPTS: String(start),
              outPTS: String(end),
              timebase: range.timebase,
              severity: 'WARN',
              metrics: rawEnd === null ? { closedAtVerifiedEnd: true } : {},
            }),
          );
      };
      for (const m of videoText.matchAll(
        new RegExp(
          'black_start:' + number + '\\s+black_end:' + number + '\\s+black_duration:' + number,
          'gu',
        ),
      ))
        addEvent('black_segment', 'blackdetect', m[1] ?? '', m[2] ?? '');
      for (const [text, detector, prefix, kind, decoded] of [
        [
          videoText,
          'freezedetect',
          '(?:lavfi\\.)?freezedetect\\.freeze_',
          'freeze_segment',
          videoDecoded,
        ],
        [audioText, 'silencedetect', 'silence_', 'silence_segment', audioInspected],
      ] as const) {
        let start: string | null = null;
        for (const m of text.matchAll(
          new RegExp(prefix + '(start|end)\\s*[:=]\\s*' + number, 'gu'),
        )) {
          if (m[1] === 'start') start = m[2] ?? '';
          else if (start !== null) {
            addEvent(kind, detector, start, m[2] ?? '');
            start = null;
          }
        }
        if (start !== null && decoded) addEvent(kind, detector, start, null);
      }
      const fullWindowBlack = localFindings.some(
        (f) =>
          f.kind === 'black_segment' &&
          BigInt(f.inPTS) <= BigInt(range.inPTS) &&
          BigInt(f.outPTS) >= BigInt(range.outPTS),
      );
      const geometryUnavailable = crop.cropBox === null && crop.degenerate && fullWindowBlack;
      const videoInspected = videoDecoded && (crop.cropBox !== null || geometryUnavailable);
      const inspected = (!video || videoInspected) && (!audio || audioInspected) && eventsInWindow;
      const findings = [
        ...localFindings.map((f) => {
          return rebuild({
            ...f,
            metrics:
              geometryUnavailable && f.kind === 'black_segment'
                ? { ...f.metrics, cropGeometryUnavailable: true }
                : f.metrics,
          });
        }),
        ...crop.findings,
        ...loudness.findings,
      ];
      const clipped = findings.flatMap((f) => {
        const a = BigInt(f.inPTS) > BigInt(range.inPTS) ? f.inPTS : range.inPTS,
          b = BigInt(f.outPTS) < BigInt(range.outPTS) ? f.outPTS : range.outPTS;
        return BigInt(b) > BigInt(a) ? [rebuild({ ...f, inPTS: a, outPTS: b })] : [];
      });
      await assertAsset();
      return {
        findings: clipped,
        ebur128: audio ? loudness.summary : null,
        cropBox: video ? crop.cropBox : null,
        inspected: inspected ? [range] : [],
        evidence: [
          {
            evidenceId: 'qce_src_' + range.sourceId,
            assetId: input.asset.assetId,
            sha256: input.asset.sha256,
            sizeBytes: input.asset.sizeBytes,
            sourceRange: range,
            coverage: inspected ? 'full_motion' : 'range',
            detectorName: 'ffmpeg_signal_v1',
            detectorVersion: QC_SIGNAL_DETECTOR_VERSION,
          },
        ],
        isSimulatedFixture: false,
      };
    } finally {
      await this.options.files.removeWorkDirectory(cwd);
    }
  }
}
