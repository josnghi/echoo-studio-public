# Offline portrait sources

Locally generated FFmpeg `testsrc2` patterns, not provider outputs or downloaded footage.
Files a/b/c are 216×384, 30 fps, H.264/yuv420p, 8/10/12 seconds, with hue offsets 0/70/140.
Each uses `libx264 -preset ultrafast -crf 30`, with no audio.

The JSON records the fixed `ffprobeProbeArguments` profile. Its filename is sanitized to the
relative fixture name. JPEGs were produced by `previewStripArguments` using frame indices from
`previewStripPlan` on the parsed verified probe: 16/20/24 tiles at 120 px high.

The E2E fake adapter verifies requested frame indices against those plans, then returns these
recorded strip bytes. Real video bytes are served through the managed-asset route to Chromium.
No installed FFmpeg, provider, network service, authentication material or user data is needed.
The separate gated integration tests exercise the actual executable pair and cache.

EDITOR-FIX: `frame-zero` and `frame-offset` are 60 synthetic solid-colour frames at 30 fps,
96×160. Frame n encodes low/high base-eight digits in red/green: 16 + 30×digit; blue is 160.
The second MP4 uses `-output_ts_offset 0.133333`; its real probe records origin 2043 ticks
in timebase 1/15360 (0.133008 s). JPEGs select 0,6,17,25,34,42,51,59 in one real FFmpeg pass.
The gated strip test decodes the generated JPEG and checks every code exactly; browser tests
check two filmstrip positions against a canvas sample of the actual video.

PLAYBACK-FIX: `playback-a/b/c` are generated locally with the installed FFmpeg pair by
`tests/helpers/generate-playback-fixtures.ts` (gated by `ECHOO_FFMPEG_DIR`). Each is 9 s,
216×384, 30 fps, H.264/yuv420p. A has AAC 48 kHz / 440 Hz, B has no audio stream, C has AAC
48 kHz / 880 Hz. The browser builds a 9 s cut from source ranges 1–4 s and checks decoded
WebAudio output. Probes and preview strips use the production argument builders. No provider,
credential or paid generation is involved.

RENDER-FIX: `render-output.mp4` is the local wave-1 compiler output for all 60 frames of
`frame-zero.mp4`: 1080×1920 contain, CFR 30/1, libx264 medium/CRF18/GOP60, yuv420p BT.709 limited,
MP4 faststart, silent AAC-LC stereo 48 kHz. `render-output.inspection.json` records the production
adapter's structural QC: 60 video frames and 96000 decoded audio samples after edit-list handling.
The offline render adapter checks that a request is this exact two-second muxed window before
returning these recorded bytes; it does not fabricate output for arbitrary durations or roles.
Generated locally on 2026-10-23 with the configured G1 paired binaries; no provider or user media.

D-219: `delivery-24/25.mp4` and sanitized probes are 2 s synthetic 216×384 H.264 sources with
440 Hz AAC/48 kHz. Generate with `ECHOO_FFMPEG_DIR` and `tests/helpers/generate-delivery-fixtures.ts`.
`m07-delivery-real-ffmpeg.test.ts` renders Shot24, Scene24 and Shot25 through the actual service,
compiler, supervisor and QC, proving 48/50 frames, 96000 samples, 2000/1920 samples per frame and
decoded A/V alignment ≤ 1 ms. It also proves cold preflight creates no scratch directory or rows.
`render-output-24.mp4` and its inspection are the recorded Shot24 result (1080×1920, 48 frames,
AAC stereo 48000 Hz, 96000 decoded samples); regenerate only with `ECHOO_WRITE_DELIVERY_RECORDING=1`.
The offline fake render adapter serves only these explicitly recorded windows.
The accompanying `delivery-24/25.jpg` strips use the production probe/preview-strip plan and
support offline UI acceptance; the new E2E goes footage → Shot → Scene → render → recorded open.
