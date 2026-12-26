import type { Page } from '@playwright/test';

export type FilmClockSample = {
  at: number;
  index: number;
  clock: number;
  source: number;
  code: number;
  error: number;
  silentOthers: boolean;
  paused: boolean;
  seeking: boolean;
  state: string;
};
/** Read decoded pixels, not a label supplied by the application. Poll at the W6 4 ms interval. */
export async function installFilmClockObserver(page: Page, fps: number) {
  await page.evaluate(`(() => {
    const samples = [];
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const timer = setInterval(() => {
      const figure = document.querySelector('.film-workspace .editor-sequence');
      const video = figure?.querySelector('video:not([hidden])');
      if (!figure || !video || video.readyState < 2) return;
      ctx.drawImage(video, 0, 0, 1, 1);
      const rgb = ctx.getImageData(0, 0, 1, 1).data;
      let code = -1,
        error = Infinity;
      for (let n = 0; n < 64; n++) {
        const e = Math.max(
          Math.abs(rgb[0] - (16 + 30 * (n % 8))),
          Math.abs(rgb[1] - (16 + 30 * Math.floor(n / 8))),
          Math.abs(rgb[2] - 160),
        );
        if (e < error) {
          error = e;
          code = n;
        }
      }
      samples.push({
        at: performance.now(),
        index: Number(figure.dataset.index),
        clock: Number(document.querySelector('[data-film-frame]')?.dataset.filmFrame),
        source: video.currentTime,
        code,
        error,
        silentOthers: [...figure.querySelectorAll('video')].every(
          (v) => v === video || v.muted || v.paused,
        ),
        paused: video.paused,
        seeking: video.seeking,
        state: figure.dataset.state ?? '',
      });
    }, 4);
    Object.assign(window, {
      filmClockObserver: { samples, rate: ${String(fps)}, stop: () => clearInterval(timer) },
    });
  })()`);
  // Installation must observe a decoded frame before a timed seek starts. Decoder startup
  // is setup, while assertFilmSeek retains its unchanged 250 ms measurement deadline.
  await page.waitForFunction(
    () => {
      const observer = (
        globalThis as unknown as { filmClockObserver?: { samples: FilmClockSample[] } }
      ).filmClockObserver;
      return (observer?.samples.length ?? 0) > 0;
    },
    undefined,
    { polling: 4 },
  );
}
export async function filmClockSamples(page: Page) {
  return page.evaluate<FilmClockSample[]>('window.filmClockObserver.samples');
}
export async function seekFilmFrame(page: Page, frame: number) {
  return page.evaluate<number>(`(() => {
    const slider = document.querySelector('input[aria-label="Vị trí Phim (khung)"]');
    const at = performance.now();
    const set=(value)=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider,String(value));
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const target=${String(frame)};
    // Native ranges only emit a React change when their value changes. Return to a currently
    // displayed frame by explicitly moving away first, as an operator can with the slider.
    if(Number(slider.value)===target)set(target===0?1:target-1);
    set(target);
    return at;
  })()`);
}
