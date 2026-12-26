import { useLayoutEffect, useRef, useState } from 'react';

type Box = { left: number; width: number; start: number; length: number };
/** One rendered-box mapping for the ruler, playhead and viewport. Gaps seek to the nearest edge. */
export function cutX(boxes: Box[], time: number) {
  const box = boxes.find((b) => time + 1e-9 < b.start + b.length) ?? boxes.at(-1);
  return box
    ? box.left +
        Math.max(0, Math.min(1, box.length ? (time - box.start) / box.length : 0)) * box.width
    : 0;
}
export function cutTime(boxes: Box[], x: number) {
  const box =
    boxes.find(
      (b, i) =>
        x <= b.left + b.width + ((boxes[i + 1]?.left ?? b.left + b.width) - b.left - b.width) / 2,
    ) ?? boxes.at(-1);
  return box ? box.start + Math.max(0, Math.min(1, (x - box.left) / box.width)) * box.length : 0;
}
export function useCutViewport(
  lengths: number[],
  time: number,
  playing: boolean,
  zoom: number,
  seekSerial: number,
  playSerial: number,
) {
  const strip = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const boxes = useRef<Box[]>([]);
  const [geometry, setGeometry] = useState<Box[]>([]);
  const [follow, setFollow] = useState(true);
  const ownScroll = useRef(false);
  const scrollFrame = useRef(0);
  const anchor = useRef<number | null>(null);
  const previous = useRef({ playing: false, zoom, seekSerial, playSerial, time });
  const scroll = (left: number, smooth: boolean) => {
    const el = strip.current;
    if (!el) return;
    cancelAnimationFrame(scrollFrame.current);
    ownScroll.current = true;
    const target = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, left));
    el.scrollTo?.({
      left: target,
      behavior:
        smooth && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
          ? 'smooth'
          : 'auto',
    });
    let stable = 0,
      last = el.scrollLeft;
    const started = performance.now();
    const settled = () => {
      stable = Math.abs(el.scrollLeft - last) < 0.1 ? stable + 1 : 0;
      last = el.scrollLeft;
      if ((Math.abs(last - target) < 1 && stable >= 3) || performance.now() - started > 1500)
        ownScroll.current = false;
      else scrollFrame.current = requestAnimationFrame(settled);
    };
    scrollFrame.current = requestAnimationFrame(settled);
  };
  const override = () => {
    if (!playing) return;
    cancelAnimationFrame(scrollFrame.current);
    // Cancel an in-flight smooth page turn before handing the viewport to the operator.
    strip.current?.scrollTo?.({ left: strip.current.scrollLeft, behavior: 'auto' });
    ownScroll.current = false;
    setFollow(false);
  };
  const latest = useRef({ lengths, time });
  latest.current = { lengths, time };
  useLayoutEffect(() => {
    const measure = () => {
      const root = canvas.current;
      if (!root) return;
      const origin = root.getBoundingClientRect().left;
      let start = 0;
      const next = Array.from(root.querySelectorAll<HTMLElement>('.cut-block')).map((el, i) => {
        const rect = el.getBoundingClientRect(),
          length = latest.current.lengths[i] ?? 0;
        const box = { left: rect.left - origin, width: rect.width, start, length };
        start += length;
        return box;
      });
      boxes.current = next;
      setGeometry(next);
      const el = strip.current;
      if (el && anchor.current !== null) {
        const x = cutX(next, latest.current.time),
          at = anchor.current;
        const desired = x - at;
        scroll(
          at >= 0 &&
            at <= el.clientWidth &&
            desired >= 0 &&
            desired <= el.scrollWidth - el.clientWidth
            ? desired
            : x - el.clientWidth * 0.2,
          false,
        );
        anchor.current = null;
      }
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (canvas.current) observer?.observe(canvas.current);
    if (strip.current) observer?.observe(strip.current);
    return () => observer?.disconnect();
  }, [zoom, lengths.join(',')]);
  const x = cutX(geometry, time);
  useLayoutEffect(() => {
    const el = strip.current,
      old = previous.current;
    if (old.playing && !playing && el) {
      cancelAnimationFrame(scrollFrame.current);
      el.scrollTo?.({ left: el.scrollLeft, behavior: 'auto' });
      ownScroll.current = false;
    }
    const resumed = playing && (!old.playing || old.playSerial !== playSerial);
    if (resumed) setFollow(true);
    const sought = old.seekSerial !== seekSerial;
    const zoomed = old.zoom !== zoom;
    previous.current = { playing, zoom, seekSerial, playSerial, time };
    if (!el || zoomed) return;
    const at = x - el.scrollLeft;
    if (sought && time <= 0) scroll(0, false);
    else if (sought && (at < 0 || at > el.clientWidth)) scroll(x - el.clientWidth * 0.2, true);
    else if (
      playing &&
      (follow || resumed) &&
      !ownScroll.current &&
      (at > el.clientWidth * 0.8 || at < 0)
    ) {
      const target = x - el.clientWidth * 0.2;
      // Only a deliberate seek/restart may move backwards during forward playback.
      if (target >= el.scrollLeft || time < old.time) scroll(target, true);
    }
  }, [x, time, playing, follow, seekSerial, playSerial, zoom]);
  useLayoutEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);
  return {
    strip,
    canvas,
    x,
    geometry,
    follow,
    toggle: () => setFollow((v) => !v),
    override,
    onScroll: () => {
      if (!ownScroll.current) override();
    },
    beforeZoom: () => {
      anchor.current = cutX(boxes.current, time) - (strip.current?.scrollLeft ?? 0);
    },
    reveal: (index: number) => {
      const box = boxes.current[index],
        el = strip.current;
      if (!box || !el) return;
      if (box.left < el.scrollLeft) scroll(box.left, false);
      else if (box.left + box.width > el.scrollLeft + el.clientWidth)
        scroll(box.left + box.width - el.clientWidth, false);
    },
    timeAt: (clientX: number) =>
      cutTime(boxes.current, clientX - (canvas.current?.getBoundingClientRect().left ?? 0)),
  };
}
