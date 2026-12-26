import { MonitorToolbar } from './MonitorToolbar';
import type { ReactNode } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  EditorAssemblyPin,
  PreviewAudioPlan,
} from '../../../packages/loopback-transport/src/contracts/index';
import { PreviewAudioEngine } from './preview-audio-graph';

export type SequenceAudio = { contentId: string; pin: EditorAssemblyPin; nativeEligible: boolean };

export type SequenceControls = {
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seek: (seconds: number) => void;
  step: (delta: number, seconds: boolean) => void;
  retry?: (index: number) => void;
};
type Item = { assetId: string | null; start: number; end: number; fps?: number; label?: string };
/** Preview seconds never supply durable edit boundaries. Only this controller drives its videos. */
export function SequencePreview({
  client,
  items,
  onProgress,
  onSourceTime,
  onControls,
  volume: suppliedVolume,
  startAt = 0,
  toolbarExtras,
  onPlaybackChange,
  onSeek,
  onPlay,
  onMediaError,
  autoPlay = true,
  audio,
  onAudioStatus,
}: {
  audio?: SequenceAudio | undefined;
  onAudioStatus?: ((status: 'idle' | 'active' | 'error') => void) | undefined;
  autoPlay?: boolean;
  onMediaError?: (index: number) => void;
  onPlaybackChange?: (playing: boolean) => void;
  onSeek?: () => void;
  onPlay?: () => void;
  toolbarExtras?: ReactNode;
  client: StudioBrowserClient;
  items: Item[];
  onProgress?: (seconds: number) => void;
  onSourceTime?: (assetId: string, seconds: number) => void;
  onControls?: (controls: SequenceControls | null) => void;
  volume?: number;
  onVolume?: (volume: number) => void;
  startAt?: number;
}) {
  const [index, setIndex] = useState(0),
    [elapsed, setElapsed] = useState(startAt);
  const [state, setState] = useState<'paused' | 'playing' | 'waiting' | 'finished'>('waiting');
  const [error, setError] = useState(false);
  const [audioError, setAudioError] = useState(false);
  const multitrack = !!audio && !audio.nativeEligible;
  const engine = useRef<PreviewAudioEngine | null>(null);
  // One gesture-started read belongs to this loaded immutable plan, not to every seek ticket.
  const planRead = useRef<Promise<PreviewAudioPlan> | null>(null);
  const audioEpoch = useRef(0),
    audioPending = useRef(false);
  const audioStatus = useRef(onAudioStatus);
  audioStatus.current = onAudioStatus;
  const failed = useRef(new Set<number>());
  const slateClock = useRef({ at: 0, elapsed: 0 });
  const isSlate = (at: number) => !items[at]?.assetId || failed.current.has(at);
  const figure = useRef<HTMLElement>(null);
  const videos = useRef<Array<HTMLVideoElement | null>>([null, null]);
  const committedIndex = useRef<number | null>(null);
  const committedSlate = useRef(true);
  const pendingStart = useRef<{ epoch: number } | null>(null);
  const cutPresentation = useRef<{
    epoch: number;
    video: HTMLVideoElement;
    minimumMediaTime: number;
    maximumMediaTime: number;
    callback?: number;
  } | null>(null);
  const current = useRef({
    index: 0,
    slot: 0,
    elapsed: startAt,
    intent: autoPlay,
    moving: true,
    epoch: 0,
    finished: false,
  });
  const lastDisplay = useRef(-Infinity);
  const lastAudioDisplay = useRef(-Infinity);
  const clock = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopClock = () => {
    if (clock.current !== null) clearInterval(clock.current);
    clock.current = null;
  };
  const startClock = () => {
    if (clock.current === null && current.current.intent)
      clock.current = setInterval(() => actions.current.tick(), 4);
  };
  const cleanupSeek = useRef<(() => void) | null>(null);
  const latest = useRef({ onProgress, onSourceTime, onControls });
  latest.current = { onProgress, onSourceTime, onControls };
  const volume = suppliedVolume ?? 1;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const total = items.reduce((sum, item) => sum + item.end - item.start, 0);
  const silenceVideos = () => {
    for (const video of videos.current) if (video) video.muted = true;
  };
  const stopAudio = () => {
    audioEpoch.current++;
    audioPending.current = false;
    engine.current?.pause();
  };
  const failAudio = () => {
    stopAudio();
    current.current.intent = false;
    stopClock();
    for (const video of videos.current) video?.pause();
    silenceVideos();
    const failedEngine = engine.current;
    engine.current = null;
    planRead.current = null;
    void failedEngine?.close().catch(() => undefined);
    setAudioError(true);
    setState('paused');
    audioStatus.current?.('error');
  };
  const startAudio = async (seconds: number) => {
    const epoch = ++audioEpoch.current;
    audioPending.current = true;
    silenceVideos();
    for (const video of videos.current) video?.pause();
    setAudioError(false);
    setState('waiting');
    try {
      if (!engine.current) {
        if (!audio || !client.fetchPreviewAudioPlan || !client.fetchPreviewAudioChunk)
          throw new Error('PREVIEW_AUDIO_UNAVAILABLE');
        const fetchChunk = client.fetchPreviewAudioChunk.bind(client);
        // The first gesture owns plan verification, extraction, decoding and context creation.
        if (!planRead.current) {
          const work = client.fetchPreviewAudioPlan(audio.contentId, {
            pin: audio.pin,
            presetId: 'auto',
            presetVersion: 1,
            outputRole: 'audio_bed',
          });
          planRead.current = work;
          void work.catch(() => {
            if (planRead.current === work) planRead.current = null;
          });
        }
        const plan = await planRead.current;
        await PreviewAudioEngine.afterPendingClose();
        if (epoch !== audioEpoch.current) return;
        engine.current = new PreviewAudioEngine(
          { fetchPreviewAudioChunk: (input) => fetchChunk(input) },
          plan,
          failAudio,
        );
      }
      const owned = engine.current;
      owned.volume(volumeRef.current);
      await owned.play(seconds);
      if (epoch !== audioEpoch.current || engine.current !== owned) return;
      audioPending.current = false;
      audioStatus.current?.('active');
      startClock();
      attemptPlay();
    } catch {
      if (epoch === audioEpoch.current) failAudio();
    }
  };
  const prefix = (at: number) =>
    items.slice(0, at).reduce((sum, item) => sum + item.end - item.start, 0);
  const publish = (seconds: number) => {
    current.current.elapsed = seconds;
    setElapsed(seconds);
    latest.current.onProgress?.(seconds);
  };
  // Video readiness does not own the transport clock while multitrack audio is running.
  // Explicit seeks pause/invalidate audio before go(), so their requested targets stay immediate.
  const readinessTime = (target: number) => {
    const active = engine.current;
    return multitrack && current.current.intent && !audioPending.current && active?.isPlaying()
      ? Math.min(total, active.position())
      : target;
  };
  const attemptPlay = () => {
    const c = current.current,
      element = videos.current[c.slot],
      epoch = c.epoch,
      transportEpoch = audioEpoch.current;
    if (isSlate(c.index)) {
      setState(c.intent ? 'playing' : 'paused');
      return;
    }
    if (!element || c.moving || !c.intent) return;
    if (multitrack && (audioPending.current || !engine.current?.isPlaying())) return;
    // A preloaded element can be ready before React removes the previous slate.
    // Track the committed slate too: retry can leave a failure slate at the same index.
    if (committedIndex.current !== c.index || committedSlate.current) {
      pendingStart.current = { epoch };
      return;
    }
    const refused = () => {
      if (current.current.epoch !== epoch) return;
      if (multitrack) {
        if (transportEpoch !== audioEpoch.current || !current.current.intent) return;
        failAudio();
        return;
      }
      current.current.intent = false;
      stopClock();
      setState('paused');
    };
    const cut = cutPresentation.current;
    if (cut?.epoch === epoch && cut.callback === undefined) {
      if (element.requestVideoFrameCallback) {
        const observe = () => {
          cut.callback = element.requestVideoFrameCallback((_now, metadata) => {
            if (cutPresentation.current !== cut || current.current.epoch !== cut.epoch) return;
            // A queued pre-seek frame must not release the cut's resync guard.
            if (
              metadata.mediaTime + 0.000001 < cut.minimumMediaTime ||
              metadata.mediaTime >= cut.maximumMediaTime - 0.000001
            )
              observe();
            else cutPresentation.current = null;
          });
        };
        observe();
      } else cutPresentation.current = null;
    }
    try {
      void element.play()?.catch(refused);
    } catch {
      refused();
    }
  };
  const prepare = (element: HTMLVideoElement, clip: Item) => {
    if (!clip.assetId) return;
    const url = client.studioManagedAssetUrl?.(clip.assetId) ?? '';
    if (element.getAttribute('src') !== url) element.src = url;
  };
  const preload = () => {
    const c = current.current,
      item = items[c.index],
      next = items[c.index + 1];
    const spare = videos.current[1 - c.slot];
    if (!spare || !next?.assetId || next.assetId === item?.assetId) return;
    spare.muted = true;
    prepare(spare, next);
    const target = next.start + (multitrack && next.fps ? 1 / (next.fps * 1000) : 0);
    if (spare.readyState >= 1 && Math.abs(spare.currentTime - target) > 0.000001)
      spare.currentTime = target;
  };
  const go = (at: number, sourceTime: number, crossing = false) => {
    const c = current.current,
      item = items[at];
    if (!item) return;
    cleanupSeek.current?.();
    const previousCut = cutPresentation.current;
    if (previousCut?.callback !== undefined)
      previousCut.video.cancelVideoFrameCallback?.(previousCut.callback);
    cutPresentation.current = null;
    const old = videos.current[c.slot],
      previous = items[c.index];
    const seamless =
      multitrack &&
      crossing &&
      !!item.assetId &&
      !!previous &&
      previous.assetId === item.assetId &&
      Math.abs(previous.end - item.start) < 0.000001 &&
      !!old &&
      !old.paused &&
      !old.seeking &&
      Math.abs(old.currentTime - sourceTime) <= Math.max(0.025, 1 / (item.fps ?? 30));
    c.moving = true;
    if (!seamless) old?.pause();
    if (items[c.index]?.assetId !== item.assetId) c.slot = 1 - c.slot;
    c.index = at;
    c.finished = false;
    c.epoch++;
    pendingStart.current = null;
    const epoch = c.epoch,
      element = videos.current[c.slot];
    // Chromium rounds currentTime to microseconds. Seek just inside the requested frame,
    // so a rational boundary such as 1/24 cannot round into the preceding decoded frame.
    // The authored/Film clock continues to use the exact requested boundary.
    const decodedTime = sourceTime + (item.fps ? 1 / (item.fps * 1000) : 0);
    if (!element) return;
    if (crossing && !seamless && !isSlate(at)) {
      const firstFrame = item.fps ? Math.floor(decodedTime * item.fps) / item.fps : sourceTime;
      cutPresentation.current = {
        epoch,
        video: element,
        minimumMediaTime: firstFrame,
        maximumMediaTime: firstFrame + 1 / (item.fps ?? 30),
      };
    }
    if (old && old !== element) old.muted = true;
    element.volume = volumeRef.current;
    setIndex(at);
    setError(failed.current.has(at));
    if (isSlate(at)) {
      for (const video of videos.current)
        if (video) {
          video.pause();
          video.muted = true;
        }
      c.moving = false;
      const elapsed = readinessTime(prefix(at) + Math.max(0, sourceTime - item.start));
      slateClock.current = { at: performance.now(), elapsed };
      publish(elapsed);
      setState(c.intent ? 'playing' : 'paused');
      preload();
      return;
    }
    // A previous slate stays silent until the new clip's render has committed.
    element.muted = multitrack || index !== at || error;
    setState(c.intent ? 'waiting' : 'paused');
    prepare(element, item);
    const ready = () => {
      if (epoch !== current.current.epoch) return;
      c.moving = false;
      publish(readinessTime(prefix(at) + Math.max(0, sourceTime - item.start)));
      preload();
      attemptPlay();
    };
    const loaded = () => {
      if (epoch !== current.current.epoch) return;
      if (seamless || (Math.abs(element.currentTime - decodedTime) < 0.000001 && !element.seeking))
        ready();
      else {
        element.addEventListener('seeked', ready, { once: true });
        element.currentTime = decodedTime;
      }
    };
    // A listener belongs to one seek epoch. A queued old ended cannot advance the new range.
    const ended = () => {
      if (
        epoch === current.current.epoch &&
        element === videos.current[current.current.slot] &&
        element.ended &&
        !element.seeking &&
        current.current.intent
      )
        advance();
    };
    element.addEventListener('ended', ended);
    cleanupSeek.current = () => {
      element.removeEventListener('ended', ended);
      element.removeEventListener('loadedmetadata', loaded);
      element.removeEventListener('seeked', ready);
    };
    if (element.readyState >= 1) loaded();
    else element.addEventListener('loadedmetadata', loaded, { once: true });
  };
  const seek = (seconds: number) => {
    onSeek?.();
    const target = Math.max(0, Math.min(total, seconds));
    const resumeAudio = multitrack && current.current.intent;
    if (multitrack) {
      stopAudio();
      audioPending.current = resumeAudio;
      silenceVideos();
    }
    let base = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item) continue;
      const length = item.end - item.start;
      if (target < base + length || i === items.length - 1) {
        go(i, item.start + Math.min(length, target - base));
        publish(target);
        if (multitrack && target >= total) {
          current.current.intent = false;
          current.current.finished = true;
          stopClock();
          setState('finished');
        } else if (resumeAudio) void startAudio(target);
        return;
      }
      base += length;
    }
  };
  const pause = () => {
    if (multitrack) stopAudio();
    current.current.intent = false;
    stopClock();
    videos.current[current.current.slot]?.pause();
    setState('paused');
  };
  const play = () => {
    onPlay?.();
    current.current.intent = true;
    if (multitrack) {
      if (current.current.finished || current.current.elapsed >= total) seek(0);
      else void startAudio(current.current.elapsed);
      return;
    }
    slateClock.current = { at: performance.now(), elapsed: current.current.elapsed };
    startClock();
    if (current.current.finished || current.current.elapsed >= total) seek(0);
    else attemptPlay();
  };
  const toggle = () => {
    const c = current.current,
      element = videos.current[c.slot];
    if (multitrack) {
      if (c.intent) pause();
      else play();
      return;
    }
    if (c.intent && (isSlate(c.index) || c.moving || (element && !element.paused))) pause();
    else play();
  };
  const step = (delta: number, seconds: boolean) => {
    const item = items[current.current.index];
    const fps = item?.fps;
    if (!seconds && !fps) return;
    pause();
    seek(current.current.elapsed + delta * (seconds ? 1 : 1 / (fps ?? 1)));
  };
  const advance = () => {
    const c = current.current;
    // Synchronous guard shared by ended, timeupdate and the media-clock timer.
    if (c.moving || c.finished) return;
    c.moving = true;
    videos.current[c.slot]?.pause();
    const next = items[c.index + 1];
    if (next) go(c.index + 1, next.start);
    else {
      c.finished = true;
      c.intent = false;
      if (multitrack) stopAudio();
      stopClock();
      c.moving = false;
      publish(total);
      setState('finished');
    }
  };
  const tick = () => {
    const c = current.current,
      element = videos.current[c.slot],
      item = items[c.index];
    if (multitrack) {
      silenceVideos();
      const active = engine.current;
      if (!active?.isPlaying() || !c.intent || audioPending.current) return;
      const seconds = Math.min(total, active.position());
      c.elapsed = seconds;
      if (Math.abs(seconds - lastAudioDisplay.current) >= 1 / 30) {
        lastAudioDisplay.current = seconds;
        publish(seconds);
      }
      if (seconds >= total) {
        publish(total);
        pause();
        c.finished = true;
        setState('finished');
        return;
      }
      if (!element || !item || c.moving) return;
      let at = 0,
        base = 0;
      while (at < items.length - 1) {
        const candidate = items[at];
        if (!candidate || seconds < base + candidate.end - candidate.start) break;
        base += candidate.end - candidate.start;
        at++;
      }
      const target = items[at];
      if (!target) return;
      const sourceTime = target.start + seconds - base;
      // A preloaded spare enters at the authored first frame. The same slot follows
      // the live source coordinate instead of seeking backwards then resyncing again.
      if (at !== c.index) go(at, item.assetId !== target.assetId ? target.start : sourceTime, true);
      else if (
        !isSlate(at) &&
        !element.seeking &&
        !cutPresentation.current &&
        Math.abs(element.currentTime - sourceTime) > Math.max(0.025, 1 / (target.fps ?? 30))
      )
        go(at, sourceTime);
      else if (!isSlate(at) && element.paused) attemptPlay();
      return;
    }
    if (!element || !item || c.moving || c.finished) return;
    if (isSlate(c.index)) {
      if (!c.intent) return;
      const end = prefix(c.index) + item.end - item.start;
      publish(
        Math.min(
          end,
          slateClock.current.elapsed + (performance.now() - slateClock.current.at) / 1000,
        ),
      );
      if (c.elapsed >= end) advance();
      return;
    }
    if (Math.abs(element.currentTime - lastDisplay.current) >= 1 / 30) {
      lastDisplay.current = element.currentTime;
      publish(
        prefix(c.index) +
          Math.max(0, Math.min(item.end - item.start, element.currentTime - item.start)),
      );
      if (item.assetId) latest.current.onSourceTime?.(item.assetId, element.currentTime);
    }
    if (c.intent && element.currentTime >= item.end - 0.0001) advance();
  };
  const actions = useRef({ tick, seek, preload });
  actions.current = { tick, seek, preload };
  useLayoutEffect(() => {
    const slate = isSlate(index);
    committedIndex.current = index;
    committedSlate.current = slate;
    for (const [slot, video] of videos.current.entries()) {
      if (!video) continue;
      if (slate) video.pause();
      video.muted = multitrack || slate || slot !== current.current.slot;
    }
    const pending = pendingStart.current;
    pendingStart.current = null;
    if (!slate && pending?.epoch === current.current.epoch && current.current.index === index) {
      const active = videos.current[current.current.slot];
      if (active) {
        active.volume = volumeRef.current;
        active.muted = multitrack;
      }
      attemptPlay();
    }
  }, [index, error, multitrack]);
  const audioKey = JSON.stringify(audio);
  useLayoutEffect(() => {
    audioStatus.current?.('idle');
    return () => {
      stopAudio();
      const owned = engine.current;
      engine.current = null;
      planRead.current = null;
      void owned?.close().catch(() => undefined);
    };
  }, [audioKey]);
  useEffect(() => {
    if (!multitrack) return;
    const changed = () => {
      if (document.visibilityState === 'hidden') pause();
    };
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, [multitrack]);
  useEffect(() => {
    if (autoPlay) onPlay?.();
    actions.current.seek(startAt);
    const mounted = [...videos.current];
    // timeupdate is usually only 4 Hz. Poll the media clock to cut audio at Out within a frame.
    startClock();
    return () => {
      stopClock();
      cleanupSeek.current?.();
      const cut = cutPresentation.current;
      if (cut?.callback !== undefined) cut.video.cancelVideoFrameCallback?.(cut.callback);
      cutPresentation.current = null;
      current.current.epoch++;
      // React clears callback refs before passive cleanup; retain the owned nodes to stop audio.
      for (const video of mounted) {
        if (video) {
          video.pause();
          video.muted = true;
        }
      }
    };
  }, []);
  useEffect(() => {
    onControls?.({
      play,
      pause,
      toggle,
      seek,
      step,
      retry: (at) => {
        failed.current.delete(at);
        if (at === current.current.index) seek(current.current.elapsed);
      },
    });
    return () => onControls?.(null);
  });
  useEffect(() => {
    for (const video of videos.current) if (video) video.volume = volume;
    if (multitrack) {
      silenceVideos();
      engine.current?.volume(volume);
    }
  }, [volume]);
  const item = items[index];
  const playing = state === 'playing' || state === 'waiting';
  useEffect(
    () => onPlaybackChange?.(multitrack ? current.current.intent && playing : playing),
    [playing, onPlaybackChange, multitrack],
  );
  if (!item) return null;
  return (
    <figure
      ref={figure}
      className="editor-sequence"
      data-state={state}
      data-index={index}
      data-audio-mode={multitrack ? 'multitrack' : 'native'}
    >
      {[0, 1].map((slot) => (
        <video
          key={slot}
          ref={(element) => {
            videos.current[slot] = element;
          }}
          className={slot === current.current.slot ? 'editor-player' : 'editor-preload'}
          hidden={slot !== current.current.slot || isSlate(index)}
          muted
          playsInline
          preload="auto"
          aria-label={slot === current.current.slot ? 'Xem thử bản dựng' : 'Tải trước clip kế tiếp'}
          onLoadedMetadata={() => {
            if (slot !== current.current.slot) actions.current.preload();
          }}
          onPlay={() => {
            if (multitrack) {
              silenceVideos();
              if (!current.current.intent || audioPending.current || !engine.current?.isPlaying()) {
                videos.current[slot]?.pause();
                return;
              }
            }
            if (slot === current.current.slot) setState('playing');
          }}
          onPlaying={() => {
            if (multitrack) {
              silenceVideos();
              if (!current.current.intent || audioPending.current || !engine.current?.isPlaying()) {
                videos.current[slot]?.pause();
                return;
              }
            }
            if (slot === current.current.slot) setState('playing');
          }}
          onWaiting={() => {
            if (
              slot === current.current.slot &&
              current.current.intent &&
              !isSlate(current.current.index)
            )
              setState('waiting');
          }}
          onPause={() => {
            if (multitrack) {
              if (
                slot === current.current.slot &&
                !current.current.intent &&
                !current.current.finished
              )
                setState('paused');
              return;
            }
            if (
              slot === current.current.slot &&
              !isSlate(current.current.index) &&
              !current.current.moving &&
              !current.current.finished
            )
              setState('paused');
          }}
          onError={() => {
            // A video decode/load failure becomes a silent-picture slate. The independent
            // audio clock still owns progression; audio fetch/decode failures fail closed.
            if (slot !== current.current.slot) {
              const at = current.current.index + 1,
                next = items[at];
              if (
                next?.assetId &&
                videos.current[slot]?.getAttribute('src') ===
                  client.studioManagedAssetUrl?.(next.assetId)
              ) {
                failed.current.add(at);
                onMediaError?.(at);
              }
            }
            if (slot === current.current.slot) {
              failed.current.add(current.current.index);
              onMediaError?.(current.current.index);
              setError(true);
              go(
                current.current.index,
                item.start + current.current.elapsed - prefix(current.current.index),
              );
            }
          }}
          onTimeUpdate={() => {
            if (slot === current.current.slot) tick();
          }}
        />
      ))}
      {isSlate(index) && (
        <div
          className="scene-slate"
          role="img"
          aria-label={error ? 'Không tải được nguồn' : (item.label ?? 'Khoảng trống')}
        >
          {error ? 'Không tải được nguồn · Không phải footage' : (item.label ?? 'Khoảng trống')}
        </div>
      )}
      <figcaption>
        Xem thử bản dựng · không phải bản xuất · {index + 1}/{items.length}
        {state === 'finished' && ' · Đã phát xong'}
        {error && ' · Không phát được nguồn xem trước'}
      </figcaption>
      {audioError && (
        <p role="alert">
          Không phát được bản trộn âm thanh. Đã dừng xem thử; các khác biệt với bản xuất được hiển
          thị đầy đủ. Bấm Phát để thử lại.
        </p>
      )}
      <span className="monitor-source-chip">Bản dựng</span>
      <MonitorToolbar
        playing={playing}
        time={elapsed}
        total={total}
        onPlay={toggle}
        playLabel={playing ? 'Tạm dừng xem thử' : 'Phát xem thử'}
        onStep={(delta) => step(delta, false)}
        frameReady={!!item.fps}
        extras={toolbarExtras}
        onFullscreen={() => {
          void figure.current?.requestFullscreen?.().catch(() => undefined);
        }}
      />
    </figure>
  );
}
