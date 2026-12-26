import type { Page } from '@playwright/test';

export type PlaybackSample = {
  ms: number;
  clip: number;
  time: number;
  paused: boolean;
  volume: number;
  slot: number;
  rms: number;
  hz: number;
  cut: number;
  idleSafe: boolean;
};
/** Observe actual decoded audio and media clocks at 4 ms. No media methods are mocked. */
export async function observePlayback(page: Page) {
  await page.evaluate(`(() => {
    const context = new AudioContext();
    const meters = new WeakMap();
    const slots = new WeakMap(); let nextSlot = 0;
    window.playbackSamples = [];
    window.playbackObserving = true;
    document.addEventListener('pointerdown', () => { void context.resume(); }, {once: true});
    function frame() {
      if (!window.playbackObserving) { clearInterval(timer); void context.close(); return; }
      const figure = document.querySelector('.editor-sequence');
      const video = figure?.querySelector('video:not([hidden])');
      if (video) {
        if (!slots.has(video)) slots.set(video, nextSlot++);
        if (!meters.has(video)) {
          const source = context.createMediaElementSource(video), analyser = context.createAnalyser();
          analyser.fftSize = 2048; source.connect(analyser); analyser.connect(context.destination);
          meters.set(video, analyser);
        }
        const values = new Float32Array(2048); meters.get(video).getFloatTimeDomainData(values);
        const rms = Math.sqrt(values.reduce((n, v) => n + v*v, 0) / values.length);
        const spectrum = new Float32Array(1024); meters.get(video).getFloatFrequencyData(spectrum);
        let peak = 0; for (let i=1;i<spectrum.length;i++) if(spectrum[i]>spectrum[peak]) peak=i;
        window.playbackSamples.push({ms: performance.now(), clip: figure.dataset.index === undefined ? Number(figure.querySelector('figcaption').textContent.match(/(\\d+)\\/\\d+/)?.[1])-1 : Number(figure.dataset.index),
          time: video.currentTime, paused: video.paused, volume: video.volume, slot: slots.get(video), rms, hz: peak * context.sampleRate / 2048,
          cut: Number(document.querySelector('[aria-label="Vị trí bản dựng"]').getAttribute('aria-valuenow')),
          idleSafe: [...figure.querySelectorAll('video[hidden]')].every(v => v.paused && v.muted)});
      }
    }
    const timer = setInterval(frame, 4);
  })()`);
}
export async function playbackSamples(page: Page) {
  return page.evaluate<PlaybackSample[]>('window.playbackSamples');
}
