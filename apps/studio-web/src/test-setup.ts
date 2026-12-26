import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

// jsdom has no layout observer. Browser geometry remains covered by real-pointer Playwright.
beforeEach(() =>
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {
        /* Geometry is verified by Chromium, not jsdom. */
      }
      unobserve() {
        /* No native observer is registered in jsdom. */
      }
      disconnect() {
        /* No native observer is registered in jsdom. */
      }
    },
  ),
);

afterEach(() => cleanup());
